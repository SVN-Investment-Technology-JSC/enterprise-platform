import type { DirectoryOrgNode, ProjectStatus, ProjectSummary } from '@enterprise-platform/contracts-workspace';
import { withDescendantUnits } from './org-units';
import {
  compactGroups,
  matchesGroups,
  parseConditionGroups,
  sameGroups,
  validateConditionGroups,
  type ProjectTabConditionGroups,
} from './project-tab-conditions';

/**
 * Các tab của trang Danh sách dự án: mỗi tab là một cặp (vai trò của người đang xem) x (nhóm trạng thái).
 *
 * Mọi thứ là dữ liệu khai báo ở đây (`PROJECT_TAB_PRESETS`), kèm hàm thuần để khớp dự án, đếm theo tab và ghép cấu hình riêng
 * của người dùng với bộ tab có sẵn. Chạy ở trình duyệt trên danh sách dự án đã tải đủ: trang Dự án vốn tải trọn danh sách nên
 * số đếm của mọi tab tính một lượt, không gọi thêm API đếm.
 *
 * Chỉ có những tiêu chí hệ thống thật sự có dữ liệu:
 *  - trạng thái: `status` và `archivedAt` của dự án;
 *  - vai trò: `myRole` / `myPermissions` / `ownerUserId` (server tính theo người gọi), phòng ban phụ trách (`orgUnitId`) đối
 *    chiếu với đơn vị của người xem trong danh bạ, và số việc còn mở được giao cho người xem (`MyWorkProjectLoad`).
 */

/* ------------------------------------------------------------------ Định nghĩa */

/**
 * Vai trò của người xem trong dự án:
 *  - `any`: không xét;
 *  - `manage` (Bạn quản trị): chủ nhiệm dự án, hoặc vai có quyền cập nhật toàn bộ / quản lý thành viên;
 *  - `do` (Bạn thực hiện): thành viên thực hiện, hoặc đang có việc còn mở được giao trong dự án;
 *  - `follow` (Bạn theo dõi): vai chỉ xem;
 *  - `dept` (Phòng ban bạn): dự án do đơn vị của người xem (hoặc đơn vị con) phụ trách;
 *  - `pending` (Chờ bạn thực hiện): dự án có việc được giao cho người xem mà chưa bắt đầu.
 */
export const PROJECT_TAB_ROLES = ['any', 'manage', 'do', 'follow', 'dept', 'pending'] as const;
export type ProjectTabRole = (typeof PROJECT_TAB_ROLES)[number];

/**
 * Nhóm trạng thái: `any` mọi dự án; `open` (Đang làm) mọi dự án chưa lưu trữ, như tab "Đang làm" từ trước tới nay;
 * `archived` (Lưu trữ) dự án đã lưu trữ; còn lại là đúng một trạng thái của dự án.
 */
export const PROJECT_TAB_STATUSES = ['any', 'open', 'archived', 'planning', 'active', 'on_hold', 'completed', 'cancelled'] as const;
export type ProjectTabStatus = (typeof PROJECT_TAB_STATUSES)[number];

/** Trạng thái dự án (không kể `any`, `open`, `archived`). */
const STATUS_ONLY: readonly ProjectStatus[] = ['planning', 'active', 'on_hold', 'completed', 'cancelled'];

export const PROJECT_TAB_ROLE_LABELS: Readonly<Record<ProjectTabRole, string>> = {
  any: 'Mọi vai trò',
  manage: 'Bạn quản trị',
  do: 'Bạn thực hiện',
  follow: 'Bạn theo dõi',
  dept: 'Phòng ban bạn',
  pending: 'Chờ bạn thực hiện',
};

/** Nhãn nhóm trạng thái; trạng thái dự án lấy nhãn từ bảng nhãn của tenant do nơi gọi đưa vào. */
const FIXED_STATUS_LABELS = { any: 'Tất cả', open: 'Đang làm', archived: 'Lưu trữ' } as const;

