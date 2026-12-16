import {
  PROCEDURE_HISTORY_DEFINITION_CATEGORY,
  PROCEDURE_HISTORY_SOURCE_TYPE,
} from '@enterprise-platform/contracts-procedure-engine';

/** Kết nối tới DB của tenant. `TenantCoreAccess` (pool giữ lâu theo tenant) thoả giao diện này. */
export interface TenantUsageDatabase {
  pool(tenantId: string): Promise<{ query(text: string, values?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }> }>;
}

export interface UsageValue {
  readonly used: number;
  /** Kỳ đếm (YYYY-MM, giờ Việt Nam) với tài nguyên theo tháng; `null` với tài nguyên tổng. */
  readonly periodKey: string | null;
}

/** Tài nguyên mà Platform KHÔNG đếm (luôn trả 0). `storage_gb`: Kho tự đo (nhiều phân hệ cộng chung) và tự chặn. */
export const UNMEASURED_RESOURCES: readonly string[] = [
  'storage_gb',
  // Trần mỗi phòng, không phải số tích luỹ: phân hệ gọi báo số người định tham gia qua `adding`.
  'call_participants_max',
  // Khai báo trước, chưa có nơi chặn.
  'procedure_from_standard',
  'customers_total',
  'ai_requests_month',
];

const CACHE_TTL_MS = 5_000;
const CACHE_MAX_ENTRIES = 2_000;
const VIETNAM_OFFSET_MS = 7 * 3_600_000;

/** Tháng dương lịch giờ Việt Nam chứa `at`: khoá `YYYY-MM` và khoảng `[start, end)` theo UTC. */
export function vietnamMonth(at: Date): { key: string; start: Date; end: Date } {
  const local = new Date(at.getTime() + VIETNAM_OFFSET_MS);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  return {
    key: `${year}-${String(month + 1).padStart(2, '0')}`,
    start: new Date(Date.UTC(year, month, 1) - VIETNAM_OFFSET_MS),
    end: new Date(Date.UTC(year, month + 1, 1) - VIETNAM_OFFSET_MS),
  };
}

