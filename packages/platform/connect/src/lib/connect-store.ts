import { createHash, randomBytes } from 'node:crypto';
import { CONNECT_ACCOUNT_RESET_SESSION_SOURCES } from '@enterprise-platform/contracts-connect';
import type {
  ConnectLabel,
  ConversationKind,
  ConversationStatus,
  CustomerAttachment,
  InternalNote,
  ParticipantType,
  ShareLevel,
  StaffCustomer,
  StaffInvitation,
} from '@enterprise-platform/contracts-connect';
import type { Pool, PoolClient } from 'pg';
import { MESSAGE_FIELDS, isEncryptedValue, messageCipher, openLocationMeta, sealLocationMeta, type MessageCipher } from '@enterprise-platform/platform-chat/message-crypto';
import { CONNECT_FIELDS, previewSet, sealMessageBody } from './connect-crypto.js';
import { currentInviteShortCodeIssuer, type InviteShortCodeInput } from './connect-invite-codes.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

/** Truy vấn trên DB TENANT (connect_schema). Mọi hàm nhận pool hoặc client trong giao dịch; không có chỗ nào nhận tenant_id từ client. */
export type Db = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');

const iso = (value: Date | string | null | undefined): string | null => (value ? new Date(value).toISOString() : null);

/* --------------------------- Mã hoá khi lưu (docs/ma-hoa-tin-nhan.md) --------------------------- */

export { messageCipher, type MessageCipher };
export { CONNECT_FIELDS, CONNECT_STORED_BODY_MAX, ConnectBodyTooLongError, previewSet, sealMessageBody } from './connect-crypto.js';

/** Giải mã thân tin của các dòng vừa đọc (mọi SELECT có cột `body` của `connect_schema.messages` phải đi qua đây hoặc `openMessageRow`). */
/** `location_meta` có toạ độ đã mã hoá (khoá `sealed`). */
function sealedLocation(row: { readonly location_meta?: unknown }): boolean {
  const meta = row.location_meta as Record<string, unknown> | null | undefined;
  return Boolean(meta && typeof meta === 'object' && isEncryptedValue(meta['sealed']));
}

/**
 * Giải mã thân tin (và toạ độ của tin vị trí) của các dòng tin vừa đọc. Mọi đường đọc `connect_schema.messages` đi qua đây; `location_meta` không đọc
 * được (thiếu khoá) thì về null: tin hiện như tin chữ.
 */
export async function openMessageRows<T extends { readonly body: string }>(db: Db, rows: readonly T[]): Promise<T[]> {
  if (!rows.some((row) => isEncryptedValue(row.body) || sealedLocation(row as { readonly location_meta?: unknown }))) return rows as T[];
  const cipher = await messageCipher(db);
  return rows.map((row) => {
    let out = row;
    if (isEncryptedValue(row.body)) out = { ...out, body: cipher.open(CONNECT_FIELDS.body, row.body) };
    if (sealedLocation(row as { readonly location_meta?: unknown })) {
      out = { ...out, location_meta: openLocationMeta(cipher, MESSAGE_FIELDS.connectLocationMeta, (row as { location_meta?: unknown }).location_meta) };
    }
    return out;
  });
}

export async function openMessageRow<T extends { readonly body: string }>(db: Db, row: T | null | undefined): Promise<T | null> {
  if (!row) return null;
  return (await openMessageRows(db, [row]))[0] ?? null;
}

/** Giải mã tên tệp gốc của các dòng tệp đính kèm vừa đọc. */
export async function openAttachmentRows<T extends { readonly file_name: string }>(db: Db, rows: readonly T[]): Promise<T[]> {
  if (!rows.some((row) => isEncryptedValue(row.file_name))) return rows as T[];
  const cipher = await messageCipher(db);
  return rows.map((row) => (isEncryptedValue(row.file_name) ? { ...row, file_name: cipher.open(CONNECT_FIELDS.fileName, row.file_name) } : row));
}

/** Giải mã bản xem trước của các dòng hội thoại vừa đọc. */
export async function openConversationRows<T extends { readonly last_message_preview: string | null }>(db: Db, rows: readonly T[]): Promise<T[]> {
  if (!rows.some((row) => isEncryptedValue(row.last_message_preview))) return rows as T[];
  const cipher = await messageCipher(db);
  return rows.map((row) => (isEncryptedValue(row.last_message_preview) ? { ...row, last_message_preview: cipher.open(CONNECT_FIELDS.preview, row.last_message_preview) } : row));
}

/* ------------------------------- Tài khoản ------------------------------- */

export interface AccountRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly display_name: string;
  readonly status: 'active' | 'blocked' | 'deleted' | 'left';
  readonly created_at: Date;
  readonly last_seen_at: Date | null;
}

export async function findAccountByIdentity(db: Db, provider: 'phone', subject: string): Promise<(AccountRow & { identity_verified: boolean }) | null> {
  const result = await db.query<AccountRow & { identity_verified: boolean }>(
    `SELECT a.id, a.tenant_id, a.display_name, a.status, a.created_at, a.last_seen_at, (i.verified_at IS NOT NULL) AS identity_verified
       FROM connect_schema.customer_identities i JOIN connect_schema.customer_accounts a ON a.id = i.account_id
      WHERE i.provider = $1 AND i.subject = $2 AND a.status <> 'deleted'`,
    [provider, subject],
  );
  return result.rows[0] ?? null;
}

/** Khách nhân viên đã mời trước bằng SĐT mà CHƯA vào lần nào (chưa gắn danh tính, còn hoạt động): xác minh đúng số này thì nhận lại tài khoản đó. */
export async function pendingAccountByPhone(db: Db, phone: string): Promise<string | null> {
  const result = await db.query<{ id: string }>(
    `SELECT a.id FROM connect_schema.customer_identities i JOIN connect_schema.customer_accounts a ON a.id = i.account_id
      WHERE i.provider = 'phone' AND i.subject = $1 AND a.status = 'active' AND a.identity_id IS NULL AND a.joined_at IS NULL`,
    [phone],
  );
  return result.rows[0]?.id ?? null;
}

export async function insertAccount(db: Db, input: { tenantId: string; displayName: string; invitationId: string | null; identityId: string | null; verification?: 'guest' | 'verified'; pending?: boolean; createdByUserId?: string | null }): Promise<AccountRow> {
  const result = await db.query<AccountRow>(
    `INSERT INTO connect_schema.customer_accounts (tenant_id, display_name, created_via_invitation_id, identity_id, verification, joined_at, created_by_user_id, share_level)
     VALUES ($1, $2, $3, $4, $5, CASE WHEN $6 THEN NULL ELSE now() END, $7, coalesce((SELECT default_share_level FROM connect_schema.settings WHERE id = 1), 'private'))
     RETURNING id, tenant_id, display_name, status, created_at, last_seen_at`,
    [input.tenantId, input.displayName, input.invitationId, input.identityId, input.verification ?? 'verified', input.pending ?? false, input.createdByUserId ?? null],
  );
  return result.rows[0];
}

export async function accountByIdentityId(db: Db, identityId: string): Promise<AccountRow | null> {
  const result = await db.query<AccountRow>(
    `SELECT id, tenant_id, display_name, status, created_at, last_seen_at FROM connect_schema.customer_accounts WHERE identity_id = $1`,
    [identityId],
  );
  return result.rows[0] ?? null;
}

/** Số tin chưa đọc của một khách ở tenant này (cho danh sách doanh nghiệp của danh tính). */
export async function customerUnread(db: Db, accountId: string): Promise<number> {
  const result = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM connect_schema.messages m
       JOIN connect_schema.participants p ON p.conversation_id = m.conversation_id AND p.participant_type = 'customer' AND p.participant_id = $1 AND p.left_at IS NULL
       LEFT JOIN connect_schema.reads r ON r.conversation_id = m.conversation_id AND r.participant_type = 'customer' AND r.participant_id = $1
       LEFT JOIN connect_schema.conversation_prefs pr ON pr.conversation_id = m.conversation_id AND pr.participant_type = 'customer' AND pr.participant_id = $1
      WHERE m.deleted_at IS NULL AND m.kind = 'text' AND NOT (m.sender_type = 'customer' AND m.sender_id = $1)
        AND m.seq > greatest(coalesce(r.last_read_seq, 0), coalesce(pr.cleared_seq, 0)) AND coalesce(pr.muted, false) = false`,
    [accountId],
  );
  return result.rows[0]?.n ?? 0;
}

export async function upsertIdentity(db: Db, input: { accountId: string; tenantId: string; provider: 'phone'; subject: string; verified: boolean }): Promise<void> {
  await db.query(
    `INSERT INTO connect_schema.customer_identities (account_id, tenant_id, provider, subject, verified_at)
     VALUES ($1, $2, $3, $4, CASE WHEN $5 THEN now() END)
     ON CONFLICT (provider, subject) DO UPDATE
       SET verified_at = coalesce(connect_schema.customer_identities.verified_at, CASE WHEN $5 THEN now() END)
     WHERE connect_schema.customer_identities.account_id = EXCLUDED.account_id`,
    [input.accountId, input.tenantId, input.provider, input.subject, input.verified],
  );
}

export async function countActiveAccounts(db: Db): Promise<number> {
  const result = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_schema.customer_accounts WHERE status NOT IN ('deleted', 'left')`);
  return result.rows[0]?.n ?? 0;
}

export async function touchAccount(db: Db, accountId: string): Promise<void> {
  await db.query(`UPDATE connect_schema.customer_accounts SET last_seen_at = now() WHERE id = $1 AND (last_seen_at IS NULL OR last_seen_at < now() - interval '1 minute')`, [accountId]);
}

export async function accountPhone(db: Db, accountId: string): Promise<string> {
  const result = await db.query<{ subject: string }>(`SELECT subject FROM connect_schema.customer_identities WHERE account_id = $1 AND provider = 'phone'`, [accountId]);
  return result.rows[0]?.subject ?? '';
}

/* ---------------------------------- Phiên --------------------------------- */

/**
 * Phiên tạo từ ỨNG DỤNG di động của khách (`android`/`ios`) KHÔNG hết hạn theo thời gian: hạn đặt rất xa (100 năm, cột `expires_at` bắt buộc có giá trị nên không dùng NULL).
 * Vẫn thu hồi được (khách đăng xuất, "đăng xuất thiết bị", nhân viên chặn/xoá khách, quản trị thu hồi) và vẫn xoay vòng refresh token, phát hiện dùng lại. Phiên trình duyệt
 * (`web`) trượt: mỗi lần làm mới kéo hạn ra đủ số ngày của loại phiên. Dùng chung cho phiên theo tenant và phiên danh tính.
 */