export interface ProjectTabDef {
  readonly id: string;
  readonly role: ProjectTabRole;
  readonly status: ProjectTabStatus;
  /** Tên cố định (tab cũ và tab tự tạo); vắng thì tên suy từ vai trò và trạng thái. */
  readonly label?: string;
  /** Tab có sẵn của hệ thống (không xoá, không đổi tên được); tab tự tạo là `false`. */
  readonly builtin: boolean;
  /** Không tắt được (luôn hiện). */
  readonly locked?: boolean;
  /** Bật sẵn khi người dùng chưa tuỳ chỉnh (và khi tab mới được thêm vào hệ thống). */
  readonly defaultOn?: boolean;
  /** Danh sách gom theo nhóm dự án (như "Đang làm" / "Lưu trữ" trước đây); không có thì là danh sách phẳng. */
  readonly grouped?: boolean;
  /** Bộ lọc điều kiện của tab tự tạo (như 1Office): và trong nhóm, hoặc giữa các nhóm. Vắng là không lọc thêm. */
  readonly groups?: ProjectTabConditionGroups;
}

/** Vai trò có kèm trạng thái ở bộ tab có sẵn (không có `pending`: "chờ bạn" gắn với việc, không với trạng thái dự án). */
const COMBINED_ROLES: readonly ProjectTabRole[] = ['manage', 'do', 'follow', 'dept'];

/**
 * Id: `status.<trạng thái>` (chỉ trạng thái), `<vai trò>` (chỉ vai trò) hoặc `<vai trò>.<trạng thái>`. Tiền tố `status.` để
 * không đụng id cũ `active` ("Đang làm"), vốn khác trạng thái `active` ("Đang chạy").
 */
const preset = (role: ProjectTabRole, status: ProjectTabStatus, extra: Partial<ProjectTabDef> = {}): ProjectTabDef => ({
  id: role === 'any' ? `status.${status}` : status === 'any' ? role : `${role}.${status}`,
  role,
  status,
  builtin: true,
  ...extra,
});

/**
 * Bộ tab có sẵn, theo thứ tự hiện trong cửa sổ Tuỳ chỉnh. Ba tab đầu giữ nguyên id cũ (`active`, `archived`, `all`) vì
 * trình duyệt đã nhớ tab đang xem theo các id này.
 */
export const PROJECT_TAB_PRESETS: readonly ProjectTabDef[] = [
  { id: 'active', role: 'any', status: 'open', label: 'Đang làm', builtin: true, defaultOn: true, grouped: true },
  { id: 'archived', role: 'any', status: 'archived', label: 'Lưu trữ', builtin: true, defaultOn: true, grouped: true },
  { id: 'all', role: 'any', status: 'any', label: 'Tất cả', builtin: true, defaultOn: true, locked: true },
  ...STATUS_ONLY.map((status) => preset('any', status)),
  preset('manage', 'any', { defaultOn: true }),
  preset('do', 'any', { defaultOn: true }),
  preset('follow', 'any'),
  preset('dept', 'any'),
  preset('pending', 'any'),
  ...COMBINED_ROLES.flatMap((role) => STATUS_ONLY.map((status) => preset(role, status))),
];

/** Id của tab luôn có mặt, dùng khi tab đang chọn không còn tồn tại. */
export const DEFAULT_PROJECT_TAB_ID = 'active';

const PRESET_BY_ID: ReadonlyMap<string, ProjectTabDef> = new Map(PROJECT_TAB_PRESETS.map((entry) => [entry.id, entry]));

/** Tên hiện trên tab: tên cố định nếu có, không thì "Vai trò - Trạng thái" (hoặc một trong hai). */
export function projectTabLabel(def: ProjectTabDef, statusLabels: Readonly<Record<string, string>>): string {
  if (def.label) return def.label;
  return composeLabel(def.role, def.status, statusLabels);
}

