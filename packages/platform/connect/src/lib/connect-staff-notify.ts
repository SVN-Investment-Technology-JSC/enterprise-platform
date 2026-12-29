/**
 * Phần THUẦN của việc báo nhân viên khi khách nhắn (không kéo `web-push`/`firebase-admin`/NestJS): đọc gói `connect.message.sent`, chữ thông báo,
 * người nhận. Dùng chung cho worker (đẩy điện thoại/trình duyệt, `./push`) và realtime-api (trợ lý máy tính, `./staff-notify`).
 */
import { CHAT_MENTION_ALL_ID, chatPushPrivateTitle } from '@enterprise-platform/contracts-chat';
import type { ConnectMessageSentPayload } from '@enterprise-platform/contracts-connect';

export interface ConnectPushDb {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
}

export const MAX_BODY = 160;

export const text = (value: unknown): string => (typeof value === 'string' ? value : '');
export const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []);

export function parseConnectMessage(raw: unknown): ConnectMessageSentPayload | null {
  const p = (typeof raw === 'object' && raw !== null ? raw : null) as Record<string, unknown> | null;
  if (!p || !text(p.conversationId) || !text(p.messageId)) return null;
  return {
    conversationId: text(p.conversationId), messageId: text(p.messageId), conversationKind: p.conversationKind === 'group' ? 'group' : 'direct', conversationTitle: text(p.conversationTitle) || null,
    senderType: p.senderType === 'customer' ? 'customer' : p.senderType === 'system' ? 'system' : 'staff', senderId: text(p.senderId) || null, senderName: text(p.senderName) || 'Nhân viên',
    excerpt: text(p.excerpt), hasAttachments: p.hasAttachments === true, customerRecipientIds: list(p.customerRecipientIds), mentionedIds: list(p.mentionedIds), staffRecipientIds: list(p.staffRecipientIds),
    recipientPermissions: list(p.recipientPermissions), deepLink: text(p.deepLink), ...(p.messageKind === 'call' ? { messageKind: 'call' as const } : {}),
    ...(p.hidePreview === true ? { hidePreview: true } : {}),
  };
}

export interface ConnectPushContent {
  readonly title: string;
  readonly body: string;
}

/** Người dùng đang hoạt động giữ quyền `$1` (hoặc quản trị tenant): cùng cách tính với danh bạ người nhận của module Thông báo (chuông cũ). */
const ACTIVE_HOLDERS_SQL = `SELECT DISTINCT users.id::text AS id
   FROM core_schema.users users
  WHERE users.status = 'active' AND users.is_active = true
    AND (
      EXISTS (
        SELECT 1 FROM core_schema.user_roles user_roles
          JOIN core_schema.roles roles ON roles.id = user_roles.role_id
          LEFT JOIN core_schema.role_permissions role_permissions ON role_permissions.role_id = roles.id
          LEFT JOIN core_schema.permission_actions permission_actions ON permission_actions.permission_id = role_permissions.permission_id
         WHERE user_roles.user_id = users.id AND (roles.key = 'tenant-admin' OR permission_actions.action_key = $1)
      )
      OR EXISTS (SELECT 1 FROM core_schema.user_permission_grants grants WHERE grants.user_id = users.id AND grants.action_key = $1)
    )`;

/** Đường mở trên web của hội thoại khách phía nhân viên (cùng đích với bảng dịch `/connect/<id>` của trung tâm thông báo). */
export const connectStaffWebLink = (conversationId: string): string => `/customers?conversation=${encodeURIComponent(conversationId)}`;

/**
 * Chữ thông báo nhân viên nhận khi khách nhắn (giống chat nội bộ: tiêu đề là người gửi, nội dung là tin): "<khách> · Khách hàng" / "<khách> · <tên nhóm>";
 * thẻ cuộc gọi nhỡ: "Cuộc gọi nhỡ từ <khách>".
 */