export const APP_SESSION_PLATFORMS: readonly string[] = ['android', 'ios'];
export const isAppSessionPlatform = (platform: string | null | undefined): boolean => APP_SESSION_PLATFORMS.includes(String(platform ?? ''));
/** Hạn phiên theo nền tảng (SQL): `platformExpr` là cột/tham số nền tảng, `daysParam` là tham số số ngày (chuỗi). */
export const sessionExpirySql = (platformExpr: string, daysParam: string): string =>
  `CASE WHEN ${platformExpr} IN ('android', 'ios') THEN now() + interval '100 years' ELSE now() + (${daysParam} || ' days')::interval END`;

export interface SessionRow {
  readonly id: string;
  readonly account_id: string;
  readonly tenant_id: string;
  readonly expires_at: Date;
  readonly revoked_at: Date | null;
  readonly display_name: string;
  readonly account_status: string;
  /** Tài khoản chung (số + mật khẩu) đã gắn chưa; null = khách vào nhanh kiểu cũ, phải đặt mật khẩu (`account/claim`) trước khi chat. */
  readonly identity_id: string | null;
}

/**
 * Lối vào tạo phiên (cột `customer_sessions.source`, migration core 0070): vào nhanh (`guest`), link cá nhân/gửi lại (`link`), "Cấp lại link vào" (`reentry`),
 * ghép máy, OTP, đổi bằng danh tính cũ (`identity`), đổi bằng tài khoản chung (`account`), cầu nối tài khoản ERP (`erp`, không cấp thẻ ra ngoài). Phiên `link`/`reentry` trong 30 phút đầu là "phiên doanh nghiệp mới"
 * (`CONNECT_ACCOUNT_RESET_SESSION_SOURCES`): khách quên mật khẩu, nhân viên cấp link vào lại, được đặt lại mật khẩu tài khoản theo `canResetAccountPasswordWithoutCurrent`.
 */
export type SessionSource = 'guest' | 'link' | 'reentry' | 'pairing' | 'otp' | 'identity' | 'account' | 'erp';
/** Lối vào do DOANH NGHIỆP cấp (link nhân viên gửi): tính là "phiên doanh nghiệp mới" cho luật đặt lại mật khẩu. */
export const FRESH_SESSION_SOURCES: ReadonlySet<string> = new Set<string>(CONNECT_ACCOUNT_RESET_SESSION_SOURCES);

export async function insertSession(
  db: Db,
  input: {
    accountId: string; tenantId: string; refreshHash: string; userAgent: string; ipHash: string | null; ip?: string | null; platform: string; ttlDays: number; identitySessionId?: string | null;
    /** Chỉ truyền khi DB đã có cột `source` (migration core 0070), xem `hasColumn`. */
    source?: SessionSource;
  },
): Promise<string> {
  const withSource = input.source !== undefined;
  const result = await db.query<{ id: string }>(
    `INSERT INTO connect_schema.customer_sessions (account_id, tenant_id, refresh_hash, user_agent, ip_hash, platform, expires_at, identity_session_id, ip, last_ip${withSource ? ', source' : ''})
     VALUES ($1, $2, $3, $4, $5, $6, ${sessionExpirySql('$6::varchar', '$7')}, $8, $9, $9${withSource ? ', $10' : ''}) RETURNING id`,
    [input.accountId, input.tenantId, input.refreshHash, input.userAgent.slice(0, 300), input.ipHash, input.platform, String(input.ttlDays), input.identitySessionId ?? null, input.ip ?? null, ...(withSource ? [input.source] : [])],
  );
  return result.rows[0].id;
}

