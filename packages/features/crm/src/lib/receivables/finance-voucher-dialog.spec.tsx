/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FinanceVoucherDialog } from './finance-voucher-dialog';
import { financeVoucherDecisions, financeVoucherState, type FinanceVoucherLite } from './finance-voucher';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('../orders/fulfillment.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('antd', () => ({ Table: jest.requireActual('../tasks/table.fixtures').FixtureTable }));
const mockAuthFetch = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  Popconfirm: ({ children }: { children: unknown }) => children,
  SearchableSelect: () => null,
}));

const voucher = (patch: Partial<FinanceVoucherLite> = {}): FinanceVoucherLite => ({
  id: 'v1',
  kind: 'RECEIPT',
  code: 'PT-2611-0001',
  voucherDate: '2026-11-20',
  postingDate: '2026-11-21',
  content: 'Thu tiền lần thu TT-0001',
  accountName: 'Quỹ tiền mặt',
  counterpartyGroupName: 'Khách hàng',
  counterpartyName: 'Công ty A',
  totalAmount: 5_000_000,
  status: 'APPROVED',
  createdByName: 'Tự động từ CRM',
  requestedByName: 'Nguyễn Văn Thu',
  decidedByName: 'Kế toán Lan',
  decidedAt: '2026-11-21T02:00:00.000Z',
  decisionNote: null,
  officialCode: 'PT-2611-0001',
  posted: true,
  lines: [
    { id: 'l1', lineNo: 1, description: 'Thu tiền đơn DH01', quantity: 1, unitAmount: 3_000_000, total: 3_000_000 },
    { id: 'l2', lineNo: 2, description: 'Thu tiền đơn DH02', quantity: 1, unitAmount: 2_000_000, total: 2_000_000 },
  ],
  events: [
    { id: 'e1', action: 'CREATED', actorId: null, actorName: 'Tự động từ CRM', note: null, createdAt: '2026-11-20T01:00:00.000Z' },
    { id: 'e2', action: 'APPROVED', actorId: 'kt1', actorName: 'Kế toán Lan', note: null, createdAt: '2026-11-21T02:00:00.000Z' },
  ],
  source: { status: 'POSTED', requestedByName: 'Nguyễn Văn Thu' },
  ...patch,
});

