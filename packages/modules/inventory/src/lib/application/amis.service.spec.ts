import type { AmisCatalogKind, AmisSyncRun } from '@enterprise-platform/contracts-inventory';
import { AmisApiError, type AmisBalanceEntry, type AmisCatalogEntry, type AmisEnvelope } from '../domain/amis.js';
import { AmisTenantSecrets } from '../infrastructure/amis-secrets.js';
import type {
  AmisAppConfig,
  AmisConnectionPatch,
  AmisConnectionRow,
  AmisErpCatalogRow,
  AmisGatewayPort,
  AmisPlatformPort,
  AmisStore,
  AmisStoredBalance,
} from './amis.port.js';
import { AmisService } from './amis.service.js';
import type { InventoryActor } from './inventory.application.js';

const TENANT = 'tenant-poso';
const SECRETS = AmisTenantSecrets.fromSecret('khoá-gốc-amis-giả-đủ-dài-cho-bài-kiểm-tra-0123456789');
const APP: AmisAppConfig = { clientId: 'client-id-giả', baseUrl: 'https://misa.example/apis' };
const MANAGER: InventoryActor = { tenantId: TENANT, userId: 'u-1', displayName: 'Quản lý', canManage: true, canReadCost: true };
const VIEWER: InventoryActor = { tenantId: TENANT, userId: 'u-2', displayName: 'Thủ kho', canManage: false, canReadCost: false };

const EMPTY: AmisConnectionRow = {
  enabled: false, mode: 'pull', orgCompanyCode: null, accessCodeEnc: null, accessTokenEnc: null, tokenExpiresAt: null, intervalMinutes: 15,
  status: 'unconfigured', lastError: null, lastErrorCode: null, blockedUntil: null, companyName: null, lastCatalogSyncAt: null,
  lastCatalogFullAt: null, lastBalanceSyncAt: null, lastBalanceFullAt: null, cursors: {}, updatedAt: null,
};

class MemoryStore implements AmisStore {
  row?: AmisConnectionRow;
  catalogRows = new Map<string, AmisCatalogEntry>();
  balanceRows = new Map<string, AmisBalanceEntry>();
  runsLog: (AmisSyncRun & { counts: Record<string, number> })[] = [];
  erp: Record<'item' | 'stock' | 'unit', AmisErpCatalogRow[]> = { item: [], stock: [], unit: [] };
  touched = false;
  locked = false;
  isReady = true;