/** Bảng/cột đã có chưa (đọc danh mục nên không làm hỏng giao dịch đang chạy): để api mới chạy được trên DB chưa chạy migration mới. */
export async function hasColumn(db: Db, table: string, column: string): Promise<boolean> {
  // Kết quả nhớ trong tiến trình theo DB (có rồi thì nhớ mãi, chưa có thì hỏi lại sau 30 giây): không hỏi catalog ở mỗi request.
  return schemaReady(
    db,
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'connect_schema' AND table_name = $1 AND column_name = $2) AS ready`,
    [table, column],
  );
}

/** Lỗi PostgreSQL "bảng chưa có" (42P01) / "cột chưa có" (42703): DB tenant chưa chạy migration mới. */
export const isMissingRelation = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: string }).code === '42P01';
export const isMissingColumn = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: string }).code === '42703';

/** Phiên được tạo từ đâu và còn "mới" không (≤ `freshMinutes` phút kể từ lúc tạo). Đọc `source` qua `to_jsonb` để DB chưa có cột vẫn chạy (coi như không mới). */
export async function sessionOrigin(db: Db, sessionId: string, accountId: string, freshMinutes: number): Promise<{ source: string | null; recent: boolean } | null> {
  const result = await db.query<{ source: string | null; recent: boolean }>(
    `SELECT to_jsonb(s)->>'source' AS source, (s.created_at > now() - ($3 || ' minutes')::interval) AS recent
       FROM connect_schema.customer_sessions s WHERE s.id = $1 AND s.account_id = $2 AND s.revoked_at IS NULL`,
    [sessionId, accountId, String(freshMinutes)],
  );
  return result.rows[0] ?? null;
}

/** Thu hồi mọi phiên KHÁC của tài khoản (đổi mật khẩu): giữ phiên đang dùng, tắt thiết bị nhận đẩy của các phiên bị thu hồi. */
export async function revokeOtherSessions(db: Db, accountId: string, keepSessionId: string): Promise<number> {
  const revoked = await db.query<{ id: string }>(
    `UPDATE connect_schema.customer_sessions SET revoked_at = now() WHERE account_id = $1 AND id <> $2 AND revoked_at IS NULL RETURNING id`,
    [accountId, keepSessionId],
  );
  const ids = revoked.rows.map((row) => row.id);
  if (ids.length > 0) await db.query(`UPDATE connect_schema.customer_devices SET disabled_at = now() WHERE session_id = ANY($1::uuid[]) AND disabled_at IS NULL`, [ids]);
  return ids.length;
}

/**
 * Những khách (trong danh sách) đã có TÀI KHOẢN CHUNG (số điện thoại + mật khẩu, hoặc danh tính OTP cũ): `identity_id` đã gắn. Nhân viên thấy "Có tài khoản đăng nhập"
 * (`StaffCustomer.hasPassword`). Mật khẩu ở DB nền tảng, không bao giờ đọc chéo từ đây.
 */
export async function passwordAccounts(db: Db, accountIds: readonly string[]): Promise<Set<string>> {
  const ids = [...new Set(accountIds.filter(Boolean))];
  if (ids.length === 0) return new Set();
  const result = await db.query<{ id: string }>(`SELECT id FROM connect_schema.customer_accounts WHERE id = ANY($1::uuid[]) AND identity_id IS NOT NULL`, [ids]);
  return new Set(result.rows.map((row) => row.id));
}

/** Những tin (trong danh sách) đã bị quản trị gỡ (`messages.moderated_at`, migration core 0085); DB chưa có cột thì rỗng. */
export async function moderatedMessageIds(db: Db, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  try {
    const result = await db.query<{ id: string }>(`SELECT id FROM connect_schema.messages WHERE id = ANY($1::uuid[]) AND moderated_at IS NOT NULL`, [[...ids]]);
    return new Set(result.rows.map((row) => row.id));
  } catch (error) {
    if (isMissingColumn(error)) return new Set();
    throw error;
  }
}

/** Tin đã thu hồi / bị gỡ (tệp của tin không ai tải được nữa). */
export async function messageDeleted(db: Db, messageId: string): Promise<boolean> {
  const result = await db.query<{ deleted: boolean }>(`SELECT (deleted_at IS NOT NULL) AS deleted FROM connect_schema.messages WHERE id = $1`, [messageId]);
  return Boolean(result.rows[0]?.deleted);
}

/** Tài khoản khách đã bị doanh nghiệp khoá (`status = 'blocked'`, kiểm duyệt). */
export async function accountBlocked(db: Db, accountId: string): Promise<boolean> {
  const result = await db.query<{ blocked: boolean }>(`SELECT (status = 'blocked') AS blocked FROM connect_schema.customer_accounts WHERE id = $1`, [accountId]);
  return Boolean(result.rows[0]?.blocked);
}

/** Phiên còn sống của đúng tài khoản (dùng cho mọi request của khách). */
export async function liveSession(db: Db, sessionId: string, accountId: string): Promise<SessionRow | null> {
  const result = await db.query<SessionRow>(
    `SELECT s.id, s.account_id, s.tenant_id, s.expires_at, s.revoked_at, a.display_name, a.status AS account_status, a.identity_id
       FROM connect_schema.customer_sessions s JOIN connect_schema.customer_accounts a ON a.id = s.account_id
      WHERE s.id = $1 AND s.account_id = $2 AND s.revoked_at IS NULL AND s.expires_at > now() AND a.status = 'active'`,
    [sessionId, accountId],
  );
  return result.rows[0] ?? null;
}

export async function sessionByRefresh(db: Db, refreshHash: string): Promise<{ id: string; account_id: string; reused: boolean; live: boolean } | null> {
  const result = await db.query<{ id: string; account_id: string; matches_previous: boolean; live: boolean }>(
    `SELECT id, account_id, (previous_refresh_hash = $1) AS matches_previous, (revoked_at IS NULL AND expires_at > now()) AS live
       FROM connect_schema.customer_sessions WHERE refresh_hash = $1 OR previous_refresh_hash = $1`,
    [refreshHash],
  );
  const row = result.rows[0];
  return row ? { id: row.id, account_id: row.account_id, reused: row.matches_previous, live: row.live } : null;
}

/**
 * Xoay vòng refresh token và TRƯỢT hạn phiên: mỗi lần làm mới thành công, hạn phiên thành `now() + ttlDays` với phiên trình duyệt, không hết hạn với phiên ứng dụng
 * (không bao giờ rút ngắn), để khách dùng đều đặn không phải vào lại bằng link. Phiên đã thu hồi hoặc đã hết hạn KHÔNG được làm mới (không hồi sinh).
 * `ttlDays`: khách vãng lai = số ngày cấu hình, đã xác minh = SESSION_DAYS.
 */
export async function rotateRefresh(db: Db, sessionId: string, oldHash: string, newHash: string, ttlDays: number, ip?: string | null): Promise<boolean> {
  const result = await db.query(
    `UPDATE connect_schema.customer_sessions
        SET previous_refresh_hash = refresh_hash, refresh_hash = $3, last_used_at = now(), expires_at = GREATEST(expires_at, ${sessionExpirySql('platform', '$4')}),
            last_ip = COALESCE($5, last_ip)
      WHERE id = $1 AND refresh_hash = $2 AND revoked_at IS NULL AND expires_at > now()`,
    [sessionId, oldHash, newHash, String(ttlDays), ip ?? null],
  );
  return (result.rowCount ?? 0) === 1;
}

export async function revokeSession(db: Db, sessionId: string, accountId?: string): Promise<void> {
  await db.query(
    `UPDATE connect_schema.customer_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR account_id = $2)`,
    [sessionId, accountId ?? null],
  );
  await db.query(`UPDATE connect_schema.customer_devices SET disabled_at = now() WHERE session_id = $1 AND disabled_at IS NULL`, [sessionId]);
}

export async function revokeSessionsOfIdentitySession(db: Db, identitySessionId: string): Promise<void> {
  await db.query(`UPDATE connect_schema.customer_devices SET disabled_at = now() WHERE disabled_at IS NULL AND session_id IN (SELECT id FROM connect_schema.customer_sessions WHERE identity_session_id = $1)`, [identitySessionId]);
  await db.query(`UPDATE connect_schema.customer_sessions SET revoked_at = now() WHERE identity_session_id = $1 AND revoked_at IS NULL`, [identitySessionId]);
}

export async function revokeAccountSessions(db: Db, accountId: string): Promise<void> {
  await db.query(`UPDATE connect_schema.customer_sessions SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL`, [accountId]);
  await db.query(`UPDATE connect_schema.customer_devices SET disabled_at = now() WHERE account_id = $1 AND disabled_at IS NULL`, [accountId]);
}

export async function listSessions(db: Db, accountId: string): Promise<Array<{ id: string; platform: string; user_agent: string; created_at: Date; last_used_at: Date }>> {
  const result = await db.query(
    `SELECT id, platform, user_agent, created_at, last_used_at FROM connect_schema.customer_sessions
      WHERE account_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_used_at DESC LIMIT 20`,
    [accountId],
  );
  return result.rows as never;
}

/**
 * Đăng ký thiết bị: token đã đăng ký cho khách KHÁC (còn hiệu lực) thì KHÔNG cho giành lại (trả false); chỉ cập nhật khi cùng tài khoản hoặc đăng ký cũ đã bị
 * thu hồi (đăng xuất/ngắt thiết bị).
 */
export async function upsertDevice(
  db: Db,
  input: { accountId: string; sessionId: string; kind: 'webpush' | 'fcm'; platform: string; token: string; keys: unknown; voipToken?: string | null; apnsSandbox?: boolean },
): Promise<boolean> {
  // Token VoIP (PushKit, iPhone) đi cùng dòng FCM của máy: đổ chuông cuộc gọi khi app đã tắt hẳn (migration core 0067).
  const result = await db.query(
    `INSERT INTO connect_schema.customer_devices (account_id, session_id, kind, platform, token, keys, voip_token, apns_sandbox)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
     ON CONFLICT (kind, token) DO UPDATE SET account_id = EXCLUDED.account_id, session_id = EXCLUDED.session_id, platform = EXCLUDED.platform,
       keys = EXCLUDED.keys, voip_token = EXCLUDED.voip_token, apns_sandbox = EXCLUDED.apns_sandbox, disabled_at = NULL, last_seen_at = now()
     WHERE connect_schema.customer_devices.account_id = EXCLUDED.account_id OR connect_schema.customer_devices.disabled_at IS NOT NULL`,
    [input.accountId, input.sessionId, input.kind, input.platform, input.token, input.keys ? JSON.stringify(input.keys) : null, input.voipToken ?? null, input.apnsSandbox === true],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Biểu thức SQL "phiên `alias` là phiên của CẦU NỐI tài khoản ERP" (nhân viên ERP là khách của doanh nghiệp này, `ConnectPartnerBridge.openSession`): có cột
 * `source` (migration core 0070) thì `source = 'erp'`; DB cũ chưa có cột thì nhận theo thiết bị `SVN ERP (<mã>)` và không gắn phiên định danh.
 */
export function bridgeSessionSql(alias: string, withSource: boolean): string {
  return withSource
    ? `coalesce(${alias}.source = 'erp', false)`
    : `coalesce(${alias}.user_agent LIKE 'SVN ERP (%' AND ${alias}.identity_session_id IS NULL, false)`;
}

/** Phiên `sessionId` có phải phiên của cầu nối tài khoản ERP không ({@link bridgeSessionSql}). */
export async function isBridgeSession(db: Db, sessionId: string): Promise<boolean> {
  const withSource = await hasColumn(db, 'customer_sessions', 'source');
  const result = await db.query<{ bridge: boolean }>(`SELECT ${bridgeSessionSql('s', withSource)} AS bridge FROM connect_schema.customer_sessions s WHERE s.id = $1`, [sessionId]);
  return result.rows[0]?.bridge === true;
}

/**
 * Máy vừa đăng ký qua CẦU NỐI tài khoản ERP: tắt mọi dòng thiết bị khác (mọi tài khoản trong doanh nghiệp này) có cùng token đẩy hoặc cùng token VoIP của máy
 * đó. Không làm thì dòng cũ (vd. máy trước kia là khách SĐT, chưa đăng xuất) vẫn giữ token VoIP: iOS bắt hiện CallKit khi nhận VoIP nên máy đang ở phiên nhân
 * viên sẽ loé màn nghe máy mà không vào được cuộc; và `upsertDevice` bị dòng cũ chặn. Trả số dòng đã tắt.
 */
export async function releaseDeviceTokens(db: Db, input: { kind: 'webpush' | 'fcm'; token: string; voipToken?: string | null }): Promise<number> {
  const result = await db.query(
    `UPDATE connect_schema.customer_devices SET disabled_at = now()
      WHERE disabled_at IS NULL AND ((kind = $1 AND token = $2) OR ($3::text IS NOT NULL AND voip_token = $3::text))`,
    [input.kind, input.token, input.voipToken ?? null],
  );
  return result.rowCount ?? 0;
}

export async function removeDevice(db: Db, accountId: string, kind: string, token: string): Promise<void> {
  await db.query(`UPDATE connect_schema.customer_devices SET disabled_at = now() WHERE account_id = $1 AND kind = $2 AND token = $3`, [accountId, kind, token]);
}

/* ---------------------------------- Lời mời ---------------------------------- */

export interface InvitationRow {
  readonly id: string;
  /** `colleague`: khách mời người cùng công ty (migration core 0075). `friend`: lời mời kết bạn của vùng Cá nhân (phần W7; nhóm cá nhân dùng `group`). */
  readonly kind: 'tenant' | 'group' | 'colleague' | 'friend';
  readonly label: string;
  readonly code_hint: string;
  readonly assigned_user_id: string | null;
  readonly group_conversation_id: string | null;
  readonly expires_at: Date;
  readonly max_uses: number | null;
  readonly used_count: number;
  readonly revoked_at: Date | null;
  readonly created_at: Date;
  readonly invitee_name: string | null;
  readonly invitee_phone: string | null;
  readonly shared: boolean;
  readonly account_id: string | null;
  readonly first_session_id: string | null;
  readonly created_by: string | null;
  /** Người tạo: nhân viên (`created_by` = mã người dùng) hay khách (`created_by` = mã tài khoản khách). DB chưa chạy 0075: luôn 'staff'. */
  readonly created_by_type: 'staff' | 'customer';
  /** "Duyệt trước khi vào" của chính lời mời (0075); DB cũ: false. */
  readonly requires_approval: boolean;
}

/** Người phụ trách mặc định của khách vào bằng lời mời: link chung/QR chung → Hộp thư chung (không ai); link cá nhân/nhóm → người phụ trách chỉ định, không có thì người tạo link. */
export function invitationOwner(invitation: Pick<InvitationRow, 'shared' | 'assigned_user_id' | 'created_by'> & { readonly created_by_type?: string }): string | null {
  if (invitation.shared) return null;
  // Lời mời do KHÁCH tạo (mời đồng nghiệp, link nhóm của khách): `created_by` là mã khách, không phải nhân viên; người phụ trách lấy sẵn lúc tạo (`assigned_user_id`).
  if (invitation.created_by_type === 'customer') return invitation.assigned_user_id ?? null;
  return invitation.assigned_user_id ?? invitation.created_by;
}

// Cột của 0075 đọc qua `to_jsonb` (cả ở RETURNING) để api mới chạy được trên DB chưa chạy migration.
const INVITATION_COLUMNS = `id, account_id, first_session_id, created_by, kind, label, code_hint, assigned_user_id, group_conversation_id, expires_at, max_uses, used_count, revoked_at, created_at, invitee_name, invitee_phone, shared,
  coalesce(to_jsonb(customer_invitations)->>'created_by_type', 'staff') AS created_by_type, coalesce((to_jsonb(customer_invitations)->>'requires_approval')::boolean, false) AS requires_approval`;

/** Cột thêm của lời mời (migration 0071/0075): chỉ truyền khi DB đã có cột (bên gọi kiểm `hasColumn`). */
export interface InvitationExtraColumns {
  readonly createdByType?: 'staff' | 'customer';
  readonly requiresApproval?: boolean;
  readonly portalPermissions?: readonly string[] | null;
  readonly crmCustomerId?: string | null;
}

export async function insertInvitation(
  db: Db,
  input: { tenantId: string; kind: 'tenant' | 'group' | 'colleague' | 'friend'; codeHash: string; codeHint: string; label: string; assignedUserId: string | null; groupConversationId: string | null; expiresAt: Date; maxUses: number | null; createdBy: string; inviteeName?: string | null; inviteePhone?: string | null; shared?: boolean; accountId?: string | null; extra?: InvitationExtraColumns },
): Promise<InvitationRow & { readonly short_code: string | null }> {
  const extra = input.extra ?? {};
  const extraColumns: Array<[string, unknown, string]> = [];
  if (extra.createdByType !== undefined) extraColumns.push(['created_by_type', extra.createdByType, '']);
  if (extra.requiresApproval !== undefined) extraColumns.push(['requires_approval', extra.requiresApproval, '']);
  if (extra.portalPermissions !== undefined) extraColumns.push(['portal_permissions', extra.portalPermissions, '::text[]']);
  if (extra.crmCustomerId !== undefined) extraColumns.push(['crm_customer_id', extra.crmCustomerId, '::uuid']);
  const names = extraColumns.map(([name]) => `, ${name}`).join('');
  const params = extraColumns.map(([, , cast], index) => `, $${15 + index}${cast}`).join('');
  const result = await db.query<InvitationRow>(
    `INSERT INTO connect_schema.customer_invitations
       (tenant_id, kind, code_hash, code_hint, label, assigned_user_id, group_conversation_id, expires_at, max_uses, created_by, invitee_name, invitee_phone, shared, account_id${names})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14${params}) RETURNING ${INVITATION_COLUMNS}`,
    [input.tenantId, input.kind, input.codeHash, input.codeHint, input.label, input.assignedUserId, input.groupConversationId, input.expiresAt, input.maxUses, input.createdBy, input.inviteeName ?? null, input.inviteePhone ?? null, input.shared ?? false, input.accountId ?? null, ...extraColumns.map(([, value]) => value)],
  );
  const row = result.rows[0];
  return { ...row, short_code: await attachShortCode(db, row, input) };
}

/**
 * Mã mời gõ tay cho lời mời vừa tạo (`connect-invite-codes.ts`): chỉ mục ở DB nền tảng trước, băm ở DB doanh nghiệp sau. Chưa đăng ký nơi cấp, DB chưa chạy 0072/0036,
 * hay (cực hiếm) băm đã có ở doanh nghiệp này thì không có mã ngắn (null), lời mời vẫn dùng bằng link như cũ. Mã rõ chỉ trả cho bên tạo, không lưu.
 */
async function attachShortCode(db: Db, row: InvitationRow, input: { tenantId: string; kind: InviteShortCodeInput['kind']; codeHash: string; expiresAt: Date; shared?: boolean }): Promise<string | null> {
  const issuer = currentInviteShortCodeIssuer();
  if (!issuer || !(await hasColumn(db, 'customer_invitations', 'short_code_hash'))) return null;
  const code = await issuer.issue({ tenantId: input.tenantId, invitationId: row.id, codeHash: input.codeHash, kind: input.kind, shared: input.shared ?? false, expiresAt: new Date(input.expiresAt) });
  if (!code) return null;
  const hash = sha256(code);
  // Kiểm trước để không đụng chỉ mục duy nhất (lỗi duy nhất sẽ làm hỏng cả giao dịch đang tạo lời mời).
  if (((await db.query(`SELECT 1 FROM connect_schema.customer_invitations WHERE short_code_hash = $1`, [hash])).rowCount ?? 0) > 0) return null;
  await db.query(`UPDATE connect_schema.customer_invitations SET short_code_hash = $2 WHERE id = $1`, [row.id, hash]);
  return code;
}

/** Mã ngắn (dạng chuẩn) của một lời mời đã có, dựng lại từ băm mã dài (màn QR công ty, trang mời mở bằng link dài); null khi lời mời không có mã ngắn. */
export async function invitationShortCode(db: Db, invitationId: string, codeHash: string): Promise<string | null> {
  const issuer = currentInviteShortCodeIssuer();
  if (!issuer) return null;
  const result = await db.query<{ short: string | null }>(`SELECT to_jsonb(i)->>'short_code_hash' AS short FROM connect_schema.customer_invitations i WHERE id = $1`, [invitationId]);
  return issuer.recover(codeHash, result.rows[0]?.short ?? null);
}

/** "Không hết hạn": cột `expires_at` bắt buộc có giá trị nên đặt mốc rất xa (như QR công ty, phiên app). */
export const NO_EXPIRY_MS = 100 * 365 * 24 * 3_600_000;
/** Hạn của link mời cá nhân / link vào lại theo "Hạn link mời" của công ty (giờ; 0 hoặc trống = không hết hạn). */
export function inviteLinkExpiresAt(hours: number | null | undefined, now = Date.now()): Date {
  return new Date(now + (hours && hours > 0 ? hours * 3_600_000 : NO_EXPIRY_MS));
}

/**
 * Số điện thoại GẮN SẴN của một lời mời cá nhân (nhân viên nhập khi tạo link; hoặc số của khách nhân viên đã tạo trước mà link gắn vào). Link chung/QR/nhóm: null.
 * Bước "Xác nhận số điện thoại" của khách dùng đúng số này (không cho đổi sang số khác).
 */
export async function invitationPhone(db: Db, invitation: Pick<InvitationRow, 'invitee_phone' | 'account_id' | 'shared'>): Promise<string | null> {
  if (invitation.shared) return null;
  if (invitation.invitee_phone) return invitation.invitee_phone;
  if (!invitation.account_id) return null;
  return (await accountPhone(db, invitation.account_id)) || null;
}

/**
 * Link "Cấp lại link vào" cho khách ĐÃ có tài khoản (mất phiên/mất link cũ): lời mời gắn tài khoản (`account_id`) và dùng đúng MỘT lần (`max_uses = 1`). Các lời mời gắn tài
 * khoản khác (nhân viên tạo khách, gửi lại link) luôn để `max_uses` trống, nên không cần cột mới để phân biệt. Chỉ loại này đưa được cả khách đã xác minh số vào lại tài khoản.
 */
export function isReentryInvitation(row: Pick<InvitationRow, 'account_id' | 'max_uses'>): boolean {
  return Boolean(row.account_id) && row.max_uses === 1;
}

/**
 * Mời dùng được ngay bây giờ (chưa tiêu thụ lượt). `codeHash` là sha256 của mã khách mở: mã dài, hoặc mã gõ tay dạng chuẩn (`ABC-7K2Q`, cột `short_code_hash`
 * của 0072; chỉ tra khi không khớp mã dài và DB đã có cột). Chỗ nhận mã từ khách phải giới hạn tốc độ riêng cho mã ngắn (`connect-invite-codes.ts`).
 */
export async function usableInvitation(db: Db, codeHash: string): Promise<InvitationRow | null> {
  const usable = `revoked_at IS NULL AND expires_at > now() AND (max_uses IS NULL OR used_count < max_uses)`;
  const result = await db.query<InvitationRow>(`SELECT ${INVITATION_COLUMNS} FROM connect_schema.customer_invitations WHERE code_hash = $1 AND ${usable}`, [codeHash]);
  if (result.rows[0]) return result.rows[0];
  if (!(await hasColumn(db, 'customer_invitations', 'short_code_hash'))) return null;
  const short = await db.query<InvitationRow>(`SELECT ${INVITATION_COLUMNS} FROM connect_schema.customer_invitations WHERE short_code_hash = $1 AND ${usable}`, [codeHash]);
  return short.rows[0] ?? null;
}

export async function invitationById(db: Db, id: string): Promise<InvitationRow | null> {
  const result = await db.query<InvitationRow>(
    `SELECT ${INVITATION_COLUMNS}
       FROM connect_schema.customer_invitations WHERE id = $1`,
    [id],
  );
  return result.rows[0] ?? null;
}

/** Tiêu thụ một lượt NGUYÊN TỬ (hai người dùng cùng lượt cuối: chỉ một người thắng). Đã dùng bởi cùng tài khoản thì không tính thêm. */
export async function redeemInvitation(db: Db, invitationId: string, accountId: string, ip?: string | null): Promise<'redeemed' | 'already' | 'unusable'> {
  const already = await db.query(`SELECT 1 FROM connect_schema.invitation_redemptions WHERE invitation_id = $1 AND account_id = $2`, [invitationId, accountId]);
  if (already.rowCount) return 'already';
  const updated = await db.query(
    `UPDATE connect_schema.customer_invitations SET used_count = used_count + 1
      WHERE id = $1 AND revoked_at IS NULL AND expires_at > now() AND (max_uses IS NULL OR used_count < max_uses)`,
    [invitationId],
  );
  if ((updated.rowCount ?? 0) !== 1) return 'unusable';
  await db.query(`INSERT INTO connect_schema.invitation_redemptions (invitation_id, account_id, ip) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [invitationId, accountId, ip ?? null]);
  await copyInvitationCrmLink(db, invitationId, accountId);
  return 'redeemed';
}

