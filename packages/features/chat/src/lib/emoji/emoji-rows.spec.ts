import { buildEmojiRows, EMOJI_CELL, EMOJI_HEADER, neighborCell, rowsHeight, visibleRows, type EmojiSection } from './emoji-rows';

const cells = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({ key: `${prefix}${index}`, char: `${prefix}${index}`, label: `${prefix}${index}` }));
const sections: EmojiSection[] = [
  { id: 'a', label: 'A', cells: cells('a', 10) },
  { id: 'empty', label: 'Rỗng', cells: [] },
  { id: 'b', label: 'B', cells: cells('b', 4) },
];

describe('bố cục lưới emoji ảo hoá', () => {
  it('chia dòng theo số cột, bỏ nhóm rỗng, tính đúng vị trí đầu nhóm và tổng chiều cao', () => {
    const layout = buildEmojiRows(sections, 4);
    expect(layout.sectionOrder).toEqual(['a', 'b']);
    // a: tiêu đề + 3 dòng (4,4,2); b: tiêu đề + 1 dòng.
    expect(layout.rows.map((row) => row.kind)).toEqual(['header', 'cells', 'cells', 'cells', 'header', 'cells']);
    expect(layout.sectionTops.get('a')).toBe(0);
    expect(layout.sectionTops.get('b')).toBe(EMOJI_HEADER + 3 * EMOJI_CELL);
    expect(rowsHeight(layout.rows)).toBe(2 * EMOJI_HEADER + 4 * EMOJI_CELL);
    expect(layout.cells).toHaveLength(14);
    expect(layout.positions[9]).toEqual({ row: 3, col: 1 });
  });

  it('chỉ trả các dòng nằm trong khung nhìn (kèm đệm)', () => {
    const big: EmojiSection[] = [{ id: 'x', label: 'X', cells: cells('x', 2000) }];
    const layout = buildEmojiRows(big, 8);
    expect(layout.rows.length).toBe(1 + 250);
    const top = visibleRows(layout.rows, 0, 300);
    expect(top.length).toBeLessThan(25);
    expect(top[0]?.kind).toBe('header');
    const middle = visibleRows(layout.rows, 4000, 300);
    expect(middle.length).toBeLessThan(25);
    expect(middle[0]!.top).toBeLessThanOrEqual(4000);
    expect(middle[middle.length - 1]!.top).toBeGreaterThanOrEqual(4300);
    expect(visibleRows([], 0, 300)).toEqual([]);
  });

  it('phím mũi tên: trái/phải/lên/xuống qua tiêu đề nhóm, kẹp ở biên, lên xuống giữ cột', () => {
    const layout = buildEmojiRows(sections, 4);
    expect(neighborCell(layout, 0, 'left')).toBe(0);
    expect(neighborCell(layout, 13, 'right')).toBe(13);
    expect(neighborCell(layout, 3, 'right')).toBe(4);
    expect(neighborCell(layout, 1, 'down')).toBe(5);
    expect(neighborCell(layout, 5, 'up')).toBe(1);
    expect(neighborCell(layout, 1, 'up')).toBe(1);
    // Dòng cuối nhóm a chỉ có 2 ô: xuống từ cột 3 lấy ô cuối dòng đó.
    expect(neighborCell(layout, 7, 'down')).toBe(9);
    // Từ dòng cuối nhóm a xuống nhóm b (nhảy qua tiêu đề).
    expect(neighborCell(layout, 9, 'down')).toBe(11);
    expect(neighborCell(layout, 11, 'up')).toBe(9);
    expect(neighborCell(layout, 5, 'home')).toBe(0);
    expect(neighborCell(layout, 5, 'end')).toBe(13);
    expect(neighborCell(buildEmojiRows([], 4), 0, 'down')).toBe(0);
  });
});
