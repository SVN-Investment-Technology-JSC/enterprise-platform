import type { CloneProjectResult, CloneWorkItemResult, Project, WorkItem } from '@enterprise-platform/contracts-workspace';
import {
  buildCloneItemBody,
  buildCloneProjectBody,
  canCloneWorkItem,
  cloneItemFormError,
  cloneItemSummary,
  cloneProjectFormError,
  cloneProjectSummary,
  defaultCloneName,
  initialCloneItemForm,
  initialCloneProjectForm,
  parseShiftDays,
} from './clone-model';

const project = { id: 'p2', code: 'DA-002' } as Project;

describe('defaultCloneName', () => {
  it('thêm hậu tố và cắt tên gốc khi quá dài', () => {
    expect(defaultCloneName('Dự án A', 180)).toBe('Dự án A (bản sao)');
    const long = defaultCloneName('x'.repeat(300), 180);
    expect(long).toHaveLength(180);
    expect(long.endsWith(' (bản sao)')).toBe(true);
  });
});

describe('form nhân bản dự án', () => {
  it('mặc định: chép việc và thành viên, không giữ người phụ trách, không dời ngày', () => {
    const form = initialCloneProjectForm('Dự án A');
    expect(form).toMatchObject({ name: 'Dự án A (bản sao)', copyTasks: true, copyMembers: true, keepAssignees: false, startDate: '' });
    expect(buildCloneProjectBody(form)).toEqual({
      name: 'Dự án A (bản sao)',
      copyTasks: true,
      copyMembers: true,
      keepAssignees: false,
    });
  });

  it('có ngày bắt đầu thì gửi kèm; tắt chép việc thì không giữ người phụ trách', () => {
    const body = buildCloneProjectBody({
      ...initialCloneProjectForm('A'),
      name: '  Mới  ',
      startDate: '2026-04-01',
      copyTasks: false,
      keepAssignees: true,
    });
    expect(body).toEqual({ name: 'Mới', startDate: '2026-04-01', copyTasks: false, copyMembers: true, keepAssignees: false });
  });

  it('báo lỗi tên rỗng, tên quá dài, dời ngày khi dự án gốc chưa có ngày bắt đầu', () => {
    const base = initialCloneProjectForm('A');
    expect(cloneProjectFormError({ ...base, name: '  ' }, {})).toContain('không được để trống');
    expect(cloneProjectFormError({ ...base, name: 'x'.repeat(181) }, {})).toContain('tối đa 180');
    expect(cloneProjectFormError({ ...base, startDate: '2026-04-01' }, {})).toContain('chưa có ngày bắt đầu');
    expect(cloneProjectFormError({ ...base, startDate: '2026-04-01' }, { startDate: '2026-03-01' })).toBeUndefined();
    expect(cloneProjectFormError(base, {})).toBeUndefined();
  });
});

describe('cloneProjectSummary', () => {
  const result = (extra: Partial<CloneProjectResult>): CloneProjectResult => ({
    project,
    tasks: { created: 12, skipped: 2, failed: 0 },
    members: { copied: 4, failed: false },
    ...extra,
  });

  it('nêu số việc đã chép, việc đã huỷ bị bỏ qua và số thành viên', () => {
    expect(cloneProjectSummary(result({}))).toEqual({
      text: 'Đã tạo dự án DA-002; chép 12 công việc, bỏ qua 2 việc đã huỷ; chép 4 thành viên.',
      warning: false,
    });
  });

  it('cảnh báo khi có việc lỗi hoặc thành viên không chép được', () => {
    const failedTasks = cloneProjectSummary(result({ tasks: { created: 3, skipped: 0, failed: 2 } }));
    expect(failedTasks.warning).toBe(true);
    expect(failedTasks.text).toContain('2 việc không chép được');
    const failedMembers = cloneProjectSummary(result({ members: { copied: 0, failed: true } }));
    expect(failedMembers.warning).toBe(true);
    expect(failedMembers.text).toContain('chưa chép được thành viên');
  });

  it('không chép việc và thành viên thì chỉ báo đã tạo dự án', () => {
    expect(cloneProjectSummary({ project, tasks: { created: 0, skipped: 0, failed: 0 } })).toEqual({
      text: 'Đã tạo dự án DA-002.',
      warning: false,
    });
  });
});

describe('form nhân bản công việc', () => {
  it('parseShiftDays: rỗng là không dời, số nguyên (kể cả âm) hợp lệ, còn lại là null', () => {
    expect(parseShiftDays('')).toBeUndefined();
    expect(parseShiftDays(' 7 ')).toBe(7);
    expect(parseShiftDays('-3')).toBe(-3);
    expect(parseShiftDays('1.5')).toBeNull();
    expect(parseShiftDays('abc')).toBeNull();
    expect(parseShiftDays('99999')).toBeNull();
  });

  it('mặc định kèm việc con, không giữ người phụ trách, không dời ngày', () => {
    const form = initialCloneItemForm('Việc A');
    expect(buildCloneItemBody(form)).toEqual({ title: 'Việc A (bản sao)', includeChildren: true, keepAssignees: false });
  });

  it('có số ngày dời khác 0 thì gửi kèm; 0 thì bỏ', () => {
    const base = initialCloneItemForm('A');
    expect(buildCloneItemBody({ ...base, shiftDays: '-5' })).toMatchObject({ shiftDays: -5 });
    expect(buildCloneItemBody({ ...base, shiftDays: '0' })).not.toHaveProperty('shiftDays');
  });

  it('báo lỗi tên rỗng và số ngày sai', () => {
    const base = initialCloneItemForm('A');
    expect(cloneItemFormError({ ...base, title: '' })).toContain('không được để trống');
    expect(cloneItemFormError({ ...base, shiftDays: 'x' })).toContain('số nguyên');
    expect(cloneItemFormError(base)).toBeUndefined();
  });

  it('cloneItemSummary báo số việc đã chép, bỏ qua và lỗi', () => {
    const item = { id: 'n1', code: 'CV-9' } as WorkItem;
    const result: CloneWorkItemResult = { item, created: 4, skipped: 1, failed: 1 };
    expect(cloneItemSummary(result)).toEqual({
      text: 'Đã nhân bản CV-9, chép 4 công việc, bỏ qua 1 việc đã huỷ, 1 việc không chép được.',
      warning: true,
    });
  });
});

describe('canCloneWorkItem', () => {
  it('việc đã huỷ hoặc đã huỷ hiệu lực thì không nhân bản được', () => {
    expect(canCloneWorkItem({ status: 'in_progress' })).toBe(true);
    expect(canCloneWorkItem({ status: 'done' })).toBe(true);
    expect(canCloneWorkItem({ status: 'cancelled' })).toBe(false);
    expect(canCloneWorkItem({ status: 'done', reversal: { reversedAt: 'x' } })).toBe(false);
  });
});