/**
 * Lời mời gắn sẵn khách hàng CRM (mẫu màn 1, cột 0071): khách vào bằng lời mời thì chép liên kết + quyền cổng sang tài khoản, CHỈ khi tài khoản chưa gắn
 * (không ghi đè liên kết nhân viên đã chỉnh). DB chưa có cột thì bỏ qua (đọc danh mục, không làm hỏng giao dịch).
 */
export async function copyInvitationCrmLink(db: Db, invitationId: string, accountId: string): Promise<void> {
  if (!(await hasColumn(db, 'customer_invitations', 'crm_customer_id')) || !(await hasColumn(db, 'customer_accounts', 'crm_customer_id'))) return;
  await db.query(
    `UPDATE connect_schema.customer_accounts a
        SET crm_customer_id = i.crm_customer_id, crm_contact_id = i.crm_contact_id,
            portal_permissions = coalesce(i.portal_permissions, a.portal_permissions), updated_at = now()
       FROM connect_schema.customer_invitations i
      WHERE i.id = $1 AND a.id = $2 AND i.crm_customer_id IS NOT NULL AND a.crm_customer_id IS NULL`,
    [invitationId, accountId],
  );
}

/** "KH0123 – Cty Minh Phát" từ khách hàng CRM gắn với lời mời/tài khoản (mẫu màn 1); DB doanh nghiệp chưa bật CRM thì null. Gọi bằng pool (lỗi không làm hỏng giao dịch). */
export async function crmCustomerLabel(db: Db, crmCustomerId: string | null | undefined): Promise<string | null> {
  if (!crmCustomerId) return null;
  try {
    const row = (await db.query<{ code: string | null; name: string | null }>(`SELECT code, name FROM crm_schema.customers WHERE id = $1::uuid`, [crmCustomerId])).rows[0];
    if (!row?.name) return null;
    return row.code ? `${row.code} – ${row.name}` : row.name;
  } catch {
    return null;
  }
}

/** Phần thêm của trang mời (đọc qua `to_jsonb` để DB chưa chạy 0071/0072 vẫn chạy): khách hàng CRM gắn sẵn, băm mã ngắn. */
export async function invitationExtras(db: Db, invitationId: string): Promise<{ crmCustomerId: string | null; shortCodeHash: string | null }> {
  const row = (await db.query<{ crm: string | null; short: string | null }>(
    `SELECT to_jsonb(i)->>'crm_customer_id' AS crm, to_jsonb(i)->>'short_code_hash' AS short FROM connect_schema.customer_invitations i WHERE id = $1`,
    [invitationId],
  )).rows[0];
  return { crmCustomerId: row?.crm ?? null, shortCodeHash: row?.short ?? null };
}

