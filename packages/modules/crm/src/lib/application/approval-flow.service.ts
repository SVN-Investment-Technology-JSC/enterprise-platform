import { randomUUID } from 'node:crypto';
import {
  APPROVAL_FLOW_KIND_LABELS,
  APPROVAL_FLOW_LIMITS,
  APPROVAL_FLOW_STATUSES,
  APPROVER_TYPES,
  approvalFlowField,
  countApprovalSteps,
  defaultApprovalFlowName,
  isApprovalFlowKind,
  validateApprovalFlowSpec,
  type ApprovalFlow,
  type ApprovalFlowApprover,
  type ApprovalFlowBranch,
  type ApprovalFlowCondition,
  type ApprovalFlowConditionGroup,
  type ApprovalFlowDecisionNode,
  type ApprovalFlowFallback,
  type ApprovalFlowHistoryEntry,
  type ApprovalFlowKind,
  type ApprovalFlowNode,
  type ApprovalFlowOptions,
  type ApprovalFlowSpec,
  type ApprovalFlowStatus,
  type ApprovalFlowStepNode,
  type ApprovalFlowSummary,
  type QuoteApprovalSettings,
  type SaveApprovalFlowRequest,
} from '@enterprise-platform/contracts-crm';
import { ApprovalFlowCompileError, compileApprovalFlow } from '../domain/approval-flow-compile.js';
import { CrmConflictError, CrmForbiddenError, CrmNotFoundError, CrmValidationError } from '../domain/crm.error.js';
import { isUuid } from '../domain/fields.js';
import type { CrmActor } from './crm-actor.js';
import type { OrganizationDirectory } from './organization-scope.port.js';
import type { ApprovalFlowStore, StoredApprovalFlow } from './approval-flow.port.js';
import type { PeopleDirectory } from './sales-store.port.js';
import type { ProcedureClient } from './quote-store.port.js';

const HISTORY_MAX = 50;
const PREVIOUS_DEFINITIONS_MAX = 20;

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const nodeId = (value: unknown): string => {
  const id = text(value, 40);
  return /^[A-Za-z0-9_-]{1,40}$/.test(id) ? id : randomUUID();
};

// ---------------------------------------------------------------------------
// Chuẩn hoá đầu vào (không bắt buộc đầy đủ: bản đang soạn dở vẫn lưu được; đủ hay chưa do `problems` báo)
// ---------------------------------------------------------------------------

function normalizeFallback(raw: unknown): ApprovalFlowFallback | undefined {
  const source = (raw ?? {}) as Record<string, unknown>;
  const type = source['type'];
  const id = text(source['id'], 64);
  if ((type !== 'user' && type !== 'position' && type !== 'unit') || !id) return undefined;
  return { type, id, label: text(source['label'], 160) || id };
}

function normalizeApprover(raw: unknown): ApprovalFlowApprover | null {
  const source = (raw ?? {}) as Record<string, unknown>;
  const type = APPROVER_TYPES.find((value) => value === source['type']);
  if (!type) return null;
  const fallback = type === 'manager' ? normalizeFallback(source['fallback']) : undefined;
  return {
    type,
    ...(type === 'manager' ? {} : { id: text(source['id'], 64) }),
    label: text(source['label'], 160) || (type === 'manager' ? 'Quản lý trực tiếp của người lập' : ''),
    ...(fallback ? { fallback } : {}),
  };
}

function normalizeStep(raw: unknown): ApprovalFlowStepNode {
  const source = (raw ?? {}) as Record<string, unknown>;
  const approvers = (Array.isArray(source['approvers']) ? source['approvers'] : [])
    .slice(0, APPROVAL_FLOW_LIMITS.approversPerStep + 1)
    .map(normalizeApprover)
    .filter((approver): approver is ApprovalFlowApprover => approver !== null);
  return {
    type: 'step',
    id: nodeId(source['id']),
    name: text(source['name'], 120),
    approvers,
    mode: source['mode'] === 'all' ? 'all' : 'any',
  };
}

