import type {
  AmisBalanceList,
  AmisCatalogKind,
  AmisMatchState,
  AmisReconcileKind,
  AmisReconcileResult,
  AmisStatus,
  AmisSyncRun,
  AmisSyncStartResult,
  AmisTestResult,
  SaveAmisConnectionRequest,
} from '@enterprise-platform/contracts-inventory';
import { AMIS_MATCH_STATES } from '@enterprise-platform/contracts-inventory';
import {
  AMIS_CONFIG_ERROR_CODES,
  AMIS_DICTIONARY_TYPE,
  AmisApiError,
  amisErrorMessage,
  balanceEntry,
  catalogEntry,
  dataRows,
  deletedCatalogId,
  maybeJson,
  needsFullRefresh,
  nextCursor,
  normalizeCode,
  normalizeName,
  reconcile,
  summarize,
  syncDue,
  validOrgCompanyCode,
  type AmisBalanceEntry,
  type AmisCatalogEntry,
} from '../domain/amis.js';
import { InventoryError } from '../domain/inventory.error.js';
import type {
  AmisAppConfig,
  AmisConnectionPatch,
  AmisConnectionRow,
  AmisGatewayPort,
  AmisPlatformPort,
  AmisSecretsPort,
  AmisStore,
} from './amis.port.js';
import type { InventoryActor } from './inventory.application.js';

/** Thứ tự lấy danh mục: kho, đơn vị trước (hàng hoá tham chiếu tới), đối tượng sau cùng. */
const CATALOG_ORDER: readonly AmisCatalogKind[] = ['stock', 'unit', 'item', 'account_object'];
const DICTIONARY_PAGE = 1000;
const BALANCE_PAGE = 100;
const MAX_PAGES = 2000;
/** Một lượt đồng bộ chạy tối đa 10 phút; quá thì dừng, lần sau làm tiếp. */
const RUN_BUDGET_MS = 10 * 60_000;
/** Token còn ít hơn mức này thì xin mới (token MISA sống 24 giờ, xin tối đa 10 lần/phút). */
const TOKEN_MARGIN_MS = 30 * 60_000;

export type AmisTickResult = { readonly started: true } | { readonly started: false; readonly skipped: string };

function bad(message: string): InventoryError {
  return new InventoryError('AMIS_INVALID_INPUT', message, 400);
}

/** Một phiên gọi MISA của một lượt: giữ token, xin lại một lần khi token hỏng, dừng ngay ở lỗi khác (tránh dồn lỗi làm MISA khoá Client ID). */
class AmisSession {
  private token?: string;
  private readonly deadline: number;

  constructor(
    private readonly gateway: AmisGatewayPort,
    private readonly app: AmisAppConfig,
    private readonly tenantId: string,
    private readonly connection: AmisConnectionRow,
    private readonly secrets: AmisSecretsPort,
    private readonly store: AmisStore,
    private readonly clock: () => Date,
  ) {
    this.deadline = clock().getTime() + RUN_BUDGET_MS;
  }

  private accessCode(): string {
    if (!this.connection.accessCodeEnc || !this.connection.orgCompanyCode) throw new AmisApiError('AMIS_TOKEN_REJECTED', 0);
    try {
      return this.secrets.decrypt(this.tenantId, 'access-code', this.connection.accessCodeEnc);
    } catch {
      // Khoá AMIS_SECRET_KEY đã đổi: phải dán lại mã kết nối.
      throw new AmisApiError('AMIS_TOKEN_REJECTED', 0);
    }
  }

  async ensureToken(force = false): Promise<string> {
    if (this.token && !force) return this.token;
    const now = this.clock().getTime();
    if (!force && this.connection.accessTokenEnc && this.connection.tokenExpiresAt && this.connection.tokenExpiresAt.getTime() - now > TOKEN_MARGIN_MS) {
      try {
        this.token = this.secrets.decrypt(this.tenantId, 'token', this.connection.accessTokenEnc);
        return this.token;
      } catch {
        // Bản mã hỏng: xin token mới.
      }
    }
    const issued = await this.gateway.token(this.app, this.accessCode(), this.connection.orgCompanyCode ?? '');
    this.token = issued.token;
    await this.store.updateConnection(this.tenantId, {
      accessTokenEnc: this.secrets.encrypt(this.tenantId, 'token', issued.token),
      tokenExpiresAt: issued.expiresAt,
    });
    return issued.token;
  }

