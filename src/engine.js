/**
 * feedback-board 插件引擎。
 *
 * 运行在宿主主进程，做五件事：
 *   1. 采集运行环境（系统版本、架构、运行时版本），随反馈一起留档；
 *   2. 把反馈落盘到插件私有目录（离线可用、不丢数据）；
 *   3. 可选地把反馈 POST 到用户配置的收集接口；
 *   4. 可选地通过钉钉开放平台 Notable API 写进 AI 表格（含截图附件）；
 *   5. 把语音录音转成文字（转发到插件自己配置的识别接口）。
 *
 * 不读写宿主业务文件或其他应用数据；所有接口地址、令牌、身份默认值都来自
 * 插件设置/密钥存储，包内不内置环境配置或凭证。
 * 截图与录音都走页面签发的不透明 token。
 */
import { definePlugin } from '@work-studio/sdk';
import { mkdir, appendFile, readFile, writeFile, stat } from 'node:fs/promises';
import { join, extname } from 'node:path';
import os from 'node:os';
import { DingTalkAuth } from './dingtalk.js';
import { appendFeedback, FEEDBACK_TABLE } from './feedback-table.js';

const PLUGIN_ID = 'feedback-board';
/** 插件自身版本：随包发布，不依赖宿主私有版本号。 */
const PLUGIN_VERSION = '0.3.0';
/** 反馈类型：与清单里的单选选项一一对应。 */
const TYPES = ['需求建议', '使用BUG', '使用咨询', '其他'];
const DEFAULT_TYPE = '使用BUG';
const OUTBOX = 'feedback.jsonl';
const SHOT_DIR = 'shots';

/** 钉钉开放平台：AI 表格走 Notable API，凭证是企业内部应用的 appKey / appSecret。 */
const DT_TOKEN_URL = 'https://api.dingtalk.com/v1.0/oauth2/accessToken';
const DT_NOTABLE = 'https://api.dingtalk.com/v1.0/notable';
const DT_RESOURCE = 'https://api.dingtalk.com/v1.0/doc/docs/resources';

/**
 * 目标表的列名。与「WorkStudio 插件反馈 → 修改意见」保持一致；
 * 换表时改这里即可，其余逻辑不用动。
 */
const DT_FIELDS = {
  id: '消息 ID',
  plugin: '插件',
  type: '类型',
  name: '反馈人',
  dept: '部门',
  at: '提交时间',
  version: '版本',
  text: '反馈描述',
  shot: '图片和附件',
};

/** 群自定义机器人：只发消息，不参与收录。 */
const DT_ROBOT = 'https://oapi.dingtalk.com/robot/send';

/** 「修改意见」表里的处理状态列（表里没有这一列时，进度只存本机）。 */
const DT_FIELD_STATE = '处理状态';
/** 旧列，只做展示兜底。 */
const DT_FIELD_STATE_OLD = '附件关联状态';
const FEED_CACHE = 'feed.json';

/** 处理状态：todo / doing / done ↔ 表格里的中文单选值。 */
const STATUS_LABEL = { todo: '待处理', doing: '处理中', done: '已解决' };
const STATUS_KEYS = Object.keys(STATUS_LABEL);

function normStatus(v) {
  const s = str(v);
  if (!s) return '';
  if (s === '待处理' || s === '未处理' || s === 'todo') return 'todo';
  if (s === '处理中' || s === 'doing') return 'doing';
  if (s === '已解决' || s === 'done' || s === '已完成') return 'done';
  return '';
}

/** activate 注入的 scope；deactivate 后失效。 */
let scope = null;
let systemCache = null;
/** accessToken 缓存（钉钉给 2 小时有效，提前 5 分钟换新）。 */
let tokenCache = { key: '', token: '', exp: 0 };
/** 本插件自己的钉钉授权客户端；与其它插件互不共享。 */
let authClient = null;

function need() {
  if (!scope) throw new Error('插件尚未激活');
  return scope;
}

function getAuth() {
  const s = need();
  if (!authClient) {
    authClient = new DingTalkAuth(s.dataDir, {
      async onIdentity(identity) {
        const patch = {};
        if (identity.name) patch.profileName = identity.name;
        if (identity.dept) patch.profileDept = identity.dept;
        if (Object.keys(patch).length) s.settings.set(patch);
      },
    });
  }
  return authClient;
}

function shotsDir() {
  return join(need().dataDir, SHOT_DIR);
}

function outboxPath() {
  return join(need().dataDir, OUTBOX);
}

