/**
 * 假钉钉服务：把 api.dingtalk.com 的 Notable 接口在本地实现一遍。
 *
 * 目的是不用真凭证也能跑通插件的完整 HTTP 链路：
 *   换 token → 申请附件上传地址 → PUT 上传 → 建记录 → 列表（分页）→ 更新记录
 * 顺便把每个请求都记下来，测试可以断言「插件到底发了什么」。
 */
import http from 'node:http';

export const CREDS = { appKey: 'test-key', appSecret: 'test-secret' };
export const WEBHOOK = 'https://oapi.dingtalk.com/robot/send?access_token=fake-token';
export const TOKEN = 'fake-access-token';

const PAGE_SIZE = 20; // 故意小于 100，逼插件走分页分支
const KNOWN_SHEETS = new Set(['修改意见', 'N2q0ASA', '附件提交']);

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

export async function startFakeDingTalk() {
  const state = {
    records: [],
    uploads: [],
    calls: [],
    messages: [], // 群机器人收到的消息
    robotFail: false, // 置 true 模拟「签名不匹配」之类的拒收
    seq: 0,
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    // 路径里有中文表名，统一解码后再匹配
    const path = decodeURIComponent(url.pathname);
    const raw = await readBody(req);
    const isJson = (req.headers['content-type'] || '').includes('application/json');
    const body = isJson && raw.length ? JSON.parse(raw.toString('utf-8')) : null;

    const call = {
      method: req.method,
      path,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      body,
      bytes: raw.length,
    };
    state.calls.push(call);

    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    const needAuth = () => {
      if (req.headers['x-acs-dingtalk-access-token'] !== TOKEN) {
        send(401, { code: 'InvalidAuthentication', message: 'token 不对' });
        return false;
      }
      return true;
    };

    // 0. 群机器人 webhook
    if (path === '/robot/send' && req.method === 'POST') {
      if (state.robotFail) return send(200, { errcode: 310000, errmsg: 'sign not match' });
      state.messages.push({ body, token: url.searchParams.get('access_token') });
      return send(200, { errcode: 0, errmsg: 'ok' });
    }

    // 1. 换 accessToken
    if (path === '/v1.0/oauth2/accessToken' && req.method === 'POST') {
      if (!body || body.appKey !== CREDS.appKey || body.appSecret !== CREDS.appSecret) {
        return send(400, { code: 'invalidClientIdOrSecret', message: '无效的clientId或者clientSecret' });
      }
      return send(200, { accessToken: TOKEN, expireIn: 7200 });
    }

    // 2. 申请附件上传地址
    const uploadInfo = path.match(/^\/v1\.0\/doc\/docs\/resources\/([^/]+)\/uploadInfos\/query$/);
    if (uploadInfo && req.method === 'POST') {
      if (!needAuth()) return;
      state.seq += 1;
      const id = `res-${state.seq}`;
      state.uploads.push({ stage: 'query', docId: uploadInfo[1], body });
      return send(200, {
        success: true,
        result: {
          uploadUrl: `${state.base}/put/${id}`,
          resourceId: id,
          resourceUrl: `/core/api/resources/img/${id}`,
        },
      });
    }

    // 3. 真正上传文件
    const putPath = path.match(/^\/put\/(.+)$/);
    if (putPath && req.method === 'PUT') {
      state.uploads.push({
        stage: 'put',
        id: putPath[1],
        bytes: raw.length,
        mediaType: req.headers['content-type'],
      });
      res.writeHead(200);
      return res.end('');
    }

    // 4. 列数据表（probe 用）
    const sheets = path.match(/^\/v1\.0\/notable\/bases\/([^/]+)\/sheets$/);
    if (sheets && req.method === 'GET') {
      if (!needAuth()) return;
      return send(200, {
        value: [
          { id: 'N2q0ASA', name: '修改意见' },
          { id: 'Wl46PC1', name: '附件提交' },
        ],
      });
    }

    // 5. 记录：创建 / 更新 / 列表
    const rec = path.match(/^\/v1\.0\/notable\/bases\/([^/]+)\/sheets\/([^/]+)\/(records|records\/list)$/);
    if (rec) {
      if (!needAuth()) return;
      const [, baseId, sheetId, kind] = rec;
      if (!KNOWN_SHEETS.has(sheetId)) {
        return send(404, { code: 'sheetNotExist', message: `数据表不存在：${sheetId}` });
      }

      if (kind === 'records/list' && req.method === 'POST') {
        const max = Math.min(Number(body?.maxResults) || PAGE_SIZE, PAGE_SIZE);
        const offset = Number(body?.nextToken || 0);
        const slice = state.records.slice(offset, offset + max);
        const next = offset + max;
        return send(200, {
          records: slice.map((r) => ({ id: r.id, fields: r.fields })),
          hasMore: next < state.records.length,
          nextToken: next < state.records.length ? String(next) : '',
        });
      }

      if (kind === 'records' && req.method === 'POST') {
        const list = body?.records || [];
        const created = list.map((item) => {
          state.seq += 1;
          const id = `rec-${state.seq}`;
          state.records.push({ id, baseId, sheetId, fields: item.fields });
          return { id };
        });
        return send(200, { records: created });
      }

      if (kind === 'records' && req.method === 'PUT') {
        const list = body?.records || [];
        const updated = [];
        for (const item of list) {
          const hit = state.records.find((r) => r.id === item.id);
          if (!hit) return send(404, { code: 'recordNotExist', message: `记录不存在：${item.id}` });
          Object.assign(hit.fields, item.fields);
          updated.push({ id: hit.id });
        }
        return send(200, { records: updated });
      }
    }

    send(404, { code: 'notFound', message: `没有这个接口：${req.method} ${path}` });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  state.base = `http://127.0.0.1:${port}`;

  return {
    state,
    base: state.base,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** 把发给 api.dingtalk.com 的请求导到假服务上；返回还原函数。 */
export function routeToFake(base) {
  const real = globalThis.fetch;
  const prefixes = ['https://api.dingtalk.com', 'https://oapi.dingtalk.com'];

  globalThis.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || String(input);
    const hit = prefixes.find((p) => url.startsWith(p));
    const target = hit ? base + url.slice(hit.length) : url;
    return real(target, init);
  };

  return () => {
    globalThis.fetch = real;
  };
}
