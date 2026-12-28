import type { ConnectErpCard } from '@enterprise-platform/contracts-connect';
import type { CrmPortalCardData, CrmPortalOrderSummary } from '@enterprise-platform/contracts-integration';
import { publicCard, mergeCrmSettings } from './connect-crm-store.js';
import { ConnectCrmService, pickAutoLink } from './connect-crm.service.js';
import {
  actionAllowed,
  buildCrmCard,
  buildPromotionCard,
  ErpCardActionRegistry,
  mergeRefreshedCard,
  orderCardStages,
  PAYMENT_TERM_ACTIONS,
  registerPaymentTermActions,
  statusChangeText,
} from './connect-erp-cards.js';
import { cleanAudience, cleanPromotionBody } from './connect-promotions.js';
import type { ConnectCrmPort } from './connect-crm-client.js';

const CUSTOMER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROJECT = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const ctx = { tenantCode: 'savina', crmCustomerId: CUSTOMER, now: '2026-12-23T00:00:00.000Z' };

function summary(overrides: Partial<CrmPortalOrderSummary> = {}): CrmPortalOrderSummary {
  return {
    id: '11111111-1111-4111-8111-111111111111', code: 'DH2600042', title: 'Linh kiện thay thế (12 mục)', status: 'DELIVERING', statusLabel: 'Đang giao', stage: 'delivering',
    stageLabel: 'Đang giao', tone: 'info', progressPercent: 80, late: false, lateDays: 0, orderDate: '2026-12-01', expectedDeliveryDate: '2026-12-25', nextDeliveryDate: '2026-12-25',
    deliveredAt: null, totalAmount: 45_600_000, outstanding: 45_600_000, paidPercent: 0, contract: { id: 'c1', code: 'HD2600047', status: 'ACTIVE', statusLabel: 'Đã ký', signed: true, signedDate: '2026-12-02' },
    ownerName: 'Mai', delay: null, customerActions: [], summaryLine: '80% · Dự kiến giao 25/12', closed: false, deliveredRatio: 0.8, projectId: null, updatedAt: '2026-12-22T00:00:00.000Z',
    ...overrides,
  };
}

