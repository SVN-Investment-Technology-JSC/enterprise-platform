import { CONNECT_FEATURE_KEY, CONNECT_PERMISSIONS, CONNECT_PERSONAL_SPACE_NAME, type ConnectCallCandidate, type ConnectCallCandidates } from '@enterprise-platform/contracts-connect';
import { HttpException, NotFoundException } from '@nestjs/common';
import { goiHopTablesReady, readCallSettings } from './connect-call-settings.js';
import type { ConnectDatabases, ConnectLimits } from './connect-deps.js';
import type { ConnectChat } from './connect-chat.service.js';
import { requireUuid } from './connect-messaging.js';
import { isPersonalDirect } from './connect-personal-logic.js';
import type { ConnectStaffService, StaffPrincipal } from './connect-staff.service.js';
import * as store from './connect-store.js';

/** Tối đa chừng này nhân viên đổ chuông khi khách gọi (đủ cho Hộp thư chung của công ty nhỏ, không làm cả công ty kêu). */
export const CONNECT_CALL_MAX_RING = 20;

/** Kết quả "ai gọi được ai" gửi cho realtime-api (KHÔNG BAO GIỜ tới khách). Cùng hình dạng với `ConnectCallTarget` của realtime-api. */
export type ConnectCallTargetResponse =
  | {
      readonly ok: true;
      readonly customerId: string;
      readonly customerName: string;
      readonly tenantCode: string;
      readonly businessName: string;
      readonly staffIds: readonly string[];
      /** Hội thoại NHÓM (gọi cả nhóm): mọi khách đang hoạt động, nhân viên thành viên (trừ người gọi), trần số người theo cài đặt công ty. */
      readonly group?: true;
      readonly customers?: readonly { readonly id: string; readonly name: string }[];
      readonly maxParticipants?: number;
      readonly conversationTitle?: string | null;
      readonly staffNames?: Readonly<Record<string, string>>;
      /**
       * Cuộc gọi trong VÙNG CÁ NHÂN (khách ↔ khách, không doanh nghiệp): realtime-api bỏ qua cổng `feature.video_call` của gói (vùng cá nhân không có gói).
       * Luôn đi đường `group` để đổ chuông khách; `staffIds` rỗng.
       */
      readonly personal?: true;
    }
  | { readonly ok: false; readonly reason: 'not_supported' | 'forbidden' | 'feature_disabled' | 'unavailable'; readonly message: string };

/** "Mời thêm được ai" (realtime-api hỏi khi bấm "👥 Thêm người"). Cùng hình dạng với `ConnectCallAddCheck` của realtime-api. */
export type ConnectCallAddCheckResponse =
  | { readonly ok: true; readonly staff: readonly { id: string; name: string }[]; readonly customers: readonly { id: string; name: string }[]; readonly maxParticipants: number }
  | { readonly ok: false; readonly reason: 'not_supported' | 'forbidden'; readonly message: string };

/** Tối đa chừng này người trong một lần kiểm/mời (realtime-api cũng chặn 20). */
const MAX_ADD_CHECK = 20;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Danh sách id (chuỗi "a,b,c" ở query hoặc mảng), chỉ UUID, chữ thường, bỏ trùng, tối đa {@link MAX_ADD_CHECK}. */
export function parseIdList(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  return [...new Set(parts.map((v) => (typeof v === 'string' ? v.trim().toLowerCase() : '')).filter((v) => UUID_RE.test(v)))].slice(0, MAX_ADD_CHECK);
}

export interface ConnectCallTenants {
  tenantById(id: string): Promise<{ readonly slug: string; readonly name: string } | null>;
}

/**
 * Nơi biết tenant nào là VÙNG CÁ NHÂN và cấu hình gọi của nó (phần "fix gọi cá nhân"). `PersonalSpaceRegistry` thoả giao diện này; vắng (bản cũ / kiểm thử không có
 * vùng cá nhân) thì không tenant nào là vùng cá nhân và mọi hội thoại đi đường doanh nghiệp như trước.
 */
