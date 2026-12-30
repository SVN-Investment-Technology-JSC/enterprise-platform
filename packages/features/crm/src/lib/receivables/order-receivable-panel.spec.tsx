/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, type CrmCapabilities, type OrderCreditRequest, type SalesOrderDetail } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { OrderCreditCallout } from './order-receivable-panel';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock('@enterprise-platform/shared-ui', () => ({
  toast: { success: (...args: unknown[]) => mockToast.success(...args), error: (...args: unknown[]) => mockToast.error(...args) },
}));

const mockDecide = jest.fn();
jest.mock('../crm-api', () => ({
  decideOrderCredit: (...args: unknown[]) => mockDecide(...args),
  errorMessage: (cause: { message?: string }, fallback: string) => cause?.message || fallback,
}));

let mockCapabilities: CrmCapabilities = CRM_NO_CAPABILITIES;
jest.mock('../crm-context', () => ({
  useCrm: () => ({ capabilities: mockCapabilities, people: [{ userId: 'ql1', displayName: 'Trần Quản Lý' }], currentUserId: 'u1' }),
}));

const APPROVER: CrmCapabilities = { ...CRM_NO_CAPABILITIES, canApproveOrderCredit: true };

function credit(patch: Partial<OrderCreditRequest> = {}): OrderCreditRequest {
  return {
    id: 'cr1',
    status: 'PENDING',
    mode: 'DIRECT',
    orderAmount: 50_000_000,
    balance: 80_000_000,
    creditLimit: 100_000_000,
    message: null,
    decidedBy: null,
    decidedAt: null,
    decisionNote: null,
    procedureInstanceCode: null,
    createdAt: '2026-11-20T02:00:00.000Z',
    ...patch,
  };
}

const order = (patch: Partial<OrderCreditRequest> = {}, status: SalesOrderDetail['status'] = 'CREDIT_PENDING') =>
  ({ id: 'o1', status, creditRequest: credit(patch) }) as unknown as SalesOrderDetail;

beforeEach(() => {
  jest.clearAllMocks();
  mockCapabilities = APPROVER;
});

/** Đồng ý ở hộp xác nhận vừa mở. */
const agree = () => fireEvent.click(screen.getByRole('button', { name: /^Đồng ý/ }));

describe('Duyệt vượt hạn mức trên đơn (khối duyệt chung)', () => {
  it('người duyệt: số liệu dư nợ, giá trị đơn, hạn mức và Duyệt / Từ chối cạnh nhau', () => {
    render(<OrderCreditCallout detail={order()} onDecided={jest.fn()} />);
    const panel = screen.getByRole('region', { name: /Chờ bạn duyệt: Vượt hạn mức công nợ/ });
    expect(panel.textContent).toContain('Dư nợ');
    expect(panel.textContent).toContain('Hạn mức');
    expect(within(panel).getByRole('button', { name: /Duyệt vượt hạn mức/ })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: /Từ chối/ })).toBeTruthy();
  });

  it('Duyệt không cần ý kiến: gửi thân rỗng như trước; có ý kiến thì gửi kèm reason', async () => {
    const next = order({ status: 'APPROVED' }, 'CONFIRMED');
    mockDecide.mockResolvedValue(next);
    const decided = jest.fn();
    const { unmount } = render(<OrderCreditCallout detail={order()} onDecided={decided} />);
    fireEvent.click(screen.getByRole('button', { name: /Duyệt vượt hạn mức/ }));
    agree();
    await waitFor(() => expect(mockDecide).toHaveBeenCalledWith('o1', 'approve', {}));
    expect(decided).toHaveBeenCalledWith(next);
    unmount();

    render(<OrderCreditCallout detail={order()} onDecided={decided} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Ý kiến duyệt' }), { target: { value: 'Khách thanh toán tuần sau' } });
    fireEvent.click(screen.getByRole('button', { name: /Duyệt vượt hạn mức/ }));
    agree();
    await waitFor(() => expect(mockDecide).toHaveBeenLastCalledWith('o1', 'approve', { reason: 'Khách thanh toán tuần sau' }));
  });

  it('Từ chối bắt buộc lý do; lỗi server hiện ngay trong khối', async () => {
    mockDecide.mockRejectedValue({ message: 'Đơn đã được duyệt trước đó.' });
    render(<OrderCreditCallout detail={order()} onDecided={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Từ chối/ }));
    expect(screen.getByRole('alert').textContent).toContain('lý do');
    expect(mockDecide).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Ý kiến duyệt' }), { target: { value: 'Nợ quá hạn' } });
    fireEvent.click(screen.getByRole('button', { name: /Từ chối/ }));
    agree();
    await waitFor(() => expect(mockDecide).toHaveBeenCalledWith('o1', 'reject', { reason: 'Nợ quá hạn' }));
    expect(await screen.findByText('Đơn đã được duyệt trước đó.')).toBeTruthy();
  });

  it('không có quyền hoặc duyệt qua Quy trình: chỉ thấy đang chờ ai, không có nút', () => {
    mockCapabilities = { ...CRM_NO_CAPABILITIES, canReadAll: true, canManage: true, canApproveReceivableAdjustment: true };
    const { unmount } = render(<OrderCreditCallout detail={order()} onDecided={jest.fn()} />);
    expect(screen.getByText(/Người có quyền duyệt công nợ/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    unmount();

    mockCapabilities = APPROVER;
    render(<OrderCreditCallout detail={order({ mode: 'PROCEDURE', procedureInstanceCode: 'HS-0012' })} onDecided={jest.fn()} />);
    expect(screen.getByText(/hồ sơ HS-0012/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('đơn về Nháp sau khi bị từ chối: khối hiện lý do từ chối; đơn không liên quan duyệt thì không có khối', () => {
    const { unmount } = render(
      <OrderCreditCallout detail={order({ status: 'REJECTED', decidedBy: 'ql1', decisionNote: 'Nợ quá hạn' }, 'DRAFT')} onDecided={jest.fn()} />,
    );
    const panel = screen.getByRole('region', { name: /bị từ chối/ });
    expect(within(panel).getByRole('list', { name: 'Lý do từ chối' }).textContent).toContain('Trần Quản Lý: Nợ quá hạn');
    unmount();

    const { container } = render(<OrderCreditCallout detail={order({ status: 'APPROVED' }, 'CONFIRMED')} onDecided={jest.fn()} />);
    expect(container.textContent).toBe('');
  });
});
