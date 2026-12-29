import type { AmisCatalogKind, AmisConnectionStatus, AmisSyncMode, AmisSyncRun } from '@enterprise-platform/contracts-inventory';
import type { AmisBalanceEntry, AmisCatalogEntry, AmisEnvelope } from '../domain/amis.js';

export const AMIS_STORE = Symbol('AMIS_STORE');
export const AMIS_GATEWAY = Symbol('AMIS_GATEWAY');
export const AMIS_PLATFORM = Symbol('AMIS_PLATFORM');
export const AMIS_SECRETS = Symbol('AMIS_SECRETS');

/** Ứng dụng đối tác MISA (Super admin): Client ID đã giải mã và địa chỉ API. */
export interface AmisAppConfig {
  readonly clientId: string;
  readonly baseUrl: string;
}

/** Cấu hình dùng chung từ Platform: ứng dụng MISA và tính năng theo công ty. Không hỏi được Platform thì coi như tắt. */
export interface AmisPlatformPort {
  appConfig(): Promise<AmisAppConfig | undefined>;
  featureEnabled(tenantId: string): Promise<boolean>;
}

/** Mã hoá mã kết nối và token theo tenant (khoá AMIS_SECRET_KEY). `undefined` khi máy chủ chưa có khoá. */
export interface AmisSecretsPort {
  encrypt(tenantId: string, purpose: 'access-code' | 'token', plain: string): string;
  decrypt(tenantId: string, purpose: 'access-code' | 'token', cipher: string): string;
}

/** Gọi Open API MISA. Ném `AmisApiError` đã phân loại; tự chờ `RetryAt` một lần khi chạm giới hạn. */
export interface AmisGatewayPort {
  token(app: AmisAppConfig, accessCode: string, orgCompanyCode: string): Promise<{ token: string; expiresAt: Date }>;
  call(app: AmisAppConfig, token: string, path: string, body: unknown): Promise<AmisEnvelope>;
  /** MISA đang khoá Client ID tới lúc nào (dùng chung mọi tenant trong tiến trình). */
  blockedUntil(): Date | undefined;
}

export interface AmisConnectionRow {
  readonly enabled: boolean;
  readonly mode: AmisSyncMode;
  readonly orgCompanyCode: string | null;
  readonly accessCodeEnc: string | null;
  readonly accessTokenEnc: string | null;
  readonly tokenExpiresAt: Date | null;
  readonly intervalMinutes: number;
  readonly status: AmisConnectionStatus;
  readonly lastError: string | null;
  readonly lastErrorCode: string | null;
  readonly blockedUntil: Date | null;
  readonly companyName: string | null;
  readonly lastCatalogSyncAt: Date | null;
  readonly lastCatalogFullAt: Date | null;
  readonly lastBalanceSyncAt: Date | null;
  readonly lastBalanceFullAt: Date | null;
  readonly cursors: Readonly<Record<string, string>>;
  readonly updatedAt: Date | null;
}

export interface AmisConnectionPatch {
  enabled?: boolean;
  mode?: AmisSyncMode;
  orgCompanyCode?: string | null;
  accessCodeEnc?: string | null;
  accessTokenEnc?: string | null;
  tokenExpiresAt?: Date | null;
  intervalMinutes?: number;
  status?: AmisConnectionStatus;
  lastError?: string | null;
  lastErrorCode?: string | null;
  blockedUntil?: Date | null;
  companyName?: string | null;
  lastCatalogSyncAt?: Date | null;
  lastCatalogFullAt?: Date | null;
  lastBalanceSyncAt?: Date | null;
  lastBalanceFullAt?: Date | null;
  cursors?: Readonly<Record<string, string>>;
  updatedBy?: string | null;
}

export interface AmisErpCatalogRow {
  readonly code: string;
  readonly name: string | null;
  readonly unit?: string | null;
  readonly inactive?: boolean;
}

export interface AmisBalanceQuery {
  readonly q?: string;
  readonly stockCode?: string;
  readonly limit: number;
  readonly offset: number;
}

export interface AmisStoredBalance extends AmisBalanceEntry {
  readonly erpQuantity: number | null;
  readonly syncedAt: Date;
}

/** Bảng `inventory_schema.amis_*` (migration 0034). Mọi hàm nhận tenantId; bảng chưa có thì trả rỗng/undefined. */
export interface AmisStore {
  /** `false` khi DB tenant chưa chạy migration 0034. */
  ready(tenantId: string): Promise<boolean>;
  connection(tenantId: string): Promise<AmisConnectionRow | undefined>;
  updateConnection(tenantId: string, patch: AmisConnectionPatch): Promise<void>;
  /** Giữ khoá đồng bộ của tenant (advisory, theo phiên). `undefined` khi đang có lượt khác chạy. */
  tryLock(tenantId: string): Promise<(() => Promise<void>) | undefined>;
  replaceCatalog(tenantId: string, kind: AmisCatalogKind, entries: readonly AmisCatalogEntry[]): Promise<void>;
  upsertCatalog(tenantId: string, entries: readonly AmisCatalogEntry[]): Promise<void>;
  deleteCatalog(tenantId: string, kind: AmisCatalogKind, amisIds: readonly string[]): Promise<void>;
  replaceBalances(tenantId: string, entries: readonly AmisBalanceEntry[]): Promise<void>;
  upsertBalances(tenantId: string, entries: readonly AmisBalanceEntry[]): Promise<void>;
  deleteBalances(tenantId: string, keys: readonly { stockId: string; itemId: string; lotNo: string }[]): Promise<void>;
  counts(tenantId: string): Promise<{ items: number; stocks: number; units: number; accountObjects: number; balances: number }>;
  catalog(tenantId: string, kind: AmisCatalogKind): Promise<AmisErpCatalogRow[]>;
  erpCatalog(tenantId: string, kind: 'item' | 'stock' | 'unit'): Promise<AmisErpCatalogRow[]>;
  balances(tenantId: string, query: AmisBalanceQuery): Promise<{ total: number; rows: AmisStoredBalance[] }>;
  startRun(tenantId: string, trigger: AmisSyncRun['trigger'], fullRefresh: boolean, startedBy: string | null): Promise<string>;
  finishRun(tenantId: string, runId: string, result: { ok: boolean; counts: Record<string, number>; errorCode?: string; error?: string }): Promise<void>;
  runs(tenantId: string, limit: number): Promise<AmisSyncRun[]>;
}
