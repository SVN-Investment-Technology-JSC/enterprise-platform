/** @jest-environment jsdom */
import type { MaintenanceOccurrence, OccurrenceEvent, OccurrenceProcedureProgress } from '@enterprise-platform/contracts-maintenance';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { loadOccurrenceEvents, loadOccurrenceProcedure } from '../maintenance-api';
import { OccurrenceDetail } from './occurrence-parts';
import { ProcedureCell } from './occurrence-procedure';

jest.mock('../maintenance-api', () => ({
  loadOccurrenceAttachments: jest.fn().mockResolvedValue([]),
  loadPerformersByInstanceCode: jest.fn().mockResolvedValue(new Map()),
  loadOccurrenceProcedure: jest.fn(),
  loadOccurrenceEvents: jest.fn(),
  occurrenceAttachmentDownloadUrl: jest.fn(),
  removeOccurrenceAttachment: jest.fn(),
  uploadOccurrenceAttachment: jest.fn(),
}));

const procedureMock = loadOccurrenceProcedure as jest.Mock;
const eventsMock = loadOccurrenceEvents as jest.Mock;

const AT = '2026-11-10T08:00:00.000Z';
const DONE_AT = '2026-11-10T08:40:00.000Z';

function occurrence(overrides: Partial<MaintenanceOccurrence> = {}, procedure: Partial<NonNullable<MaintenanceOccurrence['procedure']>> = {}): MaintenanceOccurrence {
  return {
    id: 'o1',
    kind: 'preventive',
    title: 'Bảo trì tháng',
    assetCode: 'MBA-T1',
    assetName: 'Máy biến áp T1',
    dueAt: AT,
    priority: 'Normal',
    status: 'generated',
    createdAt: AT,
    procedureInstanceId: 'i1',
    procedureInstanceCode: 'PR-2026-0101',
    procedure: {
      attempt: 1,
      instanceId: 'i1',
      instanceCode: 'PR-2026-0101',
      status: 'running',
      currentStepName: 'Thực hiện bảo trì tại hiện trường',
      currentAssigneeLabel: 'Hùng',
      stepsDone: 0,
      stepsTotal: 3,
      checklistDone: 1,
      checklistTotal: 3,
      updatedAt: AT,
      ...procedure,
    },
    ...overrides,
  };
}

const PROGRESS: OccurrenceProcedureProgress = {
  summary: occurrence().procedure as NonNullable<MaintenanceOccurrence['procedure']>,
  steps: [
    { id: 's1', name: 'Thực hiện bảo trì tại hiện trường', order: 1, status: 'in_progress', roleTitle: 'Người thực hiện (E)', assigneeLabel: 'Hùng', slaDueAt: new Date(Date.now() + 5 * 3_600_000).toISOString() },
    { id: 's2', name: 'Quản lý xác nhận', order: 2, status: 'pending', roleTitle: 'Quản lý' },
    { id: 's3', name: 'Giám đốc duyệt', order: 3, status: 'pending', roleTitle: 'Giám đốc' },
  ],
  checklist: [
    { id: 'c1', title: 'Vệ sinh thiết bị', done: true, status: 'completed', doneByName: 'Hùng', doneAt: DONE_AT, assigneeName: 'Hùng', weight: 30, dueAt: '2026-11-12T00:00:00.000Z', stepName: 'Thực hiện bảo trì tại hiện trường', assignedByName: 'Trưởng ca', evidenceCount: 2 },
    { id: 'c2', title: 'Siết đầu cốt', done: false, status: 'in_progress', assigneeName: 'Lan', weight: 40, dueAt: '2000-01-01T00:00:00.000Z' },
    { id: 'c3', title: 'Đo cách điện', done: false, status: 'open', weight: 30 },
    { id: 'c4', title: 'Việc thừa', done: false, status: 'cancelled', assigneeName: 'Tài', weight: 0 },
  ],
  source: 'live',
  fetchedAt: AT,
};

