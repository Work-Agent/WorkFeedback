/**
 * 把钉钉官方 DWS（钉钉工作台命令行）运行程序放进插件产物。
 *
 * 本地构建只带当前平台；正式包使用 --universal，把四个平台压成一份
 * runtimes.zst，运行时只解压当前系统需要的那个程序。
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFile, chmod, copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const release = 'v1.0.71';
const sources = [
  {
    platform: 'darwin-arm64',
    asset: 'dws-darwin-arm64.tar.gz',
    executable: 'dws',
    sha256: '9f6a33341bdcdeace1110c5067c0f54ab059037e26fd8b15258ce307c4ac7897',
  },
  {
    platform: 'darwin-x64',
    asset: 'dws-darwin-amd64.tar.gz',
    executable: 'dws',
    sha256: '15bdb5c6367ee4d61081d5162a2973e954193a6671f65596d16606ae72289796',
  },
  {
    platform: 'linux-x64',
    asset: 'dws-linux-amd64.tar.gz',
    executable: 'dws',
    sha256: '5fbd26ca9861cefef071b02c0bde05826abb9bc48226bc4644d8f6d3d34dce2f',
  },
  {
    platform: 'win32-x64',
    asset: 'dws-windows-amd64.zip',
    executable: 'dws.exe',
    sha256: '8d9e0f00d7f58104bbf523bde55fa3517086b1396ce3412d4a6b86ddb895bd56',
  },
];
const licenseFiles = ['LICENSE', 'NOTICE'];
const cacheDir = process.env.DWS_CACHE_DIR || join(here, '..', '.cache', 'dws');

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function currentPlatform() {
  const platform = `${process.platform}-${process.arch}`;
  return sources.find((source) => source.platform === platform);
}

async function readAsset(source) {
  const local = process.env.DWS_ASSETS_DIR ? join(process.env.DWS_ASSETS_DIR, source.asset) : '';
  const cached = join(cacheDir, source.asset);
  for (const candidate of [local, cached].filter(Boolean)) {
    try {
      const bytes = await readFile(candidate);
      if (sha256(bytes) === source.sha256) return bytes;
    } catch {
      // 缓存缺失或损坏时重新下载。
    }
  }
  const url =
    'https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/releases/download/' +
    release +
    '/' +
    source.asset;
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`下载 DWS 发布包失败（HTTP ${response.status}）：${source.asset}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== source.sha256) throw new Error(`DWS 发布包校验失败：${source.asset}`);
  await mkdir(cacheDir, { recursive: true });
  await writeFile(cached, bytes);
  return bytes;
}

async function unpack(source, temporary) {
  const folder = join(temporary, source.platform);
  await mkdir(folder, { recursive: true });
  const archive = await readAsset(source);
  const filename = join(temporary, source.asset);
  await writeFile(filename, archive);
  const files = [source.executable, ...licenseFiles];
  if (source.asset.endsWith('.zip')) {
    execFileSync('unzip', ['-qq', filename, ...files, '-d', folder]);
  } else {
    execFileSync('tar', ['-xzf', filename, '-C', folder, ...files.map((name) => './' + name)]);
  }
  return folder;
}

export async function stageDws(dist, universal = false) {
  const selected = universal ? sources : [currentPlatform()];
  if (!universal && !selected[0]) {
    throw new Error(`本地构建暂不支持当前系统：${process.platform}-${process.arch}`);
  }
  const temporary = await mkdtemp(join(tmpdir(), 'workstudio-dws-build-'));
  const target = join(dist, 'dws');
  try {
    await rm(target, { recursive: true, force: true });
    await mkdir(target, { recursive: true });

    const prebuilt = process.env.DWS_RUNTIME_DIR;
    if (prebuilt) {
      const manifest = await readFile(join(prebuilt, 'runtimes.json'), 'utf8');
      JSON.parse(manifest);
      await rm(target, { recursive: true, force: true });
      await cp(prebuilt, target, { recursive: true });
      return;
    }

    if (!universal) {
      const source = selected[0];
      const folder = await unpack(source, temporary);
      for (const file of [source.executable, ...licenseFiles]) {
        await copyFile(join(folder, file), join(target, file));
      }
      if (source.executable !== 'dws.exe') await chmod(join(target, source.executable), 0o700);
      return;
    }

    const decoded = await Promise.all(sources.map((source) => unpack(source, temporary)));
    const binaryStream = join(temporary, 'runtimes');
    const manifest = { version: release, size: 0, platforms: {} };
    for (const [index, source] of sources.entries()) {
      const folder = decoded[index];
      const binary = await readFile(join(folder, source.executable));
      if (!binary.length) throw new Error(`DWS 包内缺少可执行内容：${source.platform}`);
      manifest.platforms[source.platform] = {
        offset: manifest.size,
        size: binary.length,
        sha256: sha256(binary),
      };
      manifest.size += binary.length;
      await appendFile(binaryStream, binary);
      const licenses = join(target, 'licenses', source.platform);
      await mkdir(licenses, { recursive: true });
      for (const name of licenseFiles) {
        await copyFile(join(folder, name), join(licenses, name));
      }
    }
    if (manifest.size > 256 * 1024 * 1024) throw new Error('DWS 运行程序解压总大小超过 256 MiB。');
    execFileSync('zstd', ['-19', '--long=27', '-T2', '-q', binaryStream, '-o', join(target, 'runtimes.zst')]);
    await writeFile(join(target, 'runtimes.json'), JSON.stringify(manifest, null, 2) + '\n');
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
