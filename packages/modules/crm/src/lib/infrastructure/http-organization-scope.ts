import type { CrmPerson } from '@enterprise-platform/contracts-crm';
import { Logger } from '@nestjs/common';
import type { OrganizationDirectory, OrganizationStructure, ReportingLineReader } from '../application/organization-scope.port.js';
import type { PeopleDirectory } from '../application/sales-store.port.js';
import { CrmOrganizationUnavailableError } from '../domain/crm.error.js';
import type {
  ReportingAssignment,
  ReportingLineSnapshot,
  ReportingPosition,
} from '../domain/reporting-line.js';

/** Cơ cấu tổ chức đổi chậm; đọc lại sau mỗi phút như Hệ dùng chung và Workspace. */
const CACHE_TTL_MS = 60_000;
/** Tenant Core lỗi mà còn bản cũ thì dùng bản cũ, 15 giây sau mới hỏi lại. */
const RETRY_AFTER_MS = 15_000;
const TIMEOUT_MS = 5_000;

/**
 * Đọc quan hệ "Báo cáo cho" từ organization context của Tenant Core — cùng
 * endpoint, cùng biến môi trường và `x-service-token` với Hệ dùng chung, Quy
 * trình, Workspace.
 *
 * Payload đọc như `unknown` và chỉ lấy vài trường cần: Tenant Core thêm trường
 * thì ở đây không vỡ. Không đọc được thì dùng bản cũ nếu còn; chưa có bản nào
 * thì ném 503, vì đoán phạm vi (rộng hơn hay hẹp hơn) đều sai.
 */
export class HttpOrganizationScope implements ReportingLineReader, PeopleDirectory, OrganizationDirectory {
  private readonly cache = new Map<
    string,
    {
      expiresAt: number;
      snapshot: ReportingLineSnapshot;
      people: CrmPerson[];
      formerPeople: CrmPerson[];
      structure: OrganizationStructure;
      emails: ReadonlyMap<string, string>;
    }
  >();
  private readonly logger = new Logger(HttpOrganizationScope.name);

  constructor(
    private readonly root: string = process.env['TENANT_CORE_ORGANIZATION_CONTEXT_URL'] ??
      'http://localhost:3333/api/platform/internal/v1/organization-contexts',
    private readonly serviceToken: string = process.env['INTERNAL_SERVICE_TOKEN'] ?? '',
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
    private readonly now: () => number = Date.now,
  ) {}

  async snapshot(tenantId: string): Promise<ReportingLineSnapshot> {
    return (await this.load(tenantId)).snapshot;
  }

  /** Đơn vị, chức danh và đơn vị của từng người, từ cùng payload và cùng bản cache. */
  async structure(tenantId: string): Promise<OrganizationStructure> {
    return (await this.load(tenantId)).structure;
  }

  /** Danh bạ (id, tên) từ cùng payload và cùng bản cache với quan hệ "Báo cáo cho". */
  async people(tenantId: string): Promise<CrmPerson[]> {
    return (await this.load(tenantId)).people;
  }

  /** Người đã nghỉ, chỉ để tra tên; cùng payload và cùng bản cache. */
  async formerPeople(tenantId: string): Promise<CrmPerson[]> {
    return (await this.load(tenantId)).formerPeople;
  }

  /** Người đang làm theo email (chữ thường), để khớp người từ hệ ngoài; cùng payload và cùng bản cache. */
  async userIdsByEmail(tenantId: string): Promise<ReadonlyMap<string, string>> {
    return (await this.load(tenantId)).emails;
  }

