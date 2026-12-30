/**
 * @jest-environment jsdom
 */
import type { ApprovalProgress, ObjectApprovalInfo } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { approvalBlocksConfirm, ObjectApprovalCard } from './object-approval-card';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('./approval-flows.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('@enterprise-platform/shared-ui', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
const mockProgress = jest.fn();
const mockWaiting = jest.fn();
jest.mock('../crm-api', () => ({
  loadObjectApprovalProgress: (...args: unknown[]) => mockProgress(...args),
  loadQuoteApprovalProgress: jest.fn(),
  loadObjectApprovalWaiting: (...args: unknown[]) => mockWaiting(...args),
  listPeople: jest.fn().mockResolvedValue([]),
}));

const info = (patch: Partial<ObjectApprovalInfo> = {}): ObjectApprovalInfo => ({
  required: true,
  status: 'NONE',
  flowName: 'Duyệt hợp đồng',
  reason: null,
  instanceId: null,
  instanceCode: null,
  submittedAt: null,
  decidedAt: null,
  canSubmit: true,
  ...patch,
});
const progress: ApprovalProgress = {
  flowName: 'Duyệt hợp đồng',
  instanceCode: 'PR-1',
  status: 'running',
  branchLabel: 'Hợp đồng lớn',
  steps: [{ name: 'Tổng giám đốc duyệt', assignee: 'Trần Bình', state: 'current' }],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockProgress.mockResolvedValue(progress);
  mockWaiting.mockResolvedValue(null);
});

describe('approvalBlocksConfirm', () => {
  it('chặn Xác nhận khi cần duyệt mà chưa duyệt xong, hoặc đang chờ; không chặn khi chưa có luồng hoặc đã duyệt', () => {
    expect(approvalBlocksConfirm(undefined)).toBe(false);
    expect(approvalBlocksConfirm(null)).toBe(false);
    expect(approvalBlocksConfirm(info())).toBe(true);
    expect(approvalBlocksConfirm(info({ status: 'REJECTED' }))).toBe(true);
    expect(approvalBlocksConfirm(info({ status: 'PENDING' }))).toBe(true);
    expect(approvalBlocksConfirm(info({ status: 'PENDING', required: false }))).toBe(true);
    expect(approvalBlocksConfirm(info({ status: 'APPROVED' }))).toBe(false);
    expect(approvalBlocksConfirm(info({ required: false, status: 'NONE' }))).toBe(false);
  });
});

