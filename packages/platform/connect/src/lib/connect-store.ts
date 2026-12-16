import { createHash, randomBytes } from 'node:crypto';
import type {
  ConnectLabel,
  ConversationKind,
  ConversationStatus,
  CustomerAttachment,
  InternalNote,
  ParticipantType,
  StaffCustomer,
  StaffInvitation,
} from '@enterprise-platform/contracts-connect';
import type { Pool, PoolClient } from 'pg';

/** Truy vấn trên DB TENANT (connect_schema). Mọi hàm nhận pool hoặc client trong giao dịch; không có chỗ nào nhận tenant_id từ client. */
export type Db = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');

const iso = (value: Date | string | null | undefined): string | null => (value ? new Date(value).toISOString() : null);

/* ------------------------------- Tài khoản ------------------------------- */

export interface AccountRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly display_name: string;
  readonly status: 'active' | 'blocked' | 'deleted';
  readonly created_at: Date;
  readonly last_seen_at: Date | null;
}

export async function findAccountByIdentity(db: Db, provider: 'phone' | 'email', subject: string): Promise<(AccountRow & { identity_verified: boolean }) | null> {
  const result = await db.query<AccountRow & { identity_verified: boolean }>(
    `SELECT a.id, a.tenant_id, a.display_name, a.status, a.created_at, a.last_seen_at, (i.verified_at IS NOT NULL) AS identity_verified
       FROM connect_schema.customer_identities i JOIN connect_schema.customer_accounts a ON a.id = i.account_id
      WHERE i.provider = $1 AND i.subject = $2 AND a.status <> 'deleted'`,
    [provider, subject],
  );
  return result.rows[0] ?? null;
}

export async function accountVerifiedEmail(db: Db, accountId: string): Promise<string | null> {
  const result = await db.query<{ subject: string }>(
    `SELECT subject FROM connect_schema.customer_identities WHERE account_id = $1 AND provider = 'email' AND verified_at IS NOT NULL LIMIT 1`,
    [accountId],
  );
  return result.rows[0]?.subject ?? null;
}

export async function insertAccount(db: Db, input: { tenantId: string; displayName: string; invitationId: string | null }): Promise<AccountRow> {
  const result = await db.query<AccountRow>(
    `INSERT INTO connect_schema.customer_accounts (tenant_id, display_name, created_via_invitation_id) VALUES ($1, $2, $3)
     RETURNING id, tenant_id, display_name, status, created_at, last_seen_at`,
    [input.tenantId, input.displayName, input.invitationId],
  );
  return result.rows[0];
}

export async function upsertIdentity(db: Db, input: { accountId: string; tenantId: string; provider: 'phone' | 'email'; subject: string; verified: boolean }): Promise<void> {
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
  const result = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM connect_schema.customer_accounts WHERE status <> 'deleted'`);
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

export interface SessionRow {
  readonly id: string;
  readonly account_id: string;
  readonly tenant_id: string;
  readonly expires_at: Date;
  readonly revoked_at: Date | null;
  readonly display_name: string;
  readonly account_status: string;
}

export async function insertSession(
  db: Db,
  input: { accountId: string; tenantId: string; refreshHash: string; userAgent: string; ipHash: string | null; platform: string; ttlDays: number },
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO connect_schema.customer_sessions (account_id, tenant_id, refresh_hash, user_agent, ip_hash, platform, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + ($7 || ' days')::interval) RETURNING id`,
    [input.accountId, input.tenantId, input.refreshHash, input.userAgent.slice(0, 300), input.ipHash, input.platform, String(input.ttlDays)],
  );
  return result.rows[0].id;
}

