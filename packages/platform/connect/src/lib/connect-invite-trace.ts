import {
  CONNECT_STAFF_NOTICE_EVENT,
  CONNECT_SOURCE,
  normalizePortalPermissions,
  type ConnectInviteVia,
  type ConnectInviterRef,
  type ConnectMemberTree,
  type ConnectPortalPermission,
  type ConnectStaffNoticePayload,
  type ConnectTreeMember,
  type ConnectTreePending,
} from '@enterprise-platform/contracts-connect';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import { randomUUID } from 'node:crypto';
import { writeChanged, writeNotice } from './connect-events.js';
import { sealOutboxEnvelopeFor } from '@enterprise-platform/platform-chat/message-crypto';
import * as store from './connect-store.js';

/**
 * LƯU VẾT NGƯỜI MỜI ("Có người mời → Lưu vết", mẫu màn 20, 24) và các móc nối vào luồng vào doanh nghiệp/nhóm của phần W3.
 * Phần THUẦN (cây người mời, gỡ cả nhánh, chuỗi người mời, tập con quyền) không phụ thuộc CSDL nào: nhóm cá nhân (phần W7) dùng lại nguyên vẹn với kho riêng.
 * Phần CSDL đọc cột của migration 0075 qua `to_jsonb` để DB chưa chạy migration vẫn chạy (khi đó không ghi vết, không lỗi).
 */

/* ----------------------------------------- Phần thuần ----------------------------------------- */

/** Khoá một người trong nhóm (nhân viên và khách đều là UUID nhưng khác không gian). */
export const memberKey = (type: string, id: string): string => `${type}:${id.toLowerCase()}`;

/** Quyền yêu cầu cấp cho người được mời có nằm trong quyền của người mời không (cả hai đều chuẩn hoá: luôn có `chat`, duyệt chứng từ kéo theo xem đơn). */
export function permissionSubset(requested: unknown, held: unknown): { ok: boolean; granted: ConnectPortalPermission[]; extra: ConnectPortalPermission[] } {
  const granted = normalizePortalPermissions(requested);
  const mine = new Set(normalizePortalPermissions(held));
  const extra = granted.filter((p) => !mine.has(p));
  return { ok: extra.length === 0, granted, extra };
}

export interface TraceMember {
  readonly type: 'staff' | 'customer';
  readonly id: string;
  readonly displayName: string;
  readonly role: 'owner' | 'deputy' | 'member';
  readonly joinedAt: string | null;
  readonly invitedBy: { readonly kind: ConnectInviterRef['kind']; readonly id: string | null } | null;
  readonly via: ConnectInviteVia | null;
}

/** Người mời của một thành viên dạng khoá (QR công ty không có khoá thành viên). */
const inviterKeyOf = (member: Pick<TraceMember, 'invitedBy'>): string | null =>
  member.invitedBy && member.invitedBy.id && (member.invitedBy.kind === 'staff' || member.invitedBy.kind === 'customer') ? memberKey(member.invitedBy.kind, member.invitedBy.id) : null;

/**
 * "Gỡ cả nhánh người họ mời": mọi thành viên (đang trong nhóm) mà chuỗi người mời dẫn về `rootKey`, đệ quy, không gồm chính `rootKey`. Chống vòng lặp dữ liệu lỗi.
 */
export function branchOf(rootKey: string, members: readonly Pick<TraceMember, 'type' | 'id' | 'invitedBy'>[]): string[] {
  const children = new Map<string, string[]>();
  for (const m of members) {
    const parent = inviterKeyOf(m);
    if (!parent) continue;
    const list = children.get(parent) ?? [];
    list.push(memberKey(m.type, m.id));
    children.set(parent, list);
  }
  const out: string[] = [];
  const seen = new Set<string>([rootKey]);
  const queue = [rootKey];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const child of children.get(current) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      out.push(child);
      queue.push(child);
    }
  }
  return out;
}

/** Chuỗi người mời từ một thành viên ngược lên (gần nhất trước), tối đa `max` bậc; dừng ở QR công ty / người không rõ / vòng lặp. */
export function inviterChain(startKey: string, members: readonly TraceMember[], names: (kind: ConnectInviterRef['kind'], id: string | null) => string, max = 10): ConnectInviterRef[] {
  const byKey = new Map(members.map((m) => [memberKey(m.type, m.id), m]));
  const chain: ConnectInviterRef[] = [];
  const seen = new Set<string>([startKey]);
  let current = byKey.get(startKey) ?? null;
  while (current?.invitedBy && chain.length < max) {
    const by = current.invitedBy;
    chain.push({ kind: by.kind, id: by.id, name: names(by.kind, by.id) });
    const next = by.id && (by.kind === 'staff' || by.kind === 'customer') ? memberKey(by.kind, by.id) : null;
    if (!next || seen.has(next)) break;
    seen.add(next);
    current = byKey.get(next) ?? null;
  }
  return chain;
}