function normalizeCondition(kind: ApprovalFlowKind, raw: unknown): ApprovalFlowCondition {
  const source = (raw ?? {}) as Record<string, unknown>;
  const field = text(source['field'], 60);
  const def = approvalFlowField(kind, field);
  const op = text(source['op'], 20) as ApprovalFlowCondition['op'];
  let value: ApprovalFlowCondition['value'];
  const rawValue = source['value'];
  if (def?.type === 'money' || def?.type === 'number') {
    value = rawValue === '' || rawValue === null || rawValue === undefined ? undefined : Number(rawValue);
    if (typeof value === 'number' && !Number.isFinite(value)) value = undefined;
  } else if (def?.type === 'boolean') {
    value = typeof rawValue === 'boolean' ? rawValue : undefined;
  } else if (def?.type === 'org' || Array.isArray(rawValue)) {
    value = (Array.isArray(rawValue) ? rawValue : []).map((item) => text(item, 64)).filter(Boolean).slice(0, 200);
  } else if (typeof rawValue === 'string' && rawValue) {
    value = rawValue.slice(0, 64);
  }
  const valueTo = source['valueTo'] === '' || source['valueTo'] == null ? undefined : Number(source['valueTo']);
  const labelsSource = (source['valueLabels'] ?? {}) as Record<string, unknown>;
  const valueLabels = Object.fromEntries(
    Object.entries(labelsSource)
      .slice(0, 200)
      .map(([key, label]) => [key.slice(0, 64), text(label, 160)] as const)
      .filter(([, label]) => label),
  );
  return {
    id: nodeId(source['id']),
    field,
    op,
    ...(value !== undefined ? { value } : {}),
    ...(valueTo !== undefined && Number.isFinite(valueTo) ? { valueTo } : {}),
    ...(Object.keys(valueLabels).length ? { valueLabels } : {}),
  };
}

function normalizeGroup(kind: ApprovalFlowKind, raw: unknown): ApprovalFlowConditionGroup {
  const source = (raw ?? {}) as Record<string, unknown>;
  return {
    id: nodeId(source['id']),
    conditions: (Array.isArray(source['conditions']) ? source['conditions'] : [])
      .slice(0, APPROVAL_FLOW_LIMITS.conditions + 1)
      .map((condition) => normalizeCondition(kind, condition)),
  };
}

function normalizeBranch(kind: ApprovalFlowKind, raw: unknown): ApprovalFlowBranch {
  const source = (raw ?? {}) as Record<string, unknown>;
  let groups: unknown[];
  if (Array.isArray(source['groups'])) groups = source['groups'];
  else {
    // Dạng cũ (một danh sách điều kiện kèm VÀ/HOẶC): VÀ là một nhóm, HOẶC là mỗi điều kiện một nhóm.
    const legacy = Array.isArray(source['conditions']) ? source['conditions'] : [];
    groups = source['match'] === 'any' ? legacy.map((condition) => ({ conditions: [condition] })) : legacy.length ? [{ conditions: legacy }] : [];
  }
  const steps = (Array.isArray(source['steps']) ? source['steps'] : []).slice(0, APPROVAL_FLOW_LIMITS.stepsPerBranch + 1).map(normalizeStep);
  return {
    id: nodeId(source['id']),
    name: text(source['name'], 120),
    groups: groups.slice(0, APPROVAL_FLOW_LIMITS.groups + 1).map((group) => normalizeGroup(kind, group)),
    steps,
  };
}

/** Giữ đúng các trường biết và cắt theo giới hạn; id nút lạ được cấp lại. Không ném lỗi vì thiếu: xem `problemsOf`. */
export function normalizeApprovalFlowSpec(kind: ApprovalFlowKind, raw: unknown): ApprovalFlowSpec {
  const source = (raw ?? {}) as { nodes?: unknown };
  const nodes: ApprovalFlowNode[] = [];
  for (const entry of (Array.isArray(source.nodes) ? source.nodes : []).slice(0, APPROVAL_FLOW_LIMITS.nodes + 1)) {
    const node = (entry ?? {}) as Record<string, unknown>;
    if (node['type'] === 'step') nodes.push(normalizeStep(node));
    else if (node['type'] === 'decision') {
      const decision: ApprovalFlowDecisionNode = {
        type: 'decision',
        id: nodeId(node['id']),
        branches: (Array.isArray(node['branches']) ? node['branches'] : []).slice(0, APPROVAL_FLOW_LIMITS.branches + 1).map((branch) => normalizeBranch(kind, branch)),
        otherwise: (Array.isArray(node['otherwise']) ? node['otherwise'] : [])
          .slice(0, APPROVAL_FLOW_LIMITS.stepsPerBranch + 1)
          .map(normalizeStep),
      };
      nodes.push(decision);
    }
  }
  return { nodes };
}