describe('bộ dựng thẻ ERP (mẫu màn 4, 7, 26, 27)', () => {
  it('thẻ đơn: 📦 mã, "12 mặt hàng · 45.600.000đ", trạng thái, tiến độ, đường dẫn hai phía', () => {
    const card = buildCrmCard({ source: 'crm.order', order: summary(), itemCount: 12 }, ctx);
    expect(card).toMatchObject({ source: 'crm.order', icon: 'package', code: 'DH2600042', progressPercent: 80, status: { label: 'Trạng thái: Đang giao', tone: 'info' }, actions: [] });
    expect(card.lines[0]).toBe('12 mặt hàng · 45.600.000đ');
    expect(card.links).toEqual({ customerPath: '/savina/don-hang/11111111-1111-4111-8111-111111111111', staffPath: `/customers?crm=${CUSTOMER}&order=11111111-1111-4111-8111-111111111111` });
    expect(orderCardStages(summary()).map((s) => `${s.label}:${s.state}`)).toEqual(['Đặt hàng:done', 'Ký HĐ:done', 'Thực hiện:done', 'Giao hàng:current', 'Hoàn tất:todo']);
  });

  it('thẻ đơn trễ: nhãn TRỄ, màu đỏ', () => {
    const card = buildCrmCard({ source: 'crm.order', order: summary({ stage: 'in_progress', late: true, lateDays: 2, tone: 'danger', stageLabel: 'Đang thực hiện' }), itemCount: 1 }, ctx);
    expect(card.status).toEqual({ label: 'Trạng thái: Đang thực hiện · TRỄ 2 ngày', tone: 'danger' });
  });

  it('thẻ "hoá đơn" = đợt thanh toán: 🧾, Chờ xác nhận, [Xác nhận] [Yêu cầu chỉnh sửa] cần quyền phê duyệt chứng từ', () => {
    const data: CrmPortalCardData = {
      source: 'crm.payment_term',
      orderCode: 'DH2600042',
      term: { id: 't2', contractId: 'c1', contractCode: 'HD2600047', seq: 2, name: 'Thanh toán đợt 2', percent: 70, amount: 45_600_000, condition: 'DATE', conditionLabel: 'Theo ngày', dueDate: '2026-12-30', status: 'INVOICED', statusLabel: 'Đã ghi nợ', paid: false },
    };
    const card = buildCrmCard(data, ctx);
    expect(card).toMatchObject({ icon: 'receipt', code: 'HD2600047 · Đợt 2', status: { label: 'Chờ xác nhận', tone: 'warning' } });
    expect(card.lines[0]).toBe('45.600.000đ');
    expect(card.actions.map((a) => [a.id, a.label, a.requiresPermission])).toEqual([
      ['confirm', 'Xác nhận', 'documents.approve'],
      ['request_change', 'Yêu cầu chỉnh sửa', 'documents.approve'],
    ]);
    const paid = buildCrmCard({ ...data, term: { ...data.term, status: 'PAID', paid: true } }, ctx);
    expect(paid.actions).toEqual([]);
    expect(paid.status).toEqual({ label: 'Đã thanh toán', tone: 'success' });
  });

  it('thẻ hợp đồng đã ký nền xanh lá (màn 27), thẻ công nợ "Tạo từ ERP · 1 click" (màn 7)', () => {
    const contract = buildCrmCard({ source: 'crm.contract', contract: { id: 'c1', code: 'HD2600050', status: 'ACTIVE', statusLabel: 'Đã ký', signed: true, signedDate: '2026-12-06', title: 'HĐ khuôn', typeLabel: 'Hợp đồng mua bán', validFrom: '2026-12-06', validTo: '2027-03-31', value: 120_000_000, warrantyMonths: 12, mainTerms: ['Bảo hành 12 tháng'], paymentTerms: [], documentId: null, appendixCount: 0 } }, ctx);
    expect(contract).toMatchObject({ accent: 'success', status: { label: 'Đã ký 06/12', tone: 'success' } });
    expect(contract.lines).toContain('Giá trị: 120.000.000đ (đã gồm VAT)');
    expect(contract.lines).toContain('Hiệu lực: 06/12/2026 → 31/03/2027');
    const debt = buildCrmCard({ source: 'crm.receivable_statement', statement: { month: '2026-11', label: 'Công nợ T11', opening: 0, debit: 128_400_000, credit: 0, closing: 128_400_000, entryCount: 3 } }, ctx);
    expect(debt).toMatchObject({ icon: 'bar-chart-3', code: 'Công nợ T11', recordId: `${CUSTOMER}:2026-11` });
    expect(debt.lines).toEqual(['128.400.000đ', expect.stringContaining('Đầu kỳ'), 'Tạo từ ERP · 1 click']);
  });

  it('thẻ khuyến mãi: 🎁, nền hồng, ảnh, thời hạn', () => {
    const card = buildPromotionCard({ id: 'p1', title: 'Giảm 10% bảo trì', content: 'Ưu đãi cuối năm', imageUrl: 'https://cdn.example/a.png', validFrom: '2026-12-20', validTo: '2027-01-15', crmPromotion: null }, ctx.now);
    expect(card).toMatchObject({ source: 'crm.promotion', icon: 'gift', accent: 'pink', imageUrl: 'https://cdn.example/a.png' });
    expect(card.lines).toContain('Áp dụng: 20/12/2026 → 15/01/2027');
  });
});

