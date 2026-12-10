#!/usr/bin/env node
/**
 * Sinh `packages/features/chat/src/lib/emoji/emoji-data.generated.ts` từ dữ liệu emojibase (tiếng Việt + mã gõ tắt tiếng Anh).
 * Mã điểm Unicode được lưu dạng chữ hex, không viết ký tự emoji vào mã nguồn. Chạy lại khi nâng emojibase-data:
 *
 *   node tools/chat/build-emoji-data.mjs
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const pnpm = resolve(root, 'node_modules/.pnpm');
const pkg = readdirSync(pnpm).find((name) => name.startsWith('emojibase-data@'));
if (!pkg) throw new Error('Chưa cài emojibase-data (pnpm install).');
const base = resolve(pnpm, pkg, 'node_modules/emojibase-data');
const read = (path) => JSON.parse(readFileSync(resolve(base, path), 'utf8'));
const data = read('vi/data.json');
const shortcodes = read('en/shortcodes/emojibase.json');
const messages = read('vi/messages.json');

/** Bản Unicode emoji mới nhất mà dữ liệu mang theo; bản mới hơn thường chưa có chữ vẽ trên máy người dùng. */
const MAX_VERSION = 16;
const GROUP_IDS = ['smileys', 'people', 'component', 'animals', 'food', 'travel', 'activities', 'objects', 'symbols', 'flags'];
const GROUP_LABELS = { smileys: 'Mặt cười', people: 'Cử chỉ & người', animals: 'Động vật', food: 'Ăn uống', travel: 'Du lịch', activities: 'Hoạt động', objects: 'Đồ vật', symbols: 'Ký hiệu', flags: 'Cờ' };

const groups = new Map();
for (const entry of data) {
  if (entry.group === undefined || entry.group === 2 || entry.order === undefined || (entry.version ?? 0) > MAX_VERSION) continue;
  const id = GROUP_IDS[entry.group];
  if (!groups.has(id)) groups.set(id, []);
  const skins = (entry.skins ?? []).filter((skin) => typeof skin.tone === 'number').sort((a, b) => a.tone - b.tone).map((skin) => skin.hexcode.toLowerCase());
  const codes = shortcodes[entry.hexcode];
  groups.get(id).push({
    order: entry.order,
    row: [
      entry.hexcode.toLowerCase(),
      entry.label,
      (entry.tags ?? []).slice(0, 8).join('|'),
      entry.version ?? 0,
      codes === undefined ? '' : [codes].flat().slice(0, 3).join(' '),
      skins.length === 5 ? skins.join(' ') : '',
    ],
  });
}
const out = GROUP_IDS.filter((id) => groups.has(id)).map((id) => ({
  id,
  label: GROUP_LABELS[id] ?? messages.groups.find((g) => g.key === id)?.message ?? id,
  items: groups.get(id).sort((a, b) => a.order - b.order).map((item) => item.row),
}));
const total = out.reduce((sum, group) => sum + group.items.length, 0);
const file = resolve(root, 'packages/features/chat/src/lib/emoji/emoji-data.generated.ts');
writeFileSync(
  file,
  `// Sinh bởi tools/chat/build-emoji-data.mjs từ emojibase-data (${total} biểu tượng). Không sửa tay.
// Mỗi mục: [mã hex (nối bằng -), tên tiếng Việt, từ khoá (|), bản Unicode, mã gõ tắt (cách nhau dấu cách), 5 biến thể màu da (cách nhau dấu cách)].
export type EmojiRow = readonly [hex: string, label: string, tags: string, version: number, shortcodes: string, skins: string];
export interface EmojiGroupData {
  readonly id: string;
  readonly label: string;
  readonly items: readonly EmojiRow[];
}
export const EMOJI_GROUPS: readonly EmojiGroupData[] = JSON.parse(${JSON.stringify(JSON.stringify(out))});
`,
);
console.log(`${total} biểu tượng, ${out.length} nhóm, ${(readFileSync(file).length / 1024).toFixed(0)} KB.`);
