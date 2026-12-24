import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';

const MAX_RUNTIME_SIZE = 256 * 1024 * 1024;
const MAX_ARCHIVE_SIZE = 192 * 1024 * 1024;
const PROFILE_RE = /^[A-Za-z0-9_-]{1,160}:[A-Za-z0-9_-]{1,160}$/;
const AUTHORIZATION_RE = /https:\/\/login\.dingtalk\.com\/oauth2\/device\/verify\.htm\?[^\s\x1b]+/;
const OUTPUT_LIMIT = 8192;

const runtimeCache = new Map();

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

function stripAnsi(text) {
  return String(text || '').replace(/\u001b\[[0-9;]*m/g, '');
}

function parseObject(text) {
  const clean = stripAnsi(text).trim();
  if (!clean) return undefined;
  const candidates = [clean];
  const lastLine = clean.lastIndexOf('\n{');
  if (lastLine >= 0) candidates.push(clean.slice(lastLine + 1));
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (object(value)) return value;
    } catch {
      // 继续尝试从混合日志中提取 JSON。
    }
  }
  return undefined;
}

function findAuthorizationUrl(text) {
  const match = stripAnsi(text).match(AUTHORIZATION_RE);
  if (!match) return undefined;
  const candidate = match[0].replace(/["'<>)\]，。]+$/u, '');
  try {
    const url = new URL(candidate);
    if (url.searchParams.has('user_code')) return candidate;
  } catch {
    // 不是完整 URL 时忽略。
  }
  return undefined;
}

function messageOf(error) {
  return String(error?.message || error || '未知错误');
}

function clipped(text) {
  return stripAnsi(text).trim().slice(0, 500);
}

async function hashFile(filePath) {
  const hash = createHash('sha256');
  try {
    await pipeline(createReadStream(filePath), hash);
    return hash.digest('hex');
  } catch {
    return '';
  }
}

async function matchesFile(filePath, sha256) {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size <= 0) return false;
    return (await hashFile(filePath)) === sha256;
  } catch {
    return false;
  }
}

function takeRuntimeBytes(offset, size) {
  const start = offset;
  const end = offset + size;
  let position = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      const chunkStart = position;
      const chunkEnd = position + chunk.length;
      position = chunkEnd;
      try {
        if (chunkEnd > start && chunkStart < end) {
          const from = Math.max(0, start - chunkStart);
          const to = Math.min(chunk.length, end - chunkStart);
          if (to > from) this.push(chunk.subarray(from, to));
        }
        callback();
      } catch (error) {
        callback(error);
      }
    },
    flush(callback) {
      if (position < end) {
        callback(new Error('钉钉授权组件解压不完整'));
        return;
      }
      callback();
    },
  });
}

function runtimeRoot() {
  const override = process.env.WORKSTUDIO_DWS_RUNTIME_DIR;
  return override ? resolve(override) : join(dirname(fileURLToPath(import.meta.url)), 'dws');
}

