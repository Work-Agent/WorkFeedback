/**
 * 构建插件产物：用 esbuild 打包引擎，再用 WorkStudio SDK 生成命令与页面契约。
 *
 * 源码在 src/，产物在 dist/；宿主只装载 dist/engine.js 与 dist/index.html。
 */
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import { stageDws } from './stage-dws.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const universal = process.argv.includes('--universal') || process.env.DWS_UNIVERSAL === '1';
const sdkRoot = dirname(fileURLToPath(import.meta.resolve('@work-studio/sdk/package.json')));
const sdkCli = join(sdkRoot, 'dist/cli.js');

await rm(join(root, 'dist'), { recursive: true, force: true });
await mkdir(join(root, 'dist'), { recursive: true });

await build({
  entryPoints: [join(root, 'src/engine.js')],
  outfile: join(root, 'dist/engine.js'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  logLevel: 'warning',
});

await copyFile(join(root, 'src/index.html'), join(root, 'dist/index.html'));

await stageDws(join(root, 'dist'), universal);

// SDK CLI 在独立进程里 import 产物，避免复用当前进程的模块缓存。
execFileSync(process.execPath, [sdkCli, root], { cwd: root, stdio: 'inherit' });

console.log(`已构建 dist/engine.js、dist/index.html、DWS 运行时（${universal ? '全平台' : '当前平台'}），并生成 commands.json / api.json / api.d.ts`);
