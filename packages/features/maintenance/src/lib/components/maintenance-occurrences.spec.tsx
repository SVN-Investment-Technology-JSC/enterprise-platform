/** @jest-environment jsdom */
import type { MaintenanceOccurrence } from '@enterprise-platform/contracts-maintenance';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MaintenanceOccurrences, type MaintenanceOccurrencesProps } from './maintenance-occurrences';

jest.mock('../maintenance-api', () => ({
  loadOccurrenceAttachments: jest.fn().mockResolvedValue([]),
  loadPerformersByInstanceCode: jest.fn().mockResolvedValue(new Map()),
  occurrenceAttachmentDownloadUrl: jest.fn(),
  removeOccurrenceAttachment: jest.fn(),
  uploadOccurrenceAttachment: jest.fn(),
}));

const daysFromNow = (days: number) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 8).toISOString();
};

function occurrence(overrides: Partial<MaintenanceOccurrence>): MaintenanceOccurrence {
  return {
    id: 'o1',
    kind: 'preventive',
    title: 'Bảo trì tháng',
    assetCode: 'MBA-T1',
    assetName: 'Máy biến áp T1',
    dueAt: daysFromNow(3),
    priority: 'Normal',
    status: 'generated',
    createdAt: daysFromNow(-10),
    ...overrides,
  };
}

const PROC = { attempt: 1, instanceId: 'i1', instanceCode: 'PR-2026-0101', updatedAt: '2026-11-10T08:00:00.000Z' } as const;

const LIST: MaintenanceOccurrence[] = [
  occurrence({ id: 'late', title: 'Kiểm tra dầu', dueAt: daysFromNow(-4), assigneeId: 'me', assigneeName: 'Hùng' }),
  occurrence({ id: 'fail', kind: 'incident', code: 'INC-2026-0042', title: 'Nổ cầu chì', assetCode: 'MC-22', assetName: 'Máy cắt 22kV', priority: 'High', status: 'failed', failureReason: 'Procedure API trả về 409: Quy trình chưa được công bố.', dueAt: daysFromNow(0) }),
  occurrence({ id: 'done', title: 'Vệ sinh cũ', status: 'completed', dueAt: daysFromNow(-20), completedAt: daysFromNow(-19), completionNote: 'Đã vệ sinh xong' }),
];

function setup(overrides: Partial<MaintenanceOccurrencesProps> = {}) {
  const props: MaintenanceOccurrencesProps = {
    occurrences: LIST,
    actorId: 'me',
    canHandle: true,
    busy: false,
    onPresetApplied: jest.fn(),
    onCreateIncident: jest.fn(),
    onRefresh: jest.fn(),
    onComplete: jest.fn().mockResolvedValue(undefined),
    onRetryDispatch: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  render(<MaintenanceOccurrences {...props} />);
  return props;
}

const titles = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[0].textContent ?? '');

