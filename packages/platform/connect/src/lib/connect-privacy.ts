import {
  CONNECT_DEFAULT_ACCOUNT_PRIVACY,
  historyRetentionCutoff,
  normalizeAccountPrivacy,
  type ConnectAccountPrivacy,
} from '@enterprise-platform/contracts-connect';
import type { ConnectDatabases } from './connect-deps.js';
import * as store from './connect-store.js';

/**
 * Quyền riêng tư của KHÁCH áp ở máy chủ (mẫu màn 11; hợp đồng `connect-settings.ts`). Đọc `customer_accounts.privacy` (jsonb, migration 0072 của phần tài khoản)
 * và `messages.expires_at` (migration 0073). DB doanh nghiệp chưa chạy migration thì: quyền riêng tư = mặc định, không có tin tự xoá (đọc qua `to_jsonb`,
 * kiểm cột bằng danh mục nên không làm hỏng giao dịch đang chạy).
 */
export interface PrivacyColumns {
  /** `customer_accounts.privacy` đã có. */
  readonly privacy: boolean;
  /** `messages.expires_at` đã có. */
  readonly expires: boolean;
  /** `settings.customer_auto_delete_allowed` / `customer_export_allowed` đã có. */
  readonly tenantSwitches: boolean;
}

/** Điều kiện SQL "tin chưa quá hạn tự xoá" cho bí danh bảng tin (`m`); DB chưa có cột thì luôn đúng. */
export const liveMessageSql = (alias: string, columns: Pick<PrivacyColumns, 'expires'>): string => (columns.expires ? `(${alias}.expires_at IS NULL OR ${alias}.expires_at > now())` : 'true');

/** Mốc lưu lịch sử của một khách (null = mãi mãi). */
export const retentionCutoffOf = (privacy: ConnectAccountPrivacy, now: Date = new Date()): Date | null => historyRetentionCutoff(privacy.historyRetention, now);

export class ConnectPrivacy {
  /** Đã có cột thì nhớ mãi; chưa có thì hỏi lại sau mỗi phút (migration chạy lúc deploy). */
  private readonly cache = new Map<string, { value: PrivacyColumns; checkedAt: number }>();

  constructor(private readonly databases: ConnectDatabases) {}

  async columns(tenantId: string, db?: store.Db): Promise<PrivacyColumns> {
    const known = this.cache.get(tenantId);
    const complete = known && known.value.privacy && known.value.expires && known.value.tenantSwitches;
    if (known && (complete || Date.now() - known.checkedAt < 60_000)) return known.value;
    const pool = db ?? (await this.databases.pool(tenantId));
    const result = await pool.query<{ privacy: boolean; expires: boolean; switches: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'connect_schema' AND table_name = 'customer_accounts' AND column_name = 'privacy') AS privacy,
              EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'connect_schema' AND table_name = 'messages' AND column_name = 'expires_at') AS expires,
              EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'connect_schema' AND table_name = 'settings' AND column_name = 'customer_auto_delete_allowed') AS switches`,
    );
    const row = result.rows[0];
    const value: PrivacyColumns = { privacy: Boolean(row?.privacy), expires: Boolean(row?.expires), tenantSwitches: Boolean(row?.switches) };
    this.cache.set(tenantId, { value, checkedAt: Date.now() });
    return value;
  }

  /** Quyền riêng tư của nhiều khách (khách không có dòng / cột chưa có: mặc định). */
  async of(tenantId: string, db: store.Db, accountIds: readonly string[]): Promise<Map<string, ConnectAccountPrivacy>> {
    const out = new Map<string, ConnectAccountPrivacy>();
    const ids = [...new Set(accountIds.filter(Boolean))];
    if (ids.length === 0) return out;
    if ((await this.columns(tenantId, db)).privacy) {
      const rows = (await db.query<{ id: string; privacy: unknown }>(`SELECT a.id, to_jsonb(a)->'privacy' AS privacy FROM connect_schema.customer_accounts a WHERE a.id = ANY($1::uuid[])`, [ids])).rows;
      for (const row of rows) out.set(row.id, normalizeAccountPrivacy(row.privacy));
    }
    for (const id of ids) if (!out.has(id)) out.set(id, CONNECT_DEFAULT_ACCOUNT_PRIVACY);
    return out;
  }

  async one(tenantId: string, db: store.Db, accountId: string): Promise<ConnectAccountPrivacy> {
    return (await this.of(tenantId, db, [accountId])).get(accountId) ?? CONNECT_DEFAULT_ACCOUNT_PRIVACY;
  }

  /** Công ty có cho khách dùng "Tự xoá tin nhắn" / "Xuất PDF" không (Cài đặt Khách hàng, migration 0073; chưa có cột = cho phép). */
  async tenantSwitches(tenantId: string, db: store.Db): Promise<{ autoDeleteAllowed: boolean; exportAllowed: boolean }> {
    if (!(await this.columns(tenantId, db)).tenantSwitches) return { autoDeleteAllowed: true, exportAllowed: true };
    const row = (await db.query<{ auto_delete: boolean | null; export_allowed: boolean | null }>(
      `SELECT customer_auto_delete_allowed AS auto_delete, customer_export_allowed AS export_allowed FROM connect_schema.settings WHERE id = 1`,
    )).rows[0];
    return { autoDeleteAllowed: row?.auto_delete ?? true, exportAllowed: row?.export_allowed ?? true };
  }

  /** Mốc lưu lịch sử của người xem là KHÁCH (nhân viên: null, doanh nghiệp lưu theo chính sách). */
  async cutoffFor(tenantId: string, db: store.Db, viewer: { type: 'staff' | 'customer'; id: string }, now: Date = new Date()): Promise<Date | null> {
    if (viewer.type !== 'customer') return null;
    return retentionCutoffOf(await this.one(tenantId, db, viewer.id), now);
  }

  /** Hạn tự xoá (ISO) của các tin có hạn trong danh sách; DB chưa có cột thì rỗng. */
  async expiries(tenantId: string, db: store.Db, messageIds: readonly string[]): Promise<Map<string, Date>> {
    const map = new Map<string, Date>();
    if (messageIds.length === 0 || !(await this.columns(tenantId, db)).expires) return map;
    const rows = (await db.query<{ id: string; expires_at: Date }>(`SELECT id, expires_at FROM connect_schema.messages WHERE id = ANY($1::uuid[]) AND expires_at IS NOT NULL`, [[...new Set(messageIds)]])).rows;
    for (const row of rows) map.set(row.id, new Date(row.expires_at));
    return map;
  }

  /** Tin đã quá hạn tự xoá chưa. */
  async expired(tenantId: string, db: store.Db, messageId: string): Promise<boolean> {
    const at = (await this.expiries(tenantId, db, [messageId])).get(messageId);
    return Boolean(at && at.getTime() <= Date.now());
  }
}