async function installRuntime(dataDir) {
  const root = runtimeRoot();
  const platform = `${process.platform}-${process.arch}`;
  const executable = process.platform === 'win32' ? 'dws.exe' : 'dws';
  let manifest;
  try {
    manifest = JSON.parse(await readFile(join(root, 'runtimes.json'), 'utf8'));
  } catch {
    const local = join(root, executable);
    try {
      const info = await stat(local);
      if (info.isFile() && info.size > 0) {
        if (process.platform !== 'win32') await chmod(local, 0o700).catch(() => {});
        return local;
      }
    } catch {
      // 继续按缺少组件处理。
    }
    throw new Error('插件缺少钉钉授权组件，请安装完整版本。');
  }
  const version = str(manifest?.version);
  const size = Number(manifest?.size);
  const platforms = object(manifest?.platforms);
  const entry = object(platforms?.[platform]);
  if (!version || !/^[A-Za-z0-9._-]+$/.test(version) || !platforms || !entry) {
    throw new Error(`当前系统暂不支持钉钉授权：${platform}`);
  }
  const offset = Number(entry.offset);
  const entrySize = Number(entry.size);
  const sha256 = str(entry.sha256);
  if (
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > MAX_RUNTIME_SIZE ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(entrySize) ||
    entrySize <= 0 ||
    offset + entrySize > size ||
    !/^[0-9a-f]{64}$/.test(sha256)
  ) {
    throw new Error('钉钉授权组件清单无效');
  }
  const target = join(dataDir, 'runtime', version, platform, sha256.slice(0, 16), executable);
  if (await matchesFile(target, sha256)) return target;

  const archive = join(root, 'runtimes.zst');
  const archiveInfo = await stat(archive);
  if (archiveInfo.size > MAX_ARCHIVE_SIZE) throw new Error('钉钉授权组件过大，已拒绝解压');
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.part-${process.pid}-${Date.now()}`;
  try {
    await pipeline(
      createReadStream(archive),
      zlib.createZstdDecompress({ params: { [zlib.constants.ZSTD_d_windowLogMax]: 27 } }),
      takeRuntimeBytes(offset, entrySize),
      createWriteStream(temporary),
    );
    if (!(await matchesFile(temporary, sha256))) throw new Error('钉钉授权组件校验失败');
    await rename(temporary, target);
    if (process.platform !== 'win32') await chmod(target, 0o700);
    return target;
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw new Error('准备钉钉授权组件失败：' + messageOf(error));
  }
}

export async function prepareDwsRuntime(dataDir) {
  const key = resolve(dataDir);
  let pending = runtimeCache.get(key);
  if (!pending) {
    pending = installRuntime(key).catch((error) => {
      runtimeCache.delete(key);
      throw error;
    });
    runtimeCache.set(key, pending);
  }
  return pending;
}

function responseProfile(response) {
  const valid = response?.token_valid ?? response?.authenticated;
  if (!response?.success || valid !== true) return undefined;
  const corpId = str(response.corp_id);
  const userId = str(response.user_id);
  if (!corpId || !userId) return undefined;
  const profile = `${corpId}:${userId}`;
  if (!PROFILE_RE.test(profile)) return undefined;
  return {
    profile,
    userName: str(response.user_name),
    corpName: str(response.corp_name),
  };
}

function lastPathSegment(value) {
  const parts = str(value)
    .split('/')
    .map((item) => item.trim())
    .filter(Boolean);
  return parts[parts.length - 1] || '';
}

function extractIdentity(response) {
  const result = Array.isArray(response?.result) ? response.result[0] : undefined;
  const employee = object(result?.orgEmployeeModel) || object(result);
  if (!employee) return undefined;
  const depts = Array.isArray(employee.depts) ? employee.depts.map(object).filter(Boolean) : [];
  const firstDept = depts[0] || {};
  const name = str(employee.orgUserName) || str(employee.userName) || str(employee.name);
  const dept =
    str(firstDept.deptName) ||
    lastPathSegment(firstDept.deptPathName) ||
    str(employee.deptName) ||
    lastPathSegment(employee.deptPathName);
  return {
    name,
    dept,
    org: str(employee.orgName),
    userId: str(employee.userId),
  };
}

function execFileAsync(file, args, options) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        Object.assign(error, { stdout: String(stdout || ''), stderr: String(stderr || '') });
        rejectPromise(error);
        return;
      }
      resolvePromise({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

export class DingTalkAuth {
  constructor(directory, options = {}) {
    this.directory = directory;
    this.onIdentity = options.onIdentity;
    this.initializePromise = undefined;
    this.environment = undefined;
    this.binary = undefined;
    this.state = { type: 'idle' };
    this.activeProfile = undefined;
    this.identity = undefined;
    this.identityProfile = '';
    this.login = undefined;
    this.loginOutput = '';
    this.runId = 0;
    this.verifying = false;
  }

  async setup() {
    const root = join(this.directory, 'dws');
    const config = join(root, 'config');
    const keychain = join(root, 'keychain');
    const cache = join(root, 'cache');
    await mkdir(root, { recursive: true, mode: 0o700 });
    await mkdir(config, { recursive: true, mode: 0o700 });
    await mkdir(keychain, { recursive: true, mode: 0o700 });
    await mkdir(cache, { recursive: true, mode: 0o700 });
    const binary = await prepareDwsRuntime(this.directory);
    const environment = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (!key.startsWith('DWS_') && value !== undefined) environment[key] = value;
    }
    Object.assign(environment, {
      DWS_CONFIG_DIR: config,
      DWS_KEYCHAIN_DIR: keychain,
      DWS_CACHE_DIR: cache,
      DWS_DISABLE_KEYCHAIN: '1',
      DWS_NO_SKILLS: '1',
      DWS_LANG: 'zh',
    });
    this.environment = environment;
    this.binary = binary;
    return binary;
  }

  initialize() {
    if (!this.initializePromise) {
      this.initializePromise = this.setup().catch((error) => {
        this.initializePromise = undefined;
        throw error;
      });
    }
    return this.initializePromise;
  }

  commandOptions() {
    return {
      env: this.environment,
      cwd: this.directory,
      timeout: 45_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    };
  }

  async execute(args) {
    await this.initialize();
    return execFileAsync(this.binary, [...args, '--format', 'json'], this.commandOptions());
  }

  async call(args, options = {}) {
    await this.initialize();
    const base = this.commandOptions();
    const commandOptions = {
      ...base,
      ...(options.timeout ? { timeout: options.timeout } : {}),
      ...(options.maxBuffer ? { maxBuffer: options.maxBuffer } : {}),
    };
    try {
      const { stdout, stderr } = await execFileAsync(this.binary, [...args, '--format', 'json'], commandOptions);
      const result = parseObject(stdout) ?? parseObject(stderr);
      if (result) return result;
      throw new Error('钉钉命令没有返回可识别的结果');
    } catch (error) {
      const result = parseObject(error?.stdout) ?? parseObject(error?.stderr);
      if (result) return result;
      const detail = clipped(error?.stderr || error?.stdout || error?.message || '');
      throw new Error('钉钉命令执行失败' + (detail ? '：' + detail : ''));
    }
  }

  /**
   * 只在插件目录里真的存在钉钉配置时，才向 DWS 探查登录态。
   * 这样未授权的提交、自动化测试都不会被 DWS 的启动耗时拖住。
   */
  async isReady() {
    if (this.state.type === 'ready') return true;
    if (this.login || this.verifying) return false;
    try {
      const info = await stat(join(this.directory, 'dws', 'config', 'profiles.json'));
      if (!info.isFile() || info.size === 0) return false;
    } catch {
      return false;
    }
    const state = await this.status();
    return state.type === 'ready';
  }

  snapshot() {
    return {
      type: this.state.type,
      authorizationUrl: this.state.authorizationUrl || '',
      message: this.state.message || '',
      profile: this.activeProfile?.profile || '',
      userName: this.activeProfile?.userName || '',
      corpName: this.activeProfile?.corpName || '',
      name: this.identity?.name || '',
      dept: this.identity?.dept || '',
      org: this.identity?.org || '',
    };
  }

  async account() {
    return this.call(['auth', 'status', '--readonly']);
  }

  async connection() {
    if (this.login || this.verifying) return this.snapshot();
    let status;
    try {
      status = await this.account();
    } catch (error) {
      this.state = { type: 'failed', message: messageOf(error) };
      return this.snapshot();
    }
    const profile = responseProfile(status);
    if (!profile) {
      this.activeProfile = undefined;
      this.identity = undefined;
      this.identityProfile = '';
      this.state = { type: 'idle' };
      return this.snapshot();
    }
    this.activeProfile = profile;
    await this.loadIdentity(profile);
    this.state = { type: 'ready' };
    return this.snapshot();
  }

  async loadIdentity(profile, force = false) {
    if (!force && this.identityProfile === profile.profile && this.identity) return this.identity;
    try {
      const response = await this.call(['contact', 'user', 'get-self', '--profile', profile.profile]);
      const identity = extractIdentity(response);
      if (!identity || (!identity.name && !identity.dept)) return undefined;
      this.identity = identity;
      this.identityProfile = profile.profile;
      if (this.onIdentity) {
        await this.onIdentity(identity, force).catch(() => {});
      }
      return identity;
    } catch {
      return undefined;
    }
  }

  async status() {
    if (this.login || this.verifying) return this.snapshot();
    if (this.state.type === 'failed') return this.snapshot();
    return this.connection();
  }

  async probe() {
    try {
      const status = await this.account();
      return responseProfile(status);
    } catch {
      return undefined;
    }
  }

  async begin() {
    if (this.login || this.verifying) return this.snapshot();
    if (this.state.type === 'ready') {
      const current = await this.status();
      if (current.type === 'ready') return current;
    }
    await this.initialize();
    const existing = await this.probe();
    if (existing) {
      this.activeProfile = existing;
      await this.loadIdentity(existing);
      this.state = { type: 'ready' };
      return this.snapshot();
    }
    const runId = ++this.runId;
    const args = ['auth', 'login', '--device', '--no-browser'];
    const child = spawn(this.binary, [...args, '--format', 'json'], {
      env: this.environment,
      cwd: this.directory,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.login = child;
    this.loginOutput = '';
    this.verifying = false;
    this.state = { type: 'waiting' };
    return await new Promise((resolvePromise) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolvePromise(this.snapshot());
      };
      const timer = setTimeout(finish, 20_000);
      const onData = (isErr) => (chunk) => {
        if (this.login !== child) return;
        const text = chunk.toString();
        this.loginOutput = (this.loginOutput + text).slice(-OUTPUT_LIMIT);
        const authorizationUrl = findAuthorizationUrl(this.loginOutput);
        if (authorizationUrl) {
          this.state = { type: 'waiting', authorizationUrl };
          const current = this.snapshot();
          if (current.authorizationUrl && !settled) finish();
          else if (authorizationUrl) finish();
          void isErr;
        }
      };
      child.stdout.on('data', onData(false));
      child.stderr.on('data', onData(true));
      child.once('error', (error) => {
        if (this.login !== child) return;
        this.login = undefined;
        if (runId === this.runId) this.state = { type: 'failed', message: '启动钉钉授权失败：' + messageOf(error) };
        finish();
      });
      child.once('close', (code, signal) => {
        if (this.login !== child) return;
        this.login = undefined;
        if (runId !== this.runId) {
          finish();
          return;
        }
        const output = this.loginOutput;
        this.verifying = true;
        this.state = {
          type: 'waiting',
          authorizationUrl: this.state.authorizationUrl || '',
          message: '正在确认授权结果…',
        };
        finish();
        void this.finishLogin(runId, code, signal, output);
      });
    });
  }

  async finishLogin(runId, code, signal, output) {
    let next;
    if (code !== 0) {
      const reason = signal ? `授权进程被终止（${signal}）` : `钉钉授权未完成（退出码 ${code ?? '未知'}）`;
      next = { type: 'failed', message: this.loginFailure(output) || reason };
    } else {
      const final = parseObject(output);
      const profile = responseProfile(final);
      if (!profile) {
        next = { type: 'failed', message: '钉钉授权未完成，请重新获取授权链接。' };
      } else {
        let verified;
        try {
          verified = responseProfile(await this.account());
        } catch (error) {
          next = { type: 'failed', message: '读取钉钉授权状态失败：' + messageOf(error) };
        }
        if (!next) {
          if (!verified) {
            next = { type: 'failed', message: '钉钉授权未通过校验，请重新授权。' };
          } else if (verified.profile !== profile.profile) {
            next = { type: 'failed', message: '钉钉授权账号与当前登录账号不一致，请重新授权。' };
          } else {
            this.activeProfile = verified;
            await this.loadIdentity(verified, true);
            next = { type: 'ready' };
          }
        }
      }
    }
    if (runId !== this.runId) return;
    this.verifying = false;
    this.state = next;
  }

  loginFailure(output) {
    const result = parseObject(output);
    const message = str(result?.error?.message) || str(result?.errorMsg) || str(result?.message);
    if (message) return '钉钉授权失败：' + message;
    return '';
  }

  async logout() {
    this.runId += 1;
    const login = this.login;
    this.login = undefined;
    if (login) login.kill();
    this.verifying = false;
    let error;
    try {
      await this.execute(['auth', 'logout', '-y']);
    } catch (caught) {
      error = caught;
    }
    this.activeProfile = undefined;
    this.identity = undefined;
    this.identityProfile = '';
    this.state = error
      ? { type: 'failed', message: '退出钉钉授权失败：' + messageOf(error) }
      : { type: 'idle' };
    return this.snapshot();
  }

  dispose() {
    this.runId += 1;
    this.verifying = false;
    const login = this.login;
    this.login = undefined;
    if (login) login.kill();
  }
}
