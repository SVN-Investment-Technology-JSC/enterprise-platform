/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, type CrmCapabilities, type DeliveryPlan, type SalesOrderDetail, type SalesOrderLine } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { OrderDetail } from './order-detail';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('antd', () => ({ Table: () => null, Dropdown: ({ children }: { children: ReactNode }) => <>{children}</> }));

const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock('@enterprise-platform/shared-ui', () => ({
  SearchableSelect: ({ value, placeholder }: { value: string; placeholder?: string }) => <div data-select-value={value} data-placeholder={placeholder} />,
  // Hộp hỏi lại: hiện nút xác nhận ngay cạnh nút mở để bấm thẳng.
  Popconfirm: ({ children, okText, onConfirm }: { children: ReactNode; okText: string; onConfirm: () => void }) => (
    <>
      {children}
      <button type="button" onClick={onConfirm}>
        {`Đồng ý: ${okText}`}
      </button>
    </>
  ),
  VnNumberInput: ({ value, onChange, 'aria-label': label }: { value: string; onChange: (value: string) => void; 'aria-label'?: string }) => (
    <input aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} />
  ),
  formatDateTime: (value: string) => value,
  toast: { success: (...args: unknown[]) => mockToast.success(...args), error: (...args: unknown[]) => mockToast.error(...args) },
}));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({
  DatePickerInput: ({ value, 'aria-label': label }: { value?: string; 'aria-label'?: string }) => <input aria-label={label} value={value ?? ''} readOnly />,
}));
jest.mock('../components/warehouse-select', () => ({ WarehouseSelect: () => null }));
jest.mock('../components/material-picker', () => ({ MaterialPickerDialog: () => null }));
jest.mock('../documents', () => ({ DocumentsPanel: () => null }));
jest.mock('../receivables/order-receivable-panel', () => ({ OrderCreditCallout: () => null, OrderReceivableCard: () => null }));
jest.mock('./order-info-note', () => ({ OrderInfoNote: () => null }));

const mockApi = {
  getOrder: jest.fn(),
  orderAction: jest.fn(),
  requestIssueAll: jest.fn(),
  deliveryAction: jest.fn(),
  listPriceLists: jest.fn(),
  loadMaterialStock: jest.fn(),
  loadWarehouses: jest.fn(),
};
jest.mock('../crm-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message || fallback,
  ...Object.fromEntries(
    ['getOrder', 'orderAction', 'requestIssueAll', 'deliveryAction', 'listPriceLists', 'loadMaterialStock', 'loadWarehouses'].map((name) => [
      name,
      (...args: unknown[]) => mockApi[name as keyof typeof mockApi](...args),
    ]),
  ),
}));

const mockContext: { capabilities: CrmCapabilities; people: []; canAccessInventory: boolean } = {
  capabilities: { ...CRM_NO_CAPABILITIES, canWriteOrder: true },
  people: [],
  canAccessInventory: true,
};
jest.mock('../crm-context', () => ({
  ...jest.requireActual('../crm-context'),
  useCrm: () => mockContext,
}));

const stockLine = (patch: Partial<SalesOrderLine> = {}): SalesOrderLine =>
  ({
    id: 'l1',
    lineNo: 1,
    materialId: 'm1',
    materialCode: 'VT-01',
    materialName: 'Cáp',
    unit: 'Cái',
    materialKind: 'STOCK',
    quantity: 10,
    plannedQuantity: 0,
    deliveredQuantity: 0,
    reservedQuantity: 10,
    reservationStatus: 'HELD',
    warehouseCode: 'KHO-2',
    serials: [],
    ...patch,
  }) as SalesOrderLine;

const delivery = (patch: Partial<DeliveryPlan> = {}): DeliveryPlan => ({
  id: 'd1',
  code: 'DH2600001-01',
  seq: 1,
  plannedDate: '2026-11-20',
  warehouseCode: 'KHO-2',
  address: null,
  note: null,
  status: 'REQUESTED',
  issueDocumentId: 'doc-1',
  issueDocumentCode: 'PX001',
  requestedAt: '2026-11-18T03:00:00Z',
  issuedAt: null,
  late: false,
  lines: [],
  ...patch,
});

