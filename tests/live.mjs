/**
 * 真实钉钉联调（默认只读）。
 *
 *   DT_APP_KEY=xxx DT_APP_SECRET=yyy DT_OPERATOR_ID=zzz npm run test:live
 *   ... npm run test:live -- --write     # 追加一条测试记录，跑完自动删
 *
 * 只读模式验证的是「真实返回结构能不能被插件正确解析」——
 * 字段名、部门值、附件形状这些在假服务里都是照文档猜的，只有真表能证伪。
 */
import { execFileSync } from 'node:child_process';
import { makeRunner, eq, ok, contains, notContains } from './lib/assert.mjs';
import { makeScope, boot } from './lib/mock-scope.mjs';
import { load as loadFixture } from './lib/fixture.mjs';

const BASE = process.env.DT_BASE_ID || 'amweZ92PV6vjaONEiRALXko6VxEKBD6p';
const SHEET = process.env.DT_SHEET || '修改意见';
const TABLE_ID = process.env.DT_TABLE_ID || 'N2q0ASA';

export async function runLive() {
  const t = makeRunner('真实钉钉');
  const appKey = process.env.DT_APP_KEY;
  const appSecret = process.env.DT_APP_SECRET;
  const operatorId = process.env.DT_OPERATOR_ID;
  const write = process.argv.includes('--write');

  if (!appKey || !appSecret || !operatorId) {
    t.test('缺少凭证，跳过联调', () => {
      throw new Error(
        '需要 DT_APP_KEY / DT_APP_SECRET / DT_OPERATOR_ID 三个环境变量，例如：\n' +
          '      DT_APP_KEY=dingxxx DT_APP_SECRET=yyy DT_OPERATOR_ID=zzz npm run test:live',
      );
    });
    return t.run();
  }

  const s = await makeScope();
  const { call } = await boot(s.scope);
  await call('configure', {
    dtBaseId: BASE,
    dtSheet: SHEET,
    dtOperatorId: operatorId,
    dtAppKey: appKey,
    dtAppSecret: appSecret,
  });

  let feed = null;

  t.test('换 accessToken 并核对到目标表', async () => {
    const r = await call('probe', {});
    eq(r.ok, true, `连接失败：${r.message}`);
    eq(r.match, true, `没找到表「${SHEET}」，现有：${(r.sheets || []).join('、')}`);
  });

  t.test('真实表能拉回记录', async () => {
    feed = await call('feed', { limit: 300 });
    eq(feed.source, 'dingtalk', `没走钉钉来源：${feed.note || ''}`);
    ok(feed.items.length > 0, '表里一条都没有');
    console.log(`      拉到 ${feed.items.length} 条`);
  });

  t.test('每条记录结构完整', async () => {
    const bad = feed.items.filter((it) => !it.key || typeof it.text !== 'string');
    eq(bad.length, 0, `有 ${bad.length} 条缺 key 或 text`);
    const noTime = feed.items.filter((it) => !it.ts);
    eq(noTime.length, 0, `有 ${noTime.length} 条时间没解析出来：${noTime.slice(0, 3).map((x) => x.at).join(' | ')}`);
  });

  t.test('描述里的环境/部门尾巴被正确剥离', async () => {
    const dirty = feed.items.filter((it) => it.text.includes('— 环境') || /\n\n—\s*部门/.test(it.text));
    eq(dirty.length, 0, `有 ${dirty.length} 条正文里还留着尾巴`);
  });

  t.test('状态取值只可能是三态之一', async () => {
    const bad = feed.items.filter((it) => !['todo', 'doing', 'done'].includes(it.status));
    eq(bad.length, 0, `异常状态：${bad.slice(0, 5).map((x) => x.status).join(',')}`);
    const tally = feed.items.reduce((acc, it) => ({ ...acc, [it.status]: (acc[it.status] || 0) + 1 }), {});
    console.log(`      状态分布 ${JSON.stringify(tally)}`);
  });

  t.test('部门字段能读成可读文本（不是裸 deptId）', async () => {
    const withDept = feed.items.filter((it) => it.dept);
    if (!withDept.length) {
      console.log('      表里没有填写部门的记录，跳过');
      return;
    }
    const broken = withDept.filter((it) => /^\d+$/.test(it.dept));
    eq(broken.length, 0, `有 ${broken.length} 条部门只拿到 deptId：${broken.slice(0, 3).map((x) => x.dept).join(',')}`);
    console.log(`      样例：${withDept.slice(0, 3).map((x) => x.dept).join(' | ')}`);
  });

  if (write) {
    const fixture = await loadFixture();
    const row = fixture.rows.find((r) => r.dept) || fixture.rows[0];
    let recordId = '';

    t.test('真实写入一条反馈', async () => {
      const r = await call('submit', {
        type: row.type,
        text: `[自动化测试] ${row.text}`.slice(0, 200),
        name: '自动化测试',
        dept: row.dept,
      });
      eq(r.dingtalk.written, true, `写入失败：${r.dingtalk.note}`);
      recordId = r.dingtalk.recordId;
      ok(recordId, '没有拿到 recordId');
      console.log(`      写入成功 recordId=${recordId}`);
    });

    t.test('写完能从表里读回来', async () => {
      const again = await call('feed', { limit: 300 });
      const hit = again.items.find((it) => it.recordId === recordId);
      ok(hit, '刚写的记录没出现在列表里');
      contains(hit.text, '自动化测试');
      console.log(`      读回：${hit.text.slice(0, 40)}…（状态 ${hit.status}）`);
    });

    t.test('清理测试记录', async () => {
      if (!recordId) return;
      try {
        execFileSync(
          'dws',
          ['aitable', 'record', 'delete', '--base-id', BASE, '--table-id', TABLE_ID, '--record-ids', recordId, '--yes'],
          { encoding: 'utf-8', timeout: 30000 },
        );
        console.log(`      已删除 ${recordId}`);
      } catch (error) {
        throw new Error(`自动删除失败，请手动删掉 recordId=${recordId}：${String(error.message).slice(0, 160)}`);
      }
    });
  } else {
    t.test('写入链路（未启用）', () => {
      console.log('      只读模式；要跑写入加 --write，脚本会自己清理');
    });
  }

  return t.run();
}
