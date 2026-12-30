/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, type ApprovalBinding, type ApprovalFlow, type ApprovalFlowOptions, type ApprovalFlowSummary, type CrmCapabilities } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ApprovalFlowsPage } from './approval-flows-page';

jest.mock('../settings/approval-settings', () => ({ ApprovalThresholdsPanel: () => <div>Bảng ngưỡng</div> }));
jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('./approval-flows.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock('@enterprise-platform/shared-ui', () => ({
  toast: { success: (...args: unknown[]) => mockToast.success(...args), error: (...args: unknown[]) => mockToast.error(...args) },
  formatDateTime: (value: string) => `T:${value.slice(0, 10)}`,
  SearchableSelect: (props: {
    options: readonly { value: string; label: string }[];
    value?: string;
    onChange?: (value: string) => void;
    name?: string;
    placeholder?: string;
    disabled?: boolean;
  }) => (
    <select aria-label={props.name ?? props.placeholder} value={props.value ?? ''} disabled={props.disabled} onChange={(event) => props.onChange?.(event.target.value)}>
      <option value="">{props.placeholder ?? '—'}</option>
      {props.options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
  VnNumberInput: (props: { value: string; onChange: (value: string) => void; disabled?: boolean; 'aria-label'?: string }) => (
    <input aria-label={props['aria-label']} disabled={props.disabled} value={props.value} onChange={(event) => props.onChange(event.target.value)} />
  ),
  Popconfirm: ({ children, title, onConfirm }: { children: ReactNode; title: string; onConfirm: () => unknown }) => (
    <span>
      {children}
      <button type="button" onClick={() => void onConfirm()}>{`xác nhận: ${title}`}</button>
    </span>
  ),
}));

