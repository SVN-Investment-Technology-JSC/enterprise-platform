import {
  PROCEDURE_COMMENT_EDIT_WINDOW_MINUTES,
  PROCEDURE_HISTORY_SOURCE_TYPE,
  PROCEDURE_SYSTEM_ACTOR_ID,
  isProcedureUserComment,
  type ProcedureActivity,
  type ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  evaluateProcedureCommentDelete,
  evaluateProcedureCommentEdit,
  withCommentPermissions,
} from './procedure-comment.js';

const SENT = '2026-10-09T08:00:00.000Z';
const at = (minutes: number) => Date.parse(SENT) + minutes * 60_000;

const comment = (extra: Partial<ProcedureActivity> = {}): ProcedureActivity => ({
  id: 'c1',
  action: 'comment',
  actorId: 'user-a',
  actorName: 'A',
  summary: 'Đã gửi trao đổi.',
  comment: 'Nội dung',
  createdAt: SENT,
  ...extra,
});

const instance = (extra: Partial<ProcedureInstance> = {}): ProcedureInstance =>
  ({ id: 'i1', activity: [comment()], ...extra }) as unknown as ProcedureInstance;

const author = { userId: 'user-a', isOverride: false };
const other = { userId: 'user-b', isOverride: false };
const admin = { userId: 'admin', isOverride: true };

describe('isProcedureUserComment', () => {
  it('chỉ nhận trao đổi do người dùng gửi: đúng tóm tắt, có nội dung, không phải người hệ thống', () => {
    expect(isProcedureUserComment(comment())).toBe(true);
    expect(isProcedureUserComment(comment({ summary: 'Đã thêm trao đổi vào hồ sơ.' }))).toBe(true);
    expect(isProcedureUserComment(comment({ actorId: PROCEDURE_SYSTEM_ACTOR_ID }))).toBe(false);
    expect(isProcedureUserComment(comment({ summary: 'Uỷ quyền vai trò A.' }))).toBe(false);
    expect(isProcedureUserComment(comment({ comment: undefined }))).toBe(false);
    expect(isProcedureUserComment(comment({ action: 'approve' }))).toBe(false);
  });
});

describe('evaluateProcedureCommentEdit', () => {
  it('người viết sửa được đến hết cửa sổ 15 phút, sau đó thì không (conflict)', () => {
    expect(evaluateProcedureCommentEdit(instance(), author, comment(), at(0))).toEqual({ allowed: true });
    expect(evaluateProcedureCommentEdit(instance(), author, comment(), at(PROCEDURE_COMMENT_EDIT_WINDOW_MINUTES))).toEqual({ allowed: true });
    expect(evaluateProcedureCommentEdit(instance(), author, comment(), at(PROCEDURE_COMMENT_EDIT_WINDOW_MINUTES + 1))).toMatchObject({
      allowed: false,
      code: 'conflict',
    });
  });

  it('người khác và quản trị không sửa hộ (forbidden)', () => {
    for (const actor of [other, admin]) {
      expect(evaluateProcedureCommentEdit(instance(), actor, comment(), at(1))).toMatchObject({ allowed: false, code: 'forbidden' });
    }
  });

  it('không sửa dòng hệ thống / dòng nhật ký khác, hồ sơ đã xoá, hồ sơ lịch sử 1Office', () => {
    expect(evaluateProcedureCommentEdit(instance(), author, comment({ actorId: PROCEDURE_SYSTEM_ACTOR_ID }), at(1))).toMatchObject({ allowed: false });
    expect(evaluateProcedureCommentEdit(instance(), author, comment({ summary: 'Cập nhật thông tin: a.' }), at(1))).toMatchObject({ allowed: false });
    const deleted = instance({ deletion: { deletedAt: SENT, deletedBy: 'x', deletedByName: 'x', reason: 'r' } } as never);
    expect(evaluateProcedureCommentEdit(deleted, author, comment(), at(1))).toMatchObject({ allowed: false, code: 'forbidden' });
    const history = instance({ sourceType: PROCEDURE_HISTORY_SOURCE_TYPE } as never);
    expect(evaluateProcedureCommentEdit(history, author, comment(), at(1))).toMatchObject({ allowed: false, code: 'forbidden' });
  });

  it('ngày gửi hỏng thì không sửa được', () => {
    expect(evaluateProcedureCommentEdit(instance(), author, comment({ createdAt: 'không phải ngày' }), at(1))).toMatchObject({ allowed: false });
  });
});

describe('evaluateProcedureCommentDelete', () => {
  it('người viết xoá bất cứ lúc nào; quản trị xoá của người khác; người tham gia khác thì không', () => {
    expect(evaluateProcedureCommentDelete(instance(), author, comment())).toEqual({ allowed: true });
    expect(evaluateProcedureCommentDelete(instance(), admin, comment())).toEqual({ allowed: true });
    expect(evaluateProcedureCommentDelete(instance(), other, comment())).toMatchObject({ allowed: false, code: 'forbidden' });
  });

  it('không xoá dòng hệ thống, hồ sơ đã xoá, hồ sơ lịch sử (kể cả quản trị)', () => {
    expect(evaluateProcedureCommentDelete(instance(), admin, comment({ actorId: PROCEDURE_SYSTEM_ACTOR_ID }))).toMatchObject({ allowed: false });
    const deleted = instance({ deletion: { deletedAt: SENT, deletedBy: 'x', deletedByName: 'x', reason: 'r' } } as never);
    expect(evaluateProcedureCommentDelete(deleted, admin, comment())).toMatchObject({ allowed: false });
    const history = instance({ sourceType: PROCEDURE_HISTORY_SOURCE_TYPE } as never);
    expect(evaluateProcedureCommentDelete(history, admin, comment())).toMatchObject({ allowed: false });
  });
});

describe('withCommentPermissions', () => {
  it('gắn cờ theo người xem lên bản sao, chỉ cho trao đổi của người dùng; không đụng state', () => {
    const source = instance({
      activity: [comment({ id: 'c1' }), comment({ id: 's1', actorId: PROCEDURE_SYSTEM_ACTOR_ID }), comment({ id: 'a1', action: 'approve' })],
    });
    const result = withCommentPermissions(source, author, at(1));
    expect(result.map((entry) => [entry.id, entry.canEdit, entry.canDelete])).toEqual([
      ['c1', true, true],
      ['s1', undefined, undefined],
      ['a1', undefined, undefined],
    ]);
    expect(source.activity.some((entry) => 'canEdit' in entry)).toBe(false);
    expect(withCommentPermissions(source, admin, at(1))[0]).toMatchObject({ canEdit: false, canDelete: true });
  });
});

describe('instanceSequence và trao đổi đã xoá', () => {
  it('xoá một trao đổi không làm số thứ tự hồ sơ lùi hay trùng với lần ghi sau', () => {
    const { instanceSequence } = jest.requireActual('./procedure-progress.js') as typeof import('./procedure-progress.js');
    const before = instance({ activity: [comment({ id: 'c2' }), comment({ id: 'c1' })] });
    const after = instance({
      activity: [comment({ id: 'c2' })],
      deletedComments: [{ id: 'c1', actorId: 'user-a', actorName: 'A', createdAt: SENT, deletedAt: SENT, deletedBy: 'user-a', deletedByName: 'A' }],
    });
    expect(instanceSequence(after)).toBe(instanceSequence(before));
    const next = instance({ activity: [comment({ id: 'c3' }), ...after.activity], deletedComments: after.deletedComments });
    expect(instanceSequence(next)).toBeGreaterThan(instanceSequence(before));
  });
});