const EVENTS: OccurrenceEvent[] = [
  { id: 'e1', occurrenceId: 'o1', at: '2026-11-10T08:00:00.000Z', type: 'created', summary: 'Hệ thống tự sinh phiếu theo lịch bảo trì' },
  { id: 'e2', occurrenceId: 'o1', at: '2026-11-10T09:30:15.000Z', type: 'procedure_rejected', actorName: 'Giám đốc An', summary: 'Giám đốc An từ chối hồ sơ', detail: { reason: 'Thiếu biên bản đo', stepName: 'Giám đốc duyệt' } },
];

function setup(item: MaintenanceOccurrence, extra: Partial<Parameters<typeof OccurrenceDetail>[0]> = {}) {
  const props: Parameters<typeof OccurrenceDetail>[0] = {
    occurrence: item,
    canManage: true,
    onClose: jest.fn(),
    onComplete: jest.fn().mockResolvedValue(undefined),
    onRetryDispatch: jest.fn().mockResolvedValue(undefined),
    onResubmit: jest.fn().mockResolvedValue(undefined),
    onOverrideComplete: jest.fn().mockResolvedValue(undefined),
    canOverride: true,
    ...extra,
  };
  render(<OccurrenceDetail {...props} />);
  return props;
}

beforeEach(() => {
  procedureMock.mockReset().mockResolvedValue(PROGRESS);
  eventsMock.mockReset().mockResolvedValue(EVENTS);
});

