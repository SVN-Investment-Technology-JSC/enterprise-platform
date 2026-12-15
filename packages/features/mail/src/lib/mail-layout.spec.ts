import { placeMenu, submenuSide } from './mail-menu';
import { FOLDER_WIDTH, LIST_WIDTH, clampColumns, layoutMode, mergeNeed, mergePage, pageCount, pageRange, planRibbon, thousands, type RibbonSlot } from './mail-model';
import { orderQuickActions } from './mail-prefs';

const slots: RibbonSlot[] = [
  { id: 'new', label: 'Thư mới', primary: true },
  { id: 'delete', label: 'Xoá', primary: true },
  { id: 'archive', label: 'Lưu trữ', primary: true },
  { id: 'reply', label: 'Trả lời', primary: true },
  { id: 'replyAll', label: 'Trả lời tất cả', primary: false },
  { id: 'forward', label: 'Chuyển tiếp', primary: false },
  { id: 'junk', label: 'Báo thư rác', primary: false },
  { id: 'print', label: 'In', primary: false },
  { id: 'settings', label: 'Cài đặt Mail', primary: false },
];

describe('thu gọn thanh lệnh theo bề rộng', () => {
  it('đủ rộng: mọi nút có nhãn', () => {
    const plan = planRibbon(1800, slots);
    expect(plan.level).toBe(1);
    expect(Object.values(plan.modes).every((mode) => mode === 'full')).toBe(true);
    expect(plan.overflow).toBe(false);
  });

  it('vừa: nút chính giữ nhãn, nút phụ chỉ icon', () => {
    const plan = planRibbon(780, slots);
    expect(plan.level).toBe(2);
    expect(plan.modes.new).toBe('full');
    expect(plan.modes.replyAll).toBe('icon');
  });

  it('hẹp hơn: mọi nút chỉ icon, rồi nút phụ gom vào menu "…" nhưng nút chính luôn hiện', () => {
    expect(planRibbon(420, slots).level).toBe(3);
    const narrow = planRibbon(260, slots);
    expect(narrow.level).toBe(4);
    expect(narrow.overflow).toBe(true);
    for (const id of ['new', 'delete', 'archive', 'reply']) expect(narrow.modes[id]).toBe('icon');
    expect(narrow.modes.print).toBe('menu');
    expect(planRibbon(0, slots).modes.new).toBe('icon');
  });

  it('nhãn không làm tăng cấp một cách vô lý: rộng hơn thì không bao giờ thu gọn hơn', () => {
    let last = 4;
    for (let width = 100; width <= 2000; width += 50) {
      const { level } = planRibbon(width, slots);
      expect(level).toBeLessThanOrEqual(last);
      last = level;
    }
  });
});

describe('bố cục theo bề rộng khung', () => {
  it('chia chế độ ở 1100, 900, 600', () => {
    expect([1920, 1100, 1099, 900, 899, 600, 599, 375].map(layoutMode)).toEqual(['wide', 'wide', 'medium', 'medium', 'compact', 'compact', 'single', 'single']);
  });

  it('kẹp độ rộng cột và chừa chỗ cho khung đọc', () => {
    expect(clampColumns(1400, 50, 50)).toEqual({ folder: FOLDER_WIDTH.min, list: LIST_WIDTH.min });
    expect(clampColumns(1400, 900, 900)).toEqual({ folder: FOLDER_WIDTH.max, list: LIST_WIDTH.max });
    const narrow = clampColumns(1000, 224, 600);
    expect(narrow.folder + narrow.list + 360).toBeLessThanOrEqual(1000);
  });
});

describe('phân trang', () => {
  it('đếm trang và khoảng thư đang xem', () => {
    expect(pageCount(1234, 50)).toBe(25);
    expect(pageCount(0, 50)).toBe(1);
    expect(pageRange(1, 50, 1234)).toEqual({ from: 1, to: 50 });
    expect(pageRange(25, 50, 1234)).toEqual({ from: 1201, to: 1234 });
    expect(pageRange(1, 50, 0)).toEqual({ from: 0, to: 0 });
    expect(thousands(1234567)).toBe('1.234.567');
    expect(thousands(12)).toBe('12');
  });

  it('gộp nhiều hộp theo thời gian: trang 2 lấy đúng phần tiếp theo, không chỉ trang đầu mỗi hộp', () => {
    const day = (n: number): { date: string | null; n: number } => ({ date: new Date(Date.UTC(2026, 11, n)).toISOString(), n });
    const a = [day(30), day(20), day(10)];
    const b = [day(29), day(19), day(9)];
    const merged = mergePage([a, b], 1, 4).map((item) => item.n);
    expect(merged).toEqual([30, 29, 20, 19]);
    expect(mergePage([a, b], 2, 4).map((item) => item.n)).toEqual([10, 9]);
    expect(mergePage([a, b], 3, 4)).toEqual([]);
    expect(mergePage([[{ date: null, n: 1 }], [day(5)]], 1, 5).map((item) => item.n)).toEqual([5, 1]);
    expect(mergeNeed(3, 50)).toBe(150);
  });
});

describe('vị trí menu chuột phải', () => {
  it('đặt tại con trỏ; sát mép phải thì lật sang trái, sát mép dưới thì lật lên', () => {
    expect(placeMenu(100, 100, 240, 300, 1000, 800)).toEqual({ left: 100, top: 100 });
    expect(placeMenu(900, 100, 240, 300, 1000, 800)).toEqual({ left: 660, top: 100 });
    expect(placeMenu(100, 700, 240, 300, 1000, 800)).toEqual({ left: 100, top: 400 });
    expect(placeMenu(990, 790, 240, 300, 1000, 800)).toEqual({ left: 750, top: 490 });
  });

  it('không bao giờ ra ngoài khung nhìn, kể cả khi menu lớn hơn màn hình', () => {
    const box = placeMenu(10, 10, 240, 900, 300, 500);
    expect(box.left).toBeGreaterThanOrEqual(4);
    expect(box.top).toBeGreaterThanOrEqual(4);
  });

  it('menu con mở sang phải, hết chỗ thì mở sang trái', () => {
    expect(submenuSide(300, 100, 224, 1000)).toBe('right');
    expect(submenuSide(900, 700, 224, 1000)).toBe('left');
  });
});

describe('bước nhanh', () => {
  it('đánh dấu và danh mục chạy trước, chuyển tiếp rồi mới tới chuyển/lưu trữ/xoá', () => {
    const ordered = orderQuickActions([{ kind: 'archive' }, { kind: 'forward', to: 'a@x.vn' }, { kind: 'flag' }, { kind: 'category', id: 2 }]);
    expect(ordered.map((action) => action.kind)).toEqual(['flag', 'category', 'forward', 'archive']);
  });
});
