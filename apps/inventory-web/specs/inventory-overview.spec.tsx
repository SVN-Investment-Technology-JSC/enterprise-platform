import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { StockDocument } from '@enterprise-platform/contracts-inventory';
import { InventoryOverview, InventoryPermissionsContext } from '@enterprise-platform/feature-inventory';

const permissionsBase = { canManage: false, canWriteTransactions: false, canWriteQuality: false, canApproveDocuments: false, canReverseDocuments: false, canCreateStocktake: false, canApproveStocktake: false, canReadCost: true, canWriteCost: true };

const mockMovements = jest.fn();
const mockDocuments = jest.fn();
const mockDocument = jest.fn();
const mockProposals = jest.fn();
const mockOrders = jest.fn();
const mockReceipts = jest.fn();
const mockRequisitions = jest.fn();

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  loadStockMovements: (query: unknown) => mockMovements(query),
  loadStockDocuments: (query: unknown) => mockDocuments(query),
  loadStockDocument: (id: string) => mockDocument(id),
  loadMaterialProposals: () => mockProposals(),
  loadPurchaseOrders: () => mockOrders(),
  loadPurchaseReceipts: () => mockReceipts(),
  loadProcedureRequisitions: () => mockRequisitions(),
  isRequisitionApproved: () => false,
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('../../../packages/shared/ui/src/lib/date-format'),
  ...jest.requireActual('../../../packages/shared/ui/src/lib/currency-format'),
  toast: { success: jest.fn(), error: jest.fn() },
  SearchableSelect: ({ value }: { value: string }) => <span>{value} / trang</span>,
}));
jest.mock('../../../packages/features/inventory/src/lib/components/stock-document-detail', () => ({
  StockDocumentDetail: ({ document, onClose }: { document: StockDocument; onClose: () => void }) => (
    <div role="dialog" aria-label="Chi tiết chứng từ">
      Chi tiết {document.code}
      <button type="button" onClick={onClose}>Đóng chi tiết</button>
    </div>
  ),
}));
jest.mock('../../../packages/features/inventory/src/lib/components/movement-detail-drawer', () => ({ MovementDetailDrawer: () => null }));

const warehouses = [
  { id: 'w1', code: 'KHO-1', name: 'Kho Đà Nẵng', type: 'MAIN', isActive: true },
  { id: 'w2', code: 'KHO-2', name: 'Kho bảo hành', type: 'MAIN', isActive: true },
];
const materials = [
  { id: 'm1', code: 'CAP-1', name: 'Cáp 1', category: 'MATERIAL', unit: 'Cái', minStock: 10, isActive: true },
  { id: 'm2', code: 'CAP-2', name: 'Cáp 2', category: 'MATERIAL', unit: 'Cái', minStock: 5, isActive: true },
];
const row = (warehouseId: string, materialId: string, quantity: number) => ({ id: `${warehouseId}-${materialId}`, warehouseId, materialId, quantity, quantityReserved: 0, quantityBlocked: 0, available: quantity, updatedAt: '2026-11-29T00:00:00Z' });
const workspace = {
  warehouses,
  materials,
  assets: [{ id: 'a1', code: 'TS-1', taskTemplate: [] }, { id: 'a2', code: 'TS-2', taskTemplate: [{ id: 't' }] }],
  stock: [row('w1', 'm1', 3), row('w1', 'm2', 40), row('w2', 'm1', 20)],
} as never;

const entry = (id: string, code: string, status: string, extra: Record<string, unknown> = {}) => ({
  kind: 'document', id, code, type: 'ISSUE_SALES', status, warehouseCode: 'KHO-1', occurredAt: '2026-11-28T03:00:00Z', movementDate: '2026-11-28',
  sourceType: 'crm_sales_order', lineCount: 2, quantityTotal: 5, materialCode: 'CAP-1', materialName: 'Cáp 1', createdBy: 'u1', ...extra,
});
const draftDoc = (id: string, code: string) => ({
  id, code, docType: 'ISSUE_SALES', status: 'DRAFT', warehouseId: 'w1', warehouseCode: 'KHO-1', sourceType: 'crm_sales_order', documentDate: '2026-11-28',
  createdBy: 'u1', createdAt: '2026-11-28T03:00:00Z', updatedAt: '2026-11-28T03:00:00Z',
  lines: [{ id: 'l1', lineNo: 1, materialId: 'm1', materialCode: 'CAP-1', materialName: 'Cáp 1', quantity: 2, direction: 'OUT', unitCost: 0 }],
});

