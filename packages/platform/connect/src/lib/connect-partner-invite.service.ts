import {
  PARTNER_GROUP_INVITE_HOURS,
  PARTNER_GROUP_INVITE_MAX,
  partnerGroupInviteLink,
  type PartnerColleagueOption,
  type PartnerColleagueStatus,
  type PartnerGroupInviteBody,
  type PartnerGroupInviteOptions,
  type PartnerGroupInviteResponse,
} from '@enterprise-platform/contracts-connect';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { customerViewer } from './connect-customer.service.js';
import { directoryPeople } from './connect-customer-directory.js';
import type { ConnectDatabases } from './connect-deps.js';
import type { ConnectInviteGroups } from './connect-invite-groups.service.js';
import { writeStaffNotice } from './connect-invite-trace.js';
import { requireUuid } from './connect-messaging.js';
import type { OtpRequestContext } from './connect-otp.service.js';
import type { ConnectPartnerBridge, PartnerStaff } from './connect-partner.service.js';
import type { ConnectPlatformStore } from './connect-platform-store.js';
import * as store from './connect-store.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Hành động ghi ở `connect_schema.audit_logs` của doanh nghiệp B mỗi lần mời (đọc lại để biết ai "đã được mời"). */
export const PARTNER_GROUP_INVITE_AUDIT = 'group.erp-invite';
/** Số đồng nghiệp tối đa liệt kê (công ty lớn hơn thì người dùng tìm theo tên trong danh sách đã tải). */
const MAX_COLLEAGUES = 1000;
const missingTable = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: string }).code === '42P01';

/**
 * MỜI ĐỒNG NGHIỆP ERP VÀO NHÓM của doanh nghiệp mình đang là khách (cầu nối tài khoản ERP, docs/connect-tai-khoan-erp.md mục 3.5).
 *
 * Người dùng ERP công ty A là khách của doanh nghiệp B chọn đồng nghiệp trong danh bạ ERP của A. Máy chủ:
 *  1. dựng `CustomerPrincipal` ở B (như mọi route cầu nối) và kiểm quyền mời của nhóm bằng ĐÚNG luật link nhóm (`ConnectInviteGroups.createInviteLink`: trưởng/phó luôn
 *     được; thành viên thường khi nhóm bật `membersInvite` và người vào luôn phải chờ duyệt; giới hạn tốc độ `group-link`);
 *  2. tạo MỘT link nhóm có truy vết, hạn 7 ngày, số lượt = số người được mời; ghi `group.erp-invite` vào nhật ký Connect của B;
 *  3. báo chuông từng người được mời ở ERP A (`connect.staff.notice` kind `partner_group_invite`, mở trang nhận lời mời). Người được mời tự bấm nhận bằng tài khoản ERP
 *     của mình (`partner/join`), không ai bị thêm vào doanh nghiệp khác khi chưa đồng ý.
 * Trạng thái từng đồng nghiệp (đã trong nhóm / chờ duyệt / đã mời) đọc từ liên kết ERP (DB nền tảng) và DB của B; chỉ người là thành viên nhóm mới xem được.
 */
export class ConnectPartnerGroupInvites {
  constructor(
    private readonly bridge: Pick<ConnectPartnerBridge, 'principalFor'>,
    private readonly groups: Pick<ConnectInviteGroups, 'groupMeta' | 'createInviteLink'>,
    private readonly databases: Pick<ConnectDatabases, 'pool'>,
    private readonly platform: Pick<ConnectPlatformStore, 'tenantById'>,
    private readonly platformPool: Pick<Pool, 'query'>,
  ) {}

  /** Danh bạ đồng nghiệp (trừ chính mình) kèm trạng thái với nhóm. Không được mời thì danh sách rỗng (`canInvite` = false). */
  async options(staff: PartnerStaff, tenantCode: unknown, conversationId: unknown, context: OtpRequestContext): Promise<PartnerGroupInviteOptions> {
    const conversation = requireUuid(conversationId, 'Mã nhóm');
    const { principal, host, meta } = await this.group(staff, tenantCode, conversation, context);
    const company = await this.platform.tenantById(staff.tenantId);
    const base = {
      canInvite: meta.canInvite,
      requireApproval: !meta.canManage,
      groupTitle: await this.groupTitle(principal.tenantId, conversation),
      tenantName: host.name,
      companyName: company?.name ?? '',
    };
    if (!meta.canInvite) return { ...base, colleagues: [] };
    const own = await this.databases.pool(staff.tenantId);
    const ids = (await own.query<{ id: string }>(
      `SELECT id FROM core_schema.users WHERE status = 'active' AND is_active = true AND id <> $1::uuid ORDER BY full_name LIMIT ${MAX_COLLEAGUES}`,
      [staff.userId],
    )).rows.map((row) => row.id);
    const people = await directoryPeople(own, ids);
    const statuses = await this.statuses(staff.tenantId, principal.tenantId, conversation, ids);
    const colleagues: PartnerColleagueOption[] = people
      .map((person) => ({ userId: person.id, displayName: person.displayName, jobTitle: person.jobTitle, unitName: person.unitName, status: statuses.get(person.id.toLowerCase()) ?? 'available' }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName, 'vi'));
    return { ...base, colleagues };
  }

