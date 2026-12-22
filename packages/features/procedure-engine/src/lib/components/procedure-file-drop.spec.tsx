/** @jest-environment jsdom */
import type { ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AttachmentPanel } from './attachment-panel';
import { WorkspaceBoard } from './workspace-board';

jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({ DatePickerInput: () => null }));
const mockWarning = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => {
  const actual = jest.requireActual('@enterprise-platform/shared-ui');
  return {
    ...actual,
    retainProcedureRoom: () => () => undefined,
    toast: { ...actual.toast, warning: (message: string) => mockWarning(message) },
  };
});
jest.mock('../procedure-api', () => ({
  ...jest.requireActual('../procedure-api'),
  getProcedureAttachmentPreviewTicket: jest.fn(),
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
  jest.clearAllMocks();
  window.localStorage.clear();
  window.location.hash = '';
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = MockResizeObserver;
});
afterEach(() => {
  cleanup();
  delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
});

/** Bộ dữ liệu kéo thả tối giản (jsdom không có DataTransfer). */
function transfer(init: { files?: File[]; types?: string[] } = {}) {
  return {
    types: init.types ?? (init.files?.length ? ['Files'] : []),
    files: init.files ?? [],
    dropEffect: 'none',
  };
}

const pdf = (name: string) => new File(['a'], name, { type: 'application/pdf' });

/** Hồ sơ "Thanh toán" vừa mở, bước 1 pha S (biểu mẫu khởi tạo): người mở là người nhập. */
function paymentCase(overrides: Record<string, unknown> = {}): ProcedureInstance {
  return {
    id: 'inst-1',
    code: 'PR-1',
    title: 'Thanh toán tiền điện tháng 11',
    definitionId: 'def',
    definitionCode: 'PR',
    definitionName: 'Thanh toán',
    definitionVersion: 1,
    status: 'running',
    initiatedBy: 'u-1',
    startedAt: '2026-11-20T01:00:00.000Z',
    currentStepId: 'step-1',
    activity: [],
    flow: { gateways: [], attributes: [{ code: 'so_tien', name: 'Số tiền', type: 'money' }] },
    authorization: {
      myRoles: ['S'],
      currentRoleStage: 'S',
      availableActions: ['comment', 'complete'],
      isOverride: false,
      canManageSubtasks: false,
      editableAttributeKeys: ['process:so_tien'],
    },
    steps: [
      {
        id: 'step-1',
        definitionStepId: 'def-1',
        key: 's1',
        order: 1,
        name: 'Chuẩn bị hồ sơ thanh toán',
        status: 'active',
        currentRoleStage: 'S',
        attributes: [],
        assignments: [{ id: 'as-1', role: 'S', subjectType: 'user', subjectId: 'u-1', subjectLabel: 'Hồ Thọ' }],
      },
    ],
    ...overrides,
  } as unknown as ProcedureInstance;
}

const baseProps = {
  definitions: [],
  canCreateInstances: false,
  actorId: 'u-1',
  onAction: jest.fn(async () => undefined),
  onOpenDefinitions: jest.fn(),
  onStart: jest.fn(async () => undefined),
};

const modal = () => screen.getByRole('dialog', { name: 'Thanh toán tiền điện tháng 11' });
const panel = () => within(modal()).getByRole('region', { name: 'Việc cần làm' });
const pinnedRow = () => modal().querySelector('[data-pinned-actions="true"]') as HTMLElement;
const openCase = () => fireEvent.click(screen.getByRole('link', { name: 'Quy trình: Thanh toán tiền điện tháng 11' }));

describe('Biểu mẫu hồ sơ quy trình: kéo thả tệp vào phần đính kèm', () => {
  it('form thanh toán (pha S): kéo tệp qua thì khung sáng "Thả tệp vào đây"; thả 2 tệp vào hàng chờ, Hoàn tất tải cả 2', async () => {
    const onAction = jest.fn(async () => undefined);
    const onUploadFile = jest.fn(async () => undefined);
    render(<WorkspaceBoard {...baseProps} onAction={onAction} onUploadFile={onUploadFile} instances={[paymentCase()]} />);
    openCase();
    const region = panel();
    const files = [pdf('hoa-don.pdf'), pdf('bang-ke.pdf')];

    fireEvent.dragEnter(within(region).getByText('Số tiền'), { dataTransfer: transfer({ files }) });
    expect(within(region).getByText('Thả tệp vào đây')).toBeTruthy();
    expect(region.getAttribute('data-file-dropping')).toBe('true');
    expect(fireEvent.dragOver(region, { dataTransfer: transfer({ files }) })).toBe(false);
    expect(fireEvent.drop(region, { dataTransfer: transfer({ files }) })).toBe(false);
    expect(within(region).queryByText('Thả tệp vào đây')).toBeNull();
    expect(region.textContent).toContain('hoa-don.pdf');
    expect(region.textContent).toContain('bang-ke.pdf');
    // Nút chọn tệp cũ vẫn nguyên chỗ.
    expect(within(pinnedRow()).getByRole('button', { name: 'Đính kèm tệp' })).toBeTruthy();

    fireEvent.click(within(pinnedRow()).getByRole('button', { name: 'Hoàn tất & Gửi 2 tệp' }));
    fireEvent.click(screen.getByRole('button', { name: 'Đồng ý hoàn tất' }));
    await waitFor(() => expect(onAction).toHaveBeenCalledWith('inst-1', 'complete', undefined, undefined, {}));
    expect(onUploadFile).toHaveBeenCalledTimes(2);
    expect(onUploadFile).toHaveBeenNthCalledWith(1, 'inst-1', files[0]);
    expect(onUploadFile).toHaveBeenNthCalledWith(2, 'inst-1', files[1]);
  });

  it('tệp thả vào hàng chờ cùng tệp chọn bằng nút', () => {
    render(<WorkspaceBoard {...baseProps} instances={[paymentCase()]} />);
    openCase();
    const input = pinnedRow().querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [pdf('chon.pdf')] } });
    fireEvent.drop(panel(), { dataTransfer: transfer({ files: [pdf('keo.pdf')] }) });
    expect(within(pinnedRow()).getByRole('button', { name: 'Hoàn tất & Gửi 2 tệp' })).toBeTruthy();
  });

  it('kéo chữ / liên kết vào biểu mẫu: bỏ qua, không hiện lớp phủ, không thêm tệp', () => {
    render(<WorkspaceBoard {...baseProps} instances={[paymentCase()]} />);
    openCase();
    const text = transfer({ types: ['text/plain', 'text/uri-list'] });
    fireEvent.dragEnter(panel(), { dataTransfer: text });
    expect(within(panel()).queryByText('Thả tệp vào đây')).toBeNull();
    expect(fireEvent.drop(panel(), { dataTransfer: text })).toBe(true);
    expect(within(pinnedRow()).getByRole('button', { name: 'Hoàn tất' })).toBeTruthy();
  });

  it('thả trượt ra ngoài khung xử lý nhưng còn trong cửa sổ hồ sơ: trình duyệt không mở tệp, không thêm tệp', () => {
    render(<WorkspaceBoard {...baseProps} instances={[paymentCase()]} />);
    openCase();
    const close = within(modal()).getByRole('button', { name: 'Đóng hồ sơ' });
    const over = transfer({ files: [pdf('lac.pdf')] });
    expect(fireEvent.dragOver(close, { dataTransfer: over })).toBe(false);
    expect(over.dropEffect).toBe('none');
    expect(fireEvent.drop(close, { dataTransfer: transfer({ files: [pdf('lac.pdf')] }) })).toBe(false);
    expect(modal().textContent).not.toContain('lac.pdf');
  });

  it('hồ sơ đã kết thúc (chỉ xem): khung không nhận thả, không hiện lớp phủ', () => {
    render(
      <WorkspaceBoard
        {...baseProps}
        instances={[paymentCase({ status: 'completed', currentStepId: undefined })]}
        initialInstanceId="inst-1"
        embedded
      />,
    );
    const files = [pdf('hoa-don.pdf')];
    const hint = screen.getByText('Hồ sơ đã hoàn thành, không còn bước cần xử lý.');
    fireEvent.dragEnter(hint, { dataTransfer: transfer({ files }) });
    expect(screen.queryByText('Thả tệp vào đây')).toBeNull();
    // Khung ngoài vẫn chặn trình duyệt mở tệp.
    expect(fireEvent.drop(hint, { dataTransfer: transfer({ files }) })).toBe(false);
    expect(document.body.textContent).not.toContain('hoa-don.pdf');
  });
});