const pendingDoc = (id: string, code: string, docType = 'ISSUE_OTHER') => ({ ...draftDoc(id, code), docType, status: 'PENDING', sourceType: undefined });
const proposal = (id: string, code: string) => ({
  id, code, status: 'PENDING_APPROVAL', sourceType: 'crm_sales_order', sourceId: 's1', sourceCode: 'DH-01', note: null, createdAt: '2026-11-27T03:00:00Z', createdBy: 'u2',
  closedAt: null, closedBy: null, closeNote: null, lines: [], purchases: [], progress: null, approval: { mode: 'USERS', canApprove: true },
});
const order = (id: string, code: string) => ({
  id, code, status: 'PENDING_APPROVAL', supplierName: 'NCC A', createdAt: '2026-11-26T03:00:00Z', createdBy: 'u3', lines: [], approval: { mode: 'USERS', canApprove: true },
});

const reviewer = { ...permissionsBase, canWriteTransactions: true, canApproveDocuments: true };

function setup(permissions = reviewer) {
  mockMovements.mockResolvedValue({ rows: [entry('r1', 'PX-RECENT-1', 'POSTED'), entry('r2', 'PN-RECENT-2', 'POSTED', { type: 'RECEIPT_PURCHASE' })], total: 2, limit: 200, offset: 0, pendingCount: 1 });
  mockDocuments.mockImplementation(async (query: { docType?: string; docTypes?: string[]; status?: string }) => {
    let items: unknown[] = [];
    if (query.status === 'PENDING') items = [pendingDoc('p1', 'PX-PENDING-1'), pendingDoc('p2', 'PN-PENDING-2', 'RECEIPT_OTHER')];
    else if (query.docTypes || (query.status === 'DRAFT' && !query.docType)) items = [draftDoc('q1', 'PX-REQUEST-1')];
    return { items, total: items.length, limit: 200, offset: 0 };
  });
  mockDocument.mockImplementation(async (id: string) => ({ ...draftDoc(id, `DOC-${id}`) }));
  mockProposals.mockResolvedValue([proposal('pr1', 'DX-0001')]);
  mockOrders.mockResolvedValue([order('o1', 'DMH-0001')]);
  mockReceipts.mockResolvedValue([]);
  mockRequisitions.mockResolvedValue([]);
  const onNavigate = jest.fn();
  render(
    <InventoryPermissionsContext.Provider value={permissions}>
      <InventoryOverview workspace={workspace} ledger={[]} onNavigate={onNavigate} onOpenDocument={jest.fn()} />
    </InventoryPermissionsContext.Provider>,
  );
  return { onNavigate };
}

beforeAll(() => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: jest.fn(), removeEventListener: jest.fn() })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

