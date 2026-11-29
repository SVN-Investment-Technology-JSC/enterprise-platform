/**
 * @jest-environment jsdom
 */
import type { MaintenanceOccurrence, MaintenanceProcedureCatalogEntry, MaintenanceSchedule } from '@enterprise-platform/contracts-maintenance';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { DEFAULT_FREQUENCY_OPTIONS } from '../schedule-rules';
import { MaintenanceSchedulesTable, type MaintenanceSchedulesTableProps } from './maintenance-schedules';

const schedule = (overrides: Partial<MaintenanceSchedule>): MaintenanceSchedule => ({
  id: 's1',
  code: 'SCH-00000001',
  title: 'Quản lý WTG-01',
  assetCode: 'WTG-01',
  frequency: 'month',
  priority: 'Normal',
  status: 'active',
  startDate: '2026-11-01',
  timezone: 'Asia/Ho_Chi_Minh',
  nextDueAt: '2030-12-01T00:00:00.000Z',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...overrides,
});

const entry = (definitionId: string, status: 'published' | 'archived'): MaintenanceProcedureCatalogEntry => ({
  definitionId,
  code: definitionId.toUpperCase(),
  name: `Quy trình ${definitionId}`,
  versionNumber: 1,
  status,
  synchronizedAt: '2026-11-01T00:00:00.000Z',
});

const SCHEDULES: MaintenanceSchedule[] = [
  schedule({ id: 'a', assetCode: 'WTG-01', frequency: 'month', nextDueAt: '2030-12-20T00:00:00.000Z', procedureDefinitionId: 'ok', procedureDefinitionCode: 'OK', procedureDefinitionName: 'Quy trình ok' }),
  schedule({
    id: 'b',
    assetCode: 'GEN-07',
    frequency: 'quarter',
    status: 'paused',
    pausedReason: 'PROCEDURE_DEFINITION_UNAVAILABLE',
    nextDueAt: '2030-11-01T00:00:00.000Z',
    procedureDefinitionId: 'old',
    procedureDefinitionCode: 'OLD',
    procedureDefinitionName: 'Quy trình cũ rất dài để kiểm tra chữ xuống dòng thay vì bị cắt bằng dấu ba chấm',
  }),
  schedule({ id: 'c', assetCode: 'PMP-02', frequency: 'week', nextDueAt: '2030-11-10T00:00:00.000Z', assigneeName: 'Trần Thị B' }),
];

function baseProps(overrides: Partial<MaintenanceSchedulesTableProps> = {}): MaintenanceSchedulesTableProps {
  return {
    schedules: SCHEDULES,
    canManage: true,
    busy: false,
    assetNames: new Map([
      ['WTG-01', 'Tua bin số 1'],
      ['GEN-07', 'Máy phát dự phòng'],
    ]),
    frequencies: DEFAULT_FREQUENCY_OPTIONS,
    procedureCatalog: [entry('ok', 'published'), entry('old', 'archived'), entry('new', 'published')],
    members: [],
    onToggle: jest.fn(),
    onSkipOnce: jest.fn(),
    onUpdate: jest.fn().mockResolvedValue(true),
    onCreateSchedule: jest.fn(),
    ...overrides,
  };
}

function setup(overrides: Partial<MaintenanceSchedulesTableProps> = {}) {
  const props = baseProps(overrides);
  render(<MaintenanceSchedulesTable {...props} />);
  return props;
}

const firstColumn = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[1].textContent ?? '');

