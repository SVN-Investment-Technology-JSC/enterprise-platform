import type { MessageCipher } from './tenant-cipher.js';
import type { MessageField } from './cipher.js';

/**
 * Điều kiện SQL lấy ỨNG VIÊN cho tìm tin khi thân tin có thể đã mã hoá:
 * - tin đã mã hoá: cột `search_tokens` chứa đủ HMAC các từ của câu tìm (theo một trong các phiên bản khoá còn dùng);
 * - tin bản rõ cũ (chưa chuyển): giữ nguyên điều kiện cũ trên `body` (`plainPredicate`, vd `m.body ILIKE $4`).
 * Câu tìm không có chữ cái/chữ số nào thì mọi tin mã hoá đều là ứng viên (lọc lại sau khi giải mã, có trần số tin quét).
 * Kết quả luôn được lọc lại bằng bản rõ sau khi giải mã (`matches` của `collectSearchMatches`).
 */
export function blindSearchCondition(input: {
  readonly cipher: MessageCipher;
  readonly field: MessageField;
  readonly query: string;
  readonly accentSensitive: boolean;
  /** Biểu thức cột HMAC, vd `m.search_tokens`. */
  readonly tokensColumn: string;
  /** Biểu thức cột thân tin, vd `m.body`. */
  readonly bodyColumn: string;
  /** Điều kiện cũ cho tin bản rõ. */
  readonly plainPredicate: string;
  /** Số thứ tự tham số `$n` đầu tiên còn trống. */
  readonly nextParam: number;
}): { sql: string; params: unknown[] } {
  const sets = input.cipher.queryTokenSets(input.field, input.query, input.accentSensitive);
  const plain = `(${input.bodyColumn} NOT LIKE 'enc:%' AND ${input.plainPredicate})`;
  if (!sets) return { sql: plain, params: [] };
  const params: unknown[] = [];
  const any: string[] = [];
  for (const tokens of sets) {
    if (tokens.length === 0) {
      any.length = 0;
      any.push('TRUE');
      params.length = 0;
      break;
    }
    params.push(tokens);
    any.push(`${input.tokensColumn} @> $${input.nextParam + params.length - 1}::bigint[]`);
  }
  const encrypted = `(${input.bodyColumn} LIKE 'enc:%' AND (${any.join(' OR ')}))`;
  return { sql: `(${encrypted} OR ${plain})`, params };
}

/** Trần số ứng viên quét cho một trang kết quả (ứng viên đã lọc theo HMAC nên hầu hết là kết quả thật). */
export const SEARCH_MAX_SCAN = 3000;

/**
 * Lấy đủ `limit` kết quả (thêm 1 để biết còn trang sau) bằng cách đọc ứng viên theo lô, giải mã và lọc lại. `fetch(after, size)` đọc lô kế
 * tiếp sau dòng `after` (null = từ đầu) theo đúng thứ tự trang của API. Quét quá `maxScan` ứng viên thì dừng và báo hết trang (không trả
 * con trỏ dở làm vòng lặp vô tận ở client).
 */
export async function collectSearchMatches<R>(
  fetch: (after: R | null, size: number) => Promise<readonly R[]>,
  matches: (row: R) => boolean,
  limit: number,
  maxScan = SEARCH_MAX_SCAN,
): Promise<{ rows: R[]; hasMore: boolean }> {
  const found: R[] = [];
  let after: R | null = null;
  let scanned = 0;
  const size = Math.max(limit + 1, 50);
  for (;;) {
    const batch = await fetch(after, size);
    for (const row of batch) {
      if (matches(row)) found.push(row);
      if (found.length > limit) return { rows: found.slice(0, limit), hasMore: true };
    }
    scanned += batch.length;
    if (batch.length < size || scanned >= maxScan) return { rows: found, hasMore: false };
    after = batch[batch.length - 1] as R;
  }
}