  /** Gửi lời mời. Người đã trong nhóm, đang chờ duyệt hay không còn hoạt động thì bỏ qua (`skipped`). */
  async invite(staff: PartnerStaff, body: PartnerGroupInviteBody, context: OtpRequestContext): Promise<PartnerGroupInviteResponse> {
    const conversation = requireUuid(body?.conversationId, 'Mã nhóm');
    const raw = Array.isArray(body?.userIds) ? body.userIds : [];
    const me = staff.userId.toLowerCase();
    const userIds = [...new Set(raw.filter((id): id is string => typeof id === 'string' && UUID.test(id)).map((id) => id.toLowerCase()))].filter((id) => id !== me);
    if (userIds.length === 0) throw new BadRequestException('Chọn ít nhất một đồng nghiệp.');
    if (userIds.length > PARTNER_GROUP_INVITE_MAX) throw new BadRequestException(`Mỗi lần mời tối đa ${PARTNER_GROUP_INVITE_MAX} người.`);
    const { principal, host, meta } = await this.group(staff, body?.tenantCode, conversation, context);
    if (!meta.canInvite) throw new ForbiddenException('Chỉ trưởng nhóm hoặc phó nhóm được mời người vào nhóm này.');

    const own = await this.databases.pool(staff.tenantId);
    const active = new Set((await own.query<{ id: string }>(
      `SELECT id FROM core_schema.users WHERE id = ANY($1::uuid[]) AND status = 'active' AND is_active = true`,
      [userIds],
    )).rows.map((row) => row.id.toLowerCase()));
    const statuses = await this.statuses(staff.tenantId, principal.tenantId, conversation, [...active]);
    const targets = userIds.filter((id) => active.has(id) && statuses.get(id) !== 'member' && statuses.get(id) !== 'pending');
    if (targets.length === 0) return { invited: 0, skipped: userIds.length, requireApproval: !meta.canManage, expiresAt: null };

    const viewer = customerViewer(principal);
    // Trưởng/phó mời thì vào thẳng; thành viên thường mời thì máy chủ luôn bắt duyệt (luật link nhóm).
    const created = await this.groups.createInviteLink(principal.tenantId, host.slug, viewer, conversation, {
      expiresInHours: PARTNER_GROUP_INVITE_HOURS,
      maxUses: targets.length,
      requireApproval: false,
    });
    const hostDb = await this.databases.pool(principal.tenantId);
    await store.audit(hostDb, {
      actorType: 'customer', actorId: viewer.id, action: PARTNER_GROUP_INVITE_AUDIT, targetType: 'conversation', targetId: conversation,
      detail: { partnerTenantId: staff.tenantId, inviterUserId: staff.userId, userIds: targets, invitationId: created.link.id },
    });
    const title = await this.groupTitle(principal.tenantId, conversation);
    await writeStaffNotice(own, staff.tenantId, {
      conversationId: conversation,
      kind: 'partner_group_invite',
      title: 'Lời mời vào nhóm',
      body: `${staff.displayName} mời bạn vào nhóm “${title}” của ${host.name}.`,
      actorName: staff.displayName,
      actorUserId: staff.userId,
      recipientUserIds: targets,
      recipientPermissions: [],
      deepLink: partnerGroupInviteLink(host.slug, created.code),
      sourceKey: created.link.id,
    });
    return { invited: targets.length, skipped: userIds.length - targets.length, requireApproval: created.link.requireApproval, expiresAt: created.link.expiresAt };
  }

