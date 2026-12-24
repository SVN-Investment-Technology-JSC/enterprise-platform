import type { CrmPortalCardData, CrmPortalCustomer, CrmPortalOrderDetail, CrmPortalOrderSummary } from '@enterprise-platform/contracts-integration';
import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import type { ConnectCrmPort } from './connect-crm-client.js';
import { ConnectCrmService } from './connect-crm.service.js';
import { customerViewer } from './connect-customer.service.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { ErpCardActionRegistry, registerPaymentTermActions } from './connect-erp-cards.js';
import { ConnectPromotions } from './connect-promotions.js';
import type { StaffPrincipal } from './connect-staff.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

const CRM_CUSTOMER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER_CRM_CUSTOMER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ORDER = '11111111-1111-4111-8111-111111111111';
const TERM = '22222222-2222-4222-8222-222222222222';

async function rejects(promise: Promise<unknown>, status: number) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  expect(error?.getStatus?.()).toBe(status);
}

function summary(overrides: Partial<CrmPortalOrderSummary> = {}): CrmPortalOrderSummary {
  return {
    id: ORDER, code: 'DH2600042', title: 'Linh kiện thay thế (12 mục)', status: 'CONFIRMED', statusLabel: 'Đã xác nhận', stage: 'in_progress', stageLabel: 'Đang thực hiện', tone: 'info',
    progressPercent: 55, late: false, lateDays: 0, orderDate: '2026-12-01', expectedDeliveryDate: '2026-12-25', nextDeliveryDate: null, deliveredAt: null, totalAmount: 45_600_000, outstanding: 45_600_000,
    paidPercent: 0, contract: null, ownerName: 'Lan', delay: null, customerActions: [], summaryLine: '55% · Dự kiến giao 25/12', closed: false, deliveredRatio: 0, projectId: null, updatedAt: '2026-12-22T00:00:00.000Z',
    ...overrides,
  };
}

