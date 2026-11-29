import type { TenantOrganizationSnapshot } from '@enterprise-platform/contracts-organization';
import type { ProcedureInstanceStep } from '@enterprise-platform/contracts-procedure-engine';

/** Một người có thể nhận đầu việc, gộp mọi chỗ họ đứng trong sơ đồ tổ chức. */
export interface SubtaskAssigneeOption {
  readonly userId: string;
  readonly displayName: string;
  /** "Phòng A · Chức danh X; Phòng B" — để phân biệt hai người trùng tên. Rỗng khi người này chưa gắn đơn vị nào. */
  readonly affiliation: string;
  /** Cùng đơn vị mà vai E đại diện, hoặc đơn vị mà người đang xem phụ trách: xếp lên đầu danh sách. */
  readonly preferred: boolean;
}

/**
 * Người có thể nhận đầu việc: MỌI nhân viên trong tổ chức (đầu việc có thể giao ra ngoài phòng ban), mỗi người đúng một
 * dòng dù thuộc nhiều đơn vị.
 *
 * Người cùng đơn vị mà vai E đại diện, cùng các đơn vị chính người đang xem phụ trách, được xếp lên đầu (`preferred`) vì
 * đó là những người hay được giao nhất; còn lại xếp theo tên (có dấu, tiếng Việt). Server không ràng buộc người nhận
 * theo đơn vị, nên đây chỉ là thứ tự gợi ý.
 */
export function subtaskAssigneeOptions(
  organization: TenantOrganizationSnapshot | undefined,
  eAssignment: Pick<NonNullable<ProcedureInstanceStep['assignments']>[number], 'subjectType' | 'subjectId'> | undefined,
  actorId: string | undefined,
): SubtaskAssigneeOption[] {
  const members = organization?.members ?? [];
  if (members.length === 0) return [];

  const unitNameById = new Map((organization?.units ?? []).map((unit) => [unit.id, unit.name]));
  const preferredUnits = new Set<string>();
  if (eAssignment?.subjectType === 'organization_unit') preferredUnits.add(eAssignment.subjectId);
  for (const member of members) {
    if (member.isHead && member.userId === actorId && member.unitId) preferredUnits.add(member.unitId);
  }

  const byUser = new Map<string, { displayName: string; places: Set<string>; preferred: boolean }>();
  for (const member of members) {
    if (!member.userId) continue;
    const entry = byUser.get(member.userId) ?? {
      displayName: member.displayName,
      places: new Set<string>(),
      preferred: false,
    };
    const unitName = member.unitId ? (unitNameById.get(member.unitId) ?? '') : '';
    const place = [unitName, member.positionName?.trim()].filter(Boolean).join(' · ');
    if (place) entry.places.add(place);
    if (member.unitId && preferredUnits.has(member.unitId)) entry.preferred = true;
    byUser.set(member.userId, entry);
  }

  return [...byUser]
    .map(([userId, entry]) => ({
      userId,
      displayName: entry.displayName,
      affiliation: [...entry.places].join('; '),
      preferred: entry.preferred,
    }))
    .sort(
      (left, right) =>
        Number(right.preferred) - Number(left.preferred) ||
        left.displayName.localeCompare(right.displayName, 'vi') ||
        left.affiliation.localeCompare(right.affiliation, 'vi'),
    );
}