const order = (patch: Partial<SalesOrderDetail> = {}): SalesOrderDetail =>
  ({
    id: 'o1',
    code: 'DH2600001',
    source: 'DIRECT',
    customerId: 'c1',
    customerCode: 'KH001',
    customerName: 'Công ty A',
    contractId: null,
    quoteId: null,
    status: 'CONFIRMED',
    orderDate: '2026-11-01',
    expectedDeliveryDate: null,
    totalAmount: 0,
    ownerUserId: 'u1',
    late: false,
    updatedAt: '2026-11-01T00:00:00Z',
    warehouseCode: 'KHO-1',
    deliveryAddress: null,
    priceDate: '2026-11-01',
    priceListId: 'pl',
    priceListName: 'Bảng giá',
    shipping: { amount: 0, vatRate: 0 },
    totals: { netAmount: 0, shippingAmount: 0, vatAmount: 0, totalAmount: 0 },
    revision: 4,
    lines: [stockLine()],
    deliveries: [],
    history: [],
    createdAt: '2026-11-01T00:00:00Z',
    ...patch,
  }) as SalesOrderDetail;

const renderDetail = () =>
  render(<OrderDetail orderId="o1" onBack={jest.fn()} onOpenCustomer={jest.fn()} onOpenContract={jest.fn()} onOpenQuote={jest.fn()} />);

beforeEach(() => {
  jest.clearAllMocks();
  mockContext.canAccessInventory = true;
  mockApi.listPriceLists.mockResolvedValue([]);
  mockApi.loadMaterialStock.mockResolvedValue([]);
  mockApi.loadWarehouses.mockResolvedValue([]);
});

