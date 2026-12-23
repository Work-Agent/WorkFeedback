/** 宿主 scope 的假实现：settings / secrets / files / log / dataDir。 */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function makeScope() {
  const dataDir = await mkdtemp(join(tmpdir(), 'fb-test-'));
  const settings = new Map();
  const secrets = new Map();
  const logs = [];
  const inputs = new Map();

  const scope = {
    dataDir,
    settings: {
      get: (key, fallback) => (settings.has(key) ? settings.get(key) : fallback),
      set: (patch) => {
        for (const [k, v] of Object.entries(patch)) settings.set(k, v);
      },
    },
    secrets: {
      get: async (key) => (secrets.has(key) ? secrets.get(key) : null),
      set: async (key, value) => {
        if (value == null) secrets.delete(key);
        else secrets.set(key, value);
      },
    },
    files: {
      resolveInput: (token) => inputs.get(token) || null,
    },
    log: {
      info: (m) => logs.push(['info', m]),
      warn: (m) => logs.push(['warn', m]),
      error: (m) => logs.push(['error', m]),
      debug: () => {},
    },
  };

  return {
    scope,
    dataDir,
    settings,
    secrets,
    logs,
    /** 造一张假截图并注册成页面 token，返回 token。 */
    async addShot(name = 'shot.png', bytes = Buffer.from('fake-png-bytes')) {
      const file = join(dataDir, name);
      await writeFile(file, bytes);
      const token = `in:${name}`;
      inputs.set(token, file);
      return token;
    },
    revokeShot(token) {
      inputs.delete(token);
    },
  };
}

/** 载入引擎并把 scope 激活。 */
export async function boot(scope) {
  const mod = await import('../../dist/engine.js');
  await mod.workstudio.lifecycle.activate(scope);
  const call = (name, input) => mod.workstudio.commands[`feedback-board.${name}`].run(input || {}, scope);
  return { ws: mod.workstudio, call };
}
