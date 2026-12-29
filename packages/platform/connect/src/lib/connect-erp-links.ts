import type { Pool, PoolClient } from 'pg';

/** Một liên kết người dùng ERP ↔ danh tính khách đang hiệu lực (platform 0043). */
export interface ErpLinkRow {
  readonly id: string;
  readonly identity_id: string;
  readonly tenant_id: string;
  readonly user_id: string;
  readonly created_at: Date;
}

const missingTable = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: string }).code === '42P01';
const uniqueViolation = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';

/**
 * Kho liên kết "tài khoản ERP dùng làm tài khoản khách" ở DB NỀN TẢNG (`connect_identity_erp_links`). Chỉ là chỉ mục định tuyến: người dùng ERP (tenant + user) →
 * danh tính khách (`connect_identities`, không số điện thoại, không mật khẩu). Không chứa hội thoại hay hồ sơ của doanh nghiệp nào.
 */
export class ConnectErpLinks {
  private ready: { value: boolean; at: number } | null = null;

  constructor(private readonly pool: Pool) {}

  /** Bảng đã có (đã chạy platform 0043) chưa; nhớ "có" mãi, "chưa" hỏi lại sau một phút. */
  async isReady(): Promise<boolean> {
    if (this.ready && (this.ready.value || Date.now() - this.ready.at < 60_000)) return this.ready.value;
    const result = await this.pool.query<{ ready: boolean }>(`SELECT to_regclass('connect_platform_schema.connect_identity_erp_links') IS NOT NULL AS ready`);
    const value = Boolean(result.rows[0]?.ready);
    this.ready = { value, at: Date.now() };
    return value;
  }

  /** Liên kết đang hiệu lực của người dùng ERP, chỉ khi danh tính còn hoạt động. */
  async activeByUser(tenantId: string, userId: string): Promise<ErpLinkRow | null> {
    try {
      const result = await this.pool.query<ErpLinkRow>(
        `SELECT l.id, l.identity_id, l.tenant_id, l.user_id, l.created_at FROM connect_platform_schema.connect_identity_erp_links l
           JOIN connect_platform_schema.connect_identities i ON i.id = l.identity_id AND i.status = 'active'
          WHERE l.tenant_id = $1 AND l.user_id = $2 AND l.revoked_at IS NULL`,
        [tenantId, userId],
      );
      return result.rows[0] ?? null;
    } catch (error) {
      if (missingTable(error)) return null;
      throw error;
    }
  }

  /** Liên kết đang hiệu lực của một danh tính (người dùng ERP nào đứng sau tài khoản khách này). */
  async activeByIdentity(identityId: string): Promise<ErpLinkRow | null> {
    try {
      const result = await this.pool.query<ErpLinkRow>(
        `SELECT id, identity_id, tenant_id, user_id, created_at FROM connect_platform_schema.connect_identity_erp_links WHERE identity_id = $1 AND revoked_at IS NULL`,
        [identityId],
      );
      return result.rows[0] ?? null;
    } catch (error) {
      if (missingTable(error)) return null;
      throw error;
    }
  }

  /**
   * Lấy hoặc tạo liên kết cho người dùng ERP: lần đầu tạo danh tính khách KHÔNG số điện thoại (tên = tên ERP) và liên kết trong MỘT giao dịch. Hai yêu cầu đồng thời
   * của cùng người: khoá tư vấn theo (tenant, user) nên chỉ một danh tính được tạo. Trả `created` = vừa tạo.
   */
  async ensure(tenantId: string, userId: string, displayName: string): Promise<{ link: ErpLinkRow; created: boolean }> {
    const existing = await this.activeByUser(tenantId, userId);
    if (existing) return { link: existing, created: false };
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`connect-erp-link:${tenantId}:${userId}`]);
      const again = (await client.query<ErpLinkRow>(
        `SELECT id, identity_id, tenant_id, user_id, created_at FROM connect_platform_schema.connect_identity_erp_links WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [tenantId, userId],
      )).rows[0];
      if (again) {
        await client.query('COMMIT');
        return { link: again, created: false };
      }
      const identity = (await client.query<{ id: string }>(
        `INSERT INTO connect_platform_schema.connect_identities (phone_e164, phone_hash, phone_verified_at, display_name) VALUES (NULL, NULL, NULL, $1) RETURNING id`,
        [displayName.slice(0, 80) || 'Người dùng ERP'],
      )).rows[0];
      const link = (await client.query<ErpLinkRow>(
        `INSERT INTO connect_platform_schema.connect_identity_erp_links (identity_id, tenant_id, user_id) VALUES ($1, $2, $3) RETURNING id, identity_id, tenant_id, user_id, created_at`,
        [identity.id, tenantId, userId],
      )).rows[0];
      await client.query('COMMIT');
      return { link, created: true };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (uniqueViolation(error)) {
        const raced = await this.activeByUser(tenantId, userId);
        if (raced) return { link: raced, created: false };
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /** Thu hồi liên kết (giữ dòng để tra lại). Trả danh tính bị thu hồi, null khi không có liên kết đang hiệu lực. */
  async revoke(tenantId: string, userId: string): Promise<string | null> {
    try {
      const result = await this.pool.query<{ identity_id: string }>(
        `UPDATE connect_platform_schema.connect_identity_erp_links SET revoked_at = now() WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING identity_id`,
        [tenantId, userId],
      );
      return result.rows[0]?.identity_id ?? null;
    } catch (error) {
      if (missingTable(error)) return null;
      throw error;
    }
  }
}
