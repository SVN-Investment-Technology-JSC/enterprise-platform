import {
  AUTO_PROJECT_MEMBERS_MAX,
  AUTO_PROJECT_PREVIEW_LIST_MAX,
  AUTO_PROJECT_UNITS_MAX,
  type AutoProjectPreviewMember,
  type AutoProjectPreviewUnit,
  type AutoProjectUnit,
  type AutoProjectUnitsPreview,
  type DirectoryPerson,
  type DirectoryResponse,
} from '@enterprise-platform/contracts-workspace';
import { WorkspaceValidationError } from '../domain/workspace.error.js';
import type { WorkspaceStore } from './workspace-store.port.js';

/** Khoá trong `workspace_settings` của danh sách phòng ban tự thêm vào dự án mới: `{ units: AutoProjectUnit[] }`. */
export const AUTO_PROJECT_UNITS_KEY = 'auto_project_units';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Đọc cấu hình; chưa cấu hình hay giá trị hỏng thì rỗng (hành vi như cũ), dòng hỏng bị bỏ. */
export async function loadAutoProjectUnits(
  store: Pick<WorkspaceStore, 'settings'>,
  tenantId: string,
): Promise<AutoProjectUnit[]> {
  const value = (await store.settings.get(tenantId, AUTO_PROJECT_UNITS_KEY)) as { units?: unknown } | undefined;
  if (!Array.isArray(value?.units)) return [];
  const seen = new Set<string>();
  const units: AutoProjectUnit[] = [];
  for (const raw of value.units as unknown[]) {
    const row = raw as Partial<AutoProjectUnit> | null;
    const unitId = typeof row?.unitId === 'string' ? row.unitId : '';
    const projectRoleId = typeof row?.projectRoleId === 'string' ? row.projectRoleId : '';
    if (!UUID.test(unitId) || !projectRoleId || seen.has(unitId)) continue;
    seen.add(unitId);
    units.push({ unitId, projectRoleId, includeChildren: row?.includeChildren === true });
  }
  return units.slice(0, AUTO_PROJECT_UNITS_MAX);
}

/**
 * Kiểm cấu trúc danh sách người dùng gửi lên (chưa kiểm phòng ban và vai có tồn tại không: việc đó cần danh bạ và bảng
 * vai nên do dịch vụ làm). Mỗi phòng ban một dòng.
 */
export function cleanAutoProjectUnits(input: unknown): AutoProjectUnit[] {
  if (!Array.isArray(input)) throw new WorkspaceValidationError('Danh sách phòng ban tự thêm không hợp lệ.');
  if (input.length > AUTO_PROJECT_UNITS_MAX) {
    throw new WorkspaceValidationError(`Chỉ chọn tối đa ${AUTO_PROJECT_UNITS_MAX} phòng ban tự thêm vào dự án.`);
  }
  const seen = new Set<string>();
  return input.map((raw: unknown) => {
    const row = raw as Partial<AutoProjectUnit> | null;
    const unitId = typeof row?.unitId === 'string' ? row.unitId.trim() : '';
    if (!UUID.test(unitId)) throw new WorkspaceValidationError('Có phòng ban tự thêm không hợp lệ.');
    if (seen.has(unitId)) throw new WorkspaceValidationError('Mỗi phòng ban chỉ được chọn một lần.');
    seen.add(unitId);
    const projectRoleId = typeof row?.projectRoleId === 'string' ? row.projectRoleId.trim() : '';
    if (!projectRoleId) throw new WorkspaceValidationError('Chọn vai trò trong dự án cho từng phòng ban.');
    if (projectRoleId === 'owner') {
      throw new WorkspaceValidationError('Không thể tự thêm phòng ban với vai trò chủ nhiệm: mỗi dự án chỉ có một chủ nhiệm.');
    }
    if (row?.includeChildren !== undefined && typeof row.includeChildren !== 'boolean') {
      throw new WorkspaceValidationError('Chọn Bật hoặc Tắt cho "Gồm cả đơn vị con".');
    }
    return { unitId, projectRoleId, includeChildren: row?.includeChildren === true };
  });
}

export interface AutoMemberCandidate {
  readonly userId: string;
  readonly role: string;
}

export interface AutoMemberPlan {
  /** Đã áp trần, thứ tự ổn định: theo thứ tự phòng ban cấu hình rồi theo tên. */
  readonly members: readonly AutoMemberCandidate[];
  /** Số người vượt trần bị cắt. */
  readonly truncated: number;
}

