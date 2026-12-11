/** Bố cục ảo hoá của lưới emoji: chia các nhóm thành dòng cố định chiều cao, chỉ dựng dòng nằm trong khung nhìn. Phần thuần để kiểm thử. */

export const EMOJI_CELL = 38;
export const EMOJI_HEADER = 30;
const OVERSCAN_PX = 160;

export interface EmojiCell {
  readonly key: string;
  readonly char: string;
  readonly label: string;
}

export interface EmojiSection {
  readonly id: string;
  readonly label: string;
  readonly cells: readonly EmojiCell[];
}

export type EmojiRowItem =
  | { readonly kind: 'header'; readonly key: string; readonly label: string; readonly top: number; readonly height: number }
  | { readonly kind: 'cells'; readonly key: string; readonly cells: readonly EmojiCell[]; readonly first: number; readonly top: number; readonly height: number };

export interface EmojiLayout {
  readonly rows: readonly EmojiRowItem[];
  /** Mọi ô theo thứ tự đọc. */
  readonly cells: readonly EmojiCell[];
  /** Vị trí (dòng trong `rows`, cột) của từng ô. */
  readonly positions: readonly { readonly row: number; readonly col: number }[];
  readonly sectionTops: ReadonlyMap<string, number>;
  readonly sectionOrder: readonly string[];
}

export function buildEmojiRows(sections: readonly EmojiSection[], columns: number): EmojiLayout {
  const rows: EmojiRowItem[] = [];
  const cells: EmojiCell[] = [];
  const positions: { row: number; col: number }[] = [];
  const sectionTops = new Map<string, number>();
  const sectionOrder: string[] = [];
  let top = 0;
  for (const section of sections) {
    if (section.cells.length === 0) continue;
    sectionTops.set(section.id, top);
    sectionOrder.push(section.id);
    rows.push({ kind: 'header', key: `h:${section.id}`, label: section.label, top, height: EMOJI_HEADER });
    top += EMOJI_HEADER;
    for (let start = 0; start < section.cells.length; start += columns) {
      const chunk = section.cells.slice(start, start + columns);
      const rowIndex = rows.length;
      rows.push({ kind: 'cells', key: `r:${section.id}:${start}`, cells: chunk, first: cells.length, top, height: EMOJI_CELL });
      chunk.forEach((cell, col) => {
        cells.push(cell);
        positions.push({ row: rowIndex, col });
      });
      top += EMOJI_CELL;
    }
  }
  return { rows, cells, positions, sectionTops, sectionOrder };
}

export function rowsHeight(rows: readonly EmojiRowItem[]): number {
  const last = rows[rows.length - 1];
  return last ? last.top + last.height : 0;
}

/** Các dòng giao với khung nhìn (kèm một đoạn đệm để cuộn nhanh không bị trống). */
export function visibleRows(rows: readonly EmojiRowItem[], scrollTop: number, viewHeight: number): EmojiRowItem[] {
  const from = scrollTop - OVERSCAN_PX;
  const to = scrollTop + viewHeight + OVERSCAN_PX;
  // Tìm nhị phân dòng đầu tiên còn nằm trong khung (các dòng đã sắp theo `top`).
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (rows[mid].top + rows[mid].height < from) low = mid + 1;
    else high = mid;
  }
  const out: EmojiRowItem[] = [];
  for (let index = low; index < rows.length && rows[index].top <= to; index += 1) out.push(rows[index]);
  return out;
}

/** Ô kế tiếp khi bấm phím mũi tên (lên/xuống giữ nguyên cột nếu dòng kia đủ dài, không thì lấy ô cuối dòng). */
export function neighborCell(layout: EmojiLayout, index: number, move: 'left' | 'right' | 'up' | 'down' | 'home' | 'end'): number {
  const last = layout.cells.length - 1;
  if (last < 0) return 0;
  if (move === 'home') return 0;
  if (move === 'end') return last;
  if (move === 'left') return Math.max(0, index - 1);
  if (move === 'right') return Math.min(last, index + 1);
  const position = layout.positions[index];
  if (!position) return Math.min(index, last);
  const step = move === 'up' ? -1 : 1;
  for (let rowIndex = position.row + step; rowIndex >= 0 && rowIndex < layout.rows.length; rowIndex += step) {
    const row = layout.rows[rowIndex];
    if (row.kind === 'cells') return row.first + Math.min(position.col, row.cells.length - 1);
  }
  return index;
}