/** Ngày hiện tại theo giờ Việt Nam (cho hạn mức theo ngày). */
export function vietnamDay(at: Date): { key: string; start: Date; end: Date } {
  const local = new Date(at.getTime() + VIETNAM_OFFSET_MS);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  const day = local.getUTCDate();
  return {
    key: `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    start: new Date(Date.UTC(year, month, day) - VIETNAM_OFFSET_MS),
    end: new Date(Date.UTC(year, month, day + 1) - VIETNAM_OFFSET_MS),
  };
}

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : '';
}

/**
 * Đếm mức dùng thật của tenant, trực tiếp trong DB của tenant. Bảng chưa tồn tại (phân hệ chưa cấp) thì coi là 0.
 * Kết quả giữ 5 giây theo tenant + tài nguyên để tạo hàng loạt không đếm lại mỗi lần.
 */
export class TenantUsageService {
  private readonly cache = new Map<string, { readonly at: number; readonly value: Promise<UsageValue> }>();

  constructor(
    private readonly database: TenantUsageDatabase,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /**
   * Mức dùng của một tài nguyên. Tài nguyên Platform không đếm trả `used: 0`. `at` chọn tháng cho tài nguyên theo tháng
   * (mặc định tháng hiện tại giờ Việt Nam); tài nguyên tổng luôn đếm ở hiện tại.
   */
  usage(tenantId: string, resourceKey: string, at?: Date): Promise<UsageValue> {
    const month = vietnamMonth(at ?? this.clock());
    const key = `${tenantId}\u0000${resourceKey}\u0000${month.key}`;
    const now = this.clock().getTime();
    const cached = this.cache.get(key);
    if (cached && now - cached.at < CACHE_TTL_MS) return cached.value;
    if (this.cache.size >= CACHE_MAX_ENTRIES) {
      for (const [entryKey, entry] of this.cache) if (now - entry.at >= CACHE_TTL_MS) this.cache.delete(entryKey);
      if (this.cache.size >= CACHE_MAX_ENTRIES) this.cache.clear();
    }
    const value = this.measure(tenantId, resourceKey, month);
    this.cache.set(key, { at: now, value });
    // Lỗi không được giữ trong cache: lần sau đếm lại.
    value.catch(() => {
      if (this.cache.get(key)?.value === value) this.cache.delete(key);
    });
    return value;
  }

  /** Xoá cache của một tenant (sau khi super admin đổi hạn mức hoặc trong test). */
  invalidate(tenantId?: string): void {
    if (!tenantId) return this.cache.clear();
    for (const key of this.cache.keys()) if (key.startsWith(`${tenantId}\u0000`)) this.cache.delete(key);
  }

  private async measure(tenantId: string, resourceKey: string, month: { key: string; start: Date; end: Date }): Promise<UsageValue> {
    const pool = await this.database.pool(tenantId);
    const count = async (text: string, values: unknown[] = []): Promise<number> => {
      const result = await pool.query(text, values);
      return Number((result.rows[0] as { n?: number | string } | undefined)?.n ?? 0);
    };
    /** Bảng chưa có (42P01) → 0. */
    const safe = async (run: () => Promise<number>): Promise<number> => {
      try {
        return await run();
      } catch (error) {
        if (errorCode(error) === '42P01') return 0;
        throw error;
      }
    };

    switch (resourceKey) {
      case 'active_users':
        return {
          used: await safe(() =>
            count(`SELECT count(*)::int AS n FROM core_schema.users WHERE status = 'active' AND is_active = true`),
          ),
          periodKey: null,
        };
      case 'procedure_definitions':
        return { used: await this.procedureDefinitions(pool, safe), periodKey: null };
      case 'procedure_instances_month':
        return { used: await this.procedureInstances(pool, safe, month), periodKey: month.key };
      case 'projects_total':
        return {
          used: await safe(async () => {
            try {
              return await count(
                `SELECT count(*)::int AS n FROM workspace_schema.projects WHERE deleted_at IS NULL AND status <> 'cancelled'`,
              );
            } catch (error) {
              // Cột deleted_at (workspace 0050) chưa có: chưa có xoá mềm, đếm mọi dự án chưa huỷ.
              if (errorCode(error) !== '42703') throw error;
              return count(`SELECT count(*)::int AS n FROM workspace_schema.projects WHERE status <> 'cancelled'`);
            }
          }),
          periodKey: null,
        };
      case 'projects_month':
        // Kể cả dự án đã xoá mềm hoặc huỷ: tạo rồi xoá không được làm lại hạn mức tháng.
        return {
          used: await safe(() =>
            count(`SELECT count(*)::int AS n FROM workspace_schema.projects WHERE created_at >= $1 AND created_at < $2`, [
              month.start,
              month.end,
            ]),
          ),
          periodKey: month.key,
        };
      case 'connect_customers_total':
        return {
          used: await safe(() => count(`SELECT count(*)::int AS n FROM connect_schema.customer_accounts WHERE status <> 'deleted'`)),
          periodKey: null,
        };
      case 'connect_otp_month':
        // Kể cả mã bị chặn gửi (không có kênh) hay chưa đúng: chặn cả vòng "xin mã liên tục" tốn phí tin.
        return {
          used: await safe(() =>
            count(`SELECT count(*)::int AS n FROM connect_schema.otp_requests WHERE channel <> 'none' AND created_at >= $1 AND created_at < $2`, [month.start, month.end]),
          ),
          periodKey: month.key,
        };
      case 'connect_otp_day': {
        const day = vietnamDay(this.clock());
        return {
          used: await safe(() =>
            count(`SELECT count(*)::int AS n FROM connect_schema.otp_requests WHERE channel <> 'none' AND created_at >= $1 AND created_at < $2`, [day.start, day.end]),
          ),
          periodKey: day.key,
        };
      }
      case 'connect_storage_mb':
        return {
          used: await safe(() =>
            count(`SELECT coalesce(ceil(sum(size_bytes) / 1048576.0), 0)::int AS n FROM connect_schema.attachments WHERE completed`),
          ),
          periodKey: null,
        };
      default:
        return { used: 0, periodKey: LIMIT_PERIOD_MONTHLY.has(resourceKey) ? month.key : null };
    }
  }

  /**
   * Quy trình chưa xoá. Theo đúng cách Procedure Engine đọc: bản chiếu `definitions` + `versions.snapshot` (loại lịch sử
   * 1Office; `deletedAt` nằm trong snapshot). Khi cả `definitions` lẫn `instances` đều trống thì engine rơi về trạng thái JSON
   * legacy ở `runtime_state`, nên đếm từ đó.
   */
  private async procedureDefinitions(
    pool: Awaited<ReturnType<TenantUsageDatabase['pool']>>,
    safe: (run: () => Promise<number>) => Promise<number>,
  ): Promise<number> {
    const normalized = await this.normalizedProcedureState(pool);
    if (normalized && (normalized.definitions > 0 || normalized.instances > 0)) return normalized.liveDefinitions;
    return safe(async () => {
      const result = await pool.query(
        `SELECT count(*)::int AS n
           FROM procedure_schema.runtime_state rs,
                jsonb_array_elements(CASE WHEN jsonb_typeof(rs.state->'definitions') = 'array' THEN rs.state->'definitions' ELSE '[]'::jsonb END) d
          WHERE rs.singleton = true AND coalesce(d->>'deletedAt', '') = ''`,
      );
      return Number((result.rows[0] as { n?: number | string } | undefined)?.n ?? 0);
    });
  }

  /** Hồ sơ khởi tạo trong tháng, trừ hồ sơ bị thay thế khi "Đổi quy trình" (đã có hồ sơ mới thế chỗ) và lịch sử 1Office. */
  private async procedureInstances(
    pool: Awaited<ReturnType<TenantUsageDatabase['pool']>>,
    safe: (run: () => Promise<number>) => Promise<number>,
    month: { start: Date; end: Date },
  ): Promise<number> {
    const normalized = await this.normalizedProcedureState(pool);
    if (normalized && (normalized.definitions > 0 || normalized.instances > 0)) {
      return safe(async () => {
        const result = await pool.query(
          `SELECT count(*)::int AS n FROM procedure_schema.instances
            WHERE source_type IS DISTINCT FROM $1
              AND started_at >= $2 AND started_at < $3
              AND coalesce(snapshot->'deletion'->>'replacedByInstanceId', '') = ''`,
          [PROCEDURE_HISTORY_SOURCE_TYPE, month.start, month.end],
        );
        return Number((result.rows[0] as { n?: number | string } | undefined)?.n ?? 0);
      });
    }
    return safe(async () => {
      const result = await pool.query(
        `SELECT count(*)::int AS n
           FROM procedure_schema.runtime_state rs,
                jsonb_array_elements(CASE WHEN jsonb_typeof(rs.state->'instances') = 'array' THEN rs.state->'instances' ELSE '[]'::jsonb END) i
          WHERE rs.singleton = true
            AND (i->>'startedAt')::timestamptz >= $1 AND (i->>'startedAt')::timestamptz < $2
            AND coalesce(i->'deletion'->>'replacedByInstanceId', '') = ''`,
        [month.start, month.end],
      );
      return Number((result.rows[0] as { n?: number | string } | undefined)?.n ?? 0);
    });
  }

  /** `null` khi bảng chiếu chưa có. */
  private async normalizedProcedureState(
    pool: Awaited<ReturnType<TenantUsageDatabase['pool']>>,
  ): Promise<{ definitions: number; liveDefinitions: number; instances: number } | null> {
    try {
      const [definitions, instances] = await Promise.all([
        pool.query(
          `SELECT count(*)::int AS total, count(*) FILTER (WHERE coalesce(v.snapshot->>'deletedAt', '') = '')::int AS live
             FROM procedure_schema.definitions d
             JOIN procedure_schema.versions v ON v.id = d.current_version_id
            WHERE d.category IS DISTINCT FROM $1`,
          [PROCEDURE_HISTORY_DEFINITION_CATEGORY],
        ),
        pool.query(`SELECT count(*)::int AS n FROM procedure_schema.instances WHERE source_type IS DISTINCT FROM $1`, [
          PROCEDURE_HISTORY_SOURCE_TYPE,
        ]),
      ]);
      const row = definitions.rows[0] as { total?: number | string; live?: number | string } | undefined;
      return {
        definitions: Number(row?.total ?? 0),
        liveDefinitions: Number(row?.live ?? 0),
        instances: Number((instances.rows[0] as { n?: number | string } | undefined)?.n ?? 0),
      };
    } catch (error) {
      if (errorCode(error) === '42P01') return null;
      throw error;
    }
  }
}

const LIMIT_PERIOD_MONTHLY = new Set(['procedure_instances_month', 'projects_month', 'ai_requests_month']);
