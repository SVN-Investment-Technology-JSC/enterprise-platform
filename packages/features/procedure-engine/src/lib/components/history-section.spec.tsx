/** @jest-environment jsdom */
/**
 * Lịch sử 1Office ở màn "Hồ sơ xử lý": không đi kèm `/workspace`, server cắt trang; chỉ có ở các tab hồ sơ đã đóng;
 * số đếm các tab cộng thêm lịch sử; mở một dòng ra khung chi tiết chỉ đọc (không Huỷ hiệu lực, không thao tác).
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  PROCEDURE_HISTORY_SOURCE_TYPE,
  type ProcedureAttachment,
  type ProcedureHistoryPage,
  type ProcedureHistoryQuery,
  type ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import { WorkspaceBoard } from './workspace-board';

jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({ DatePickerInput: () => null }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  retainProcedureRoom: () => () => undefined,
}));

class MockResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe() {
    this.callback([{ contentRect: { width: 1400 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve = jest.fn();
  disconnect = jest.fn();
}

beforeEach(() => {
  jest.useFakeTimers();
  window.localStorage.clear();
  window.location.hash = '';
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = MockResizeObserver;
});
afterEach(() => {
  jest.useRealTimers();
  delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
});

const READ_ONLY = {
  myRoles: [],
  currentRoleStage: null,
  availableActions: [],
  canManageSubtasks: false,
  isOverride: false,
  canReadFeed: true,
  canComment: false,
  editableAttributeKeys: [],
  returnTargetStepIds: [],
  canDelete: false,
  canRelinkWorkspace: false,
  canSupplement: false,
};

function history(index: number, status: 'completed' | 'cancelled' = 'completed'): ProcedureInstance {
  const id = `h-${index}`;
  return {
    id,
    code: `1O-${1000 + index}`,
    title: `Thanh toán lịch sử ${index}`,
    definitionId: 'def-1o',
    definitionCode: '1O-WF5',
    definitionName: 'QT-TCKT-03 - Quy trình thanh toán',
    definitionVersion: 1,
    status,
    initiatedBy: 'u-1',
    sourceType: PROCEDURE_HISTORY_SOURCE_TYPE,
    sourceSummary: { title: 'Hồ sơ chuyển từ 1Office', items: [{ label: 'Mã trên 1Office', value: `#${1000 + index}` }] },
    startedAt: '2025-05-01T02:00:00.000Z',
    completedAt: '2025-05-02T02:00:00.000Z',
    steps: [
      {
        id: `${id}-s1`,
        definitionStepId: 'def-1o-s1',
        key: 'B1',
        order: 1,
        name: 'Kế toán kiểm tra',
        status: 'completed',
        currentRoleStage: 'R',
        assignments: [{ id: `${id}-a1`, role: 'R', subjectType: 'user', subjectId: 'u-2', subjectLabel: 'Trần Thùy Uyên' }],
        startedAt: '2025-05-01T02:00:00.000Z',
        completedAt: '2025-05-02T02:00:00.000Z',
      },
    ],
    activity: [
      { id: `${id}-a2`, action: 'complete', actorId: 'u-2', actorName: 'Trần Thùy Uyên', summary: 'Hành động: Duyệt', createdAt: '2025-05-02T02:00:00.000Z', stepInstanceId: `${id}-s1` },
      { id: `${id}-a1`, action: 'start', actorId: 'u-1', actorName: 'Lê Quang Tuấn', summary: 'Khởi tạo quy trình trên 1Office.', createdAt: '2025-05-01T02:00:00.000Z' },
    ],
    authorization: READ_ONLY,
  } as unknown as ProcedureInstance;
}

const ENGINE = {
  id: 'e-1',
  code: 'QT-1',
  title: 'Hồ sơ ERP đang chạy',
  definitionId: 'def',
  definitionCode: 'QT',
  definitionName: 'Quy trình ERP',
  definitionVersion: 1,
  status: 'running',
  initiatedBy: 'u-1',
  startedAt: '2026-12-01T01:00:00.000Z',
  currentStepId: 'e-s1',
  steps: [{ id: 'e-s1', definitionStepId: 'd-s1', key: 'B1', order: 1, name: 'Bước 1', status: 'active', currentRoleStage: 'R', assignments: [] }],
  activity: [{ id: 'e-a1', action: 'start', actorId: 'u-1', actorName: 'Hồ Thọ', summary: 'Mở', createdAt: '2026-12-01T01:00:00.000Z' }],
  authorization: { ...READ_ONLY, availableActions: ['comment'] },
} as unknown as ProcedureInstance;

const COUNTS = { running: 0, completed: 40, cancelled: 2, total: 42 };

/** Hồ sơ lịch sử mà lúc chuyển còn đang xử lý bên 1Office: bước đang chờ, chưa có giờ hoàn tất. */
function openHistory(index: number): ProcedureInstance {
  const base = history(index);
  return {
    ...base,
    status: 'running',
    completedAt: undefined,
    currentStepId: base.steps[0]?.id,
    steps: base.steps.map((step) => ({ ...step, status: 'active', completedAt: undefined })),
  } as unknown as ProcedureInstance;
}

