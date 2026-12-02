import type { ChatOrgUnit, ChatPersonPlacement } from '@enterprise-platform/contracts-chat';

/**
 * Vị trí của từng người trong sơ đồ tổ chức (hàm thuần). Cùng quy tắc với bộ chọn người của Lịch biểu: lấy phân công
 * chính (`isPrimary`) trước, rồi theo thứ tự đầu vào; đơn vị là đơn vị gần nhất đi lên từ node được bổ nhiệm; chức danh là
 * tên node nếu node đó là vị trí.
 */
export interface OrgNodeRow {
  readonly id: string;
  readonly parentId: string | null;
  readonly category: 'unit' | 'position';
  readonly name: string;
}

export interface OrgAssignmentRow {
  readonly userId: string;
  readonly nodeId: string;
  readonly isPrimary: boolean;
}

export function placePeople(
  userIds: readonly string[],
  nodes: readonly OrgNodeRow[],
  assignments: readonly OrgAssignmentRow[],
): ChatPersonPlacement[] {
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const ordered = [...assignments].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
  const where = new Map<string, { unitId: string | null; positionName: string | null }>();
  for (const assignment of ordered) {
    if (where.has(assignment.userId)) continue;
    const node = nodesById.get(assignment.nodeId);
    if (!node) continue;
    let unit: OrgNodeRow | undefined = node;
    const seen = new Set<string>();
    while (unit && unit.category !== 'unit' && unit.parentId && !seen.has(unit.id)) {
      seen.add(unit.id);
      unit = nodesById.get(unit.parentId);
    }
    where.set(assignment.userId, {
      unitId: unit && unit.category === 'unit' ? unit.id : null,
      positionName: node.category === 'position' ? node.name : null,
    });
  }
  return userIds.map((userId) => ({ userId, unitId: where.get(userId)?.unitId ?? null, positionName: where.get(userId)?.positionName ?? null }));
}

export type { ChatOrgUnit };
