import type { CreateProcedureDefinitionRequest, ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureActor } from '../domain/procedure-authorization.js';
import { InMemoryProcedureStore } from '../infrastructure/in-memory-procedure-store.js';
import { ProcedureEngineApplication } from './procedure-engine.application.js';
import type { ProcedureClock, ProcedureIdGenerator } from './procedure-store.port.js';

const TEST_WORKSPACE_LINK = { projectId: '0a0a0a0a-0000-4000-8000-00000000d001', projectCode: 'DA-TEST' };
const TENANT = 'tenant-comment-edit';

/** Đồng hồ chỉnh được để thử cửa sổ 15 phút. */
class MutableClock implements ProcedureClock {
  at = Date.parse('2026-10-09T08:00:00.000Z');
  now(): Date {
    return new Date(this.at);
  }
  advanceMinutes(minutes: number) {
    this.at += minutes * 60_000;
  }
}

class SequentialIds implements ProcedureIdGenerator {
  private value = 0;
  next(): string {
    this.value += 1;
    return `id-${this.value.toString().padStart(5, '0')}`;
  }
}

function person(userId: string, extra: Partial<ProcedureActor> = {}): ProcedureActor {
  return {
    tenantId: TENANT,
    userId,
    membershipId: userId,
    displayName: userId,
    canDesign: false,
    canPublish: false,
    canCreateInstances: true,
    isOverride: false,
    organizationUnitIds: [],
    positionIds: [],
    ...extra,
  };
}

const admin = person('admin', { canDesign: true, canPublish: true, isOverride: true });
const employee = person('nhan-vien');
const approver = person('truong-phong');
const outsider = person('nguoi-la');

const definition: CreateProcedureDefinitionRequest = {
  code: 'DE-NGHI',
  name: 'Đề nghị',
  kind: 'process',
  category: 'hr',
  steps: [
    { key: 'LAP', order: 1, name: 'Lập đề nghị', assignments: [{ role: 'S', subjectType: 'user', subjectId: employee.userId }] },
    { key: 'DUYET', order: 2, name: 'Phê duyệt', assignments: [{ role: 'A', subjectType: 'user', subjectId: approver.userId }] },
  ],
};

async function setup() {
  const clock = new MutableClock();
  const store = new InMemoryProcedureStore();
  const application = new ProcedureEngineApplication(store, clock, new SequentialIds());
  const draft = await application.createDefinition(admin, definition);
  const published = await application.publishDefinition(admin, draft.id);
  const instance = await application.startInstance(employee, {
    workspaceLink: TEST_WORKSPACE_LINK,
    definitionId: published.id,
    title: 'Đề nghị mua máy',
    idempotencyKey: 'start-1',
  });
  const post = async (actor: ProcedureActor, body: string, key: string, extra: { mentions?: string[]; replyToId?: string } = {}) => {
    const result = await application.postComment(actor, instance.id, { body, idempotencyKey: key, ...extra });
    return result.activity[0]!;
  };
  return { application, clock, store, instance, post };
}

const comments = (instance: ProcedureInstance) => instance.activity.filter((entry) => entry.action === 'comment');

