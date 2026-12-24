import {
  CONNECT_CRM_PERMISSIONS,
  CONNECT_LINKED_DEFAULT_PERMISSIONS,
  CONNECT_PERMISSIONS,
  erpCardPreviewText,
  hasPortalPermission,
  isErpCardMessage,
  normalizePortalPermissions,
  orderKpis,
  type ConnectCrmContactOption,
  type ConnectCrmCustomerOption,
  type ConnectCrmDashboard,
  type ConnectCrmLinkView,
  type ConnectCrmSettings,
  type ConnectCrmSuggestion,
  type ConnectErpCard,
  type ConnectErpCardActionBody,
  type ConnectErpCardSource,
  type ConnectErpProfile,
  type ConnectErpRefSuggestion,
  type ConnectMessageSentPayload,
  type ConnectMessageView,
  type ConnectOrderChat,
  type ConnectOrderDetail,
  type ConnectOrderListResponse,
  type ConnectOrderSummary,
  type ConnectPaymentTermAck,
  type ConnectPortalPermission,
  type ConnectPromotionPrefs,
  type ConnectWorkspaceProjectOption,
  type SendConnectErpCardBody,
  type SetConnectCrmLinkBody,
} from '@enterprise-platform/contracts-connect';
import {
  applyProjectProgress,
  crmCustomerLabel,
  type CrmConnectDashboard,
  type CrmConnectProfile,
  type CrmPortalCardData,
  type CrmPortalCustomer,
  type CrmPortalOrderDetail,
  type CrmPortalOrderPage,
  type CrmPortalOrderSummary,
  type CrmPortalPhoneMatch,
  type CrmPortalPromotion,
  type CrmPortalRef,
  type SaveCrmOrderNoticeRequest,
} from '@enterprise-platform/contracts-integration';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { asActor, type ConnectChat, type Viewer } from './connect-chat.service.js';
import { CrmUnavailableError, type ConnectCrmPort, type StaffForward } from './connect-crm-client.js';
import * as crmStore from './connect-crm-store.js';
import type { ConnectDatabases, CustomerPrincipal } from './connect-deps.js';
import { buildCrmCard, cardClosed, mergeRefreshedCard, actionAllowed, statusChangeText, type ErpCardActionRegistry } from './connect-erp-cards.js';
import { writeChanged, writeMessageSent } from './connect-events.js';
import { isUuid, requireUuid } from './connect-messaging.js';
import type { ConnectOrderGroupArchiver } from './connect-order-groups.js';
import type { RateStore } from './connect-rate-limiter.js';
import { staffCan, staffHasAccess, type ConnectStaffService, type StaffPrincipal } from './connect-staff.service.js';
import * as store from './connect-store.js';

/** Nguồn thẻ khách được tự gửi: chỉ đơn và hợp đồng của chính mình. */
const CUSTOMER_CARD_SOURCES: readonly ConnectErpCardSource[] = ['crm.order', 'crm.contract'];
/** Nguồn thẻ nhân viên gửi được qua `erp-cards` (khuyến mãi gửi bằng `promotions`). */
const STAFF_CARD_SOURCES: readonly ConnectErpCardSource[] = ['crm.order', 'crm.contract', 'crm.payment_term', 'crm.warranty', 'crm.receivable_statement'];
/** Nguồn thẻ được quét làm mới (trạng thái ERP đổi → thẻ cập nhật, bot báo vào chat). */
const REFRESH_SOURCES: readonly ConnectErpCardSource[] = ['crm.order', 'crm.payment_term', 'crm.contract', 'crm.warranty'];
const NOTE_MAX = 1000;

/** Giới hạn của khách (theo tài khoản, qua Valkey như các thao tác khác của khách). */
const CUSTOMER_LIMITS = {
  card: { limit: 20, windowSeconds: 600 },
  action: { limit: 30, windowSeconds: 600 },
  refs: { limit: 120, windowSeconds: 60 },
  chat: { limit: 10, windowSeconds: 600 },
} as const;

const isCrmSource = (source: string): source is ConnectErpCardSource => source.startsWith('crm.');

function stripForCustomer<T extends CrmPortalOrderSummary>(summary: T): T {
  return { ...summary, projectId: null };
}

/**
 * Connect ↔ CRM (W4): gắn tài khoản khách với khách hàng CRM, tab "Đơn hàng" của khách, thẻ ERP trong chat (gửi, gõ `#`, bấm nút, làm mới khi trạng thái ERP
 * đổi), "Hồ sơ ERP" và bảng điều khiển của nhân viên. Mọi đọc dữ liệu CRM cho KHÁCH đi qua route nội bộ của Bán hàng KÈM mã khách hàng CRM của chính tài khoản
 * (không bao giờ từ tham số của khách); mọi đọc cho NHÂN VIÊN chuyển tiếp thẻ của chính người đó nên Bán hàng áp quyền và phạm vi thật.
 */
