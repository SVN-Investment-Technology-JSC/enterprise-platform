import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  createPostgresPool,
  inTransaction,
  resolveTenantDatabaseUrl,
  withActiveTenant,
} from '@enterprise-platform/adapter-database';

type PostgresPool = ReturnType<typeof createPostgresPool>;

/** Bảy loại đơn HRM; mỗi loại cần một binding chế độ duyệt mặc định. */
export const HRM_REQUEST_KINDS = [
  'leave',
  'ot',
  'business_trip',
  'shift_change',
  'correction',
  'advance',
  'profile_correction',
  'absence',
] as const;

/**
 * Seed 8 binding DIRECT cho tenant vừa được cấp module HRM (idempotent: chỉ thêm
 * loại đơn chưa có binding mặc định đang hiệu lực). Chạy sau migration HRM, trên
 * database của chính tenant. Để cùng file vì worker chạy thẳng `.ts` (xem chú thích
 * ở `migrationsFor`).
 */
export async function seedHrmDirectBindings(
  db: { query(text: string, values?: unknown[]): Promise<{ rowCount: number | null }> },
  tenantId: string,
): Promise<number> {
  const result = await db.query(
    `INSERT INTO hrm_schema.request_procedure_bindings(tenant_id,request_kind,mode)
     SELECT $1::uuid,k.kind,'DIRECT' FROM unnest($2::text[]) k(kind)
      WHERE NOT EXISTS (SELECT 1 FROM hrm_schema.request_procedure_bindings b
        WHERE b.tenant_id=$1::uuid AND b.request_kind=k.kind AND b.sub_type_code IS NULL AND b.is_active)`,
    [tenantId, [...HRM_REQUEST_KINDS]],
  );
  return result.rowCount ?? 0;
}

/** Khớp cấu trúc với `TenantModuleMigration` của `./tenant-migrations`. */
interface ModuleMigration {
  readonly version: string;
  readonly path: string;
}

interface ProvisioningJob {
  readonly id: string;
  readonly tenant_id: string;
  readonly module_key: string;
  readonly target_version: string;
  readonly module_id: string | null;
  readonly secret_ref: string | null;
  readonly database_name: string | null;
}

/**
 * Claims provisioning jobs from Platform DB and applies only the migration
 * owned by the requested module to the tenant's dedicated database.
 */
export class TenantProvisioningProcessor {
  private readonly platform: PostgresPool;

  /**
   * Danh sách migration được TRUYỀN VÀO, không import.
   *
   * Bên trong package này, `tenant-migrations.ts` chỉ với tới được bằng import
   * tương đối, mà worker chạy thẳng file `.ts` qua type stripping của Node —
   * ở đó import tương đối bắt buộc có đuôi `.ts`, còn TypeScript lại từ chối
   * đuôi đó nếu không bật `allowImportingTsExtensions` ở tsconfig gốc. Truyền
   * vào thì bên gọi dùng bare specifier `.../migrations`, không vướng đuôi file,
   * và processor cũng hết phụ thuộc ngầm vào một bảng dữ liệu toàn cục.
   */
  private readonly migrationsFor: (moduleKey: string) => readonly ModuleMigration[];
  private readonly coreMigrations: readonly ModuleMigration[];

  constructor(
    platformDatabaseUrl: string,
    // Gán tường minh chứ không dùng parameter property: worker chạy thẳng file
    // `.ts` này qua type stripping của Node, mà chế độ đó không hỗ trợ cú pháp
    // `private readonly` trong tham số constructor.
    migrationsFor: (moduleKey: string) => readonly ModuleMigration[],
    coreMigrations: readonly ModuleMigration[],
  ) {
    this.migrationsFor = migrationsFor;
    this.coreMigrations = coreMigrations;
    this.platform = createPostgresPool(platformDatabaseUrl, {
      max: 4,
      application_name: 'enterprise-platform:provisioning-worker',
    });
  }

