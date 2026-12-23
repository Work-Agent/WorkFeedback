#!/usr/bin/env node
/**
 * 自动化测试入口。
 *
 *   npm test                # 单元 + 端到端(假钉钉) + 渲染
 *   npm run test:unit
 *   npm run test:e2e
 *   npm run test:render
 *   npm run test:live       # 真实钉钉（只读，需要环境变量）
 */
// 单元/端到端测试使用隔离的假 scope，不配置真实收集接口，不会写生产表

import { runUnit } from './unit.mjs';
import { runE2EFake } from './e2e-fake.mjs';
import { runRender } from './render.mjs';
import { load as loadFixture } from './lib/fixture.mjs';

const only = process.argv[2];
const results = [];

const t0 = Date.now();
const fixture = await loadFixture();

console.log('\n反馈插件 · 自动化测试');
console.log(`夹具：${fixture.total} 条演示反馈（${fixture.source.name}，快照于 ${fixture.fetchedAt.slice(0, 19).replace('T', ' ')}）`);

const suites = {
  unit: ['单元', runUnit],
  e2e: ['端到端', runE2EFake],
  render: ['渲染', runRender],
};

for (const [key, [label, fn]] of Object.entries(suites)) {
  if (only && only !== key) continue;
  results.push(await fn());
}

if (only === 'live') {
  const { runLive } = await import('./live.mjs');
  results.push(await runLive());
}

const pad = (n) => String(n).padStart(2, ' ');

console.log('\n' + '─'.repeat(46));
let pass = 0;
let fail = 0;
for (const r of results) {
  pass += r.pass;
  fail += r.fail;
  const mark = r.fail ? '✗' : '✓';
  console.log(`${mark} ${r.name}：${pad(r.pass)} 通过${r.fail ? ` / ${r.fail} 失败` : ''}`);
  for (const f of r.fails) console.log(`    · ${f.label}\n      ${f.error.split('\n')[0]}`);
}

const seconds = ((Date.now() - t0) / 1000).toFixed(1);
console.log('─'.repeat(46));
console.log(`共 ${pass + fail} 项：${pass} 通过，${fail} 失败（${seconds}s）`);

if (fail) {
  console.log('\n失败详情见上，或用 npm run test:unit / test:e2e / test:render 单独排查。\n');
  process.exit(1);
}
console.log('\n全部通过。\n');
