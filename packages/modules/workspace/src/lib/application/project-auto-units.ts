import {
  AUTO_PROJECT_MEMBERS_MAX,
  AUTO_PROJECT_UNITS_MAX,
  type AutoProjectUnit,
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

/**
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
export function planAutoMembers(
  snapshot: Pick<DirectoryResponse, 'people' | 'orgNodes'>,
  units: readonly AutoProjectUnit[],
  options: { readonly skipUserIds?: ReadonlySet<string>; readonly rank?: (role: string) => number; readonly max?: number } = {},
): AutoMemberPlan {
  const nodes = new Map((snapshot.orgNodes ?? []).map((node) => [node.id, node]));
  const isDescendantOf = (nodeId: string, ancestorId: string): boolean => {
    const seen = new Set<string>();
    let current = nodes.get(nodeId)?.parentId;
    while (current && !seen.has(current)) {
      if (current === ancestorId) return true;
      seen.add(current);
      current = nodes.get(current)?.parentId;
    }
    return false;
  };
  const rank = options.rank ?? (() => 0);
  const picked = new Map<string, { role: string; order: number; name: string }>();
  units.forEach((unit, order) => {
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
      const existing = picked.get(person.userId);
      if (!existing || rank(unit.projectRoleId) > rank(existing.role)) {
        picked.set(person.userId, { role: unit.projectRoleId, order: existing?.order ?? order, name: person.displayName });
      }
    }
  });
  const all = [...picked.entries()]
    .sort((a, b) => a[1].order - b[1].order || a[1].name.localeCompare(b[1].name, 'vi') || a[0].localeCompare(b[0]))
    .map(([userId, value]) => ({ userId, role: value.role }));
  const max = options.max ?? AUTO_PROJECT_MEMBERS_MAX;
  return { members: all.slice(0, max), truncated: Math.max(0, all.length - max) };
}
