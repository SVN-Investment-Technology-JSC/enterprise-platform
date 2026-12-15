import {
  AUTO_PROJECT_EXCLUDED_MAX,
  AUTO_PROJECT_MEMBERS_MAX,
  AUTO_PROJECT_PREVIEW_LIST_MAX,
  AUTO_PROJECT_UNITS_MAX,
  AUTO_PROJECT_USERS_MAX,
  type AutoProjectPreviewMember,
  type AutoProjectPreviewUnit,
  type AutoProjectPreviewUser,
  type AutoProjectUnit,
  type AutoProjectUnitsPreview,
  type AutoProjectUser,
  type DirectoryPerson,
  type DirectoryResponse,
} from '@enterprise-platform/contracts-workspace';
import { WorkspaceValidationError } from '../domain/workspace.error.js';
import type { WorkspaceStore } from './workspace-store.port.js';

/**
 * Khoá trong `workspace_settings` của cấu hình tự thêm vào dự án mới: `{ units: AutoProjectUnit[], users?: AutoProjectUser[] }`.
 * `users` (nhân viên cụ thể) và `units[].excludedUserIds` (người loại khỏi từng phòng ban) là trường thêm sau: cấu hình cũ
 * không có thì đọc như rỗng. Giá trị là JSON nên không cần migration.
 */
export const AUTO_PROJECT_UNITS_KEY = 'auto_project_units';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Danh sách id loại trừ đã lưu: bỏ phần tử không phải chuỗi, trống hoặc trùng. */
function loadExcluded(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<string>();
  for (const item of raw) if (typeof item === 'string' && item.trim()) out.add(item.trim());
  return [...out].slice(0, AUTO_PROJECT_EXCLUDED_MAX);
}

function parseUnits(value: { units?: unknown } | undefined): AutoProjectUnit[] {
  if (!Array.isArray(value?.units)) return [];
  const seen = new Set<string>();
  const units: AutoProjectUnit[] = [];
  for (const raw of value.units as unknown[]) {
    const row = raw as (Partial<AutoProjectUnit> & { excludedUserIds?: unknown }) | null;
    const unitId = typeof row?.unitId === 'string' ? row.unitId : '';
    const projectRoleId = typeof row?.projectRoleId === 'string' ? row.projectRoleId : '';
    if (!UUID.test(unitId) || !projectRoleId || seen.has(unitId)) continue;
    seen.add(unitId);
    const excludedUserIds = loadExcluded(row?.excludedUserIds);
    units.push({
      unitId,
      projectRoleId,
      includeChildren: row?.includeChildren === true,
      ...(excludedUserIds.length > 0 ? { excludedUserIds } : {}),
    });
  }
  return units.slice(0, AUTO_PROJECT_UNITS_MAX);
}

function parseUsers(value: { users?: unknown } | undefined): AutoProjectUser[] {
  if (!Array.isArray(value?.users)) return [];
  const seen = new Set<string>();
  const users: AutoProjectUser[] = [];
  for (const raw of value.users as unknown[]) {
    const row = raw as Partial<AutoProjectUser> | null;
    const userId = typeof row?.userId === 'string' ? row.userId.trim() : '';
    const projectRoleId = typeof row?.projectRoleId === 'string' ? row.projectRoleId : '';
    if (!userId || !projectRoleId || seen.has(userId)) continue;
    seen.add(userId);
    users.push({ userId, projectRoleId });
  }
  return users.slice(0, AUTO_PROJECT_USERS_MAX);
}

/** Đọc cấu hình; chưa cấu hình hay giá trị hỏng thì rỗng (hành vi như cũ), dòng hỏng bị bỏ. */
export async function loadAutoProjectConfig(
  store: Pick<WorkspaceStore, 'settings'>,
  tenantId: string,
): Promise<{ units: AutoProjectUnit[]; users: AutoProjectUser[] }> {
  const value = (await store.settings.get(tenantId, AUTO_PROJECT_UNITS_KEY)) as
    | { units?: unknown; users?: unknown }
    | undefined;
  return { units: parseUnits(value), users: parseUsers(value) };
}

