import type { CalendarPerson, CalendarRelation } from '@enterprise-platform/contracts-calendar';

/**
 * Phạm vi xem lịch tính từ dữ liệu tổ chức của core (`core_schema`). Hàm thuần: đầu vào là các dòng đã đọc từ DB.
 *
 * Mô hình tổ chức (xem `PlatformIdentityService.managerChain` và `tenantOrganizationSnapshot`):
 * - `organization_nodes` gồm ĐƠN VỊ (`category = 'unit'`) và CHỨC DANH (`'position'`, nằm dưới một đơn vị).
 * - Người được bổ nhiệm vào node bằng `organization_node_assignments` (thường là node chức danh).
 * - "Báo cáo cho" là quan hệ giữa các chức danh (`reports_to_position_id`); phân công có thể ghi đè
 *   (`reports_to_position_override_id`). Một người kiêm nhiều chức danh thì mỗi phân công đi lên theo chuỗi riêng.
 * - Trưởng đơn vị: người giữ chức danh được chọn làm "chức danh quản lý chính" của đơn vị (`head_position_id`).
 *   Đơn vị chưa chọn thì chỉ tính người được bổ nhiệm thẳng vào đơn vị đó với cờ `is_primary` (cờ này vốn là cờ
 *   "phân công chính" của từng người nên KHÔNG dùng để suy ra trưởng đơn vị qua chức danh con, nếu không mọi nhân viên
 *   đều thành trưởng đơn vị của mình).
 */

export interface OrgNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly category: 'unit' | 'position';
  readonly name: string;
  readonly sortOrder?: number;
  readonly reportsToPositionId: string | null;
  readonly headPositionId: string | null;
}

export interface OrgAssignment {
  readonly userId: string;
  readonly nodeId: string;
  readonly isPrimary: boolean;
  readonly reportsToPositionOverrideId: string | null;
}

export interface OrgUser {
  readonly userId: string;
  readonly name: string;
}

export interface OrgSnapshot {
  readonly nodes: readonly OrgNode[];
  /** Chỉ phân công còn hiệu lực (chưa xoá, đang hoạt động, trong thời hạn) của người dùng đang hoạt động. */
  readonly assignments: readonly OrgAssignment[];
}

const MAX_CHAIN = 50;

/** Chuỗi chức danh mà một phân công báo cáo lên (không gồm chính chức danh), chặn vòng lặp. */
function reportingChain(assignment: OrgAssignment, nodesById: ReadonlyMap<string, OrgNode>): string[] {
  const chain: string[] = [];
  const seen = new Set<string>([assignment.nodeId]);
  let cursor: string | null =
    assignment.reportsToPositionOverrideId ?? nodesById.get(assignment.nodeId)?.reportsToPositionId ?? null;
  while (cursor && !seen.has(cursor) && chain.length < MAX_CHAIN) {
    const node = nodesById.get(cursor);
    if (!node) break;
    seen.add(cursor);
    chain.push(cursor);
    cursor = node.reportsToPositionId;
  }
  return chain;
}

/** Những người báo cáo (trực tiếp hoặc gián tiếp) cho `managerUserId`, không gồm chính họ. */
export function subordinateUserIds(snapshot: OrgSnapshot, managerUserId: string): Set<string> {
  const nodesById = new Map(snapshot.nodes.map((node) => [node.id, node]));
  const managed = new Set(snapshot.assignments.filter((a) => a.userId === managerUserId).map((a) => a.nodeId));
  const result = new Set<string>();
  if (managed.size === 0) return result;
  for (const assignment of snapshot.assignments) {
    if (assignment.userId === managerUserId) continue;
    if (reportingChain(assignment, nodesById).some((positionId) => managed.has(positionId))) {
      result.add(assignment.userId);
    }
  }
  return result;
}

/** Các đơn vị mà người này làm trưởng. */
export function headedUnitIds(snapshot: OrgSnapshot, userId: string): string[] {
  const held = new Set(snapshot.assignments.filter((a) => a.userId === userId).map((a) => a.nodeId));
  const primaryHeld = new Set(
    snapshot.assignments.filter((a) => a.userId === userId && a.isPrimary).map((a) => a.nodeId),
  );
  return snapshot.nodes
    .filter((node) => {
      if (node.category !== 'unit') return false;
      if (node.headPositionId) return held.has(node.headPositionId);
      return primaryHeld.has(node.id);
    })
    .map((node) => node.id);
}

/** Id của `rootIds` và mọi node con cháu (đơn vị lẫn chức danh). */
export function descendantNodeIds(nodes: readonly OrgNode[], rootIds: readonly string[]): Set<string> {
  const children = new Map<string, string[]>();
  for (const node of nodes) {
    if (!node.parentId) continue;
    children.set(node.parentId, [...(children.get(node.parentId) ?? []), node.id]);
  }
  const found = new Set<string>(rootIds);
  const queue = [...rootIds];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    for (const child of children.get(id) ?? []) {
      if (found.has(child)) continue;
      found.add(child);
      queue.push(child);
    }
  }
  return found;
}