function composeLabel(role: ProjectTabRole, status: ProjectTabStatus, statusLabels: Readonly<Record<string, string>>): string {
  const statusText =
    status === 'any' || status === 'open' || status === 'archived' ? FIXED_STATUS_LABELS[status] : (statusLabels[status] ?? status);
  if (role === 'any') return statusText;
  if (status === 'any') return PROJECT_TAB_ROLE_LABELS[role];
  return `${PROJECT_TAB_ROLE_LABELS[role]} - ${statusText}`;
}

/** Tên gợi ý cho tab tự tạo khi người dùng chưa gõ tên. */
export function suggestTabName(
  role: ProjectTabRole,
  status: ProjectTabStatus,
  statusLabels: Readonly<Record<string, string>>,
): string {
  return composeLabel(role, status, statusLabels);
}

/* ------------------------------------------------------------------ Khớp dự án */

/** Số việc còn mở của người xem trong một dự án (từ `MyWorkProjectLoad`). */
export interface ProjectWorkLoad {
  readonly open: number;
  readonly notStarted: number;
  readonly overdue: number;
}

/**
 * Dữ liệu về người xem để xét vai trò. Trường chưa tải được thì để `undefined`: tab phụ thuộc vào nó chưa đếm được (số
 * đếm vắng) chứ không báo sai là 0.
 */
export interface ProjectTabContext {
  /** Id người xem; vắng thì không xét "chủ nhiệm" theo `ownerUserId` (vai trò `myRole` do server tính vẫn dùng được). */
  readonly userId?: string;
  /** Đơn vị của người xem kèm đơn vị con (xem `viewerUnitIds`); `undefined` khi chưa có danh bạ. */
  readonly unitIds?: ReadonlySet<string>;
  /** Việc còn mở được giao cho người xem theo dự án; `undefined` khi chưa tải. */
  readonly load?: ReadonlyMap<string, ProjectWorkLoad>;
  /** Phòng ban đã chọn trong điều kiện kèm đơn vị con (từ danh bạ); vắng thì chỉ so đúng đơn vị đã chọn. */
  readonly expandUnits?: (ids: readonly string[]) => ReadonlySet<string>;
}

export type ProjectRoleKind = 'manage' | 'do' | 'follow';

/**
 * Phân vai trò của người xem trong một dự án thành quản trị / thực hiện / theo dõi. Vai hệ thống theo tên; vai tenant tự
 * thêm theo quyền: có quyền cập nhật toàn bộ hoặc quản lý thành viên là quản trị, có quyền cập nhật dự án liên quan là
 * thực hiện, còn lại chỉ xem là theo dõi. Quản trị tenant không phải thành viên không có `myRole` nên không thuộc vai nào.
 */
export function projectRoleKind(
  project: Pick<ProjectSummary, 'myRole' | 'myPermissions' | 'ownerUserId'>,
  userId?: string,
): ProjectRoleKind | undefined {
  if (userId && project.ownerUserId === userId) return 'manage';
  const role = project.myRole;
  if (!role) return undefined;
  if (role === 'owner' || role === 'manager') return 'manage';
  if (role === 'member') return 'do';
  if (role === 'viewer') return 'follow';
  const permissions = project.myPermissions ?? [];
  if (permissions.includes('project.update_all') || permissions.includes('project.manage_members')) return 'manage';
  if (permissions.includes('project.update_related')) return 'do';
  return 'follow';
}

/** Các vai trò (khác `any`) mà một dự án thoả với người xem; tính một lần cho mỗi dự án rồi dùng cho mọi tab. */
export interface ProjectInvolvement {
  readonly manage: boolean;
  readonly do: boolean;
  readonly follow: boolean;
  readonly dept: boolean;
  readonly pending: boolean;
}

export function projectInvolvement(project: ProjectSummary, context: ProjectTabContext): ProjectInvolvement {
  const kind = projectRoleKind(project, context.userId);
  const load = context.load?.get(project.id);
  return {
    manage: kind === 'manage',
    do: kind === 'do' || (load?.open ?? 0) > 0,
    follow: kind === 'follow',
    dept: Boolean(project.orgUnitId && context.unitIds?.has(project.orgUnitId)),
    pending: (load?.notStarted ?? 0) > 0,
  };
}

