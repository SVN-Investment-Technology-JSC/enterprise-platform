/**
 * @jest-environment jsdom
 */
import { DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS, type BusinessPlanDetail, type QuoteBusinessPlanGate } from '@enterprise-platform/contracts-crm';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { fixtureDetail, fixtureVersion } from '../quote-layout/quote-layout.fixtures';
import { BusinessPlanPanel } from './business-plan-panel';
import { clearBusinessPlanProcessCache } from './business-plan-process';
import { ApprovalCheckCallout, QuoteApprovalPanels } from './quote-approval';
import { PLAN_IN_PROCEDURE_MESSAGE, isPlanConflict, isPlanInProcedure, planConflictMessage } from './business-plan.model';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('../pricing/pricing.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

// Bảng antd đo kích thước bằng API jsdom không có; thay bằng bảng HTML giữ đúng `columns`.
jest.mock('antd', () => ({
  Table: ({
    columns,
    dataSource,
    rowKey,
    locale,
  }: {
    columns: { key?: string; dataIndex?: string; render?: (value: unknown, row: unknown, index: number) => unknown }[];
    dataSource: Record<string, unknown>[];
    rowKey: string;
    locale?: { emptyText?: unknown };
  }) => (
    <table>
      <tbody>
        {dataSource.length ? (
          dataSource.map((row, index) => (
            <tr key={String(row[rowKey])}>
              {columns.map((column, cell) => (
                <td key={column.key ?? column.dataIndex ?? cell}>
                  {(column.render ? column.render(column.dataIndex ? row[column.dataIndex] : undefined, row, index) : row[column.dataIndex ?? '']) as never}
                </td>
              ))}
            </tr>
          ))
        ) : (
          <tr>
            <td>{locale?.emptyText as never}</td>
          </tr>
        )}
      </tbody>
    </table>
  ),
}));

const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock('@enterprise-platform/shared-ui', () => ({
  SearchableSelect: () => <div />,
  VnNumberInput: (props: { value: string; 'aria-label'?: string }) => <input aria-label={props['aria-label']} value={props.value} readOnly />,
  // Hộp xác nhận: bấm nút con là xác nhận luôn.
  Popconfirm: ({ children, onConfirm }: { children: ReactNode; onConfirm: () => void }) => <span onClickCapture={onConfirm}>{children}</span>,
  formatDateTime: (value: string) => value,
  toast: { success: (...args: unknown[]) => mockToast.success(...args), error: (...args: unknown[]) => mockToast.error(...args) },
}));

const mockApi = {
  businessPlanAction: jest.fn(),
  getBusinessPlan: jest.fn(),
  saveBusinessPlan: jest.fn(),
  reopenBusinessPlan: jest.fn(),
  loadBusinessPlanProcess: jest.fn(),
  loadBusinessPlanApprovalWaiting: jest.fn(),
  loadBusinessPlanApprovalProgress: jest.fn(),
};
jest.mock('../crm-api', () => ({
  businessPlanAction: (...args: unknown[]) => mockApi.businessPlanAction(...args),
  getBusinessPlan: (...args: unknown[]) => mockApi.getBusinessPlan(...args),
  saveBusinessPlan: (...args: unknown[]) => mockApi.saveBusinessPlan(...args),
  reopenBusinessPlan: (...args: unknown[]) => mockApi.reopenBusinessPlan(...args),
  loadBusinessPlanProcess: (...args: unknown[]) => mockApi.loadBusinessPlanProcess(...args),
  loadBusinessPlanApprovalWaiting: (...args: unknown[]) => mockApi.loadBusinessPlanApprovalWaiting(...args),
  loadBusinessPlanApprovalProgress: (...args: unknown[]) => mockApi.loadBusinessPlanApprovalProgress(...args),
}));

let mockWriter = false;
jest.mock('../crm-context', () => ({
  ...jest.requireActual('../crm-context'),
  useCrm: () => ({
    capabilities: { ...jest.requireActual('@enterprise-platform/contracts-crm').CRM_NO_CAPABILITIES, canRead: true, canApproveQuote: true, canViewQuoteCost: true, canWriteQuote: mockWriter },
    people: [],
    currentUserId: 'tn',
  }),
}));

function pendingPlan(): BusinessPlanDetail {
  return {
    id: 'bp1',
    quoteId: 'q1',
    quoteVersionId: 'v1',
    quoteVersionNo: 1,
    status: 'PENDING',
    version: 4,
    note: null,
    costVisible: true,
    figures: { grossAmount: 100, revenue: 100, goodsCost: 60, discountAmount: 0, extraCostTotal: 10, totalCost: 70, profit: 30, marginPercent: 30, discountPercent: 0 },
    visibleFigures: { grossAmount: 100, revenue: 100, discountAmount: 0, discountPercent: 0 },
    lines: [],
    currentRoundNo: 1,
    submittedAt: '2026-11-09T01:00:00.000Z',
    submittedBy: 'nv1',
    decidedAt: null,
    decidedBy: null,
    decisionReason: null,
    rounds: [],
    editable: false,
    deviation: null,
    createdAt: '2026-11-09T01:00:00.000Z',
    updatedAt: '2026-11-09T01:00:00.000Z',
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockWriter = false;
  clearBusinessPlanProcessCache();
  mockApi.loadBusinessPlanProcess.mockResolvedValue(DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS);
  mockApi.loadBusinessPlanApprovalWaiting.mockResolvedValue(null);
  mockApi.loadBusinessPlanApprovalProgress.mockResolvedValue(null);
  window.location.hash = '#quotes/q1';
});

function renderPanels(detail: Parameters<typeof QuoteApprovalPanels>[0]['detail'], onReload = jest.fn()) {
  return render(<QuoteApprovalPanels detail={detail} canDecideQuote={false} onDecideQuote={jest.fn()} onReload={onReload} />);
}

describe('Duyệt PAKD ở khối duyệt đầu trang (P3C7-06, D3-30)', () => {
  it('chờ người xem duyệt trên Quy trình: nút Duyệt trên Quy trình thay cho Duyệt, Từ chối trực tiếp', () => {
    const detail = fixtureDetail(fixtureVersion(), {
      businessPlan: pendingPlan(),
      awaitingMyApproval: { subject: 'BUSINESS_PLAN', mode: 'PROCEDURE', procedureInstanceId: 'inst-9', procedureInstanceCode: 'HS-0009' },
    });
    renderPanels(detail);
    const link = screen.getByRole('link', { name: 'Duyệt trên Quy trình' });
    expect(link.getAttribute('href')).toBe(`/modules/procedure?returnTo=${encodeURIComponent('/modules/crm#quotes/q1')}#workspace/inst-9`);
    expect(screen.getByText(/HS-0009/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Duyệt phương án/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Từ chối phương án/ })).toBeNull();
  });

  it('duyệt trực tiếp: Duyệt, Từ chối cạnh nhau kèm số liệu; đích là báo giá thì không đổi gì ở khối PAKD', () => {
    const detail = fixtureDetail(fixtureVersion(), {
      businessPlan: pendingPlan(),
      awaitingMyApproval: { subject: 'QUOTE', mode: 'PROCEDURE', procedureInstanceId: 'inst-1', procedureInstanceCode: null },
    });
    renderPanels(detail);
    const panel = screen.getByRole('region', { name: /Phương án kinh doanh phiên bản 1/ });
    expect(within(panel).getByRole('button', { name: /Duyệt phương án/ })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: /Từ chối phương án/ })).toBeTruthy();
    expect(panel.textContent).toContain('Lợi nhuận');
    expect(screen.queryByRole('link', { name: 'Duyệt trên Quy trình' })).toBeNull();
  });

  it('người trình không tự duyệt: chỉ thấy đang chờ duyệt, không có nút', () => {
    renderPanels(fixtureDetail(fixtureVersion(), { businessPlan: { ...pendingPlan(), submittedBy: 'tn' } }));
    expect(screen.getByText(/đang chờ duyệt/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Duyệt phương án/ })).toBeNull();
  });

  it('từ chối bắt buộc lý do; ý kiến gửi kèm version của PAKD', async () => {
    mockApi.businessPlanAction.mockResolvedValue({ ...pendingPlan(), status: 'REJECTED' });
    const reload = jest.fn();
    renderPanels(fixtureDetail(fixtureVersion(), { businessPlan: pendingPlan() }), reload);
    fireEvent.click(screen.getByRole('button', { name: /Từ chối phương án/ }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(mockApi.businessPlanAction).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Ý kiến duyệt' }), { target: { value: 'Chi phí vận chuyển quá cao' } });
    fireEvent.click(screen.getByRole('button', { name: /Từ chối phương án/ }));
    expect(mockApi.businessPlanAction).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý từ chối phương án' }));
    await waitFor(() => expect(mockApi.businessPlanAction).toHaveBeenCalledWith('q1', 1, 'reject', { version: 4, reason: 'Chi phí vận chuyển quá cao' }));
    expect(mockToast.success).toHaveBeenCalledWith('Đã từ chối phương án kinh doanh.');
    expect(reload).toHaveBeenCalled();
  });

  it('server trả 409 PLAN_IN_PROCEDURE khi Duyệt phương án: báo câu của server, tải lại báo giá', async () => {
    const message = 'Phương án đang được duyệt qua Quy trình; vui lòng thao tác trên hồ sơ Quy trình.';
    mockApi.businessPlanAction.mockRejectedValue({ statusCode: 409, code: 'PLAN_IN_PROCEDURE', message });
    const reload = jest.fn();
    renderPanels(fixtureDetail(fixtureVersion(), { businessPlan: pendingPlan() }), reload);
    fireEvent.click(screen.getByRole('button', { name: /Duyệt phương án/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý duyệt phương án' }));
    expect(await screen.findByText(message)).toBeTruthy();
    await waitFor(() => expect(reload).toHaveBeenCalled());
    // Không phải xung đột phiên bản: không tải lại PAKD theo kiểu "người khác vừa sửa".
    expect(mockApi.getBusinessPlan).not.toHaveBeenCalled();
  });

  it('PAKD bị từ chối: khối duyệt hiện lý do từ chối cho người lập', () => {
    renderPanels(
      fixtureDetail(fixtureVersion(), {
        businessPlan: { ...pendingPlan(), status: 'REJECTED', editable: true, decidedBy: 'ql1', decisionReason: 'Thiếu chi phí lắp đặt' },
      }),
    );
    const panel = screen.getByRole('region', { name: /bị từ chối/ });
    expect(within(panel).getByRole('list', { name: 'Lý do từ chối' }).textContent).toContain('Thiếu chi phí lắp đặt');
  });
});

describe('Khối Phương án kinh doanh trong tab', () => {
  it('không còn nút Duyệt, Từ chối riêng; chỉ báo đang chờ duyệt ở đầu trang', () => {
    render(<BusinessPlanPanel detail={fixtureDetail(fixtureVersion(), { businessPlan: pendingPlan() })} />);
    expect(screen.queryByRole('button', { name: /Duyệt phương án/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Từ chối phương án/ })).toBeNull();
    expect(screen.getByText(/Phương án đang chờ duyệt/)).toBeTruthy();
  });
});

describe('planConflictMessage với PLAN_IN_PROCEDURE', () => {
  it('phân biệt đang duyệt qua Quy trình với xung đột phiên bản', () => {
    expect(isPlanInProcedure({ statusCode: 409, code: 'PLAN_IN_PROCEDURE' })).toBe(true);
    expect(isPlanConflict({ statusCode: 409, code: 'PLAN_IN_PROCEDURE' })).toBe(false);
    expect(isPlanConflict({ statusCode: 409, code: 'STALE_VERSION' })).toBe(true);
    expect(planConflictMessage({ statusCode: 409, code: 'PLAN_IN_PROCEDURE' }, 'x')).toBe(PLAN_IN_PROCEDURE_MESSAGE);
    expect(planConflictMessage({ statusCode: 409, code: 'STALE_VERSION' }, 'x')).toContain('vừa được người khác thay đổi');
  });
});

const gate = (patch: Partial<QuoteBusinessPlanGate> = {}): QuoteBusinessPlanGate => ({ mode: 'OPTIONAL', required: false, blocker: null, flowName: null, approvedVersionNo: null, ...patch });
const draftPlan = (patch: Partial<BusinessPlanDetail> = {}): BusinessPlanDetail => ({ ...pendingPlan(), status: 'DRAFT', editable: true, submittedAt: null, submittedBy: null, ...patch });
const panel = async (businessPlan: BusinessPlanDetail | null, businessPlanGate?: QuoteBusinessPlanGate) => {
  const view = render(<BusinessPlanPanel detail={fixtureDetail(fixtureVersion({ status: 'DRAFT' }), { businessPlan, businessPlanGate })} />);
  await act(async () => undefined);
  return view;
};

describe('PAKD theo quy định của công ty', () => {
  beforeEach(() => {
    mockWriter = true;
  });

  it('chưa cấu hình: như cũ, không có dòng đối ngoại, không xét lợi nhuận tối thiểu', async () => {
    await panel(draftPlan());
    expect(screen.getByRole('button', { name: 'Trình duyệt phương án' })).toBeTruthy();
    expect(screen.queryByText(/đối ngoại/)).toBeNull();
    expect(screen.queryByText(/lợi nhuận tối thiểu/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Lập lại phương án' })).toBeNull();
  });

  it('không dùng PAKD: chưa lập thì ẩn hẳn, đã có thì chỉ xem', async () => {
    const empty = await panel(null, gate({ mode: 'OFF' }));
    expect(empty.container.textContent).toBe('');
    empty.unmount();
    await panel(draftPlan(), gate({ mode: 'OFF' }));
    expect(screen.getByRole('region', { name: 'Phương án kinh doanh' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Trình duyệt phương án|Lưu phương án/ })).toBeNull();
  });

  it('có mức tối thiểu và loại đối ngoại thì hiện đảm bảo hay không và tổng đối ngoại', async () => {
    mockApi.loadBusinessPlanProcess.mockResolvedValue({
      ...DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS,
      minMarginPercent: 40,
      costKinds: [...DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS.costKinds, { code: 'GIFT', label: 'Quà tặng', treatment: 'EXTERNAL', active: true }],
    });
    await panel(draftPlan({ lines: [{ id: 'l1', lineNo: 1, kind: 'GIFT', description: null, amount: 7 }] }));
    expect(screen.getByText('Trong đó chi phí đối ngoại')).toBeTruthy();
    expect(screen.getByText(/Không đảm bảo lợi nhuận tối thiểu 40%/)).toBeTruthy();
  });

  it('trình duyệt: bấm chỉ mở hộp nêu doanh thu và luồng, đồng ý mới gọi API', async () => {
    mockApi.businessPlanAction.mockResolvedValue(pendingPlan());
    await panel(draftPlan(), gate({ flowName: 'Duyệt PAKD lớn' }));
    fireEvent.click(screen.getByRole('button', { name: 'Trình duyệt phương án' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Duyệt PAKD lớn');
    expect(dialog.textContent).toContain('Lợi nhuận');
    expect(dialog.textContent).toContain('bị khoá');
    expect(mockApi.businessPlanAction).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Trình duyệt' }));
    await waitFor(() => expect(mockApi.businessPlanAction).toHaveBeenCalledWith('q1', 1, 'submit', { version: 4 }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('lập lại PAKD đã duyệt: bắt buộc lý do, đồng ý mới gọi API', async () => {
    mockApi.reopenBusinessPlan.mockResolvedValue(draftPlan());
    await panel(draftPlan({ status: 'APPROVED', editable: false, reopenable: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Lập lại phương án' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('phải được duyệt lại');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lập lại' }));
    expect(await within(dialog).findByText('Ghi lý do lập lại phương án.')).toBeTruthy();
    expect(mockApi.reopenBusinessPlan).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Đổi nhà thầu' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lập lại' }));
    await waitFor(() => expect(mockApi.reopenBusinessPlan).toHaveBeenCalledWith('q1', 1, { version: 4, reason: 'Đổi nhà thầu' }));
  });
});

describe('Chờ ai duyệt PAKD và chặn trình báo giá', () => {
  it('hiện tên người đang chờ và thanh tiến trình của luồng', async () => {
    mockApi.loadBusinessPlanApprovalWaiting.mockResolvedValue({ source: 'PROCEDURE', stepName: 'Giám đốc duyệt', approvers: [{ userId: null, label: 'Lê Văn C' }] });
    mockApi.loadBusinessPlanApprovalProgress.mockResolvedValue({
      flowName: 'Duyệt PAKD lớn',
      status: 'running',
      branchLabel: null,
      steps: [{ name: 'Giám đốc duyệt', assignee: 'Giám đốc', state: 'current' }],
    });
    renderPanels(fixtureDetail(fixtureVersion(), { businessPlan: pendingPlan() }));
    expect(await screen.findByRole('region', { name: 'Tiến trình duyệt theo quy trình' })).toBeTruthy();
    expect(screen.getAllByText(/Lê Văn C/).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /Duyệt phương án/ })).toBeNull();
  });

  it('bị chặn bởi quy định PAKD: nói việc phải làm, không hứa được duyệt ngay', () => {
    const open = jest.fn();
    render(
      <ApprovalCheckCallout
        detail={fixtureDetail(fixtureVersion({ status: 'DRAFT' }), {
          approvalCheck: [],
          businessPlanGate: gate({ mode: 'REQUIRED', required: true, blocker: 'Lập và trình duyệt phương án kinh doanh trước.' }),
        })}
        onOpenBusinessPlan={open}
      />,
    );
    expect(screen.getByText(/trình duyệt phương án kinh doanh trước/)).toBeTruthy();
    expect(screen.queryByText(/được duyệt ngay/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mở Phương án kinh doanh' }));
    expect(open).toHaveBeenCalled();
  });
});