const reply = (status: number, body: unknown = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

beforeEach(() => jest.clearAllMocks());

describe('FinanceVoucherDialog', () => {
  it('hiện số phiếu, ngày, số tiền, quỹ, đối tượng, trạng thái, người lập, người đề nghị, người ghi sổ, dòng chi tiết và link sang Tài chính', async () => {
    mockAuthFetch.mockResolvedValue(reply(200, voucher()));
    const onClose = jest.fn();
    render(<FinanceVoucherDialog voucherId="v1" voucherCode="PT-2611-0001" onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: 'Phiếu thu PT-2611-0001' });
    expect(mockAuthFetch).toHaveBeenCalledWith('/api/finance/v1/vouchers/v1');
    await waitFor(() => expect(dialog.textContent).toContain('Đã ghi sổ'));
    for (const text of [
      'PT-2611-0001',
      '20/11/2026',
      '5.000.000',
      'Quỹ tiền mặt',
      'Công ty A',
      'Thu tiền lần thu TT-0001',
      'Tự động từ CRM',
      'Nguyễn Văn Thu',
      'Người ghi sổ',
      'Kế toán Lan',
      'Thu tiền đơn DH01',
      'Thu tiền đơn DH02',
    ])
      expect(dialog.textContent).toContain(text);
    const link = within(dialog).getByRole('link', { name: /Mở trong Tài chính/ });
    expect(link.getAttribute('href')).toBe('/modules/finance/receipts/v1');
    expect(link.getAttribute('target')).toBe('_blank');
    // Chỉ xem: không có nút lưu; Esc đóng ngay.
    expect(within(dialog).queryByRole('button', { name: 'Lưu' })).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('bị trả lại: trạng thái "Bị trả lại", người trả lại và lý do', async () => {
    mockAuthFetch.mockResolvedValue(
      reply(
        200,
        voucher({
          status: 'DRAFT',
          posted: false,
          officialCode: null,
          code: 'NHAP_PT_2611_0001',
          decidedByName: null,
          decidedAt: null,
          source: { status: 'RETURNED', requestedByName: 'Nguyễn Văn Thu' },
          events: [{ id: 'e3', action: 'RETURNED', actorId: 'kt1', actorName: 'Kế toán Lan', note: 'Sai số tài khoản', createdAt: '2026-11-21T03:00:00.000Z' }],
        }),
      ),
    );
    render(<FinanceVoucherDialog voucherId="v1" voucherCode="NHAP_PT_2611_0001" onClose={jest.fn()} />);
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(dialog.textContent).toContain('Bị trả lại'));
    expect(dialog.textContent).toContain('Người trả lại');
    expect(dialog.textContent).toContain('Lý do trả lại');
    expect(dialog.textContent).toContain('Sai số tài khoản');
  });

  it('403: "Bạn không có quyền xem phiếu này", không có link sang Tài chính', async () => {
    mockAuthFetch.mockResolvedValue(reply(403, { message: 'Bạn không có quyền với loại phiếu này.' }));
    render(<FinanceVoucherDialog voucherId="v1" voucherCode="PT-2611-0001" onClose={jest.fn()} />);
    expect(await screen.findByText('Bạn không có quyền xem phiếu này.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Mở trong Tài chính/ })).toBeNull();
  });

  it('404: "Phiếu đã bị xoá", không có link sang Tài chính', async () => {
    mockAuthFetch.mockResolvedValue(reply(404, { message: 'Không tìm thấy phiếu.' }));
    render(<FinanceVoucherDialog voucherId="v1" voucherCode="PT-2611-0001" onClose={jest.fn()} />);
    expect(await screen.findByText('Phiếu đã bị xoá.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Mở trong Tài chính/ })).toBeNull();
  });

  it('lỗi khác: hiện lỗi và Thử lại tải lại phiếu', async () => {
    mockAuthFetch.mockResolvedValueOnce(reply(503, { message: 'Tài chính đang bảo trì.' })).mockResolvedValueOnce(reply(200, voucher()));
    render(<FinanceVoucherDialog voucherId="v1" voucherCode="PT-2611-0001" onClose={jest.fn()} />);
    expect(await screen.findByText('Tài chính đang bảo trì.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Thử lại/ }));
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('Đã ghi sổ'));
    expect(mockAuthFetch).toHaveBeenCalledTimes(2);
  });
});

describe('financeVoucherState', () => {
  it('ánh xạ trạng thái phiếu và nguồn về chờ ghi sổ / đã ghi sổ / bị trả lại / đã đảo / đã huỷ', () => {
    expect(financeVoucherState(voucher({ status: 'DRAFT', posted: false, source: { status: 'OPEN' } }))).toBe('PENDING');
    expect(financeVoucherState(voucher())).toBe('POSTED');
    expect(financeVoucherState(voucher({ status: 'DRAFT', posted: false, source: { status: 'RETURNED' } }))).toBe('RETURNED');
    expect(financeVoucherState(voucher({ status: 'CANCELLED', posted: false, source: { status: 'REVERSED' } }))).toBe('REVERSED');
    expect(financeVoucherState(voucher({ status: 'CANCELLED', posted: false, officialCode: null, events: [], source: { status: 'CLOSED' } }))).toBe('CANCELLED');
    expect(financeVoucherState(voucher({ status: 'DRAFT', posted: false, officialCode: null, source: { status: 'CLOSED' } }))).toBe('CANCELLED');
  });

  it('đã đảo: người ghi sổ và người đảo kèm thời điểm', () => {
    const reversed = voucher({
      status: 'CANCELLED',
      posted: false,
      source: { status: 'REVERSED' },
      events: [
        { id: 'e2', action: 'APPROVED', actorId: 'kt1', actorName: 'Kế toán Lan', note: null, createdAt: '2026-11-21T02:00:00.000Z' },
        { id: 'e4', action: 'REVERSED', actorId: 'kt2', actorName: 'Kế toán Minh', note: 'Khách huỷ', createdAt: '2026-11-22T02:00:00.000Z' },
      ],
    });
    expect(financeVoucherDecisions(reversed)).toEqual([
      { label: 'Người ghi sổ', actorName: 'Kế toán Lan', at: '2026-11-21T02:00:00.000Z', note: null },
      { label: 'Người đảo', actorName: 'Kế toán Minh', at: '2026-11-22T02:00:00.000Z', note: 'Khách huỷ' },
    ]);
  });
});
