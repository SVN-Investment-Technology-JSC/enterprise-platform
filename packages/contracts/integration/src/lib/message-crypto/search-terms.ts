/**
 * Chuẩn hoá chữ cho chỉ mục tìm kiếm mù (blind index) của tin đã mã hoá.
 *
 * Mỗi từ (dãy chữ cái/chữ số Unicode) được hạ chữ thường (NFC), lấy hai biến thể: có dấu và bỏ dấu tiếng Việt (đ → d), rồi lấy
 * mọi TIỀN TỐ dài 1..`MAX_PREFIX` ký tự của mỗi biến thể. Tin lưu HMAC của các tiền tố đó; câu tìm lấy HMAC tiền tố của từng từ gõ vào
 * (gõ dở vẫn ra). Ứng viên lấy theo HMAC rồi giải mã và lọc lại đúng như cách tìm cũ (chứa chuỗi con, có/không phân biệt dấu),
 * nên kết quả chỉ khác cách cũ ở một điểm: từ ĐẦU của cụm tìm phải là ĐẦU một từ trong tin ("ợp đồng" không còn ra "hợp đồng").
 */

/** Tiền tố dài nhất được lưu; từ dài hơn vẫn tìm được (dùng tiền tố 12 ký tự rồi lọc lại sau khi giải mã). */
export const SEARCH_MAX_PREFIX = 12;
/** Trần số HMAC của một tin (tin rất dài): đủ cho khoảng vài nghìn từ khác nhau. */
export const SEARCH_MAX_TOKENS = 4000;

const WORD_SPLIT = /[^\p{L}\p{N}]+/u;
const MARKS = /\p{M}+/gu;

/** Bỏ dấu tiếng Việt (và dấu kết hợp nói chung), đ → d; đầu vào đã là chữ thường. */
export function foldDiacritics(word: string): string {
  return word.normalize('NFD').replace(MARKS, '').replace(/đ/g, 'd').normalize('NFC');
}

/** Các từ của một đoạn chữ, chữ thường NFC. */
export function searchWords(text: string): string[] {
  return text.normalize('NFC').toLowerCase().split(WORD_SPLIT).filter((word) => word.length > 0);
}

function prefixes(word: string, out: Set<string>): void {
  const chars = Array.from(word);
  const max = Math.min(chars.length, SEARCH_MAX_PREFIX);
  for (let length = 1; length <= max; length += 1) out.add(chars.slice(0, length).join(''));
}

/** Tập từ cần lưu HMAC cho một tin (theo thứ tự xuất hiện, đã bỏ trùng, có trần). */
export function indexTerms(text: string): string[] {
  const out = new Set<string>();
  for (const word of searchWords(text)) {
    prefixes(word, out);
    const folded = foldDiacritics(word);
    if (folded !== word) prefixes(folded, out);
    if (out.size >= SEARCH_MAX_TOKENS) break;
  }
  return [...out].slice(0, SEARCH_MAX_TOKENS);
}

/**
 * Từ dùng để lấy ứng viên cho một câu tìm. `accentSensitive`: cách tìm cũ phân biệt dấu (ILIKE) thì từ có dấu dùng biến thể có dấu
 * (ít ứng viên hơn); cách tìm bỏ dấu thì luôn dùng biến thể bỏ dấu. Rỗng khi câu tìm không có chữ cái/chữ số nào.
 */
export function queryTerms(query: string, accentSensitive: boolean): string[] {
  const out = new Set<string>();
  for (const word of searchWords(query)) {
    const folded = foldDiacritics(word);
    const term = accentSensitive ? word : folded;
    out.add(Array.from(term).slice(0, SEARCH_MAX_PREFIX).join(''));
  }
  return [...out];
}

/** Lọc lại như `ILIKE '%q%'` (không phân biệt hoa thường, phân biệt dấu). */
export function containsInsensitive(text: string, query: string): boolean {
  return text.normalize('NFC').toLowerCase().includes(query.normalize('NFC').toLowerCase());
}

/** Chữ thường NFC bỏ dấu tiếng Việt (đ → d): khoá so khớp "không phân biệt dấu" ("thong bao" khớp "Thông báo"). */
export function foldSearchText(text: string): string {
  return foldDiacritics(text.normalize('NFC').toLowerCase());
}

/** Lọc lại không phân biệt hoa thường VÀ không phân biệt dấu (chứa chuỗi con), như tìm của Zalo. */
export function containsFolded(text: string, query: string): boolean {
  return foldSearchText(text).includes(foldSearchText(query));
}

/** Như `containsFolded` nhưng coi mọi ký tự không phải chữ/số (`_`, `-`, `.`, khoảng trắng...) là một khoảng trắng: "Thong_Bao_Ford.docx" khớp "thong bao". */
export function containsFoldedWords(text: string, query: string): boolean {
  const words = (value: string) => ` ${foldSearchText(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')} `;
  const needle = words(query).trim();
  return needle.length > 0 && words(text).includes(needle);
}

/** Số ký tự như `char_length` của Postgres (điểm mã Unicode), để kiểm độ dài bản rõ đúng như ràng buộc CHECK cũ. */
export function plainLength(value: string): number {
  return Array.from(value).length;
}
