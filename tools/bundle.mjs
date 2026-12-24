/**
 * 打「插件包 + 使用说明」的最小交付件：给同事装的那一个文件。
 *
 *   node tools/bundle.mjs
 *
 * 与 tools/suite.mjs 的区别：这里只放插件 ZIP 与两份文档，不带源码、测试、
 * 原型和欢迎页补丁，体积小、发出去不用解释「其它目录是什么」。
 * 文档里的版本号按 package.json 自动同步。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'));
const id = pkg.workstudio.id;
const version = pkg.version;

const outDir = join(root, 'release');
const stage = join(root, '..', '.bundle');
const zipPath = join(outDir, `${id}-${version}-安装包.zip`);

const pluginZip = join(outDir, `${id}-${version}.zip`);
execFileSync(process.execPath, [join(here, 'build.mjs'), '--universal'], { cwd: root, stdio: 'inherit' });
execFileSync(process.execPath, [join(here, 'package.mjs')], { cwd: root, stdio: 'inherit' });
if (!existsSync(pluginZip)) throw new Error(`插件包不存在：${pluginZip}`);

/** 文档里写死了插件版本号，打之前按 package.json 改一遍。 */
const fixVer = (txt) =>
  txt
    .replace(/feedback-board-\d+\.\d+\.\d+/g, `feedback-board-${version}`)
    .replace(/`feedback-board` \d+\.\d+\.\d+/g, `\`feedback-board\` ${version}`);

rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, 'plugin'), { recursive: true });

cpSync(pluginZip, join(stage, 'plugin', `${id}-${version}.zip`));
cpSync(`${pluginZip}.sha256`, join(stage, 'plugin', `${id}-${version}.zip.sha256`));
writeFileSync(
  join(stage, 'README.md'),
  fixVer(readFileSync(join(here, 'suite/README-install.md'), 'utf-8')),
);
writeFileSync(
  join(stage, '安装与使用.md'),
  fixVer(readFileSync(join(here, 'suite/docs/安装与使用.md'), 'utf-8')),
);

// zip 增量更新，同名旧包先删干净
rmSync(zipPath, { force: true });
execFileSync('zip', ['-qr', zipPath, '.'], { cwd: stage });

const sha = createHash('sha256').update(readFileSync(zipPath)).digest('hex');
writeFileSync(`${zipPath}.sha256`, `${sha}  ${zipPath.split('/').pop()}\n`);

const listing = execFileSync('unzip', ['-l', zipPath], { encoding: 'utf-8' })
  .split('\n')
  .filter((l) => /\d+\s+\d{2}-\d{2}-\d{4}/.test(l))
  .map((l) => l.trim().replace(/\s+/g, ' '));
const size = (readFileSync(zipPath).length / 1024).toFixed(1);

rmSync(stage, { recursive: true, force: true });

console.log(`已打包 ${zipPath.split('/').pop()}（${size} KB）`);
for (const l of listing) console.log(`  ${l}`);
console.log(`sha256 ${sha}`);