/**
 * Dựng "Thành viên (n)" và cây người mời (màn 24): người sáng lập ở đầu, rồi từng nhóm "Do X mời (n)" theo thứ tự người mời vào nhóm, cuối là người không rõ người mời.
 * `names(kind, id)` trả tên người mời kể cả khi người đó đã rời nhóm.
 */
export function buildMemberTree(input: {
  readonly members: readonly TraceMember[];
  readonly founder: { readonly type: 'staff' | 'customer'; readonly id: string } | null;
  readonly pending: ReadonlyArray<Omit<ConnectTreePending, 'invitedBy'> & { readonly invitedBy: { readonly kind: ConnectInviterRef['kind']; readonly id: string | null } | null }>;
  readonly names: (kind: ConnectInviterRef['kind'], id: string | null) => string;
  readonly canManage: boolean;
}): ConnectMemberTree {
  const founderKey = input.founder ? memberKey(input.founder.type, input.founder.id) : null;
  const invitedCount = new Map<string, number>();
  for (const m of input.members) {
    const parent = inviterKeyOf(m);
    if (parent) invitedCount.set(parent, (invitedCount.get(parent) ?? 0) + 1);
  }
  const toNode = (m: TraceMember): ConnectTreeMember => ({
    id: m.id,
    type: m.type,
    displayName: m.displayName,
    role: m.role,
    founder: memberKey(m.type, m.id) === founderKey,
    invitedBy: m.invitedBy ? { kind: m.invitedBy.kind, id: m.invitedBy.id, name: input.names(m.invitedBy.kind, m.invitedBy.id) } : null,
    via: m.via,
    joinedAt: m.joinedAt,
    invitedCount: invitedCount.get(memberKey(m.type, m.id)) ?? 0,
  });
  let founder: ConnectTreeMember | null = null;
  const groups = new Map<string, { inviter: ConnectInviterRef; members: ConnectTreeMember[]; order: number }>();
  const others: ConnectTreeMember[] = [];
  const joinOrder = new Map(input.members.map((m, index) => [memberKey(m.type, m.id), index]));
  for (const m of input.members) {
    const node = toNode(m);
    if (node.founder) {
      founder = node;
      continue;
    }
    const by = m.invitedBy;
    if (!by) {
      others.push(node);
      continue;
    }
    const key = by.id ? memberKey(by.kind === 'company_link' ? 'company_link' : by.kind, by.id) : `${by.kind}:-`;
    const group = groups.get(key) ?? { inviter: { kind: by.kind, id: by.id, name: input.names(by.kind, by.id) }, members: [], order: key === founderKey ? -1 : (joinOrder.get(key) ?? Number.MAX_SAFE_INTEGER) };
    group.members.push(node);
    groups.set(key, group);
  }
  return {
    total: input.members.length,
    founder,
    groups: [...groups.values()].sort((a, b) => a.order - b.order).map(({ inviter, members }) => ({ inviter, members })),
    others,
    pending: input.canManage
      ? input.pending.map((p) => ({
          customerId: p.customerId,
          displayName: p.displayName,
          invitedBy: p.invitedBy ? { kind: p.invitedBy.kind, id: p.invitedBy.id, name: input.names(p.invitedBy.kind, p.invitedBy.id) } : null,
          via: p.via,
          requestedAt: p.requestedAt,
        }))
      : [],
    canManage: input.canManage,
  };
}

/* ----------------------------------------- Phần CSDL ----------------------------------------- */

const READY_TTL_MS = 60_000;
const readyCache = new WeakMap<object, Map<string, { ready: boolean; at: number }>>();

/**
 * DB tenant đã có cột/bảng của 0075 chưa (đọc danh mục, không làm hỏng giao dịch). Nhớ theo pool/client trong một phút; đã có thì nhớ mãi.
 * Dùng `connect_schema.<bảng>.<cột>` hoặc chỉ `<bảng>`.
 */
