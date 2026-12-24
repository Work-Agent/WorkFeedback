/** 引擎行为测试：不联网、不写钉钉，用演示数据当输入。 */
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRunner, eq, ok, contains, throws } from './lib/assert.mjs';
import { makeScope, boot } from './lib/mock-scope.mjs';
import { load as loadFixture } from './lib/fixture.mjs';
import { DingTalkAuth } from '../src/dingtalk.js';
import { appendFeedback, FEEDBACK_TABLE } from '../src/feedback-table.js';

const FIXTURE = await loadFixture();
const LONG = FIXTURE.rows.reduce((a, b) => (b.text.length > a.text.length ? b : a));

export async function runUnit() {
  const t = makeRunner('引擎行为（unit）');

  /* ---------- 契约 ---------- */
  t.test('commands.json 与引擎实现逐条对应', async () => {
    const raw = JSON.parse(await readFile(new URL('../commands.json', import.meta.url), 'utf-8'));
    const list = Array.isArray(raw.commands) ? raw.commands : Object.values(raw.commands || {});
    const declared = list.map((c) => c.name).filter((n) => n.startsWith('feedback-board.'));
    const { ws } = await boot((await makeScope()).scope);
    eq(declared.sort(), Object.keys(ws.commands).sort(), '静态描述与实现不一致');
    for (const item of list) {
      ok(item.exitCodes && Object.keys(item.exitCodes).length >= 2, `${item.name} 缺少 exitCodes`);
    }
    for (const [name, cmd] of Object.entries(ws.commands)) {
      ok(name.startsWith('feedback-board.'), `命令名必须以插件 id 开头：${name}`);
      ok(cmd.summary && cmd.summary.length > 4, `${name} 缺少 summary`);
    }
  });

  /* ---------- submit ---------- */
  t.test('submit：正常提交返回完整回执', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    const row = FIXTURE.rows[0];
    const r = await call('submit', { type: row.type, text: row.text, name: row.name, dept: row.dept });

    ok(/^FB-\d{8}-\d{6}-[a-z0-9]{4}$/.test(r.id), `编号格式不对：${r.id}`);
    eq(r.type, row.type);
    ok(r.system.startsWith('macOS') || r.system.startsWith('Windows') || r.system.startsWith('Linux'), '系统版本缺失');
    ok(r.at.length === 19, `时间格式不对：${r.at}`);
    eq(r.dingtalk.written, false);
    eq(r.dingtalk.note, '未配置钉钉表格');
  });

  t.test('submit：空内容 / 纯空格都拒绝', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    await throws(() => call('submit', { text: '' }), '不能为空');
    await throws(() => call('submit', { text: '   ' }), '不能为空');
  });

  t.test('submit：超过 4000 字拒绝', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    await throws(() => call('submit', { text: '字'.repeat(4001) }), '4000');
  });

  t.test('submit：非法类型回落到「使用BUG」', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    const r = await call('submit', { type: '瞎写的类型', text: '测试回落' });
    eq(r.type, '使用BUG');
  });

  t.test('submit：带截图时落盘到 shots/ 并回报', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    const token = await s.addShot('a.png');
    const r = await call('submit', { type: '使用BUG', text: '带图', shot: token });
    eq(r.shot, true);
    const files = await readdir(join(s.dataDir, 'shots'));
    eq(files.length, 1, '截图文件没落盘');
  });

  t.test('submit：截图 token 无效时降级，不阻断提交', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    const r = await call('submit', { type: '使用BUG', text: '坏图', shot: 'in:nope' });
    eq(r.shot, false);
    ok(s.logs.some(([lv]) => lv === 'warn'), '应该有 warn 日志');
  });

  t.test('submit：多张截图全部落盘，回执写明张数', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    const a = await s.addShot('m1.png');
    const b = await s.addShot('m2.jpg', Buffer.from('fake-jpg'));
    const c = await s.addShot('m3.png', Buffer.from('fake-png-3'));
    const r = await call('submit', { type: '使用BUG', text: '三张图', shots: [a, b, c] });
    eq(r.shots, 3);
    eq(r.shot, true, '老字段也要为真，页面和导出还在用');
    eq((await readdir(join(s.dataDir, 'shots'))).length, 3, '三张截图都要落盘');
  });

  t.test('submit：多张里夹一个坏令牌，好的那几张照常存', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    const good = await s.addShot('ok.png');
    const r = await call('submit', { type: '使用BUG', text: '好坏混着', shots: ['in:nope', good] });
    eq(r.shots, 1);
    eq((await readdir(join(s.dataDir, 'shots'))).length, 1);
  });

  t.test('submit：超过 6 张只留前 6 张，重复令牌去重', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    const tokens = [];
    for (let i = 0; i < 8; i++) tokens.push(await s.addShot(`n${i}.png`, Buffer.from(`png-${i}`)));
    const r = await call('submit', { type: '使用BUG', text: '八张图', shots: [...tokens, tokens[0]] });
    eq(r.shots, 6);
    eq((await readdir(join(s.dataDir, 'shots'))).length, 6);
  });

  t.test('submit：shots 与老字段 shot 可以一起传，不会重复存', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    const a = await s.addShot('x1.png');
    const b = await s.addShot('x2.png', Buffer.from('png-2'));
    const r = await call('submit', { type: '使用BUG', text: '混用', shots: [a, b], shot: a });
    eq(r.shots, 2);
  });

  t.test('submit：身份只记非空值，空值不覆盖', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    await call('submit', { text: '第一次', name: '李保磊', dept: '解决方案与产品' });
    eq(s.settings.get('profileName'), '李保磊');
    await call('submit', { text: '第二次' });
    eq(s.settings.get('profileName'), '李保磊', '空值把已记住的姓名冲掉了');
    await call('submit', { text: '第三次', name: '许玮' });
    eq(s.settings.get('profileName'), '许玮');
  });

  t.test('submit：长文本（夹具里最长的一条）完整落盘', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    ok(LONG.text.length > 150, '夹具里应该有长文本样本');
    await call('submit', { type: LONG.type, text: LONG.text, name: LONG.name });
    const data = await call('list', { limit: 1 });
    eq(data.items[0].text, LONG.text);
  });

  /* ---------- list ---------- */
  t.test('list：按时间倒序，limit 夹取生效', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    for (let i = 0; i < 5; i++) await call('submit', { text: `第 ${i} 条` });
    const data = await call('list', { limit: 3 });
    eq(data.total, 5);
    eq(data.items.length, 3);
    eq(data.items[0].text, '第 4 条', '应该是最新一条在最前');
    const clamped = await call('list', { limit: 9999 });
    eq(clamped.items.length, 5, 'limit 应被夹到 200 以内而不是报错');
  });

  /* ---------- configure / state ---------- */
  t.test('configure：非法地址拒绝', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    await throws(() => call('configure', { endpoint: 'ftp://x' }), 'http');
    await throws(() => call('configure', { asrEndpoint: '不是地址' }), 'http');
  });

  t.test('configure：令牌写入 secrets，clear 后清空', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    await call('configure', { endpoint: 'https://example.com/fb', token: 'tk' });
    eq(s.secrets.get('uploadToken'), 'tk');
    ok(!JSON.stringify([...s.settings.entries()]).includes('tk'), '令牌不该进 settings');
    await call('configure', { clearToken: true });
    eq(s.secrets.has('uploadToken'), false);
  });

  t.test('configure：钉钉字段落 settings，凭证落 secrets', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    await call('configure', {
      dtBaseId: 'B1',
      dtSheet: 'S1',
      dtOperatorId: 'U1',
      dtDeptId: '1059483651',
      dtVersion: 'v0.6.0',
      dtAppKey: 'key-abc',
      dtAppSecret: 'sec-xyz',
      dtAppendEnv: false,
    });
    eq(s.settings.get('dtBaseId'), 'B1');
    eq(s.settings.get('dtAppendEnv'), '0');
    eq(s.secrets.get('dtAppSecret'), 'sec-xyz');
    ok(!JSON.stringify([...s.settings.entries()]).includes('sec-xyz'), 'appSecret 不该进 settings');

    const data = await call('state');
    eq(data.dingtalk.enabled, true);
    eq(data.dingtalk.hasAppSecret, true);
    eq(data.dingtalk.appendEnv, false);
  });

  t.test('state：未配置时明确为未启用，不内置目标表', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    const data = await call('state');
    eq(data.dingtalk.enabled, false);
    eq(data.dingtalk.baseId, '', 'Base 应由用户配置，不内置环境配置');
    eq(data.dingtalk.sheet, '');
    eq(data.dingtalk.view, '');
    eq(data.endpoint, '', '收集接口应由用户配置');
    eq(data.pluginVersion, '0.3.0');
    ok(data.env.label, '应带出系统版本');
  });

  /* ---------- feed ---------- */
  t.test('feed：无凭证时只给本机记录，并说明原因', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    for (const row of FIXTURE.rows.slice(0, 3)) {
      await call('submit', { type: row.type, text: row.text, name: row.name, dept: row.dept });
    }
    const data = await call('feed', {});
    eq(data.source, 'local');
    eq(data.items.length, 3);
    contains(data.note, '未配置');
    eq(data.items[0].status, 'todo');
    ok(data.items[0].key, '每条都要有稳定 key');
  });

  t.test('feed：本机记录能正确切出部门简称与时间', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    const row = FIXTURE.rows.find((r) => r.dept.includes('-'));
    await call('submit', { type: row.type, text: row.text, name: row.name, dept: row.dept });
    const data = await call('feed', {});
    eq(data.items[0].dept, row.dept);
    eq(data.items[0].deptShort, row.dept.split('-').pop());
    ok(data.items[0].ts > 0, '时间戳应解析成功');
  });

  t.test('feed：每条都有短码，按提交先后编号且每次算出来一样', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    await call('submit', { type: '使用BUG', text: '第一条' });
    await call('submit', { type: '需求建议', text: '第二条' });
    await call('submit', { type: '使用BUG', text: '第三条' });

    const a = await call('feed', {});
    // 最新在上，所以编号是倒着出现的
    eq(a.items.map((x) => x.code).join(','), 'BUG-0003,REQ-0002,BUG-0001', '短码应按提交先后编号');
    eq(a.items.map((x) => x.seq).join(','), '3,2,1');

    const b = await call('feed', {});
    eq(b.items.map((x) => x.code).join(','), a.items.map((x) => x.code).join(','), '同一批数据两次拉取编号必须一致');

    // 新提交只往后排，老记录的号不动
    await call('submit', { type: '使用咨询', text: '第四条' });
    const c = await call('feed', {});
    eq(c.items[0].code, 'ASK-0004');
    eq(c.items.slice(1).map((x) => x.code).join(','), 'BUG-0003,REQ-0002,BUG-0001', '新增不该改动老编号');
  });

  t.test('feed：短码格式统一，四类各有前缀', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    for (const type of ['需求建议', '使用BUG', '使用咨询', '其他']) {
      await call('submit', { type, text: `一条${type}` });
    }
    const data = await call('feed', {});
    const codes = data.items.map((x) => x.code);
    codes.forEach((c) => ok(/^(REQ|BUG|ASK|OTH|FB)-\d{4}$/.test(c), `短码格式不对：${c}`));
    eq(codes.join(','), 'OTH-0004,ASK-0003,BUG-0002,REQ-0001');
    ok(codes.every((c) => c.length <= 8), '短码不该超过 8 个字符');
  });

  /* ---------- setState ---------- */
  t.test('setState：无表格配置时只存本机，且 feed 能读回', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    await call('submit', { text: '待推进的一条' });
    const before = await call('feed', {});
    const key = before.items[0].key;

    const r = await call('setState', { key, status: 'doing' });
    eq(r.local, true);
    eq(r.synced, false);
    contains(r.note, '本机');

    const after = await call('feed', {});
    eq(after.items[0].status, 'doing');
  });

  t.test('setState：非法 status 回落待处理，缺 key 直接拒绝', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    await call('submit', { text: 'x' });
    const data = await call('feed', {});
    const key = data.items[0].key;
    await call('setState', { key, status: '不存在的状态' });
    const after = await call('feed', {});
    eq(after.items[0].status, 'todo');
    await throws(() => call('setState', { status: 'todo' }), '缺少记录标识');
  });

  t.test('transcribe：没配接口时明确报错', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    await throws(() => call('transcribe', { audio: 'AAAA' }), '未配置语音识别接口');
  });

  t.test('transcribe：空音频拒绝', async () => {
    const s = await makeScope();
    const { call } = await boot(s.scope);
    await call('configure', { asrEndpoint: 'https://example.com/asr' });
    await throws(() => call('transcribe', { audio: '' }), '没有收到录音');
  });


  /* ---------- 钉钉授权 ---------- */
  t.test('钉钉授权：设备码登录、状态校验与身份回填', async () => {
    if (process.platform === 'win32') return;
    const fakeRoot = await mkdtemp(join(tmpdir(), 'fb-dws-'));
    const dataDir = await mkdtemp(join(tmpdir(), 'fb-auth-'));
    const calls = join(fakeRoot, 'calls.log');
    const oldRuntime = process.env.WORKSTUDIO_DWS_RUNTIME_DIR;
    let auth;
    try {
      const script = `#!/usr/bin/env node
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
const has = (name) => args.includes(name);
if (has('login')) {
  writeFileSync(${JSON.stringify(calls + '.loggedin')}, '1');
  process.stderr.write('请打开 https://login.dingtalk.com/oauth2/device/verify.htm?user_code=TEST-CODE\\n');
  process.stdout.write(JSON.stringify({ success: true, token_valid: true, corp_id: 'ding-test', user_id: 'user-1', user_name: '测试用户', corp_name: '测试公司' }));
  setTimeout(() => {}, 300);
} else if (has('status')) {
  const valid = existsSync(${JSON.stringify(calls + '.loggedin')});
  process.stdout.write(JSON.stringify({ success: valid, token_valid: valid, corp_id: 'ding-test', user_id: 'user-1', user_name: '测试用户', corp_name: '测试公司' }));
} else if (has('get-self')) {
  process.stdout.write(JSON.stringify({ success: true, result: [{ orgEmployeeModel: { orgUserName: '测试用户', depts: [{ deptName: '研发部' }], orgName: '测试公司', userId: 'user-1' } }] }));
} else {
  process.stdout.write('{"success":true}');
}
`;
      const binary = join(fakeRoot, 'dws');
      await writeFile(binary, script);
      await chmod(binary, 0o700);
      process.env.WORKSTUDIO_DWS_RUNTIME_DIR = fakeRoot;

      const identities = [];
      auth = new DingTalkAuth(dataDir, { onIdentity: (identity) => identities.push(identity) });
      const started = await auth.begin();
      eq(started.type, 'waiting', '授权启动后应进入等待确认');
      eq(started.authorizationUrl.includes('user_code=TEST-CODE'), true, '应返回设备码授权链接');

      let done;
      for (let i = 0; i < 100; i += 1) {
        done = await auth.status();
        if (done.type === 'ready' || done.type === 'failed') break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      eq(done.type, 'ready', done.message || '授权应在登录完成后就绪');
      eq(done.profile, 'ding-test:user-1');
      eq(done.name, '测试用户');
      eq(done.dept, '研发部');
      eq(identities.length, 1, '身份回调应触发一次');
      eq(identities[0].org, '测试公司');

      const log = await readFile(calls, 'utf8');
      ok(log.includes('"login"'), '应调用 auth login');
      ok(log.includes('"status"'), '应调用 auth status 校验');
      ok(log.includes('"get-self"'), '应调用 contact user get-self');

      const loggedOut = await auth.logout();
      eq(loggedOut.type, 'idle', '退出授权后应为未授权');
      eq(loggedOut.name, '', '退出授权后应清空姓名');
      eq(loggedOut.profile, '', '退出授权后应清空 profile');
    } finally {
      auth?.dispose();
      if (oldRuntime === undefined) delete process.env.WORKSTUDIO_DWS_RUNTIME_DIR;
      else process.env.WORKSTUDIO_DWS_RUNTIME_DIR = oldRuntime;
      await rm(fakeRoot, { recursive: true, force: true });
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  /* ---------- 直接写反馈表 ---------- */
  t.test('直写：消息 ID 已存在时幂等返回，不重复追加', async () => {
    const calls = [];
    const auth = {
      snapshot: () => ({ name: '', dept: '' }),
      call: async (args) => {
        calls.push(args);
        return { success: true, data: { cells: [[...Array(10).fill(''), 'DUP-ID', '', '']], rowIndices: [7] } };
      },
    };
    const result = await appendFeedback(auth, FEEDBACK_TABLE, { id: 'DUP-ID', type: '使用BUG', text: '重复记录' }, []);
    eq(result.duplicate, true);
    eq(result.row, 7);
    eq(calls.length, 1, '重复时只读表，不应追加');
  });

  t.test('直写：授权后追加一行并返回行号', async () => {
    const calls = [];
    const auth = {
      snapshot: () => ({ name: '授权用户', dept: '授权部门' }),
      call: async (args) => {
        calls.push(args);
        if (args[0] === 'sheet' && args[1] === 'append') return { success: true, a1Notation: '反馈群问题记录清单!C9:M9' };
        return { success: true, data: { cells: [], rowIndices: [] } };
      },
    };
    const result = await appendFeedback(auth, FEEDBACK_TABLE, { id: 'NEW-ID', type: '需求建议', text: '直接写表', at: '2026-12-24 15:00:00' }, []);
    eq(result.written, true);
    eq(result.duplicate, false);
    eq(result.row, 9);
    eq(result.images, 0);
    const append = calls.find((args) => args[1] === 'append');
    const argsText = append.map((arg) => String(arg)).join('\n');
    ok(argsText.includes('NEW-ID'), '追加内容应带消息 ID');
    ok(argsText.includes('授权用户'), '应使用授权身份填充姓名');
    ok(argsText.includes('授权部门'), '应使用授权身份填充部门');
  });

  return t.run();
}