/** `createdBy` khác null: chỉ lời mời do người đó tạo (nhân viên không xem tất cả thì không thấy tên khách trong lời mời của người khác). */
export async function listInvitations(db: Db, createdBy: string | null = null): Promise<StaffInvitation[]> {
  const result = await db.query<InvitationRow>(
    `SELECT ${INVITATION_COLUMNS}
       FROM connect_schema.customer_invitations WHERE ($1::uuid IS NULL OR created_by = $1::uuid) ORDER BY created_at DESC LIMIT 200`,
    [createdBy],
  );
  return result.rows.map(invitationDto);
}

export async function revokeInvitation(db: Db, id: string, createdBy: string | null = null): Promise<boolean> {
  const result = await db.query(`UPDATE connect_schema.customer_invitations SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR created_by = $2::uuid)`, [id, createdBy]);
  return (result.rowCount ?? 0) === 1;
}

/** Loại lời mời trong DTO của doanh nghiệp: `friend` (lời mời kết bạn) chỉ có ở DB vùng Cá nhân (phần W7), không bao giờ tới các DTO này; phòng xa thì coi như `tenant`. */
export const companyInvitationKind = (kind: InvitationRow['kind']): Exclude<InvitationRow['kind'], 'friend'> => (kind === 'friend' ? 'tenant' : kind);

export function invitationDto(row: InvitationRow): StaffInvitation {
  const now = Date.now();
  const state: StaffInvitation['state'] = row.revoked_at ? 'revoked' : new Date(row.expires_at).getTime() <= now ? 'expired' : row.max_uses !== null && row.used_count >= row.max_uses ? 'used_up' : 'active';
  return {
    id: row.id, kind: companyInvitationKind(row.kind), label: row.label, codeHint: row.code_hint, assignedUserId: row.assigned_user_id, groupConversationId: row.group_conversation_id,
    expiresAt: iso(row.expires_at) as string, maxUses: row.max_uses, usedCount: row.used_count, revokedAt: iso(row.revoked_at), createdAt: iso(row.created_at) as string, inviteeName: row.invitee_name, inviteePhone: row.invitee_phone, shared: row.shared, state,
    createdByType: row.created_by_type === 'customer' ? 'customer' : 'staff',
  };
}

/* -------------------------------- Hội thoại -------------------------------- */

export interface ConversationRow {
  readonly id: string;
  readonly kind: ConversationKind;
  readonly title: string | null;
  readonly customer_id: string | null;
  readonly status: ConversationStatus;
  readonly assigned_user_id: string | null;
  readonly last_message_at: Date | null;
  readonly last_message_preview: string | null;
  readonly created_at: Date;
  readonly group_settings: Record<string, unknown>;
  readonly avatar_version: number | null;
  readonly dissolved_at: Date | null;
  /** Hội thoại riêng của một nhân viên với khách (null = hội thoại chính). */
  readonly peer_staff_id: string | null;
}

export const CONVERSATION_COLUMNS_PUBLIC = `id, kind, title, customer_id, status, assigned_user_id, last_message_at, last_message_preview, created_at, group_settings, avatar_version, dissolved_at, peer_staff_id`;

const CONVERSATION_COLUMNS = `c.id, c.kind, c.title, c.customer_id, c.status, c.assigned_user_id, c.last_message_at, c.last_message_preview, c.created_at, c.group_settings, c.avatar_version, c.dissolved_at, c.peer_staff_id`;

export async function conversationById(db: Db, id: string): Promise<ConversationRow | null> {
  const result = await db.query<ConversationRow>(`SELECT ${CONVERSATION_COLUMNS} FROM connect_schema.conversations c WHERE c.id = $1`, [id]);
  return (await openConversationRows(db, result.rows))[0] ?? null;
}

export async function ensureDirectConversation(db: Db, accountId: string, assignedUserId: string | null): Promise<{ id: string; created: boolean }> {
  const found = await db.query<{ id: string }>(`SELECT id FROM connect_schema.conversations WHERE kind = 'direct' AND customer_id = $1 AND peer_staff_id IS NULL`, [accountId]);
  if (found.rows[0]) return { id: found.rows[0].id, created: false };
  const created = await db.query<{ id: string }>(
    `INSERT INTO connect_schema.conversations (kind, customer_id, assigned_user_id, created_by_type) VALUES ('direct', $1, $2, 'system')
     ON CONFLICT (customer_id) WHERE kind = 'direct' AND peer_staff_id IS NULL DO NOTHING RETURNING id`,
    [accountId, assignedUserId],
  );
  const id = created.rows[0]?.id ?? (await db.query<{ id: string }>(`SELECT id FROM connect_schema.conversations WHERE kind = 'direct' AND customer_id = $1 AND peer_staff_id IS NULL`, [accountId])).rows[0].id;
  await addParticipant(db, id, 'customer', accountId, 'owner');
  if (assignedUserId && created.rows[0]) await db.query(`INSERT INTO connect_schema.assignments (conversation_id, from_user_id, to_user_id, by_user_id) VALUES ($1, NULL, $2, NULL)`, [id, assignedUserId]);
  return { id, created: Boolean(created.rows[0]) };
}

/** Hội thoại 1-1 RIÊNG của một nhân viên với khách (không phải hội thoại chính của người phụ trách): chỉ hai bên là thành viên. */
export async function ensurePrivateDirect(db: Db, accountId: string, staffId: string): Promise<{ id: string; created: boolean }> {
  const found = await db.query<{ id: string }>(`SELECT id FROM connect_schema.conversations WHERE kind = 'direct' AND customer_id = $1 AND peer_staff_id = $2`, [accountId, staffId]);
  if (found.rows[0]) return { id: found.rows[0].id, created: false };
  const created = await db.query<{ id: string }>(
    `INSERT INTO connect_schema.conversations (kind, customer_id, peer_staff_id, created_by_type, created_by) VALUES ('direct', $1, $2, 'staff', $2)
     ON CONFLICT (customer_id, peer_staff_id) WHERE kind = 'direct' AND peer_staff_id IS NOT NULL DO NOTHING RETURNING id`,
    [accountId, staffId],
  );
  const id = created.rows[0]?.id ?? (await db.query<{ id: string }>(`SELECT id FROM connect_schema.conversations WHERE kind = 'direct' AND customer_id = $1 AND peer_staff_id = $2`, [accountId, staffId])).rows[0].id;
  await addParticipant(db, id, 'customer', accountId, 'owner');
  await addParticipant(db, id, 'staff', staffId, 'member');
  return { id, created: Boolean(created.rows[0]) };
}

