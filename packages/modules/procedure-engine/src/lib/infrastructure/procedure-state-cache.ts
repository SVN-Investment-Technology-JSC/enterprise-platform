import {
  PROCEDURE_HISTORY_DEFINITION_CATEGORY,
  PROCEDURE_HISTORY_SOURCE_TYPE,
} from '@enterprise-platform/contracts-procedure-engine';
import type { ProcedureTenantState } from '../application/procedure-store.port.js';

/**
 * Bản state của máy chạy quy trình giữ trong bộ nhớ tiến trình, kèm dấu phiên bản của dòng `runtime_state`.
 *
 * Mỗi lần đọc chỉ hỏi DB `version` + `xmin` của dòng đó (migration procedure 0017). Khớp với dấu của bản trong bộ nhớ
 * thì dùng bản đó; lệch thì chỉ tải lại các dòng đã đổi: mỗi dòng quy trình / hồ sơ mang dấu riêng (`xmin`, đổi ở mọi
 * lần ghi dòng đó), dòng còn nguyên dấu dùng lại chuỗi JSON đã có.
 *
 * Luật đúng duy nhất cần giữ: một bản chụp chỉ được gắn dấu của đúng trạng thái DB mà nó phản ánh. Mọi chỗ tạo bản chụp
 * đều đọc dấu và dữ liệu trong cùng một ảnh chụp DB (REPEATABLE READ, hoặc trong transaction đang giữ khoá FOR UPDATE
 * của dòng runtime_state — mọi lần ghi khác đều phải lấy khoá đó trước). Vì thế dùng bản trong bộ nhớ khi dấu khớp
 * cho đúng kết quả như đọc thẳng DB, với bao nhiêu tiến trình / bản sao cũng vậy.
 *
 * Bản chụp giữ MỘT chuỗi JSON của cả state (không giữ object), kèm vị trí của từng dòng trong chuỗi: mỗi lần đọc
 * `JSON.parse` ra bản sao riêng cho bên gọi (bên gọi được sửa thoải mái như trước), không ai sửa được bản trong bộ nhớ,
 * bộ gom rác không phải duyệt cả cây object lớn, và lần tải lại cắt lấy đúng đoạn JSON của dòng chưa đổi.
 */

const HISTORY_SOURCE = PROCEDURE_HISTORY_SOURCE_TYPE;
const HISTORY_CATEGORY = PROCEDURE_HISTORY_DEFINITION_CATEGORY;

/** Dấu của dòng `runtime_state`: `version` tăng dần (kho + trigger), `xmin` đổi ở mọi lần ghi dòng đó. */
export interface ProcedureStateToken {
  readonly version: bigint;
  readonly xmin: string;
}

/** Một dòng quy trình hoặc hồ sơ trong bản chụp, đúng thứ tự câu đọc của kho. */
export interface ProcedureStateRow {
  readonly id: string;
  /** Quy trình: `<version_id>:<xmin của dòng versions>`; hồ sơ: `xmin` của dòng instances. */
  readonly token: string;
  /** Vị trí JSON của dòng trong `ProcedureStateSnapshot.json` (`json.slice(start, end)`). */
  readonly start: number;
  readonly end: number;
}

export interface ProcedureStateSnapshot {
  readonly token: ProcedureStateToken;
  /** Mốc tạo bản chụp (ms), để giới hạn tuổi bản chụp. */
  readonly loadedAt: number;
  /** JSON của cả state, đúng như kho trả về cho bên gọi. */
  readonly json: string;
  /**
   * Bảng chiếu trống: `json` là nguyên JSON của `runtime_state.state` (đường cũ trước khi có bảng chiếu) và hai danh
   * sách dòng rỗng.
   */
  readonly legacy: boolean;
  readonly definitions: readonly ProcedureStateRow[];
  readonly instances: readonly ProcedureStateRow[];
}

/** Chuỗi JSON của các dòng vừa ghi trong transaction này, để khỏi đọc lại từ DB ngay sau khi ghi. */
export interface ProcedureWrittenRows {
  /** Theo id hồ sơ: đúng chuỗi đã ghi vào `instances.snapshot`. */
  readonly instances: Map<string, string>;
  /** Theo id dòng `versions`: đúng chuỗi đã ghi vào `versions.snapshot`. */
  readonly versions: Map<string, string>;
}

/** Kết nối chạy được SQL: Pool, PoolClient hoặc bản giả trong test. */
export interface ProcedureStateQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export const STATE_VERSION_COLUMN_SQL = `SELECT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = to_regclass('procedure_schema.runtime_state') AND attname = 'version' AND NOT attisdropped
  ) AS versioned`;

