/**
 * 渲染测试：用无头 Chrome 真跑一遍页面。
 *
 * 做法是把页面和一份假桥接塞进临时 HTML，页面内自己跑一串交互断言，
 * 结果写进 <pre id="__result">，再用 --dump-dom 捞出来。
 * 这样测的是真 DOM，不是「代码看起来对」。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { makeRunner, eq } from './lib/assert.mjs';
import { load as loadFixture } from './lib/fixture.mjs';

const CANDIDATES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
].filter(Boolean);

function findChrome() {
  for (const p of CANDIDATES) if (p && existsSync(p)) return p;
  return '';
}

/** 夹具行 → 页面看板要的形状。 */
function toFeedItem(row, i) {
  const dept = row.dept || '';
  return {
    // 故意给一个又长又臭的 msgId，用来验证卡片上显示的是短码而不是它
    id: `msg${'Ab3dEf7'.repeat(5)}==`,
    key: `rec-${i + 1}`,
    recordId: `rec-${i + 1}`,
    type: row.type,
    plugin: 'WorkStudio',
    version: '待确认',
    text: row.text,
    env: 'macOS 15.5',
    name: row.name,
    dept,
    deptShort: dept ? dept.split('-').pop() : '',
    at: row.at,
    ts: Date.parse(row.at.replace(/-/g, '/')),
    status: 'todo',
    state: '',
    shots: [],
  };
}

/** 和引擎同一套规则：按提交时间升序发全局流水号，保证两边算出来一致。 */
const PREFIX = { 需求建议: 'REQ', 使用BUG: 'BUG', 使用咨询: 'ASK', 其他: 'OTH' };

function assignCodes(items) {
  const order = items.map((it, i) => i).sort((a, b) => (items[a].ts || 0) - (items[b].ts || 0) || a - b);
  const out = items.slice();
  order.forEach((idx, n) => {
    out[idx] = { ...out[idx], code: `${PREFIX[out[idx].type] || 'FB'}-${String(n + 1).padStart(4, '0')}`, seq: n + 1 };
  });
  return out;
}

/** 假桥接：把 feed 直接喂成夹具数据，别的命令给最小可用返回。 */
function mockScript(items) {
  const data = JSON.stringify(items).replace(/</g, '\\u003c');
  return `<script>
window.__CALLS__ = [];
window.workStudio = {
  command: async function (domain, resource, action, input) {
    window.__CALLS__.push({ action: action, input: input });
    if (action === 'feed') return { ok: true, data: { source: 'dingtalk', baseId: 'BASE123', sheet: '修改意见', total: ${items.length}, items: window.__ITEMS__ } };
    if (action === 'saveShot') return { ok: true, data: { name: input && input.name || 'shot.png' } };
    if (action === 'list') return { ok: true, data: { total: 0, items: [] } };
    if (action === 'submit') {
      let shots = [];
      try { shots = JSON.parse((input && input.shots) || '[]'); } catch {}
      const n = shots.length || (input && input.shot ? 1 : 0);
      return { ok: true, data: { id: 'FB-TEST-1', type: input && input.type, shot: n > 0, shots: n, uploaded: false, dingtalk: { written: false, note: '未配置钉钉表格' }, notify: { sent: false, note: '' } } };
    }
    if (action === 'setState') return { ok: true, data: { synced: true, local: false, note: '' } };
    if (action === 'state') return { ok: true, data: { total: 0, shotCount: 0, profile: {}, dingtalk: { enabled: true, written: 0, appendEnv: true }, env: { label: 'macOS 15.5', arch: 'arm64', runtime: {} } } };
    return { ok: true, data: {} };
  },
  fileToken: async function () { return { token: 'in:x' }; }
};
window.__ITEMS__ = ${data};
</script>`;
}

