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
import {
  ProcedureStateCache,
  STATE_TOKEN_SQL,
  STATE_VERSION_COLUMN_SQL,
  emptyProcedureState,
  loadProcedureStateSnapshot,
  parseStateJson,
  readStateToken,
  snapshotJson,
  stateCacheOptionsFromEnv,
  type ProcedureStateCacheOptions,
  type ProcedureStateSnapshot,
  type ProcedureWrittenRows,
} from './procedure-state-cache.js';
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

type InsertColumn = readonly [name: string, type: string];
const DEFINITION_COLUMNS: readonly InsertColumn[] = [['id', 'uuid'], ['code', 'text'], ['name', 'text'],
  ['description', 'text'], ['kind', 'text'], ['category', 'text'], ['status', 'text'], ['created_at', 'timestamptz'],
  ['updated_at', 'timestamptz']];
const VERSION_COLUMNS: readonly InsertColumn[] = [['id', 'uuid'], ['definition_id', 'uuid'], ['version_number', 'int'],
  ['status', 'text'], ['snapshot', 'jsonb'], ['published_at', 'timestamptz'], ['created_at', 'timestamptz']];
const STEP_COLUMNS: readonly InsertColumn[] = [['id', 'uuid'], ['version_id', 'uuid'], ['step_key', 'text'],
  ['step_order', 'int'], ['name', 'text'], ['description', 'text'], ['linked_definition_id', 'uuid'], ['config', 'jsonb']];
const RACI_COLUMNS: readonly InsertColumn[] = [['id', 'uuid'], ['version_id', 'uuid'], ['step_id', 'uuid'],
  ['role_letter', 'text'], ['subject_type', 'text'], ['subject_id', 'uuid'], ['subject_label', 'text'],
  ['fixed_rollback_step_id', 'uuid'], ['e_task_source', 'text'], ['e_task_config', 'jsonb']];
const INSTANCE_COLUMNS: readonly InsertColumn[] = [['id', 'uuid'], ['definition_id', 'uuid'], ['version_id', 'uuid'],
  ['code', 'text'], ['title', 'text'], ['status', 'text'], ['current_step_id', 'uuid'], ['initiated_by', 'uuid'],
  ['source_type', 'text'], ['source_id', 'uuid'], ['idempotency_key', 'text'], ['snapshot', 'jsonb'],
  ['started_at', 'timestamptz'], ['completed_at', 'timestamptz'], ['source_summary', 'jsonb']];
const STEP_INSTANCE_COLUMNS: readonly InsertColumn[] = [['id', 'uuid'], ['instance_id', 'uuid'], ['step_id', 'uuid'],
  ['step_order', 'int'], ['status', 'text'], ['current_role_stage', 'text'], ['snapshot', 'jsonb'],
  ['started_at', 'timestamptz'], ['completed_at', 'timestamptz']];
const SUBTASK_COLUMNS: readonly InsertColumn[] = [['id', 'uuid'], ['instance_id', 'uuid'], ['step_instance_id', 'uuid'],
  ['title', 'text'], ['assignee_id', 'uuid'], ['assignee_name', 'text'], ['weight', 'numeric'], ['status', 'text'],
  ['due_at', 'timestamptz'], ['created_at', 'timestamptz'], ['completed_at', 'timestamptz'], ['materials', 'jsonb']];
const ACTIVITY_COLUMNS: readonly InsertColumn[] = [['id', 'uuid'], ['instance_id', 'uuid'], ['step_instance_id', 'uuid'],
  ['actor_id', 'uuid'], ['action', 'text'], ['summary', 'text'], ['metadata', 'jsonb'], ['created_at', 'timestamptz']];
const ACTION_COLUMNS: readonly InsertColumn[] = [['id', 'uuid'], ['instance_id', 'uuid'], ['step_instance_id', 'uuid'],
  ['actor_id', 'uuid'], ['action', 'text'], ['comment', 'text'], ['metadata', 'jsonb'], ['idempotency_key', 'text'],
  ['created_at', 'timestamptz']];

/**
 * Một câu `INSERT ... SELECT * FROM unnest(...)` cho nhiều dòng: mỗi cột một mảng, thứ tự dòng giữ nguyên. Kiểu và độ
 * dài cột vẫn được kiểm như INSERT từng dòng (ép kiểu lúc gán vào cột).
 */