/** Bán hàng giả: chỉ trả dữ liệu của `CRM_CUSTOMER` (khách khác 404 như route nội bộ thật). */
class FakeCrm implements ConnectCrmPort {
  order = summary();
  termStatus: 'INVOICED' | 'PAID' = 'INVOICED';
  calls: string[] = [];
  async enabled() {
    return true;
  }
  private customer(id: string) {
    if (id !== CRM_CUSTOMER) throw Object.assign(new Error('404'), { getStatus: () => 404 });
  }
  async internal<T>(_tenantId: string, path: string): Promise<T> {
    this.calls.push(`internal:${path}`);
    const [, id, rest, ...tail] = path.split('/');
    if (path.startsWith('customers/by-phone')) return { items: [] } as T;
    if (path.startsWith('customer-groups/customers')) return { items: [CRM_CUSTOMER] } as T;
    this.customer(id);
    if (!rest) return { id: CRM_CUSTOMER, code: 'KH0123', name: 'Cty Minh Phát', contacts: [{ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', fullName: 'Anh Hùng', title: null, phone: '0903123456' }] } as CrmPortalCustomer as T;
    if (rest === 'orders' && tail.length === 0) return { items: [this.order] } as T;
    if (rest === 'orders') return { ...this.order, timeline: [], contractDetail: null, documents: [], payment: { total: 1, paid: 0, outstanding: 1, paidPercent: 0, terms: [] }, deliveries: [], lines: [] } as CrmPortalOrderDetail as T;
    if (rest === 'refs') return { items: [{ source: 'crm.order', recordId: ORDER, code: 'DH2600042', title: 'Linh kiện', statusLabel: 'Đang thực hiện' }] } as T;
    if (rest === 'cards') return this.card(tail[0]) as T;
    throw new Error(`unexpected ${path}`);
  }
  async staff<T>(_forward: unknown, path: string): Promise<T> {
    this.calls.push(`staff:${path}`);
    const [, id, rest, ...tail] = path.split('/');
    this.customer(id);
    if (!rest) return { id: CRM_CUSTOMER, code: 'KH0123', name: 'Cty Minh Phát', contacts: [] } as T;
    if (rest === 'cards') return this.card(tail[0]) as T;
    if (rest === 'refs') return { items: [] } as T;
    throw new Error(`unexpected ${path}`);
  }
  card(source: string): CrmPortalCardData {
    if (source === 'crm.payment_term') {
      return { source, orderCode: 'DH2600042', term: { id: TERM, contractId: 'c', contractCode: 'HD2600047', seq: 2, name: 'Thanh toán đợt 2', percent: null, amount: 45_600_000, condition: 'DATE', conditionLabel: 'Theo ngày', dueDate: '2026-12-30', status: this.termStatus, statusLabel: 'Đã ghi nợ', paid: this.termStatus === 'PAID' } };
    }
    return { source: 'crm.order', order: this.order, itemCount: 12 };
  }
}

integration('ERP Connect ↔ CRM: gắn khách, đơn hàng, thẻ ERP, khuyến mãi (PostgreSQL tạm)', () => {
  let h: Harness;
  let crm: FakeCrm;
  let service: ConnectCrmService;
  let promotions: ConnectPromotions;
  const archived: string[] = [];
  const A = () => h.tenants.a;
  const forward = { token: 'nhan-vien', csrf: 'csrf' };
  let phoneSeq = 0;
  let ipSeq = 0;

  beforeAll(async () => {
    h = await buildHarness();
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);
  beforeEach(() => {
    crm = new FakeCrm();
    const registry = new ErpCardActionRegistry();
    registerPaymentTermActions(registry);
    service = new ConnectCrmService(h.databases, h.chat, h.staff, crm, h.rates, registry, { archiveGroupsForOrder: async (_t, id) => void archived.push(id), restoreGroupsForOrder: async () => undefined }, async (id) => (id === A().id ? { slug: A().slug, name: A().name } : null));
    h.chat.cardObserver = null;
    promotions = new ConnectPromotions(h.databases, h.staff, crm);
  });

  async function linkedCustomer(tenant: TestTenant, linker: StaffPrincipal, permissions: string[] = ['chat', 'orders.view']): Promise<{ principal: CustomerPrincipal; conversationId: string }> {
    phoneSeq += 1;
    const created = await h.staff.createCustomer(linker, { displayName: 'Anh Hùng', phone: `09${String(41000000 + phoneSeq).padStart(8, '0')}` }, tenant.slug);
    await service.setLink(linker, forward, created.customer.id, { crmCustomerId: CRM_CUSTOMER, portalPermissions: permissions as never });
    const issued = await h.auth.startGuest({ tenantCode: tenant.slug, invitationCode: created.code }, CTX(`198.51.104.${(++ipSeq % 200) + 1}`));
    const claims = h.tokens.verify(issued.accessToken);
    return { principal: { kind: 'customer', tenantId: tenant.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: 'Anh Hùng' }, conversationId: created.conversationId };
  }

  it('gắn khách: chỉ người có connect.crm.link; quyền cổng chuẩn hoá; nhật ký', async () => {
    const linker = await A().newStaff('Sale gắn CRM', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all', 'connect.crm.link']);
    const plain = await A().newStaff('Sale thường', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all']);
    const created = await h.staff.createCustomer(linker, { displayName: 'Khách gắn' }, A().slug);
    await rejects(service.setLink(plain, forward, created.customer.id, { crmCustomerId: CRM_CUSTOMER }), 403);
    // Khách hàng CRM ngoài phạm vi CRM của nhân viên (Bán hàng trả 404).
    await rejects(service.setLink(linker, forward, created.customer.id, { crmCustomerId: OTHER_CRM_CUSTOMER }), 404);
    const view = await service.setLink(linker, forward, created.customer.id, { crmCustomerId: CRM_CUSTOMER, portalPermissions: ['documents.approve'] });
    expect(view).toMatchObject({ link: { crmCustomerId: CRM_CUSTOMER, crmCustomerCode: 'KH0123' }, portalPermissions: ['chat', 'orders.view', 'documents.approve'], canEdit: true });
    const audit = await A().pool.query(`SELECT action FROM connect_schema.audit_logs WHERE target_id = $1 AND action = 'customer.crm-link'`, [created.customer.id]);
    expect(audit.rowCount).toBe(1);
  });

  it('lời mời gắn sẵn CRM: trang mời hiện "KH0123 – Cty Minh Phát"; khách vào là đã gắn', async () => {
    const linker = await A().newStaff('Sale mời', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.crm.link']);
    const link = await service.validateLink(linker, forward, { crmCustomerId: CRM_CUSTOMER });
    const invitation = await h.staff.createInvitation(linker, { kind: 'tenant', label: 'Minh Phát' }, A().slug);
    await service.applyInvitationLink(linker, invitation.invitation.id, link);
    // Trang mời đọc tên khách hàng thẳng từ bảng CRM của tenant (`crm_schema.customers`); harness không cài module CRM nên dựng bảng tối thiểu.
    await A().pool.query(`CREATE SCHEMA IF NOT EXISTS crm_schema; CREATE TABLE IF NOT EXISTS crm_schema.customers (id uuid PRIMARY KEY, code text, name text)`);
    await A().pool.query(`INSERT INTO crm_schema.customers (id, code, name) VALUES ($1, 'KH0123', 'Cty Minh Phát') ON CONFLICT (id) DO NOTHING`, [CRM_CUSTOMER]);
    const portal = await h.auth.portal(A().slug, invitation.code);
    expect(portal.invitation?.crmCustomerLabel).toBe('KH0123 – Cty Minh Phát');
    const issued = await h.auth.startGuest({ tenantCode: A().slug, invitationCode: invitation.code, displayName: 'Chị Mai' }, CTX('198.51.104.250'));
    const accountId = h.tokens.verify(issued.accessToken)?.accountId as string;
    const row = await A().pool.query(`SELECT crm_customer_id, portal_permissions FROM connect_schema.customer_accounts WHERE id = $1`, [accountId]);
    expect(row.rows[0]).toMatchObject({ crm_customer_id: CRM_CUSTOMER, portal_permissions: ['chat', 'orders.view'] });
  });

  it('tab Đơn hàng: gác quyền orders.view, gọi CRM kèm khách hàng của chính tài khoản, không lộ id dự án', async () => {
    const linker = await A().newStaff('Sale đơn', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all', 'connect.crm.link']);
    const { principal } = await linkedCustomer(A(), linker, ['chat']);
    expect(await service.customerOrders(principal)).toMatchObject({ state: 'no_permission', orders: [] });
    await rejects(service.customerOrder(principal, ORDER), 403);
    await service.setPermissions(linker, principal.accountId, ['chat', 'orders.view']);
    crm.order = summary({ projectId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' });
    const list = await service.customerOrders(principal);
    expect(list).toMatchObject({ state: 'ok', companyName: 'Cty Minh Phát', kpis: { total: 1, inProgress: 1 } });
    expect(list.orders[0].projectId).toBeNull();
    expect(crm.calls).toContain(`internal:customers/${CRM_CUSTOMER}/orders`);
  });

  it('thẻ ERP: khách gửi thẻ đơn của mình; nhân viên gửi "hoá đơn"; xác nhận cần documents.approve, bấm lại 409, tin hệ thống, không đổi CRM', async () => {
    const linker = await A().newStaff('Sale thẻ', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all', 'connect.crm.link']);
    const { principal, conversationId } = await linkedCustomer(A(), linker, ['chat', 'orders.view']);
    const viewer = customerViewer(principal);
    const sent = await service.sendCard(A().id, viewer, conversationId, { source: 'crm.order', recordId: ORDER }, null);
    expect(sent.message).toMatchObject({ kind: 'erp_card', erpCard: { source: 'crm.order', code: 'DH2600042', icon: 'package' } });
    expect(JSON.stringify(sent.message)).not.toContain('_ctx');
    await rejects(service.sendCard(A().id, viewer, conversationId, { source: 'crm.payment_term', recordId: TERM }, null), 400);
    const page = await h.chat.page(A().id, viewer, conversationId, {});
    expect(page.conversation.lastMessage?.excerpt).toContain('[Đơn hàng] DH2600042');

    const staffViewer = h.staff.viewerOf(linker);
    const invoice = await service.sendCard(A().id, staffViewer, conversationId, { source: 'crm.payment_term', recordId: TERM }, forward);
    const messageId = invoice.message.id;
    await rejects(service.cardAction(A().id, viewer, conversationId, messageId, { actionId: 'confirm' }), 403);
    await rejects(service.cardAction(A().id, staffViewer, conversationId, messageId, { actionId: 'confirm' }), 403);
    await service.setPermissions(linker, principal.accountId, ['documents.approve']);
    await rejects(service.cardAction(A().id, viewer, conversationId, messageId, { actionId: 'request_change' }), 400);
    const done = await service.cardAction(A().id, viewer, conversationId, messageId, { actionId: 'confirm' });
    expect(done.message.erpCard).toMatchObject({ actions: [], resolved: { actionId: 'confirm', byName: 'Anh Hùng' }, status: { label: 'Khách đã xác nhận' } });
    await rejects(service.cardAction(A().id, viewer, conversationId, messageId, { actionId: 'confirm' }), 409);
    const system = await A().pool.query(`SELECT body FROM connect_schema.messages WHERE conversation_id = $1 AND kind = 'system' ORDER BY seq DESC LIMIT 1`, [conversationId]);
    expect(system.rows[0].body).toContain('Anh Hùng đã xác nhận');
    expect(crm.calls.some((c) => c.includes('PUT'))).toBe(false);
    const detail = await service.customerOrder(principal, ORDER);
    expect(detail.acks).toEqual([]);
  });

  it('làm mới thẻ: trạng thái CRM đổi → cùng tin cập nhật, bot báo một lần, đơn đóng → lưu trữ nhóm', async () => {
    const linker = await A().newStaff('Sale làm mới', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all', 'connect.crm.link']);
    const { principal, conversationId } = await linkedCustomer(A(), linker);
    const sent = await service.sendCard(A().id, customerViewer(principal), conversationId, { source: 'crm.order', recordId: ORDER }, null);
    crm.order = summary({ status: 'DONE', stage: 'done', stageLabel: 'Hoàn tất', tone: 'success', progressPercent: 100, closed: true });
    expect(await service.refreshRecord(A().id, 'crm.order', ORDER, CRM_CUSTOMER)).toBeGreaterThan(0);
    const page = await h.chat.page(A().id, customerViewer(principal), conversationId, {});
    expect(page.messages.find((m) => m.id === sent.message.id)?.erpCard).toMatchObject({ status: { label: 'Trạng thái: Hoàn tất' }, progressPercent: 100 });
    expect(page.messages.filter((m) => m.kind === 'system' && m.body.includes('chuyển sang: Hoàn tất'))).toHaveLength(1);
    expect(archived).toContain(ORDER);
  });

  it('khuyến mãi: chỉ người có quyền; khách tắt nhận bị bỏ qua; hạn mức đợt/ngày', async () => {
    const linker = await A().newStaff('Sale KM', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all', 'connect.crm.link']);
    const marketer = await A().newStaff('Marketing', [], ['connect.inbox.view', 'connect.promotion.send']);
    const one = await linkedCustomer(A(), linker);
    const two = await linkedCustomer(A(), linker);
    await service.setPromotionPrefs(two.principal, false);
    await rejects(promotions.send(linker, { title: 'KM', content: 'Giảm giá', audience: { kind: 'all' } }), 403);
    const result = await promotions.send(marketer, { title: 'Giảm 10% bảo trì', content: 'Ưu đãi cuối năm', audience: { kind: 'customers', crmCustomerIds: [CRM_CUSTOMER] } });
    expect(result.recipients).toBeGreaterThanOrEqual(1);
    const cards = await A().pool.query(`SELECT conversation_id FROM connect_schema.messages WHERE kind = 'erp_card' AND erp_card ->> 'source' = 'crm.promotion' AND erp_card ->> 'recordId' = $1`, [result.id]);
    expect(cards.rows.map((r) => r.conversation_id)).toContain(one.conversationId);
    expect(cards.rows.map((r) => r.conversation_id)).not.toContain(two.conversationId);
    await A().pool.query(`UPDATE connect_schema.settings SET crm_settings = '{"promotionDailyMax": 1}'::jsonb WHERE id = 1`);
    await rejects(promotions.send(marketer, { title: 'Lần 2', content: 'x', audience: { kind: 'all' } }), 429);
    await A().pool.query(`UPDATE connect_schema.settings SET crm_settings = NULL WHERE id = 1`);
  });

  it('cô lập công ty: khách công ty B không đọc được đơn của công ty A', async () => {
    const linkerB = await h.tenants.b.newStaff('Sale B', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.customer.view_all']);
    const created = await h.staff.createCustomer(linkerB, { displayName: 'Khách B' }, h.tenants.b.slug);
    const issued = await h.auth.startGuest({ tenantCode: h.tenants.b.slug, invitationCode: created.code }, CTX('198.51.104.251'));
    const claims = h.tokens.verify(issued.accessToken);
    const principal: CustomerPrincipal = { kind: 'customer', tenantId: h.tenants.b.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: 'Khách B' };
    expect(await service.customerOrders(principal)).toMatchObject({ state: 'not_linked', orders: [] });
  });
});
