#!/usr/bin/env node
/**
 * Tải các tệp nhãn dán (Lottie) của Noto Emoji Animation (Google, CC BY 4.0) về `apps/web/public/stickers/noto`.
 * Danh sách mã lấy từ `packages/contracts/chat/src/lib/contracts-chat-stickers.ts` (nguồn duy nhất của bộ nhãn dán).
 * Chỉ tải từ fonts.gstatic.com theo đúng mẫu đường dẫn bên dưới; mỗi tệp phải là JSON hoạt ảnh Lottie hợp lệ.
 * Chạy lại được: tệp đã có và hợp lệ thì bỏ qua (thêm --force để tải lại). Ghi danh sách vào tools/chat/noto-stickers.manifest.json.
 *
 *   node tools/chat/download-noto-stickers.mjs [--force]
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CONTRACT = resolve(root, 'packages/contracts/chat/src/lib/contracts-chat-stickers.ts');
const OUT_DIR = resolve(root, 'apps/web/public/stickers/noto');
const MANIFEST = resolve(root, 'tools/chat/noto-stickers.manifest.json');
const HOST = 'fonts.gstatic.com';
const MAX_BYTES = 400_000;
const force = process.argv.includes('--force');

const source = await readFile(CONTRACT, 'utf8');
const codes = [...source.matchAll(/^\s*\['([0-9a-f]+(?:_[0-9a-f]+)*)',\s*'/gm)].map((match) => match[1]);
if (codes.length === 0 || new Set(codes).size !== codes.length) throw new Error('Không đọc được danh sách mã nhãn dán hoặc có mã trùng.');

function urlOf(code) {
  const url = new URL(`https://${HOST}/s/e/notoemoji/latest/${code}/lottie.json`);
  if (url.hostname !== HOST || !/^\/s\/e\/notoemoji\/latest\/[0-9a-f_]+\/lottie\.json$/.test(url.pathname)) throw new Error(`URL không hợp lệ: ${code}`);
  return url;
}

function validLottie(text) {
  if (text.length > MAX_BYTES) return false;
  try {
    const data = JSON.parse(text);
    return Boolean(data && Array.isArray(data.layers) && data.layers.length > 0 && Number.isFinite(data.w) && Number.isFinite(data.h) && Number.isFinite(data.fr) && Number.isFinite(data.op));
  } catch {
    return false;
  }
}

await mkdir(OUT_DIR, { recursive: true });
const entries = [];
const failed = [];
let next = 0;
async function worker() {
  while (next < codes.length) {
    const code = codes[next++];
    const file = resolve(OUT_DIR, `${code}.json`);
    let text = null;
    if (!force) text = await readFile(file, 'utf8').catch(() => null);
    if (text !== null && !validLottie(text)) text = null;
    if (text === null) {
      // Mã có ký tự biến thể (fe0f) mà kho không có thì thử lại bản không có ký tự đó.
      for (const candidate of [code, code.replace(/_fe0f/g, '')].filter((value, index, list) => list.indexOf(value) === index)) {
        const response = await fetch(urlOf(candidate)).catch(() => null);
        if (!response?.ok) continue;
        const body = await response.text();
        if (validLottie(body)) {
          text = body;
          break;
        }
      }
      if (text === null) {
        failed.push(code);
        continue;
      }
      await writeFile(file, text);
    }
    entries.push({ id: `noto-${code}`, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') });
  }
}
await Promise.all(Array.from({ length: 6 }, worker));
entries.sort((a, b) => a.id.localeCompare(b.id));
await writeFile(MANIFEST, `${JSON.stringify({ source: `https://${HOST}/s/e/notoemoji/latest/<mã>/lottie.json`, license: 'CC BY 4.0', count: entries.length, stickers: entries }, null, 1)}\n`);
const total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
console.log(`Đã có ${entries.length}/${codes.length} nhãn dán (${(total / 1e6).toFixed(1)} MB).`);
if (failed.length > 0) {
  console.error(`Không tải được (bỏ khỏi contracts-chat-stickers.ts): ${failed.join(', ')}`);
  process.exitCode = 1;
}
