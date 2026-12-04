import {
  assistantBriefProblems,
  defineAssistantBriefs,
  toBriefItem,
  type AssistantBriefDefinition,
} from './assistant-briefs.js';

const VALID: AssistantBriefDefinition = {
  key: 'hrm.ot-queue.brief',
  title: 'Đơn làm thêm giờ chờ duyệt',
  permission: 'hrm.read',
  read: '/api/hrm/v1/ot-requests?forApproval=1',
  model: { totalMinutes: 'Số phút đăng ký', description: 'Việc ghi trong đơn' },
  rule: 'Gom theo công việc.',
  checks: {
    'hours-mismatch': {
      read: 'thời lượng ghi trong phần chữ, đổi ra phút',
      field: 'totalMinutes',
      tolerance: 30,
      text: 'Giờ ghi trong đơn khác giờ đăng ký',
    },
  },
  minRows: 8,
  maxRows: 150,
};

/** Lỗi của một brief sai đúng phần `change`. */
const problemsOf = (change: Partial<AssistantBriefDefinition>) =>
  assistantBriefProblems(defineAssistantBriefs('hrm', { brief: { ...VALID, ...change } }));

describe('defineAssistantBriefs', () => {
  it('gắn phân hệ và khoá brief lại', () => {
    const briefs = defineAssistantBriefs('hrm', { otQueue: VALID });
    expect(briefs.otQueue.module).toBe('hrm');
    expect(Object.isFrozen(briefs.otQueue)).toBe(true);
  });
});

describe('toBriefItem', () => {
  it('đổi khai báo thành dạng Trợ lý đọc, không kèm khoá quyền', () => {
    const { key, title, read, model, rule, checks, minRows, maxRows } = VALID;
    expect(toBriefItem({ ...VALID, module: 'hrm' })).toEqual({
      key,
      module: 'hrm',
      title,
      read,
      model,
      rule,
      checks,
      minRows,
      maxRows,
    });
  });

  it('không có đối chiếu số thì checks là object rỗng', () => {
    expect(toBriefItem({ ...VALID, checks: undefined, module: 'hrm' }).checks).toEqual({});
  });
});

describe('assistantBriefProblems', () => {
  it('chấp nhận khai báo đúng chuẩn, kể cả không có checks', () => {
    expect(problemsOf({})).toEqual([]);
    expect(problemsOf({ checks: undefined })).toEqual([]);
  });

  it('nhận tiền tố quyền khác mã phân hệ', () => {
    const briefs = defineAssistantBriefs('procedure-engine', {
      queue: { ...VALID, key: 'procedure.inbox.brief', permission: 'procedure.instance.create' },
    });
    expect(assistantBriefProblems(briefs)).toEqual([]);
  });

  it('báo key sai dạng hoặc sai tiền tố', () => {
    expect(problemsOf({ key: 'hrm.ot-queue.create' })).toEqual([
      'hrm/brief: key "hrm.ot-queue.create" phải có dạng <tiền tố>.<đối tượng>.brief, chữ thường.',
    ]);
    expect(problemsOf({ key: 'workspace.ot-queue.brief' })).toEqual([
      'hrm/brief: key "workspace.ot-queue.brief" phải bắt đầu bằng "hrm.".',
    ]);
  });

  it('báo key trùng', () => {
    expect(assistantBriefProblems(defineAssistantBriefs('hrm', { first: VALID, second: VALID }))).toEqual([
      'hrm/second: key "hrm.ot-queue.brief" bị trùng.',
    ]);
  });

  it('báo quyền không thuộc phân hệ', () => {
    expect(problemsOf({ permission: 'workspace.read' })).toEqual([
      'hrm/brief: quyền "workspace.read" không thuộc phân hệ "hrm".',
    ]);
  });

  it.each(['https://example.com/rows', '/api/hrm/v1/internal/rows'])('báo read "%s"', (read) => {
    expect(problemsOf({ read })).toEqual(['hrm/brief: read phải là /api/... và không dùng route nội bộ.']);
  });

  it('báo thiếu title, rule, mô tả ô hoặc model rỗng', () => {
    expect(problemsOf({ title: ' ', rule: '', model: { totalMinutes: ' ' } })).toEqual([
      'hrm/brief: thiếu title.',
      'hrm/brief: thiếu rule.',
      'hrm/brief: ô "totalMinutes" thiếu mô tả.',
    ]);
    expect(problemsOf({ model: {}, checks: undefined })).toEqual(['hrm/brief: model phải có ít nhất một ô.']);
  });

  it.each([
    'attributeValues',
    'sourceSummary',
    'baseSalary',
    'hourlyWage',
    'bankName',
    'accountNo',
    'accountNumber',
    'identityCard',
    'taxCode',
    'socialInsurance',
    'totalCost',
    'leaveTypeName',
  ])('không cho đưa ô "%s" cho mô hình', (field) => {
    expect(problemsOf({ model: { [field]: 'Mô tả' }, checks: undefined })).toEqual([
      `hrm/brief: ô "${field}" không được đưa cho mô hình.`,
    ]);
  });

  it('báo mã cờ sai dạng hoặc so với ô không có trong model', () => {
    const check = VALID.checks?.['hours-mismatch'];
    if (!check) throw new Error('VALID thiếu checks');
    expect(problemsOf({ checks: { Hours_1: check, 'other-field': { ...check, field: 'plannedMinutes' } } })).toEqual([
      'hrm/brief: mã cờ "Hours_1" chỉ gồm chữ thường và dấu gạch nối.',
      'hrm/brief: cờ "other-field" so với ô "plannedMinutes" không có trong model.',
    ]);
  });

  it('báo số dòng ngoài giới hạn', () => {
    expect(problemsOf({ minRows: 1 })).toEqual(['hrm/brief: minRows phải từ 2 trở lên.']);
    expect(problemsOf({ maxRows: 201 })).toEqual(['hrm/brief: maxRows phải từ minRows đến 200.']);
    expect(problemsOf({ maxRows: 7 })).toEqual(['hrm/brief: maxRows phải từ minRows đến 200.']);
  });
});
