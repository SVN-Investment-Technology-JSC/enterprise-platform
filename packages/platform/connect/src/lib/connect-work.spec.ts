import { ForbiddenException, HttpException } from '@nestjs/common';
import { maintenanceCardActionHandler } from './connect-work-cards.js';
import { ConnectModuleClient, moduleViewerOf } from './connect-work-modules.js';
import { workLinkView, type WorkLinkRow } from './connect-work-store.js';
import { applyMaintenanceIncidentChange, incidentHubStatus, parseIncidentChange } from './connect-work-sync.js';
import {
  ConnectWork,
  endOfVietnamDay,
  paymentTermsOf,
  suggestIncidentPriority,
  suggestWorkDescription,
  suggestWorkTitle,
  supportItems,
  vietnamToday,
} from './connect-work.service.js';

const TENANT = 'tenant-a';
const OCC = '11111111-1111-4111-8111-111111111111';
const CHAT = '22222222-2222-4222-8222-222222222222';
const SOURCE = '33333333-3333-4333-8333-333333333333';
const CUSTOMER = '44444444-4444-4444-8444-444444444444';
const ME = '55555555-5555-4555-8555-555555555555';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Gọi phân hệ gốc bằng phiên của nhân viên', () => {
  it('chuyển Bearer + tenant; lệnh ghi có cặp CSRF (app không có thì tự sinh, header = cookie)', async () => {
    const fetcher = jest.fn(async (...args: [string, RequestInit]) => {
      void args;
      return json(201, { id: 'x' });
    });
    const client = new ConnectModuleClient({ workspace: 'http://ws/api/workspace', crm: 'http://crm/api/crm', maintenance: 'http://mt/api/maintenance' }, fetcher, 'svc');
    await client.call({ tenantId: TENANT, accessToken: 'tok' }, 'workspace', '/v1/work-items', { method: 'POST', body: { a: 1 } });
    const [url, init] = fetcher.mock.calls[0];
    const headers = init.headers as Record<string, string>;
    expect(url).toBe('http://ws/api/workspace/v1/work-items');
    expect(headers['authorization']).toBe('Bearer tok');
    expect(headers['x-tenant-id']).toBe(TENANT);
    expect(headers['cookie']).toBe(`ep_csrf=${headers['x-csrf-token']}`);
    expect(headers['x-csrf-token']).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    expect(init.redirect).toBe('error');
  });

  it('lỗi nghiệp vụ của phân hệ (403, 400) giữ nguyên mã và câu; 5xx/không trả lời thành 502 "chưa phản hồi"', async () => {
    const forbidden = new ConnectModuleClient(undefined, async () => json(403, { message: 'Bạn không có quyền xử lý phiếu bảo trì.', code: 'ACCESS_DENIED' }));
    await expect(forbidden.call({ tenantId: TENANT, accessToken: 't' }, 'maintenance', '/v1/occurrences/incidents', { method: 'POST' })).rejects.toMatchObject({ status: 403, response: { message: 'Bạn không có quyền xử lý phiếu bảo trì.', code: 'ACCESS_DENIED' } });
    const broken = new ConnectModuleClient(undefined, async () => json(500, {}));
    await expect(broken.call({ tenantId: TENANT, accessToken: 't' }, 'crm', '/v1/contracts')).rejects.toMatchObject({ status: 502 });
    const down = new ConnectModuleClient(undefined, async () => { throw new Error('ECONNREFUSED'); });
    await expect(down.call({ tenantId: TENANT, accessToken: 't' }, 'crm', '/v1/contracts')).rejects.toMatchObject({ status: 502 });
  });

  it('dịch vụ gọi dịch vụ chỉ cho route /v1/internal/ và cần INTERNAL_SERVICE_TOKEN; không bao giờ gửi phiên người dùng', async () => {
    const fetcher = jest.fn(async () => json(200, { ok: true }));
    const client = new ConnectModuleClient(undefined, fetcher, 'svc-token');
    await expect(client.serviceCall(TENANT, 'maintenance', '/v1/occurrences/x')).rejects.toThrow('serviceCall');
    await client.serviceCall(TENANT, 'maintenance', `/v1/internal/occurrences/${OCC}/acceptance`, { body: { decision: 'accepted' } });
    const headers = (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
    expect(headers['x-service-token']).toBe('svc-token');
    expect(headers['authorization']).toBeUndefined();
    await expect(new ConnectModuleClient(undefined, fetcher, null).serviceCall(TENANT, 'maintenance', '/v1/internal/x')).rejects.toBeInstanceOf(HttpException);
  });

  it('đọc phiên từ request: Bearer (app) hoặc cookie ep_access (web) + CSRF', () => {
    expect(moduleViewerOf({ headers: { authorization: 'Bearer abc' } }, TENANT)).toEqual({ tenantId: TENANT, accessToken: 'abc', csrfToken: null });
    expect(moduleViewerOf({ headers: { 'x-csrf-token': 'csrf-1' }, cookies: { ep_access: 'cookie-tok' } }, TENANT)).toEqual({ tenantId: TENANT, accessToken: 'cookie-tok', csrfToken: 'csrf-1' });
  });
});