  async call(path: string, body: unknown): Promise<{ data: unknown; customData: unknown }> {
    if (this.clock().getTime() > this.deadline) throw new AmisApiError('AMIS_TIME_BUDGET', 0);
    const token = await this.ensureToken();
    try {
      return await this.gateway.call(this.app, token, path, body);
    } catch (error) {
      if (!(error instanceof AmisApiError) || !error.isTokenError) throw error;
      const fresh = await this.ensureToken(true);
      return this.gateway.call(this.app, fresh, path, body);
    }
  }

  /** Lấy hết các trang (`skip`/`take`) tới khi trang trả về ít hơn `take`. `customData` của trang đầu. */
  async page(path: string, bodyFor: (skip: number) => unknown, take: number): Promise<{ rows: Record<string, unknown>[]; customData: unknown }> {
    const rows: Record<string, unknown>[] = [];
    let customData: unknown;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = await this.call(path, bodyFor(page * take));
      if (page === 0) customData = result.customData;
      const items = dataRows(result.data);
      rows.push(...items);
      if (items.length < take) break;
    }
    return { rows, customData };
  }
}

/**
 * Kết nối MISA AMIS Kế toán của Kho (docs/amis-ke-toan.md), giai đoạn 1: chế độ `pull` (AMIS là gốc) lấy danh mục + tồn kho về,
 * đối chiếu mã. Công ty không bật `feature.amis_accounting` thì mọi route trừ `status` trả 404 và `tick` không đọc gì, không gọi MISA.
 */
export class AmisService {
  private readonly running = new Set<string>();

