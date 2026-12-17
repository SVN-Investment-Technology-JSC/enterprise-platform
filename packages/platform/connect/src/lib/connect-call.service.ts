import { CONNECT_FEATURE_KEY, CONNECT_PERMISSIONS } from '@enterprise-platform/contracts-connect';
import { HttpException, NotFoundException } from '@nestjs/common';
import type { ConnectDatabases, ConnectLimits } from './connect-deps.js';
import type { ConnectChat } from './connect-chat.service.js';
import { requireUuid } from './connect-messaging.js';
import type { ConnectStaffService, StaffPrincipal } from './connect-staff.service.js';
import * as store from './connect-store.js';

/** Tối đa chừng này nhân viên đổ chuông khi khách gọi (đủ cho Hộp thư chung của công ty nhỏ, không làm cả công ty kêu). */
export const CONNECT_CALL_MAX_RING = 20;

/** Kết quả "ai gọi được ai" gửi cho realtime-api (KHÔNG BAO GIỜ tới khách). Cùng hình dạng với `ConnectCallTarget` của realtime-api. */
export type ConnectCallTargetResponse =
  | { readonly ok: true; readonly customerId: string; readonly customerName: string; readonly tenantCode: string; readonly businessName: string; readonly staffIds: readonly string[] }
  | { readonly ok: false; readonly reason: 'not_supported' | 'forbidden' | 'feature_disabled' | 'unavailable'; readonly message: string };

export interface ConnectCallTenants {
  tenantById(id: string): Promise<{ readonly slug: string; readonly name: string } | null>;
}

const ACTIVE_USERS_WITH_PERMISSION = `SELECT DISTINCT users.id::text AS id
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
    )
  ORDER BY 1
  LIMIT ${CONNECT_CALL_MAX_RING * 3}`;

/**
 * Quyết "ai gọi được ai" cho cuộc gọi thoại/video giữa KHÁCH và NHÂN VIÊN (realtime-api hỏi, xem `ERP-local/connect-goi-hop-dong.md` mục 5, 7).
 * Chỉ hội thoại RIÊNG (`direct`) với khách đang hoạt động (đã vào, không bị chặn/rời). Nhân viên: quyền xem hộp thư + phạm vi xem khách hiện có (IDOR → 404).
 * Khách: phải là thành viên hội thoại; người đổ chuông = người nhận thông báo tin của khách (phụ trách, thành viên, được giao đích danh) hoặc Hộp thư chung.
 */