describe('Tổng quan Kho', () => {
  it('thanh số liệu: tồn khả dụng, vật tư dưới tối thiểu, chờ tôi xử lý, yêu cầu xuất, vật tư chưa có đầu việc', async () => {
    setup();
    await screen.findByText('PX-PENDING-1');
    expect(screen.getByRole('button', { name: /Tồn khả dụng: 63/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Dưới mức tối thiểu: 1\./ })).toBeTruthy();
    // 2 phiếu chờ duyệt + 1 phiếu yêu cầu xuất + 1 đề xuất + 1 đơn mua, đúng số "Chờ tôi xử lý" của hàng đợi.
    expect(screen.getByRole('button', { name: /Chờ tôi xử lý: 5\./ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Yêu cầu xuất từ đơn bán: 1\./ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Vật tư lắp đặt: 2\. 1 chưa có đầu việc/ })).toBeTruthy();
  });

  it('khung Phiếu kho cần duyệt chỉ liệt kê phiếu kho chờ người xem, kèm loại và người lập; không có bộ lọc tab', async () => {
    setup();
    await screen.findByText('PX-PENDING-1');
    for (const code of ['PX-PENDING-1', 'PN-PENDING-2', 'PX-REQUEST-1']) expect(screen.getByText(code)).toBeTruthy();
    // Đề xuất và đơn mua xem ở Cần xử lý, không lẫn vào khung phiếu kho.
    expect(screen.queryByText('DX-0001')).toBeNull();
    expect(screen.queryByText('DMH-0001')).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByText('PX-RECENT-1')).toBeNull();
    const kinds = screen.getAllByRole('cell').map((cell) => cell.textContent);
    for (const label of ['Phiếu xuất kho', 'Phiếu nhập kho', 'Phiếu yêu cầu vật tư']) expect(kinds).toContain(label);
    expect(screen.getByLabelText('3 phiếu cần duyệt')).toBeTruthy();
  });

  it('người không có quyền duyệt phiếu hay ghi sổ không thấy phiếu kho của người duyệt; số Chờ tôi xử lý vẫn đếm đề xuất và đơn mua', async () => {
    setup(permissionsBase);
    await screen.findByRole('button', { name: /Chờ tôi xử lý: 2\./ });
    expect(screen.queryByText('PX-PENDING-1')).toBeNull();
    expect(screen.queryByText('PX-REQUEST-1')).toBeNull();
    expect(await screen.findByText('Không có phiếu kho nào cần duyệt.')).toBeTruthy();
  });

  it('xem nhanh phiếu: bấm nút Xem hoặc cả dòng đều nạp chi tiết chứng từ và mở khung xem nhanh', async () => {
    setup();
    await screen.findByText('PX-REQUEST-1');
    fireEvent.click(screen.getByRole('button', { name: 'Xem nhanh PX-REQUEST-1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Chi tiết chứng từ' });
    expect(mockDocument).toHaveBeenCalledWith('q1');
    expect(within(dialog).getByText('Chi tiết DOC-q1')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng chi tiết' }));
    expect(screen.queryByRole('dialog', { name: 'Chi tiết chứng từ' })).toBeNull();
    fireEvent.click(screen.getByText('PX-REQUEST-1'));
    await waitFor(() => expect(mockDocument).toHaveBeenCalledTimes(2));
  });

  it('xem nhanh kho: bấm một kho mở tồn của kho đó, có lọc chỉ vật tư dưới mức tối thiểu', async () => {
    setup();
    await screen.findByText('PX-PENDING-1');
    fireEvent.click(screen.getByRole('button', { name: 'Xem nhanh Kho Đà Nẵng' }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByText('CAP-2')).toBeTruthy();
    fireEvent.click(within(sheet).getByLabelText('Chỉ vật tư dưới mức tối thiểu'));
    expect(within(sheet).queryByText('CAP-2')).toBeNull();
    expect(within(sheet).getByText('CAP-1')).toBeTruthy();
  });

  it('thẻ Chờ tôi xử lý và nút Cần xử lý mở thẳng hàng đợi Cần xử lý', async () => {
    setup();
    await screen.findByText('PX-PENDING-1');
    for (const name of [/Chờ tôi xử lý: 5\./, /^Cần xử lý/]) {
      window.location.hash = '';
      fireEvent.click(screen.getByRole('button', { name }));
      expect(window.location.hash).toBe('#stock/queue');
    }
  });

  it('thẻ Tồn khả dụng mở Nhà kho, không mở danh mục Hàng hóa', async () => {
    setup();
    await screen.findByText('PX-PENDING-1');
    window.location.hash = '';
    fireEvent.click(screen.getByRole('button', { name: /Tồn khả dụng: 63/ }));
    expect(window.location.hash).toBe('#stock/warehouse');
  });

  it('dòng vật tư dưới tối thiểu có nút Mua mở trang Mua hàng; bấm dòng vẫn xem nhanh kho', async () => {
    setup();
    await screen.findByText('PX-PENDING-1');
    window.location.hash = '';
    fireEvent.click(screen.getByRole('button', { name: 'Mua bổ sung CAP-1' }));
    expect(window.location.hash).toBe('#stock/purchase-orders');
    expect(screen.queryByRole('dialog', { name: /Xem nhanh/ })).toBeNull();
  });

  it('người có quyền duyệt thấy nút Duyệt trên dòng phiếu chờ duyệt', async () => {
    setup();
    await screen.findByText('PX-PENDING-1');
    fireEvent.click(screen.getByRole('button', { name: 'Duyệt PX-PENDING-1' }));
    expect(await screen.findByRole('dialog', { name: 'Chi tiết chứng từ' })).toBeTruthy();
    expect(mockDocument).toHaveBeenCalledWith('p1');
    fireEvent.click(screen.getByRole('button', { name: 'Đóng chi tiết' }));
  });

  it('thẻ Yêu cầu xuất từ đơn bán mở Cần xử lý đã lọc loại phiếu yêu cầu vật tư', async () => {
    setup();
    await screen.findByText('PX-PENDING-1');
    window.location.hash = '';
    fireEvent.click(screen.getByRole('button', { name: /Yêu cầu xuất từ đơn bán: 1\./ }));
    expect(window.location.hash).toBe('#stock/demand');
  });

  it('một nguồn của hàng đợi không tải được thì báo và vẫn hiện các nguồn còn lại', async () => {
    setup();
    await screen.findByText('PX-PENDING-1');
    mockOrders.mockRejectedValue(new Error('lỗi'));
    fireEvent.click(screen.getByRole('button', { name: 'Làm mới' }));
    expect(await screen.findByText(/Chưa tải được: đơn mua/)).toBeTruthy();
    expect(screen.getByText('PX-PENDING-1')).toBeTruthy();
  });

  it('lỗi tải phiếu hiện thông báo có nút Thử lại, không làm mất số liệu tồn', async () => {
    mockDocuments.mockRejectedValue(new Error('Kho chưa trả lời'));
    for (const mock of [mockProposals, mockOrders, mockReceipts, mockRequisitions]) mock.mockResolvedValue([]);
    render(<InventoryOverview workspace={workspace} ledger={[]} onNavigate={jest.fn()} onOpenDocument={jest.fn()} />);
    expect(await screen.findByText('Kho chưa trả lời')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Tồn khả dụng: 63/ })).toBeTruthy();
  });
});