  constructor(
    private readonly store: AmisStore,
    private readonly gateway: AmisGatewayPort,
    private readonly platform: AmisPlatformPort,
    private readonly secrets: AmisSecretsPort | undefined,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // ---------------------------------------------------------------- trạng thái, cấu hình

  async status(actor: InventoryActor): Promise<AmisStatus> {
    const [featureEnabled, app] = await Promise.all([this.platform.featureEnabled(actor.tenantId), this.platform.appConfig()]);
    const encryptionAvailable = Boolean(this.secrets);
    const available = featureEnabled && Boolean(app) && encryptionAvailable;
    const ready = available ? await this.store.ready(actor.tenantId) : false;
    const connection = ready ? await this.store.connection(actor.tenantId) : undefined;
    const counts = ready ? await this.store.counts(actor.tenantId) : { items: 0, stocks: 0, units: 0, accountObjects: 0, balances: 0 };
    const blocked = this.gateway.blockedUntil() ?? (connection?.blockedUntil && connection.blockedUntil > this.clock() ? connection.blockedUntil : undefined);
    return {
      available: available && ready,
      featureEnabled,
      appConfigured: Boolean(app),
      encryptionAvailable,
      configured: Boolean(connection?.orgCompanyCode && connection.accessCodeEnc),
      enabled: connection?.enabled ?? false,
      mode: connection?.mode ?? 'pull',
      orgCompanyCode: connection?.orgCompanyCode ?? null,
      accessCodeSet: Boolean(connection?.accessCodeEnc),
      intervalMinutes: connection?.intervalMinutes ?? 15,
      status: blocked ? 'blocked' : (connection?.status ?? 'unconfigured'),
      lastError: connection?.lastError ?? null,
      lastErrorCode: connection?.lastErrorCode ?? null,
      blockedUntil: blocked ? blocked.toISOString() : null,
      companyName: connection?.companyName ?? null,
      lastCatalogSyncAt: connection?.lastCatalogSyncAt?.toISOString() ?? null,
      lastBalanceSyncAt: connection?.lastBalanceSyncAt?.toISOString() ?? null,
      running: this.running.has(actor.tenantId),
      counts,
    };
  }

  /** Tính năng bật, ứng dụng MISA đã cấu hình, có khoá mã hoá, DB đã có bảng. Thiếu một điều kiện: 404 như route không tồn tại. */
  private async requireAvailable(tenantId: string): Promise<{ app: AmisAppConfig; secrets: AmisSecretsPort }> {
    const [featureEnabled, app] = await Promise.all([this.platform.featureEnabled(tenantId), this.platform.appConfig()]);
    if (!featureEnabled || !app || !this.secrets || !(await this.store.ready(tenantId))) {
      throw new InventoryError('AMIS_DISABLED', 'Kết nối AMIS chưa được bật cho công ty.', 404);
    }
    return { app, secrets: this.secrets };
  }

  private requireManager(actor: InventoryActor): void {
    if (!actor.canManage) throw new InventoryError('ACCESS_DENIED', 'Bạn không có quyền cấu hình kết nối AMIS.', 403);
  }

  async saveConnection(actor: InventoryActor, body: SaveAmisConnectionRequest): Promise<AmisStatus> {
    this.requireManager(actor);
    const { secrets } = await this.requireAvailable(actor.tenantId);
    if (typeof body !== 'object' || body === null) throw bad('Dữ liệu không hợp lệ.');
    const current = await this.store.connection(actor.tenantId);
    const patch: AmisConnectionPatch = { updatedBy: actor.userId };
    let credentialsChanged = false;

    if (body.orgCompanyCode !== undefined) {
      if (typeof body.orgCompanyCode !== 'string') throw bad('Mã công ty không hợp lệ.');
      const code = body.orgCompanyCode.trim();
      if (!validOrgCompanyCode(code)) throw bad('Mã công ty chỉ gồm chữ không dấu, số, dấu chấm, gạch ngang, gạch dưới (2–100 ký tự).');
      if (code !== current?.orgCompanyCode) {
        patch.orgCompanyCode = code;
        credentialsChanged = true;
      }
    }
    if (body.accessCode !== undefined) {
      if (typeof body.accessCode !== 'string') throw bad('Mã kết nối không hợp lệ.');
      const plain = body.accessCode.trim();
      if (plain.length > 4096 || /\s/.test(plain)) throw bad('Mã kết nối không hợp lệ.');
      patch.accessCodeEnc = plain ? secrets.encrypt(actor.tenantId, 'access-code', plain) : null;
      credentialsChanged = true;
    }
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') throw bad('Giá trị bật/tắt không hợp lệ.');
      patch.enabled = body.enabled;
    }
    if (body.mode !== undefined) {
      if (body.mode === 'push') throw new InventoryError('AMIS_MODE_UNAVAILABLE', 'Chế độ đẩy phiếu kho lên AMIS chưa mở.', 409);
      if (body.mode !== 'pull') throw bad('Chế độ không hợp lệ.');
      patch.mode = body.mode;
    }
    if (body.intervalMinutes !== undefined) {
      if (!Number.isInteger(body.intervalMinutes) || body.intervalMinutes < 5 || body.intervalMinutes > 1440) {
        throw bad('Chu kỳ đồng bộ từ 5 đến 1440 phút.');
      }
      patch.intervalMinutes = body.intervalMinutes;
    }
    if (credentialsChanged) {
      // Đổi mã công ty hoặc mã kết nối: bỏ token cũ, lần đồng bộ sau lấy lại toàn bộ (thay bản chụp của dữ liệu cũ).
      Object.assign(patch, {
        accessTokenEnc: null,
        tokenExpiresAt: null,
        status: 'unconfigured',
        lastError: null,
        lastErrorCode: null,
        companyName: null,
        lastCatalogFullAt: null,
        lastBalanceFullAt: null,
        cursors: {},
      } satisfies AmisConnectionPatch);
    }
    await this.store.updateConnection(actor.tenantId, patch);
    return this.status(actor);
  }

  async disconnect(actor: InventoryActor): Promise<AmisStatus> {
    this.requireManager(actor);
    await this.requireAvailable(actor.tenantId);
    await this.store.updateConnection(actor.tenantId, {
      enabled: false,
      accessCodeEnc: null,
      accessTokenEnc: null,
      tokenExpiresAt: null,
      status: 'unconfigured',
      lastError: null,
      lastErrorCode: null,
      updatedBy: actor.userId,
    });
    return this.status(actor);
  }

