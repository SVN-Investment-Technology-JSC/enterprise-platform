import { charOfHex } from './emoji-model';

/**
 * Gõ tắt trong ô soạn tin: `:)` `:D` `<3`... tự đổi thành emoji khi gõ khoảng trắng hoặc gửi; `:tên` gợi ý emoji theo mã gõ tắt;
 * `:tên:` đổi ngay. Biểu tượng khai bằng mã điểm Unicode (hex) để mã nguồn không chứa ký tự emoji.
 */

const EMOTICON_HEX: Readonly<Record<string, string>> = {
  ':)': '1f642',
  ':-)': '1f642',
  '=)': '1f642',
  ':D': '1f603',
  ':-D': '1f603',
  '=D': '1f603',
  ':(': '1f641',
  ':-(': '1f641',
  ';)': '1f609',
  ';-)': '1f609',
  ':P': '1f61b',
  ':p': '1f61b',
  ':-P': '1f61b',
  ':O': '1f62e',
  ':o': '1f62e',
  ':*': '1f618',
  '<3': '2764-fe0f',
  '</3': '1f494',
  ":'(": '1f622',
  ':/': '1f615',
  ':-/': '1f615',
  ':|': '1f610',
  XD: '1f606',
  xD: '1f606',
  'B)': '1f60e',
  '^^': '1f60a',
  '-_-': '1f611',
  T_T: '1f62d',
  '>:(': '1f620',
  'O:)': '1f607',
};

const MAX_EMOTICON_LENGTH = 3;

export function emoticonChar(token: string): string | null {
  const hex = Object.prototype.hasOwnProperty.call(EMOTICON_HEX, token) ? EMOTICON_HEX[token] : undefined;
  return hex ? charOfHex(hex) : null;
}

export interface TextEdit {
  readonly text: string;
  readonly caret: number;
}

/** Từ đứng ngay trước con trỏ (sau khoảng trắng hoặc đầu dòng) là biểu tượng gõ tắt thì đổi thành emoji. */
export function expandEmoticonAt(text: string, caret: number): TextEdit | null {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)(\S{2,3})$/.exec(before);
  if (!match || match[1].length > MAX_EMOTICON_LENGTH) return null;
  const emoji = emoticonChar(match[1]);
  if (!emoji) return null;
  const start = caret - match[1].length;
  return { text: text.slice(0, start) + emoji + text.slice(caret), caret: start + emoji.length };
}

/** Khi gửi: biểu tượng gõ tắt ở cuối tin cũng được đổi (không cần gõ khoảng trắng sau nó). */
export function expandTrailingEmoticon(text: string): string {
  return expandEmoticonAt(text, text.length)?.text ?? text;
}

export interface ShortcodeQuery {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

const SHORTCODE_CHARS = /^[a-z0-9_+-]+$/i;

/** `:tên` đang gõ ngay trước con trỏ (ít nhất 2 ký tự, sau khoảng trắng hoặc đầu dòng). */
export function findShortcodeQuery(text: string, caret: number): ShortcodeQuery | null {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)(:([a-z0-9_+-]{2,}))$/i.exec(before);
  if (!match) return null;
  return { start: caret - match[1].length, end: caret, query: match[2] };
}

/** `:tên:` vừa gõ xong dấu đóng: trả vị trí để thay bằng emoji nếu `lookup` biết mã đó. */
export function findClosedShortcode(text: string, caret: number, lookup: (code: string) => string | null): TextEdit | null {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)(:([a-z0-9_+-]{2,}):)$/i.exec(before);
  if (!match || !SHORTCODE_CHARS.test(match[2])) return null;
  const emoji = lookup(match[2].toLowerCase());
  if (!emoji) return null;
  const start = caret - match[1].length;
  return { text: text.slice(0, start) + emoji + text.slice(caret), caret: start + emoji.length };
}

export function replaceRange(text: string, start: number, end: number, insert: string): TextEdit {
  return { text: text.slice(0, start) + insert + text.slice(end), caret: start + insert.length };
}