  async ready() { return this.isReady; }
  async connection() { this.touched = true; return this.row; }
  async updateConnection(_tenant: string, patch: AmisConnectionPatch) {
    const { updatedBy: _ignored, ...rest } = patch;
    this.row = { ...(this.row ?? EMPTY), ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)) } as AmisConnectionRow;
  }
  async tryLock() {
    if (this.locked) return undefined;
    this.locked = true;
    return async () => { this.locked = false; };
  }
  async replaceCatalog(_t: string, kind: AmisCatalogKind, entries: readonly AmisCatalogEntry[]) {
    for (const key of [...this.catalogRows.keys()]) if (key.startsWith(`${kind}:`)) this.catalogRows.delete(key);
    for (const entry of entries) this.catalogRows.set(`${kind}:${entry.amisId}`, entry);
  }
  async upsertCatalog(_t: string, entries: readonly AmisCatalogEntry[]) { for (const entry of entries) this.catalogRows.set(`${entry.kind}:${entry.amisId}`, entry); }
  async deleteCatalog(_t: string, kind: AmisCatalogKind, ids: readonly string[]) { for (const id of ids) this.catalogRows.delete(`${kind}:${id}`); }
  async replaceBalances(_t: string, entries: readonly AmisBalanceEntry[]) {
    this.balanceRows.clear();
    for (const entry of entries) this.balanceRows.set(`${entry.stockId}:${entry.itemId}:${entry.lotNo}`, entry);
  }
  async upsertBalances(_t: string, entries: readonly AmisBalanceEntry[]) { for (const entry of entries) this.balanceRows.set(`${entry.stockId}:${entry.itemId}:${entry.lotNo}`, entry); }
  async deleteBalances(_t: string, keys: readonly { stockId: string; itemId: string; lotNo: string }[]) { for (const key of keys) this.balanceRows.delete(`${key.stockId}:${key.itemId}:${key.lotNo}`); }
  async counts() {
    const count = (kind: string) => [...this.catalogRows.keys()].filter((key) => key.startsWith(`${kind}:`)).length;
    return { items: count('item'), stocks: count('stock'), units: count('unit'), accountObjects: count('account_object'), balances: this.balanceRows.size };
  }
  async catalog(_t: string, kind: AmisCatalogKind) {
    return [...this.catalogRows.values()].filter((entry) => entry.kind === kind && entry.code).map((entry) => ({ code: entry.code as string, name: entry.name, unit: entry.unitName, inactive: entry.inactive }));
  }
  async erpCatalog(_t: string, kind: 'item' | 'stock' | 'unit') { return this.erp[kind]; }
  async balances(): Promise<{ total: number; rows: AmisStoredBalance[] }> {
    const rows = [...this.balanceRows.values()].map((entry) => ({ ...entry, erpQuantity: 3, syncedAt: new Date('2026-12-28T00:00:00Z') }));
    return { total: rows.length, rows };
  }
  async startRun(_t: string, trigger: AmisSyncRun['trigger'], fullRefresh: boolean) {
    const id = String(this.runsLog.length + 1);
    this.runsLog.push({ id, trigger, fullRefresh, startedAt: '', finishedAt: null, ok: null, counts: {}, errorCode: null, error: null });
    return id;
  }
  async finishRun(_t: string, id: string, result: { ok: boolean; counts: Record<string, number>; errorCode?: string; error?: string }) {
    const run = this.runsLog.find((item) => item.id === id);
    if (run) Object.assign(run, { ok: result.ok, counts: result.counts, errorCode: result.errorCode ?? null, error: result.error ?? null });
  }
  async runs() { return this.runsLog; }
}

/** MISA giả: danh mục và tồn kho theo `data_type`, đếm mọi lời gọi, có thể bắt lỗi theo đường dẫn. */
class FakeMisa implements AmisGatewayPort {
  calls: { path: string; body: unknown; token?: string }[] = [];
  tokens = 0;
  dictionary: Record<number, Record<string, unknown>[]> = {
    3: [{ stock_id: 's1', stock_code: 'KHO01', stock_name: 'Kho chính' }],
    4: [{ unit_id: 'u1', unit_name: 'Cái' }],
    2: [
      { inventory_item_id: 'i1', inventory_item_code: 'VT01', inventory_item_name: 'Van bi', unit_name: 'Cái' },
      { inventory_item_id: 'i2', inventory_item_code: 'VT02', inventory_item_name: 'Ống thép', unit_name: 'Cây' },
    ],
    1: [{ account_object_id: 'a1', account_object_code: 'NCC01', account_object_name: 'NCC A', is_vendor: true }],
  };
  balances: Record<string, unknown>[] = [
    { stock_id: 's1', stock_code: 'KHO01', inventory_item_id: 'i1', inventory_item_code: 'VT01', quantity_balance: 5, amount_balance: 500000, unit_price: 100000 },
  ];
  failOn?: { path: string; error: AmisApiError; times: number };
  tokenError?: AmisApiError;
  blocked?: Date;

  blockedUntil() { return this.blocked; }

  async token(_app: AmisAppConfig, accessCode: string, org: string) {
    this.tokens += 1;
    this.calls.push({ path: '/amiskt/v1/token', body: { accessCode, org } });
    if (this.tokenError) throw this.tokenError;
    return { token: `tok-${this.tokens}`, expiresAt: new Date('2026-12-29T00:00:00Z') };
  }

