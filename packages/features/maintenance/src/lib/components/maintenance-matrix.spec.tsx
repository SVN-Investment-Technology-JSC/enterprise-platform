/** @jest-environment jsdom */
import type { MaintenanceMatrix } from '@enterprise-platform/contracts-maintenance';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MaintenanceMatrixBoard } from './maintenance-matrix';

jest.mock('../maintenance-api', () => ({
  ...jest.requireActual('../maintenance-api'),
  loadAssetTasks: jest.fn(() => Promise.resolve({ assetCode: 'X', tasks: [] })),
  loadMaintenanceHistory: jest.fn(() => Promise.resolve({ items: [], stats: { total: 0 } })),
}));

const FREQUENCIES = [
  { id: 'month', label: 'Tháng' },
  { id: 'quarter', label: 'Quý' },
];

const MATRIX: MaintenanceMatrix = {
  assetDirectoryAvailable: true,
  availableAssets: [],
  procedureCatalog: [],
  rows: [
    { asset: { code: 'BOM-02', name: 'Bơm tuần hoàn 2', type: 'PUMP' }, cells: {}, priority: 'Normal' },
    {
      asset: { code: 'AAA-01', name: 'Máy biến áp có tên rất dài để kiểm tra việc chữ xuống dòng thay vì bị cắt', type: 'MBA' },
      cells: { month: { scheduleId: 's1', status: 'active', nextDueAt: '2026-12-05T00:00:00.000Z' } },
      priority: 'High',
    },
    { asset: { code: 'QUA-03', name: 'Quạt làm mát 3', type: 'FAN' }, cells: {}, priority: 'Low' },
  ],
};

function renderBoard(overrides: Partial<Parameters<typeof MaintenanceMatrixBoard>[0]> = {}) {
  const onSave = jest.fn();
  render(
    <MaintenanceMatrixBoard
      matrix={MATRIX}
      canManage
      busy={false}
      frequencies={FREQUENCIES}
      members={[{ userId: 'u1', displayName: 'Nguyễn Văn A' }]}
      onSave={onSave}
      onRunNow={jest.fn()}
      onRemoveAsset={jest.fn()}
      {...overrides}
    />,
  );
  return { onSave };
}

/** Tên thiết bị theo thứ tự các dòng đang hiện (ô thiết bị là cột đầu sau cột chọn). */
const deviceNames = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((tr) => within(tr).getAllByRole('cell')[1].querySelector('span')?.textContent);

