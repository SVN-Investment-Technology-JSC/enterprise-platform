/** @jest-environment jsdom */
import { deliverAssistantAction, setAssistantResultSink } from '@enterprise-platform/feature-module-shell';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FinanceApiError, financeFetch, financePost } from '../finance-api';
import { FinanceShell } from '../finance-shell';
import { FinanceAssistantFormPage } from './assistant-form-screen';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/modules/finance/assistant/form',
}));
jest.mock('../finance-api', () => ({ ...jest.requireActual('../finance-api'), financeFetch: jest.fn(), financePost: jest.fn() }));

const postMock = financePost as jest.Mock;
const KEY = 'finance.payment.create';
const DRAFT = {
  content: 'Mua giấy in',
  reasonId: 'r-chi',
  accountId: 'a1',
  allocation: 'p1',
  counterpartyName: 'Cửa hàng An Bình',
  lines: [{ description: 'Giấy A4', unitAmount: '540000' }],
  taxRate: 8,
  invoices: [{ invoiceNo: '0000123', invoiceDate: '2026-12-01', amount: 540000 }],
};

let results: { outcome: string }[];
let sequence = 0;

function deliver(draft: Record<string, unknown>, requestId = `voucher-${++sequence}`) {
  act(() => deliverAssistantAction({ key: KEY, requestId, draft }));
  return requestId;
}

const open = () => render(<FinanceShell><FinanceAssistantFormPage /></FinanceShell>);

beforeEach(() => {
  jest.clearAllMocks();
  results = [];
  setAssistantResultSink((result) => results.push(result));
  const replies: Record<string, unknown> = {
    '/capabilities': {},
    '/catalogs': {
      reasons: [
        { id: 'r-thu', kind: 'RECEIPT', name: 'Thu tiền hàng', isActive: true },
        { id: 'r-chi', kind: 'PAYMENT', name: 'Văn phòng phẩm', isActive: true },
      ],
      counterpartyGroups: [],
    },
    '/accounts': [{ id: 'a1', name: 'Quỹ tiền mặt', accountType: 'CASH', isActive: true, balance: null }],
    '/workspace/projects': { items: [{ id: 'p1', code: 'DA001', name: 'Trạm biến áp', status: 'active' }] },
    '/settings': {},
  };
  (financeFetch as jest.Mock).mockImplementation(async (path: string) => replies[path] ?? { code: 'NHAP_PC_2612_0001' });
});
afterEach(() => setAssistantResultSink(undefined));

it('chỉ có form tạo phiếu, điền sẵn bản nháp; gửi duyệt xong báo về card, không chuyển trang', async () => {
  postMock.mockResolvedValue({ id: 'v1', code: 'NHAP_PC_2612_0001', revision: 1, status: 'DRAFT' });
  open();
  deliver(DRAFT);
  expect(await screen.findByDisplayValue('Mua giấy in')).toBeTruthy();
  expect(screen.queryByText('Dashboard')).toBeNull();
  expect(screen.getByTestId('voucher-total').textContent).toBe('540.000');
  expect(screen.getByLabelText('Số hoá đơn 1').closest('[hidden]')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
  await waitFor(() => expect(results).toHaveLength(1));
  expect(postMock.mock.calls[0][1]).toMatchObject({
    kind: 'PAYMENT',
    content: 'Mua giấy in',
    reasonId: 'r-chi',
    accountId: 'a1',
    counterpartyName: 'Cửa hàng An Bình',
    allocation: { type: 'PROJECT', projectId: 'p1' },
    taxIncluded: true,
    taxRate: 8,
    lines: [{ description: 'Giấy A4', quantity: 1, unitAmount: 540_000, total: 540_000 }],
    invoices: [{ invoiceNo: '0000123', invoiceDate: '2026-12-01', taxCode: null, amount: 540_000 }],
  });
  expect(results[0]).toMatchObject({ outcome: 'saved', id: 'v1', label: 'NHAP_PC_2612_0001', href: '/modules/finance/payments/v1' });
  expect(mockPush).not.toHaveBeenCalled();
});

it('sửa tiếp chỉ đổi các ô có trong bản nháp mới; mã lạ và số tiền có dấu phân cách bị bỏ', async () => {
  postMock.mockResolvedValue({ id: 'v1', code: 'NHAP_PC_2612_0001', revision: 1, status: 'PENDING' });
  open();
  const requestId = deliver({ ...DRAFT, reasonId: 'r-thu', accountId: 'quỹ' });
  fireEvent.change(await screen.findByDisplayValue('Mua giấy in'), { target: { value: 'Mua giấy in tháng 12' } });
  deliver({ counterpartyName: 'Cửa hàng Bình Minh', lines: [{ description: 'Giấy A4', unitAmount: '540.000' }] }, requestId);
  expect(await screen.findByDisplayValue('Cửa hàng Bình Minh')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
  await waitFor(() => expect(postMock).toHaveBeenCalled());
  expect(postMock.mock.calls[0][1]).toMatchObject({ content: 'Mua giấy in tháng 12', reasonId: null, accountId: null, lines: [{ quantity: 1, unitAmount: 0 }] });
  await waitFor(() => expect(results).toHaveLength(1));
});

it('chưa đủ điều kiện gửi duyệt thì ở lại form; đóng form báo đúng là đã lưu nháp hay đã huỷ', async () => {
  postMock
    .mockResolvedValueOnce({ id: 'v1', code: 'NHAP_PC_2612_0001', revision: 1, status: 'DRAFT' })
    .mockRejectedValueOnce(new FinanceApiError('Còn thiếu: Lý do chi.', 422, 'FINANCE_SUBMIT_INVALID'));
  const first = open();
  deliver({ content: 'Mua giấy in' });
  fireEvent.click(await screen.findByRole('button', { name: 'Gửi duyệt' }));
  expect(await screen.findByRole('alert', { name: 'Phiếu còn thiếu thông tin' })).toBeTruthy();
  expect(results).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Hủy bỏ' }));
  expect(results[0]).toMatchObject({ outcome: 'saved', id: 'v1', message: 'Phiếu đã lưu nháp, chưa gửi duyệt.' });
  first.unmount();

  open();
  deliver({ content: 'Mua mực in' });
  fireEvent.click(await screen.findByRole('button', { name: 'Hủy bỏ' }));
  expect(results[1]).toMatchObject({ outcome: 'cancelled' });
});