export async function createGroup(db: Db, input: { title: string; createdBy: string }): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO connect_schema.conversations (kind, title, created_by_type, created_by) VALUES ('group', $1, 'staff', $2) RETURNING id`,
    [input.title, input.createdBy],
  );
  return result.rows[0].id;
}

/** Khách vào nhóm bằng LINK chỉ thấy tin từ lúc tham gia: đặt mốc xoá lịch sử (cleared_seq) bằng tin mới nhất hiện có. */
export async function hideHistoryBeforeNow(db: Db, conversationId: string, accountId: string): Promise<void> {
  await db.query(
    `INSERT INTO connect_schema.conversation_prefs (conversation_id, participant_type, participant_id, cleared_seq)
     VALUES ($1, 'customer', $2, coalesce((SELECT max(seq) FROM connect_schema.messages WHERE conversation_id = $1), 0))
     ON CONFLICT (conversation_id, participant_type, participant_id) DO UPDATE SET cleared_seq = GREATEST(connect_schema.conversation_prefs.cleared_seq, EXCLUDED.cleared_seq), updated_at = now()`,
    [conversationId, accountId],
  );
}

export async function addParticipant(db: Db, conversationId: string, type: ParticipantType, participantId: string, role: 'owner' | 'member' = 'member'): Promise<boolean> {
  const result = await db.query(
    `INSERT INTO connect_schema.participants (conversation_id, participant_type, participant_id, role) VALUES ($1, $2, $3, $4)
     ON CONFLICT (conversation_id, participant_type, participant_id) DO UPDATE SET left_at = NULL, joined_at = CASE WHEN connect_schema.participants.left_at IS NULL THEN connect_schema.participants.joined_at ELSE now() END
     RETURNING (xmax = 0) AS inserted, left_at`,
    [conversationId, type, participantId, role],
  );
  return Boolean(result.rows[0]);
}

export async function removeParticipant(db: Db, conversationId: string, type: ParticipantType, participantId: string): Promise<boolean> {
  const result = await db.query(
    `UPDATE connect_schema.participants SET left_at = now() WHERE conversation_id = $1 AND participant_type = $2 AND participant_id = $3 AND left_at IS NULL`,
    [conversationId, type, participantId],
  );
  return (result.rowCount ?? 0) === 1;
}

export async function isParticipant(db: Db, conversationId: string, type: ParticipantType, participantId: string): Promise<boolean> {
  const result = await db.query(
    `SELECT 1 FROM connect_schema.participants WHERE conversation_id = $1 AND participant_type = $2 AND participant_id = $3 AND left_at IS NULL`,
    [conversationId, type, participantId],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function activeParticipants(db: Db, conversationId: string): Promise<Array<{ participant_type: ParticipantType; participant_id: string; role: 'owner' | 'member'; display_name: string | null }>> {
  const result = await db.query(
    `SELECT p.participant_type, p.participant_id, p.role, a.display_name
       FROM connect_schema.participants p LEFT JOIN connect_schema.customer_accounts a ON p.participant_type = 'customer' AND a.id = p.participant_id
      WHERE p.conversation_id = $1 AND p.left_at IS NULL ORDER BY p.joined_at`,
    [conversationId],
  );
  return result.rows as never;
}

/** Hội thoại khách thấy: chỉ cái mình đang là thành viên. */
export async function customerConversations(db: Db, accountId: string): Promise<Array<ConversationRow & { unread: number }>> {
  const result = await db.query<ConversationRow & { unread: number }>(
    `SELECT ${CONVERSATION_COLUMNS},
            (SELECT count(*)::int FROM connect_schema.messages m
              WHERE m.conversation_id = c.id AND m.deleted_at IS NULL AND NOT (m.sender_type = 'customer' AND m.sender_id = $1)
                AND m.seq > coalesce((SELECT r.last_read_seq FROM connect_schema.reads r WHERE r.conversation_id = c.id AND r.participant_type = 'customer' AND r.participant_id = $1), 0)) AS unread
       FROM connect_schema.conversations c JOIN connect_schema.participants p ON p.conversation_id = c.id
      WHERE p.participant_type = 'customer' AND p.participant_id = $1 AND p.left_at IS NULL
      ORDER BY coalesce(c.last_message_at, c.created_at) DESC LIMIT 100`,
    [accountId],
  );
  return openConversationRows(db, result.rows);
}

export async function setConversationStatus(db: Db, id: string, status: ConversationStatus): Promise<void> {
  await db.query(`UPDATE connect_schema.conversations SET status = $2, updated_at = now() WHERE id = $1`, [id, status]);
}

export async function setConversationTitle(db: Db, id: string, title: string): Promise<void> {
  await db.query(`UPDATE connect_schema.conversations SET title = $2, updated_at = now() WHERE id = $1`, [id, title]);
}

export async function assignConversation(db: Db, id: string, toUserId: string | null, byUserId: string): Promise<{ previous: string | null }> {
  const current = await db.query<{ assigned_user_id: string | null }>(`SELECT assigned_user_id FROM connect_schema.conversations WHERE id = $1 FOR UPDATE`, [id]);
  const previous = current.rows[0]?.assigned_user_id ?? null;
  await db.query(`UPDATE connect_schema.conversations SET assigned_user_id = $2, updated_at = now() WHERE id = $1`, [id, toUserId]);
  await db.query(`INSERT INTO connect_schema.assignments (conversation_id, from_user_id, to_user_id, by_user_id) VALUES ($1, $2, $3, $4)`, [id, previous, toUserId, byUserId]);
  return { previous };
}

/* ---------------------------------- Tin nhắn ---------------------------------- */

export interface MessageRow {
  readonly id: string;
  readonly seq: string;
  readonly conversation_id: string;
  readonly sender_type: 'staff' | 'customer' | 'system';
  readonly sender_id: string | null;
  readonly sender_name: string;
  readonly body: string;
  readonly created_at: Date;
  readonly deleted_at: Date | null;
  /** `erp_card`: thẻ nghiệp vụ ERP (0071); nội dung đọc riêng ở `connect-crm-store.cardsOfMessages`. */
  readonly kind: 'text' | 'system' | 'call' | 'erp_card';
  readonly reply_to_id: string | null;
  readonly mentions: string[];
  readonly system_event: Record<string, unknown> | null;
  readonly edited_at: Date | null;
  readonly updated_at: Date;
  readonly sticker_id: string | null;
  readonly location_meta: { lat: number; lng: number; accuracy: number | null; label: string | null } | null;
  /** Thẻ cuộc gọi (`kind = 'call'`, migration core 0067): `ConnectCallCardMeta`. */
  readonly call_meta: Record<string, unknown> | null;
}

export const MESSAGE_COLUMNS = `id, seq::text, conversation_id, sender_type, sender_id, sender_name, body, created_at, deleted_at, kind, reply_to_id, mentions, system_event, edited_at, updated_at, sticker_id, location_meta, call_meta`;

export const MESSAGE_COLUMNS_PREFIXED = (alias: string): string => MESSAGE_COLUMNS.split(', ').map((c) => (c === 'seq::text' ? `${alias}.seq::text AS seq` : `${alias}.${c}`)).join(', ');

export async function insertMessage(
  db: Db,
  input: {
    conversationId: string; senderType: 'staff' | 'customer' | 'system'; senderId: string | null; senderName: string; body: string; clientMsgId: string | null;
    kind?: 'text' | 'system'; replyToId?: string | null; mentions?: readonly string[]; systemEvent?: Record<string, unknown> | null;
    stickerId?: string | null; location?: { lat: number; lng: number; accuracy: number | null; label: string | null } | null;
    /** Ảnh/tệp cụ thể của tin `replyToId` được trả lời (migration core 0069); chỉ truyền khi DB đã có cột. */
    replyToAttachmentId?: string | null;
    /** Hạn tự xoá (khách bật "Tự xoá tin nhắn sau…", migration core 0073); chỉ truyền khi DB đã có cột. */
    expiresAt?: Date | null;
  },
): Promise<{ row: MessageRow; duplicate: boolean }> {
  const replyFile = input.replyToAttachmentId ?? null;
  const expiresAt = input.expiresAt ?? null;
  const cipher = await messageCipher(db);
  const sealed = sealMessageBody(cipher, input.body, input.kind ?? 'text');
  const tokens = sealed.tokens;
  const extraColumns = [...(replyFile ? ['reply_to_attachment_id'] : []), ...(expiresAt ? ['expires_at'] : []), ...(tokens ? ['search_tokens'] : [])];
  const extraValues = [...(replyFile ? [replyFile] : []), ...(expiresAt ? [expiresAt] : []), ...(tokens ? [tokens] : [])];
  const extraCasts = [...(replyFile ? ['::uuid'] : []), ...(expiresAt ? ['::timestamptz'] : []), ...(tokens ? ['::bigint[]'] : [])];
  const inserted = await db.query<MessageRow>(
    `INSERT INTO connect_schema.messages (conversation_id, sender_type, sender_id, sender_name, body, client_msg_id, kind, reply_to_id, mentions, system_event, sticker_id, location_meta${extraColumns.map((c) => `, ${c}`).join('')})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid[], $10::jsonb, $11, $12::jsonb${extraCasts.map((cast, i) => `, $${13 + i}${cast}`).join('')}) ON CONFLICT DO NOTHING
     RETURNING ${MESSAGE_COLUMNS}`,
    [
      input.conversationId, input.senderType, input.senderId, input.senderName, sealed.body, input.clientMsgId, input.kind ?? 'text', input.replyToId ?? null, input.mentions ?? [], input.systemEvent ? JSON.stringify(input.systemEvent) : null, input.stickerId ?? null, input.location ? JSON.stringify(sealLocationMeta(cipher, MESSAGE_FIELDS.connectLocationMeta, input.location)) : null,
      ...extraValues,
    ],
  );
  if (inserted.rows[0]) return { row: (await openMessageRow(db, inserted.rows[0])) as MessageRow, duplicate: false };
  const existing = await db.query<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS} FROM connect_schema.messages
      WHERE conversation_id = $1 AND sender_type = $2 AND sender_id IS NOT DISTINCT FROM $3 AND client_msg_id = $4`,
    [input.conversationId, input.senderType, input.senderId, input.clientMsgId],
  );
  return { row: (await openMessageRow(db, existing.rows[0])) as MessageRow, duplicate: true };
}

export async function touchConversationLast(db: Db, id: string, preview: string, at: Date): Promise<void> {
  const set = previewSet(await messageCipher(db), preview, 3);
  await db.query(
    `UPDATE connect_schema.conversations SET last_message_at = $2, ${set.sql}, updated_at = now(),
            status = CASE WHEN status = 'resolved' THEN 'open' ELSE status END WHERE id = $1`,
    [id, at, ...set.values],
  );
}

/** `hiddenFor`: bỏ tin người này đã "Xoá với tôi" (chỉ truyền khi DB đã có bảng `message_hides`, migration core 0074). */
export async function messagesPage(
  db: Db,
  conversationId: string,
  options: {
    beforeSeq?: number; limit: number; afterSeq?: number;
    /** "Lưu lịch sử chat" của khách: bỏ tin tạo trước mốc này. */
    sinceAt?: Date | null;
    /** Bỏ tin đã quá hạn tự xoá (chỉ truyền khi DB đã có cột `expires_at`, migration core 0073). */
    liveOnly?: boolean;
    hiddenFor?: { type: string; id: string };
  },
): Promise<MessageRow[]> {
  const hidden = options.hiddenFor
    ? ` AND NOT EXISTS (SELECT 1 FROM connect_schema.message_hides mh WHERE mh.message_id = pm.id AND mh.participant_type = $6 AND mh.participant_id = $7)`
    : '';
  const result = await db.query<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS} FROM connect_schema.messages pm
      WHERE conversation_id = $1 AND ($2::bigint IS NULL OR seq < $2) AND seq > $4 AND ($5::timestamptz IS NULL OR created_at >= $5)${options.liveOnly ? ' AND (expires_at IS NULL OR expires_at > now())' : ''}${hidden}
      ORDER BY seq DESC LIMIT $3`,
    [conversationId, options.beforeSeq ?? null, options.limit, options.afterSeq ?? 0, options.sinceAt ?? null, ...(options.hiddenFor ? [options.hiddenFor.type, options.hiddenFor.id] : [])],
  );
  return (await openMessageRows(db, result.rows)).reverse();
}

/** DB đã có cột `messages.reply_to_attachment_id` (migration core 0069) chưa: kiểm bằng catalog nên không làm hỏng giao dịch đang chạy. */
export async function hasReplyAttachmentColumn(db: Db): Promise<boolean> {
  return schemaReady(
    db,
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'connect_schema' AND table_name = 'messages' AND column_name = 'reply_to_attachment_id') AS ready`,
  );
}

/**
 * Ảnh/tệp mà các tin trả lời trích (`reply_to_attachment_id`), theo id tin; chỉ tin có giá trị. Đọc qua `to_jsonb` để DB chưa chạy
 * migration 0069 vẫn chạy (ra rỗng: trích dẫn lấy ảnh đầu).
 */
export async function replyAttachmentIds(db: Db, messageIds: readonly string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (messageIds.length === 0) return map;
  const result = await db.query<{ id: string; reply_attachment_id: string | null }>(
    `SELECT m.id, to_jsonb(m)->>'reply_to_attachment_id' AS reply_attachment_id FROM connect_schema.messages m WHERE m.id = ANY($1::uuid[])`,
    [messageIds],
  );
  for (const row of result.rows) if (row.reply_attachment_id) map.set(row.id, row.reply_attachment_id);
  return map;
}

export async function messageById(db: Db, conversationId: string, id: string): Promise<MessageRow | null> {
  const result = await db.query<MessageRow>(
    `SELECT ${MESSAGE_COLUMNS} FROM connect_schema.messages WHERE conversation_id = $1 AND id = $2`,
    [conversationId, id],
  );
  return openMessageRow(db, result.rows[0]);
}

