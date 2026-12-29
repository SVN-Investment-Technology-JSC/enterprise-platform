import { encryptedVersion, isEncryptedValue, newDataKey, unwrapDataKey, wrapDataKey, type MessageField } from './cipher.js';
import { messageCryptoConfig, warnOnce, type MessageCryptoConfig } from './config.js';
import { openJsonGroupStrict, openJsonKeysStrict, sealJsonGroup, sealJsonKeys, type JsonGroupSpec, type JsonKeyKind } from './json-fields.js';
import {
  MESSAGE_KEY_CACHE_TTL_MS,
  forgetMessageCipher,
  loadKeyRows,
  messageCipher,
  messageKeysReady,
  unwrapRows,
  type MessageCipher,
  type Queryable,
} from './tenant-cipher.js';

/**
 * Bộ máy job nền chuyển dữ liệu sang bản mã (và ngược lại khi rollback), chạy trong `apps/worker` theo biến `CHAT_ENCRYPTION_JOB`:
 * - `encrypt`: bọc lại DEK sang khoá chủ hiện hành; mã hoá bản rõ cũ; mã hoá lại bản mã của phiên bản DEK cũ về phiên bản đang dùng;
 *   dựng `search_tokens`. Cần `CHAT_ENCRYPTION=on`.
 * - `rotate`: như `encrypt` nhưng trước đó tạo phiên bản DEK mới (một lần cho mỗi nhãn `CHAT_ENCRYPTION_ROTATE_ID`) và chờ
 *   2 × thời gian giữ khoá trong bộ nhớ để mọi tiến trình đã nhận phiên bản mới rồi mới mã hoá lại.
 * - `decrypt`: giải mã mọi bản mã về bản rõ, xoá `search_tokens` (rollback). Cần `CHAT_ENCRYPTION=off` và vẫn còn khoá chủ.
 * - không đặt / `off`: không làm gì (dừng job).
 *
 * Mỗi lô đọc tối đa `batchSize` dòng theo khoá chính (con trỏ lưu ở `core_schema.message_encryption_jobs`), cập nhật từng dòng bằng câu
 * UPDATE tự commit có điều kiện "giá trị chưa đổi" (không khoá bảng, không giữ khoá dòng lâu; dòng vừa bị sửa thì để lượt sau). Hết bảng thì
 * đếm lại số dòng còn phải làm; còn thì chạy lượt mới, hết thì đánh dấu xong.
 */

export type MessageEncryptionJobMode = 'encrypt' | 'rotate' | 'decrypt';

interface ColumnSpec {
  readonly column: string;
  readonly field: MessageField;
  /** Cột jsonb: chỉ mã hoá các khoá này (xem `json-fields.ts`). */
  readonly json?: { readonly keys: readonly string[]; readonly kind: JsonKeyKind };
  /** Cột jsonb: gom các khoá này thành MỘT bản mã ở khoá `into` (xem `sealJsonGroup`). */
  readonly group?: JsonGroupSpec;
}

/** Một cột khoá chính (tên + kiểu Postgres để ép kiểu tham số). */
export interface MessageEncryptionKeyColumn {
  readonly name: string;
  readonly cast: string;
}

/**
 * Biến đổi tự do trên một dòng (vd toạ độ ở hai cột số → một cột bản mã): `transform` trả các cột cần đặt lại (undefined = không đổi), `pending`
 * là điều kiện SQL "dòng còn phải làm". Mỗi UPDATE kèm điều kiện mọi cột trong `columns` chưa đổi.
 */
export interface MessageEncryptionRowTransform {
  readonly columns: readonly MessageEncryptionKeyColumn[];
  transform(cipher: MessageCipher, mode: 'encrypt' | 'decrypt', row: Readonly<Record<string, unknown>>, active: number | null): Record<string, unknown> | undefined;
  pending(mode: 'encrypt' | 'decrypt', active: number | null): string;
}