  async processPending(limit = 3): Promise<number> {
    const result = await this.platform.query<ProvisioningJob>(
      `WITH claimed AS (
         SELECT job.id
           FROM integration_schema.provisioning_jobs job
           JOIN tenancy_schema.tenants t ON t.id=job.tenant_id AND t.status='active'
          WHERE job.status = 'pending'
          ORDER BY job.created_at
          FOR UPDATE SKIP LOCKED
          LIMIT $1
       ), updated AS (
         UPDATE integration_schema.provisioning_jobs job
            SET status = 'processing', error = NULL, completed_at = NULL
           FROM claimed
          WHERE job.id = claimed.id
          RETURNING job.id, job.tenant_id, job.module_key, job.target_version
       )
       SELECT updated.id, updated.tenant_id, updated.module_key, updated.target_version,
              module.id AS module_id, database.secret_ref, database.database_name
         FROM updated
         LEFT JOIN module_registry_schema.modules module
           ON module.key = updated.module_key AND module.status = 'active'
         LEFT JOIN tenancy_schema.tenant_db_configs database
           ON database.tenant_id = updated.tenant_id AND database.status = 'active'`,
      [Math.max(1, Math.min(limit, 20))],
    );

    // Song song giữa các tenant, TUẦN TỰ trong cùng một tenant. Các job của
    // một tenant cùng chạy migration nền (`0001-integration.sql` tạo
    // `integration_schema`) trên cùng database; hai `CREATE SCHEMA IF NOT
    // EXISTS` chạy đồng thời vẫn đâm vào `pg_namespace_nspname_index`, nên bật
    // hai module một lúc cho một tenant sẽ làm hỏng một trong hai.
    const byTenant = new Map<string, ProvisioningJob[]>();
    for (const job of result.rows) {
      const queue = byTenant.get(job.tenant_id);
      if (queue) queue.push(job);
      else byTenant.set(job.tenant_id, [job]);
    }
    await Promise.all(
      [...byTenant.values()].map(async (jobs) => {
        for (const job of jobs) await this.process(job);
      }),
    );
    return result.rowCount ?? result.rows.length;
  }

  async close(): Promise<void> {
    await this.platform.end();
  }

  private async process(job: ProvisioningJob): Promise<void> {
    const outcome = await withActiveTenant(this.platform, job.tenant_id, () => this.execute(job));
    if (!outcome.executed) {
      await this.platform.query("UPDATE integration_schema.provisioning_jobs SET status=$2 WHERE id=$1 AND status='processing'",
        [job.id, outcome.reason === 'busy' ? 'pending' : 'cancelled']);
    }
  }

