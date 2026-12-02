import type {
  ProcedureDefinition,
  ProcedureInstance,
  ProcedureRaciAssignment,
  ProcedureSettingsEntry,
  ProcedureStepDefinition,
} from '@enterprise-platform/contracts-procedure-engine';
import type {
  ProcedureHistoryFilter,
  ProcedureHistoryRows,
  ProcedureStore,
  ProcedureTenantState,
  ProcedureTransactionContext,
} from '../application/procedure-store.port.js';

export class InMemoryProcedureStore implements ProcedureStore {
  private readonly states = new Map<string, ProcedureTenantState>();
  private readonly queues = new Map<string, Promise<void>>();

  private readonly settings = new Map<string, Map<string, ProcedureSettingsEntry<unknown>>>();

  /** Hồ sơ lịch sử (chỉ xem) theo tenant: nằm ngoài state như bản Postgres. */
  private readonly history = new Map<string, ProcedureInstance[]>();

  /** Nạp hồ sơ lịch sử cho test (bản Postgres đọc từ bảng do lần nhập 1Office ghi). */
  seedHistory(tenantId: string, instances: readonly ProcedureInstance[]): void {
    this.history.set(tenantId, [...(this.history.get(tenantId) ?? []), ...structuredClone(instances)]);
  }

  async listHistory(tenantId: string, filter: ProcedureHistoryFilter): Promise<ProcedureHistoryRows> {
    // Cùng luật với bản Postgres: người khởi tạo, hoặc có tên (chủ thể user, vai khác S) ở một bước.
    const visible = (this.history.get(tenantId) ?? []).filter(
      (item) =>
        !filter.participantId ||
        item.initiatedBy === filter.participantId ||
        item.steps.some((step) =>
          step.assignments.some(
            (entry) => entry.role !== 'S' && entry.subjectType === 'user' && entry.subjectId === filter.participantId,
          ),
        ),
    );
    const needle = filter.query?.trim().toLowerCase();
    const matched = visible
      .filter((item) => !filter.status || item.status === filter.status)
      .filter((item) => !needle || [item.code, item.title, item.definitionName].some((text) => text.toLowerCase().includes(needle)))
      .filter((item) => !filter.startedFrom || item.startedAt >= filter.startedFrom)
      .filter((item) => !filter.startedBefore || item.startedAt < filter.startedBefore)
      .sort((left, right) => (filter.sort === 'oldest' ? 1 : -1) * left.startedAt.localeCompare(right.startedAt));
    return {
      items: structuredClone(matched.slice(filter.offset, filter.offset + filter.limit)),
      total: matched.length,
      counts: {
        running: visible.filter((item) => item.status === 'running').length,
        completed: visible.filter((item) => item.status === 'completed').length,
        cancelled: visible.filter((item) => item.status === 'cancelled').length,
        total: visible.length,
      },
    };
  }

  async readHistoryInstance(tenantId: string, instanceId: string): Promise<ProcedureInstance | undefined> {
    const found = (this.history.get(tenantId) ?? []).find((item) => item.id === instanceId);
    return found ? structuredClone(found) : undefined;
  }

  async listSettings(tenantId: string): Promise<ProcedureSettingsEntry<unknown>[]> {
    return [...(this.settings.get(tenantId)?.values() ?? [])];
  }

  async putSetting(
    tenantId: string,
    key: string,
    value: unknown,
    updatedBy: string,
    expectedVersion?: number,
  ): Promise<ProcedureSettingsEntry<unknown> | undefined> {
    const bucket = this.settings.get(tenantId) ?? new Map<string, ProcedureSettingsEntry<unknown>>();
    const current = bucket.get(key);
    // Cùng luật với bản Postgres: dòng đã có mà version lệch thì không ghi.
    if (current && expectedVersion !== undefined && current.version !== expectedVersion) {
      return undefined;
    }
    const saved: ProcedureSettingsEntry<unknown> = {
      key,
      value,
      version: (current?.version ?? 0) + 1,
      updatedAt: new Date().toISOString(),
      updatedBy,
    };
    bucket.set(key, saved);
    this.settings.set(tenantId, bucket);
    return saved;
  }

  async read(tenantId: string): Promise<ProcedureTenantState> {
    await (this.queues.get(tenantId) ?? Promise.resolve());
    return structuredClone(this.ensureState(tenantId));
  }

  async transaction<TValue>(
    tenantId: string,
    operation: (state: ProcedureTenantState, context: ProcedureTransactionContext) => Promise<TValue> | TValue,
  ): Promise<TValue> {
    const previous = this.queues.get(tenantId) ?? Promise.resolve();
    const run = previous.then(async () => {
      const working = structuredClone(this.ensureState(tenantId));
      const result = await operation(working, {});
      this.states.set(tenantId, working);
      return structuredClone(result);
    });
    this.queues.set(
      tenantId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  private ensureState(tenantId: string): ProcedureTenantState {
    const existing = this.states.get(tenantId);
    if (existing) return existing;
    const state = seedTenantState();
    this.states.set(tenantId, state);
    return state;
  }
}

function assignment(
  id: string,
  role: ProcedureRaciAssignment['role'],
): ProcedureRaciAssignment {
  return {
    id,
    role,
    subjectType: 'user',
    subjectId: 'user-superadmin',
    subjectLabel: 'Quản trị hệ thống',
    ...(role === 'E' ? { eTaskSource: 'manual' as const } : {}),
  };
}

function step(
  id: string,
  key: string,
  order: number,
  name: string,
  roles: ProcedureRaciAssignment['role'][],
): ProcedureStepDefinition {
  return {
    id,
    key,
    order,
    name,
    assignments: roles.map((role, index) =>
      assignment(`${id}-assignment-${index + 1}`, role),
    ),
  };
}

function seedTenantState(): ProcedureTenantState {
  const now = new Date().toISOString();
  const definitions: ProcedureDefinition[] = [
    {
      id: 'definition-purchase-request',
      code: 'PROC-PURCHASE',
      name: 'Đề nghị mua sắm thiết bị',
      description:
        'Luồng mẫu gồm đề xuất, kiểm tra và phê duyệt.',
      kind: 'process',
      status: 'published',
      versionNumber: 1,
      steps: [
        step('purchase-step-request', 'REQUEST', 1, 'Lập đề nghị', ['S', 'R']),
        step('purchase-step-review', 'REVIEW', 2, 'Kiểm tra hồ sơ', ['C']),
        step('purchase-step-approve', 'APPROVE', 3, 'Phê duyệt cuối', [
          'A',
          'I',
        ]),
      ],
      createdAt: now,
      updatedAt: now,
      publishedAt: now,
    },
    {
      id: 'definition-maintenance-execution',
      code: 'PROC-MAINTENANCE',
      name: 'Luồng thực thi bảo trì',
      description:
        'Bản nháp minh họa liên kết Procedure với dữ liệu thiết bị thuộc Platform.',
      kind: 'maintenance_linked',
      status: 'draft',
      versionNumber: 0,
      steps: [
        step('maintenance-step-prepare', 'PREPARE', 1, 'Chuẩn bị công việc', [
          'R',
        ]),
        step('maintenance-step-execute', 'EXECUTE', 2, 'Thực hiện bảo trì', [
          'E',
          'C',
        ]),
      ],
      createdAt: now,
      updatedAt: now,
    },
  ];
  return { definitions, instances: [], idempotency: {} };
}