describe('quyền bấm nút thẻ', () => {
  const confirm = PAYMENT_TERM_ACTIONS[0];
  it('khách thiếu quyền phê duyệt chứng từ: bị chặn; có quyền: được', () => {
    expect(actionAllowed(confirm, { type: 'customer' }, ['chat', 'orders.view'])).toMatchObject({ ok: false });
    expect(actionAllowed(confirm, { type: 'customer' }, ['chat', 'orders.view', 'documents.approve'])).toEqual({ ok: true });
  });
  it('nút của khách: nhân viên không bấm hộ', () => {
    expect(actionAllowed(confirm, { type: 'staff' }, [])).toMatchObject({ ok: false });
  });
  it('sổ đăng ký: CRM đăng ký sẵn nút đợt thanh toán; phần khác đăng ký thêm được', async () => {
    const registry = new ErpCardActionRegistry();
    registerPaymentTermActions(registry);
    expect(registry.has('crm.payment_term', 'confirm')).toBe(true);
    expect(registry.has('maintenance.incident', 'accept')).toBe(false);
    registry.register('maintenance.incident', 'accept', async () => ({ systemText: 'ok' }));
    expect(registry.has('maintenance.incident', 'accept')).toBe(true);
    const card = buildCrmCard({ source: 'crm.payment_term', orderCode: null, term: { id: 't', contractId: 'c', contractCode: 'HD1', seq: 1, name: 'Cọc 30%', percent: 30, amount: 36_000_000, condition: 'SIGN', conditionLabel: 'Khi ký hợp đồng', dueDate: null, status: 'DUE', statusLabel: 'Đến hạn', paid: false } }, ctx);
    const result = await registry.get('crm.payment_term', 'request_change')?.({ tenantId: 't', viewer: { type: 'customer', id: ACCOUNT, name: 'Anh Hùng' }, conversationId: 'x', messageId: 'm', card, action: PAYMENT_TERM_ACTIONS[1], note: 'Sai MST', portalPermissions: ['documents.approve'], crmCustomerId: CUSTOMER });
    expect(result).toMatchObject({ systemText: 'Anh Hùng yêu cầu chỉnh sửa Cọc 30% (HD1 · Đợt 1): “Sai MST”', status: { tone: 'warning' } });
  });
});

describe('làm mới thẻ', () => {
  const base = { ...buildCrmCard({ source: 'crm.order', order: summary({ stage: 'in_progress', stageLabel: 'Đang thực hiện', progressPercent: 55 }), itemCount: 1 }, ctx), _ctx: { crmCustomerId: CUSTOMER } };
  it('trạng thái đổi → thẻ đổi + bot báo; nội dung như cũ → không ghi', () => {
    const next = buildCrmCard({ source: 'crm.order', order: summary(), itemCount: 1 }, ctx);
    const merged = mergeRefreshedCard(base, next, { crmCustomerId: CUSTOMER, closed: false });
    expect(merged).toMatchObject({ changed: true, statusChanged: true });
    expect(statusChangeText(merged.card)).toBe('Đơn DH2600042 chuyển sang: Đang giao');
    expect(mergeRefreshedCard(merged.card, next, { crmCustomerId: CUSTOMER, closed: false }).changed).toBe(false);
  });
  it('thẻ đã chốt giữ phần chốt và không hiện lại nút', () => {
    const term = buildCrmCard({ source: 'crm.payment_term', orderCode: null, term: { id: 't', contractId: 'c', contractCode: 'HD1', seq: 1, name: 'Cọc', percent: 30, amount: 1, condition: 'SIGN', conditionLabel: '', dueDate: null, status: 'DUE', statusLabel: 'Đến hạn', paid: false } }, ctx);
    const resolved = { ...term, actions: [], resolved: { actionId: 'confirm', label: 'Xác nhận', byName: 'Hùng', at: ctx.now } };
    const merged = mergeRefreshedCard(resolved, term, {});
    expect(merged.card.actions).toEqual([]);
    expect(merged.card.resolved?.byName).toBe('Hùng');
  });
  it('ngữ cảnh nội bộ của thẻ (_ctx) không bao giờ ra DTO', () => {
    expect(publicCard(base)).not.toHaveProperty('_ctx');
    expect(JSON.stringify(publicCard(base))).not.toContain(CUSTOMER.slice(0, 8) + '-cccc-4ccc-8ccc-cccccccccccc"}');
  });
});

describe('cài đặt và thông báo khuyến mãi', () => {
  it('cài đặt: mặc định khi trống, chặn giá trị ngoài khoảng', () => {
    expect(mergeCrmSettings(null)).toEqual({ promotionDailyMax: 3, promotionMaxRecipients: 2000, cardRefreshSeconds: 120, cardSweepMinutes: 10 });
    expect(mergeCrmSettings({ promotionDailyMax: 999, cardSweepMinutes: 0 })).toMatchObject({ promotionDailyMax: 3, cardSweepMinutes: 0 });
  });
  it('kiểm thân gửi khuyến mãi', () => {
    expect(() => cleanPromotionBody({ title: '', content: 'x', audience: { kind: 'all' } })).toThrow('tiêu đề');
    expect(() => cleanPromotionBody({ title: 'A', content: 'x', imageUrl: 'http://khong-an-toan', audience: { kind: 'all' } })).toThrow('https');
    expect(() => cleanPromotionBody({ title: 'A', content: 'x', validFrom: '2026-12-20', validTo: '2026-12-01', audience: { kind: 'all' } })).toThrow('Ngày kết thúc');
    expect(cleanPromotionBody({ title: ' Giảm  giá ', content: 'Nội dung', audience: { kind: 'groups', groupIds: [CUSTOMER, 'bad', CUSTOMER] } })).toMatchObject({ title: 'Giảm giá', audience: { kind: 'groups', groupIds: [CUSTOMER] } });
    expect(() => cleanAudience({ kind: 'customers', crmCustomerIds: [] })).toThrow('ít nhất');
  });
});

