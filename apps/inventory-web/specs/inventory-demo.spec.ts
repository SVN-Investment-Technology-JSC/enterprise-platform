/* eslint-disable @nx/enforce-module-boundaries -- spec dùng thành phần nội bộ chưa export ra index */
import {
  STOCK_DOCUMENT_STATUSES,
  STOCK_DOCUMENT_TYPES,
  type InventoryTransaction,
  type Material,
  type MaterialInventory,
  type PostedStockDocument,
  type Reservation,
  type StockDocument,
  type StockDocumentPage,
  type StockMovementPage,
  type StockMovementReport,
  type StockReport,
  type Warehouse,
} from '@enterprise-platform/contracts-inventory';
import {
  DEMO_READ_ONLY_MESSAGE,
  demoRequest,
  resetDemoStore,
  type DemoCapabilities,
} from '../../../packages/features/inventory/src/lib/inventory-demo';

const none = () => Promise.resolve(undefined);
const get = <T>(path: string) => demoRequest<T>(path, undefined, none);
const post = <T>(path: string, body?: unknown) => demoRequest<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) }, none);

const ISSUE_REQUEST_TYPES = ['ISSUE_SALES', 'ISSUE_WARRANTY'];

describe('dữ liệu mẫu Kho: đúng kiểu và đúng quy tắc nghiệp vụ', () => {
  let warehouses: Warehouse[];
  let materials: Material[];
  let stock: (MaterialInventory & { warehouseCode: string })[];
  let ledger: InventoryTransaction[];
  let documents: StockDocument[];

  beforeAll(async () => {
    resetDemoStore();
    warehouses = await get<Warehouse[]>('/warehouses');
    materials = await get<Material[]>('/materials?all=true');
    stock = (await Promise.all(warehouses.map(async (warehouse) => (await get<MaterialInventory[]>(`/warehouses/${warehouse.code}/stock`)).map((row) => ({ ...row, warehouseCode: warehouse.code })))))
      .flat();
    ledger = await get<InventoryTransaction[]>('/transactions?limit=1000');
    documents = (await get<StockDocumentPage>('/stock-documents?limit=200')).items as StockDocument[];
  });

  it('có bốn kho KHO-1 đến KHO-4 và quyền đầy đủ khi không đọc được quyền thật', async () => {
    expect(warehouses.map((warehouse) => warehouse.code)).toEqual(['KHO-1', 'KHO-2', 'KHO-3', 'KHO-4']);
    expect(warehouses.map((warehouse) => warehouse.name)).toEqual(['Kho chính', 'Kho bảo hành', 'Kho khác', 'Kho công trường']);
    const capabilities = await get<DemoCapabilities>('/capabilities');
    expect(capabilities).toMatchObject({ canManage: true, canWriteTransactions: true, canApproveDocuments: true, canApproveStocktake: true });
  });

  it('khoảng 150 mã vật tư: đơn vị hợp lệ, có mã ngừng dùng, có hàng theo lô và theo serial, mã không trùng', () => {
    expect(materials.length).toBeGreaterThanOrEqual(140);
    expect(materials.length).toBeLessThanOrEqual(175);
    expect(new Set(materials.map((material) => material.code)).size).toBe(materials.length);
    expect(new Set(materials.filter((material) => material.kind === 'STOCK').map((material) => material.unit))).toEqual(new Set(['Cái', 'Bộ', 'Gói', 'Mét', 'Kg']));
    expect(materials.some((material) => !material.isActive)).toBe(true);
    expect(materials.some((material) => material.trackingMode === 'LOT')).toBe(true);
    expect(materials.some((material) => material.trackingMode === 'SERIAL' && material.isSerialized)).toBe(true);
    for (const material of materials.filter((item) => item.kind === 'STOCK')) {
      expect(material.purchasePrice).toBeGreaterThan(0);
      expect(material.minStock).toBeGreaterThan(0);
      expect(material.isSerialized).toBe(material.trackingMode === 'SERIAL');
    }
    expect((materials as Material[]).filter((material) => material.kind === 'SERVICE').length).toBeGreaterThan(0);
  });

  it('tồn từng kho: đủ nhiều dòng, khả dụng = thực tế − đã giữ − không Đạt, khoảng 12-15% dưới mức tối thiểu, có hàng đã giữ', () => {
    expect(stock.length).toBeGreaterThan(180);
    const byId = new Map(materials.map((material) => [material.id, material]));
    for (const row of stock) {
      expect(row.available).toBe(row.quantity - row.quantityReserved - row.quantityBlocked);
      expect(row.available).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(row.quantity)).toBe(true);
      expect(byId.get(row.materialId)?.kind).toBe('STOCK');
    }
    const low = stock.filter((row) => row.available < (byId.get(row.materialId)?.minStock ?? 0));
    const share = low.length / stock.length;
    expect(share).toBeGreaterThan(0.12);
    expect(share).toBeLessThan(0.15);
    expect(stock.filter((row) => row.quantityReserved > 0).length).toBeGreaterThan(15);
  });

  it('đã giữ trên tồn khớp phần còn giữ của các phiếu giữ hàng đang hiệu lực', async () => {
    const reservations = await get<Reservation[]>('/reservations');
    const outstanding = new Map<string, number>();
    for (const reservation of reservations.filter((item) => item.status === 'RESERVED' || item.status === 'PARTIALLY_ISSUED')) {
      for (const item of reservation.items ?? []) {
        const keyOf = `${item.warehouseId}|${item.materialId}`;
        outstanding.set(keyOf, (outstanding.get(keyOf) ?? 0) + item.quantityReserved - item.quantityIssued);
      }
    }
    for (const row of stock) expect(row.quantityReserved).toBe(outstanding.get(`${row.warehouseId}|${row.materialId}`) ?? 0);
    expect(new Set(reservations.map((item) => item.status)).size).toBeGreaterThanOrEqual(5);
  });

  it('hàng theo lô có tồn bằng tổng số dư các lô; hàng theo serial có đủ serial Trong kho trừ số chưa gắn', async () => {
    const byCode = new Map(materials.map((material) => [material.id, material]));
    let lotCells = 0;
    let serialCells = 0;
    for (const row of stock) {
      const material = byCode.get(row.materialId) as Material;
      if (material.trackingMode === 'LOT' && row.quantity > 0) {
        const lots = await get<{ balances: { warehouseId: string; quantity: number }[] }[]>(`/lots?materialCode=${material.code}`);
        const total = lots.reduce((sum, lot) => sum + (lot.balances.find((balance) => balance.warehouseId === row.warehouseId)?.quantity ?? 0), 0);
        expect(total).toBe(row.quantity);
        lotCells += 1;
      }
      if (material.trackingMode === 'SERIAL' && row.quantity > 0) {
        const coverage = await get<{ warehouseCode: string; quantity: number; serialized: number; unassigned: number }[]>(`/serials/coverage?materialCode=${material.code}`);
        const entry = coverage.find((item) => item.warehouseCode === row.warehouseCode);
        expect(entry?.quantity).toBe(row.quantity);
        expect((entry?.serialized ?? 0) + (entry?.unassigned ?? 0)).toBe(row.quantity);
        serialCells += 1;
      }
    }
    expect(lotCells).toBeGreaterThan(5);
    expect(serialCells).toBeGreaterThan(10);
  });

  it('khoảng 30 thiết bị lắp đặt, một nửa chưa có đầu việc, cây không mồ côi', async () => {
    const assets = await get<{ id: string; parentId?: string; taskTemplate: unknown[] }[]>('/assets');
    expect(assets.length).toBe(30);
    const without = assets.filter((asset) => asset.taskTemplate.length === 0).length;
    expect(without).toBeGreaterThanOrEqual(13);
    expect(without).toBeLessThanOrEqual(17);
    const ids = new Set(assets.map((asset) => asset.id));
    for (const asset of assets) if (asset.parentId) expect(ids.has(asset.parentId)).toBe(true);
    expect(assets.some((asset) => !asset.parentId)).toBe(true);
  });

  it('sổ cái: ít nhất 80 dòng, mới nhất trước, nhập dương xuất âm, mã TXN-', () => {
    expect(ledger.length).toBeGreaterThanOrEqual(80);
    for (let index = 1; index < ledger.length; index += 1) expect(ledger[index - 1].createdAt >= ledger[index].createdAt).toBe(true);
    for (const tx of ledger) {
      expect(tx.transactionCode).toMatch(/^TXN-\d+-[0-9a-f]{8}$/);
      if (tx.type === 'IMPORT' || tx.type === 'TRANSFER_IN' || tx.type === 'RETURN') expect(tx.quantity).toBeGreaterThan(0);
      if (tx.type === 'EXPORT' || tx.type === 'TRANSFER_OUT' || tx.type === 'BORROW') expect(tx.quantity).toBeLessThan(0);
      expect(tx.quantity).not.toBe(0);
    }
    const limited = ledger.slice(0, 50);
    expect(limited.length).toBe(50);
  });

  it('chứng từ: khoảng 160 phiếu, đủ mọi loại và mọi trạng thái, mã đúng tiền tố, dòng hàng hợp lý', () => {
    expect(documents.length).toBeGreaterThanOrEqual(150);
    expect(documents.length).toBeLessThanOrEqual(175);
    expect(new Set(documents.map((doc) => doc.docType))).toEqual(new Set(STOCK_DOCUMENT_TYPES));
    expect(new Set(documents.map((doc) => doc.status))).toEqual(new Set(STOCK_DOCUMENT_STATUSES));
    expect(new Set(documents.map((doc) => doc.code)).size).toBe(documents.length);
    for (const doc of documents) {
      expect(doc.lines.length).toBeGreaterThan(0);
      expect(doc.code).toMatch(doc.docType === 'TRANSFER' ? /^PC-/ : doc.docType === 'ADJUSTMENT' ? /^PDC-/ : doc.docType.startsWith('RECEIPT_') ? /^PN-/ : /^PX-/);
      expect(doc.documentDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (doc.docType === 'TRANSFER') expect(doc.targetWarehouseCode && doc.targetWarehouseCode !== doc.warehouseCode).toBeTruthy();
      for (const line of doc.lines) {
        expect(line.quantity).toBeGreaterThan(0);
        if (doc.docType !== 'ADJUSTMENT' && !doc.reversesDocumentId) expect(line.direction).toBe(doc.docType.startsWith('RECEIPT_') ? 'IN' : 'OUT');
        if (line.serials) expect(line.serials.length).toBeLessThanOrEqual(line.quantity);
      }
    }
  });

  it('chứng từ phải duyệt chỉ đi qua Chờ duyệt, Đã duyệt; đã ghi sổ có người và thời điểm ghi sổ', () => {
    const needsApproval = (doc: StockDocument) => ['RECEIPT_OTHER', 'ISSUE_OTHER', 'ADJUSTMENT'].includes(doc.docType) || (['RECEIPT_PURCHASE', 'ISSUE_PROJECT'].includes(doc.docType) && !doc.sourceId);
    for (const doc of documents) {
      if (['PENDING', 'APPROVED', 'REJECTED'].includes(doc.status)) expect(needsApproval(doc)).toBe(true);
      if (doc.status === 'REJECTED') expect(doc.rejectReason).toBeTruthy();
      if (doc.status === 'POSTED') {
        expect(doc.postedBy && doc.postedAt).toBeTruthy();
        const exempt = doc.reversesDocumentId || doc.sourceType === 'stocktake' || doc.sourceType === 'asset' || doc.sourceType === 'OPENING_BALANCE' || doc.sourceType === 'procedure_instance';
        if (needsApproval(doc) && !exempt) expect(doc.approvedBy).toBeTruthy();
      }
      if (doc.status === 'CANCELLED') expect(doc.cancelledAt).toBeTruthy();
    }
  });

  it('có 12 phiếu nháp yêu cầu xuất từ đơn bán gắn giữ hàng, 3 phiếu nhập trả nháp từ đợt giao hàng, và các phiếu chờ duyệt', () => {
    const requests = documents.filter((doc) => doc.status === 'DRAFT' && ISSUE_REQUEST_TYPES.includes(doc.docType));
    expect(requests.length).toBe(12);
    for (const doc of requests) {
      expect(['crm_sales_order', 'crm_delivery', 'crm_warranty']).toContain(doc.sourceType);
      expect(doc.sourceId).toBeTruthy();
      expect(doc.lines.every((line) => Boolean(line.reservationId))).toBe(true);
    }
    expect(requests.filter((doc) => doc.sourceType === 'crm_sales_order' || doc.sourceType === 'crm_delivery').length).toBeGreaterThanOrEqual(10);
    const returns = documents.filter((doc) => doc.status === 'DRAFT' && doc.docType === 'RECEIPT_SALES_RETURN' && doc.sourceType === 'crm_delivery');
    expect(returns.length).toBe(3);
    for (const doc of returns) expect(doc.note).toMatch(/Nhập trả theo chứng từ [^\s:]+/);
    expect(documents.filter((doc) => doc.status === 'PENDING').length).toBeGreaterThanOrEqual(10);
  });
});