/** Phiên còn sống của đúng tài khoản (dùng cho mọi request của khách). */
export async function liveSession(db: Db, sessionId: string, accountId: string): Promise<SessionRow | null> {
  const result = await db.query<SessionRow>(
    `SELECT s.id, s.account_id, s.tenant_id, s.expires_at, s.revoked_at, a.display_name, a.status AS account_status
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

export async function rotateRefresh(db: Db, sessionId: string, oldHash: string, newHash: string): Promise<boolean> {
  const result = await db.query(
    `UPDATE connect_schema.customer_sessions SET previous_refresh_hash = refresh_hash, refresh_hash = $3, last_used_at = now()
      WHERE id = $1 AND refresh_hash = $2 AND revoked_at IS NULL AND expires_at > now()`,
    [sessionId, oldHash, newHash],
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

export async function upsertDevice(db: Db, input: { accountId: string; sessionId: string; kind: 'webpush' | 'fcm'; platform: string; token: string; keys: unknown }): Promise<void> {
  await db.query(
    `INSERT INTO connect_schema.customer_devices (account_id, session_id, kind, platform, token, keys)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)
     ON CONFLICT (kind, token) DO UPDATE SET account_id = EXCLUDED.account_id, session_id = EXCLUDED.session_id, platform = EXCLUDED.platform,
       keys = EXCLUDED.keys, disabled_at = NULL, last_seen_at = now()`,
    [input.accountId, input.sessionId, input.kind, input.platform, input.token, input.keys ? JSON.stringify(input.keys) : null],
  );
}

export async function removeDevice(db: Db, accountId: string, kind: string, token: string): Promise<void> {
  await db.query(`UPDATE connect_schema.customer_devices SET disabled_at = now() WHERE account_id = $1 AND kind = $2 AND token = $3`, [accountId, kind, token]);
}

/* ------------------------------------ OTP ----------------------------------- */

export interface OtpRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly phone: string;
  readonly email: string | null;
  readonly channel: string;
  readonly invitation_id: string | null;
  readonly code_hash: string;
  readonly status: 'pending' | 'verified' | 'locked' | 'expired' | 'suppressed';
  readonly attempts: number;
  readonly max_attempts: number;
  readonly expires_at: Date;
  readonly resend_after: Date;
}

export async function insertOtp(
  db: Db,
  input: { id: string; tenantId: string; phone: string; email: string | null; channel: string; invitationId: string | null; codeHash: string; status: 'pending' | 'suppressed'; maxAttempts: number; ttlSeconds: number; resendSeconds: number; ipHash: string | null },
): Promise<void> {
  await db.query(
    `INSERT INTO connect_schema.otp_requests (id, tenant_id, phone, email, channel, invitation_id, code_hash, status, max_attempts, expires_at, resend_after, ip_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + ($10 || ' seconds')::interval, now() + ($11 || ' seconds')::interval, $12)`,
    [input.id, input.tenantId, input.phone, input.email, input.channel, input.invitationId, input.codeHash, input.status, input.maxAttempts, String(input.ttlSeconds), String(input.resendSeconds), input.ipHash],
  );
}

export async function setOtpDelivery(db: Db, id: string, messageId: string | null, status: 'pending' | 'suppressed'): Promise<void> {
  await db.query(`UPDATE connect_schema.otp_requests SET provider_message_id = $2, status = $3 WHERE id = $1 AND status IN ('pending', 'suppressed')`, [id, messageId, status]);
}

export async function otpById(db: Db, id: string): Promise<OtpRow | null> {
  const result = await db.query<OtpRow>(`SELECT * FROM connect_schema.otp_requests WHERE id = $1`, [id]);
  return result.rows[0] ?? null;
}

/** Tăng số lần thử một cách nguyên tử; `null` nếu yêu cầu không còn thử được (hết hạn, đã khoá, đã dùng, hết lượt). */
export async function consumeOtpAttempt(db: Db, id: string): Promise<OtpRow | null> {
  const result = await db.query<OtpRow>(
    `UPDATE connect_schema.otp_requests SET attempts = attempts + 1,
            status = CASE WHEN attempts + 1 >= max_attempts THEN 'locked' ELSE status END
      WHERE id = $1 AND status = 'pending' AND expires_at > now() AND attempts < max_attempts RETURNING *`,
    [id],
  );
  return result.rows[0] ?? null;
}

/** Đánh dấu đã dùng; chỉ MỘT lời gọi thắng (mã không dùng lại được). Giữ được ngay cả khi lần thử cuối vừa chuyển trạng thái sang 'locked'. */
export async function markOtpVerified(db: Db, id: string): Promise<boolean> {
  const result = await db.query(
    `UPDATE connect_schema.otp_requests SET status = 'verified', verified_at = now()
      WHERE id = $1 AND status IN ('pending', 'locked') AND verified_at IS NULL AND expires_at > now()`,
    [id],
  );
  return (result.rowCount ?? 0) === 1;
}

/* ---------------------------------- Lời mời ---------------------------------- */

export interface InvitationRow {
  readonly id: string;
  readonly kind: 'tenant' | 'group';
  readonly label: string;
  readonly code_hint: string;
  readonly assigned_user_id: string | null;
  readonly group_conversation_id: string | null;
  readonly expires_at: Date;
  readonly max_uses: number | null;
  readonly used_count: number;
  readonly revoked_at: Date | null;
  readonly created_at: Date;
}

export async function insertInvitation(
  db: Db,
  input: { tenantId: string; kind: 'tenant' | 'group'; codeHash: string; codeHint: string; label: string; assignedUserId: string | null; groupConversationId: string | null; expiresAt: Date; maxUses: number | null; createdBy: string },
): Promise<InvitationRow> {
  const result = await db.query<InvitationRow>(
    `INSERT INTO connect_schema.customer_invitations
       (tenant_id, kind, code_hash, code_hint, label, assigned_user_id, group_conversation_id, expires_at, max_uses, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id, kind, label, code_hint, assigned_user_id, group_conversation_id, expires_at, max_uses, used_count, revoked_at, created_at`,
    [input.tenantId, input.kind, input.codeHash, input.codeHint, input.label, input.assignedUserId, input.groupConversationId, input.expiresAt, input.maxUses, input.createdBy],
  );
  return result.rows[0];
}

/** Mời dùng được ngay bây giờ (chưa tiêu thụ lượt). */
export async function usableInvitation(db: Db, codeHash: string): Promise<InvitationRow | null> {
  const result = await db.query<InvitationRow>(
    `SELECT id, kind, label, code_hint, assigned_user_id, group_conversation_id, expires_at, max_uses, used_count, revoked_at, created_at
       FROM connect_schema.customer_invitations
      WHERE code_hash = $1 AND revoked_at IS NULL AND expires_at > now() AND (max_uses IS NULL OR used_count < max_uses)`,
    [codeHash],
  );
  return result.rows[0] ?? null;
}

export async function invitationById(db: Db, id: string): Promise<InvitationRow | null> {
  const result = await db.query<InvitationRow>(
    `SELECT id, kind, label, code_hint, assigned_user_id, group_conversation_id, expires_at, max_uses, used_count, revoked_at, created_at
       FROM connect_schema.customer_invitations WHERE id = $1`,
    [id],
  );
  return result.rows[0] ?? null;
}

/** Tiêu thụ một lượt NGUYÊN TỬ (hai người dùng cùng lượt cuối: chỉ một người thắng). Đã dùng bởi cùng tài khoản thì không tính thêm. */
export async function redeemInvitation(db: Db, invitationId: string, accountId: string): Promise<'redeemed' | 'already' | 'unusable'> {
  const already = await db.query(`SELECT 1 FROM connect_schema.invitation_redemptions WHERE invitation_id = $1 AND account_id = $2`, [invitationId, accountId]);
  if (already.rowCount) return 'already';
  const updated = await db.query(
    `UPDATE connect_schema.customer_invitations SET used_count = used_count + 1
      WHERE id = $1 AND revoked_at IS NULL AND expires_at > now() AND (max_uses IS NULL OR used_count < max_uses)`,
    [invitationId],
  );
  if ((updated.rowCount ?? 0) !== 1) return 'unusable';
  await db.query(`INSERT INTO connect_schema.invitation_redemptions (invitation_id, account_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [invitationId, accountId]);
  return 'redeemed';
}

export async function listInvitations(db: Db): Promise<StaffInvitation[]> {
  const result = await db.query<InvitationRow>(
    `SELECT id, kind, label, code_hint, assigned_user_id, group_conversation_id, expires_at, max_uses, used_count, revoked_at, created_at
       FROM connect_schema.customer_invitations ORDER BY created_at DESC LIMIT 200`,
  );
  return result.rows.map(invitationDto);
}

export async function revokeInvitation(db: Db, id: string): Promise<boolean> {
  const result = await db.query(`UPDATE connect_schema.customer_invitations SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [id]);
  return (result.rowCount ?? 0) === 1;
}

export function invitationDto(row: InvitationRow): StaffInvitation {
  const now = Date.now();
  const state: StaffInvitation['state'] = row.revoked_at ? 'revoked' : new Date(row.expires_at).getTime() <= now ? 'expired' : row.max_uses !== null && row.used_count >= row.max_uses ? 'used_up' : 'active';
  return {
    id: row.id, kind: row.kind, label: row.label, codeHint: row.code_hint, assignedUserId: row.assigned_user_id, groupConversationId: row.group_conversation_id,
    expiresAt: iso(row.expires_at) as string, maxUses: row.max_uses, usedCount: row.used_count, revokedAt: iso(row.revoked_at), createdAt: iso(row.created_at) as string, state,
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
}

const CONVERSATION_COLUMNS = `c.id, c.kind, c.title, c.customer_id, c.status, c.assigned_user_id, c.last_message_at, c.last_message_preview, c.created_at`;

export async function conversationById(db: Db, id: string): Promise<ConversationRow | null> {
  const result = await db.query<ConversationRow>(`SELECT ${CONVERSATION_COLUMNS} FROM connect_schema.conversations c WHERE c.id = $1`, [id]);
  return result.rows[0] ?? null;
}

export async function ensureDirectConversation(db: Db, accountId: string, assignedUserId: string | null): Promise<{ id: string; created: boolean }> {
  const found = await db.query<{ id: string }>(`SELECT id FROM connect_schema.conversations WHERE kind = 'direct' AND customer_id = $1`, [accountId]);
  if (found.rows[0]) return { id: found.rows[0].id, created: false };
  const created = await db.query<{ id: string }>(
    `INSERT INTO connect_schema.conversations (kind, customer_id, assigned_user_id, created_by_type) VALUES ('direct', $1, $2, 'system')
     ON CONFLICT (customer_id) WHERE kind = 'direct' DO NOTHING RETURNING id`,
    [accountId, assignedUserId],
  );
  const id = created.rows[0]?.id ?? (await db.query<{ id: string }>(`SELECT id FROM connect_schema.conversations WHERE kind = 'direct' AND customer_id = $1`, [accountId])).rows[0].id;
  await addParticipant(db, id, 'customer', accountId, 'owner');
  if (assignedUserId && created.rows[0]) await db.query(`INSERT INTO connect_schema.assignments (conversation_id, from_user_id, to_user_id, by_user_id) VALUES ($1, NULL, $2, NULL)`, [id, assignedUserId]);
  return { id, created: Boolean(created.rows[0]) };
}

export async function createGroup(db: Db, input: { title: string; createdBy: string }): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO connect_schema.conversations (kind, title, created_by_type, created_by) VALUES ('group', $1, 'staff', $2) RETURNING id`,
    [input.title, input.createdBy],
  );
  return result.rows[0].id;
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
  return result.rows;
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
}

export async function insertMessage(
  db: Db,
  input: { conversationId: string; senderType: 'staff' | 'customer' | 'system'; senderId: string | null; senderName: string; body: string; clientMsgId: string | null },
): Promise<{ row: MessageRow; duplicate: boolean }> {
  const inserted = await db.query<MessageRow>(
    `INSERT INTO connect_schema.messages (conversation_id, sender_type, sender_id, sender_name, body, client_msg_id)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING
     RETURNING id, seq::text, conversation_id, sender_type, sender_id, sender_name, body, created_at, deleted_at`,
    [input.conversationId, input.senderType, input.senderId, input.senderName, input.body, input.clientMsgId],
  );
  if (inserted.rows[0]) return { row: inserted.rows[0], duplicate: false };
  const existing = await db.query<MessageRow>(
    `SELECT id, seq::text, conversation_id, sender_type, sender_id, sender_name, body, created_at, deleted_at FROM connect_schema.messages
      WHERE conversation_id = $1 AND sender_type = $2 AND sender_id IS NOT DISTINCT FROM $3 AND client_msg_id = $4`,
    [input.conversationId, input.senderType, input.senderId, input.clientMsgId],
  );
  return { row: existing.rows[0], duplicate: true };
}

export async function touchConversationLast(db: Db, id: string, preview: string, at: Date): Promise<void> {
  await db.query(
    `UPDATE connect_schema.conversations SET last_message_at = $2, last_message_preview = $3, updated_at = now(),
            status = CASE WHEN status = 'resolved' THEN 'open' ELSE status END WHERE id = $1`,
    [id, at, preview.slice(0, 200)],
  );
}

export async function messagesPage(db: Db, conversationId: string, options: { beforeSeq?: number; limit: number }): Promise<MessageRow[]> {
  const result = await db.query<MessageRow>(
    `SELECT id, seq::text, conversation_id, sender_type, sender_id, sender_name, body, created_at, deleted_at FROM connect_schema.messages
      WHERE conversation_id = $1 AND ($2::bigint IS NULL OR seq < $2) ORDER BY seq DESC LIMIT $3`,
    [conversationId, options.beforeSeq ?? null, options.limit],
  );
  return result.rows.reverse();
}

export async function messageById(db: Db, conversationId: string, id: string): Promise<MessageRow | null> {
  const result = await db.query<MessageRow>(
    `SELECT id, seq::text, conversation_id, sender_type, sender_id, sender_name, body, created_at, deleted_at FROM connect_schema.messages WHERE conversation_id = $1 AND id = $2`,
    [conversationId, id],
  );
  return result.rows[0] ?? null;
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
    [input.id, input.conversationId, input.uploadedByType, input.uploadedBy, input.fileName, input.contentType, input.sizeBytes, input.storageKey, input.isImage],
  );
}