function buildHarness(html, items) {
  const mock = mockScript(items);

  const driver = `<script>
(function () {
  const out = [];
  const check = (label, fn) => {
    try {
      const detail = fn();
      out.push({ label: label, ok: true, detail: String(detail == null ? '' : detail) });
    } catch (e) {
      out.push({ label: label, ok: false, detail: String(e && e.message || e) });
    }
  };
  const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
  // 需要等异步结果（点提交之类）用这个，别用同步版
  const acheck = async (label, fn) => {
    try {
      const detail = await fn();
      out.push({ label: label, ok: true, detail: String(detail == null ? '' : detail) });
    } catch (e) {
      out.push({ label: label, ok: false, detail: String(e && e.message || e) });
    }
  };
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, label, ms) => {
    const end = Date.now() + (ms || 3000);
    while (Date.now() < end) {
      if (fn()) return true;
      await sleep(30);
    }
    throw new Error('等待超时：' + label);
  };
  const cards = () => $$('#feedBoard .fcard');
  const colCards = (s) => $$('#feedBoard .fcol[data-status="' + s + '"] .fcard');
  const rows = () => $$('#feedList .lrow');

  (async function () {
    // 页面自身的 IIFE 在下一个 script 里，等它先把事件挂上
    await sleep(150);
    await waitFor(() => document.querySelector('#tabs'), '页面初始化');

    check('默认落在「写反馈」页签', () => {
      assert($('#pane-write').classList.contains('on'), '写反馈面板没显示');
      assert(!$('#pane-feed').classList.contains('on'), '看反馈面板不该显示');
      return 'ok';
    });

    /* ---------- 截图：一次粘两张 ---------- */
    const fakeFile = (name, size) => new File([new Uint8Array(size || 2048)], name, { type: 'image/png' });
    const pasteFiles = (files) => {
      const ev = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'clipboardData', {
        value: { items: files.map((f) => ({ type: f.type, getAsFile: () => f })) },
      });
      document.dispatchEvent(ev);
    };
    const thumbs = () => $$('#shotGrid .shot-thumb');

    check('一次粘贴两张图，出两个缩略图', () => {
      pasteFiles([fakeFile('paste-a.png'), fakeFile('paste-b.png')]);
      assert(thumbs().length === 2, '缩略图数量应为 2，实际 ' + thumbs().length);
      assert($$('#shotGrid img').length === 2, '缩略图里缺 img');
      return $('#shotCnt').textContent.trim();
    });

    check('缩略图是小方块，不再用原图撑开布局', () => {
      const r = thumbs()[0].getBoundingClientRect();
      assert(r.width <= 130 && r.height <= 130, '缩略图太大了：' + Math.round(r.width) + '×' + Math.round(r.height));
      assert(Math.abs(r.width - r.height) <= 2, '缩略图应该是方的：' + Math.round(r.width) + '×' + Math.round(r.height));
      const zone = $('#shotZone').getBoundingClientRect();
      assert(zone.bottom <= thumbs()[0].getBoundingClientRect().top + 1, '缩略图压住了选择框');
      const label = document.querySelector('.field .label').getBoundingClientRect();
      assert(label.bottom <= zone.top + 1, '选择框压住了「截图」小标题');
      return Math.round(r.width) + '×' + Math.round(r.height);
    });

    check('粘第二张不会顶掉第一张', () => {
      pasteFiles([fakeFile('paste-c.png')]);
      assert(thumbs().length === 3, '应该是 3 张，实际 ' + thumbs().length);
      return $('#shotCnt').textContent.trim();
    });

    check('点 × 只删这一张', () => {
      thumbs()[1].querySelector('.x').click();
      assert(thumbs().length === 2, '删完应该剩 2 张，实际 ' + thumbs().length);
      return $('#shotCnt').textContent.trim();
    });

    await acheck('提交时把两张的落盘文件名一起交上去', async () => {
      $('#text').value = '两张图的问题';
      $('#text').dispatchEvent(new Event('input'));
      $('#submit').click();
      await waitFor(() => window.__CALLS__.some((c) => c.action === 'submit'), 'submit 调用');
      const hit = window.__CALLS__.filter((c) => c.action === 'submit').pop();
      const saved = JSON.parse(hit.input.savedShots || '[]');
      assert(Array.isArray(saved), '提交参数里应该有 savedShots 数组');
      assert(saved.length === 2, '应该带 2 个落盘文件，实际 ' + saved.length);
      assert(!hit.input.shot, '不该再走单张的老字段');
      return saved.length + ' 个落盘文件';
    });

    check('提交完截图区自动清空', () => {
      assert(thumbs().length === 0, '提交后还留着 ' + thumbs().length + ' 张');
      assert($('#shotCnt').textContent.trim() === '', '计数没清掉');
      return 'ok';
    });

    check('切换类型时 placeholder 保持统一', () => {
      const expected = '描述越具体越好：想到什么写什么，都行。 可直接粘贴截图，支持多张。';
      assert($('#text').placeholder === expected, '初始 placeholder 不对：' + $('#text').placeholder);
      for (const type of ['需求建议', '使用咨询', '使用BUG', '其他']) {
        document.querySelector('#seg button[data-type="' + type + '"]').click();
        assert($('#text').placeholder === expected, type + ' 的 placeholder 变了：' + $('#text').placeholder);
      }
      return '统一占位';
    });

    check('切类型时说明条、按钮文案、描述模板一起变', () => {
      const tipName = () => $('#typeTipName').textContent;
      const tipText = () => $('#typeTipText').textContent;
      const btn = () => $('#submit').textContent.trim();

      $('#text').value = '';
      document.querySelector('#seg button[data-type="需求建议"]').click();
      const req = { name: tipName(), text: tipText(), btn: btn(), val: $('#text').value };
      assert(req.name === '需求建议', '说明条类型名不对：' + req.name);
      assert(req.text.includes('希望变成怎样'), '需求建议的说明不对：' + req.text);
      assert(req.btn === '提交需求', '按钮文案不对：' + req.btn);
      assert(req.val.includes('【期望】'), '没有预填需求模板：' + req.val);

      document.querySelector('#seg button[data-type="使用BUG"]').click();
      assert(tipName() === '使用BUG', '切 BUG 后类型名没变');
      assert(tipText() !== req.text, '说明文案没变');
      assert(btn() === '提交 BUG', '按钮没变：' + btn());
      assert($('#text').value.includes('【复现步骤】'), '模板没换：' + $('#text').value);
      assert($('#typeTip').dataset.t === '使用BUG', '说明条配色没跟着换');
      return req.btn + ' → ' + btn();
    });

    check('有内容时切类型不覆盖用户写的字', () => {
      $('#text').value = '我自己写的描述';
      $('#text').dispatchEvent(new Event('input'));
      document.querySelector('#seg button[data-type="使用咨询"]').click();
      assert($('#text').value === '我自己写的描述', '用户内容被覆盖了：' + $('#text').value);
      assert($('#typeTip').dataset.t === '使用咨询', '说明条没跟着换');
      assert($('#submit').textContent.trim() === '提交咨询', '按钮没跟着换');
      return '保留原文';
    });

    // 切到看反馈
    document.querySelector('.tab[data-tab="feed"]').click();
    await waitFor(() => cards().length > 0, '看板卡片渲染');

    check('看板默认渲染三列', () => {
      const cols = $$('#feedBoard .fcol');
      assert(cols.length === 3, '列数应为 3，实际 ' + cols.length);
      const names = cols.map((c) => c.querySelector('.fcol-h').textContent.trim().replace(/\\s+/g, ''));
      assert(names[0].startsWith('待处理'), '第一列应为待处理：' + names[0]);
      assert(names[1].startsWith('处理中'), '第二列应为处理中');
      assert(names[2].startsWith('已解决'), '第三列应为已解决');
      return names.join(' / ');
    });

    check('全部数据落在「待处理」列', () => {
      assert(colCards('todo').length === window.__ITEMS__.length, '待处理列条数不对：' + colCards('todo').length);
      assert(colCards('doing').length === 0 && colCards('done').length === 0, '其他列不该有卡片');
      return colCards('todo').length + ' 张卡';
    });

    check('卡片信息完整：类型/优先级/描述/姓名/时间', () => {
      const c = cards()[0];
      assert(c.querySelector('.tag'), '缺类型标签');
      assert(/^P[0-3]$/.test(c.querySelector('.pchip').textContent.trim()), '优先级标记不对');
      assert(c.querySelector('.fc-desc').textContent.length > 0, '描述为空');
      assert(c.querySelector('.av').textContent.trim().length === 1, '头像首字缺失');
      assert(/\\d{1,2}\\/\\d{1,2}\\s\\d{2}:\\d{2}/.test(c.querySelector('time').textContent), '时间格式不对');
      return c.querySelector('.fc-id').textContent;
    });

    check('卡片编号用短码，长 msgId 只留在 hover 提示里', () => {
      const c = cards()[0];
      const idEl = c.querySelector('.fc-id');
      const shown = idEl.textContent.trim();
      const key = c.dataset.key;
      const src = window.__ITEMS__.find((i) => i.key === key);
      assert(src && src.code, '夹具里该有 code：' + key);
      assert(shown === src.code, '卡片显示的应是短码 ' + src.code + '，实际 ' + shown);
      assert(/^(REQ|BUG|ASK|OTH|FB)-\\d{4}$/.test(shown), '短码格式不对：' + shown);
      assert(shown.length <= 8, '短码不该超过 8 个字符：' + shown);
      assert((idEl.getAttribute('title') || '').includes('msg'), 'hover 里该留着完整 msgId');
      return shown + ' ← ' + shown.length + ' 字';
    });

    check('统计行显示「显示 X / N 条」', () => {
      const text = $('#feedStats').textContent;
      assert(/显示\\s*\\d+\\s*\\/\\s*${items.length}\\s*条/.test(text.replace(/\\s+/g, ' ')), '统计文案不对：' + text);
      return text.replace(/\\s+/g, ' ');
    });

    // 类型筛选
    const bugCount = window.__ITEMS__.filter((i) => i.type === '使用BUG').length;
    document.querySelector('#feedType .chip[data-t="使用BUG"]').click();
    await sleep(60);
    check('类型筛选只留下 BUG', () => {
      assert(cards().length === bugCount, 'BUG 卡片数应为 ' + bugCount + '，实际 ' + cards().length);
      assert($('#feedStats').textContent.includes(String(bugCount)), '统计没跟着变');
      return bugCount + ' 张';
    });

    // 列表视图
    document.querySelector('#feedView button[data-v="list"]').click();
    await sleep(60);
    check('列表视图行数与看板一致，状态条隐藏', () => {
      assert($('#feedList').classList.contains('on'), '列表没显示');
      assert(!$('#feedBoard').classList.contains('on'), '看板该隐藏');
      assert(rows().length === bugCount, '列表行数应为 ' + bugCount + '，实际 ' + rows().length);
      assert(getComputedStyle($('#stabs')).display === 'none', '列表下状态切换条该隐藏');
      return rows().length + ' 行';
    });

    check('列表行含类型、描述、人、状态', () => {
      const r = rows()[0];
      assert(r.querySelector('.tag'), '缺类型');
      assert(r.querySelector('.lmain p').textContent.length > 0, '缺描述');
      assert(r.querySelector('.lsub').textContent.includes('·'), '缺人名部门');
      assert(/待处理|处理中|已解决/.test(r.querySelector('.lst').textContent), '缺状态');
      return r.querySelector('.lst').textContent.trim();
    });

    check('列表行右上角也带短码，方便在群里对号', () => {
      const codes = rows().map((r) => {
        const el = r.querySelector('.lcode');
        assert(el, '列表行缺短码');
        const t = el.textContent.trim();
        assert(/^(REQ|BUG|ASK|OTH|FB)-\\d{4}$/.test(t), '短码格式不对：' + t);
        return t;
      });
      assert(new Set(codes).size === codes.length, '短码不该重复：' + codes.join(','));
      return codes[0] + ' … ' + codes[codes.length - 1];
    });

    // 回看板，测状态推进
    document.querySelector('#feedView button[data-v="board"]').click();
    await sleep(60);
    const firstKey = cards()[0].dataset.key;
    cards()[0].querySelector('.stbtns button[data-s="doing"]').click();
    await sleep(80);

    check('点「处理中」把卡片移到对应列', () => {
      assert(colCards('doing').length >= 1, '处理中列没有卡片');
      const moved = colCards('doing').some((c) => c.dataset.key === firstKey);
      assert(moved, '移动的不是目标卡片');
      return 'ok';
    });

    check('推进状态调用了 setState', () => {
      const hit = window.__CALLS__.filter((c) => c.action === 'setState' && c.input.key === firstKey);
      assert(hit.length === 1, 'setState 调用次数应为 1，实际 ' + hit.length);
      assert(hit[0].input.status === 'doing', '状态参数不对');
      return JSON.stringify(hit[0].input);
    });

    // 状态筛选
    document.querySelector('#feedStat').value = 'done';
    document.querySelector('#feedStat').dispatchEvent(new Event('change'));
    await sleep(60);
    check('筛「已解决」时给出空态提示', () => {
      assert(cards().length === 0, '不该有卡片');
      assert(document.querySelector('#feedBoard .empty'), '缺空态文案');
      return document.querySelector('#feedBoard .empty').textContent.trim();
    });

    document.querySelector('#feedStat').value = 'all';
    document.querySelector('#feedStat').dispatchEvent(new Event('change'));
    await sleep(60);

    // 部门筛选（先把类型筛选复位，否则统计口径不一致）
    document.querySelector('#feedType .chip[data-t="all"]').click();
    await sleep(60);
    const deptSel = $('#feedDept');
    check('部门下拉从数据里生成', () => {
      assert(deptSel.options.length > 1, '没有生成部门选项');
      return deptSel.options.length - 1 + ' 个部门';
    });

    const deptValue = deptSel.options[1].value;
    const deptCount = window.__ITEMS__.filter((i) => i.deptShort === deptValue).length;
    deptSel.value = deptValue;
    deptSel.dispatchEvent(new Event('change'));
    await sleep(60);
    check('按部门筛选生效', () => {
      const shown = cards();
      if (shown.length !== deptCount) {
        const expectKeys = window.__ITEMS__.filter((i) => i.deptShort === deptValue).map((i) => i.key);
        throw new Error('该部门应有 ' + deptCount + ' 张，实际 ' + shown.length
          + '；期望 ' + expectKeys.join(',') + '；实际 ' + shown.map((c) => c.dataset.key).join(','));
      }
      return deptValue + '：' + deptCount + ' 张';
    });

    // 卡片展开
    check('点卡片能展开详情', () => {
      const c = cards()[0];
      c.click();
      assert(c.classList.contains('open'), '卡片没展开');
      const extra = c.querySelector('.fc-extra');
      assert(getComputedStyle(extra).display !== 'none', '详情区没显示');
      return 'ok';
    });

    document.getElementById('__result').textContent = '__RESULT_START__' + JSON.stringify(out) + '__RESULT_END__';
    document.title = 'done';
  })().catch((e) => {
    out.push({ label: '页面脚本异常', ok: false, detail: String(e && e.stack || e) });
    document.getElementById('__result').textContent = '__RESULT_START__' + JSON.stringify(out) + '__RESULT_END__';
  });
})();
</script>`;

  // 用函数式 replace：字符串替换里 `$$` 会被当成转义，把注入脚本里的 $$ 吃掉
  return html
    .replace('<div class="toast" id="toast"></div>', () => '<div class="toast" id="toast"></div>\n<pre id="__result" style="display:none"></pre>')
    .replace('<script>\n(function(){', () => `${mock}\n${driver}\n<script>\n(function(){`);
}

