/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ConnectCrmDashboard, ConnectErpCard as ErpCardData, ConnectOrderDetail, ConnectOrderListResponse, ConnectOrderSummary } from '@enterprise-platform/contracts-connect';
import { CrmCustomerDashboard, dueText, formatMillions, stageText } from './crm-dashboard';
import { CustomerOrdersTab } from './customer-orders';
import { ConnectErpCard } from './erp-card';
import { hashQueryBeforeCaret } from './erp-ref-picker';

jest.mock('./crm-api', () => ({
  customerCrmApi: { orders: jest.fn(), order: jest.fn(), orderChat: jest.fn(), documentUrl: jest.fn(), ackTerm: jest.fn(), promotionPrefs: jest.fn(), setPromotionPrefs: jest.fn() },
  staffCrmApi: { dashboard: jest.fn(), projects: jest.fn(), saveNotice: jest.fn(), orderChat: jest.fn() },
  erpCardApi: () => ({ refs: jest.fn(), send: jest.fn(), action: jest.fn() }),
}));
const { customerCrmApi, staffCrmApi } = require('./crm-api') as { customerCrmApi: Record<string, jest.Mock>; staffCrmApi: Record<string, jest.Mock> };

const orderCard: ErpCardData = {
  source: 'crm.order', recordId: 'o1', code: 'DH2600042', title: 'Linh kiện thay thế (12 mục)', icon: 'package', lines: ['12 mặt hàng · 45.600.000đ'],
  status: { label: 'Trạng thái: Đang giao', tone: 'info' }, progressPercent: 80, stages: [], actions: [], links: { customerPath: '/savina/don-hang/o1', staffPath: '/customers?crm=c1&order=o1' },
  resolved: null, accent: 'default', updatedAt: '2026-12-23T00:00:00.000Z',
};

const invoiceCard: ErpCardData = {
  source: 'crm.payment_term', recordId: 't1', code: 'HD2600047 · Đợt 2', title: 'Thanh toán đợt 2', icon: 'receipt', lines: ['45.600.000đ', 'Theo ngày · hạn 30/12'],
  status: { label: 'Chờ xác nhận', tone: 'warning' },
  actions: [
    { id: 'confirm', label: 'Xác nhận', style: 'primary', audience: 'customer', requiresPermission: 'documents.approve' },
    { id: 'request_change', label: 'Yêu cầu chỉnh sửa', style: 'secondary', audience: 'customer', requiresPermission: 'documents.approve', needsNote: true },
  ],
  links: { customerPath: null, staffPath: null }, resolved: null, accent: 'default', updatedAt: '2026-12-23T00:00:00.000Z',
};