export interface ConnectCallPersonalSpace {
  isPersonal(tenantId: string | null | undefined): Promise<boolean>;
  info(): Promise<{ readonly settings: { readonly enabled: boolean; readonly callsEnabled: boolean; readonly callMax: number } }>;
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
    /** Vùng cá nhân (gọi khách ↔ khách); vắng = không có vùng cá nhân. */
    private readonly personalSpace?: ConnectCallPersonalSpace | null,
  ) {}

  /** Tenant này có phải vùng cá nhân không (không có nơi tra = không). */
  private async isPersonalTenant(tenantId: string): Promise<boolean> {
    return this.personalSpace ? this.personalSpace.isPersonal(tenantId).catch(() => false) : false;
  }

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
    if (conversation.kind === 'group') return this.groupTarget(p.tenantId, conversation, p.userId, p.tenantSlug);
    if (conversation.kind !== 'direct' || !conversation.customer_id) return { ok: false, reason: 'not_supported', message: 'Chỉ gọi được trong hội thoại riêng với khách.' };
    const db = await this.databases.pool(p.tenantId);
    const customer = await this.activeCustomer(db, conversation.id, conversation.customer_id);
    if (!customer) return { ok: false, reason: 'not_supported', message: 'Khách chưa tham gia hoặc đã rời kênh chat, chưa gọi được.' };
    // Khách tắt "Nhận cuộc gọi đến" ở Cài đặt của mình (W6): không đổ chuông, mời nhắn tin.
    if ((await this.ringOff(db, [customer.id])).has(customer.id)) return { ok: false, reason: 'not_supported', message: 'Khách đã tắt nhận cuộc gọi, hãy nhắn tin cho khách.' };
    const tenant = await this.tenant(p.tenantId);
    return { ok: true, customerId: customer.id, customerName: customer.name, tenantCode: p.tenantSlug || tenant.slug, businessName: tenant.name, staffIds: [] };
  }

  /** Khách gọi doanh nghiệp (đường nội bộ `GET platform/internal/v1/connect/calls/target/...`). 404 khi khách không thuộc hội thoại. */
  async customerTarget(tenantId: string, customerId: string, conversationId: string): Promise<ConnectCallTargetResponse> {
    const id = requireUuid(conversationId, 'Mã hội thoại');
    // Vùng cá nhân (khách ↔ khách): đi đường riêng, không theo gói/cài đặt gọi của doanh nghiệp.
    if (await this.isPersonalTenant(tenantId)) return this.personalTarget(tenantId, customerId.toLowerCase(), id);
    try {
      await this.limits.assertFeature(tenantId, CONNECT_FEATURE_KEY);
    } catch {
      return { ok: false, reason: 'feature_disabled', message: 'Doanh nghiệp chưa bật kênh chat.' };
    }
    const db = await this.databases.pool(tenantId);
    const conversation = await store.conversationById(db, id);
    if (!conversation || conversation.dissolved_at || !(await store.isParticipant(db, id, 'customer', customerId))) throw new NotFoundException('Không tìm thấy hội thoại.');
    if (conversation.kind === 'group') {
      if (!(await this.activeCustomer(db, id, customerId))) throw new NotFoundException('Không tìm thấy hội thoại.');
      return this.groupTarget(tenantId, conversation, customerId);
    }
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
          ).rows.map((r: { grantee_id: string }) => r.grantee_id)
        : [];
      candidates = [conversation.assigned_user_id, ...members, ...shared];
    } else {
      candidates = (await db.query<{ id: string }>(ACTIVE_USERS_WITH_PERMISSION, [CONNECT_PERMISSIONS.inboxShared])).rows.map((r: { id: string }) => r.id);
    }
    const unique = [...new Set(candidates.map((id) => id.toLowerCase()))];
    if (unique.length === 0) return [];
    const active = new Set(
      (await db.query<{ id: string }>(`SELECT id::text AS id FROM core_schema.users WHERE id = ANY($1::uuid[]) AND status = 'active' AND is_active = true`, [unique])).rows.map((r: { id: string }) =>
        r.id.toLowerCase(),
      ),
    );
    return unique.filter((id) => active.has(id)).slice(0, CONNECT_CALL_MAX_RING);
  }

  /**
   * Gọi cả NHÓM (đợt 23/12): mọi khách đang hoạt động của nhóm + nhân viên thành viên đang hoạt động (trừ người gọi), trong trần `groupCallMax` của công ty. Nhóm đã giải
   * tán hoặc công ty tắt gọi nhóm: `not_supported`. Nhóm chưa có khách nào: `not_supported` (gọi nội bộ dùng chat nội bộ).
   */
  private async groupTarget(tenantId: string, conversation: store.ConversationRow, callerId: string, tenantSlug?: string): Promise<ConnectCallTargetResponse> {
    if (conversation.dissolved_at) return { ok: false, reason: 'not_supported', message: 'Nhóm đã giải tán, không gọi được.' };
    const db = await this.databases.pool(tenantId);
    const settings = await readCallSettings(db);
    if (!settings.groupCallsEnabled) return { ok: false, reason: 'not_supported', message: 'Công ty chưa bật gọi nhóm với khách.' };
    const members = await this.activeCustomersOf(db, conversation.id);
    if (members.length === 0) return { ok: false, reason: 'not_supported', message: 'Nhóm chưa có khách nào tham gia.' };
    // Khách tắt "Nhận cuộc gọi đến" không bị đổ chuông (người gọi vẫn là chính khách đó nếu khách tự gọi).
    const off = await this.ringOff(db, members.map((c) => c.id));
    const customers = members.filter((c) => !off.has(c.id) || c.id === callerId.toLowerCase());
    if (customers.length === 0) return { ok: false, reason: 'not_supported', message: 'Các khách trong nhóm đã tắt nhận cuộc gọi.' };
    const staffIds = (await this.activeStaffMembers(db, conversation.id)).filter((id) => id !== callerId.toLowerCase());
    const names = await store.staffNames(db, staffIds);
    const tenant = await this.tenant(tenantId);
    const caller = customers.find((c) => c.id === callerId.toLowerCase());
    return {
      ok: true,
      customerId: caller?.id ?? customers[0]!.id,
      customerName: caller?.name ?? customers[0]!.name,
      tenantCode: tenantSlug || tenant.slug,
      businessName: tenant.name,
      staffIds: staffIds.slice(0, settings.groupCallMax),
      group: true,
      customers: customers.slice(0, settings.groupCallMax),
      maxParticipants: settings.groupCallMax,
      conversationTitle: conversation.title,
      staffNames: Object.fromEntries(staffIds.map((id) => [id, names.get(id) ?? 'Nhân viên'])),
    };
  }

  /* ------------------------------------------------- VÙNG CÁ NHÂN: gọi khách ↔ khách (phần "fix gọi cá nhân") ------------------------------------------------- */

  /**
   * "Ai gọi được ai" cho một cuộc gọi trong VÙNG CÁ NHÂN (khách ↔ khách, không có nhân viên). Mọi hội thoại cá nhân là `kind = 'group'` (chat bạn bè 1-1 là nhóm 2
   * người `personalDirect`): LUÔN đi đường `group` của máy trạng thái cuộc gọi để đổ chuông KHÁCH (realtime-api chỉ đổ chuông khách qua `customers`/`customerIds`).
   * Người gọi phải là thành viên đang hoạt động (404). Trần số người theo cài đặt vùng cá nhân (`callMax`), không theo gói doanh nghiệp. Tôn trọng "Nhận cuộc gọi đến"
   * của từng tài khoản (`customer_call_prefs` trong DB cá nhân = theo tài khoản cá nhân). Không bao giờ lộ gì của doanh nghiệp (vùng cá nhân không có doanh nghiệp nào).
   */
  private async personalTarget(tenantId: string, customerId: string, conversationId: string): Promise<ConnectCallTargetResponse> {
    const space = this.personalSpace ? await this.personalSpace.info().catch(() => null) : null;
    if (!space || !space.settings.enabled || !space.settings.callsEnabled) return { ok: false, reason: 'feature_disabled', message: 'Vùng cá nhân chưa bật tính năng gọi.' };
    const db = await this.databases.pool(tenantId);
    const conversation = await store.conversationById(db, conversationId);
    if (!conversation || conversation.dissolved_at || !(await store.isParticipant(db, conversationId, 'customer', customerId))) throw new NotFoundException('Không tìm thấy hội thoại.');
    if (!(await this.activeCustomer(db, conversationId, customerId))) throw new NotFoundException('Không tìm thấy hội thoại.');
    const members = await this.activeCustomersOf(db, conversationId);
    const off = await this.ringOff(db, members.map((c) => c.id));
    const tenant = await this.tenant(tenantId);
    return buildPersonalCallTarget({
      members,
      ringOff: off,
      callerId: customerId,
      tenantCode: tenant.slug || 'ca-nhan',
      isDirect: isPersonalDirect(conversation.group_settings),
      conversationTitle: conversation.title,
      callMax: space.settings.callMax,
    });
  }

  /** "👥 Thêm người" của KHÁCH trong vùng cá nhân: chỉ bạn bè/thành viên KHÁC của chính hội thoại (không có nhân viên nào). Trần theo cài đặt vùng cá nhân. */
  private async personalAddCheck(tenantId: string, customerId: string, conversationId: string, customerIds: readonly string[]): Promise<ConnectCallAddCheckResponse> {
    const space = this.personalSpace ? await this.personalSpace.info().catch(() => null) : null;
    if (!space || !space.settings.enabled || !space.settings.callsEnabled) return { ok: false, reason: 'not_supported', message: 'Vùng cá nhân chưa bật tính năng gọi.' };
    const db = await this.databases.pool(tenantId);
    const conversation = await this.customerConversation(db, customerId, conversationId);
    const wanted = new Set(customerIds.map((id) => id.toLowerCase()));
    const customers = (await this.activeCustomersOf(db, conversation.id)).filter((c) => c.id !== customerId && wanted.has(c.id));
    return { ok: true, staff: [], customers, maxParticipants: space.settings.callMax };
  }

  /** Danh sách "👥 Thêm người" của KHÁCH trong vùng cá nhân: thành viên KHÁC của hội thoại (không có nhân viên). */
  private async personalCandidates(tenantId: string, customerId: string, conversationId: string): Promise<ConnectCallCandidates> {
    const space = this.personalSpace ? await this.personalSpace.info().catch(() => null) : null;
    if (!space || !space.settings.enabled || !space.settings.callsEnabled) return { enabled: false, maxParticipants: 2, staff: [], customers: [] };
    const db = await this.databases.pool(tenantId);
    const conversation = await this.customerConversation(db, customerId, conversationId);
    const customers = (await this.activeCustomersOf(db, conversation.id)).filter((c) => c.id !== customerId);
    return { enabled: true, maxParticipants: space.settings.callMax, staff: [], customers: customers.map((c) => ({ ...candidate('customer', c, true), subtitle: null })) };
  }

  /**
   * NHÂN VIÊN đang trong cuộc gọi mời thêm người (`GET platform/v1/connect/chat/conversations/:id/call-add-check`, cookie của chính họ): hội thoại trong phạm vi (404),
   * công ty bật gọi nhóm. Khách hợp lệ = khách đang hoạt động của hội thoại; nhân viên hợp lệ = người dùng đang hoạt động của công ty.
   */
  async staffAddCheck(p: StaffPrincipal, conversationId: string, userIds: readonly string[], customerIds: readonly string[]): Promise<ConnectCallAddCheckResponse> {
    const { viewer } = await this.staff.chatFor(p);
    const access = await this.chat.access(p.tenantId, viewer, conversationId);
    const db = await this.databases.pool(p.tenantId);
    const settings = await readCallSettings(db);
    if (!settings.groupCallsEnabled) return { ok: false, reason: 'not_supported', message: 'Công ty chưa bật gọi nhóm với khách.' };
    const customers = (await this.activeCustomersOf(db, access.conversation.id)).filter((c) => customerIds.includes(c.id));
    const staff = await this.activeUsers(db, userIds.filter((id) => id !== p.userId.toLowerCase()));
    return { ok: true, staff, customers, maxParticipants: settings.groupCallMax };
  }

  /**
   * KHÁCH đang trong cuộc gọi mời thêm người (đường nội bộ). Khách phải là thành viên đang hoạt động (404); công ty bật gọi nhóm VÀ cho khách thêm người. Chỉ người của
   * CHÍNH hội thoại: khách khác đang hoạt động, nhân viên khách đã thấy (phụ trách, thành viên, người đã nhắn trong hội thoại).
   */
  async customerAddCheck(tenantId: string, customerId: string, conversationId: string, userIds: readonly string[], customerIds: readonly string[]): Promise<ConnectCallAddCheckResponse> {
    if (await this.isPersonalTenant(tenantId)) return this.personalAddCheck(tenantId, customerId.toLowerCase(), conversationId, customerIds);
    const db = await this.databases.pool(tenantId);
    const conversation = await this.customerConversation(db, customerId, conversationId);
    const settings = await readCallSettings(db);
    if (!settings.groupCallsEnabled) return { ok: false, reason: 'not_supported', message: 'Doanh nghiệp chưa bật gọi nhóm.' };
    if (!settings.customerAddPeople) return { ok: false, reason: 'forbidden', message: 'Doanh nghiệp chưa cho khách thêm người vào cuộc gọi.' };
    const customers = (await this.activeCustomersOf(db, conversation.id)).filter((c) => c.id !== customerId && customerIds.includes(c.id));
    const visible = await this.staffVisibleToCustomer(db, conversation);
    const staff = await this.activeUsers(db, userIds.filter((id) => visible.has(id)));
    return { ok: true, staff, customers, maxParticipants: settings.groupCallMax };
  }

  /** Danh sách "👥 Thêm người" của NHÂN VIÊN: khách của hội thoại, thành viên nhân viên, và (khi gõ từ 2 ký tự) nhân viên đang hoạt động của công ty. */
  async staffCandidates(p: StaffPrincipal, conversationId: string, q?: string): Promise<ConnectCallCandidates> {
    const { viewer } = await this.staff.chatFor(p);
    const access = await this.chat.access(p.tenantId, viewer, conversationId);
    const db = await this.databases.pool(p.tenantId);
    const settings = await readCallSettings(db);
    if (!settings.groupCallsEnabled) return { enabled: false, maxParticipants: 2, staff: [], customers: [] };
    const customers = await this.activeCustomersOf(db, access.conversation.id);
    const memberIds = (await this.activeStaffMembers(db, access.conversation.id)).filter((id) => id !== p.userId.toLowerCase());
    const members = await this.activeUsers(db, memberIds);
    const term = typeof q === 'string' ? q.trim().slice(0, 60) : '';
    const others =
      term.length >= 2
        ? (
            await db.query<{ id: string; name: string }>(
              `SELECT id::text AS id, coalesce(nullif(btrim(full_name), ''), email, 'Nhân viên') AS name FROM core_schema.users
                WHERE status = 'active' AND is_active = true AND id <> $1 AND NOT (id = ANY($2::uuid[]))
                  AND (full_name ILIKE '%' || $3 || '%' OR email ILIKE '%' || $3 || '%')
                ORDER BY full_name NULLS LAST LIMIT 20`,
              [p.userId, memberIds, term.replace(/[%_\\]/g, (c) => `\\${c}`)],
            )
          ).rows.map((r: { id: string; name: string }) => ({ id: r.id.toLowerCase(), name: r.name }))
        : [];
    const staff = [...members.map((m) => candidate('staff', m, true)), ...others.map((m: { id: string; name: string }) => candidate('staff', m, false))];
    return { enabled: true, maxParticipants: settings.groupCallMax, staff, customers: customers.map((c) => candidate('customer', c, true)) };
  }

  /** Danh sách "👥 Thêm người" của KHÁCH: khách khác của hội thoại và nhân viên khách đã thấy. Không lộ nhân viên nào khác. */
  async customerCandidates(tenantId: string, customerId: string, conversationId: string): Promise<ConnectCallCandidates> {
    if (await this.isPersonalTenant(tenantId)) return this.personalCandidates(tenantId, customerId.toLowerCase(), conversationId);
    const db = await this.databases.pool(tenantId);
    const conversation = await this.customerConversation(db, customerId, conversationId);
    const settings = await readCallSettings(db);
    if (!settings.groupCallsEnabled || !settings.customerAddPeople) return { enabled: false, maxParticipants: 2, staff: [], customers: [] };
    const customers = (await this.activeCustomersOf(db, conversation.id)).filter((c) => c.id !== customerId);
    const staff = await this.activeUsers(db, [...(await this.staffVisibleToCustomer(db, conversation))]);
    return {
      enabled: true,
      maxParticipants: settings.groupCallMax,
      // Bản của khách: không có chức danh/đơn vị của nhân viên.
      staff: staff.map((s) => ({ ...candidate('staff', s, true), subtitle: null })),
      customers: customers.map((c) => ({ ...candidate('customer', c, true), subtitle: null })),
    };
  }

  /** Hội thoại của khách (đang là thành viên, chưa giải tán); không thì 404 chung. */
  private async customerConversation(db: store.Db, customerId: string, conversationId: string): Promise<store.ConversationRow> {
    const id = requireUuid(conversationId, 'Mã hội thoại');
    const conversation = await store.conversationById(db, id);
    if (!conversation || conversation.dissolved_at || !(await store.isParticipant(db, id, 'customer', customerId))) throw new NotFoundException('Không tìm thấy hội thoại.');
    return conversation;
  }

  /** Khách đã tắt "Nhận cuộc gọi đến" (thiết bị mặc định của khách, bảng 0078; chưa có bảng = không ai tắt). */
  private async ringOff(db: store.Db, customerIds: readonly string[]): Promise<Set<string>> {
    if (customerIds.length === 0 || !(await goiHopTablesReady(db))) return new Set();
    const rows = (
      await db.query<{ customer_id: string }>(`SELECT customer_id::text AS customer_id FROM connect_schema.customer_call_prefs WHERE customer_id = ANY($1::uuid[]) AND ring_enabled = false`, [customerIds])
    ).rows;
    return new Set(rows.map((r: { customer_id: string }) => r.customer_id.toLowerCase()));
  }

  /** Khách đang hoạt động (đã vào, không bị chặn/rời) của hội thoại, theo thứ tự vào. */
  private async activeCustomersOf(db: store.Db, conversationId: string): Promise<{ id: string; name: string }[]> {
    const rows = (
      await db.query<{ id: string; display_name: string }>(
        `SELECT ca.id::text AS id, ca.display_name FROM connect_schema.participants p
           JOIN connect_schema.customer_accounts ca ON ca.id = p.participant_id
          WHERE p.conversation_id = $1 AND p.participant_type = 'customer' AND p.left_at IS NULL AND ca.status = 'active' AND ca.joined_at IS NOT NULL
          ORDER BY p.joined_at LIMIT 100`,
        [conversationId],
      )
    ).rows;
    return rows.map((r: { id: string; display_name: string }) => ({ id: r.id.toLowerCase(), name: r.display_name }));
  }

  /** Nhân viên thành viên (chưa rời) của hội thoại. */
  private async activeStaffMembers(db: store.Db, conversationId: string): Promise<string[]> {
    return (await store.activeParticipants(db, conversationId)).filter((m) => m.participant_type === 'staff').map((m) => m.participant_id.toLowerCase());
  }

  /** Người dùng đang hoạt động trong danh sách (kèm tên). */
  private async activeUsers(db: store.Db, ids: readonly string[]): Promise<{ id: string; name: string }[]> {
    const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
    if (unique.length === 0) return [];
    const rows = (
      await db.query<{ id: string; name: string }>(
        `SELECT id::text AS id, coalesce(nullif(btrim(full_name), ''), email, 'Nhân viên') AS name FROM core_schema.users WHERE id = ANY($1::uuid[]) AND status = 'active' AND is_active = true`,
        [unique],
      )
    ).rows;
    const byId = new Map<string, string>(rows.map((r: { id: string; name: string }) => [r.id.toLowerCase(), r.name]));
    return unique.filter((id) => byId.has(id)).map((id) => ({ id, name: byId.get(id)! }));
  }

  /** Nhân viên khách đã thấy trong hội thoại: người phụ trách / chủ hội thoại riêng, thành viên nhân viên, người đã nhắn. */
  private async staffVisibleToCustomer(db: store.Db, conversation: store.ConversationRow): Promise<Set<string>> {
    const senders = (
      await db.query<{ sender_id: string }>(
        `SELECT DISTINCT sender_id::text AS sender_id FROM connect_schema.messages WHERE conversation_id = $1 AND sender_type = 'staff' AND sender_id IS NOT NULL LIMIT 200`,
        [conversation.id],
      )
    ).rows.map((r: { sender_id: string }) => r.sender_id.toLowerCase());
    const members = await this.activeStaffMembers(db, conversation.id);
    return new Set([...(conversation.peer_staff_id ? [conversation.peer_staff_id.toLowerCase()] : []), ...(conversation.assigned_user_id ? [conversation.assigned_user_id.toLowerCase()] : []), ...members, ...senders]);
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

function candidate(type: 'staff' | 'customer', person: { id: string; name: string }, member: boolean): ConnectCallCandidate {
  return { type, id: person.id, name: person.name, subtitle: null, member };
}

/**
 * Dựng "ai gọi được ai" cho một cuộc gọi VÙNG CÁ NHÂN (thuần logic, kiểm thử được không cần DB). Luôn trả dạng `group` (để realtime-api đổ chuông KHÁCH): khách đổ
 * chuông = mọi thành viên đang hoạt động trừ người đã tắt "Nhận cuộc gọi đến"; người gọi luôn giữ (dù họ tự tắt chuông). Trần số người theo `callMax` của vùng cá nhân.
 * `staffIds` luôn rỗng (vùng cá nhân không có nhân viên). `isDirect`: chat 1-1 bạn bè (vẫn dạng group 2 người để đổ chuông bạn kia).
 */
export function buildPersonalCallTarget(params: {
  readonly members: readonly { readonly id: string; readonly name: string }[];
  readonly ringOff: ReadonlySet<string>;
  readonly callerId: string;
  readonly tenantCode: string;
  readonly isDirect: boolean;
  readonly conversationTitle: string | null;
  readonly callMax: number;
}): ConnectCallTargetResponse {
  const callerId = params.callerId.toLowerCase();
  const members = params.members.map((c) => ({ id: c.id.toLowerCase(), name: c.name }));
  const caller = members.find((c) => c.id === callerId);
  if (!caller) return { ok: false, reason: 'not_supported', message: 'Bạn không ở trong cuộc trò chuyện này.' };
  // Người gọi luôn giữ (kể cả khi tự tắt chuông); người khác đã tắt "Nhận cuộc gọi đến" thì không đổ chuông.
  const customers = members.filter((c) => c.id === callerId || !params.ringOff.has(c.id));
  const cap = Math.max(2, Math.min(50, Math.round(params.callMax) || 8));
  const title = params.isDirect ? null : params.conversationTitle;
  return {
    ok: true,
    personal: true,
    group: true,
    customerId: callerId,
    customerName: caller.name,
    tenantCode: params.tenantCode,
    businessName: title || CONNECT_PERSONAL_SPACE_NAME,
    staffIds: [],
    customers: customers.slice(0, cap),
    maxParticipants: cap,
    conversationTitle: title,
    staffNames: {},
  };
}