  /** Xin token mới bằng mã kết nối đang lưu rồi hỏi thông tin công ty: xác nhận cấu hình đúng. */
  async test(actor: InventoryActor): Promise<AmisTestResult> {
    this.requireManager(actor);
    const { app, secrets } = await this.requireAvailable(actor.tenantId);
    const connection = await this.store.connection(actor.tenantId);
    if (!connection?.accessCodeEnc || !connection.orgCompanyCode) {
      return { ok: false, code: 'AMIS_NOT_CONFIGURED', message: 'Nhập mã công ty và mã kết nối trước.' };
    }
    const blocked = this.gateway.blockedUntil();
    if (blocked) return { ok: false, code: 'KeyBlocked', message: amisErrorMessage('KeyBlocked') };
    const session = new AmisSession(this.gateway, app, actor.tenantId, connection, secrets, this.store, this.clock);
    try {
      await session.ensureToken(true);
      const info = await session.call('/amiskt/v1/get_company_info', { branch_id: null });
      const companyName = companyNameOf(info.data);
      await this.store.updateConnection(actor.tenantId, { status: 'ok', lastError: null, lastErrorCode: null, companyName, blockedUntil: null });
      return { ok: true, companyName: companyName ?? undefined, message: 'Kết nối AMIS thành công.' };
    } catch (error) {
      const failure = this.failure(error);
      await this.store.updateConnection(actor.tenantId, failure.patch);
      return { ok: false, code: failure.code, message: failure.message };
    }
  }

  // ---------------------------------------------------------------- đồng bộ

  async startSync(actor: InventoryActor, full: boolean): Promise<AmisSyncStartResult> {
    this.requireManager(actor);
    await this.requireAvailable(actor.tenantId);
    const connection = await this.store.connection(actor.tenantId);
    if (!connection?.accessCodeEnc || !connection.orgCompanyCode) throw bad('Nhập mã công ty và mã kết nối trước.');
    if (this.running.has(actor.tenantId)) return { started: false, running: true, message: 'Đang đồng bộ.' };
    const blocked = this.gateway.blockedUntil();
    if (blocked) return { started: false, running: false, message: amisErrorMessage('KeyBlocked') };
    void this.run(actor.tenantId, 'manual', full, actor.userId);
    return { started: true, running: true, message: 'Đã bắt đầu đồng bộ.' };
  }

  /** Worker gọi mỗi vài phút cho từng tenant: đến hạn thì chạy nền, không thì bỏ qua ngay. */
  async tick(tenantId: string): Promise<AmisTickResult> {
    if (!(await this.platform.featureEnabled(tenantId))) return { started: false, skipped: 'disabled' };
    const app = await this.platform.appConfig();
    if (!app || !this.secrets) return { started: false, skipped: 'app_not_configured' };
    if (!(await this.store.ready(tenantId))) return { started: false, skipped: 'not_ready' };
    const connection = await this.store.connection(tenantId);
    if (!connection?.enabled || !connection.accessCodeEnc || !connection.orgCompanyCode) return { started: false, skipped: 'not_enabled' };
    if (connection.mode !== 'pull') return { started: false, skipped: 'mode' };
    if (connection.status === 'error' && connection.lastErrorCode && AMIS_CONFIG_ERROR_CODES.has(connection.lastErrorCode)) {
      return { started: false, skipped: 'needs_attention' };
    }
    const now = this.clock();
    if (this.gateway.blockedUntil() || (connection.blockedUntil && connection.blockedUntil > now)) return { started: false, skipped: 'blocked' };
    if (this.running.has(tenantId)) return { started: false, skipped: 'running' };
    if (!syncDue(connection.lastBalanceSyncAt, connection.intervalMinutes, now)) return { started: false, skipped: 'not_due' };
    void this.run(tenantId, 'schedule', false, null);
    return { started: true };
  }