describe('Ma trận bảo trì', () => {
  beforeAll(() => {
    // jsdom thiếu PointerEvent mà ô tick của Base UI cần.
    if (!('PointerEvent' in window)) Object.defineProperty(window, 'PointerEvent', { value: MouseEvent, configurable: true });
    // Chỉ giả ngày: đồng hồ hẹn giờ thật vẫn chạy để thư viện kiểm thử không treo.
    jest.useFakeTimers({
      now: new Date(2026, 10, 29, 1, 0, 0),
      doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'],
    });
  });
  afterAll(() => jest.useRealTimers());
  beforeEach(() => window.localStorage.clear());

  it('thiết bị đã thanh lý hiện nhãn lý do tạm dừng ngay trên dòng', () => {
    renderBoard({
      matrix: {
        ...MATRIX,
        rows: [
          { asset: { code: 'MBA-T1', name: 'MBA-T1', type: 'UNKNOWN' }, cells: {}, priority: 'Normal', pausedReason: 'ASSET_DISPOSED' },
          ...MATRIX.rows,
        ],
      },
    });
    expect(screen.getByText('Thiết bị đã thanh lý')).toBeTruthy();
  });

  it('sắp xếp theo tên thiết bị khi bấm tiêu đề cột, không có cột mã bản ghi riêng', () => {
    renderBoard();
    expect(deviceNames()).toEqual(['Bơm tuần hoàn 2', expect.stringContaining('Máy biến áp'), 'Quạt làm mát 3']);
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Thiết bị' }));
    expect(deviceNames()).toEqual([expect.stringContaining('Bơm'), expect.stringContaining('Máy biến áp'), expect.stringContaining('Quạt')]);
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Thiết bị' }));
    expect(deviceNames()[0]).toContain('Quạt');
  });

  it('mọi cột dữ liệu đều sắp xếp được, kéo co giãn được; tên dài không bị cắt', () => {
    renderBoard();
    for (const name of ['Thiết bị', 'chu kỳ Tháng', 'chu kỳ Quý', 'Ưu tiên', 'Người phụ trách', 'Quy trình khi tạo phiếu']) {
      expect(screen.getByRole('button', { name: `Sắp xếp theo ${name}` })).toBeTruthy();
    }
    expect(screen.getAllByRole('separator').length).toBeGreaterThanOrEqual(7);
    const longName = screen.getByText(/Máy biến áp có tên rất dài/);
    expect(longName.className).toContain('break-words');
    expect(longName.closest('[class*="truncate"]')).toBeNull();
  });

  it('không lưu lịch gắn quy trình đã ngừng dùng: báo lỗi rõ và không gọi lưu', () => {
    const matrix: MaintenanceMatrix = {
      ...MATRIX,
      procedureCatalog: [{ definitionId: 'old', code: 'QT-CU', name: 'Quy trình cũ', status: 'archived' } as MaintenanceMatrix['procedureCatalog'][number]],
      rows: [{ ...MATRIX.rows[0], procedureDefinitionId: 'old' }, ...MATRIX.rows.slice(1)],
    };
    const { onSave } = renderBoard({ matrix });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bơm tuần hoàn 2, chu kỳ Quý' }));
    fireEvent.click(screen.getByRole('button', { name: /Lưu thay đổi \(1 thiết bị\)/ }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText(/QT-CU đã ngừng dùng/)).toBeTruthy();
  });

  it('tick chu kỳ điền sẵn ngày hôm nay (giờ máy) và chỉ gửi thiết bị đã sửa khi lưu', () => {
    const { onSave } = renderBoard();
    expect((screen.getByRole('button', { name: 'Lưu thay đổi' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bơm tuần hoàn 2, chu kỳ Quý' }));
    // Ô chọn ngày hiện ngay dưới ô tick, giá trị là 29/11/2026 dù lúc 01:00 sáng.
    expect(screen.getByRole('group', { name: 'Ngày đến hạn đầu tiên, Bơm tuần hoàn 2, chu kỳ Quý' }).querySelector('input')?.value).toBe('29/11/2026');
    fireEvent.click(screen.getByRole('button', { name: /Lưu thay đổi \(1 thiết bị\)/ }));
    expect(onSave).toHaveBeenCalledTimes(1);
    const entries = onSave.mock.calls[0][0];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ assetCode: 'BOM-02', frequencies: ['quarter'], startDates: { quarter: '2026-11-29' }, priority: 'Normal' });
  });

  it('gán lịch hàng loạt: chọn nhiều thiết bị, bật chu kỳ rồi áp vào bảng nháp, chưa lưu cho tới khi bấm Lưu', () => {
    const { onSave } = renderBoard();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn Bơm tuần hoàn 2' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn Quạt làm mát 3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Gán lịch hàng loạt' }));
    const dialog = screen.getByRole('dialog');
    const apply = within(dialog).getByRole('button', { name: 'Áp cho 2 thiết bị' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    fireEvent.click(within(within(dialog).getByRole('radiogroup', { name: 'Chu kỳ Tháng' })).getByRole('radio', { name: 'Bật' }));
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Lưu thay đổi \(2 thiết bị\)/ }));
    const entries = onSave.mock.calls[0][0];
    expect(entries.map((entry: { assetCode: string }) => entry.assetCode).sort()).toEqual(['BOM-02', 'QUA-03']);
    expect(entries[0]).toMatchObject({ frequencies: ['month'], startDates: { month: '2026-11-29' } });
  });

  it('người chỉ xem không có ô chọn, ô tick bị khoá và không có nút Lưu', () => {
    renderBoard({ canManage: false });
    expect(screen.queryByRole('button', { name: /Lưu thay đổi/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Chọn Bơm tuần hoàn 2' })).toBeNull();
    expect((screen.getByRole('checkbox', { name: 'Bơm tuần hoàn 2, chu kỳ Tháng' }) as HTMLInputElement).getAttribute('aria-disabled')).toBe('true');
  });

  it('lọc theo trạng thái "chưa bật chu kỳ nào" và báo trống bằng lời nói rõ việc tiếp theo', () => {
    renderBoard();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Tìm thiết bị trên ma trận' }), { target: { value: 'không có thiết bị này' } });
    expect(screen.getByText(/Không có thiết bị nào khớp bộ lọc/)).toBeTruthy();
  });

  it('ô ngày nói rõ đó là ngày đến hạn đầu tiên và chu kỳ lặp kể từ chính ngày đó', () => {
    renderBoard();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bơm tuần hoàn 2, chu kỳ Quý' }));
    const cell = screen.getByRole('group', { name: 'Ngày đến hạn đầu tiên, Bơm tuần hoàn 2, chu kỳ Quý' });
    // 29/11/2026: quý là mỗi 3 tháng, giữ nguyên ngày 29 trong tháng; ngày này là hôm nay nên tạo phiếu ngay.
    expect(within(cell).getByText('Ngày 29, cứ 3 tháng một lần')).toBeTruthy();
    expect(within(cell).getByText(/Tháng nào ngắn hơn sẽ lấy ngày cuối tháng, tháng sau trở lại ngày 29/)).toBeTruthy();
    expect(screen.getAllByText('Ngày đến hạn đầu tiên').length).toBeGreaterThan(0);
    // Chọn nhanh: thứ Hai tuần sau là 30/11/2026.
    fireEvent.click(within(cell).getByRole('button', { name: /Chọn nhanh/ }));
    fireEvent.click(screen.getByRole('button', { name: /Thứ Hai tuần sau/ }));
    expect(screen.getByRole('group', { name: 'Ngày đến hạn đầu tiên, Bơm tuần hoàn 2, chu kỳ Quý' }).querySelector('input')?.value).toBe('30/11/2026');
    expect(screen.queryByText(/tháng sau trở lại ngày 29/)).toBeNull();
  });

  it('người phụ trách chỉ hiện một lần dù danh sách truyền vào có người lặp', () => {
    renderBoard({
      members: [
        { userId: 'u1', displayName: 'Trần Thị Bình' },
        { userId: 'u1', displayName: 'Trần Thị Bình' },
        { userId: 'u2', displayName: 'Nguyễn Văn A' },
        { userId: 'U1', displayName: 'Trần Thị Bình' },
      ],
    });
    fireEvent.click(screen.getAllByPlaceholderText('Chưa giao')[0]);
    const names = screen.getAllByRole('option').map((option) => option.textContent);
    expect(names.filter((name) => name === 'Trần Thị Bình')).toHaveLength(1);
    expect(names).toHaveLength(2);
  });

  it('phân trang dùng chân bảng của DataTable (10/20/50/100 dòng), không còn thanh phân trang riêng', () => {
    const rows = Array.from({ length: 25 }, (_, index) => ({
      asset: { code: `TB-${String(index + 1).padStart(2, '0')}`, name: `Thiết bị ${index + 1}`, type: 'X' },
      cells: {},
      priority: 'Normal' as const,
    }));
    renderBoard({ matrix: { ...MATRIX, rows } });
    expect(screen.getAllByRole('navigation', { name: 'Phân trang' })).toHaveLength(1);
    expect(screen.queryByText(/← Trước/)).toBeNull();
    expect(screen.getAllByRole('row')).toHaveLength(21);
    expect(screen.getByText('Trang 1 / 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    expect(screen.getAllByRole('row')).toHaveLength(6);
    expect(screen.getByText('Trang 2 / 2')).toBeTruthy();
  });
});
