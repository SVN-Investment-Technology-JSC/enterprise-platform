import type {
  ProcedureApprovalException,
  ProcedureDefinition,
  ProcedureInstanceStep,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  buildExceptionApproval,
  buildSubjectOptions,
  collectUsedExceptionIds,
  describeStepExemptionDetails,
  describeStepExemptions,
  moveException,
  newExceptionId,
  parseSubjectKey,
  reindexExceptions,
  resolveSelectedExceptions,
  subjectKey,
  validateNewException,
} from './approval-exception-model';

const exception = (id: string, extra: Partial<ProcedureApprovalException> = {}): ProcedureApprovalException => ({
  id,
  name: `Ngoại lệ ${id}`,
  role: 'R',
  subject: { subjectType: 'position', subjectId: 'tgd', subjectLabel: 'Tổng Giám đốc' },
  isActive: true,
  sortOrder: 1,
  ...extra,
});

describe('buildSubjectOptions / parseSubjectKey', () => {
  const organization = {
    units: [{ id: 'u1', name: 'Ban giám đốc' }],
    positions: [{ id: 'p1', name: 'Tổng Giám đốc', unitId: 'u1' }],
    members: [
      { userId: 'user-1', displayName: 'Nguyễn Văn A' },
      { userId: 'user-1', displayName: 'Nguyễn Văn A (trùng)' },
    ],
  } as never;

  it('gồm chức danh rồi người dùng, bỏ người dùng trùng', () => {
    const options = buildSubjectOptions(organization);
    expect(options.map((option) => option.value)).toEqual(['position:p1', 'user:user-1']);
    expect(options[0]?.description).toContain('Ban giám đốc');
  });

  it('không có sơ đồ tổ chức thì rỗng', () => {
    expect(buildSubjectOptions(undefined)).toEqual([]);
  });

  it('tách khoá thành chủ thể kèm nhãn; hỏng hoặc loại lạ thì undefined', () => {
    const options = buildSubjectOptions(organization);
    expect(parseSubjectKey('position:p1', options)).toEqual({
      subjectType: 'position',
      subjectId: 'p1',
      subjectLabel: 'Tổng Giám đốc',
    });
    expect(parseSubjectKey('organization_unit:u1', options)).toBeUndefined();
    expect(parseSubjectKey('user:', options)).toBeUndefined();
    expect(subjectKey({ subjectType: 'user', subjectId: 'x' })).toBe('user:x');
  });
});

describe('sắp xếp', () => {
  it('moveException đổi chỗ và đánh lại sortOrder; ngoài biên giữ nguyên', () => {
    const items = [exception('a'), exception('b'), exception('c')];
    expect(moveException(items, 0, 1).map((item) => item.id)).toEqual(['b', 'a', 'c']);
    expect(moveException(items, 2, -1).map((item) => `${item.id}${item.sortOrder}`)).toEqual(['a1', 'c2', 'b3']);
    expect(moveException(items, 0, -1).map((item) => item.id)).toEqual(['a', 'b', 'c']);
    expect(moveException(items, 2, 1).map((item) => item.id)).toEqual(['a', 'b', 'c']);
    expect(reindexExceptions(items).map((item) => item.sortOrder)).toEqual([1, 2, 3]);
  });
});

describe('validateNewException', () => {
  const existing = [exception('a', { name: 'Ngoại lệ 1' })];
  const ok = { name: 'Ngoại lệ 2', description: '', role: 'R' as const, subjectKey: 'user:1' };

  it('hợp lệ thì không có lỗi', () => {
    expect(validateNewException(ok, existing)).toBeUndefined();
  });

  it('báo lỗi tiếng Việt cho thiếu tên, trùng tên, thiếu vai, thiếu người', () => {
    expect(validateNewException({ ...ok, name: '  ' }, existing)).toBe('Nhập tên ngoại lệ.');
    expect(validateNewException({ ...ok, name: 'ngoại lệ 1' }, existing)).toBe('Tên ngoại lệ đã tồn tại.');
    expect(validateNewException({ ...ok, role: '' }, existing)).toBe('Chọn vai của ngoại lệ.');
    expect(validateNewException({ ...ok, subjectKey: '' }, existing)).toBe('Chọn chức danh hoặc người dùng.');
  });

  it('id mới không trùng nhau', () => {
    expect(newExceptionId()).not.toBe(newExceptionId());
  });
});

describe('collectUsedExceptionIds', () => {
  const definition = (status: ProcedureDefinition['status'], ids: string[], enabled = true, deletedAt?: string) =>
    ({
      status,
      deletedAt,
      steps: [{ exceptionApproval: { enabled, exceptionIds: ids } }, { assignments: [] }],
    }) as unknown as ProcedureDefinition;

  it('gom id của bước bật ở quy trình chưa lưu trữ', () => {
    const used = collectUsedExceptionIds([
      definition('published', ['e1']),
      definition('draft', ['e2']),
      definition('archived', ['e3']),
      definition('published', ['e4'], false),
      definition('published', ['e5'], true, '2026-01-01'),
    ]);
    expect([...used].sort()).toEqual(['e1', 'e2']);
  });
});

describe('hộp chọn ngoại lệ của bước', () => {
  it('resolveSelectedExceptions giữ thứ tự chọn và đánh dấu ngoại lệ không còn hoạt động', () => {
    const rows = resolveSelectedExceptions(['b', 'gone', 'a'], [exception('a'), exception('b', { role: 'A' })]);
    expect(rows.map((row) => row.id)).toEqual(['b', 'gone', 'a']);
    expect(rows[0]).toMatchObject({ missing: false, label: 'Ngoại lệ b (A · Tổng Giám đốc)' });
    expect(rows[1]).toMatchObject({ missing: true });
  });

  it('buildExceptionApproval: tắt thì không có gì; bật thì gửi id', () => {
    expect(buildExceptionApproval(false, ['a'])).toBeUndefined();
    expect(buildExceptionApproval(true, ['a'])).toEqual({ enabled: true, exceptionIds: ['a'] });
    expect(buildExceptionApproval(true, [])).toEqual({ enabled: true, exceptionIds: [] });
  });
});

describe('hiển thị hồ sơ', () => {
  const step = (exemptions: ProcedureInstanceStep['exemptions']) => ({ exemptions }) as ProcedureInstanceStep;

  it('bước không dùng ngoại lệ thì không có dòng nào', () => {
    expect(describeStepExemptions(step(undefined))).toEqual([]);
    expect(describeStepExemptionDetails(step(undefined))).toEqual([]);
  });

  it('"Đã duyệt theo <Ngoại lệ>", mỗi ngoại lệ một dòng', () => {
    const subject = { subjectType: 'position' as const, subjectId: 'tgd', subjectLabel: 'Tổng Giám đốc' };
    const exemptions = [
      { exceptionId: 'e1', name: 'Ngoại lệ 1', assignmentId: 'a1', role: 'R' as const, subject },
      { exceptionId: 'e1', name: 'Ngoại lệ 1', assignmentId: 'a2', role: 'A' as const, subject },
    ];
    expect(describeStepExemptions(step(exemptions))).toEqual(['Đã duyệt theo Ngoại lệ 1']);
    expect(describeStepExemptionDetails(step(exemptions))).toEqual([
      'Pha R của Tổng Giám đốc — theo Ngoại lệ 1',
      'Pha A của Tổng Giám đốc — theo Ngoại lệ 1',
    ]);
  });
});
