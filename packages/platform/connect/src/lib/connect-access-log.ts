import {
  CONNECT_ACCESS_LOG_DEFAULT_MONTHS,
  CONNECT_ACCESS_LOG_EXPORT_LIMIT,
  CONNECT_ACCESS_LOG_MAX_MONTHS,
  CONNECT_ACCESS_LOG_MIN_MONTHS,
  type ConnectAccessEvent,
  type ConnectAccessScope,
} from '@enterprise-platform/contracts-connect';
import type { Pool } from 'pg';
import { deviceLabel, type Db } from './connect-store.js';

/**
 * NHẬT KÝ TRUY CẬP của khách ERP Connect (NĐ 147/2024: thời gian đăng nhập/đăng xuất, IP, giữ tối thiểu 2 năm) — bảng `connect_platform_schema.access_log`
 * (migration platform 0041). Một dòng cho mỗi đăng nhập / đăng xuất / hết phiên / thu hồi phiên, cả phiên tài khoản chung (`account`) và phiên vào từng doanh
 * nghiệp (`company`). Ghi ngay ở chỗ đăng nhập/đăng xuất; `sync*` (nhịp dọn định kỳ) bù dòng còn thiếu từ bảng phiên trước khi bảng phiên tự xoá phiên cũ.
 * Mỗi phiên tối đa một dòng đăng nhập + một dòng kết thúc (chỉ mục duy nhất) nên ghi trùng không sao. DB chưa chạy migration: mọi thao tác im lặng bỏ qua.
 */
export interface AccessRecord {
  readonly scope: ConnectAccessScope;
  readonly event: ConnectAccessEvent;
  readonly identityId?: string | null;
  readonly tenantId?: string | null;
  readonly accountId?: string | null;
  readonly sessionId?: string | null;
  readonly platform?: string | null;
  readonly userAgent?: string | null;
  readonly device?: string | null;
  readonly ip?: string | null;
  /** Cách vào (`password`, `invite`, `otp`, `handoff`...) hoặc lý do kết thúc (`user`, `blocked`, `password-change`...). */
  readonly reason?: string | null;
  readonly at?: Date | null;
}

export interface AccessLogRow {
  readonly id: string;
  readonly scope: ConnectAccessScope;
  readonly event: ConnectAccessEvent;
  readonly identity_id: string | null;
  readonly tenant_id: string | null;
  readonly account_id: string | null;
  readonly session_id: string | null;
  readonly platform: string;
  readonly user_agent: string;
  readonly device: string;
  readonly ip: string | null;
  readonly reason: string | null;
  readonly created_at: Date;
  readonly phone_e164: string | null;
  readonly identity_name: string | null;
  readonly tenant_name: string | null;
}

export interface AccessLogFilter {
  /** Chỉ dòng của doanh nghiệp này (trang quản trị doanh nghiệp: luôn có; Super admin: tuỳ chọn). */
  readonly tenantId?: string | null;
  /** Chỉ phiên vào doanh nghiệp (trang quản trị doanh nghiệp không xem phiên tài khoản chung, vốn dùng cho mọi doanh nghiệp). */
  readonly companyOnly?: boolean;
  readonly accountId?: string | null;
  readonly identityIds?: readonly string[] | null;
  readonly from?: Date | null;
  readonly to?: Date | null;
  readonly event?: ConnectAccessEvent | null;
  readonly limit: number;
}

/** Dòng `identity_audit` (DB nền tảng) là truy cập: dọn theo cùng thời hạn giữ. */
export const PLATFORM_ACCESS_AUDIT_ACTIONS: readonly string[] = [
  'identity.login',
  'identity.logout',
  'account.login',
  'account.login-handoff',
  'account.handoff',
  'account.login-failed',
  'account.login-locked',
  'account.session-revoke',
];
/** Dòng `connect_schema.audit_logs` (DB tenant) là truy cập: dọn theo cùng thời hạn giữ. Nhật ký kiểm duyệt (khoá, gỡ tin) không bao giờ bị dọn ở đây. */
export const TENANT_ACCESS_AUDIT_ACTIONS: readonly string[] = ['customer.session', 'customer.logout', 'session.refresh-reuse'];

const missing = (error: unknown): boolean => {
  const code = typeof error === 'object' && error !== null ? (error as { code?: string }).code : undefined;
  return code === '42P01' || code === '42703';
};