export function connectStaffPushText(payload: ConnectMessageSentPayload): ConnectPushContent {
  const name = payload.senderName.trim() || 'Khách';
  // Doanh nghiệp bật "Ẩn nội dung trong thông báo đẩy": không đoạn trích, không nơi gửi.
  if (payload.hidePreview) return { title: payload.messageKind === 'call' ? `Cuộc gọi nhỡ từ ${name}` : chatPushPrivateTitle(name), body: '' };
  if (payload.messageKind === 'call') return { title: `Cuộc gọi nhỡ từ ${name}`, body: (payload.excerpt.trim() || 'Khách đã gọi nhưng chưa ai nghe máy.').slice(0, MAX_BODY) };
  const what = payload.excerpt.trim() || (payload.hasAttachments ? 'Đã gửi tệp đính kèm' : 'Tin nhắn mới');
  const where = payload.conversationKind === 'group' ? payload.conversationTitle?.trim() || 'Nhóm khách' : 'Khách hàng';
  return { title: `${name} · ${where}`, body: what.slice(0, MAX_BODY) };
}

/**
 * Tin này có báo NHÂN VIÊN không (thông báo đẩy, trợ lý máy tính, toast trên web): tin và thẻ cuộc gọi nhỡ của KHÁCH; trong NHÓM khách thì cả tin của đồng nghiệp (như
 * nhóm chat nội bộ: số chưa đọc của nhóm cũng đếm tin đồng nghiệp, `conversationViews`). Tin nhân viên gửi trong hội thoại 1-1 với khách, tin hệ thống: không.
 */
export function connectStaffNotifies(payload: Pick<ConnectMessageSentPayload, 'senderType' | 'conversationKind'>): boolean {
  return payload.senderType === 'customer' || (payload.senderType === 'staff' && payload.conversationKind === 'group');
}

/** Tin có @nhắc người này không (đích danh, hoặc `@all` nhắc cả nhóm như chat nội bộ). */
export function connectMentions(mentionedIds: readonly string[] | undefined, id: string): boolean {
  const mentioned = (mentionedIds ?? []).map((value) => value.toLowerCase());
  return mentioned.includes(id.toLowerCase()) || mentioned.includes(CHAT_MENTION_ALL_ID);
}

/**
 * Nhân viên nhận thông báo đẩy của một tin (cùng người nhận với chuông cũ): nhân viên do bên phát tính sẵn (`staffRecipientIds`: phụ trách, thành viên nhóm,
 * được giao đích danh; thẻ cuộc gọi nhỡ: những người đã đổ chuông) và người giữ các quyền trong `recipientPermissions` (Hộp thư chung khi chưa ai phụ trách). Nhóm
 * khách: CHỈ thành viên nhân viên đang trong nhóm (luật 29/12, người phụ trách không tham gia nhóm cũng không thấy nhóm). Bỏ người gửi và người đã tắt thông báo hội
 * thoại này (trừ khi được @nhắc tên, kể cả `@all`). Tin không báo nhân viên ({@link connectStaffNotifies}): không ai.
 */
export async function connectStaffPushRecipients(db: ConnectPushDb, payload: ConnectMessageSentPayload): Promise<string[]> {
  if (!connectStaffNotifies(payload)) return [];
  const holders = await Promise.all([...new Set(payload.recipientPermissions)].map(async (permission) => (await db.query<{ id: string }>(ACTIVE_HOLDERS_SQL, [permission])).rows.map((r) => r.id)));
  const sender = payload.senderId?.toLowerCase();
  let candidates = [...new Set([...payload.staffRecipientIds, ...holders.flat()].map((id) => id.toLowerCase()))].filter((id) => id !== sender);
  if (candidates.length === 0) return [];
  if (payload.conversationKind === 'group') {
    const members = new Set(
      (
        await db.query<{ participant_id: string }>(
          `SELECT participant_id::text AS participant_id FROM connect_schema.participants
            WHERE conversation_id = $1::uuid AND participant_type = 'staff' AND left_at IS NULL AND participant_id = ANY($2::uuid[])`,
          [payload.conversationId, candidates],
        )
      ).rows.map((r) => r.participant_id.toLowerCase()),
    );
    candidates = candidates.filter((id) => members.has(id));
    if (candidates.length === 0) return [];
  }
  const muted = new Set(
    (
      await db.query<{ participant_id: string }>(
        `SELECT participant_id::text AS participant_id FROM connect_schema.conversation_prefs
          WHERE conversation_id = $1::uuid AND participant_type = 'staff' AND participant_id = ANY($2::uuid[])
            AND coalesce(muted, false) AND (muted_until IS NULL OR muted_until > now())`,
        [payload.conversationId, candidates],
      )
    ).rows.map((r) => r.participant_id.toLowerCase()),
  );
  return candidates.filter((id) => !muted.has(id) || connectMentions(payload.mentionedIds, id));
}
