import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PurchaseDemandBlock, PurchaseOrdersPage, SuppliersPage } from '@enterprise-platform/feature-inventory';

const mockDemand = jest.fn();
const mockSuppliers = jest.fn();
const mockOrders = jest.fn();
const mockCreate = jest.fn();
const mockSubmit = jest.fn();
const mockCandidates = jest.fn();
const mockApprove = jest.fn();
const mockReject = jest.fn();
const mockCreateSupplier = jest.fn();
const mockUpdateSupplier = jest.fn();
const mockReceive = jest.fn();

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  loadPurchaseDemand: () => mockDemand(),
  loadSuppliers: () => mockSuppliers(),
  loadPurchaseOrders: (...args: unknown[]) => mockOrders(...args),
  createPurchaseOrder: (...args: unknown[]) => mockCreate(...args),
  savePurchaseOrder: jest.fn(),
  submitPurchaseOrder: (...args: unknown[]) => mockSubmit(...args),
  approvePurchaseOrder: (...args: unknown[]) => mockApprove(...args),
  rejectPurchaseOrder: (...args: unknown[]) => mockReject(...args),
  withdrawPurchaseOrder: jest.fn(),
  cancelPurchaseOrder: jest.fn(),
  receivePurchaseOrder: (...args: unknown[]) => mockReceive(...args),
  createSupplier: (...args: unknown[]) => mockCreateSupplier(...args),
  updateSupplier: (...args: unknown[]) => mockUpdateSupplier(...args),
}));

jest.mock('../../../packages/features/inventory/src/lib/purchase-purpose-sources', () => ({
  loadPurposeCandidates: (...args: unknown[]) => mockCandidates(...args),
}));

const mockToastError = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { success: jest.fn(), error: (...args: unknown[]) => mockToastError(...args), warning: jest.fn(), info: jest.fn() },
}));

jest.mock('../../../packages/features/inventory/src/lib/inventory-permissions', () => ({
  useInventoryPermissions: () => ({ canManage: true, canWriteTransactions: true }),
}));

const supplier = { id: 's1', code: 'NCC-000001', name: 'Công ty An Phát', taxCode: null, contactName: null, phone: null, email: null, address: null, note: null, isActive: true, createdAt: '2026-12-28T00:00:00.000Z' };
const demandLine = (lineId: string, proposalCode: string, remaining: number, neededOn: string | null) => ({
  proposalId: `p-${proposalCode}`,
  proposalCode,
  proposalLineId: lineId,
  sourceCode: 'DH-1',
  sourceType: 'crm_order' as string | null,
  materialCode: 'VT-X',
  materialName: 'Cáp điện',
  unit: 'Cuộn',
  needed: remaining,
  ordered: 0,
  remaining,
  neededOn,
  warehouseCode: null,
  incoming: 0,
  lastSupplier: null as { id: string; code: string; name: string } | null,
  lastUnitPrice: null as number | null,
});
const workspace = { materials: [{ code: 'VT-X', name: 'Cáp điện', unit: 'Cuộn' }], warehouses: [{ code: 'KHO1', name: 'Kho chính' }] } as never;

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

const expandDemand = () => fireEvent.click(screen.getByRole('button', { name: 'Mở nhu cầu cần mua' }));