function problemsOf(flow: Pick<StoredApprovalFlow, 'kind' | 'name' | 'spec'>): string[] {
  return [
    ...(flow.name.trim() ? [] : ['Chưa đặt tên luồng.']),
    ...validateApprovalFlowSpec(flow.kind, flow.spec).map((issue) => issue.message),
  ];
}

function summaryOf(flow: StoredApprovalFlow): ApprovalFlowSummary {
  return {
    id: flow.id,
    kind: flow.kind,
    name: flow.name,
    status: flow.status,
    version: flow.version,
    showDiagram: flow.showDiagram,
    followerUserIds: flow.followerUserIds,
    stepCount: countApprovalSteps(flow.spec),
    updatedAt: flow.updatedAt,
    updatedBy: flow.updatedBy,
    problems: problemsOf(flow),
  };
}

function withProblems(flow: StoredApprovalFlow): ApprovalFlow {
  return { ...flow, problems: problemsOf(flow), stepCount: countApprovalSteps(flow.spec) };
}

/** JSON với khoá sắp xếp cố định: jsonb của Postgres trả khoá theo thứ tự khác lúc ghi nên so chuỗi thường sẽ lệch. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function sameSpec(left: ApprovalFlowSpec, right: ApprovalFlowSpec): boolean {
  return canonical(left) === canonical(right);
}

const requireRead = (actor: CrmActor) => {
  if (!actor.canReadApprovalFlow) throw new CrmForbiddenError('Bạn không có quyền xem Quy trình duyệt của Kinh doanh.');
};
const requireWrite = (actor: CrmActor) => {
  if (!actor.canWriteApprovalFlow) throw new CrmForbiddenError('Bạn không có quyền tạo hoặc sửa Quy trình duyệt của Kinh doanh.');
};
const requireActivate = (actor: CrmActor) => {
  if (!actor.canActivateApprovalFlow) throw new CrmForbiddenError('Bạn không có quyền kích hoạt hoặc tạm dừng Quy trình duyệt của Kinh doanh.');
};
const requireDelete = (actor: CrmActor) => {
  if (!actor.canDeleteApprovalFlow) throw new CrmForbiddenError('Bạn không có quyền xoá Quy trình duyệt của Kinh doanh.');
};

/**
 * Quy trình duyệt của Kinh doanh: danh sách và sơ đồ duyệt theo đối tượng (báo giá, đơn vượt hạn mức công nợ), cấu hình
 * ngay trong Kinh doanh. Luồng lưu ở `crm_schema.settings`; khi Hoạt động, sơ đồ được biên dịch và công bố thành một định
 * nghĩa ở module Quy trình (ẩn khỏi màn Quy trình) nên việc giao người duyệt, thông báo, duyệt trên web và điện thoại đều
 * do Quy trình đảm nhiệm. Mỗi đối tượng có tối đa một luồng Hoạt động; chưa có luồng nào thì giữ cách duyệt theo ngưỡng.
 *
 * Quyền: xem `crm.approval_flow.read`; tạo, sửa, nhân bản `.write`; kích hoạt, tạm dừng `.activate`; xoá `.delete`.
 * Sửa sơ đồ của luồng đang Hoạt động cần cả `.write` và `.activate` (đổi ngay người duyệt của các lần gửi sau).
 */
export class ApprovalFlowService {
  constructor(
    private readonly store: ApprovalFlowStore,
    private readonly procedures: ProcedureClient,
    private readonly people: PeopleDirectory,
    private readonly organization?: Pick<OrganizationDirectory, 'structure'>,
    private readonly lookups: {
      customerGroups?: (tenantId: string) => Promise<readonly { id: string; name: string }[]>;
      quoteTypes?: (tenantId: string) => Promise<readonly { id: string; name: string }[]>;
      quoteApprovalSettings?: (tenantId: string) => Promise<QuoteApprovalSettings>;
    } = {},
    private readonly now: () => Date = () => new Date(),
  ) {}

  async list(actor: CrmActor, kind?: unknown): Promise<ApprovalFlowSummary[]> {
    requireRead(actor);
    const flows = await this.store.list(actor.tenantId);
    return flows
      .filter((flow) => !kind || flow.kind === kind)
      .sort((left, right) => left.kind.localeCompare(right.kind) || (left.status === right.status ? right.updatedAt.localeCompare(left.updatedAt) : left.status === 'ACTIVE' ? -1 : 1))
      .map(summaryOf);
  }