describe('Tab "Tệp & Tài liệu đính kèm": kéo thả để bổ sung tài liệu', () => {
  const instance = (canSupplement: boolean) =>
    ({
      id: 'inst-1',
      steps: [{ id: 'st-1', order: 1, name: 'Thực hiện' }],
      authorization: { canSupplement },
      activity: [],
    }) as unknown as ProcedureInstance;

  it('thả tệp: bổ sung từng tệp đúng định dạng như nút "Bổ sung tài liệu", tệp sai định dạng bị bỏ và báo', () => {
    const onSupplement = jest.fn();
    render(<AttachmentPanel instance={instance(true)} attachments={[]} onSupplement={onSupplement} />);
    const zone = screen.getByRole('heading', { name: /Tài liệu đính kèm/ }).closest('article') as HTMLElement;
    const good = pdf('bien-ban.pdf');
    const bad = new File(['x'], 'cai-dat.exe', { type: 'application/x-msdownload' });
    fireEvent.dragEnter(zone, { dataTransfer: transfer({ files: [good, bad] }) });
    expect(within(zone).getByText('Thả tệp vào đây')).toBeTruthy();
    fireEvent.drop(zone, { dataTransfer: transfer({ files: [good, bad] }) });
    expect(onSupplement).toHaveBeenCalledTimes(1);
    expect(onSupplement).toHaveBeenCalledWith(good);
    expect(mockWarning).toHaveBeenCalledWith('Bỏ qua 1 tệp không đúng định dạng: cai-dat.exe.');
  });

  it('không được bổ sung (hay đang tải): không nhận thả', () => {
    const onSupplement = jest.fn();
    render(<AttachmentPanel instance={instance(false)} attachments={[]} onSupplement={onSupplement} />);
    const zone = screen.getByRole('heading', { name: /Tài liệu đính kèm/ }).closest('article') as HTMLElement;
    fireEvent.dragEnter(zone, { dataTransfer: transfer({ files: [pdf('a.pdf')] }) });
    expect(screen.queryByText('Thả tệp vào đây')).toBeNull();
    fireEvent.drop(zone, { dataTransfer: transfer({ files: [pdf('a.pdf')] }) });
    expect(onSupplement).not.toHaveBeenCalled();
  });
});
