import {
  readStoredMobileAppVersionConfig,
  type MobileAppDetectStatus,
  type MobileAppPushRun,
  type MobileAppVersionConfig,
  type MobilePlatform,
} from '@enterprise-platform/contracts-identity';

/** Phần của `pg` mà kho cần (pool platform). */
export interface AppReleaseQueryable {
  query<T>(text: string, values?: unknown[]): Promise<{ readonly rows: T[]; readonly rowCount?: number | null }>;
}

export interface AppReleaseState {
  readonly config: MobileAppVersionConfig;
  readonly updatedAt: string | null;
  /** Bản mã JSON service account (chỉ dùng phía máy chủ). */
  readonly playCredentials: string | null;
  readonly playClientEmail: string | null;
  readonly detectStatus: Partial<Record<MobilePlatform, MobileAppDetectStatus>>;
}

export interface NewPushRun {
  readonly platform: MobilePlatform;
  readonly version: string;
  readonly build: number | null;
  readonly required: boolean;
  readonly title: string;
  readonly body: string;
  readonly storeUrl: string;
  readonly source: MobileAppPushRun['source'];
  readonly requestedBy: string | null;
}

/** Lượt gửi kèm nội dung gói (worker cần). */
export interface PendingPushRun extends MobileAppPushRun {
  readonly required: boolean;
  readonly title: string;
  readonly body: string;
  readonly storeUrl: string;
}

export interface TenantPushOutcome {
  readonly sent: number;
  readonly failed: number;
  readonly removed: number;
}

/** Chỗ lưu cấu hình phiên bản app + lượt gửi push (DB platform, migration 0032). Tách interface để test không cần DB. */
export interface AppReleaseStore {
  /** DB platform đã chạy migration 0032 chưa. */
  ready(): Promise<boolean>;
  load(): Promise<AppReleaseState>;
  saveConfig(config: MobileAppVersionConfig, userId: string | null): Promise<AppReleaseState>;
  savePlayCredentials(cipher: string | null, clientEmail: string | null, userId: string): Promise<void>;
  saveDetectStatus(platform: MobilePlatform, status: MobileAppDetectStatus): Promise<void>;
  /** Tạo lượt gửi; đã có lượt cùng (nền tảng, phiên bản, build) thì trả lượt cũ với `created: false`. */
  createPushRun(run: NewPushRun): Promise<{ readonly created: boolean; readonly run: MobileAppPushRun }>;
  listPushRuns(limit: number): Promise<readonly MobileAppPushRun[]>;
  pendingPushRuns(): Promise<readonly PendingPushRun[]>;
  tenantsDone(runId: string): Promise<ReadonlySet<string>>;
  /** Ghi một tenant đã gửi xong (một lần): cộng dồn số liệu vào lượt. */
  recordTenant(runId: string, tenantId: string, outcome: TenantPushOutcome): Promise<void>;
  markStarted(runId: string): Promise<void>;
  completeRun(runId: string, error: string | null): Promise<void>;
  setRunError(runId: string, error: string): Promise<void>;
}

interface ConfigRow {
  readonly config: unknown;
  readonly play_credentials: string | null;
  readonly play_client_email: string | null;
  readonly detect_status: unknown;
  readonly updated_at: Date;
}

interface RunRow {
  readonly id: string;
  readonly platform: MobilePlatform;
  readonly version: string;
  readonly build: number;
  readonly required: boolean;
  readonly title: string;
  readonly body: string;
  readonly store_url: string;
  readonly source: MobileAppPushRun['source'];
  readonly status: MobileAppPushRun['status'];
  readonly created_at: Date;
  readonly completed_at: Date | null;
  readonly tenants_done: number;
  readonly devices_sent: number;
  readonly devices_failed: number;
  readonly devices_removed: number;
  readonly last_error: string | null;
}

const RUN_COLUMNS = `id, platform, version, build, required, title, body, store_url, source, status, created_at, completed_at,
  tenants_done, devices_sent, devices_failed, devices_removed, last_error`;

