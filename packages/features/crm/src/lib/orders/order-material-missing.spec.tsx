/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, type CrmCapabilities, type SalesOrderDetail, type SalesOrderLine } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { OrderDetail } from './order-detail';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
// Bảng antd thay bằng bảng thường vẽ từng ô qua `render` của cột để đọc được nội dung ô.
jest.mock('antd', () => ({
  Dropdown: ({ children }: { children: ReactNode }) => <>{children}</>,
  Table: ({
    columns,
    dataSource,
  }: {
    columns: { key?: string; dataIndex?: string; render?: (value: unknown, row: unknown, index: number) => ReactNode }[];
    dataSource: Record<string, unknown>[];
  }) => (
    <table>
      <tbody>
        {dataSource.map((row, index) => (
          <tr key={String(row['id'])}>
            {columns.map((column, position) => (
              <td key={column.key ?? column.dataIndex ?? position}>
                {column.render ? column.render(column.dataIndex ? row[column.dataIndex] : undefined, row, index) : null}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  ),
}));

const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock('@enterprise-platform/shared-ui', () => ({
  SearchableSelect: () => null,
  Popconfirm: ({ children }: { children: ReactNode }) => <>{children}</>,
  VnNumberInput: ({ value, onChange, 'aria-label': label }: { value: string; onChange: (value: string) => void; 'aria-label'?: string }) => (
    <input aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} />
  ),
  formatDateTime: (value: string) => value,
  toast: { success: (...args: unknown[]) => mockToast.success(...args), error: (...args: unknown[]) => mockToast.error(...args) },
}));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({ DatePickerInput: () => null }));
jest.mock('../components/warehouse-select', () => ({ WarehouseSelect: () => null }));
// Hộp chọn vật tư thay bằng nút trả về sẵn một mặt hàng; ghi lại giá trị điền sẵn.
const mockPicker = jest.fn();
jest.mock('../components/material-picker', () => ({
  MaterialPickerDialog: (props: { title: string; initial?: unknown; onPick: (picked: unknown) => Promise<void> }) => {
    mockPicker(props);
    return (
      <div role="dialog" aria-label={props.title}>
        <button
          type="button"
          onClick={() => void props.onPick({ material: { id: 'm-new', code: 'VT-MOI', unit: 'Cái', kind: 'STOCK' }, quantity: 3, unitPrice: null, vatRate: null, overrideVatRate: null })}
        >
          Chọn VT-MOI
        </button>
      </div>
    );
  },
}));
jest.mock('../documents', () => ({ DocumentsPanel: () => null }));
jest.mock('../receivables/order-receivable-panel', () => ({ OrderCreditCallout: () => null, OrderReceivableCard: () => null }));
jest.mock('./order-info-note', () => ({ OrderInfoNote: () => null }));

const mockApi = {
  getOrder: jest.fn(),
  updateOrder: jest.fn(),
  listPriceLists: jest.fn(),
  loadMaterialStock: jest.fn(),
  loadWarehouses: jest.fn(),
};
jest.mock('../crm-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message || fallback,
  ...Object.fromEntries(
    Object.keys({ getOrder: 1, updateOrder: 1, listPriceLists: 1, loadMaterialStock: 1, loadWarehouses: 1 }).map((name) => [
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

const line = (patch: Partial<SalesOrderLine> = {}): SalesOrderLine =>
  ({
    id: 'l1',
    lineNo: 1,
    materialId: 'm1',
    materialCode: 'VT-01',
    materialName: 'Cáp',
    unit: 'Cái',
    materialKind: 'STOCK',
    quantity: 10,
    unitPrice: 100,
    overrideUnitPrice: null,
    overrideDiscountPercent: null,
    overrideVatRate: null,
    plannedQuantity: 0,
    deliveredQuantity: 0,
    reservedQuantity: 0,
    reservationStatus: null,
    warehouseCode: 'KHO-1',
    serials: [],
    ...patch,
  }) as SalesOrderLine;

const goneLine = (patch: Partial<SalesOrderLine> = {}) =>
  line({ id: 'l2', lineNo: 2, materialId: 'm-gone', materialCode: '22222', materialName: 'Vật tư cũ', quantity: 4, materialMissing: true, ...patch });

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
    status: 'DRAFT',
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
    lines: [line(), goneLine()],
    deliveries: [],
    history: [],
    createdAt: '2026-11-01T00:00:00Z',
    ...patch,
  }) as SalesOrderDetail;

const renderDetail = () =>
  render(<OrderDetail orderId="o1" onBack={jest.fn()} onOpenCustomer={jest.fn()} onOpenContract={jest.fn()} onOpenQuote={jest.fn()} />);

beforeEach(() => {
  jest.clearAllMocks();
  mockContext.capabilities = { ...CRM_NO_CAPABILITIES, canWriteOrder: true };
  mockApi.listPriceLists.mockResolvedValue([]);
  mockApi.loadMaterialStock.mockResolvedValue([]);
  mockApi.loadWarehouses.mockResolvedValue([]);
});

describe('Đơn bán: dòng dùng vật tư đã bị xoá khỏi Kho', () => {
  it('đơn Nháp: cảnh báo đầu trang, nhãn đỏ chỉ ở dòng hỏng, nút "Đổi vật tư" chỉ ở dòng hỏng', async () => {
    mockApi.getOrder.mockResolvedValue(order());
    renderDetail();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      'Có 1 dòng dùng vật tư đã bị xoá khỏi Kho. Đơn này không thể giữ hàng hoặc xuất kho cho các dòng đó. Chọn vật tư thay thế hoặc xoá dòng.',
    );
    expect(alert.textContent).toContain('Dòng 2: 22222');
    // Đơn Nháp sửa được dòng: không cần lời hướng dẫn huỷ đơn.
    expect(alert.textContent).not.toContain('huỷ đơn');
    const panel = screen.getByRole('tabpanel', { name: 'Dòng hàng của đơn' });
    expect(within(panel).getAllByText('Vật tư không còn trong Kho')).toHaveLength(1);
    expect(within(panel).getAllByRole('button', { name: 'Đổi vật tư' })).toHaveLength(1);
  });

  it('đổi vật tư: hộp chọn điền sẵn số lượng cũ, gửi cả đơn với dòng đó đổi sang vật tư mới, giữ dòng khác', async () => {
    mockApi.getOrder.mockResolvedValue(order());
    mockApi.updateOrder.mockResolvedValue(order({ revision: 5, lines: [line()] }));
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Đổi vật tư' }));
    const dialog = screen.getByRole('dialog', { name: 'Đổi vật tư dòng 2' });
    expect(mockPicker.mock.calls.at(-1)?.[0].initial).toMatchObject({ quantity: 4, overridePrice: null });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Chọn VT-MOI' }));
    await waitFor(() => expect(mockApi.updateOrder).toHaveBeenCalledTimes(1));
    const [id, body] = mockApi.updateOrder.mock.calls[0];
    expect(id).toBe('o1');
    expect(body.revision).toBe(4);
    expect(body.lines).toHaveLength(2);
    expect(body.lines[0]).toMatchObject({ materialId: 'm1', quantity: 10 });
    expect(body.lines[1]).toMatchObject({ materialId: 'm-new', quantity: 3, unit: 'Cái', warehouseCode: 'KHO-1' });
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(expect.stringContaining('VT-MOI')));
    // Đơn tải lại không còn dòng hỏng: hết cảnh báo.
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('đơn Nháp lập từ báo giá (khoá dòng): chỉ cảnh báo kèm hướng xử lý, không có nút đổi', async () => {
    mockApi.getOrder.mockResolvedValue(order({ source: 'QUOTE', quoteId: 'q1' }));
    renderDetail();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Đơn lập từ báo giá giữ đúng dòng của báo giá');
    expect(alert.textContent).toContain('huỷ đơn này');
    expect(screen.queryByRole('button', { name: 'Đổi vật tư' })).toBeNull();
    // Nhãn đỏ vẫn hiện.
    expect(screen.getAllByText('Vật tư không còn trong Kho').length).toBeGreaterThan(0);
  });

  it('đơn đã xác nhận: không sửa dòng được nên không có nút; nói rõ huỷ đơn rồi lập đơn mới', async () => {
    mockApi.getOrder.mockResolvedValue(order({ status: 'CONFIRMED' }));
    renderDetail();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Đơn đang "Đã xác nhận" nên không sửa dòng được: huỷ đơn');
    expect(alert.textContent).toContain('lập đơn mới với vật tư thay thế');
    expect(screen.queryByRole('button', { name: 'Đổi vật tư' })).toBeNull();
  });

  it('không có quyền ghi đơn: không có nút đổi, lời nhắc nhờ người có quyền', async () => {
    mockContext.capabilities = { ...CRM_NO_CAPABILITIES, canReadAll: true };
    mockApi.getOrder.mockResolvedValue(order());
    renderDetail();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Bạn không có quyền sửa đơn');
    expect(screen.queryByRole('button', { name: 'Đổi vật tư' })).toBeNull();
  });

  it('mã vẫn còn ở Kho dưới bản ghi khác: hộp chọn tìm sẵn theo mã đó', async () => {
    mockApi.getOrder.mockResolvedValue(order({ lines: [goneLine({ materialCode: 'BO DO', materialCodeInKho: true })] }));
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Đổi vật tư' }));
    expect(mockPicker.mock.calls.at(-1)?.[0].initial).toMatchObject({ search: 'BO DO' });
  });

  it('đơn không có dòng nào hỏng: không có cảnh báo, nhãn, nút', async () => {
    mockApi.getOrder.mockResolvedValue(order({ lines: [line()] }));
    renderDetail();
    await screen.findByRole('tabpanel', { name: 'Dòng hàng của đơn' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Vật tư không còn trong Kho')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Đổi vật tư' })).toBeNull();
  });
});