export function matchesTabStatus(project: Pick<ProjectSummary, 'status' | 'archivedAt'>, status: ProjectTabStatus): boolean {
  switch (status) {
    case 'any':
      return true;
    case 'open':
      return !project.archivedAt;
    case 'archived':
      return Boolean(project.archivedAt);
    default:
      return project.status === status;
  }
}

function matchesInvolvement(involvement: ProjectInvolvement, role: ProjectTabRole): boolean {
  return role === 'any' ? true : involvement[role];
}

/** Dự án có thuộc tab này không. */
export function matchesProjectTab(project: ProjectSummary, def: ProjectTabDef, context: ProjectTabContext): boolean {
  if (!matchesTabStatus(project, def.status)) return false;
  if (def.role !== 'any' && !matchesInvolvement(projectInvolvement(project, context), def.role)) return false;
  return matchesGroups(project, def.groups, { expandUnits: context.expandUnits });
}

/** Dữ liệu người xem đã đủ để tính tab với vai trò này chưa (tab `any`, `manage`, `follow` luôn tính được). */
export function tabReady(role: ProjectTabRole, context: ProjectTabContext): boolean {
  if (role === 'dept') return context.unitIds !== undefined;
  if (role === 'pending') return context.load !== undefined;
  return true;
}

/** Lọc danh sách theo tab, giữ thứ tự. Tab `any` x `any` trả lại chính mảng đưa vào. */
export function filterByProjectTab(
  projects: readonly ProjectSummary[],
  def: ProjectTabDef,
  context: ProjectTabContext,
): readonly ProjectSummary[] {
  if (def.role === 'any' && def.status === 'any') return projects;
  return projects.filter((project) => matchesProjectTab(project, def, context));
}

/**
 * Số dự án của từng tab, trong MỘT lượt trên danh sách (vai trò tính một lần cho mỗi dự án). Tab chưa đủ dữ liệu người xem
 * (xem `tabReady`) không có mặt trong kết quả.
 */
export function countProjectTabs(
  defs: readonly ProjectTabDef[],
  projects: readonly ProjectSummary[],
  context: ProjectTabContext,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  const ready = defs.filter((def) => tabReady(def.role, context));
  for (const def of ready) counts.set(def.id, 0);
  for (const project of projects) {
    const involvement = projectInvolvement(project, context);
    for (const def of ready) {
      if (matchesTabStatus(project, def.status) && matchesInvolvement(involvement, def.role)) {
        counts.set(def.id, (counts.get(def.id) ?? 0) + 1);
      }
    }
  }
  return counts;
}

/**
 * Đơn vị của người xem kèm mọi đơn vị con. `orgNodeIds` của người trong danh bạ gồm cả chức danh và đơn vị cha của chúng,
 * nên lấy các node là đơn vị, và với chức danh thì lấy đơn vị cha. Trả `undefined` khi danh bạ chưa tải (chưa biết), tập rỗng
 * khi đã tải mà người xem không thuộc đơn vị nào.
 */
export function viewerUnitIds(
  orgNodes: readonly DirectoryOrgNode[],
  orgNodeIds: readonly string[] | undefined,
  directoryLoaded: boolean,
): ReadonlySet<string> | undefined {
  if (!directoryLoaded) return undefined;
  const byId = new Map(orgNodes.map((node) => [node.id, node]));
  const units: string[] = [];
  for (const id of orgNodeIds ?? []) {
    const node = byId.get(id);
    if (!node) continue;
    if (node.kind === 'unit') units.push(node.id);
    else if (node.parentId && byId.get(node.parentId)?.kind === 'unit') units.push(node.parentId);
  }
  return withDescendantUnits(orgNodes, units);
}

/** Bảng `MyWorkProjectLoad` thành bản đồ theo id dự án. */
export function workLoadByProject(
  items: readonly { readonly projectId: string; readonly open: number; readonly notStarted: number; readonly overdue: number }[],
): ReadonlyMap<string, ProjectWorkLoad> {
  return new Map(items.map((entry) => [entry.projectId, { open: entry.open, notStarted: entry.notStarted, overdue: entry.overdue }]));
}

