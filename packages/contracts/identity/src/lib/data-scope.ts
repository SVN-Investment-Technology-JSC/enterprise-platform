import { tenantActionAcceptors } from './tenant-authorization.js';

/**
 * Phạm vi dữ liệu: "được thấy bản ghi của AI" khi đã có một action.
 *
 * Quyền (action) trả lời "được làm gì"; phạm vi trả lời "trên bản ghi của ai". Hai trục độc lập: một gói quyền
 * "Xem đơn từ" gán cho trưởng phòng với phạm vi "cấp dưới và phòng phụ trách", gán cho trợ lý giám đốc với phạm vi
 * "cấp dưới của giám đốc", còn gói "Duyệt đơn từ" là một gói khác với phạm vi riêng. Nhờ vậy xem rộng hơn duyệt,
 * và có người chỉ xem được mà không can thiệp được.
 *
 * Các nguồn KHÔNG lồng nhau (cấp dưới theo "Báo cáo cho" và nhân viên cùng đơn vị là hai tập giao nhau, không chứa
 * nhau), nên kết quả luôn là HỢP của các nguồn được chọn.
 */
export type DataScopeSource =
  /** Chính mình. */
  | { readonly kind: 'self' }
  /** Cấp dưới theo chuỗi "Báo cáo cho" (không gồm chính mình). */
  | { readonly kind: 'reports' }
  /** Mọi người thuộc đơn vị của mình, không gồm đơn vị con. */
  | { readonly kind: 'own_unit' }
  /** Đơn vị của mình và mọi đơn vị con. */
  | { readonly kind: 'own_unit_tree' }
  /** Đơn vị mình làm trưởng và mọi đơn vị con. */
  | { readonly kind: 'led_unit_tree' }
  /** Các đơn vị chỉ định và mọi đơn vị con của chúng. */
  | { readonly kind: 'units'; readonly unitIds: readonly string[] }
  /** Cấp dưới theo "Báo cáo cho" của một người chỉ định (không gồm người đó), ví dụ trợ lý xem theo giám đốc. */
  | { readonly kind: 'reports_of'; readonly userId: string };

export type DataScopeSourceKind = DataScopeSource['kind'];

/**
 * Một lần cấp phạm vi cho một action.
 *
 * - `module_default`: theo quy tắc hiện tại của phân hệ (CRM: mình và cấp dưới; Kho: toàn bộ...). Đây là giá trị của
 *   mọi quyền cấp trước khi có tính năng này, nên nâng cấp không làm ai thấy thêm hay mất bản ghi.
 * - `all`: toàn công ty.
 * - `sources`: hợp các nguồn.
 */
export type DataScopeSpec =
  | { readonly mode: 'module_default' }
  | { readonly mode: 'all' }
  | { readonly mode: 'sources'; readonly sources: readonly DataScopeSource[] };

/**
 * Phạm vi theo action của một người: mỗi lần được cấp action (từ một vai trò hay một ngoại lệ) là một phần tử.
 * Quyền cấp không kèm phạm vi phải được ghi là `{ mode: 'module_default' }` để phép hợp không bỏ sót nó.
 */
export type PermissionScopes = Readonly<Record<string, readonly DataScopeSpec[]>>;

/** Kết quả hợp các lần cấp của một action. */
export interface ResolvedDataScope {
  /** Có ít nhất một lần cấp "toàn công ty": phân hệ không lọc. */
  readonly all: boolean;
  /** Còn lần cấp "theo quy tắc hiện tại của phân hệ": phân hệ cộng thêm phạm vi mặc định của riêng nó. */
  readonly moduleDefault: boolean;
  /** Hợp các nguồn, đã gộp trùng. Rỗng khi `all`. */
  readonly sources: readonly DataScopeSource[];
}

const SOURCE_KINDS: readonly DataScopeSourceKind[] = [
  'self',
  'reports',
  'own_unit',
  'own_unit_tree',
  'led_unit_tree',
  'units',
  'reports_of',
];

