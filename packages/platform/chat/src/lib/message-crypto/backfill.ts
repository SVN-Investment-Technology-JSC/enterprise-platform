import { MESSAGE_FIELDS, encryptedVersion, isEncryptedValue, newDataKey, unwrapDataKey, wrapDataKey, type MessageField } from './cipher.js';
import { messageCryptoConfig, warnOnce, type MessageCryptoConfig } from './config.js';
import { openJsonKeysStrict, sealJsonKeys, type JsonKeyKind } from './json-fields.js';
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
 * Job nền chuyển dữ liệu chat sang bản mã (và ngược lại khi rollback), chạy trong `apps/worker` theo biến `CHAT_ENCRYPTION_JOB`:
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
}

export interface MessageEncryptionTarget {
  /** Khoá tiến độ (mặc định = `table`); hai đích cùng bảng cần khoá khác nhau. */
  readonly key?: string;
  readonly table: string;
  readonly columns: readonly ColumnSpec[];
  /** Cột HMAC tìm kiếm (`search_tokens`, `preview_tokens`) dựng từ bản rõ của cột đầu tiên. */
  readonly tokens?: string;
  /** Lọc thêm (vd chỉ nhật ký kiểm duyệt). */
  readonly where?: string;
}

const F = MESSAGE_FIELDS;

/** Tin hệ thống chat nội bộ mang bản sao nội dung: "đã tạo ghi chú" (`title`) và "đã tạo bình chọn" (`question`). */
export const CHAT_SYSTEM_EVENT_SEALED_TYPES = ['note.created', 'poll.created'] as const;
export const CHAT_SYSTEM_EVENT_SEALED_KEYS = ['title', 'question'] as const;

export const MESSAGE_ENCRYPTION_TARGETS: readonly MessageEncryptionTarget[] = [
  { table: 'chat_schema.messages', columns: [{ column: 'body', field: F.chatMessageBody }], tokens: 'search_tokens' },
  {
    key: 'chat_schema.messages#system_event',
    table: 'chat_schema.messages',
    columns: [{ column: 'system_event', field: F.chatSystemEventText, json: { keys: CHAT_SYSTEM_EVENT_SEALED_KEYS, kind: 'string' } }],
    where: `kind = 'system' AND system_event ->> 'type' = ANY('{${CHAT_SYSTEM_EVENT_SEALED_TYPES.join(',')}}'::text[])`,
  },
  { table: 'chat_schema.attachments', columns: [{ column: 'file_name', field: F.chatAttachmentName }] },
  { table: 'chat_schema.group_notes', columns: [{ column: 'title', field: F.chatNoteTitle }, { column: 'body', field: F.chatNoteBody }] },
  { table: 'chat_schema.polls', columns: [{ column: 'question', field: F.chatPollQuestion }] },
  { table: 'chat_schema.poll_options', columns: [{ column: 'label', field: F.chatPollOption }] },
  { table: 'chat_schema.reminders', columns: [{ column: 'title', field: F.chatReminderTitle }] },
  { table: 'connect_schema.messages', columns: [{ column: 'body', field: F.connectMessageBody }], tokens: 'search_tokens' },
  { table: 'connect_schema.conversations', columns: [{ column: 'last_message_preview', field: F.connectPreview }], tokens: 'preview_tokens' },
  { table: 'connect_schema.attachments', columns: [{ column: 'file_name', field: F.connectAttachmentName }] },
  { table: 'connect_schema.internal_notes', columns: [{ column: 'body', field: F.connectInternalNote }] },
  { table: 'connect_schema.group_notes', columns: [{ column: 'title', field: F.connectNoteTitle }, { column: 'body', field: F.connectNoteBody }] },
  { table: 'connect_schema.polls', columns: [{ column: 'question', field: F.connectPollQuestion }] },
  { table: 'connect_schema.poll_options', columns: [{ column: 'label', field: F.connectPollOption }] },
  { table: 'connect_schema.reminders', columns: [{ column: 'title', field: F.connectReminderTitle }] },
  {
    table: 'connect_schema.audit_logs',
    columns: [{ column: 'detail', field: F.connectModerationOriginal, json: { keys: ['original'], kind: 'object' } }],
    where: `action = 'message.moderate'`,
  },
];