export const STATE_TOKEN_SQL =
  'SELECT version::text AS version, xmin::text AS xmin FROM procedure_schema.runtime_state WHERE singleton = true';

/** Cùng tập và thứ tự với câu đọc quy trình cũ (`ORDER BY d.name`), thêm `d.id` để thứ tự của tên trùng cố định. */
export const LIST_DEFINITIONS_SQL = `SELECT d.id::text AS id, v.id::text AS version_id, v.xmin::text AS xmin
    FROM procedure_schema.definitions d JOIN procedure_schema.versions v ON v.id = d.current_version_id
   WHERE d.category IS DISTINCT FROM $1
   ORDER BY d.name, d.id`;

/** Cùng tập và thứ tự với câu đọc hồ sơ cũ (`ORDER BY started_at DESC`), thêm `id` để thứ tự cố định. */
export const LIST_INSTANCES_SQL = `SELECT id::text AS id, xmin::text AS xmin
    FROM procedure_schema.instances
   WHERE source_type IS DISTINCT FROM $1
   ORDER BY started_at DESC, id`;

export const FETCH_VERSIONS_SQL =
  'SELECT id::text AS id, snapshot::text AS json FROM procedure_schema.versions WHERE id = ANY($1::uuid[])';

/** `definitionId` rỗng trong snapshot thì lấy cột `definition_id`, như `{ ...snapshot, definitionId: a || b }` trước đây. */
export const FETCH_INSTANCES_SQL = `SELECT id::text AS id,
         (CASE WHEN coalesce(snapshot->>'definitionId', '') = ''
               THEN snapshot || jsonb_build_object('definitionId', definition_id)
               ELSE snapshot END)::text AS json
    FROM procedure_schema.instances
   WHERE id = ANY($1::uuid[]) AND source_type IS DISTINCT FROM $2`;

/** `legacy.idempotency ?? {}` của câu đọc cũ, nhưng chỉ lấy đúng nhánh đó của JSON. */
export const IDEMPOTENCY_SQL = `SELECT CASE WHEN jsonb_typeof(state->'idempotency') IS NULL OR jsonb_typeof(state->'idempotency') = 'null'
         THEN '{}' ELSE (state->'idempotency')::text END AS json
    FROM procedure_schema.runtime_state WHERE singleton = true`;

export const LEGACY_STATE_SQL =
  'SELECT state::text AS json FROM procedure_schema.runtime_state WHERE singleton = true';

export function emptyProcedureState(): ProcedureTenantState {
  return { definitions: [], instances: [], idempotency: {} };
}

export function readStateToken(row: unknown): ProcedureStateToken | undefined {
  const value = row as { version?: unknown; xmin?: unknown } | undefined;
  if (!value || value.version == null || value.xmin == null) return undefined;
  return { version: BigInt(String(value.version)), xmin: String(value.xmin) };
}

export function sameStateToken(left: ProcedureStateToken, right: ProcedureStateToken): boolean {
  return left.version === right.version && left.xmin === right.xmin;
}

/** Bản chụp `snapshot` có đủ mới so với dấu vừa thấy ở DB không: đúng dấu đó, hoặc phiên bản sau nó. */
export function coversStateToken(snapshot: ProcedureStateSnapshot, observed: ProcedureStateToken): boolean {
  return sameStateToken(snapshot.token, observed) || snapshot.token.version > observed.version;
}

export function snapshotJson(snapshot: ProcedureStateSnapshot): string {
  return snapshot.json;
}

function rowJson(snapshot: ProcedureStateSnapshot, row: ProcedureStateRow): string {
  return snapshot.json.slice(row.start, row.end);
}

/** Ghép JSON của cả state từ JSON từng dòng, nhớ vị trí từng dòng để lần tải lại cắt lại được. */
export function buildProcedureStateSnapshot(
  token: ProcedureStateToken,
  loadedAt: number,
  definitions: readonly { id: string; token: string; json: string }[],
  instances: readonly { id: string; token: string; json: string }[],
  idempotencyJson: string,
): ProcedureStateSnapshot {
  const parts: string[] = [];
  let length = 0;
  const push = (text: string) => {
    parts.push(text);
    length += text.length;
  };
  const place = (rows: readonly { id: string; token: string; json: string }[]): ProcedureStateRow[] =>
    rows.map((row, index) => {
      if (index > 0) push(',');
      const start = length;
      push(row.json);
      return { id: row.id, token: row.token, start, end: length };
    });
  push('{"definitions":[');
  const definitionRows = place(definitions);
  push('],"instances":[');
  const instanceRows = place(instances);
  push('],"idempotency":');
  push(idempotencyJson);
  push('}');
  return { token, loadedAt, json: parts.join(''), legacy: false, definitions: definitionRows, instances: instanceRows };
}

