// ../../packages/sdk/src/contribution.ts
function definePlugin(contribution) {
  return contribution;
}

// src/engine.js
import { mkdir, appendFile, readFile, writeFile, stat } from "node:fs/promises";
import { join, extname } from "node:path";
import os from "node:os";
var PLUGIN_ID = "feedback-board";
var PLUGIN_VERSION = "0.1.0";
var TYPES = ["\u9700\u6C42\u5EFA\u8BAE", "\u4F7F\u7528BUG", "\u4F7F\u7528\u54A8\u8BE2", "\u5176\u4ED6"];
var DEFAULT_TYPE = "\u4F7F\u7528BUG";
var OUTBOX = "feedback.jsonl";
var SHOT_DIR = "shots";
var DT_TOKEN_URL = "https://api.dingtalk.com/v1.0/oauth2/accessToken";
var DT_NOTABLE = "https://api.dingtalk.com/v1.0/notable";
var DT_RESOURCE = "https://api.dingtalk.com/v1.0/doc/docs/resources";
var DT_FIELDS = {
  id: "\u6D88\u606F ID",
  plugin: "\u63D2\u4EF6",
  type: "\u7C7B\u578B",
  name: "\u53CD\u9988\u4EBA",
  dept: "\u90E8\u95E8",
  at: "\u63D0\u4EA4\u65F6\u95F4",
  version: "\u7248\u672C",
  text: "\u53CD\u9988\u63CF\u8FF0",
  shot: "\u56FE\u7247\u548C\u9644\u4EF6"
};
var DT_FIELD_STATE = "\u5904\u7406\u72B6\u6001";
var DT_FIELD_STATE_OLD = "\u9644\u4EF6\u5173\u8054\u72B6\u6001";
var FEED_CACHE = "feed.json";
var STATUS_LABEL = { todo: "\u5F85\u5904\u7406", doing: "\u5904\u7406\u4E2D", done: "\u5DF2\u89E3\u51B3" };
var STATUS_KEYS = Object.keys(STATUS_LABEL);
function normStatus(v) {
  const s = str(v);
  if (!s) return "";
  if (s === "\u5F85\u5904\u7406" || s === "\u672A\u5904\u7406" || s === "todo") return "todo";
  if (s === "\u5904\u7406\u4E2D" || s === "doing") return "doing";
  if (s === "\u5DF2\u89E3\u51B3" || s === "done" || s === "\u5DF2\u5B8C\u6210") return "done";
  return "";
}
var scope = null;
var systemCache = null;
var tokenCache = { key: "", token: "", exp: 0 };
function need() {
  if (!scope) throw new Error("\u63D2\u4EF6\u5C1A\u672A\u6FC0\u6D3B");
  return scope;
}
function shotsDir() {
  return join(need().dataDir, SHOT_DIR);
}
function outboxPath() {
  return join(need().dataDir, OUTBOX);
}
function stamp(d = /* @__PURE__ */ new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function localTime(d = /* @__PURE__ */ new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function str(v) {
  return typeof v === "string" ? v.trim() : "";
}
function msgOf(error) {
  return String(error && error.message ? error.message : error).slice(0, 300);
}
function systemInfo() {
  if (systemCache) return systemCache;
  const platform = process.platform;
  const arch = process.arch;
  const release = os.release();
  let name = platform;
  let version = release;
  if (platform === "darwin") {
    name = "macOS";
    let product = "";
    try {
      product = typeof process.getSystemVersion === "function" ? process.getSystemVersion() : "";
    } catch {
      product = "";
    }
    version = product || release;
  } else if (platform === "win32") {
    const build = Number(release.split(".")[2] || 0);
    name = build >= 22e3 ? "Windows 11" : "Windows 10";
    version = release;
  } else if (platform === "linux") {
    name = "Linux";
  }
  systemCache = {
    label: `${name} ${version}`,
    name,
    version,
    release,
    arch,
    // Electron 里 process.versions.electron 存在；纯 Node 环境留空。
    runtime: {
      electron: process.versions.electron || "",
      chrome: process.versions.chrome || "",
      node: process.versions.node || ""
    }
  };
  return systemCache;
}
var MAX_SHOTS = 6;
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
async function keepShot(token) {
  const resolved = need().files.resolveInput(token);
  if (!resolved) throw new Error("\u622A\u56FE\u4EE4\u724C\u65E0\u6548");
  const info = await stat(resolved).catch(() => null);
  if (!info || !info.isFile()) throw new Error("\u622A\u56FE\u6587\u4EF6\u4E0D\u53EF\u8BFB");
  if (info.size > 12 * 1024 * 1024) throw new Error("\u622A\u56FE\u8D85\u8FC7 12MB");
  const ext = (extname(resolved) || ".png").toLowerCase();
  const name = `${stamp()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
  const bytes = await readFile(resolved);
  await writeFile(join(shotsDir(), name), bytes);
  return name;
}
async function readAll() {
  const text = await readFile(outboxPath(), "utf-8").catch(() => "");
  return text.split("\n").filter((line) => line.trim()).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(Boolean);
}
function collectEndpoint() {
  return str(need().settings.get("endpoint", ""));
}
async function collectToken() {
  return need().secrets.get("uploadToken").catch(() => null);
}
async function upload(record, shots) {
  const endpoint = collectEndpoint();
  if (!endpoint) return { uploaded: false, reason: "\u672A\u914D\u7F6E\u6536\u96C6\u63A5\u53E3" };
  const token = await collectToken();
  const list = (shots || []).map((s) => ({ name: s.name, mime: s.mime, data: s.bytes.toString("base64") }));
  const payload = { ...record, shot: list[0] || null, shots: list };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3e4);
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...token ? { authorization: `Bearer ${token}` } : {}
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const raw = await res.text();
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      data = null;
    }
    if (!res.ok || data && data.ok === false) {
      return { uploaded: false, reason: data && data.error || `\u63A5\u53E3\u8FD4\u56DE ${res.status}` };
    }
    return { uploaded: true, reason: "", collector: data && data.written ? data : null };
  } catch (error) {
    return { uploaded: false, reason: controller.signal.aborted ? "\u63A5\u53E3\u8D85\u65F6" : msgOf(error) };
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
    recordId: "",
    type: str(it.type),
    plugin: "WorkStudio",
    version: str(it.version),
    text: str(it.text),
    env: "",
    name: str(it.name),
    dept,
    deptShort: dept.split("-").pop(),
    at,
    ts: parseTime(at),
    status: normStatus(it.status),
    state: "",
    shots: attachment ? [{ name: attachment, url: "", resourceId: "" }] : []
  };
}
async function collectorList(limit) {
  const base = collectEndpoint();
  if (!base) throw new Error("\u672A\u914D\u7F6E\u6536\u96C6\u63A5\u53E3");
  const url = new URL(base);
  url.pathname = "/api/feedback";
  url.search = `?limit=${encodeURIComponent(String(limit))}`;
  const token = await collectToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5e3);
  try {
    const res = await fetch(url, {
      headers: { ...token ? { authorization: `Bearer ${token}` } : {} },
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`\u6536\u96C6\u670D\u52A1\u8FD4\u56DE ${res.status}`);
    const data = await res.json();
    if (!data || data.ok === false || !Array.isArray(data.items)) throw new Error("\u6536\u96C6\u670D\u52A1\u8FD4\u56DE\u683C\u5F0F\u5F02\u5E38");
    return { table: data.table || "\u53CD\u9988\u7FA4\u95EE\u9898\u8BB0\u5F55\u6E05\u5355", items: data.items, total: data.total || data.items.length };
  } finally {
    clearTimeout(timer);
  }
}
function dtConfig() {
  const s = need();
  return {
    baseId: str(s.settings.get("dtBaseId", "")),
    sheet: str(s.settings.get("dtSheet", "")),
    view: str(s.settings.get("dtViewId", "")),
    operatorId: str(s.settings.get("dtOperatorId", "")),
    deptId: str(s.settings.get("dtDeptId", "")),
    // 留空 = 使用插件自身版本；填了就用填的（临时覆写）
    version: str(s.settings.get("dtVersion", "")),
    pluginName: str(s.settings.get("dtPluginName", "")) || "WorkStudio",
    appendEnv: str(s.settings.get("dtAppendEnv", "1")) === "1"
  };
}
async function dtCreds() {
  const s = need();
  const appKey = str(await s.secrets.get("dtAppKey").catch(() => null));
  const appSecret = str(await s.secrets.get("dtAppSecret").catch(() => null));
  return { appKey, appSecret };
}
async function dtReady() {
  const cfg = dtConfig();
  if (!cfg.baseId || !cfg.sheet || !cfg.operatorId) return false;
  const { appKey, appSecret } = await dtCreds();
  return Boolean(appKey && appSecret);
}
async function dtFetch(url, options, timeoutMs = 12e3) {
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
      const hint = json && (json.message || json.errorMsg || json.errmsg || json.code || json.errcode) || `HTTP ${res.status}`;
      const error = new Error(String(hint).slice(0, 240));
      error.status = res.status;
      throw error;
    }
    return json || {};
  } catch (error) {
    if (controller.signal.aborted) throw new Error("\u9489\u9489\u63A5\u53E3\u8D85\u65F6");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
function dtHeaders(token) {
  return { "content-type": "application/json", "x-acs-dingtalk-access-token": token };
}
async function dtAccessToken(force = false) {
  const { appKey, appSecret } = await dtCreds();
  if (!appKey || !appSecret) throw new Error("\u672A\u914D\u7F6E\u9489\u9489\u5E94\u7528 appKey / appSecret");
  const key = `${appKey}:${appSecret.slice(-6)}`;
  if (!force && tokenCache.token && tokenCache.key === key && Date.now() < tokenCache.exp) return tokenCache.token;
  const json = await dtFetch(
    DT_TOKEN_URL,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ appKey, appSecret }) },
    1e4
  );
  const token = str(json.accessToken) || str(json.access_token);
  if (!token) throw new Error("\u6362\u53D6 accessToken \u5931\u8D25\uFF1A\u8FD4\u56DE\u91CC\u6CA1\u6709 token");
  const ttl = Number(json.expireIn || json.expiresIn || 7200);
  tokenCache = { key, token, exp: Date.now() + Math.max(ttl - 300, 60) * 1e3 };
  return token;
}
async function dtUploadShot(cfg, token, bytes, mime) {
  const ext = /jpeg|jpg/i.test(mime) ? "jpg" : /gif/i.test(mime) ? "gif" : /webp/i.test(mime) ? "webp" : "png";
  const resourceName = `feedback-${stamp()}-${Math.random().toString(36).slice(2, 6)}.${ext}`;
  const info = await dtFetch(
    `${DT_RESOURCE}/${encodeURIComponent(cfg.baseId)}/uploadInfos/query?operatorId=${encodeURIComponent(cfg.operatorId)}`,
    {
      method: "POST",
      headers: dtHeaders(token),
      body: JSON.stringify({ size: bytes.length, mediaType: mime, resourceName })
    },
    12e3
  );
  const detail = info.result || info;
  if (!detail || !detail.uploadUrl) throw new Error("\u6CA1\u62FF\u5230\u9644\u4EF6\u4E0A\u4F20\u5730\u5740");
  const put = await fetch(detail.uploadUrl, { method: "PUT", headers: { "content-type": mime }, body: bytes });
  if (!put.ok) throw new Error(`\u9644\u4EF6\u4E0A\u4F20\u5931\u8D25 ${put.status}`);
  return [
    {
      filename: resourceName,
      size: bytes.length,
      type: mime,
      url: detail.resourceUrl,
      resourceId: detail.resourceId
    }
  ];
}
function versionForRow(cfg) {
  return cfg.version || PLUGIN_VERSION;
}
function dtFields(record, cfg, attach) {
  const extra = [];
  if (cfg.appendEnv) extra.push(`\u73AF\u5883\uFF1A${record.system}`);
  if (record.dept) extra.push(`\u90E8\u95E8\uFF1A${record.dept}`);
  const text = extra.length ? `${record.text}

\u2014 ${extra.join(" \xB7 ")}` : record.text;
  const fields = {
    [DT_FIELDS.id]: record.id,
    [DT_FIELDS.plugin]: cfg.pluginName,
    [DT_FIELDS.type]: record.type,
    [DT_FIELDS.name]: record.name || "",
    [DT_FIELDS.at]: record.at,
    [DT_FIELDS.version]: cfg.version,
    [DT_FIELDS.text]: text
  };
  if (cfg.deptId) fields[DT_FIELDS.dept] = [{ deptId: cfg.deptId }];
  if (attach && attach.length) fields[DT_FIELDS.shot] = attach;
  return fields;
}
async function dtCreateRecord(cfg, token, fields) {
  const url = `${DT_NOTABLE}/bases/${encodeURIComponent(cfg.baseId)}/sheets/${encodeURIComponent(cfg.sheet)}/records?operatorId=${encodeURIComponent(cfg.operatorId)}`;
  const json = await dtFetch(url, { method: "POST", headers: dtHeaders(token), body: JSON.stringify({ records: [{ fields }] }) }, 15e3);
  const created = json.records && json.records[0] || json.value && json.value[0] || {};
  return str(created.id) || str(json.id);
}
async function dtSubmit(record, shots) {
  if (!await dtReady()) return { written: false, note: "\u672A\u914D\u7F6E\u9489\u9489\u8868\u683C" };
  const cfg = dtConfig();
  cfg.version = versionForRow(cfg);
  let token = "";
  try {
    token = await dtAccessToken();
  } catch (error) {
    return { written: false, note: `\u53D6 token \u5931\u8D25\uFF1A${msgOf(error)}` };
  }
  const attach = [];
  let shotNote = "";
  for (const shot of shots || []) {
    if (!shot || !shot.bytes || !shot.bytes.length) continue;
    try {
      const uploaded = await dtUploadShot(cfg, token, shot.bytes, shot.mime);
      if (Array.isArray(uploaded)) attach.push(...uploaded);
      else if (uploaded) attach.push(uploaded);
    } catch (error) {
      shotNote = `\u6709\u622A\u56FE\u672A\u5199\u5165\uFF08${msgOf(error)}\uFF09`;
    }
  }
  try {
    const id = await dtCreateRecord(cfg, token, dtFields(record, cfg, attach.length ? attach : null));
    return { written: true, recordId: id, note: shotNote };
  } catch (error) {
    if (attach.length) {
      try {
        const id = await dtCreateRecord(cfg, token, dtFields(record, cfg, null));
        return { written: true, recordId: id, note: `\u622A\u56FE\u672A\u5199\u5165\uFF08${msgOf(error)}\uFF09` };
      } catch (inner) {
        return { written: false, note: msgOf(inner) };
      }
    }
    return { written: false, note: msgOf(error) };
  }
}
async function dtWebhook() {
  const s = need();
  return str(await s.secrets.get("dtWebhook").catch(() => null));
}
var NOTIFY_MAX = 300;
function notifyBody(record, cfg) {
  const link = `https://alidocs.dingtalk.com/i/nodes/${encodeURIComponent(cfg.baseId)}`;
  const who = record.name ? record.dept ? `${record.name}\uFF08${record.dept}\uFF09` : record.name : "\u533F\u540D\u63D0\u4EA4";
  const text = record.text.length > NOTIFY_MAX ? `${record.text.slice(0, NOTIFY_MAX)}\u2026` : record.text;
  const quoted = text.split("\n").map((line) => `> ${line}`);
  const shotCount = Array.isArray(record.shots) ? record.shots.length : 0;
  const lines = [
    `### \u65B0\u53CD\u9988 \xB7 ${record.type}`,
    "",
    `- \u63D0\u4EA4\u4EBA\uFF1A${who}`,
    `- \u65F6\u95F4\uFF1A${record.at}`,
    `- \u73AF\u5883\uFF1A${record.system}`,
    ...shotCount ? [`- \u622A\u56FE\uFF1A${shotCount} \u5F20`] : [],
    "",
    ...quoted,
    "",
    `[\u5230 AI \u8868\u683C\u91CC\u770B\u8FD9\u6761 \u2192](${link})`
  ];
  const head = record.text.split("\n")[0].trim().slice(0, 24);
  return { title: `${record.type}\uFF5C${head}`, text: lines.join("\n") };
}
async function dtNotify(record, cfg) {
  const hook = await dtWebhook();
  if (!hook) return { sent: false, note: "\u672A\u914D\u7F6E\u7FA4\u901A\u77E5" };
  const body = notifyBody(record, cfg);
  const payload = {
    msgtype: "markdown",
    markdown: { title: body.title, text: body.text },
    at: { isAtAll: false }
  };
  try {
    const res = await fetch(hook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
    const raw = await res.text();
    let json = null;
    try {
      json = JSON.parse(raw);
    } catch {
      json = null;
    }
    const code = json && typeof json.errcode === "number" ? json.errcode : res.ok ? 0 : res.status;
    if (code !== 0) {
      const why = json && json.errmsg || raw.slice(0, 80) || `HTTP ${res.status}`;
      return { sent: false, note: `\u7FA4\u901A\u77E5\u5931\u8D25\uFF1A${why}` };
    }
    return { sent: true, note: "" };
  } catch (error) {
    return { sent: false, note: `\u7FA4\u901A\u77E5\u5931\u8D25\uFF1A${msgOf(error)}` };
  }
}
async function readJSON(path) {
  try {
    return JSON.parse(await readFile(path, "utf-8"));
  } catch {
    return null;
  }
}
function byTimeDesc(items) {
  return items.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
}
var CODE_PREFIX = { \u9700\u6C42\u5EFA\u8BAE: "REQ", \u4F7F\u7528BUG: "BUG", \u4F7F\u7528\u54A8\u8BE2: "ASK", \u5176\u4ED6: "OTH" };
function shortCode(type, n) {
  return `${CODE_PREFIX[str(type)] || "FB"}-${String(n).padStart(4, "0")}`;
}
function withCodes(items) {
  const order = items.map((it, i) => i).sort((a, b) => (items[a].ts || 0) - (items[b].ts || 0) || a - b);
  const out = items.slice();
  order.forEach((idx, n) => {
    out[idx] = { ...out[idx], code: shortCode(out[idx].type, n + 1), seq: n + 1 };
  });
  return out;
}
function toText(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.map(toText).filter(Boolean).join("\u3001");
  if (typeof v === "object") return str(v.name) || str(v.text) || str(v.deptName) || "";
  return "";
}
function deptText(v) {
  if (Array.isArray(v)) {
    const names = v.map((x) => str(x && (x.name || x.deptName)) || str(x && x.deptId)).filter(Boolean);
    return names.join("\u3001");
  }
  return str(v);
}
function shotList(v) {
  if (!Array.isArray(v)) return [];
  return v.map((x) => {
    if (typeof x === "string") return { name: x, url: "", resourceId: "" };
    return {
      name: str(x && (x.filename || x.name)),
      url: str(x && x.url),
      resourceId: str(x && x.resourceId)
    };
  }).filter((s) => s.name || s.url);
}
function parseTime(at) {
  const t = Date.parse(String(at || "").replace(/-/g, "/"));
  return Number.isFinite(t) ? t : 0;
}
function feedItem(rec) {
  const f = rec && rec.fields || {};
  const raw = toText(f[DT_FIELDS.text]);
  let text = raw;
  let env = "";
  let deptTail = "";
  const tail = raw.match(/\n\n—\s*([\s\S]+)$/);
  if (tail) {
    text = raw.slice(0, tail.index).trim();
    tail[1].split("\xB7").forEach((part) => {
      const s = part.trim();
      if (/^环境[：:]/.test(s)) env = s.replace(/^环境[：:]\s*/, "");
      else if (/^部门[：:]/.test(s)) deptTail = s.replace(/^部门[：:]\s*/, "");
    });
  }
  const at = toText(f[DT_FIELDS.at]);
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
    deptShort: dept.split("-").pop(),
    at,
    ts: parseTime(at),
    status: normStatus(f[DT_FIELD_STATE]),
    state: toText(f[DT_FIELD_STATE_OLD]),
    shots: shotList(f[DT_FIELDS.shot])
  };
}
function localItem(rec) {
  const type = str(rec.type);
  const shotNames = Array.isArray(rec.shots) && rec.shots.length ? rec.shots : rec.shot ? [rec.shot] : [];
  return {
    id: str(rec.id),
    key: str(rec.id),
    recordId: "",
    type,
    plugin: "WorkStudio",
    version: "",
    text: str(rec.text),
    env: str(rec.system),
    name: str(rec.name),
    dept: str(rec.dept),
    deptShort: str(rec.dept).split("-").pop(),
    at: str(rec.at),
    ts: parseTime(rec.at),
    status: normStatus(rec.status),
    state: "",
    shots: shotNames.map((name) => ({ name, url: "", resourceId: "" }))
  };
}
async function readStatusMap() {
  const raw = str(need().settings.get("feedStatus", ""));
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? obj : {};
  } catch {
    return {};
  }
}
async function writeStatusMap(map) {
  need().settings.set({ feedStatus: JSON.stringify(map) });
}
async function dtUpdateRecord(cfg, token, recordId, fields) {
  const url = `${DT_NOTABLE}/bases/${encodeURIComponent(cfg.baseId)}/sheets/${encodeURIComponent(cfg.sheet)}/records?operatorId=${encodeURIComponent(cfg.operatorId)}`;
  return dtFetch(
    url,
    { method: "PUT", headers: dtHeaders(token), body: JSON.stringify({ records: [{ id: recordId, fields }] }) },
    15e3
  );
}
async function dtListRecords(cfg, token, limit) {
  const url = `${DT_NOTABLE}/bases/${encodeURIComponent(cfg.baseId)}/sheets/${encodeURIComponent(cfg.sheet)}/records/list?operatorId=${encodeURIComponent(cfg.operatorId)}`;
  const out = [];
  let nextToken = "";
  for (let page = 0; page < 8; page++) {
    const body = { maxResults: 100 };
    if (nextToken) body.nextToken = nextToken;
    const json = await dtFetch(url, { method: "POST", headers: dtHeaders(token), body: JSON.stringify(body) }, 15e3);
    const records = Array.isArray(json.records) ? json.records : [];
    out.push(...records);
    if (!json.hasMore || !json.nextToken || out.length >= limit) break;
    nextToken = json.nextToken;
  }
  return out.slice(0, limit);
}
function pickText(json) {
  if (!json || typeof json !== "object") return "";
  const candidates = [
    json.text,
    json.transcript,
    json.result && json.result.text,
    json.data && json.data.text,
    json.data && json.data.result && json.data.result.text,
    json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content
  ];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}
async function transcribe(input) {
  const s = need();
  const endpoint = str(s.settings.get("asrEndpoint", ""));
  if (!endpoint) throw new Error("\u672A\u914D\u7F6E\u8BED\u97F3\u8BC6\u522B\u63A5\u53E3");
  const audio = str(input.audio);
  if (!audio) throw new Error("\u6CA1\u6709\u6536\u5230\u5F55\u97F3");
  const bytes = Buffer.from(audio, "base64");
  if (!bytes.length) throw new Error("\u5F55\u97F3\u4E3A\u7A7A");
  if (bytes.length > 20 * 1024 * 1024) throw new Error("\u5F55\u97F3\u8D85\u8FC7 20MB");
  const mime = str(input.mime) || "audio/webm";
  const lang = str(input.lang) || "zh-CN";
  const model = str(s.settings.get("asrModel", "")) || "whisper-1";
  const token = await s.secrets.get("asrToken").catch(() => null) || "";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25e3);
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  try {
    let res;
    if (/audio\/transcription|\/v1\/audio/i.test(endpoint)) {
      const form = new FormData();
      form.append("file", new Blob([bytes], { type: mime }), "voice.webm");
      form.append("model", model);
      if (lang) form.append("language", lang);
      res = await fetch(endpoint, { method: "POST", headers, body: form, signal: controller.signal });
    } else {
      res = await fetch(endpoint, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ audio, mime, lang, model }),
        signal: controller.signal
      });
    }
    const raw = await res.text();
    if (!res.ok) throw new Error(`\u8BC6\u522B\u63A5\u53E3\u8FD4\u56DE ${res.status}`);
    let text = "";
    try {
      text = pickText(JSON.parse(raw));
    } catch {
      text = raw.trim();
    }
    if (!text) throw new Error("\u8BC6\u522B\u7ED3\u679C\u4E3A\u7A7A");
    return { text, chars: text.length };
  } catch (error) {
    if (controller.signal.aborted) throw new Error("\u8BED\u97F3\u8BC6\u522B\u8D85\u65F6");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
async function stateOf() {
  const s = need();
  const all = await readAll().catch(() => []);
  const token = await s.secrets.get("uploadToken").catch(() => null);
  const asrToken = await s.secrets.get("asrToken").catch(() => null);
  const cfg = dtConfig();
  const { appKey, appSecret } = await dtCreds();
  const webhook = await s.secrets.get("dtWebhook").catch(() => null);
  return {
    total: all.length,
    pending: all.filter((item) => !item.uploaded).length,
    endpoint: collectEndpoint(),
    hasToken: Boolean(token),
    asrEndpoint: str(s.settings.get("asrEndpoint", "")),
    asrModel: str(s.settings.get("asrModel", "")),
    hasAsrToken: Boolean(asrToken),
    shotCount: all.filter((item) => item.shot || Array.isArray(item.shots) && item.shots.length).length,
    profile: {
      name: str(s.settings.get("profileName", "")),
      dept: str(s.settings.get("profileDept", ""))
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
      lastNote: all.length && all[all.length - 1].dt && all[all.length - 1].dt.note || "",
      hasWebhook: Boolean(webhook),
      notified: all.filter((item) => item.notify && item.notify.sent).length,
      lastNotifyNote: all.length && all[all.length - 1].notify && all[all.length - 1].notify.note || ""
    },
    env: systemInfo(),
    pluginVersion: PLUGIN_VERSION
  };
}
var commands = {
  [`${PLUGIN_ID}.saveShot`]: {
    summary: "\u628A\u9875\u9762\u7C98\u8D34\u7684\u56FE\u7247\u5199\u5165\u63D2\u4EF6\u622A\u56FE\u76EE\u5F55\uFF08\u526A\u8D34\u677F\u56FE\u7247\u6CA1\u6709\u78C1\u76D8\u8DEF\u5F84\u65F6\u4F7F\u7528\uFF09",
    args: {
      name: { type: "string" },
      mime: { type: "string" },
      data: { type: "string", required: true }
    },
    async run(input) {
      const raw = str(input.data);
      if (!raw) throw new Error("\u622A\u56FE\u5185\u5BB9\u4E3A\u7A7A");
      const bytes = Buffer.from(raw, "base64");
      if (!bytes.length) throw new Error("\u622A\u56FE\u5185\u5BB9\u4E3A\u7A7A");
      if (bytes.length > 12 * 1024 * 1024) throw new Error("\u622A\u56FE\u8D85\u8FC7 12MB");
      const mime = str(input.mime) || "image/png";
      if (!/^image\//.test(mime)) throw new Error("\u53EA\u652F\u6301\u56FE\u7247");
      const byMime = {
        "image/png": ".png",
        "image/jpeg": ".jpg",
        "image/webp": ".webp",
        "image/gif": ".gif"
      };
      const source = str(input.name);
      const sourceExt = extname(source).toLowerCase();
      const allowed = /* @__PURE__ */ new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
      const ext = allowed.has(sourceExt) ? sourceExt : byMime[mime] || ".png";
      const name = `${stamp()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
      await mkdir(shotsDir(), { recursive: true });
      await writeFile(join(shotsDir(), name), bytes);
      return { name };
    }
  },
  [`${PLUGIN_ID}.submit`]: {
    summary: "\u63D0\u4EA4\u4E00\u6761\u9700\u6C42\u6216 BUG \u53CD\u9988\uFF0C\u5199\u5165\u672C\u673A\u6536\u4EF6\u7BB1\u5E76\u6309\u9700\u4E0A\u62A5",
    args: {
      // 与反馈清单的单选项保持一致
      type: { enum: ["\u9700\u6C42\u5EFA\u8BAE", "\u4F7F\u7528BUG", "\u4F7F\u7528\u54A8\u8BE2", "\u5176\u4ED6"], default: "\u4F7F\u7528BUG" },
      text: { type: "string", required: true },
      name: { type: "string" },
      dept: { type: "string" },
      shot: { type: "string" },
      // 多张截图：宿主参数校验不认 array，页面传 JSON 字符串；只传字符串的 shot 也还认得
      shots: { type: "string" },
      // 页面已通过 saveShot 落盘的截图文件名（剪贴板图片走这里），JSON 字符串
      savedShots: { type: "string" }
    },
    async run(input, ctx) {
      const text = str(input.text);
      if (!text) throw new Error("\u53CD\u9988\u5185\u5BB9\u4E0D\u80FD\u4E3A\u7A7A");
      if (text.length > 4e3) throw new Error("\u53CD\u9988\u5185\u5BB9\u8D85\u8FC7 4000 \u5B57");
      const at = /* @__PURE__ */ new Date();
      const system = systemInfo();
      const shots = [];
      const seenShotNames = /* @__PURE__ */ new Set();
      for (const rawName of listOf(input.savedShots)) {
        const name2 = str(rawName);
        if (!name2 || name2 !== name2.split(/[\\/]/).pop() || seenShotNames.has(name2)) continue;
        try {
          const full = join(shotsDir(), name2);
          const info = await stat(full);
          if (!info.isFile()) continue;
          if (info.size > 12 * 1024 * 1024) {
            ctx.log.warn(`\u622A\u56FE\u8D85\u8FC7 12MB\uFF1A${name2}`);
            continue;
          }
          const bytes = await readFile(full);
          const ext = extname(name2).slice(1).toLowerCase();
          shots.push({
            name: name2,
            mime: ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext || "png"}`,
            bytes
          });
          seenShotNames.add(name2);
        } catch (error) {
          ctx.log.warn(`\u622A\u56FE\u8BFB\u53D6\u5931\u8D25\uFF1A${msgOf(error)}`);
        }
      }
      for (const token of shotTokens(input)) {
        try {
          const name2 = await keepShot(token);
          if (seenShotNames.has(name2)) continue;
          const bytes = await readFile(join(shotsDir(), name2));
          const ext = extname(name2).slice(1).toLowerCase();
          shots.push({
            name: name2,
            mime: ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext || "png"}`,
            bytes
          });
          seenShotNames.add(name2);
        } catch (error) {
          ctx.log.warn(`\u622A\u56FE\u4FDD\u5B58\u5931\u8D25\uFF1A${msgOf(error)}`);
        }
      }
      const name = str(input.name);
      const dept = str(input.dept);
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
          ...system.runtime
        },
        uploaded: false
      };
      const sent = await upload(record, shots);
      record.uploaded = sent.uploaded;
      let dt;
      let notify;
      if (sent.uploaded && sent.collector) {
        const row = sent.collector.row ? `\u7B2C ${sent.collector.row} \u884C` : "";
        dt = {
          written: true,
          note: sent.collector.duplicate ? `\u8868\u4E2D\u5DF2\u6709\u8BE5\u8BB0\u5F55${row}` : `\u5DF2\u5199\u5165\u53CD\u9988\u7FA4\u95EE\u9898\u8BB0\u5F55\u6E05\u5355${row ? " " + row : ""}`,
          row: sent.collector.row || null,
          duplicate: Boolean(sent.collector.duplicate),
          table: sent.collector.table || "\u53CD\u9988\u7FA4\u95EE\u9898\u8BB0\u5F55\u6E05\u5355"
        };
        notify = { sent: false, note: "\u7531\u6536\u96C6\u670D\u52A1\u5199\u5165\u7EDF\u4E00\u8868\uFF0C\u4E0D\u91CD\u590D\u53D1\u7FA4\u901A\u77E5" };
      } else {
        try {
          dt = await dtSubmit(record, shots);
        } catch (error) {
          dt = { written: false, note: msgOf(error) };
        }
        try {
          notify = dt.written ? await dtNotify(record, dtConfig()) : { sent: false, note: "\u8868\u683C\u672A\u5199\u5165\uFF0C\u672A\u53D1\u7FA4\u901A\u77E5" };
        } catch (error) {
          notify = { sent: false, note: msgOf(error) };
        }
      }
      record.dt = dt;
      record.notify = notify;
      await mkdir(need().dataDir, { recursive: true });
      await appendFile(outboxPath(), `${JSON.stringify(record)}
`, "utf-8");
      ctx.log.info(
        `\u6536\u5230\u53CD\u9988 ${record.id}\uFF08${record.type} \xB7 ${record.system}\uFF09${dt.written ? " \xB7 \u5DF2\u5199\u5165\u9489\u9489\u8868\u683C" : ""}${notify.sent ? " \xB7 \u5DF2\u901A\u77E5\u7FA4" : ""}`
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
        dingtalk: { written: Boolean(dt.written), recordId: dt.recordId || "", note: dt.note || "" },
        notify: { sent: Boolean(notify.sent), note: notify.note || "" }
      };
    }
  },
  [`${PLUGIN_ID}.list`]: {
    summary: "\u6309\u65F6\u95F4\u5012\u5E8F\u5217\u51FA\u672C\u673A\u6536\u4EF6\u7BB1\u91CC\u7684\u53CD\u9988",
    args: { limit: { type: "number", default: 20 } },
    async run(input) {
      const limit = Math.min(Math.max(Number(input.limit) || 20, 1), 200);
      const all = await readAll();
      const items = all.slice(-limit).reverse();
      return { total: all.length, items };
    }
  },
  [`${PLUGIN_ID}.feed`]: {
    summary: "\u62C9\u53D6\u9489\u9489\u8868\u683C\u91CC\u6240\u6709\u4EBA\u7684\u53CD\u9988\uFF1B\u672A\u914D\u7F6E\u51ED\u8BC1\u65F6\u56DE\u843D\u5230\u672C\u673A\u6536\u4EF6\u7BB1",
    args: {
      limit: { type: "number", default: 200 },
      refresh: { type: "boolean", default: false }
    },
    async run(input, ctx) {
      const limit = Math.min(Math.max(Number(input.limit) || 200, 1), 500);
      const cachePath = join(need().dataDir, FEED_CACHE);
      const cache = await readJSON(cachePath);
      const localStatus = await readStatusMap();
      const fill = (items) => withCodes(
        items.map((it) => ({
          ...it,
          status: it.status || localStatus[it.key] || "todo"
        }))
      );
      try {
        const remote = await collectorList(limit);
        const items = byTimeDesc(fill(remote.items.map(collectorItem).filter((it) => it.id || it.text)));
        const payload = {
          source: "collector",
          at: localTime(),
          table: remote.table,
          total: items.length,
          items
        };
        await writeFile(cachePath, JSON.stringify(payload), "utf-8");
        ctx.log.info(`\u62C9\u53D6\u53CD\u9988\u7FA4\u95EE\u9898\u8BB0\u5F55\u6E05\u5355 ${items.length} \u6761`);
        return payload;
      } catch (error) {
        ctx.log.warn(`\u62C9\u53D6\u6536\u96C6\u670D\u52A1\u5931\u8D25\uFF1A${msgOf(error)}`);
      }
      if (await dtReady()) {
        try {
          const cfg = dtConfig();
          const token = await dtAccessToken();
          const records = await dtListRecords(cfg, token, limit);
          const items = byTimeDesc(fill(records.map(feedItem).filter((it) => it.id || it.text)));
          const payload = {
            source: "dingtalk",
            at: localTime(),
            baseId: cfg.baseId,
            sheet: cfg.sheet,
            view: cfg.view,
            total: items.length,
            items
          };
          await writeFile(cachePath, JSON.stringify(payload), "utf-8");
          ctx.log.info(`\u62C9\u53D6\u9489\u9489\u8868\u683C ${items.length} \u6761`);
          return payload;
        } catch (error) {
          ctx.log.warn(`\u62C9\u53D6\u9489\u9489\u8868\u683C\u5931\u8D25\uFF1A${msgOf(error)}`);
          if (cache && Array.isArray(cache.items)) {
            return {
              ...cache,
              source: "cache",
              items: byTimeDesc(fill(cache.items)),
              note: `\u62C9\u53D6\u5931\u8D25\uFF0C\u7528\u7684\u662F ${cache.at} \u7684\u7F13\u5B58\uFF1A${msgOf(error)}`
            };
          }
          const local2 = await readAll().catch(() => []);
          const all2 = fill(local2.map(localItem));
          return {
            source: "local",
            at: localTime(),
            total: local2.length,
            items: all2.slice(-limit).reverse(),
            note: `\u62C9\u53D6\u5931\u8D25\uFF0C\u6682\u53EA\u663E\u793A\u672C\u673A\u8BB0\u5F55\uFF1A${msgOf(error)}`
          };
        }
      }
      if (cache && Array.isArray(cache.items) && cache.items.length) {
        return {
          ...cache,
          source: "cache",
          items: byTimeDesc(fill(cache.items)).slice(0, limit),
          note: `\u672A\u914D\u7F6E\u9489\u9489\u8868\u683C\uFF0C\u663E\u793A ${cache.at} \u540C\u6B65\u7684\u7F13\u5B58\uFF08${cache.total || cache.items.length} \u6761\uFF09`
        };
      }
      const local = await readAll().catch(() => []);
      const all = fill(local.map(localItem));
      return {
        source: "local",
        at: localTime(),
        total: local.length,
        items: all.slice(-limit).reverse(),
        note: "\u672A\u914D\u7F6E\u9489\u9489\u8868\u683C\uFF0C\u53EA\u663E\u793A\u672C\u673A\u63D0\u4EA4\u7684\u53CD\u9988"
      };
    }
  },
  [`${PLUGIN_ID}.setState`]: {
    summary: "\u63A8\u8FDB\u4E00\u6761\u53CD\u9988\u7684\u5904\u7406\u72B6\u6001\uFF1B\u8868\u91CC\u6709\u300C\u5904\u7406\u72B6\u6001\u300D\u5217\u5C31\u56DE\u5199\u8868\u683C\uFF0C\u6CA1\u6709\u5C31\u53EA\u5B58\u672C\u673A",
    args: {
      key: { type: "string", required: true },
      status: { enum: ["todo", "doing", "done"], default: "todo" }
    },
    async run(input, ctx) {
      const key = str(input.key);
      if (!key) throw new Error("\u7F3A\u5C11\u8BB0\u5F55\u6807\u8BC6");
      const status = STATUS_KEYS.includes(input.status) ? input.status : "todo";
      const map = await readStatusMap();
      map[key] = status;
      await writeStatusMap(map);
      if (!await dtReady()) return { synced: false, local: true, note: "\u672A\u914D\u7F6E\u9489\u9489\u8868\u683C\uFF0C\u8FDB\u5EA6\u53EA\u5B58\u5728\u672C\u673A" };
      try {
        const cfg = dtConfig();
        const token = await dtAccessToken();
        await dtUpdateRecord(cfg, token, key, { [DT_FIELD_STATE]: STATUS_LABEL[status] });
        ctx.log.info(`\u72B6\u6001\u63A8\u8FDB ${key} \u2192 ${STATUS_LABEL[status]}`);
        return { synced: true, local: false, note: "" };
      } catch (error) {
        return { synced: false, local: true, note: `\u53EA\u5B58\u4E86\u672C\u673A\uFF1A${msgOf(error)}` };
      }
    }
  },
  [`${PLUGIN_ID}.probe`]: {
    summary: "\u68C0\u6D4B\u9489\u9489\u8868\u683C\u5199\u5165\u914D\u7F6E\uFF1A\u6362 token\u3001\u5217\u51FA\u76EE\u6807 Base \u7684\u6570\u636E\u8868\u5E76\u6838\u5BF9\u8868\u540D",
    args: {},
    async run() {
      const cfg = dtConfig();
      const base = {
        baseId: cfg.baseId,
        sheet: cfg.sheet,
        hasOperator: Boolean(cfg.operatorId),
        hasDeptId: Boolean(cfg.deptId),
        hasWebhook: Boolean(await dtWebhook())
      };
      const { appKey, appSecret } = await dtCreds();
      const missing = [];
      if (!appKey) missing.push("appKey");
      if (!appSecret) missing.push("appSecret");
      if (!cfg.baseId) missing.push("Base ID");
      if (!cfg.sheet) missing.push("\u8868\u540D/\u8868ID");
      if (!cfg.operatorId) missing.push("operatorId\uFF08unionId\uFF09");
      if (missing.length) return { ok: false, ...base, message: `\u8FD8\u7F3A\uFF1A${missing.join("\u3001")}` };
      try {
        const token = await dtAccessToken(true);
        const url = `${DT_NOTABLE}/bases/${encodeURIComponent(cfg.baseId)}/sheets?operatorId=${encodeURIComponent(cfg.operatorId)}`;
        const json = await dtFetch(url, { headers: dtHeaders(token) }, 15e3);
        const list = json.value || json.sheets || json.result || [];
        const names = (Array.isArray(list) ? list : []).map((x) => str(x.name)).filter(Boolean);
        const ids = (Array.isArray(list) ? list : []).map((x) => str(x.id)).filter(Boolean);
        const hit = names.includes(cfg.sheet) || ids.includes(cfg.sheet);
        return {
          ok: true,
          ...base,
          sheets: names,
          match: hit,
          message: hit ? `\u8FDE\u63A5\u6B63\u5E38\uFF0C\u5DF2\u627E\u5230\u8868\u300C${cfg.sheet}\u300D\uFF0C\u53EF\u76F4\u63A5\u5199\u5165` : `\u8FDE\u63A5\u6B63\u5E38\uFF0C\u4F46\u6CA1\u627E\u5230\u8868\u300C${cfg.sheet}\u300D\uFF0C\u73B0\u6709\uFF1A${names.join("\u3001") || "\uFF08\u7A7A\uFF09"}`
        };
      } catch (error) {
        return { ok: false, ...base, message: `\u8FDE\u63A5\u5931\u8D25\uFF1A${msgOf(error)}` };
      }
    }
  },
  [`${PLUGIN_ID}.notifyTest`]: {
    summary: "\u5F80\u7FA4\u91CC\u53D1\u4E00\u6761\u793A\u4F8B\u901A\u77E5\uFF0C\u9A8C\u8BC1 webhook \u662F\u5426\u901A",
    args: {},
    async run() {
      const hook = await dtWebhook();
      if (!hook) return { sent: false, note: "\u672A\u914D\u7F6E\u7FA4\u901A\u77E5" };
      const record = {
        type: "\u4F7F\u7528BUG",
        text: "\u8FD9\u662F\u4E00\u6761\u793A\u4F8B\u901A\u77E5\uFF0C\u7528\u6765\u786E\u8BA4\u7FA4\u673A\u5668\u4EBA\u80FD\u6536\u5230\u3002\u4E0D\u7528\u5904\u7406\u3002",
        name: "\u53CD\u9988\u63D2\u4EF6",
        dept: "",
        at: localTime(),
        system: systemInfo().label
      };
      return dtNotify(record, dtConfig());
    }
  },
  [`${PLUGIN_ID}.transcribe`]: {
    summary: "\u628A\u9875\u9762\u5F55\u4E0B\u7684\u8BED\u97F3\u8F6C\u6210\u6587\u5B57\uFF0C\u8F6C\u53D1\u5230\u63D2\u4EF6\u914D\u7F6E\u7684\u8BC6\u522B\u63A5\u53E3",
    args: {
      audio: { type: "string", required: true },
      mime: { type: "string" },
      lang: { type: "string", default: "zh-CN" }
    },
    async run(input, ctx) {
      const result = await transcribe(input);
      ctx.log.info(`\u8BED\u97F3\u8F6C\u5199 ${result.chars} \u5B57`);
      return result;
    }
  },
  [`${PLUGIN_ID}.configure`]: {
    summary: "\u8BBE\u7F6E\u9489\u9489\u8868\u683C\u3001\u6536\u96C6\u63A5\u53E3\u4E0E\u8BED\u97F3\u8BC6\u522B\u63A5\u53E3\uFF08\u51ED\u8BC1\u5199\u5165\u5BBF\u4E3B\u5BC6\u94A5\u5B58\u50A8\uFF09",
    args: {
      endpoint: { type: "string" },
      token: { type: "string" },
      clearToken: { type: "boolean", default: false },
      asrEndpoint: { type: "string" },
      asrModel: { type: "string" },
      asrToken: { type: "string" },
      clearAsrToken: { type: "boolean", default: false },
      profileName: { type: "string" },
      profileDept: { type: "string" },
      // 钉钉 AI 表格
      dtAppKey: { type: "string" },
      dtAppSecret: { type: "string" },
      clearDtSecret: { type: "boolean", default: false },
      dtBaseId: { type: "string" },
      dtSheet: { type: "string" },
      dtOperatorId: { type: "string" },
      dtDeptId: { type: "string" },
      dtVersion: { type: "string" },
      dtPluginName: { type: "string" },
      dtAppendEnv: { type: "boolean", default: true },
      dtWebhook: { type: "string" },
      clearDtWebhook: { type: "boolean", default: false }
    },
    async run(input) {
      const s = need();
      const patch = {};
      if (typeof input.dtWebhook === "string" && str(input.dtWebhook)) {
        const hook = str(input.dtWebhook);
        if (!/^https:\/\//i.test(hook) || !/\/robot\/send/.test(hook)) {
          throw new Error("\u7FA4\u673A\u5668\u4EBA\u5730\u5740\u5F62\u5982 https://oapi.dingtalk.com/robot/send?access_token=xxx");
        }
      }
      if (typeof input.endpoint === "string") {
        const endpoint = str(input.endpoint);
        if (endpoint && !/^https?:\/\//i.test(endpoint)) throw new Error("\u6536\u96C6\u63A5\u53E3\u5FC5\u987B\u662F http(s) \u5730\u5740");
        patch.endpoint = endpoint;
      }
      if (typeof input.asrEndpoint === "string") {
        const asrEndpoint = str(input.asrEndpoint);
        if (asrEndpoint && !/^https?:\/\//i.test(asrEndpoint)) throw new Error("\u8BC6\u522B\u63A5\u53E3\u5FC5\u987B\u662F http(s) \u5730\u5740");
        patch.asrEndpoint = asrEndpoint;
      }
      if (typeof input.asrModel === "string") patch.asrModel = str(input.asrModel);
      if (typeof input.profileName === "string") patch.profileName = str(input.profileName);
      if (typeof input.profileDept === "string") patch.profileDept = str(input.profileDept);
      if (typeof input.dtBaseId === "string") patch.dtBaseId = str(input.dtBaseId);
      if (typeof input.dtSheet === "string") patch.dtSheet = str(input.dtSheet);
      if (typeof input.dtOperatorId === "string") patch.dtOperatorId = str(input.dtOperatorId);
      if (typeof input.dtDeptId === "string") patch.dtDeptId = str(input.dtDeptId);
      if (typeof input.dtVersion === "string") patch.dtVersion = str(input.dtVersion);
      if (typeof input.dtPluginName === "string") patch.dtPluginName = str(input.dtPluginName);
      if (typeof input.dtAppendEnv === "boolean") patch.dtAppendEnv = input.dtAppendEnv ? "1" : "0";
      if (Object.keys(patch).length) s.settings.set(patch);
      if (input.clearToken) await s.secrets.set("uploadToken", null);
      else if (typeof input.token === "string" && str(input.token)) await s.secrets.set("uploadToken", str(input.token));
      if (input.clearAsrToken) await s.secrets.set("asrToken", null);
      else if (typeof input.asrToken === "string" && str(input.asrToken)) await s.secrets.set("asrToken", str(input.asrToken));
      if (typeof input.dtAppKey === "string" && str(input.dtAppKey)) await s.secrets.set("dtAppKey", str(input.dtAppKey));
      if (input.clearDtSecret) {
        await s.secrets.set("dtAppSecret", null);
      } else if (typeof input.dtAppSecret === "string" && str(input.dtAppSecret)) {
        await s.secrets.set("dtAppSecret", str(input.dtAppSecret));
      }
      if (input.clearDtWebhook) {
        await s.secrets.set("dtWebhook", null);
      } else if (typeof input.dtWebhook === "string" && str(input.dtWebhook)) {
        await s.secrets.set("dtWebhook", str(input.dtWebhook));
      }
      tokenCache = { key: "", token: "", exp: 0 };
      return await stateOf();
    }
  },
  [`${PLUGIN_ID}.state`]: {
    summary: "\u8BFB\u53D6\u6536\u4EF6\u7BB1\u72B6\u6001\u3001\u9489\u9489\u8868\u683C\u914D\u7F6E\u4E0E\u672C\u673A\u7CFB\u7EDF\u7248\u672C",
    args: {},
    async run() {
      return await stateOf();
    }
  }
};
var workstudio = definePlugin({
  resources: {},
  commands,
  lifecycle: {
    async activate(next) {
      scope = next;
      await mkdir(shotsDir(), { recursive: true });
      next.log.info(`feedback-board \u5DF2\u6FC0\u6D3B\uFF1A${systemInfo().label}`);
    },
    deactivate() {
      scope = null;
    }
  }
});
export {
  workstudio
};
