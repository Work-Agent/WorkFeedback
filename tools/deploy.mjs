/**
 * 本地开发用：打包后直接铺到 WorkStudio 的插件目录，省得手动装 ZIP。
 *
 *   npm run deploy          # 铺到正式版 + 开发版
 *   npm run deploy -- prod  # 只铺正式版
 *   npm run deploy -- dev   # 只铺开发版
 *
 * 覆盖的是 <插件根>/installed/<id>/，只动这一个目录，不碰宿主其他文件。
 */
import { execFileSync } from 'node:child_process';
import { readFile, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf-8'));
const id = pkg.workstudio?.id;
if (!id) throw new Error('package.json 里没有 workstudio.id');

const ROOTS = {
  prod: join(homedir(), 'Library/Application Support/WorkStudio/data/plugins'),
  dev: join(homedir(), 'Library/Application Support/WorkStudio Dev/data/plugins'),
};

const which = process.argv[2];
const targets = which ? [which] : ['prod', 'dev'];

// 1. 重新打包
execFileSync(process.execPath, [join(here, 'build.mjs'), '--universal'], { cwd: root, stdio: 'inherit' });
execFileSync('node', [join(here, 'package.mjs')], { cwd: root, stdio: 'inherit' });

// 2. 找到刚打出来的包
const zip = join(root, 'release', `${id}-${pkg.version}.zip`);
if (!existsSync(zip)) throw new Error(`没找到产物：${zip}`);

// 3. 铺到插件目录
for (const key of targets) {
  const dir = ROOTS[key];
  if (!dir) throw new Error(`未知目标：${key}（可选 prod / dev）`);

  const dest = join(dir, 'installed', id);
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  execFileSync('unzip', ['-o', '-q', zip, '-d', dest]);

  await mkdir(join(dir, 'data', id), { recursive: true });
  console.log(`✓ ${key}  →  ${dest}`);
}

console.log(`\n${pkg.workstudio.label} ${pkg.version} 已就位，重启 WorkStudio 后生效。`);