export async function schemaReady(db: store.Db, table: string, column?: string): Promise<boolean> {
  const key = `${table}.${column ?? ''}`;
  const cache = readyCache.get(db as object) ?? new Map<string, { ready: boolean; at: number }>();
  readyCache.set(db as object, cache);
  const known = cache.get(key);
  if (known && (known.ready || Date.now() - known.at < READY_TTL_MS)) return known.ready;
  const ready = column
    ? await store.hasColumn(db, table, column)
    : Boolean((await db.query<{ r: string | null }>(`SELECT to_regclass($1)::text AS r`, [`connect_schema.${table}`])).rows[0]?.r);
  cache.set(key, { ready, at: Date.now() });
  return ready;
}

/** Cột thêm của tài khoản khách (0071) đọc an toàn. */
export interface AccountExtras {
  readonly id: string;
  readonly displayName: string;
  readonly status: string;
  readonly joinedAt: string | null;
  readonly portalPermissions: ConnectPortalPermission[];
  readonly crmCustomerId: string | null;
  readonly createdViaInvitationId: string | null;
}

export async function accountExtras(db: store.Db, accountId: string): Promise<AccountExtras | null> {
  const row = (await db.query<{ row: Record<string, unknown> }>(`SELECT to_jsonb(a) AS row FROM connect_schema.customer_accounts a WHERE a.id = $1`, [accountId])).rows[0]?.row;
  if (!row) return null;
  return {
    id: String(row.id),
    displayName: String(row.display_name ?? 'Khách'),
    status: String(row.status ?? 'active'),
    joinedAt: typeof row.joined_at === 'string' ? row.joined_at : null,
    portalPermissions: normalizePortalPermissions(row.portal_permissions ?? ['chat']),
    crmCustomerId: typeof row.crm_customer_id === 'string' ? row.crm_customer_id : null,
    createdViaInvitationId: typeof row.created_via_invitation_id === 'string' ? row.created_via_invitation_id : null,
  };
}

/** Phần thêm của lời mời đọc an toàn (quyền cổng, khách hàng CRM). */
export async function invitationExtras(db: store.Db, invitationId: string): Promise<{ portalPermissions: ConnectPortalPermission[]; crmCustomerId: string | null; requiresApproval: boolean; createdByType: 'staff' | 'customer'; createdBy: string | null } | null> {
  const row = (await db.query<{ row: Record<string, unknown> }>(`SELECT to_jsonb(i) AS row FROM connect_schema.customer_invitations i WHERE i.id = $1`, [invitationId])).rows[0]?.row;
  if (!row) return null;
  return {
    portalPermissions: normalizePortalPermissions(row.portal_permissions ?? ['chat']),
    crmCustomerId: typeof row.crm_customer_id === 'string' ? row.crm_customer_id : null,
    requiresApproval: row.requires_approval === true,
    createdByType: row.created_by_type === 'customer' ? 'customer' : 'staff',
    createdBy: typeof row.created_by === 'string' ? row.created_by : null,
  };
}

/** Người mời ghi theo lời mời: nhân viên / khách tạo lời mời; link chung (QR công ty) thì là QR công ty. */
export function inviterOfInvitation(invitation: Pick<store.InvitationRow, 'shared' | 'created_by' | 'created_by_type'>): { kind: ConnectInviterRef['kind']; id: string | null } {
  if (invitation.shared) return { kind: 'company_link', id: null };
  return { kind: invitation.created_by_type === 'customer' ? 'customer' : 'staff', id: invitation.created_by };
}

/** Ghi lối vào (qr/link/code) cho lượt dùng lời mời vừa ghi (0075). */
export async function recordRedemptionVia(db: store.Db, invitationId: string, accountId: string, via: 'link' | 'qr' | 'code'): Promise<void> {
  if (!(await schemaReady(db, 'invitation_redemptions', 'via'))) return;
  await db.query(`UPDATE connect_schema.invitation_redemptions SET via = $3 WHERE invitation_id = $1 AND account_id = $2 AND via IS NULL`, [invitationId, accountId, via]);
}

/** Ghi người mời cho một thành viên nhóm (chỉ khi chưa có vết, để vào lại nhóm không đè vết cũ). */
export async function recordMemberTrace(db: store.Db, conversationId: string, member: { type: 'staff' | 'customer'; id: string }, trace: { kind: ConnectInviterRef['kind']; id: string | null; via: ConnectInviteVia; invitationId?: string | null }): Promise<void> {
  if (!(await schemaReady(db, 'participants', 'invited_by_type'))) return;
  await db.query(
    `UPDATE connect_schema.participants SET invited_by_type = $4, invited_by_id = $5, invited_via = $6, invitation_id = $7
      WHERE conversation_id = $1 AND participant_type = $2 AND participant_id = $3 AND invited_by_type IS NULL`,
    [conversationId, member.type, member.id, trace.kind, trace.id, trace.via, trace.invitationId ?? null],
  );
}

