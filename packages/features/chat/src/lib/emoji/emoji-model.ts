import { normalizeChatStickerText } from '@enterprise-platform/contracts-chat';
import type { EmojiGroupData, EmojiRow } from './emoji-data.generated';

/**
 * Mô hình bảng emoji: dựng danh mục từ dữ liệu sinh sẵn (mã điểm Unicode dạng hex, nên mã nguồn không chứa ký tự emoji), tìm kiếm
 * không phân biệt dấu, tông màu da, mục dùng gần đây. Phần thuần (không đụng DOM) để kiểm thử.
 */

export interface EmojiEntry {
  readonly hex: string;
  readonly char: string;
  readonly label: string;
  readonly group: string;
  readonly version: number;
  /** Chữ đã bỏ dấu, dùng để tìm: tên, từ khoá và mã gõ tắt. */
  readonly search: string;
  readonly words: readonly string[];
  /** Các từ của tên (đã bỏ dấu). */
  readonly nameWords: readonly string[];
  readonly shortcodes: readonly string[];
  /** Năm biến thể màu da (từ sáng tới tối) dạng ký tự; null nếu emoji không có màu da. */
  readonly skins: readonly string[] | null;
}

export interface EmojiGroup {
  readonly id: string;
  readonly label: string;
  readonly entries: readonly EmojiEntry[];
}

export interface EmojiCatalog {
  readonly groups: readonly EmojiGroup[];
  readonly all: readonly EmojiEntry[];
  readonly byChar: ReadonlyMap<string, EmojiEntry>;
  readonly byShortcode: ReadonlyMap<string, EmojiEntry>;
}

export function charOfHex(hex: string): string {
  return String.fromCodePoint(...hex.split('-').map((part) => Number.parseInt(part, 16)));
}

/** Bỏ ký tự biến thể (fe0f) để so khớp emoji gõ vào với dữ liệu. */
export function stripVariation(value: string): string {
  return value.replace(/️/g, '');
}

function toEntry(group: string, row: EmojiRow): EmojiEntry {
  const [hex, label, tags, version, codes, skins] = row;
  const shortcodes = codes ? codes.split(' ') : [];
  const words = [label, ...(tags ? tags.split('|') : []), ...shortcodes.map((code) => code.replace(/_/g, ' '))].map(normalizeChatStickerText);
  return {
    hex,
    char: charOfHex(hex),
    label,
    group,
    version,
    search: words.join('|'),
    words,
    nameWords: (words[0] ?? '').split(' '),
    shortcodes,
    skins: skins ? skins.split(' ').map(charOfHex) : null,
  };
}

export interface CatalogOptions {
  /** Bản Unicode emoji cao nhất máy này vẽ được (xem `detectEmojiVersion`); bản cao hơn bị ẩn để khỏi hiện ô vuông. */
  readonly maxVersion?: number;
  /** Ẩn nhóm cờ (Windows không vẽ cờ quốc gia, chỉ hiện hai chữ cái). */
  readonly hideFlags?: boolean;
}

export function buildEmojiCatalog(data: readonly EmojiGroupData[], options: CatalogOptions = {}): EmojiCatalog {
  const maxVersion = options.maxVersion ?? Number.POSITIVE_INFINITY;
  const groups: EmojiGroup[] = [];
  for (const group of data) {
    if (options.hideFlags && group.id === 'flags') continue;
    const entries = group.items.filter((row) => row[3] <= maxVersion).map((row) => toEntry(group.id, row));
    if (entries.length > 0) groups.push({ id: group.id, label: group.label, entries });
  }
  const all = groups.flatMap((group) => group.entries);
  const byChar = new Map<string, EmojiEntry>();
  const byShortcode = new Map<string, EmojiEntry>();
  for (const entry of all) {
    byChar.set(stripVariation(entry.char), entry);
    for (const skin of entry.skins ?? []) byChar.set(stripVariation(skin), entry);
    for (const code of entry.shortcodes) if (!byShortcode.has(code)) byShortcode.set(code, entry);
  }
  return { groups, all, byChar, byShortcode };
}

/** Ký tự của emoji theo tông da đã chọn (0 = mặc định, 1..5 = sáng → tối); emoji không có màu da giữ nguyên. */
export function emojiWithTone(entry: EmojiEntry, tone: number): string {
  return tone >= 1 && tone <= 5 && entry.skins ? (entry.skins[tone - 1] ?? entry.char) : entry.char;
}

/**
 * Tìm emoji theo tên, từ khoá hoặc mã gõ tắt (không phân biệt dấu và hoa thường). Mọi từ trong câu hỏi đều phải khớp;
 * tên bắt đầu bằng chữ gõ xếp trước, rồi tới từ bắt đầu, rồi chứa.
 */
