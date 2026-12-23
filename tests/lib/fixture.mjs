/**
 * 测试夹具：读取仓库内的演示反馈快照，不访问网络或任何外部服务。
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = join(here, '..', 'fixtures', 'source.json');

export async function load() {
  return JSON.parse(await readFile(SNAPSHOT, 'utf-8'));
}