  /** Principal ở B + quyền với nhóm (không là thành viên: 404 như mọi nhóm mình không tham gia; không phải nhóm: 409). */
  private async group(staff: PartnerStaff, tenantCode: unknown, conversationId: string, context: OtpRequestContext) {
    const principal = await this.bridge.principalFor(staff, tenantCode, context);
    const host = await this.platform.tenantById(principal.tenantId);
    if (!host) throw new NotFoundException('Không tìm thấy doanh nghiệp.');
    const meta = await this.groups.groupMeta(principal.tenantId, customerViewer(principal), conversationId);
    return { principal, host, meta };
  }

  private async groupTitle(tenantId: string, conversationId: string): Promise<string> {
    const db = await this.databases.pool(tenantId);
    const row = (await db.query<{ title: string | null }>(`SELECT title FROM connect_schema.conversations WHERE id = $1`, [conversationId])).rows[0];
    return (row?.title ?? '').trim() || 'Nhóm';
  }

  /**
   * Trạng thái của từng người dùng ERP (công ty A) với nhóm của B: tài khoản khách ở B (liên kết ERP còn hiệu lực) đang trong nhóm → `member`, đang chờ duyệt vào nhóm →
   * `pending`; còn lời mời `group.erp-invite` dùng được (chưa thu hồi, chưa hết hạn, còn lượt) → `invited`. Không có trong kết quả = `available`.
   */
  async statuses(partnerTenantId: string, hostTenantId: string, conversationId: string, userIds: readonly string[]): Promise<Map<string, PartnerColleagueStatus>> {
    const out = new Map<string, PartnerColleagueStatus>();
    if (userIds.length === 0) return out;
    const wanted = new Set(userIds.map((id) => id.toLowerCase()));
    const db = await this.databases.pool(hostTenantId);

    try {
      const invites = await db.query<{ user_ids: unknown }>(
        `SELECT a.detail->'userIds' AS user_ids
           FROM connect_schema.audit_logs a
           JOIN connect_schema.customer_invitations i ON i.id::text = a.detail->>'invitationId'
          WHERE a.action = $1 AND a.target_id = $2::uuid AND a.detail->>'partnerTenantId' = $3 AND a.created_at > now() - interval '8 days'
            AND i.revoked_at IS NULL AND (i.expires_at IS NULL OR i.expires_at > now()) AND (i.max_uses IS NULL OR i.used_count < i.max_uses)`,
        [PARTNER_GROUP_INVITE_AUDIT, conversationId, partnerTenantId.toLowerCase()],
      );
      for (const row of invites.rows) {
        for (const id of Array.isArray(row.user_ids) ? row.user_ids : []) {
          if (typeof id === 'string' && wanted.has(id.toLowerCase())) out.set(id.toLowerCase(), 'invited');
        }
      }
    } catch (error) {
      if (!missingTable(error)) throw error;
    }

    let links: Array<{ user_id: string; account_id: string }> = [];
    try {
      links = (await this.platformPool.query<{ user_id: string; account_id: string }>(
        `SELECT l.user_id, it.customer_account_id AS account_id
           FROM connect_platform_schema.connect_identity_erp_links l
           JOIN connect_platform_schema.connect_identity_tenants it ON it.identity_id = l.identity_id AND it.tenant_id = $2::uuid AND it.status = 'active'
          WHERE l.tenant_id = $1::uuid AND l.revoked_at IS NULL AND l.user_id = ANY($3::uuid[])`,
        [partnerTenantId, hostTenantId, [...wanted]],
      )).rows;
    } catch (error) {
      if (!missingTable(error)) throw error;
    }
    if (links.length === 0) return out;
    const userOf = new Map(links.map((row) => [row.account_id.toLowerCase(), row.user_id.toLowerCase()]));
    const accounts = [...userOf.keys()];
    const pending = await db.query<{ customer_id: string }>(
      `SELECT customer_id FROM connect_schema.group_join_requests WHERE conversation_id = $1 AND customer_id = ANY($2::uuid[])`,
      [conversationId, accounts],
    );
    for (const row of pending.rows) {
      const user = userOf.get(row.customer_id.toLowerCase());
      if (user) out.set(user, 'pending');
    }
    const members = await db.query<{ participant_id: string }>(
      `SELECT participant_id FROM connect_schema.participants
        WHERE conversation_id = $1 AND participant_type = 'customer' AND left_at IS NULL AND participant_id = ANY($2::uuid[])`,
      [conversationId, accounts],
    );
    for (const row of members.rows) {
      const user = userOf.get(row.participant_id.toLowerCase());
      if (user) out.set(user, 'member');
    }
    return out;
  }
}