/** Dữ liệu đọc từ DB (jsonb) hay từ client là `unknown`; không hợp lệ thì trả null để bên gọi quyết định. */
export function parseDataScopeSpec(value: unknown): DataScopeSpec | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (record['mode'] === 'module_default') return { mode: 'module_default' };
  if (record['mode'] === 'all') return { mode: 'all' };
  if (record['mode'] !== 'sources' || !Array.isArray(record['sources'])) return null;
  const sources: DataScopeSource[] = [];
  for (const entry of record['sources'] as unknown[]) {
    const source = parseDataScopeSource(entry);
    if (!source) return null;
    sources.push(source);
  }
  return sources.length > 0 ? { mode: 'sources', sources: mergeSources(sources) } : null;
}

function parseDataScopeSource(value: unknown): DataScopeSource | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const kind = record['kind'];
  if (typeof kind !== 'string' || !SOURCE_KINDS.includes(kind as DataScopeSourceKind)) return null;
  if (kind === 'units') {
    const ids = record['unitIds'];
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === 'string' && id.length > 0)) {
      return null;
    }
    return { kind, unitIds: [...new Set(ids as string[])].sort() };
  }
  if (kind === 'reports_of') {
    const userId = record['userId'];
    return typeof userId === 'string' && userId.length > 0 ? { kind, userId } : null;
  }
  return { kind } as DataScopeSource;
}

/** Gộp trùng: mỗi loại nguồn một lần; các `units` gộp thành một, `reports_of` gộp theo người. */
function mergeSources(sources: readonly DataScopeSource[]): DataScopeSource[] {
  const simple = new Set<DataScopeSourceKind>();
  const unitIds = new Set<string>();
  const reportsOf = new Set<string>();
  for (const source of sources) {
    if (source.kind === 'units') for (const id of source.unitIds) unitIds.add(id);
    else if (source.kind === 'reports_of') reportsOf.add(source.userId);
    else simple.add(source.kind);
  }
  const merged: DataScopeSource[] = SOURCE_KINDS.filter(
    (kind) => simple.has(kind) && kind !== 'units' && kind !== 'reports_of',
  ).map((kind) => ({ kind }) as DataScopeSource);
  if (unitIds.size > 0) merged.push({ kind: 'units', unitIds: [...unitIds].sort() });
  for (const userId of [...reportsOf].sort()) merged.push({ kind: 'reports_of', userId });
  return merged;
}

/**
 * Hợp các lần cấp. Không có lần cấp nào thì coi là "theo quy tắc hiện tại của phân hệ": không bao giờ tự mở rộng
 * thành toàn công ty.
 */
export function mergeDataScopeSpecs(specs: readonly DataScopeSpec[]): ResolvedDataScope {
  if (specs.length === 0) return { all: false, moduleDefault: true, sources: [] };
  if (specs.some((spec) => spec.mode === 'all')) return { all: true, moduleDefault: false, sources: [] };
  const sources: DataScopeSource[] = [];
  let moduleDefault = false;
  for (const spec of specs) {
    if (spec.mode === 'module_default') moduleDefault = true;
    else if (spec.mode === 'sources') sources.push(...spec.sources);
  }
  return { all: false, moduleDefault, sources: mergeSources(sources) };
}

/**
 * Phạm vi hiệu lực của một action. Action suy ra qua `TENANT_ACTION_IMPLIES` giữ phạm vi của action nguồn: người
 * chỉ được quản lý trong phòng A thì cũng chỉ đọc được trong phòng A nhờ quyền đó; quyền đọc cấp riêng vẫn cộng thêm
 * phạm vi của chính nó (hợp theo từng action, không theo cả người).
 */
export function dataScopeFor(scopes: PermissionScopes | undefined, action: string): ResolvedDataScope {
  const specs = tenantActionAcceptors(action).flatMap((key) => scopes?.[key] ?? []);
  return mergeDataScopeSpecs(specs);
}

