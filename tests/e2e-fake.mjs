/**
 * 端到端（假钉钉）：45 条演示反馈走完整链路。
 *
 * 换 token → 附件上传 → 建记录 → 分页列表 → 更新状态，
 * 每一步都检查插件实际发出的请求和写进去的字段。
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeRunner, eq, ok, contains, notContains } from './lib/assert.mjs';
import { makeScope, boot } from './lib/mock-scope.mjs';
import { load as loadFixture } from './lib/fixture.mjs';
import { startFakeDingTalk, routeToFake, CREDS, WEBHOOK } from './lib/fake-dingtalk.mjs';

export async function runE2EFake() {
  const fixture = await loadFixture();
  const rows = fixture.rows;
  const t = makeRunner(`端到端 · 假钉钉（${rows.length} 条演示数据）`);

  const fake = await startFakeDingTalk();
  const restore = routeToFake(fake.base);
  const s = await makeScope();
  const { call } = await boot(s.scope);

  await call('configure', {
    dtBaseId: 'amweZ92PV6vjaONEiRALXko6VxEKBD6p',
    dtSheet: '修改意见',
    dtOperatorId: 'union-test',
    dtDeptId: '1059483651',
    dtAppKey: CREDS.appKey,
    dtAppSecret: CREDS.appSecret,
    dtAppendEnv: true,
    dtWebhook: WEBHOOK,
  });

  // 先把 45 条全部提交一遍（后面各用例共享这份数据）
  const receipts = [];
  for (const row of rows) {
    receipts.push(await call('submit', { type: row.type, text: row.text, name: row.name, dept: row.dept }));
  }
  const shotRow = rows.findIndex((r) => r.dept);
  const shotToken = await s.addShot('e2e.png');
  const shotToken2 = await s.addShot('e2e-2.png', Buffer.from('fake-png-bytes-2'));
  const withShot = await call('submit', {
    type: rows[shotRow].type,
    text: rows[shotRow].text,
    name: rows[shotRow].name,
    dept: rows[shotRow].dept,
    shots: [shotToken, shotToken2],
  });

  const calls = fake.state.calls;
  const countOf = (path, method) => calls.filter((c) => c.path === path && c.method === method).length;
  const records = fake.state.records;

  /* ---------- 写链路 ---------- */
  t.test('accessToken 只换一次（凭证缓存生效）', async () => {
    const n = countOf('/v1.0/oauth2/accessToken', 'POST');
    eq(n, 1, `期望换 1 次 token，实际 ${n} 次`);
  });

  t.test('每条反馈都落到表里，无一丢失', async () => {
    eq(records.length, rows.length + 1, '写入条数与提交条数不一致');
    eq(receipts.every((r) => r.dingtalk && r.dingtalk.written), true, '有提交回报未写入');
  });

  t.test('请求都带上 operatorId 与 access token', async () => {
    const notable = calls.filter((c) => c.path.includes('/notable/'));
    ok(notable.length >= rows.length, '未产生足够的 Notable 请求');
    for (const c of notable) {
      eq(c.query.operatorId, 'union-test', `缺少 operatorId：${c.path}`);
      eq(c.headers['x-acs-dingtalk-access-token'], 'fake-access-token', `缺少 token 头：${c.path}`);
    }
  });

  t.test('字段映射正确：消息ID / 插件 / 版本 / 类型 / 反馈人 / 提交时间', async () => {
    const row = rows[0];
    const rec = records[0].fields;
    eq(rec['插件'], 'WorkStudio');
    eq(rec['版本'], '0.1.0', '版本应使用插件自身版本，而不是依赖宿主私有版本号');
    eq(rec['类型'], row.type);
    eq(rec['反馈人'], row.name);
    ok(/^FB-\d{8}-\d{6}-[a-z0-9]{4}$/.test(rec['消息 ID']), `消息 ID 格式不对：${rec['消息 ID']}`);
    ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(rec['提交时间']), `提交时间格式不对：${rec['提交时间']}`);
  });

  t.test('描述正文原样写入，环境与部门追加在末尾', async () => {
    const idx = rows.findIndex((r) => r.dept);
    const rec = records[idx].fields;
    const row = rows[idx];
    ok(rec['反馈描述'].startsWith(row.text), '正文没有原样放在最前');
    contains(rec['反馈描述'], '— 环境：', '缺少环境尾巴');
    contains(rec['反馈描述'], `部门：${row.dept}`, '缺少部门尾巴');
    eq(rec['部门'], [{ deptId: '1059483651' }], '部门字段没按 department 类型写');
  });

  t.test('没有部门的反馈不硬塞「部门：」尾巴', async () => {
    const idx = rows.findIndex((r) => !r.dept);
    const rec = records[idx].fields;
    notContains(rec['反馈描述'], '部门：', '无部门记录不该出现部门尾巴');
  });

  t.test('附件走三步 × 2 张：申请地址 → PUT 上传 → 写 resourceId', async () => {
    const ups = fake.state.uploads;
    const query = ups.filter((u) => u.stage === 'query');
    const put = ups.filter((u) => u.stage === 'put');
    eq(query.length, 2, '两张图应该各申请一次上传地址');
    eq(put.length, 2, '两张图应该各 PUT 一次');
    eq(put[0].mediaType, 'image/png');
    ok(put[0].bytes > 0, '上传字节为空');

    const shotRec = records.find((r) => r.fields['图片和附件']);
    ok(shotRec, '没有记录带上附件');
    const att = shotRec.fields['图片和附件'];
    eq(Array.isArray(att), true);
    eq(att.length, 2, `附件应有 2 个，实际 ${att.length}`);
    eq(att[0].resourceId, put[0].id, '第 1 张的 resourceId 与上传时不一致');
    eq(att[1].resourceId, put[1].id, '第 2 张的 resourceId 与上传时不一致');
    eq(att[0].size, put[0].bytes);
    eq(att[1].size, put[1].bytes);
    ok(att[0].filename.endsWith('.png'), `附件名不对：${att[0].filename}`);
    ok(att[0].filename !== att[1].filename, '两张图的文件名不该一样');
    eq(withShot.dingtalk.written, true);
    eq(withShot.shots, 2, '回执里应写明带了几张');
  });

  /* ---------- 读链路 ---------- */
  t.test('feed 分页拉全表，条数与写入一致', async () => {
    const before = countOf('/v1.0/notable/bases/amweZ92PV6vjaONEiRALXko6VxEKBD6p/sheets/修改意见/records/list', 'POST');
    const data = await call('feed', { limit: 500 });
    const after = countOf('/v1.0/notable/bases/amweZ92PV6vjaONEiRALXko6VxEKBD6p/sheets/修改意见/records/list', 'POST');
    eq(data.source, 'dingtalk');
    eq(data.items.length, rows.length + 1);
    ok(after - before >= 3, `应该翻页拉取，实际请求 ${after - before} 次`);
    eq(data.baseId, 'amweZ92PV6vjaONEiRALXko6VxEKBD6p');
  });

  t.test('描述正文与原文逐字一致（环境尾巴被正确剥离）', async () => {
    const data = await call('feed', { limit: 500 });
    const byText = new Map(data.items.map((it) => [it.text, it]));
    let missing = 0;
    for (const row of rows) {
      if (!byText.has(row.text)) {
        missing++;
        if (missing === 1) console.log(`      首个对不上的原文：${row.text.slice(0, 40)}`);
      }
    }
    eq(missing, 0, `有 ${missing} 条描述没能原样还原（说明尾巴没剥干净或正文被改）`);
  });

  t.test('环境与部门被拆成独立字段，不污染正文', async () => {
    const data = await call('feed', { limit: 500 });
    const withDept = data.items.find((it) => it.dept.includes('-'));
    ok(withDept, '找不到带部门的记录');
    contains(withDept.env, 'macOS');
    notContains(withDept.text, '— 环境', '正文里还留着环境尾巴');
    notContains(withDept.text, '部门：', '正文里还留着部门尾巴');
    ok(withDept.deptShort.length > 0, '部门简称没算出来');
  });

  t.test('feed 默认状态为待处理，key 用记录 ID', async () => {
    const data = await call('feed', { limit: 500 });
    eq(data.items.every((it) => it.status === 'todo'), true);
    ok(data.items.every((it) => it.key && it.key.startsWith('rec-')), 'key 应该是表格记录 ID');
  });

  t.test('feed 每条都带短码：格式统一、已在本机的缓存里', async () => {
    const data = await call('feed', { limit: 500 });
    data.items.forEach((it) => {
      ok(/^(REQ|BUG|ASK|OTH|FB)-\d{4}$/.test(it.code || ''), `短码格式不对：${it.code}（${it.type}）`);
      ok(it.code.length <= 8, '短码太长会撑破卡片');
      ok(it.seq >= 1, 'seq 应该从 1 开始');
    });
    // 全局流水号：按提交时间排下来不重复、不断号
    const seqs = data.items.map((it) => it.seq).sort((a, b) => a - b);
    eq(seqs.join(','), seqs.map((_, i) => i + 1).join(','), '编号应从 1 连续排到 N');

    const cached = JSON.parse(await readFile(join(s.scope.dataDir, 'feed.json'), 'utf-8'));
    ok(cached.items.every((it) => it.code), '写盘缓存里也要带短码');
    const again = await call('feed', { limit: 500 });
    eq(again.items.map((it) => it.code).join(','), data.items.map((it) => it.code).join(','), '重算不能变号');
  });

  /* ---------- 状态推进 ---------- */
  t.test('setState 回写表格：服务端字段真的变了', async () => {
    const data = await call('feed', { limit: 500 });
    const target = data.items[0];
    const r = await call('setState', { key: target.key, status: 'doing' });
    eq(r.synced, true);
    eq(r.local, false);
    eq(r.note, '');

    const hit = records.find((x) => x.id === target.key);
    eq(hit.fields['处理状态'], '处理中');
  });

  t.test('setState 后 feed 读回新状态（以表为准）', async () => {
    const data = await call('feed', { limit: 500 });
    const doing = data.items.filter((it) => it.status === 'doing');
    eq(doing.length, 1);
    eq(data.items.filter((it) => it.status === 'todo').length, rows.length);
  });

  t.test('三种状态都能写进去', async () => {
    const data = await call('feed', { limit: 500 });
    const k = data.items[1].key;
    for (const [status, label] of [['done', '已解决'], ['todo', '待处理'], ['doing', '处理中']]) {
      const r = await call('setState', { key: k, status });
      eq(r.synced, true, `${status} 同步失败`);
      eq(records.find((x) => x.id === k).fields['处理状态'], label);
    }
  });


  /* ---------- 群通知 ---------- */
  t.test('每条写入表格的反馈都跟着一条群通知', () => {
    eq(fake.state.messages.length, records.length, `通知 ${fake.state.messages.length} 条，记录 ${records.length} 条`);
    eq(fake.state.messages.every((m) => m.body.msgtype === 'markdown'), true, '不是 markdown 消息');
    eq(fake.state.messages.every((m) => m.token === 'fake-token'), true, 'webhook token 没带上');
  });

  t.test('通知里不 @ 任何人（一 @ 就会触发收录机器人，重复收录）', () => {
    for (const m of fake.state.messages) {
      const at = m.body.at || {};
      eq(at.isAtAll, false, '不该 @ 所有人');
      ok(!at.atUserIds || at.atUserIds.length === 0, `@ 了人：${JSON.stringify(at.atUserIds)}`);
      ok(!at.atMobiles || at.atMobiles.length === 0, `@ 了手机号：${JSON.stringify(at.atMobiles)}`);
    }
  });

  t.test('通知内容带上类型、提交人、正文摘要与表链接', () => {
    const idx = rows.findIndex((r) => r.dept);
    const m = fake.state.messages[idx];
    contains(m.body.markdown.title, rows[idx].type, '标题没有类型');
    const text = m.body.markdown.text;
    contains(text, rows[idx].name, '没有提交人');
    contains(text, rows[idx].dept, '没有部门');
    ok(text.includes(rows[idx].text.slice(0, 20)), '正文摘要缺失');
    contains(text, 'https://alidocs.dingtalk.com/i/nodes/amweZ92PV6vjaONEiRALXko6VxEKBD6p', '没有表链接');
  });

  t.test('超长正文在通知里被截断，不刷屏', async () => {
    const long = '很长的描述'.repeat(180);
    await call('submit', { type: '使用BUG', text: long, name: '压测' });
    const m = fake.state.messages[fake.state.messages.length - 1];
    notContains(m.body.markdown.text, long, '整段原文都塞进去了');
    ok(m.body.markdown.text.length < 1200, `通知 ${m.body.markdown.text.length} 字，太长了`);
    contains(m.body.markdown.text, '…', '没有截断标记');
  });

  t.test('机器人拒收时不影响写表，只回报原因', async () => {
    fake.state.robotFail = true;
    const before = records.length;
    const r = await call('submit', { type: '使用BUG', text: '机器人挂了也要写进表' });
    fake.state.robotFail = false;
    eq(r.dingtalk.written, true, '表格应该照写');
    eq(records.length, before + 1);
    eq(r.notify.sent, false);
    contains(r.notify.note, '群通知失败');
  });

  t.test('没配 webhook 时不发通知，也不报错', async () => {
    const s4 = await makeScope();
    const { call: call4 } = await boot(s4.scope);
    await call4('configure', {
      dtBaseId: 'amweZ92PV6vjaONEiRALXko6VxEKBD6p',
      dtSheet: '修改意见',
      dtOperatorId: 'union-test',
      dtAppKey: CREDS.appKey,
      dtAppSecret: CREDS.appSecret,
    });
    const before = fake.state.messages.length;
    const r = await call4('submit', { text: '不配 webhook 的一条' });
    eq(r.dingtalk.written, true);
    eq(r.notify.sent, false);
    eq(r.notify.note, '未配置群通知');
    eq(fake.state.messages.length, before, '不该发通知');
    await boot(s.scope);
  });

  t.test('显式配了版本就以配的为准（临时覆写）', async () => {
    const s5 = await makeScope();
    const { call: call5 } = await boot(s5.scope);
    await call5('configure', {
      dtBaseId: 'amweZ92PV6vjaONEiRALXko6VxEKBD6p',
      dtSheet: '修改意见',
      dtOperatorId: 'union-test',
      dtAppKey: CREDS.appKey,
      dtAppSecret: CREDS.appSecret,
      dtVersion: '1.2.3-hotfix',
    });
    await call5('submit', { text: '带版本覆写的一条' });
    const rec = records[records.length - 1].fields;
    eq(rec['版本'], '1.2.3-hotfix');
    await boot(s.scope);
  });

  t.test('没配凭证但有缓存时，看反馈直接显示缓存而不是空白', async () => {
    const s6 = await makeScope();
    await writeFile(
      join(s6.dataDir, 'feed.json'),
      JSON.stringify({
        source: 'dingtalk',
        at: '2026-12-09 11:52:00',
        baseId: 'amweZ92PV6vjaONEiRALXko6VxEKBD6p',
        sheet: '修改意见',
        total: 1,
        items: [
          {
            id: 'msg-test==',
            key: 'rec-cache-1',
            recordId: 'rec-cache-1',
            type: '',
            plugin: '待确认',
            version: '待确认',
            text: '缓存里的一条反馈',
            env: '',
            name: '张三',
            dept: '',
            deptShort: '',
            at: '2026-12-08 20:59:13',
            ts: 0,
            status: '',
            state: '',
            shots: [],
          },
        ],
      }),
      'utf-8',
    );
    const { call: call6 } = await boot(s6.scope);
    const d = await call6('feed', {});
    eq(d.source, 'cache');
    eq(d.items.length, 1);
    eq(d.items[0].text, '缓存里的一条反馈');
    eq(d.items[0].status, 'todo', '缓存条目也要补默认状态');
    ok(/^(REQ|BUG|ASK|OTH|FB)-\d{4}$/.test(d.items[0].code || ''), '老缓存没存 code 也要现算出来');
    contains(d.note, '缓存');
    await boot(s.scope);
  });

  t.test('数据源读用户配置的表，并按提交时间倒序', async () => {
    const s7 = await makeScope();
    const { call: call7 } = await boot(s7.scope);
    await call7('configure', {
      dtBaseId: 'amweZ92PV6vjaONEiRALXko6VxEKBD6p',
      dtSheet: '修改意见',
      dtOperatorId: 'union-test',
      dtAppKey: CREDS.appKey,
      dtAppSecret: CREDS.appSecret,
    });
    const d = await call7('feed', {});
    eq(d.source, 'dingtalk');
    eq(d.baseId, 'amweZ92PV6vjaONEiRALXko6VxEKBD6p');
    eq(d.sheet, '修改意见', '表应由用户配置，而不是内置默认');
    const ts = d.items.map((it) => it.ts || 0);
    const sorted = ts.every((v, i) => i === 0 || ts[i - 1] >= v);
    eq(sorted, true, '没有按提交时间倒序返回');
    await boot(s.scope);
  });

  /* ---------- 配置探测 ---------- */
  t.test('probe 能换到 token 并核对到目标表', async () => {
    const r = await call('probe', {});
    eq(r.ok, true);
    eq(r.match, true);
    ok(r.sheets.includes('修改意见'), `表列表不对：${r.sheets.join(',')}`);
    contains(r.message, '已找到表');
  });

  /* ---------- 异常路径 ---------- */
  t.test('凭证错误时提交不阻断，只回报原因', async () => {
    const s2 = await makeScope();
    const { call: call2 } = await boot(s2.scope);
    await call2('configure', {
      dtBaseId: 'amweZ92PV6vjaONEiRALXko6VxEKBD6p',
      dtSheet: '修改意见',
      dtOperatorId: 'union-test',
      dtAppKey: 'wrong-key',
      dtAppSecret: 'wrong-secret',
    });
    const r = await call2('submit', { type: '使用BUG', text: '凭证错误也要落本机' });
    eq(r.dingtalk.written, false);
    contains(r.dingtalk.note, '无效');

    const list = await call2('list', { limit: 5 });
    eq(list.items.length, 1, '本地收件箱应该照常记录');
    await boot(s.scope); // 引擎是单例，恢复主 scope
  });

  t.test('表名不存在时回写失败，状态只留本机', async () => {
    const s3 = await makeScope();
    const { call: call3 } = await boot(s3.scope);
    await call3('configure', {
      dtBaseId: 'amweZ92PV6vjaONEiRALXko6VxEKBD6p',
      dtSheet: '不存在的表',
      dtOperatorId: 'union-test',
      dtAppKey: CREDS.appKey,
      dtAppSecret: CREDS.appSecret,
    });
    await call3('submit', { text: '写不进表的一条' });
    const feed = await call3('feed', {});
    eq(feed.source, 'local');
    const r = await call3('setState', { key: feed.items[0].key, status: 'done' });
    eq(r.local, true);
    eq(r.synced, false);
    await boot(s.scope);
  });

  t.test('服务挂掉后 feed 回落缓存，并说明时间', async () => {
    // 上一条用例若中途失败，模块里的当前 scope 可能还停在它自己的 scope 上
    await boot(s.scope);
    const first = await call('feed', { limit: 500 });
    eq(first.source, 'dingtalk');

    await fake.close();
    const second = await call('feed', { limit: 500 });
    eq(second.source, 'cache');
    contains(second.note, '缓存');
    eq(second.items.length, first.items.length);
  });

  // 注意：hook 必须等所有用例跑完再还原，否则 feed/probe 会打到真实接口
  const result = await t.run();
  restore();
  return result;
}