describe('Sửa trao đổi của hồ sơ', () => {
  it('người viết sửa được trong 15 phút: đổi nội dung, đánh dấu đã sửa, giữ nguyên vị trí và không thêm dòng nhật ký', async () => {
    const { application, clock, instance, post } = await setup();
    const first = await post(employee, 'Nhờ anh duyệt giúp', 'c1');
    await post(approver, 'Đã nhận', 'c2');
    const before = (await application.getInstance(employee, instance.id)).activity.length;
    clock.advanceMinutes(14);
    const result = await application.editComment(employee, instance.id, first.id, { body: '  Nhờ anh duyệt gấp  ' });
    expect(result.activity.length).toBe(before);
    const edited = result.activity.find((entry) => entry.id === first.id)!;
    expect(edited).toMatchObject({ comment: 'Nhờ anh duyệt gấp', editedAt: clock.now().toISOString(), createdAt: '2026-10-09T08:00:00.000Z' });
    expect(result.activity.findIndex((entry) => entry.id === first.id)).toBeGreaterThan(0);
  });

  it('quá 15 phút thì không sửa được (409), nội dung giữ nguyên', async () => {
    const { application, clock, instance, post } = await setup();
    const first = await post(employee, 'Nội dung gốc', 'c1');
    clock.advanceMinutes(16);
    await expect(application.editComment(employee, instance.id, first.id, { body: 'Đổi' })).rejects.toMatchObject({ code: 'conflict' });
    expect(comments(await application.getInstance(employee, instance.id))[0]!.comment).toBe('Nội dung gốc');
  });

  it('người khác và cả quản trị đều không sửa hộ được (403)', async () => {
    const { application, instance, post } = await setup();
    const first = await post(employee, 'Của nhân viên', 'c1');
    await expect(application.editComment(approver, instance.id, first.id, { body: 'Đổi' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(application.editComment(admin, instance.id, first.id, { body: 'Đổi' })).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('người ngoài hồ sơ nhận 404; trao đổi không tồn tại, hoặc dòng nhật ký khác (không phải trao đổi) cũng 404', async () => {
    const { application, instance, post } = await setup();
    const first = await post(employee, 'Nội dung', 'c1');
    await expect(application.editComment(outsider, instance.id, first.id, { body: 'Đổi' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(application.editComment(employee, instance.id, 'khong-co', { body: 'Đổi' })).rejects.toMatchObject({ code: 'not_found' });
    const startEntry = (await application.getInstance(employee, instance.id)).activity.find((entry) => entry.action === 'start')!;
    await expect(application.editComment(employee, instance.id, startEntry.id, { body: 'Đổi' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(application.editComment(employee, 'khong-co', first.id, { body: 'Đổi' })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('nội dung trống hoặc quá 4000 ký tự bị từ chối; nội dung không đổi thì không đánh dấu đã sửa', async () => {
    const { application, instance, post } = await setup();
    const first = await post(employee, 'Nội dung', 'c1');
    await expect(application.editComment(employee, instance.id, first.id, { body: '   ' })).rejects.toMatchObject({ code: 'validation' });
    await expect(application.editComment(employee, instance.id, first.id, { body: 'x'.repeat(4001) })).rejects.toMatchObject({ code: 'validation' });
    const same = await application.editComment(employee, instance.id, first.id, { body: 'Nội dung' });
    expect(same.activity.find((entry) => entry.id === first.id)!.editedAt).toBeUndefined();
  });

  it('sửa cập nhật người được nhắc (làm sạch id lạ) nhưng giữ trả lời của trao đổi khác', async () => {
    const { application, instance, post } = await setup();
    const first = await post(employee, 'Nhờ @truong-phong', 'c1', { mentions: ['truong-phong'] });
    const reply = await post(approver, 'Ok', 'c2', { replyToId: first.id });
    const result = await application.editComment(employee, instance.id, first.id, { body: 'Nhờ @nguoi-la', mentions: ['nguoi-la', 'a b'] });
    expect(result.activity.find((entry) => entry.id === first.id)!.mentions).toEqual(['nguoi-la']);
    expect(result.activity.find((entry) => entry.id === reply.id)!.replyToId).toBe(first.id);
  });

  it('dòng hệ thống (không phải trao đổi do người dùng gửi) không sửa được', async () => {
    const { application, instance, store } = await setup();
    await store.transaction(TENANT, (state) => {
      const target = state.instances.find((candidate) => candidate.id === instance.id)!;
      target.activity.unshift({
        id: 'sys-1',
        action: 'comment',
        actorId: '00000000-0000-4000-8000-000000000001',
        actorName: 'Hệ thống',
        summary: 'Cảnh báo: người ghi sổ không khớp.',
        comment: 'Nội dung hệ thống',
        createdAt: '2026-10-09T08:00:00.000Z',
      });
    });
    await expect(application.editComment(admin, instance.id, 'sys-1', { body: 'Đổi' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(application.deleteComment(admin, instance.id, 'sys-1', {})).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('hồ sơ đã bị xoá thì không sửa được trao đổi', async () => {
    const { application, instance, post } = await setup();
    const first = await post(employee, 'Nội dung', 'c1');
    await application.deleteInstance(admin, instance.id, { reason: 'Nhập nhầm hồ sơ' });
    await expect(application.editComment(employee, instance.id, first.id, { body: 'Đổi' })).rejects.toBeDefined();
  });
});

describe('Xoá trao đổi của hồ sơ', () => {
  it('người viết xoá được bất cứ lúc nào: dòng biến mất khỏi nhật ký, không còn placeholder, không lộ người xoá', async () => {
    const { application, clock, instance, post } = await setup();
    const first = await post(employee, 'Gửi nhầm', 'c1');
    const keep = await post(approver, 'Giữ lại', 'c2');
    clock.advanceMinutes(600);
    const result = await application.deleteComment(employee, instance.id, first.id, { reason: 'gửi nhầm chỗ' });
    expect(result.activity.some((entry) => entry.id === first.id)).toBe(false);
    expect(result.activity.some((entry) => entry.id === keep.id)).toBe(true);
    // Dấu vết kiểm toán chỉ nằm trong state, không ra phản hồi API.
    expect(result.deletedComments).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('Gửi nhầm');
    expect(JSON.stringify(result)).not.toContain('gửi nhầm chỗ');
    const fetched = await application.getInstance(employee, instance.id);
    expect(fetched.activity.some((entry) => entry.id === first.id)).toBe(false);
    expect(fetched.deletedComments).toBeUndefined();
  });

  it('quản trị quy trình xoá được trao đổi của người khác; người tham gia khác thì không (403)', async () => {
    const { application, instance, post } = await setup();
    const first = await post(employee, 'Nội dung cần gỡ', 'c1');
    await expect(application.deleteComment(approver, instance.id, first.id, {})).rejects.toMatchObject({ code: 'forbidden' });
    const result = await application.deleteComment(admin, instance.id, first.id, { reason: 'Vi phạm quy định' });
    expect(result.activity.some((entry) => entry.id === first.id)).toBe(false);
  });

  it('dấu vết kiểm toán trong state: ai viết, ai xoá, khi nào, lý do; không mang nội dung', async () => {
    const { application, clock, instance, post, store } = await setup();
    const first = await post(employee, 'Bí mật cần xoá', 'c1');
    clock.advanceMinutes(30);
    await application.deleteComment(admin, instance.id, first.id, { reason: ' Lý do xoá ' });
    const stored = (await store.read(TENANT)).instances.find((candidate) => candidate.id === instance.id)!;
    expect(stored.deletedComments).toEqual([
      {
        id: first.id,
        actorId: employee.userId,
        actorName: employee.displayName,
        createdAt: '2026-10-09T08:00:00.000Z',
        deletedAt: clock.now().toISOString(),
        deletedBy: admin.userId,
        deletedByName: admin.displayName,
        reason: 'Lý do xoá',
      },
    ]);
    expect(JSON.stringify(stored)).not.toContain('Bí mật cần xoá');
  });

  it('xoá lần hai (gửi lại) không lỗi và không đổi gì; người ngoài vẫn nhận 404', async () => {
    const { application, instance, post, store } = await setup();
    const first = await post(employee, 'Nội dung', 'c1');
    await application.deleteComment(employee, instance.id, first.id, {});
    await expect(application.deleteComment(employee, instance.id, first.id, {})).resolves.toBeDefined();
    const stored = (await store.read(TENANT)).instances.find((candidate) => candidate.id === instance.id)!;
    expect(stored.deletedComments).toHaveLength(1);
    await expect(application.deleteComment(outsider, instance.id, first.id, {})).rejects.toMatchObject({ code: 'not_found' });
  });

  it('trả lời của trao đổi đã xoá còn nguyên (thành trao đổi gốc ở giao diện); lý do quá 500 ký tự bị từ chối', async () => {
    const { application, instance, post } = await setup();
    const first = await post(employee, 'Câu hỏi', 'c1');
    const reply = await post(approver, 'Trả lời', 'c2', { replyToId: first.id });
    await expect(application.deleteComment(employee, instance.id, first.id, { reason: 'x'.repeat(501) })).rejects.toMatchObject({ code: 'validation' });
    const result = await application.deleteComment(employee, instance.id, first.id, {});
    expect(result.activity.find((entry) => entry.id === reply.id)).toMatchObject({ comment: 'Trả lời', replyToId: first.id });
  });

  it('trao đổi đã xoá không còn tính trong dòng nhật ký gần nhất: Hoàn duyệt vẫn xét đúng thao tác xử lý cuối', async () => {
    const { application, instance, post } = await setup();
    const note = await post(employee, 'Ghi chú', 'c1');
    await application.deleteComment(employee, instance.id, note.id, {});
    const seen = await application.getInstance(employee, instance.id);
    expect(seen.activity[0]!.action).toBe('start');
    expect(seen.activity.filter((entry) => entry.action === 'comment')).toHaveLength(0);
  });
});

describe('Cờ sửa/xoá theo người xem trên từng trao đổi', () => {
  it('người viết: sửa+xoá; quản trị: chỉ xoá; người khác: không có quyền nào; cờ không bị lưu vào state', async () => {
    const { application, clock, instance, post, store } = await setup();
    const first = await post(employee, 'Nội dung', 'c1');
    const flags = async (actor: ProcedureActor) => {
      const entry = (await application.getInstance(actor, instance.id)).activity.find((candidate) => candidate.id === first.id)!;
      return { canEdit: entry.canEdit, canDelete: entry.canDelete };
    };
    await expect(flags(employee)).resolves.toEqual({ canEdit: true, canDelete: true });
    await expect(flags(admin)).resolves.toEqual({ canEdit: false, canDelete: true });
    await expect(flags(approver)).resolves.toEqual({ canEdit: false, canDelete: false });
    clock.advanceMinutes(16);
    await expect(flags(employee)).resolves.toEqual({ canEdit: false, canDelete: true });
    const stored = (await store.read(TENANT)).instances.find((candidate) => candidate.id === instance.id)!;
    expect(stored.activity.some((entry) => 'canEdit' in entry || 'canDelete' in entry)).toBe(false);
  });
});