export interface MessageEncryptionJobOptions {
  readonly mode: MessageEncryptionJobMode;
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
export function messageEncryptionJobFromEnv(env: Readonly<Record<string, string | undefined>>): MessageEncryptionJobOptions | null {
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
  last_id: string | null;
  done_at: Date | null;
}

async function progress(db: Queryable, target: string, mode: 'encrypt' | 'decrypt', version: number): Promise<ProgressRow> {
  await db.query(
    `INSERT INTO core_schema.message_encryption_jobs (target, mode, key_version) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    [target, mode, version],
  );
  return (
    await db.query<ProgressRow>(
      `SELECT last_id, done_at FROM core_schema.message_encryption_jobs WHERE target = $1 AND mode = $2 AND key_version = $3`,
      [target, mode, version],
    )
  ).rows[0] as ProgressRow;
}

async function tableReady(db: Queryable, target: MessageEncryptionTarget): Promise<boolean> {
  const [schema, table] = target.table.split('.');
  const columns = [...target.columns.map((c) => c.column), ...(target.tokens ? [target.tokens] : [])];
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

function transformJson(
  cipher: MessageCipher,
  mode: 'encrypt' | 'decrypt',
  spec: ColumnSpec,
  value: Record<string, unknown> | null,
  active: number | null,
): Record<string, unknown> | undefined {
  const json = spec.json as NonNullable<ColumnSpec['json']>;
  if (!value || typeof value !== 'object') return undefined;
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
    if (spec.json) {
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
  if (target.tokens) parts.push(mode === 'decrypt' ? `${target.tokens} IS NOT NULL` : `(${target.tokens} IS NULL AND ${target.columns[0]?.column} LIKE 'enc:%')`);
  return `(${parts.join(' OR ')})${target.where ? ` AND ${target.where}` : ''}`;
}

async function processTarget(
  db: Queryable,
  cipher: MessageCipher,
  target: MessageEncryptionTarget,
  mode: 'encrypt' | 'decrypt',
  batchSize: number,
  deadline: number,
  now: () => number,
): Promise<{ done: boolean; changed: number }> {
  const version = mode === 'decrypt' ? 0 : (cipher.activeVersion as number);
  const key = target.key ?? target.table;
  const state = await progress(db, key, mode, version);
  if (state.done_at) return { done: true, changed: 0 };
  let cursor = state.last_id;
  let changed = 0;
  const columns = target.columns.map((c) => c.column);
  const select = ['id', ...columns, ...(target.tokens ? [`${target.tokens} IS NULL AS no_tokens`] : [])].join(', ');
  while (now() < deadline) {
    const rows = (
      await db.query<Record<string, unknown>>(
        `SELECT ${select} FROM ${target.table}
          WHERE ($1::uuid IS NULL OR id > $1::uuid)${target.where ? ` AND ${target.where}` : ''}
          ORDER BY id LIMIT $2`,
        [cursor, batchSize],
      )
    ).rows;
    for (const row of rows) {
      const sets: string[] = [];
      const values: unknown[] = [row.id];
      const guards: string[] = [];
      target.columns.forEach((spec) => {
        const old = row[spec.column];
        let next: unknown;
        try {
          next = spec.json
            ? transformJson(cipher, mode, spec, old as Record<string, unknown> | null, version)
            : transformText(cipher, mode, spec.field, old as string | null, version);
        } catch {
          warnOnce(`Job mã hoá: bỏ qua dòng không giải mã được ở ${target.table}.${spec.column} (thiếu khoá cũ?).`, 'error');
          next = undefined;
        }
        if (next === undefined) return;
        values.push(spec.json ? JSON.stringify(next) : next);
        sets.push(`${spec.column} = $${values.length}${spec.json ? '::jsonb' : ''}`);
        values.push(spec.json ? JSON.stringify(old) : old);
        guards.push(spec.json ? `${spec.column} = $${values.length}::jsonb` : `${spec.column} = $${values.length}`);
      });
      if (target.tokens) {
        const body = row[columns[0] as string] as string | null;
        if (mode === 'decrypt') {
          if (!row.no_tokens) sets.push(`${target.tokens} = NULL`);
        } else if (sets.length > 0 || (row.no_tokens && isEncryptedValue(body))) {
          let plain = '';
          try {
            plain = body ? cipher.openStrict(target.columns[0]?.field as MessageField, body) : '';
          } catch {
            plain = '';
          }
          if (plain) {
            values.push(cipher.searchTokens(target.columns[0]?.field as MessageField, plain));
            sets.push(`${target.tokens} = $${values.length}::bigint[]`);
          }
        }
      }
      if (sets.length === 0) continue;
      const result = await db.query(
        `UPDATE ${target.table} SET ${sets.join(', ')} WHERE id = $1${guards.length ? ` AND ${guards.join(' AND ')}` : ''}`,
        values,
      );
      changed += result.rowCount ?? 0;
    }
    const last = rows[rows.length - 1]?.id as string | undefined;
    if (last) cursor = last;
    if (rows.length < batchSize) {
      // Hết bảng: đếm lại phần còn sót (dòng ghi chen giữa lượt, dòng bị sửa đúng lúc job cập nhật).
      const left = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${target.table} WHERE ${pendingSql(target, mode, version)}`);
      const remaining = left.rows[0]?.n ?? 0;
      await db.query(
        `UPDATE core_schema.message_encryption_jobs
            SET last_id = NULL, rows_changed = rows_changed + $4, passes = passes + 1, updated_at = now(),
                done_at = CASE WHEN $5::int = 0 THEN now() ELSE NULL END
          WHERE target = $1 AND mode = $2 AND key_version = $3`,
        [key, mode, version, changed, remaining],
      );
      return { done: remaining === 0, changed };
    }
    await db.query(
      `UPDATE core_schema.message_encryption_jobs SET last_id = $4, rows_changed = rows_changed + $5, updated_at = now()
        WHERE target = $1 AND mode = $2 AND key_version = $3`,
      [key, mode, version, cursor, changed],
    );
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
  for (const target of MESSAGE_ENCRYPTION_TARGETS) {
    if (!(await tableReady(db, target))) continue;
    if (now() >= deadline) {
      allDone = false;
      break;
    }
    const result = await processTarget(db, cipher, target, mode, batchSize, deadline, now);
    rowsChanged += result.changed;
    if (!result.done) allDone = false;
  }
  return { state: allDone ? 'done' : 'working', rowsChanged, rewrapped, createdVersion };
}
