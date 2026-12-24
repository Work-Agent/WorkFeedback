/**
 * 生成给同事的安装包：插件 ZIP + 校验值 + 两份说明。
 *
 * 输出 release/<id>-<version>-安装包.zip，目录固定为：
 *   plugin/<id>-<version>.zip
 *   plugin/<id>-<version>.zip.sha256
 *   README.md
 *   安装与使用.md
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'));
const id = pkg.workstudio.id;
const version = pkg.version;
const name = `${id}-${version}`;

execFileSync(process.execPath, [join(root, 'tools/build.mjs'), '--universal'], { stdio: 'inherit' });
execFileSync(process.execPath, [join(root, 'tools/package.mjs')], { stdio: 'inherit' });

const pluginZip = join(root, 'release', `${name}.zip`);
const sha = createHash('sha256').update(readFileSync(pluginZip)).digest('hex');
writeFileSync(join(root, 'release', `${name}.zip.sha256`), `${sha}  ${name}.zip\n`);

const stage = join(root, '.installer', name);
const outDir = join(root, 'release');
rmSync(join(root, '.installer'), { recursive: true, force: true });
mkdirSync(join(stage, 'plugin'), { recursive: true });

cpSync(pluginZip, join(stage, 'plugin', `${name}.zip`));
cpSync(
  join(root, 'release', `${name}.zip.sha256`),
  join(stage, 'plugin', `${name}.zip.sha256`)
);
cpSync(join(root, 'tools/suite/README-install.md'), join(stage, 'README.md'));
cpSync(join(root, 'tools/suite/docs/安装与使用.md'), join(stage, '安装与使用.md'));

const out = join(outDir, `${name}-安装包.zip`);
rmSync(out, { force: true });
execFileSync('zip', ['-qr', out, '.'], { cwd: stage });

const outerSha = createHash('sha256').update(readFileSync(out)).digest('hex');
writeFileSync(`${out}.sha256`, `${outerSha}  ${name}-安装包.zip\n`);
rmSync(join(root, '.installer'), { recursive: true, force: true });

const size = (readFileSync(out).length / 1024).toFixed(1);
console.log(`已生成 ${name}-安装包.zip（${size} KB）`);
console.log(`插件 sha256 ${sha}`);
console.log(`安装包 sha256 ${outerSha}`);