/* ------------------------------------------------------------------ Cấu hình của người dùng */

/** Tab người dùng tự tạo: tên, vai trò, trạng thái, bộ lọc điều kiện. */
export interface ProjectTabCustom {
  readonly id: string;
  readonly name: string;
  readonly role: ProjectTabRole;
  readonly status: ProjectTabStatus;
  readonly groups?: ProjectTabConditionGroups;
}

/**
 * Cấu hình tab của một người dùng:
 *  - `order`: thứ tự mọi tab (cả đang tắt), để bật lại tab nằm đúng chỗ cũ;
 *  - `enabled`: các tab đang hiện;
 *  - `known`: các tab có sẵn tại thời điểm lưu. Tab có sẵn mới thêm sau này (không có trong `known`) được hệ thống tự thêm
 *    vào cuối theo mặc định của nó, không đè lên lựa chọn đã có của người dùng với các tab cũ.
 */
export interface ProjectTabConfig {
  readonly order: readonly string[];
  readonly enabled: readonly string[];
  readonly known: readonly string[];
  readonly custom: readonly ProjectTabCustom[];
}

export const MAX_CUSTOM_PROJECT_TABS = 20;
export const MAX_CUSTOM_TAB_NAME = 40;

export interface ResolvedProjectTab extends ProjectTabDef {
  readonly enabled: boolean;
}

const isRole = (value: unknown): value is ProjectTabRole => PROJECT_TAB_ROLES.includes(value as ProjectTabRole);
const isStatus = (value: unknown): value is ProjectTabStatus => PROJECT_TAB_STATUSES.includes(value as ProjectTabStatus);

function customDef(entry: ProjectTabCustom): ProjectTabDef {
  const groups = compactGroups(entry.groups);
  return { id: entry.id, role: entry.role, status: entry.status, label: entry.name, builtin: false, ...(groups.length ? { groups } : {}) };
}

/** Cấu hình mặc định: bộ tab gọn (Đang làm, Lưu trữ, Tất cả, Bạn quản trị, Bạn thực hiện), thứ tự theo bộ có sẵn. */
export function defaultProjectTabConfig(): ProjectTabConfig {
  return {
    order: PROJECT_TAB_PRESETS.map((entry) => entry.id),
    enabled: PROJECT_TAB_PRESETS.filter((entry) => entry.defaultOn || entry.locked).map((entry) => entry.id),
    known: PROJECT_TAB_PRESETS.map((entry) => entry.id),
    custom: [],
  };
}

/**
 * Ghép cấu hình đã lưu với bộ tab có sẵn hiện tại, ra danh sách đầy đủ theo thứ tự của người dùng:
 *  - bỏ id lạ (tab có sẵn đã bị gỡ khỏi mã), id trùng, tab tự tạo hỏng;
 *  - tab có sẵn mới (chưa có trong `known`) nối vào cuối, bật theo mặc định của nó;
 *  - tab cố định luôn bật.
 * Không có cấu hình (`undefined`) thì dùng mặc định.
 */