describe('Yêu cầu xuất kho toàn bộ (PA1)', () => {
  it('đơn đã xác nhận còn hàng: nút chính mở hộp tóm tắt theo kho; gửi thì báo số đợt đã gửi', async () => {
    mockApi.getOrder.mockResolvedValue(order());
    mockApi.requestIssueAll.mockResolvedValue({
      order: order({ status: 'DELIVERING', revision: 6 }),
      requested: [{ deliveryId: 'n1', deliveryCode: 'DH2600001-01', warehouseCode: 'KHO-2', documentCode: 'PX001' }],
      failed: [],
    });
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: /Yêu cầu xuất kho toàn bộ/ }));
    const dialog = screen.getByRole('dialog', { name: 'Yêu cầu xuất kho toàn bộ?' });
    expect(within(dialog).getByRole('list', { name: 'Phiếu yêu cầu xuất gửi Kho' }).textContent).toContain('Kho KHO-2: 1 dòng, 10 đơn vị');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Gửi Kho' }));
    await waitFor(() => expect(mockApi.requestIssueAll).toHaveBeenCalledWith('o1', { revision: 4 }));
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(expect.stringContaining('Đã gửi Kho 1 đợt')));
    // Đơn đã gửi Kho mà chưa xuất gì: nhãn trạng thái là "Chờ kho xuất".
    expect(screen.getAllByText('Chờ kho xuất').length).toBeGreaterThan(0);
  });

  it('một số đợt gửi lỗi: báo đợt lỗi và nhắc bấm lại; lỗi kiểm phần giữ hiện ngay trong hộp', async () => {
    mockApi.getOrder.mockResolvedValue(order());
    mockApi.requestIssueAll.mockResolvedValueOnce({
      order: order({ revision: 6 }),
      requested: [],
      failed: [{ deliveryId: 'n1', deliveryCode: 'DH2600001-01', warehouseCode: 'KHO-2', code: 'INVENTORY_UNAVAILABLE', message: 'Không kết nối được Kho.' }],
    });
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: /Yêu cầu xuất kho toàn bộ/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Gửi Kho' }));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining('1 đợt chưa gửi được (DH2600001-01: Không kết nối được Kho.)')));

    mockApi.requestIssueAll.mockRejectedValueOnce(new Error('Dòng 1 (VT-01): phần giữ hàng đã hết hạn ở Kho.'));
    fireEvent.click(screen.getByRole('button', { name: /Yêu cầu xuất kho toàn bộ/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Gửi Kho' }));
    expect(await within(screen.getByRole('dialog', { name: 'Yêu cầu xuất kho toàn bộ?' })).findByText(/phần giữ hàng đã hết hạn/)).toBeTruthy();
  });

  it('không còn gì để gửi, hoặc không có quyền ghi đơn: không có nút', async () => {
    mockApi.getOrder.mockResolvedValue(order({ status: 'DELIVERING', lines: [stockLine({ plannedQuantity: 10 })], deliveries: [delivery()] }));
    renderDetail();
    await screen.findByText('Dòng hàng');
    expect(screen.queryByRole('button', { name: /Yêu cầu xuất kho toàn bộ/ })).toBeNull();
  });

  it('xác nhận đơn: hỏi lại bằng Popconfirm, một lần bấm; server tự gửi phiếu nên giao diện không gọi yêu cầu xuất', async () => {
    mockApi.getOrder.mockResolvedValue(order({ status: 'DRAFT' }));
    mockApi.orderAction.mockResolvedValue(order({ status: 'CONFIRMED', revision: 6, deliveries: [delivery()] }));
    renderDetail();
    expect(await screen.findByRole('button', { name: 'Xác nhận đơn' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Xác nhận đơn?' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Đồng ý: Xác nhận' }));
    await waitFor(() => expect(mockApi.orderAction).toHaveBeenCalledWith('o1', 'confirm', { revision: 4 }));
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(expect.stringContaining('phiếu yêu cầu xuất đã gửi Kho')));
    expect(mockApi.requestIssueAll).not.toHaveBeenCalled();
  });

  it('xác nhận xong mà phiếu chưa gửi được sang Kho: báo lỗi và nhắc bấm "Yêu cầu xuất kho toàn bộ"', async () => {
    mockApi.getOrder.mockResolvedValue(order({ status: 'DRAFT' }));
    mockApi.orderAction.mockResolvedValue(order({ status: 'CONFIRMED', revision: 5, deliveries: [] }));
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý: Xác nhận' }));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining('chưa gửi được phiếu yêu cầu xuất sang Kho')));
  });

  it('đơn sang Chờ duyệt hạn mức: chưa có phiếu yêu cầu xuất, báo gửi Kho sau khi được duyệt', async () => {
    mockApi.getOrder.mockResolvedValue(order({ status: 'DRAFT' }));
    mockApi.orderAction.mockResolvedValue(order({ status: 'CREDIT_PENDING', revision: 5 }));
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý: Xác nhận' }));
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(expect.stringContaining('gửi Kho sau khi được duyệt')));
    expect(mockApi.requestIssueAll).not.toHaveBeenCalled();
  });
});

describe('Đơn không giữ hàng (Q-01, Q-10)', () => {
  const noReservation = () =>
    order({
      warehouseCode: null,
      lines: [stockLine({ reservedQuantity: 0, reservationStatus: null, warehouseCode: null })],
    });

  it('dòng hàng không có cột kho giữ hàng, cột giữ hàng; thông tin đơn không có kho, hạn giữ', async () => {
    mockApi.getOrder.mockResolvedValue(noReservation());
    renderDetail();
    await screen.findByText('Dòng hàng');
    expect(screen.queryByText('Kho giữ hàng')).toBeNull();
    expect(screen.queryByText(/Giữ hàng/)).toBeNull();
    expect(screen.queryByText('Hạn giữ hàng')).toBeNull();
  });

  it('hộp lập đợt giao không có ô chọn kho xuất', async () => {
    mockApi.getOrder.mockResolvedValue(noReservation());
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: /Thêm đợt giao/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Thêm đợt giao' });
    expect(within(dialog).queryByText('Kho xuất')).toBeNull();
    expect(within(dialog).queryByText('Kho giữ hàng')).toBeNull();
  });

  it('tóm tắt yêu cầu xuất toàn bộ: một nhóm gửi Kho, thủ kho chọn kho xuất', async () => {
    mockApi.getOrder.mockResolvedValue(noReservation());
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: /Yêu cầu xuất kho toàn bộ/ }));
    const dialog = screen.getByRole('dialog', { name: 'Yêu cầu xuất kho toàn bộ?' });
    expect(within(dialog).getByRole('list', { name: 'Phiếu yêu cầu xuất gửi Kho' }).textContent).toContain('thủ kho chọn kho xuất');
  });
});