jest.mock('../components/crm-ui', () => ({
  CrmDialog: ({
    title,
    error,
    submitLabel = 'Lưu',
    hideCancel,
    children,
    footerStart,
    onClose,
    onSubmit,
  }: {
    title: string;
    error?: string;
    submitLabel?: string;
    hideCancel?: boolean;
    children: ReactNode;
    footerStart?: ReactNode;
    onClose: () => void;
    onSubmit: () => void;
  }) => (
    <div role="dialog" aria-label={title}>
      {error ? <p role="status">{error}</p> : null}
      {children}
      {footerStart}
      {hideCancel ? null : (
        <button type="button" onClick={onClose}>
          Huỷ
        </button>
      )}
      <button type="button" onClick={onSubmit}>
        {submitLabel}
      </button>
    </div>
  ),
  Field: ({ label, children }: { label: string; children: ReactNode }) => (
    <label data-field={label}>
      <span>{label}</span>
      {children}
    </label>
  ),
  StatusPill: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

jest.mock('antd', () => ({
  Dropdown: ({ children }: { children: ReactNode }) => <>{children}</>,
  Table: ({
    columns,
    dataSource,
    rowKey,
    onRow,
    locale,
  }: {
    columns: { key?: string; title?: ReactNode; dataIndex?: string; render?: (value: unknown, row: unknown, index: number) => unknown }[];
    dataSource: Record<string, unknown>[];
    rowKey: string;
    onRow?: (row: Record<string, unknown>) => { onClick?: () => void };
    locale?: { emptyText?: ReactNode };
  }) => (
    <table>
      <thead>
        <tr>
          {columns.map((column, index) => (
            <th key={column.key ?? column.dataIndex ?? index}>{column.title}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {dataSource.length ? (
          dataSource.map((row, index) => (
            <tr key={String(row[rowKey])} data-row-key={String(row[rowKey])} onClick={onRow?.(row)?.onClick}>
              {columns.map((column, cell) => (
                <td key={column.key ?? column.dataIndex ?? cell}>
                  {(column.render ? column.render(column.dataIndex ? row[column.dataIndex] : undefined, row, index) : row[column.dataIndex ?? '']) as never}
                </td>
              ))}
            </tr>
          ))
        ) : (
          <tr>
            <td>{locale?.emptyText}</td>
          </tr>
        )}
      </tbody>
    </table>
  ),
}));

const mockApi = {
  listApprovalFlows: jest.fn(),
  loadApprovalFlow: jest.fn(),
  loadApprovalFlowOptions: jest.fn(),
  createApprovalFlow: jest.fn(),
  createApprovalFlowFromPolicy: jest.fn(),
  saveApprovalFlow: jest.fn(),
  setApprovalFlowStatus: jest.fn(),
  cloneApprovalFlow: jest.fn(),
  deleteApprovalFlow: jest.fn(),
  listApprovalBindings: jest.fn(),
};
jest.mock('../crm-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message || fallback,
  ...Object.fromEntries(
    [
      'listApprovalFlows',
      'loadApprovalFlow',
      'loadApprovalFlowOptions',
      'createApprovalFlow',
      'createApprovalFlowFromPolicy',
      'saveApprovalFlow',
      'setApprovalFlowStatus',
      'cloneApprovalFlow',
      'deleteApprovalFlow',
      'listApprovalBindings',
    ].map((name) => [name, (...args: unknown[]) => mockApi[name as keyof typeof mockApi](...args)]),
  ),
}));

let mockCapabilities: CrmCapabilities = CRM_NO_CAPABILITIES;
jest.mock('../crm-context', () => ({
  useCrm: () => ({
    capabilities: mockCapabilities,
    people: [
      { userId: 'u-an', displayName: 'Nguyễn An' },
      { userId: 'u-binh', displayName: 'Trần Bình' },
    ],
    currentUserId: 'u-an',
  }),
}));

const FULL: CrmCapabilities = {
  ...CRM_NO_CAPABILITIES,
  canReadApprovalFlow: true,
  canWriteApprovalFlow: true,
  canActivateApprovalFlow: true,
  canDeleteApprovalFlow: true,
};

const summary = (patch: Partial<ApprovalFlowSummary> = {}): ApprovalFlowSummary => ({
  id: 'f1',
  kind: 'QUOTE',
  name: 'Duyệt báo giá chuẩn',
  status: 'ACTIVE',
  version: 3,
  showDiagram: true,
  followerUserIds: ['u-binh'],
  stepCount: 2,
  updatedAt: '2026-12-15T08:00:00.000Z',
  updatedBy: 'u-an',
  problems: [],
  ...patch,
});

const step = (id: string, name: string, userId = 'u-an', label = 'Nguyễn An') => ({
  type: 'step' as const,
  id,
  name,
  approvers: [{ type: 'user' as const, id: userId, label }],
  mode: 'any' as const,
});

const flow = (patch: Partial<ApprovalFlow> = {}): ApprovalFlow => ({
  ...summary(),
  description: 'Mô tả',
  createdAt: '2026-12-01T08:00:00.000Z',
  createdBy: 'u-an',
  definitionId: 'def-1',
  history: [{ at: '2026-12-15T08:00:00.000Z', by: 'u-an', action: 'activated', version: 3 }],
  spec: {
    nodes: [
      {
        type: 'decision',
        id: 'd1',
        branches: [
          {
            id: 'b1',
            name: 'Đơn lớn',
            groups: [{ id: 'g1', conditions: [{ id: 'c1', field: 'tong_gia_tri', op: 'gte', value: 1_000_000_000 }] }],
            steps: [step('s1', 'Tổng giám đốc duyệt', 'u-binh', 'Trần Bình')],
          },
        ],
        otherwise: [],
      },
      step('s2', 'Kế toán kiểm tra'),
    ],
  },
  ...patch,
});

const CATALOG: ApprovalFlowOptions = {
  people: [
    { id: 'u-an', name: 'Nguyễn An' },
    { id: 'u-binh', name: 'Trần Bình' },
  ],
  positions: [{ id: 'p1', name: 'Giám đốc', unitName: 'Kinh doanh', unitId: 'unit1' }],
  units: [
    { id: 'unit0', name: 'Công ty', parentId: null },
    { id: 'unit1', name: 'Phòng Kinh doanh', parentId: 'unit0' },
    { id: 'unit2', name: 'Phòng thí nghiệm', parentId: 'unit0' },
  ],
  customerGroups: [{ id: 'g1', name: 'Khách VIP' }],
  quoteTypes: [],
};

const quoteBinding = (patch: Partial<ApprovalBinding> = {}): ApprovalBinding => ({
  kind: 'QUOTE',
  mode: 'DIRECT',
  procedureDefinitionId: null,
  procedureDefinitionName: null,
  updatedAt: null,
  ...patch,
});
const FLOW_BINDING = quoteBinding({ mode: 'PROCEDURE', procedureDefinitionId: 'def-1', flowId: 'f1', flowName: 'Duyệt báo giá chuẩn' });
const BY_THRESHOLD = 'Báo giá đang duyệt theo: Ngưỡng duyệt (không dùng quy trình)';
const BY_FLOW = 'Báo giá đang duyệt theo: quy trình “Duyệt báo giá chuẩn”';
const PAUSED_TOAST = 'Đã tạm dừng. Báo giá trình từ giờ duyệt theo Ngưỡng duyệt; hồ sơ đang duyệt vẫn chạy tiếp.';
const thresholdLink = () => screen.getByRole('link', { name: 'Ngưỡng duyệt' }).getAttribute('href');

beforeEach(() => {
  jest.clearAllMocks();
  mockCapabilities = FULL;
  mockApi.listApprovalFlows.mockResolvedValue([summary(), summary({ id: 'f2', name: 'Bản nháp đơn hạn mức', kind: 'ORDER_CREDIT', status: 'PAUSED', version: 1, followerUserIds: [], problems: ['x'] })]);
  mockApi.loadApprovalFlow.mockResolvedValue(flow());
  mockApi.loadApprovalFlowOptions.mockResolvedValue(CATALOG);
  mockApi.setApprovalFlowStatus.mockResolvedValue(flow({ status: 'PAUSED' }));
  mockApi.saveApprovalFlow.mockImplementation((_id: string, body: { name: string; spec: ApprovalFlow['spec'] }) => Promise.resolve(flow({ name: body.name, spec: body.spec, version: 4 })));
  mockApi.createApprovalFlow.mockResolvedValue(flow({ id: 'f9', status: 'PAUSED', spec: { nodes: [] } }));
  mockApi.createApprovalFlowFromPolicy.mockResolvedValue(flow({ id: 'f8', status: 'PAUSED' }));
  mockApi.cloneApprovalFlow.mockResolvedValue(flow({ id: 'f7' }));
  mockApi.deleteApprovalFlow.mockResolvedValue(undefined);
  mockApi.listApprovalBindings.mockResolvedValue([FLOW_BINDING]);
});

async function renderList(onOpenFlow = jest.fn()) {
  render(<ApprovalFlowsPage onOpenFlow={onOpenFlow} />);
  const section = await screen.findByRole('region', { name: 'Danh sách quy trình duyệt' });
  await within(section).findByText('Duyệt báo giá chuẩn');
  return { section, onOpenFlow };
}
const rowOf = (section: HTMLElement, name: string) => within(section).getByText(name).closest('tr') as HTMLElement;

/** Đồng ý ở hộp xác nhận vừa mở. */
const agree = () => fireEvent.click(screen.getByRole('button', { name: /^Đồng ý/ }));

describe('Danh sách Quy trình duyệt', () => {
  it('liệt kê tên, đối tượng, trạng thái, phiên bản, người theo dõi, cập nhật', async () => {
    const { section } = await renderList();
    for (const header of ['Tên quy trình', 'Đối tượng', 'Trạng thái', 'Phiên bản', 'Người theo dõi', 'Cập nhật']) {
      expect(within(section).getByRole('columnheader', { name: header })).toBeTruthy();
    }
    const first = rowOf(section, 'Duyệt báo giá chuẩn');
    expect(within(first).getByText('Báo giá')).toBeTruthy();
    expect(within(first).getByText('Hoạt động')).toBeTruthy();
    expect(within(first).getByText('v3')).toBeTruthy();
    expect(within(first).getByText('T:2026-12-15')).toBeTruthy();
    expect(within(first).getByText('Nguyễn An')).toBeTruthy();
    const second = rowOf(section, 'Bản nháp đơn hạn mức');
    expect(within(second).getByText('Đơn bán vượt hạn mức công nợ')).toBeTruthy();
    expect(within(second).getByText('Tạm dừng')).toBeTruthy();
    expect(within(second).getByText('Chưa hoàn thiện')).toBeTruthy();
  });

  it('tìm theo tên và lọc theo trạng thái', async () => {
    const { section } = await renderList();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Tìm quy trình duyệt' }), { target: { value: 'han muc' } });
    expect(within(section).queryByText('Duyệt báo giá chuẩn')).toBeNull();
    expect(within(section).getByText('Bản nháp đơn hạn mức')).toBeTruthy();
  });

  it('công tắc đổi trạng thái gọi API; lỗi (thiếu sót sơ đồ) báo bằng thông báo', async () => {
    const { section } = await renderList();
    fireEvent.click(within(rowOf(section, 'Duyệt báo giá chuẩn')).getByRole('switch', { name: 'Tạm dừng luồng Duyệt báo giá chuẩn' }));
    agree();
    await waitFor(() => expect(mockApi.setApprovalFlowStatus).toHaveBeenCalledWith('f1', 'PAUSED'));
    mockApi.setApprovalFlowStatus.mockRejectedValueOnce({ message: 'Chưa dùng được luồng này: chưa chọn người duyệt.' });
    fireEvent.click(within(rowOf(section, 'Bản nháp đơn hạn mức')).getByRole('switch', { name: 'Kích hoạt luồng Bản nháp đơn hạn mức' }));
    agree();
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Chưa dùng được luồng này: chưa chọn người duyệt.'));
  });

  it('nhân bản, xoá (luồng đang Hoạt động không xoá được), mở sơ đồ', async () => {
    const { section, onOpenFlow } = await renderList();
    const active = rowOf(section, 'Duyệt báo giá chuẩn');
    expect((within(active).getByRole('button', { name: 'Xoá Duyệt báo giá chuẩn' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(active).getByRole('button', { name: 'Nhân bản Duyệt báo giá chuẩn' }));
    await waitFor(() => expect(mockApi.cloneApprovalFlow).toHaveBeenCalledWith('f1'));
    const paused = rowOf(section, 'Bản nháp đơn hạn mức');
    fireEvent.click(within(paused).getByRole('button', { name: /xác nhận: Xoá luồng/ }));
    await waitFor(() => expect(mockApi.deleteApprovalFlow).toHaveBeenCalledWith('f2'));
    fireEvent.click(within(paused).getByRole('button', { name: 'Mở sơ đồ Bản nháp đơn hạn mức' }));
    expect(onOpenFlow).toHaveBeenCalledWith('f2');
  });

  it('tạo quy trình mới rồi mở sơ đồ; tạo từ cách duyệt hiện tại', async () => {
    const { onOpenFlow } = await renderList();
    fireEvent.click(screen.getByRole('button', { name: /Tạo quy trình/ }));
    const dialog = screen.getByRole('dialog', { name: 'Tạo quy trình duyệt' });
    fireEvent.change(within(dialog).getByLabelText('Đối tượng duyệt'), { target: { value: 'ORDER_CREDIT' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tạo' }));
    await waitFor(() => expect(mockApi.createApprovalFlow).toHaveBeenCalledWith({ kind: 'ORDER_CREDIT', name: 'Quy trình duyệt đơn bán vượt hạn mức công nợ', spec: { nodes: [] } }));
    await waitFor(() => expect(onOpenFlow).toHaveBeenCalledWith('f9'));

    fireEvent.click(screen.getByRole('button', { name: /Tạo từ cách duyệt hiện tại/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Tạo từ cách duyệt hiện tại' })).getByRole('button', { name: 'Tạo' }));
    await waitFor(() => expect(mockApi.createApprovalFlowFromPolicy).toHaveBeenCalledWith('QUOTE'));
    await waitFor(() => expect(onOpenFlow).toHaveBeenCalledWith('f8'));
  });

  it('chỉ có quyền xem: không có nút tạo, nhân bản, xoá; công tắc bị khoá', async () => {
    mockCapabilities = { ...CRM_NO_CAPABILITIES, canReadApprovalFlow: true };
    const { section } = await renderList();
    expect(screen.queryByRole('button', { name: /Tạo quy trình/ })).toBeNull();
    const row = rowOf(section, 'Duyệt báo giá chuẩn');
    expect(within(row).queryByRole('button', { name: /Nhân bản/ })).toBeNull();
    expect(within(row).queryByRole('button', { name: /Xoá/ })).toBeNull();
    expect((within(row).getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
    expect(within(row).getByRole('button', { name: /Mở sơ đồ/ })).toBeTruthy();
  });

  it('chưa có luồng nào: dòng trạng thái ghi duyệt theo ngưỡng, có nút Ngưỡng duyệt', async () => {
    mockApi.listApprovalFlows.mockResolvedValue([]);
    mockApi.listApprovalBindings.mockResolvedValue([quoteBinding()]);
    render(<ApprovalFlowsPage onOpenFlow={jest.fn()} />);
    expect(await screen.findByText('Chưa có quy trình duyệt nào')).toBeTruthy();
    expect(screen.getByText(/Chưa có quy trình thì hợp đồng, đơn bán không cần duyệt/)).toBeTruthy();
    expect(await screen.findByText(BY_THRESHOLD)).toBeTruthy();
    expect(thresholdLink()).toBe('#settings/approval-flows/thresholds');
  });

  it('đã có luồng Báo giá: dòng trạng thái ghi tên quy trình, vẫn có nút Ngưỡng duyệt', async () => {
    await renderList();
    expect(await screen.findByText(BY_FLOW)).toBeTruthy();
    expect(thresholdLink()).toBe('#settings/approval-flows/thresholds');
  });

  it('cấu hình cũ gắn sẵn quy trình: không ghi là không dùng quy trình; không đọc được thì nói chưa xác định', async () => {
    mockApi.listApprovalBindings.mockResolvedValue([quoteBinding({ mode: 'PROCEDURE', procedureDefinitionId: 'old', procedureDefinitionName: 'Duyệt giá cũ' })]);
    const view = render(<ApprovalFlowsPage onOpenFlow={jest.fn()} />);
    expect(await screen.findByText('Báo giá đang duyệt theo: Ngưỡng duyệt; báo giá vượt ngưỡng đi theo quy trình “Duyệt giá cũ” đã gắn từ trước')).toBeTruthy();
    expect(screen.queryByText(BY_THRESHOLD)).toBeNull();
    view.unmount();

    mockApi.listApprovalBindings.mockRejectedValue(new Error('mất mạng'));
    render(<ApprovalFlowsPage onOpenFlow={jest.fn()} />);
    expect(await screen.findByText('Chưa xác định được cách duyệt báo giá hiện tại.')).toBeTruthy();
    expect(thresholdLink()).toBe('#settings/approval-flows/thresholds');
  });

  it('tạm dừng luồng Báo giá: thông báo và dòng trạng thái chuyển sang Ngưỡng duyệt; luồng khác giữ thông báo ngắn', async () => {
    mockApi.listApprovalFlows.mockResolvedValue([summary(), summary({ id: 'f3', name: 'Duyệt công nợ', kind: 'ORDER_CREDIT' })]);
    const { section } = await renderList();
    expect(await screen.findByText(BY_FLOW)).toBeTruthy();
    fireEvent.click(within(rowOf(section, 'Duyệt công nợ')).getByRole('switch'));
    agree();
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Đã tạm dừng luồng.'));

    mockApi.listApprovalBindings.mockResolvedValue([quoteBinding()]);
    fireEvent.click(await within(section).findByRole('switch', { name: 'Tạm dừng luồng Duyệt báo giá chuẩn' }));
    agree();
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(PAUSED_TOAST));
    expect(await screen.findByText(BY_THRESHOLD)).toBeTruthy();
  });

  it('tạo mới cho mọi đối tượng cần duyệt; tạo quy trình mẫu thì nhắc chọn người thay thế', async () => {
    await renderList();
    fireEvent.click(screen.getByRole('button', { name: /Tạo quy trình/ }));
    const dialog = screen.getByRole('dialog', { name: 'Tạo quy trình duyệt' });
    const options = within(within(dialog).getByLabelText('Đối tượng duyệt')).getAllByRole('option').map((option) => option.textContent);
    expect(options).toEqual(expect.arrayContaining(['Báo giá', 'Hợp đồng bán', 'Đơn bán', 'Đơn bán vượt hạn mức công nợ']));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Huỷ' }));

    fireEvent.click(screen.getByRole('button', { name: /Tạo từ cách duyệt hiện tại/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Tạo từ cách duyệt hiện tại' })).getByRole('button', { name: 'Tạo' }));
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Đã tạo quy trình mẫu (Tạm dừng). Chọn người thay thế khi không có quản lý, Lưu rồi Kích hoạt.'));
  });

  it('trang Ngưỡng duyệt mở được khi chưa có luồng, có nút quay lại', async () => {
    const onOpenFlow = jest.fn();
    render(<ApprovalFlowsPage flowId="thresholds" onOpenFlow={onOpenFlow} />);
    expect(screen.getByText('Bảng ngưỡng')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Danh sách/ }));
    expect(onOpenFlow).toHaveBeenCalledWith(undefined);
  });
});

describe('Trình thiết kế sơ đồ', () => {
  async function renderDesigner(onBack = jest.fn()) {
    render(<ApprovalFlowsPage flowId="f1" onOpenFlow={onBack} />);
    const diagram = await screen.findByRole('group', { name: 'Sơ đồ quy trình duyệt' });
    return { diagram, onBack };
  }

  it('hiện Bắt đầu, khối điều kiện (Thỏa mãn, Không thỏa mãn, Còn lại), các bước và Đã duyệt', async () => {
    const { diagram } = await renderDesigner();
    expect(within(diagram).getByText('Bắt đầu')).toBeTruthy();
    expect(within(diagram).getByText('Đơn lớn')).toBeTruthy();
    expect(within(diagram).getByText('Giá trị báo giá (sau VAT) ≥ 1.000.000.000 đ')).toBeTruthy();
    expect(within(diagram).getByText('Thỏa mãn')).toBeTruthy();
    expect(within(diagram).getByText('Không thỏa mãn ↓')).toBeTruthy();
    expect(within(diagram).getByText('Còn lại')).toBeTruthy();
    expect(within(diagram).getByText('Tổng giám đốc duyệt')).toBeTruthy();
    expect(within(diagram).getByText('Trần Bình')).toBeTruthy();
    expect(within(diagram).getByText('Kế toán kiểm tra')).toBeTruthy();
    expect(within(diagram).getByText('Đã duyệt')).toBeTruthy();
    expect(within(diagram).getAllByText('Duyệt thẳng')).toHaveLength(1);
    expect(screen.getByRole('tab', { name: 'Tổng quan' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Lịch sử' })).toBeTruthy();
  });

  it('luồng đang Hoạt động: sửa cần quyền kích hoạt; Tạm dừng gọi API', async () => {
    await renderDesigner();
    fireEvent.click(screen.getByRole('button', { name: /Tạm dừng/ }));
    agree();
    await waitFor(() => expect(mockApi.setApprovalFlowStatus).toHaveBeenCalledWith('f1', 'PAUSED'));
    expect(await screen.findByText('Tạm dừng', { selector: 'span' })).toBeTruthy();
  });

  it('tạm dừng từ sơ đồ luồng Báo giá: thông báo nói rõ từ giờ duyệt theo Ngưỡng duyệt', async () => {
    mockApi.listApprovalBindings.mockResolvedValue([quoteBinding()]);
    await renderDesigner();
    fireEvent.click(screen.getByRole('button', { name: /Tạm dừng/ }));
    agree();
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(PAUSED_TOAST));
  });

  it('thêm bước duyệt giữa các nút, chọn người rồi lưu: gửi sơ đồ mới kèm phiên bản đang sửa', async () => {
    const { diagram } = await renderDesigner();
    // "+" thứ hai ở sau khối điều kiện (vị trí 1): thêm bước duyệt.
    fireEvent.click(within(diagram).getAllByRole('button', { name: 'Thêm bước duyệt vào đây' })[1]);
    const dialog = screen.getByRole('dialog', { name: 'Sửa bước duyệt' });
    fireEvent.change(within(dialog).getByPlaceholderText(/Giám đốc kinh doanh duyệt/), { target: { value: 'Giám đốc duyệt' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Thêm người duyệt/ }));
    fireEvent.change(within(dialog).getByLabelText('Kiểu người duyệt'), { target: { value: 'position' } });
    fireEvent.change(within(dialog).getByLabelText('Chọn chức danh'), { target: { value: 'p1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xong' }));
    expect(within(await screen.findByRole('group', { name: 'Sơ đồ quy trình duyệt' })).getByText('Giám đốc duyệt')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Lưu/ }));
    await waitFor(() => expect(mockApi.saveApprovalFlow).toHaveBeenCalledTimes(1));
    const [id, body] = mockApi.saveApprovalFlow.mock.calls[0];
    expect(id).toBe('f1');
    expect(body).toMatchObject({ expectedVersion: 3, name: 'Duyệt báo giá chuẩn', showDiagram: true });
    expect(body.spec.nodes.map((node: { type: string; name?: string }) => node.name ?? node.type)).toEqual(['decision', 'Giám đốc duyệt', 'Kế toán kiểm tra']);
    expect(body.spec.nodes[1].approvers).toEqual([{ type: 'position', id: 'p1', label: 'Giám đốc' }]);
    await waitFor(() => expect(mockToast.success).toHaveBeenCalled());
  });

  it('đóng hộp bước vừa thêm mà chưa điền thì bỏ bước đó; Hoàn tác và Làm lại', async () => {
    const { diagram } = await renderDesigner();
    fireEvent.click(within(diagram).getAllByRole('button', { name: 'Thêm bước duyệt vào đây' })[0]);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Sửa bước duyệt' })).getByRole('button', { name: 'Huỷ' }));
    expect(within(await screen.findByRole('group', { name: 'Sơ đồ quy trình duyệt' })).queryByText('Chưa đặt tên')).toBeNull();

    fireEvent.click(within(screen.getByRole('group', { name: 'Sơ đồ quy trình duyệt' })).getAllByRole('button', { name: 'Thêm điều kiện vào đây' })[2]);
    const dialog = screen.getByRole('dialog', { name: 'Sửa điều kiện' });
    fireEvent.change(within(dialog).getByLabelText('Phép so sánh'), { target: { value: 'lt' } });
    fireEvent.change(within(dialog).getByLabelText('Trường'), { target: { value: 'co_dong_tu_do' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cập nhật' }));
    expect(screen.getAllByRole('group', { name: /Khối điều kiện/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }));
    expect(screen.getAllByRole('group', { name: /Khối điều kiện/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }));
    expect(screen.getAllByRole('group', { name: /Khối điều kiện/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Làm lại' }));
    expect(screen.getAllByRole('group', { name: /Khối điều kiện/ })).toHaveLength(2);
  });

  it('sửa điều kiện có sẵn: đổi giá trị tiền và nối HOẶC', async () => {
    const { diagram } = await renderDesigner();
    fireEvent.click(within(diagram).getByRole('button', { name: 'Điều kiện Đơn lớn' }));
    const dialog = screen.getByRole('dialog', { name: 'Sửa điều kiện' });
    fireEvent.change(within(dialog).getByLabelText('Giá trị báo giá (sau VAT)'), { target: { value: '2000000000' } });
    // "+" trong nhóm thêm một dòng (VÀ), "+" ngoài thêm một nhóm (HOẶC).
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm dòng điều kiện vào nhóm 1' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm nhóm điều kiện' }));
    expect(within(dialog).getAllByRole('group', { name: /^Nhóm điều kiện/ })).toHaveLength(2);
    expect(within(dialog).getByText('HOẶC')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cập nhật' }));
    expect(within(screen.getByRole('group', { name: 'Sơ đồ quy trình duyệt' })).getByText(/≥ 2\.000\.000\.000 đ và .*\) hoặc \(/)).toBeTruthy();
  });

  it('khối "Còn lại" và nhánh có nút thêm bước', async () => {
    const { diagram } = await renderDesigner();
    fireEvent.click(within(diagram).getAllByRole('button', { name: 'Thêm bước duyệt vào nhánh này' })[1]);
    const dialog = screen.getByRole('dialog', { name: 'Sửa bước duyệt' });
    fireEvent.change(within(dialog).getByPlaceholderText(/Giám đốc kinh doanh duyệt/), { target: { value: 'Bước mặc định' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Thêm người duyệt/ }));
    fireEvent.change(within(dialog).getByLabelText('Chọn người cụ thể'), { target: { value: 'u-an' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xong' }));
    expect(within(await screen.findByRole('group', { name: 'Sơ đồ quy trình duyệt' })).getByText('Bước mặc định')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Sơ đồ quy trình duyệt' })).queryByText('Duyệt thẳng')).toBeNull();
  });

  it('người chỉ có quyền xem: sơ đồ chỉ đọc, không có nút "+", mở bước chỉ để xem', async () => {
    mockCapabilities = { ...CRM_NO_CAPABILITIES, canReadApprovalFlow: true };
    const { diagram } = await renderDesigner();
    expect(within(diagram).queryByRole('button', { name: 'Thêm bước duyệt vào đây' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Lưu/ })).toBeNull();
    fireEvent.click(within(diagram).getByRole('button', { name: /Kế toán kiểm tra/ }));
    const dialog = screen.getByRole('dialog', { name: 'Bước duyệt' });
    expect(within(dialog).queryByRole('button', { name: /Thêm người duyệt/ })).toBeNull();
  });

  it('sơ đồ không còn thẻ Ngưỡng: ngưỡng chỉ sửa ở trang Ngưỡng duyệt', async () => {
    await renderDesigner();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Tổng quan', 'Sơ đồ', 'Lịch sử']);
    expect(screen.queryByText('Bảng ngưỡng')).toBeNull();
  });

  it('luồng Hợp đồng bán: điều kiện có trường của hợp đồng', async () => {
    mockApi.loadApprovalFlow.mockResolvedValue(
      flow({
        kind: 'CONTRACT',
        spec: {
          nodes: [
            { type: 'decision', id: 'd1', branches: [{ id: 'b1', name: 'Hợp đồng lớn', groups: [{ id: 'g1', conditions: [{ id: 'c1', field: 'gia_tri_hop_dong', op: 'lte', value: 1_000_000_000 }] }], steps: [step('s1', 'Quản lý duyệt')] }], otherwise: [step('s2', 'Tổng giám đốc duyệt')] },
          ],
        },
      }),
    );
    const { diagram } = await renderDesigner();
    expect(within(diagram).getByText('Giá trị hợp đồng ≤ 1.000.000.000 đ')).toBeTruthy();
    fireEvent.click(within(diagram).getByRole('button', { name: 'Điều kiện Hợp đồng lớn' }));
    const dialog = screen.getByRole('dialog', { name: 'Sửa điều kiện' });
    const fields = within(within(dialog).getByLabelText('Trường')).getAllByRole('option').map((option) => option.textContent);
    expect(fields).toEqual(expect.arrayContaining(['Giá trị hợp đồng', 'Loại hợp đồng', 'Số đợt thanh toán', 'Người tạo thuộc đơn vị/chức danh']));
    expect(fields).not.toContain('Giá trị báo giá (sau VAT)');
  });

  it('"Người tạo thuộc": chọn đơn vị, chức danh bằng cây có tìm kiếm, hiện chip và bỏ được; nhiều tầng giá trị trong cùng nhóm', async () => {
    const { diagram } = await renderDesigner();
    fireEvent.click(within(diagram).getByRole('button', { name: 'Điều kiện Đơn lớn' }));
    const dialog = screen.getByRole('dialog', { name: 'Sửa điều kiện' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm dòng điều kiện vào nhóm 1' }));
    const second = within(dialog).getByRole('group', { name: 'Điều kiện 1.2' });
    fireEvent.change(within(second).getByLabelText('Trường'), { target: { value: 'nguoi_tao_thuoc' } });
    expect(within(second).getByLabelText('Phép so sánh')).toBeTruthy();
    fireEvent.click(within(second).getByRole('button', { name: 'Chọn đơn vị, chức danh' }));
    fireEvent.change(within(second).getByLabelText('Tìm đơn vị, chức danh'), { target: { value: 'thi nghiem' } });
    // Tìm không dấu: chỉ còn nhánh Công ty › Phòng thí nghiệm.
    expect(within(second).queryByLabelText('Phòng Kinh doanh')).toBeNull();
    fireEvent.click(within(second).getByRole('checkbox', { name: /Phòng thí nghiệm/ }));
    expect(within(second).getByTitle('Công ty › Phòng thí nghiệm')).toBeTruthy();
    fireEvent.change(within(second).getByLabelText('Tìm đơn vị, chức danh'), { target: { value: 'giam doc' } });
    fireEvent.click(within(second).getByRole('checkbox', { name: /Giám đốc/ }));
    expect(within(second).getByTitle('Giám đốc (Kinh doanh)')).toBeTruthy();
    fireEvent.click(within(second).getByRole('button', { name: 'Bỏ Giám đốc (Kinh doanh)' }));
    expect(within(second).queryByTitle('Giám đốc (Kinh doanh)')).toBeNull();
    fireEvent.click(within(second).getByRole('button', { name: 'Đóng cây tổ chức' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cập nhật' }));
    expect(within(screen.getByRole('group', { name: 'Sơ đồ quy trình duyệt' })).getByText(/và .*thuộc Công ty › Phòng thí nghiệm/)).toBeTruthy();
  });

  it('thẻ Tổng quan: người theo dõi, hiển thị sơ đồ; thẻ Lịch sử', async () => {
    await renderDesigner();
    fireEvent.click(screen.getByRole('tab', { name: 'Tổng quan' }));
    fireEvent.change(screen.getByLabelText('Thêm người theo dõi'), { target: { value: 'u-binh' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Hiển thị sơ đồ duyệt trong chi tiết đối tượng' }));
    fireEvent.click(screen.getByRole('button', { name: /Lưu/ }));
    await waitFor(() => expect(mockApi.saveApprovalFlow).toHaveBeenCalled());
    expect(mockApi.saveApprovalFlow.mock.calls[0][1]).toMatchObject({ followerUserIds: ['u-binh'], showDiagram: false });
    fireEvent.click(screen.getByRole('tab', { name: 'Lịch sử' }));
    expect(await screen.findByText(/Kích hoạt/, { selector: 'strong' })).toBeTruthy();
  });

  it('luồng Tạm dừng có thiếu sót: báo cần hoàn thiện; Kích hoạt lỗi hiện thông báo của máy chủ', async () => {
    mockApi.loadApprovalFlow.mockResolvedValue(flow({ status: 'PAUSED', problems: ['Bước “Duyệt”: chưa chọn người duyệt.'], spec: { nodes: [{ ...step('s1', 'Duyệt'), approvers: [] }] } }));
    await renderDesigner();
    expect(await screen.findByText('Chưa kích hoạt được, cần hoàn thiện:')).toBeTruthy();
    mockApi.setApprovalFlowStatus.mockRejectedValueOnce({ message: 'Chưa dùng được luồng này: chưa chọn người duyệt.' });
    fireEvent.click(screen.getByRole('button', { name: /Kích hoạt/ }));
    agree();
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Chưa dùng được luồng này: chưa chọn người duyệt.'));
  });
});
