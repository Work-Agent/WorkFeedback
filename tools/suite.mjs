/**
 * 打「整体交付包」：插件 + 欢迎页补丁工具 + 源码 + 数据快照 + 原型。
 *
 *   node tools/suite.mjs            # 出包到 ../../release/
 *   node tools/suite.mjs --keep     # 保留 .suite/ 暂存目录，方便查漏
 *
 * 文档源在 tools/suite/（README.md 与 docs/安装与使用.md），
 * 改文案改那两份，不用动脚本。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const plane = join(root, '..'); // 工作区根：expo rts / welcome / prototype 都在这一层

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'));
const id = pkg.workstudio.id;
const version = pkg.version;
const day = new Date().toISOString().slice(0, 10);

const keep = process.argv.includes('--keep');
// 暂存目录放在插件目录之外：cpSync 不能把目录拷进自己的子目录
const stage = join(plane, '.suite');
const outDir = join(plane, 'release');
const zipPath = join(outDir, `workstudio-feedback-suite-${day}.zip`);

// 0. 先确保插件包是新的
const pluginZip = join(root, 'release', `${id}-${version}.zip`);
if (!existsSync(pluginZip)) {
  console.log('没有现成插件包，先跑一次 package…');
  execFileSync('node', [join(here, 'package.mjs')], { cwd: root, stdio: 'inherit' });
}
if (!existsSync(pluginZip)) throw new Error(`插件包不存在：${pluginZip}`);

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
mkdirSync(outDir, { recursive: true });

/** 相对路径拷贝，跳过不存在的东西（原型目录常被裁剪）。 */
function take(from, to, { skip = [] } = {}) {
  const src = join(plane, from);
  if (!existsSync(src)) {
    console.log(`  · 跳过 ${from}（不存在）`);
    return;
  }
  cpSync(src, join(stage, to), {
    recursive: true,
    filter: (p) => {
      const name = p.split('/').pop();
      return !skip.includes(name);
    },
  });
}

// 1. 文档：文档里写死了插件版本号，打包时按 package.json 同步，避免升版本时漏改
const fixVer = (txt) =>
  txt
    .replace(/feedback-board-\d+\.\d+\.\d+/g, `feedback-board-${version}`)
    .replace(/`feedback-board` \d+\.\d+\.\d+/g, `\`feedback-board\` ${version}`);

mkdirSync(join(stage, 'docs'), { recursive: true });
writeFileSync(join(stage, 'README.md'), fixVer(readFileSync(join(here, 'suite/README.md'), 'utf-8')));
writeFileSync(
  join(stage, 'docs/安装与使用.md'),
  fixVer(readFileSync(join(here, 'suite/docs/安装与使用.md'), 'utf-8')),
);

// 2. 插件包 + 校验值 + 源码
mkdirSync(join(stage, 'plugin'), { recursive: true });
cpSync(pluginZip, join(stage, 'plugin', `${id}-${version}.zip`));
cpSync(`${pluginZip}.sha256`, join(stage, 'plugin', `${id}-${version}.zip.sha256`));

const sourceSkip = ['release', '.stage', '.suite', 'node_modules', '.git'];
cpSync(root, join(stage, 'plugin/source'), {
  recursive: true,
  filter: (p) => {
    if (!p.startsWith(root)) return true;
    const rel = p.slice(root.length + 1);
    if (!rel) return true;
    const head = rel.split('/')[0];
    return !sourceSkip.includes(head);
  },
});

// 3. 欢迎页补丁工具
take('workstudio-welcome', 'welcome');

// 4. 数据快照：只要表里导出那两份，群里的原图（几百 MB 录屏）不进包
const exportsDir = join(plane, 'exports');
const expOut = join(stage, 'exports');
mkdirSync(expOut, { recursive: true });
if (existsSync(exportsDir)) {
  for (const name of await readdir(exportsDir)) {
    const full = join(exportsDir, name);
    if (!/^feedback-.*\.(csv|json)$/.test(name)) continue;
    await copyFile(full, join(expOut, name));
  }
}

// 5. 原型：剔掉与 images/ 重复的截图副本（含 2 MB 的 xlsx 与 zip，图都在 images/ 里）
take('workstudio-board', 'prototype', {
  skip: ['sheet_raw.xlsx', '钉钉需求BUG清单-含截图.xlsx', '截图-按编号.zip'],
});

// zip 只做增量更新，同名旧包要先删，否则被剔掉的文件还躺在里面
rmSync(zipPath, { force: true });
// zip 只做增量更新，同名旧包要先删，否则被剔掉的文件还躺在里面
rmSync(zipPath, { force: true });
execFileSync('zip', ['-qr', zipPath, '.'], { cwd: stage });
const sha = createHash('sha256').update(readFileSync(zipPath)).digest('hex');
writeFileSync(`${zipPath}.sha256`, `${sha}  ${zipPath.split('/').pop()}\n`);

const entries = execFileSync('sh', ['-c', `unzip -l "${zipPath}" | tail -1`], { encoding: 'utf-8' }).trim();
const size = (readFileSync(zipPath).length / 1024 / 1024).toFixed(1);

if (!keep) rmSync(stage, { recursive: true, force: true });

console.log(`已打包 ${zipPath.split('/').pop()}（${size} MB，${entries}）`);
console.log(`sha256 ${sha}`);