function toRun(row: RunRow): PendingPushRun {
  return {
    id: row.id,
    platform: row.platform,
    version: row.version,
    build: row.build < 0 ? null : row.build,
    source: row.source,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    tenantsDone: row.tenants_done,
    devicesSent: row.devices_sent,
    devicesFailed: row.devices_failed,
    devicesRemoved: row.devices_removed,
    lastError: row.last_error,
    required: row.required,
    title: row.title,
    body: row.body,
    storeUrl: row.store_url,
  };
}

/** Bỏ nội dung gói khỏi lượt (trang quản trị chỉ cần số liệu). */
function publicRun(run: PendingPushRun): MobileAppPushRun {
  const { required: _required, title: _title, body: _body, storeUrl: _storeUrl, ...rest } = run;
  return rest;
}

function readDetectStatus(value: unknown): Partial<Record<MobilePlatform, MobileAppDetectStatus>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Partial<Record<MobilePlatform, MobileAppDetectStatus>> = {};
  for (const platform of ['android', 'ios'] as const) {
    const item = (value as Record<string, unknown>)[platform];
    if (item && typeof item === 'object' && typeof (item as { checkedAt?: unknown }).checkedAt === 'string') {
      result[platform] = item as MobileAppDetectStatus;
    }
  }
  return result;
}

function toState(row: ConfigRow | undefined): AppReleaseState {
  if (!row) {
    return { config: readStoredMobileAppVersionConfig({}), updatedAt: null, playCredentials: null, playClientEmail: null, detectStatus: {} };
  }
  return {
    config: readStoredMobileAppVersionConfig(row.config),
    updatedAt: row.updated_at.toISOString(),
    playCredentials: row.play_credentials,
    playClientEmail: row.play_client_email,
    detectStatus: readDetectStatus(row.detect_status),
  };
}

export class PgAppReleaseStore implements AppReleaseStore {
  constructor(private readonly pool: AppReleaseQueryable) {}

  async ready(): Promise<boolean> {
    const result = await this.pool.query<{ relation: string | null }>(
      `SELECT to_regclass('brand_schema.mobile_app_push_tenants')::text AS relation`,
    );
    return Boolean(result.rows[0]?.relation);
  }

  async load(): Promise<AppReleaseState> {
    const result = await this.pool.query<ConfigRow>(
      'SELECT config, play_credentials, play_client_email, detect_status, updated_at FROM brand_schema.mobile_app_version WHERE id',
    );
    return toState(result.rows[0]);
  }

  async saveConfig(config: MobileAppVersionConfig, userId: string | null): Promise<AppReleaseState> {
    const result = await this.pool.query<ConfigRow>(
      `INSERT INTO brand_schema.mobile_app_version (id, config, updated_by, updated_at)
            VALUES (TRUE, $1::jsonb, $2, now())
       ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config, updated_by = EXCLUDED.updated_by, updated_at = now()
         RETURNING config, play_credentials, play_client_email, detect_status, updated_at`,
      [JSON.stringify(config), userId],
    );
    return toState(result.rows[0]);
  }