/** Dữ liệu tổ chức tối thiểu để đổi nguồn phạm vi thành tập người và đơn vị. */
export interface DataScopeOrg {
  readonly units: readonly { readonly id: string; readonly parentId?: string | null }[];
  readonly members: readonly {
    readonly userId: string;
    readonly unitId?: string | null;
    readonly isHead?: boolean;
  }[];
  /**
   * Cấp dưới theo "Báo cáo cho" của một người. Do phân hệ cấp (CRM và HRM đã có hàm này), để nguồn `reports` và
   * `reports_of` dùng đúng một cách tính với phần duyệt đơn và Bán hàng.
   */
  readonly reportsOf: (userId: string) => ReadonlySet<string>;
}

export interface ConcreteDataScope {
  readonly all: boolean;
  readonly moduleDefault: boolean;
  /** Người có bản ghi nằm trong phạm vi; để lọc cột "người sở hữu" hay "nhân viên đứng đơn". */
  readonly userIds: ReadonlySet<string>;
  /** Đơn vị nằm trong phạm vi (gồm đơn vị con); để lọc cột đơn vị của bản ghi thuộc phòng ban. */
  readonly unitIds: ReadonlySet<string>;
}

/** Đơn vị `roots` và mọi đơn vị con. Chống vòng lặp trong dữ liệu hỏng bằng tập đã thăm. */
function unitTree(org: DataScopeOrg, roots: Iterable<string>): Set<string> {
  const children = new Map<string, string[]>();
  for (const unit of org.units) {
    if (!unit.parentId) continue;
    children.set(unit.parentId, [...(children.get(unit.parentId) ?? []), unit.id]);
  }
  const seen = new Set<string>();
  const queue = [...roots];
  while (queue.length > 0) {
    const id = queue.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...(children.get(id) ?? []));
  }
  return seen;
}

/**
 * Đổi phạm vi đã hợp thành tập cụ thể cho `actorUserId`. Khi `all` thì không cần tập (phân hệ không lọc).
 * Người dùng không thuộc đơn vị nào thì các nguồn theo đơn vị cho tập rỗng, không nới ra.
 */
export function concreteDataScope(
  resolved: ResolvedDataScope,
  actorUserId: string,
  org: DataScopeOrg,
): ConcreteDataScope {
  const userIds = new Set<string>();
  const unitIds = new Set<string>();
  if (resolved.all) return { all: true, moduleDefault: false, userIds, unitIds };

  const own = org.members.filter((member) => member.userId === actorUserId);
  const addUnits = (units: ReadonlySet<string>) => {
    for (const id of units) unitIds.add(id);
    for (const member of org.members) if (member.unitId && units.has(member.unitId)) userIds.add(member.userId);
  };

  for (const source of resolved.sources) {
    switch (source.kind) {
      case 'self':
        userIds.add(actorUserId);
        break;
      case 'reports':
        for (const id of org.reportsOf(actorUserId)) userIds.add(id);
        break;
      case 'own_unit': {
        const units = new Set(own.map((member) => member.unitId).filter((id): id is string => !!id));
        addUnits(units);
        break;
      }
      case 'own_unit_tree':
        addUnits(unitTree(org, own.map((member) => member.unitId).filter((id): id is string => !!id)));
        break;
      case 'led_unit_tree':
        addUnits(
          unitTree(
            org,
            own.filter((member) => member.isHead && member.unitId).map((member) => member.unitId as string),
          ),
        );
        break;
      case 'units':
        addUnits(unitTree(org, source.unitIds));
        break;
      case 'reports_of':
        for (const id of org.reportsOf(source.userId)) userIds.add(id);
        break;
    }
  }
  userIds.delete('');
  return { all: false, moduleDefault: resolved.moduleDefault, userIds, unitIds };
}

/**
 * Dựng phạm vi theo action từ các dòng cấp quyền (vai trò và quyền bổ sung). Chỉ giữ action trong `scopable`; dòng không
 * có phạm vi hoặc phạm vi hỏng được ghi là `module_default` để phép hợp không bỏ sót lần cấp đó (không bao giờ nới ra).
 */
export function buildPermissionScopes(
  rows: readonly { readonly actionKey: string; readonly scope: unknown }[],
  scopable: ReadonlySet<string>,
): PermissionScopes {
  const result: Record<string, DataScopeSpec[]> = {};
  for (const row of rows) {
    if (!scopable.has(row.actionKey)) continue;
    (result[row.actionKey] ??= []).push(parseDataScopeSpec(row.scope) ?? { mode: 'module_default' });
  }
  return result;
}

