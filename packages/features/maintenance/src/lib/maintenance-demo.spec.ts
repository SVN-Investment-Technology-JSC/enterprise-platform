import type { MaintenanceHistoryPage, MaintenanceOccurrence, MaintenanceWorkspace, OccurrenceEvent, OccurrenceProcedureProgress } from '@enterprise-platform/contracts-maintenance';
import { demoRequest } from './maintenance-demo';
import { httpStatusOf } from './maintenance-api';

const none = () => Promise.resolve(undefined);

describe('dữ liệu mẫu Bảo trì: đúng quy tắc của module', () => {
  let workspace: MaintenanceWorkspace;
  beforeAll(async () => {
    workspace = await demoRequest<MaintenanceWorkspace>('/workspace', undefined, none);
  });

  it('có đủ số lượng để thử giao diện: thiết bị, lịch, phiếu mở và sự cố', () => {
    const open = workspace.occurrences.filter((item) => item.status !== 'completed');
    expect(workspace.schedules.length).toBeGreaterThan(50);
    expect(workspace.occurrences.length).toBeGreaterThan(200);
    expect(open.filter((item) => item.kind === 'preventive').length).toBeGreaterThan(10);
    expect(open.filter((item) => item.kind === 'incident').length).toBeGreaterThan(5);
  });

  it('phiếu định kỳ chỉ sinh khi lịch đã đến hạn: hạn của phiếu không nằm ở tương lai; việc sắp tới nằm ở lịch', () => {
    const now = Date.now();
    for (const item of workspace.occurrences.filter((entry) => entry.kind === 'preventive')) expect(Date.parse(item.dueAt)).toBeLessThanOrEqual(now);
    expect(workspace.schedules.filter((schedule) => schedule.status === 'active').every((schedule) => schedule.nextDueAt && Date.parse(schedule.nextDueAt) > now - 86_400_000)).toBe(true);
  });

  it('vòng đời: phiếu có hồ sơ Quy trình khi đã tạo; lỗi có lý do; hoàn thành có thời điểm; sự cố đúng mã và không có lịch cha', () => {
    for (const item of workspace.occurrences) {
      if (item.status === 'generated') expect(item.procedureInstanceCode).toBeTruthy();
      if (item.status === 'failed') expect(item.failureReason).toMatch(/Procedure API/);
      if (item.status === 'dispatch_pending') expect(item.failureReason).toMatch(/^Đang thử lại \(\d\/5\)/);
      if (item.status === 'completed') expect(item.completedAt).toBeTruthy();
      if (item.kind === 'incident') {
        expect(item.code).toMatch(/^INC-\d{4}-[0-9A-F]{4}$/);
        expect(item.scheduleId).toBeUndefined();
        expect(item.dueAt).toBe(item.createdAt);
      }
    }
  });

  it('lịch sử phân trang theo con trỏ lấy đủ mọi phiếu, không lặp; lọc theo thiết bị và trạng thái', async () => {
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const result: MaintenanceHistoryPage = await demoRequest(`/occurrences/history?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, undefined, none);
      for (const item of result.items) {
        expect(seen.has(item.id)).toBe(false);
        seen.add(item.id);
      }
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    expect(seen.size).toBe(workspace.occurrences.length);
    const failed = await demoRequest<MaintenanceHistoryPage>('/occurrences/history?status=failed', undefined, none);
    expect(failed.items.every((item) => item.status === 'failed')).toBe(true);
  });

  it('hoàn thành và thử lại chạy trong bộ nhớ; thao tác ghi khác bị chặn', async () => {
    const target = workspace.occurrences.find((item) => item.status !== 'completed' && !item.procedure && item.status !== 'failed' && !item.id.startsWith('demo-mau'));
    expect(target).toBeDefined();
    const done = await demoRequest<{ status: string }>(`/occurrences/${target?.id}/complete`, { method: 'POST', body: JSON.stringify({ note: 'Xong' }) }, none);
    expect(done.status).toBe('completed');
    await expect(demoRequest('/schedules', { method: 'POST', body: '{}' }, none)).rejects.toThrow(/dữ liệu mẫu/);
  });

  it('danh bạ nhân sự mẫu có người trùng để thử loại trùng', async () => {
    const context = await demoRequest<{ members: { userId: string }[] }>('/organization-context', undefined, none);
    const ids = context.members.map((member) => member.userId);
    expect(new Set(ids).size).toBeLessThan(ids.length);
  });

  it('PATCH người phụ trách: giao, đổi, bỏ người; phiếu đã hoàn thành bị từ chối (409)', async () => {
    const open = workspace.occurrences.find((item) => item.status === 'generated' && item.kind === 'preventive');
    expect(open).toBeDefined();
    const id = open?.id as string;
    const given = await demoRequest<{ assigneeId?: string; assigneeName?: string }>(`/occurrences/${id}/assignee`, { method: 'PATCH', body: JSON.stringify({ assigneeId: 'u-x', assigneeName: 'Lê Văn X' }) }, none);
    expect(given).toMatchObject({ assigneeId: 'u-x', assigneeName: 'Lê Văn X' });
    const read = await demoRequest<{ assigneeName?: string }>(`/occurrences/${id}`, undefined, none);
    expect(read.assigneeName).toBe('Lê Văn X');
    const cleared = await demoRequest<{ assigneeId?: string; assigneeName?: string }>(`/occurrences/${id}/assignee`, { method: 'PATCH', body: JSON.stringify({ assigneeId: null }) }, none);
    expect(cleared.assigneeId).toBeUndefined();
    expect(cleared.assigneeName).toBeUndefined();

    const completed = workspace.occurrences.find((item) => item.status === 'completed');
    const error = await demoRequest(`/occurrences/${completed?.id}/assignee`, { method: 'PATCH', body: JSON.stringify({ assigneeId: 'u-x', assigneeName: 'X' }) }, none).catch((cause: unknown) => cause);
    expect(httpStatusOf(error)).toBe(409);
  });

  it('DELETE lịch: xoá được lịch chưa có phiếu; lịch đã sinh phiếu bị từ chối 409 và vẫn còn', async () => {
    const withOccurrence = new Set(workspace.occurrences.map((item) => item.scheduleId));
    const fresh = await demoRequest<MaintenanceWorkspace>('/workspace', undefined, none);
    const empty = fresh.schedules.find((schedule) => !withOccurrence.has(schedule.id));
    const used = fresh.schedules.find((schedule) => withOccurrence.has(schedule.id));
    expect(empty).toBeDefined();
    expect(used).toBeDefined();
    const blocked = await demoRequest(`/schedules/${used?.id}`, { method: 'DELETE' }, none).catch((cause: unknown) => cause);
    expect(httpStatusOf(blocked)).toBe(409);
    expect((blocked as Error).message).toMatch(/tạm dừng/);
    await expect(demoRequest(`/schedules/${empty?.id}`, { method: 'DELETE' }, none)).resolves.toBeUndefined();
    const after = await demoRequest<MaintenanceWorkspace>('/workspace', undefined, none);
    expect(after.schedules.some((schedule) => schedule.id === empty?.id)).toBe(false);
    expect(after.schedules.some((schedule) => schedule.id === used?.id)).toBe(true);
    const gone = await demoRequest(`/schedules/${empty?.id}`, { method: 'DELETE' }, none).catch((cause: unknown) => cause);
    expect(httpStatusOf(gone)).toBe(404);
  });

  it('tạo sự cố: hạn là occurredAt, mặc định là lúc ghi nhận; từ chối tương lai và quá 90 ngày', async () => {
    const asset = workspace.occurrences[0].assetCode;
    const before = Date.now();
    const noTime = await demoRequest<{ kind: string; code: string; dueAt: string; createdAt: string; priority: string; status: string }>('/occurrences/incidents', { method: 'POST', body: JSON.stringify({ assetCode: asset, title: 'Máy rung mạnh' }) }, none);
    expect(noTime).toMatchObject({ kind: 'incident', priority: 'High', status: 'in_progress' });
    expect(noTime.code).toMatch(/^INC-\d{4}-[0-9A-F]{4}$/);
    expect(Date.parse(noTime.dueAt)).toBeGreaterThanOrEqual(before);
    expect(noTime.dueAt).toBe(noTime.createdAt);

    const earlier = new Date(Date.now() - 5 * 86_400_000).toISOString();
    const past = await demoRequest<{ dueAt: string; createdAt: string; id: string }>('/occurrences/incidents', { method: 'POST', body: JSON.stringify({ assetCode: asset, title: 'Sự cố hôm trước', occurredAt: earlier, assigneeId: 'u-x', assigneeName: 'Lê Văn X' }) }, none);
    expect(past.dueAt).toBe(earlier);
    expect(Date.parse(past.createdAt)).toBeGreaterThan(Date.parse(earlier));
    const listed = await demoRequest<MaintenanceWorkspace>('/workspace', undefined, none);
    expect(listed.occurrences.some((item) => item.id === past.id)).toBe(true);

    const future = new Date(Date.now() + 3_600_000).toISOString();
    const tooOld = new Date(Date.now() - 91 * 86_400_000).toISOString();
    for (const occurredAt of [future, tooOld]) {
      await expect(demoRequest('/occurrences/incidents', { method: 'POST', body: JSON.stringify({ assetCode: asset, title: 'x', occurredAt }) }, none)).rejects.toThrow();
    }
    await expect(demoRequest('/occurrences/incidents', { method: 'POST', body: JSON.stringify({ assetCode: 'KHONG-CO', title: 'x' }) }, none)).rejects.toThrow(/Không tìm thấy thiết bị/);
  });

  it('lịch sử tìm theo q ở máy chủ: tiêu đề, mã sự cố, mã thiết bị, mã hồ sơ Quy trình, người phụ trách', async () => {
    const fresh = await demoRequest<MaintenanceWorkspace>('/workspace', undefined, none);
    const search = async (q: string) => (await demoRequest<MaintenanceHistoryPage>(`/occurrences/history?limit=200&q=${encodeURIComponent(q)}`, undefined, none));
    const incident = fresh.occurrences.find((item) => item.kind === 'incident' && item.code);
    const byCode = await search((incident?.code as string).toLowerCase());
    expect(byCode.items.map((item) => item.id)).toContain(incident?.id);
    expect(byCode.items.every((item) => item.code?.toLowerCase().includes((incident?.code as string).toLowerCase()))).toBe(true);

    const withProcedure = fresh.occurrences.find((item) => item.procedureInstanceCode);
    expect((await search(withProcedure?.procedureInstanceCode as string)).items.map((item) => item.id)).toContain(withProcedure?.id);

    const assigned = fresh.occurrences.find((item) => item.assigneeName);
    const byPerson = await search((assigned?.assigneeName as string).toUpperCase());
    expect(byPerson.items.length).toBeGreaterThan(0);
    expect(byPerson.items.every((item) => [item.title, item.code, item.assetCode, item.procedureInstanceCode, item.assigneeName].some((f) => f?.toLowerCase().includes((assigned?.assigneeName as string).toLowerCase())))).toBe(true);

    const byAsset = await search((assigned?.assetCode as string).toLowerCase());
    expect(byAsset.items.every((item) => [item.title, item.code, item.assetCode, item.procedureInstanceCode, item.assigneeName].some((f) => f?.toLowerCase().includes((assigned?.assetCode as string).toLowerCase())))).toBe(true);
    expect((await search('không-có-chuỗi-này-đâu-zzz')).items).toHaveLength(0);
    // q kết hợp với bộ lọc khác.
    const combined = await demoRequest<MaintenanceHistoryPage>(`/occurrences/history?status=failed&q=${encodeURIComponent(assigned?.assetCode ?? '')}`, undefined, none);
    expect(combined.items.every((item) => item.status === 'failed')).toBe(true);
  });

});

/** Kịch bản thử sẵn của chế độ mẫu (Mẫu A đến H) và luồng phiếu gắn quy trình, đúng như module Bảo trì và Quy trình sẽ làm. */
describe('dữ liệu mẫu Bảo trì: phiếu gắn quy trình', () => {
  const get = <T>(path: string) => demoRequest<T>(path, undefined, none);
  const post = <T>(path: string, body: unknown) => demoRequest<T>(path, { method: 'POST', body: JSON.stringify(body) }, none);
  const simulate = (id: string, action: string, reason?: string) => post<MaintenanceOccurrence>(`/__demo/occurrences/${id}/simulate`, { action, reason });
  const reload = async () => (await demoRequest<MaintenanceWorkspace>('/workspace', undefined, none)).occurrences;
  const byId = async (id: string) => (await reload()).find((item) => item.id === id) as MaintenanceOccurrence;
  const errorOf = (promise: Promise<unknown>) => promise.then(() => undefined, (cause: unknown) => cause as Error & { status?: number; code?: string });

  beforeAll(async () => {
    await demoRequest('/workspace', undefined, none);
  });

  it('có đủ kịch bản A đến H với trạng thái đúng', async () => {
    const list = await reload();
    const titles = list.filter((item) => item.title.startsWith('Mẫu ')).map((item) => item.title.slice(0, 5));
    expect(titles.sort()).toEqual(['Mẫu A', 'Mẫu B', 'Mẫu C', 'Mẫu D', 'Mẫu E', 'Mẫu F', 'Mẫu G', 'Mẫu H']);

    const a = await byId('demo-mau-a');
    expect(a.procedure).toMatchObject({ status: 'running', attempt: 1, stepsDone: 0, stepsTotal: 3, checklistDone: 1, checklistTotal: 4, currentStepName: 'Thực hiện bảo trì tại hiện trường' });
    const b = await byId('demo-mau-b');
    expect(b.procedure).toMatchObject({ status: 'running', stepsDone: 1, checklistDone: 4, currentStepName: 'Quản lý xác nhận' });
    const c = await byId('demo-mau-c');
    expect(c.status).not.toBe('completed');
    expect(c.procedure).toMatchObject({ status: 'rejected', attempt: 1, stepsDone: 2 });
    expect(c.procedure?.rejectionReason).toMatch(/Biên bản đo cách điện/);
    const d = await byId('demo-mau-d');
    expect(d).toMatchObject({ status: 'completed', completionMode: 'procedure', completedByName: 'Hệ thống' });
    expect(d.procedure?.status).toBe('completed');
    const e = await byId('demo-mau-e');
    expect(e.procedure).toMatchObject({ stepsTotal: 2, status: 'running' });
    expect(e.procedure?.checklistTotal).toBeUndefined();
    const f = await byId('demo-mau-f');
    expect(f).toMatchObject({ kind: 'incident', status: 'in_progress' });
    expect(f.procedure).toBeUndefined();
  });

  it('phiếu gắn quy trình: mọi phiếu có hồ sơ khớp với tóm tắt (kể cả dữ liệu nền)', async () => {
    for (const item of (await reload()).filter((entry) => entry.procedureInstanceId)) {
      expect(item.procedure).toBeDefined();
      expect(item.procedure?.instanceCode).toBe(item.procedureInstanceCode);
      if (item.status === 'completed') expect(item.completionMode).toBe('procedure');
      if (item.status !== 'completed') expect(item.procedure?.status).not.toBe('completed');
    }
  });

  it('GET procedure: các bước, đầu việc, lý do từ chối; quy trình chỉ duyệt không có đầu việc; bản lưu khi Quy trình không trả lời', async () => {
    const a = await get<OccurrenceProcedureProgress>('/occurrences/demo-mau-a/procedure');
    expect(a.source).toBe('live');
    expect(a.steps.map((step) => step.status)).toEqual(['in_progress', 'pending', 'pending']);
    expect(a.checklist.filter((item) => item.done)).toHaveLength(1);
    expect(a.checklist[0]).toMatchObject({ done: true, doneByName: expect.any(String), doneAt: expect.any(String) });
    expect(a.plannedTasks).toBeUndefined();
    expect(a.steps[0].slaDueAt).toBeDefined();

    const c = await get<OccurrenceProcedureProgress>('/occurrences/demo-mau-c/procedure');
    expect(c.steps.map((step) => step.status)).toEqual(['completed', 'completed', 'rejected']);
    expect(c.rejection).toMatchObject({ byName: 'Giám đốc mẫu', stepName: 'Giám đốc duyệt' });
    expect(c.rejection?.reason).toMatch(/pha C/);

    const e = await get<OccurrenceProcedureProgress>('/occurrences/demo-mau-e/procedure');
    expect(e.checklist).toEqual([]);
    expect(e.steps).toHaveLength(2);

    const g = await get<OccurrenceProcedureProgress>('/occurrences/demo-mau-g/procedure');
    expect(g).toMatchObject({ source: 'projection', stepsEstimated: true, steps: [], checklist: [] });
    expect((await byId('demo-mau-g')).procedure).toMatchObject({ checklistDone: 2, checklistTotal: 4 });

    const none404 = await errorOf(get('/occurrences/demo-mau-f/procedure'));
    expect(none404?.status).toBe(404);
  });

  it('lịch sử phiếu: đủ loại sự kiện, có ngày giờ và người, cũ trước', async () => {
    const events = await get<OccurrenceEvent[]>('/occurrences/demo-mau-d/events');
    const types = events.map((event) => event.type);
    expect(types[0]).toBe('created');
    expect(types).toEqual(expect.arrayContaining(['assigned', 'dispatched', 'procedure_step_changed', 'procedure_completed', 'completed']));
    expect(types[types.length - 1]).toBe('completed');
    for (const event of events) {
      expect(Number.isNaN(Date.parse(event.at))).toBe(false);
      expect(event.summary).toBeTruthy();
    }
    expect(events.map((event) => Date.parse(event.at))).toEqual([...events.map((event) => Date.parse(event.at))].sort((left, right) => left - right));
    const closing = events[events.length - 1];
    expect(closing.detail).toMatchObject({ mode: 'procedure' });

    const rejected = await get<OccurrenceEvent[]>('/occurrences/demo-mau-c/events');
    expect(rejected.map((event) => event.type)).toEqual(expect.arrayContaining(['procedure_rejected', 'reopened']));
    expect(rejected.find((event) => event.type === 'procedure_rejected')?.detail).toMatchObject({ stepName: 'Giám đốc duyệt' });

    // Phiếu nền chưa có nhật ký riêng vẫn có lịch sử dựng từ dữ liệu của phiếu.
    const any = (await reload()).find((item) => item.status === 'completed' && !item.procedure) as MaintenanceOccurrence;
    const baseline = await get<OccurrenceEvent[]>(`/occurrences/${any.id}/events`);
    expect(baseline[0].type).toBe('created');
    expect(baseline[baseline.length - 1].type).toBe('completed');
  });

  it('hoàn thành tay khi hồ sơ chưa xong bị chặn 409 PROCEDURE_NOT_COMPLETED và ghi vào lịch sử', async () => {
    const error = await errorOf(post('/occurrences/demo-mau-b/complete', { note: 'Xong rồi' }));
    expect(error?.status).toBe(409);
    expect(error?.code).toBe('PROCEDURE_NOT_COMPLETED');
    expect((await byId('demo-mau-b')).status).not.toBe('completed');
    const events = await get<OccurrenceEvent[]>('/occurrences/demo-mau-b/events');
    expect(events[events.length - 1].type).toBe('completion_blocked');
  });

  it('đầu việc đủ trường: nhiều người, trạng thái hỗn hợp, một việc đã huỷ không tính tiến độ, hạn và khối lượng', async () => {
    const a = await get<OccurrenceProcedureProgress>('/occurrences/demo-mau-a/procedure');
    expect(a.checklist.map((item) => item.status)).toEqual(['completed', 'in_progress', 'cancelled', 'open', 'open']);
    const active = a.checklist.filter((item) => item.status !== 'cancelled');
    expect(new Set(active.map((item) => item.assigneeName)).size).toBe(4);
    expect(active.reduce((sum, item) => sum + (item.weight ?? 0), 0)).toBe(100);
    expect(a.checklist.every((item) => item.dueAt && item.stepName === 'Thực hiện bảo trì tại hiện trường' && item.assignedByName)).toBe(true);
    // Hồ sơ mở lúc created + 2 phút: hạn là mốc sau đó; người đã làm xong có giờ hoàn thành và tên.
    expect(a.checklist[0]).toMatchObject({ done: true, doneByName: a.checklist[0].assigneeName });
    expect(Date.parse(a.checklist[0].doneAt as string)).toBeGreaterThan(Date.parse(a.checklist[0].dueAt as string) - 48 * 3_600_000);
    expect(a.checklist[2]).toMatchObject({ done: false, weight: 0 });
    const occurrence = await byId('demo-mau-a');
    expect(occurrence.procedure).toMatchObject({ checklistDone: 1, checklistTotal: 4 });
  });

  it('kịch bản H: có đầu việc mẫu nhưng chưa phân rã: plannedTasks, không đầu việc, làm đầu việc bị chặn 409', async () => {
    const h = await get<OccurrenceProcedureProgress>('/occurrences/demo-mau-h/procedure');
    expect(h.checklist).toEqual([]);
    expect(h.plannedTasks).toEqual({ stepName: 'Thực hiện bảo trì tại hiện trường', count: 4 });
    expect((await byId('demo-mau-h')).procedure?.checklistTotal).toBeUndefined();
    const blocked = await errorOf(simulate('demo-mau-h', 'checklist'));
    expect(blocked?.status).toBe(409);
    expect(blocked?.message).toMatch(/chưa phân rã/);
  });

  it('hồ sơ mới: đầu việc chưa ai làm; làm xong đầu việc kế tiếp đúng người được giao, ghi giờ, việc sau chuyển đang làm', async () => {
    const asset = (await reload())[0].assetCode;
    const created = await post<MaintenanceOccurrence>('/occurrences/incidents', { assetCode: asset, title: 'Sự cố thử đầu việc', procedureDefinitionId: 'def-bt-dien' });
    const start = await get<OccurrenceProcedureProgress>(`/occurrences/${created.id}/procedure`);
    expect(start.checklist.map((item) => item.status)).toEqual(['open', 'open', 'open', 'open']);
    const before = Date.now();
    await simulate(created.id, 'checklist');
    const next = await get<OccurrenceProcedureProgress>(`/occurrences/${created.id}/procedure`);
    expect(next.checklist[0]).toMatchObject({ status: 'completed', done: true, doneByName: next.checklist[0].assigneeName });
    expect(Date.parse(next.checklist[0].doneAt as string)).toBeGreaterThanOrEqual(before - 1000);
    expect(next.checklist[1].status).toBe('in_progress');
    // Người làm khác nhau theo từng việc, đúng người được giao.
    await simulate(created.id, 'checklist');
    const second = await get<OccurrenceProcedureProgress>(`/occurrences/${created.id}/procedure`);
    expect(second.checklist[1].doneByName).toBe(second.checklist[1].assigneeName);
    expect(second.checklist[1].doneByName).not.toBe(second.checklist[0].doneByName);
    expect(second.checklist[1].evidenceCount).toBe(1);
    const events = await get<OccurrenceEvent[]>(`/occurrences/${created.id}/events`);
    expect(events.filter((event) => /làm xong đầu việc/.test(event.summary)).map((event) => event.actorName)).toEqual([second.checklist[0].doneByName, second.checklist[1].doneByName]);
  });

  it('luồng đầu-cuối từ kịch bản A: làm đầu việc, quản lý duyệt, giám đốc từ chối, gửi lại lần 2, duyệt xong thì phiếu tự hoàn thành', async () => {
    // Chưa xong đầu việc thì chưa có gì để duyệt.
    expect((await errorOf(simulate('demo-mau-a', 'approve')))?.status).toBe(409);
    // Làm nốt 3 đầu việc: bước 1 xong, bước 2 mở.
    await simulate('demo-mau-a', 'checklist');
    await simulate('demo-mau-a', 'checklist');
    const afterLast = await simulate('demo-mau-a', 'checklist');
    expect(afterLast.procedure).toMatchObject({ checklistDone: 4, stepsDone: 1, currentStepName: 'Quản lý xác nhận' });
    expect((await errorOf(simulate('demo-mau-a', 'checklist')))?.status).toBe(409);

    const manager = await simulate('demo-mau-a', 'approve');
    expect(manager.procedure).toMatchObject({ stepsDone: 2, currentStepName: 'Giám đốc duyệt', status: 'running' });

    // Từ chối phải có lý do.
    expect((await errorOf(simulate('demo-mau-a', 'reject', '  ')))?.status).toBe(400);
    const rejected = await simulate('demo-mau-a', 'reject', 'Thiếu ảnh hiện trường');
    expect(rejected.procedure).toMatchObject({ status: 'rejected', attempt: 1, rejectionReason: 'Thiếu ảnh hiện trường' });
    expect(rejected.status).toBe('in_progress');

    // Hoàn thành tay vẫn bị chặn; hồ sơ đã dừng nên không còn thao tác duyệt.
    expect((await errorOf(post('/occurrences/demo-mau-a/complete', { note: 'x' })))?.code).toBe('PROCEDURE_NOT_COMPLETED');
    expect((await errorOf(simulate('demo-mau-a', 'approve')))?.status).toBe(409);

    // Gửi lại: thiếu nội dung 400; đúng thì lần 2, hồ sơ mới chạy từ bước đầu, đầu việc làm lại.
    expect((await errorOf(post('/occurrences/demo-mau-a/resubmit', { note: ' ' })))?.status).toBe(400);
    const again = await post<MaintenanceOccurrence>('/occurrences/demo-mau-a/resubmit', { note: 'Đã bổ sung ảnh hiện trường' });
    expect(again.procedure).toMatchObject({ attempt: 2, status: 'running', stepsDone: 0, checklistDone: 0, currentStepName: 'Thực hiện bảo trì tại hiện trường' });
    expect(again.procedure?.instanceCode).not.toBe(rejected.procedure?.instanceCode);
    expect(again.procedure?.rejectionReason).toBeUndefined();
    expect(again.status).toBe('generated');
    // Đang chạy thì không gửi lại được.
    expect((await errorOf(post('/occurrences/demo-mau-a/resubmit', { note: 'lại' })))?.status).toBe(409);

    for (let index = 0; index < 4; index += 1) await simulate('demo-mau-a', 'checklist');
    await simulate('demo-mau-a', 'approve');
    const done = await simulate('demo-mau-a', 'approve');
    expect(done).toMatchObject({ status: 'completed', completionMode: 'procedure', completedByName: 'Hệ thống' });
    expect(done.procedure).toMatchObject({ status: 'completed', attempt: 2, stepsDone: 3 });

    const events = await get<OccurrenceEvent[]>('/occurrences/demo-mau-a/events');
    const types = events.map((event) => event.type);
    expect(types).toEqual(expect.arrayContaining(['procedure_rejected', 'reopened', 'resubmitted', 'procedure_completed', 'completed', 'completion_blocked']));
    expect(types.indexOf('resubmitted')).toBeGreaterThan(types.indexOf('procedure_rejected'));
    expect(types[types.length - 1]).toBe('completed');
    expect(events.find((event) => event.type === 'resubmitted')?.detail).toMatchObject({ attempt: 2, previousInstanceCode: rejected.procedure?.instanceCode, note: 'Đã bổ sung ảnh hiện trường' });
    // Phiếu hoàn thành thì khoá.
    expect((await errorOf(simulate('demo-mau-a', 'checklist')))?.status).toBe(409);
    expect((await errorOf(post('/occurrences/demo-mau-a/resubmit', { note: 'x' })))?.status).toBe(409);
  });

  it('gửi lại từ kịch bản C (bị từ chối sẵn): lần 2, rồi hoàn tác về trạng thái bị từ chối', async () => {
    const again = await post<MaintenanceOccurrence>('/occurrences/demo-mau-c/resubmit', { note: 'Đã đo lại và đính kèm biên bản' });
    expect(again.procedure).toMatchObject({ attempt: 2, status: 'running' });
    const undone = await simulate('demo-mau-c', 'undo');
    expect(undone.procedure).toMatchObject({ attempt: 1, status: 'rejected' });
    expect((await get<OccurrenceProcedureProgress>('/occurrences/demo-mau-c/procedure')).summary.attempt).toBe(1);
    expect((await errorOf(simulate('demo-mau-c', 'undo')))?.status).toBe(409);
  });

  it('đóng tay (override): chỉ quản trị, bắt buộc lý do, ghi completionMode override và lịch sử', async () => {
    const asUser = (canManageSchedules: boolean) => () => Promise.resolve({ actor: { id: '00000000-0000-4000-8000-000000000001', name: 'Người dùng mẫu' }, permissions: { canManageSchedules, canManageOccurrences: true, canOverrideOccurrences: canManageSchedules }, tenantId: 't' } as unknown as MaintenanceWorkspace);
    await demoRequest('/workspace', undefined, asUser(false));
    expect((await errorOf(post('/occurrences/demo-mau-e/complete', { note: 'Hồ sơ kẹt', override: true })))?.status).toBe(403);
    await demoRequest('/workspace', undefined, asUser(true));
    expect((await errorOf(post('/occurrences/demo-mau-e/complete', { override: true })))?.status).toBe(400);
    const closed = await post<MaintenanceOccurrence>('/occurrences/demo-mau-e/complete', { note: 'Hồ sơ kẹt do lỗi Quy trình, việc đã làm xong', override: true });
    expect(closed).toMatchObject({ status: 'completed', completionMode: 'override', completionNote: 'Hồ sơ kẹt do lỗi Quy trình, việc đã làm xong' });
    const events = await get<OccurrenceEvent[]>('/occurrences/demo-mau-e/events');
    const last = events[events.length - 1];
    expect(last.type).toBe('completed');
    expect(last.detail).toMatchObject({ mode: 'override', reason: 'Hồ sơ kẹt do lỗi Quy trình, việc đã làm xong' });
  });

  it('phiếu không gắn quy trình (kịch bản F) hoàn thành tay như trước, bắt buộc nội dung; mode manual', async () => {
    expect((await errorOf(post('/occurrences/demo-mau-f/complete', {})))?.status).toBe(400);
    const done = await post<MaintenanceOccurrence>('/occurrences/demo-mau-f/complete', { note: 'Đã thay cầu chì' });
    expect(done).toMatchObject({ status: 'completed', completionMode: 'manual', completionNote: 'Đã thay cầu chì' });
  });

  it('mô phỏng chỉ chạy được trên phiếu gắn quy trình; thao tác lạ bị từ chối', async () => {
    const noProcedure = (await reload()).find((item) => item.status === 'planned') as MaintenanceOccurrence;
    expect((await errorOf(simulate(noProcedure.id, 'checklist')))?.status).toBe(409);
    expect((await errorOf(simulate('demo-mau-g', 'nhay-mua')))?.status).toBe(400);
  });
});