const BATCH = 500;
const COLUMNS = 'scope, event, identity_id, tenant_id, account_id, session_id, platform, user_agent, device, ip, reason, created_at';

function clip(value: string | null | undefined, max: number): string {
  return (value ?? '').slice(0, max);
}

/** Thiết bị ngắn gọn: tên máy khách đặt (app) hoặc đoán từ User-Agent. */
export function accessDevice(device: string | null | undefined, userAgent: string | null | undefined, platform: string | null | undefined): string {
  const label = (device ?? '').trim();
  if (label) return label.slice(0, 120);
  return deviceLabel(userAgent ?? '', platform ?? 'web');
}

export class ConnectAccessLog {
  private retention: { months: number; at: number } | null = null;

  constructor(private readonly pool: Pool) {}

  /** Ghi một dòng; KHÔNG BAO GIỜ làm hỏng luồng đăng nhập/đăng xuất (lỗi thì bỏ qua). */
  async record(entry: AccessRecord): Promise<void> {
    await this.recordMany([entry]).catch(() => undefined);
  }

  async recordMany(entries: readonly AccessRecord[]): Promise<number> {
    let inserted = 0;
    for (let offset = 0; offset < entries.length; offset += BATCH) {
      const chunk = entries.slice(offset, offset + BATCH);
      const result = await this.pool
        .query(
          `INSERT INTO connect_platform_schema.access_log (${COLUMNS})
           SELECT * FROM unnest($1::varchar[], $2::varchar[], $3::uuid[], $4::uuid[], $5::uuid[], $6::uuid[], $7::varchar[], $8::varchar[], $9::varchar[], $10::varchar[], $11::varchar[], $12::timestamptz[])
           ON CONFLICT DO NOTHING`,
          [
            chunk.map((e) => e.scope),
            chunk.map((e) => e.event),
            chunk.map((e) => e.identityId ?? null),
            chunk.map((e) => e.tenantId ?? null),
            chunk.map((e) => e.accountId ?? null),
            chunk.map((e) => e.sessionId ?? null),
            chunk.map((e) => clip(e.platform || 'web', 20)),
            chunk.map((e) => clip(e.userAgent, 300)),
            chunk.map((e) => clip(e.device, 120)),
            chunk.map((e) => (e.ip ? clip(e.ip, 64) : null)),
            chunk.map((e) => (e.reason ? clip(e.reason, 40) : null)),
            chunk.map((e) => (e.at ?? new Date()).toISOString()),
          ],
        )
        .catch((error: unknown) => {
          if (missing(error)) return { rowCount: 0 };
          throw error;
        });
      inserted += result.rowCount ?? 0;
    }
    return inserted;
  }

  /**
   * Bù từ bảng phiên tài khoản chung (cùng DB nền tảng): phiên chưa có dòng đăng nhập (ghi theo lúc tạo, IP lúc tạo), phiên đã thu hồi / hết hạn chưa có dòng kết thúc
   * (ghi theo lúc thu hồi / lúc hết hạn, IP lần dùng cuối).
   */
  async syncAccountSessions(): Promise<number> {
    const run = (sql: string) =>
      this.pool.query(sql).then(
        (result) => result.rowCount ?? 0,
        (error: unknown) => {
          if (missing(error)) return 0;
          throw error;
        },
      );
    const logins = await run(
      `INSERT INTO connect_platform_schema.access_log (${COLUMNS})
       SELECT 'account', 'login', s.identity_id, NULL, NULL, s.id, s.platform, left(coalesce(s.user_agent, ''), 300), left(coalesce(to_jsonb(s)->>'device_label', ''), 120), s.ip,
              left(to_jsonb(s)->>'source', 40), s.created_at
         FROM connect_platform_schema.connect_identity_sessions s
        WHERE NOT EXISTS (SELECT 1 FROM connect_platform_schema.access_log a WHERE a.scope = 'account' AND a.event = 'login' AND a.session_id = s.id)
       ON CONFLICT DO NOTHING`,
    );
    const ends = await run(
      `INSERT INTO connect_platform_schema.access_log (${COLUMNS})
       SELECT 'account', CASE WHEN s.revoked_at IS NOT NULL THEN 'revoked' ELSE 'expired' END, s.identity_id, NULL, NULL, s.id, s.platform, left(coalesce(s.user_agent, ''), 300),
              left(coalesce(to_jsonb(s)->>'device_label', ''), 120), coalesce(s.last_ip, s.ip), NULL, coalesce(s.revoked_at, s.expires_at)
         FROM connect_platform_schema.connect_identity_sessions s
        WHERE (s.revoked_at IS NOT NULL OR s.expires_at <= now())
          AND NOT EXISTS (SELECT 1 FROM connect_platform_schema.access_log a WHERE a.scope = 'account' AND a.event IN ('logout', 'expired', 'revoked') AND a.session_id = s.id)
       ON CONFLICT DO NOTHING`,
    );
    return logins + ends;
  }