  async call(_app: AmisAppConfig, token: string, path: string, body: unknown): Promise<AmisEnvelope> {
    this.calls.push({ path, body, token });
    if (this.failOn && this.failOn.path === path && this.failOn.times > 0) {
      this.failOn.times -= 1;
      throw this.failOn.error;
    }
    const request = body as { data_type?: number; skip?: number; take?: number };
    const page = <T>(rows: T[]) => rows.slice(request.skip ?? 0, (request.skip ?? 0) + (request.take ?? rows.length));
    if (path === '/amiskt/v1/get_dictionary') return { success: true, data: page(this.dictionary[request.data_type ?? 0] ?? []), customData: '2026-12-28 09:00:00' };
    if (path === '/amiskt/v1/get_list_inventory_balance') return { success: true, data: page(this.balances), customData: null };
    if (path === '/amiskt/v1/get_company_info') return { success: true, data: '{"company_name":"CÔNG TY POSOTEC"}', customData: null };
    return { success: true, data: [], customData: null };
  }
}

function platform(featureEnabled = true, app: AmisAppConfig | null = APP): AmisPlatformPort & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async appConfig() { asked.push('app'); return app ?? undefined; },
    async featureEnabled() { asked.push('feature'); return featureEnabled; },
  };
}

const NOW = new Date('2026-12-28T05:00:00Z');

async function configured(store = new MemoryStore(), misa = new FakeMisa()) {
  const service = new AmisService(store, misa, platform(), SECRETS, () => NOW);
  await service.saveConnection(MANAGER, { orgCompanyCode: 'posotec', accessCode: 'ma-ket-noi-that', enabled: true });
  return { service, store, misa };
}

describe('AmisService: công ty KHÔNG bật tính năng', () => {
  it('status báo không khả dụng; tick không đọc DB AMIS, không gọi MISA; route khác trả 404', async () => {
    const store = new MemoryStore();
    const misa = new FakeMisa();
    const service = new AmisService(store, misa, platform(false), SECRETS, () => NOW);
    expect(await service.status(VIEWER)).toMatchObject({ available: false, featureEnabled: false });
    expect(await service.tick(TENANT)).toEqual({ started: false, skipped: 'disabled' });
    expect(store.touched).toBe(false);
    expect(misa.calls).toHaveLength(0);
    await expect(service.reconciliation(VIEWER, {})).rejects.toMatchObject({ code: 'AMIS_DISABLED', statusCode: 404 });
    await expect(service.saveConnection(MANAGER, { orgCompanyCode: 'x1' })).rejects.toMatchObject({ code: 'AMIS_DISABLED' });
  });

  it('thiếu khoá AMIS_SECRET_KEY hoặc Super admin chưa đặt Client ID: không khả dụng', async () => {
    expect((await new AmisService(new MemoryStore(), new FakeMisa(), platform(), undefined).status(VIEWER)).available).toBe(false);
    expect((await new AmisService(new MemoryStore(), new FakeMisa(), platform(true, null), SECRETS).status(VIEWER)).available).toBe(false);
  });
});