const MAX_REPORT_CHAIN_DEPTH = 50;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * Dựng `DataScopeOrg` từ payload organization context của Tenant Core (đọc như `unknown`, chỉ lấy vài trường cần).
 *
 * - Người được bổ nhiệm vào node CHỨC DANH; `unitId` của dữ liệu phạm vi là đơn vị gần nhất đi lên từ node đó
 *   (node có `typeCategory` khác `position`), để so với cột đơn vị của bản ghi.
 * - "Báo cáo cho" tính như `computeSubordinateUserIds` của CRM và HRM: bước đầu dùng ô ghi đè của phân công, sau đó
 *   leo theo `reportsToPositionId` của chức danh; trưởng đơn vị không tự là cấp trên nếu không nằm trên chuỗi.
 */
export function dataScopeOrgFromPayload(payload: unknown): DataScopeOrg {
  const root = asRecord(payload);
  const list = (key: string): unknown[] => (Array.isArray(root?.[key]) ? (root[key] as unknown[]) : []);

  const nodes = new Map<string, { parentId?: string; isPosition: boolean }>();
  const reportsTo = new Map<string, string | undefined>();
  for (const key of ['units', 'positions']) {
    for (const entry of list(key)) {
      const node = asRecord(entry);
      const id = text(node?.['id']);
      if (!id) continue;
      const previous = nodes.get(id);
      nodes.set(id, {
        parentId: text(node?.['parentId']) ?? previous?.parentId,
        isPosition: key === 'positions' || text(node?.['typeCategory']) === 'position' || previous?.isPosition === true,
      });
      reportsTo.set(id, text(node?.['reportsToPositionId']));
    }
  }

  const unitOf = (nodeId: string | undefined): string | undefined => {
    const seen = new Set<string>();
    let current = nodeId;
    while (current && !seen.has(current)) {
      seen.add(current);
      const node = nodes.get(current);
      if (!node) return current;
      if (!node.isPosition) return current;
      current = node.parentId;
    }
    return undefined;
  };

  const units = [...nodes.entries()]
    .filter(([, node]) => !node.isPosition)
    .map(([id, node]) => ({ id, parentId: unitOf(node.parentId) ?? null }));

  const assignments: { userId: string; positionId: string; overrideId?: string }[] = [];
  const members: { userId: string; unitId?: string | null; isHead?: boolean }[] = [];
  for (const entry of list('members')) {
    const member = asRecord(entry);
    const userId = text(member?.['userId']);
    if (!userId) continue;
    const nodeId = text(member?.['unitId']);
    const positionId = text(member?.['positionId']) ?? nodeId;
    members.push({ userId, unitId: unitOf(nodeId) ?? null, isHead: member?.['isHead'] === true });
    if (positionId) {
      assignments.push({ userId, positionId, overrideId: text(member?.['reportsToPositionOverrideId']) });
    }
  }

  const cache = new Map<string, ReadonlySet<string>>();
  const reportsOf = (actorUserId: string): ReadonlySet<string> => {
    const cached = cache.get(actorUserId);
    if (cached) return cached;
    const held = new Set(assignments.filter((a) => a.userId === actorUserId).map((a) => a.positionId));
    const result = new Set<string>();
    if (held.size > 0) {
      for (const assignment of assignments) {
        if (assignment.userId === actorUserId || result.has(assignment.userId)) continue;
        const seen = new Set<string>([assignment.positionId]);
        let cursor = assignment.overrideId ?? reportsTo.get(assignment.positionId);
        let depth = 0;
        while (cursor && !seen.has(cursor) && depth++ < MAX_REPORT_CHAIN_DEPTH) {
          if (held.has(cursor)) {
            result.add(assignment.userId);
            break;
          }
          seen.add(cursor);
          cursor = reportsTo.get(cursor);
        }
      }
    }
    cache.set(actorUserId, result);
    return result;
  };

  return { units, members, reportsOf };
}
