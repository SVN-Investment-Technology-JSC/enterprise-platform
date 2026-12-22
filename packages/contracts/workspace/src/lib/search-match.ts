/**
 * So khớp ô tìm của Dự án và Công việc (dùng chung web và máy chủ).
 *
 * Trước đây mỗi từ khớp như `%từ%` trên chuỗi đã bỏ dấu, nên gõ "hồng phong" thì "hong" khớp cả trong "pHÒNG", "kHÔNG" và gần như mọi
 * dự án có chữ "Phòng ..." đều hiện ra. Luật mới:
 * - Mỗi từ phải khớp ĐẦU một từ trong dữ liệu (không khớp giữa từ): "hong" khớp "Hồng", "hông", không khớp "phòng", "không".
 * - Từ gõ CÓ DẤU thì so cả dấu: "hồng" chỉ khớp "Hồng...", không khớp "Hòng", "hông". Gõ không dấu thì không phân biệt dấu như cũ.
 * - Trường mã (mã dự án, mã việc) vẫn khớp bất kỳ đoạn nào: gõ "024" vẫn ra "DA-2024-01".
 * - Phải có ĐỦ mọi từ (ở trường nào cũng được trong các trường đã chọn), như cũ.
 * Điểm liên quan để xếp kết quả: cả cụm từ đứng liền nhau đúng thứ tự (vd "Hồng Phong") lên đầu, rồi tới khớp ở trường chính (tên).
 */

export interface SearchTerm {
  /** Chữ thường, giữ dấu (NFC). */
  readonly raw: string;
  /** Chữ thường, bỏ dấu, đ thành d. */
  readonly folded: string;
  /** Người gõ có dấu: so cả dấu. */
  readonly accented: boolean;
}

export interface CompiledSearch {
  readonly terms: readonly SearchTerm[];
}

export interface SearchField {
  readonly text: string | null | undefined;
  /** Trường mã: khớp bất kỳ đoạn nào, không cần đầu từ. */
  readonly substring?: boolean;
  /** Trường chính (tên dự án, tiêu đề việc): khớp ở đây được xếp cao hơn. */
  readonly primary?: boolean;
}

const TOKEN_SPLIT = /[^\p{L}\p{M}\p{N}]+/u;

/** Chữ thường giữ dấu, dạng dựng sẵn (NFC) để "ồ" gõ kiểu tổ hợp hay dựng sẵn đều như nhau. */
export function lowerAccented(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/** Chữ thường, bỏ dấu, đ thành d. */
export function foldSearchText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

function tokens(text: string): string[] {
  return text.split(TOKEN_SPLIT).filter(Boolean);
}

/** Đọc chữ tìm thành các từ; rỗng thì `undefined` (không tìm). */
export function compileSearch(q: string | null | undefined, maxLength = 120): CompiledSearch | undefined {
  const raw = lowerAccented((q ?? '').slice(0, maxLength * 10)).slice(0, maxLength);
  const terms = tokens(raw).map((word) => {
    const folded = foldSearchText(word);
    return { raw: word, folded, accented: folded !== word };
  });
  return terms.length > 0 ? { terms } : undefined;
}

interface PreparedField {
  readonly lower: string;
  readonly folded: string;
  readonly lowerTokens: readonly string[];
  readonly foldedTokens: readonly string[];
  readonly substring: boolean;
  readonly primary: boolean;
}

function prepare(field: SearchField): PreparedField {
  const lower = lowerAccented(field.text ?? '');
  const folded = foldSearchText(lower);
  return { lower, folded, lowerTokens: tokens(lower), foldedTokens: tokens(folded), substring: Boolean(field.substring), primary: Boolean(field.primary) };
}

function termInField(term: SearchTerm, field: PreparedField): boolean {
  if (field.substring) return term.accented ? field.lower.includes(term.raw) : field.folded.includes(term.folded);
  return term.accented
    ? field.lowerTokens.some((token) => token.startsWith(term.raw))
    : field.foldedTokens.some((token) => token.startsWith(term.folded));
}

/** Cả cụm từ đứng liền nhau đúng thứ tự trong trường (từ cuối được khớp đầu từ, các từ trước phải trọn từ). */
function phraseInField(terms: readonly SearchTerm[], field: PreparedField): boolean {
  if (terms.length < 2) return false;
  const list = field.foldedTokens;
  const accentedList = field.lowerTokens;
  for (let start = 0; start + terms.length <= list.length; start += 1) {
    const ok = terms.every((term, index) => {
      const last = index === terms.length - 1;
      const token = term.accented ? accentedList[start + index] : list[start + index];
      const want = term.accented ? term.raw : term.folded;
      return last ? token.startsWith(want) : token === want;
    });
    if (ok) return true;
  }
  return false;
}

/**
 * Điểm liên quan; 0 nghĩa là KHÔNG khớp (thiếu ít nhất một từ). Càng cao càng lên đầu:
 * cụm liền nhau ở trường chính > cụm liền nhau ở trường khác > đủ từ trong trường chính > đủ từ rải rác. Trường chính trùng hẳn chữ tìm được cộng thêm.
 */
export function searchScore(search: CompiledSearch, fields: readonly SearchField[]): number {
  const prepared = fields.filter((field) => field.text).map(prepare);
  if (!search.terms.every((term) => prepared.some((field) => termInField(term, field)))) return 0;
  const primary = prepared.filter((field) => field.primary);
  let score = 1;
  if (primary.some((field) => phraseInField(search.terms, field))) score += 300;
  else if (prepared.some((field) => phraseInField(search.terms, field))) score += 200;
  if (primary.some((field) => search.terms.every((term) => termInField(term, field)))) score += 50;
  const wanted = search.terms.map((term) => term.folded).join(' ');
  if (primary.some((field) => field.foldedTokens.join(' ') === wanted)) score += 100;
  return score;
}

/** Có khớp không (đủ mọi từ theo luật đầu từ / dấu). */
export function searchMatches(search: CompiledSearch, fields: readonly SearchField[]): boolean {
  return searchScore(search, fields) > 0;
}