export async function markRead(db: Db, conversationId: string, type: ParticipantType, participantId: string): Promise<number> {
  const result = await db.query<{ last_read_seq: string }>(
    `INSERT INTO connect_schema.reads (conversation_id, participant_type, participant_id, last_read_seq)
     VALUES ($1, $2, $3, coalesce((SELECT max(seq) FROM connect_schema.messages WHERE conversation_id = $1), 0))
     ON CONFLICT (conversation_id, participant_type, participant_id) DO UPDATE
       SET last_read_seq = GREATEST(connect_schema.reads.last_read_seq, EXCLUDED.last_read_seq), updated_at = now()
     RETURNING last_read_seq::text`,
    [conversationId, type, participantId],
  );
  return Number(result.rows[0].last_read_seq);
}

/* ----------------------------------- Tệp ----------------------------------- */

export interface AttachmentRow {
  readonly id: string;
  readonly conversation_id: string;
  readonly message_id: string | null;
  readonly uploaded_by_type: 'staff' | 'customer';
  readonly uploaded_by: string;
  readonly file_name: string;
  readonly content_type: string;
  readonly size_bytes: string;
  readonly storage_key: string;
  readonly is_image: boolean;
  readonly completed: boolean;
}

export const attachmentDto = (row: Pick<AttachmentRow, 'id' | 'file_name' | 'content_type' | 'size_bytes' | 'is_image'>): CustomerAttachment => ({
  id: row.id, fileName: row.file_name, contentType: row.content_type, sizeBytes: Number(row.size_bytes), isImage: row.is_image,
});

export async function insertAttachment(
  db: Db,
  input: { id: string; conversationId: string; uploadedByType: 'staff' | 'customer'; uploadedBy: string; fileName: string; contentType: string; sizeBytes: number; storageKey: string; isImage: boolean },
): Promise<void> {
  await db.query(
    `INSERT INTO connect_schema.attachments (id, conversation_id, uploaded_by_type, uploaded_by, file_name, content_type, size_bytes, storage_key, is_image)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [input.id, input.conversationId, input.uploadedByType, input.uploadedBy, (await messageCipher(db)).seal(CONNECT_FIELDS.fileName, input.fileName), input.contentType, input.sizeBytes, input.storageKey, input.isImage],
  );
}

export async function attachmentById(db: Db, id: string): Promise<AttachmentRow | null> {
  const result = await db.query<AttachmentRow>(`SELECT id, conversation_id, message_id, uploaded_by_type, uploaded_by, file_name, content_type, size_bytes::text, storage_key, is_image, completed FROM connect_schema.attachments WHERE id = $1`, [id]);
  return (await openAttachmentRows(db, result.rows))[0] ?? null;
}

export async function deleteAttachment(db: Db, id: string): Promise<void> {
  await db.query(`DELETE FROM connect_schema.attachments WHERE id = $1 AND message_id IS NULL`, [id]);
}

/** Tệp chưa hoàn tất / chưa gắn tin quá hạn của MỌI người (job dọn định kỳ): trả khoá object để xoá khỏi kho. */
export async function takeAllStaleAttachments(db: Db, olderThanHours = 24): Promise<string[]> {
  const result = await db.query<{ storage_key: string }>(`DELETE FROM connect_schema.attachments WHERE message_id IS NULL AND created_at < now() - ($1 || ' hours')::interval RETURNING storage_key`, [String(olderThanHours)]);
  return result.rows.map((row) => row.storage_key);
}

export async function completeAttachment(db: Db, id: string): Promise<void> {
  await db.query(`UPDATE connect_schema.attachments SET completed = true WHERE id = $1`, [id]);
}

/** Gắn tệp đã tải xong vào tin; chỉ tệp của đúng hội thoại, của chính người gửi, chưa gắn tin khác. Trả số tệp gắn được. */
export async function attachToMessage(db: Db, messageId: string, conversationId: string, uploadedByType: 'staff' | 'customer', uploadedBy: string, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const result = await db.query(
    `UPDATE connect_schema.attachments SET message_id = $1
      WHERE id = ANY($2::uuid[]) AND conversation_id = $3 AND uploaded_by_type = $4 AND uploaded_by = $5 AND completed AND message_id IS NULL`,
    [messageId, ids, conversationId, uploadedByType, uploadedBy],
  );
  return result.rowCount ?? 0;
}

export async function attachmentsOfMessages(db: Db, messageIds: readonly string[]): Promise<Map<string, CustomerAttachment[]>> {
  const map = new Map<string, CustomerAttachment[]>();
  if (messageIds.length === 0) return map;
  const result = await db.query<AttachmentRow>(
    `SELECT id, conversation_id, message_id, uploaded_by_type, uploaded_by, file_name, content_type, size_bytes::text, storage_key, is_image, completed
       FROM connect_schema.attachments WHERE message_id = ANY($1::uuid[]) AND completed ORDER BY created_at`,
    [messageIds],
  );
  for (const row of await openAttachmentRows(db, result.rows)) {
    const list = map.get(row.message_id as string) ?? [];
    list.push(attachmentDto(row));
    map.set(row.message_id as string, list);
  }
  return map;
}

/** Tệp chưa gắn tin quá 24 giờ (người dùng bỏ dở): trả để dọn khỏi kho. */
export async function takeStaleAttachments(db: Db, uploadedByType: 'staff' | 'customer', uploadedBy: string): Promise<string[]> {
  const result = await db.query<{ storage_key: string }>(
    `DELETE FROM connect_schema.attachments WHERE uploaded_by_type = $1 AND uploaded_by = $2 AND message_id IS NULL AND created_at < now() - interval '24 hours' RETURNING storage_key`,
    [uploadedByType, uploadedBy],
  );
  return result.rows.map((row) => row.storage_key);
}

/* ------------------------------ Quản lý (nhân viên) ------------------------------ */

export async function listLabels(db: Db): Promise<ConnectLabel[]> {
  const result = await db.query<ConnectLabel>(`SELECT id, name, color FROM connect_schema.labels ORDER BY lower(name)`);
  return result.rows;
}

export async function insertLabel(db: Db, name: string, color: string, createdBy: string): Promise<ConnectLabel> {
  const result = await db.query<ConnectLabel>(
    `INSERT INTO connect_schema.labels (name, color, created_by) VALUES ($1, $2, $3) ON CONFLICT (lower(name)) DO UPDATE SET color = EXCLUDED.color RETURNING id, name, color`,
    [name, color, createdBy],
  );
  return result.rows[0];
}

export async function deleteLabel(db: Db, id: string): Promise<void> {
  await db.query(`DELETE FROM connect_schema.labels WHERE id = $1`, [id]);
}

export async function setConversationLabels(db: Db, conversationId: string, labelIds: readonly string[]): Promise<void> {
  await db.query(`DELETE FROM connect_schema.conversation_labels WHERE conversation_id = $1`, [conversationId]);
  if (labelIds.length > 0) {
    await db.query(
      `INSERT INTO connect_schema.conversation_labels (conversation_id, label_id) SELECT $1, id FROM connect_schema.labels WHERE id = ANY($2::uuid[]) ON CONFLICT DO NOTHING`,
      [conversationId, labelIds],
    );
  }
}

export async function labelsOf(db: Db, conversationIds: readonly string[]): Promise<Map<string, ConnectLabel[]>> {
  const map = new Map<string, ConnectLabel[]>();
  if (conversationIds.length === 0) return map;
  const result = await db.query<{ conversation_id: string; id: string; name: string; color: string }>(
    `SELECT cl.conversation_id, l.id, l.name, l.color FROM connect_schema.conversation_labels cl JOIN connect_schema.labels l ON l.id = cl.label_id
      WHERE cl.conversation_id = ANY($1::uuid[]) ORDER BY lower(l.name)`,
    [conversationIds],
  );
  for (const row of result.rows) {
    const list = map.get(row.conversation_id) ?? [];
    list.push({ id: row.id, name: row.name, color: row.color });
    map.set(row.conversation_id, list);
  }
  return map;
}

export async function addNote(db: Db, input: { conversationId: string; authorUserId: string; authorName: string; body: string }): Promise<InternalNote> {
  const result = await db.query<{ id: string; author_user_id: string; author_name: string; body: string; created_at: Date }>(
    `INSERT INTO connect_schema.internal_notes (conversation_id, author_user_id, author_name, body) VALUES ($1, $2, $3, $4)
     RETURNING id, author_user_id, author_name, body, created_at`,
    [input.conversationId, input.authorUserId, input.authorName, (await messageCipher(db)).seal(CONNECT_FIELDS.internalNote, input.body)],
  );
  const row = result.rows[0];
  return { id: row.id, authorUserId: row.author_user_id, authorName: row.author_name, body: input.body, createdAt: iso(row.created_at) as string };
}

export async function listNotes(db: Db, conversationId: string): Promise<InternalNote[]> {
  const result = await db.query<{ id: string; author_user_id: string; author_name: string; body: string; created_at: Date }>(
    `SELECT id, author_user_id, author_name, body, created_at FROM connect_schema.internal_notes WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 200`,
    [conversationId],
  );
  const cipher = await messageCipher(db);
  return result.rows.map((row) => ({ id: row.id, authorUserId: row.author_user_id, authorName: row.author_name, body: cipher.open(CONNECT_FIELDS.internalNote, row.body), createdAt: iso(row.created_at) as string }));
}

export async function listAssignments(db: Db, conversationId: string): Promise<Array<{ id: string; from_user_id: string | null; to_user_id: string | null; by_user_id: string | null; created_at: Date }>> {
  const result = await db.query(`SELECT id, from_user_id, to_user_id, by_user_id, created_at FROM connect_schema.assignments WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 100`, [conversationId]);
  return result.rows as never;
}

export async function audit(db: Db, input: { actorType: 'staff' | 'customer' | 'system'; actorId: string | null; action: string; targetType?: string; targetId?: string | null; detail?: Record<string, unknown>; ip?: string | null }): Promise<void> {
  await db.query(
    `INSERT INTO connect_schema.audit_logs (actor_type, actor_id, action, target_type, target_id, detail, ip) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [input.actorType, input.actorId, input.action, input.targetType ?? null, input.targetId ?? null, JSON.stringify(input.detail ?? {}), input.ip ?? null],
  );
}