  async get(actor: CrmActor, id: string): Promise<ApprovalFlow> {
    requireRead(actor);
    return withProblems(await this.require(actor.tenantId, id));
  }

  async options(actor: CrmActor): Promise<ApprovalFlowOptions> {
    requireRead(actor);
    const [people, structure, customerGroups, quoteTypes] = await Promise.all([
      this.people.people(actor.tenantId),
      this.organization?.structure(actor.tenantId).catch(() => undefined),
      this.lookups.customerGroups?.(actor.tenantId) ?? Promise.resolve([]),
      this.lookups.quoteTypes?.(actor.tenantId) ?? Promise.resolve([]),
    ]);
    return {
      people: people.map((person) => ({ id: person.userId, name: person.displayName })),
      positions: (structure?.positions ?? []).map((position) => ({ id: position.id, name: position.name, unitName: position.unitName, unitId: position.unitId })),
      units: (structure?.units ?? []).map((unit) => ({ id: unit.id, name: unit.name, parentId: unit.parentId })),
      customerGroups: customerGroups.map((group) => ({ id: group.id, name: group.name })),
      quoteTypes: quoteTypes.map((type) => ({ id: type.id, name: type.name })),
    };
  }

  async create(actor: CrmActor, request: SaveApprovalFlowRequest): Promise<ApprovalFlow> {
    requireWrite(actor);
    if (!isApprovalFlowKind(request?.kind)) throw new CrmValidationError('INVALID_KIND', 'Vui lòng chọn đối tượng của luồng duyệt.');
    const kind = request.kind;
    const now = this.now().toISOString();
    const flow: StoredApprovalFlow = this.build(
      {
        id: randomUUID(),
        kind,
        name: text(request.name, APPROVAL_FLOW_LIMITS.name) || defaultApprovalFlowName(kind),
        description: text(request.description, 500),
        status: 'PAUSED',
        version: 1,
        showDiagram: request.showDiagram !== false,
        followerUserIds: await this.followers(actor.tenantId, request.followerUserIds),
        spec: normalizeApprovalFlowSpec(kind, request.spec),
        createdAt: now,
        createdBy: actor.userId,
        updatedAt: now,
        updatedBy: actor.userId,
        definitionId: null,
        history: [],
      },
      { at: now, by: actor.userId, action: 'created', version: 1 },
    );
    await this.store.saveMany(actor.tenantId, [flow], actor.userId);
    return withProblems(flow);
  }

  async update(actor: CrmActor, id: string, request: SaveApprovalFlowRequest): Promise<ApprovalFlow> {
    requireWrite(actor);
    const current = await this.require(actor.tenantId, id);
    if (request?.expectedVersion !== undefined && request.expectedVersion !== current.version) {
      throw new CrmConflictError('FLOW_CHANGED', 'Luồng vừa được người khác sửa. Vui lòng tải lại rồi sửa tiếp.');
    }
    const spec = normalizeApprovalFlowSpec(current.kind, request?.spec ?? current.spec);
    const specChanged = !sameSpec(spec, current.spec);
    if (specChanged && current.status === 'ACTIVE') requireActivate(actor);
    const now = this.now().toISOString();
    const version = specChanged ? current.version + 1 : current.version;
    let next: StoredApprovalFlow = this.build(
      {
        ...current,
        name: text(request?.name, APPROVAL_FLOW_LIMITS.name) || current.name,
        description: request?.description === undefined ? current.description : text(request.description, 500),
        showDiagram: request?.showDiagram === undefined ? current.showDiagram : request.showDiagram !== false,
        followerUserIds: request?.followerUserIds === undefined ? current.followerUserIds : await this.followers(actor.tenantId, request.followerUserIds),
        spec,
        version,
        updatedAt: now,
        updatedBy: actor.userId,
      },
      { at: now, by: actor.userId, action: specChanged ? 'saved' : 'settings', version },
    );
    // Luồng đang Hoạt động: công bố định nghĩa mới trước khi lưu, lỗi (sơ đồ thiếu, Quy trình từ chối) thì giữ nguyên bản cũ.
    if (specChanged && current.status === 'ACTIVE') {
      this.assertReady(next);
      next = this.withDefinition(next, await this.publish(actor.tenantId, next));
    }
    await this.store.saveMany(actor.tenantId, [next], actor.userId);
    return withProblems(next);
  }

