import { branchLabel, draftPayloads, draftProblem } from './data-scope-panel';

const base = {
  granteeType: 'user' as const,
  granteeIds: ['u1', 'u2'],
  targetType: 'UNITS' as const,
  unitIds: ['south'],
  areas: ['hrm.request' as const],
  note: '  theo yêu cầu  ',
};

describe('màn cấu hình phạm vi xem theo đơn vị', () => {
  it('thêm cho nhiều người một lần: mỗi người một phạm vi, ghi chú được cắt khoảng trắng', () => {
    expect(draftPayloads(base)).toEqual([
      { granteeType: 'user', granteeId: 'u1', targetType: 'UNITS', unitIds: ['south'], areas: ['hrm.request'], note: 'theo yêu cầu' },
      { granteeType: 'user', granteeId: 'u2', targetType: 'UNITS', unitIds: ['south'], areas: ['hrm.request'], note: 'theo yêu cầu' },
    ]);
  });

  it('"đơn vị của chính người đó" không gửi danh sách đơn vị', () => {
    expect(draftPayloads({ ...base, targetType: 'OWN_UNIT' })[0].unitIds).toEqual([]);
  });

  it('báo thiếu: người, đơn vị, loại dữ liệu', () => {
    expect(draftProblem({ ...base, granteeIds: [] })).toBe('Chọn người được cấp.');
    expect(draftProblem({ ...base, granteeType: 'role', granteeIds: [] })).toBe('Chọn vai trò được cấp.');
    expect(draftProblem({ ...base, unitIds: [] })).toBe('Chọn ít nhất một đơn vị.');
    expect(draftProblem({ ...base, targetType: 'OWN_UNIT', unitIds: [] })).toBeNull();
    expect(draftProblem({ ...base, areas: [] })).toBe('Chọn ít nhất một loại dữ liệu.');
    expect(draftProblem(base)).toBeNull();
  });

  it('mô tả nhánh trong bảng', () => {
    expect(branchLabel({ targetType: 'OWN_UNIT', unitNames: [] })).toBe('Đơn vị của chính người đó');
    expect(branchLabel({ targetType: 'UNITS', unitNames: ['VPĐD miền Nam', 'Đội thí nghiệm'] })).toBe('VPĐD miền Nam, Đội thí nghiệm');
    expect(branchLabel({ targetType: 'UNITS', unitNames: [] })).toBe('(đơn vị đã xoá)');
  });
});
