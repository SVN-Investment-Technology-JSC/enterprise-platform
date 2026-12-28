#!/usr/bin/env node
/**
 * Dựng MỘT LẦN tenant hệ thống của VÙNG "CÁ NHÂN" (SVN Connect, phần W7 — docs/svn-connect-mau/w7-ca-nhan.md). Chạy lại nhiều lần an toàn (idempotent):
 *   1. kiểm DB nền tảng đã chạy platform 0037 (bảng connect_platform_schema.personal_space);
 *   2. đã dựng (personal_space.tenant_id có và tenant còn) → in ra rồi thoát;
 *   3. tạo database riêng (TENANT_DATABASE_ADMIN_URL) nếu chưa có;
 *   4. ghi tenancy_schema.tenants (slug `ca-nhan`, system_kind = 'connect_personal') + tenant_db_configs + personal_space.tenant_id trong MỘT giao dịch.
 * KHÔNG tạo người dùng ERP, quản trị viên, gói hay quyền nào (tenant này không bao giờ có nhân viên). Sau script: chạy migrator như thường lệ (`migrateTenantCoreSchemas`
 * áp mọi migration core lên DB mới, gồm 0061–0079 của connect_schema).
 *
 * Biến môi trường:
 *   PLATFORM_DATABASE_URL         chuỗi kết nối DB nền tảng (như migrator)
 *   TENANT_DATABASE_ADMIN_URL     chuỗi kết nối có quyền CREATE DATABASE (như khi Super admin tạo công ty)
 *   PERSONAL_DB_NAME              tên database (mặc định tenant_ca_nhan)
 *   PERSONAL_DB_HOST, PERSONAL_DB_PORT   ghi vào tenant_db_configs (mặc định lấy từ TENANT_DATABASE_ADMIN_URL)
 *   PERSONAL_DB_SECRET_REF        tên biến môi trường chứa chuỗi kết nối DB này ở api/worker/migrator (mặc định TENANT_DATABASE_URL_CA_NHAN;
 *                                 nếu không đặt biến đó thì TENANT_DATABASE_URL_TEMPLATE với {databaseName} được dùng như mọi tenant)
 *   PERSONAL_SLUG                 mặc định ca-nhan (phải trùng CONNECT_PERSONAL_SPACE_SLUG của hợp đồng)
 *   DRY_RUN=1                     chỉ in việc sẽ làm
 *
 * Ví dụ: PLATFORM_DATABASE_URL=... TENANT_DATABASE_ADMIN_URL=... node scripts/connect-personal-space-provision.mjs
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const env = process.env;
const dry = env.DRY_RUN === '1';
const slug = (env.PERSONAL_SLUG ?? 'ca-nhan').trim().toLowerCase();
const dbName = env.PERSONAL_DB_NAME ?? 'tenant_ca_nhan';
const secretRef = env.PERSONAL_DB_SECRET_REF ?? 'TENANT_DATABASE_URL_CA_NHAN';

function fail(message) {
  console.error(`[vung-ca-nhan] ${message}`);
  process.exit(1);
}

if (!env.PLATFORM_DATABASE_URL) fail('Thiếu PLATFORM_DATABASE_URL.');
if (!/^[a-z][a-z0-9_]{2,62}$/.test(dbName)) fail('PERSONAL_DB_NAME không hợp lệ (chữ thường, số, gạch dưới).');
if (!/^[A-Z][A-Z0-9_]*$/.test(secretRef)) fail('PERSONAL_DB_SECRET_REF phải là tên biến môi trường viết hoa.');

const platform = new pg.Client({ connectionString: env.PLATFORM_DATABASE_URL, application_name: 'connect-personal-provision' });
await platform.connect();
try {
  const ready = await platform.query(`SELECT to_regclass('connect_platform_schema.personal_space') IS NOT NULL AS ok`);
  if (!ready.rows[0]?.ok) fail('DB nền tảng chưa chạy migration platform 0037-connect-vung-ca-nhan. Chạy migrator trước.');
  const current = (await platform.query(
    `SELECT p.tenant_id, t.slug, t.status FROM connect_platform_schema.personal_space p LEFT JOIN tenancy_schema.tenants t ON t.id = p.tenant_id WHERE p.id = 1`,
  )).rows[0];
  if (current?.tenant_id && current.slug) {
    console.log(`[vung-ca-nhan] Đã dựng: tenant ${current.tenant_id} (${current.slug}, ${current.status}). Không làm gì thêm.`);
    process.exit(0);
  }
  const taken = (await platform.query(`SELECT id, coalesce(system_kind, '') AS system_kind FROM tenancy_schema.tenants WHERE slug = $1`, [slug])).rows[0];
  if (taken && taken.system_kind !== 'connect_personal') fail(`Mã "${slug}" đã là của một công ty. Đặt PERSONAL_SLUG khác (và đổi CONNECT_PERSONAL_SPACE_SLUG) rồi chạy lại.`);
  const reserved = (await platform.query(`SELECT tenant_id FROM tenancy_schema.tenant_db_configs WHERE database_name = $1`, [dbName])).rows[0];
  if (reserved && (!taken || reserved.tenant_id !== taken.id)) fail(`Database "${dbName}" đã thuộc tenant khác. Đặt PERSONAL_DB_NAME khác.`);

  if (!env.TENANT_DATABASE_ADMIN_URL) fail('Thiếu TENANT_DATABASE_ADMIN_URL (quyền tạo database).');
  const adminUrl = new URL(env.TENANT_DATABASE_ADMIN_URL);
  const host = env.PERSONAL_DB_HOST ?? adminUrl.hostname;
  const port = Number(env.PERSONAL_DB_PORT ?? (adminUrl.port || 5432));
  const admin = new pg.Client({ connectionString: env.TENANT_DATABASE_ADMIN_URL, application_name: 'connect-personal-provision' });
  await admin.connect();
  try {
    const exists = (await admin.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [dbName])).rowCount;
    if (!exists) {
      console.log(`[vung-ca-nhan] Tạo database "${dbName}"${dry ? ' (DRY_RUN: bỏ qua)' : ''}.`);
      if (!dry) await admin.query(`CREATE DATABASE "${dbName}"`);
    } else {
      console.log(`[vung-ca-nhan] Database "${dbName}" đã có.`);
    }
  } finally {
    await admin.end();
  }

  const tenantId = taken?.id ?? randomUUID();
  console.log(`[vung-ca-nhan] Ghi tenant ${tenantId} (${slug}), db ${dbName}@${host}:${port}, secret_ref ${secretRef}${dry ? ' (DRY_RUN: bỏ qua)' : ''}.`);
  if (!dry) {
    await platform.query('BEGIN');
    try {
      await platform.query(
        `INSERT INTO tenancy_schema.tenants (id, slug, name, status, system_kind) VALUES ($1, $2, 'Cá nhân', 'active', 'connect_personal')
         ON CONFLICT (slug) DO UPDATE SET system_kind = 'connect_personal' WHERE tenancy_schema.tenants.system_kind = 'connect_personal'`,
        [tenantId, slug],
      );
      await platform.query(
        `INSERT INTO tenancy_schema.tenant_db_configs (id, tenant_id, database_name, host, port, secret_ref, ssl, config_version)
         VALUES ($1, $2, $3, $4, $5, $6, false, 1) ON CONFLICT (tenant_id) DO NOTHING`,
        [randomUUID(), tenantId, dbName, host, port, secretRef],
      );
      await platform.query(`UPDATE connect_platform_schema.personal_space SET tenant_id = $1, updated_at = now() WHERE id = 1`, [tenantId]);
      await platform.query('COMMIT');
    } catch (error) {
      await platform.query('ROLLBACK');
      throw error;
    }
    // Nhật ký nền tảng (ngoài giao dịch: lỗi ghi nhật ký không làm hỏng việc dựng).
    await platform.query(
      `INSERT INTO audit_schema.audit_logs (id, actor_id, tenant_id, action, metadata) VALUES ($1, NULL, $2, 'platform.connect-personal.provisioned', $3::jsonb)`,
      [randomUUID(), tenantId, JSON.stringify({ slug, databaseName: dbName, secretRef })],
    ).catch(() => undefined);
  }
  console.log('[vung-ca-nhan] Xong. Tiếp theo: đặt biến môi trường', secretRef, '(hoặc dùng TENANT_DATABASE_URL_TEMPLATE) cho api/worker/migrator rồi chạy migrator để áp migration core lên DB mới.');
} finally {
  await platform.end();
}
