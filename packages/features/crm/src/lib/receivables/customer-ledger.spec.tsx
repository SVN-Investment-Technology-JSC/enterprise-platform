/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, type CustomerLedger as Ledger, type ReceiptDetail } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CustomerLedger } from './customer-ledger';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('../orders/fulfillment.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('antd', () => ({ Table: jest.requireActual('../tasks/table.fixtures').FixtureTable }));
const mockAuthFetch = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  SearchableSelect: () => null,
  VnNumberInput: () => null,
  formatDateTime: (value: string) => value,
  toast: { success: jest.fn(), error: jest.fn() },
}));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({ DatePickerInput: () => null }));

const mockGetReceipt = jest.fn();
jest.mock('../crm-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message || fallback,
  loadLedger: () => Promise.resolve(mockLedger),
  getReceipt: (...args: unknown[]) => mockGetReceipt(...args),
  listReceipts: () => Promise.resolve({ items: [], nextCursor: null, page: 1, total: 0 }),
  listAdjustments: () => Promise.resolve({ items: [], nextCursor: null, page: 1, total: 0 }),
  cancelReceipt: jest.fn(),
  createAdjustment: jest.fn(),
  createReceipt: jest.fn(),
  resendReceipt: jest.fn(),
  adjustmentAction: jest.fn(),
}));
const mockCapabilities = { ...CRM_NO_CAPABILITIES, canRead: true, canWriteReceivable: true };
const mockFinance = { canViewFinanceVouchers: false };
jest.mock('../crm-context', () => ({
  useCrm: () => ({
    capabilities: mockCapabilities,
    canViewFinanceVouchers: mockFinance.canViewFinanceVouchers,
    people: [{ userId: 'nv1', displayName: 'Nguyễn Văn Thu' }],
    currentUserId: 'nv1',
  }),
  labelOptions: () => [],
}));

const CUSTOMER = 'c1';

const mockLedger = {
  customerId: CUSTOMER,
  customerCode: 'KH01',
  customerName: 'Công ty A',
  ownerUserId: 'nv1',
  creditLimit: null,
  paymentTermDays: 30,
  balance: 5_000_000,
  overdueAmount: 0,
  unappliedAmount: 0,
  creditExceeded: false,
  buckets: { NOT_DUE: 5_000_000, D0_30: 0, D31_60: 0, D61_90: 0, D90_PLUS: 0 },
  openItems: [],
  entries: [],
} as unknown as Ledger;

const receipt = (patch: Partial<ReceiptDetail> = {}): ReceiptDetail => ({
  id: 'r1',
  code: 'TT-0001',
  customerId: CUSTOMER,
  customerCode: 'KH01',
  customerName: 'Công ty A',
  amount: 5_000_000,
  allocatedAmount: 0,
  method: 'BANK_TRANSFER',
  receiptDate: '2026-11-20',
  status: 'RETURNED',
  financeVoucherId: 'v1',
  financeVoucherCode: 'NHAP_PT_2611_0001',
  createdBy: 'nv1',
  createdAt: '2026-11-20T01:00:00.000Z',
  updatedAt: '2026-11-21T01:00:00.000Z',
  note: null,
  voucherError: null,
  returnReason: 'Sai số tài khoản',
  postedAt: null,
  reversedAt: null,
  revision: 3,
  allocations: [],
  history: [
    {
      id: 'h2',
      at: '2026-11-21T01:00:00.000Z',
      action: 'return',
      fromStatus: 'VOUCHER_DRAFT',
      toStatus: 'RETURNED',
      actorId: 'kt1',
      actorName: 'Kế toán Lan',
      reason: 'Sai số tài khoản',
    },
    { id: 'h1', at: '2026-11-20T01:00:00.000Z', action: 'create', fromStatus: null, toStatus: 'PENDING_VOUCHER', actorId: 'nv1', reason: null },
  ],
  ...patch,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockFinance.canViewFinanceVouchers = false;
});