interface AutoPick {
  readonly person: DirectoryPerson;
  /** Vai áp dụng (vai mạnh nhất trong các phòng ban người này thuộc). */
  readonly role: string;
  /** Chỉ số (trong `units`) của phòng ban cho vai đó. */
  readonly roleUnit: number;
  /** Chỉ số phòng ban đầu tiên người này thuộc: quyết định thứ tự. */
  readonly order: number;
}

export interface AutoSelection {
  /** Với mỗi phòng ban (đúng thứ tự `units`): những người thuộc phòng ban đó, theo tên. */
  readonly perUnit: readonly (readonly DirectoryPerson[])[];
  /** Mỗi người một lần, kèm vai áp dụng. */
  readonly picked: ReadonlyMap<string, AutoPick>;
}

const byName = (a: DirectoryPerson, b: DirectoryPerson) =>
  a.displayName.localeCompare(b.displayName, 'vi') || a.userId.localeCompare(b.userId);

/**
 * Phần "chọn người" DUY NHẤT: cả thực thi (`planAutoMembers`) lẫn xem trước (`previewAutoMembers`) đều gọi hàm này nên
 * không bao giờ lệch nhau.
 *
 * Ai thuộc phòng ban nào, từ danh bạ: `orgNodeIds` của một người gồm các node được bổ nhiệm (thường là chức danh) và MỌI
 * node cha của chúng, nên người ở đơn vị con có sẵn id đơn vị cha trong danh sách.
 *
 * - `includeChildren`: ai có id phòng ban trong `orgNodeIds`.
 * - không `includeChildren`: người thuộc trực tiếp phòng ban, tức có id phòng ban nhưng không có đơn vị CON nào của nó trong
 *   `orgNodeIds`. Người được bổ nhiệm vào cả phòng ban lẫn đơn vị con của nó (hai node khác nhau) coi là thuộc đơn vị con.
 *
 * Người đã nghỉ không có trong `people` (nằm ở `formerPeople`) nên không bao giờ được chọn. `rank` chấm điểm vai để khi
 * một người thuộc nhiều phòng ban thì giữ vai mạnh hơn (hoà thì phòng ban đứng trước).
 */
export function selectAutoMembers(
  snapshot: Pick<DirectoryResponse, 'people' | 'orgNodes'>,
  units: readonly AutoProjectUnit[],
  options: { readonly skipUserIds?: ReadonlySet<string>; readonly rank?: (role: string) => number } = {},
): AutoSelection {
  const nodes = new Map((snapshot.orgNodes ?? []).map((node) => [node.id, node]));
  const descendantCache = new Map<string, boolean>();
  const isDescendantOf = (nodeId: string, ancestorId: string): boolean => {
    const key = `${nodeId}>${ancestorId}`;
    const cached = descendantCache.get(key);
    if (cached !== undefined) return cached;
    const seen = new Set<string>();
    let current = nodes.get(nodeId)?.parentId;
    let found = false;
    while (current && !seen.has(current)) {
      if (current === ancestorId) {
        found = true;
        break;
      }
      seen.add(current);
      current = nodes.get(current)?.parentId;
    }
    descendantCache.set(key, found);
    return found;
  };
  const rank = options.rank ?? (() => 0);
  const picked = new Map<string, AutoPick>();
  const perUnit: DirectoryPerson[][] = [];
  units.forEach((unit, order) => {
    const members: DirectoryPerson[] = [];
    perUnit.push(members);
    for (const person of snapshot.people) {
      if (options.skipUserIds?.has(person.userId)) continue;
      const chain = person.orgNodeIds ?? [];
      if (!chain.includes(unit.unitId)) continue;
      if (!unit.includeChildren) {
        const inChildUnit = chain.some(
          (id) => id !== unit.unitId && nodes.get(id)?.kind === 'unit' && isDescendantOf(id, unit.unitId),
        );
        if (inChildUnit) continue;
      }
      members.push(person);
      const existing = picked.get(person.userId);
      if (!existing) {
        picked.set(person.userId, { person, role: unit.projectRoleId, roleUnit: order, order });
      } else if (rank(unit.projectRoleId) > rank(existing.role)) {
        picked.set(person.userId, { ...existing, role: unit.projectRoleId, roleUnit: order });
      }
    }
    members.sort(byName);
  });
  return { perUnit, picked };
}

/** Danh sách cuối cùng theo thứ tự ổn định: theo phòng ban cấu hình rồi theo tên. */
function orderedPicks(selection: AutoSelection): [string, AutoPick][] {
  return [...selection.picked.entries()].sort(
    (a, b) => a[1].order - b[1].order || byName(a[1].person, b[1].person),
  );
}