  /** Kích hoạt (luồng cùng đối tượng đang Hoạt động sẽ Tạm dừng) hoặc tạm dừng. Hồ sơ đang duyệt vẫn chạy theo bản cũ. */
  async setStatus(actor: CrmActor, id: string, status: unknown): Promise<ApprovalFlow> {
    requireActivate(actor);
    const target = APPROVAL_FLOW_STATUSES.find((value) => value === status) as ApprovalFlowStatus | undefined;
    if (!target) throw new CrmValidationError('INVALID_STATUS', 'Trạng thái không hợp lệ.');
    const current = await this.require(actor.tenantId, id);
    if (current.status === target) return withProblems(current);
    const now = this.now().toISOString();
    if (target === 'PAUSED') {
      const paused = this.build({ ...current, status: 'PAUSED', updatedAt: now, updatedBy: actor.userId }, { at: now, by: actor.userId, action: 'paused', version: current.version });
      await this.store.saveMany(actor.tenantId, [paused], actor.userId);
      return withProblems(paused);
    }
    this.assertReady(current);
    const published = this.withDefinition(current, await this.publish(actor.tenantId, current));
    const activated = this.build({ ...published, status: 'ACTIVE', updatedAt: now, updatedBy: actor.userId }, { at: now, by: actor.userId, action: 'activated', version: current.version });
    const others = (await this.store.list(actor.tenantId))
      .filter((flow) => flow.kind === current.kind && flow.id !== current.id && flow.status === 'ACTIVE')
      .map((flow) => this.build({ ...flow, status: 'PAUSED', updatedAt: now, updatedBy: actor.userId }, { at: now, by: actor.userId, action: 'paused', version: flow.version, note: `Tạm dừng vì “${activated.name}” được kích hoạt.` }));
    await this.store.saveMany(actor.tenantId, [...others, activated], actor.userId);
    return withProblems(activated);
  }

  async clone(actor: CrmActor, id: string): Promise<ApprovalFlow> {
    requireWrite(actor);
    const source = await this.require(actor.tenantId, id);
    const now = this.now().toISOString();
    const copy = this.build(
      {
        ...source,
        id: randomUUID(),
        name: `${source.name} (bản sao)`.slice(0, APPROVAL_FLOW_LIMITS.name),
        status: 'PAUSED',
        version: 1,
        createdAt: now,
        createdBy: actor.userId,
        updatedAt: now,
        updatedBy: actor.userId,
        definitionId: null,
        previousDefinitionIds: [],
        history: [],
      },
      { at: now, by: actor.userId, action: 'cloned', version: 1, note: `Nhân bản từ “${source.name}”.` },
    );
    await this.store.saveMany(actor.tenantId, [copy], actor.userId);
    return withProblems(copy);
  }

  async remove(actor: CrmActor, id: string): Promise<void> {
    requireDelete(actor);
    const current = await this.require(actor.tenantId, id);
    if (current.status === 'ACTIVE') {
      throw new CrmConflictError('FLOW_ACTIVE', 'Luồng đang Hoạt động. Hãy tạm dừng trước khi xoá.');
    }
    await this.store.remove(actor.tenantId, id);
  }

