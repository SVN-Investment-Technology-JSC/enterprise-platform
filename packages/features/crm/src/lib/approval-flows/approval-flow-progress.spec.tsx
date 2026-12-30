/**
 * @jest-environment jsdom
 */
import type { ApprovalProgress, QuoteDetail } from '@enterprise-platform/contracts-crm';
import { render, screen, waitFor, within } from '@testing-library/react';
import { ApprovalCheckCallout, QuoteProgress } from '../quotes/quote-approval';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('./approval-flows.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('../quotes/quote-workspace.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('@enterprise-platform/shared-ui', () => ({ toast: { success: jest.fn(), error: jest.fn() }, formatDateTime: (value: string) => value }));
let mockCapabilities: Record<string, boolean> = {};
let mockWaiting: string | undefined;
jest.mock('./approval-waiting', () => ({ ApprovalWaitingText: () => null, waitingNames: () => (mockWaiting ? { short: mockWaiting, full: mockWaiting } : undefined) }));
jest.mock('../crm-context', () => ({ useCrm: () => ({ capabilities: mockCapabilities, people: [] }) }));

const mockLoad = jest.fn();
jest.mock('../crm-api', () => ({
  loadQuoteApprovalProgress: (...args: unknown[]) => mockLoad(...args),
  businessPlanAction: jest.fn(),
}));

const detail = (patch: Record<string, unknown> = {}, version: Record<string, unknown> = {}): QuoteDetail =>
  ({
    id: 'q1',
    code: 'BG-1',
    version: { versionNo: 2, status: 'PENDING', approvalReasons: [], approvedAt: null, rejectedAt: null, sentAt: null, submittedBy: null, submittedAt: null, createdAt: '2026-11-01', ...version },
    procedure: { id: 'l1', status: 'RUNNING', instanceId: 'i1', instanceCode: 'PR-1', result: null, lastError: null, attempts: 1 },
    approvalCheck: null,
    ...patch,
  }) as unknown as QuoteDetail;

const progress = (patch: Partial<ApprovalProgress> = {}): ApprovalProgress => ({
  flowName: 'Duyệt báo giá chuẩn',
  instanceCode: 'PR-1',
  status: 'running',
  branchLabel: 'Đơn lớn',
  steps: [
    { name: 'Tổng giám đốc duyệt', assignee: 'Trần Bình', state: 'done' },
    { name: 'Kế toán kiểm tra', assignee: 'Kế toán', state: 'current' },
  ],
  ...patch,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockCapabilities = {};
  mockWaiting = undefined;
});

describe('Các bước duyệt trên thanh tiến trình của báo giá', () => {
  const bar = () => screen.getByRole('list', { name: 'Tiến độ phiên bản 2' });
  const labels = () => within(bar()).getAllByRole('listitem').map((item) => item.textContent);

  it('một thanh duy nhất: tên luồng, điều kiện đã chọn và các bước duyệt nằm giữa Lập báo giá và Gửi khách', async () => {
    mockLoad.mockResolvedValue(progress());
    render(<QuoteProgress detail={detail()} />);
    expect(await screen.findByText('Duyệt theo quy trình “Duyệt báo giá chuẩn” · Điều kiện: Đơn lớn')).toBeTruthy();
    expect(mockLoad).toHaveBeenCalledWith('q1', 2);
    expect(screen.getAllByRole('list')).toHaveLength(1);
    expect(labels()).toEqual([
      expect.stringContaining('Lập báo giá'),
      expect.stringContaining('Tổng giám đốc duyệt'),
      expect.stringContaining('Kế toán kiểm tra'),
      expect.stringContaining('Gửi khách'),
      expect.stringContaining('Khách phản hồi'),
    ]);
    expect(within(bar()).getByText('Kế toán kiểm tra').closest('li')?.getAttribute('aria-current')).toBe('step');
    expect(within(bar()).getByText('Chờ Kế toán')).toBeTruthy();
    expect(screen.queryByText('Gửi duyệt')).toBeNull();
    expect(screen.queryByText('Duyệt xong')).toBeNull();
  });

  it('có tên người đang chờ thì dùng thay nhãn của luồng', async () => {
    mockLoad.mockResolvedValue(progress());
    mockWaiting = 'Lê Chi';
    render(<QuoteProgress detail={detail()} waiting={{} as never} />);
    // Chờ sơ đồ tải xong: trước đó bước "Duyệt" chung cũng ghi "Chờ Lê Chi".
    await screen.findByText('Kế toán kiểm tra');
    expect(screen.getByText('Chờ Lê Chi')).toBeTruthy();
    expect(screen.getByText('Trần Bình')).toBeTruthy();
  });

  it('qua bước kế tiếp mà vẫn chờ duyệt: tải lại sơ đồ khi báo giá được tải lại', async () => {
    mockLoad.mockResolvedValueOnce(progress());
    const { rerender } = render(<QuoteProgress detail={detail()} />);
    await screen.findByText('Kế toán kiểm tra');
    mockLoad.mockResolvedValueOnce(
      progress({
        steps: [
          { name: 'Tổng giám đốc duyệt', assignee: 'Trần Bình', state: 'done' },
          { name: 'Kế toán kiểm tra', assignee: 'Kế toán', state: 'done' },
          { name: 'Chủ tịch duyệt', assignee: 'Chủ tịch', state: 'current' },
        ],
      }),
    );
    rerender(<QuoteProgress detail={detail()} />);
    expect(await screen.findByText('Chủ tịch duyệt')).toBeTruthy();
    expect(mockLoad).toHaveBeenCalledTimes(2);
  });

  it('không có hồ sơ Quy trình, không duyệt theo luồng, hoặc lỗi tải: giữ bốn bước và không chặn màn báo giá', async () => {
    const { rerender } = render(<QuoteProgress detail={detail({ procedure: null })} />);
    expect(labels()).toHaveLength(4);
    expect(mockLoad).not.toHaveBeenCalled();
    mockLoad.mockResolvedValueOnce(null);
    rerender(<QuoteProgress detail={detail()} />);
    await waitFor(() => expect(mockLoad).toHaveBeenCalledTimes(1));
    expect(labels()).toHaveLength(4);
    mockLoad.mockRejectedValueOnce(new Error('503'));
    rerender(<QuoteProgress detail={detail({}, { status: 'APPROVED' })} />);
    await waitFor(() => expect(mockLoad).toHaveBeenCalledTimes(2));
    expect(labels()).toHaveLength(4);
  });

  it('đổi sang phiên bản khác: không dùng sơ đồ của phiên bản trước', async () => {
    mockLoad.mockResolvedValueOnce(progress());
    const { rerender } = render(<QuoteProgress detail={detail()} />);
    await screen.findByText('Kế toán kiểm tra');
    mockLoad.mockReturnValueOnce(new Promise(() => undefined));
    rerender(<QuoteProgress detail={detail({}, { versionNo: 3 })} />);
    expect(screen.queryByText('Kế toán kiểm tra')).toBeNull();
  });
});

describe('Thông báo trước khi gửi duyệt', () => {
  it('có luồng Hoạt động: báo sẽ duyệt theo luồng (kể cả không vượt ngưỡng)', () => {
    render(<ApprovalCheckCallout detail={detail({ approvalFlow: { id: 'f1', name: 'Duyệt báo giá chuẩn', showDiagram: true }, approvalCheck: [] }, { status: 'DRAFT' })} />);
    expect(screen.getByText('Báo giá sẽ được duyệt theo quy trình “Duyệt báo giá chuẩn”.')).toBeTruthy();
    expect(screen.queryByText(/duyệt ngay/)).toBeNull();
  });

  it('chưa có luồng mà vượt ngưỡng: người thường thấy cần duyệt, quản trị viên thấy được duyệt ngay', () => {
    const over = detail({ approvalFlow: null, approvalCheck: [{ code: 'OVERRIDE', message: 'Có ghi đè giá.' }] }, { status: 'DRAFT' });
    const { unmount } = render(<ApprovalCheckCallout detail={over} />);
    expect(screen.getByText('Báo giá này cần duyệt khi gửi:')).toBeTruthy();
    expect(screen.queryByText(/quản trị viên/)).toBeNull();
    unmount();
    mockCapabilities = { isTenantAdmin: true };
    render(<ApprovalCheckCallout detail={over} />);
    expect(screen.getByText('Bạn là quản trị viên nên báo giá được duyệt ngay khi trình. Người khác sẽ phải chờ duyệt vì:')).toBeTruthy();
    expect(screen.getByText('Có ghi đè giá.')).toBeTruthy();
  });

  it('chưa có luồng: giữ cách cũ (không vượt ngưỡng thì duyệt ngay)', () => {
    render(<ApprovalCheckCallout detail={detail({ approvalFlow: null, approvalCheck: [] }, { status: 'DRAFT' })} />);
    expect(screen.getByText(/duyệt ngay/)).toBeTruthy();
  });
});