async function insertRows(
  client: PoolClient,
  table: string,
  columns: readonly InsertColumn[],
  rows: readonly unknown[][],
  suffix = '',
): Promise<void> {
  if (rows.length === 0) return;
  const arrays = columns.map((_, index) => rows.map((row) => row[index] ?? null));
  await client.query(
    `INSERT INTO procedure_schema.${table} (${columns.map(([name]) => name).join(',')})
     SELECT * FROM unnest(${columns.map(([, type], index) => `$${index + 1}::${type}[]`).join(',')})${suffix ? ` ${suffix}` : ''}`,
    arrays,
  );
}

/** Thiếu cột `runtime_state.version` (chưa chạy migration procedure 0017) thì hỏi lại sau chừng này. */
const VERSION_COLUMN_RECHECK_MS = 60_000;
/** Kho tự tăng `version`; trigger của migration 0017 bỏ qua câu ghi của transaction có cờ này. */
const MARK_STATE_WRITER_SQL = `SELECT set_config('procedure.state_writer', 'on', true)`;

export interface PostgresProcedureStoreOptions {
  /** Cấu hình cache state trong bộ nhớ; mặc định đọc từ env (`PROCEDURE_STATE_CACHE`, ...). */
  readonly stateCache?: Partial<ProcedureStateCacheOptions>;
}

export class PostgresProcedureStore implements ProcedureStore {
  private readonly stateCache: ProcedureStateCache<Pool>;
  private readonly versionColumn = new WeakMap<Pool, { readonly present: boolean; readonly checkedAt: number }>();

  constructor(
    private readonly references: TenantDatabaseRegistry,
    private readonly pools: PostgresPoolRegistry,
    options: PostgresProcedureStoreOptions = {},
  ) {
    this.stateCache = new ProcedureStateCache<Pool>({ ...stateCacheOptionsFromEnv(), ...options.stateCache });
  }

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