  /** Một lượt đồng bộ đầy đủ. Không bao giờ ném lỗi ra ngoài (chạy nền): lỗi ghi vào trạng thái và nhật ký. */
  async run(tenantId: string, trigger: AmisSyncRun['trigger'], forceFull: boolean, startedBy: string | null): Promise<boolean> {
    if (this.running.has(tenantId)) return false;
    this.running.add(tenantId);
    let release: (() => Promise<void>) | undefined;
    let runId: string | undefined;
    const counts: Record<string, number> = {};
    try {
      release = await this.store.tryLock(tenantId);
      if (!release) return false;
      const app = await this.platform.appConfig();
      const connection = await this.store.connection(tenantId);
      if (!app || !this.secrets || !connection?.accessCodeEnc || !connection.orgCompanyCode) return false;
      const startedAt = this.clock();
      const catalogFull = forceFull || needsFullRefresh(connection.lastCatalogFullAt, startedAt);
      const balanceFull = forceFull || needsFullRefresh(connection.lastBalanceFullAt, startedAt);
      runId = await this.store.startRun(tenantId, trigger, catalogFull || balanceFull, startedBy);
      const session = new AmisSession(this.gateway, app, tenantId, connection, this.secrets, this.store, this.clock);
      const cursors: Record<string, string> = catalogFull ? {} : { ...connection.cursors };

      for (const kind of CATALOG_ORDER) {
        const cursor = catalogFull ? null : (cursors[kind] ?? null);
        const dataType = AMIS_DICTIONARY_TYPE[kind];
        const fetched = await session.page(
          '/amiskt/v1/get_dictionary',
          (skip) => ({ data_type: dataType, skip, take: DICTIONARY_PAGE, last_sync_time: cursor, branch_id: null }),
          DICTIONARY_PAGE,
        );
        const entries = fetched.rows.map((row) => catalogEntry(kind, row)).filter((entry): entry is AmisCatalogEntry => Boolean(entry));
        if (!cursor) await this.store.replaceCatalog(tenantId, kind, entries);
        else {
          await this.store.upsertCatalog(tenantId, entries);
          const deleted = await session.page(
            '/amiskt/v1/get_dictionary_delete',
            (skip) => ({ data_type: dataType, skip, take: BALANCE_PAGE, last_sync_time: cursor, branch_id: null }),
            BALANCE_PAGE,
          );
          await this.store.deleteCatalog(tenantId, kind, deleted.rows.map(deletedCatalogId).filter((id): id is string => Boolean(id)));
        }
        cursors[kind] = nextCursor(fetched.customData, startedAt);
        counts[kind] = entries.length;
      }
      await this.store.updateConnection(tenantId, {
        lastCatalogSyncAt: this.clock(),
        ...(catalogFull ? { lastCatalogFullAt: this.clock() } : {}),
        cursors,
      });

      const balanceCursor = balanceFull ? null : (cursors.balance ?? null);
      const balanceBody = (skip: number) => ({
        org_company_code: connection.orgCompanyCode,
        stock_id: null,
        branch_id: null,
        skip,
        take: BALANCE_PAGE,
        last_sync_time: balanceCursor,
      });
      const balances = await session.page('/amiskt/v1/get_list_inventory_balance', balanceBody, BALANCE_PAGE);
      const balanceEntries = balances.rows.map(balanceEntry).filter((entry): entry is AmisBalanceEntry => Boolean(entry));
      if (!balanceCursor) await this.store.replaceBalances(tenantId, balanceEntries);
      else {
        await this.store.upsertBalances(tenantId, balanceEntries);
        const removed = await session.page('/amiskt/v1/get_list_inventory_balance_delete', balanceBody, BALANCE_PAGE);
        await this.store.deleteBalances(
          tenantId,
          removed.rows.map(balanceEntry).filter((entry): entry is AmisBalanceEntry => Boolean(entry)),
        );
      }
      cursors.balance = nextCursor(balances.customData, startedAt);
      counts.balances = balanceEntries.length;

      await this.store.updateConnection(tenantId, {
        status: 'ok',
        lastError: null,
        lastErrorCode: null,
        blockedUntil: null,
        lastBalanceSyncAt: this.clock(),
        ...(balanceFull ? { lastBalanceFullAt: this.clock() } : {}),
        cursors,
      });
      await this.store.finishRun(tenantId, runId, { ok: true, counts });
      return true;
    } catch (error) {
      const failure = this.failure(error);
      try {
        await this.store.updateConnection(tenantId, failure.patch);
        if (runId) await this.store.finishRun(tenantId, runId, { ok: false, counts, errorCode: failure.code, error: failure.message });
      } catch {
        // DB lỗi giữa chừng: lần sau thử lại.
      }
      return false;
    } finally {
      this.running.delete(tenantId);
      if (release) await release().catch(() => undefined);
    }
  }