function stamp(d = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function localTime(d = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function msgOf(error) {
  return String(error && error.message ? error.message : error).slice(0, 300);
}

/**
 * 系统版本：node 的 os 只能给内核版本（Darwin 23.x），
 * macOS 优先用 Electron 提供的系统产品版本；Windows 用 build 号区分 10 / 11。
 */
function systemInfo() {
  if (systemCache) return systemCache;

  const platform = process.platform;
  const arch = process.arch;
  const release = os.release();
  let name = platform;
  let version = release;

  if (platform === 'darwin') {
    name = 'macOS';
    let product = '';
    try {
      // Electron 主进程提供系统产品版本；纯 Node 测试环境回退到内核版本。
      product = typeof process.getSystemVersion === 'function' ? process.getSystemVersion() : '';
    } catch {
      product = '';
    }
    version = product || release;
  } else if (platform === 'win32') {
    const build = Number(release.split('.')[2] || 0);
    name = build >= 22000 ? 'Windows 11' : 'Windows 10';
    version = release;
  } else if (platform === 'linux') {
    name = 'Linux';
  }

  systemCache = {
    label: `${name} ${version}`,
    name,
    version,
    release,
    arch,
    // Electron 里 process.versions.electron 存在；纯 Node 环境留空。
    runtime: {
      electron: process.versions.electron || '',
      chrome: process.versions.chrome || '',
      node: process.versions.node || '',
    },
  };
  return systemCache;
}

/** 一条反馈最多带几张截图。 */
const MAX_SHOTS = 6;

/** 页面可能传 shots 数组，也可能只传老的 shot 单值，统一成去重后的令牌列表。 */
function listOf(value) {
  if (Array.isArray(value)) return value.map((v) => str(v)).filter(Boolean);
  const raw = str(value);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((v) => str(v)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function shotTokens(input) {
  const list = listOf(input && input.shots);
  const one = str(input && input.shot);
  const tokens = [...list, one].filter(Boolean);
  return [...new Set(tokens)].slice(0, MAX_SHOTS);
}

/** 把页面 fileToken 的截图复制到插件目录；返回相对文件名。 */
async function keepShot(token) {
  const resolved = need().files.resolveInput(token);
  if (!resolved) throw new Error('截图令牌无效');
  const info = await stat(resolved).catch(() => null);
  if (!info || !info.isFile()) throw new Error('截图文件不可读');
  if (info.size > 12 * 1024 * 1024) throw new Error('截图超过 12MB');

  const ext = (extname(resolved) || '.png').toLowerCase();
  const name = `${stamp()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
  const bytes = await readFile(resolved);
  await writeFile(join(shotsDir(), name), bytes);
  return name;
}

async function readAll() {
  const text = await readFile(outboxPath(), 'utf-8').catch(() => '');
  return text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function collectEndpoint() {
  return str(need().settings.get('endpoint', ''));
}

async function collectToken() {
  return need().secrets.get('uploadToken').catch(() => null);
}

/** 可选上报：失败不影响本地落盘，只在结果里回报。 */
async function upload(record, shots) {
  const endpoint = collectEndpoint();
  if (!endpoint) return { uploaded: false, reason: '未配置收集接口' };
  const token = await collectToken();
  const list = (shots || []).map((s) => ({ name: s.name, mime: s.mime, data: s.bytes.toString('base64') }));
  // shot 是单张时代的老字段，保留一份，接收集接口的老服务端不至于断
  const payload = { ...record, shot: list[0] || null, shots: list };

  const controller = new AbortController();
  // 服务端要上传多张截图再写行，8 秒不够
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const raw = await res.text();
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      data = null;
    }
    if (!res.ok || (data && data.ok === false)) {
      return { uploaded: false, reason: (data && data.error) || `接口返回 ${res.status}` };
    }
    return { uploaded: true, reason: '', collector: data && data.written ? data : null };
  } catch (error) {
    return { uploaded: false, reason: controller.signal.aborted ? '接口超时' : msgOf(error) };
  } finally {
    clearTimeout(timer);
  }
}

function collectorItem(it) {
  const at = str(it.at);
  const dept = str(it.dept);
  const attachment = toText(it.attachment);
  return {
    id: str(it.id),
    key: str(it.id),
    recordId: '',
    type: str(it.type),
    plugin: 'WorkStudio',
    version: str(it.version),
    text: str(it.text),
    env: '',
    name: str(it.name),
    dept,
    deptShort: dept.split('-').pop(),
    at,
    ts: parseTime(at),
    status: normStatus(it.status),
    state: '',
    shots: attachment ? [{ name: attachment, url: '', resourceId: '' }] : [],
  };
}

async function collectorList(limit) {
  const base = collectEndpoint();
  if (!base) throw new Error('未配置收集接口');
  const url = new URL(base);
  url.pathname = '/api/feedback';
  url.search = `?limit=${encodeURIComponent(String(limit))}`;
  const token = await collectToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, {
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}) },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`收集服务返回 ${res.status}`);
    const data = await res.json();
    if (!data || data.ok === false || !Array.isArray(data.items)) throw new Error('收集服务返回格式异常');
    return { table: data.table || '反馈群问题记录清单', items: data.items, total: data.total || data.items.length };
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- 钉钉 AI 表格（Notable OpenAPI） ---------------- */

/** 读取插件里的钉钉写入配置（凭证在 secrets，不在这里）。 */
function dtConfig() {
  const s = need();
  return {
    baseId: str(s.settings.get('dtBaseId', '')),
    sheet: str(s.settings.get('dtSheet', '')),
    view: str(s.settings.get('dtViewId', '')),
    operatorId: str(s.settings.get('dtOperatorId', '')),
    deptId: str(s.settings.get('dtDeptId', '')),
    // 留空 = 使用插件自身版本；填了就用填的（临时覆写）
    version: str(s.settings.get('dtVersion', '')),
    pluginName: str(s.settings.get('dtPluginName', '')) || 'WorkStudio',
    appendEnv: str(s.settings.get('dtAppendEnv', '1')) === '1',
  };
}

async function dtCreds() {
  const s = need();
  const appKey = str(await s.secrets.get('dtAppKey').catch(() => null));
  const appSecret = str(await s.secrets.get('dtAppSecret').catch(() => null));
  return { appKey, appSecret };
}

async function dtReady() {
  const cfg = dtConfig();
  if (!cfg.baseId || !cfg.sheet || !cfg.operatorId) return false;
  const { appKey, appSecret } = await dtCreds();
  return Boolean(appKey && appSecret);
}

/** 带超时的 fetch，把钉钉的 message / code 提炼成一句可读错误。 */
async function dtFetch(url, options, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const raw = await res.text();
    let json = null;
    try {
      json = raw ? JSON.parse(raw) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const hint =
        (json && (json.message || json.errorMsg || json.errmsg || json.code || json.errcode)) || `HTTP ${res.status}`;
      const error = new Error(String(hint).slice(0, 240));
      error.status = res.status;
      throw error;
    }
    return json || {};
  } catch (error) {
    if (controller.signal.aborted) throw new Error('钉钉接口超时');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function dtHeaders(token) {
  return { 'content-type': 'application/json', 'x-acs-dingtalk-access-token': token };
}

/** 用企业内部应用凭证换 accessToken。 */
async function dtAccessToken(force = false) {
  const { appKey, appSecret } = await dtCreds();
  if (!appKey || !appSecret) throw new Error('未配置钉钉应用 appKey / appSecret');

  const key = `${appKey}:${appSecret.slice(-6)}`;
  if (!force && tokenCache.token && tokenCache.key === key && Date.now() < tokenCache.exp) return tokenCache.token;

  const json = await dtFetch(
    DT_TOKEN_URL,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ appKey, appSecret }) },
    10000,
  );
  const token = str(json.accessToken) || str(json.access_token);
  if (!token) throw new Error('换取 accessToken 失败：返回里没有 token');
  const ttl = Number(json.expireIn || json.expiresIn || 7200);
  tokenCache = { key, token, exp: Date.now() + Math.max(ttl - 300, 60) * 1000 };
  return token;
}

/**
 * 上传截图：先申请上传地址 → PUT 文件 → 返回可直接写进附件字段的对象数组。
 * 权限要求「企业存储文件读权限」。
 */
async function dtUploadShot(cfg, token, bytes, mime) {
  const ext = /jpeg|jpg/i.test(mime) ? 'jpg' : /gif/i.test(mime) ? 'gif' : /webp/i.test(mime) ? 'webp' : 'png';
  const resourceName = `feedback-${stamp()}-${Math.random().toString(36).slice(2, 6)}.${ext}`;

  const info = await dtFetch(
    `${DT_RESOURCE}/${encodeURIComponent(cfg.baseId)}/uploadInfos/query?operatorId=${encodeURIComponent(cfg.operatorId)}`,
    {
      method: 'POST',
      headers: dtHeaders(token),
      body: JSON.stringify({ size: bytes.length, mediaType: mime, resourceName }),
    },
    12000,
  );
  const detail = info.result || info;
  if (!detail || !detail.uploadUrl) throw new Error('没拿到附件上传地址');

  const put = await fetch(detail.uploadUrl, { method: 'PUT', headers: { 'content-type': mime }, body: bytes });
  if (!put.ok) throw new Error(`附件上传失败 ${put.status}`);

  return [
    {
      filename: resourceName,
      size: bytes.length,
      type: mime,
      url: detail.resourceUrl,
      resourceId: detail.resourceId,
    },
  ];
}

/** 组装一行记录的字段值。 */

/** 写进「版本」列的值：配了就用配的，没配用插件自身版本。 */
function versionForRow(cfg) {
  return cfg.version || PLUGIN_VERSION;
}

function dtFields(record, cfg, attach) {
  const extra = [];
  if (cfg.appendEnv) extra.push(`环境：${record.system}`);
  if (record.dept) extra.push(`部门：${record.dept}`);
  const text = extra.length ? `${record.text}\n\n— ${extra.join(' · ')}` : record.text;

  const fields = {
    [DT_FIELDS.id]: record.id,
    [DT_FIELDS.plugin]: cfg.pluginName,
    [DT_FIELDS.type]: record.type,
    [DT_FIELDS.name]: record.name || '',
    [DT_FIELDS.at]: record.at,
    [DT_FIELDS.version]: cfg.version,
    [DT_FIELDS.text]: text,
  };
  // 「部门」是部门类型字段，只认 deptId；没配就跳过，避免整条写失败。
  if (cfg.deptId) fields[DT_FIELDS.dept] = [{ deptId: cfg.deptId }];
  if (attach && attach.length) fields[DT_FIELDS.shot] = attach;
  return fields;
}

async function dtCreateRecord(cfg, token, fields) {
  const url =
    `${DT_NOTABLE}/bases/${encodeURIComponent(cfg.baseId)}/sheets/${encodeURIComponent(cfg.sheet)}/records` +
    `?operatorId=${encodeURIComponent(cfg.operatorId)}`;
  const json = await dtFetch(url, { method: 'POST', headers: dtHeaders(token), body: JSON.stringify({ records: [{ fields }] }) }, 15000);
  const created = (json.records && json.records[0]) || (json.value && json.value[0]) || {};
  return str(created.id) || str(json.id);
}

/** 写一条反馈到钉钉表格；任何失败都只回报，不打断本地落盘。 */
async function dtSubmit(record, shots) {
  if (!(await dtReady())) return { written: false, note: '未配置钉钉表格' };

  const cfg = dtConfig();
  cfg.version = versionForRow(cfg);
  let token = '';
  try {
    token = await dtAccessToken();
  } catch (error) {
    return { written: false, note: `取 token 失败：${msgOf(error)}` };
  }

  // 多张截图逐张上传，能传几张算几张；附件列本身就是数组
  const attach = [];
  let shotNote = '';
  for (const shot of shots || []) {
    if (!shot || !shot.bytes || !shot.bytes.length) continue;
    try {
      // dtUploadShot 返回的是数组（一张一个），这里摊平收集
      const uploaded = await dtUploadShot(cfg, token, shot.bytes, shot.mime);
      if (Array.isArray(uploaded)) attach.push(...uploaded);
      else if (uploaded) attach.push(uploaded);
    } catch (error) {
      shotNote = `有截图未写入（${msgOf(error)}）`;
    }
  }

  try {
    const id = await dtCreateRecord(cfg, token, dtFields(record, cfg, attach.length ? attach : null));
    return { written: true, recordId: id, note: shotNote };
  } catch (error) {
    // 带附件失败时，去掉附件再试一次：正文比截图重要。
    if (attach.length) {
      try {
        const id = await dtCreateRecord(cfg, token, dtFields(record, cfg, null));
        return { written: true, recordId: id, note: `截图未写入（${msgOf(error)}）` };
      } catch (inner) {
        return { written: false, note: msgOf(inner) };
      }
    }
    return { written: false, note: msgOf(error) };
  }
}

/* ---------------- 群通知：让群里的人看见，但不触发收录机器人 ---------------- */

/** 群机器人 webhook 存在 secrets 里，不落明文设置。 */
async function dtWebhook() {
  const s = need();
  return str(await s.secrets.get('dtWebhook').catch(() => null));
}

const NOTIFY_MAX = 300;

/** 通知正文：一眼能看完，细节回表里看。 */
function notifyBody(record, cfg) {
  const link = `https://alidocs.dingtalk.com/i/nodes/${encodeURIComponent(cfg.baseId)}`;
  const who = record.name ? (record.dept ? `${record.name}（${record.dept}）` : record.name) : '匿名提交';
  const text = record.text.length > NOTIFY_MAX ? `${record.text.slice(0, NOTIFY_MAX)}…` : record.text;
  const quoted = text.split('\n').map((line) => `> ${line}`);
  const shotCount = Array.isArray(record.shots) ? record.shots.length : 0;
  const lines = [
    `### 新反馈 · ${record.type}`,
    '',
    `- 提交人：${who}`,
    `- 时间：${record.at}`,
    `- 环境：${record.system}`,
    ...(shotCount ? [`- 截图：${shotCount} 张`] : []),
    '',
    ...quoted,
    '',
    `[到 AI 表格里看这条 →](${link})`,
  ];
  const head = record.text.split('\n')[0].trim().slice(0, 24);
  return { title: `${record.type}｜${head}`, text: lines.join('\n') };
}

/**
 * 往群里推一条「已收录」通知。
 * 只发消息、**不 @ 任何人**：收录机器人靠「被 @」触发，不 @ 它就不会二次收录。
 */
async function dtNotify(record, cfg) {
  const hook = await dtWebhook();
  if (!hook) return { sent: false, note: '未配置群通知' };

  const body = notifyBody(record, cfg);
  const payload = {
    msgtype: 'markdown',
    markdown: { title: body.title, text: body.text },
    at: { isAtAll: false },
  };

  try {
    const res = await fetch(hook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const raw = await res.text();
    let json = null;
    try {
      json = JSON.parse(raw);
    } catch {
      json = null;
    }
    const code = json && typeof json.errcode === 'number' ? json.errcode : res.ok ? 0 : res.status;
    if (code !== 0) {
      const why = (json && json.errmsg) || raw.slice(0, 80) || `HTTP ${res.status}`;
      return { sent: false, note: `群通知失败：${why}` };
    }
    return { sent: true, note: '' };
  } catch (error) {
    return { sent: false, note: `群通知失败：${msgOf(error)}` };
  }
}

/* ---------------- 看板数据：把表格记录归一化成前端要的形状 ---------------- */

async function readJSON(path) {
  try {
    return JSON.parse(await readFile(path, 'utf-8'));
  } catch {
    return null;
  }
}

/** 与钉钉视图保持一致：按提交时间倒序，时间缺失的沉底。 */
function byTimeDesc(items) {
  return items.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
}

/** 类型 → 短码前缀。群里机器人回执用的是 `BUG-0012` 这种形式。 */
const CODE_PREFIX = { 需求建议: 'REQ', 使用BUG: 'BUG', 使用咨询: 'ASK', 其他: 'OTH' };

/** 全局流水号：按提交时间从早到晚，第 12 条就是 `xxx-0012`。 */
function shortCode(type, n) {
  return `${CODE_PREFIX[str(type)] || 'FB'}-${String(n).padStart(4, '0')}`;
}

/**
 * 给每条补一个稳定短码。
 * 按提交时间升序编号，所以同一批数据每次算出来都一样、
 * 老记录的号也不会因为新增反馈而变；长 msgId 只留在 hover 提示里。
 */
function withCodes(items) {
  const order = items.map((it, i) => i).sort((a, b) => (items[a].ts || 0) - (items[b].ts || 0) || a - b);
  const out = items.slice();
  order.forEach((idx, n) => {
    out[idx] = { ...out[idx], code: shortCode(out[idx].type, n + 1), seq: n + 1 };
  });
  return out;
}

/** 字段值可能是字符串、数字、数组或 {name,text} 对象，统一转成可读文本。 */
function toText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map(toText).filter(Boolean).join('、');
  if (typeof v === 'object') return str(v.name) || str(v.text) || str(v.deptName) || '';
  return '';
}

/** 部门列是部门类型，读回来可能是 [{deptId,name}]。 */
function deptText(v) {
  if (Array.isArray(v)) {
    const names = v.map((x) => str(x && (x.name || x.deptName)) || str(x && x.deptId)).filter(Boolean);
    return names.join('、');
  }
  return str(v);
}

/** 附件列读回来是 [{filename,size,type,url,resourceId}]。 */
function shotList(v) {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => {
      if (typeof x === 'string') return { name: x, url: '', resourceId: '' };
      return {
        name: str(x && (x.filename || x.name)),
        url: str(x && x.url),
        resourceId: str(x && x.resourceId),
      };
    })
    .filter((s) => s.name || s.url);
}

function parseTime(at) {
  const t = Date.parse(String(at || '').replace(/-/g, '/'));
  return Number.isFinite(t) ? t : 0;
}

/** 表格一行 → 看板一张卡。 */
function feedItem(rec) {
  const f = (rec && rec.fields) || {};
  const raw = toText(f[DT_FIELDS.text]);
  let text = raw;
  let env = '';
  let deptTail = '';

  // 提交时会在描述末尾追加「— 环境：… · 部门：…」，读的时候拆出来单独展示
  const tail = raw.match(/\n\n—\s*([\s\S]+)$/);
  if (tail) {
    text = raw.slice(0, tail.index).trim();
    tail[1].split('·').forEach((part) => {
      const s = part.trim();
      if (/^环境[：:]/.test(s)) env = s.replace(/^环境[：:]\s*/, '');
      else if (/^部门[：:]/.test(s)) deptTail = s.replace(/^部门[：:]\s*/, '');
    });
  }

  const at = toText(f[DT_FIELDS.at]);
  // 部门列读回来往往只有 deptId，可读名称在描述尾巴里，优先用后者
  const dept = deptTail || deptText(f[DT_FIELDS.dept]);
  const recordId = str(rec && rec.id);
  return {
    id: toText(f[DT_FIELDS.id]) || recordId,
    key: recordId || toText(f[DT_FIELDS.id]),
    recordId,
    type: toText(f[DT_FIELDS.type]),
    plugin: toText(f[DT_FIELDS.plugin]),
    version: toText(f[DT_FIELDS.version]),
    text,
    env,
    name: toText(f[DT_FIELDS.name]),
    dept,
    deptShort: dept.split('-').pop(),
    at,
    ts: parseTime(at),
    status: normStatus(f[DT_FIELD_STATE]),
    state: toText(f[DT_FIELD_STATE_OLD]),
    shots: shotList(f[DT_FIELDS.shot]),
  };
}

/** 本机收件箱一条 → 同样的形状，供没配凭证时降级展示。 */
function localItem(rec) {
  const type = str(rec.type);
  // 老记录只有单个 shot，新记录是 shots 数组；统一成数组给页面用
  const shotNames = Array.isArray(rec.shots) && rec.shots.length ? rec.shots : rec.shot ? [rec.shot] : [];
  return {
    id: str(rec.id),
    key: str(rec.id),
    recordId: '',
    type,
    plugin: 'WorkStudio',
    version: '',
    text: str(rec.text),
    env: str(rec.system),
    name: str(rec.name),
    dept: str(rec.dept),
    deptShort: str(rec.dept).split('-').pop(),
    at: str(rec.at),
    ts: parseTime(rec.at),
    status: normStatus(rec.status),
    state: '',
    shots: shotNames.map((name) => ({ name, url: '', resourceId: '' })),
  };
}

/** 本地进度：表里没有「处理状态」列时，拖拽结果只存在本机。 */
async function readStatusMap() {
  const raw = str(need().settings.get('feedStatus', ''));
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return {};
  }
}

async function writeStatusMap(map) {
  need().settings.set({ feedStatus: JSON.stringify(map) });
}

async function dtUpdateRecord(cfg, token, recordId, fields) {
  const url =
    `${DT_NOTABLE}/bases/${encodeURIComponent(cfg.baseId)}/sheets/${encodeURIComponent(cfg.sheet)}/records` +
    `?operatorId=${encodeURIComponent(cfg.operatorId)}`;
  return dtFetch(
    url,
    { method: 'PUT', headers: dtHeaders(token), body: JSON.stringify({ records: [{ id: recordId, fields }] }) },
    15000,
  );
}

/** 分页拉全表（每页 100，最多 8 页）。 */
async function dtListRecords(cfg, token, limit) {
  const url =
    `${DT_NOTABLE}/bases/${encodeURIComponent(cfg.baseId)}/sheets/${encodeURIComponent(cfg.sheet)}/records/list` +
    `?operatorId=${encodeURIComponent(cfg.operatorId)}`;
  const out = [];
  let nextToken = '';

  for (let page = 0; page < 8; page++) {
    const body = { maxResults: 100 };
    if (nextToken) body.nextToken = nextToken;
    const json = await dtFetch(url, { method: 'POST', headers: dtHeaders(token), body: JSON.stringify(body) }, 15000);
    const records = Array.isArray(json.records) ? json.records : [];
    out.push(...records);
    if (!json.hasMore || !json.nextToken || out.length >= limit) break;
    nextToken = json.nextToken;
  }
  return out.slice(0, limit);
}

function pickText(json) {
  if (!json || typeof json !== 'object') return '';
  const candidates = [
    json.text,
    json.transcript,
    json.result && json.result.text,
    json.data && json.data.text,
    json.data && json.data.result && json.data.result.text,
    json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content,
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/** 语音转写：OpenAI 兼容的 /audio/transcriptions 走 multipart，其余按 JSON base64 转发。 */
async function transcribe(input) {
  const s = need();
  const endpoint = str(s.settings.get('asrEndpoint', ''));
  if (!endpoint) throw new Error('未配置语音识别接口');

  const audio = str(input.audio);
  if (!audio) throw new Error('没有收到录音');
  const bytes = Buffer.from(audio, 'base64');
  if (!bytes.length) throw new Error('录音为空');
  if (bytes.length > 20 * 1024 * 1024) throw new Error('录音超过 20MB');

  const mime = str(input.mime) || 'audio/webm';
  const lang = str(input.lang) || 'zh-CN';
  const model = str(s.settings.get('asrModel', '')) || 'whisper-1';
  const token = (await s.secrets.get('asrToken').catch(() => null)) || '';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  const headers = token ? { authorization: `Bearer ${token}` } : {};

  try {
    let res;
    if (/audio\/transcription|\/v1\/audio/i.test(endpoint)) {
      const form = new FormData();
      form.append('file', new Blob([bytes], { type: mime }), 'voice.webm');
      form.append('model', model);
      if (lang) form.append('language', lang);
      res = await fetch(endpoint, { method: 'POST', headers, body: form, signal: controller.signal });
    } else {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ audio, mime, lang, model }),
        signal: controller.signal,
      });
    }

    const raw = await res.text();
    if (!res.ok) throw new Error(`识别接口返回 ${res.status}`);

    let text = '';
    try {
      text = pickText(JSON.parse(raw));
    } catch {
      text = raw.trim();
    }
    if (!text) throw new Error('识别结果为空');
    return { text, chars: text.length };
  } catch (error) {
    if (controller.signal.aborted) throw new Error('语音识别超时');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}


async function stateOf() {
  const s = need();
  const all = await readAll().catch(() => []);
  const token = await s.secrets.get('uploadToken').catch(() => null);
  const asrToken = await s.secrets.get('asrToken').catch(() => null);
  const cfg = dtConfig();
  const { appKey, appSecret } = await dtCreds();
  const webhook = await s.secrets.get('dtWebhook').catch(() => null);
  return {
    total: all.length,
    pending: all.filter((item) => !item.uploaded).length,
    endpoint: collectEndpoint(),
    hasToken: Boolean(token),
    asrEndpoint: str(s.settings.get('asrEndpoint', '')),
    asrModel: str(s.settings.get('asrModel', '')),
    hasAsrToken: Boolean(asrToken),
    shotCount: all.filter((item) => item.shot || (Array.isArray(item.shots) && item.shots.length)).length,
    profile: {
      name: str(s.settings.get('profileName', '')),
      dept: str(s.settings.get('profileDept', '')),
    },
    dingtalk: {
      enabled: Boolean(cfg.baseId && cfg.sheet && cfg.operatorId && appKey && appSecret),
      baseId: cfg.baseId,
      sheet: cfg.sheet,
      view: cfg.view,
      operatorId: cfg.operatorId,
      hasOperator: Boolean(cfg.operatorId),
      deptId: cfg.deptId,
      version: cfg.version,
      pluginName: cfg.pluginName,
      appendEnv: cfg.appendEnv,
      hasAppKey: Boolean(appKey),
      hasAppSecret: Boolean(appSecret),
      written: all.filter((item) => item.dt && item.dt.written).length,
      lastNote: (all.length && all[all.length - 1].dt && all[all.length - 1].dt.note) || '',
      hasWebhook: Boolean(webhook),
      notified: all.filter((item) => item.notify && item.notify.sent).length,
      lastNotifyNote: (all.length && all[all.length - 1].notify && all[all.length - 1].notify.note) || '',
    },
    env: systemInfo(),
    pluginVersion: PLUGIN_VERSION,
  };
}

const commands = {
  [`${PLUGIN_ID}.saveShot`]: {
    summary: '把页面粘贴的图片写入插件截图目录（剪贴板图片没有磁盘路径时使用）',
    args: {
      name: { type: 'string' },
      mime: { type: 'string' },
      data: { type: 'string', required: true },
    },
    async run(input) {
      const raw = str(input.data);
      if (!raw) throw new Error('截图内容为空');
      const bytes = Buffer.from(raw, 'base64');
      if (!bytes.length) throw new Error('截图内容为空');
      if (bytes.length > 12 * 1024 * 1024) throw new Error('截图超过 12MB');

      const mime = str(input.mime) || 'image/png';
      if (!/^image\//.test(mime)) throw new Error('只支持图片');
      const byMime = {
        'image/png': '.png',
        'image/jpeg': '.jpg',
        'image/webp': '.webp',
        'image/gif': '.gif',
      };
      const source = str(input.name);
      const sourceExt = extname(source).toLowerCase();
      const allowed = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
      const ext = allowed.has(sourceExt) ? sourceExt : byMime[mime] || '.png';
      const name = `${stamp()}-${Math.random().toString(36).slice(2, 8)}${ext}`;

      await mkdir(shotsDir(), { recursive: true });
      await writeFile(join(shotsDir(), name), bytes);
      return { name };
    },
  },

  [`${PLUGIN_ID}.submit`]: {
    summary: '提交一条需求或 BUG 反馈，写入本机收件箱并按需上报',
    args: {
      // 与反馈清单的单选项保持一致
      type: { enum: ['需求建议', '使用BUG', '使用咨询', '其他'], default: '使用BUG' },
      text: { type: 'string', required: true },
      name: { type: 'string' },
      dept: { type: 'string' },
      shot: { type: 'string' },
      // 多张截图：宿主参数校验不认 array，页面传 JSON 字符串；只传字符串的 shot 也还认得
      shots: { type: 'string' },
      // 页面已通过 saveShot 落盘的截图文件名（剪贴板图片走这里），JSON 字符串
      savedShots: { type: 'string' },
    },
    async run(input, ctx) {
      const text = str(input.text);
      if (!text) throw new Error('反馈内容不能为空');
      if (text.length > 4000) throw new Error('反馈内容超过 4000 字');

      const at = new Date();
      const system = systemInfo();

      // 截图可以多张：先收页面已经落盘的（剪贴板图片），再收宿主文件令牌。
      // 坏一张不影响其他张。
      const shots = [];
      const seenShotNames = new Set();
      for (const rawName of listOf(input.savedShots)) {
        const name = str(rawName);
        // 只接受 shots 目录下的纯文件名，挡掉路径穿越
        if (!name || name !== name.split(/[\\/]/).pop() || seenShotNames.has(name)) continue;
        try {
          const full = join(shotsDir(), name);
          const info = await stat(full);
          if (!info.isFile()) continue;
          if (info.size > 12 * 1024 * 1024) {
            ctx.log.warn(`截图超过 12MB：${name}`);
            continue;
          }
          const bytes = await readFile(full);
          const ext = extname(name).slice(1).toLowerCase();
          shots.push({
            name,
            mime: ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext || 'png'}`,
            bytes,
          });
          seenShotNames.add(name);
        } catch (error) {
          ctx.log.warn(`截图读取失败：${msgOf(error)}`);
        }
      }
      for (const token of shotTokens(input)) {
        try {
          const name = await keepShot(token);
          if (seenShotNames.has(name)) continue;
          const bytes = await readFile(join(shotsDir(), name));
          const ext = extname(name).slice(1).toLowerCase();
          shots.push({
            name,
            mime: ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext || 'png'}`,
            bytes,
          });
          seenShotNames.add(name);
        } catch (error) {
          ctx.log.warn(`截图保存失败：${msgOf(error)}`);
        }
      }

      const name = str(input.name);
      const dept = str(input.dept);
      // 填过一次就记住，下次自动带出（只在前端传了非空值时更新）
      const remembered = {};
      if (name) remembered.profileName = name;
      if (dept) remembered.profileDept = dept;
      if (Object.keys(remembered).length) need().settings.set(remembered);

      const record = {
        id: `FB-${stamp(at)}-${Math.random().toString(36).slice(2, 6)}`,
        type: TYPES.includes(input.type) ? input.type : DEFAULT_TYPE,
        text,
        name,
        dept,
        shot: shots[0] ? shots[0].name : null,
        shots: shots.map((s) => s.name),
        at: localTime(at),
        day: localTime(at).slice(0, 10),
        // 系统版本随反馈留档：后续排查不用再问「你什么系统」
        system: system.label,
        env: {
          platform: system.name,
          version: system.version,
          release: system.release,
          arch: system.arch,
          ...system.runtime,
        },
        uploaded: false,
      };

      // 员工自己完成钉钉授权后，用插件私有的 DWS 登录态直接写统一表。
      // 没有授权时保持旧行为（收集接口 / Notable API），便于离线与自动化测试。
      let sent = { uploaded: false, reason: '' };
      let dt;
      let notify;
      let directReady = false;
      try {
        directReady = await getAuth().isReady();
      } catch (error) {
        ctx.log.warn(`检查钉钉授权失败：${msgOf(error)}`);
      }

      if (directReady) {
        let direct;
        try {
          direct = await appendFeedback(getAuth(), FEEDBACK_TABLE, record, shots);
        } catch (error) {
          direct = { written: false, duplicate: false, note: msgOf(error) };
        }
        const row = direct.row ? `第 ${direct.row} 行` : '';
        const imageNote = direct.imageErrors
          ? `；${direct.imageErrors} 张截图未写入${direct.imageNote ? '：' + direct.imageNote : ''}`
          : '';
        sent = { uploaded: Boolean(direct.written), reason: direct.written ? '' : direct.note || '钉钉授权写入失败' };
        dt = {
          written: Boolean(direct.written),
          note: direct.written
            ? direct.duplicate
              ? `表中已有该记录${row}`
              : `已通过钉钉授权写入${direct.table || FEEDBACK_TABLE.name}${row ? ' ' + row : ''}${imageNote}`
            : `写入反馈表失败：${direct.note || '未知错误'}`,
          row: direct.row || null,
          duplicate: Boolean(direct.duplicate),
          table: direct.table || FEEDBACK_TABLE.name,
        };
        notify = {
          sent: false,
          note: direct.written ? '由员工钉钉授权直接写入表格，不重复发群通知' : '表格未写入，未发群通知',
        };
      } else {
        sent = await upload(record, shots);
        if (sent.uploaded && sent.collector) {
          // 兼容旧的收集服务；有员工授权时不会走到这里
          const row = sent.collector.row ? `第 ${sent.collector.row} 行` : '';
          dt = {
            written: true,
            note:
              sent.collector.duplicate
                ? `表中已有该记录${row}`
                : `已写入反馈群问题记录清单${row ? ' ' + row : ''}`,
            row: sent.collector.row || null,
            duplicate: Boolean(sent.collector.duplicate),
            table: sent.collector.table || '反馈群问题记录清单',
          };
          notify = { sent: false, note: '由收集服务写入统一表，不重复发群通知' };
        } else {
          // 没有收集服务时仍保留旧的钉钉 AI 表格直写
          try {
            dt = await dtSubmit(record, shots);
          } catch (error) {
            dt = { written: false, note: msgOf(error) };
          }
          try {
            notify = dt.written ? await dtNotify(record, dtConfig()) : { sent: false, note: '表格未写入，未发群通知' };
          } catch (error) {
            notify = { sent: false, note: msgOf(error) };
          }
        }
      }
      record.uploaded = sent.uploaded;
      record.dt = dt;
      record.notify = notify;

      await mkdir(need().dataDir, { recursive: true });
      await appendFile(outboxPath(), `${JSON.stringify(record)}\n`, 'utf-8');
      ctx.log.info(
        `收到反馈 ${record.id}（${record.type} · ${record.system}）${dt.written ? ' · 已写入钉钉表格' : ''}${notify.sent ? ' · 已通知群' : ''}`,
      );

      return {
        id: record.id,
        at: record.at,
        type: record.type,
        system: record.system,
        shot: Boolean(record.shot),
        shots: shots.length,
        uploaded: sent.uploaded,
        uploadNote: sent.reason,
        dingtalk: { written: Boolean(dt.written), recordId: dt.recordId || '', note: dt.note || '' },
        notify: { sent: Boolean(notify.sent), note: notify.note || '' },
      };
    },
  },

  [`${PLUGIN_ID}.list`]: {
    summary: '按时间倒序列出本机收件箱里的反馈',
    args: { limit: { type: 'number', default: 20 } },
    async run(input) {
      const limit = Math.min(Math.max(Number(input.limit) || 20, 1), 200);
      const all = await readAll();
      const items = all.slice(-limit).reverse();
      return { total: all.length, items };
    },
  },

  [`${PLUGIN_ID}.feed`]: {
    summary: '拉取钉钉表格里所有人的反馈；未配置凭证时回落到本机收件箱',
    args: {
      limit: { type: 'number', default: 200 },
      refresh: { type: 'boolean', default: false },
    },
    async run(input, ctx) {
      const limit = Math.min(Math.max(Number(input.limit) || 200, 1), 500);
      const cachePath = join(need().dataDir, FEED_CACHE);
      const cache = await readJSON(cachePath);
      const localStatus = await readStatusMap();
      /** 表里有状态列就以表为准；没有就用本机存的进度补上，最低「待处理」。 */
      const fill = (items) =>
        withCodes(
          items.map((it) => ({
            ...it,
            status: it.status || localStatus[it.key] || 'todo',
          })),
        );

      try {
        const remote = await collectorList(limit);
        const items = byTimeDesc(fill(remote.items.map(collectorItem).filter((it) => it.id || it.text)));
        const payload = {
          source: 'collector',
          at: localTime(),
          table: remote.table,
          total: items.length,
          items,
        };
        await writeFile(cachePath, JSON.stringify(payload), 'utf-8');
        ctx.log.info(`拉取反馈群问题记录清单 ${items.length} 条`);
        return payload;
      } catch (error) {
        ctx.log.warn(`拉取收集服务失败：${msgOf(error)}`);
      }

      if (await dtReady()) {
        try {
          const cfg = dtConfig();
          const token = await dtAccessToken();
          const records = await dtListRecords(cfg, token, limit);
          const items = byTimeDesc(fill(records.map(feedItem).filter((it) => it.id || it.text)));
          const payload = {
            source: 'dingtalk',
            at: localTime(),
            baseId: cfg.baseId,
            sheet: cfg.sheet,
            view: cfg.view,
            total: items.length,
            items,
          };
          await writeFile(cachePath, JSON.stringify(payload), 'utf-8');
          ctx.log.info(`拉取钉钉表格 ${items.length} 条`);
          return payload;
        } catch (error) {
          ctx.log.warn(`拉取钉钉表格失败：${msgOf(error)}`);
          if (cache && Array.isArray(cache.items)) {
            return {
              ...cache,
              source: 'cache',
              items: byTimeDesc(fill(cache.items)),
              note: `拉取失败，用的是 ${cache.at} 的缓存：${msgOf(error)}`,
            };
          }
          const local = await readAll().catch(() => []);
          // 编号按全量算，展示仍是最新在上
          const all = fill(local.map(localItem));
          return {
            source: 'local',
            at: localTime(),
            total: local.length,
            items: all.slice(-limit).reverse(),
            note: `拉取失败，暂只显示本机记录：${msgOf(error)}`,
          };
        }
      }

      // 没配凭证：之前同步过就先看缓存，别让人对着空页面
      if (cache && Array.isArray(cache.items) && cache.items.length) {
        return {
          ...cache,
          source: 'cache',
          items: byTimeDesc(fill(cache.items)).slice(0, limit),
          note: `未配置钉钉表格，显示 ${cache.at} 同步的缓存（${cache.total || cache.items.length} 条）`,
        };
      }

      const local = await readAll().catch(() => []);
      const all = fill(local.map(localItem));
      return {
        source: 'local',
        at: localTime(),
        total: local.length,
        items: all.slice(-limit).reverse(),
        note: '未配置钉钉表格，只显示本机提交的反馈',
      };
    },
  },

  [`${PLUGIN_ID}.setState`]: {
    summary: '推进一条反馈的处理状态；表里有「处理状态」列就回写表格，没有就只存本机',
    args: {
      key: { type: 'string', required: true },
      status: { enum: ['todo', 'doing', 'done'], default: 'todo' },
    },
    async run(input, ctx) {
      const key = str(input.key);
      if (!key) throw new Error('缺少记录标识');
      const status = STATUS_KEYS.includes(input.status) ? input.status : 'todo';

      // 先落本机，回写失败也不丢
      const map = await readStatusMap();
      map[key] = status;
      await writeStatusMap(map);

      if (!(await dtReady())) return { synced: false, local: true, note: '未配置钉钉表格，进度只存在本机' };

      try {
        const cfg = dtConfig();
        const token = await dtAccessToken();
        await dtUpdateRecord(cfg, token, key, { [DT_FIELD_STATE]: STATUS_LABEL[status] });
        ctx.log.info(`状态推进 ${key} → ${STATUS_LABEL[status]}`);
        return { synced: true, local: false, note: '' };
      } catch (error) {
        // 表里没有「处理状态」列时会在这里被拒，进度留在本机
        return { synced: false, local: true, note: `只存了本机：${msgOf(error)}` };
      }
    },
  },

  [`${PLUGIN_ID}.probe`]: {
    summary: '检测钉钉表格写入配置：换 token、列出目标 Base 的数据表并核对表名',
    args: {},
    async run() {
      const cfg = dtConfig();
      const base = {
        baseId: cfg.baseId,
        sheet: cfg.sheet,
        hasOperator: Boolean(cfg.operatorId),
        hasDeptId: Boolean(cfg.deptId),
        hasWebhook: Boolean(await dtWebhook()),
      };

      const { appKey, appSecret } = await dtCreds();
      const missing = [];
      if (!appKey) missing.push('appKey');
      if (!appSecret) missing.push('appSecret');
      if (!cfg.baseId) missing.push('Base ID');
      if (!cfg.sheet) missing.push('表名/表ID');
      if (!cfg.operatorId) missing.push('operatorId（unionId）');
      if (missing.length) return { ok: false, ...base, message: `还缺：${missing.join('、')}` };

      try {
        const token = await dtAccessToken(true);
        const url = `${DT_NOTABLE}/bases/${encodeURIComponent(cfg.baseId)}/sheets?operatorId=${encodeURIComponent(cfg.operatorId)}`;
        const json = await dtFetch(url, { headers: dtHeaders(token) }, 15000);
        const list = json.value || json.sheets || json.result || [];
        const names = (Array.isArray(list) ? list : []).map((x) => str(x.name)).filter(Boolean);
        const ids = (Array.isArray(list) ? list : []).map((x) => str(x.id)).filter(Boolean);
        const hit = names.includes(cfg.sheet) || ids.includes(cfg.sheet);

        return {
          ok: true,
          ...base,
          sheets: names,
          match: hit,
          message: hit
            ? `连接正常，已找到表「${cfg.sheet}」，可直接写入`
            : `连接正常，但没找到表「${cfg.sheet}」，现有：${names.join('、') || '（空）'}`,
        };
      } catch (error) {
        return { ok: false, ...base, message: `连接失败：${msgOf(error)}` };
      }
    },
  },

  [`${PLUGIN_ID}.notifyTest`]: {
    summary: '往群里发一条示例通知，验证 webhook 是否通',
    args: {},
    async run() {
      const hook = await dtWebhook();
      if (!hook) return { sent: false, note: '未配置群通知' };
      const record = {
        type: '使用BUG',
        text: '这是一条示例通知，用来确认群机器人能收到。不用处理。',
        name: '反馈插件',
        dept: '',
        at: localTime(),
        system: systemInfo().label,
      };
      return dtNotify(record, dtConfig());
    },
  },

  [`${PLUGIN_ID}.transcribe`]: {
    summary: '把页面录下的语音转成文字，转发到插件配置的识别接口',
    args: {
      audio: { type: 'string', required: true },
      mime: { type: 'string' },
      lang: { type: 'string', default: 'zh-CN' },
    },
    async run(input, ctx) {
      const result = await transcribe(input);
      ctx.log.info(`语音转写 ${result.chars} 字`);
      return result;
    },
  },

  [`${PLUGIN_ID}.configure`]: {
    summary: '设置钉钉表格、收集接口与语音识别接口（凭证写入宿主密钥存储）',
    args: {
      endpoint: { type: 'string' },
      token: { type: 'string' },
      clearToken: { type: 'boolean', default: false },
      asrEndpoint: { type: 'string' },
      asrModel: { type: 'string' },
      asrToken: { type: 'string' },
      clearAsrToken: { type: 'boolean', default: false },
      profileName: { type: 'string' },
      profileDept: { type: 'string' },
      // 钉钉 AI 表格
      dtAppKey: { type: 'string' },
      dtAppSecret: { type: 'string' },
      clearDtSecret: { type: 'boolean', default: false },
      dtBaseId: { type: 'string' },
      dtSheet: { type: 'string' },
      dtOperatorId: { type: 'string' },
      dtDeptId: { type: 'string' },
      dtVersion: { type: 'string' },
      dtPluginName: { type: 'string' },
      dtAppendEnv: { type: 'boolean', default: true },
      dtWebhook: { type: 'string' },
      clearDtWebhook: { type: 'boolean', default: false },
    },
    async run(input) {
      const s = need();
      const patch = {};

      // 先校验 webhook 形状，别写了一半再报错
      if (typeof input.dtWebhook === 'string' && str(input.dtWebhook)) {
        const hook = str(input.dtWebhook);
        if (!/^https:\/\//i.test(hook) || !/\/robot\/send/.test(hook)) {
          throw new Error('群机器人地址形如 https://oapi.dingtalk.com/robot/send?access_token=xxx');
        }
      }

      if (typeof input.endpoint === 'string') {
        const endpoint = str(input.endpoint);
        if (endpoint && !/^https?:\/\//i.test(endpoint)) throw new Error('收集接口必须是 http(s) 地址');
        patch.endpoint = endpoint;
      }
      if (typeof input.asrEndpoint === 'string') {
        const asrEndpoint = str(input.asrEndpoint);
        if (asrEndpoint && !/^https?:\/\//i.test(asrEndpoint)) throw new Error('识别接口必须是 http(s) 地址');
        patch.asrEndpoint = asrEndpoint;
      }
      if (typeof input.asrModel === 'string') patch.asrModel = str(input.asrModel);
      if (typeof input.profileName === 'string') patch.profileName = str(input.profileName);
      if (typeof input.profileDept === 'string') patch.profileDept = str(input.profileDept);

      if (typeof input.dtBaseId === 'string') patch.dtBaseId = str(input.dtBaseId);
      if (typeof input.dtSheet === 'string') patch.dtSheet = str(input.dtSheet);
      if (typeof input.dtOperatorId === 'string') patch.dtOperatorId = str(input.dtOperatorId);
      if (typeof input.dtDeptId === 'string') patch.dtDeptId = str(input.dtDeptId);
      if (typeof input.dtVersion === 'string') patch.dtVersion = str(input.dtVersion);
      if (typeof input.dtPluginName === 'string') patch.dtPluginName = str(input.dtPluginName);
      if (typeof input.dtAppendEnv === 'boolean') patch.dtAppendEnv = input.dtAppendEnv ? '1' : '0';
      if (Object.keys(patch).length) s.settings.set(patch);

      if (input.clearToken) await s.secrets.set('uploadToken', null);
      else if (typeof input.token === 'string' && str(input.token)) await s.secrets.set('uploadToken', str(input.token));

      if (input.clearAsrToken) await s.secrets.set('asrToken', null);
      else if (typeof input.asrToken === 'string' && str(input.asrToken)) await s.secrets.set('asrToken', str(input.asrToken));

      if (typeof input.dtAppKey === 'string' && str(input.dtAppKey)) await s.secrets.set('dtAppKey', str(input.dtAppKey));
      if (input.clearDtSecret) {
        await s.secrets.set('dtAppSecret', null);
      } else if (typeof input.dtAppSecret === 'string' && str(input.dtAppSecret)) {
        await s.secrets.set('dtAppSecret', str(input.dtAppSecret));
      }
      if (input.clearDtWebhook) {
        await s.secrets.set('dtWebhook', null);
      } else if (typeof input.dtWebhook === 'string' && str(input.dtWebhook)) {
        await s.secrets.set('dtWebhook', str(input.dtWebhook));
      }

      // 凭证变了，缓存的 token 作废
      tokenCache = { key: '', token: '', exp: 0 };

      return await stateOf();
    },
  },

  [`${PLUGIN_ID}.state`]: {
    summary: '读取收件箱状态、钉钉表格配置与本机系统版本',
    args: {},
    async run() {
      return await stateOf();
    },
  },

  [`${PLUGIN_ID}.authStatus`]: {
    summary: '读取本插件自己的钉钉授权状态',
    args: {},
    async run() {
      return await getAuth().status();
    },
  },

  [`${PLUGIN_ID}.authStart`]: {
    summary: '启动本插件的钉钉设备码授权，返回需要打开的授权链接',
    args: {},
    async run() {
      return await getAuth().begin();
    },
  },

  [`${PLUGIN_ID}.authLogout`]: {
    summary: '退出本插件的钉钉授权，并清空自动填入的姓名和部门',
    args: {},
    async run() {
      const result = await getAuth().logout();
      if (result.type === 'idle') {
        need().settings.set({ profileName: '', profileDept: '' });
      }
      return result;
    },
  },
};

export const workstudio = definePlugin({
  resources: {},
  commands,
  lifecycle: {
    async activate(next) {
      scope = next;
      await mkdir(shotsDir(), { recursive: true });
      next.log.info(`feedback-board 已激活：${systemInfo().label}`);
    },
    deactivate() {
      authClient?.dispose();
      authClient = null;
      scope = null;
    },
  },
});