describe('dữ liệu mẫu Kho: danh sách gộp xuất/nhập, lọc và phân trang', () => {
  beforeAll(() => {
    resetDemoStore();
  });

  it('/stock-movements phân trang không lặp, đủ chứng từ lẫn bút toán cũ, sắp mới nhất trước', async () => {
    const seen = new Set<string>();
    let total = 0;
    let previous = '';
    for (let offset = 0; offset < 1000; offset += 40) {
      const page = await get<StockMovementPage>(`/stock-movements?limit=40&offset=${offset}`);
      total = page.total;
      for (const row of page.rows) {
        expect(seen.has(row.id)).toBe(false);
        seen.add(row.id);
        if (previous) expect(row.occurredAt <= previous).toBe(true);
        previous = row.occurredAt;
      }
      if (page.rows.length < 40) break;
    }
    expect(seen.size).toBe(total);
    const documentsOnly = await get<StockMovementPage>('/stock-movements?kind=document&limit=1');
    const legacyOnly = await get<StockMovementPage>('/stock-movements?kind=legacy&limit=1');
    expect(documentsOnly.total + legacyOnly.total).toBe(total);
    expect(legacyOnly.total).toBeGreaterThan(20);
    const typed = await get<StockMovementPage>('/stock-movements?docType=TRANSFER&limit=200');
    expect(typed.rows.every((row) => row.kind === 'document' && row.type === 'TRANSFER')).toBe(true);
  });

  it('lọc theo trạng thái, kho, nguồn, ngày và tìm kiếm; số chờ duyệt trên nhãn tab', async () => {
    const pending = await get<StockMovementPage>('/stock-movements?status=PENDING&limit=200');
    expect(pending.rows.length).toBe(pending.pendingCount);
    expect(pending.rows.every((row) => row.status === 'PENDING')).toBe(true);
    const bySource = await get<StockMovementPage>('/stock-movements?sourceType=crm_delivery&limit=200');
    expect(bySource.total).toBeGreaterThan(0);
    expect(bySource.rows.every((row) => row.sourceType === 'crm_delivery')).toBe(true);
    const manual = await get<StockMovementPage>('/stock-movements?sourceType=manual&limit=200');
    expect(manual.total).toBeGreaterThan(0);
    const byWarehouse = await get<StockMovementPage>('/stock-movements?warehouseCode=KHO-4&limit=200');
    expect(byWarehouse.rows.every((row) => row.warehouseCode === 'KHO-4' || row.targetWarehouseCode === 'KHO-4')).toBe(true);
    const sample = byWarehouse.rows[0];
    const searched = await get<StockMovementPage>(`/stock-movements?search=${encodeURIComponent(sample.code)}`);
    expect(searched.rows.map((row) => row.id)).toContain(sample.id);
    const future = await get<StockMovementPage>('/stock-movements?fromDate=2099-01-01');
    expect(future.total).toBe(0);
    await expect(get('/stock-movements?status=SAI')).rejects.toThrow('Trạng thái chứng từ không hợp lệ.');
  });

  it('/stock-documents cùng bộ lọc, phân trang không lặp và trả chi tiết theo id hoặc số chứng từ', async () => {
    const seen = new Set<string>();
    for (let offset = 0; offset < 400; offset += 50) {
      const page = await get<StockDocumentPage>(`/stock-documents?limit=50&offset=${offset}`);
      for (const doc of page.items) {
        expect(seen.has(doc.id)).toBe(false);
        seen.add(doc.id);
      }
      if (page.items.length < 50) {
        expect(seen.size).toBe(page.total);
        break;
      }
    }
    const requests = await get<StockDocumentPage>('/stock-documents?docTypes=ISSUE_SALES,ISSUE_WARRANTY&status=DRAFT&limit=200');
    expect(requests.total).toBe(12);
    const detail = await get<StockDocument>(`/stock-documents/${requests.items[0].id}`);
    expect(detail.lines.length).toBeGreaterThan(0);
    const byCode = await get<StockDocument>(`/stock-documents/${encodeURIComponent(detail.code)}`);
    expect(byCode.id).toBe(detail.id);
    await expect(get('/stock-documents/khong-co')).rejects.toThrow('Không tìm thấy chứng từ kho');
  });

  it('báo cáo tồn, nhập xuất, duyệt chứng từ trả đúng cấu trúc', async () => {
    const warehouse = await get<StockReport>('/reports/stock?groupBy=WAREHOUSE&limit=20');
    expect(warehouse.groupBy).toBe('WAREHOUSE');
    expect(warehouse.total).toBeGreaterThan(100);
    expect(warehouse.rows.length).toBe(20);
    const lot = await get<StockReport>('/reports/stock?groupBy=LOT&limit=20');
    expect(lot.groupBy === 'LOT' && lot.rows.length).toBeGreaterThan(0);
    const serial = await get<StockReport>('/reports/stock?groupBy=SERIAL&limit=20');
    expect(serial.groupBy === 'SERIAL' && serial.total).toBeGreaterThan(0);
    const movements = await get<StockMovementReport>('/reports/movements?fromDate=2000-01-01&limit=50');
    expect(movements.summary.map((row) => row.category)).toEqual(['RECEIPT', 'ISSUE', 'TRANSFER', 'SALES_RETURN', 'ADJUSTMENT', 'REVERSAL']);
    expect(movements.total).toBeGreaterThan(80);
    expect(movements.lines.length).toBe(50);
    const approvals = await get<{ rows: { status: string }[]; total: number }>('/reports/approvals?fromDate=2000-01-01&limit=200');
    expect(approvals.total).toBeGreaterThan(20);
  });
});