/** Mọi thành viên của các đơn vị mà `userId` làm trưởng (gồm đơn vị con), không gồm chính họ. */
export function headedUnitMemberIds(snapshot: OrgSnapshot, userId: string): Set<string> {
  const roots = headedUnitIds(snapshot, userId);
  const result = new Set<string>();
  if (roots.length === 0) return result;
  const inside = descendantNodeIds(snapshot.nodes, roots);
  for (const assignment of snapshot.assignments) {
    if (assignment.userId !== userId && inside.has(assignment.nodeId)) result.add(assignment.userId);
  }
  return result;
}

/** Quan hệ của từng người trong phạm vi quản lý của `viewerUserId` (không gồm chính họ). */
export function managedUserIds(snapshot: OrgSnapshot, viewerUserId: string): Set<string> {
  const ids = subordinateUserIds(snapshot, viewerUserId);
  for (const id of headedUnitMemberIds(snapshot, viewerUserId)) ids.add(id);
  ids.delete(viewerUserId);
  return ids;
}

export interface PersonPlacement {
  readonly positionName: string | null;
  readonly unitId: string | null;
  readonly unitName: string | null;
}

/**
 * Chức danh và đơn vị hiển thị của từng người: phân công chính (`is_primary`) trước, rồi theo thứ tự đầu vào.
 * Đơn vị là đơn vị gần nhất đi lên từ node được bổ nhiệm.
 */
export function placements(snapshot: OrgSnapshot): Map<string, PersonPlacement> {
  const nodesById = new Map(snapshot.nodes.map((node) => [node.id, node]));
  const ordered = [...snapshot.assignments].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
  const result = new Map<string, PersonPlacement>();
  for (const assignment of ordered) {
    if (result.has(assignment.userId)) continue;
    const node = nodesById.get(assignment.nodeId);
    if (!node) continue;
    let unit: OrgNode | undefined = node;
    const seen = new Set<string>();
    while (unit && unit.category !== 'unit' && unit.parentId && !seen.has(unit.id)) {
      seen.add(unit.id);
      unit = nodesById.get(unit.parentId);
    }
    const unitNode = unit && unit.category === 'unit' ? unit : undefined;
    result.set(assignment.userId, {
      positionName: node.category === 'position' ? node.name : null,
      unitId: unitNode?.id ?? null,
      unitName: unitNode?.name ?? null,
    });
  }
  return result;
}

export interface ScopeInput {
  readonly viewerUserId: string;
  readonly canViewAll: boolean;
  /** Có quyền xem lịch cấp dưới (`core.calendar.view_team`). Không có thì quản lý cũng chỉ thấy chính mình. */
  readonly canViewTeam?: boolean;
  /**
   * Người dùng thuộc nhánh sơ đồ tổ chức mà người xem được cấp phạm vi xem "Đơn từ và lịch công tác" (màn Phân quyền).
   * Không phụ thuộc `core.calendar.view_team`: phạm vi nhánh được cấp đích danh.
   */
  readonly branchUserIds?: ReadonlySet<string>;
  readonly users: readonly OrgUser[];
  readonly org: OrgSnapshot;
}

/**
 * Những người `viewerUserId` được xem lịch: chính mình; người có `core.calendar.view_all` thì mọi người dùng đang hoạt
 * động; người có `core.calendar.view_team` thì thêm cấp dưới theo chuỗi báo cáo và thành viên các đơn vị mình làm
 * trưởng (không có quyền này thì quản lý cũng chỉ thấy chính mình). Chính mình luôn đứng đầu.
 */
export function buildScopePeople(input: ScopeInput): CalendarPerson[] {
  const where = placements(input.org);
  const managed = managedUserIds(input.org, input.viewerUserId);
  const mayViewTeam = input.canViewTeam ?? true;
  const toPerson = (user: OrgUser): CalendarPerson => {
    const placement = where.get(user.userId);
    const relation: CalendarRelation =
      user.userId === input.viewerUserId ? 'SELF' : managed.has(user.userId) ? 'SUBORDINATE' : 'OTHER';
    return {
      userId: user.userId,
      name: user.name,
      positionName: placement?.positionName ?? null,
      unitId: placement?.unitId ?? null,
      unitName: placement?.unitName ?? null,
      relation,
    };
  };
  const byName = (a: CalendarPerson, b: CalendarPerson) => a.name.localeCompare(b.name, 'vi');
  const visible = input.users.filter(
    (user) =>
      user.userId === input.viewerUserId ||
      input.canViewAll ||
      (mayViewTeam && managed.has(user.userId)) ||
      Boolean(input.branchUserIds?.has(user.userId)),
  );
  const people = visible.map(toPerson);
  const self = people.find((person) => person.relation === 'SELF');
  const rest = people.filter((person) => person.relation !== 'SELF').sort(byName);
  if (self) return [self, ...rest];
  return rest;
}