/**
 * 窄屏专用：验证写反馈表单在 500px 窗口里不横向溢出。
 */
function buildNarrowHarness(html, items) {
  const mock = mockScript(items);

  const driver = `<script>
(function () {
  const out = [];
  const check = (label, fn) => {
    try {
      const detail = fn();
      out.push({ label: label, ok: true, detail: String(detail == null ? '' : detail) });
    } catch (e) {
      out.push({ label: label, ok: false, detail: String(e && e.message || e) });
    }
  };
  const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, label, ms) => {
    const end = Date.now() + (ms || 3000);
    while (Date.now() < end) {
      if (fn()) return true;
      await sleep(30);
    }
    throw new Error('等待超时：' + label);
  };
  (async function () {
    await sleep(150);
    await waitFor(() => document.querySelector('#submit'), '页面初始化');

    check('窄屏默认只显示写反馈表单', () => {
      assert(getComputedStyle(document.querySelector('#tabs')).display === 'none', '页签不该显示');
      assert(document.querySelector('#pane-write').classList.contains('on'), '写反馈面板没显示');
      assert(document.querySelector('#pane-feed').getBoundingClientRect().width === 0, '看反馈面板不该占布局');
      return '写反馈表单';
    });

    check('窄屏表单不横向溢出', () => {
      const width = document.documentElement.scrollWidth;
      assert(width <= window.innerWidth + 1, '页面横向滚动：' + width + ' > ' + window.innerWidth);
      for (const sel of ['#text', '#shotZone', '#submit']) {
        const r = document.querySelector(sel).getBoundingClientRect();
        assert(r.width > 0, sel + ' 不可见');
        assert(r.right <= window.innerWidth + 1, sel + ' 右溢出 ' + Math.round(r.right - window.innerWidth) + 'px');
      }
      return '无横向溢出';
    });

    check('窄屏提交按钮完整可见', () => {
      const b = document.querySelector('#submit').getBoundingClientRect();
      assert(b.bottom <= document.documentElement.scrollHeight, '提交按钮超出文档');
      return Math.round(b.width) + '×' + Math.round(b.height);
    });
  })().catch((e) => {
    out.push({ label: '窄屏页面脚本异常', ok: false, detail: String(e && e.stack || e) });
  });
  document.getElementById('__result').textContent = '__RESULT_START__' + JSON.stringify(out) + '__RESULT_END__';
})();
</script>`;

  return html
    .replace('<div class="toast" id="toast"></div>', () => '<div class="toast" id="toast"></div>\n<pre id="__result" style="display:none"></pre>')
    .replace('<script>\n(function(){', () => `${mock}\n${driver}\n<script>\n(function(){`);
}