export function planAutoMembers(
  snapshot: Pick<DirectoryResponse, 'people' | 'orgNodes'>,
  units: readonly AutoProjectUnit[],
  options: { readonly skipUserIds?: ReadonlySet<string>; readonly rank?: (role: string) => number; readonly max?: number } = {},
): AutoMemberPlan {
  const all = orderedPicks(selectAutoMembers(snapshot, units, options)).map(([userId, pick]) => ({
    userId,
    role: pick.role,
  }));
  const max = options.max ?? AUTO_PROJECT_MEMBERS_MAX;
  return { members: all.slice(0, max), truncated: Math.max(0, all.length - max) };
}

/**
 * Xem trước CHỈ ĐỌC cho cấu hình đang soạn: cùng `selectAutoMembers` và cùng trần với `planAutoMembers`, nên danh sách
 * (người, vai áp dụng, người bị cắt) trùng đúng với lúc tạo dự án. `unusable` là phòng ban bị thực thi bỏ qua (vai đã xoá):
 * vẫn hiện nhưng không có ai.
 */
export function previewAutoMembers(
  snapshot: Pick<DirectoryResponse, 'people' | 'orgNodes'>,
  units: readonly AutoProjectUnit[],
  options: {
    readonly rank?: (role: string) => number;
    readonly max?: number;
    readonly listMax?: number;
    readonly unusable?: ReadonlyMap<string, string>;
  } = {},
): AutoProjectUnitsPreview {
  const max = options.max ?? AUTO_PROJECT_MEMBERS_MAX;
  const listMax = options.listMax ?? AUTO_PROJECT_PREVIEW_LIST_MAX;
  const unusable = options.unusable ?? new Map<string, string>();
  const nodes = new Map((snapshot.orgNodes ?? []).map((node) => [node.id, node]));
  const unitName = (unitId: string) => nodes.get(unitId)?.name ?? 'Đơn vị không còn trên cây tổ chức';
  const usable = units.filter((unit) => !unusable.has(unit.unitId));
  const selection = selectAutoMembers(snapshot, usable, { rank: options.rank });
  const unitSets = selection.perUnit.map((list) => new Set(list.map((person) => person.userId)));
  const ordered = orderedPicks(selection);
  const cutIds = new Set(ordered.slice(max).map(([userId]) => userId));
  const warnings: string[] = [];
  const unitsOut: AutoProjectPreviewUnit[] = [];

  units.forEach((unit) => {
    const name = unitName(unit.unitId);
    const reason = unusable.get(unit.unitId);
    const at = usable.indexOf(unit);
    const people = at >= 0 ? selection.perUnit[at] : [];
    if (reason) warnings.push(`Phòng ban "${name}" bị bỏ qua: ${reason}`);
    else if (!nodes.has(unit.unitId) && (snapshot.orgNodes?.length ?? 0) > 0) {
      warnings.push(`Phòng ban "${name}" không còn trên cây tổ chức.`);
    } else if (people.length === 0) warnings.push(`Phòng ban "${name}" không có ai sẽ được thêm.`);
    const members: AutoProjectPreviewMember[] = people.slice(0, listMax).map((person) => {
      const pick = selection.picked.get(person.userId) as AutoPick;
      const alsoIn = unitSets
        .map((ids, index) => ({ ids, index }))
        .filter(({ ids, index }) => index !== at && ids.has(person.userId))
        .map(({ index }) => ({ unitId: usable[index].unitId, name: unitName(usable[index].unitId) }));
      return {
        userId: person.userId,
        name: person.displayName,
        positionTitle: person.positionName,
        orgUnitName: person.unitNames.length > 0 ? person.unitNames.join(', ') : undefined,
        alsoIn,
        effectiveRoleId: pick.role,
        effectiveFromUnitId: usable[pick.roleUnit].unitId,
        cut: cutIds.has(person.userId),
      };
    });
    unitsOut.push({
      unitId: unit.unitId,
      name,
      projectRoleId: unit.projectRoleId,
      includeChildren: unit.includeChildren,
      usable: !reason,
      count: people.length,
      members,
      listTruncated: people.length > members.length,
    });
  });

  if (cutIds.size > 0) {
    warnings.push(
      `Có ${ordered.length} người nhưng mỗi dự án chỉ tự thêm tối đa ${max}: ${cutIds.size} người cuối bị cắt.`,
    );
  }
  return {
    units: unitsOut,
    uniqueTotal: ordered.length,
    addedTotal: Math.min(ordered.length, max),
    truncated: cutIds.size > 0,
    truncatedCount: cutIds.size,
    cutMembers: ordered.slice(max, max + 20).map(([userId, pick]) => ({ userId, name: pick.person.displayName })),
    warnings,
  };
}