export async function loadAutoProjectUnits(
  store: Pick<WorkspaceStore, 'settings'>,
  tenantId: string,
): Promise<AutoProjectUnit[]> {
  return (await loadAutoProjectConfig(store, tenantId)).units;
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
    const excludedUserIds = cleanExcluded(row?.excludedUserIds);
    return {
      unitId,
      projectRoleId,
      includeChildren: row?.includeChildren === true,
      ...(excludedUserIds.length > 0 ? { excludedUserIds } : {}),
    };
  });
}

function cleanExcluded(input: unknown): string[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.some((item) => typeof item !== 'string')) {
    throw new WorkspaceValidationError('Danh sách người không tự thêm của phòng ban không hợp lệ.');
  }
  const ids = [...new Set((input as string[]).map((item) => item.trim()).filter(Boolean))];
  if (ids.length > AUTO_PROJECT_EXCLUDED_MAX) {
    throw new WorkspaceValidationError(`Mỗi phòng ban chỉ loại trừ tối đa ${AUTO_PROJECT_EXCLUDED_MAX} người.`);
  }
  return ids;
}

/**
 * Kiểm cấu trúc danh sách nhân viên cụ thể (chưa kiểm người có tồn tại, đang làm việc và vai có tồn tại không: việc đó
 * cần danh bạ và bảng vai nên do dịch vụ làm). Mỗi người một dòng.
 */