  /**
   * Luồng mẫu theo cách duyệt hiện tại (Tạm dừng, chưa có người duyệt): chuyển ngưỡng duyệt đang chạy thành điều kiện để
   * quản trị chọn người duyệt rồi kích hoạt. Báo giá: nhánh "Vượt ngưỡng duyệt hiện hành" (hạn mức chiết khấu theo vai trò,
   * biên tối thiểu, ghi đè giá, thiếu giá vốn) đi qua quản lý trực tiếp; còn lại duyệt thẳng như cũ.
   */
  async createFromCurrentPolicy(actor: CrmActor, kind: unknown): Promise<ApprovalFlow> {
    requireWrite(actor);
    if (!isApprovalFlowKind(kind)) throw new CrmValidationError('INVALID_KIND', 'Vui lòng chọn đối tượng của luồng duyệt.');
    const manager: ApprovalFlowApprover = { type: 'manager', label: 'Quản lý trực tiếp của người lập' };
    const step = (id: string, name: string): ApprovalFlowStepNode => ({ type: 'step', id, name, approvers: [manager], mode: 'any' });
    let spec: ApprovalFlowSpec;
    let name: string;
    if (kind === 'QUOTE') {
      const settings = await this.lookups.quoteApprovalSettings?.(actor.tenantId);
      const limits = settings
        ? `biên lợi nhuận dưới ${settings.minMarginPercent}%, chiết khấu vượt hạn mức theo vai trò`
        : 'biên lợi nhuận thấp, chiết khấu vượt hạn mức';
      name = 'Theo ngưỡng duyệt hiện hành';
      spec = {
        nodes: [
          {
            type: 'decision',
            id: 'd1',
            branches: [
              {
                id: 'b1',
                name: `Vượt ngưỡng duyệt (${limits}, ghi đè giá, thiếu giá vốn${settings?.requireApprovalForFreeLines ? ', dòng tự do' : ''})`.slice(0, 120),
                groups: [{ id: 'g1', conditions: [{ id: 'c1', field: 'vuot_nguong_chinh_sach', op: 'is', value: true }] }],
                steps: [step('s1', 'Quản lý duyệt')],
              },
            ],
            otherwise: [],
          },
        ],
      };
    } else if (kind === 'ORDER_CREDIT') {
      name = 'Duyệt vượt hạn mức công nợ';
      spec = { nodes: [step('s1', 'Quản lý duyệt vượt hạn mức')] };
    } else {
      // Hợp đồng, đơn bán chưa có cách duyệt cũ: luồng mẫu một bước do quản lý trực tiếp duyệt.
      name = `Duyệt ${APPROVAL_FLOW_KIND_LABELS[kind].toLowerCase()}`;
      spec = { nodes: [step('s1', 'Quản lý duyệt')] };
    }
    return this.create(actor, { kind, name, spec });
  }

  // -------------------------------------------------------------------------

  private async require(tenantId: string, id: string): Promise<StoredApprovalFlow> {
    const flow = isUuid(id) ? await this.store.get(tenantId, id.toLowerCase()) : undefined;
    if (!flow) throw new CrmNotFoundError('Không tìm thấy luồng duyệt.');
    return flow;
  }

  private build(flow: StoredApprovalFlow, entry: ApprovalFlowHistoryEntry): StoredApprovalFlow {
    return { ...flow, history: [entry, ...(flow.history ?? [])].slice(0, HISTORY_MAX) };
  }

  private async followers(tenantId: string, raw: unknown): Promise<string[]> {
    const ids = [...new Set((Array.isArray(raw) ? raw : []).filter((id): id is string => typeof id === 'string' && isUuid(id)).map((id) => id.toLowerCase()))];
    if (ids.length > APPROVAL_FLOW_LIMITS.followers) {
      throw new CrmValidationError('TOO_MANY_FOLLOWERS', `Tối đa ${APPROVAL_FLOW_LIMITS.followers} người theo dõi.`);
    }
    if (!ids.length) return [];
    const known = new Set((await this.people.people(tenantId)).map((person) => person.userId));
    return ids.filter((id) => known.has(id));
  }

  private assertReady(flow: StoredApprovalFlow): void {
    const problems = problemsOf(flow);
    if (problems.length) {
      throw new CrmValidationError('FLOW_INVALID', `Chưa dùng được luồng này: ${problems[0]}`, { problems });
    }
  }

  /** Biên dịch và công bố định nghĩa ở Quy trình; trả mã định nghĩa. */
  private async publish(tenantId: string, flow: StoredApprovalFlow): Promise<string> {
    if (!this.procedures.createManagedDefinition) {
      throw new CrmConflictError('PROCEDURE_UNAVAILABLE', 'Chưa kết nối được Quy trình để công bố luồng duyệt.');
    }
    let compiled;
    try {
      compiled = compileApprovalFlow({ flowId: flow.id, kind: flow.kind, name: flow.name || APPROVAL_FLOW_KIND_LABELS[flow.kind], version: flow.version, spec: flow.spec });
    } catch (error) {
      if (error instanceof ApprovalFlowCompileError) throw new CrmValidationError('FLOW_TOO_COMPLEX', error.message);
      throw error;
    }
    const definition = await this.procedures.createManagedDefinition(tenantId, {
      source: 'crm',
      ref: flow.id,
      version: flow.version,
      definition: compiled,
    });
    return definition.id;
  }

  private withDefinition(flow: StoredApprovalFlow, definitionId: string): StoredApprovalFlow {
    if (flow.definitionId === definitionId) return flow;
    const previous = [...(flow.definitionId ? [flow.definitionId] : []), ...(flow.previousDefinitionIds ?? [])];
    return { ...flow, definitionId, previousDefinitionIds: [...new Set(previous)].slice(0, PREVIOUS_DEFINITIONS_MAX) };
  }
}