  /** Phân loại lỗi thành trạng thái lưu và câu trả người dùng. Không ghi nội dung MISA gửi về (có thể chứa dữ liệu khách). */
  private failure(error: unknown): { code: string; message: string; patch: AmisConnectionPatch } {
    if (error instanceof AmisApiError) {
      const blocked = error.code === 'KeyBlocked' || error.code === 'KeyPermanentlyBlocked';
      return {
        code: error.code,
        message: error.message,
        patch: {
          status: blocked ? 'blocked' : 'error',
          lastError: error.message,
          lastErrorCode: error.code,
          ...(blocked && error.unblockAt ? { blockedUntil: error.unblockAt } : {}),
          ...(error.isTokenError || error.code === 'AMIS_TOKEN_REJECTED' ? { accessTokenEnc: null, tokenExpiresAt: null } : {}),
        },
      };
    }
    return { code: 'AMIS_INTERNAL', message: 'Lỗi khi đồng bộ AMIS.', patch: { status: 'error', lastError: 'Lỗi khi đồng bộ AMIS.', lastErrorCode: 'AMIS_INTERNAL' } };
  }

  async runs(actor: InventoryActor): Promise<AmisSyncRun[]> {
    await this.requireAvailable(actor.tenantId);
    return this.store.runs(actor.tenantId, 20);
  }

  // ---------------------------------------------------------------- đối chiếu, tồn kho

  async reconciliation(
    actor: InventoryActor,
    query: { kind?: string; state?: string; q?: string; limit?: number; offset?: number },
  ): Promise<AmisReconcileResult> {
    await this.requireAvailable(actor.tenantId);
    const kind: AmisReconcileKind = query.kind === 'stock' || query.kind === 'unit' ? query.kind : 'item';
    const [erp, amis] = await Promise.all([this.store.erpCatalog(actor.tenantId, kind), this.store.catalog(actor.tenantId, kind)]);
    const all = reconcile(kind, erp, amis);
    const state = AMIS_MATCH_STATES.includes(query.state as AmisMatchState) ? (query.state as AmisMatchState) : undefined;
    const needle = normalizeName(query.q ?? '');
    const filtered = all.filter(
      (row) =>
        (!state || row.state === state) &&
        (!needle || normalizeCode(row.code).includes(needle) || normalizeName(row.erpName).includes(needle) || normalizeName(row.amisName).includes(needle)),
    );
    const limit = clampInt(query.limit, 1, 500, 200);
    const offset = clampInt(query.offset, 0, Number.MAX_SAFE_INTEGER, 0);
    return { kind, summary: summarize(all), total: filtered.length, rows: filtered.slice(offset, offset + limit) };
  }

  async balances(actor: InventoryActor, query: { q?: string; stockCode?: string; limit?: number; offset?: number }): Promise<AmisBalanceList> {
    await this.requireAvailable(actor.tenantId);
    const result = await this.store.balances(actor.tenantId, {
      q: query.q?.trim().slice(0, 100) || undefined,
      stockCode: query.stockCode?.trim().slice(0, 200) || undefined,
      limit: clampInt(query.limit, 1, 500, 100),
      offset: clampInt(query.offset, 0, Number.MAX_SAFE_INTEGER, 0),
    });
    // Giá trị tồn và đơn giá là giá vốn: ẩn với người không có `inventory.cost.read`.
    const canReadCost = actor.canReadCost === true;
    return {
      total: result.total,
      rows: result.rows.map((row) => ({
        stockCode: row.stockCode,
        stockName: row.stockName,
        itemCode: row.itemCode,
        itemName: row.itemName,
        lotNo: row.lotNo || null,
        expiryDate: row.expiryDate,
        quantity: row.quantity,
        amount: canReadCost ? row.amount : null,
        unitPrice: canReadCost ? row.unitPrice : null,
        erpQuantity: row.erpQuantity,
        syncedAt: row.syncedAt.toISOString(),
      })),
    };
  }
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  const number = Number(value);
  if (!Number.isInteger(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

/** Tên công ty trong `Data` của `get_company_info` (MISA trả chuỗi JSON hoặc object). */
function companyNameOf(data: unknown): string | null {
  const value = maybeJson(data);
  const record = Array.isArray(value) ? value[0] : value;
  if (typeof record !== 'object' || record === null) return null;
  for (const key of ['company_name', 'CompanyName', 'organization_unit_name', 'company_name_vi', 'name']) {
    const name = (record as Record<string, unknown>)[key];
    if (typeof name === 'string' && name.trim()) return name.trim().slice(0, 500);
  }
  return null;
}
