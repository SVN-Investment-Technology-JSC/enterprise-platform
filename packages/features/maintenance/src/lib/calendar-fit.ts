/**
 * Tính số tên máy vừa trong một ô lịch hoặc một cột tuần mà KHÔNG cắt chữ: ước lượng số dòng của từng tên theo bề rộng
 * ô (đo bằng ResizeObserver), cộng dồn tới khi hết chỗ, phần còn lại thành "+N khác". Ước lượng thiên về dư (mỗi ký tự
 * 7px, xuống dòng theo từ) nên thà hiện ít hơn chỗ chứa được còn hơn là tràn ô.
 */

/** Bề rộng chữ ước lượng cho mỗi ký tự ở cỡ chữ 12px (thực tế khoảng 6,2 đến 6,6px). */
export const CHAR_WIDTH = 7;
/** Chiều cao một dòng chữ (leading-4) và phần đệm trên dưới của một mục (py-0.5). */
export const LINE_HEIGHT = 16;
export const ENTRY_PADDING = 4;
export const ENTRY_GAP = 4;
/** Chiều cao dòng "+N khác". */
export const MORE_HEIGHT = LINE_HEIGHT + ENTRY_PADDING;

/** Số dòng của `text` khi xuống dòng theo từ trong bề rộng `width` (px). Chưa đo được bề rộng thì coi như không vừa. */
export function estimateLines(text: string, width: number): number {
  if (width <= 0) return Number.POSITIVE_INFINITY;
  let lines = 1;
  let used = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const wordWidth = word.length * CHAR_WIDTH;
    const needed = used === 0 ? wordWidth : used + CHAR_WIDTH + wordWidth;
    if (needed <= width || used === 0) {
      // Từ dài hơn cả dòng sẽ bị bẻ nhiều dòng (break-words).
      if (used === 0 && wordWidth > width) {
        lines += Math.ceil(wordWidth / width) - 1;
        used = wordWidth % width || width;
      } else {
        used = needed;
      }
    } else {
      lines += 1;
      used = wordWidth;
      if (wordWidth > width) {
        lines += Math.ceil(wordWidth / width) - 1;
        used = wordWidth % width || width;
      }
    }
  }
  return lines;
}

/** Chiều cao một mục tên máy gồm `lines` dòng chữ. */
export const entryHeight = (lines: number): number => lines * LINE_HEIGHT + ENTRY_PADDING;

export interface FitInput {
  /** Chiều cao từng mục theo thứ tự hiện. */
  readonly heights: readonly number[];
  /** Chỗ còn trống (px). */
  readonly available: number;
  /** Tối đa bao nhiêu mục được hiện, dù còn chỗ. */
  readonly max?: number;
}

/**
 * Số mục đầu danh sách hiện đủ trong `available`; nếu còn mục bị giấu thì chừa chỗ cho dòng "+N khác". Còn thiếu đúng
 * một mục mà dòng "+1 khác" không nhỏ hơn mục đó thì hiện luôn mục đó (không bao giờ "+1 khác" thay cho một dòng).
 */
export function fitCount({ heights, available, max = Number.POSITIVE_INFINITY }: FitInput): number {
  const total = heights.length;
  for (let count = Math.min(total, max); count >= 0; count -= 1) {
    const used = heights.slice(0, count).reduce((sum, height) => sum + height, 0) + Math.max(0, count - 1) * ENTRY_GAP;
    const rest = total - count;
    if (rest === 0) {
      if (used <= available) return count;
    } else {
      const withMore = used + (count > 0 ? ENTRY_GAP : 0) + MORE_HEIGHT;
      if (withMore <= available) {
        if (rest === 1 && count + 1 <= max && (heights[count] ?? Number.POSITIVE_INFINITY) <= MORE_HEIGHT) return count + 1;
        return count;
      }
    }
  }
  return 0;
}