  /** Bù từ bảng phiên của MỘT doanh nghiệp (DB tenant) sang nhật ký ở DB nền tảng. */
  async syncCompanySessions(tenantId: string, db: Db): Promise<number> {
    let rows: Array<{
      id: string; account_id: string; identity_id: string | null; platform: string; user_agent: string | null; ip: string | null; last_ip: string | null; source: string | null;
      created_at: Date; revoked_at: Date | null; expires_at: Date;
    }>;
    try {
      rows = (
        await db.query(
          `SELECT s.id, s.account_id, a.identity_id, s.platform, s.user_agent, to_jsonb(s)->>'ip' AS ip, to_jsonb(s)->>'last_ip' AS last_ip, to_jsonb(s)->>'source' AS source,
                  s.created_at, s.revoked_at, s.expires_at
             FROM connect_schema.customer_sessions s LEFT JOIN connect_schema.customer_accounts a ON a.id = s.account_id`,
        )
      ).rows as never;
    } catch (error) {
      if (missing(error)) return 0;
      throw error;
    }
    const now = Date.now();
    const entries: AccessRecord[] = [];
    for (const row of rows) {
      const base = { scope: 'company' as const, identityId: row.identity_id, tenantId, accountId: row.account_id, sessionId: row.id, platform: row.platform, userAgent: row.user_agent };
      entries.push({ ...base, event: 'login', ip: row.ip, reason: row.source, at: new Date(row.created_at) });
      if (row.revoked_at) entries.push({ ...base, event: 'revoked', ip: row.last_ip ?? row.ip, at: new Date(row.revoked_at) });
      else if (new Date(row.expires_at).getTime() <= now) entries.push({ ...base, event: 'expired', ip: row.last_ip ?? row.ip, at: new Date(row.expires_at) });
    }
    return this.recordMany(entries);
  }

  /** Thời hạn giữ (tháng) do Super admin đặt; chưa có cột/dòng thì mặc định 24. Nhớ 1 phút. */
  async retentionMonths(): Promise<number> {
    if (this.retention && Date.now() - this.retention.at < 60_000) return this.retention.months;
    let months = CONNECT_ACCESS_LOG_DEFAULT_MONTHS;
    try {
      const row = (await this.pool.query<{ months: number | null }>(`SELECT access_log_months AS months FROM connect_platform_schema.otp_settings WHERE id = true`)).rows[0];
      if (row?.months) months = Number(row.months);
    } catch (error) {
      if (!missing(error)) throw error;
    }
    months = Math.min(CONNECT_ACCESS_LOG_MAX_MONTHS, Math.max(CONNECT_ACCESS_LOG_MIN_MONTHS, months));
    this.retention = { months, at: Date.now() };
    return months;
  }

