import { randomUUID } from 'node:crypto';
import { ADMIN_URL, buildHarness, CTX, type Harness, type TestTenant } from '../test-support/connect-harness.js';
import type { CustomerPrincipal } from './connect-deps.js';
import { customerViewer } from './connect-customer.service.js';
import { maintenanceCardActionHandler } from './connect-work-cards.js';
import type { ConnectModuleClient, ModuleViewer } from './connect-work-modules.js';
import { applyMaintenanceIncidentChange, parseIncidentChange } from './connect-work-sync.js';
import { ConnectWork } from './connect-work.service.js';

const integration = ADMIN_URL ? describe : describe.skip;

async function rejects(promise: Promise<unknown>, status: number) {
  const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
  expect(error).not.toBeNull();
  expect(error?.getStatus?.()).toBe(status);
}

/**
 * "⚡ Biến thành…" (W5) với PostgreSQL tạm và migration thật (0077): phân hệ gốc được giả bằng `ConnectModuleClient` giả (Bảo trì trả phiếu như thật).
 * Kiểm: chat phiếu (thành viên, thẻ phiếu, dòng hệ thống), liên kết, phạm vi Hub, đồng bộ theo sự kiện, nút nghiệm thu, không lộ dữ liệu nội bộ cho khách.
 */
integration('SVN Connect: Biến tin nhắn thành nghiệp vụ (PostgreSQL tạm)', () => {
  let h: Harness;
  let ipSeq = 0;
  const freshIp = () => `198.51.102.${(++ipSeq % 250) + 1}`;
  const A = () => h.tenants.a;
  const occurrenceId = randomUUID();
  const calls: Array<{ path: string; body: unknown }> = [];
  const modules = {
    call: jest.fn(async (_viewer: ModuleViewer, module: string, path: string, options: { body?: unknown } = {}) => {
      calls.push({ path: `${module}${path}`, body: options.body });
      if (path === '/v1/occurrences/incidents') {
        const body = options.body as { title: string; assetCode: string; priority: string; assigneeId?: string; assigneeName?: string };
        return { id: occurrenceId, code: 'INC-2026-0381', title: body.title, assetCode: body.assetCode, priority: body.priority, status: 'in_progress', assigneeName: body.assigneeName, slaResolveDueAt: '2026-12-23T12:00:00.000Z' };
      }
      if (path.startsWith('/v1/occurrences/') && path.endsWith('/attachments')) return { uploadUrl: 'http://storage.invalid/put' };
      return {};
    }),
    serviceCall: jest.fn(async () => ({ id: occurrenceId, code: 'INC-2026-0381', status: 'completed', acceptance: { decision: 'accepted', at: new Date().toISOString() } })),
  } as unknown as ConnectModuleClient;
  let work: ConnectWork;

  beforeAll(async () => {
    h = await buildHarness();
    work = new ConnectWork(h.databases, h.chat, h.staff, modules, h.storage as never, async () => ['maintenance', 'crm', 'workspace'], null, async () => new Response(null, { status: 200 }));
  }, 180_000);
  afterAll(async () => h?.close(), 60_000);

  async function enter(tenant: TestTenant, code: string) {
    const issued = await h.auth.startGuest({ tenantCode: tenant.slug, invitationCode: code }, CTX(freshIp()));
    const claims = h.tokens.verify(issued.accessToken);
    return { kind: 'customer', tenantId: tenant.id, accountId: claims?.accountId as string, sessionId: claims?.sessionId as string, displayName: 'Minh Phát' } as CustomerPrincipal;
  }

  it('sự cố từ tin khách: phiếu ở Bảo trì, chat phiếu (khách + người tạo + người xử lý), thẻ phiếu, bot báo, liên kết; Hub theo phạm vi', async () => {
    const owner = await A().newStaff('Lan', [], ['connect.inbox.view', 'connect.invite.manage', 'connect.work.create', 'maintenance.occurrence.manage', 'maintenance.read']);
    const engineer = await A().newStaff('KS. Dũng', [], ['maintenance.occurrence.manage']);
    const outsider = await A().newStaff('Người khác', [], ['connect.inbox.view', 'connect.work.create', 'maintenance.read']);
    const created = await h.staff.createCustomer(owner, { displayName: 'Minh Phát' }, A().slug);
    const customer = await enter(A(), created.code);
    const sent = await h.customers.chat.send(A().id, customerViewer(customer), created.conversationId, { body: 'Máy ép số 3 dừng đột ngột, báo lỗi E42, cần xử lý gấp!' });
    const viewer: ModuleViewer = { tenantId: A().id, accessToken: 'staff-token' };

    // Người không có quyền xử lý phiếu Bảo trì không tạo được sự cố.
    await rejects(work.create(outsider, viewer, { kind: 'maintenance', conversationId: created.conversationId, messageId: sent.message.id, maintenance: { assetLabel: 'Máy ép #3', priority: 'Emergency' } }), 403);

    const result = await work.create(owner, viewer, {
      kind: 'maintenance', conversationId: created.conversationId, messageId: sent.message.id,
      maintenance: { assetLabel: 'Máy ép #3 – Line B', priority: 'Emergency', assigneeId: engineer.userId },
    });
    expect(result.link).toMatchObject({ kind: 'maintenance', recordId: occurrenceId, code: 'INC-2026-0381', urgent: true, messageId: sent.message.id, conversationId: created.conversationId });
    expect(result.ticketConversationId).toBeTruthy();
    const incident = calls.find((c) => c.path === 'maintenance/v1/occurrences/incidents')?.body as Record<string, unknown>;
    expect(incident).toMatchObject({ assetCode: 'Máy ép #3 – Line B', unlistedAsset: true, priority: 'Emergency', assigneeId: engineer.userId, connect: { conversationId: result.ticketConversationId, messageId: sent.message.id } });

    const ticket = result.ticketConversationId as string;
    const members = (await A().pool.query<{ participant_type: string; participant_id: string; role: string }>(`SELECT participant_type, participant_id, role FROM connect_schema.participants WHERE conversation_id = $1 AND left_at IS NULL`, [ticket])).rows;
    expect(members).toEqual(expect.arrayContaining([
      expect.objectContaining({ participant_type: 'customer', participant_id: customer.accountId }),
      expect.objectContaining({ participant_type: 'staff', participant_id: owner.userId, role: 'owner' }),
      expect.objectContaining({ participant_type: 'staff', participant_id: engineer.userId }),
    ]));
    const messages = (await A().pool.query<{ kind: string; body: string; erp_card: Record<string, unknown> | null }>(`SELECT kind, body, erp_card FROM connect_schema.messages WHERE conversation_id = $1 ORDER BY seq`, [ticket])).rows;
    expect(messages[0]).toMatchObject({ kind: 'erp_card', erp_card: expect.objectContaining({ source: 'maintenance.incident', variant: 'ticket', code: 'INC-2026-0381', accent: 'warning' }) });
    expect(messages[1]).toMatchObject({ kind: 'system', body: `${A().name} đã điều KS. Dũng đến hiện trường.` });
    // Thẻ khách đọc được: không có trường nội bộ.
    expect(JSON.stringify(messages[0].erp_card)).not.toMatch(/crmCustomer|createdBy|internal/);
    // Khách thấy chat phiếu trong danh sách của mình; chat gốc có dòng báo đã tạo phiếu.
    expect((await h.customers.list(customer)).items.some((c) => c.id === ticket)).toBe(true);
    const source = await h.customers.chat.page(A().id, customerViewer(customer), created.conversationId, {});
    expect(source.messages.at(-1)?.body).toContain('Đã tạo phiếu INC-2026-0381');

    // Hub: người tạo thấy; người ngoài phạm vi khách (khách riêng tư) không thấy; công ty khác không thấy.
    const mine = await work.links(owner, viewer, {});
    expect(mine.items.map((i) => i.recordId)).toContain(occurrenceId);
    expect(mine.counts.maintenance).toBeGreaterThanOrEqual(1);
    expect((await work.links(outsider, viewer, {})).items.map((i) => i.recordId)).not.toContain(occurrenceId);
    await rejects(work.link(outsider, result.link.id), 404);
    expect((await work.conversationLinks(owner, created.conversationId)).items).toHaveLength(1);
    const other = await h.tenants.b.newStaff('B', ['tenant-admin'], []);
    expect((await work.links(other, { tenantId: h.tenants.b.id, accessToken: 't' }, {})).items).toEqual([]);

    // Bảo trì báo hoàn thành → thẻ "Báo cáo xử lý" có nút; khách nghiệm thu qua bộ xử lý nút (route nội bộ của Bảo trì).
    const completed = parseIncidentChange({ change: 'completed', occurrenceId, code: 'INC-2026-0381', title: 'lỗi E42', assetCode: 'Máy ép #3 – Line B', priority: 'Emergency', status: 'completed', assigneeId: engineer.userId, assigneeName: 'KS. Dũng', completionNote: 'thay cảm biến áp suất', connectConversationId: ticket });
    if (!completed) throw new Error('sự kiện không đọc được');
    expect(await applyMaintenanceIncidentChange(A().pool, A().id, completed, A().name)).toBe('applied');
    const report = (await A().pool.query<{ id: string; erp_card: Record<string, unknown> }>(`SELECT id, erp_card FROM connect_schema.messages WHERE conversation_id = $1 AND kind = 'erp_card' AND erp_card ->> 'variant' = 'report'`, [ticket])).rows[0];
    expect(report.erp_card).toMatchObject({ title: 'Báo cáo xử lý – thay cảm biến áp suất' });
    const handler = maintenanceCardActionHandler({ databases: h.databases, modules, limiter: h.chat.limiter });
    const outcome = await handler.handle({ tenantId: A().id, conversationId: ticket, messageId: report.id, card: report.erp_card as never, actionId: 'accept', note: null, actor: { type: 'customer', id: customer.accountId, name: 'Minh Phát' } });
    expect(outcome.card.resolved).toMatchObject({ actionId: 'accept', byName: 'Minh Phát' });
    // Khách không ở chat phiếu không bấm được.
    await rejects(handler.handle({ tenantId: A().id, conversationId: ticket, messageId: report.id, card: report.erp_card as never, actionId: 'accept', note: null, actor: { type: 'customer', id: randomUUID(), name: 'Lạ' } }), 404);
    const hub = (await work.links(owner, viewer, { kind: 'maintenance' })).items.find((i) => i.recordId === occurrenceId);
    expect(hub).toMatchObject({ statusLabel: 'Chờ nghiệm thu', done: true });
  });

  it('cài đặt chỉ quản trị sửa; dự án nhận việc mặc định được dùng cho công việc', async () => {
    const boss = await A().newStaff('Quản trị', ['tenant-admin'], []);
    const sales = await A().newStaff('Sales', [], ['connect.inbox.view', 'connect.work.create']);
    await rejects(work.updateSettings(sales, { suggestEnabled: false }), 403);
    const saved = await work.updateSettings(boss, { taskProjectId: '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a', taskProjectName: 'Dự án nhận việc', keywords: { maintenance: ['rung lắc'] } as never });
    expect(saved).toMatchObject({ taskProjectId: '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a', taskProjectName: 'Dự án nhận việc' });
    expect(saved.keywords.maintenance).toEqual(['rung lắc']);
    expect((await work.capabilities(sales)).settings.taskProjectName).toBe('Dự án nhận việc');
  });
});
