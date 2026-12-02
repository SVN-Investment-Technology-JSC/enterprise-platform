import { resolveDynamicAssignments } from './procedure-runtime-flow.js';

/** Bước "Quản lý trực tiếp của người khởi tạo" khi người khởi tạo đang có quản lý trực tiếp tạm thời (lệnh điều động). */
describe('initiator_manager với quản lý trực tiếp tạm thời', () => {
  const step = () =>
    ({
      id: 'step-2',
      name: 'Quản lý kiểm tra',
      assignments: [
        {
          id: 'a-1',
          role: 'A',
          subjectId: '',
          subjectType: 'initiator_manager',
          subjectLabel: 'Quản lý trực tiếp của người khởi tạo',
        },
      ],
    }) as never;
  const instance = { initiatedBy: 'staff', initiatorPositionId: 'pos-staff' } as never;

  it('mắt xích QLTT: giao đúng người QLTT (chủ thể user), không giao cả chức danh của họ', () => {
    const target = step() as unknown as { assignments: { subjectType: string; subjectId: string }[] };
    resolveDynamicAssignments(
      instance,
      target as never,
      {
        chain: [
          { positionId: 'pos-pm', positionName: 'Chủ nhiệm (quản lý trực tiếp tạm thời)', holderUserIds: ['pm'], actingUserId: 'pm' },
          { positionId: 'pos-lead', positionName: 'Trưởng phòng', holderUserIds: ['lead'] },
        ],
      },
      '2026-12-10T00:00:00.000Z',
    );
    expect(target.assignments).toEqual([expect.objectContaining({ subjectType: 'user', subjectId: 'pm' })]);
  });

  it('không có QLTT: giữ như cũ, giao chức danh quản lý theo "Báo cáo cho"', () => {
    const target = step() as unknown as { assignments: { subjectType: string; subjectId: string }[] };
    resolveDynamicAssignments(
      instance,
      target as never,
      { chain: [{ positionId: 'pos-lead', positionName: 'Trưởng phòng', holderUserIds: ['lead'] }] },
      '2026-12-10T00:00:00.000Z',
    );
    expect(target.assignments).toEqual([expect.objectContaining({ subjectType: 'position', subjectId: 'pos-lead' })]);
  });
});