/** Mô tả thiết bị ngắn từ User-Agent (chỉ để nhân viên nhận biết "đã dùng trên máy nào"). */
export function deviceLabel(userAgent: string, platform = 'web'): string {
  const ua = userAgent.toLowerCase();
  const os = /android/.test(ua) ? 'Android' : /iphone|ipad|ios/.test(ua) ? 'iPhone/iPad' : /windows/.test(ua) ? 'Windows' : /mac os|macintosh/.test(ua) ? 'Mac' : /linux/.test(ua) ? 'Linux' : platform === 'android' ? 'Android' : platform === 'ios' ? 'iPhone/iPad' : 'Thiết bị';
  const browser = /edg\//.test(ua) ? 'Edge' : /firefox/.test(ua) ? 'Firefox' : /chrome|crios/.test(ua) ? 'Chrome' : /safari/.test(ua) ? 'Safari' : platform === 'web' ? 'trình duyệt' : 'ứng dụng';
  return `${os} · ${browser}`;
}

/** Trạng thái link cá nhân còn hiệu lực của các khách (mới nhất mỗi khách). */
export async function linkStates(db: Db, accountIds: readonly string[]): Promise<Map<string, StaffCustomer['link']>> {
  const map = new Map<string, StaffCustomer['link']>();
  if (accountIds.length === 0) return map;
  const result = await db.query<{ account_id: string; first_session_id: string | null; user_agent: string | null; platform: string | null }>(
    `SELECT DISTINCT ON (i.account_id) i.account_id, i.first_session_id, s.user_agent, s.platform
       FROM connect_schema.customer_invitations i LEFT JOIN connect_schema.customer_sessions s ON s.id = i.first_session_id
      WHERE i.account_id = ANY($1::uuid[]) AND i.revoked_at IS NULL AND i.expires_at > now() ORDER BY i.account_id, i.created_at DESC`,
    [[...accountIds]],
  );
  for (const row of result.rows) map.set(row.account_id, row.first_session_id ? { state: 'used', device: deviceLabel(row.user_agent ?? '', row.platform ?? 'web') } : { state: 'unused', device: null });
  return map;
}

export function staffCustomerDto(row: { id: string; display_name: string; status: 'active' | 'blocked' | 'deleted' | 'left'; created_at: Date; last_seen_at: Date | null; phone: string | null; phone_verified: boolean | null; verification?: 'guest' | 'verified' | null; joined_at?: Date | null; reach?: { app: boolean; browser: boolean; zalo: boolean }; share_level?: ShareLevel | null; owner_user_id?: string | null; owner_name?: string | null; can_share?: boolean; link?: StaffCustomer['link']; has_password?: boolean }): StaffCustomer {
  return {
    id: row.id, displayName: row.display_name, phone: row.phone ?? '', status: row.status, phoneVerified: Boolean(row.phone_verified), verification: row.verification === 'guest' ? 'guest' : 'verified',
    pending: row.joined_at === null,
    shareLevel: row.share_level ?? 'private', ownerUserId: row.owner_user_id ?? null, ownerName: row.owner_name ?? null, canShare: row.can_share ?? false, link: row.link ?? { state: 'none', device: null },
    reach: { app: row.reach?.app ?? false, browser: row.reach?.browser ?? false, zalo: row.reach?.zalo ?? false, joined: row.joined_at !== null, lastSeenAt: iso(row.last_seen_at) },
    createdAt: iso(row.created_at) as string, lastSeenAt: iso(row.last_seen_at),
    ...(row.has_password === undefined ? {} : { hasPassword: row.has_password }),
  };
}

/** Khả năng liên lạc theo từng khách: có thiết bị nhận thông báo (ứng dụng / trình duyệt) và đã xác minh số (Zalo), trừ kênh khách đã tắt. */
export async function reachOf(db: Db, accountIds: readonly string[]): Promise<Map<string, { app: boolean; browser: boolean; zalo: boolean }>> {
  const map = new Map<string, { app: boolean; browser: boolean; zalo: boolean }>();
  const ids = [...new Set(accountIds)];
  if (ids.length === 0) return map;
  const result = await db.query<{ id: string; notify_prefs: Record<string, unknown> | null; has_web: boolean; has_app: boolean; has_zalo: boolean }>(
    `SELECT a.id, a.notify_prefs,
            EXISTS (SELECT 1 FROM connect_schema.customer_devices d WHERE d.account_id = a.id AND d.disabled_at IS NULL AND d.kind = 'webpush') AS has_web,
            EXISTS (SELECT 1 FROM connect_schema.customer_devices d WHERE d.account_id = a.id AND d.disabled_at IS NULL AND d.kind = 'fcm') AS has_app,
            EXISTS (SELECT 1 FROM connect_schema.customer_identities i WHERE i.account_id = a.id AND i.provider = 'phone' AND i.verified_at IS NOT NULL) AS has_zalo
       FROM connect_schema.customer_accounts a WHERE a.id = ANY($1::uuid[])`,
    [ids],
  );
  for (const row of result.rows) {
    const prefs = row.notify_prefs ?? {};
    map.set(row.id, { app: row.has_app && prefs.app !== false, browser: row.has_web && prefs.browser !== false, zalo: row.has_zalo && prefs.zalo !== false });
  }
  return map;
}

export function parseNotifyPrefs(value: unknown): { browser: boolean; app: boolean; zalo: boolean; preview: boolean } {
  const raw = (value ?? {}) as Record<string, unknown>;
  return { browser: raw.browser !== false, app: raw.app !== false, zalo: raw.zalo !== false, preview: raw.preview !== false };
}

export async function setNotifyPrefs(db: Db, accountId: string, prefs: { browser: boolean; app: boolean; zalo: boolean; preview: boolean }): Promise<void> {
  await db.query(`UPDATE connect_schema.customer_accounts SET notify_prefs = $2::jsonb, updated_at = now() WHERE id = $1`, [accountId, JSON.stringify(prefs)]);
}

export async function notifyPrefsOf(db: Db, accountId: string): Promise<{ browser: boolean; app: boolean; zalo: boolean; preview: boolean }> {
  const result = await db.query<{ notify_prefs: unknown }>(`SELECT notify_prefs FROM connect_schema.customer_accounts WHERE id = $1`, [accountId]);
  return parseNotifyPrefs(result.rows[0]?.notify_prefs);
}

/** Thu hồi mọi link còn hiệu lực gắn với tài khoản (khi cấp link mới). */
export async function revokeAccountInvitations(db: Db, accountId: string): Promise<void> {
  await db.query(`UPDATE connect_schema.customer_invitations SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL`, [accountId]);
}

/** Lần đầu khách mở link: bỏ trạng thái "chờ tham gia". Trả true nếu đây đúng là lần đầu. */
export async function markJoined(db: Db, accountId: string): Promise<boolean> {
  const result = await db.query(`UPDATE connect_schema.customer_accounts SET joined_at = now(), last_seen_at = now(), updated_at = now() WHERE id = $1 AND joined_at IS NULL`, [accountId]);
  return (result.rowCount ?? 0) === 1;
}

export async function accountById(db: Db, id: string): Promise<(AccountRow & { verification: 'guest' | 'verified'; joined_at: Date | null }) | null> {
  const result = await db.query<AccountRow & { verification: 'guest' | 'verified'; joined_at: Date | null }>(
    `SELECT id, tenant_id, display_name, status, created_at, last_seen_at, verification, joined_at FROM connect_schema.customer_accounts WHERE id = $1`,
    [id],
  );
  return result.rows[0] ?? null;
}

export const CUSTOMER_JOIN = `
  LEFT JOIN connect_schema.customer_accounts ca ON ca.id = c.customer_id
  LEFT JOIN connect_schema.customer_identities ip ON ip.account_id = ca.id AND ip.provider = 'phone'`;

export { iso };

/* ---------------- Nhân viên (đọc tên từ core_schema.users, chỉ đọc) ---------------- */

export async function staffNames(db: Db, ids: readonly string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return map;
  const result = await db.query<{ id: string; full_name: string | null; email: string | null }>(
    `SELECT id, full_name, email FROM core_schema.users WHERE id = ANY($1::uuid[])`,
    [unique],
  );
  for (const row of result.rows) map.set(row.id, row.full_name?.trim() || row.email || 'Nhân viên');
  return map;
}

/**
 * Tên gợi nhớ RIÊNG của một nhân viên cho các khách (như Zalo: chỉ người đặt thấy, thấy ở mọi chỗ — danh sách, thành viên nhóm, người gửi, chờ duyệt). Lưu ở
 * `conversation_prefs.alias` của nhân viên đó trên hội thoại 1-1 của khách (kênh chính, hoặc 1-1 riêng với chính nhân viên đó). DB chưa có cột (core 0070): rỗng.
 */
export async function staffCustomerAliases(db: Db, staffId: string, customerIds: readonly string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unique = [...new Set(customerIds.filter(Boolean))];
  if (!staffId || unique.length === 0) return map;
  try {
    const result = await db.query<{ customer_id: string; alias: string }>(
      `SELECT DISTINCT ON (c.customer_id) c.customer_id, p.alias
         FROM connect_schema.conversations c
         JOIN connect_schema.conversation_prefs p ON p.conversation_id = c.id AND p.participant_type = 'staff' AND p.participant_id = $1
        WHERE c.kind = 'direct' AND c.customer_id = ANY($2::uuid[]) AND (c.peer_staff_id IS NULL OR c.peer_staff_id = $1)
          AND p.alias IS NOT NULL AND btrim(p.alias) <> ''
        ORDER BY c.customer_id, (c.peer_staff_id IS NULL), p.updated_at DESC`,
      [staffId, unique],
    );
    for (const row of result.rows) map.set(row.customer_id, row.alias.trim());
  } catch (error) {
    if (!isMissingColumn(error)) throw error;
  }
  return map;
}

/** Đổi tên khách trong danh sách người theo tên gợi nhớ riêng của nhân viên đang xem (khách xem thì giữ nguyên). */
export async function applyStaffAliases<T extends { readonly id: string; readonly type: 'staff' | 'customer'; readonly displayName: string }>(
  db: Db,
  viewer: { readonly type: string; readonly id: string },
  people: readonly T[],
): Promise<T[]> {
  if (viewer.type !== 'staff') return [...people];
  const aliases = await staffCustomerAliases(db, viewer.id, people.filter((p) => p.type === 'customer').map((p) => p.id));
  if (aliases.size === 0) return [...people];
  return people.map((p) => (p.type === 'customer' && aliases.has(p.id) ? { ...p, displayName: aliases.get(p.id) as string } : p));
}

export async function activeStaffIds(db: Db, ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Set();
  const result = await db.query<{ id: string }>(`SELECT id FROM core_schema.users WHERE id = ANY($1::uuid[]) AND status = 'active' AND is_active = true`, [unique]);
  return new Set(result.rows.map((row) => row.id));
}
