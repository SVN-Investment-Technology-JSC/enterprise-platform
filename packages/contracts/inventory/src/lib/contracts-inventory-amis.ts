/**
 * Kết nối MISA AMIS Kế toán của Kho (docs/amis-ke-toan.md). Gốc `/api/inventory/v1/amis`. Chỉ dùng khi tính năng
 * `feature.amis_accounting` bật cho công ty; công ty khác không gọi tới các route này.
 */
export const AMIS_FEATURE_KEY = 'feature.amis_accounting';

/** `pull`: AMIS là gốc, ERP lấy danh mục + tồn kho về. `push`: ERP là gốc, đẩy phiếu kho lên AMIS (giai đoạn 2, chưa mở). */
export type AmisSyncMode = 'pull' | 'push';
export const AMIS_SYNC_MODES: readonly AmisSyncMode[] = ['pull', 'push'];

export type AmisConnectionStatus = 'unconfigured' | 'ok' | 'error' | 'blocked';

export type AmisCatalogKind = 'item' | 'stock' | 'unit' | 'account_object';

export interface AmisCounts {
  readonly items: number;
  readonly stocks: number;
  readonly units: number;
  readonly accountObjects: number;
  readonly balances: number;
}

export interface AmisStatus {
  /** Tính năng bật + Super admin đã đặt Client ID + máy chủ có khoá mã hoá. Sai thì giao diện ẩn mục AMIS. */
  readonly available: boolean;
  readonly featureEnabled: boolean;
  readonly appConfigured: boolean;
  readonly encryptionAvailable: boolean;
  /** Đã có mã công ty và mã kết nối. */
  readonly configured: boolean;
  readonly enabled: boolean;
  readonly mode: AmisSyncMode;
  readonly orgCompanyCode: string | null;
  readonly accessCodeSet: boolean;
  readonly intervalMinutes: number;
  readonly status: AmisConnectionStatus;
  readonly lastError: string | null;
  readonly lastErrorCode: string | null;
  readonly blockedUntil: string | null;
  readonly companyName: string | null;
  readonly lastCatalogSyncAt: string | null;
  readonly lastBalanceSyncAt: string | null;
  readonly running: boolean;
  readonly counts: AmisCounts;
}

export interface SaveAmisConnectionRequest {
  readonly orgCompanyCode?: string;
  /** Vắng: giữ nguyên. Chuỗi rỗng: xoá. */
  readonly accessCode?: string;
  readonly enabled?: boolean;
  readonly mode?: AmisSyncMode;
  readonly intervalMinutes?: number;
}

export interface AmisTestResult {
  readonly ok: boolean;
  readonly companyName?: string;
  readonly code?: string;
  readonly message: string;
}

export interface AmisSyncStartResult {
  readonly started: boolean;
  readonly running: boolean;
  readonly message: string;
}

export interface AmisSyncRun {
  readonly id: string;
  readonly trigger: 'schedule' | 'manual' | 'test';
  readonly fullRefresh: boolean;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly ok: boolean | null;
  readonly counts: Readonly<Record<string, number>>;
  readonly errorCode: string | null;
  readonly error: string | null;
}

/**
 * `matched`: trùng mã, trùng tên. `name_differs`: trùng mã, khác tên. `erp_only`: chỉ có trên ERP. `amis_only`: chỉ có trên AMIS.
 * So mã không phân biệt hoa thường, bỏ khoảng trắng đầu cuối; so tên sau khi bỏ dấu, gộp khoảng trắng.
 */
export type AmisMatchState = 'matched' | 'name_differs' | 'erp_only' | 'amis_only';
export const AMIS_MATCH_STATES: readonly AmisMatchState[] = ['matched', 'name_differs', 'erp_only', 'amis_only'];

export type AmisReconcileKind = 'item' | 'stock' | 'unit';

export interface AmisReconcileRow {
  readonly code: string;
  readonly state: AmisMatchState;
  readonly erpName: string | null;
  readonly amisName: string | null;
  /** Chỉ với hàng hoá: đơn vị ERP và AMIS khác nhau. */
  readonly unitDiffers?: boolean;
  readonly erpUnit?: string | null;
  readonly amisUnit?: string | null;
  readonly erpInactive?: boolean;
  readonly amisInactive?: boolean;
}

export interface AmisReconcileResult {
  readonly kind: AmisReconcileKind;
  readonly summary: Readonly<Record<AmisMatchState, number>>;
  readonly total: number;
  readonly rows: readonly AmisReconcileRow[];
}

export interface AmisBalanceRow {
  readonly stockCode: string | null;
  readonly stockName: string | null;
  readonly itemCode: string | null;
  readonly itemName: string | null;
  readonly lotNo: string | null;
  readonly expiryDate: string | null;
  readonly quantity: number;
  /** Ẩn (null) với người không có quyền xem giá vốn. */
  readonly amount: number | null;
  readonly unitPrice: number | null;
  /** Tồn ERP cùng mã hàng + mã kho (null: ERP không có cặp mã này). */
  readonly erpQuantity: number | null;
  readonly syncedAt: string;
}

export interface AmisBalanceList {
  readonly total: number;
  readonly rows: readonly AmisBalanceRow[];
}