export interface MessageEncryptionTarget {
  /** Khoá tiến độ (mặc định = `table`); hai đích cùng bảng cần khoá khác nhau. */
  readonly key?: string;
  readonly table: string;
  /** Khoá chính để đi theo lô (mặc định `id uuid`); khoá ghép thì con trỏ lưu ở `message_encryption_jobs.last_key` (migration core 0091). */
  readonly keyColumns?: readonly MessageEncryptionKeyColumn[];
  readonly columns: readonly ColumnSpec[];
  /** Biến đổi tự do thay cho `columns` (xem `MessageEncryptionRowTransform`). */
  readonly custom?: MessageEncryptionRowTransform;
  /** Cột HMAC tìm kiếm (`search_tokens`, `preview_tokens`) dựng từ bản rõ của cột đầu tiên. */
  readonly tokens?: string;
  /** Lọc thêm (vd chỉ nhật ký kiểm duyệt). */
  readonly where?: string;
}

const DEFAULT_KEY: readonly MessageEncryptionKeyColumn[] = [{ name: 'id', cast: 'uuid' }];

export interface MessageEncryptionJobOptions {
  readonly mode: MessageEncryptionJobMode;
  /** Các bảng/cột job đi qua, theo thứ tự (mỗi phân hệ khai báo đích của mình, worker gộp lại). */
  readonly targets: readonly MessageEncryptionTarget[];
  /** Nhãn lần xoay (bắt buộc với `rotate`). */
  readonly rotateId?: string | null;
  readonly batchSize?: number;
  /** Thời gian tối đa cho một lần gọi `runMessageEncryptionJob` (ms) trên một tenant. */
  readonly budgetMs?: number;
  /** Thời gian chờ sau khi tạo phiên bản mới trước khi mã hoá lại (mặc định 2 × TTL bộ nhớ đệm khoá). */
  readonly rotationDelayMs?: number;
  readonly now?: () => number;
}

export interface MessageEncryptionJobResult {
  readonly state: 'skipped' | 'working' | 'done';
  readonly reason?: string;
  readonly rowsChanged: number;
  readonly rewrapped: number;
  readonly createdVersion?: number;
}

/** Đọc lệnh job từ biến môi trường; null = không chạy. */
export function messageEncryptionJobFromEnv(env: Readonly<Record<string, string | undefined>>): Omit<MessageEncryptionJobOptions, 'targets'> | null {
  const mode = (env.CHAT_ENCRYPTION_JOB ?? '').trim().toLowerCase();
  if (mode !== 'encrypt' && mode !== 'rotate' && mode !== 'decrypt') return null;
  const batch = Number(env.CHAT_ENCRYPTION_JOB_BATCH ?? 200);
  return {
    mode,
    rotateId: env.CHAT_ENCRYPTION_ROTATE_ID?.trim() || null,
    batchSize: Number.isFinite(batch) ? Math.min(Math.max(Math.trunc(batch), 10), 2000) : 200,
  };
}

const ROTATE_ID = /^[A-Za-z0-9._-]{1,64}$/;

/** Bọc lại các DEK đang bọc bằng khoá chủ cũ sang khoá chủ hiện hành (DEK không đổi nên không phải mã hoá lại dữ liệu). */
async function rewrapKeys(db: Queryable, config: MessageCryptoConfig): Promise<number> {
  const current = config.currentKek;
  if (!current) return 0;
  const kek = config.keks.get(current) as Buffer;
  const rows = await loadKeyRows(db);
  const { keys } = unwrapRows(rows, config);
  let changed = 0;
  for (const row of rows) {
    if (row.kek_version === current) continue;
    const oldKek = config.keks.get(row.kek_version);
    if (!oldKek || !keys.has(row.version)) continue;
    // Giải bọc lại để lấy DEK thô (khoá đã suy ra không giữ DEK gốc).
    const dek = unwrapDataKey(oldKek, row.kek_version, row.version, row.wrapped_key);
    const result = await db.query(
      `UPDATE core_schema.message_encryption_keys SET wrapped_key = $2, kek_version = $3, rewrapped_at = now()
        WHERE version = $1 AND kek_version = $4`,
      [row.version, wrapDataKey(kek, current, row.version, dek), current, row.kek_version],
    );
    dek.fill(0);
    changed += result.rowCount ?? 0;
  }
  return changed;
}

