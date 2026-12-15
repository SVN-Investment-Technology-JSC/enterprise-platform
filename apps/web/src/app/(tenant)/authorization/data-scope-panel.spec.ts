import {
  areaLabels,
  areaSummary,
  branchLabel,
  defaultAreas,
  draftPayloads,
  draftProblem,
  foldText,
  groupState,
  toggleArea,
  toggleGroup,
  visibleGroups,
} from './data-scope-panel';

const base = {
  granteeType: 'user' as const,
  granteeIds: ['u1', 'u2'],
  targetType: 'UNITS' as const,
  unitIds: ['south'],
  areas: ['hrm.request'],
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

describe('chọn dữ liệu được xem theo phân hệ', () => {
  const groups = [
    {
      module: 'hrm',
      label: 'Nhân sự',
      enabled: true,
      areas: [
        { key: 'hrm.employee', label: 'Hồ sơ cơ bản', description: 'Danh sách nhân viên' },
        { key: 'hrm.contract', label: 'Hợp đồng lao động', description: 'Không có mức lương', requires: ['hrm.employee'] },
        { key: 'hrm.request', label: 'Đơn từ và lịch công tác', description: 'Nghỉ phép, tăng ca' },
      ],
    },
    {
      module: 'procedure-engine',
      label: 'Quy trình',
      enabled: true,
      areas: [{ key: 'procedure.instance', label: 'Hồ sơ quy trình', description: 'Chỉ xem' }],
    },
    {
      module: 'workspace',
      label: 'Dự án & Công việc',
      enabled: false,
      areas: [{ key: 'workspace.project', label: 'Dự án', description: 'Chỉ xem' }],
    },
  ];

  it('phạm vi mới chọn sẵn mọi khu vực của phân hệ đang bật', () => {
    expect(defaultAreas(groups)).toEqual(['hrm.employee', 'hrm.contract', 'hrm.request', 'procedure.instance']);
  });

  it('phân hệ chưa bật chỉ hiện khi phạm vi đang giữ khu vực của nó; tìm không dấu theo tên và mô tả', () => {
    expect(visibleGroups(groups, [], '').map((g) => g.module)).toEqual(['hrm', 'procedure-engine']);
    expect(visibleGroups(groups, ['workspace.project'], '').map((g) => g.module)).toEqual(['hrm', 'procedure-engine', 'workspace']);
    const found = visibleGroups(groups, [], 'hop dong');
    expect(found.map((g) => [g.module, g.areas.map((a) => a.key)])).toEqual([['hrm', ['hrm.contract']]]);
    expect(visibleGroups(groups, [], 'muc luong')[0].areas.map((a) => a.key)).toEqual(['hrm.contract']);
    expect(visibleGroups(groups, [], 'quy trinh')[0].areas).toHaveLength(1);
    expect(foldText('  Đơn TỪ ')).toBe('don tu');
  });

  it('bật khu vực kéo theo khu vực bắt buộc; tắt khu vực bắt buộc bỏ luôn khu vực phụ thuộc', () => {
    expect(toggleArea(groups, [], 'hrm.contract')).toEqual(['hrm.employee', 'hrm.contract']);
    expect(toggleArea(groups, ['hrm.employee', 'hrm.contract', 'hrm.request'], 'hrm.employee')).toEqual(['hrm.request']);
    expect(toggleArea(groups, ['procedure.instance'], 'hrm.request')).toEqual(['hrm.request', 'procedure.instance']);
  });

  it('ô chọn cả phân hệ: nửa chọn, chọn đủ, bỏ hết', () => {
    const hrm = groups[0];
    expect(groupState(hrm, [])).toBe('none');
    expect(groupState(hrm, ['hrm.request'])).toBe('some');
    expect(toggleGroup(groups, ['hrm.request', 'procedure.instance'], hrm)).toEqual([
      'hrm.employee',
      'hrm.contract',
      'hrm.request',
      'procedure.instance',
    ]);
    expect(toggleGroup(groups, ['hrm.employee', 'hrm.contract', 'hrm.request', 'procedure.instance'], hrm)).toEqual([
      'procedure.instance',
    ]);
  });

  it('tóm tắt trong bảng theo phân hệ', () => {
    expect(areaSummary(groups, ['hrm.employee', 'hrm.request', 'procedure.instance'])).toBe('Nhân sự: 2 · Quy trình: 1');
    expect(areaSummary(groups, ['hrm.employee', 'hrm.contract', 'hrm.request'])).toBe('Nhân sự: tất cả');
    expect(areaSummary(groups, ['workspace.project', 'la.la'])).toBe('Dự án & Công việc: 1 · Khác: 1');
    expect(areaLabels(groups, ['hrm.request', 'procedure.instance'])).toBe('Đơn từ và lịch công tác, Hồ sơ quy trình');
  });
});