export class ConnectCallService {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly limits: ConnectLimits,
    private readonly chat: ConnectChat,
    private readonly staff: Pick<ConnectStaffService, 'chatFor'>,
    private readonly tenants: ConnectCallTenants,
  ) {}

  /** Nhân viên gọi khách (`GET platform/v1/connect/chat/conversations/:id/call-target`, cookie của chính nhân viên). */
  async staffTarget(p: StaffPrincipal & { tenantSlug?: string }, conversationId: string): Promise<ConnectCallTargetResponse> {
    let viewerContext: Awaited<ReturnType<ConnectStaffService['chatFor']>>;
    try {
      viewerContext = await this.staff.chatFor(p);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 403) return { ok: false, reason: 'forbidden', message: 'Bạn chưa được cấp quyền gọi khách.' };
      throw error;
    }
    // Hội thoại ngoài phạm vi / không tồn tại: 404 (cùng câu với mọi đường đọc).
    const access = await this.chat.access(p.tenantId, viewerContext.viewer, conversationId);
    const conversation = access.conversation;
    if (conversation.kind !== 'direct' || !conversation.customer_id) return { ok: false, reason: 'not_supported', message: 'Chỉ gọi được trong hội thoại riêng với khách.' };
    const db = await this.databases.pool(p.tenantId);
    const customer = await this.activeCustomer(db, conversation.id, conversation.customer_id);
    if (!customer) return { ok: false, reason: 'not_supported', message: 'Khách chưa tham gia hoặc đã rời kênh chat, chưa gọi được.' };
    const tenant = await this.tenant(p.tenantId);
    return { ok: true, customerId: customer.id, customerName: customer.name, tenantCode: p.tenantSlug || tenant.slug, businessName: tenant.name, staffIds: [] };
  }

  /** Khách gọi doanh nghiệp (đường nội bộ `GET platform/internal/v1/connect/calls/target/...`). 404 khi khách không thuộc hội thoại. */
  async customerTarget(tenantId: string, customerId: string, conversationId: string): Promise<ConnectCallTargetResponse> {
    const id = requireUuid(conversationId, 'Mã hội thoại');
    try {
      await this.limits.assertFeature(tenantId, CONNECT_FEATURE_KEY);
    } catch {
      return { ok: false, reason: 'feature_disabled', message: 'Doanh nghiệp chưa bật kênh chat.' };
    }
    const db = await this.databases.pool(tenantId);
    const conversation = await store.conversationById(db, id);
    if (!conversation || conversation.dissolved_at || !(await store.isParticipant(db, id, 'customer', customerId))) throw new NotFoundException('Không tìm thấy hội thoại.');
    if (conversation.kind !== 'direct' || conversation.customer_id !== customerId) return { ok: false, reason: 'not_supported', message: 'Chỉ gọi được trong hội thoại riêng với doanh nghiệp.' };
    const customer = await this.activeCustomer(db, id, customerId);
    if (!customer) throw new NotFoundException('Không tìm thấy hội thoại.');
    const tenant = await this.tenant(tenantId);
    return { ok: true, customerId, customerName: customer.name, tenantCode: tenant.slug, businessName: tenant.name, staffIds: await this.ringStaff(db, conversation) };
  }

  /**
   * Ai đổ chuông khi khách gọi: hội thoại riêng của một nhân viên → chỉ người đó; có người phụ trách → phụ trách + nhân viên là thành viên hội thoại + người được giao
   * trao đổi đích danh còn hạn (cùng tập người nhận thông báo tin của khách); chưa phân công → người giữ quyền Hộp thư chung (gồm quản trị). Chỉ người dùng đang
   * hoạt động, tối đa {@link CONNECT_CALL_MAX_RING}, theo thứ tự trên.
   */
  async ringStaff(db: store.Db, conversation: store.ConversationRow): Promise<string[]> {
    let candidates: string[];
    if (conversation.peer_staff_id) {
      candidates = [conversation.peer_staff_id];
    } else if (conversation.assigned_user_id) {
      const members = (await store.activeParticipants(db, conversation.id)).filter((m) => m.participant_type === 'staff').map((m) => m.participant_id);
      const shared = conversation.customer_id
        ? (
            await db.query<{ grantee_id: string }>(
              `SELECT grantee_id::text AS grantee_id FROM connect_schema.customer_shares
                WHERE customer_id = $1 AND grantee_type = 'user' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now()) ORDER BY created_at`,
              [conversation.customer_id],
            )
          ).rows.map((r) => r.grantee_id)
        : [];
      candidates = [conversation.assigned_user_id, ...members, ...shared];
    } else {
      candidates = (await db.query<{ id: string }>(ACTIVE_USERS_WITH_PERMISSION, [CONNECT_PERMISSIONS.inboxShared])).rows.map((r) => r.id);
    }
    const unique = [...new Set(candidates.map((id) => id.toLowerCase()))];
    if (unique.length === 0) return [];
    const active = new Set(
      (await db.query<{ id: string }>(`SELECT id::text AS id FROM core_schema.users WHERE id = ANY($1::uuid[]) AND status = 'active' AND is_active = true`, [unique])).rows.map((r) =>
        r.id.toLowerCase(),
      ),
    );
    return unique.filter((id) => active.has(id)).slice(0, CONNECT_CALL_MAX_RING);
  }

  /** Khách đã vào kênh (không "chờ tham gia"), đang hoạt động và còn là thành viên hội thoại. */
  private async activeCustomer(db: store.Db, conversationId: string, customerId: string): Promise<{ id: string; name: string } | null> {
    const row = (
      await db.query<{ id: string; display_name: string }>(
        `SELECT ca.id::text AS id, ca.display_name FROM connect_schema.customer_accounts ca
          WHERE ca.id = $1 AND ca.status = 'active' AND ca.joined_at IS NOT NULL
            AND EXISTS (SELECT 1 FROM connect_schema.participants p WHERE p.conversation_id = $2 AND p.participant_type = 'customer' AND p.participant_id = ca.id AND p.left_at IS NULL)`,
        [customerId, conversationId],
      )
    ).rows[0];
    return row ? { id: row.id.toLowerCase(), name: row.display_name } : null;
  }

  private async tenant(tenantId: string): Promise<{ slug: string; name: string }> {
    const tenant = await this.tenants.tenantById(tenantId).catch(() => null);
    return { slug: tenant?.slug ?? '', name: tenant?.name ?? 'Doanh nghiệp' };
  }
}