/** Bản sao riêng (bên gọi sửa được) của state trong bản chụp; JSON `null` của state cũ thành state rỗng như trước. */
export function parseStateJson(json: string): ProcedureTenantState {
  return (JSON.parse(json) as ProcedureTenantState | null) ?? emptyProcedureState();
}

export function snapshotChars(snapshot: ProcedureStateSnapshot): number {
  return snapshot.json.length;
}

/**
 * Dựng bản chụp ứng với `token` từ DB `db`. Bên gọi bảo đảm `token` và mọi câu đọc ở đây cùng một ảnh chụp DB
 * (REPEATABLE READ, hoặc đang giữ khoá FOR UPDATE của dòng runtime_state).
 *
 * Dòng có dấu trùng với `previous` dùng lại chuỗi JSON cũ; dòng vừa ghi trong transaction này lấy từ `written`; còn lại
 * mới đọc snapshot từ DB. Một thao tác thường chỉ đổi một hồ sơ, nên lần tải lại chỉ đọc một snapshot thay vì tất cả.
 */
export async function loadProcedureStateSnapshot(
  db: ProcedureStateQueryable,
  token: ProcedureStateToken,
  previous: ProcedureStateSnapshot | undefined,
  written: ProcedureWrittenRows | undefined,
  loadedAt: number,
): Promise<ProcedureStateSnapshot> {
  const definitions = (await db.query(LIST_DEFINITIONS_SQL, [HISTORY_CATEGORY])).rows as {
    id: string;
    version_id: string;
    xmin: string;
  }[];
  const instances = (await db.query(LIST_INSTANCES_SQL, [HISTORY_SOURCE])).rows as { id: string; xmin: string }[];
  if (definitions.length === 0 && instances.length === 0) {
    // Như câu đọc cũ: bảng chiếu trống thì state là nguyên JSON của runtime_state.
    const legacy = (await db.query(LEGACY_STATE_SQL)).rows[0] as { json?: string | null } | undefined;
    return { token, loadedAt, json: legacy?.json ?? 'null', legacy: true, definitions: [], instances: [] };
  }
  const idempotency = (await db.query(IDEMPOTENCY_SQL)).rows[0] as { json?: string | null } | undefined;

  const keptDefinitions = new Map(previous?.definitions.map((row) => [row.id, row]) ?? []);
  const definitionRows = definitions.map((row) => {
    const rowToken = `${row.version_id}:${row.xmin}`;
    const kept = keptDefinitions.get(row.id);
    return {
      id: row.id,
      versionId: row.version_id,
      token: rowToken,
      json: kept?.token === rowToken && previous ? rowJson(previous, kept) : written?.versions.get(row.version_id),
    };
  });
  const missingVersions = definitionRows.filter((row) => row.json === undefined).map((row) => row.versionId);
  if (missingVersions.length > 0) {
    const fetched = new Map(
      ((await db.query(FETCH_VERSIONS_SQL, [missingVersions])).rows as { id: string; json: string }[]).map((row) => [
        row.id,
        row.json,
      ]),
    );
    for (const row of definitionRows) if (row.json === undefined) row.json = fetched.get(row.versionId);
  }

  const keptInstances = new Map(previous?.instances.map((row) => [row.id, row]) ?? []);
  const instanceRows = instances.map((row) => {
    const kept = keptInstances.get(row.id);
    return {
      id: row.id,
      token: row.xmin,
      json: kept?.token === row.xmin && previous ? rowJson(previous, kept) : written?.instances.get(row.id),
    };
  });
  const missingInstances = instanceRows.filter((row) => row.json === undefined).map((row) => row.id);
  if (missingInstances.length > 0) {
    const fetched = new Map(
      ((await db.query(FETCH_INSTANCES_SQL, [missingInstances, HISTORY_SOURCE])).rows as { id: string; json: string }[]).map(
        (row) => [row.id, row.json],
      ),
    );
    for (const row of instanceRows) if (row.json === undefined) row.json = fetched.get(row.id);
  }

  // Cùng ảnh chụp thì không thể thiếu dòng; thiếu nghĩa là có ai ghi lách khoá. Thà báo lỗi còn hơn trả state lệch.
  if (definitionRows.some((row) => row.json === undefined) || instanceRows.some((row) => row.json === undefined)) {
    throw new Error('State Quy trình đổi trong lúc đang đọc; thử lại.');
  }
  return buildProcedureStateSnapshot(
    token,
    loadedAt,
    definitionRows.map(({ id, token: rowToken, json }) => ({ id, token: rowToken, json: json as string })),
    instanceRows.map(({ id, token: rowToken, json }) => ({ id, token: rowToken, json: json as string })),
    idempotency?.json ?? '{}',
  );
}