describe('ObjectApprovalCard', () => {
  const props = { kind: 'CONTRACT' as const, id: 'k1', canWrite: true, busy: false, onSubmit: jest.fn(), onWithdraw: jest.fn() };

  it('chưa trình: báo cần trình duyệt và có nút Trình duyệt', () => {
    render(<ObjectApprovalCard {...props} approval={info()} />);
    expect(screen.getByText('Cần trình duyệt trước khi xác nhận hợp đồng (quy trình “Duyệt hợp đồng”)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Trình duyệt' }));
    expect(props.onSubmit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Đồng ý trình duyệt' }));
    expect(props.onSubmit).toHaveBeenCalledTimes(1);
    expect(mockProgress).not.toHaveBeenCalled();
  });

  it('chờ duyệt: trạng thái, nút Thu hồi và thanh tiến trình các bước', async () => {
    render(<ObjectApprovalCard {...props} approval={info({ status: 'PENDING', canSubmit: false, instanceId: 'i1', instanceCode: 'PR-1' })} />);
    expect(screen.getByText(/Chờ duyệt: hợp đồng đang được duyệt/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Trình duyệt' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Thu hồi/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Xem lại' }));
    expect(props.onWithdraw).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Thu hồi/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Đồng ý thu hồi' }));
    expect(props.onWithdraw).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mockProgress).toHaveBeenCalledWith('CONTRACT', 'k1'));
    expect(await screen.findByText('Đang chờ Trần Bình (Tổng giám đốc duyệt)')).toBeTruthy();
  });

  it('sơ đồ hiện đúng tên người đã tra, không hiện chức danh của luồng', async () => {
    mockProgress.mockResolvedValue({ ...progress, steps: [{ name: 'Quản lý duyệt', assignee: 'Quản lý kinh doanh', state: 'current' }] });
    mockWaiting.mockResolvedValue({ source: 'PROCEDURE', stepName: 'Quản lý duyệt', approvers: [{ userId: null, label: 'Lê Chi' }] });
    render(<ObjectApprovalCard {...props} approval={info({ status: 'PENDING', instanceId: 'i1' })} />);
    expect(await screen.findByText('Đang chờ Lê Chi (Quản lý duyệt)')).toBeTruthy();
    expect(screen.queryByText(/Quản lý kinh doanh/)).toBeNull();
    // Không phải lượt người xem: không có lối duyệt.
    expect(screen.queryByRole('link', { name: /Duyệt trên Quy trình/ })).toBeNull();
  });

  it('đến lượt người xem: báo "Chờ bạn duyệt", nút sang đúng hồ sơ Quy trình rồi quay về đối tượng', async () => {
    mockWaiting.mockResolvedValue({ source: 'PROCEDURE', stepName: null, approvers: [], awaitingMe: true });
    render(<ObjectApprovalCard {...props} canWrite={false} approval={info({ status: 'PENDING', instanceId: 'i1' })} />);
    const link = await screen.findByRole('link', { name: /Duyệt trên Quy trình/ });
    expect(link.getAttribute('href')).toBe(`/modules/procedure?returnTo=${encodeURIComponent('/modules/crm#contracts/k1')}#workspace/i1`);
    expect(screen.getByText(/^Chờ bạn duyệt: hợp đồng/)).toBeTruthy();
  });

  it('bị từ chối: hiện lý do, trình lại được; đã duyệt: không có nút; không có quyền ghi: không Thu hồi', () => {
    const { rerender } = render(<ObjectApprovalCard {...props} approval={info({ status: 'REJECTED', reason: 'Thiếu phụ lục' })} />);
    expect(screen.getByText('Bị từ chối: Thiếu phụ lục')).toBeTruthy();
    expect(screen.getByText('Sửa hợp đồng rồi trình duyệt lại.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Trình duyệt' })).toBeTruthy();
    rerender(<ObjectApprovalCard {...props} kind="ORDER" approval={info({ status: 'APPROVED', canSubmit: false })} />);
    expect(screen.getByText('Đã duyệt theo quy trình “Duyệt hợp đồng”')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Trình duyệt' })).toBeNull();
    rerender(<ObjectApprovalCard {...props} canWrite={false} approval={info({ status: 'PENDING', canSubmit: false })} />);
    expect(screen.queryByRole('button', { name: /Thu hồi/ })).toBeNull();
  });

  it('không có thông tin duyệt (chưa có luồng, chưa từng trình): không hiện gì', () => {
    const { container } = render(<ObjectApprovalCard {...props} approval={null} />);
    expect(container.innerHTML).toBe('');
  });

  it('đang chờ duyệt: hiện tên người và bước; không chờ thì không hỏi máy chủ; lỗi thì giữ câu chung', async () => {
    mockWaiting.mockResolvedValue({ source: 'PROCEDURE', stepName: 'Giám đốc duyệt', approvers: [{ userId: null, label: 'Lê Chi' }] });
    const { rerender } = render(<ObjectApprovalCard {...props} approval={info({ status: 'PENDING', instanceId: 'i1' })} />);
    // Khối duyệt và sơ đồ cùng một tên.
    await waitFor(() => expect(screen.getAllByText('Lê Chi')).toHaveLength(2));
    expect(screen.getByText(/bước Giám đốc duyệt/)).toBeTruthy();
    expect(mockWaiting).toHaveBeenCalledWith('CONTRACT', 'k1');

    mockWaiting.mockClear();
    rerender(<ObjectApprovalCard {...props} approval={info({ status: 'APPROVED', instanceId: 'i1' })} />);
    expect(mockWaiting).not.toHaveBeenCalled();
    expect(screen.queryByText('Lê Chi')).toBeNull();

    mockWaiting.mockRejectedValue(new Error('503'));
    rerender(<ObjectApprovalCard {...props} approval={info({ status: 'PENDING', instanceId: 'i1' })} />);
    await waitFor(() => expect(mockWaiting).toHaveBeenCalled());
    expect(screen.queryByText(/bước Giám đốc duyệt/)).toBeNull();
    expect(screen.getByText(/hợp đồng đang được duyệt theo quy trình/)).toBeTruthy();
  });
});