describe('chi tiết phiếu: khu Quy trình', () => {
  it('hiện các bước kèm trạng thái, vai, đang chờ ai và SLA', async () => {
    setup(occurrence());
    const steps = await screen.findByRole('list', { name: 'Các bước của quy trình' });
    const items = within(steps).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain('1. Thực hiện bảo trì tại hiện trường');
    expect(items[0].textContent).toContain('Đang làm');
    expect(items[0].textContent).toContain('Chờ Hùng');
    expect(items[0].textContent).toMatch(/Còn \d+ giờ/);
    expect(items[0].getAttribute('aria-current')).toBe('step');
    expect(items[1].textContent).toContain('Chưa tới');
    expect(items[1].textContent).toContain('Vai: Quản lý');
    expect(screen.getByText(/Lần gửi thứ/).textContent).toContain('0/3');
  });

  it('bảng đầu việc gọn: đầu việc, người thực hiện, trạng thái, hạn và minh chứng khi có, hoàn thành lúc kèm người tích', async () => {
    setup(occurrence());
    const table = await screen.findByRole('table', { name: 'Đầu việc của hồ sơ' });
    const headers = within(table).getAllByRole('columnheader').map((header) => header.textContent);
    // Không có STT và Khối lượng; Hạn và Minh chứng chỉ hiện khi có việc dùng đến (ở dữ liệu này là có).
    expect(headers).toEqual(['Đầu việc', 'Người thực hiện', 'Trạng thái', 'Hạn', 'Hoàn thành lúc', 'Minh chứng']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(4);
    const first = rows[0].textContent as string;
    expect(first).toContain('Vệ sinh thiết bị');
    // Cùng một bước thì không lặp tên bước ở từng dòng; người giao hiện khi rê chuột.
    expect(first).not.toContain('Bước:');
    expect(rows[0].querySelector('[title="Giao bởi Trưởng ca"]')).not.toBeNull();
    expect(first).toContain('Hùng');
    expect(first).toContain('Xong');
    expect(first).toContain('12/11/2026');
    expect(first).toMatch(/10\/11\/2026 \d{2}:\d{2}Hùng/);
    expect(first).toContain('2 tệp');
    expect(rows[1].textContent).toContain('Đang làm');
    expect(rows[1].textContent).toContain('Lan');
    expect(rows[2].textContent).toContain('Chưa làm');
    expect(rows[2].textContent).toContain('Chưa giao');
  });

  it('tóm tắt x/y xong và số người, thanh tiến độ; việc đã huỷ vẫn hiện nhưng không tính', async () => {
    setup(occurrence());
    const table = await screen.findByRole('table', { name: 'Đầu việc của hồ sơ' });
    expect(screen.getByText(/xong · 2 người tham gia · 1 đầu việc đã huỷ/).parentElement?.textContent).toContain('1/3');
    const bar = screen.getByRole('progressbar', { name: 'Tiến độ đầu việc' });
    expect(bar.getAttribute('aria-valuenow')).toBe('1');
    expect(bar.getAttribute('aria-valuemax')).toBe('3');
    const cancelled = within(table).getAllByRole('row')[4];
    expect(cancelled.textContent).toContain('Việc thừa');
    expect(cancelled.textContent).toContain('Đã huỷ');
  });

  it('việc quá hạn mà chưa xong tô đỏ; việc đã xong thì không', async () => {
    setup(occurrence());
    const table = await screen.findByRole('table', { name: 'Đầu việc của hồ sơ' });
    const rows = within(table).getAllByRole('row');
    expect(rows[2].querySelector('.text-red-700')?.textContent).toBe('01/01/2000');
    expect(rows[1].querySelector('.text-red-700')).toBeNull();
  });

  it('sắp xếp theo cột Người thực hiện và Trạng thái; thứ tự nhận được là mặc định', async () => {
    setup(occurrence());
    const table = await screen.findByRole('table', { name: 'Đầu việc của hồ sơ' });
    const titles = () => within(screen.getByRole('table', { name: 'Đầu việc của hồ sơ' })).getAllByRole('row').slice(1).map((row) => row.querySelectorAll('td')[0].textContent?.split('Bước')[0].trim());
    expect(titles()).toEqual(['Vệ sinh thiết bị', 'Siết đầu cốt', 'Đo cách điện', 'Việc thừa']);
    fireEvent.click(within(table).getByRole('button', { name: 'Sắp xếp theo Trạng thái' }));
    expect(titles()).toEqual(['Siết đầu cốt', 'Đo cách điện', 'Vệ sinh thiết bị', 'Việc thừa']);
    fireEvent.click(within(table).getByRole('button', { name: 'Sắp xếp theo Người thực hiện' }));
    // Tăng dần theo tên, ô trống (Chưa giao) xếp cuối.
    expect(titles()).toEqual(['Vệ sinh thiết bị', 'Siết đầu cốt', 'Việc thừa', 'Đo cách điện']);
  });

  it('kéo giãn cột có tay nắm; nút Mở hồ sơ Quy trình trỏ đúng hồ sơ', async () => {
    setup(occurrence());
    const table = await screen.findByRole('table', { name: 'Đầu việc của hồ sơ' });
    expect(within(table).getAllByRole('separator')).toHaveLength(6);
    const link = screen.getByRole('link', { name: 'Mở hồ sơ Quy trình' });
    expect(link.getAttribute('href')).toContain('#workspace/i1');
  });

  it('nhiều đầu việc thì phân trang; ít thì không', async () => {
    const many = Array.from({ length: 12 }, (_, index) => ({ id: `m${index}`, title: `Việc ${index + 1}`, done: false, status: 'open' as const }));
    procedureMock.mockResolvedValue({ ...PROGRESS, checklist: many });
    setup(occurrence());
    await screen.findByRole('table', { name: 'Đầu việc của hồ sơ' });
    expect(screen.getByText(/dòng$/).textContent).toBe('Hiển thị 1–10 / 12 dòng');
    expect(within(screen.getByRole('table', { name: 'Đầu việc của hồ sơ' })).getAllByRole('row')).toHaveLength(11);
  });

  it('ít đầu việc thì không có thanh phân trang', async () => {
    setup(occurrence());
    await screen.findByRole('table', { name: 'Đầu việc của hồ sơ' });
    expect(screen.queryByText(/ dòng$/)).toBeNull();
  });

  it('thiết bị có đầu việc mẫu nhưng chưa phân rã: cảnh báo vàng nói rõ bước và việc cần làm', async () => {
    procedureMock.mockResolvedValue({ ...PROGRESS, checklist: [], plannedTasks: { stepName: 'Thực hiện bảo trì', count: 4 } });
    setup(occurrence());
    const notice = await screen.findByText(/Thiết bị có 4 đầu việc mẫu nhưng người phụ trách bước “Thực hiện bảo trì” chưa phân rã và giao việc\. Cần vào hồ sơ Quy trình để Lưu phân rã\./);
    expect(notice.closest('[role="status"]')?.className).toContain('amber');
    expect(screen.queryByText(/không có đầu việc thực hiện/)).toBeNull();
    expect(screen.queryByRole('table', { name: 'Đầu việc của hồ sơ' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Mở hồ sơ Quy trình' })).toBeTruthy();
  });

  it('Quy trình bản cũ không trả trường mới: vẫn hiện bảng, suy trạng thái từ done', async () => {
    procedureMock.mockResolvedValue({ ...PROGRESS, checklist: [{ id: 'o1', title: 'Việc cũ', done: true, doneByName: 'Hùng', doneAt: DONE_AT }, { id: 'o2', title: 'Việc cũ 2', done: false }] });
    setup(occurrence());
    const table = await screen.findByRole('table', { name: 'Đầu việc của hồ sơ' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0].textContent).toContain('Xong');
    expect(rows[1].textContent).toContain('Chưa làm');
    expect(screen.getByText(/xong · 1 người tham gia/)).toBeTruthy();
  });

  it('quy trình không có đầu việc: nói rõ phiếu chỉ gồm các bước duyệt', async () => {
    procedureMock.mockResolvedValue({ ...PROGRESS, checklist: [] });
    setup(occurrence());
    expect(await screen.findByText(/không có đầu việc thực hiện: quy trình chưa có bước “Thực hiện” \(vai E\)/)).toBeTruthy();
  });

  it('Quy trình không trả lời (bản lưu): chỉ số đếm x/y, không bảng, nói rõ chưa xem được từng việc', async () => {
    procedureMock.mockResolvedValue({ ...PROGRESS, steps: [], checklist: [], source: 'projection', fetchedAt: '2026-11-10T08:05:00.000Z' });
    setup(occurrence());
    expect(await screen.findByText(/Quy trình chưa trả lời nên chưa xem được từng đầu việc/)).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Đầu việc của hồ sơ' })).toBeNull();
    expect(screen.getByRole('progressbar', { name: 'Tiến độ đầu việc' }).getAttribute('aria-valuemax')).toBe('3');
    expect(screen.queryByText(/không có đầu việc thực hiện/)).toBeNull();
  });

  it('bản lưu không có đầu việc nào: giữ câu cũ', async () => {
    procedureMock.mockResolvedValue({ ...PROGRESS, steps: [], checklist: [], source: 'projection', summary: { ...(PROGRESS.summary as object), checklistDone: undefined, checklistTotal: undefined } as OccurrenceProcedureProgress['summary'] });
    setup(occurrence({}, { checklistDone: undefined, checklistTotal: undefined }));
    expect(await screen.findByText(/không có đầu việc thực hiện/)).toBeTruthy();
  });

  it('số bước ước lượng và bản lưu khi Quy trình không trả lời', async () => {
    procedureMock.mockResolvedValue({ ...PROGRESS, stepsEstimated: true, source: 'projection', fetchedAt: '2026-11-10T08:05:00.000Z' });
    setup(occurrence());
    expect(await screen.findByText(/ước lượng/)).toBeTruthy();
    expect(screen.getByText(/Quy trình chưa trả lời, đang hiện dữ liệu lần cuối lúc 10\/11\/2026/)).toBeTruthy();
  });

  it('lỗi tải có nút thử lại và tải lại được', async () => {
    procedureMock.mockRejectedValueOnce(new Error('fetch failed'));
    setup(occurrence());
    expect(await screen.findByText(/Không kết nối được tới máy chủ/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Thử lại' })[0]);
    expect(await screen.findByRole('list', { name: 'Các bước của quy trình' })).toBeTruthy();
    expect(procedureMock).toHaveBeenCalledTimes(2);
  });

  it('phiếu không gắn quy trình: không gọi Quy trình và giữ ô ghi nội dung hoàn thành như cũ', async () => {
    setup({ ...occurrence(), procedure: undefined, procedureInstanceId: undefined, procedureInstanceCode: undefined });
    await waitFor(() => expect(eventsMock).toHaveBeenCalled());
    expect(procedureMock).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Nội dung thực hiện/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Hoàn thành phiếu' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('chi tiết phiếu: hoàn thành bị chặn bởi hồ sơ', () => {
  it('thay ô ghi nội dung bằng lý do chặn; nút Hoàn thành vô hiệu', async () => {
    setup(occurrence());
    expect(await screen.findByText('Phiếu hoàn thành khi hồ sơ Quy trình PR-2026-0101 hoàn thành: đang ở bước “Thực hiện bảo trì tại hiện trường”, đầu việc 1/3.')).toBeTruthy();
    expect(screen.queryByLabelText(/Nội dung thực hiện/)).toBeNull();
    expect((screen.getByRole('button', { name: 'Hoàn thành phiếu' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('quản trị thấy Đóng tay (quản trị); bắt buộc lý do, gửi override', async () => {
    const props = setup(occurrence());
    fireEvent.click(await screen.findByRole('button', { name: 'Đóng tay (quản trị)' }));
    const dialog = await screen.findByRole('dialog', { name: /Đóng tay phiếu/ });
    expect(within(dialog).getByText(/Phiếu sẽ đóng dù hồ sơ Quy trình chưa xong/)).toBeTruthy();
    const submit = within(dialog).getByRole('button', { name: 'Đóng tay phiếu' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText(/Lý do đóng tay/), { target: { value: 'Hồ sơ kẹt' } });
    fireEvent.click(submit);
    await waitFor(() => expect(props.onOverrideComplete).toHaveBeenCalledWith('o1', 'Hồ sơ kẹt'));
    expect(props.onComplete).not.toHaveBeenCalled();
  });

  it('người không phải quản trị không thấy đường đóng tay', async () => {
    setup(occurrence(), { canOverride: false });
    await screen.findByText(/đang ở bước “Thực hiện bảo trì tại hiện trường”, đầu việc 1\/3/);
    expect(screen.queryByRole('button', { name: 'Đóng tay (quản trị)' })).toBeNull();
  });

  it('hồ sơ đã hoàn thành mà phiếu chưa đóng: không còn chặn', async () => {
    setup(occurrence({}, { status: 'completed' }));
    expect(await screen.findByLabelText(/Nội dung thực hiện/)).toBeTruthy();
  });

  it('phiếu hoàn thành do hồ sơ: ghi cách đóng và không có ô nhập', async () => {
    setup(occurrence({ status: 'completed', completedAt: AT, completedByName: 'Hệ thống', completionMode: 'procedure' }, { status: 'completed' }));
    expect(await screen.findByText('Tự hoàn thành khi hồ sơ Quy trình hoàn thành')).toBeTruthy();
    expect(screen.queryByLabelText(/Nội dung thực hiện/)).toBeNull();
  });
});

describe('chi tiết phiếu: hồ sơ bị từ chối và gửi lại', () => {
  const rejected = () => occurrence({ status: 'in_progress' }, { status: 'rejected', rejectionReason: 'Thiếu biên bản đo', stepsDone: 2, currentStepName: undefined });
  const rejectedProgress: OccurrenceProcedureProgress = {
    ...PROGRESS,
    summary: rejected().procedure as NonNullable<MaintenanceOccurrence['procedure']>,
    steps: [
      { ...PROGRESS.steps[0], status: 'completed', completedByName: 'Hùng', completedAt: AT },
      { ...PROGRESS.steps[1], status: 'completed', completedByName: 'Lan', completedAt: AT },
      { ...PROGRESS.steps[2], status: 'rejected', completedByName: 'Giám đốc An', completedAt: AT },
    ],
    rejection: { reason: 'Thiếu biên bản đo', byName: 'Giám đốc An', at: AT, stepName: 'Giám đốc duyệt' },
  };

  it('khối cảnh báo đỏ nêu lý do, ai, bước nào; nút chính Gửi lại quy trình', async () => {
    procedureMock.mockResolvedValue(rejectedProgress);
    setup(rejected());
    const alert = await screen.findByText('Hồ sơ PR-2026-0101 bị từ chối');
    const box = alert.closest('[role="alert"]') as HTMLElement;
    expect(within(box).getByText('Thiếu biên bản đo')).toBeTruthy();
    await waitFor(() => expect(box.textContent).toContain('Giám đốc An'));
    expect(box.textContent).toContain('Tại bước “Giám đốc duyệt”');
    expect(within(box).getByRole('button', { name: 'Gửi lại quy trình' })).toBeTruthy();
  });

  it('hộp gửi lại: hiện lần gửi thứ 2, bắt buộc ghi nội dung, gọi onResubmit rồi đóng', async () => {
    procedureMock.mockResolvedValue(rejectedProgress);
    const props = setup(rejected());
    const open = (await screen.findByText('Hồ sơ PR-2026-0101 bị từ chối')).closest('[role="alert"]') as HTMLElement;
    fireEvent.click(within(open).getByRole('button', { name: 'Gửi lại quy trình' }));
    const dialog = await screen.findByRole('dialog', { name: 'Gửi lại quy trình' });
    expect(within(dialog).getByText('Lần gửi thứ 2')).toBeTruthy();
    expect(within(dialog).getByText(/Lý do lần trước bị từ chối/).parentElement?.textContent).toContain('Thiếu biên bản đo');
    const submit = within(dialog).getByRole('button', { name: 'Gửi lại quy trình' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText(/Nội dung đã sửa hoặc bổ sung/), { target: { value: '  Đã bổ sung biên bản  ' } });
    fireEvent.click(submit);
    await waitFor(() => expect(props.onResubmit).toHaveBeenCalledWith('o1', 'Đã bổ sung biên bản'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Gửi lại quy trình' })).toBeNull());
    expect(props.onComplete).not.toHaveBeenCalled();
  });

  it('gửi lại lỗi: giữ hộp mở và báo lỗi ngay trong hộp', async () => {
    procedureMock.mockResolvedValue(rejectedProgress);
    setup(rejected(), { onResubmit: jest.fn().mockRejectedValue(new Error('Phiếu chưa bị từ chối.')) });
    const open = (await screen.findByText('Hồ sơ PR-2026-0101 bị từ chối')).closest('[role="alert"]') as HTMLElement;
    fireEvent.click(within(open).getByRole('button', { name: 'Gửi lại quy trình' }));
    const dialog = await screen.findByRole('dialog', { name: 'Gửi lại quy trình' });
    fireEvent.change(within(dialog).getByLabelText(/Nội dung đã sửa/), { target: { value: 'x' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Gửi lại quy trình' }));
    expect(await within(dialog).findByText('Phiếu chưa bị từ chối.')).toBeTruthy();
  });

  it('người chỉ xem không có nút Gửi lại', async () => {
    procedureMock.mockResolvedValue(rejectedProgress);
    setup(rejected(), { canManage: false });
    await screen.findByText('Hồ sơ PR-2026-0101 bị từ chối');
    expect(screen.queryByRole('button', { name: 'Gửi lại quy trình' })).toBeNull();
  });
});

describe('chi tiết phiếu: lịch sử thao tác', () => {
  it('mỗi dòng có ngày giờ đầy đủ, nhãn loại, người thực hiện; mới trước mặc định, đảo được', async () => {
    setup(occurrence());
    const list = await screen.findByRole('list', { name: 'Lịch sử thao tác' });
    const rows = within(list).getAllByRole('listitem');
    // Hai dòng của nhật ký và một mốc "đầu việc xong" dựng từ tiến độ Quy trình (chỉ đọc).
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain('Hồ sơ bị từ chối');
    expect(rows[0].textContent).toContain('Giám đốc An');
    expect(rows[0].textContent).toMatch(/\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:15/);
    expect(rows[1].textContent).toContain('Xong đầu việc');
    expect(rows[1].textContent).toContain('Hùng làm xong đầu việc “Vệ sinh thiết bị”');
    expect(rows[2].textContent).toContain('Tạo phiếu');
    expect(rows[2].textContent).toContain('Hệ thống');
    fireEvent.click(screen.getByRole('button', { name: /xếp mới trước/ }));
    const flipped = within(screen.getByRole('list', { name: 'Lịch sử thao tác' })).getAllByRole('listitem');
    expect(flipped[0].textContent).toContain('Tạo phiếu');
  });

  it('mốc đầu việc xong không lặp khi nhật ký đã có dòng đó; việc huỷ hoặc chưa xong không có mốc', async () => {
    eventsMock.mockResolvedValue([...EVENTS, { id: 'e9', occurrenceId: 'o1', at: DONE_AT, type: 'procedure_step_changed', actorName: 'Hùng', summary: 'Hùng làm xong đầu việc 1/3: Vệ sinh thiết bị' }]);
    setup(occurrence());
    const list = await screen.findByRole('list', { name: 'Lịch sử thao tác' });
    await screen.findByRole('table', { name: 'Đầu việc của hồ sơ' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows.filter((row) => /Xong đầu việc/.test(row.textContent ?? ''))).toHaveLength(0);
  });

  it('chi tiết mở rộng được: lý do từ chối mở sẵn, dòng khác bấm để mở', async () => {
    eventsMock.mockResolvedValue([
      ...EVENTS,
      { id: 'e3', occurrenceId: 'o1', at: '2026-11-10T10:00:00.000Z', type: 'resubmitted', actorName: 'Hùng', summary: 'Hùng gửi lại', detail: { attempt: 2, previousInstanceCode: 'PR-0', note: 'Đã bổ sung' } },
      { id: 'e4', occurrenceId: 'o1', at: '2026-11-10T11:00:00.000Z', type: 'assigned', summary: 'Giao phiếu', detail: { assigneeName: 'Lan' } },
    ]);
    setup(occurrence());
    const list = await screen.findByRole('list', { name: 'Lịch sử thao tác' });
    expect(within(list).getByText('Thiếu biên bản đo')).toBeTruthy();
    expect(within(list).getByText('PR-0')).toBeTruthy();
    expect(within(list).queryByText('Lan')).toBeNull();
    fireEvent.click(within(list).getAllByRole('button', { name: 'Xem chi tiết' })[0]);
    expect(within(list).getByText('Lan')).toBeTruthy();
  });

  it('chưa có nhật ký hoặc tải lỗi: có nút thử lại và vẫn hiện các mốc dựng từ phiếu', async () => {
    eventsMock.mockRejectedValueOnce(new Error('fetch failed')).mockResolvedValue([]);
    setup(occurrence({ kind: 'incident', code: 'INC-1', createdByName: 'Lan' }));
    expect(await screen.findByText('Lan ghi nhận sự cố')).toBeTruthy();
    expect(screen.getByText(/Chưa tải được|Không kết nối được/)).toBeTruthy();
  });
});

describe('ProcedureCell', () => {
  it('chip tiến độ, lý do từ chối xuống dòng đủ chữ; phiếu không quy trình nói rõ', () => {
    const { container, rerender } = render(<ProcedureCell occurrence={occurrence({}, { stepsDone: 1, stepsTotal: 3, currentStepName: 'Quản lý xác nhận', currentAssigneeLabel: 'Lan' })} />);
    expect(container.textContent).toContain('Bước 2/3 · Quản lý xác nhận · chờ Lan');
    expect(container.textContent).toContain('Đầu việc 1/3');
    const long = 'Thiếu biên bản đo cách điện pha C và chưa đính kèm ảnh nhiệt, bổ sung đầy đủ rồi gửi lại';
    rerender(<ProcedureCell occurrence={occurrence({ status: 'in_progress' }, { status: 'rejected', attempt: 2, rejectionReason: long })} />);
    expect(container.textContent).toContain('Bị từ chối');
    expect(container.textContent).toContain('Gửi lại lần 2');
    expect(container.textContent).toContain(`Lý do: ${long}`);
    expect(container.innerHTML).not.toMatch(/truncate|line-clamp|ellipsis/);
    rerender(<ProcedureCell occurrence={{ ...occurrence(), procedure: undefined, procedureInstanceCode: undefined }} />);
    expect(container.textContent).toBe('Không gắn quy trình');
  });
});
