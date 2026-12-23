/** 极简断言 + 用例收集，够用就好，不引第三方测试框架。 */
export function makeRunner(name) {
  const cases = [];

  const test = (label, fn) => cases.push({ label, fn });

  const run = async () => {
    console.log(`\n── ${name}`);
    let pass = 0;
    const fails = [];
    for (const c of cases) {
      try {
        await c.fn();
        pass++;
        console.log(`  ✓ ${c.label}`);
      } catch (error) {
        fails.push({ label: c.label, error: error.message });
        console.log(`  ✗ ${c.label}`);
        console.log(`      ${error.message}`);
      }
    }
    return { name, pass, fail: fails.length, fails, total: cases.length };
  };

  return { test, run };
}

function show(v) {
  if (typeof v === 'string') return v.length > 120 ? `${JSON.stringify(v.slice(0, 120))}…` : JSON.stringify(v);
  try {
    const s = JSON.stringify(v);
    return s && s.length > 200 ? `${s.slice(0, 200)}…` : s;
  } catch {
    return String(v);
  }
}

export function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg || '值不相等'}\n      期望 ${show(expected)}\n      实际 ${show(actual)}`);
}

export function ok(value, msg) {
  if (!value) throw new Error(msg || '断言失败');
}

export function contains(haystack, needle, msg) {
  const s = String(haystack);
  if (!s.includes(needle)) throw new Error(`${msg || '缺少内容'}：找不到 ${show(needle)}\n      在 ${show(s)}`);
}

export function notContains(haystack, needle, msg) {
  const s = String(haystack);
  if (s.includes(needle)) throw new Error(`${msg || '不该包含'}：出现了 ${show(needle)}\n      在 ${show(s)}`);
}

/** 抛错断言：fn 必须扔，且消息里含 hint。 */
export async function throws(fn, hint, msg) {
  let error = null;
  try {
    await fn();
  } catch (e) {
    error = e;
  }
  if (!error) throw new Error(`${msg || '应该抛错'}，但没有`);
  if (hint && !String(error.message).includes(hint)) {
    throw new Error(`${msg || '错误信息不符'}：期望包含 ${show(hint)}，实际 ${show(error.message)}`);
  }
  return error;
}
