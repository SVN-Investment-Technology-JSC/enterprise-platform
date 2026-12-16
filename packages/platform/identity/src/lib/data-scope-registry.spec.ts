import { normalizeDataScopeGrant } from './data-scope-grants.js';
import {
  DATA_SCOPE_AREA_KEYS,
  dataScopeAreaGroups,
  dataScopeAreasOf,
  isDataScopeArea,
  knownDataScopeAreas,
  withRequiredAreas,
} from './data-scope-registry.js';

const user = '00000000-0000-4000-8000-000000000001';

describe('danh mục khu vực phạm vi xem (gom từ các phân hệ)', () => {
  it('giữ nguyên 4 khoá cũ đang có trong dữ liệu production', () => {
    for (const key of ['hrm.request', 'hrm.attendance', 'hrm.employee', 'workspace.project']) expect(isDataScopeArea(key)).toBe(true);
  });

  it('có khu vực mới đã thực thi ở máy chủ phân hệ, khoá không trùng', () => {
    expect(DATA_SCOPE_AREA_KEYS).toEqual(
      expect.arrayContaining(['hrm.contract', 'hrm.decision', 'procedure.instance', 'workspace.task', 'crm.customer', 'crm.opportunity', 'crm.order']),
    );
    expect(new Set(DATA_SCOPE_AREA_KEYS).size).toBe(DATA_SCOPE_AREA_KEYS.length);
    expect(dataScopeAreasOf('procedure-engine')).toEqual(['procedure.instance']);
    expect(dataScopeAreasOf('crm')).toEqual(['crm.customer', 'crm.opportunity', 'crm.order']);
    expect(dataScopeAreasOf('khong-co')).toEqual([]);
  });

  it('nhóm theo phân hệ, đánh dấu phân hệ tenant đang bật; không biết gói thì bật hết', () => {
    const groups = dataScopeAreaGroups(['hrm']);
    expect(groups.map((g) => [g.module, g.enabled])).toEqual([
      ['hrm', true],
      ['procedure-engine', false],
      ['workspace', false],
      ['crm', false],
      ['connect', true],
    ]);
    expect(dataScopeAreaGroups().every((g) => g.enabled)).toBe(true);
    expect(dataScopeAreaGroups(['*']).every((g) => g.enabled)).toBe(true);
  });

  it('khu vực bắt buộc được thêm tự động, xếp theo thứ tự danh mục, bỏ khoá lạ', () => {
    expect(withRequiredAreas(['hrm.contract'])).toEqual(['hrm.employee', 'hrm.contract']);
    expect(knownDataScopeAreas(['workspace.project', 'la.la', 'hrm.request', 'hrm.request'])).toEqual([
      'hrm.request',
      'workspace.project',
    ]);
  });

  it('lưu: nhận khoá mới, từ chối khoá lạ, tự thêm khu vực bắt buộc', () => {
    const base = { granteeType: 'user', granteeId: user, targetType: 'OWN_UNIT' };
    expect(normalizeDataScopeGrant({ ...base, areas: ['procedure.instance', 'hrm.contract'] }).areas).toEqual([
      'hrm.employee',
      'hrm.contract',
      'procedure.instance',
    ]);
    expect(() => normalizeDataScopeGrant({ ...base, areas: ['hrm.salary'] })).toThrow('Có loại dữ liệu không hợp lệ.');
    expect(() => normalizeDataScopeGrant({ ...base, areas: [] })).toThrow('Chọn ít nhất một loại dữ liệu được xem.');
  });
});