export function cleanAutoProjectUsers(input: unknown): AutoProjectUser[] {
  if (!Array.isArray(input)) throw new WorkspaceValidationError('Danh sách nhân viên tự thêm không hợp lệ.');
  if (input.length > AUTO_PROJECT_USERS_MAX) {
    throw new WorkspaceValidationError(`Chỉ chọn tối đa ${AUTO_PROJECT_USERS_MAX} nhân viên cụ thể tự thêm vào dự án.`);
  }
  const seen = new Set<string>();
  return input.map((raw: unknown) => {
    const row = raw as Partial<AutoProjectUser> | null;
    const userId = typeof row?.userId === 'string' ? row.userId.trim() : '';
    if (!userId) throw new WorkspaceValidationError('Có nhân viên tự thêm không hợp lệ.');
    if (seen.has(userId)) throw new WorkspaceValidationError('Mỗi nhân viên chỉ được chọn một lần.');
    seen.add(userId);
    const projectRoleId = typeof row?.projectRoleId === 'string' ? row.projectRoleId.trim() : '';
    if (!projectRoleId) throw new WorkspaceValidationError('Chọn vai trò trong dự án cho từng nhân viên.');
    if (projectRoleId === 'owner') {
      throw new WorkspaceValidationError('Không thể tự thêm nhân viên với vai trò chủ nhiệm: mỗi dự án chỉ có một chủ nhiệm.');
    }
    return { userId, projectRoleId };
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
  /** Vai áp dụng: vai cá nhân nếu có, không thì vai mạnh nhất trong các phòng ban người này thuộc. */
  readonly role: string;
  /** Chỉ số (trong `units`) của phòng ban cho vai đó; -1 khi vai lấy từ danh sách nhân viên cụ thể. */
  readonly roleUnit: number;
  /** Thứ tự: -1 cho nhân viên cụ thể (đứng đầu, không bị cắt trước phòng ban); còn lại là chỉ số phòng ban đầu tiên người này thuộc. */
  readonly order: number;
}

export interface AutoSelection {
  /** Với mỗi phòng ban (đúng thứ tự `units`): những người sẽ được thêm từ phòng ban đó (đã trừ người loại), theo tên. */
  readonly perUnit: readonly (readonly DirectoryPerson[])[];
  /** Với mỗi phòng ban: những người thuộc phòng ban nhưng đã bị loại khỏi dòng này, theo tên. */
  readonly perUnitExcluded: readonly (readonly DirectoryPerson[])[];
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
 * - `excludedUserIds` của dòng: người đó không được thêm TỪ DÒNG NÀY (vẫn được thêm nếu thuộc dòng khác không loại họ).
 * - `users` (nhân viên cụ thể): luôn được thêm nếu còn trong danh bạ, với vai cá nhân THẮNG vai phòng ban (không so điểm);
 *   người đã nằm trong phòng ban chỉ bị đổi vai, không thêm hai lần.
 *
 * Người đã nghỉ không có trong `people` (nằm ở `formerPeople`) nên không bao giờ được chọn. `rank` chấm điểm vai để khi
 * một người thuộc nhiều phòng ban thì giữ vai mạnh hơn (hoà thì phòng ban đứng trước).
 */
export function selectAutoMembers(
  snapshot: Pick<DirectoryResponse, 'people' | 'orgNodes'>,
  units: readonly AutoProjectUnit[],
  options: {
    readonly skipUserIds?: ReadonlySet<string>;
    readonly rank?: (role: string) => number;
    readonly users?: readonly AutoProjectUser[];
  } = {},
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
  const perUnitExcluded: DirectoryPerson[][] = [];
  units.forEach((unit, order) => {
    const members: DirectoryPerson[] = [];
    const dropped: DirectoryPerson[] = [];
    perUnit.push(members);
    perUnitExcluded.push(dropped);
    const excluded = new Set(unit.excludedUserIds ?? []);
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
      if (excluded.has(person.userId)) {
        dropped.push(person);
        continue;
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
    dropped.sort(byName);
  });
  if (options.users && options.users.length > 0) {
    const people = new Map(snapshot.people.map((person) => [person.userId, person]));
    for (const user of options.users) {
      const person = people.get(user.userId);
      if (!person || options.skipUserIds?.has(user.userId)) continue;
      picked.set(user.userId, { person, role: user.projectRoleId, roleUnit: -1, order: -1 });
    }
  }
  return { perUnit, perUnitExcluded, picked };
}

/** Danh sách cuối cùng theo thứ tự ổn định: nhân viên cụ thể trước, rồi theo phòng ban cấu hình, rồi theo tên. */
function orderedPicks(selection: AutoSelection): [string, AutoPick][] {
  return [...selection.picked.entries()].sort(
    (a, b) => a[1].order - b[1].order || byName(a[1].person, b[1].person),
  );
}

export function planAutoMembers(
  snapshot: Pick<DirectoryResponse, 'people' | 'orgNodes'>,
  units: readonly AutoProjectUnit[],
  options: {
    readonly skipUserIds?: ReadonlySet<string>;
    readonly rank?: (role: string) => number;
    readonly max?: number;
    readonly users?: readonly AutoProjectUser[];
  } = {},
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
 * vẫn hiện nhưng không có ai. `unusableUsers` tương tự cho nhân viên cụ thể (theo userId, giá trị là lý do).
 */
export function previewAutoMembers(
  snapshot: Pick<DirectoryResponse, 'people' | 'orgNodes' | 'formerPeople'>,
  units: readonly AutoProjectUnit[],
  options: {
    readonly rank?: (role: string) => number;
    readonly max?: number;
    readonly listMax?: number;
    readonly unusable?: ReadonlyMap<string, string>;
    readonly users?: readonly AutoProjectUser[];
    readonly unusableUsers?: ReadonlyMap<string, string>;
  } = {},
): AutoProjectUnitsPreview {
  const max = options.max ?? AUTO_PROJECT_MEMBERS_MAX;
  const listMax = options.listMax ?? AUTO_PROJECT_PREVIEW_LIST_MAX;
  const unusable = options.unusable ?? new Map<string, string>();
  const unusableUsers = options.unusableUsers ?? new Map<string, string>();
  const nodes = new Map((snapshot.orgNodes ?? []).map((node) => [node.id, node]));
  const unitName = (unitId: string) => nodes.get(unitId)?.name ?? 'Đơn vị không còn trên cây tổ chức';
  const usable = units.filter((unit) => !unusable.has(unit.unitId));
  const users = options.users ?? [];
  const usableUsers = users.filter((user) => !unusableUsers.has(user.userId));
  const selection = selectAutoMembers(snapshot, usable, { rank: options.rank, users: usableUsers });
  const unitSets = selection.perUnit.map((list) => new Set(list.map((person) => person.userId)));
  const ordered = orderedPicks(selection);
  const cutIds = new Set(ordered.slice(max).map(([userId]) => userId));
  const warnings: string[] = [];
  const unitsOut: AutoProjectPreviewUnit[] = [];

  const alsoInOf = (userId: string, exceptIndex: number) =>
    unitSets
      .map((ids, index) => ({ ids, index }))
      .filter(({ ids, index }) => index !== exceptIndex && ids.has(userId))
      .map(({ index }) => ({ unitId: usable[index].unitId, name: unitName(usable[index].unitId) }));

  units.forEach((unit) => {
    const name = unitName(unit.unitId);
    const reason = unusable.get(unit.unitId);
    const at = usable.indexOf(unit);
    const people = at >= 0 ? selection.perUnit[at] : [];
    const dropped = at >= 0 ? selection.perUnitExcluded[at] : [];
    if (reason) warnings.push(`Phòng ban "${name}" bị bỏ qua: ${reason}`);
    else if (!nodes.has(unit.unitId) && (snapshot.orgNodes?.length ?? 0) > 0) {
      warnings.push(`Phòng ban "${name}" không còn trên cây tổ chức.`);
    } else if (people.length === 0 && dropped.length === 0) warnings.push(`Phòng ban "${name}" không có ai sẽ được thêm.`);
    const toMember = (person: DirectoryPerson, excluded: boolean): AutoProjectPreviewMember => {
      const pick = selection.picked.get(person.userId);
      const role = excluded ? unit.projectRoleId : (pick as AutoPick).role;
      return {
        userId: person.userId,
        name: person.displayName,
        positionTitle: person.positionName,
        orgUnitName: person.unitNames.length > 0 ? person.unitNames.join(', ') : undefined,
        alsoIn: alsoInOf(person.userId, at),
        effectiveRoleId: pick?.role ?? role,
        ...(excluded || !pick
          ? {}
          : pick.roleUnit < 0
            ? { effectiveFromPersonal: true }
            : { effectiveFromUnitId: usable[pick.roleUnit].unitId }),
        cut: !excluded && cutIds.has(person.userId),
        ...(excluded ? { excluded: true } : {}),
      };
    };
    const merged = [
      ...people.map((person) => ({ person, excluded: false })),
      ...dropped.map((person) => ({ person, excluded: true })),
    ]
      .sort((a, b) => byName(a.person, b.person))
      .slice(0, listMax);
    const members = merged.map(({ person, excluded }) => toMember(person, excluded));
    unitsOut.push({
      unitId: unit.unitId,
      name,
      projectRoleId: unit.projectRoleId,
      includeChildren: unit.includeChildren,
      usable: !reason,
      count: people.length,
      ...(dropped.length > 0 ? { excludedCount: dropped.length } : {}),
      members,
      listTruncated: people.length + dropped.length > members.length,
    });
  });

  const people = new Map(snapshot.people.map((person) => [person.userId, person]));
  const formerName = new Map((snapshot.formerPeople ?? []).map((person) => [person.userId, person.displayName]));
  const usersOut: AutoProjectPreviewUser[] = users.map((user) => {
    const person = people.get(user.userId);
    const why = unusableUsers.get(user.userId) ?? (person ? undefined : 'đã nghỉ việc hoặc chưa có tài khoản');
    if (why) {
      warnings.push(`Nhân viên "${person?.displayName ?? formerName.get(user.userId) ?? user.userId}" bị bỏ qua: ${why}.`);
    }
    return {
      userId: user.userId,
      name: person?.displayName ?? formerName.get(user.userId) ?? user.userId,
      positionTitle: person?.positionName,
      orgUnitName: person && person.unitNames.length > 0 ? person.unitNames.join(', ') : undefined,
      projectRoleId: user.projectRoleId,
      usable: !why,
      ...(why ? { reason: why } : {}),
      cut: cutIds.has(user.userId),
      alsoIn: alsoInOf(user.userId, -1),
    };
  });

  if (cutIds.size > 0) {
    warnings.push(
      `Có ${ordered.length} người nhưng mỗi dự án chỉ tự thêm tối đa ${max}: ${cutIds.size} người cuối bị cắt.`,
    );
  }
  return {
    units: unitsOut,
    ...(users.length > 0 ? { users: usersOut } : {}),
    uniqueTotal: ordered.length,
    addedTotal: Math.min(ordered.length, max),
    truncated: cutIds.size > 0,
    truncatedCount: cutIds.size,
    cutMembers: ordered.slice(max, max + 20).map(([userId, pick]) => ({ userId, name: pick.person.displayName })),
    warnings,
  };
}