  /**
   * State của máy chạy quy trình (bản sao riêng của bên gọi).
   *
   * Có migration procedure 0017: hỏi dấu `version`/`xmin` của dòng runtime_state (một dòng, vài byte); khớp bản giữ
   * trong bộ nhớ thì trả bản đó, lệch thì tải lại phần đã đổi trong một ảnh chụp REPEATABLE READ. Chưa có migration
   * (hoặc tắt bằng `PROCEDURE_STATE_CACHE=off`) thì đọc thẳng như trước.
   */
  async read(tenantId: string): Promise<ProcedureTenantState> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    if (!this.stateCache.enabled || !(await this.hasVersionColumn(pool))) return this.readState(pool);
    const token = readStateToken((await pool.query(STATE_TOKEN_SQL)).rows[0]);
    if (!token) return this.readState(pool);
    const cached = this.stateCache.hit(pool, token);
    if (cached) return parseStateJson(snapshotJson(cached));
    const loaded = await this.stateCache.load(pool, token, () => this.loadConsistentSnapshot(pool));
    return loaded ? parseStateJson(snapshotJson(loaded)) : this.readState(pool);
  }

  /** Dấu và dữ liệu đọc trong cùng một ảnh chụp, nên bản chụp đúng với dấu nó mang. */
  private async loadConsistentSnapshot(pool: Pool): Promise<ProcedureStateSnapshot | undefined> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const token = readStateToken((await client.query(STATE_TOKEN_SQL)).rows[0]);
      const snapshot = token
        ? await loadProcedureStateSnapshot(client, token, this.stateCache.peek(pool), undefined, this.stateCache.now())
        : undefined;
      await client.query('COMMIT');
      if (snapshot) this.stateCache.remember(pool, snapshot);
      return snapshot;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Cột `runtime_state.version` (migration procedure 0017) đã có chưa; có rồi thì không hỏi lại. */
  private async hasVersionColumn(pool: Pool): Promise<boolean> {
    const known = this.versionColumn.get(pool);
    const now = Date.now();
    if (known && (known.present || now - known.checkedAt < VERSION_COLUMN_RECHECK_MS)) return known.present;
    let present = false;
    try {
      present = (await pool.query<{ versioned?: boolean }>(STATE_VERSION_COLUMN_SQL)).rows[0]?.versioned === true;
    } catch {
      present = false;
    }
    this.versionColumn.set(pool, { present, checkedAt: now });
    return present;
  }

  async transaction<TValue>(
    tenantId: string,
    operation: (state: ProcedureTenantState, context: ProcedureTransactionContext) => Promise<TValue> | TValue,
  ): Promise<TValue> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const versioned = await this.hasVersionColumn(pool);
    const caching = versioned && this.stateCache.enabled;
    const outcome = await inTransaction(pool, async (client) => {
      // Câu ghi của chính kho không cần trigger tăng version (kho tự tăng một lần ở cuối).
      await client.query(MARK_STATE_WRITER_SQL);
      let base: ProcedureStateSnapshot | undefined;
      if (caching) {
        // Khoá dòng runtime_state trước mọi thứ: mọi lần ghi khác (kho ở tiến trình khác, trigger của câu ghi ngoài kho)
        // đều phải chờ khoá này, nên từ đây tới lúc commit không ai đổi được state dưới tay transaction này.
        const locked = readStateToken(
          (await client.query(`${STATE_TOKEN_SQL} FOR UPDATE`)).rows[0],
        );
        if (locked) {
          base = this.stateCache.hit(pool, locked);
          if (!base) {
            base = await loadProcedureStateSnapshot(client, locked, this.stateCache.peek(pool), undefined, this.stateCache.now());
            // Đúng với state đã commit ở dấu này (chưa đổi gì), nên giữ được ngay cả khi thao tác dưới đây thất bại.
            this.stateCache.remember(pool, base);
          }
        }
      }
      let state: ProcedureTenantState;
      let before: ProcedureTenantState;
      if (base) {
        const json = snapshotJson(base);
        state = parseStateJson(json);
        before = parseStateJson(json);
      } else {
        const compatibility = await client.query<StateRow>(
          `SELECT state FROM procedure_schema.runtime_state WHERE singleton=true FOR UPDATE`,
        );
        const legacy = structuredClone(compatibility.rows[0]?.state ?? emptyState());
        state = await this.readNormalized(client, legacy);
        before = structuredClone(state);
      }
      const value = await operation(state, {
        db: {
          query: async (text, values) => {
            const result = await client.query(text, values as unknown[] | undefined);
            return { rows: result.rows as never[], rowCount: result.rowCount };
          },
        },
      });
      const written: ProcedureWrittenRows = { instances: new Map(), versions: new Map() };
      await this.synchronizeNormalized(client, state, before, written);
      const saved = await client.query(
        versioned
          ? `INSERT INTO procedure_schema.runtime_state (singleton,state,updated_at,version)
              VALUES (true,$1::jsonb,now(),1) ON CONFLICT (singleton)
              DO UPDATE SET state=EXCLUDED.state,updated_at=now(),version=procedure_schema.runtime_state.version+1
              RETURNING version::text AS version, xmin::text AS xmin`
          : `INSERT INTO procedure_schema.runtime_state (singleton,state,updated_at)
              VALUES (true,$1::jsonb,now()) ON CONFLICT (singleton)
              DO UPDATE SET state=EXCLUDED.state,updated_at=now()`,
        [JSON.stringify(persistedRuntimeState(state))],
      );
      await this.appendEvents(client, tenantId, before, state);
      // Bản chụp sau khi ghi, dựng ngay trong transaction (thấy đúng phần vừa ghi), chỉ giữ sau khi commit xong.
      const savedToken = caching ? readStateToken(saved.rows[0]) : undefined;
      const next = savedToken
        ? await loadProcedureStateSnapshot(client, savedToken, base, written, this.stateCache.now())
        : undefined;
      return { value: structuredClone(value), next };
    });
    if (outcome.next) this.stateCache.remember(pool, outcome.next);
    return outcome.value;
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
    written?: ProcedureWrittenRows,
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
    await this.writeInstances(client, state, changed, versionByDefinition, liveStepIds, written);
    return true;
  }

  private async synchronizeNormalized(
    client: PoolClient,
    state: ProcedureTenantState,
    before?: ProcedureTenantState,
    written?: ProcedureWrittenRows,
  ): Promise<void> {
    if (before && (await this.synchronizeChanged(client, state, before, written))) return;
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
    // Mỗi bảng một câu INSERT nhiều dòng (unnest), theo đúng thứ tự khoá ngoại: quy trình → phiên bản → bước → RACI. Trước
    // đây mỗi dòng một câu: công bố một quy trình ghi lại hàng nghìn câu tuần tự trong lúc giữ khoá state.
    // `category` ở đây chỉ là hình chiếu để lọc bằng SQL; giá trị thật đi theo `versions.snapshot` cùng toàn bộ object.
    await insertRows(client, 'definitions', DEFINITION_COLUMNS, state.definitions.map((definition) => [
      definition.id, definition.code, definition.name, definition.description ?? null, definition.kind,
      definition.category ?? null, definition.status, definition.createdAt, definition.updatedAt,
    ]));
    const versionRows: unknown[][] = [];
    const stepRows: unknown[][] = [];
    const raciRows: unknown[][] = [];
    for (const definition of state.definitions) {
      const versionId = randomUUID();
      versionByDefinition.set(definition.id, versionId);
      const snapshot = JSON.stringify(definition);
      written?.versions.set(versionId, snapshot);
      versionRows.push([versionId, definition.id, Math.max(1, definition.versionNumber),
        definition.status === 'published' ? 'published' : definition.status === 'archived' ? 'retired' : 'draft',
        snapshot, definition.publishedAt ?? null, definition.createdAt]);
      for (const step of definition.steps) {
        stepRows.push([step.id, versionId, step.key, step.order, step.name,
          // Bản chiếu cấu hình tích hợp và hồ sơ nối tiếp để lọc bằng SQL; giá trị thật nằm trong versions.snapshot.
          step.description ?? null, step.linkedDefinitionId ?? null,
          JSON.stringify({
            ...(step.integration ? { integration: step.integration } : {}),
            ...(step.linkedOptions ? { linkedOptions: step.linkedOptions } : {}),
          })]);
      }
      for (const step of definition.steps) for (const assignment of step.assignments) {
        raciRows.push([assignment.id, versionId, step.id, assignment.role, assignment.subjectType,
          // Chủ thể động (initiator_manager) chưa có id — cột uuid không nhận chuỗi rỗng.
          assignment.subjectType === 'initiator_manager' || assignment.subjectType === 'everyone' ? null : assignment.subjectId,
          assignment.subjectLabel ?? null, assignment.fixedRollbackStepId ?? null,
          assignment.eTaskSource ?? null, JSON.stringify(assignment.eTaskConfig ?? {})]);
      }
    }
    await insertRows(client, 'versions', VERSION_COLUMNS, versionRows);
    await insertRows(client, 'steps', STEP_COLUMNS, stepRows);
    await insertRows(client, 'raci_assignments', RACI_COLUMNS, raciRows);
    if (versionByDefinition.size > 0) {
      await client.query(
        `UPDATE procedure_schema.definitions d SET current_version_id = u.version_id
           FROM unnest($2::uuid[], $3::uuid[]) AS u(id, version_id)
          WHERE d.id = u.id AND d.category IS DISTINCT FROM $1`,
        [HISTORY_CATEGORY, [...versionByDefinition.keys()], [...versionByDefinition.values()]],
      );
    }

    // Bước còn tồn tại trong định nghĩa hiện tại. Hồ sơ cũ có thể trỏ vào bước đã
    // bị bỏ khi sửa quy trình; bản chiếu ghi NULL cho những bước đó thay vì vỡ
    // khoá ngoại (migration 0012). Bước đầy đủ vẫn nằm trong snapshot của hồ sơ.
    const liveStepIds = new Set(state.definitions.flatMap((definition) => definition.steps.map((step) => step.id)));
    await this.writeInstances(client, state, state.instances, versionByDefinition, liveStepIds, written);
  }

  /**
   * Ghi các hồ sơ cùng bảng chiếu của chúng (bước, đầu việc, uỷ quyền, nhật ký, hành động), mỗi bảng một câu INSERT
   * nhiều dòng thay vì mỗi dòng một câu (một hồ sơ 25 dòng nhật ký từng tốn hơn 50 câu). Hồ sơ trỏ vào quy trình không
   * còn phiên bản thì bỏ qua như trước.
   */
  private async writeInstances(
    client: PoolClient,
    state: ProcedureTenantState,
    instances: readonly ProcedureInstance[],
    versionByDefinition: ReadonlyMap<string, string>,
    liveStepIds: ReadonlySet<string>,
    written?: ProcedureWrittenRows,
  ): Promise<void> {
    const liveStep = (id: string | undefined) => (id && liveStepIds.has(id) ? id : null);
    // Khoá chống lặp lúc khởi tạo: khoá `start:<key>` ĐẦU TIÊN trỏ vào hồ sơ (như `find` trên từng hồ sơ trước đây).
    const startKeys = new Map<unknown, string>();
    for (const [key, value] of Object.entries(state.idempotency ?? {})) {
      if (key.startsWith('start:') && !startKeys.has(value)) startKeys.set(value, key.slice(6));
    }
    const instanceRows: unknown[][] = [];
    const stepRows: unknown[][] = [];
    const subtaskRows: unknown[][] = [];
    const activityRows: unknown[][] = [];
    const actionRows: unknown[][] = [];
    const delegations: { instanceId: string; delegation: NonNullable<ProcedureInstance['delegations']>[number] }[] = [];
    for (const instance of instances) {
      const versionId = versionByDefinition.get(instance.definitionId);
      if (!versionId) continue;
      assertEngineInstance(instance);
      const currentDefinitionStep = liveStep(
        instance.steps.find((step) => step.id === instance.currentStepId)?.definitionStepId,
      );
      const snapshot = JSON.stringify(instance);
      written?.instances.set(instance.id, snapshot);
      // `source_summary` (migration 0015) là bản chiếu thông tin nguồn; giá trị thật nằm trong snapshot.
      instanceRows.push([instance.id, instance.definitionId, versionId, instance.code, instance.title, instance.status,
        currentDefinitionStep ?? null, instance.initiatedBy, instance.sourceType ?? null, instance.sourceId ?? null,
        startKeys.get(instance.id) ?? null, snapshot, instance.startedAt, instance.completedAt ?? null,
        instance.sourceSummary ? JSON.stringify(instance.sourceSummary) : null]);
      for (const step of instance.steps) {
        stepRows.push([step.id, instance.id, liveStep(step.definitionStepId), step.order, step.status,
          step.currentRoleStage, JSON.stringify(step), step.startedAt ?? null, step.completedAt ?? null]);
      }
      for (const subtask of instance.subtasks ?? []) {
        subtaskRows.push([subtask.id, instance.id, subtask.stepInstanceId ?? null, subtask.title, subtask.assigneeId ?? null,
          subtask.assigneeName ?? null, subtask.weight, subtask.status, subtask.dueAt ?? null, subtask.createdAt,
          subtask.completedAt ?? null, JSON.stringify(subtask.materials ?? [])]);
      }
      for (const delegation of instance.delegations ?? []) delegations.push({ instanceId: instance.id, delegation });
      const stepInstanceIds = new Set(instance.steps.map((step) => step.id));
      for (const activity of instance.activity) {
        // Ghi cả `step_instance_id`: cột đã có sẵn từ migration 0002 nhưng trước
        // đây bị bỏ trống, nên không lọc được nhật ký theo từng bước.
        activityRows.push([activity.id, instance.id, activity.stepInstanceId ?? null, activity.actorId, activity.action,
          activity.summary, JSON.stringify({ actorName: activity.actorName, comment: activity.comment }), activity.createdAt]);
        // actions is the authoritative audit row: who did what, with which
        // comment, under which idempotency key. It used to be deleted here and
        // never written back, so every approval history was wiped on each save.
        actionRows.push([
          activity.id,
          instance.id,
          // Older rows predate stepInstanceId; drop the link rather than break the FK.
          activity.stepInstanceId && stepInstanceIds.has(activity.stepInstanceId) ? activity.stepInstanceId : null,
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
    await insertRows(client, 'instances', INSTANCE_COLUMNS, instanceRows);
    await insertRows(client, 'step_instances', STEP_INSTANCE_COLUMNS, stepRows);
    await insertRows(client, 'subtasks', SUBTASK_COLUMNS, subtaskRows);
    // Uỷ quyền hiếm và có cột mảng (`roles text[]`) mà unnest không tách được theo dòng: giữ mỗi dòng một câu.
    for (const { instanceId, delegation } of delegations) {
      await client.query(`INSERT INTO procedure_schema.delegations
        (id,instance_id,step_instance_id,delegated_by,delegated_by_name,delegated_to,roles,reason,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [delegation.id,instanceId,delegation.stepInstanceId ?? null,
        delegation.delegatedBy,delegation.delegatedByName,delegation.delegatedTo,delegation.roles,
        delegation.reason ?? null,delegation.createdAt]);
    }
    await insertRows(client, 'activity_logs', ACTIVITY_COLUMNS, activityRows);
    await insertRows(client, 'actions', ACTION_COLUMNS, actionRows, 'ON CONFLICT (idempotency_key) DO NOTHING');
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

function emptyState(): ProcedureTenantState { return emptyProcedureState(); }

/**
 * JSON ghi vào `runtime_state.state`. Khi đã có quy trình, bảng chiếu không bao giờ trống nên kho (và đếm hạn mức ở
 * Platform) không bao giờ đọc `definitions`/`instances` của dòng này nữa: chỉ giữ `idempotency` (nơi duy nhất lưu nó)
 * với hai mảng rỗng, thay vì chép lại toàn bộ quy trình và hồ sơ (~4 MB ở tenant lớn) ở MỖI lần ghi. Chưa có quy trình
 * nào thì bảng chiếu trống và kho đọc lại chính dòng này, nên ghi đủ như trước. Bản app cũ đọc được cả hai dạng.
 */
function persistedRuntimeState(state: ProcedureTenantState): ProcedureTenantState {
  if ((state.definitions?.length ?? 0) === 0) return state;
  return { definitions: [], instances: [], idempotency: state.idempotency };
}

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