describe('Đợt giao chờ Kho xuất (PA2)', () => {
  it('hiện mã chứng từ thành link sang Kho (người vào được Kho); huỷ yêu cầu xuất gửi cancel-issue', async () => {
    mockApi.getOrder.mockResolvedValue(order({ status: 'DELIVERING', lines: [stockLine({ plannedQuantity: 10 })], deliveries: [delivery()] }));
    mockApi.deliveryAction.mockResolvedValue(order({ status: 'CONFIRMED', revision: 5, deliveries: [delivery({ status: 'PLANNED', issueDocumentId: null, issueDocumentCode: null })] }));
    renderDetail();
    fireEvent.click(await screen.findByText('Giao hàng'));
    const card = screen.getByLabelText('Đợt giao DH2600001-01');
    expect(within(card).getByRole('link', { name: 'PX001' }).getAttribute('href')).toBe('/modules/inventory#stock/movements/doc-1');
    expect(within(card).getAllByText('Chờ kho xuất').length).toBeGreaterThan(0);
    fireEvent.click(within(card).getByRole('button', { name: 'Đồng ý: Huỷ yêu cầu xuất' }));
    await waitFor(() => expect(mockApi.deliveryAction).toHaveBeenCalledWith('o1', 'd1', 'cancel-issue', { revision: 4 }));
  });

  it('không vào được Kho: mã chứng từ là chữ, không có link', async () => {
    mockContext.canAccessInventory = false;
    mockApi.getOrder.mockResolvedValue(order({ status: 'DELIVERING', lines: [stockLine({ plannedQuantity: 10 })], deliveries: [delivery()] }));
    renderDetail();
    fireEvent.click(await screen.findByText('Giao hàng'));
    const card = screen.getByLabelText('Đợt giao DH2600001-01');
    expect(within(card).queryByRole('link')).toBeNull();
    expect(within(card).getByText('PX001')).toBeTruthy();
  });

  it('Kho đã huỷ yêu cầu xuất: đợt về Kế hoạch, nhãn "Kho đã huỷ" kèm ghi chú', async () => {
    const cancelled = delivery({
      status: 'PLANNED',
      issueDocumentId: null,
      issueDocumentCode: null,
      lastIssueCancel: { at: '2026-11-19T03:00:00Z', documentCode: 'PX001', by: 'INVENTORY', actorId: null, reason: null },
    });
    mockApi.getOrder.mockResolvedValue(order({ lines: [stockLine({ plannedQuantity: 10 })], deliveries: [cancelled] }));
    renderDetail();
    fireEvent.click(await screen.findByText('Giao hàng'));
    const card = screen.getByLabelText('Đợt giao DH2600001-01');
    expect(within(card).getAllByText('Kho đã huỷ').length).toBeGreaterThan(0);
    expect(within(card).getByRole('note').textContent).toContain('Kho đã huỷ yêu cầu xuất PX001');
  });
});

describe('Hộp lập đợt giao (A3)', () => {
  it('không điền sẵn kho mặc định của đơn; gợi ý nói đúng: xuất từ kho giữ hàng của dòng', async () => {
    mockApi.getOrder.mockResolvedValue(order());
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: /Thêm đợt giao/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Thêm đợt giao' });
    const select = dialog.querySelector('[data-select-value]');
    expect(select?.getAttribute('data-select-value')).toBe('');
    expect(select?.getAttribute('data-placeholder')).toBe('Theo kho giữ hàng của dòng');
    expect(dialog.querySelector('[title*="Bỏ trống: xuất từ kho giữ hàng của từng dòng"]')).not.toBeNull();
    expect(dialog.textContent).not.toContain('kho của đơn');
  });
});
