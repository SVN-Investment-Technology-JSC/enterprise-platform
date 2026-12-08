import { fold } from './chat-model';

/**
 * Xếp hạng kết quả tìm theo tên: người Việt gọi bằng TÊN (từ cuối của họ tên) nên gõ "tuyển" thì "Nguyễn Văn Tuyển" phải lên trước
 * "Tuyển Dụng" hay người có "Tuyển" ở họ/đệm.
 *  hạng 0: từ cuối của tên bằng hoặc bắt đầu bằng từ khoá;
 *  hạng 1: một từ khác trong tên bắt đầu bằng từ khoá;
 *  hạng 2: khớp ở giữa từ / nơi khác.
 * Khớp đúng dấu xếp trên khớp chỉ sau khi bỏ dấu cùng hạng. Không khớp là `null`.
 */
export const NAME_RANK_NO_MATCH = Number.POSITIVE_INFINITY;

function tier(text: string, needle: string): 0 | 1 | 2 | null {
  const words = text.split(/\s+/).filter(Boolean);
  const last = words[words.length - 1] ?? '';
  if (
    last.startsWith(needle) ||
    (needle.includes(' ') && text.endsWith(needle))
  )
    return 0;
  if (text.startsWith(needle) || text.includes(` ${needle}`)) return 1;
  return text.includes(needle) ? 2 : null;
}

const clean = (value: string) =>
  value.normalize('NFC').toLocaleLowerCase('vi').replace(/\s+/g, ' ').trim();

/** Hạng nhỏ nhất của một tên với từ khoá (0 tốt nhất … 5); `NAME_RANK_NO_MATCH` khi không khớp. Từ khoá rỗng: 0. */
export function nameRank(name: string, query: string): number {
  const needle = clean(query);
  if (!needle) return 0;
  const exact = tier(clean(name), needle);
  const folded = tier(fold(clean(name)), fold(needle));
  const candidates = [
    exact === null ? NAME_RANK_NO_MATCH : exact * 2,
    folded === null ? NAME_RANK_NO_MATCH : folded * 2 + 1,
  ];
  return Math.min(...candidates);
}

/** Hạng tốt nhất trong nhiều tên của cùng một người/cuộc (tên gợi nhớ, tên thật...). */
export function bestNameRank(
  names: readonly (string | null | undefined)[],
  query: string,
): number {
  let best = NAME_RANK_NO_MATCH;
  for (const name of names)
    if (name) best = Math.min(best, nameRank(name, query));
  return best;
}

/**
 * Sắp theo hạng tên; cùng hạng giữ nguyên thứ tự đưa vào (danh sách đã xếp theo tin mới nhất). Từ khoá rỗng: không đổi thứ tự.
 * Mục không khớp theo tên (chỉ khớp email...) xuống cuối nhưng vẫn giữ.
 */
export function rankByName<T>(
  items: readonly T[],
  query: string,
  namesOf: (item: T) => readonly (string | null | undefined)[],
): T[] {
  if (!clean(query)) return [...items];
  return items
    .map((item, index) => ({
      item,
      index,
      rank: bestNameRank(namesOf(item), query),
    }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.item);
}