describe('AmisService: cấu hình', () => {
  it('mã kết nối chỉ ghi, lưu mã hoá; status không chứa mã', async () => {
    const { service, store } = await configured();
    expect(store.row?.accessCodeEnc).toMatch(/^v1\./);
    expect(store.row?.accessCodeEnc).not.toContain('ma-ket-noi-that');
    const status = await service.status(VIEWER);
    expect(status).toMatchObject({ available: true, configured: true, accessCodeSet: true, orgCompanyCode: 'posotec', enabled: true });
    expect(JSON.stringify(status)).not.toContain('ma-ket-noi-that');
  });

  it('chỉ người có quyền quản lý kho mới cấu hình; mã công ty phải hợp lệ; chế độ push chưa mở', async () => {
    const service = new AmisService(new MemoryStore(), new FakeMisa(), platform(), SECRETS, () => NOW);
    await expect(service.saveConnection(VIEWER, { orgCompanyCode: 'posotec' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.saveConnection(MANAGER, { orgCompanyCode: 'có dấu' })).rejects.toMatchObject({ code: 'AMIS_INVALID_INPUT' });
    await expect(service.saveConnection(MANAGER, { mode: 'push' })).rejects.toMatchObject({ code: 'AMIS_MODE_UNAVAILABLE' });
    await expect(service.saveConnection(MANAGER, { intervalMinutes: 2 })).rejects.toMatchObject({ code: 'AMIS_INVALID_INPUT' });
  });

  it('đổi mã kết nối bỏ token cũ và buộc lấy lại toàn bộ', async () => {
    const { service, store } = await configured();
    await store.updateConnection(TENANT, { accessTokenEnc: 'v1.x', lastCatalogFullAt: NOW, cursors: { item: 'c' } });
    await service.saveConnection(MANAGER, { accessCode: 'ma-moi' });
    expect(store.row).toMatchObject({ accessTokenEnc: null, lastCatalogFullAt: null, cursors: {}, status: 'unconfigured' });
  });

  it('kiểm tra kết nối: xin token mới, lấy tên công ty; lỗi thì báo câu tiếng Việt', async () => {
    const { service, store, misa } = await configured();
    expect(await service.test(MANAGER)).toMatchObject({ ok: true, companyName: 'CÔNG TY POSOTEC' });
    expect(store.row?.status).toBe('ok');
    misa.tokenError = new AmisApiError('AMIS_TOKEN_REJECTED', 200);
    expect(await service.test(MANAGER)).toMatchObject({ ok: false, code: 'AMIS_TOKEN_REJECTED', message: expect.stringContaining('mã kết nối') });
    expect(store.row).toMatchObject({ status: 'error', lastErrorCode: 'AMIS_TOKEN_REJECTED' });
  });
});

describe('AmisService: đồng bộ (pull)', () => {
  it('lần đầu lấy toàn bộ danh mục + tồn kho, giữ mốc, không lưu nhân viên', async () => {
    const { service, store, misa } = await configured();
    misa.dictionary[1].push({ account_object_id: 'e1', account_object_code: 'NV01', is_employee: true });
    expect(await service.run(TENANT, 'manual', false, 'u-1')).toBe(true);
    expect(await store.counts()).toEqual({ items: 2, stocks: 1, units: 1, accountObjects: 1, balances: 1 });
    expect(store.row).toMatchObject({ status: 'ok', cursors: { item: '2026-12-28 09:00:00' } });
    expect(store.runsLog[0]).toMatchObject({ ok: true, fullRefresh: true, counts: { item: 2, balances: 1 } });
    // Một token cho cả lượt.
    expect(misa.tokens).toBe(1);
    // Lượt đầu không hỏi danh mục đã xoá (thay toàn bộ bản chụp).
    expect(misa.calls.some((call) => call.path.includes('_delete'))).toBe(false);
  });

  it('lần sau (trong 24 giờ) chỉ lấy phần thay đổi theo mốc và xoá mục MISA báo đã xoá', async () => {
    const { service, store, misa } = await configured();
    await service.run(TENANT, 'manual', false, null);
    misa.calls = [];
    await service.run(TENANT, 'schedule', false, null);
    const dictionaryCall = misa.calls.find((call) => call.path === '/amiskt/v1/get_dictionary');
    expect((dictionaryCall?.body as { last_sync_time: string }).last_sync_time).toBe('2026-12-28 09:00:00');
    expect(misa.calls.some((call) => call.path === '/amiskt/v1/get_dictionary_delete')).toBe(true);
    expect(store.runsLog[1]).toMatchObject({ ok: true, fullRefresh: false });
  });

  it('token hết hạn giữa chừng: xin lại đúng một lần rồi chạy tiếp', async () => {
    const { service, misa } = await configured();
    misa.failOn = { path: '/amiskt/v1/get_dictionary', error: new AmisApiError('ExpiredToken', 401), times: 1 };
    expect(await service.run(TENANT, 'manual', false, null)).toBe(true);
    expect(misa.tokens).toBe(2);
  });

  it('lỗi khác: dừng ngay ở lỗi đầu tiên (không dồn lỗi làm MISA khoá Client ID), ghi trạng thái và nhật ký', async () => {
    const { service, store, misa } = await configured();
    misa.failOn = { path: '/amiskt/v1/get_dictionary', error: new AmisApiError('InvalidParam', 400), times: 5 };
    expect(await service.run(TENANT, 'manual', false, null)).toBe(false);
    expect(misa.calls.filter((call) => call.path === '/amiskt/v1/get_dictionary')).toHaveLength(1);
    expect(store.row).toMatchObject({ status: 'error', lastErrorCode: 'InvalidParam' });
    expect(store.runsLog[0]).toMatchObject({ ok: false, errorCode: 'InvalidParam' });
  });

  it('lỗi cấu hình: tick không tự chạy lại tới khi người dùng sửa cấu hình', async () => {
    const { service, store, misa } = await configured();
    misa.failOn = { path: '/amiskt/v1/get_dictionary', error: new AmisApiError('AppIDDisconnect', 200), times: 1 };
    await service.run(TENANT, 'manual', false, null);
    expect(await service.tick(TENANT)).toEqual({ started: false, skipped: 'needs_attention' });
    await service.saveConnection(MANAGER, { accessCode: 'ma-moi' });
    expect(store.row?.status).toBe('unconfigured');
  });

  it('MISA đang khoá Client ID: tick và đồng bộ tay đều không gọi', async () => {
    const { service, misa } = await configured();
    misa.blocked = new Date('2026-12-28T06:00:00Z');
    expect(await service.tick(TENANT)).toEqual({ started: false, skipped: 'blocked' });
    expect(await service.startSync(MANAGER, false)).toMatchObject({ started: false });
    expect(misa.calls).toHaveLength(0);
  });

  it('tick: chưa đến hạn thì bỏ qua; đang có lượt khác giữ khoá thì không chạy chồng', async () => {
    const { service, store } = await configured();
    await store.updateConnection(TENANT, { lastBalanceSyncAt: new Date(NOW.getTime() - 5 * 60_000) });
    expect(await service.tick(TENANT)).toEqual({ started: false, skipped: 'not_due' });
    store.locked = true;
    expect(await service.run(TENANT, 'manual', false, null)).toBe(false);
  });
});

describe('AmisService: đối chiếu và tồn kho', () => {
  it('đối chiếu mã hàng ERP với AMIS, lọc theo nhóm', async () => {
    const { service, store } = await configured();
    await service.run(TENANT, 'manual', false, null);
    store.erp.item = [{ code: 'VT01', name: 'Van bi', unit: 'Cái' }, { code: 'VT05', name: 'Chỉ ERP', unit: 'Cái' }];
    const result = await service.reconciliation(VIEWER, { kind: 'item' });
    expect(result.summary).toEqual({ matched: 1, name_differs: 0, erp_only: 1, amis_only: 1 });
    expect((await service.reconciliation(VIEWER, { kind: 'item', state: 'amis_only' })).rows.map((row) => row.code)).toEqual(['VT02']);
  });

  it('tồn kho AMIS: ẩn giá trị, đơn giá với người không có quyền xem giá vốn', async () => {
    const { service } = await configured();
    await service.run(TENANT, 'manual', false, null);
    expect((await service.balances(VIEWER, {})).rows[0]).toMatchObject({ itemCode: 'VT01', quantity: 5, amount: null, unitPrice: null, erpQuantity: 3 });
    expect((await service.balances(MANAGER, {})).rows[0]).toMatchObject({ amount: 500000, unitPrice: 100000 });
  });
});