export function resolveProjectTabs(config: ProjectTabConfig | undefined): ResolvedProjectTab[] {
  const saved = config ?? defaultProjectTabConfig();
  const custom = saved.custom.filter(
    (entry, index, all) =>
      entry.id &&
      !PRESET_BY_ID.has(entry.id) &&
      all.findIndex((other) => other.id === entry.id) === index &&
      entry.name.trim() &&
      isRole(entry.role) &&
      isStatus(entry.status),
  );
  const defs = new Map<string, ProjectTabDef>(PROJECT_TAB_PRESETS.map((entry) => [entry.id, entry]));
  for (const entry of custom) defs.set(entry.id, customDef(entry));

  const known = new Set(saved.known);
  const order: string[] = [];
  const seen = new Set<string>();
  for (const id of saved.order) {
    if (defs.has(id) && !seen.has(id)) {
      seen.add(id);
      order.push(id);
    }
  }
  // Tab chưa có trong thứ tự đã lưu: tab có sẵn mới và tab tự tạo thiếu chỗ, nối vào cuối theo thứ tự khai báo.
  for (const id of defs.keys()) {
    if (!seen.has(id)) {
      seen.add(id);
      order.push(id);
    }
  }

  const enabled = new Set(saved.enabled.filter((id) => defs.has(id)));
  for (const entry of PROJECT_TAB_PRESETS) {
    if (!known.has(entry.id) && entry.defaultOn) enabled.add(entry.id);
    if (entry.locked) enabled.add(entry.id);
  }

  return order.map((id) => ({ ...(defs.get(id) as ProjectTabDef), enabled: enabled.has(id) }));
}

/** Cấu hình để lưu từ danh sách đã ghép (sau khi người dùng chỉnh). */
export function configFromTabs(tabs: readonly ResolvedProjectTab[]): ProjectTabConfig {
  return {
    order: tabs.map((entry) => entry.id),
    enabled: tabs.filter((entry) => entry.enabled).map((entry) => entry.id),
    known: PROJECT_TAB_PRESETS.map((entry) => entry.id),
    custom: tabs
      .filter((entry) => !entry.builtin)
      .map((entry) => {
        const groups = compactGroups(entry.groups);
        return { id: entry.id, name: entry.label ?? '', role: entry.role, status: entry.status, ...(groups.length ? { groups } : {}) };
      }),
  };
}

/** Bật / tắt một tab; tab cố định không đổi. */
export function toggleTab(tabs: readonly ResolvedProjectTab[], id: string): ResolvedProjectTab[] {
  return tabs.map((entry) => (entry.id === id && !entry.locked ? { ...entry, enabled: !entry.enabled } : entry));
}

/** Đưa tab `fromId` tới vị trí của tab `toId` (kéo thả: kéo xuống thì nằm sau, kéo lên thì nằm trước). */
export function moveTabTo(tabs: readonly ResolvedProjectTab[], fromId: string, toId: string): ResolvedProjectTab[] {
  const from = tabs.findIndex((entry) => entry.id === fromId);
  const to = tabs.findIndex((entry) => entry.id === toId);
  if (from < 0 || to < 0 || from === to) return [...tabs];
  const next = [...tabs];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as ResolvedProjectTab);
  return next;
}

/** Đẩy tab lên (`-1`) hoặc xuống (`1`) một bậc; ở mép thì giữ nguyên. */
export function shiftTab(tabs: readonly ResolvedProjectTab[], id: string, direction: -1 | 1): ResolvedProjectTab[] {
  const index = tabs.findIndex((entry) => entry.id === id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= tabs.length) return [...tabs];
  return moveTabTo(tabs, id, (tabs[target] as ResolvedProjectTab).id);
}

export interface CustomTabInput {
  readonly name: string;
  readonly role: ProjectTabRole;
  readonly status: ProjectTabStatus;
  readonly groups?: ProjectTabConditionGroups;
}

/** Lỗi (tiếng Việt) của tab tự tạo, hoặc `undefined` nếu hợp lệ. `exceptId` là tab đang sửa. */
export function validateCustomTab(
  input: CustomTabInput,
  tabs: readonly ResolvedProjectTab[],
  exceptId?: string,
): string | undefined {
  const name = input.name.trim();
  if (!name) return 'Nhập tên tab.';
  if (name.length > MAX_CUSTOM_TAB_NAME) return `Tên tab tối đa ${MAX_CUSTOM_TAB_NAME} ký tự.`;
  if (!isRole(input.role) || !isStatus(input.status)) return 'Chọn vai trò và trạng thái cho tab.';
  const conditionProblem = validateConditionGroups(input.groups);
  if (conditionProblem) return conditionProblem;
  if (input.role === 'any' && input.status === 'any' && !compactGroups(input.groups).length) {
    return 'Tab này trùng với "Tất cả": hãy chọn vai trò, trạng thái hoặc thêm điều kiện.';
  }
  const customCount = tabs.filter((entry) => !entry.builtin && entry.id !== exceptId).length;
  if (!exceptId && customCount >= MAX_CUSTOM_PROJECT_TABS) return `Tối đa ${MAX_CUSTOM_PROJECT_TABS} tab tự tạo.`;
  return undefined;
}

