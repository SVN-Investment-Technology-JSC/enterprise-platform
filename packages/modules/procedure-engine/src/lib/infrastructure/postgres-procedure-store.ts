import { PostgresPoolRegistry, TenantDatabaseRegistry, inTransaction } from '@enterprise-platform/adapter-database';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import {
  PROCEDURE_HISTORY_DEFINITION_CATEGORY,
  PROCEDURE_HISTORY_SOURCE_TYPE,
  type ProcedureDefinition,
  type ProcedureInstance,
  type ProcedureSettingsEntry,
} from '@enterprise-platform/contracts-procedure-engine';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { buildStepChangedPayload, instancesWithStepChange } from '../domain/procedure-progress.js';
import type {
  ProcedureHistoryFilter,
  ProcedureHistoryRows,
  ProcedureStore,
  ProcedureTenantState,
  ProcedureTransactionContext,
} from '../application/procedure-store.port.js';
import { procedureCommentSignals } from './procedure-comment-signals.js';
import { procedureInstanceSignals } from './procedure-instance-signals.js';
import { procedureNotificationEvents } from './procedure-notification-events.js';
import { workspaceLinkEvents } from '../domain/procedure-workspace-link.js';
import { financeStepEvents } from '../domain/procedure-finance-step.js';

function mapSettingsEntry(row: Record<string, unknown>): ProcedureSettingsEntry<unknown> {
  return {
    key: String(row.key),
    value: row.value,
    version: Number(row.version ?? 0),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : new Date(String(row.updated_at)).toISOString(),
    updatedBy: row.updated_by == null ? undefined : String(row.updated_by),
  };
}

interface StateRow { state: ProcedureTenantState }

/**
 * Hồ sơ lịch sử chuyển từ 1Office và quy trình giữ chúng nằm NGOÀI máy chạy quy trình: mọi câu đọc / so sánh / xoá
 * của state dưới đây đều lọc chúng ra ($1 của từng câu). Thiếu một chỗ lọc là hoặc nạp hàng nghìn snapshot vào mỗi
 * request, hoặc lần ghi lại toàn bộ (khi đổi quy trình) xoá mất lịch sử. Lịch sử chỉ đọc qua `listHistory` /
 * `readHistoryInstance`.
 */
const HISTORY_SOURCE = PROCEDURE_HISTORY_SOURCE_TYPE;
const HISTORY_CATEGORY = PROCEDURE_HISTORY_DEFINITION_CATEGORY;
const ENGINE_INSTANCE_IDS = 'SELECT id FROM procedure_schema.instances WHERE source_type IS DISTINCT FROM $1';
const ENGINE_VERSION_IDS = `SELECT v.id FROM procedure_schema.versions v
  JOIN procedure_schema.definitions d ON d.id=v.definition_id WHERE d.category IS DISTINCT FROM $1`;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Chữ người dùng gõ vào ILIKE: thoát %, _ và \ để tìm đúng chữ. */
const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

interface SnapshotRow<T> { snapshot: T }

export class PostgresProcedureStore implements ProcedureStore {
  constructor(
    private readonly references: TenantDatabaseRegistry,
    private readonly pools: PostgresPoolRegistry,
  ) {}