describe('Lần thu mở từ thông báo (#receivables/<khách>?receipt=<id>)', () => {
  it('mở sẵn hộp lần thu: kế toán trả lại và lúc nào (không cần quyền Tài chính), mã phiếu là chữ, sửa và gửi lại được', async () => {
    mockGetReceipt.mockResolvedValue(receipt());
    const onReceiptClosed = jest.fn();
    render(<CustomerLedger customerId={CUSTOMER} openReceiptId="r1" onReceiptClosed={onReceiptClosed} onBack={jest.fn()} onOpenCustomer={jest.fn()} onOpenOrder={jest.fn()} />);
    const dialog = await screen.findByRole('dialog', { name: /Lần thu TT-0001/ });
    expect(mockGetReceipt).toHaveBeenCalledWith('r1');
    await waitFor(() => expect(dialog.textContent).toContain('Kế toán trả lại'));
    expect(dialog.textContent).toContain('Kế toán Lan');
    expect(dialog.textContent).toContain('Sai số tài khoản');
    expect(dialog.textContent).toContain('NHAP_PT_2611_0001');
    expect(within(dialog).queryByRole('link', { name: /NHAP_PT/ })).toBeNull();
    // Không xem được phiếu Tài chính: không có nút xem phiếu, không gọi Tài chính.
    expect(within(dialog).queryByRole('button', { name: 'Xem phiếu thu' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Sửa và gửi lại' })).toBeTruthy();
    const closeButtons = within(dialog).getAllByRole('button', { name: 'Đóng' });
    fireEvent.click(closeButtons[closeButtons.length - 1]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Lần thu TT-0001/ })).toBeNull());
    expect(onReceiptClosed).toHaveBeenCalledTimes(1);
  });

  it('đã ghi sổ: hiện kế toán ghi sổ; đường dẫn cũ (không có lần thu) không mở hộp nào', async () => {
    mockGetReceipt.mockResolvedValue(
      receipt({
        status: 'POSTED',
        returnReason: null,
        financeVoucherCode: 'PT-2611-0001',
        history: [{ id: 'h3', at: '2026-11-22T01:00:00.000Z', action: 'post', fromStatus: 'VOUCHER_DRAFT', toStatus: 'POSTED', actorId: 'kt1', actorName: 'Kế toán Lan', reason: null }],
      }),
    );
    const { unmount } = render(<CustomerLedger customerId={CUSTOMER} openReceiptId="r1" onBack={jest.fn()} onOpenCustomer={jest.fn()} onOpenOrder={jest.fn()} />);
    const dialog = await screen.findByRole('dialog', { name: /Lần thu TT-0001/ });
    await waitFor(() => expect(dialog.textContent).toContain('Kế toán ghi sổ'));
    expect(dialog.textContent).toContain('Kế toán Lan');
    unmount();

    render(<CustomerLedger customerId={CUSTOMER} onBack={jest.fn()} onOpenCustomer={jest.fn()} onOpenOrder={jest.fn()} />);
    await screen.findByText('Công ty A');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mockGetReceipt).toHaveBeenCalledTimes(1);
  });
});

describe('Xem nhanh phiếu thu Tài chính từ lần thu', () => {
  const renderLedger = () =>
    render(<CustomerLedger customerId={CUSTOMER} openReceiptId="r1" onBack={jest.fn()} onOpenCustomer={jest.fn()} onOpenOrder={jest.fn()} />);

  it('người xem được phiếu Tài chính: có nút "Xem phiếu thu", bấm thì mở hộp xem nhanh phiếu đọc thẳng từ Tài chính', async () => {
    mockFinance.canViewFinanceVouchers = true;
    mockGetReceipt.mockResolvedValue(receipt());
    mockAuthFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'v1',
        kind: 'RECEIPT',
        code: 'NHAP_PT_2611_0001',
        voucherDate: '2026-11-20',
        postingDate: '2026-11-20',
        content: 'Thu tiền lần thu TT-0001',
        accountName: 'Tiền gửi VCB',
        counterpartyGroupName: 'Khách hàng',
        counterpartyName: 'Công ty A',
        totalAmount: 5_000_000,
        status: 'DRAFT',
        createdByName: 'Tự động từ CRM',
        requestedByName: 'Nguyễn Văn Thu',
        decidedByName: null,
        decidedAt: null,
        decisionNote: null,
        officialCode: null,
        posted: false,
        lines: [{ id: 'l1', lineNo: 1, description: 'Thu tiền đơn DH01', quantity: 1, unitAmount: 5_000_000, total: 5_000_000 }],
        events: [],
        source: { status: 'OPEN', requestedByName: 'Nguyễn Văn Thu' },
      }),
    });
    renderLedger();
    const dialog = await screen.findByRole('dialog', { name: /Lần thu TT-0001/ });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Xem phiếu thu' }));
    const popup = await screen.findByRole('dialog', { name: 'Phiếu thu NHAP_PT_2611_0001' });
    expect(mockAuthFetch).toHaveBeenCalledWith('/api/finance/v1/vouchers/v1');
    await waitFor(() => expect(popup.textContent).toContain('Tiền gửi VCB'));
    expect(popup.textContent).toContain('Chờ ghi sổ');
    expect(popup.textContent).toContain('Thu tiền đơn DH01');
    expect(within(popup).getByRole('link', { name: /Mở trong Tài chính/ }).getAttribute('href')).toBe('/modules/finance/receipts/v1');
    // Esc chỉ đóng hộp trên cùng; hộp lần thu vẫn mở.
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Phiếu thu NHAP_PT/ })).toBeNull());
    expect(screen.getByRole('dialog', { name: /Lần thu TT-0001/ })).toBeTruthy();
  });

  it('lần thu chưa có phiếu Tài chính: không có nút dù xem được phiếu', async () => {
    mockFinance.canViewFinanceVouchers = true;
    mockGetReceipt.mockResolvedValue(receipt({ status: 'PENDING_VOUCHER', financeVoucherId: null, financeVoucherCode: null, returnReason: null, history: [] }));
    renderLedger();
    const dialog = await screen.findByRole('dialog', { name: /Lần thu TT-0001/ });
    await waitFor(() => expect(dialog.textContent).toContain('Phiếu Tài chính'));
    expect(within(dialog).queryByRole('button', { name: 'Xem phiếu thu' })).toBeNull();
  });
});
