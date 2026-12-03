/** @jest-environment jsdom */
import type { TenantOrganizationSnapshot } from '@enterprise-platform/contracts-organization';
import { fireEvent, render, screen } from '@testing-library/react';
import { buildScopeIndex, PeopleScopeFilter, scopeLabel } from './people-scope-filter';

const unit = (id: string, name: string, parentId?: string, typeCategory: 'unit' | 'position' = 'unit') =>
  ({ id, name, parentId, typeCategory, code: id, typeId: 't', typeName: 'Phòng', memberCount: 0, createdAt: '', updatedAt: '' }) as unknown as TenantOrganizationSnapshot['units'][number];
const member = (userId: string, displayName: string, unitId?: string) =>
  ({ membershipId: `m-${userId}`, userId, displayName, email: '', unitId, isHead: false }) as TenantOrganizationSnapshot['members'][number];

const organization = {
  tenantId: 't',
  generatedAt: '',
  unitTypes: [],
  units: [unit('u1', 'Khối Kế toán'), unit('u2', 'Phòng Tài chính', 'u1'), unit('p1', 'Kế toán trưởng', 'u2', 'position')],
  positions: [],
  members: [member('a', 'An', 'u2'), member('a', 'An', 'u1'), member('b', 'Bình', 'u1'), member('c', 'Chi')],
  membershipSubjects: {},
} as unknown as TenantOrganizationSnapshot;

describe('buildScopeIndex', () => {
  it('không có sơ đồ thì không dựng cây', () => {
    expect(buildScopeIndex(undefined)).toBeNull();
  });

  it('mỗi người một lần, bỏ node chức danh, phòng con nằm trong phòng cha', () => {
    const index = buildScopeIndex(organization);
    expect(index?.roots.map((root) => root.name)).toEqual(['Khối Kế toán']);
    expect(index?.unitById.has('p1')).toBe(false);
    expect(index?.byId.size).toBe(3);
    // Tích cả khối là chọn mọi người trong khối và phòng con: An (phòng con), Bình.
    expect(index?.unitById.get('u1')?.total).toBe(2);
    expect(index?.unassigned.map((person) => person.name)).toEqual(['Chi']);
  });
});

describe('buildScopeIndex với dữ liệu thật: người được bổ nhiệm vào node chức danh', () => {
  const real = {
    tenantId: 't',
    generatedAt: '',
    unitTypes: [],
    units: [
      unit('khoi', 'Khối Kế toán'),
      unit('phong', 'Phòng Tài chính', 'khoi'),
      unit('cd1', 'Kế toán trưởng', 'phong', 'position'),
      unit('cd2', 'Nhân viên Kế toán', 'phong', 'position'),
      unit('cd3', 'Chuyên viên', 'cd1', 'position'),
      unit('mo-coi', 'Chức danh mồ côi', undefined, 'position'),
    ],
    positions: [],
    members: [
      { ...member('uyen', 'Uyên', 'cd1'), positionName: 'Kế toán trưởng' },
      { ...member('nga', 'Nga', 'cd2'), positionName: 'Nhân viên Kế toán' },
      { ...member('sau', 'Sâu', 'cd3'), positionName: 'Chuyên viên' },
      { ...member('moi', 'Mồ côi', 'mo-coi'), positionName: 'Chức danh mồ côi' },
      // Hai phân công: chức danh mồ côi trước, chức danh trong phòng sau, thì xếp vào phòng.
      { ...member('hai', 'Hai', 'mo-coi'), positionName: 'Chức danh mồ côi' },
      { ...member('hai', 'Hai', 'cd2'), positionName: 'Nhân viên Kế toán' },
    ],
    membershipSubjects: {},
  } as unknown as TenantOrganizationSnapshot;

  it('xếp người vào phòng chứa chức danh của họ (kể cả chức danh lồng nhau), đếm đúng, giữ tên chức danh', () => {
    const index = buildScopeIndex(real);
    expect(index?.unitById.get('phong')?.total).toBe(4);
    expect(index?.unitById.get('khoi')?.total).toBe(4);
    expect(index?.byId.get('uyen')?.positionName).toBe('Kế toán trưởng');
    expect(index?.unassigned.map((person) => person.name)).toEqual(['Mồ côi']);
  });
});

describe('scopeLabel', () => {
  const index = buildScopeIndex(organization);
  it('nhãn theo số người đã chọn', () => {
    expect(scopeLabel([], index)).toBe('Nhân viên / Phòng ban');
    expect(scopeLabel(['b'], index)).toBe('Bình');
    expect(scopeLabel(['a', 'b'], index)).toBe('2 người');
  });
});

describe('PeopleScopeFilter', () => {
  it('chọn một nhân viên gọi onChange; bấm ra ngoài thì đóng; Bỏ chọn xoá hết', () => {
    const onChange = jest.fn();
    const { rerender } = render(<PeopleScopeFilter organization={organization} selected={[]} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Nhân viên \/ Phòng ban/ }));
    expect(screen.getByRole('dialog', { name: 'Lọc theo nhân viên hoặc phòng ban' })).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Chi'));
    expect(onChange).toHaveBeenCalledWith(['c']);
    rerender(<PeopleScopeFilter organization={organization} selected={['c']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ chọn' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('không có sơ đồ tổ chức thì không hiện nút', () => {
    const { container } = render(<PeopleScopeFilter organization={undefined} selected={[]} onChange={jest.fn()} />);
    expect(container.firstChild).toBeNull();
  });
});