export async function attachmentById(db: Db, id: string): Promise<AttachmentRow | null> {
  const result = await db.query<AttachmentRow>(`SELECT id, conversation_id, message_id, uploaded_by_type, uploaded_by, file_name, content_type, size_bytes::text, storage_key, is_image, completed FROM connect_schema.attachments WHERE id = $1`, [id]);
  return result.rows[0] ?? null;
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
  for (const row of result.rows) {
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
    [input.conversationId, input.authorUserId, input.authorName, input.body],
  );
  const row = result.rows[0];
  return { id: row.id, authorUserId: row.author_user_id, authorName: row.author_name, body: row.body, createdAt: iso(row.created_at) as string };
}

export async function listNotes(db: Db, conversationId: string): Promise<InternalNote[]> {
  const result = await db.query<{ id: string; author_user_id: string; author_name: string; body: string; created_at: Date }>(
    `SELECT id, author_user_id, author_name, body, created_at FROM connect_schema.internal_notes WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 200`,
    [conversationId],
  );
  return result.rows.map((row) => ({ id: row.id, authorUserId: row.author_user_id, authorName: row.author_name, body: row.body, createdAt: iso(row.created_at) as string }));
}

export async function listAssignments(db: Db, conversationId: string): Promise<Array<{ id: string; from_user_id: string | null; to_user_id: string | null; by_user_id: string | null; created_at: Date }>> {
  const result = await db.query(`SELECT id, from_user_id, to_user_id, by_user_id, created_at FROM connect_schema.assignments WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 100`, [conversationId]);
  return result.rows as never;
}

