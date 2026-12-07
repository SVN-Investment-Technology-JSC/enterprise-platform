export interface TenantRequestContext {
  readonly tenantId: string;
  readonly tenantSlug: string;
  readonly membershipId: string;
  readonly userId: string;
  readonly correlationId: string;
}

export interface TenantDatabaseReference {
  readonly tenantId: string;
  readonly databaseName: string;
  readonly host: string;
  readonly port: number;
  readonly secretRef: string;
  readonly ssl: boolean;
  readonly configVersion: number;
}

export type TenantStatus = 'active' | 'disabled' | 'deleting' | 'deletion_failed';

export interface TenantAdminSummary {
  readonly userId: string;
  readonly email: string;
  readonly displayName: string;
}

export interface TenantDatabaseSummary {
  readonly databaseName: string;
  readonly host: string;
  readonly port: number;
  readonly secretRef: string;
  readonly ssl: boolean;
  readonly status: string;
}

export interface TenantModuleSummary {
  readonly key: string;
  readonly name: string;
  readonly version: string;
  readonly status: string;
}

export interface TenantSummary {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly status: TenantStatus;
  readonly createdAt: string;
  readonly admin: TenantAdminSummary | null;
  readonly database: TenantDatabaseSummary | null;
  readonly modules: readonly TenantModuleSummary[];
}

export interface CreateTenantRequest {
  readonly slug: string;
  readonly name: string;
  readonly admin: {
    readonly email: string;
    readonly displayName: string;
    readonly initialPassword: string;
  };
  readonly database: {
    readonly databaseName: string;
    readonly host: string;
    readonly port: number;
    readonly secretRef: string;
    readonly ssl?: boolean;
  };
}

export interface CreateTenantResponse {
  readonly tenant: TenantSummary;
}

export interface UpdateTenantRequest {
  readonly name?: string;
  readonly status?: 'active' | 'disabled';
}

export type TenantDeletionStep = 'quiesce' | 'drop_database' | 'purge_storage' | 'purge_integration' | 'purge_platform';
export interface TenantDeletionJob {
  readonly id: string;
  readonly tenantId: string;
  readonly status: 'pending' | 'processing' | 'failed' | 'completed';
  readonly step: TenantDeletionStep;
  readonly createdAt: string;
  readonly completedAt: string | null;
  readonly nextRunAt: string;
  readonly error: string | null;
  readonly attempts: number;
  readonly retryable: boolean;
}
export interface TenantDeletionPreview {
  readonly tenantId: string;
  readonly slug: string;
  readonly name: string;
  readonly databaseName: string;
  readonly previewToken: string;
  readonly expiresAt: string;
  readonly backupPolicy: string;
}
export interface RequestTenantDeletion {
  readonly confirmSlug: string;
  readonly previewToken: string;
}

export type TenantEntitlementStatus =
  | 'not-entitled'
  | 'provisioning'
  | 'active'
  | 'disabled'
  | 'failed';

export interface TenantModuleEntitlement {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly launchUrl: string;
  readonly icon: string | null;
  readonly version: string;
  readonly entitlementStatus: TenantEntitlementStatus;
  readonly provisionedVersion: string | null;
  readonly updatedAt: string | null;
  readonly latestJob: {
    readonly status: string;
    readonly targetVersion: string;
    readonly error: string | null;
    readonly createdAt: string;
    readonly completedAt: string | null;
  } | null;
}

export interface TenantModuleCatalogItem {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly launchUrl: string;
  readonly icon: string | null;
  readonly version: string;
  readonly entitlementStatus: TenantEntitlementStatus;
}

export interface ModuleActivationRequestResponse {
  readonly status: 'requested' | 'already-requested';
  readonly moduleKey: string;
  readonly requestedAt: string;
}

export interface TenantEntitlementOverview {
  readonly tenant: TenantSummary;
  readonly modules: readonly TenantModuleEntitlement[];
}

export interface SetTenantEntitlementRequest {
  readonly enabled: boolean;
}

export interface SetTenantEntitlementResponse {
  readonly status: TenantEntitlementStatus;
}

export interface PlanLimit {
  readonly resourceKey: string;
  readonly limitValue: number;
  readonly enforcement: 'hard' | 'soft';
}

/**
 * Hạn mức dung lượng tệp (GB) của cả tenant: tệp ở mọi phân hệ cộng chung vào
 * một con số. Platform giữ con số theo gói (`subscription_schema.plan_limits`)
 * và gói mua thêm (`subscription_schema.tenant_limit_addons`).
 */
export const STORAGE_RESOURCE_KEY = 'storage_gb';

/** Tenant chưa gắn gói nào thì dùng mức này. */
export const STORAGE_DEFAULT_QUOTA_GB = 50;

/** Gói mua thêm bán theo bội 100 GB. */
export const STORAGE_ADD_ON_STEP_GB = 100;

/** Dung lượng đi kèm từng gói (GB), khớp bản ghi gieo ở migration platform 0009. */
export const STORAGE_PLAN_QUOTAS_GB: Readonly<Record<string, number>> = {
  standard: 50,
  enterprise: 500,
};

export type LimitEnforcement = 'hard' | 'soft';

/** Hạn mức hiệu lực của một tenant cho một tài nguyên, đã cộng gói mua thêm. */
export interface TenantResourceLimit {
  readonly resourceKey: string;
  /**
   * Hạn mức gói (hoặc mặc định) cộng gói mua thêm. `null` khi không giới hạn (`mode: 'unlimited'`) và khi bị chặn
   * (`mode: 'blocked'`); Platform cũ không gửi `mode` thì luôn là số.
   */
  readonly limitValue: number | null;
  /** Chế độ của hạn mức; vắng mặt (Platform cũ) thì coi là `limited`. */
  readonly mode?: 'limited' | 'unlimited' | 'blocked';
  readonly enforcement: LimitEnforcement;
  readonly source: 'plan' | 'default' | 'override';
  readonly planKey?: string;
  /** Phần mua thêm, đã gộp trong `limitValue`. */
  readonly addOnValue: number;
}

/** Endpoint nội bộ `GET /api/platform/internal/v1/tenant-limits/:tenantId`. */
export interface TenantLimitsResponse {
  readonly tenantId: string;
  readonly limits: readonly TenantResourceLimit[];
}

export interface PlanSummary {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly description: string | null;
  readonly version: number;
  readonly status: string;
  readonly modules: string[];
  readonly limits: PlanLimit[];
  readonly tenantCount: number;
}

export interface TenantRoleSummary {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description: string;
  readonly isSystem: boolean;
  readonly status: string;
  readonly modules: string[];
  readonly permissions: string[];
  readonly userCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}