export class ConnectCrmService {
  /** Bản ghi đang làm mới / vừa làm mới (khoá `tenant:source:record` → lúc bắt đầu), chống gọi CRM dồn dập khi nhiều người cùng mở hội thoại. */
  private readonly refreshing = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly databases: ConnectDatabases,
    private readonly chat: ConnectChat,
    private readonly staff: ConnectStaffService,
    private readonly crm: ConnectCrmPort,
    private readonly rates: RateStore | null,
    readonly actions: ErpCardActionRegistry,
    private readonly archiver: ConnectOrderGroupArchiver,
    private readonly tenant: (tenantId: string) => Promise<{ slug: string; name: string } | null>,
    private readonly tenantIds: () => Promise<readonly string[]> = async () => [],
  ) {}

  /* ===================================================== Dùng chung ===================================================== */

  private async limit(kind: keyof typeof CUSTOMER_LIMITS, tenantId: string, accountId: string): Promise<void> {
    if (!this.rates) return;
    const rule = CUSTOMER_LIMITS[kind];
    const { count, ttlSeconds } = await this.rates.hit(`connect:crm:${kind}:${tenantId}:${accountId}`, rule.windowSeconds);
    if (count > rule.limit) throw new HttpException({ statusCode: HttpStatus.TOO_MANY_REQUESTS, message: `Bạn thao tác quá nhanh. Vui lòng thử lại sau ${Math.max(ttlSeconds, 1)} giây.` }, HttpStatus.TOO_MANY_REQUESTS);
  }

  private async tenantCode(tenantId: string): Promise<string | null> {
    return (await this.tenant(tenantId).catch(() => null))?.slug ?? null;
  }

  private async requireCrm(tenantId: string): Promise<void> {
    if (!(await this.crm.enabled(tenantId))) throw new CrmUnavailableError('Công ty chưa bật phân hệ Bán hàng (CRM).');
  }

  private async requireColumns(tenantId: string, relation: 'link' | 'cards'): Promise<store.Db> {
    const db = await this.databases.pool(tenantId);
    const ready = relation === 'link' ? await crmStore.hasConnectColumn(db, 'customer_accounts', 'crm_customer_id') : await crmStore.hasRelation(db, 'connect_schema.erp_card_actions');
    if (!ready) throw new ServiceUnavailableException('Cơ sở dữ liệu của công ty chưa được cập nhật cho tính năng này. Vui lòng thử lại sau khi cập nhật.');
    return db;
  }

  /** Tiến độ dự án Workspace (đọc thẳng, chỉ đọc; lỗi/chưa có bảng thì bỏ qua). */
  private async projectPercents(tenantId: string, ids: readonly (string | null)[]): Promise<Map<string, number>> {
    const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    const map = new Map<string, number>();
    if (wanted.length === 0) return map;
    const db = await this.databases.pool(tenantId);
    const rows = await db.query<{ id: string; progress_percent: number }>(`SELECT id, progress_percent FROM workspace_schema.projects WHERE id = ANY($1::uuid[])`, [wanted]).then((r) => r.rows).catch(() => []);
    for (const row of rows) map.set(row.id, Number(row.progress_percent));
    return map;
  }

  private async withProjects<T extends CrmPortalOrderSummary>(tenantId: string, orders: readonly T[]): Promise<T[]> {
    const percents = await this.projectPercents(tenantId, orders.map((order) => order.projectId));
    return orders.map((order) => (order.projectId && percents.has(order.projectId) ? applyProjectProgress(order, percents.get(order.projectId)) : order));
  }

  /* ===================================================== Gắn khách ↔ CRM ===================================================== */

  private canLink(p: StaffPrincipal): boolean {
    return staffHasAccess(p) && staffCan(p, CONNECT_CRM_PERMISSIONS.link);
  }

  private async visibleCustomer(p: StaffPrincipal, customerId: string): Promise<crmStore.AccountCrmRow> {
    await this.staff.requireAccess(p);
    const id = requireUuid(customerId, 'Mã khách');
    const db = await this.databases.pool(p.tenantId);
    const ctx = await this.chat.scope.context(p.tenantId, this.staff.scopeActor(p));
    if (!(await this.chat.scope.canSee(db, ctx, id))) throw new NotFoundException('Không tìm thấy khách.');
    const account = await crmStore.accountCrm(db, id);
    if (!account || account.status === 'deleted') throw new NotFoundException('Không tìm thấy khách.');
    return account;
  }

  /** Gợi ý theo SĐT của khách, CHỈ khách hàng CRM nằm trong phạm vi CRM của chính nhân viên (kiểm lại bằng thẻ chuyển tiếp). */
  private async suggestionsFor(tenantId: string, accountId: string, forward: StaffForward | null): Promise<ConnectCrmSuggestion[]> {
    if (!forward) return [];
    const db = await this.databases.pool(tenantId);
    const phone = await store.accountPhone(db, accountId).catch(() => '');
    if (!phone) return [];
    const result = await this.crm.internal<{ items: CrmPortalPhoneMatch[] }>(tenantId, 'customers/by-phone', { phone }).catch(() => ({ items: [] as CrmPortalPhoneMatch[] }));
    const visible = new Set(
      (await Promise.all([...new Set(result.items.map((m) => m.customerId))].map((id) => this.crm.staff<CrmPortalCustomer>(forward, `customers/${id}`).then((c) => c.id).catch(() => null)))).filter((id): id is string => Boolean(id)),
    );
    return result.items.filter((m) => visible.has(m.customerId)).map((m) => ({ crmCustomerId: m.customerId, crmCustomerCode: m.customerCode, crmCustomerName: m.customerName, crmContactId: m.contactId, crmContactName: m.contactName, matchedBy: m.matchedBy }));
  }

  /** Liên kết của khách (nhân viên xem): mã/tên khách hàng CRM đọc bằng thẻ của CHÍNH nhân viên; ngoài phạm vi CRM thì chỉ biết là đã gắn (không lộ tên). */
  async linkView(p: StaffPrincipal, customerId: string, forward: StaffForward | null = null): Promise<ConnectCrmLinkView> {
    const account = await this.visibleCustomer(p, customerId);
    const crmAvailable = await this.crm.enabled(p.tenantId);
    let link: ConnectCrmLinkView['link'] = null;
    if (account.crmCustomerId && crmAvailable) {
      const customer = forward ? await this.crm.staff<CrmPortalCustomer>(forward, `customers/${account.crmCustomerId}`).catch(() => null) : null;
      const contact = customer?.contacts.find((c) => c.id === account.crmContactId) ?? null;
      link = { crmCustomerId: account.crmCustomerId, crmCustomerCode: customer?.code ?? null, crmCustomerName: customer?.name ?? null, crmContactId: account.crmContactId, crmContactName: contact?.fullName ?? null };
    } else if (account.crmCustomerId) {
      link = { crmCustomerId: account.crmCustomerId, crmCustomerCode: null, crmCustomerName: null, crmContactId: account.crmContactId, crmContactName: null };
    }
    return {
      link,
      portalPermissions: account.portalPermissions,
      suggestions: !account.crmCustomerId && crmAvailable && this.canLink(p) ? await this.suggestionsFor(p.tenantId, account.id, forward) : [],
      canEdit: this.canLink(p),
      crmAvailable,
    };
  }

  /**
   * Kiểm một liên kết nhân viên chọn: người gọi có `connect.crm.link`, khách hàng CRM nằm trong phạm vi Bán hàng của CHÍNH người gọi (thẻ chuyển tiếp),
   * người liên hệ thuộc đúng khách hàng đó. Trả nhãn "KH0123 – Cty Minh Phát" để chụp lên lời mời.
   */
  async validateLink(p: StaffPrincipal, forward: StaffForward | null, body: SetConnectCrmLinkBody | undefined, fallback: readonly ConnectPortalPermission[] = CONNECT_LINKED_DEFAULT_PERMISSIONS): Promise<{ crmCustomerId: string; crmContactId: string | null; permissions: ConnectPortalPermission[]; label: string }> {
    if (!this.canLink(p)) throw new ForbiddenException('Bạn chưa được cấp quyền gắn khách với CRM.');
    if (!forward) throw new ForbiddenException('Vui lòng đăng nhập lại.');
    await this.requireCrm(p.tenantId);
    const crmCustomerId = requireUuid(body?.crmCustomerId, 'Khách hàng CRM');
    const customer = await this.crm.staff<CrmPortalCustomer>(forward, `customers/${crmCustomerId}`);
    const crmContactId = body?.crmContactId ? requireUuid(body.crmContactId, 'Người liên hệ') : null;
    if (crmContactId && !customer.contacts.some((c) => c.id === crmContactId)) throw new BadRequestException('Người liên hệ không thuộc khách hàng này.');
    const permissions = normalizePortalPermissions(body?.portalPermissions ?? fallback);
    return { crmCustomerId: customer.id, crmContactId, permissions, label: crmCustomerLabel(customer) };
  }

  async setLink(p: StaffPrincipal, forward: StaffForward | null, customerId: string, body: SetConnectCrmLinkBody | undefined): Promise<ConnectCrmLinkView> {
    const account = await this.visibleCustomer(p, customerId);
    const link = await this.validateLink(p, forward, body, account.crmCustomerId ? account.portalPermissions : CONNECT_LINKED_DEFAULT_PERMISSIONS);
    await this.requireColumns(p.tenantId, 'link');
    await this.databases.transaction(p.tenantId, async (db) => {
      await crmStore.setAccountCrm(db, account.id, { crmCustomerId: link.crmCustomerId, crmContactId: link.crmContactId, permissions: link.permissions });
      // Link vào còn hiệu lực của khách cũng mang liên kết mới (khách chưa vào thì vào là đã gắn).
      await crmStore.setInvitationCrm(db, { accountId: account.id }, link);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'customer.crm-link', targetType: 'customer', targetId: account.id, detail: { crmCustomerId: link.crmCustomerId, crmContactId: link.crmContactId, permissions: link.permissions, previous: account.crmCustomerId } });
      await this.signalCustomer(db, p.tenantId, account.id, p.userId);
    });
    return this.linkView(p, customerId, forward);
  }

  async clearLink(p: StaffPrincipal, customerId: string): Promise<void> {
    const account = await this.visibleCustomer(p, customerId);
    if (!this.canLink(p)) throw new ForbiddenException('Bạn chưa được cấp quyền gắn khách với CRM.');
    await this.requireColumns(p.tenantId, 'link');
    await this.databases.transaction(p.tenantId, async (db) => {
      await crmStore.setAccountCrm(db, account.id, { crmCustomerId: null, crmContactId: null, permissions: ['chat'] });
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'customer.crm-unlink', targetType: 'customer', targetId: account.id, detail: { previous: account.crmCustomerId } });
      await this.signalCustomer(db, p.tenantId, account.id, p.userId);
    });
  }

  async setPermissions(p: StaffPrincipal, customerId: string, permissions: unknown, forward: StaffForward | null = null): Promise<ConnectCrmLinkView> {
    const account = await this.visibleCustomer(p, customerId);
    if (!this.canLink(p)) throw new ForbiddenException('Bạn chưa được cấp quyền đổi quyền của khách.');
    const next = normalizePortalPermissions(permissions);
    if (!account.crmCustomerId && next.some((x) => x !== 'chat')) throw new ConflictException('Gắn khách với khách hàng CRM trước khi cấp quyền xem đơn hàng / phê duyệt chứng từ.');
    await this.requireColumns(p.tenantId, 'link');
    await this.databases.transaction(p.tenantId, async (db) => {
      await crmStore.setAccountPermissions(db, account.id, next);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'customer.portal-permissions', targetType: 'customer', targetId: account.id, detail: { from: account.portalPermissions, to: next } });
      await this.signalCustomer(db, p.tenantId, account.id, p.userId);
    });
    return this.linkView(p, customerId, forward);
  }

  /** "Mời khách" có chọn khách hàng CRM: ghi liên kết lên tài khoản khách vừa tạo/cấp link và lên các lời mời còn hiệu lực của tài khoản. */
  async applyInviteLink(p: StaffPrincipal, accountId: string, link: Awaited<ReturnType<ConnectCrmService['validateLink']>>): Promise<void> {
    await this.requireColumns(p.tenantId, 'link');
    await this.databases.transaction(p.tenantId, async (db) => {
      const account = await crmStore.accountCrm(db, accountId);
      if (!account) return;
      // Khách đã gắn CRM khác: không ghi đè bằng lời mời (đổi liên kết thì dùng cột thông tin).
      if (!account.crmCustomerId || account.crmCustomerId === link.crmCustomerId) await crmStore.setAccountCrm(db, accountId, { crmCustomerId: link.crmCustomerId, crmContactId: link.crmContactId, permissions: link.permissions });
      await crmStore.setInvitationCrm(db, { accountId }, link);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'customer.crm-link', targetType: 'customer', targetId: accountId, detail: { crmCustomerId: link.crmCustomerId, via: 'invite' } });
    });
  }

  async applyInvitationLink(p: StaffPrincipal, invitationId: string, link: Awaited<ReturnType<ConnectCrmService['validateLink']>>): Promise<void> {
    await this.requireColumns(p.tenantId, 'link');
    await this.databases.transaction(p.tenantId, async (db) => {
      await crmStore.setInvitationCrm(db, { invitationId }, link);
      await store.audit(db, { actorType: 'staff', actorId: p.userId, action: 'invitation.crm-link', targetType: 'invitation', targetId: invitationId, detail: { crmCustomerId: link.crmCustomerId } });
    });
  }

  /**
   * TỰ GẮN khách với khách hàng CRM theo SĐT (việc của hệ thống, không cần quyền của người thao tác): gọi khi nhân viên tạo lời mời có SĐT và khi khách vào / áp lời
   * mời ở doanh nghiệp (đăng ký, đăng nhập bằng lời mời, liên kết, nhận tài khoản). Chỉ gắn khi tài khoản CHƯA gắn và SĐT khớp ĐÚNG MỘT khách hàng CRM (với nhiều
   * nhất một người liên hệ khớp), cùng nguồn khớp với gợi ý của "Gắn khách hàng CRM" (`customers/by-phone`, CRM tự chuẩn hoá 0/84/+84). Quyền cổng mặc định như
   * gắn tay lần đầu. Khớp 0 hoặc nhiều, đã gắn, CRM tắt, CSDL chưa cập nhật → bỏ qua. Mọi lỗi chỉ ghi log, không làm hỏng luồng mời/đăng nhập.
   */
  async autoLinkByPhone(tenantId: string, accountId: string, reason: string): Promise<'linked' | 'skipped'> {
    try {
      if (!isUuid(accountId) || !(await this.crm.enabled(tenantId))) return 'skipped';
      const db = await this.databases.pool(tenantId);
      if (!(await crmStore.hasConnectColumn(db, 'customer_accounts', 'crm_customer_id'))) return 'skipped';
      const account = await crmStore.accountCrm(db, accountId);
      if (!account || account.status !== 'active' || account.crmCustomerId) return 'skipped';
      const phone = await store.accountPhone(db, accountId);
      if (!phone) return 'skipped';
      const matches = (await this.crm.internal<{ items: CrmPortalPhoneMatch[] }>(tenantId, 'customers/by-phone', { phone })).items ?? [];
      const pick = pickAutoLink(matches);
      if (!pick) return 'skipped';
      const permissions = normalizePortalPermissions(CONNECT_LINKED_DEFAULT_PERMISSIONS);
      const linked = await this.databases.transaction(tenantId, async (tx) => {
        const done = await crmStore.setAccountCrmIfUnlinked(tx, accountId, { crmCustomerId: pick.customerId, crmContactId: pick.contactId, permissions });
        if (!done) return false;
        await crmStore.setInvitationCrm(tx, { accountId }, { crmCustomerId: pick.customerId, crmContactId: pick.contactId, permissions, label: crmCustomerLabel({ code: pick.customerCode, name: pick.customerName }) });
        await store.audit(tx, {
          actorType: 'system', actorId: null, action: 'connect.crm.auto_linked', targetType: 'customer', targetId: accountId,
          detail: { crmCustomerId: pick.customerId, crmContactId: pick.contactId, matchedBy: pick.matchedBy, matches: matches.length, permissions, reason },
        });
        // Cùng tín hiệu như gắn tay: cổng khách tải lại (tab Đơn hàng, thẻ ERP), cột "Hồ sơ ERP" của nhân viên tự hiện đã gắn.
        await this.signalCustomer(tx, tenantId, accountId, null);
        return true;
      });
      return linked ? 'linked' : 'skipped';
    } catch (error) {
      this.logger.warn(`Tự gắn CRM theo SĐT không thành (${reason}): ${error instanceof Error ? error.message : String(error)}`);
      return 'skipped';
    }
  }

  private readonly logger = new Logger('ConnectCrmAutoLink');

  private async signalCustomer(db: store.Db, tenantId: string, accountId: string, staffId: string | null): Promise<void> {
    const main = (await crmStore.mainConversations(db, [accountId]))[0];
    if (main) await writeChanged(db, tenantId, { conversationId: main.id, change: 'conversation', actorType: staffId ? 'staff' : 'system', actorId: staffId, customerRecipientIds: [accountId] });
  }

  /* ===================================================== Nhân viên: CRM ===================================================== */

  private async staffCrm(p: StaffPrincipal, forward: StaffForward | null): Promise<StaffForward> {
    await this.staff.requireAccess(p);
    if (!forward) throw new ForbiddenException('Vui lòng đăng nhập lại.');
    await this.requireCrm(p.tenantId);
    return forward;
  }

  async crmCustomers(p: StaffPrincipal, forward: StaffForward | null, q: unknown): Promise<ConnectCrmCustomerOption[]> {
    const fw = await this.staffCrm(p, forward);
    return (await this.crm.staff<{ items: ConnectCrmCustomerOption[] }>(fw, 'customers', { query: { q: typeof q === 'string' ? q.slice(0, 80) : undefined } })).items;
  }

  async crmContacts(p: StaffPrincipal, forward: StaffForward | null, crmCustomerId: string): Promise<ConnectCrmContactOption[]> {
    const fw = await this.staffCrm(p, forward);
    const customer = await this.crm.staff<CrmPortalCustomer>(fw, `customers/${requireUuid(crmCustomerId, 'Khách hàng CRM')}`);
    return customer.contacts.map((c, index) => ({ id: c.id, fullName: c.fullName, title: c.title, phone: c.phone, isPrimary: index === 0 }));
  }

  async crmGroups(p: StaffPrincipal, forward: StaffForward | null): Promise<{ id: string; name: string; customerCount: number }[]> {
    const fw = await this.staffCrm(p, forward);
    return (await this.crm.staff<{ items: { id: string; name: string; customerCount: number }[] }>(fw, 'customer-groups')).items;
  }

  async crmPromotions(p: StaffPrincipal, forward: StaffForward | null): Promise<CrmPortalPromotion[]> {
    const fw = await this.staffCrm(p, forward);
    return (await this.crm.staff<{ items: CrmPortalPromotion[] }>(fw, 'promotions')).items;
  }

  /** Tài khoản Connect đã gắn với khách hàng CRM mà người gọi thấy được (phạm vi Connect). */
  private async linkedAccounts(p: StaffPrincipal, crmCustomerId: string): Promise<crmStore.AccountCrmRow[]> {
    const db = await this.databases.pool(p.tenantId);
    const all = await crmStore.accountsOfCrmCustomers(db, [crmCustomerId]);
    if (all.length === 0) return [];
    const visible = await this.chat.scope.visibleCustomerIds(db, await this.chat.scope.context(p.tenantId, this.staff.scopeActor(p)), all.map((a) => a.id));
    return all.filter((a) => visible.has(a.id));
  }

  async profile(p: StaffPrincipal, forward: StaffForward | null, crmCustomerId: string): Promise<ConnectErpProfile> {
    const fw = await this.staffCrm(p, forward);
    const id = requireUuid(crmCustomerId, 'Khách hàng CRM');
    const profile = await this.crm.staff<CrmConnectProfile>(fw, `customers/${id}/profile`);
    const accounts = await this.linkedAccounts(p, id);
    const db = await this.databases.pool(p.tenantId);
    const main = (await crmStore.mainConversations(db, accounts.map((a) => a.id)))[0] ?? null;
    return { ...profile, linkedAccounts: accounts.map((a) => ({ id: a.id, displayName: a.displayName })), mainConversationId: main?.id ?? null };
  }

  async dashboard(p: StaffPrincipal, forward: StaffForward | null, crmCustomerId: string): Promise<ConnectCrmDashboard> {
    const fw = await this.staffCrm(p, forward);
    const id = requireUuid(crmCustomerId, 'Khách hàng CRM');
    const base = await this.crm.staff<CrmConnectDashboard>(fw, `customers/${id}/dashboard`);
    const orders = await this.withProjects(p.tenantId, base.orders);
    const accounts = await this.linkedAccounts(p, id);
    const db = await this.databases.pool(p.tenantId);
    const main = (await crmStore.mainConversations(db, accounts.map((a) => a.id)))[0] ?? null;
    const viewer = this.staff.viewerOf(p);
    const groups = await crmStore.orderGroups(db, orders.map((o) => o.id), staffCan(p, CONNECT_PERMISSIONS.groupManage) ? null : { type: 'staff', id: p.userId });
    const views = await this.chat.conversationViews(p.tenantId, viewer, groups.map((g) => g.id));
    const orderChats: Record<string, ConnectOrderChat> = {};
    for (const group of groups) {
      const view = views.find((v) => v.id === group.id);
      if (!orderChats[group.crm_order_id]) orderChats[group.crm_order_id] = { conversationId: group.id, unread: view?.unreadCount ?? 0 };
    }
    // "Hoạt động gần đây" gồm cả việc khách làm trong chat: xác nhận đợt thanh toán, hỏi về đơn.
    const extra = await this.chatActivity(db, accounts.map((a) => a.id), groups.map((g) => g.id), orders);
    const activity = [...base.activity, ...extra].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')).slice(0, 12);
    return { ...base, orders, activity, mainConversationId: main?.id ?? null, orderChats };
  }

  private async chatActivity(db: store.Db, accountIds: readonly string[], groupIds: readonly string[], orders: readonly CrmPortalOrderSummary[]): Promise<{ orderId: string | null; text: string; at: string }[]> {
    if (accountIds.length === 0) return [];
    const out: { orderId: string | null; text: string; at: string }[] = [];
    const acts = await db.query<{ action_id: string; record_id: string; actor_name: string; created_at: Date; body: string }>(
      `SELECT a.action_id, a.record_id, a.actor_name, a.created_at, m.body FROM connect_schema.erp_card_actions a JOIN connect_schema.messages m ON m.id = a.message_id
        WHERE a.actor_type = 'customer' AND a.actor_id = ANY($1::uuid[]) ORDER BY a.created_at DESC LIMIT 6`,
      [accountIds],
    ).then((r) => r.rows).catch(() => []);
    for (const act of acts) out.push({ orderId: null, at: store.iso(act.created_at) as string, text: `Khách ${act.action_id === 'confirm' ? 'xác nhận' : 'yêu cầu chỉnh sửa'} ${act.body.split(' · ')[0] ?? ''}`.trim() });
    if (groupIds.length > 0) {
      const asks = await db.query<{ conversation_id: string; crm_order_id: string | null; created_at: Date }>(
        `SELECT DISTINCT ON (m.conversation_id) m.conversation_id, (to_jsonb(c)->>'crm_order_id') AS crm_order_id, m.created_at FROM connect_schema.messages m JOIN connect_schema.conversations c ON c.id = m.conversation_id
          WHERE m.conversation_id = ANY($1::uuid[]) AND m.sender_type = 'customer' AND m.deleted_at IS NULL ORDER BY m.conversation_id, m.seq DESC`,
        [groupIds],
      ).then((r) => r.rows).catch(() => []);
      for (const ask of asks) {
        const order = orders.find((o) => o.id === ask.crm_order_id);
        if (order) out.push({ orderId: order.id, at: store.iso(ask.created_at) as string, text: `Khách nhắn về ${order.code}` });
      }
    }
    return out;
  }

  async saveNotice(p: StaffPrincipal, forward: StaffForward | null, orderId: string, body: SaveCrmOrderNoticeRequest | undefined): Promise<void> {
    const fw = await this.staffCrm(p, forward);
    await this.crm.staff<void>(fw, `orders/${requireUuid(orderId, 'Mã đơn')}/customer-notice`, { method: 'PUT', body: body ?? {} });
  }

  /** Dự án Workspace của cùng khách hàng CRM (ô "Gắn dự án" của bảng điều khiển). */
  async projects(p: StaffPrincipal, forward: StaffForward | null, crmCustomerId: string): Promise<ConnectWorkspaceProjectOption[]> {
    const fw = await this.staffCrm(p, forward);
    const id = requireUuid(crmCustomerId, 'Khách hàng CRM');
    // Khách hàng phải nằm trong phạm vi CRM của người gọi.
    await this.crm.staff<CrmPortalCustomer>(fw, `customers/${id}`);
    const db = await this.databases.pool(p.tenantId);
    return db.query<{ id: string; name: string; progress_percent: number | null }>(
      `SELECT p.id, p.name, p.progress_percent FROM workspace_schema.projects p JOIN workspace_schema.customers c ON c.id = p.customer_id
        WHERE c.crm_customer_id = $1 AND p.status <> 'cancelled' ORDER BY p.created_at DESC LIMIT 50`,
      [id],
    ).then((r) => r.rows.map((row) => ({ id: row.id, name: row.name, progressPercent: row.progress_percent === null ? null : Number(row.progress_percent) }))).catch(() => []);
  }

  /** Chat riêng của đơn (bấm dòng ở bảng điều khiển): mở nhóm gắn đơn hoặc tạo mới gồm người gọi + tài khoản khách đã gắn (trong phạm vi). */
  async staffOrderChat(p: StaffPrincipal, forward: StaffForward | null, orderId: string, crmCustomerId: unknown): Promise<{ conversationId: string }> {
    const fw = await this.staffCrm(p, forward);
    const customerId = requireUuid(crmCustomerId, 'Khách hàng CRM');
    const id = requireUuid(orderId, 'Mã đơn');
    const order = await this.crm.staff<CrmPortalOrderDetail>(fw, `customers/${customerId}/orders/${id}`);
    const db = await this.databases.pool(p.tenantId);
    const mine = (await crmStore.orderGroups(db, [id], { type: 'staff', id: p.userId }))[0];
    if (mine) return { conversationId: mine.id };
    const accounts = await this.linkedAccounts(p, customerId);
    const mainOwners = (await crmStore.mainConversations(db, accounts.map((a) => a.id))).map((m) => m.assigned_user_id);
    if (!staffCan(p, CONNECT_PERMISSIONS.groupManage) && !mainOwners.includes(p.userId)) throw new ForbiddenException('Chỉ người phụ trách khách hoặc người quản lý nhóm khách tạo được chat riêng của đơn.');
    if (accounts.length === 0) throw new ConflictException('Chưa có tài khoản khách nào gắn với khách hàng này.');
    const conversationId = await this.createOrderGroup(p.tenantId, { title: `${order.code} · ${order.title}`, staffIds: [p.userId], ownerStaffId: p.userId, customerIds: accounts.map((a) => a.id), orderId: id, actor: { type: 'staff', id: p.userId, name: p.displayName } });
    await this.postOrderCard(p.tenantId, conversationId, { type: 'staff', id: p.userId, name: p.displayName }, { source: 'crm.order', order, itemCount: order.lines.length }, customerId);
    return { conversationId };
  }

  private async createOrderGroup(tenantId: string, input: { title: string; staffIds: readonly string[]; ownerStaffId: string; customerIds: readonly string[]; orderId: string; actor: { type: 'staff' | 'customer'; id: string; name: string } }): Promise<string> {
    const db0 = await this.databases.pool(tenantId);
    if (!(await crmStore.hasConnectColumn(db0, 'conversations', 'crm_order_id'))) throw new ServiceUnavailableException('Cơ sở dữ liệu của công ty chưa được cập nhật cho chat của đơn.');
    return this.databases.transaction(tenantId, async (db) => {
      const groupId = await store.createGroup(db, { title: input.title.slice(0, 120), createdBy: input.ownerStaffId });
      await crmStore.setConversationOrder(db, groupId, input.orderId);
      for (const sid of new Set(input.staffIds)) await store.addParticipant(db, groupId, 'staff', sid, sid === input.ownerStaffId ? 'owner' : 'member');
      for (const cid of new Set(input.customerIds)) await store.addParticipant(db, groupId, 'customer', cid);
      await store.audit(db, { actorType: input.actor.type, actorId: input.actor.id, action: 'group.create-order', targetType: 'conversation', targetId: groupId, detail: { orderId: input.orderId, customers: input.customerIds.length } });
      await writeChanged(db, tenantId, { conversationId: groupId, change: 'members', actorType: input.actor.type, actorId: input.actor.id, customerRecipientIds: [...input.customerIds] });
      return groupId;
    });
  }

  async settings(p: StaffPrincipal): Promise<ConnectCrmSettings> {
    await this.staff.requireAccess(p);
    return crmStore.crmSettings(await this.databases.pool(p.tenantId));
  }

  async saveSettings(p: StaffPrincipal, body: Partial<ConnectCrmSettings> | undefined): Promise<ConnectCrmSettings> {
    if (!(await this.staff.capabilities(p)).canConfigure) throw new ForbiddenException('Chỉ quản trị công ty được đổi cài đặt.');
    const db = await this.databases.pool(p.tenantId);
    if (!(await crmStore.hasConnectColumn(db, 'settings', 'crm_settings'))) throw new ServiceUnavailableException('Cơ sở dữ liệu của công ty chưa được cập nhật cho cài đặt này.');
    const next = crmStore.mergeCrmSettings({ ...(await crmStore.crmSettings(db)), ...(body ?? {}) });
    await this.databases.transaction(p.tenantId, async (tx) => {
      await crmStore.saveCrmSettings(tx, next, p.userId);
      await store.audit(tx, { actorType: 'staff', actorId: p.userId, action: 'settings.crm', targetType: 'settings', targetId: null, detail: { ...next } });
    });
    return next;
  }

  /** Nút nào của phần CRM hiện cho người xem (giao diện; quyền thật kiểm ở từng route). */
  async capabilities(p: StaffPrincipal): Promise<{ crmAvailable: boolean; canLink: boolean; canSendPromotions: boolean; canConfigure: boolean }> {
    const caps = await this.staff.capabilities(p);
    const crmAvailable = caps.enabled && (await this.crm.enabled(p.tenantId));
    return { crmAvailable, canLink: crmAvailable && this.canLink(p), canSendPromotions: crmAvailable && staffHasAccess(p) && staffCan(p, CONNECT_CRM_PERMISSIONS.promotionSend), canConfigure: caps.canConfigure };
  }

  /* ===================================================== Khách: Đơn hàng ===================================================== */

  private async customerLink(principal: CustomerPrincipal): Promise<crmStore.AccountCrmRow> {
    const account = await crmStore.accountCrm(await this.databases.pool(principal.tenantId), principal.accountId);
    if (!account || account.status !== 'active') throw new NotFoundException('Không tìm thấy tài khoản.');
    return account;
  }

  /** Cổng của mọi route đơn hàng của khách: đã gắn CRM + quyền `orders.view` + công ty bật CRM. */
  private async requireOrders(principal: CustomerPrincipal): Promise<{ account: crmStore.AccountCrmRow; crmCustomerId: string }> {
    const account = await this.customerLink(principal);
    if (!account.crmCustomerId) throw new ForbiddenException('Tài khoản của bạn chưa được doanh nghiệp gắn với hồ sơ khách hàng.');
    if (!hasPortalPermission(account.portalPermissions, 'orders.view')) throw new ForbiddenException('Bạn chưa được cấp quyền xem đơn hàng.');
    await this.requireCrm(principal.tenantId);
    return { account, crmCustomerId: account.crmCustomerId };
  }

  private async customerOrderChats(principal: CustomerPrincipal, orderIds: readonly string[]): Promise<Map<string, ConnectOrderChat>> {
    const db = await this.databases.pool(principal.tenantId);
    const groups = await crmStore.orderGroups(db, orderIds, { type: 'customer', id: principal.accountId });
    const views = await this.chat.conversationViews(principal.tenantId, { type: 'customer', id: principal.accountId, name: principal.displayName }, groups.map((g) => g.id));
    const map = new Map<string, ConnectOrderChat>();
    for (const group of groups) {
      const view = views.find((v) => v.id === group.id);
      const current = map.get(group.crm_order_id);
      map.set(group.crm_order_id, { conversationId: current?.conversationId ?? group.id, unread: (current?.unread ?? 0) + (view?.unreadCount ?? 0) });
    }
    return map;
  }

  async customerOrders(principal: CustomerPrincipal): Promise<ConnectOrderListResponse> {
    const empty = (state: ConnectOrderListResponse['state']): ConnectOrderListResponse => ({ state, companyName: null, kpis: { total: 0, inProgress: 0, late: 0, needsAction: 0 }, orders: [] });
    const account = await this.customerLink(principal);
    if (!account.crmCustomerId) return empty('not_linked');
    if (!hasPortalPermission(account.portalPermissions, 'orders.view')) return empty('no_permission');
    if (!(await this.crm.enabled(principal.tenantId))) return empty('unavailable');
    let page: CrmPortalOrderPage;
    let customer: CrmPortalCustomer | null;
    try {
      [page, customer] = await Promise.all([
        this.crm.internal<CrmPortalOrderPage>(principal.tenantId, `customers/${account.crmCustomerId}/orders`),
        this.crm.internal<CrmPortalCustomer>(principal.tenantId, `customers/${account.crmCustomerId}`).catch(() => null),
      ]);
    } catch (error) {
      if (error instanceof CrmUnavailableError) return empty('unavailable');
      throw error;
    }
    const items = (await this.withProjects(principal.tenantId, page.items)).map(stripForCustomer);
    const chats = await this.customerOrderChats(principal, items.map((o) => o.id));
    const orders: ConnectOrderSummary[] = items.map((o) => ({ ...o, chat: chats.get(o.id) ?? { conversationId: null, unread: 0 } }));
    return { state: 'ok', companyName: customer?.name ?? null, kpis: orderKpis(orders), orders };
  }

  async customerOrder(principal: CustomerPrincipal, orderId: string): Promise<ConnectOrderDetail> {
    const { account, crmCustomerId } = await this.requireOrders(principal);
    const id = requireUuid(orderId, 'Mã đơn');
    const detail = await this.crm.internal<CrmPortalOrderDetail>(principal.tenantId, `customers/${crmCustomerId}/orders/${id}`);
    const [withProject] = await this.withProjects(principal.tenantId, [detail]);
    const chats = await this.customerOrderChats(principal, [id]);
    const termIds = detail.payment.terms.map((t) => t.id);
    const acks = await crmStore.latestCardActions(await this.databases.pool(principal.tenantId), 'crm.payment_term', termIds, crmCustomerId);
    return {
      ...stripForCustomer(withProject),
      chat: chats.get(id) ?? { conversationId: null, unread: 0 },
      acks: acks.map((a): ConnectPaymentTermAck => ({ termId: a.record_id, state: a.action_id === 'confirm' ? 'confirmed' : 'change_requested', note: a.note, byName: a.actor_name, at: store.iso(a.created_at) as string })),
      canApprove: hasPortalPermission(account.portalPermissions, 'documents.approve'),
    };
  }

  async customerDocumentUrl(principal: CustomerPrincipal, orderId: string, documentId: string): Promise<{ url: string; fileName: string }> {
    const { crmCustomerId } = await this.requireOrders(principal);
    const id = requireUuid(orderId, 'Mã đơn');
    const docId = requireUuid(documentId, 'Mã chứng từ');
    // Chứng từ phải nằm trong chi tiết của chính đơn này (đơn của chính khách) rồi Bán hàng còn kiểm lại theo khách hàng.
    const detail = await this.crm.internal<CrmPortalOrderDetail>(principal.tenantId, `customers/${crmCustomerId}/orders/${id}`);
    const allowed = new Set([...detail.documents.map((d) => d.id), ...(detail.contractDetail?.documentId ? [detail.contractDetail.documentId] : [])]);
    if (!allowed.has(docId)) throw new NotFoundException('Không tìm thấy chứng từ.');
    return this.crm.internal<{ url: string; fileName: string }>(principal.tenantId, `customers/${crmCustomerId}/documents/${docId}/download`);
  }

  /**
   * "[Hỏi nhà máy]" / 💬 của một đơn: mở nhóm chat gắn đơn mà khách đang ở; chưa có thì tạo nhóm gồm khách + người phụ trách kênh chính của khách và gửi
   * sẵn thẻ đơn. Khách chưa có người phụ trách: gửi thẻ đơn vào kênh chính và mở kênh chính.
   */
  async customerOrderChat(principal: CustomerPrincipal, orderId: string): Promise<{ conversationId: string }> {
    const { crmCustomerId } = await this.requireOrders(principal);
    await this.limit('chat', principal.tenantId, principal.accountId);
    const id = requireUuid(orderId, 'Mã đơn');
    const order = await this.crm.internal<CrmPortalOrderDetail>(principal.tenantId, `customers/${crmCustomerId}/orders/${id}`);
    const db = await this.databases.pool(principal.tenantId);
    const existing = (await crmStore.orderGroups(db, [id], { type: 'customer', id: principal.accountId }))[0];
    if (existing) return { conversationId: existing.id };
    const main = (await crmStore.mainConversations(db, [principal.accountId]))[0];
    if (!main) throw new NotFoundException('Không tìm thấy kênh chat với doanh nghiệp.');
    const actor = { type: 'customer' as const, id: principal.accountId, name: principal.displayName };
    const data: CrmPortalCardData = { source: 'crm.order', order, itemCount: order.lines.length };
    if (!main.assigned_user_id || !(await store.activeStaffIds(db, [main.assigned_user_id])).has(main.assigned_user_id)) {
      await this.postOrderCard(principal.tenantId, main.id, actor, data, crmCustomerId);
      return { conversationId: main.id };
    }
    const conversationId = await this.createOrderGroup(principal.tenantId, { title: `${order.code} · ${order.title}`, staffIds: [main.assigned_user_id], ownerStaffId: main.assigned_user_id, customerIds: [principal.accountId], orderId: id, actor });
    await this.postOrderCard(principal.tenantId, conversationId, actor, data, crmCustomerId);
    return { conversationId };
  }

  /**
   * Tab "Thanh toán" của đơn: khách [Xác nhận] / [Yêu cầu chỉnh sửa] một đợt thanh toán ngay ở đơn (không cần mở chat). Dùng CHUNG đường bấm nút thẻ: lấy thẻ
   * "hoá đơn" chưa chốt của đợt trong các hội thoại của khách, chưa có thì gửi thẻ vào kênh chính (người gửi: hệ thống) rồi chốt; nhân viên được báo như bấm ở chat.
   */
  async ackPaymentTerm(principal: CustomerPrincipal, orderId: string, termId: string, body: ConnectErpCardActionBody | undefined): Promise<{ message: ConnectMessageView }> {
    const { account, crmCustomerId } = await this.requireOrders(principal);
    if (!hasPortalPermission(account.portalPermissions, 'documents.approve')) throw new ForbiddenException('Bạn chưa được cấp quyền phê duyệt chứng từ. Vui lòng liên hệ doanh nghiệp.');
    const id = requireUuid(orderId, 'Mã đơn');
    const term = requireUuid(termId, 'Đợt thanh toán');
    const detail = await this.crm.internal<CrmPortalOrderDetail>(principal.tenantId, `customers/${crmCustomerId}/orders/${id}`);
    if (!detail.payment.terms.some((t) => t.id === term)) throw new NotFoundException('Không tìm thấy đợt thanh toán của đơn này.');
    const db = await this.databases.pool(principal.tenantId);
    const mine = new Set((await store.customerConversations(db, principal.accountId)).map((c) => c.id));
    let card = (await crmStore.cardsOfRecord(db, 'crm.payment_term', term)).find((row) => mine.has(row.conversation_id) && !row.erp_card.resolved);
    if (!card) {
      const main = (await crmStore.mainConversations(db, [principal.accountId]))[0];
      if (!main) throw new NotFoundException('Không tìm thấy kênh chat với doanh nghiệp.');
      const conversation = await store.conversationById(db, main.id);
      if (!conversation) throw new NotFoundException('Không tìm thấy kênh chat với doanh nghiệp.');
      const data = await this.crm.internal<CrmPortalCardData>(principal.tenantId, `customers/${crmCustomerId}/cards/crm.payment_term/${term}`);
      const row = await this.insertCard(principal.tenantId, conversation, { type: 'customer', id: principal.accountId, name: principal.displayName }, data, crmCustomerId, null);
      card = { id: row.id, conversation_id: main.id, erp_card: {} as crmStore.StoredErpCard };
    }
    return this.cardAction(principal.tenantId, { type: 'customer', id: principal.accountId, name: principal.displayName }, card.conversation_id, card.id, body);
  }

  async promotionPrefs(principal: CustomerPrincipal): Promise<ConnectPromotionPrefs> {
    const account = await this.customerLink(principal);
    return { enabled: !account.promotionsOptOut };
  }

  async setPromotionPrefs(principal: CustomerPrincipal, enabled: unknown): Promise<ConnectPromotionPrefs> {
    if (typeof enabled !== 'boolean') throw new BadRequestException('Giá trị không hợp lệ.');
    const db = await this.databases.pool(principal.tenantId);
    if (!(await crmStore.hasConnectColumn(db, 'customer_accounts', 'promotions_opt_out'))) throw new ServiceUnavailableException('Cơ sở dữ liệu của công ty chưa được cập nhật cho cài đặt này.');
    await db.query(`UPDATE connect_schema.customer_accounts SET promotions_opt_out = $2, updated_at = now() WHERE id = $1`, [principal.accountId, !enabled]);
    return { enabled };
  }

  /* ===================================================== Thẻ ERP trong chat ===================================================== */

  /** Khách hàng CRM của một hội thoại: 1-1 → liên kết của khách; nhóm → khách hàng CRM chung của các khách trong nhóm (khác nhau thì không xác định). */
  private async conversationCrmCustomer(tenantId: string, conversation: store.ConversationRow): Promise<string | null> {
    const db = await this.databases.pool(tenantId);
    const customers = conversation.kind === 'direct' && conversation.customer_id
      ? [conversation.customer_id]
      : (await store.activeParticipants(db, conversation.id)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
    const linked = [...new Set((await crmStore.accountsCrm(db, customers)).map((a) => a.crmCustomerId).filter((x): x is string => Boolean(x)))];
    return linked.length === 1 ? linked[0] : null;
  }

  private async cardContext(tenantId: string, viewer: Viewer, conversationId: string): Promise<{ access: Awaited<ReturnType<ConnectChat['access']>>; crmCustomerId: string; permissions: ConnectPortalPermission[] }> {
    const access = await this.chat.access(tenantId, viewer, conversationId);
    if (viewer.type === 'customer') {
      const account = await crmStore.accountCrm(await this.databases.pool(tenantId), viewer.id);
      if (!account?.crmCustomerId) throw new ForbiddenException('Tài khoản của bạn chưa được doanh nghiệp gắn với hồ sơ khách hàng.');
      return { access, crmCustomerId: account.crmCustomerId, permissions: account.portalPermissions };
    }
    const crmCustomerId = await this.conversationCrmCustomer(tenantId, access.conversation);
    if (!crmCustomerId) throw new ConflictException('Khách trong cuộc trò chuyện này chưa được gắn với khách hàng CRM (hoặc nhóm có khách của nhiều công ty).');
    return { access, crmCustomerId, permissions: [] };
  }

  /** Gõ `#` (cả hai ô soạn): khách chỉ thấy đơn/hợp đồng của mình (cần `orders.view`); nhân viên thấy đơn/HĐ/đợt thanh toán/bảo hành/công nợ trong phạm vi CRM của mình. */
  async refs(tenantId: string, viewer: Viewer, query: { q?: unknown; conversationId?: unknown }, forward: StaffForward | null): Promise<ConnectErpRefSuggestion[]> {
    if (!isUuid(query.conversationId)) return [];
    if (!(await this.crm.enabled(tenantId))) return [];
    const { crmCustomerId, permissions } = await this.cardContext(tenantId, viewer, query.conversationId);
    const q = typeof query.q === 'string' ? query.q.slice(0, 60) : undefined;
    let items: CrmPortalRef[];
    if (viewer.type === 'customer') {
      if (!hasPortalPermission(permissions, 'orders.view')) return [];
      await this.limit('refs', tenantId, viewer.id);
      items = (await this.crm.internal<{ items: CrmPortalRef[] }>(tenantId, `customers/${crmCustomerId}/refs`, { q, sources: CUSTOMER_CARD_SOURCES.join(',') })).items;
    } else {
      if (!forward) throw new ForbiddenException('Vui lòng đăng nhập lại.');
      items = (await this.crm.staff<{ items: CrmPortalRef[] }>(forward, `customers/${crmCustomerId}/refs`, { query: { q } })).items;
    }
    return items.map((r) => ({ source: r.source, recordId: r.recordId, code: r.code, title: r.title, statusLabel: r.statusLabel }));
  }

  /** Gửi thẻ ERP vào hội thoại (nhân viên: mọi nguồn CRM được phép trong phạm vi; khách: đơn/hợp đồng của chính mình). */
  async sendCard(tenantId: string, viewer: Viewer, conversationId: string, body: SendConnectErpCardBody | undefined, forward: StaffForward | null): Promise<{ message: ConnectMessageView }> {
    const source = body?.source;
    const allowed = viewer.type === 'customer' ? CUSTOMER_CARD_SOURCES : STAFF_CARD_SOURCES;
    if (typeof source !== 'string' || !(allowed as readonly string[]).includes(source)) throw new BadRequestException('Loại thẻ không được gửi ở đây.');
    const recordId = typeof body?.recordId === 'string' ? body.recordId.trim().slice(0, 80) : '';
    if (!recordId) throw new BadRequestException('Thiếu bản ghi ERP.');
    await this.requireCrm(tenantId);
    const { access, crmCustomerId, permissions } = await this.cardContext(tenantId, viewer, conversationId);
    this.chat.assertActive(access);
    if (access.conversation.kind === 'group' && access.conversation.group_settings && (access.conversation.group_settings as { membersPost?: boolean }).membersPost === false && !access.admin) throw new ForbiddenException('Nhóm đang tắt quyền gửi tin của thành viên.');
    let data: CrmPortalCardData;
    if (viewer.type === 'customer') {
      if (!hasPortalPermission(permissions, 'orders.view')) throw new ForbiddenException('Bạn chưa được cấp quyền xem đơn hàng.');
      await this.limit('card', tenantId, viewer.id);
      data = await this.crm.internal<CrmPortalCardData>(tenantId, `customers/${crmCustomerId}/cards/${source}/${encodeURIComponent(recordId)}`);
    } else {
      if (!forward) throw new ForbiddenException('Vui lòng đăng nhập lại.');
      data = await this.crm.staff<CrmPortalCardData>(forward, `customers/${crmCustomerId}/cards/${source}/${encodeURIComponent(recordId)}`);
    }
    const replyToId = body?.replyToMessageId ? requireUuid(body.replyToMessageId, 'Tin được trả lời') : null;
    const row = await this.insertCard(tenantId, access.conversation, { type: viewer.type, id: viewer.id, name: viewer.name }, data, crmCustomerId, replyToId);
    const [view] = await this.chat.messageViews(tenantId, viewer, [row]);
    return { message: view };
  }

  private async postOrderCard(tenantId: string, conversationId: string, actor: { type: 'staff' | 'customer'; id: string; name: string }, data: CrmPortalCardData, crmCustomerId: string): Promise<void> {
    const conversation = await store.conversationById(await this.databases.pool(tenantId), conversationId);
    if (conversation) await this.insertCard(tenantId, conversation, actor, data, crmCustomerId, null);
  }

  /** Ghi tin thẻ + sự kiện outbox (đẩy cho khách, chuông cho nhân viên) trong một giao dịch. */
  private async insertCard(tenantId: string, conversation: store.ConversationRow, actor: { type: 'staff' | 'customer'; id: string; name: string }, data: CrmPortalCardData, crmCustomerId: string, replyToId: string | null): Promise<store.MessageRow> {
    const ready = await crmStore.hasConnectColumn(await this.databases.pool(tenantId), 'messages', 'erp_card');
    if (!ready) throw new ServiceUnavailableException('Cơ sở dữ liệu của công ty chưa được cập nhật cho thẻ ERP.');
    const card = buildCrmCard(data, { tenantCode: await this.tenantCode(tenantId), crmCustomerId, now: new Date().toISOString() });
    const stored: crmStore.StoredErpCard = { ...card, _ctx: { crmCustomerId, closed: cardClosed(data) } };
    const excerpt = erpCardPreviewText(card);
    return this.databases.transaction(tenantId, async (db) => {
      if (replyToId && !(await store.messageById(db, conversation.id, replyToId))) throw new BadRequestException('Tin được trả lời không còn trong hội thoại.');
      const row = await crmStore.insertCardMessage(db, { conversationId: conversation.id, senderType: actor.type, senderId: actor.id, senderName: actor.name, body: excerpt, card: stored, replyToId });
      await store.touchConversationLast(db, conversation.id, excerpt, row.created_at);
      await store.markRead(db, conversation.id, actor.type, actor.id);
      await this.emitSent(db, tenantId, conversation, actor, row.id, excerpt);
      return row;
    });
  }

  /** Cùng người nhận như tin thường (`ConnectMessaging.send`). */
  private async emitSent(db: store.Db, tenantId: string, conversation: store.ConversationRow, actor: { type: 'staff' | 'customer' | 'system'; id: string | null; name: string }, messageId: string, excerpt: string, extraStaff: readonly string[] = []): Promise<void> {
    const participants = await store.activeParticipants(db, conversation.id);
    const customerRecipientIds = participants.filter((m) => m.participant_type === 'customer' && !(actor.type === 'customer' && m.participant_id === actor.id)).map((m) => m.participant_id);
    const staffParticipants = participants.filter((m) => m.participant_type === 'staff' && !(actor.type === 'staff' && m.participant_id === actor.id)).map((m) => m.participant_id);
    const assigned = conversation.assigned_user_id && !(actor.type === 'staff' && actor.id === conversation.assigned_user_id) ? [conversation.assigned_user_id] : [];
    const staffRecipientIds = actor.type !== 'staff' || conversation.kind === 'group' ? [...new Set([...assigned, ...staffParticipants, ...extraStaff])] : [...new Set(extraStaff)];
    const unassigned = actor.type === 'customer' && conversation.kind === 'direct' && !conversation.assigned_user_id && !conversation.peer_staff_id;
    const payload: ConnectMessageSentPayload = {
      conversationId: conversation.id, messageId, conversationKind: conversation.kind, conversationTitle: conversation.title,
      senderType: actor.type, senderId: actor.id, senderName: actor.name, excerpt, hasAttachments: false, customerRecipientIds, mentionedIds: [],
      staffRecipientIds, recipientPermissions: unassigned ? [CONNECT_PERMISSIONS.inboxShared] : [], deepLink: `/connect/${conversation.id}`,
    };
    await writeMessageSent(db, tenantId, payload);
  }

  /**
   * Bấm nút trên thẻ (`card-action`): kiểm người xem vào được hội thoại, nút đúng phía và đủ quyền cổng, ghi chú khi nút cần; gọi bộ xử lý đã đăng ký theo
   * nguồn; ghi một lần (bấm lại 409), chốt thẻ (`resolved`), tin hệ thống và báo nhân viên. Không đổi dữ liệu kế toán ở CRM.
   */
  async cardAction(tenantId: string, viewer: Viewer, conversationId: string, messageId: string, body: ConnectErpCardActionBody | undefined): Promise<{ message: ConnectMessageView }> {
    const access = await this.chat.access(tenantId, viewer, conversationId);
    this.chat.assertActive(access);
    const id = requireUuid(messageId, 'Mã tin');
    const db = await this.databases.pool(tenantId);
    const row = await crmStore.cardMessage(db, access.conversation.id, id);
    if (!row || row.deleted_at) throw new NotFoundException('Không tìm thấy thẻ.');
    const stored = row.erp_card;
    const card = crmStore.publicCard(stored);
    if (!card || !isErpCardMessage({ kind: row.kind, erpCard: card })) throw new BadRequestException('Tin này không phải thẻ ERP.');
    if (card.resolved) throw new ConflictException('Thẻ đã được xử lý.');
    const action = card.actions.find((a) => a.id === body?.actionId);
    if (!action) throw new BadRequestException('Nút không hợp lệ.');
    const note = typeof body?.note === 'string' ? body.note.replace(/\s+/g, ' ').trim() : '';
    if (note.length > NOTE_MAX) throw new BadRequestException(`Ghi chú tối đa ${NOTE_MAX} ký tự.`);
    if (action.needsNote && !note) throw new BadRequestException('Vui lòng ghi nội dung cần chỉnh sửa.');
    let permissions: ConnectPortalPermission[] = [];
    let crmCustomerId: string | null = stored?._ctx?.crmCustomerId ?? null;
    if (viewer.type === 'customer') {
      const account = await crmStore.accountCrm(db, viewer.id);
      permissions = account?.portalPermissions ?? [];
      // Thẻ của khách hàng CRM khác (vd. nhóm nhiều công ty): khách không chốt hộ.
      if (crmCustomerId && account?.crmCustomerId !== crmCustomerId) throw new ForbiddenException('Thẻ này không thuộc công ty của bạn.');
      crmCustomerId = account?.crmCustomerId ?? crmCustomerId;
      await this.limit('action', tenantId, viewer.id);
    }
    const check = actionAllowed(action, viewer, permissions);
    if (!check.ok) throw new ForbiddenException(check.reason);
    const handler = this.actions.get(card.source, action.id);
    if (!handler) throw new BadRequestException('Nút này chưa được hỗ trợ.');
    if (!(await crmStore.hasRelation(db, 'connect_schema.erp_card_actions'))) throw new ServiceUnavailableException('Cơ sở dữ liệu của công ty chưa được cập nhật cho thẻ ERP.');
    const result = (await handler({ tenantId, viewer, conversationId: access.conversation.id, messageId: id, card, action, note: note || null, portalPermissions: permissions, crmCustomerId })) ?? {};
    const at = new Date().toISOString();
    const resolved = { actionId: action.id, label: action.label, byName: viewer.name, at, note: note || null };
    // Bộ xử lý dựng lại thẻ (W5: "Báo cáo xử lý" sau nghiệm thu) thì lấy thẻ mới, giữ ngữ cảnh nội bộ của thẻ cũ.
    const resolvedCard: crmStore.StoredErpCard = result.card
      ? { ...result.card, actions: [], status: result.status ?? result.card.status, resolved: result.card.resolved ?? resolved, ...(stored?._ctx ? { _ctx: stored._ctx } : {}) }
      : { ...(stored as crmStore.StoredErpCard), actions: [], status: result.status ?? card.status, resolved };
    const text = result.systemText === null ? null : (result.systemText ?? `${viewer.name} đã bấm “${action.label}” trên ${card.code}`).slice(0, 500);
    await this.databases.transaction(tenantId, async (tx) => {
      const inserted = await crmStore.insertCardAction(tx, { messageId: id, conversationId: access.conversation.id, source: card.source, recordId: card.recordId, actionId: action.id, note: note || null, actorType: viewer.type, actorId: viewer.id, actorName: viewer.name, crmCustomerId });
      if (!inserted) throw new ConflictException('Thẻ đã được xử lý.');
      await crmStore.updateCard(tx, id, resolvedCard);
      await store.audit(tx, { actorType: viewer.type, actorId: viewer.id, action: 'erp-card.action', targetType: 'message', targetId: id, detail: { source: card.source, recordId: card.recordId, actionId: action.id } });
      if (text) {
        const system = await store.insertMessage(tx, { conversationId: access.conversation.id, senderType: 'system', senderId: null, senderName: 'Hệ thống', body: text, clientMsgId: null, kind: 'system' });
        await store.touchConversationLast(tx, access.conversation.id, text, system.row.created_at);
        await this.emitSent(tx, tenantId, access.conversation, { ...asActor(viewer) }, system.row.id, text, result.notifyStaffIds ?? []);
      } else {
        // Không có dòng hệ thống (phân hệ tự báo sau): vẫn báo các bên tải lại thẻ.
        const customers = (await store.activeParticipants(tx, access.conversation.id)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
        await writeChanged(tx, tenantId, { conversationId: access.conversation.id, change: 'conversation', actorType: viewer.type, actorId: viewer.id, customerRecipientIds: customers });
      }
    });
    const fresh = await store.messageById(db, access.conversation.id, id);
    if (!fresh) throw new NotFoundException('Không tìm thấy thẻ.');
    const [view] = await this.chat.messageViews(tenantId, viewer, [fresh]);
    return { message: view };
  }

  /* ===================================================== Làm mới thẻ ===================================================== */

  /**
   * Móc của `ConnectChat.messageViews`: có người mở hội thoại mà thẻ CRM cũ hơn `cardRefreshSeconds` thì làm mới ở nền (không chờ). CRM không phát sự kiện
   * đổi trạng thái đơn (chỉ có sự kiện giao hàng), nên thẻ làm mới khi mở hội thoại và theo nhịp quét `cardSweepMinutes` (xem `startSweep`).
   */
  observe(tenantId: string, rows: ReadonlyArray<{ id: string; erp_card: crmStore.StoredErpCard }>): void {
    void (async () => {
      const settings = await crmStore.crmSettings(await this.databases.pool(tenantId)).catch(() => null);
      const maxAge = (settings?.cardRefreshSeconds ?? 120) * 1000;
      for (const row of rows) {
        const card = row.erp_card;
        if (!card || !isCrmSource(card.source) || !(REFRESH_SOURCES as readonly string[]).includes(card.source) || card._ctx?.closed || card.resolved) continue;
        if (Date.now() - Date.parse(card.updatedAt) < maxAge) continue;
        // Thẻ không đổi thì `updatedAt` giữ nguyên: nhớ lần hỏi CRM gần nhất để mỗi bản ghi chỉ hỏi lại sau `cardRefreshSeconds`, dù nhiều người mở hội thoại.
        const key = `${tenantId}:${card.source}:${card.recordId}`;
        if (Date.now() - (this.refreshing.get(key) ?? 0) < maxAge) continue;
        void this.refreshRecord(tenantId, card.source, card.recordId, card._ctx?.crmCustomerId ?? null).catch(() => undefined);
      }
    })().catch(() => undefined);
  }

  /** Làm mới mọi thẻ của một bản ghi: thẻ đổi → cập nhật cùng tin, báo các bên tải lại; trạng thái đổi → bot báo vào chat; đơn đóng → lưu trữ nhóm của đơn. */
  async refreshRecord(tenantId: string, source: ConnectErpCardSource, recordId: string, crmCustomerId: string | null): Promise<number> {
    if (!crmCustomerId) return 0;
    const key = `${tenantId}:${source}:${recordId}`;
    const started = this.refreshing.get(key);
    if (started && Date.now() - started < 15_000) return 0;
    this.refreshing.set(key, Date.now());
    if (this.refreshing.size > 2000) this.refreshing.delete(this.refreshing.keys().next().value as string);
    let data: CrmPortalCardData;
    try {
      data = await this.crm.internal<CrmPortalCardData>(tenantId, `customers/${crmCustomerId}/cards/${source}/${encodeURIComponent(recordId)}`);
    } catch (error) {
      // Bản ghi không còn (bị xoá/khác khách): đánh dấu đóng để thôi quét.
      if (error instanceof NotFoundException) await this.markClosed(tenantId, source, recordId);
      return 0;
    }
    const next = buildCrmCard(data, { tenantCode: await this.tenantCode(tenantId), crmCustomerId, now: new Date().toISOString() });
    const closed = cardClosed(data);
    const db = await this.databases.pool(tenantId);
    const rows = await crmStore.cardsOfRecord(db, source, recordId);
    let updated = 0;
    const announced = new Set<string>();
    for (const row of rows) {
      const merged = mergeRefreshedCard(row.erp_card, next, { crmCustomerId, closed });
      if (!merged.changed) continue;
      updated += 1;
      await this.databases.transaction(tenantId, async (tx) => {
        // Chỉ ghi khi thẻ trong DB vẫn là bản vừa đọc (hai máy chủ cùng làm mới: một bên thắng, bot không báo trùng).
        const result = await tx.query(`UPDATE connect_schema.messages SET erp_card = $2::jsonb, updated_at = now() WHERE id = $1 AND erp_card = $3::jsonb`, [row.id, JSON.stringify(merged.card), JSON.stringify(row.erp_card)]);
        if ((result as { rowCount?: number | null }).rowCount === 0) return;
        const conversation = await store.conversationById(tx, row.conversation_id);
        if (!conversation) return;
        const customers = (await store.activeParticipants(tx, conversation.id)).filter((m) => m.participant_type === 'customer').map((m) => m.participant_id);
        await writeChanged(tx, tenantId, { conversationId: conversation.id, change: 'message', actorType: 'system', actorId: null, customerRecipientIds: customers });
        const text = merged.statusChanged && !row.erp_card.resolved ? statusChangeText(merged.card) : null;
        if (text && !announced.has(conversation.id) && !conversation.dissolved_at) {
          announced.add(conversation.id);
          const system = await store.insertMessage(tx, { conversationId: conversation.id, senderType: 'system', senderId: null, senderName: 'Hệ thống', body: text, clientMsgId: null, kind: 'system' });
          await store.touchConversationLast(tx, conversation.id, text, system.row.created_at);
          await this.emitSent(tx, tenantId, conversation, { type: 'system', id: null, name: (await this.tenant(tenantId).catch(() => null))?.name ?? 'Hệ thống' }, system.row.id, text);
        }
      });
    }
    if (source === 'crm.order' && data.source === 'crm.order' && updated > 0) {
      // Đơn Hoàn tất / Huỷ: lưu trữ các nhóm gắn đơn; đơn mở lại: bỏ lưu trữ (phần nhóm W3 cài `archiveGroupsForOrder`/`restoreGroupsForOrder`).
      if (data.order.closed) await this.archiver.archiveGroupsForOrder(tenantId, recordId).catch(() => undefined);
      else await this.archiver.restoreGroupsForOrder(tenantId, recordId).catch(() => undefined);
    }
    return updated;
  }

  private async markClosed(tenantId: string, source: string, recordId: string): Promise<void> {
    const db = await this.databases.pool(tenantId);
    await db.query(
      `UPDATE connect_schema.messages SET erp_card = jsonb_set(erp_card, '{_ctx,closed}', 'true'::jsonb, true) WHERE kind = 'erp_card' AND erp_card ->> 'source' = $1 AND erp_card ->> 'recordId' = $2 AND erp_card ? '_ctx'`,
      [source, recordId],
    ).catch(() => undefined);
  }

  /** Một lượt quét: mỗi công ty bật CRM, tối đa 100 bản ghi có thẻ còn mở trong 90 ngày. */
  async sweep(): Promise<number> {
    let total = 0;
    for (const tenantId of await this.tenantIds().catch(() => [] as string[])) {
      try {
        const db = await this.databases.pool(tenantId);
        if (!(await crmStore.hasConnectColumn(db, 'messages', 'erp_card'))) continue;
        const settings = await crmStore.crmSettings(db);
        if (settings.cardSweepMinutes === 0 || !(await this.crm.enabled(tenantId))) continue;
        for (const record of await crmStore.openCardRecords(db, REFRESH_SOURCES, 90, 100)) {
          total += await this.refreshRecord(tenantId, record.source as ConnectErpCardSource, record.record_id, record.crm_customer_id).catch(() => 0);
        }
      } catch {
        /* công ty chưa sẵn sàng: lần sau thử lại */
      }
    }
    return total;
  }

  /** Nhịp quét chung (mặc định 10 phút, `CONNECT_CARD_SWEEP_MINUTES`; từng công ty tắt bằng `cardSweepMinutes = 0`). */
  startSweep(minutes = Number(process.env['CONNECT_CARD_SWEEP_MINUTES'] ?? 10)): void {
    if (this.timer || !(minutes > 0)) return;
    this.timer = setInterval(() => void this.sweep().catch(() => undefined), minutes * 60_000);
    this.timer.unref?.();
  }

  stopSweep(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

/** Dùng trong test: thẻ của DTO tin không bao giờ mang ngữ cảnh nội bộ. */
export function cardOf(view: Pick<ConnectMessageView, 'erpCard'>): ConnectErpCard | null {
  return view.erpCard ?? null;
}

/**
 * Chọn đích tự gắn từ kết quả khớp SĐT của CRM: đúng MỘT khách hàng CRM, và nhiều nhất MỘT người liên hệ khớp (khớp cả số công ty lẫn số người liên hệ của cùng
 * khách thì gắn kèm người liên hệ đó). Khớp 0, nhiều khách hàng, hay nhiều người liên hệ cùng số → `null` (không đoán).
 */
export function pickAutoLink(matches: readonly CrmPortalPhoneMatch[]): (CrmPortalPhoneMatch & { readonly contactId: string | null }) | null {
  if (matches.length === 0) return null;
  const customers = new Set(matches.map((m) => m.customerId));
  if (customers.size !== 1) return null;
  const contacts = [...new Set(matches.map((m) => m.contactId).filter((id): id is string => Boolean(id)))];
  if (contacts.length > 1) return null;
  const contactId = contacts[0] ?? null;
  return matches.find((m) => m.contactId === contactId) ?? { ...matches[0], contactId };
}