describe('ConnectErpCard (thẻ ERP dùng chung hai phía)', () => {
  it('thẻ đơn kiểu thẻ ERP: ô icon + mã, nhãn trạng thái ở đầu thẻ (bỏ tiền tố "Trạng thái:"), dòng mặt hàng · tiền, nút "Xem chi tiết · Theo dõi" mở đường dẫn của phía đang xem', () => {
    const onOpen = jest.fn();
    render(<ConnectErpCard card={orderCard} side="customer" onOpen={onOpen} />);
    expect(screen.getByText('DH2600042')).toBeTruthy();
    expect(screen.getByText('12 mặt hàng · 45.600.000đ')).toBeTruthy();
    const chip = screen.getByText('Đang giao');
    expect(chip.getAttribute('title')).toBe('Trạng thái: Đang giao');
    expect(screen.getByRole('progressbar', { name: 'Tiến độ' }).getAttribute('aria-valuenow')).toBe('80');
    fireEvent.click(screen.getByRole('button', { name: 'Xem chi tiết · Theo dõi' }));
    expect(onOpen).toHaveBeenCalledWith('/savina/don-hang/o1');
  });

  it('"hoá đơn": mã + dòng phụ "45.600.000đ", nút chính "Xác nhận" và nút phụ "Yêu cầu chỉnh sửa"; thiếu quyền phê duyệt thì nút bị khoá; nhân viên không thấy nút của khách', async () => {
    const onAction = jest.fn().mockResolvedValue(undefined);
    const { rerender } = render(<ConnectErpCard card={invoiceCard} side="customer" portalPermissions={['chat', 'orders.view']} onAction={onAction} />);
    expect(screen.getByText('HD2600047 · Đợt 2')).toBeTruthy();
    expect(screen.getByText('45.600.000đ', { exact: false })).toBeTruthy();
    const confirm = screen.getByRole('button', { name: 'Xác nhận' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(confirm.className).toContain('btnPrimary');
    rerender(<ConnectErpCard card={invoiceCard} side="customer" portalPermissions={['chat', 'orders.view', 'documents.approve']} onAction={onAction} />);
    fireEvent.click(screen.getByRole('button', { name: 'Yêu cầu chỉnh sửa' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Ghi chú: Yêu cầu chỉnh sửa' }), { target: { value: 'Sai MST' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    await waitFor(() => expect(onAction).toHaveBeenCalledWith('request_change', 'Sai MST'));
    rerender(<ConnectErpCard card={invoiceCard} side="staff" onAction={onAction} />);
    expect(screen.queryByRole('button', { name: 'Xác nhận' })).toBeNull();
  });

  it('thẻ đã chốt: hiện người chốt, không còn nút', () => {
    render(<ConnectErpCard card={{ ...invoiceCard, actions: [], resolved: { actionId: 'confirm', label: 'Xác nhận', byName: 'Anh Hùng', at: '2026-12-23T03:00:00.000Z' } }} side="customer" onAction={jest.fn()} />);
    expect(screen.getByText(/Xác nhận · Anh Hùng/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Xác nhận' })).toBeNull();
  });

  it('gõ # trước con trỏ mới mở gợi ý', () => {
    expect(hashQueryBeforeCaret('Cho mình xin #DH26', 18)).toEqual({ start: 13, query: 'DH26' });
    expect(hashQueryBeforeCaret('#', 1)).toEqual({ start: 0, query: '' });
    expect(hashQueryBeforeCaret('màu#1', 5)).toBeNull();
    expect(hashQueryBeforeCaret('#DH26 xong', 10)).toBeNull();
  });
});

function summary(over: Partial<ConnectOrderSummary> = {}): ConnectOrderSummary {
  return {
    id: 'o45', code: 'SO-1045', title: 'Khuôn mẫu M-77', status: 'CONFIRMED', statusLabel: 'Đã xác nhận', stage: 'in_progress', stageLabel: 'Đang thực hiện', tone: 'danger', progressPercent: 55,
    late: true, lateDays: 2, orderDate: '2026-12-05', expectedDeliveryDate: '2026-12-20', nextDeliveryDate: null, deliveredAt: null, totalAmount: 120_000_000, outstanding: 84_000_000, paidPercent: 30,
    contract: { id: 'c', code: 'HĐ-26/050', status: 'ACTIVE', statusLabel: 'Đã ký', signed: true, signedDate: '2026-12-06' }, ownerName: 'Lan', delay: { lateDays: 2, revisedDate: '2026-12-28', reason: 'chờ phôi thép nhập về' },
    customerActions: ['pay_term'], summaryLine: '55% · Trễ 2 ngày · Giao mới dự kiến 28/12', closed: false, deliveredRatio: 0, projectId: null, updatedAt: '', chat: { conversationId: 'g1', unread: 3 }, ...over,
  };
}

describe('CustomerOrdersTab (mẫu màn 25–27)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('danh sách: bốn ô đúng nhãn, thẻ đơn có nhãn TRỄ, hợp đồng đã ký, số tin chưa đọc', async () => {
    const list: ConnectOrderListResponse = { state: 'ok', companyName: 'Cty Minh Phát', kpis: { total: 5, inProgress: 3, late: 1, needsAction: 2 }, orders: [summary()] };
    customerCrmApi.orders.mockResolvedValue(list);
    render(<CustomerOrdersTab />);
    expect(await screen.findByText('Đơn hàng của tôi')).toBeTruthy();
    for (const label of ['Tổng đơn', 'Đang thực hiện', 'Trễ hạn', 'Cần bạn xử lý']) expect(screen.getByRole('button', { name: new RegExp(`^\\d+\\s*${label}$`) })).toBeTruthy();
    expect(screen.getByText('Đang thực hiện · TRỄ 2 ngày')).toBeTruthy();
    expect(screen.getByText('HĐ-26/050 Đã ký')).toBeTruthy();
    expect(screen.getByText('3 tin')).toBeTruthy();
  });

  it('chưa gắn CRM: báo rõ, không có dữ liệu', async () => {
    customerCrmApi.orders.mockResolvedValue({ state: 'not_linked', companyName: null, kpis: { total: 0, inProgress: 0, late: 0, needsAction: 0 }, orders: [] });
    render(<CustomerOrdersTab />);
    expect(await screen.findByText(/chưa gắn tài khoản của bạn với hồ sơ khách hàng/)).toBeTruthy();
  });

  it('chi tiết: hộp trễ hạn, 4 tab, [Hỏi nhà máy] mở chat của đơn', async () => {
    const detail: ConnectOrderDetail = {
      ...summary(),
      timeline: [
        { key: 'ordered', label: 'Đặt hàng', date: '2026-12-05', planned: false, state: 'done', note: 'Khách xác nhận báo giá' },
        { key: 'fulfil', label: 'Thực hiện đơn hàng', date: null, planned: false, state: 'current', note: null, progressPercent: 55, substeps: [{ label: 'Xác nhận đơn', state: 'done' }] },
        { key: 'delivery', label: 'Giao hàng', date: '2026-12-28', planned: true, state: 'todo', note: null },
      ],
      contractDetail: null, documents: [], payment: { total: 120_000_000, paid: 36_000_000, outstanding: 84_000_000, paidPercent: 30, terms: [] }, deliveries: [], lines: [], acks: [], canApprove: false,
    };
    customerCrmApi.order.mockResolvedValue(detail);
    customerCrmApi.orderChat.mockResolvedValue({ conversationId: 'g9' });
    const onOpenConversation = jest.fn();
    render(<CustomerOrdersTab initialOrderId="o45" onOpenConversation={onOpenConversation} />);
    expect(await screen.findByText(/Trễ 2 ngày so với kế hoạch/)).toBeTruthy();
    expect(screen.getByText(/Lý do: chờ phôi thép nhập về\. Phụ trách: Lan/)).toBeTruthy();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Tiến độ', 'Hợp đồng', 'Chứng từ', 'Thanh toán']);
    expect(screen.getByText('✔ Xác nhận đơn · ◉ Đang thực hiện')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '[Hỏi nhà máy]' }));
    await waitFor(() => expect(onOpenConversation).toHaveBeenCalledWith('g9'));
    fireEvent.click(screen.getByRole('tab', { name: 'Thanh toán' }));
    expect(screen.getByText('Đã thanh toán 30% · Còn phải trả 84.000.000đ')).toBeTruthy();
  });
});

describe('Bảng điều khiển đa đơn (mẫu màn 28)', () => {
  it('chữ của các cột', () => {
    expect(formatMillions(412_000_000)).toBe('412 triệu');
    expect(stageText({ stage: 'in_progress', late: true, closed: false })).toBe('Đang thực hiện · TRỄ');
    expect(stageText({ stage: 'awaiting_contract', late: false, closed: false })).toBe('Chờ ký HĐ');
    expect(dueText({ deliveredAt: '2026-12-10T03:00:00.000Z', expectedDeliveryDate: null, nextDeliveryDate: null, delay: null, late: false, lateDays: 0, closed: true })).toEqual({ text: '10/12 ✔', late: false });
    expect(dueText({ deliveredAt: null, expectedDeliveryDate: '2026-12-20', nextDeliveryDate: null, delay: { lateDays: 2, revisedDate: '2026-12-28', reason: null }, late: true, lateDays: 2, closed: false })).toEqual({ text: '28/12 (+2)', late: true });
  });

  it('đầu bảng, cột, ô cảnh báo / việc cần làm / hoạt động, Kanban', async () => {
    const board: ConnectCrmDashboard = {
      customer: { id: 'c1', code: 'KH0123', name: 'Cty Minh Phát' }, orderCount: 1, totalValue: 120_000_000, receivableBalance: 84_000_000,
      orders: [{ ...summary(), ownerUserId: 'u1' }], alerts: [{ orderId: 'o45', code: 'SO-1045', text: 'SO-1045 trễ 2 ngày – chờ phôi thép (đã báo khách)', tone: 'danger' }],
      todos: [{ orderId: 'o45', text: 'Nhắc khách ký HĐ-26/055 (SO-1051)', at: null }], activity: [{ orderId: 'o45', text: 'Khách nhắn về SO-1045 💬', at: new Date().toISOString() }],
      people: [{ userId: 'u1', name: 'Lan' }], mainConversationId: 'main', orderChats: {},
    };
    staffCrmApi.dashboard.mockResolvedValue(board);
    const onOpenConversation = jest.fn();
    render(<CrmCustomerDashboard crmCustomerId="c1" onOpenConversation={onOpenConversation} />);
    expect(await screen.findByText('Cty Minh Phát (KH0123) · 1 đơn · Tổng giá trị 120 triệu')).toBeTruthy();
    for (const title of ['Mã đơn', 'Nội dung', 'Hợp đồng', 'Giá trị', 'Giai đoạn', 'Tiến độ', 'Hạn giao', 'Công nợ', 'Phụ trách']) expect(screen.getAllByText(title).length).toBeGreaterThan(0);
    expect(screen.getByText('Cảnh báo (1)')).toBeTruthy();
    expect(screen.getByText('Việc cần làm hôm nay')).toBeTruthy();
    expect(screen.getByText('Hoạt động gần đây')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(onOpenConversation).toHaveBeenCalledWith('main');
    fireEvent.click(screen.getByRole('button', { name: 'Kanban' }));
    expect(screen.getByLabelText('Đang thực hiện')).toBeTruthy();
  });
});
