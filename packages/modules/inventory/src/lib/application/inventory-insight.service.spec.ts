import type { InventoryActor } from './inventory.application.js';
import type {
  InventoryInsightStore,
  InventoryItemProfileCore,
  LookupMatch,
} from './inventory-insight-store.port.js';
import { InventoryInsightService, canSeeCost } from './inventory-insight.service.js';
import { InventoryError } from '../domain/inventory.error.js';

const reader: InventoryActor = { tenantId: 't1', userId: 'u1', displayName: 'Người xem', canManage: false };
const keeper: InventoryActor = { ...reader, canWriteTransactions: true, canReadCost: true };

const core = (over: Partial<InventoryItemProfileCore> = {}): InventoryItemProfileCore => ({
  kind: 'MATERIAL',
  code: 'VT-001',
  name: 'Bu lông M10',
  unit: 'Cái',
  isActive: true,
  trackingMode: 'NONE',
  minStock: 10,
  maxStock: 50,
  totals: { onHand: 8, reserved: 0, blocked: 0, available: 8 },
  avgCost: 1250,
  byWarehouse: [],
  lots: [],
  reservations: [],
  recentTransactions: [],
  usedInAssets: [],
  ...over,
});

const match = (over: Partial<LookupMatch> = {}): LookupMatch => ({
  materialId: 'm1',
  code: 'VT-001',
  name: 'Bu lông M10',
  kind: 'MATERIAL',
  unit: 'Cái',
  matchedBy: 'CODE',
  matchedValue: 'VT-001',
  ...over,
});

function fakeStore(matches: LookupMatch[], profile: InventoryItemProfileCore | null = core()) {
  const calls = { findMatches: [] as string[], recheck: [] as string[] };
  const store: InventoryInsightStore = {
    stockLevels: jest.fn(async () => ({
      rows: [],
      total: 0,
      summary: { OK: 0, NEAR_MIN: 0, BELOW_MIN: 0, OUT: 0, NO_NORM: 0 },
    })),
    findMatches: jest.fn(async (_tenant: string, code: string) => {
      calls.findMatches.push(code);
      return matches;
    }),
    loadProfile: jest.fn(async () => profile),
    recheckLowStock: jest.fn(async (_tenant: string, code: string) => {
      calls.recheck.push(code);
      return true;
    }),
  };
  return { store, calls };
}

describe('InventoryInsightService.lookup', () => {
  it('một mặt hàng khớp mã: trả hồ sơ kèm trạng thái tồn và cách khớp', async () => {
    const { store, calls } = fakeStore([match()]);
    const result = await new InventoryInsightService(store).lookup(keeper, '  vt-001\r\n');
    expect(calls.findMatches).toEqual(['vt-001']);
    expect(result.candidates).toEqual([]);
    expect(result.profile).toMatchObject({
      code: 'VT-001',
      stockStatus: 'BELOW_MIN',
      matchedBy: 'CODE',
      matchedValue: 'VT-001',
      avgCost: 1250,
      costVisible: true,
    });
  });

  it('mã vạch khớp: ghi nhận cách khớp', async () => {
    const { store } = fakeStore([match({ matchedBy: 'BARCODE', matchedValue: '8930001' })]);
    const result = await new InventoryInsightService(store).lookup(keeper, '8930001');
    expect(result.profile?.matchedBy).toBe('BARCODE');
    expect(result.profile?.matchedValue).toBe('8930001');
  });

  it('người chỉ đọc không thấy giá vốn', async () => {
    const { store } = fakeStore([match()]);
    const result = await new InventoryInsightService(store).lookup(reader, 'VT-001');
    expect(result.profile?.avgCost).toBeNull();
    expect(result.profile?.costVisible).toBe(false);
  });

  it('đường nội bộ không trả giá vốn dù actor có quyền ghi', async () => {
    const { store } = fakeStore([match()]);
    const result = await new InventoryInsightService(store).lookup(keeper, 'VT-001', { includeCost: false });
    expect(result.profile?.avgCost).toBeNull();
  });

  it('nhiều mặt hàng khớp: trả danh sách chọn, không có hồ sơ', async () => {
    const { store } = fakeStore([
      match({ materialId: 'a', code: 'A-1', matchedBy: 'SERIAL', matchedValue: 'SN9' }),
      match({ materialId: 'b', code: 'B-1', matchedBy: 'SERIAL', matchedValue: 'SN9' }),
    ]);
    const result = await new InventoryInsightService(store).lookup(keeper, 'SN9');
    expect(result.profile).toBeUndefined();
    expect(result.candidates.map((item) => item.code)).toEqual(['A-1', 'B-1']);
    expect(store.loadProfile).not.toHaveBeenCalled();
  });

  it('hai mã chỉ khác hoa thường: ưu tiên mã đúng chữ', async () => {
    const { store } = fakeStore([match({ materialId: 'a', code: 'vt-001' }), match({ materialId: 'b', code: 'VT-001' })]);
    const result = await new InventoryInsightService(store).lookup(keeper, 'VT-001');
    expect(result.profile?.code).toBe('VT-001');
  });

  it('không tìm thấy: 404 có chữ rõ ràng', async () => {
    const { store } = fakeStore([]);
    await expect(new InventoryInsightService(store).lookup(keeper, 'KHONG-CO')).rejects.toMatchObject({
      code: 'LOOKUP_NOT_FOUND',
      statusCode: 404,
      message: expect.stringContaining('KHONG-CO'),
    });
  });

  it('mã rỗng hoặc quá dài: lỗi nhập, không chạy truy vấn', async () => {
    const { store } = fakeStore([]);
    const service = new InventoryInsightService(store);
    await expect(service.lookup(keeper, '   ')).rejects.toBeInstanceOf(InventoryError);
    await expect(service.lookup(keeper, 'x'.repeat(300))).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(store.findMatches).not.toHaveBeenCalled();
  });

  it('thiết bị: hồ sơ mang thông tin thiết bị và không bị đánh giá theo định mức khi chưa đặt', async () => {
    const { store } = fakeStore(
      [match({ kind: 'ASSET', code: 'AST-MBA-KHO-01' })],
      core({
        kind: 'ASSET',
        code: 'AST-MBA-KHO-01',
        minStock: 0,
        maxStock: 0,
        totals: { onHand: 0, reserved: 0, blocked: 0, available: 0 },
        asset: { location: [{ code: 'KHO', name: 'Kho' }], children: [], spareParts: [] },
      }),
    );
    const result = await new InventoryInsightService(store).lookup(keeper, 'ast-mba-kho-01');
    expect(result.profile?.asset?.location).toEqual([{ code: 'KHO', name: 'Kho' }]);
    expect(result.profile?.stockStatus).toBe('NO_NORM');
  });

  it('liên kết quét được rút lấy mã', async () => {
    const { store, calls } = fakeStore([match()]);
    await new InventoryInsightService(store).lookup(keeper, 'https://x/modules/inventory#stock/scan/VT-001');
    expect(calls.findMatches).toEqual(['VT-001']);
  });
});

