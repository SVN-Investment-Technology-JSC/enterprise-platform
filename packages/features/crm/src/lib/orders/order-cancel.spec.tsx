/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, type CrmCapabilities, type DeliveryPlan, type SalesOrderDetail, type SalesOrderLine } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { OrderDetail } from './order-detail';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
// Bảng hiện ô theo cột (để đọc nội dung bảng phiếu nhập trả); menu thao tác hiện thành các nút bấm được.
jest.mock('antd', () => ({
  Table: ({ dataSource, columns, 'aria-label': label }: { dataSource?: Record<string, unknown>[]; columns?: { dataIndex?: string; render?: (value: unknown, row: unknown, index: number) => ReactNode }[]; 'aria-label'?: string }) => (
    <table aria-label={label}>
      <tbody>
        {(dataSource ?? []).map((row, index) => (
          <tr key={index}>
            {(columns ?? []).map((column, cell) => (
              <td key={cell}>{column.render ? column.render(column.dataIndex ? row[column.dataIndex] : undefined, row, index) : String(column.dataIndex ? (row[column.dataIndex] ?? '') : '')}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  ),
  Dropdown: ({ children, menu }: { children: ReactNode; menu?: { items?: { key: string; label?: ReactNode; type?: string }[]; onClick?: (info: { key: string; domEvent: { stopPropagation: () => void } }) => void } }) => (
    <>
      {children}
      {(menu?.items ?? [])
        .filter((item) => item.type !== 'divider')
        .map((item) => (
          <button key={item.key} type="button" onClick={() => menu?.onClick?.({ key: item.key, domEvent: { stopPropagation: () => undefined } })}>
            {item.label}
          </button>
        ))}
    </>
  ),
}));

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

const serviceLine = stockLine({ id: 'l2', lineNo: 2, materialId: 'm2', materialCode: 'DV-01', materialName: 'Lắp đặt', materialKind: 'SERVICE', quantity: 1, unit: 'Lần', lineTotal: 500_000 });

const deliveryLine = (patch: Partial<DeliveryPlan['lines'][number]> = {}): DeliveryPlan['lines'][number] => ({
  id: 'dl1',
  orderLineId: 'l1',
  lineNo: 1,
  materialId: 'm1',
  materialCode: 'VT-01',
  materialName: 'Cáp',
  unit: 'Cái',
  materialKind: 'STOCK',
  plannedQuantity: 10,
  deliveredQuantity: 10,
  actualCost: 0,
  serials: ['S1', 'S2'],
  ...patch,
});

/** Đơn đã giao đủ: một đợt đã xuất (10 cáp, 1 lần lắp đặt), đã thu một phần. */
const deliveredOrder = (patch: Partial<SalesOrderDetail> = {}) =>
  order({
    status: 'DELIVERED',
    lines: [stockLine({ deliveredQuantity: 10, plannedQuantity: 10, lineTotal: 11_000_000 }), serviceLine],
    deliveries: [
      delivery({
        status: 'ISSUED',
        issuedAt: '2026-11-19T03:00:00Z',
        lines: [deliveryLine(), deliveryLine({ id: 'dl2', orderLineId: 'l2', lineNo: 2, materialCode: 'DV-01', materialName: 'Lắp đặt', unit: 'Lần', materialKind: 'SERVICE', plannedQuantity: 1, deliveredQuantity: 1, serials: [] })],
      }),
    ],
    receivable: { debited: 11_500_000, collected: 2_000_000, adjusted: 0, outstanding: 9_500_000 },
    ...patch,
  });

beforeEach(() => {
  jest.clearAllMocks();
  mockContext.canAccessInventory = true;
  mockContext.capabilities = { ...CRM_NO_CAPABILITIES, canWriteOrder: true };
  mockApi.listPriceLists.mockResolvedValue([]);
  mockApi.loadMaterialStock.mockResolvedValue([]);
  mockApi.loadWarehouses.mockResolvedValue([]);
});

describe('Huỷ đơn đã xuất kho và yêu cầu nhập trả', () => {
  it('quản lý: hộp "Huỷ đơn và yêu cầu nhập trả" liệt kê phiếu nhập trả, dịch vụ giữ công nợ, bút đảo, số đã thu; gửi confirmReturn', async () => {
    mockContext.capabilities = { ...CRM_NO_CAPABILITIES, canWriteOrder: true, canCancelShippedOrder: true };
    mockApi.getOrder.mockResolvedValue(deliveredOrder());
    mockApi.orderAction.mockResolvedValue(deliveredOrder({ status: 'CANCELLED', revision: 5 }));
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Huỷ đơn' }));
    const dialog = screen.getByRole('dialog', { name: 'Huỷ đơn và yêu cầu nhập trả' });
    const table = within(dialog).getByLabelText('Phiếu nhập trả sẽ tạo');
    expect(table.textContent).toContain('DH2600001-01');
    expect(table.textContent).toContain('PX001');
    expect(table.textContent).toContain('Cáp');
    expect(table.textContent).toContain('10 Cái');
    expect(table.textContent).toContain('S1, S2');
    expect(table.textContent).not.toContain('Lắp đặt');
    expect(within(dialog).getByLabelText('Việc sẽ làm khi huỷ đơn').textContent).toContain('Dịch vụ đã giao giữ nguyên công nợ: Lắp đặt 1 Lần');
    const receivable = within(dialog).getByLabelText('Ảnh hưởng công nợ').textContent ?? '';
    expect(receivable).toContain('11.000.000');
    expect(receivable).toContain('Đơn đã thu 2.000.000');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Khách trả hàng' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Huỷ đơn và yêu cầu nhập trả' }));
    await waitFor(() =>
      expect(mockApi.orderAction).toHaveBeenCalledWith('o1', 'cancel', { revision: 4, reason: 'Khách trả hàng', confirmReturn: true }),
    );
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(expect.stringContaining('yêu cầu Kho nhập trả 1 đợt')));
  });

  it('người ghi đơn thường: đơn có hàng đã xuất thì không có nút huỷ', async () => {
    mockApi.getOrder.mockResolvedValue(deliveredOrder({ status: 'PARTIAL' }));
    renderDetail();
    await screen.findByText('Dòng hàng');
    expect(screen.queryByRole('button', { name: 'Huỷ đơn' })).toBeNull();
  });

  it('đơn chưa xuất gì: hộp huỷ thường, đợt chờ Kho được ghi chú tự lập phiếu nhập trả nếu Kho đã ghi sổ; không gửi confirmReturn', async () => {
    mockApi.getOrder.mockResolvedValue(order({ status: 'DELIVERING', lines: [stockLine({ plannedQuantity: 10 })], deliveries: [delivery()] }));
    mockApi.orderAction.mockResolvedValue(order({ status: 'CANCELLED', revision: 5 }));
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Huỷ đơn' }));
    const dialog = screen.getByRole('dialog', { name: 'Huỷ đơn bán' });
    expect(within(dialog).getByLabelText('Việc sẽ làm khi huỷ đơn').textContent).toContain('Huỷ yêu cầu xuất đang chờ Kho: DH2600001-01 (PX001)');
    expect(dialog.textContent).toContain('hệ thống tự tạo phiếu nhập trả');
    expect(within(dialog).queryByLabelText('Phiếu nhập trả sẽ tạo')).toBeNull();
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Khách đổi ý' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Huỷ đơn' }));
    await waitFor(() => expect(mockApi.orderAction).toHaveBeenCalledWith('o1', 'cancel', { revision: 4, reason: 'Khách đổi ý' }));
  });

  it('đợt của đơn đã huỷ: nhãn và ghi chú nhập trả; nhập trả một phần thì quản lý có nút "Yêu cầu nhập trả phần còn lại"', async () => {
    mockContext.capabilities = { ...CRM_NO_CAPABILITIES, canWriteOrder: true, canCancelShippedOrder: true };
    const partial = delivery({
      status: 'ISSUED',
      returnStatus: 'POSTED',
      returnDocumentId: 'ret-1',
      returnDocumentCode: 'PN001',
      lines: [deliveryLine({ deliveredQuantity: 4, serials: [] })],
    });
    mockApi.getOrder.mockResolvedValue(order({ status: 'CANCELLED', lines: [stockLine({ deliveredQuantity: 4 })], deliveries: [partial] }));
    mockApi.deliveryAction.mockResolvedValue(order({ status: 'CANCELLED', revision: 5, deliveries: [{ ...partial, returnStatus: 'REQUESTED', returnDocumentCode: null }] }));
    renderDetail();
    fireEvent.click(await screen.findByText('Giao hàng'));
    const card = screen.getByLabelText('Đợt giao DH2600001-01');
    expect(within(card).getAllByText('Đã nhập trả một phần').length).toBeGreaterThan(0);
    expect(within(card).getByRole('link', { name: 'PN001' }).getAttribute('href')).toBe('/modules/inventory#stock/movements/ret-1');
    expect(within(card).getByLabelText('Nhập trả đợt DH2600001-01').textContent).toContain('nhập trả một phần');
    fireEvent.click(within(card).getByRole('button', { name: 'Đồng ý: Yêu cầu nhập trả' }));
    await waitFor(() => expect(mockApi.deliveryAction).toHaveBeenCalledWith('o1', 'd1', 'request-return', { revision: 4 }));
    expect(await within(screen.getByLabelText('Đợt giao DH2600001-01')).findAllByText('Chờ nhập trả')).toBeTruthy();
  });

  it('Kho huỷ phiếu nhập trả: nhãn đỏ và ghi chú; người ghi đơn thường không có nút yêu cầu lại', async () => {
    const cancelled = delivery({ status: 'ISSUED', returnStatus: 'CANCELLED', returnDocumentId: 'ret-1', returnDocumentCode: 'PN001', lines: [deliveryLine()] });
    mockApi.getOrder.mockResolvedValue(order({ status: 'CANCELLED', lines: [stockLine({ deliveredQuantity: 10 })], deliveries: [cancelled] }));
    renderDetail();
    fireEvent.click(await screen.findByText('Giao hàng'));
    const card = screen.getByLabelText('Đợt giao DH2600001-01');
    expect(within(card).getAllByText('Kho huỷ phiếu nhập trả').length).toBeGreaterThan(0);
    expect(within(card).getByLabelText('Nhập trả đợt DH2600001-01').textContent).toContain('hàng vẫn ở phía khách');
    expect(within(card).queryByRole('button', { name: /Yêu cầu nhập trả phần còn lại/ })).toBeNull();
  });
});