export async function audit(db: Db, input: { actorType: 'staff' | 'customer' | 'system'; actorId: string | null; action: string; targetType?: string; targetId?: string | null; detail?: Record<string, unknown> }): Promise<void> {
  await db.query(
    `INSERT INTO connect_schema.audit_logs (actor_type, actor_id, action, target_type, target_id, detail) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [input.actorType, input.actorId, input.action, input.targetType ?? null, input.targetId ?? null, JSON.stringify(input.detail ?? {})],
  );
}

export function staffCustomerDto(row: { id: string; display_name: string; status: 'active' | 'blocked' | 'deleted'; created_at: Date; last_seen_at: Date | null; phone: string | null; email: string | null; phone_verified: boolean | null }): StaffCustomer {
  return {
    id: row.id, displayName: row.display_name, phone: row.phone ?? '', email: row.email, status: row.status, phoneVerified: Boolean(row.phone_verified),
    createdAt: iso(row.created_at) as string, lastSeenAt: iso(row.last_seen_at),
  };
}

export const CUSTOMER_JOIN = `
  LEFT JOIN connect_schema.customer_accounts ca ON ca.id = c.customer_id
  LEFT JOIN connect_schema.customer_identities ip ON ip.account_id = ca.id AND ip.provider = 'phone'
  LEFT JOIN connect_schema.customer_identities ie ON ie.account_id = ca.id AND ie.provider = 'email'`;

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

export async function activeStaffIds(db: Db, ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Set();
  const result = await db.query<{ id: string }>(`SELECT id FROM core_schema.users WHERE id = ANY($1::uuid[]) AND status = 'active' AND is_active = true`, [unique]);
  return new Set(result.rows.map((row) => row.id));
}