  async setRetentionMonths(months: number, adminId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO connect_platform_schema.otp_settings (id, access_log_months, updated_by, updated_at) VALUES (true, $1, $2, now())
       ON CONFLICT (id) DO UPDATE SET access_log_months = EXCLUDED.access_log_months, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [months, adminId],
    );
    this.retention = { months, at: Date.now() };
  }

  /** Mốc "quá hạn" hiện hành: bản ghi tạo trước mốc này bị xoá. */
  async cutoff(now: Date = new Date()): Promise<Date> {
    const months = await this.retentionMonths();
    const cut = new Date(now.getTime());
    cut.setUTCMonth(cut.getUTCMonth() - months);
    return cut;
  }

  /** Xoá dòng quá hạn ở DB nền tảng (nhật ký truy cập + dòng truy cập của identity_audit), từng đợt nhỏ để không khoá bảng lâu. */
  async purge(now: Date = new Date()): Promise<{ accessLog: number; identityAudit: number }> {
    const cut = await this.cutoff(now);
    const drain = async (sql: string, params: unknown[]): Promise<number> => {
      let total = 0;
      for (let round = 0; round < 200; round += 1) {
        const count = await this.pool.query(sql, params).then(
          (result) => result.rowCount ?? 0,
          (error: unknown) => {
            if (missing(error)) return 0;
            throw error;
          },
        );
        total += count;
        if (count < 5_000) break;
      }
      return total;
    };
    return {
      accessLog: await drain(`DELETE FROM connect_platform_schema.access_log WHERE id IN (SELECT id FROM connect_platform_schema.access_log WHERE created_at < $1 LIMIT 5000)`, [cut]),
      identityAudit: await drain(
        `DELETE FROM connect_platform_schema.identity_audit WHERE id IN (SELECT id FROM connect_platform_schema.identity_audit WHERE created_at < $1 AND action = ANY($2::varchar[]) LIMIT 5000)`,
        [cut, PLATFORM_ACCESS_AUDIT_ACTIONS],
      ),
    };
  }

  /** Dòng truy cập quá hạn trong nhật ký của một doanh nghiệp (DB tenant). */
  async purgeCompany(db: Db, now: Date = new Date()): Promise<number> {
    const cut = await this.cutoff(now);
    try {
      return (await db.query(`DELETE FROM connect_schema.audit_logs WHERE created_at < $1 AND action = ANY($2::varchar[])`, [cut, TENANT_ACCESS_AUDIT_ACTIONS])).rowCount ?? 0;
    } catch (error) {
      if (missing(error)) return 0;
      throw error;
    }
  }

  /** Đọc nhật ký (mới trước), kèm số điện thoại + tên tài khoản chung + tên doanh nghiệp. Lấy thừa một dòng để biết còn nữa không. */
  async list(filter: AccessLogFilter): Promise<{ rows: AccessLogRow[]; truncated: boolean }> {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: (n: string) => string, value: unknown) => {
      params.push(value);
      where.push(sql(`$${params.length}`));
    };
    if (filter.tenantId) add((n) => `l.tenant_id = ${n}::uuid`, filter.tenantId);
    if (filter.companyOnly) where.push(`l.scope = 'company'`);
    if (filter.accountId) add((n) => `l.account_id = ${n}::uuid`, filter.accountId);
    if (filter.identityIds) add((n) => `l.identity_id = ANY(${n}::uuid[])`, [...filter.identityIds]);
    if (filter.from) add((n) => `l.created_at >= ${n}`, filter.from);
    if (filter.to) add((n) => `l.created_at < ${n}`, filter.to);
    if (filter.event) add((n) => `l.event = ${n}`, filter.event);
    const limit = Math.max(1, Math.min(CONNECT_ACCESS_LOG_EXPORT_LIMIT, Math.floor(filter.limit)));
    params.push(limit + 1);
    try {
      const result = await this.pool.query<AccessLogRow>(
        `SELECT l.id, l.scope, l.event, l.identity_id, l.tenant_id, l.account_id, l.session_id, l.platform, l.user_agent, l.device, l.ip, l.reason, l.created_at,
                i.phone_e164, i.display_name AS identity_name, t.name AS tenant_name
           FROM connect_platform_schema.access_log l
           LEFT JOIN connect_platform_schema.connect_identities i ON i.id = l.identity_id
           LEFT JOIN tenancy_schema.tenants t ON t.id = l.tenant_id
          ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
          ORDER BY l.created_at DESC, l.id DESC LIMIT $${params.length}`,
        params,
      );
      return { rows: result.rows.slice(0, limit), truncated: result.rows.length > limit };
    } catch (error) {
      if (missing(error)) return { rows: [], truncated: false };
      throw error;
    }
  }

  /** Tài khoản chung theo số điện thoại (đúng số, hoặc đuôi số khi gõ ≥ 4 chữ số) — lọc nhật ký ở trang Super admin. */
  async identitiesByPhone(digits: string): Promise<string[]> {
    const clean = digits.replace(/\D/g, '');
    if (clean.length < 4) return [];
    const tail = clean.startsWith('0') ? clean.slice(1) : clean.startsWith('84') ? clean.slice(2) : clean;
    const result = await this.pool.query<{ id: string }>(
      `SELECT id FROM connect_platform_schema.connect_identities WHERE regexp_replace(coalesce(phone_e164, ''), '\\D', '', 'g') LIKE '%' || $1 LIMIT 50`,
      [tail],
    );
    return result.rows.map((row) => row.id);
  }
}