/** Tạo phiên bản DEK mới cho nhãn xoay `label` (một lần), đổi dòng đang dùng trong cùng một câu lệnh. */
async function ensureRotation(db: Queryable, config: MessageCryptoConfig, label: string, attempt = 0): Promise<{ version: number; createdAt: number; created: boolean }> {
  const existing = await db.query<{ version: number; created_at: Date }>(
    `SELECT version, created_at FROM core_schema.message_encryption_keys WHERE label = $1`,
    [label],
  );
  if (existing.rows[0]) return { version: existing.rows[0].version, createdAt: new Date(existing.rows[0].created_at).getTime(), created: false };
  const kekVersion = config.currentKek as string;
  const kek = config.keks.get(kekVersion) as Buffer;
  const max = await db.query<{ max: number | null }>(`SELECT max(version) AS max FROM core_schema.message_encryption_keys`);
  const version = (max.rows[0]?.max ?? 0) + 1;
  const dek = newDataKey();
  const wrapped = wrapDataKey(kek, kekVersion, version, dek);
  dek.fill(0);
  // Một câu lệnh (CTE) = một giao dịch: bỏ dòng đang dùng rồi thêm dòng mới đang dùng. Nhãn trùng (tiến trình khác vừa tạo) thì không đổi gì.
  const inserted = await db.query<{ version: number; created_at: Date }>(
    `WITH retire AS (
       UPDATE core_schema.message_encryption_keys SET is_active = false, retired_at = now()
        WHERE is_active AND NOT EXISTS (SELECT 1 FROM core_schema.message_encryption_keys WHERE label = $4)
       RETURNING version
     )
     INSERT INTO core_schema.message_encryption_keys (version, wrapped_key, kek_version, label, is_active)
     SELECT $1, $2, $3, $4, true
      WHERE NOT EXISTS (SELECT 1 FROM core_schema.message_encryption_keys WHERE label = $4)
        AND (SELECT count(*) FROM retire) >= 0 -- đọc kết quả CTE để bỏ dòng cũ XONG trước khi thêm dòng mới
     ON CONFLICT DO NOTHING
     RETURNING version, created_at`,
    [version, wrapped, kekVersion, label],
  );
  if (inserted.rows[0]) return { version, createdAt: new Date(inserted.rows[0].created_at).getTime(), created: true };
  // Tiến trình khác vừa tạo cùng lúc: bảo đảm vẫn còn đúng một dòng đang dùng (phiên bản lớn nhất) rồi đọc lại theo nhãn.
  await db.query(
    `UPDATE core_schema.message_encryption_keys SET is_active = true, retired_at = NULL
      WHERE version = (SELECT max(version) FROM core_schema.message_encryption_keys)
        AND NOT EXISTS (SELECT 1 FROM core_schema.message_encryption_keys WHERE is_active)`,
  );
  if (attempt >= 3) throw new Error('Không tạo được phiên bản khoá dữ liệu mới.');
  return ensureRotation(db, config, label, attempt + 1);
}

interface ProgressRow extends Record<string, unknown> {
  last_key: string | null;
  done_at: Date | null;
}

/** Có cột `last_key` chưa (migration core 0091); chưa có thì con trỏ chỉ lưu được ở `last_id uuid`. */
async function jobsHaveKeyColumn(db: Queryable): Promise<boolean> {
  const result = await db.query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'core_schema' AND table_name = 'message_encryption_jobs' AND column_name = 'last_key') AS ok`,
  );
  return Boolean(result.rows[0]?.ok);
}

async function progress(db: Queryable, target: string, mode: 'encrypt' | 'decrypt', version: number, hasKey: boolean): Promise<ProgressRow> {
  await db.query(
    `INSERT INTO core_schema.message_encryption_jobs (target, mode, key_version) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    [target, mode, version],
  );
  const cursor = hasKey
    ? `COALESCE(last_key, CASE WHEN last_id IS NOT NULL THEN json_build_array(last_id)::text END)`
    : `CASE WHEN last_id IS NOT NULL THEN json_build_array(last_id)::text END`;
  return (
    await db.query<ProgressRow>(
      `SELECT ${cursor} AS last_key, done_at FROM core_schema.message_encryption_jobs WHERE target = $1 AND mode = $2 AND key_version = $3`,
      [target, mode, version],
    )
  ).rows[0] as ProgressRow;
}