function loader() {
  return jest.fn(async (query: ProcedureHistoryQuery): Promise<ProcedureHistoryPage> => {
    const offset = query.offset ?? 0;
    const limit = query.limit ?? 20;
    const all = query.status === 'cancelled'
      ? [history(90, 'cancelled'), history(91, 'cancelled')]
      : Array.from({ length: query.status === 'completed' ? 40 : 42 }, (_, index) => history(index));
    return { items: all.slice(offset, offset + limit), total: all.length, offset, limit, counts: COUNTS };
  });
}

const baseProps = {
  definitions: [],
  canCreateInstances: false,
  onAction: jest.fn(async () => undefined),
  onOpenDefinitions: jest.fn(),
  onStart: jest.fn(async () => undefined),
};

async function settle() {
  await act(async () => {
    jest.advanceTimersByTime(300);
  });
  await act(async () => undefined);
}

const tabs = () => screen.getByRole('tablist', { name: 'Lọc theo trạng thái' });
const historyTable = () => within(screen.getByLabelText('Lịch sử 1Office')).getByRole('table');

describe('Lịch sử 1Office ở "Hồ sơ xử lý"', () => {
  it('số đếm tab Hoàn thành / Đã huỷ / Tất cả cộng thêm lịch sử; tab đang xử lý không tải trang lịch sử', async () => {
    const loadHistory = loader();
    render(<WorkspaceBoard {...baseProps} instances={[ENGINE]} loadHistory={loadHistory} />);
    await settle();
    const labels = [...tabs().querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);
    expect(labels).toContain('Hoàn thành40');
    expect(labels).toContain('Đã huỷ2');
    expect(labels).toContain('Tất cả43');
    // Chỉ một lần hỏi số đếm (1 dòng), không tải trang lịch sử ở tab "Đang xử lý".
    expect(loadHistory).toHaveBeenCalledTimes(1);
    expect(loadHistory).toHaveBeenCalledWith({ limit: 1 });
    expect(screen.queryByLabelText('Lịch sử 1Office')).toBeNull();
  });

  it('tab Hoàn thành: bảng lịch sử do server cắt trang (20 dòng), sang trang hỏi offset kế tiếp', async () => {
    const loadHistory = loader();
    render(<WorkspaceBoard {...baseProps} instances={[ENGINE]} loadHistory={loadHistory} />);
    await settle();
    fireEvent.click(within(tabs()).getByRole('tab', { name: /Hoàn thành/ }));
    await settle();
    expect(loadHistory).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'completed', offset: 0, limit: 20, sort: 'newest' }));
    expect(within(historyTable()).getAllByRole('row')).toHaveLength(21);
    expect(screen.getByLabelText('Lịch sử 1Office').textContent).toContain('40 hồ sơ lịch sử 1Office');
    fireEvent.click(within(screen.getByLabelText('Lịch sử 1Office')).getByRole('button', { name: 'Trang sau' }));
    await settle();
    expect(loadHistory).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'completed', offset: 20 }));
    expect(within(historyTable()).getByText('1O-1020')).toBeTruthy();
  });

  it('phân trang có số trang: bấm số trang, nhảy tới trang, trang đầu / cuối', async () => {
    const loadHistory = loader();
    render(<WorkspaceBoard {...baseProps} instances={[ENGINE]} loadHistory={loadHistory} />);
    await settle();
    fireEvent.click(within(tabs()).getByRole('tab', { name: /Hoàn thành/ }));
    await settle();
    const section = within(screen.getByLabelText('Lịch sử 1Office'));
    expect(section.getByRole('button', { name: 'Trang 1' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(section.getByRole('button', { name: 'Trang 2' }));
    await settle();
    expect(loadHistory).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 20 }));
    fireEvent.click(section.getByRole('button', { name: 'Trang đầu' }));
    await settle();
    expect(loadHistory).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0 }));
    fireEvent.change(section.getByLabelText('Đến trang'), { target: { value: '2' } });
    fireEvent.submit(section.getByLabelText('Đến trang').closest('form') as HTMLFormElement);
    await settle();
    expect(loadHistory).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 20 }));
    // Vượt quá số trang thì dồn về trang cuối, không hỏi offset ngoài tổng.
    fireEvent.change(section.getByLabelText('Đến trang'), { target: { value: '99' } });
    fireEvent.submit(section.getByLabelText('Đến trang').closest('form') as HTMLFormElement);
    await settle();
    expect(loadHistory).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 20 }));
  });

  it('tệp đính kèm chỉ nạp cho hồ sơ đang mở, không nạp cho cả danh sách', async () => {
    const loadAttachments = jest.fn(async (): Promise<ProcedureAttachment[]> => []);
    const second = { ...ENGINE, id: 'e-2', code: 'QT-2', title: 'Hồ sơ ERP thứ hai' } as ProcedureInstance;
    render(
      <WorkspaceBoard
        {...baseProps}
        instances={[ENGINE, second]}
        loadHistory={loader()}
        loadAttachments={loadAttachments}
      />,
    );
    await settle();
    // Danh sách có 2 hồ sơ nhưng chưa mở hồ sơ nào: không request tệp nào.
    expect(loadAttachments).not.toHaveBeenCalled();
    fireEvent.click(within(tabs()).getByRole('tab', { name: /Tất cả/ }));
    await settle();
    expect(loadAttachments).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(/Hồ sơ ERP đang chạy/));
    await settle();
    await waitFor(() => expect(loadAttachments).toHaveBeenCalledTimes(1));
    expect(loadAttachments).toHaveBeenCalledWith('e-1');
  });

  it('mở một hồ sơ lịch sử: khung chi tiết chỉ đọc, không Huỷ hiệu lực, không nút thao tác', async () => {
    const loadHistory = loader();
    render(
      <WorkspaceBoard {...baseProps} instances={[ENGINE]} loadHistory={loadHistory} canReverse onReverse={jest.fn()} onDeleteInstance={jest.fn()} />,
    );
    await settle();
    fireEvent.click(within(tabs()).getByRole('tab', { name: /^Đã huỷ\s*\d+$/ }));
    await settle();
    fireEvent.click(within(historyTable()).getByText('Thanh toán lịch sử 90'));
    await settle();
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Thanh toán lịch sử 90' }));
    expect(within(dialog).queryByRole('button', { name: 'Huỷ hiệu lực' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Xoá đơn' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /^(Hoàn tất|Phê duyệt|Duyệt|Trả về|Từ chối|Huỷ hồ sơ|Hoàn duyệt|Gửi)$/ })).toBeNull();
    expect(dialog.textContent).toContain('Kế toán kiểm tra');
    // Thông tin 1Office (biểu mẫu, mã, đường dẫn Workspace) đi trong sourceSummary; hàng "Nguồn" gọi đúng tên.
    expect(within(dialog).getByLabelText('Thông tin cần duyệt').textContent).toContain('Mã trên 1Office');
    expect(within(dialog).getByText('Lịch sử 1Office')).toBeTruthy();
  });

  it('hồ sơ ERP đã hoàn thành vẫn có Huỷ hiệu lực như cũ', async () => {
    const done = { ...ENGINE, id: 'e-2', title: 'Hồ sơ ERP đã xong', status: 'completed', currentStepId: undefined } as ProcedureInstance;
    render(<WorkspaceBoard {...baseProps} instances={[done]} canReverse onReverse={jest.fn()} initialInstanceId="e-2" />);
    await settle();
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Hồ sơ ERP đã xong' }));
    expect(within(dialog).getByRole('button', { name: 'Huỷ hiệu lực' })).toBeTruthy();
  });

  it('mở hồ sơ lịch sử: nạp tệp của đúng hồ sơ đó; tab "Tệp & tài liệu" đếm và liệt kê, chỉ xem / tải', async () => {
    // Tệp chuyển từ 1Office không gắn bước nào (step_instance_id rỗng), người tải là người có tên trong nhật ký.
    const loadAttachments = jest.fn(async (instanceId: string): Promise<ProcedureAttachment[]> => [
      {
        id: 'att-1',
        instanceId,
        fileName: 'De nghi thanh toan.pdf',
        contentType: 'application/pdf',
        sizeBytes: 2048,
        uploadedBy: 'u-2',
        createdAt: '2025-05-01T03:00:00.000Z',
        origin: 'supplement',
        downloadUrl: 'https://s3.test/att-1',
      },
    ]);
    render(<WorkspaceBoard {...baseProps} instances={[ENGINE]} loadHistory={loader()} loadAttachments={loadAttachments} />);
    await settle();
    expect(loadAttachments).not.toHaveBeenCalled();
    fireEvent.click(within(tabs()).getByRole('tab', { name: /^Đã huỷ\s*\d+$/ }));
    await settle();
    fireEvent.click(within(historyTable()).getByText('Thanh toán lịch sử 90'));
    await settle();
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Thanh toán lịch sử 90' }));
    expect(loadAttachments).toHaveBeenCalledWith('h-90');
    const filesTab = within(within(dialog).getByRole('tablist', { name: 'Nội dung hồ sơ' })).getByRole('tab', {
      name: /Tệp & tài liệu/,
    });
    expect(filesTab.textContent).toBe('Tệp & tài liệu1');
    fireEvent.click(filesTab);
    // Tên tệp đứng một mình: không có thẻ nguồn ("Bổ sung") đi kèm.
    expect(within(dialog).getByText('De nghi thanh toan.pdf').textContent).toBe('De nghi thanh toan.pdf');
    expect(dialog.textContent).toContain('2.0 KB');
    expect(dialog.textContent).toContain('Trần Thùy Uyên');
    expect(within(dialog).getByRole('link', { name: /Tải về/ }).getAttribute('href')).toBe('https://s3.test/att-1');
    // Chỉ đọc: không có nút bổ sung tài liệu.
    expect(within(dialog).queryByRole('button', { name: /Bổ sung tài liệu/ })).toBeNull();
  });

  it('mở thẳng một hồ sơ lịch sử qua đường dẫn: hỏi riêng hồ sơ đó và mở khung chi tiết', async () => {
    const loadInstance = jest.fn(async () => history(7));
    render(<WorkspaceBoard {...baseProps} instances={[ENGINE]} loadHistory={loader()} loadInstance={loadInstance} initialInstanceId="h-7" />);
    await settle();
    expect(loadInstance).toHaveBeenCalledWith('h-7');
    expect(await waitFor(() => screen.getByRole('dialog', { name: 'Thanh toán lịch sử 7' }))).toBeTruthy();
    expect(within(tabs()).getByRole('tab', { selected: true }).textContent).toBe('Hoàn thành40');
  });

  it('hồ sơ lịch sử còn đang xử lý ở 1Office: nhãn "Đang xử lý ở 1Office", không phải "Đã huỷ", không nút thao tác', async () => {
    const loadInstance = jest.fn(async () => openHistory(8));
    render(<WorkspaceBoard {...baseProps} instances={[ENGINE]} loadHistory={loader()} loadInstance={loadInstance} initialInstanceId="h-8" />);
    await settle();
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Thanh toán lịch sử 8' }));
    expect(within(dialog).getAllByText('Đang xử lý ở 1Office').length).toBeGreaterThan(0);
    expect(within(dialog).queryByText('Đã huỷ')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /^(Hoàn tất|Phê duyệt|Duyệt|Trả về|Từ chối|Huỷ hồ sơ|Hoàn duyệt|Gửi)$/ })).toBeNull();
    // Tab "Đang xử lý" là việc tới lượt mình trên ERP: hồ sơ này mở ở "Tất cả".
    expect(within(tabs()).getByRole('tab', { selected: true }).textContent).toBe('Tất cả43');
  });

  it('hồ sơ lịch sử đang xử lý mà 1Office chưa tạo bước nào: vẫn mở được, cùng nhãn', async () => {
    const empty = { ...openHistory(9), currentStepId: undefined, steps: [] } as unknown as ProcedureInstance;
    const loadInstance = jest.fn(async () => empty);
    render(<WorkspaceBoard {...baseProps} instances={[ENGINE]} loadHistory={loader()} loadInstance={loadInstance} initialInstanceId="h-9" />);
    await settle();
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Thanh toán lịch sử 9' }));
    expect(within(dialog).getAllByText('Đang xử lý ở 1Office').length).toBeGreaterThan(0);
  });
});
