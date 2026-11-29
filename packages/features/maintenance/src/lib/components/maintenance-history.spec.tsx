/** @jest-environment jsdom */
import type { MaintenanceHistoryPage, MaintenanceOccurrence } from '@enterprise-platform/contracts-maintenance';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MaintenanceHistory } from './maintenance-history';

jest.mock('../maintenance-api', () => ({
  loadOccurrenceAttachments: jest.fn().mockResolvedValue([]),
  loadPerformersByInstanceCode: jest.fn().mockResolvedValue(new Map()),
  occurrenceAttachmentDownloadUrl: jest.fn(),
  removeOccurrenceAttachment: jest.fn(),
  uploadOccurrenceAttachment: jest.fn(),
}));

function occurrence(overrides: Partial<MaintenanceOccurrence>): MaintenanceOccurrence {
  return {
    id: 'o1',
    kind: 'preventive',
    title: 'Bảo trì tháng',
    assetCode: 'MBA-T1',
    assetName: 'Máy biến áp T1',
    dueAt: '2026-11-05T01:00:00.000Z',
    priority: 'Normal',
    status: 'generated',
    createdAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

const ITEMS = [
  occurrence({ id: 'b', title: 'Bơm dầu', assetCode: 'BOM-1', procedureInstanceId: 'inst-7', procedureInstanceCode: 'QT-0007', assigneeName: 'Hùng' }),
  occurrence({ id: 'a', title: 'Máy cắt', assetCode: 'MC-22', status: 'completed', completedAt: '2026-11-06T03:00:00.000Z', completionNote: 'Đã thay tiếp điểm', completedByName: 'Lan' }),
  occurrence({ id: 'c', kind: 'incident', code: 'INC-2026-0001', title: 'Cháy cầu chì', assetCode: 'CC-3', status: 'failed', failureReason: 'fetch failed' }),
];

const PAGE: MaintenanceHistoryPage = { items: ITEMS, nextCursor: '2026-11-05T01:00:00.000Z|c', stats: { total: 40, completed: 10, onTimeRate: 80 } };

function setup(overrides: Partial<Parameters<typeof MaintenanceHistory>[0]> = {}) {
  const props: Parameters<typeof MaintenanceHistory>[0] = {
    page: PAGE,
    filter: {},
    busy: false,
    canManage: true,
    onFilter: jest.fn(),
    onLoadMore: jest.fn(),
    onSelect: jest.fn(),
    onComplete: jest.fn().mockResolvedValue(undefined),
    onRetryDispatch: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  render(<MaintenanceHistory {...props} />);
  return props;
}

const firstColumn = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[0].textContent ?? '');

describe('màn Lịch sử', () => {
  beforeEach(() => window.localStorage.clear());

  it('chân bảng ghi rõ số dòng đã tải và sắp xếp chỉ trong các dòng đã tải; có nút Tải thêm khi còn con trỏ', () => {
    const props = setup();
    expect(screen.getByText(/Đã tải/).textContent).toContain('3');
    expect(screen.getByText(/Đã tải/).textContent).toContain('40');
    expect(screen.getByText(/sắp xếp chỉ trong các dòng đã tải/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Tải thêm/ }));
    expect(props.onLoadMore).toHaveBeenCalled();
  });

  it('phân trang tại chỗ trên các dòng đã tải: 20 dòng mỗi trang, sắp xếp trên toàn bộ rồi mới chia trang, đổi số dòng không gọi máy chủ', () => {
    const many = Array.from({ length: 25 }, (_, index) => occurrence({ id: `x${index}`, title: `Việc ${String(index).padStart(2, '0')}`, assetCode: `TB-${index}` }));
    const props = setup({ page: { items: many, nextCursor: 'c|d', stats: { total: 60, completed: 0, onTimeRate: 0 } } });
    expect(firstColumn()).toHaveLength(20);
    expect(screen.getByText('1–20')).toBeTruthy();
    expect(screen.getByLabelText('Phân trang')).toBeTruthy();
    // Sắp xếp giảm dần phải đưa dòng cuối cùng của toàn bộ danh sách lên đầu trang 1.
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Công việc' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Công việc' }));
    expect(firstColumn()[0]).toContain('Việc 24');
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    expect(firstColumn()).toHaveLength(5);
    expect(props.onFilter).not.toHaveBeenCalled();
    expect(props.onLoadMore).not.toHaveBeenCalled();
  });

  it('hết con trỏ thì nút báo đã tải hết và không bấm được', () => {
    setup({ page: { ...PAGE, nextCursor: undefined } });
    expect((screen.getByRole('button', { name: 'Đã tải hết' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('bấm tiêu đề cột sắp xếp các dòng đã tải, không gọi máy chủ', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Công việc' }));
    expect(firstColumn()).toEqual(['Bơm dầuMáy biến áp T1', 'Cháy cầu chìMáy biến áp T1', 'Máy cắtMáy biến áp T1']);
    expect(props.onFilter).not.toHaveBeenCalled();
    expect(props.onLoadMore).not.toHaveBeenCalled();
  });

  it('không có cột mã phiếu; một ô tìm duy nhất gửi q lên máy chủ khi bấm Enter, trả về đầu danh sách', () => {
    const props = setup({ filter: { cursor: 'x|y', kind: 'incident' } });
    expect(screen.queryByRole('columnheader', { name: /Mã sự cố|Mã phiếu|WorkOrder/i })).toBeNull();
    expect(screen.queryByLabelText('Tìm trong các dòng đã tải')).toBeNull();
    expect(screen.queryByLabelText('Lọc theo mã thiết bị')).toBeNull();
    const input = screen.getByLabelText('Tìm trong lịch sử bảo trì');
    fireEvent.change(input, { target: { value: '  INC-2026-0001 ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onFilter).toHaveBeenCalledWith({ cursor: undefined, kind: 'incident', q: 'INC-2026-0001' });
    // Không đổi giá trị thì Enter tiếp không gọi lại.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onFilter).toHaveBeenCalledTimes(1);
  });

  it('ngừng gõ khoảng 400ms thì tự gửi q, gõ tiếp thì chờ lại', () => {
    jest.useFakeTimers();
    try {
      const props = setup();
      const input = screen.getByLabelText('Tìm trong lịch sử bảo trì');
      fireEvent.change(input, { target: { value: 'bơ' } });
      act(() => void jest.advanceTimersByTime(300));
      fireEvent.change(input, { target: { value: 'bơm' } });
      act(() => void jest.advanceTimersByTime(300));
      expect(props.onFilter).not.toHaveBeenCalled();
      act(() => void jest.advanceTimersByTime(150));
      expect(props.onFilter).toHaveBeenCalledTimes(1);
      expect(props.onFilter).toHaveBeenCalledWith({ cursor: undefined, q: 'bơm' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('bộ lọc đổi từ ngoài (Xoá bộ lọc) thì ô tìm trống theo', () => {
    const props = setup({ filter: { q: 'bơm' } });
    expect((screen.getByLabelText('Tìm trong lịch sử bảo trì') as HTMLInputElement).value).toBe('bơm');
    fireEvent.click(screen.getByRole('button', { name: 'Xoá bộ lọc' }));
    expect(props.onFilter).toHaveBeenCalledWith({ limit: undefined });
  });

  it('mở từ Tổng quan với mã thiết bị: hiện nhãn lọc chính xác, bấm bỏ thì chỉ bỏ mã thiết bị', () => {
    const props = setup({ filter: { assetCode: 'MBA-01', status: 'completed' } });
    expect(screen.getByText('MBA-01')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ lọc thiết bị MBA-01' }));
    expect(props.onFilter).toHaveBeenCalledWith({ assetCode: undefined, status: 'completed', cursor: undefined });
  });

  it('chi tiết: phiếu có hồ sơ Quy trình có liên kết kèm returnTo; phiếu đã đóng hiện kết quả thực hiện và khoá việc đóng', async () => {
    const props = setup({ selected: ITEMS[0] });
    const drawer = await screen.findByRole('dialog');
    const link = within(drawer).getByRole('link', { name: /Mở phiếu Quy trình/ });
    expect(link.getAttribute('href')).toBe(`/modules/procedure?returnTo=${encodeURIComponent('/modules/maintenance#history/b')}#workspace/inst-7`);
    expect(within(drawer).getByText('QT-0007')).toBeTruthy();
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('chi tiết phiếu đã đóng: hiện nội dung thực hiện, không còn ô nhập hay nút hoàn thành', async () => {
    setup({ selected: ITEMS[1] });
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('Đã thay tiếp điểm')).toBeTruthy();
    expect(within(drawer).queryByLabelText(/Nội dung thực hiện/)).toBeNull();
    expect(within(drawer).queryByRole('button', { name: 'Hoàn thành phiếu' })).toBeNull();
  });

  it('chi tiết phiếu chưa đóng: bắt buộc nội dung thực hiện mới đóng được; lỗi mạng đổi thành lời dễ hiểu', async () => {
    const props = setup({ selected: ITEMS[2] });
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText(/Không kết nối được tới Quy trình/)).toBeTruthy();
    const submit = within(drawer).getByRole('button', { name: 'Hoàn thành phiếu' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(drawer).getByLabelText(/Nội dung thực hiện/), { target: { value: 'Đã thay cầu chì' } });
    fireEvent.click(submit);
    await waitFor(() => expect(props.onComplete).toHaveBeenCalledWith('c', 'Đã thay cầu chì'));
  });

  it('thử lại tạo phiếu trong chi tiết gọi đúng phiếu', async () => {
    const props = setup({ selected: ITEMS[2] });
    const drawer = await screen.findByRole('dialog');
    fireEvent.click(within(drawer).getByRole('button', { name: /Thử lại tạo phiếu/ }));
    expect(props.onRetryDispatch).toHaveBeenCalledWith('c');
    await waitFor(() => expect((within(drawer).getByRole('button', { name: /Thử lại tạo phiếu/ }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('không có quyền xử lý thì chi tiết chỉ xem', async () => {
    setup({ selected: ITEMS[2], canManage: false });
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).queryByRole('button', { name: /Thử lại tạo phiếu/ })).toBeNull();
    expect(within(drawer).queryByLabelText(/Nội dung thực hiện/)).toBeNull();
    expect(within(drawer).getByText(/chỉ có quyền xem/)).toBeTruthy();
  });
});