function targetColumns(target: MessageEncryptionTarget): string[] {
  return [
    ...(target.keyColumns ?? DEFAULT_KEY).map((c) => c.name),
    ...target.columns.map((c) => c.column),
    ...(target.custom?.columns.map((c) => c.name) ?? []),
    ...(target.tokens ? [target.tokens] : []),
  ];
}

async function tableReady(db: Queryable, target: MessageEncryptionTarget): Promise<boolean> {
  const [schema, table] = target.table.split('.');
  const columns = [...new Set(targetColumns(target))];
  const result = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = ANY($3::text[])`,
    [schema, table, columns],
  );
  return (result.rows[0]?.n ?? 0) === columns.length;
}

/** Giá trị mới của một ô theo chế độ; `undefined` = không đổi. */
function transformText(cipher: MessageCipher, mode: 'encrypt' | 'decrypt', field: MessageField, value: string | null, active: number | null): string | undefined {
  if (value === null || value === '') return undefined;
  if (mode === 'decrypt') return isEncryptedValue(value) ? cipher.openStrict(field, value) : undefined;
  if (!isEncryptedValue(value)) return cipher.seal(field, value);
  if (encryptedVersion(value) === active) return undefined;
  return cipher.seal(field, cipher.openStrict(field, value));
}

function transformGroup(
  cipher: MessageCipher,
  mode: 'encrypt' | 'decrypt',
  field: MessageField,
  group: JsonGroupSpec,
  value: Record<string, unknown>,
  active: number | null,
): Record<string, unknown> | undefined {
  const sealed = value[group.into];
  if (mode === 'decrypt') return isEncryptedValue(sealed) ? openJsonGroupStrict(cipher, field, value, group) : undefined;
  let current = value;
  if (isEncryptedValue(sealed)) {
    if (encryptedVersion(sealed) === active) return undefined;
    current = openJsonGroupStrict(cipher, field, value, group);
  }
  const next = sealJsonGroup(cipher, field, current, group);
  return next === value ? undefined : next;
}

function transformJson(
  cipher: MessageCipher,
  mode: 'encrypt' | 'decrypt',
  spec: ColumnSpec,
  value: Record<string, unknown> | null,
  active: number | null,
): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  if (spec.group) return transformGroup(cipher, mode, spec.field, spec.group, value, active);
  const json = spec.json as NonNullable<ColumnSpec['json']>;
  if (mode === 'decrypt') {
    const next = openJsonKeysStrict(cipher, spec.field, value, json.keys, json.kind);
    return next === value ? undefined : next;
  }
  let out: Record<string, unknown> | null = null;
  for (const key of json.keys) {
    const current = value[key];
    if (!isEncryptedValue(current) || encryptedVersion(current) === active) continue;
    out ??= { ...value };
    out[key] = cipher.seal(spec.field, cipher.openStrict(spec.field, current));
  }
  const sealed = sealJsonKeys(cipher, spec.field, out ?? value, json.keys, json.kind);
  return sealed === value ? undefined : sealed;
}

/** Điều kiện SQL "dòng còn phải làm" để đếm lại khi hết một lượt. */
function pendingSql(target: MessageEncryptionTarget, mode: 'encrypt' | 'decrypt', active: number | null): string {
  const parts: string[] = [];
  for (const spec of target.columns) {
    if (spec.group) {
      const text = `(${spec.column} ->> '${spec.group.into}')`;
      if (mode === 'decrypt') parts.push(`${text} LIKE 'enc:%'`);
      else {
        const keys = spec.group.keys.map((key) => `'${key}'`).join(',');
        parts.push(`(${spec.column} ?| ARRAY[${keys}]::text[] OR (${text} LIKE 'enc:%' AND ${text} NOT LIKE 'enc:v1:${active}:%'))`);
      }
    } else if (spec.json) {
      for (const key of spec.json.keys) {
        const type = `jsonb_typeof(${spec.column} -> '${key}')`;
        const text = `(${spec.column} ->> '${key}')`;
        if (mode === 'decrypt') parts.push(`(${type} = 'string' AND ${text} LIKE 'enc:%')`);
        else if (spec.json.kind === 'string') parts.push(`(${type} = 'string' AND ${text} <> '' AND ${text} NOT LIKE 'enc:v1:${active}:%')`);
        else parts.push(`(${type} IS NOT NULL AND ${type} <> 'null' AND NOT (${type} = 'string' AND ${text} LIKE 'enc:v1:${active}:%'))`);
      }
    } else if (mode === 'decrypt') parts.push(`${spec.column} LIKE 'enc:%'`);
    else parts.push(`(${spec.column} <> '' AND ${spec.column} NOT LIKE 'enc:v1:${active}:%')`);
  }
  if (target.custom) parts.push(`(${target.custom.pending(mode, active)})`);
  if (target.tokens) parts.push(mode === 'decrypt' ? `${target.tokens} IS NOT NULL` : `(${target.tokens} IS NULL AND ${target.columns[0]?.column} LIKE 'enc:%')`);
  return `(${parts.join(' OR ')})${target.where ? ` AND ${target.where}` : ''}`;
}

interface PlannedUpdate {
  readonly sets: string[];
  readonly guards: string[];
  readonly values: unknown[];
}

/** Các cột phải đặt lại của một dòng (rỗng = không đổi). `values` bắt đầu sau các tham số khoá. */
function planRow(cipher: MessageCipher, target: MessageEncryptionTarget, mode: 'encrypt' | 'decrypt', row: Record<string, unknown>, version: number, offset: number): PlannedUpdate {
  const sets: string[] = [];
  const guards: string[] = [];
  const values: unknown[] = [];
  const param = (value: unknown) => {
    values.push(value);
    return `$${offset + values.length}`;
  };
  for (const spec of target.columns) {
    const old = row[spec.column];
    const isJson = Boolean(spec.json || spec.group);
    let next: unknown;
    try {
      next = isJson
        ? transformJson(cipher, mode, spec, old as Record<string, unknown> | null, version)
        : transformText(cipher, mode, spec.field, old as string | null, version);
    } catch {
      warnOnce(`Job mã hoá: bỏ qua dòng không giải mã được ở ${target.table}.${spec.column} (thiếu khoá cũ?).`, 'error');
      next = undefined;
    }
    if (next === undefined) continue;
    sets.push(`${spec.column} = ${param(isJson ? JSON.stringify(next) : next)}${isJson ? '::jsonb' : ''}`);
    guards.push(isJson ? `${spec.column} = ${param(JSON.stringify(old))}::jsonb` : `${spec.column} = ${param(old)}`);
  }
  if (target.custom) {
    let changes: Record<string, unknown> | undefined;
    try {
      changes = target.custom.transform(cipher, mode, row, version);
    } catch {
      warnOnce(`Job mã hoá: bỏ qua dòng không giải mã được ở ${target.table} (thiếu khoá cũ?).`, 'error');
      changes = undefined;
    }
    if (changes) {
      for (const column of target.custom.columns) {
        if (column.name in changes) sets.push(`${column.name} = ${param(changes[column.name])}::${column.cast}`);
      }
      for (const column of target.custom.columns) guards.push(`${column.name} IS NOT DISTINCT FROM ${param(row[column.name])}::${column.cast}`);
    }
  }
  if (target.tokens) {
    const body = row[target.columns[0]?.column as string] as string | null;
    if (mode === 'decrypt') {
      if (!row.no_tokens) sets.push(`${target.tokens} = NULL`);
    } else if (sets.length > 0 || (row.no_tokens && isEncryptedValue(body))) {
      let plain = '';
      try {
        plain = body ? cipher.openStrict(target.columns[0]?.field as MessageField, body) : '';
      } catch {
        plain = '';
      }
      if (plain) sets.push(`${target.tokens} = ${param(cipher.searchTokens(target.columns[0]?.field as MessageField, plain))}::bigint[]`);
    }
  }
  return { sets, guards, values };
}

async function processTarget(
  db: Queryable,
  cipher: MessageCipher,
  target: MessageEncryptionTarget,
  mode: 'encrypt' | 'decrypt',
  batchSize: number,
  deadline: number,
  now: () => number,
  hasKey: boolean,
): Promise<{ done: boolean; changed: number }> {
  const version = mode === 'decrypt' ? 0 : (cipher.activeVersion as number);
  const key = target.key ?? target.table;
  const keyColumns = target.keyColumns ?? DEFAULT_KEY;
  const simpleKey = keyColumns.length === 1 && keyColumns[0]?.cast === 'uuid';
  // Khoá không phải một cột uuid mà chưa có `last_key` (chưa chạy migration 0091): bỏ qua đích này, lần sau làm.
  if (!simpleKey && !hasKey) return { done: false, changed: 0 };
  const state = await progress(db, key, mode, version, hasKey);
  if (state.done_at) return { done: true, changed: 0 };
  let cursor: unknown[] | null = state.last_key ? (JSON.parse(state.last_key) as unknown[]) : null;
  let changed = 0;
  const keyNames = keyColumns.map((c) => c.name);
  const columns = [...new Set([...target.columns.map((c) => c.column), ...(target.custom?.columns.map((c) => c.name) ?? [])])].filter(
    (name) => !keyNames.includes(name),
  );
  const select = [...keyNames, ...columns, ...(target.tokens ? [`${target.tokens} IS NULL AS no_tokens`] : [])].join(', ');
  const tuple = (offset: number) => `(${keyColumns.map((c, i) => `$${offset + i}::${c.cast}`).join(', ')})`;
  const saveCursor = async (value: unknown[] | null, extra: string, params: unknown[]) => {
    const text = value ? JSON.stringify(value) : null;
    const lastId = simpleKey && value ? value[0] : null;
    await db.query(
      `UPDATE core_schema.message_encryption_jobs
          SET last_id = $4::uuid${hasKey ? ', last_key = $5::text' : ''}, updated_at = now()${extra}
        WHERE target = $1 AND mode = $2 AND key_version = $3`,
      [key, mode, version, lastId, ...(hasKey ? [text] : []), ...params],
    );
  };
  while (now() < deadline) {
    const after = cursor ? ` AND (${keyNames.join(', ')}) > ${tuple(2)}` : '';
    const rows = (
      await db.query<Record<string, unknown>>(
        `SELECT ${select} FROM ${target.table}
          WHERE TRUE${after}${target.where ? ` AND ${target.where}` : ''}
          ORDER BY ${keyNames.join(', ')} LIMIT $1`,
        [batchSize, ...(cursor ?? [])],
      )
    ).rows;
    for (const row of rows) {
      const plan = planRow(cipher, target, mode, row, version, keyColumns.length);
      if (plan.sets.length === 0) continue;
      const keyWhere = keyColumns.map((c, i) => `${c.name} = $${i + 1}::${c.cast}`).join(' AND ');
      const result = await db.query(
        `UPDATE ${target.table} SET ${plan.sets.join(', ')} WHERE ${keyWhere}${plan.guards.length ? ` AND ${plan.guards.join(' AND ')}` : ''}`,
        [...keyNames.map((name) => row[name]), ...plan.values],
      );
      changed += result.rowCount ?? 0;
    }
    const last = rows[rows.length - 1];
    if (last) cursor = keyNames.map((name) => last[name]);
    if (rows.length < batchSize) {
      // Hết bảng: đếm lại phần còn sót (dòng ghi chen giữa lượt, dòng bị sửa đúng lúc job cập nhật).
      const left = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${target.table} WHERE ${pendingSql(target, mode, version)}`);
      const remaining = left.rows[0]?.n ?? 0;
      const base = hasKey ? 6 : 5;
      await saveCursor(
        null,
        `, rows_changed = rows_changed + $${base}, passes = passes + 1, done_at = CASE WHEN $${base + 1}::int = 0 THEN now() ELSE NULL END`,
        [changed, remaining],
      );
      return { done: remaining === 0, changed };
    }
    await saveCursor(cursor, `, rows_changed = rows_changed + $${hasKey ? 6 : 5}`, [changed]);
    changed = 0;
  }
  return { done: false, changed };
}