/* ------------------------------------------- Dịch vụ: gác quyền, danh sách trắng ------------------------------------------- */

function fakeDb(account: Partial<{ crm_customer_id: string | null; portal_permissions: string[] }>, extra: Record<string, unknown[]> = {}) {
  return {
    query: async (sql: string) => {
      if (sql.includes('FROM connect_schema.customer_accounts a')) {
        return { rows: [{ id: ACCOUNT, display_name: 'Anh Hùng', status: 'active', crm_customer_id: account.crm_customer_id ?? null, crm_contact_id: null, portal_permissions: account.portal_permissions ?? ['chat'], promotions_opt_out: false }] };
      }
      for (const [needle, rows] of Object.entries(extra)) if (sql.includes(needle)) return { rows };
      return { rows: [] };
    },
  };
}

function service(db: ReturnType<typeof fakeDb>, crm: Partial<ConnectCrmPort>) {
  const port: ConnectCrmPort = { enabled: async () => true, internal: async () => { throw new Error('internal'); }, staff: async () => { throw new Error('staff'); }, ...crm };
  const chat = { conversationViews: async () => [], scope: {}, access: async () => { throw new Error('access'); } };
  return new ConnectCrmService({ pool: async () => db, transaction: async (_t: string, work: (c: unknown) => Promise<unknown>) => work(db) } as never, chat as never, { requireAccess: async () => undefined } as never, port, null, new ErpCardActionRegistry(), { archiveGroupsForOrder: async () => undefined, restoreGroupsForOrder: async () => undefined }, async () => ({ slug: 'savina', name: 'SAVINA' }));
}

const principal = { kind: 'customer' as const, tenantId: 't', accountId: ACCOUNT, sessionId: 's', displayName: 'Anh Hùng' };

describe('tab Đơn hàng của khách: gác quyền cổng và danh sách trắng', () => {
  it('chưa gắn CRM / chưa có quyền xem đơn: không gọi CRM, không có dữ liệu', async () => {
    const internal = jest.fn();
    expect(await service(fakeDb({}), { internal }).customerOrders(principal)).toMatchObject({ state: 'not_linked', orders: [] });
    expect(await service(fakeDb({ crm_customer_id: CUSTOMER, portal_permissions: ['chat'] }), { internal }).customerOrders(principal)).toMatchObject({ state: 'no_permission', orders: [] });
    expect(internal).not.toHaveBeenCalled();
  });

  it('chi tiết đơn khi thiếu quyền: 403', async () => {
    await expect(service(fakeDb({ crm_customer_id: CUSTOMER, portal_permissions: ['chat'] }), {}).customerOrder(principal, '11111111-1111-4111-8111-111111111111')).rejects.toMatchObject({ status: 403 });
  });

  it('CRM gọi KÈM mã khách hàng của chính tài khoản; KPI; tiến độ dự án Workspace; không trả id dự án cho khách', async () => {
    const paths: string[] = [];
    const svc = service(fakeDb({ crm_customer_id: CUSTOMER, portal_permissions: ['chat', 'orders.view'] }, { 'workspace_schema.projects': [{ id: PROJECT, progress_percent: 100 }] }), {
      internal: async <T,>(_t: string, path: string): Promise<T> => {
        paths.push(path);
        if (path.endsWith('/orders')) return { items: [summary({ stage: 'in_progress', projectId: PROJECT, deliveredRatio: 0, progressPercent: 30, summaryLine: '30% · Dự kiến giao 25/12', late: true, customerActions: ['pay_term'] }), summary({ id: 'x2', closed: true, stage: 'done' })] } as T;
        return { id: CUSTOMER, code: 'KH0123', name: 'Cty Minh Phát', contacts: [] } as T;
      },
    });
    const result = await svc.customerOrders(principal);
    expect(paths).toEqual([`customers/${CUSTOMER}/orders`, `customers/${CUSTOMER}`]);
    expect(result).toMatchObject({ state: 'ok', companyName: 'Cty Minh Phát', kpis: { total: 2, inProgress: 1, late: 1, needsAction: 1 } });
    expect(result.orders[0]).toMatchObject({ projectId: null, progressPercent: 85, summaryLine: '85% · Dự kiến giao 25/12', chat: { conversationId: null, unread: 0 } });
    expect(JSON.stringify(result)).not.toContain(PROJECT);
  });
});