/** 跑一次无头 Chrome，捞回页面自己写出来的断言结果。 */
function runChrome(chrome, file, size) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'fb-chrome-'));
  try {
    const proc = spawnSync(
      chrome,
      [
        '--headless',
        '--disable-gpu',
        '--no-sandbox',
        '--hide-scrollbars',
        '--force-prefers-reduced-motion',
        '--virtual-time-budget=6000',
        `--user-data-dir=${userDataDir}`,
        `--window-size=${size}`,
        '--dump-dom',
        file,
      ],
      { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024, timeout: 90000 },
    );
    return proc;
  } finally {
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

/** 从 dump 出来的 DOM 里解出断言数组；拿不到返回 null。 */
function readResults(dom) {
  // 脚本源码里也有这两个标记，得从 <pre id="__result"> 之后开始找
  const anchor = dom.indexOf('id="__result"');
  const start = anchor >= 0 ? dom.indexOf('__RESULT_START__', anchor) : -1;
  const end = start >= 0 ? dom.indexOf('__RESULT_END__', start) : -1;
  if (start < 0 || end < 0) return null;
  const raw = dom.slice(start + '__RESULT_START__'.length, end);
  const decoded = raw.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  return JSON.parse(decoded);
}

export async function runRender() {
  const t = makeRunner('页面渲染（无头 Chrome）');
  const chrome = findChrome();

  if (!chrome) {
    t.test('找不到浏览器，跳过渲染测试', () => {
      throw new Error('没找到 Chrome / Edge / Chromium，可用 CHROME=/path/to/chrome 指定');
    });
    return t.run();
  }

  const fixture = await loadFixture();
  const items = assignCodes(fixture.rows.map(toFeedItem));
  const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf-8');

  const dir = await mkdtemp(join(tmpdir(), 'fb-render-'));
  const wide = join(dir, 'harness.html');
  const narrow = join(dir, 'narrow.html');
  await writeFile(wide, buildHarness(html, items), 'utf-8');
  await writeFile(narrow, buildNarrowHarness(html, items), 'utf-8');

  const runs = [
    { label: '宽屏', file: wide, size: '900,1400' },
    { label: '窄屏', file: narrow, size: '500,1200' },
  ];

  const results = [];
  for (const run of runs) {
    const proc = runChrome(chrome, run.file, run.size);
    const got = readResults(proc.stdout || '');
    if (!got) {
      t.test(`${run.label}：页面没跑出结果`, () => {
        throw new Error(`浏览器没有产出断言结果\n      stderr: ${(proc.stderr || '').slice(-400)}`);
      });
      continue;
    }
    results.push(...got);
  }

  for (const r of results) {
    t.test(r.label, () => {
      if (!r.ok) throw new Error(r.detail);
      return r.detail;
    });
  }

  return t.run();
}