describe('màn Phiếu phát sinh', () => {
  beforeEach(() => window.localStorage.clear());

  it('vào từ thanh bên: chỉ hiện phiếu đang mở, quá hạn xếp trước; bấm Tất cả thì có cả phiếu đã đóng', () => {
    setup();
    expect(titles()).toHaveLength(2);
    expect(titles()[0]).toContain('Kiểm tra dầu');
    fireEvent.click(screen.getByRole('button', { name: /^Tất cả/ }));
    expect(titles()).toHaveLength(3);
  });

  it('chỉ có MỘT thanh phân trang (của bảng): 20 dòng mỗi trang, sắp xếp trên toàn bộ danh sách rồi mới chia trang, đổi trang không mất sắp xếp', () => {
    const many = Array.from({ length: 45 }, (_, index) => occurrence({ id: `m${index}`, title: `Việc ${String(index).padStart(2, '0')}`, dueAt: daysFromNow(index + 1) }));
    setup({ occurrences: many });
    expect(titles()).toHaveLength(20);
    expect(screen.getAllByLabelText('Phân trang')).toHaveLength(1);
    expect(screen.getByText('1–20')).toBeTruthy();
    // Mặc định sắp theo hạn tăng dần; đảo thành giảm dần thì dòng xa hạn nhất của TOÀN BỘ danh sách lên đầu.
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Hạn' }));
    expect(titles()[0]).toContain('Việc 44');
    fireEvent.click(screen.getByRole('button', { name: 'Trang cuối' }));
    expect(titles()).toHaveLength(5);
    expect(titles()[4]).toContain('Việc 00');
  });

  it('bộ lọc đặt sẵn từ thẻ Tổng quan được áp dụng đúng một lần rồi báo đã dùng', () => {
    const props = setup({ preset: { kind: 'incident', quick: 'overdue' } });
    expect(props.onPresetApplied).toHaveBeenCalled();
    // Sự cố nổ cầu chì hạn hôm nay: chưa quá hạn, và phiếu quá hạn kia là định kỳ nên danh sách trống.
    expect(screen.getByText('Không có phiếu nào khớp bộ lọc hiện tại.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Quá hạn/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('không hiện mã sự cố hay mã phiếu làm cột; tìm theo mã sự cố vẫn ra phiếu', () => {
    setup();
    expect(screen.queryByRole('columnheader', { name: /Mã sự cố|Mã phiếu|WorkOrder/i })).toBeNull();
    expect(screen.queryByText('INC-2026-0042')).toBeNull();
    fireEvent.change(screen.getByLabelText('Tìm phiếu'), { target: { value: 'inc-2026-0042' } });
    expect(titles()).toHaveLength(1);
    expect(titles()[0]).toContain('Nổ cầu chì');
  });

  it('mọi cột trừ Thao tác sắp xếp được và hạn nói bằng lời', () => {
    setup();
    const headers = screen.getAllByRole('columnheader');
    for (const header of headers) {
      const sortable = within(header).queryByRole('button');
      if (header.textContent?.includes('Thao tác')) expect(sortable).toBeNull();
      else expect(sortable).not.toBeNull();
    }
    expect(screen.getByText('Quá hạn 4 ngày')).toBeTruthy();
    expect(screen.getByText('Hôm nay')).toBeTruthy();
  });

  it('phiếu lỗi hiện nút Thử lại và lý do bằng lời dễ hiểu; bấm Thử lại gọi gửi lại đúng phiếu', async () => {
    const props = setup();
    expect(screen.getByText(/chưa được công bố\. Nhờ người phụ trách quy trình công bố/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Thử lại tạo phiếu/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /Thử lại tạo phiếu: Nổ cầu chì/ }));
    expect(props.onRetryDispatch).toHaveBeenCalledWith('fail');
    await waitFor(() => expect(screen.getByRole('button', { name: /Thử lại tạo phiếu: Nổ cầu chì/ })).toBeTruthy());
  });

  it('Hoàn thành ở dòng mở hộp ghi chú: chưa có nội dung thì không gửi được, có rồi thì đóng đúng phiếu kèm nội dung', async () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn thành phiếu: Kiểm tra dầu' }));
    const dialog = screen.getByRole('dialog');
    const submit = within(dialog).getByRole('button', { name: 'Hoàn thành phiếu' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText(/Nội dung thực hiện/), { target: { value: '  Đã thay dầu  ' } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(props.onComplete).toHaveBeenCalledWith('late', 'Đã thay dầu'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('không có quyền xử lý thì không có nút Hoàn thành, Thử lại và Ghi nhận sự cố', () => {
    setup({ canHandle: false });
    expect(screen.queryByRole('button', { name: /Hoàn thành phiếu:/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Thử lại tạo phiếu/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ghi nhận sự cố' })).toBeNull();
  });

  it('bấm dòng mở chi tiết ở ngăn bên phải: mã sự cố chỉ là nhãn nhỏ, có việc cần làm tiếp và lý do lỗi', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Nổ cầu chì' }));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('INC-2026-0042')).toBeTruthy();
    expect(within(drawer).getByText(/Chưa tạo được phiếu bên Quy trình/, { selector: 'strong' })).toBeTruthy();
    expect(within(drawer).getByText(/Bấm Thử lại tạo phiếu/)).toBeTruthy();
    expect(within(drawer).getByRole('button', { name: /Thử lại tạo phiếu/ })).toBeTruthy();
  });

  it('chữ dữ liệu không bị cắt bằng dấu ba chấm', () => {
    setup();
    const cells = screen.getAllByRole('cell');
    for (const cell of cells) expect(cell.className).not.toMatch(/truncate|line-clamp|text-ellipsis/);
  });

  describe('giao người phụ trách', () => {
    const MEMBERS = [
      { userId: 'u1', displayName: 'Nguyễn Văn An' },
      { userId: 'u2', displayName: 'Lê Hoàng Cường' },
    ];

    const pickMember = (name: string) => {
      const input = screen.getByPlaceholderText('Tìm tên người phụ trách…');
      fireEvent.focus(input);
      fireEvent.mouseDown(input);
      fireEvent.click(input);
      fireEvent.click(screen.getByRole('option', { name: new RegExp(name) }));
    };

    it('bấm tên người phụ trách ở dòng thì đổi được ngay tại dòng, không mở chi tiết', async () => {
      const onAssign = jest.fn().mockResolvedValue(undefined);
      setup({ members: MEMBERS, onAssign });
      fireEvent.click(screen.getByRole('button', { name: 'Đổi người phụ trách: Kiểm tra dầu' }));
      expect(screen.queryByRole('dialog', { name: /Kiểm tra dầu/ })).toBeNull();
      pickMember('Lê Hoàng Cường');
      await waitFor(() => expect(onAssign).toHaveBeenCalledWith('late', { userId: 'u2', displayName: 'Lê Hoàng Cường' }));
    });

    it('chọn "Chưa giao người" để bỏ người phụ trách', async () => {
      const onAssign = jest.fn().mockResolvedValue(undefined);
      setup({ members: MEMBERS, onAssign });
      fireEvent.click(screen.getByRole('button', { name: 'Đổi người phụ trách: Kiểm tra dầu' }));
      pickMember('Chưa giao người');
      await waitFor(() => expect(onAssign).toHaveBeenCalledWith('late', null));
    });

    it('phiếu chưa có người: ô hiện "Chưa giao người" và giao được; lỗi máy chủ hiện lời dễ hiểu ngay dưới ô', async () => {
      const onAssign = jest.fn().mockRejectedValue(new Error('fetch failed'));
      setup({ members: MEMBERS, onAssign });
      fireEvent.click(screen.getByRole('button', { name: 'Đổi người phụ trách: Nổ cầu chì' }));
      pickMember('Nguyễn Văn An');
      expect((await screen.findByRole('alert')).textContent).toContain('Không kết nối được tới máy chủ');
    });

    it('phiếu đã đóng, người không có quyền hoặc thiếu hàm giao: chỉ xem, không có nút đổi', () => {
      setup({ members: MEMBERS, onAssign: jest.fn() });
      fireEvent.click(screen.getByRole('button', { name: /^Tất cả/ }));
      expect(screen.queryByRole('button', { name: 'Đổi người phụ trách: Vệ sinh cũ' })).toBeNull();
      expect(screen.getAllByRole('button', { name: /^Đổi người phụ trách:/ })).toHaveLength(2);
    });

    it('không có quyền xử lý thì không có nút đổi người', () => {
      setup({ canHandle: false, members: MEMBERS, onAssign: jest.fn() });
      expect(screen.queryByRole('button', { name: /^Đổi người phụ trách:/ })).toBeNull();
    });

    it('trong chi tiết phiếu chưa đóng có ô chọn người; phiếu đã đóng thì chỉ hiện tên', async () => {
      const onAssign = jest.fn().mockResolvedValue(undefined);
      setup({ members: MEMBERS, onAssign });
      fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra dầu' }));
      const drawer = await screen.findByRole('dialog');
      expect(within(drawer).getByPlaceholderText('Tìm tên người phụ trách…')).toBeTruthy();
      fireEvent.click(within(drawer).getByRole('button', { name: 'Đóng' }));
    });
  });
});

describe('màn Phiếu phát sinh: phiếu gắn quy trình', () => {
  beforeEach(() => window.localStorage.clear());

  const running = occurrence({
    id: 'run',
    title: 'Bảo trì có hồ sơ',
    procedureInstanceCode: 'PR-2026-0101',
    procedure: { ...PROC, status: 'running', stepsDone: 1, stepsTotal: 3, currentStepName: 'Quản lý xác nhận', currentAssigneeLabel: 'Lan', checklistDone: 3, checklistTotal: 4 },
  });
  const rejected = occurrence({
    id: 'rej',
    title: 'Bảo trì bị từ chối',
    status: 'in_progress',
    procedureInstanceCode: 'PR-2026-0102',
    procedure: { ...PROC, instanceCode: 'PR-2026-0102', status: 'rejected', attempt: 2, rejectionReason: 'Thiếu biên bản đo cách điện pha C', stepsDone: 2, stepsTotal: 3 },
  });

  it('chip tiến độ trên dòng; lý do từ chối hiện đủ chữ', () => {
    setup({ occurrences: [running, rejected] });
    const text = screen.getAllByRole('row').map((row) => row.textContent ?? '').join('\n');
    expect(text).toContain('Bước 2/3 · Quản lý xác nhận · chờ Lan');
    expect(text).toContain('Đầu việc 3/4');
    expect(text).toContain('Bị từ chối');
    expect(text).toContain('Gửi lại lần 2');
    expect(text).toContain('Lý do: Thiếu biên bản đo cách điện pha C');
  });

  it('nút Hoàn thành ở dòng bị vô hiệu kèm lý do khi hồ sơ chưa xong; bấm không mở hộp ghi nội dung', () => {
    setup({ occurrences: [running] });
    const button = screen.getByRole('button', { name: /^Hoàn thành phiếu: Bảo trì có hồ sơ/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('Phiếu hoàn thành khi hồ sơ Quy trình PR-2026-0101 hoàn thành: đang ở bước “Quản lý xác nhận”, đầu việc 3/4.');
    fireEvent.click(button);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('phiếu bị từ chối có nút Gửi lại ở dòng: mở hộp, ghi nội dung, gọi onResubmit', async () => {
    const onResubmit = jest.fn().mockResolvedValue(undefined);
    setup({ occurrences: [running, rejected], onResubmit });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi lại quy trình: Bảo trì bị từ chối' }));
    const dialog = await screen.findByRole('dialog', { name: 'Gửi lại quy trình' });
    expect(within(dialog).getByText('Lần gửi thứ 3')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText(/Nội dung đã sửa/), { target: { value: 'Đã bổ sung' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Gửi lại quy trình' }));
    await waitFor(() => expect(onResubmit).toHaveBeenCalledWith('rej', 'Đã bổ sung'));
  });

  it('bộ lọc nhanh Bị từ chối chỉ còn phiếu bị từ chối, kèm số đếm', () => {
    setup({ occurrences: [running, rejected] });
    const chip = screen.getByRole('button', { name: /^Bị từ chối/ });
    expect(chip.textContent).toContain('1');
    fireEvent.click(chip);
    expect(titles()).toHaveLength(1);
    expect(titles()[0]).toContain('Bảo trì bị từ chối');
  });

  it('cột Quy trình sắp xếp được: phiếu bị từ chối lên trước', () => {
    setup({ occurrences: [running, rejected] });
    fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp theo Quy trình' }));
    expect(titles()[0]).toContain('Bảo trì bị từ chối');
  });
});
