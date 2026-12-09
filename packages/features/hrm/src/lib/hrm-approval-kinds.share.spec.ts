import { procedureInstanceHref, requestShareLinks } from './hrm-approval-kinds';

describe('requestShareLinks', () => {
  it('đơn không có hồ sơ quy trình: một link đơn dùng chung cho người làm đơn và người duyệt', () => {
    expect(requestShareLinks('abc-1')).toEqual([{ label: 'Link đơn', path: '/modules/hrm/approvals?request=abc-1' }]);
  });

  it('đơn có hồ sơ quy trình: thêm link hồ sơ quy trình', () => {
    expect(requestShareLinks('abc-1', 'PR-9')).toEqual([
      { label: 'Link đơn', path: '/modules/hrm/approvals?request=abc-1' },
      { label: 'Link hồ sơ quy trình', path: procedureInstanceHref('PR-9') },
    ]);
  });

  it('mã đơn được mã hoá trong đường dẫn; instanceId rỗng không thêm link quy trình', () => {
    expect(requestShareLinks('a b&c', '')[0]?.path).toBe('/modules/hrm/approvals?request=a%20b%26c');
    expect(requestShareLinks('x', null)).toHaveLength(1);
  });
});
