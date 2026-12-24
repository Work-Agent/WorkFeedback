/**
 * 员工用自己的钉钉授权，把一条反馈直接追加到「反馈群问题记录清单」。
 *
 * 不经过任何收集服务，也不使用共享 token：DWS 的登录态由插件自己保存。
 * 列顺序与旧收集服务保持一致，换表时只改 FEEDBACK_TABLE。
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';

export const FEEDBACK_TABLE = {
  name: '反馈群问题记录清单',
  node: 'gwva2dxOW4KgzkMEhnM0OAnP8bkz3BRL',
  sheetId: 'kgqie6hm',
};

const TYPES = ['需求建议', '使用BUG', '使用咨询', '其他'];
const STATUS = '未处理';

function str(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function messageOf(error) {
  return String(error?.message || error || '未知错误').slice(0, 300);
}

function ensureOk(result, action) {
  if (result?.success === false || result?.error) {
    const message =
      result?.error?.message || result?.error?.msg || result?.message || result?.errorMsg || result?.error;
    throw new Error(`${action}：${typeof message === 'string' ? message : 'DWS 返回失败'}`);
  }
  return result;
}

function cellValue(cell) {
  if (cell == null) return '';
  if (typeof cell === 'string' || typeof cell === 'number' || typeof cell === 'boolean') return String(cell);
  if (typeof cell === 'object' && 'value' in cell) return cell.value == null ? '' : String(cell.value);
  return '';
}

function formatTime(at) {
  let d = new Date(String(at || '').replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

async function readRows(auth, table, maxRows) {
  const data = ensureOk(
    await auth.call(
      [
        'sheet',
        '+read',
        '--node',
        table.node,
        '--sheet-id',
        table.sheetId,
        '--range',
        `A1:M${maxRows}`,
      ],
      { timeout: 120_000, maxBuffer: 32 * 1024 * 1024 },
    ),
    '读取反馈表失败',
  );
  const cells = data?.data?.cells || data?.cells || [];
  const indices = data?.data?.rowIndices || data?.rowIndices || [];
  return cells.map((row, i) => {
    const values = row.map(cellValue);
    while (values.length < 13) values.push('');
    return {
      row: Number(indices[i]) || i + 1,
      type: values[0],
      text: values[1],
      attachment: values[2],
      note: values[3],
      handler: values[4],
      status: values[5],
      version: values[6],
      at: values[7],
      name: values[8],
      dept: values[9],
      id: values[10],
      advice: values[11],
    };
  });
}

function normalizeShots(shots) {
  return (Array.isArray(shots) ? shots : [])
    .filter((shot) => shot && Buffer.isBuffer(shot.bytes) && shot.bytes.length)
    .slice(0, 6)
    .map((shot, i) => ({
      name: str(shot.name) || `shot-${i + 1}.png`,
      bytes: shot.bytes,
    }));
}

async function uploadShots(auth, table, shots) {
  if (!shots.length) return { images: [], failed: [] };
  const dir = await mkdtemp(join(tmpdir(), 'feedback-table-'));
  const images = [];
  const failed = [];
  try {
    for (let i = 0; i < shots.length; i++) {
      const shot = shots[i];
      const ext = extname(shot.name).toLowerCase() || '.png';
      const file = join(dir, `shot-${i + 1}${ext}`);
      await writeFile(file, shot.bytes);
      try {
        const up = ensureOk(
          await auth.call(
            ['sheet', 'media-upload', '--node', table.node, '--file', file, '--name', shot.name],
            { timeout: 180_000, maxBuffer: 32 * 1024 * 1024 },
          ),
          '上传截图失败',
        );
        if (up?.resourceId && up?.resourceUrl) {
          images.push({ resourceId: up.resourceId, resourceUrl: up.resourceUrl });
        } else {
          failed.push(`${shot.name}（上传后没有拿到资源地址）`);
        }
      } catch (error) {
        failed.push(`${shot.name}（${messageOf(error)}）`);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return { images, failed };
}

function richTextCell(images, failed) {
  const texts = [];
  for (const img of images) {
    texts.push({ type: 'image', text: '', resourceId: img.resourceId, resourceUrl: img.resourceUrl });
  }
  for (const failure of failed) {
    texts.push({ type: 'text', text: `图片上传失败：${failure}\n` });
  }
  return { type: 'richText', texts };
}

/**
 * 写入一条反馈。返回的 `written` 表示表格行已经成功追加；
 * 截图更新失败不会回滚已经写入的行，而是通过 `imageErrors` / `imageNote` 说明。
 */
export async function appendFeedback(auth, table, record, shots, options = {}) {
  const maxRows = Math.min(Math.max(Number(options.maxRows) || 1000, 100), 5000);
  const rows = await readRows(auth, table, maxRows);
  const id = str(record.id);
  if (!id) throw new Error('反馈缺少消息 ID');
  const existing = rows.find((row) => row.id === id);
  if (existing) {
    return {
      written: true,
      duplicate: true,
      id,
      row: existing.row,
      table: table.name,
      images: 0,
      imageErrors: 0,
      imageNote: '',
    };
  }

  const text = str(record.text);
  if (!text) throw new Error('反馈内容不能为空');
  const type = TYPES.includes(record.type) ? record.type : '其他';
  const name = str(record.name) || auth.snapshot().name;
  const dept = str(record.dept) || auth.snapshot().dept;
  const list = normalizeShots(shots);
  const uploaded = await uploadShots(auth, table, list);

  const values = [
    [
      type,
      text,
      uploaded.images.length || uploaded.failed.length ? '图片上传中' : '',
      '',
      '',
      STATUS,
      str(record.version) || 'feedback-board',
      formatTime(record.at),
      name,
      dept,
      id,
      '',
      '',
    ],
  ];

  const appended = ensureOk(
    await auth.call(
      [
        'sheet',
        'append',
        '--node',
        table.node,
        '--sheet-id',
        table.sheetId,
        '--values',
        JSON.stringify(values),
      ],
      { timeout: 120_000, maxBuffer: 32 * 1024 * 1024 },
    ),
    '写入反馈表失败',
  );
  const a1 = String(appended?.a1Notation || appended?.data?.a1Notation || '');
  const match = a1.match(/(?:^|!)(?:[A-Z]+)?(\d+)/);
  const row = match ? Number(match[1]) : null;

  let imageNote = '';
  if (row && (uploaded.images.length || uploaded.failed.length)) {
    try {
      ensureOk(
        await auth.call([
          'sheet',
          'range',
          'update',
          '--node',
          table.node,
          '--sheet-id',
          table.sheetId,
          '--range',
          `C${row}`,
          '--values',
          JSON.stringify([[richTextCell(uploaded.images, uploaded.failed)]]),
        ]),
        '更新截图列失败',
      );
    } catch (error) {
      imageNote = messageOf(error);
    }
  }

  return {
    written: true,
    duplicate: false,
    id,
    row,
    table: table.name,
    images: uploaded.images.length,
    imageErrors: uploaded.failed.length,
    imageNote,
  };
}
