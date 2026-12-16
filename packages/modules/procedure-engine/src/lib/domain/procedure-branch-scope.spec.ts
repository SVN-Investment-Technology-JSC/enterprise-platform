import type { ProcedureInstance, ProcedureRaciAssignment } from '@enterprise-platform/contracts-procedure-engine';
import {
  canSupplementProcedureInstance,
  canViewProcedureInstance,
  deriveProcedureAuthorization,
  isInProcedureBranchScope,
  isProcedureParticipant,
  type ProcedureActor,
} from './procedure-authorization.js';

/** Hồ sơ đang chạy, khởi tạo bởi `initiatedBy`, bước hiện tại giao cho `assignment` (vai R mặc định). */
function instance(
  initiatedBy: string,
  assignment: Partial<ProcedureRaciAssignment> = {},
  patch: Partial<ProcedureInstance> = {},
): ProcedureInstance {
  return {
    id: 'i1',
    code: 'PR-001',
    title: 'Đề nghị thanh toán',
    definitionId: 'd',
    definitionCode: 'TT',
    definitionName: 'Thanh toán',
    definitionVersion: 1,
    status: 'running',
    currentStepId: 's1',
    initiatedBy,
    startedAt: '2026-12-01T00:00:00.000Z',
    activity: [],
    steps: [
      {
        id: 's1',
        definitionStepId: 'ds1',
        key: 'S1',
        order: 1,
        name: 'Kế toán kiểm tra',
        status: 'active',
        currentRoleStage: 'R',
        assignments: [{ id: 'a1', role: 'R', subjectType: 'user', subjectId: 'ngoai', ...assignment }],
      },
    ],
    ...patch,
  } as ProcedureInstance;
}

/** Chị Ý: không giữ vai nào; phạm vi nhánh miền Nam gồm An (user) và đơn vị `south`, `lab`; chức danh `pos-lab` thuộc `lab`. */
const actor = (patch: Partial<ProcedureActor> = {}): ProcedureActor => ({
  tenantId: 't',
  userId: 'y',
  membershipId: 'y',
  displayName: 'Ý',
  canDesign: false,
  canPublish: false,
  canCreateInstances: true,
  isOverride: false,
  organizationUnitIds: [],
  positionIds: [],
  orgUnits: new Map([
    ['lab', { parentId: 'south', hasHead: true, category: 'unit', headPositionIds: [], memberPositionIds: [] }],
    ['pos-lab', { parentId: 'lab', hasHead: false, category: 'position', headPositionIds: [], memberPositionIds: [] }],
    ['pos-north', { parentId: 'north', hasHead: false, category: 'position', headPositionIds: [], memberPositionIds: [] }],
  ]) as ProcedureActor['orgUnits'],
  branchScope: { userIds: new Set(['y', 'an']), unitIds: new Set(['south', 'lab']) },
  ...patch,
});

describe('phạm vi xem hồ sơ quy trình theo nhánh', () => {
  it('hồ sơ do người trong nhánh khởi tạo: xem được, kể cả đã hoàn thành; không phải người tham gia', () => {
    expect(isInProcedureBranchScope(instance('an'), actor())).toBe(true);
    expect(canViewProcedureInstance(instance('an', {}, { status: 'completed' }), actor())).toBe(true);
    expect(isProcedureParticipant(instance('an'), actor())).toBe(false);
  });

  it('hồ sơ đang chạy mà bước hiện tại giao cho người, đơn vị hay chức danh trong nhánh: xem được', () => {
    expect(isInProcedureBranchScope(instance('binh', { subjectId: 'an' }), actor())).toBe(true);
    expect(isInProcedureBranchScope(instance('binh', { subjectType: 'organization_unit', subjectId: 'lab' }), actor())).toBe(true);
    expect(isInProcedureBranchScope(instance('binh', { subjectType: 'position', subjectId: 'pos-lab' }), actor())).toBe(true);
    expect(isInProcedureBranchScope(instance('binh', { subjectType: 'position', subjectId: 'pos-north' }), actor())).toBe(false);
    // Người theo dõi (I) hay vai khởi tạo (S) không tính là "đang xử lý".
    expect(isInProcedureBranchScope(instance('binh', { role: 'I', subjectId: 'an' }), actor())).toBe(false);
    // Hồ sơ đã kết thúc: chỉ còn xét người khởi tạo.
    expect(isInProcedureBranchScope(instance('binh', { subjectId: 'an' }, { status: 'completed' }), actor())).toBe(false);
  });

  it('ngoài nhánh, không có phạm vi, hồ sơ đã xoá: không xem được', () => {
    expect(canViewProcedureInstance(instance('binh'), actor())).toBe(false);
    expect(canViewProcedureInstance(instance('an'), actor({ branchScope: undefined }))).toBe(false);
    const deleted = instance('an', {}, { deletion: { deletedAt: '2026-12-02T00:00:00Z', deletedBy: 'x', reason: 'r' } as never });
    expect(canViewProcedureInstance(deleted, actor())).toBe(false);
  });

  it('chỉ xem: không thao tác, không trao đổi, không bổ sung tài liệu; vẫn đọc được dòng trao đổi', () => {
    const target = instance('an', { subjectId: 'an' });
    const authorization = deriveProcedureAuthorization(target, actor());
    expect(authorization.availableActions).toEqual([]);
    expect(authorization.canComment).toBe(false);
    expect(authorization.canDelete).toBe(false);
    expect(authorization.canReadFeed).toBe(true);
    expect(canSupplementProcedureInstance(target, actor())).toBe(false);
  });
});