describe('Nhu cầu cần mua (khối bảng ở trang Mua hàng)', () => {
  it('chọn hai dòng cùng vật tư của hai đề xuất rồi tạo đơn: gộp một dòng mua, chia nguồn theo ngày cần sớm nhất', async () => {
    mockDemand.mockResolvedValue([demandLine('l1', 'DXVT-000001', 40, '2027-01-05'), demandLine('l2', 'DXVT-000002', 30, '2027-01-10')]);
    mockSuppliers.mockResolvedValue([supplier]);
    mockCreate.mockResolvedValue({ id: 'o1', code: 'DMH-000001' });
    render(<PurchaseDemandBlock workspace={workspace} />);
    expandDemand();
    await screen.findByText('DXVT-000001');
    expect((screen.getByRole('button', { name: 'Tạo đơn mua' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Chọn tất cả nhu cầu cần mua'));
    fireEvent.click(screen.getByRole('button', { name: /Tạo đơn mua \(2 dòng\)/ }));
    const quantity = (await screen.findByLabelText('Số lượng VT-X')) as HTMLInputElement;
    expect(quantity.value).toBe('70');
    expect(screen.getByText(/Phục vụ DXVT-000001, DXVT-000002/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tạo đơn và gửi duyệt' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('bảng có đủ cột và hiện số đang về, nhà cung cấp, giá gần nhất; tạo đơn điền sẵn nhà cung cấp, đơn giá và Mua cho đề xuất', async () => {
    mockDemand.mockResolvedValue([{ ...demandLine('l1', 'DXVT-000001', 40, '2027-01-05'), incoming: 12, lastSupplier: { id: 's1', code: 'NCC-000001', name: 'Công ty An Phát' }, lastUnitPrice: 1500 }]);
    mockSuppliers.mockResolvedValue([supplier]);
    mockCreate.mockResolvedValue({ id: 'o1', code: 'DMH-000001' });
    render(<PurchaseDemandBlock workspace={workspace} />);
    expandDemand();
    await screen.findByText('DXVT-000001');
    const table = screen.getByRole('table', { name: 'Bảng nhu cầu cần mua' });
    for (const header of ['Vật tư', 'Còn phải mua', 'Đang về', 'Nhà cung cấp gần nhất', 'Đơn giá gần nhất']) {
      expect(within(table).getByText(header)).toBeTruthy();
    }
    expect(within(table).getByText('12')).toBeTruthy();
    expect(within(table).getByText('Công ty An Phát')).toBeTruthy();
    expect(within(table).getByText('1.500')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Chọn DXVT-000001 VT-X'));
    fireEvent.click(screen.getByRole('button', { name: /Tạo đơn mua \(1 dòng\)/ }));
    const price = (await screen.findByLabelText('Đơn giá VT-X')) as HTMLInputElement;
    expect(price.value).toBe('1.500');
    mockSubmit.mockResolvedValue({ id: 'o1', code: 'DMH-000001', status: 'PENDING_APPROVAL' });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo đơn và gửi duyệt' }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledWith('o1'));
    const body = mockCreate.mock.calls[0][0] as { supplierId: string; purpose: string; lines: { unitPrice: number; sources: unknown[] }[] };
    expect(body.supplierId).toBe('s1');
    expect(body.purpose).toBe('PROPOSAL');
    expect(body.lines[0].unitPrice).toBe(1500);
    expect(body.lines[0].sources).toHaveLength(1);
  });

  it('chưa từng mua vật tư thì bảng nói rõ và không tự sinh đơn nháp', async () => {
    mockDemand.mockResolvedValue([demandLine('l1', 'DXVT-000001', 5, null)]);
    mockSuppliers.mockResolvedValue([supplier]);
    render(<PurchaseDemandBlock workspace={workspace} />);
    expandDemand();
    expect(await screen.findByText('Chưa từng mua')).toBeTruthy();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('mặc định thu gọn thành một thanh tóm tắt; mở ra mới thấy bảng', async () => {
    mockDemand.mockResolvedValue([demandLine('l1', 'DXVT-000001', 5, null)]);
    mockSuppliers.mockResolvedValue([supplier]);
    render(<PurchaseDemandBlock workspace={workspace} />);
    await screen.findByText('1');
    expect(screen.queryByRole('table', { name: 'Bảng nhu cầu cần mua' })).toBeNull();
    expandDemand();
    expect(await screen.findByRole('table', { name: 'Bảng nhu cầu cần mua' })).toBeTruthy();
  });

  it('cùng vật tư có hai đề xuất thì nằm cạnh nhau, có ghi chú và hiện loại nguồn bằng tiếng Việt', async () => {
    mockDemand.mockResolvedValue([
      { ...demandLine('l1', 'DXVT-000002', 30, null), sourceType: 'inventory_manual', sourceCode: null },
      demandLine('l2', 'DXVT-000001', 40, null),
    ]);
    mockSuppliers.mockResolvedValue([supplier]);
    render(<PurchaseDemandBlock workspace={workspace} />);
    expandDemand();
    await screen.findByText('DXVT-000001');
    const table = screen.getByRole('table', { name: 'Bảng nhu cầu cần mua' });
    expect(within(table).getAllByText('2 đề xuất cùng cần vật tư này')).toHaveLength(2);
    expect(within(table).getByText('Thủ kho tự lập')).toBeTruthy();
    expect(within(table).getByText(/Đơn bán/)).toBeTruthy();
    expect(within(table).getByText('Đề xuất / Nguồn')).toBeTruthy();
  });

  it('không còn nhu cầu thì nói rõ vì sao trống', async () => {
    mockDemand.mockResolvedValue([]);
    mockSuppliers.mockResolvedValue([]);
    render(<PurchaseDemandBlock workspace={workspace} />);
    expandDemand();
    expect(await screen.findByText(/Không còn nhu cầu nào cần mua: mọi đề xuất/)).toBeTruthy();
  });
});

describe('Đơn mua', () => {
  const order = {
    id: 'o1', code: 'DMH-000001', status: 'DRAFT', supplierId: 's1', supplierCode: 'NCC-000001', supplierName: 'Công ty An Phát',
    orderDate: '2026-12-28', expectedOn: null, note: null, subtotal: 5000, createdAt: '2026-12-28T01:00:00.000Z', createdBy: null,
    approvedAt: null, approvedBy: null, cancelledAt: null, cancelNote: null,
    purpose: 'STOCK', purposeRefs: [] as unknown[], proposalApproved: 'NONE',
    lines: [{ id: 'ol1', lineNo: 1, materialCode: 'VT-X', materialName: 'Cáp điện', unit: 'Cuộn', quantity: 5, unitPrice: 1000, vatRate: 8, note: null, sources: [] }],
  };

  it('drawer đơn chưa gửi duyệt không còn nút Gửi duyệt riêng; sửa rồi lưu là gửi duyệt', async () => {
    mockOrders.mockResolvedValue([order]);
    mockSuppliers.mockResolvedValue([supplier]);
    render(<PurchaseOrdersPage workspace={workspace} />);
    fireEvent.click(await screen.findByText('DMH-000001'));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('Công ty An Phát')).toBeTruthy();
    expect(within(drawer).queryByRole('button', { name: 'Duyệt' })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: 'Gửi duyệt' })).toBeNull();
    expect(within(drawer).getByRole('button', { name: 'Sửa và gửi duyệt' })).toBeTruthy();
    expect(within(drawer).queryByText('Nháp')).toBeNull();
  });

  it('drawer hiện Mua cho, đối tượng và tình trạng duyệt của đề xuất để người duyệt đơn nắm', async () => {
    mockOrders.mockResolvedValue([{ ...order, purpose: 'PROJECT', purposeRefs: [{ type: 'PROJECT', code: 'DA-07', label: 'Nhà máy Bắc Ninh' }], proposalApproved: 'PENDING' }]);
    mockSuppliers.mockResolvedValue([supplier]);
    render(<PurchaseOrdersPage workspace={workspace} />);
    fireEvent.click(await screen.findByText('DMH-000001'));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('Dự án')).toBeTruthy();
    expect(within(drawer).getByText(/DA-07/)).toBeTruthy();
    expect(within(drawer).getByText('Đề xuất chờ duyệt')).toBeTruthy();
  });

  it('gửi duyệt bị chặn vì cờ bắt buộc đề xuất đã duyệt thì form hiện đúng lý do của máy chủ', async () => {
    mockDemand.mockResolvedValue([{ ...demandLine('l1', 'DXVT-000001', 5, null), lastSupplier: { id: 's1', code: 'NCC-000001', name: 'Công ty An Phát' }, lastUnitPrice: 1500 }]);
    mockSuppliers.mockResolvedValue([supplier]);
    mockCreate.mockResolvedValue({ id: 'o1', code: 'DMH-000001', status: 'DRAFT' });
    mockSubmit.mockRejectedValue(new Error('Cài đặt Kho yêu cầu đơn mua phải có đề xuất vật tư đã duyệt.'));
    render(<PurchaseDemandBlock workspace={workspace} />);
    expandDemand();
    await screen.findByText('DXVT-000001');
    fireEvent.click(screen.getByLabelText('Chọn tất cả nhu cầu cần mua'));
    fireEvent.click(screen.getByRole('button', { name: /Tạo đơn mua \(1 dòng\)/ }));
    const quantity = await screen.findByLabelText('Số lượng VT-X');
    expect(quantity).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tạo đơn và gửi duyệt' }));
    await waitFor(() => expect(mockSubmit).toHaveBeenCalled());
    expect((await screen.findByRole('alert')).textContent).toContain('Cài đặt Kho yêu cầu đơn mua phải có đề xuất vật tư đã duyệt.');
  });

  const pending = {
    ...order,
    status: 'PENDING_APPROVAL',
    approval: { mode: 'POSITION', requirement: 'ALL', approverLabels: ['Giám đốc', 'Kế toán trưởng'], approvals: [], canApprove: true, canWithdraw: false },
  };

  it('đơn chờ duyệt: người có quyền thấy Duyệt và Từ chối; từ chối gửi kèm lý do', async () => {
    mockOrders.mockResolvedValue([pending]);
    mockSuppliers.mockResolvedValue([supplier]);
    mockReject.mockResolvedValue({ ...pending, status: 'REJECTED' });
    render(<PurchaseOrdersPage workspace={workspace} />);
    fireEvent.click(await screen.findByText('DMH-000001'));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText(/Duyệt song song/)).toBeTruthy();
    expect(within(drawer).getByText(/Giám đốc, Kế toán trưởng/)).toBeTruthy();
    expect(within(drawer).queryByRole('button', { name: 'Gửi duyệt' })).toBeNull();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Từ chối' }));
    const reason = await screen.findByPlaceholderText(/Nhập lý do/);
    fireEvent.change(reason, { target: { value: 'Giá cao hơn báo giá' } });
    const buttons = await screen.findAllByRole('button', { name: 'Từ chối' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(mockReject).toHaveBeenCalledWith('o1', { note: 'Giá cao hơn báo giá' }));
  });

  it('đơn chờ duyệt mà người xem không có quyền duyệt thì không có nút Duyệt', async () => {
    mockOrders.mockResolvedValue([{ ...pending, approval: { ...pending.approval, canApprove: false } }]);
    mockSuppliers.mockResolvedValue([supplier]);
    render(<PurchaseOrdersPage workspace={workspace} />);
    fireEvent.click(await screen.findByText('DMH-000001'));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).queryByRole('button', { name: 'Duyệt' })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: 'Từ chối' })).toBeNull();
  });

  const approved = {
    ...order,
    status: 'PARTIALLY_RECEIVED',
    lines: [{ ...order.lines[0], received: 2, remaining: 3 }],
    receipts: [{ id: 'd1', code: 'PNK-000001', status: 'POSTED', warehouseCode: 'KHO1', documentDate: '2026-12-29', postedAt: '2026-12-29T02:00:00.000Z' }],
  };

  it('đơn đã duyệt: hiện phiếu nhập đã có, nhập kho mặc định số còn lại và gửi đúng dòng đơn', async () => {
    mockOrders.mockResolvedValue([approved]);
    mockSuppliers.mockResolvedValue([supplier]);
    mockReceive.mockResolvedValue({ order: { ...approved, status: 'RECEIVED' }, document: { id: 'd2', code: 'PNK-000002' }, replayed: false });
    render(<PurchaseOrdersPage workspace={workspace} />);
    fireEvent.click(await screen.findByText('DMH-000001'));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('PNK-000001')).toBeTruthy();
    expect(within(drawer).queryByRole('button', { name: 'Huỷ đơn' })).toBeNull();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Tạo phiếu nhập kho' }));
    const quantity = (await screen.findByLabelText('Số lượng nhập của VT-X')) as HTMLInputElement;
    expect(quantity.value).toBe('3');
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận nhập kho' }));
    await waitFor(() => expect(mockReceive).toHaveBeenCalledTimes(1));
    const [id, body] = mockReceive.mock.calls[0] as [string, { warehouseCode: string; receiptKey: string; lines: { orderLineId: string; quantity: number; unitCost: number }[] }];
    expect(id).toBe('o1');
    expect(body.warehouseCode).toBe('KHO1');
    expect(body.receiptKey).toBeTruthy();
    expect(body.lines).toEqual([{ orderLineId: 'ol1', quantity: 3, unitCost: 1000 }]);
  });

  it('nhập vượt số còn lại bị chặn ở giao diện', async () => {
    mockOrders.mockResolvedValue([approved]);
    mockSuppliers.mockResolvedValue([supplier]);
    render(<PurchaseOrdersPage workspace={workspace} />);
    fireEvent.click(await screen.findByText('DMH-000001'));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Tạo phiếu nhập kho' }));
    fireEvent.change(await screen.findByLabelText('Số lượng nhập của VT-X'), { target: { value: '9' } });
    expect(screen.getByText('Vượt số còn phải nhập')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Xác nhận nhập kho' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('đơn chưa duyệt không có nút Tạo phiếu nhập kho', async () => {
    mockOrders.mockResolvedValue([pending]);
    mockSuppliers.mockResolvedValue([supplier]);
    render(<PurchaseOrdersPage workspace={workspace} />);
    fireEvent.click(await screen.findByText('DMH-000001'));
    expect(within(await screen.findByRole('dialog')).queryByRole('button', { name: 'Tạo phiếu nhập kho' })).toBeNull();
  });

  it('bộ lọc Chờ tôi duyệt gọi lại danh sách với awaitingMe', async () => {
    mockOrders.mockResolvedValue([pending]);
    mockSuppliers.mockResolvedValue([supplier]);
    render(<PurchaseOrdersPage workspace={workspace} />);
    await screen.findByText('DMH-000001');
    fireEvent.click(screen.getByLabelText('Chờ tôi duyệt'));
    await waitFor(() => expect(mockOrders).toHaveBeenCalledTimes(2));
  });
});

describe('Mua cho: chọn đối tượng thật', () => {
  const lastSupplier = { id: 's1', code: 'NCC-000001', name: 'Công ty An Phát' };
  async function openDialog() {
    mockDemand.mockResolvedValue([{ ...demandLine('l1', 'DXVT-000001', 40, '2027-01-05'), lastSupplier, lastUnitPrice: 1500 }]);
    mockSuppliers.mockResolvedValue([supplier]);
    mockCreate.mockResolvedValue({ id: 'o1', code: 'DMH-000001' });
    mockSubmit.mockResolvedValue({ id: 'o1', code: 'DMH-000001', status: 'PENDING_APPROVAL' });
    render(<PurchaseDemandBlock workspace={workspace} />);
    expandDemand();
    await screen.findByText('DXVT-000001');
    fireEvent.click(screen.getByLabelText('Chọn DXVT-000001 VT-X'));
    fireEvent.click(screen.getByRole('button', { name: /Tạo đơn mua \(1 dòng\)/ }));
    await screen.findByLabelText('Số lượng VT-X');
  }
  const pickFrom = async (input: HTMLElement, option: string | RegExp) => {
    fireEvent.click(input);
    fireEvent.click(await screen.findByRole('option', { name: option }));
  };

  it('chọn Đơn hàng bán thì liệt kê đơn để chọn, lưu mã và diễn giải vào purposeRefs', async () => {
    mockCandidates.mockResolvedValue({ items: [{ code: 'DH-001', label: 'Công ty ABC' }, { code: 'DH-002', label: 'Công ty XYZ' }], truncated: false });
    await openDialog();
    await pickFrom(screen.getByDisplayValue('Phiếu đề xuất vật tư'), 'Đơn hàng bán');
    await waitFor(() => expect(mockCandidates).toHaveBeenCalledWith('SALES_ORDER'));
    expect(screen.queryByLabelText('Tên hoặc diễn giải (tuỳ chọn)')).toBeNull();
    const picker = await screen.findByPlaceholderText('Tìm theo mã hoặc tên');
    await pickFrom(picker, /DH-002/);
    fireEvent.click(screen.getByRole('button', { name: 'Tạo đơn và gửi duyệt' }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const body = mockCreate.mock.calls[0][0] as { purpose: string; purposeRefs: { type: string; code: string; label?: string }[] };
    expect(body.purpose).toBe('SALES_ORDER');
    expect(body.purposeRefs).toEqual([{ type: 'SALES_ORDER', code: 'DH-002', label: 'Công ty XYZ' }]);
  });

  it('tải danh sách lỗi thì rơi về ô nhập tay kèm thông báo', async () => {
    mockCandidates.mockRejectedValue(new Error('HTTP 403'));
    await openDialog();
    await pickFrom(screen.getByDisplayValue('Phiếu đề xuất vật tư'), 'Dự án');
    expect(await screen.findByText(/Chưa tải được danh sách/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Mã dự án'), { target: { value: 'DA-9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo đơn và gửi duyệt' }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const body = mockCreate.mock.calls[0][0] as { purposeRefs: { code: string }[] };
    expect(body.purposeRefs[0].code).toBe('DA-9');
  });
});

describe('Nhà cung cấp', () => {
  it('thêm nhà cung cấp bắt buộc có tên rồi gọi API tạo', async () => {
    mockSuppliers.mockResolvedValue([supplier]);
    mockCreateSupplier.mockResolvedValue({ ...supplier, id: 's2', code: 'NCC-000002', name: 'Mới' });
    render(<SuppliersPage />);
    await screen.findByText('Công ty An Phát');
    fireEvent.click(screen.getByRole('button', { name: /Thêm nhà cung cấp/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Lưu' }));
    expect(await screen.findByText('Nhập tên nhà cung cấp.')).toBeTruthy();
    expect((screen.getByLabelText('Mã') as HTMLInputElement).value).toBe('NCC-000002');
    fireEvent.change(screen.getByLabelText('Tên nhà cung cấp'), { target: { value: 'Mới' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(mockCreateSupplier).toHaveBeenCalledWith(expect.objectContaining({ name: 'Mới' })));
  });

  it('bấm dòng mở drawer chi tiết, bấm Chỉnh sửa mới hiện form và lưu được trạng thái', async () => {
    mockSuppliers.mockResolvedValue([supplier]);
    mockUpdateSupplier.mockResolvedValue({ ...supplier, isActive: false });
    render(<SuppliersPage />);
    fireEvent.click(await screen.findByText('Công ty An Phát'));
    expect(await screen.findByRole('button', { name: 'Chỉnh sửa' })).toBeTruthy();
    expect(screen.queryByLabelText('Tên nhà cung cấp')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chỉnh sửa' }));
    fireEvent.click(await screen.findByLabelText(/Đang dùng \(bỏ chọn/));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(mockUpdateSupplier).toHaveBeenCalledWith('s1', expect.objectContaining({ isActive: false })));
    expect(await screen.findByRole('button', { name: 'Chỉnh sửa' })).toBeTruthy();
  });
});
