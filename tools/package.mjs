/**
 * 打包入口：产出可安装 ZIP 与 SHA-256。
 *
 * 显式文件清单，不打包源码、测试与 node_modules——
 * 宿主安装时直接装载产物，包要能脱离开发机运行。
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

const stage = join(root, '.stage', name);
const outDir = join(root, 'release');
rmSync(join(root, '.stage'), { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
mkdirSync(outDir, { recursive: true });

// 包内结构：清单与契约在根，构建产物在 dist/
// 清单只保留宿主需要的字段——scripts 指向 tools/，装到用户机器上并不存在
const manifest = { ...pkg };
delete manifest.scripts;
delete manifest.devDependencies;
writeFileSync(join(stage, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);

const files = ['commands.json', 'api.json', 'api.d.ts', 'README.md'];
for (const file of files) {
  cpSync(join(root, file), join(stage, file));
}
cpSync(join(root, 'dist'), join(stage, 'dist'), { recursive: true });

const zipPath = join(outDir, `${name}.zip`);
rmSync(zipPath, { force: true });
execFileSync('zip', ['-qr', zipPath, '.'], { cwd: stage });

const sha = createHash('sha256').update(readFileSync(zipPath)).digest('hex');
writeFileSync(`${zipPath}.sha256`, `${sha}  ${name}.zip\n`);
rmSync(join(root, '.stage'), { recursive: true, force: true });

const size = (readFileSync(zipPath).length / 1024).toFixed(1);
console.log(`已打包 ${name}.zip（${size} KB）`);
console.log(`sha256 ${sha}`);