describe('dữ liệu mẫu Kho: thao tác ghi mô phỏng trong bộ nhớ', () => {
  beforeEach(() => {
    resetDemoStore();
  });

  const pageOf = (query: string) => get<StockDocumentPage>(`/stock-documents?${query}&limit=200`);
  const stockOf = async (warehouse: string, materialId: string) => (await get<MaterialInventory[]>(`/warehouses/${warehouse}/stock`)).find((row) => row.materialId === materialId);

  it('tạo phiếu nháp, sửa, gửi duyệt rồi không tự duyệt được phiếu do mình lập', async () => {
    const material = (await get<Material[]>('/materials')).find((item) => item.kind === 'STOCK' && item.trackingMode === 'NONE') as Material;
    const created = await post<StockDocument>('/stock-documents', { docType: 'RECEIPT_OTHER', warehouseCode: 'KHO-1', note: 'Thử', lines: [{ materialCode: material.code, quantity: 5 }] });
    expect(created.status).toBe('DRAFT');
    expect(created.code).toMatch(/^PN-/);
    const edited = await demoRequest<StockDocument>(`/stock-documents/${created.id}`, { method: 'PATCH', body: JSON.stringify({ note: 'Đã sửa', lines: [{ materialCode: material.code, quantity: 7 }] }) }, none);
    expect(edited.lines[0].quantity).toBe(7);
    await expect(post(`/stock-documents/${created.id}/post`)).rejects.toThrow('cần được duyệt');
    const submitted = await post<StockDocument>(`/stock-documents/${created.id}/submit`);
    expect(submitted.status).toBe('PENDING');
    await expect(post(`/stock-documents/${created.id}/approve`)).rejects.toThrow('Không được tự duyệt');
    const list = await get<StockMovementPage>('/stock-movements?status=PENDING&limit=200');
    expect(list.rows.map((row) => row.id)).toContain(created.id);
    await expect(post('/stock-documents', { docType: 'RECEIPT_OTHER', warehouseCode: 'KHO-1', lines: [] })).rejects.toThrow('ít nhất một dòng');
    await expect(post('/stock-documents', { docType: 'TRANSFER', warehouseCode: 'KHO-1', lines: [{ materialCode: material.code, quantity: 1 }] })).rejects.toThrow('kho đến');
  });

  it('duyệt phiếu của người khác rồi ghi sổ: tồn và sổ cái đổi đúng; ghi sổ lần hai bị từ chối', async () => {
    const pending = (await pageOf('status=PENDING&docType=RECEIPT_OTHER')).items[0];
    const line = pending.lines[0];
    const before = await stockOf(pending.warehouseCode, line.materialId);
    const ledgerBefore = (await get<InventoryTransaction[]>('/transactions?limit=1000')).length;
    const approved = await post<StockDocument>(`/stock-documents/${pending.id}/approve`);
    expect(approved.status).toBe('APPROVED');
    const posted = await post<PostedStockDocument>(`/stock-documents/${pending.id}/post`);
    expect(posted.document.status).toBe('POSTED');
    expect(posted.transactions.length).toBe(pending.lines.length);
    expect(posted.transactions.every((tx) => tx.quantity > 0 && tx.documentId === pending.id)).toBe(true);
    const after = await stockOf(pending.warehouseCode, line.materialId);
    const totalIn = pending.lines.filter((item) => item.materialId === line.materialId).reduce((sum, item) => sum + item.quantity, 0);
    expect((after?.quantity ?? 0) - (before?.quantity ?? 0)).toBe(totalIn);
    expect((await get<InventoryTransaction[]>('/transactions?limit=1000')).length).toBe(ledgerBefore + pending.lines.length);
    await expect(post(`/stock-documents/${pending.id}/post`)).rejects.toThrow('đã ghi sổ');
    const movements = await get<StockMovementPage>(`/stock-movements?search=${encodeURIComponent(pending.code)}`);
    expect(movements.rows.find((row) => row.id === pending.id)?.status).toBe('POSTED');
  });

  it('ghi sổ yêu cầu xuất từ đơn bán (mặt hàng thông thường): trừ tồn, nhả phần giữ, cập nhật giữ hàng', async () => {
    const drafts = (await pageOf('docTypes=ISSUE_SALES,ISSUE_WARRANTY&status=DRAFT')).items;
    const reservations = await get<Reservation[]>('/reservations');
    const materials = await get<Material[]>('/materials');
    const tracking = new Map(materials.map((material) => [material.id, material.trackingMode]));
    const draft = drafts.find((doc) => doc.lines.every((line) => tracking.get(line.materialId) === 'NONE')) as StockDocument;
    expect(draft).toBeDefined();
    const line = draft.lines[0];
    const before = await stockOf(draft.warehouseCode, line.materialId);
    const posted = await post<PostedStockDocument>(`/stock-documents/${draft.id}/post`);
    expect(posted.transactions.every((tx) => tx.quantity < 0)).toBe(true);
    const after = await stockOf(draft.warehouseCode, line.materialId);
    expect((before?.quantity ?? 0) - (after?.quantity ?? 0)).toBe(line.quantity);
    expect((before?.quantityReserved ?? 0) - (after?.quantityReserved ?? 0)).toBe(line.quantity);
    expect(after?.available).toBe(before?.available);
    const reservation = (await get<Reservation[]>('/reservations')).find((item) => item.id === line.reservationId) as Reservation;
    expect(reservation.items?.find((item) => item.materialId === line.materialId)?.quantityIssued).toBe(line.quantity);
    expect(['COMPLETED', 'PARTIALLY_ISSUED']).toContain(reservation.status);
    expect(reservations.find((item) => item.id === line.reservationId)?.status).toBe('RESERVED');
  });

  it('xuất vượt tồn khả dụng bị từ chối; hàng theo serial thiếu serial không ghi sổ được', async () => {
    const material = (await get<Material[]>('/materials')).find((item) => item.kind === 'STOCK' && item.trackingMode === 'NONE') as Material;
    const row = (await get<MaterialInventory[]>('/warehouses/KHO-1/stock')).find((item) => item.materialId === material.id);
    const created = await post<StockDocument>('/stock-documents', { docType: 'ISSUE_PROJECT', warehouseCode: 'KHO-1', sourceType: 'maintenance', sourceId: '11111111-1111-4111-8111-111111111111', lines: [{ materialCode: material.code, quantity: (row?.available ?? 0) + 1000 }] });
    await expect(post(`/stock-documents/${created.id}/post`)).rejects.toThrow('Không đủ tồn khả dụng');
    const draft = (await pageOf('docTypes=ISSUE_SALES&status=DRAFT')).items.find((doc) => doc.lines.some((line) => line.materialCode.startsWith('MC-24') && (line.serials?.length ?? 0) < line.quantity));
    if (draft) await expect(post(`/stock-documents/${draft.id}/post`)).rejects.toThrow('serial');
  });

  it('từ chối cần lý do, huỷ phiếu, đảo chứng từ đã ghi sổ của người khác', async () => {
    const pending = (await pageOf('status=PENDING')).items;
    await expect(post(`/stock-documents/${pending[0].id}/reject`, { reason: '  ' })).rejects.toThrow('lý do');
    const rejected = await post<StockDocument>(`/stock-documents/${pending[0].id}/reject`, { reason: 'Sai kho nhận' });
    expect(rejected).toMatchObject({ status: 'REJECTED', rejectReason: 'Sai kho nhận' });
    await expect(post(`/stock-documents/${rejected.id}/approve`)).rejects.toThrow('Không thể chuyển');
    const cancelled = await post<StockDocument>(`/stock-documents/${pending[1].id}/cancel`);
    expect(cancelled.status).toBe('CANCELLED');
    await expect(post(`/stock-documents/${pending[1].id}/cancel`)).rejects.toThrow('Không thể chuyển');
    const posted = (await pageOf('status=POSTED&docType=ISSUE_OTHER')).items;
    const reversed = new Set(posted.map((doc) => doc.reversesDocumentId).filter(Boolean));
    const original = posted.find((doc) => !doc.reversesDocumentId && !reversed.has(doc.id)) as StockDocument;
    expect(original).toBeDefined();
    const before = await stockOf(original.warehouseCode, original.lines[0].materialId);
    const reversal = await post<PostedStockDocument>(`/stock-documents/${original.id}/reverse`);
    expect(reversal.document.reversesDocumentId).toBe(original.id);
    expect(reversal.transactions.every((tx) => tx.quantity > 0)).toBe(true);
    const after = await stockOf(original.warehouseCode, original.lines[0].materialId);
    expect((after?.quantity ?? 0) - (before?.quantity ?? 0)).toBeGreaterThan(0);
    await expect(post(`/stock-documents/${original.id}/reverse`)).rejects.toThrow('đã được đảo');
  });

  it('mọi thao tác ghi khác bị chặn bằng lời báo dữ liệu mẫu và không đổi gì', async () => {
    const attempts: [string, string][] = [
      ['POST', '/receipts'],
      ['POST', '/issues'],
      ['POST', '/transfers'],
      ['POST', '/movements/batch'],
      ['POST', '/materials'],
      ['PATCH', '/materials/CAP-TT-01'],
      ['DELETE', '/materials/CAP-TT-01'],
      ['POST', '/reservations'],
      ['POST', '/assets'],
      ['PUT', '/settings/catalog.unit'],
      ['POST', '/stocktakes'],
      ['POST', '/custody/assign'],
    ];
    const before = (await get<InventoryTransaction[]>('/transactions?limit=1000')).length;
    for (const [method, path] of attempts) {
      await expect(demoRequest(path, { method, body: '{}' }, none)).rejects.toThrow(DEMO_READ_ONLY_MESSAGE);
    }
    expect((await get<InventoryTransaction[]>('/transactions?limit=1000')).length).toBe(before);
    expect(DEMO_READ_ONLY_MESSAGE).toBe('Đang xem dữ liệu mẫu: thao tác này không được lưu.');
  });

  it('endpoint đọc chưa hỗ trợ trả mảng rỗng, quyền thật được ưu tiên khi đọc được', async () => {
    expect(await get('/khong-ho-tro')).toEqual([]);
    const real = { canManage: false, canWriteTransactions: true };
    const capabilities = await demoRequest<DemoCapabilities>('/capabilities', undefined, () => Promise.resolve(real));
    expect(capabilities).toEqual(real);
  });

  it('dữ liệu ổn định giữa các lần nạp (cùng hạt giống)', async () => {
    const first = (await pageOf('')).items.map((doc) => doc.code);
    resetDemoStore();
    const second = (await pageOf('')).items.map((doc) => doc.code);
    expect(second.length).toBe(first.length);
    expect(second.map((code) => code.replace(/-\d+-/, '-'))).toEqual(first.map((code) => code.replace(/-\d+-/, '-')));
  });
});