/** Id mới cho tab tự tạo, không trùng tab nào đang có. */
export function newCustomTabId(tabs: readonly ResolvedProjectTab[], seed = Date.now()): string {
  const taken = new Set(tabs.map((entry) => entry.id));
  let counter = 0;
  let id = `custom-${seed.toString(36)}`;
  while (taken.has(id)) {
    counter += 1;
    id = `custom-${seed.toString(36)}-${counter}`;
  }
  return id;
}

/** Thêm tab tự tạo vào cuối danh sách, đang bật. Dữ liệu phải qua `validateCustomTab` trước. */
export function addCustomTab(tabs: readonly ResolvedProjectTab[], input: CustomTabInput, id: string): ResolvedProjectTab[] {
  return [
    ...tabs,
    { ...customDef({ id, name: input.name.trim(), role: input.role, status: input.status, groups: input.groups }), enabled: true },
  ];
}

/** Sửa tên, vai trò, trạng thái của tab tự tạo; tab có sẵn không sửa được. */
export function updateCustomTab(tabs: readonly ResolvedProjectTab[], id: string, input: CustomTabInput): ResolvedProjectTab[] {
  return tabs.map((entry) =>
    entry.id === id && !entry.builtin
      ? { ...customDef({ id, name: input.name.trim(), role: input.role, status: input.status, groups: input.groups }), enabled: entry.enabled }
      : entry,
  );
}

/** Xoá tab tự tạo; tab có sẵn chỉ tắt được, không xoá. */
export function removeCustomTab(tabs: readonly ResolvedProjectTab[], id: string): ResolvedProjectTab[] {
  return tabs.filter((entry) => entry.id !== id || entry.builtin);
}

/** Hai danh sách tab có cùng nội dung, thứ tự và trạng thái bật không (để biết cửa sổ Tuỳ chỉnh đã sửa dở chưa). */
export function sameTabs(left: readonly ResolvedProjectTab[], right: readonly ResolvedProjectTab[]): boolean {
  return (
    left.length === right.length &&
    left.every((entry, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        entry.id === other.id &&
        entry.enabled === other.enabled &&
        entry.role === other.role &&
        entry.status === other.status &&
        entry.label === other.label &&
        sameGroups(entry.groups, other.groups)
      );
    })
  );
}

/** Đọc cấu hình từ dữ liệu lưu (JSON bất kỳ); hỏng hoặc không đúng dạng thì `undefined` (dùng mặc định). */
export function parseProjectTabConfig(raw: unknown): ProjectTabConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const strings = (input: unknown): string[] =>
    Array.isArray(input) ? input.filter((entry): entry is string => typeof entry === 'string') : [];
  if (!Array.isArray(value['order']) || !Array.isArray(value['enabled'])) return undefined;
  const custom: ProjectTabCustom[] = [];
  if (Array.isArray(value['custom'])) {
    for (const entry of value['custom']) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      if (
        typeof item['id'] === 'string' &&
        typeof item['name'] === 'string' &&
        isRole(item['role']) &&
        isStatus(item['status'])
      ) {
        const groups = parseConditionGroups(item['groups']);
        custom.push({
          id: item['id'],
          name: item['name'].slice(0, MAX_CUSTOM_TAB_NAME),
          role: item['role'],
          status: item['status'],
          ...(groups.length ? { groups } : {}),
        });
      }
    }
  }
  return {
    order: strings(value['order']),
    enabled: strings(value['enabled']),
    known: strings(value['known']),
    custom: custom.slice(0, MAX_CUSTOM_PROJECT_TABS),
  };
}