describe('Quyền: chỉ loại nhân viên được tạo (quyền + phân hệ đang bật)', () => {
  const make = (permissions: string[], modules: string[]) => {
    const staff = { requireAccess: jest.fn().mockResolvedValue(undefined), viewerOf: jest.fn(), scopeActor: jest.fn() };
    const chat = { tenantDisplayName: jest.fn().mockResolvedValue('SAVINA') };
    const databases = { pool: jest.fn().mockResolvedValue({ query: jest.fn().mockResolvedValue({ rows: [{ row: { work_settings: { taskProjectId: 'p1', taskProjectName: 'Dự án nhận việc' } } }] }) }), transaction: jest.fn() };
    const work = new ConnectWork(databases as never, chat as never, staff as never, {} as never, {} as never, async () => modules);
    const principal = { tenantId: TENANT, userId: ME, displayName: 'Lan', roles: ['staff'], permissions };
    return { work, principal, staff };
  };

  it('có connect.work.create + quyền xử lý phiếu Bảo trì: chỉ Maintenance được tạo; Hub đọc được loại có quyền đọc', async () => {
    const { work, principal } = make(['connect.inbox.view', 'connect.work.create', 'maintenance.read', 'maintenance.occurrence.manage', 'crm.read'], ['maintenance', 'crm']);
    const caps = await work.capabilities(principal);
    expect(caps.enabled).toBe(true);
    expect(caps.kinds.filter((k) => k.allowed).map((k) => k.kind)).toEqual(['maintenance']);
    expect(caps.kinds.find((k) => k.kind === 'contract')?.reason).toContain('chưa có quyền');
    expect(caps.kinds.find((k) => k.kind === 'task')?.reason).toContain('chưa dùng phân hệ');
    expect(caps.readableKinds).toEqual(['contract', 'invoice', 'maintenance', 'support']);
    expect(caps.settings.taskProjectName).toBe('Dự án nhận việc');
    expect(caps.tenantName).toBe('SAVINA');
  });

  it('thiếu connect.work.create: tắt hết (không menu, không Hub); route tạo trả 403', async () => {
    const { work, principal } = make(['connect.inbox.view', 'maintenance.occurrence.manage', 'maintenance.read'], ['maintenance']);
    const caps = await work.capabilities(principal);
    expect(caps.enabled).toBe(false);
    expect(caps.kinds.every((k) => !k.allowed)).toBe(true);
    expect(caps.readableKinds).toEqual([]);
    await expect(work.requireWork(principal)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(work.create(principal, { tenantId: TENANT, accessToken: 't' }, { kind: 'maintenance', conversationId: SOURCE } as never)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('quản trị công ty có đủ quyền; loại không hợp lệ → 400', async () => {
    const { work, principal } = make([], ['workspace', 'crm', 'maintenance']);
    const admin = { ...principal, roles: ['tenant-admin'] };
    const caps = await work.capabilities(admin);
    expect(caps.kinds.every((k) => k.allowed)).toBe(true);
    expect(caps.canConfigure).toBe(true);
    await expect(work.create(admin, { tenantId: TENANT, accessToken: 't' }, { kind: 'hack', conversationId: SOURCE } as never)).rejects.toMatchObject({ status: 400 });
  });
});

describe('Điền sẵn form từ tin', () => {
  it('tiêu đề là dòng đầu (≤ 120 ký tự); tin chỉ có tệp thì theo loại và khách', () => {
    expect(suggestWorkTitle('Máy ép số 3 dừng đột ngột\nbáo lỗi E42', 'maintenance', 'Minh Phát')).toBe('Máy ép số 3 dừng đột ngột');
    expect(suggestWorkTitle('', 'maintenance', 'Minh Phát')).toBe('Sự cố của Minh Phát');
    expect(suggestWorkTitle('x'.repeat(300), 'task', null)).toHaveLength(120);
  });

  it('mô tả gồm nội dung, nguồn chat và tên tệp kèm', () => {
    const text = suggestWorkDescription({ body: 'Máy dừng', senderName: 'Chị Lan', createdAt: '2026-12-23T02:12:00.000Z', attachments: [{ id: 'a', fileName: 'loi.jpg', contentType: 'image/jpeg', sizeBytes: 1, isImage: true }] }, 'Minh Phát');
    expect(text).toContain('Máy dừng');
    expect(text).toContain('— Từ chat với Minh Phát lúc 09:12 23/12/2026');
    expect(text).toContain('Tệp kèm trong chat: loi.jpg');
  });

  it('mức gợi ý: có "gấp/dừng/khẩn" → Khẩn cấp, còn lại Cao', () => {
    expect(suggestIncidentPriority('Máy ép số 3 dừng đột ngột, cần xử lý gấp!')).toBe('Emergency');
    expect(suggestIncidentPriority('Máy kêu to')).toBe('High');
  });

  it('đợt thanh toán và hàng đã giao đọc phòng thủ từ Bán hàng', () => {
    expect(paymentTermsOf({ paymentTerms: [{ id: 't1', seq: 2, name: 'Đợt 2', amount: 45600000, status: 'DUE', dueDate: '2026-12-30' }, { bad: true }] })).toEqual([
      { id: 't1', seq: 2, name: 'Đợt 2', amount: 45600000, status: 'DUE', statusLabel: 'Đến hạn', dueDate: '2026-12-30' },
    ]);
    const items = supportItems([{ serial: 'SN-1', materialName: 'Cảm biến', quantity: 1, coverage: { warrantyUntil: '2027-08-12', expired: false }, openCaseId: null }, { orderLineId: 'l1', materialName: 'Ống', quantity: 3, coverage: { expired: true } }, { nothing: 1 }]);
    expect(items.map((i) => `${i.key}|${i.coverageText}`)).toEqual(['SN-1|Còn bảo hành tới 12/08/2027', 'line:l1|Hết bảo hành']);
  });

  it('ngày theo giờ Việt Nam', () => {
    expect(vietnamToday(new Date('2026-12-23T18:30:00.000Z'))).toBe('2026-12-24');
    expect(endOfVietnamDay('2026-12-30')).toBe('2026-12-30T16:59:59.000Z');
    expect(endOfVietnamDay('bad')).toBeNull();
  });
});

const linkRow = (over: Partial<WorkLinkRow> = {}): WorkLinkRow => ({
  id: '66666666-6666-4666-8666-666666666666', kind: 'maintenance', record_id: OCC, record_code: 'INC-2026-0381', title: 'Máy ép #3 – lỗi E42', status: 'in_progress', status_label: 'Đang xử lý',
  owner_name: 'KS. Dũng', urgent: true, due_at: new Date('2026-12-23T12:00:00.000Z'), done: false, status_synced_at: new Date(), conversation_id: SOURCE, message_id: '77777777-7777-4777-8777-777777777777',
  ticket_conversation_id: CHAT, card_message_id: '88888888-8888-4888-8888-888888888888', report_message_id: null, customer_id: CUSTOMER, crm_customer_id: null, staff_path: '/modules/maintenance#history/x',
  created_by: ME, created_by_name: 'Lan', created_at: new Date('2026-12-23T02:00:00.000Z'), updated_at: new Date('2026-12-23T02:00:00.000Z'), ...over,
});

describe('Liên kết ở Hub', () => {
  it('quá hạn tính lúc đọc; xong thì không "!"', () => {
    const late = workLinkView(linkRow(), new Date('2026-12-23T13:00:00.000Z'));
    expect(late).toMatchObject({ overdue: true, urgent: true, icon: 'wrench', code: 'INC-2026-0381', ticketConversationId: CHAT, messageId: '77777777-7777-4777-8777-777777777777' });
    const done = workLinkView(linkRow({ done: true }), new Date('2026-12-23T13:00:00.000Z'));
    expect(done).toMatchObject({ overdue: false, urgent: false, done: true });
  });
});

/** Pool giả của worker: ghi lại câu lệnh, trả liên kết khi được hỏi. */
function fakePool(link: WorkLinkRow | null) {
  const log: Array<{ sql: string; params: unknown[] }> = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    log.push({ sql, params });
    if (sql.includes('to_regclass')) return { rows: [{ relation: 'connect_schema.work_links' }] };
    if (sql.includes('information_schema.columns')) return { rows: [{ ready: true }] };
    if (sql.includes('FROM connect_schema.work_links l WHERE l.kind')) return { rows: link ? [link] : [] };
    if (sql.includes('UPDATE connect_schema.work_links l SET status')) return { rows: link ? [link] : [] };
    if (sql.includes('INSERT INTO connect_schema.messages')) return { rows: [{ id: '99999999-9999-4999-8999-999999999999', created_at: new Date() }] };
    if (sql.includes('FROM connect_schema.participants')) return { rows: [{ participant_id: CUSTOMER }] };
    return { rows: [], rowCount: 1 };
  });
  return { pool: { query, connect: async () => ({ query, release: jest.fn() }) }, log };
}

const change = (over: Record<string, unknown> = {}) => must(parseIncidentChange({
  change: 'assigned', occurrenceId: OCC, code: 'INC-2026-0381', title: 'lỗi E42', assetCode: 'Máy ép #3', priority: 'Emergency', status: 'in_progress', assigneeId: ME, assigneeName: 'KS. Dũng',
  slaResolveDueAt: '2026-12-23T12:00:00.000Z', checkedInAt: null, completedAt: null, completionNote: null, acceptance: null, connectConversationId: CHAT, ...over,
}));

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('thiếu giá trị');
  return value;
}

describe('Worker: trạng thái ở Bảo trì đổi → bot báo vào chat, thẻ được làm mới', () => {
  it('đọc sự kiện phòng thủ: sai dạng / thiếu uuid → null', () => {
    expect(parseIncidentChange({ change: 'assigned', occurrenceId: 'x', connectConversationId: CHAT })).toBeNull();
    expect(parseIncidentChange({ change: 'boom', occurrenceId: OCC, connectConversationId: CHAT })).toBeNull();
    expect(change()?.assigneeName).toBe('KS. Dũng');
    expect(incidentHubStatus({ status: 'completed', acceptance: null })).toBe('Chờ nghiệm thu');
    expect(incidentHubStatus({ status: 'completed', acceptance: { decision: 'accepted', note: null, byName: null, at: '' } })).toBe('Đã nghiệm thu');
  });

  it('giao người: làm mới thẻ phiếu, người mới vào chat phiếu, dòng "SAVINA đã điều …", tín hiệu tới hai phía; một giao dịch', async () => {
    const { pool, log } = fakePool(linkRow());
    await expect(applyMaintenanceIncidentChange(pool as never, TENANT, change(), 'SAVINA')).resolves.toBe('applied');
    const sqls = log.map((e) => e.sql);
    expect(sqls[0]).toContain('to_regclass');
    expect(sqls).toContain('BEGIN');
    expect(sqls[sqls.length - 1]).toBe('COMMIT');
    const card = log.find((e) => e.sql.includes('UPDATE connect_schema.messages SET erp_card'));
    expect(card?.params[0]).toBe('88888888-8888-4888-8888-888888888888');
    expect(JSON.parse(String(card?.params[1]))).toMatchObject({ variant: 'ticket', code: 'INC-2026-0381' });
    expect(log.some((e) => e.sql.includes('INSERT INTO connect_schema.participants') && e.params.includes(ME))).toBe(true);
    const line = log.find((e) => e.sql.includes("'system', 'system'") || (e.sql.includes('INSERT INTO connect_schema.messages') && e.sql.includes("'system'")));
    expect(line?.params).toContain('SAVINA đã điều KS. Dũng đến hiện trường.');
    expect(log.some((e) => e.sql.includes('outbox_events') && e.params[2] === 'connect.conversation.changed')).toBe(true);
  });

  it('hoàn thành: gửi thẻ "Báo cáo xử lý" có nút cho khách và ghi vào liên kết', async () => {
    const { pool, log } = fakePool(linkRow());
    await applyMaintenanceIncidentChange(pool as never, TENANT, change({ change: 'completed', status: 'completed', completionNote: 'thay cảm biến áp suất' }), 'SAVINA');
    const report = log.find((e) => e.sql.includes("'erp_card'") && e.sql.includes('INSERT INTO connect_schema.messages'));
    expect(JSON.parse(String(report?.params[5]))).toMatchObject({ variant: 'report', title: 'Báo cáo xử lý – thay cảm biến áp suất' });
    expect(log.some((e) => e.sql.includes('report_message_id = COALESCE'))).toBe(true);
  });

  it('phiếu không tạo từ chat (không có liên kết): bỏ qua, không ghi gì', async () => {
    const { pool, log } = fakePool(null);
    await expect(applyMaintenanceIncidentChange(pool as never, TENANT, change(), 'SAVINA')).resolves.toBe('skipped');
    expect(log.some((e) => e.sql.includes('INSERT'))).toBe(false);
  });
});

describe('Nút thẻ "Báo cáo xử lý" (đăng ký vào bộ điều phối của W4)', () => {
  const setup = (link: WorkLinkRow | null, participant = true) => {
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('to_regclass')) return { rows: [{ relation: 'x' }] };
        if (sql.includes('FROM connect_schema.work_links l WHERE l.kind')) return { rows: link ? [link] : [] };
        if (sql.includes('FROM connect_schema.participants')) return { rows: participant ? [{}] : [], rowCount: participant ? 1 : 0 };
        return { rows: [], rowCount: 1 };
      }),
    };
    const serviceCall = jest.fn().mockResolvedValue({ id: OCC, code: 'INC-2026-0381', status: 'completed', acceptance: { decision: 'accepted', at: '2026-12-23T10:00:00.000Z' } });
    const limiter = { check: jest.fn().mockResolvedValue(undefined) };
    const handler = maintenanceCardActionHandler({ databases: { pool: async () => db, transaction: jest.fn() } as never, modules: { serviceCall } as never, limiter: limiter as never });
    const card = { source: 'maintenance.incident', variant: 'report', recordId: OCC, code: 'INC-2026-0381', title: 'Báo cáo xử lý – thay cảm biến', icon: '📎', lines: [], status: null, actions: [], links: {}, updatedAt: '' } as never;
    const ctx = (over: Record<string, unknown> = {}) => ({ tenantId: TENANT, conversationId: CHAT, messageId: 'm', card, actionId: 'accept', note: null, actor: { type: 'customer' as const, id: CUSTOMER, name: 'Chị Lan' }, ...over });
    return { handler, ctx, serviceCall, db, limiter };
  };

  it('chỉ nhận thẻ báo cáo của sự cố; nhân viên không bấm thay khách', async () => {
    const { handler, ctx } = setup(linkRow());
    expect(handler.handles({ source: 'maintenance.incident', variant: 'report' } as never)).toBe(true);
    expect(handler.handles({ source: 'maintenance.incident', variant: 'ticket' } as never)).toBe(false);
    await expect(handler.handle(ctx({ actor: { type: 'staff', id: ME, name: 'Lan' } }))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('"Chưa đạt" bắt buộc ghi chú; thẻ không thuộc đúng chat phiếu hoặc khách không ở chat đó → 404', async () => {
    await expect(setup(linkRow()).handler.handle(setup(linkRow()).ctx({ actionId: 'reject', note: '  ' }))).rejects.toMatchObject({ status: 400 });
    const wrongChat = setup(linkRow({ ticket_conversation_id: SOURCE }));
    await expect(wrongChat.handler.handle(wrongChat.ctx())).rejects.toMatchObject({ status: 404 });
    const outsider = setup(linkRow(), false);
    await expect(outsider.handler.handle(outsider.ctx())).rejects.toMatchObject({ status: 404 });
    expect(outsider.serviceCall).not.toHaveBeenCalled();
  });

  it('nghiệm thu: giới hạn tốc độ, gọi route nội bộ của Bảo trì, ghi audit, trả thẻ đã chốt (không dòng hệ thống: worker báo)', async () => {
    const { handler, ctx, serviceCall, db, limiter } = setup(linkRow());
    const outcome = await handler.handle(ctx());
    expect(limiter.check).toHaveBeenCalledWith('message', TENANT, CUSTOMER);
    expect(serviceCall).toHaveBeenCalledWith(TENANT, 'maintenance', `/v1/internal/occurrences/${OCC}/acceptance`, { method: 'POST', body: { decision: 'accepted', note: null, byName: 'Chị Lan' } });
    expect(db.query.mock.calls.some(([sql]) => String(sql).includes('audit_logs'))).toBe(true);
    expect(outcome.systemText).toBeNull();
    expect(outcome.card.actions).toEqual([]);
    expect(outcome.card.resolved).toMatchObject({ actionId: 'accept', label: 'Nghiệm thu', byName: 'Chị Lan' });
  });
});