  private async load(
    tenantId: string,
  ): Promise<{
    snapshot: ReportingLineSnapshot;
    people: CrmPerson[];
    formerPeople: CrmPerson[];
    structure: OrganizationStructure;
    emails: ReadonlyMap<string, string>;
  }> {
    const cached = this.cache.get(tenantId);
    if (cached && cached.expiresAt > this.now()) return cached;
    try {
      const response = await this.fetcher(`${this.root}/${encodeURIComponent(tenantId)}`, {
        headers: { 'x-service-token': this.serviceToken },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Tenant Core organization context returned ${response.status}.`);
      const payload: unknown = await response.json();
      const people = parsePeople(payload);
      const entry = {
        expiresAt: this.now() + CACHE_TTL_MS,
        snapshot: parseReportingLines(payload),
        people,
        formerPeople: parseFormerPeople(payload, people),
        structure: parseOrganizationStructure(payload),
        emails: parseMemberEmails(payload),
      };
      this.cache.set(tenantId, entry);
      return entry;
    } catch (error) {
      this.logger.warn(
        `Không đọc được cơ cấu tổ chức của tenant ${tenantId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (!cached) throw new CrmOrganizationUnavailableError();
      const stale = { ...cached, expiresAt: this.now() + RETRY_AFTER_MS };
      this.cache.set(tenantId, stale);
      return stale;
    }
  }
}

/**
 * Quan hệ "Báo cáo cho" từ payload organization context.
 *
 * `units` chứa mọi node, kể cả chức danh; `positions` (nếu có) ghi đè cho cùng
 * id, như HRM. `members[]` là phân công: node được bổ nhiệm lấy `positionId`,
 * dữ liệu cũ không có thì lấy `unitId`.
 */
export function parseReportingLines(payload: unknown): ReportingLineSnapshot {
  const root = asRecord(payload);
  const byId = new Map<string, ReportingPosition>();
  for (const key of ['units', 'positions']) {
    const list = Array.isArray(root?.[key]) ? (root[key] as unknown[]) : [];
    for (const entry of list) {
      const node = asRecord(entry);
      const id = text(node?.['id']);
      if (!id) continue;
      byId.set(id, { id, reportsToPositionId: text(node?.['reportsToPositionId']) ?? null });
    }
  }

  const members = Array.isArray(root?.['members']) ? (root['members'] as unknown[]) : [];
  const assignments: ReportingAssignment[] = [];
  for (const entry of members) {
    const member = asRecord(entry);
    const userId = text(member?.['userId']);
    const positionId = text(member?.['positionId']) ?? text(member?.['unitId']);
    if (!userId || !positionId) continue;
    assignments.push({
      userId,
      positionId,
      reportsToOverrideId: text(member?.['reportsToPositionOverrideId']) ?? null,
    });
  }

  return { positions: [...byId.values()], assignments };
}

/**
 * Đơn vị, chức danh và đơn vị trực tiếp của từng người. `units` chứa mọi node (đơn vị lẫn chức danh, phân biệt bằng
 * `typeCategory`); `positions` (nếu có) bổ sung chức danh kèm `unitId`.
 */
export function parseOrganizationStructure(payload: unknown): OrganizationStructure {
  const root = asRecord(payload);
  const list = (key: string) => (Array.isArray(root?.[key]) ? (root[key] as unknown[]) : []).map(asRecord);
  const units = new Map<string, { id: string; name: string; parentId: string | null }>();
  const positions = new Map<string, { id: string; name: string; unitId: string | null }>();
  for (const node of list('units')) {
    const id = text(node?.['id']);
    if (!id) continue;
    const name = text(node?.['name']) ?? id;
    if (text(node?.['typeCategory']) === 'position') {
      positions.set(id, { id, name, unitId: text(node?.['parentId']) ?? null });
    } else {
      units.set(id, { id, name, parentId: text(node?.['parentId']) ?? null });
    }
  }
  for (const node of list('positions')) {
    const id = text(node?.['id']);
    if (!id || units.has(id)) continue;
    positions.set(id, { id, name: text(node?.['name']) ?? positions.get(id)?.name ?? id, unitId: text(node?.['unitId']) ?? positions.get(id)?.unitId ?? null });
  }
  const memberUnits = new Map<string, string>();
  const memberNodes = new Map<string, Set<string>>();
  const withAncestors = (unitId: string, into: Set<string>) => {
    let cursor: string | null | undefined = unitId;
    while (cursor && !into.has(cursor)) {
      into.add(cursor);
      cursor = units.get(cursor)?.parentId;
    }
  };
  for (const member of list('members')) {
    const userId = text(member?.['userId']);
    if (!userId) continue;
    const positionId = text(member?.['positionId']);
    const unitId = text(member?.['unitId']);
    const resolved = (positionId ? positions.get(positionId)?.unitId : undefined) ?? (unitId && units.has(unitId) ? unitId : undefined) ?? (unitId ? positions.get(unitId)?.unitId : undefined);
    if (resolved && !memberUnits.has(userId)) memberUnits.set(userId, resolved);
    const nodes = memberNodes.get(userId) ?? new Set<string>();
    if (positionId) nodes.add(positionId);
    if (resolved) withAncestors(resolved, nodes);
    memberNodes.set(userId, nodes);
  }
  return {
    units: [...units.values()],
    positions: [...positions.values()].map((position) => ({
      ...position,
      unitName: (position.unitId && units.get(position.unitId)?.name) || '',
    })),
    memberUnits,
    memberNodes: new Map([...memberNodes].map(([userId, nodes]) => [userId, [...nodes]])),
  };
}

/** Email (chữ thường) → userId của người đang làm (`members`, `otherMembers`); email trùng thì lấy người đầu. */
export function parseMemberEmails(payload: unknown): Map<string, string> {
  const root = asRecord(payload);
  const emails = new Map<string, string>();
  for (const key of ['members', 'otherMembers']) {
    const entries = Array.isArray(root?.[key]) ? (root[key] as unknown[]) : [];
    for (const entry of entries) {
      const member = asRecord(entry);
      const userId = text(member?.['userId']);
      const email = text(member?.['email'])?.toLowerCase();
      if (userId && email && !emails.has(email)) emails.set(email, userId);
    }
  }
  return emails;
}

/** Người trong tổ chức: một dòng mỗi `userId` (một người có thể có nhiều phân công), sắp theo tên. */
export function parsePeople(payload: unknown): CrmPerson[] {
  const root = asRecord(payload);
  const members = Array.isArray(root?.['members']) ? (root['members'] as unknown[]) : [];
  const people = new Map<string, CrmPerson>();
  for (const entry of members) {
    const member = asRecord(entry);
    const userId = text(member?.['userId']);
    if (!userId || people.has(userId)) continue;
    people.set(userId, { userId, displayName: text(member?.['displayName']) ?? text(member?.['email']) ?? userId });
  }
  // Người đang làm nhưng chưa xếp vào sơ đồ tổ chức (tenant chưa dựng sơ đồ, tài khoản quản trị): vẫn hiện tên và
  // chọn được, thay vì "Người dùng khác". Tenant Core bản cũ không có trường này.
  const others = Array.isArray(root?.['otherMembers']) ? (root['otherMembers'] as unknown[]) : [];
  for (const entry of others) {
    const member = asRecord(entry);
    const userId = text(member?.['userId']);
    if (!userId || people.has(userId)) continue;
    const displayName = text(member?.['displayName']) ?? text(member?.['email']);
    if (displayName) people.set(userId, { userId, displayName });
  }
  return [...people.values()].sort((left, right) => left.displayName.localeCompare(right.displayName, 'vi'));
}

/**
 * Người đã nghỉ từ `formerMembers` (tài khoản khoá, còn liên kết nhân viên): `inactive: true`, chỉ để
 * tra tên. Không gộp vào `parsePeople`, vì danh sách đó dùng để chọn và kiểm tra người. Id đã có trong
 * `people` thì bỏ.
 */
export function parseFormerPeople(payload: unknown, people: readonly CrmPerson[] = []): CrmPerson[] {
  const root = asRecord(payload);
  const entries = Array.isArray(root?.['formerMembers']) ? (root['formerMembers'] as unknown[]) : [];
  const active = new Set(people.map((person) => person.userId));
  const former = new Map<string, CrmPerson>();
  for (const entry of entries) {
    const member = asRecord(entry);
    const userId = text(member?.['userId']);
    const displayName = text(member?.['displayName']);
    if (!userId || !displayName || active.has(userId) || former.has(userId)) continue;
    former.set(userId, { userId, displayName, inactive: true });
  }
  return [...former.values()].sort((left, right) => left.displayName.localeCompare(right.displayName, 'vi'));
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