/** Ghi người mời cho một yêu cầu vào nhóm đang chờ duyệt (để hiện "Chờ duyệt: … Mời bởi …"). */
export async function recordJoinRequestTrace(db: store.Db, conversationId: string, customerId: string, invitation: Pick<store.InvitationRow, 'id' | 'shared' | 'created_by' | 'created_by_type'>, via: 'link' | 'qr' | 'code'): Promise<void> {
  if (!(await schemaReady(db, 'group_join_requests', 'invited_by_type'))) return;
  const by = inviterOfInvitation(invitation);
  await db.query(
    `UPDATE connect_schema.group_join_requests SET invitation_id = $3, invited_by_type = $4, invited_by_id = $5, invited_via = $6 WHERE conversation_id = $1 AND customer_id = $2`,
    [conversationId, customerId, invitation.id, by.kind, by.id, via],
  );
}

/** Vết trên một yêu cầu vào nhóm (đọc trước khi duyệt để chép sang thành viên). */
export function traceFromJoinRequest(row: Record<string, unknown> | null | undefined): { kind: ConnectInviterRef['kind']; id: string | null; via: ConnectInviteVia; invitationId: string | null } | null {
  if (!row || (row.invited_by_type !== 'staff' && row.invited_by_type !== 'customer' && row.invited_by_type !== 'company_link')) return null;
  const via = row.invited_via === 'qr' || row.invited_via === 'code' ? row.invited_via : 'link';
  return { kind: row.invited_by_type, id: typeof row.invited_by_id === 'string' ? row.invited_by_id : null, via, invitationId: typeof row.invitation_id === 'string' ? row.invitation_id : null };
}

/** Thiết lập thêm của nhóm nằm trong `group_settings` (jsonb): ẩn lịch sử với người mới, lưu trữ khi đóng đơn, thành viên tạo link mời. */
export function groupExtraSettings(groupSettings: unknown): { hideHistoryForNew: boolean; archiveOnOrderClose: boolean; membersInvite: boolean } {
  const raw = (typeof groupSettings === 'object' && groupSettings !== null ? groupSettings : {}) as Record<string, unknown>;
  return { hideHistoryForNew: raw.hideHistoryForNew === true, archiveOnOrderClose: raw.archiveOnOrderClose === true, membersInvite: raw.membersInvite === true };
}

/**
 * Sau khi THÊM THẲNG thành viên vào nhóm (nhân viên tạo/sửa nhóm, khách tạo nhóm): ghi vết người thêm và áp "ẩn lịch sử cũ với người mới" cho khách mới vào.
 * Dùng chung cho mọi đường thêm người để luật giống nhau.
 */
export async function afterMembersAdded(
  db: store.Db,
  conversation: Pick<store.ConversationRow, 'id' | 'group_settings'>,
  added: ReadonlyArray<{ type: 'staff' | 'customer'; id: string }>,
  by: { kind: 'staff' | 'customer'; id: string },
  options: { readonly applyHideHistory?: boolean } = {},
): Promise<void> {
  const hide = options.applyHideHistory !== false && groupExtraSettings(conversation.group_settings).hideHistoryForNew;
  for (const member of added) {
    if (member.type === by.kind && member.id === by.id) continue;
    await recordMemberTrace(db, conversation.id, member, { kind: by.kind, id: by.id, via: by.kind === 'staff' ? 'staff_added' : 'added' });
    // Chỉ người VỪA vào (mới hoặc vào lại): thêm trùng một người đang ở trong nhóm không được xoá lịch sử của họ.
    if (hide && member.type === 'customer') {
      const fresh = (await db.query<{ fresh: boolean }>(`SELECT joined_at >= now() - interval '2 minutes' AS fresh FROM connect_schema.participants WHERE conversation_id = $1 AND participant_type = 'customer' AND participant_id = $2 AND left_at IS NULL`, [conversation.id, member.id])).rows[0]?.fresh;
      if (fresh) await store.hideHistoryBeforeNow(db, conversation.id, member.id);
    }
  }
}