  private async execute(job: ProvisioningJob): Promise<void> {
    const migrations = this.migrationsFor(job.module_key);
    if (migrations.length === 0) {
      await this.fail(job, `No migration is registered for module ${job.module_key}.`);
      return;
    }
    if (!job.module_id) {
      await this.fail(job, `Module ${job.module_key} is not active in Module Registry.`);
      return;
    }
    if (!job.secret_ref) {
      await this.fail(job, 'Tenant does not have an active database configuration.');
      return;
    }
    let connectionString: string;
    try {
      connectionString = resolveTenantDatabaseUrl(job.secret_ref, job.database_name ?? undefined);
    } catch {
      await this.fail(job, `Database secret ${job.secret_ref} is not configured.`);
      return;
    }

    const tenant = createPostgresPool(connectionString, {
      max: 2,
      connectionTimeoutMillis: 5_000,
      application_name: `enterprise-platform:provisioning:${job.tenant_id}`,
    });
    try {
      await this.migrate(
        tenant,
        'integration',
        '0001-integration',
        'tenant/0001-integration.sql',
      );
      for (const migration of this.coreMigrations) {
        await this.migrate(tenant, 'tenant-core', migration.version, migration.path);
      }
      for (const migration of migrations) {
        await this.migrate(tenant, job.module_key, migration.version, migration.path);
      }
      // Tenant mới nộp được đơn ngay: HRM cần binding mặc định DIRECT cho 7 loại đơn.
      if (job.module_key === 'hrm') await seedHrmDirectBindings(tenant, job.tenant_id);
      await inTransaction(this.platform, async (client) => {
        const active = await client.query("SELECT 1 FROM tenancy_schema.tenants WHERE id=$1 AND status='active' FOR SHARE", [job.tenant_id]);
        if (!active.rowCount) {
          await client.query("UPDATE integration_schema.provisioning_jobs SET status='cancelled',completed_at=now() WHERE id=$1", [job.id]);
          return;
        }
        const completed = await client.query(
          `UPDATE integration_schema.provisioning_jobs
              SET status = 'completed', completed_at = now(), error = NULL
            WHERE id = $1 AND status = 'processing'`,
          [job.id],
        );
        if (!completed.rowCount) return;
        await client.query(
          `UPDATE subscription_schema.tenant_entitlements
              SET status = 'active', provisioned_version = $3, updated_at = now()
            WHERE tenant_id = $1 AND module_id = $2 AND status = 'provisioning'`,
          [job.tenant_id, job.module_id, job.target_version],
        );
      });
    } catch (error) {
      await this.fail(
        job,
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      await tenant.end();
    }
  }

  private async fail(job: ProvisioningJob, message: string): Promise<void> {
    console.error(
      `Provisioning failed for tenant ${job.tenant_id}, module ${job.module_key}: ${message}`,
    );
    await inTransaction(this.platform, async (client) => {
      const active = await client.query("SELECT 1 FROM tenancy_schema.tenants WHERE id=$1 AND status='active' FOR SHARE", [job.tenant_id]);
      if (!active.rowCount) {
        await client.query("UPDATE integration_schema.provisioning_jobs SET status='cancelled',completed_at=now() WHERE id=$1", [job.id]);
        return;
      }
      const failed = await client.query(
        `UPDATE integration_schema.provisioning_jobs
            SET status = 'failed', completed_at = now(), error = left($2, 2000)
          WHERE id = $1 AND status = 'processing'`,
        [job.id, message],
      );
      if (!failed.rowCount || !job.module_id) return;
      await client.query(
        `UPDATE subscription_schema.tenant_entitlements
            SET status = 'failed', updated_at = now()
          WHERE tenant_id = $1 AND module_id = $2 AND status = 'provisioning'`,
        [job.tenant_id, job.module_id],
      );
    });
  }

  private async migrate(
    pool: PostgresPool,
    moduleKey: string,
    version: string,
    relativePath: string,
  ): Promise<void> {
    // Git can check out migrations as CRLF on Windows while the same migration
    // was recorded as LF by a Linux container. Checksum the SQL canonically.
    const sql = (await this.readMigration(relativePath)).replace(/\r\n?/g, '\n');
    const checksum = createHash('sha256').update(sql).digest('hex');
    try {
      const existing = await pool.query<{ checksum: string }>(
        `SELECT checksum
           FROM integration_schema.schema_migrations
          WHERE module_key = $1 AND version = $2`,
        [moduleKey, version],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].checksum !== checksum) {
          throw new Error(`Checksum mismatch for ${moduleKey}/${version}.`);
        }
        return;
      }
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== '42P01' && code !== '3F000') throw error;
    }

    await inTransaction(pool, async (client) => {
      await client.query(sql);
      await client.query(
        `INSERT INTO integration_schema.schema_migrations (module_key, version, checksum)
         VALUES ($1, $2, $3)
         ON CONFLICT (module_key, version) DO NOTHING`,
        [moduleKey, version, checksum],
      );
    });
  }

  private async readMigration(relativePath: string): Promise<string> {
    const candidates = [
      join(process.cwd(), 'migrations', relativePath),
      join(process.cwd(), '..', '..', 'migrations', relativePath),
      join(dirname(process.argv[1] ?? process.cwd()), 'migrations', relativePath),
    ];
    for (const candidate of candidates) {
      try {
        return await readFile(candidate, 'utf8');
      } catch {
        // Development and packaged worker use different asset roots.
      }
    }
    throw new Error(`Migration file not found: ${relativePath}`);
  }
}
