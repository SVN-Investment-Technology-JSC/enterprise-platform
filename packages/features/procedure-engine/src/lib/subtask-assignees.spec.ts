import type { TenantOrganizationSnapshot } from '@enterprise-platform/contracts-organization';
import { subtaskAssigneeOptions } from './subtask-assignees';

const organization = {
  units: [
    { id: 'u-vh', name: 'Phòng Vận hành' },
    { id: 'u-kt', name: 'Phòng Kỹ thuật' },
    { id: 'u-kd', name: 'Phòng Kinh doanh' },
  ],
  members: [
    { membershipId: 'm1', userId: 'tho', displayName: 'Hồ Thọ', unitId: 'u-vh', positionName: 'Trưởng phòng', isHead: true },
    { membershipId: 'm2', userId: 'an', displayName: 'Phạm An', unitId: 'u-vh', positionName: 'Công nhân', isHead: false },
    { membershipId: 'm3', userId: 'khoa', displayName: 'Nguyễn Đăng Khoa', unitId: 'u-kt', positionName: 'Kỹ thuật viên', isHead: false },
    // Một người thuộc hai đơn vị: chỉ một dòng, ghi cả hai nơi.
    { membershipId: 'm4', userId: 'khoa', displayName: 'Nguyễn Đăng Khoa', unitId: 'u-kd', positionName: 'Kiêm nhiệm', isHead: false },
    // Hai người trùng tên khác phòng: phân biệt bằng đơn vị.
    { membershipId: 'm5', userId: 'an-2', displayName: 'Phạm An', unitId: 'u-kd', isHead: false },
    { membershipId: 'm6', userId: '', displayName: 'Không có tài khoản', unitId: 'u-kd', isHead: false },
  ],
} as unknown as TenantOrganizationSnapshot;

describe('subtaskAssigneeOptions', () => {
  it('lấy mọi nhân viên trong tổ chức, không giới hạn theo đơn vị của vai E', () => {
    const list = subtaskAssigneeOptions(organization, { subjectType: 'organization_unit', subjectId: 'u-vh' }, 'tho');
    expect(list.map((item) => item.userId).sort()).toEqual(['an', 'an-2', 'khoa', 'tho']);
  });

  it('mỗi người một dòng dù thuộc nhiều đơn vị, ghi đủ các nơi', () => {
    const list = subtaskAssigneeOptions(organization, undefined, 'tho');
    const khoa = list.filter((item) => item.userId === 'khoa');
    expect(khoa).toHaveLength(1);
    expect(khoa[0]?.affiliation).toBe('Phòng Kỹ thuật · Kỹ thuật viên; Phòng Kinh doanh · Kiêm nhiệm');
  });

  it('người cùng đơn vị của vai E và đơn vị người xem phụ trách xếp lên đầu, còn lại theo tên', () => {
    const list = subtaskAssigneeOptions(organization, { subjectType: 'organization_unit', subjectId: 'u-vh' }, 'tho');
    expect(list.map((item) => [item.displayName, item.preferred])).toEqual([
      ['Hồ Thọ', true],
      ['Phạm An', true],
      ['Nguyễn Đăng Khoa', false],
      ['Phạm An', false],
    ]);
    // Trưởng đơn vị giữ E đích danh (E không gán ở cấp đơn vị): vẫn ưu tiên cấp dưới của đơn vị mình phụ trách.
    const byHead = subtaskAssigneeOptions(organization, { subjectType: 'user', subjectId: 'tho' }, 'tho');
    expect(byHead.filter((item) => item.preferred).map((item) => item.userId).sort()).toEqual(['an', 'tho']);
  });

  it('hai người trùng tên phân biệt được nhờ đơn vị', () => {
    const list = subtaskAssigneeOptions(organization, undefined, 'x').filter((item) => item.displayName === 'Phạm An');
    expect(list.map((item) => item.affiliation).sort()).toEqual(['Phòng Kinh doanh', 'Phòng Vận hành · Công nhân']);
  });

  it('chưa có sơ đồ tổ chức thì không có ai để chọn', () => {
    expect(subtaskAssigneeOptions(undefined, undefined, 'tho')).toEqual([]);
  });
});
