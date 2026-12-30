/**
 * @jest-environment jsdom
 */
import type { ApprovalProgress, QuoteDetail } from '@enterprise-platform/contracts-crm';
import { render, screen, waitFor, within } from '@testing-library/react';
import { QuoteApprovalFlowProgress } from './approval-flow-progress';
import { ApprovalCheckCallout } from '../quotes/quote-approval';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('./approval-flows.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('../quotes/quote-workspace.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('@enterprise-platform/shared-ui', () => ({ toast: { success: jest.fn(), error: jest.fn() }, formatDateTime: (value: string) => value }));
let mockCapabilities: Record<string, boolean> = {};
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
    version: { versionNo: 2, status: 'PENDING', ...version },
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
});

describe('Thanh tiến trình duyệt trong chi tiết báo giá', () => {
  it('hiện tên luồng, điều kiện đã chọn, đang chờ ai và các bước (đã duyệt, đang chờ)', async () => {
    mockLoad.mockResolvedValue(progress());
    render(<QuoteApprovalFlowProgress detail={detail()} />);
    const section = await screen.findByRole('region', { name: 'Tiến trình duyệt theo quy trình' });
    expect(mockLoad).toHaveBeenCalledWith('q1', 2);
    expect(within(section).getByText('Duyệt báo giá chuẩn')).toBeTruthy();
    expect(within(section).getByText('Điều kiện: Đơn lớn')).toBeTruthy();
    expect(within(section).getByText('Đang chờ Kế toán (Kế toán kiểm tra)')).toBeTruthy();
    const steps = within(section).getByRole('list', { name: 'Các bước duyệt' });
    expect(within(steps).getAllByRole('listitem').map((item) => item.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('Gửi duyệt'), expect.stringContaining('Tổng giám đốc duyệt'), expect.stringContaining('Kế toán kiểm tra'), expect.stringContaining('Duyệt xong')]),
    );
    expect(within(steps).getByText('Kế toán kiểm tra').closest('li')?.getAttribute('aria-current')).toBe('step');
  });

  it('có tên người đang chờ thì dùng thay nhãn của luồng, bước đã xong giữ nguyên', async () => {
    mockLoad.mockResolvedValue(progress());
    render(<QuoteApprovalFlowProgress detail={detail()} assignee="Lê Chi" />);
    expect(await screen.findByText('Đang chờ Lê Chi (Kế toán kiểm tra)')).toBeTruthy();
    expect(screen.getByText('Trần Bình')).toBeTruthy();
  });

  it('hồ sơ bị từ chối: kết quả "Bị từ chối"', async () => {
    mockLoad.mockResolvedValue(progress({ status: 'rejected', steps: [{ name: 'Tổng giám đốc duyệt', assignee: 'Trần Bình', state: 'rejected' }] }));
    render(<QuoteApprovalFlowProgress detail={detail()} />);
    expect(await screen.findByText('Bị từ chối')).toBeTruthy();
  });

  it('không có hồ sơ Quy trình, không duyệt theo luồng, hoặc lỗi tải: không hiện gì và không chặn màn báo giá', async () => {
    const { container, rerender } = render(<QuoteApprovalFlowProgress detail={detail({ procedure: null })} />);
    expect(container.innerHTML).toBe('');
    expect(mockLoad).not.toHaveBeenCalled();
    mockLoad.mockResolvedValueOnce(null);
    rerender(<QuoteApprovalFlowProgress detail={detail()} />);
    await waitFor(() => expect(mockLoad).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('region')).toBeNull();
    mockLoad.mockRejectedValueOnce(new Error('503'));
    rerender(<QuoteApprovalFlowProgress detail={detail({}, { status: 'APPROVED' })} />);
    await waitFor(() => expect(mockLoad).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('region')).toBeNull();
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
