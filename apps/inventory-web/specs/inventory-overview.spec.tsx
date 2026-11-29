import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { StockDocument } from '@enterprise-platform/contracts-inventory';
import { InventoryOverview } from '@enterprise-platform/feature-inventory';

const mockMovements = jest.fn();
const mockDocuments = jest.fn();
const mockDocument = jest.fn();

jest.mock('../../../packages/features/inventory/src/lib/inventory-api', () => ({
  loadStockMovements: (query: unknown) => mockMovements(query),
  loadStockDocuments: (query: unknown) => mockDocuments(query),
  loadStockDocument: (id: string) => mockDocument(id),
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

function setup() {
  mockMovements.mockImplementation(async (query: { status?: string }) =>
    query.status === 'PENDING'
      ? { rows: [entry('p1', 'PX-PENDING-1', 'PENDING')], total: 1, limit: 200, offset: 0, pendingCount: 1 }
      : { rows: [entry('r1', 'PX-RECENT-1', 'POSTED'), entry('r2', 'PN-RECENT-2', 'POSTED', { type: 'RECEIPT_PURCHASE' })], total: 2, limit: 200, offset: 0, pendingCount: 1 },
  );
  mockDocuments.mockImplementation(async (query: { docType?: string }) => ({ items: query.docType === 'RECEIPT_SALES_RETURN' ? [] : [draftDoc('q1', 'PX-REQUEST-1')], total: 1, limit: 200, offset: 0 }));
  mockDocument.mockImplementation(async (id: string) => ({ ...draftDoc(id, `DOC-${id}`) }));
  const onNavigate = jest.fn();
  render(<InventoryOverview workspace={workspace} ledger={[]} onNavigate={onNavigate} onOpenDocument={jest.fn()} />);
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
  it('thanh số liệu: tồn khả dụng, vật tư dưới tối thiểu, chờ duyệt, yêu cầu xuất, vật tư chưa có đầu việc', async () => {
    setup();
    await screen.findByText('PX-PENDING-1');
    expect(screen.getByRole('button', { name: /Tồn khả dụng: 63/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Dưới mức tối thiểu: 1\./ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Chờ duyệt: 1\./ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Yêu cầu xuất từ đơn bán: 1\./ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Vật tư lắp đặt: 2\. 1 chưa có đầu việc/ })).toBeTruthy();
  });

  it('mở sẵn tab Chờ duyệt khi có phiếu chờ; đổi tab hiện đúng phiếu của tab đó', async () => {
    setup();
    await screen.findByText('PX-PENDING-1');
    expect(screen.queryByText('PX-RECENT-1')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /Yêu cầu xuất từ đơn bán/ }));
    expect(screen.getByText('PX-REQUEST-1')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Gần đây' }));
    expect(screen.getByText('PX-RECENT-1')).toBeTruthy();
    expect(screen.getByText('PN-RECENT-2')).toBeTruthy();
  });

  it('xem nhanh phiếu: bấm nút Xem hoặc cả dòng đều nạp chi tiết chứng từ và mở khung xem nhanh', async () => {
    setup();
    await screen.findByText('PX-PENDING-1');
    fireEvent.click(screen.getByRole('button', { name: 'Xem nhanh PX-PENDING-1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Chi tiết chứng từ' });
    expect(mockDocument).toHaveBeenCalledWith('p1');
    expect(within(dialog).getByText('Chi tiết DOC-p1')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng chi tiết' }));
    expect(screen.queryByRole('dialog', { name: 'Chi tiết chứng từ' })).toBeNull();
    fireEvent.click(screen.getByText('PX-PENDING-1'));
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

  it('lỗi tải phiếu hiện thông báo có nút Thử lại, không làm mất số liệu tồn', async () => {
    mockMovements.mockRejectedValue(new Error('Kho chưa trả lời'));
    mockDocuments.mockResolvedValue({ items: [], total: 0, limit: 200, offset: 0 });
    render(<InventoryOverview workspace={workspace} ledger={[]} onNavigate={jest.fn()} onOpenDocument={jest.fn()} />);
    expect(await screen.findByText('Kho chưa trả lời')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Tồn khả dụng: 63/ })).toBeTruthy();
  });

  it('đơn vị tính tách cột riêng "ĐVT": cột số lượng chỉ có số, không nối chữ đơn vị', async () => {
    setup();
    await screen.findByText('PX-PENDING-1');
    expect(screen.getAllByRole('columnheader', { name: /ĐVT/ }).length).toBeGreaterThanOrEqual(2);
    const row = screen.getByText('PX-PENDING-1').closest('tr') as HTMLElement;
    const cells = within(row).getAllByRole('cell');
    // Phiếu gồm nhiều đơn vị: số lượng chỉ có số, cột ĐVT hiện "—" thay vì nối chữ vào số.
    expect(cells.some((cell) => cell.textContent === '−5')).toBe(true);
    expect(cells.some((cell) => /\d\s*[A-Za-zÀ-ỹ]/.test(cell.textContent ?? '') && /^[−+-]?\d/.test(cell.textContent ?? ''))).toBe(false);
  });
});
