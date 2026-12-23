/**
 * 最终 ZIP 自检：对齐宿主安装器与命令合并的硬约束。
 *
 * 只读检查，不安装、不写宿主数据。用法：node tools/verify.mjs release/xxx.zip
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

const RESERVED = new Set(['plugin', 'shell', 'settings', 'workspace', 'agent', 'browser', 'files', 'web', 'lists']);
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;

const zip = process.argv[2];
if (!zip) {
  console.error('用法：node tools/verify.mjs <zip>');
  process.exit(1);
}

const problems = [];
const pass = [];
const check = (ok, okMsg, failMsg) => (ok ? pass.push(okMsg) : problems.push(failMsg));

// ① 安装器硬限制
const size = statSync(zip).size;
check(size <= 64 * 1024 * 1024, `ZIP ${(size / 1024).toFixed(1)} KB ≤ 64 MiB`, 'ZIP 超过 64 MiB');

const dir = mkdtempSync(join(tmpdir(), 'fb-verify-'));
execFileSync('unzip', ['-q', zip, '-d', dir]);

const listing = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf-8' })
  .split('\n').map((s) => s.trim()).filter(Boolean);
check(listing.length <= 20000, `条目 ${listing.length} ≤ 20000`, '条目数超过 20000');
const badPath = listing.find((p) => isAbsolute(p) || p.includes(':') || p.split('/').includes('..'));
check(!badPath, '条目路径均为相对路径', `非法条目路径：${badPath}`);

// ② 清单
const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8'));
const manifest = pkg.workstudio;
check(Boolean(manifest), 'package.json 含 workstudio 清单', '缺少 workstudio 清单');
check(ID_RE.test(manifest.id), `插件 id "${manifest.id}" 格式合法`, `插件 id 非法：${manifest.id}`);
check(!RESERVED.has(manifest.id), `插件 id "${manifest.id}" 未被保留`, `插件 id 保留：${manifest.id}`);
check(Boolean(manifest.pages?.content), '清单声明了内容页', '缺少内容页声明');
check(existsSync(join(dir, manifest.pages.content)), `内容页存在：${manifest.pages.content}`, '内容页文件不存在');

const entry = typeof pkg.exports === 'string' ? pkg.exports : pkg.exports?.['./workstudio'];
check(Boolean(entry) && existsSync(join(dir, entry)), `引擎入口存在：${entry}`, '缺少 exports["./workstudio"] 或文件不存在');

// ③ 命令契约
const raw = JSON.parse(readFileSync(join(dir, 'commands.json'), 'utf-8'));
const statics = Array.isArray(raw) ? raw : raw.commands;
const badName = statics.find((c) => !c.name.startsWith(`${manifest.id}.`));
check(!badName, '命令名均以 <id>. 开头', `命令名前缀不符：${badName?.name}`);
const missingExit = statics.find((c) => !c.exitCodes);
check(!missingExit, '命令均带 exitCodes', `缺少 exitCodes：${missingExit?.name}`);

const mod = await import(pathToFileURL(join(dir, entry)).href);
const dynamic = mod.workstudio?.commands ?? {};
const staticNames = new Set(statics.map((c) => c.name));
const dynamicNames = new Set(Object.keys(dynamic));
const onlyStatic = [...staticNames].filter((n) => !dynamicNames.has(n));
const onlyDynamic = [...dynamicNames].filter((n) => !staticNames.has(n));
check(!onlyStatic.length && !onlyDynamic.length,
  `静态描述与实现一一对应（${staticNames.size} 条命令）`,
  `命令不一致：缺实现 ${onlyStatic.join(',') || '-'}；缺描述 ${onlyDynamic.join(',') || '-'}`);

// ④ 幂等性提示
const jsonl = statics.map((c) => `  ${c.name}`).join('\n');
console.log(`\n插件 ${manifest.id}@${pkg.version}  ·  ${manifest.pages.content}\n命令：\n${jsonl}\n`);
pass.forEach((m) => console.log(`  ✓ ${m}`));
problems.forEach((m) => console.log(`  ✗ ${m}`));
rmSync(dir, { recursive: true, force: true });
console.log(problems.length ? `\n未通过 ${problems.length} 项` : '\n全部通过');
process.exit(problems.length ? 1 : 0);