describe('Màn Lịch bảo trì', () => {
  beforeAll(() => {
    // jsdom thiếu PointerEvent mà ô tick của Base UI cần.
    if (!('PointerEvent' in window)) Object.defineProperty(window, 'PointerEvent', { value: MouseEvent, configurable: true });
  });
  beforeEach(() => window.localStorage.clear());

  it('mở bằng thứ tự gần hạn nhất, lịch không chạy xếp cuối; bấm tiêu đề cột để đổi sắp xếp', () => {
    setup();
    expect(firstColumn().map((text) => text.slice(0, 12))).toEqual(['PMP-02', 'Tua bin số 1', 'Máy phát dự ']);
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Thiết bị' }));
    expect(firstColumn().map((text) => text.slice(0, 6))).toEqual(['Máy ph', 'PMP-02', 'Tua bi']);
  });

  it('mọi cột dữ liệu sắp xếp được và kéo đổi độ rộng được; chữ dài không bị cắt', () => {
    setup();
    for (const name of ['Thiết bị', 'Tần suất', 'Đến hạn tiếp theo', 'Quy trình', 'Trạng thái', 'Người phụ trách', 'Ưu tiên']) {
      expect(screen.getByRole('button', { name: `Sắp xếp theo ${name}` })).toBeTruthy();
      expect(screen.getByRole('separator', { name: `Đổi độ rộng cột ${name}` })).toBeTruthy();
    }
    const html = document.body.innerHTML;
    expect(html).not.toMatch(/\btruncate\b|line-clamp|text-ellipsis/);
    expect(screen.getByText(/Quy trình cũ rất dài để kiểm tra chữ xuống dòng/)).toBeTruthy();
  });

  it('không hiện mã lịch làm cột riêng, vẫn giữ mã thiết bị và nói tần suất bằng lời', () => {
    setup();
    expect(screen.queryByText('SCH-00000001')).toBeNull();
    expect(screen.getByText('WTG-01')).toBeTruthy();
    expect(screen.getByText('Mỗi 3 tháng')).toBeTruthy();
    expect(screen.getByText(/Chưa tính hạn/)).toBeTruthy();
  });

  it('đánh dấu rõ lịch có quy trình đã ngừng dùng và cho chọn lại quy trình nhanh', () => {
    const props = setup();
    expect(screen.getByRole('alert').textContent).toContain('1 lịch');
    expect(screen.getAllByText('Quy trình đã ngừng dùng').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Chọn lại quy trình cho 1 lịch' }));
    expect(screen.getByText('Chọn lại quy trình cho lịch')).toBeTruthy();
    // Chưa chọn quy trình thay thế mà bấm áp dụng thì báo lỗi ngay dưới ô, không gọi máy chủ.
    fireEvent.click(screen.getByRole('button', { name: 'Áp dụng quy trình' }));
    expect(screen.getByText('Chọn quy trình thay thế.')).toBeTruthy();
    expect(props.onUpdate).not.toHaveBeenCalled();
  });

  it('chạy lại lịch có quy trình hỏng thì bắt chọn lại quy trình trước, không bật mù', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Chạy lại lịch của Máy phát dự phòng' }));
    expect(props.onToggle).not.toHaveBeenCalled();
    expect(screen.getByText('Chọn lại quy trình cho lịch')).toBeTruthy();
  });

  it('tạm dừng một lịch đang chạy gọi thẳng, kèm đúng lịch đó', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Tạm dừng lịch của Tua bin số 1' }));
    expect(props.onToggle).toHaveBeenCalledWith([SCHEDULES[0]], 'paused');
  });

  it('chọn nhiều lịch rồi tạm dừng phải xác nhận một lần cho cả lô', async () => {
    const props = setup();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn tất cả lịch đang hiện' }));
    expect(screen.getByText('Đã chọn 3 lịch')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Tạm dừng \(2\)$/ }));
    expect(screen.getByText('Tạm dừng 2 lịch?')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Tạm dừng' }));
    });
    expect(props.onToggle).toHaveBeenCalledTimes(1);
    expect((props.onToggle as jest.Mock).mock.calls[0][0]).toHaveLength(2);
  });

  it('người chỉ xem không có cột chọn và thao tác', () => {
    setup({ canManage: false });
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Tạo lịch bảo trì/ })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /Thao tác/ })).toBeNull();
  });

  it('lọc theo trạng thái và nói rõ khi không có lịch nào khớp', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /^Tạm dừng\s*1$/ }));
    expect(screen.getAllByRole('row')).toHaveLength(2);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Tìm lịch bảo trì' }), { target: { value: 'không có máy này' } });
    expect(screen.getByText('Không có lịch nào khớp bộ lọc.')).toBeTruthy();
  });

  it('chưa có lịch nào thì nói vì sao trống và có nút tạo lịch', () => {
    const props = setup({ schedules: [] });
    expect(screen.getByText(/Chưa có lịch bảo trì nào/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: /Tạo lịch bảo trì/ })[0]);
    expect(props.onCreateSchedule).toHaveBeenCalled();
  });

  describe('chế độ xem Lịch', () => {
    const today = new Date();
    const noon = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12, 0, 0).toISOString();
    const dueToday = [
      schedule({ id: 'a', assetCode: 'WTG-01', nextDueAt: noon }),
      schedule({ id: 'c', assetCode: 'PMP-02', nextDueAt: noon, priority: 'High' }),
    ];
    const occurrence: MaintenanceOccurrence = {
      id: 'occ-1',
      kind: 'preventive',
      scheduleId: 'a',
      title: 'Bảo trì',
      assetCode: 'WTG-01',
      dueAt: noon,
      priority: 'Normal',
      status: 'generated',
      createdAt: noon,
    };
    const todayCell = () => screen.getByRole('gridcell', { name: new RegExp(`${String(today.getDate()).padStart(2, '0')}/${String(today.getMonth() + 1).padStart(2, '0')}/${today.getFullYear()}`) });

    it('mặc định là danh sách; chuyển sang Lịch thì nhớ lựa chọn cho lần mở sau', () => {
      const { unmount } = render(<MaintenanceSchedulesTable {...baseProps({ schedules: dueToday })} />);
      expect(screen.getByRole('button', { name: 'Danh sách' }).getAttribute('aria-pressed')).toBe('true');
      expect(screen.queryByRole('grid')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Lịch' }));
      expect(screen.getByRole('grid')).toBeTruthy();
      expect(screen.queryByRole('table')).toBeNull();
      expect(window.localStorage.getItem('maintenance.schedules.view')).toBe('calendar');
      unmount();
      render(<MaintenanceSchedulesTable {...baseProps({ schedules: dueToday })} />);
      expect(screen.getByRole('grid')).toBeTruthy();
    });

    it('lịch dùng đúng bộ lọc của danh sách và hộp ngày liệt kê đủ các máy', () => {
      window.localStorage.setItem('maintenance.schedules.view', 'calendar');
      render(<MaintenanceSchedulesTable {...baseProps({ schedules: dueToday })} />);
      expect(todayCell().getAttribute('aria-label')).toMatch(/: 2 việc$/);
      fireEvent.click(screen.getByRole('button', { name: /^Tạm dừng\s*0$/ }));
      expect(todayCell().getAttribute('aria-label')).toMatch(/: 0 việc$/);
      fireEvent.click(screen.getByRole('button', { name: /^Tất cả/ }));
      fireEvent.change(screen.getByRole('searchbox', { name: 'Tìm lịch bảo trì' }), { target: { value: 'PMP-02' } });
      expect(todayCell().getAttribute('aria-label')).toMatch(/: 1 việc$/);
    });

    it('bấm "Mở lịch" mở hộp Sửa lịch đúng lịch, bấm "Mở phiếu" báo đúng phiếu ra ngoài', () => {
      window.localStorage.setItem('maintenance.schedules.view', 'calendar');
      const onOpenOccurrence = jest.fn();
      render(<MaintenanceSchedulesTable {...baseProps({ schedules: dueToday, occurrences: [occurrence], onOpenOccurrence })} />);
      fireEvent.click(todayCell());
      // Lịch a đã có phiếu hôm nay (phiếu hiện, kỳ sắp tới của a cũng rơi hôm nay), lịch c chỉ là việc sắp tới.
      const dialog = screen.getByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Mở phiếu' }));
      expect(onOpenOccurrence).toHaveBeenCalledWith('occ-1');
      fireEvent.click(todayCell());
      fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Mở lịch' })[0]);
      expect(screen.getByText('Sửa lịch bảo trì')).toBeTruthy();
    });

    it('người chỉ xem không có nút "Mở lịch" vì không sửa được lịch', () => {
      window.localStorage.setItem('maintenance.schedules.view', 'calendar');
      render(<MaintenanceSchedulesTable {...baseProps({ schedules: dueToday, canManage: false })} />);
      fireEvent.click(todayCell());
      expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'Mở lịch' })).toBeNull();
    });
  });

  describe('xoá lịch', () => {
    const withOccurrence: MaintenanceOccurrence = {
      id: 'occ-a',
      kind: 'preventive',
      scheduleId: 'a',
      title: 'Bảo trì',
      assetCode: 'WTG-01',
      dueAt: '2026-11-01T00:00:00.000Z',
      priority: 'Normal',
      status: 'generated',
      createdAt: '2026-11-01T00:00:00.000Z',
    };
    const openMenu = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Thêm thao tác cho lịch của ${name}` }));

    it('lịch chưa có phiếu: mục Xoá lịch (chữ đỏ) mở hộp xác nhận nói rõ hậu quả rồi mới xoá', async () => {
      const onDelete = jest.fn().mockResolvedValue(undefined);
      setup({ onDelete, occurrences: [withOccurrence] });
      openMenu('Máy phát dự phòng');
      const item = screen.getByRole('button', { name: 'Xoá lịch của Máy phát dự phòng' }) as HTMLButtonElement;
      expect(item.disabled).toBe(false);
      expect(item.className).toContain('text-red-700');
      fireEvent.click(item);
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByText('Xoá lịch của Máy phát dự phòng?')).toBeTruthy();
      expect(within(dialog).getByText(/không khôi phục được/)).toBeTruthy();
      expect(onDelete).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Xoá lịch' }));
      });
      expect(onDelete).toHaveBeenCalledWith(SCHEDULES[1]);
    });

    it('lịch đã sinh phiếu: mục Xoá lịch bị vô hiệu kèm lý do', () => {
      const onDelete = jest.fn();
      setup({ onDelete, occurrences: [withOccurrence] });
      openMenu('Tua bin số 1');
      const item = screen.getByRole('button', { name: 'Xoá lịch của Tua bin số 1' }) as HTMLButtonElement;
      expect(item.disabled).toBe(true);
      expect(within(item).getByText('Đã sinh phiếu, hãy tạm dừng để giữ lịch sử')).toBeTruthy();
      fireEvent.click(item);
      expect(onDelete).not.toHaveBeenCalled();
    });

    it('không có hàm xoá hoặc không có quyền thì không có mục Xoá lịch', () => {
      setup();
      openMenu('Tua bin số 1');
      expect(screen.queryByRole('button', { name: /^Xoá lịch của/ })).toBeNull();
    });
  });
});