  async listSettings(tenantId: string): Promise<ProcedureSettingsEntry<unknown>[]> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const result = await pool.query(
      `SELECT key, value, version, updated_at, updated_by
         FROM procedure_schema.module_settings
        ORDER BY key`,
    );
    return result.rows.map(mapSettingsEntry);
  }

  async putSetting(
    tenantId: string,
    key: string,
    value: unknown,
    updatedBy: string,
    expectedVersion?: number,
  ): Promise<ProcedureSettingsEntry<unknown> | undefined> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    // WHERE nằm trên nhánh DO UPDATE: dòng chưa có thì INSERT đi thẳng, dòng đã
    // có mà version lệch thì không update và không trả dòng nào — bên gọi đọc
    // "không có dòng" thành xung đột version.
    const result = await pool.query(
      `INSERT INTO procedure_schema.module_settings (key, value, version, updated_at, updated_by)
       VALUES ($1, $2::jsonb, 1, now(), $3)
       ON CONFLICT (key) DO UPDATE
          SET value = EXCLUDED.value,
              version = procedure_schema.module_settings.version + 1,
              updated_at = now(),
              updated_by = EXCLUDED.updated_by
        WHERE $4::int IS NULL OR procedure_schema.module_settings.version = $4::int
       RETURNING key, value, version, updated_at, updated_by`,
      [key, JSON.stringify(value), updatedBy, expectedVersion ?? null],
    );
    return result.rows[0] ? mapSettingsEntry(result.rows[0]) : undefined;
  }

  async read(tenantId: string): Promise<ProcedureTenantState> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    return this.readState(pool);
  }

  async transaction<TValue>(
    tenantId: string,
    operation: (state: ProcedureTenantState, context: ProcedureTransactionContext) => Promise<TValue> | TValue,
  ): Promise<TValue> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    return inTransaction(pool, async (client) => {
      const compatibility = await client.query<StateRow>(
        `SELECT state FROM procedure_schema.runtime_state WHERE singleton=true FOR UPDATE`,
      );
      const legacy = structuredClone(compatibility.rows[0]?.state ?? emptyState());
      const state = await this.readNormalized(client, legacy);
      const before = structuredClone(state);
      const value = await operation(state, {
        db: {
          query: async (text, values) => {
            const result = await client.query(text, values as unknown[] | undefined);
            return { rows: result.rows as never[], rowCount: result.rowCount };
          },
        },
      });
      await this.synchronizeNormalized(client, state, before);
      await client.query(`INSERT INTO procedure_schema.runtime_state (singleton,state,updated_at)
        VALUES (true,$1::jsonb,now()) ON CONFLICT (singleton)
        DO UPDATE SET state=EXCLUDED.state,updated_at=now()`, [JSON.stringify(state)]);
      await this.appendEvents(client, tenantId, before, state);
      return structuredClone(value);
    });
  }

  private async readState(pool: Pool): Promise<ProcedureTenantState> {
    const legacyResult = await pool.query<StateRow>(`SELECT state FROM procedure_schema.runtime_state WHERE singleton=true`);
    return this.readNormalized(pool, structuredClone(legacyResult.rows[0]?.state ?? emptyState()));
  }

  private async readNormalized(client: Pick<Pool, 'query'> | PoolClient, legacy: ProcedureTenantState): Promise<ProcedureTenantState> {
    try {
      const [definitions, instances] = await Promise.all([
        client.query<SnapshotRow<ProcedureDefinition>>(`SELECT v.snapshot
          FROM procedure_schema.definitions d JOIN procedure_schema.versions v ON v.id=d.current_version_id
          WHERE d.category IS DISTINCT FROM $1
          ORDER BY d.name`, [HISTORY_CATEGORY]),
        client.query<SnapshotRow<ProcedureInstance> & { definition_id?: string }>(
          `SELECT snapshot, definition_id FROM procedure_schema.instances
            WHERE source_type IS DISTINCT FROM $1 ORDER BY started_at DESC`,
          [HISTORY_SOURCE],
        ),
      ]);
      if (definitions.rowCount === 0 && instances.rowCount === 0) return legacy;
      return {
        definitions: definitions.rows.map((row) => row.snapshot),
        instances: instances.rows.map((row) => ({
          ...row.snapshot,
          definitionId: row.snapshot.definitionId || (row.definition_id as string),
        })),
        idempotency: legacy.idempotency ?? {},
      };
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
      if (code === '42P01') return legacy;
      throw error;
    }
  }

  /**
   * Chỉ ghi phần ĐÃ ĐỔI khi định nghĩa quy trình không đổi (phần lớn các thao tác xử lý hồ sơ): xoá rồi ghi lại các hồ sơ
   * đã đổi hoặc đã bị xoá, giữ nguyên mọi dòng còn lại. Trả `false` khi không chắc bảng chiếu trong DB khớp trạng thái
   * trước đó (định nghĩa đổi, chưa có phiên bản, tập hồ sơ lệch) để nơi gọi ghi lại toàn bộ như trước.
   *
   * Ghi toàn bộ mỗi lần tốn hàng trăm câu lệnh tuần tự — chi phí tăng theo số quy trình và số hồ sơ — nên một thao tác
   * duyệt chậm dần khi dữ liệu lớn lên, và rất chậm khi DB ở xa (độ trễ mỗi câu lệnh nhân với số câu lệnh).
   */
  private async synchronizeChanged(
    client: PoolClient,
    state: ProcedureTenantState,
    before: ProcedureTenantState,
  ): Promise<boolean> {
    if (JSON.stringify(before.definitions) !== JSON.stringify(state.definitions)) return false;
    const [versions, stored] = await Promise.all([
      client.query<{ id: string; current_version_id: string | null }>(
        'SELECT id, current_version_id FROM procedure_schema.definitions WHERE category IS DISTINCT FROM $1',
        [HISTORY_CATEGORY],
      ),
      client.query<{ id: string }>(ENGINE_INSTANCE_IDS, [HISTORY_SOURCE]),
    ]);
    const versionByDefinition = new Map<string, string>();
    for (const row of versions.rows) if (row.current_version_id) versionByDefinition.set(row.id, row.current_version_id);
    if (state.definitions.some((definition) => !versionByDefinition.has(definition.id))) return false;
    // Hồ sơ trong DB phải đúng là tập hồ sơ đã đọc ra (hồ sơ trỏ vào định nghĩa đã mất không được ghi ở lần trước).
    const storedIds = new Set(stored.rows.map((row) => row.id));
    const expected = before.instances.filter((instance) => versionByDefinition.has(instance.definitionId));
    if (expected.length !== storedIds.size || expected.some((instance) => !storedIds.has(instance.id))) return false;

    const previous = new Map(before.instances.map((instance) => [instance.id, JSON.stringify(instance)]));
    const changed = state.instances.filter((instance) => previous.get(instance.id) !== JSON.stringify(instance));
    const present = new Set(state.instances.map((instance) => instance.id));
    const removed = before.instances.filter((instance) => !present.has(instance.id)).map((instance) => instance.id);
    const rewrite = [...new Set([...removed, ...changed.map((instance) => instance.id)])].filter((id) => storedIds.has(id));
    if (rewrite.length > 0) {
      for (const table of ['subtasks', 'delegations', 'activity_logs', 'actions', 'step_instances']) {
        await client.query(`DELETE FROM procedure_schema.${table} WHERE instance_id = ANY($1::uuid[])`, [rewrite]);
      }
      await client.query('DELETE FROM procedure_schema.instances WHERE id = ANY($1::uuid[])', [rewrite]);
    }
    const liveStepIds = new Set(state.definitions.flatMap((definition) => definition.steps.map((step) => step.id)));
    for (const instance of changed) {
      const versionId = versionByDefinition.get(instance.definitionId);
      if (versionId) await this.writeInstance(client, state, instance, versionId, liveStepIds);
    }
    return true;
  }

  private async synchronizeNormalized(
    client: PoolClient,
    state: ProcedureTenantState,
    before?: ProcedureTenantState,
  ): Promise<void> {
    if (before && (await this.synchronizeChanged(client, state, before))) return;
    // Chỉ xoá phần của máy chạy quy trình: lịch sử 1Office (cùng quy trình giữ nó) không có trong `state` nên phải
    // giữ nguyên dòng của nó ở đây.
    await client.query(
      'UPDATE procedure_schema.definitions SET current_version_id=NULL WHERE category IS DISTINCT FROM $1',
      [HISTORY_CATEGORY],
    );
    for (const table of ['subtasks', 'delegations', 'activity_logs', 'actions', 'step_instances']) {
      await client.query(`DELETE FROM procedure_schema.${table} WHERE instance_id IN (${ENGINE_INSTANCE_IDS})`, [
        HISTORY_SOURCE,
      ]);
    }
    await client.query('DELETE FROM procedure_schema.instances WHERE source_type IS DISTINCT FROM $1', [HISTORY_SOURCE]);
    await client.query(`DELETE FROM procedure_schema.raci_assignments WHERE version_id IN (${ENGINE_VERSION_IDS})`, [
      HISTORY_CATEGORY,
    ]);
    await client.query(`DELETE FROM procedure_schema.steps WHERE version_id IN (${ENGINE_VERSION_IDS})`, [
      HISTORY_CATEGORY,
    ]);
    await client.query(
      `DELETE FROM procedure_schema.versions WHERE definition_id IN
        (SELECT id FROM procedure_schema.definitions WHERE category IS DISTINCT FROM $1)`,
      [HISTORY_CATEGORY],
    );
    await client.query('DELETE FROM procedure_schema.definitions WHERE category IS DISTINCT FROM $1', [
      HISTORY_CATEGORY,
    ]);

    const versionByDefinition = new Map<string, string>();
    for (const definition of state.definitions) assertEngineDefinition(definition);
    for (const definition of state.definitions) {
      // `category` ở đây chỉ là hình chiếu để lọc bằng SQL; giá trị thật đi theo
      // `versions.snapshot` bên dưới cùng toàn bộ object định nghĩa.
      await client.query(`INSERT INTO procedure_schema.definitions
        (id,code,name,description,kind,category,status,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [definition.id,definition.code,definition.name,
        definition.description ?? null,definition.kind,definition.category ?? null,definition.status,
        definition.createdAt,definition.updatedAt]);
    }
    for (const definition of state.definitions) {
      const versionId = randomUUID();
      versionByDefinition.set(definition.id, versionId);
      await client.query(`INSERT INTO procedure_schema.versions
        (id,definition_id,version_number,status,snapshot,published_at,created_at)
        VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)`, [versionId,definition.id,Math.max(1,definition.versionNumber),
        definition.status === 'published' ? 'published' : definition.status === 'archived' ? 'retired' : 'draft',JSON.stringify(definition),definition.publishedAt ?? null,definition.createdAt]);
      for (const step of definition.steps) {
        await client.query(`INSERT INTO procedure_schema.steps
          (id,version_id,step_key,step_order,name,description,linked_definition_id,config)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`, [step.id,versionId,step.key,step.order,step.name,
          // Bản chiếu cấu hình tích hợp và hồ sơ nối tiếp để lọc bằng SQL; giá trị thật nằm trong versions.snapshot.
          step.description ?? null,step.linkedDefinitionId ?? null,
          JSON.stringify({
            ...(step.integration ? { integration: step.integration } : {}),
            ...(step.linkedOptions ? { linkedOptions: step.linkedOptions } : {}),
          })]);
      }
      for (const step of definition.steps) for (const assignment of step.assignments) {
        await client.query(`INSERT INTO procedure_schema.raci_assignments
          (id,version_id,step_id,role_letter,subject_type,subject_id,subject_label,fixed_rollback_step_id,e_task_source,e_task_config)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`, [assignment.id,versionId,step.id,assignment.role,
          // Chủ thể động (initiator_manager) chưa có id — cột uuid không nhận chuỗi rỗng.
          assignment.subjectType,assignment.subjectType === 'initiator_manager' || assignment.subjectType === 'everyone' ? null : assignment.subjectId,assignment.subjectLabel ?? null,assignment.fixedRollbackStepId ?? null,
          assignment.eTaskSource ?? null,JSON.stringify(assignment.eTaskConfig ?? {})]);
      }
      await client.query('UPDATE procedure_schema.definitions SET current_version_id=$2 WHERE id=$1', [definition.id,versionId]);
    }

    // Bước còn tồn tại trong định nghĩa hiện tại. Hồ sơ cũ có thể trỏ vào bước đã
    // bị bỏ khi sửa quy trình; bản chiếu ghi NULL cho những bước đó thay vì vỡ
    // khoá ngoại (migration 0012). Bước đầy đủ vẫn nằm trong snapshot của hồ sơ.
    const liveStepIds = new Set(state.definitions.flatMap((definition) => definition.steps.map((step) => step.id)));

    for (const instance of state.instances) {
      const versionId = versionByDefinition.get(instance.definitionId);
      if (!versionId) continue;
      await this.writeInstance(client, state, instance, versionId, liveStepIds);
    }
  }

  /** Ghi một hồ sơ cùng các bảng chiếu của nó (bước, đầu việc, uỷ quyền, nhật ký, hành động). */
  private async writeInstance(
    client: PoolClient,
    state: ProcedureTenantState,
    instance: ProcedureInstance,
    versionId: string,
    liveStepIds: ReadonlySet<string>,
  ): Promise<void> {
    assertEngineInstance(instance);
    const liveStep = (id: string | undefined) => (id && liveStepIds.has(id) ? id : null);
    const currentDefinitionStep = liveStep(
      instance.steps.find((step) => step.id === instance.currentStepId)?.definitionStepId,
    );
    const idempotencyKey = Object.entries(state.idempotency).find(([key,value]) => key.startsWith('start:') && value === instance.id)?.[0]?.slice(6);
    // `source_summary` (migration 0015) là bản chiếu thông tin nguồn; giá trị thật nằm trong snapshot.
    await client.query(`INSERT INTO procedure_schema.instances
      (id,definition_id,version_id,code,title,status,current_step_id,initiated_by,source_type,source_id,idempotency_key,snapshot,started_at,completed_at,source_summary)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15::jsonb)`, [instance.id,instance.definitionId,versionId,
      instance.code,instance.title,instance.status,currentDefinitionStep ?? null,instance.initiatedBy,
      instance.sourceType ?? null,instance.sourceId ?? null,idempotencyKey ?? null,
      JSON.stringify(instance),instance.startedAt,instance.completedAt ?? null,
      instance.sourceSummary ? JSON.stringify(instance.sourceSummary) : null]);
    for (const step of instance.steps) {
      await client.query(`INSERT INTO procedure_schema.step_instances
        (id,instance_id,step_id,step_order,status,current_role_stage,snapshot,started_at,completed_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)`, [step.id,instance.id,liveStep(step.definitionStepId),step.order,step.status,
        step.currentRoleStage,JSON.stringify(step),step.startedAt ?? null,step.completedAt ?? null]);
    }
    for (const subtask of instance.subtasks ?? []) {
      await client.query(`INSERT INTO procedure_schema.subtasks
        (id,instance_id,step_instance_id,title,assignee_id,assignee_name,weight,status,due_at,created_at,completed_at,materials)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)`, [subtask.id,instance.id,subtask.stepInstanceId ?? null,
        subtask.title,subtask.assigneeId ?? null,subtask.assigneeName ?? null,subtask.weight,subtask.status,
        subtask.dueAt ?? null,subtask.createdAt,subtask.completedAt ?? null,
        JSON.stringify(subtask.materials ?? [])]);
    }
    for (const delegation of instance.delegations ?? []) {
      await client.query(`INSERT INTO procedure_schema.delegations
        (id,instance_id,step_instance_id,delegated_by,delegated_by_name,delegated_to,roles,reason,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [delegation.id,instance.id,delegation.stepInstanceId ?? null,
        delegation.delegatedBy,delegation.delegatedByName,delegation.delegatedTo,delegation.roles,
        delegation.reason ?? null,delegation.createdAt]);
    }

    const stepInstanceIds = new Set(instance.steps.map((step) => step.id));
    for (const activity of instance.activity) {
      // Ghi cả `step_instance_id`: cột đã có sẵn từ migration 0002 nhưng trước
      // đây bị bỏ trống, nên không lọc được nhật ký theo từng bước.
      await client.query(`INSERT INTO procedure_schema.activity_logs
        (id,instance_id,step_instance_id,actor_id,action,summary,metadata,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`, [activity.id,instance.id,activity.stepInstanceId ?? null,
        activity.actorId,activity.action,
        activity.summary,JSON.stringify({ actorName: activity.actorName, comment: activity.comment }),activity.createdAt]);

      // actions is the authoritative audit row: who did what, with which
      // comment, under which idempotency key. It used to be deleted here and
      // never written back, so every approval history was wiped on each save.
      await client.query(`INSERT INTO procedure_schema.actions
        (id,instance_id,step_instance_id,actor_id,action,comment,metadata,idempotency_key,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)
        ON CONFLICT (idempotency_key) DO NOTHING`, [
        activity.id,
        instance.id,
        // Older rows predate stepInstanceId; drop the link rather than break the FK.
        activity.stepInstanceId && stepInstanceIds.has(activity.stepInstanceId)
          ? activity.stepInstanceId
          : null,
        activity.actorId,
        activity.action,
        activity.comment ?? null,
        JSON.stringify({ actorName: activity.actorName }),
        // Entries recorded before the key was carried fall back to their own id,
        // which is unique and keeps the NOT NULL column satisfiable.
        activity.idempotencyKey ?? activity.id,
        activity.createdAt,
      ]);
    }
  }

  async listHistory(tenantId: string, filter: ProcedureHistoryFilter): Promise<ProcedureHistoryRows> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    // $1 nguồn lịch sử, $2 người xem (NULL = mọi hồ sơ). Người tham gia = người khởi tạo hoặc có tên ở một bước, chép
    // sẵn vào context.participants lúc nhập (đúng luật isProcedureParticipant trên snapshot), để không phải mở snapshot.
    const visible = `i.source_type = $1 AND ($2::text IS NULL OR i.initiated_by::text = $2
      OR coalesce(i.context->'participants', '[]'::jsonb) ? $2)`;
    // $3 trạng thái, $4 mẫu tìm (mã, tên hồ sơ, tên quy trình; không mở snapshot), $5/$6 khoảng ngày mở hồ sơ.
    // Tên quy trình chỉ tra khi có chữ tìm, để trang thường không phải nối bảng definitions.
    const matches = `($3::text IS NULL OR i.status = $3)
      AND ($4::text IS NULL OR i.code ILIKE $4 OR i.title ILIKE $4 OR EXISTS (SELECT 1 FROM procedure_schema.definitions d
        WHERE d.id = i.definition_id AND d.name ILIKE $4))
      AND ($5::timestamptz IS NULL OR i.started_at >= $5) AND ($6::timestamptz IS NULL OR i.started_at < $6)`;
    const query = filter.query?.trim() ? likePattern(filter.query.trim()) : null;
    const params = [HISTORY_SOURCE, filter.participantId ?? null, filter.status ?? null, query,
      filter.startedFrom ?? null, filter.startedBefore ?? null];
    const counted = await pool.query<{ running: string; completed: string; cancelled: string; total: string; matched: string }>(
      `SELECT count(*) FILTER (WHERE i.status = 'running') AS running,
              count(*) FILTER (WHERE i.status = 'completed') AS completed,
              count(*) FILTER (WHERE i.status = 'cancelled') AS cancelled,
              count(*) AS total,
              count(*) FILTER (WHERE ${matches}) AS matched
         FROM procedure_schema.instances i
        WHERE ${visible}`,
      params,
    );
    const direction = filter.sort === 'oldest' ? 'ASC' : 'DESC';
    // Chọn id của trang trước rồi mới lấy snapshot: chỉ mở snapshot của đúng các dòng trả về.
    const page = await pool.query<SnapshotRow<ProcedureInstance>>(
      `WITH page AS (
         SELECT i.id, i.started_at FROM procedure_schema.instances i
          WHERE ${visible} AND ${matches}
          ORDER BY i.started_at ${direction}, i.id ${direction}
          OFFSET $7 LIMIT $8)
       SELECT x.snapshot FROM page p JOIN procedure_schema.instances x ON x.id = p.id
        ORDER BY p.started_at ${direction}, p.id ${direction}`,
      [...params, filter.offset, filter.limit],
    );
    const row = counted.rows[0];
    return {
      items: page.rows.map((item) => item.snapshot),
      total: Number(row?.matched ?? 0),
      counts: {
        running: Number(row?.running ?? 0),
        completed: Number(row?.completed ?? 0),
        cancelled: Number(row?.cancelled ?? 0),
        total: Number(row?.total ?? 0),
      },
    };
  }

  async readHistoryInstance(tenantId: string, instanceId: string): Promise<ProcedureInstance | undefined> {
    if (!UUID_PATTERN.test(instanceId)) return undefined;
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const result = await pool.query<SnapshotRow<ProcedureInstance>>(
      'SELECT snapshot FROM procedure_schema.instances WHERE id = $1 AND source_type = $2',
      [instanceId, HISTORY_SOURCE],
    );
    return result.rows[0]?.snapshot;
  }

  /** Phát một sự kiện tích hợp ngoài luồng đổi trạng thái (ví dụ báo từ chối cho Workspace). */
  async emitIntegrationEvent(
    tenantId: string,
    input: { type: string; aggregateType: string; aggregateId: string; payload: Record<string, unknown> },
  ): Promise<void> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const event = createIntegrationEvent({ id:randomUUID(),type:input.type,version:1,tenantId,
      source:'procedure-engine',correlationId:input.aggregateId,payload:input.payload });
    await pool.query(`INSERT INTO integration_schema.outbox_events
      (id,aggregate_type,aggregate_id,event_type,event_version,payload,occurred_at)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`, [event.id,input.aggregateType,input.aggregateId,event.type,event.version,JSON.stringify(event),event.occurredAt]);
  }

  private async appendEvents(client: PoolClient, tenantId: string, before: ProcedureTenantState, after: ProcedureTenantState): Promise<void> {
    // Quy trình biến mất khỏi state = bị xoá. Phải báo cho các module đang giữ
    // bản sao danh mục (Bảo trì dùng nó để chọn quy trình xử lý), nếu không họ
    // vẫn chào một quy trình không còn tồn tại và phiếu sinh ra sẽ hỏng ngay.
    const stillThere = new Set(after.definitions.map((item) => item.id));
    const previousStatus = new Map(before.definitions.map((item) => [item.id, item.status]));
    for (const removed of before.definitions.filter(
      (item) =>
        !stillThere.has(item.id) ||
        (after.definitions.find((candidate) => candidate.id === item.id)?.status === 'archived' &&
          previousStatus.get(item.id) !== 'archived'),
    )) {
      const event = createIntegrationEvent({ id:randomUUID(),type:'procedure.definition.archived',version:1,tenantId,
        source:'procedure-engine',correlationId:removed.id,payload:{ definitionId:removed.id,code:removed.code } });
      await client.query(`INSERT INTO integration_schema.outbox_events
        (id,aggregate_type,aggregate_id,event_type,event_version,payload,occurred_at)
        VALUES ($1,'procedure-definition',$2,$3,$4,$5::jsonb,$6)`, [event.id,removed.id,event.type,event.version,JSON.stringify(event),event.occurredAt]);
    }

    const previouslyPublished = new Set(before.definitions.filter((item) => item.status === 'published').map((item) => `${item.id}:${item.versionNumber}`));
    const published = after.definitions.filter((item) => item.status === 'published' && !previouslyPublished.has(`${item.id}:${item.versionNumber}`));
    for (const definition of published) {
      const event = createIntegrationEvent({ id:randomUUID(),type:'procedure.definition.published',version:1,tenantId,
        source:'procedure-engine',correlationId:definition.id,payload:{ definitionId:definition.id,code:definition.code,
          name:definition.name,versionNumber:definition.versionNumber } });
      await client.query(`INSERT INTO integration_schema.outbox_events
        (id,aggregate_type,aggregate_id,event_type,event_version,payload,occurred_at)
        VALUES ($1,'procedure-definition',$2,$3,$4,$5::jsonb,$6)`, [event.id,definition.id,event.type,event.version,JSON.stringify(event),event.occurredAt]);
    }

    // Đổi bước / đổi pha RACI của hồ sơ đang chạy: phát step_changed để module nguồn
    // ghi tiến độ vào đơn. Chỉ phát cho nguồn trong STEP_CHANGED_SOURCE_TYPES (hiện
    // là hrm_request và maintenance_occurrence): hồ sơ thủ công / nguồn khác không ai
    // tiêu thụ, phát hết chỉ làm outbox phình. Hồ sơ vừa rời running đã có sự kiện completed riêng ở dưới.
    for (const instance of instancesWithStepChange(before.instances, after.instances)) {
      const payload = buildStepChangedPayload(instance, new Date().toISOString());
      const event = createIntegrationEvent({ id:randomUUID(),type:'procedure.instance.step_changed',version:1,tenantId,
        source:'procedure-engine',correlationId:instance.id,payload:{ ...payload } });
      await client.query(`INSERT INTO integration_schema.outbox_events
        (id,aggregate_type,aggregate_id,event_type,event_version,payload,occurred_at)
        VALUES ($1,'procedure-instance',$2,$3,$4,$5::jsonb,$6)`, [event.id,instance.id,event.type,event.version,JSON.stringify(event),event.occurredAt]);
    }

    // Liên kết Workspace: chỉ phát sự kiện, Workspace tự tạo/ghi dữ liệu của nó.
    for (const linkEvent of workspaceLinkEvents(before.instances, after.instances)) {
      const event = createIntegrationEvent({ id:randomUUID(),type:linkEvent.type,version:1,tenantId,
        source:'procedure-engine',correlationId:linkEvent.aggregateId,payload:{ ...linkEvent.payload } });
      await client.query(`INSERT INTO integration_schema.outbox_events
        (id,aggregate_type,aggregate_id,event_type,event_version,payload,occurred_at)
        VALUES ($1,'procedure-instance',$2,$3,$4,$5::jsonb,$6)`, [event.id,linkEvent.aggregateId,event.type,event.version,JSON.stringify(event),event.occurredAt]);
    }

    // Bước Tài chính vừa kích hoạt: nhờ Tài chính tạo/cập nhật phiếu. Cùng transaction
    // với việc đổi bước, nên không có lần kích hoạt nào mà thiếu yêu cầu (và ngược lại).
    for (const financeEvent of financeStepEvents(before.instances, after.instances)) {
      const event = createIntegrationEvent({ id:randomUUID(),type:financeEvent.type,version:1,tenantId,
        source:'procedure-engine',correlationId:financeEvent.aggregateId,payload:{ ...financeEvent.payload } });
      await client.query(`INSERT INTO integration_schema.outbox_events
        (id,aggregate_type,aggregate_id,event_type,event_version,payload,occurred_at)
        VALUES ($1,'procedure-instance',$2,$3,$4,$5::jsonb,$6)`, [event.id,financeEvent.aggregateId,event.type,event.version,JSON.stringify(event),event.occurredAt]);
    }

    // Trao đổi mới trong hồ sơ: tín hiệu thời gian thực cho những người đang mở hồ sơ đó.
    // Cùng transaction với việc ghi trao đổi nên không có tin nào mà thiếu tín hiệu (và ngược lại).
    // Hồ sơ vừa đổi (duyệt, trả về, hoàn duyệt, huỷ, bước Tài chính...) cũng báo vào đúng phòng đó.
    for (const signal of [
      ...procedureCommentSignals(before.instances, after.instances),
      ...procedureInstanceSignals(before.instances, after.instances),
    ]) {
      const event = createIntegrationEvent({ id:randomUUID(),type:signal.type,version:1,tenantId,
        source:'procedure-engine',correlationId:signal.aggregateId,payload:{ ...signal.payload } });
      await client.query(`INSERT INTO integration_schema.outbox_events
        (id,aggregate_type,aggregate_id,event_type,event_version,payload,occurred_at)
        VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`, [event.id,signal.aggregateType,signal.aggregateId,
          event.type,event.version,JSON.stringify(event),event.occurredAt]);
    }

    // Assignment and terminal-result facts come from the before/after snapshot,
    // then are appended by this same transaction as the state replacement.
    for (const notification of procedureNotificationEvents(
      before.instances,
      after.instances,
    )) {
      const event = createIntegrationEvent({
        id: randomUUID(),
        type: notification.type,
        version: 1,
        tenantId,
        source: 'procedure-engine',
        correlationId: notification.aggregateId,
        payload: notification.payload,
      });
      await client.query(`INSERT INTO integration_schema.outbox_events
        (id,aggregate_type,aggregate_id,event_type,event_version,payload,occurred_at)
        VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`, [event.id,notification.aggregateType,
          notification.aggregateId,event.type,event.version,JSON.stringify(event),event.occurredAt]);
    }
  }
}

function emptyState(): ProcedureTenantState { return { definitions: [], instances: [], idempotency: {} }; }

/**
 * Máy chạy quy trình không được sinh ra dòng mang dấu lịch sử: dòng đó sẽ biến khỏi mọi lần đọc sau và không bao giờ
 * bị ghi lại, nên chặn ngay ở đây thay vì để mất dữ liệu âm thầm.
 */
function assertEngineDefinition(definition: ProcedureDefinition): void {
  if (definition.category === HISTORY_CATEGORY) {
    throw new Error(`Nhóm "${HISTORY_CATEGORY}" dành riêng cho quy trình lịch sử 1Office (${definition.code}).`);
  }
}

function assertEngineInstance(instance: ProcedureInstance): void {
  if (instance.sourceType === HISTORY_SOURCE) {
    throw new Error(`Nguồn "${HISTORY_SOURCE}" dành riêng cho hồ sơ lịch sử 1Office (${instance.code}).`);
  }
}