/**
 * Chạy job trên MỘT tenant trong giới hạn thời gian `budgetMs`; gọi lặp lại (worker gọi theo nhịp) cho tới khi trả `done`.
 * An toàn khi chạy song song nhiều worker (điều kiện "giá trị chưa đổi" ở mỗi UPDATE), dù tốn công gấp đôi.
 */
export async function runMessageEncryptionJob(db: Queryable, options: MessageEncryptionJobOptions): Promise<MessageEncryptionJobResult> {
  const now = options.now ?? Date.now;
  const config = messageCryptoConfig();
  if (!(await messageKeysReady(db))) return { state: 'skipped', reason: 'Chưa chạy migration core 0090.', rowsChanged: 0, rewrapped: 0 };
  if (options.mode === 'decrypt') {
    if (config.requested) return { state: 'skipped', reason: 'Giải mã ngược cần CHAT_ENCRYPTION=off trước.', rowsChanged: 0, rewrapped: 0 };
    if (config.keks.size === 0) return { state: 'skipped', reason: 'Thiếu CHAT_ENCRYPTION_KEYS để giải mã.', rowsChanged: 0, rewrapped: 0 };
  } else if (!config.writeEnabled) {
    return { state: 'skipped', reason: 'Cần CHAT_ENCRYPTION=on và khoá chủ hợp lệ.', rowsChanged: 0, rewrapped: 0 };
  }
  const rewrapped = options.mode === 'decrypt' ? 0 : await rewrapKeys(db, config);
  let createdVersion: number | undefined;
  if (options.mode === 'rotate') {
    if (!options.rotateId || !ROTATE_ID.test(options.rotateId)) {
      return { state: 'skipped', reason: 'Xoay khoá cần CHAT_ENCRYPTION_ROTATE_ID (chữ, số, . _ -; tối đa 64 ký tự).', rowsChanged: 0, rewrapped };
    }
    const rotation = await ensureRotation(db, config, options.rotateId);
    if (rotation.created) createdVersion = rotation.version;
    const wait = options.rotationDelayMs ?? 2 * MESSAGE_KEY_CACHE_TTL_MS;
    if (now() - rotation.createdAt < wait) return { state: 'working', reason: 'Chờ mọi tiến trình nhận khoá mới.', rowsChanged: 0, rewrapped, createdVersion };
  }
  // Đọc khoá trực tiếp (không qua bộ nhớ đệm) để chắc chắn dùng phiên bản đang dùng mới nhất.
  forgetMessageCipher(db);
  const cipher = await messageCipher(db);
  forgetMessageCipher(db);
  const mode = options.mode === 'decrypt' ? 'decrypt' : 'encrypt';
  if (mode === 'encrypt' && cipher.activeVersion === null) {
    return { state: 'skipped', reason: 'Không có khoá dữ liệu đang dùng.', rowsChanged: 0, rewrapped, createdVersion };
  }
  const deadline = now() + (options.budgetMs ?? 5_000);
  const batchSize = options.batchSize ?? 200;
  let rowsChanged = 0;
  let allDone = true;
  const hasKey = await jobsHaveKeyColumn(db);
  for (const target of options.targets) {
    if (!(await tableReady(db, target))) continue;
    if (now() >= deadline) {
      allDone = false;
      break;
    }
    const result = await processTarget(db, cipher, target, mode, batchSize, deadline, now, hasKey);
    rowsChanged += result.changed;
    if (!result.done) allDone = false;
  }
  return { state: allDone ? 'done' : 'working', rowsChanged, rewrapped, createdVersion };
}
