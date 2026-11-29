import { ENTRY_GAP, MORE_HEIGHT, entryHeight, estimateLines, fitCount } from './calendar-fit';

describe('calendar-fit', () => {
  it('ước lượng số dòng theo từ, từ quá dài bị bẻ nhiều dòng, chưa đo được thì coi như không vừa', () => {
    expect(estimateLines('Bơm nước', 100)).toBe(1);
    // 7px mỗi ký tự: "Bơm nước số 4 (Phòng Vận hành)" dài 29 ký tự = 203px, khung 100px thì cần ít nhất 3 dòng.
    expect(estimateLines('Bơm nước số 4 (Phòng Vận hành)', 100)).toBeGreaterThanOrEqual(3);
    expect(estimateLines('Khongcodauxuongdongnaoca', 70)).toBe(3);
    expect(estimateLines('abc', 0)).toBe(Number.POSITIVE_INFINITY);
  });

  it('chỉ hiện số mục vừa chắc chắn và chừa chỗ cho "+N khác"', () => {
    const heights = [20, 20, 20, 20];
    // Đủ chỗ cho cả 4 mục.
    expect(fitCount({ heights, available: 4 * 20 + 3 * ENTRY_GAP })).toBe(4);
    // Thiếu chỗ: 2 mục + dòng "+2 khác".
    expect(fitCount({ heights, available: 2 * 20 + ENTRY_GAP + ENTRY_GAP + MORE_HEIGHT })).toBe(2);
    // Không đủ cả một mục lẫn dòng "+N khác" thì không hiện gì.
    expect(fitCount({ heights, available: 10 })).toBe(0);
    // Chỉ chừa được dòng "+N khác": 0 mục.
    expect(fitCount({ heights, available: MORE_HEIGHT })).toBe(0);
  });

  it('không bao giờ "+1 khác" thay cho một mục không cao hơn dòng đó, và tôn trọng mức tối đa', () => {
    const heights = [entryHeight(1), entryHeight(1), entryHeight(1)];
    expect(fitCount({ heights, available: 2 * entryHeight(1) + 2 * ENTRY_GAP + MORE_HEIGHT })).toBe(3);
    expect(fitCount({ heights, available: 1000, max: 2 })).toBe(2);
    expect(fitCount({ heights: [], available: 0 })).toBe(0);
  });
});