describe('gắn khách ↔ CRM: chỉ người có connect.crm.link', () => {
  it('thiếu quyền: 403 trước khi gọi CRM', async () => {
    const staff = jest.fn();
    const svc = service(fakeDb({}), { staff });
    const p = { tenantId: 't', userId: 'u', displayName: 'Lan', roles: [], permissions: ['connect.inbox.view'] };
    await expect(svc.validateLink(p, { token: 'x', csrf: null }, { crmCustomerId: CUSTOMER })).rejects.toMatchObject({ status: 403 });
    expect(staff).not.toHaveBeenCalled();
  });

  it('có quyền: kiểm khách CRM bằng thẻ của chính nhân viên, người liên hệ phải thuộc khách, nhãn "KH0123 – Cty Minh Phát"', async () => {
    const svc = service(fakeDb({}), { staff: async <T,>(_f: unknown, path: string): Promise<T> => ({ id: CUSTOMER, code: 'KH0123', name: 'Cty Minh Phát', contacts: [{ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', fullName: 'Anh Hùng', title: null, phone: null }], path } as T) });
    const p = { tenantId: 't', userId: 'u', displayName: 'Lan', roles: [], permissions: ['connect.inbox.view', 'connect.crm.link'] };
    await expect(svc.validateLink(p, { token: 'x', csrf: null }, { crmCustomerId: CUSTOMER, crmContactId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' })).rejects.toMatchObject({ status: 400 });
    expect(await svc.validateLink(p, { token: 'x', csrf: null }, { crmCustomerId: CUSTOMER, crmContactId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', portalPermissions: ['documents.approve'] })).toEqual({
      crmCustomerId: CUSTOMER, crmContactId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', permissions: ['chat', 'orders.view', 'documents.approve'], label: 'KH0123 – Cty Minh Phát',
    });
  });
});

/** Thẻ nhân viên thấy giống thẻ khách: một bộ dựng, không trường nội bộ. */
describe('thẻ không mang trường nội bộ', () => {
  it('không có khoá lạ ngoài khuôn ConnectErpCard', () => {
    const card: ConnectErpCard = buildCrmCard({ source: 'crm.order', order: summary(), itemCount: 2 }, ctx);
    expect(Object.keys(card).sort()).toEqual(['accent', 'actions', 'code', 'icon', 'lines', 'links', 'progressPercent', 'recordId', 'resolved', 'source', 'stages', 'status', 'title', 'updatedAt']);
  });
});

describe('tự gắn CRM theo SĐT: chọn đích (pickAutoLink)', () => {
  const C1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const C2 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const P1 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const P2 = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const m = (customerId: string, contactId: string | null) => ({ customerId, customerCode: 'KH1', customerName: 'Cty', contactId, contactName: contactId ? 'Anh A' : null, matchedBy: contactId ? ('contact_phone' as const) : ('customer_phone' as const) });
  it('đúng một khách hàng (kèm nhiều nhất một người liên hệ) thì gắn; còn lại không đoán', () => {
    expect(pickAutoLink([])).toBeNull();
    expect(pickAutoLink([m(C1, null)])).toMatchObject({ customerId: C1, contactId: null });
    expect(pickAutoLink([m(C1, P1)])).toMatchObject({ customerId: C1, contactId: P1 });
    expect(pickAutoLink([m(C1, null), m(C1, P1)])).toMatchObject({ customerId: C1, contactId: P1 });
    expect(pickAutoLink([m(C1, P1), m(C2, null)])).toBeNull();
    expect(pickAutoLink([m(C1, P1), m(C1, P2)])).toBeNull();
  });
});