export function searchEmoji(catalog: EmojiCatalog, query: string, limit = 240): EmojiEntry[] {
  const terms = normalizeChatStickerText(query).split(' ').filter(Boolean);
  if (terms.length === 0) return [];
  const scored: { entry: EmojiEntry; score: number }[] = [];
  for (const entry of catalog.all) {
    let score = 0;
    let all = true;
    for (const term of terms) {
      const best = termScore(entry, term);
      if (best === 0) {
        all = false;
        break;
      }
      score += best;
    }
    if (all) scored.push({ entry, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((item) => item.entry);
}

function termScore(entry: EmojiEntry, term: string): number {
  if (entry.nameWords.includes(term)) return 6;
  const name = entry.words[0] ?? '';
  if (name.startsWith(term)) return 5;
  if (entry.nameWords.some((word) => word.startsWith(term))) return 4;
  if (entry.words.includes(term) || entry.words.some((word) => word.split(' ').includes(term))) return 3;
  if (entry.words.some((word) => word.split(' ').some((part) => part.startsWith(term)))) return 2;
  return entry.search.includes(term) ? 1 : 0;
}

/** Gợi ý khi gõ `:tên`: mã gõ tắt (tiếng Anh) bắt đầu bằng chữ đã gõ, rồi tới khớp theo tên tiếng Việt. */
export function suggestShortcodes(catalog: EmojiCatalog, query: string, limit = 8): EmojiEntry[] {
  const q = query.toLowerCase().replace(/ /g, '_');
  if (q.length < 2) return [];
  const starts: EmojiEntry[] = [];
  const seen = new Set<EmojiEntry>();
  for (const entry of catalog.all) {
    if (entry.shortcodes.some((code) => code.startsWith(q))) {
      starts.push(entry);
      seen.add(entry);
      if (starts.length >= limit) return starts;
    }
  }
  const byName = searchEmoji(catalog, query.replace(/_/g, ' '), limit * 2).filter((entry) => !seen.has(entry));
  return [...starts, ...byName].slice(0, limit);
}

/* ------------------------- Phát hiện bản emoji máy vẽ được ------------------------- */

/** Mỗi bản Unicode emoji: một ký tự đại diện chỉ có ở bản đó (chuỗi ZWJ cho các bản bổ sung). */
const VERSION_PROBES: readonly (readonly [version: number, hex: string])[] = [
  [12, '1f9a9'],
  [13, '1f972'],
  [14, '1fae0'],
  [15, '1fae8'],
  [15.1, '1f426-200d-1f525'],
  [16, '1fae9'],
];

let detectedVersion: number | null = null;

/**
 * Bản Unicode emoji cao nhất mà trình duyệt/hệ điều hành vẽ được, đo bằng canvas (emoji màu có điểm ảnh có màu; ô vuông thiếu chữ thì
 * xám/đen). Không có canvas (môi trường kiểm thử) thì coi như vẽ được hết.
 */
export function detectEmojiVersion(): number {
  if (detectedVersion !== null) return detectedVersion;
  let supported = 16;
  // Môi trường kiểm thử (jsdom) không vẽ được canvas: coi như vẽ được hết.
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return (detectedVersion = supported);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 40;
    canvas.height = 40;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return (detectedVersion = supported);
    context.font = '28px sans-serif';
    context.textBaseline = 'top';
    const rendersColor = (hex: string): boolean => {
      const char = charOfHex(hex);
      context.clearRect(0, 0, 40, 40);
      context.fillText(char, 2, 2);
      // Chuỗi ghép (ZWJ) không được hỗ trợ bị vẽ thành nhiều hình rời: rộng hơn hẳn một ký tự.
      const first = charOfHex(hex.split('-')[0] ?? hex);
      if (hex.includes('-') && context.measureText(char).width > context.measureText(first).width * 1.6) return false;
      const { data } = context.getImageData(0, 0, 40, 40);
      for (let index = 0; index < data.length; index += 4) {
        if (data[index + 3] > 0 && (Math.abs(data[index] - data[index + 1]) > 24 || Math.abs(data[index + 1] - data[index + 2]) > 24)) return true;
      }
      return false;
    };
    supported = 11;
    for (const [version, hex] of VERSION_PROBES) {
      if (!rendersColor(hex)) break;
      supported = version;
    }
  } catch {
    supported = 16;
  }
  return (detectedVersion = supported);
}

/** Windows không vẽ cờ quốc gia thành lá cờ (chỉ hiện hai chữ cái). */
export function platformHidesFlags(): boolean {
  return typeof navigator !== 'undefined' && /windows/i.test(navigator.userAgent);
}

/* -------------------------------- Tuỳ chọn đã lưu -------------------------------- */

const RECENT_KEY = 'ep-chat-emoji-recent-v2';
const TONE_KEY = 'ep-chat-emoji-tone';
export const EMOJI_RECENT_LIMIT = 32;

function readJson(key: string): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Không lưu được thì thôi.
  }
}

export function recentEmoji(): string[] {
  const parsed = readJson(RECENT_KEY);
  return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string' && value.length > 0).slice(0, EMOJI_RECENT_LIMIT) : [];
}

export function rememberEmoji(char: string): string[] {
  const next = [char, ...recentEmoji().filter((value) => value !== char)].slice(0, EMOJI_RECENT_LIMIT);
  writeJson(RECENT_KEY, next);
  return next;
}

export function loadEmojiTone(): number {
  const value = readJson(TONE_KEY);
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 5 ? value : 0;
}

export function saveEmojiTone(tone: number): void {
  writeJson(TONE_KEY, tone);
}