/** Ghi thông báo chuông cho NHÂN VIÊN (`connect.staff.notice`, catalog module chat). Không có người nhận nào thì bỏ qua. */
export async function writeStaffNotice(db: store.Db, tenantId: string, payload: ConnectStaffNoticePayload): Promise<void> {
  if (payload.recipientUserIds.length === 0 && payload.recipientPermissions.length === 0) return;
  const event = await sealOutboxEnvelopeFor(db, createIntegrationEvent({ id: randomUUID(), type: CONNECT_STAFF_NOTICE_EVENT, tenantId, source: CONNECT_SOURCE, correlationId: payload.conversationId, payload }));
  await db.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1, 'connect-conversation', $2, $3, 1, $4::jsonb, $5)`,
    [event.id, payload.conversationId, event.type, JSON.stringify(event), event.occurredAt],
  );
}

/** Hội thoại 1-1 chính và người phụ trách của một khách. */
export async function directOf(db: store.Db, customerId: string): Promise<{ id: string; assigned_user_id: string | null } | null> {
  return (await db.query<{ id: string; assigned_user_id: string | null }>(
    `SELECT id, assigned_user_id FROM connect_schema.conversations WHERE kind = 'direct' AND customer_id = $1 AND peer_staff_id IS NULL`,
    [customerId],
  )).rows[0] ?? null;
}

/** Cấp quyền cổng và liên kết CRM thừa hưởng cho tài khoản (chỉ khi DB có cột 0071; không đè liên kết CRM đã có). */
export async function grantColleagueAccess(db: store.Db, accountId: string, grant: { permissions: readonly ConnectPortalPermission[]; crmCustomerId: string | null }): Promise<void> {
  if (!(await schemaReady(db, 'customer_accounts', 'portal_permissions'))) return;
  await db.query(
    `UPDATE connect_schema.customer_accounts SET portal_permissions = $2::text[], crm_customer_id = coalesce(crm_customer_id, $3::uuid), updated_at = now() WHERE id = $1`,
    [accountId, [...grant.permissions], grant.crmCustomerId],
  );
}

/**
 * MÓC NỐI vào luồng vào doanh nghiệp bằng lời mời ĐỒNG NGHIỆP (màn 5). Gọi trong CÙNG giao dịch, NGAY sau khi tài khoản được tạo/nhận và đã ghi lượt dùng lời mời,
 * TRƯỚC khi tạo hội thoại 1-1 chính (`ensureDirectConversation`).
 *  - Chỉ áp cho tài khoản MỚI: người đã có tài khoản ở doanh nghiệp này dùng link đồng nghiệp không được thêm quyền hay đổi công ty CRM.
 *  - Ghi một dòng `colleague_requests` (vết: ai mời, qua đâu, quyền, khách hàng CRM của người mời).
 *  - Lời mời bật "Duyệt trước khi vào": trả `pending = true` → bên gọi KHÔNG tạo hội thoại 1-1, không gửi tin chào; người mời (và nhân viên phụ trách) được báo để duyệt.
 *  - Không cần duyệt: cấp quyền + liên kết CRM ngay.
 * Bên gọi: `ConnectAuthService.startGuest`, `joinTenant` (và luồng đăng ký tài khoản dùng chung của phần W0 khi gộp).
 */
export async function applyColleagueInvitation(
  db: store.Db,
  tenantId: string,
  invitation: store.InvitationRow,
  accountId: string,
  options: { readonly via: 'link' | 'qr' | 'code'; readonly newAccount: boolean },
): Promise<{ pending: boolean }> {
  await recordRedemptionVia(db, invitation.id, accountId, options.via);
  if (invitation.kind !== 'colleague' || !options.newAccount) return { pending: false };
  if (!(await schemaReady(db, 'colleague_requests'))) return { pending: false };
  const extras = await invitationExtras(db, invitation.id);
  const inviterType = invitation.created_by_type === 'customer' ? 'customer' : 'staff';
  const inviterId = invitation.created_by as string;
  const pending = Boolean(extras?.requiresApproval || invitation.requires_approval);
  const permissions = extras?.portalPermissions ?? ['chat'];
  // Khách hàng CRM thừa hưởng: của lời mời (lấy từ người mời lúc tạo), không có thì của chính người mời hiện tại.
  const inviter = inviterType === 'customer' ? await accountExtras(db, inviterId) : null;
  const crmCustomerId = extras?.crmCustomerId ?? inviter?.crmCustomerId ?? null;
  await db.query(
    `INSERT INTO connect_schema.colleague_requests (invitation_id, account_id, inviter_type, inviter_id, via, permissions, crm_customer_id, status, decided_at)
     VALUES ($1, $2, $3, $4, $5, $6::text[], $7, $8::text, CASE WHEN $8::text = 'approved' THEN now() END) ON CONFLICT (account_id) DO NOTHING`,
    [invitation.id, accountId, inviterType, inviterId, options.via, permissions, crmCustomerId, pending ? 'pending' : 'approved'],
  );
  await store.audit(db, { actorType: 'customer', actorId: accountId, action: pending ? 'colleague.request' : 'colleague.join', targetType: 'invitation', targetId: invitation.id, detail: { inviterType, inviterId, via: options.via, permissions } });
  if (!pending) {
    await grantColleagueAccess(db, accountId, { permissions, crmCustomerId });
    return { pending: false };
  }
  const account = await accountExtras(db, accountId);
  const name = account?.displayName ?? 'Khách';
  if (inviterType === 'customer') {
    const inviterDirect = await directOf(db, inviterId);
    if (inviterDirect) {
      await writeNotice(db, tenantId, { conversationId: inviterDirect.id, kind: 'invite', actorName: name, groupTitle: null, text: `${name} xin vào kênh bằng link mời của bạn. Vào "Mời đồng nghiệp" để duyệt.`.slice(0, 200), customerRecipientIds: [inviterId] });
      await writeChanged(db, tenantId, { conversationId: inviterDirect.id, change: 'members', actorType: 'customer', actorId: accountId, customerRecipientIds: [inviterId] });
    }
    // Nhân viên phụ trách người mời cũng duyệt được: báo chuông.
    const owner = inviterDirect?.assigned_user_id ?? null;
    await writeStaffNotice(db, tenantId, {
      conversationId: inviterDirect?.id ?? invitation.id, kind: 'colleague_request', title: 'Đồng nghiệp của khách chờ duyệt',
      body: `${name} xin vào bằng link mời của ${inviter?.displayName ?? 'khách'}.`, actorName: name, actorUserId: null,
      recipientUserIds: owner ? [owner] : [], recipientPermissions: owner ? [] : ['connect.inbox.shared'], deepLink: `/connect/${inviterDirect?.id ?? ''}`, sourceKey: `colleague:${accountId}`,
    });
  } else {
    await writeStaffNotice(db, tenantId, {
      conversationId: invitation.id, kind: 'colleague_request', title: 'Khách mới chờ duyệt', body: `${name} xin vào bằng link mời của bạn.`, actorName: name, actorUserId: null,
      recipientUserIds: [inviterId], recipientPermissions: [], deepLink: '/customers', sourceKey: `colleague:${accountId}`,
    });
  }
  return { pending: true };
}

/** Khách đang chờ duyệt vào doanh nghiệp (lời mời đồng nghiệp): mọi thao tác tạo nhóm/mời người bị chặn. */
export async function colleaguePending(db: store.Db, accountId: string): Promise<boolean> {
  if (!(await schemaReady(db, 'colleague_requests'))) return false;
  return ((await db.query(`SELECT 1 FROM connect_schema.colleague_requests WHERE account_id = $1 AND status = 'pending'`, [accountId])).rowCount ?? 0) > 0;
}

/** Tên người mời theo loại (nhân viên: họ tên; khách: tên trong doanh nghiệp; QR công ty). Gom truy vấn. */
export async function inviterNames(db: store.Db, refs: ReadonlyArray<{ kind: ConnectInviterRef['kind']; id: string | null }>): Promise<(kind: ConnectInviterRef['kind'], id: string | null) => string> {
  const staffIds = [...new Set(refs.filter((r) => r.kind === 'staff' && r.id).map((r) => r.id as string))];
  const customerIds = [...new Set(refs.filter((r) => r.kind === 'customer' && r.id).map((r) => r.id as string))];
  const staff = await store.staffNames(db, staffIds);
  const customers = new Map(
    customerIds.length === 0
      ? []
      : (await db.query<{ id: string; display_name: string }>(`SELECT id, display_name FROM connect_schema.customer_accounts WHERE id = ANY($1::uuid[])`, [customerIds])).rows.map((r) => [r.id, r.display_name] as [string, string]),
  );
  return (kind, id) => {
    if (kind === 'company_link') return 'QR công ty';
    if (!id) return kind === 'staff' ? 'Nhân viên' : 'Khách';
    return kind === 'staff' ? (staff.get(id) ?? 'Nhân viên') : (customers.get(id) ?? 'Khách');
  };
}