describe('InventoryInsightService.stockLevels', () => {
  it('mặc định sắp theo trạng thái, 50 dòng, trang đầu', async () => {
    const { store } = fakeStore([]);
    const page = await new InventoryInsightService(store).stockLevels(reader, {});
    expect(store.stockLevels).toHaveBeenCalledWith(
      't1',
      { search: undefined, status: undefined, needOrder: false, category: undefined, warehouseCode: undefined },
      { sort: 'status', direction: 'asc', limit: 50, offset: 0 },
    );
    expect(page).toMatchObject({ limit: 50, offset: 0, total: 0 });
  });

  it('giới hạn cỡ trang và cắt chuỗi tìm', async () => {
    const { store } = fakeStore([]);
    await new InventoryInsightService(store).stockLevels(reader, {
      limit: 999_999,
      offset: -4,
      search: ` ${'a'.repeat(300)} `,
      direction: 'desc',
      sort: 'available',
    });
    const [, filter, paging] = (store.stockLevels as jest.Mock).mock.calls[0];
    expect(paging).toEqual({ sort: 'available', direction: 'desc', limit: 5000, offset: 0 });
    expect(filter.search).toHaveLength(100);
  });

  it('khoá sắp xếp và trạng thái lạ bị từ chối (không lọt vào SQL)', async () => {
    const { store } = fakeStore([]);
    const service = new InventoryInsightService(store);
    await expect(service.stockLevels(reader, { sort: 'code; DROP TABLE x' as never })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.stockLevels(reader, { status: 'XYZ' as never })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(store.stockLevels).not.toHaveBeenCalled();
  });
});

describe('kiểm lại cảnh báo khi đổi định mức', () => {
  it('chuyển cho kho dữ liệu kiểm lại', async () => {
    const { store, calls } = fakeStore([]);
    await new InventoryInsightService(store).onLevelsChanged('t1', 'VT-001');
    expect(calls.recheck).toEqual(['VT-001']);
  });

  it('lỗi khi kiểm lại không làm hỏng việc lưu', async () => {
    const { store } = fakeStore([]);
    (store.recheckLowStock as jest.Mock).mockRejectedValueOnce(new Error('db'));
    await expect(new InventoryInsightService(store).onLevelsChanged('t1', 'VT-001')).resolves.toBeUndefined();
  });
});

describe('canSeeCost', () => {
  it('quản trị hoặc người có quyền xem giá vốn mới thấy; người chỉ ghi/duyệt hoặc chỉ đọc không thấy', () => {
    expect(canSeeCost({ ...reader, canManage: true })).toBe(true);
    expect(canSeeCost({ ...reader, canReadCost: true })).toBe(true);
    expect(canSeeCost({ ...keeper, canReadCost: false })).toBe(false);
    expect(canSeeCost({ ...reader, canApproveDocuments: true, canReadCost: false })).toBe(false);
    expect(canSeeCost(reader)).toBe(false);
  });
});