export interface ProcedureStateCacheOptions {
  readonly enabled: boolean;
  /**
   * Tuổi tối đa một bản chụp được dùng mà không dò lại từng dòng (ms). Chỉ để chặn trên độ trễ với lần ghi lách cả kho
   * lẫn trigger (ví dụ chạy với `session_replication_role = replica`); mọi lần ghi khác đổi dấu runtime_state nên được
   * thấy ngay ở lần đọc kế tiếp.
   */
  readonly maxAgeMs: number;
  /** Bản chụp lớn hơn số ký tự này thì không giữ (vẫn trả kết quả, chỉ không cache). */
  readonly maxChars: number;
  readonly now: () => number;
}

export const DEFAULT_STATE_CACHE_MAX_AGE_MS = 60_000;
export const DEFAULT_STATE_CACHE_MAX_CHARS = 64 * 1024 * 1024;

/** `PROCEDURE_STATE_CACHE=off|0|false` tắt cache (về đúng đường đọc cũ); mặc định bật. */
export function stateCacheOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): ProcedureStateCacheOptions {
  const flag = String(env['PROCEDURE_STATE_CACHE'] ?? '').trim().toLowerCase();
  const number = (value: string | undefined, fallback: number) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };
  return {
    enabled: !['off', '0', 'false', 'no'].includes(flag),
    maxAgeMs: number(env['PROCEDURE_STATE_CACHE_MAX_AGE_MS'], DEFAULT_STATE_CACHE_MAX_AGE_MS),
    maxChars: number(env['PROCEDURE_STATE_CACHE_MAX_CHARS'], DEFAULT_STATE_CACHE_MAX_CHARS),
    now: () => Date.now(),
  };
}

/**
 * Bản chụp theo khoá (pool của tenant: pool bị đóng / thay khi đổi cấu hình DB thì bản chụp đi theo). Không tự đọc DB:
 * kho Postgres quyết định khi nào hỏi dấu, khi nào tải lại.
 */
export class ProcedureStateCache<TKey extends object> {
  private readonly snapshots = new WeakMap<TKey, ProcedureStateSnapshot>();
  private readonly pending = new WeakMap<TKey, Promise<ProcedureStateSnapshot | undefined>>();

  constructor(private readonly options: ProcedureStateCacheOptions) {}

  get enabled(): boolean {
    return this.options.enabled;
  }

  now(): number {
    return this.options.now();
  }

  /** Bản chụp gần nhất bất kể tuổi và dấu: chỉ để dùng lại dòng chưa đổi khi tải lại. */
  peek(key: TKey): ProcedureStateSnapshot | undefined {
    return this.snapshots.get(key);
  }

  /** Bản chụp dùng được ngay cho dấu `token` vừa đọc ở DB. */
  hit(key: TKey, token: ProcedureStateToken): ProcedureStateSnapshot | undefined {
    const snapshot = this.snapshots.get(key);
    if (!snapshot || !sameStateToken(snapshot.token, token)) return undefined;
    return this.options.now() - snapshot.loadedAt < this.options.maxAgeMs ? snapshot : undefined;
  }

  /** Giữ bản chụp, trừ khi đã giữ bản có phiên bản mới hơn (hai lần tải chạy song song về không đúng thứ tự). */
  remember(key: TKey, snapshot: ProcedureStateSnapshot): void {
    if (!this.options.enabled) return;
    const current = this.snapshots.get(key);
    if (current && current.token.version > snapshot.token.version) return;
    if (snapshotChars(snapshot) > this.options.maxChars) {
      this.snapshots.delete(key);
      return;
    }
    this.snapshots.set(key, snapshot);
  }

  forget(key: TKey): void {
    this.snapshots.delete(key);
  }

  /**
   * Gộp các lần tải lại chạy cùng lúc: nhiều request cùng thấy dấu mới thì chỉ một lần tải; lần tải đang chạy dùng được
   * nếu kết quả của nó không cũ hơn dấu mà bên gọi đã thấy.
   */
  async load(
    key: TKey,
    observed: ProcedureStateToken,
    start: () => Promise<ProcedureStateSnapshot | undefined>,
  ): Promise<ProcedureStateSnapshot | undefined> {
    const running = this.pending.get(key);
    if (running) {
      const shared = await running.catch(() => undefined);
      if (shared && coversStateToken(shared, observed)) return shared;
    }
    const promise = start();
    this.pending.set(key, promise);
    try {
      return await promise;
    } finally {
      if (this.pending.get(key) === promise) this.pending.delete(key);
    }
  }
}