  async savePlayCredentials(cipher: string | null, clientEmail: string | null, userId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO brand_schema.mobile_app_version (id, play_credentials, play_client_email, updated_by, updated_at)
            VALUES (TRUE, $1, $2, $3, now())
       ON CONFLICT (id) DO UPDATE SET play_credentials = EXCLUDED.play_credentials, play_client_email = EXCLUDED.play_client_email,
                                      updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [cipher, clientEmail, userId],
    );
  }

  async saveDetectStatus(platform: MobilePlatform, status: MobileAppDetectStatus): Promise<void> {
    // Không đổi updated_at: đây là trạng thái máy tự kiểm, không phải người sửa cấu hình.
    await this.pool.query(
      `INSERT INTO brand_schema.mobile_app_version (id, detect_status)
            VALUES (TRUE, jsonb_build_object($1::text, $2::jsonb))
       ON CONFLICT (id) DO UPDATE SET detect_status = brand_schema.mobile_app_version.detect_status || jsonb_build_object($1::text, $2::jsonb)`,
      [platform, JSON.stringify(status)],
    );
  }

  async createPushRun(run: NewPushRun): Promise<{ readonly created: boolean; readonly run: MobileAppPushRun }> {
    const build = run.build ?? -1;
    // Cùng nền tảng + phiên bản đã có lượt (build trùng, hoặc một bên chưa biết build như iOS tự phát hiện) thì coi là đã gửi.
    const existing = await this.pool.query<RunRow>(
      `SELECT ${RUN_COLUMNS} FROM brand_schema.mobile_app_push_runs
        WHERE platform = $1 AND version = $2 AND (build = $3 OR build = -1 OR $3 = -1)
        ORDER BY created_at LIMIT 1`,
      [run.platform, run.version, build],
    );
    if (existing.rows[0]) return { created: false, run: publicRun(toRun(existing.rows[0])) };
    const inserted = await this.pool.query<RunRow>(
      `INSERT INTO brand_schema.mobile_app_push_runs (platform, version, build, required, title, body, store_url, source, requested_by)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (platform, version, build) DO NOTHING
         RETURNING ${RUN_COLUMNS}`,
      [run.platform, run.version, build, run.required, run.title, run.body, run.storeUrl, run.source, run.requestedBy],
    );
    if (inserted.rows[0]) return { created: true, run: publicRun(toRun(inserted.rows[0])) };
    // Hai yêu cầu cùng lúc: bên thua đọc lại lượt bên kia vừa tạo.
    const raced = await this.pool.query<RunRow>(
      `SELECT ${RUN_COLUMNS} FROM brand_schema.mobile_app_push_runs WHERE platform = $1 AND version = $2 AND build = $3`,
      [run.platform, run.version, build],
    );
    const row = raced.rows[0];
    if (!row) throw new Error('Không tạo được lượt gửi thông báo.');
    return { created: false, run: publicRun(toRun(row)) };
  }

  async listPushRuns(limit: number): Promise<readonly MobileAppPushRun[]> {
    const result = await this.pool.query<RunRow>(
      `SELECT ${RUN_COLUMNS} FROM brand_schema.mobile_app_push_runs ORDER BY created_at DESC LIMIT $1`,
      [limit],
    );
    return result.rows.map((row) => publicRun(toRun(row)));
  }

  async pendingPushRuns(): Promise<readonly PendingPushRun[]> {
    const result = await this.pool.query<RunRow>(
      `SELECT ${RUN_COLUMNS} FROM brand_schema.mobile_app_push_runs WHERE status = 'pending' ORDER BY created_at LIMIT 10`,
    );
    return result.rows.map(toRun);
  }

  async tenantsDone(runId: string): Promise<ReadonlySet<string>> {
    const result = await this.pool.query<{ tenant_id: string }>(
      'SELECT tenant_id FROM brand_schema.mobile_app_push_tenants WHERE run_id = $1',
      [runId],
    );
    return new Set(result.rows.map((row) => row.tenant_id));
  }

  async recordTenant(runId: string, tenantId: string, outcome: TenantPushOutcome): Promise<void> {
    const inserted = await this.pool.query(
      `INSERT INTO brand_schema.mobile_app_push_tenants (run_id, tenant_id, sent, failed, removed)
            VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (run_id, tenant_id) DO NOTHING`,
      [runId, tenantId, outcome.sent, outcome.failed, outcome.removed],
    );
    if (!inserted.rowCount) return;
    await this.pool.query(
      `UPDATE brand_schema.mobile_app_push_runs
          SET tenants_done = tenants_done + 1, devices_sent = devices_sent + $2, devices_failed = devices_failed + $3,
              devices_removed = devices_removed + $4
        WHERE id = $1`,
      [runId, outcome.sent, outcome.failed, outcome.removed],
    );
  }

  async markStarted(runId: string): Promise<void> {
    await this.pool.query('UPDATE brand_schema.mobile_app_push_runs SET started_at = COALESCE(started_at, now()) WHERE id = $1', [runId]);
  }

  async completeRun(runId: string, error: string | null): Promise<void> {
    await this.pool.query(
      `UPDATE brand_schema.mobile_app_push_runs SET status = 'done', completed_at = now(), last_error = $2 WHERE id = $1`,
      [runId, error],
    );
  }

  async setRunError(runId: string, error: string): Promise<void> {
    await this.pool.query('UPDATE brand_schema.mobile_app_push_runs SET last_error = $2 WHERE id = $1', [runId, error.slice(0, 500)]);
  }
}
