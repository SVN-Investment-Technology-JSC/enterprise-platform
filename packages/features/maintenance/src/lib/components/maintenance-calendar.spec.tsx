/**
 * @jest-environment jsdom
 */
import type { MaintenanceOccurrence } from '@enterprise-platform/contracts-maintenance';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { dayKey } from '../calendar-model';
import { makeFrequencyLookup } from '../schedule-rules';
import { MaintenanceCalendar } from './maintenance-calendar';

const frequency = makeFrequencyLookup([]);
const today = new Date();
const noon = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12, 0, 0).toISOString();

const machines = (count: number): MaintenanceOccurrence[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `p${index}`,
    kind: 'preventive' as const,
    title: 'Bảo trì',
    assetCode: `M-${index}`,
    assetName: `Máy số ${index} có tên khá dài để kiểm tra việc xuống dòng`,
    dueAt: noon,
    priority: 'Normal' as const,
    status: 'generated' as const,
    createdAt: noon,
  }));

describe('Lịch bảo trì', () => {
  it('một ngày có 6 máy: ô chỉ hiện 3 mục rồi "+3 khác", bấm ô mở hộp liệt kê đủ cả 6 máy', () => {
    render(<MaintenanceCalendar schedules={[]} occurrences={machines(6)} frequency={frequency} />);
    const cell = screen.getByRole('gridcell', { name: new RegExp(`${String(today.getDate()).padStart(2, '0')}/${String(today.getMonth() + 1).padStart(2, '0')}.*6 việc`) });
    expect(within(cell).getAllByText(/Máy số/)).toHaveLength(3);
    expect(within(cell).getByText('+3 khác')).toBeTruthy();
    fireEvent.click(cell);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getAllByText(/Máy số \d/)).toHaveLength(6);
    expect(within(dialog).getByText('6 việc')).toBeTruthy();
  });

  it('bấm "Mở phiếu" trong hộp ngày thì báo đúng phiếu ra ngoài', () => {
    const onOpenEntry = jest.fn();
    render(<MaintenanceCalendar schedules={[]} occurrences={machines(2)} frequency={frequency} onOpenEntry={onOpenEntry} />);
    fireEvent.click(screen.getAllByRole('gridcell').find((cell) => cell.getAttribute('aria-label')?.includes('2 việc')) as HTMLElement);
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Mở phiếu' })[0]);
    expect(onOpenEntry).toHaveBeenCalledWith(expect.objectContaining({ occurrenceId: 'p0' }));
  });

  it('chuyển sang xem tuần hiện đủ mọi mục trong ngày; cỡ gọn chỉ hiện số việc', () => {
    const { unmount } = render(<MaintenanceCalendar schedules={[]} occurrences={machines(5)} frequency={frequency} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tuần' }));
    expect(screen.getAllByText(/Máy số \d/)).toHaveLength(5);
    unmount();
    render(<MaintenanceCalendar schedules={[]} occurrences={machines(5)} frequency={frequency} variant="compact" />);
    expect(screen.queryAllByText(/Máy số \d/)).toHaveLength(0);
    expect(screen.getByRole('gridcell', { name: /: 5 việc$/ })).toBeTruthy();
    expect(dayKey(today)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('đủ 4 mục thì hiện hết, không bao giờ "+1 khác"; góc ô luôn có số việc', () => {
    render(<MaintenanceCalendar schedules={[]} occurrences={machines(4)} frequency={frequency} />);
    const cell = screen.getByRole('gridcell', { name: /: 4 việc$/ });
    expect(within(cell).getAllByText(/Máy số/)).toHaveLength(4);
    expect(within(cell).queryByText(/khác/)).toBeNull();
    // Số việc nằm trong huy hiệu cam của ô; không tìm theo chữ '4' trần vì ngày 4 hằng tháng cũng có số ngày '4' trong ô.
    expect(cell.querySelector('.bg-amber-500')?.textContent).toBe('4');
  });

  it('10 máy một ngày: ô hiện 3 mục + "+7 khác", hộp ngày đủ 10 máy; xem tuần không giấu máy nào', () => {
    render(<MaintenanceCalendar schedules={[]} occurrences={machines(10)} frequency={frequency} />);
    const cell = screen.getByRole('gridcell', { name: /: 10 việc$/ });
    expect(within(cell).getByText('+7 khác')).toBeTruthy();
    fireEvent.click(cell);
    expect(within(screen.getByRole('dialog')).getAllByText(/Máy số \d/)).toHaveLength(10);
    fireEvent.click(screen.getAllByRole('button', { name: 'Đóng' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Tuần' }));
    expect(within(screen.getByRole('gridcell', { name: /: 10 việc$/ })).getAllByText(/Máy số \d/)).toHaveLength(10);
    expect(document.body.innerHTML).not.toMatch(/\btruncate\b|line-clamp|text-ellipsis|max-h-\[16rem\]/);
  });

  it('chú giải màu bấm được để ẩn/hiện một nhóm trạng thái', () => {
    render(<MaintenanceCalendar schedules={[]} occurrences={[...machines(2), { ...machines(1)[0], id: 'done', assetName: 'Máy đã xong', status: 'completed' as const, completedAt: noon }]} frequency={frequency} />);
    expect(screen.getByRole('gridcell', { name: /: 3 việc$/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Đã xong/ }));
    expect(screen.getByRole('gridcell', { name: /: 2 việc$/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Đã xong/ }));
    expect(screen.getByRole('gridcell', { name: /: 3 việc$/ })).toBeTruthy();
  });

  it('ngày tiêu đề hộp ngày theo dd/MM/yyyy và canOpenEntry ẩn nút mở của mục không được mở', () => {
    render(<MaintenanceCalendar schedules={[]} occurrences={machines(2)} frequency={frequency} onOpenEntry={jest.fn()} canOpenEntry={(entry) => entry.occurrenceId === 'p1'} />);
    fireEvent.click(screen.getByRole('gridcell', { name: /: 2 việc$/ }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading').textContent).toMatch(/, \d{2}\/\d{2}\/\d{4}( \(hôm nay\))?$/);
    expect(within(dialog).getAllByRole('button', { name: 'Mở phiếu' })).toHaveLength(1);
  });

  describe('lấp đầy khung (fill)', () => {
    const originals = { matchMedia: window.matchMedia, resizeObserver: window.ResizeObserver };
    let frame = { width: 1400, height: 800 };
    const clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');

    beforeEach(() => {
      window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: jest.fn(), removeEventListener: jest.fn() })) as unknown as typeof window.matchMedia;
      window.ResizeObserver = class {
        observe = jest.fn();
        unobserve = jest.fn();
        disconnect = jest.fn();
      } as unknown as typeof ResizeObserver;
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return this.getAttribute('role') === 'grid' ? frame.width : 0; } });
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return this.getAttribute('role') === 'grid' ? frame.height : 0; } });
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return this.getAttribute('role') === 'columnheader' ? 30 : 0; } });
    });
    afterEach(() => {
      window.matchMedia = originals.matchMedia;
      window.ResizeObserver = originals.resizeObserver;
      for (const [name, descriptor] of [['clientWidth', clientWidth], ['clientHeight', clientHeight], ['offsetHeight', offsetHeight]] as const) {
        if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
      }
      frame = { width: 1400, height: 800 };
    });

    const todayCell = () => screen.getByRole('gridcell', { name: new RegExp(`${String(today.getDate()).padStart(2, '0')}/${String(today.getMonth() + 1).padStart(2, '0')}/`) });

    it('khung đủ cao: ô tháng ghi số việc và số theo mức, thêm tối đa 2 tên máy rồi "+N khác"', () => {
      frame = { width: 1400, height: 1100 };
      render(<MaintenanceCalendar fill schedules={[]} occurrences={machines(6)} frequency={frequency} />);
      const cell = todayCell();
      expect(within(cell).getAllByText(/Máy số/).length).toBeLessThanOrEqual(2);
      expect(within(cell).getAllByText(/Máy số/).length).toBeGreaterThan(0);
      expect(within(cell).getByText(/^\+\d+ khác$/)).toBeTruthy();
      expect(within(cell).getAllByText('6').length).toBeGreaterThanOrEqual(1);
      expect(document.querySelector('[role=grid]')?.getAttribute('style')).toContain('repeat(');
      fireEvent.click(cell);
      expect(within(screen.getByRole('dialog')).getAllByText(/Máy số \d/)).toHaveLength(6);
    });

    it('khung thấp: ô gộp một dòng, không hiện tên máy nhưng vẫn đủ số việc', () => {
      // Đủ thấp cho cả tháng 5 hàng tuần lẫn 6 hàng tuần (ô cao = (khung - tiêu đề) / số hàng), không phụ thuộc ngày chạy test.
      frame = { width: 1000, height: 180 };
      render(<MaintenanceCalendar fill schedules={[]} occurrences={machines(6)} frequency={frequency} />);
      const cell = todayCell();
      expect(within(cell).queryByText(/Máy số/)).toBeNull();
      expect(within(cell).getByTitle('6 việc')).toBeTruthy();
    });

    it('xem tuần: cột chứa được bao nhiêu máy thì hiện bấy nhiêu, phần dư là "+N khác", cao hơn thì hiện nhiều hơn', () => {
      frame = { width: 1400, height: 330 };
      const { unmount } = render(<MaintenanceCalendar fill schedules={[]} occurrences={machines(10)} frequency={frequency} />);
      fireEvent.click(screen.getByRole('button', { name: 'Tuần' }));
      const short = within(todayCell()).queryAllByText(/Máy số \d/).length;
      expect(short).toBeLessThan(10);
      expect(within(todayCell()).getByText(`+${10 - short} khác`)).toBeTruthy();
      unmount();
      frame = { width: 1400, height: 1000 };
      render(<MaintenanceCalendar fill schedules={[]} occurrences={machines(10)} frequency={frequency} />);
      fireEvent.click(screen.getByRole('button', { name: 'Tuần' }));
      const tall = within(todayCell()).getAllByText(/Máy số \d/).length;
      expect(tall).toBeGreaterThan(short);
      expect(document.body.innerHTML).not.toMatch(/\btruncate\b|line-clamp|text-ellipsis/);
    });
  });
});
