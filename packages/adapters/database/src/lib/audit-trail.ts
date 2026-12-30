import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

/**
 * Ghi và kiểm nhật ký hoạt động trong DB tenant (`core_schema.audit_events`, migration core 0093; docs/nhat-ky-hoat-dong.md).
 *
 * Dùng chung cho máy chủ nền tảng (nhận sự kiện từ mọi dịch vụ, ghi đăng nhập) và worker (cảnh báo bất thường, kiểm chuỗi hằng đêm).
 * Mỗi dòng có `seq` liên tục và `hash = sha256(prev_hash + "\n" + nội dung chuẩn hoá)`; người ghi khoá `audit_chain` trong cùng giao
 * dịch nên hai lô ghi đồng thời không chen nhau. Bảng chỉ cho thêm (trigger), nên sửa/xoá thẳng trong DB làm đứt chuỗi và bị phát hiện.
 */

export interface AuditRowInput {
  readonly occurredAt?: string | Date | null;
  readonly actorId?: string | null;
  readonly actorName?: string | null;
  readonly actorEmail?: string | null;
  readonly sessionId?: string | null;
  readonly category: string;
  readonly action: string;
  readonly label: string;
  readonly module?: string | null;
  readonly service?: string | null;
  readonly method?: string | null;
  readonly route?: string | null;
  readonly path?: string | null;
  readonly targetType?: string | null;
  readonly targetId?: string | null;
  readonly outcome: string;
  readonly status?: number | null;
  readonly reason?: string | null;
  readonly ip?: string | null;
  readonly userAgent?: string | null;
  readonly device?: string | null;
  readonly requestId?: string | null;
  readonly durationMs?: number | null;
  readonly detail?: Readonly<Record<string, unknown>> | null;
}

/** Dòng đã chuẩn hoá đúng như sẽ nằm trong DB (độ dài cột, chữ thường của uuid, thời gian tới mili giây). */
export interface AuditRow {
  readonly seq: number;
  readonly occurredAt: string;
  readonly actorId: string | null;
  readonly actorName: string | null;
  readonly actorEmail: string | null;
  readonly sessionId: string | null;
  readonly category: string;
  readonly action: string;
  readonly label: string;
  readonly module: string | null;
  readonly service: string | null;
  readonly method: string | null;
  readonly route: string | null;
  readonly path: string | null;
  readonly targetType: string | null;
  readonly targetId: string | null;
  readonly outcome: string;
  readonly status: number | null;
  readonly reason: string | null;
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly device: string | null;
  readonly requestId: string | null;
  readonly durationMs: number | null;
  readonly detail: Record<string, unknown>;
  readonly prevHash: string | null;
  readonly hash: string;
}

const CATEGORIES = new Set(['auth', 'create', 'update', 'delete', 'view', 'export', 'download', 'admin', 'security', 'other']);
const OUTCOMES = new Set(['success', 'denied', 'failed', 'error']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Thời gian máy dịch vụ gửi lệch quá mức này thì lấy giờ máy chủ (không để ai ghi lùi/ghi trước nhật ký). */
const MAX_SKEW_FUTURE_MS = 5 * 60_000;
const MAX_SKEW_PAST_MS = 7 * 24 * 3600_000;
const BATCH_ROWS = 500;

/** Cắt chuỗi theo ký tự (code point) như varchar(n) của Postgres, bỏ ký tự NUL (Postgres không nhận). */
function text(value: unknown, max: number): string | null {
  if (value === null || value === undefined) return null;
  const raw = String(value).split('\u0000').join('');
  if (!raw) return null;
  const chars = Array.from(raw);
  return chars.length > max ? chars.slice(0, max).join('') : raw;
}

function uuid(value: unknown): string | null {
  return typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;
}

function int(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(min, Math.min(max, Math.round(value)));
}

/** JSON ổn định (khoá sắp xếp), cùng kết quả cho dữ liệu trước khi ghi và sau khi đọc lại từ jsonb. */
export function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
}

/** Chi tiết an toàn cho jsonb: đi qua JSON, bỏ NUL, giới hạn ~8 KB. */
function detailOf(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  try {
    const json = JSON.stringify(value).replace(/\\u0000/g, '');
    if (json.length > 8192) return { truncated: true };
    const parsed = JSON.parse(json) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function occurredAt(value: AuditRowInput['occurredAt'], now: number): string {
  const ms = value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms) || ms > now + MAX_SKEW_FUTURE_MS || ms < now - MAX_SKEW_PAST_MS) return new Date(now).toISOString();
  return new Date(ms).toISOString();
}

/** Chuẩn hoá một sự kiện đúng như cột trong DB (chưa có seq/hash). */
export function normalizeAuditRow(input: AuditRowInput, now = Date.now()): Omit<AuditRow, 'seq' | 'prevHash' | 'hash'> {
  const category = CATEGORIES.has(input.category) ? input.category : 'other';
  const outcome = OUTCOMES.has(input.outcome) ? input.outcome : 'error';
  return {
    occurredAt: occurredAt(input.occurredAt, now),
    actorId: uuid(input.actorId),
    actorName: text(input.actorName, 200),
    actorEmail: text(input.actorEmail, 320),
    sessionId: uuid(input.sessionId),
    category,
    action: text(input.action, 240) ?? category,
    label: text(input.label, 300) ?? category,
    module: text(input.module, 64),
    service: text(input.service, 64),
    method: text(input.method?.toUpperCase(), 10),
    route: text(input.route, 400),
    path: text(input.path, 600),
    targetType: text(input.targetType, 120),
    targetId: text(input.targetId, 200),
    outcome,
    status: int(input.status, -32768, 32767),
    reason: text(input.reason, 300),
    ip: text(input.ip, 64),
    userAgent: text(input.userAgent, 400),
    device: text(input.device, 160),
    requestId: text(input.requestId, 100),
    durationMs: int(input.durationMs, 0, 2_147_483_647),
    detail: detailOf(input.detail),
  };
}

/** Nội dung chuẩn hoá của một dòng (thứ tự cố định) để băm. */
export function auditCanonical(row: Omit<AuditRow, 'prevHash' | 'hash'>): string {
  return JSON.stringify([
    row.seq,
    row.occurredAt,
    row.actorId,
    row.actorName,
    row.actorEmail,
    row.sessionId,
    row.category,
    row.action,
    row.label,
    row.module,
    row.service,
    row.method,
    row.route,
    row.path,
    row.targetType,
    row.targetId,
    row.outcome,
    row.status,
    row.reason,
    row.ip,
    row.userAgent,
    row.device,
    row.requestId,
    row.durationMs,
    stableJson(row.detail),
  ]);
}

export function auditHash(prevHash: string | null, row: Omit<AuditRow, 'prevHash' | 'hash'>): string {
  return createHash('sha256').update(`${prevHash ?? ''}\n${auditCanonical(row)}`).digest('hex');
}

function isMissingPartition(error: unknown): boolean {
  const e = error as { code?: string; message?: string };
  return e?.code === '23514' && /no partition/i.test(e.message ?? '');
}

/** Tạo phân vùng tháng từ tháng trước tới `monthsAhead` tháng sau (hàm của migration 0093). Trả số phân vùng mới. */
export async function ensureAuditPartitions(db: Pool | PoolClient, monthsAhead = 24, from?: Date): Promise<number> {
  const start = from ?? new Date(Date.now() - 31 * 24 * 3600_000);
  const result = await db.query<{ created: number }>(
    `SELECT core_schema.audit_events_ensure_partitions($1::date, $2::int) AS created`,
    [start.toISOString().slice(0, 10), monthsAhead + 1],
  );
  return Number(result.rows[0]?.created ?? 0);
}

async function insertBatch(client: PoolClient, rows: readonly AuditRow[]): Promise<void> {
  const col = <K extends keyof AuditRow>(key: K) => rows.map((row) => row[key]);
  await client.query(
    `INSERT INTO core_schema.audit_events
       (seq, occurred_at, actor_id, actor_name, actor_email, session_id, category, action, label, module, service, method, route, path,
        target_type, target_id, outcome, status, reason, ip, user_agent, device, request_id, duration_ms, detail, prev_hash, hash)
     SELECT * FROM unnest(
       $1::bigint[], $2::timestamptz[], $3::uuid[], $4::varchar[], $5::varchar[], $6::uuid[], $7::varchar[], $8::varchar[], $9::varchar[],
       $10::varchar[], $11::varchar[], $12::varchar[], $13::varchar[], $14::varchar[], $15::varchar[], $16::varchar[], $17::varchar[],
       $18::smallint[], $19::varchar[], $20::varchar[], $21::varchar[], $22::varchar[], $23::varchar[], $24::int[], $25::jsonb[],
       $26::char(64)[], $27::char(64)[]
     )`,
    [
      col('seq'),
      col('occurredAt'),
      col('actorId'),
      col('actorName'),
      col('actorEmail'),
      col('sessionId'),
      col('category'),
      col('action'),
      col('label'),
      col('module'),
      col('service'),
      col('method'),
      col('route'),
      col('path'),
      col('targetType'),
      col('targetId'),
      col('outcome'),
      col('status'),
      col('reason'),
      col('ip'),
      col('userAgent'),
      col('device'),
      col('requestId'),
      col('durationMs'),
      rows.map((row) => JSON.stringify(row.detail)),
      col('prevHash'),
      col('hash'),
    ],
  );
}

async function writeOnce(pool: Pool, inputs: readonly AuditRowInput[]): Promise<AuditRow[]> {
  const now = Date.now();
  const normalized = inputs.map((input) => normalizeAuditRow(input, now)).sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : 0));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const head = await client.query<{ last_seq: string; last_hash: string | null }>(
      `SELECT last_seq, last_hash FROM core_schema.audit_chain WHERE id = 1 FOR UPDATE`,
    );
    let seq = Number(head.rows[0]?.last_seq ?? 0);
    let prev = head.rows[0]?.last_hash?.trim() || null;
    if (!head.rows[0]) await client.query(`INSERT INTO core_schema.audit_chain (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
    const rows: AuditRow[] = normalized.map((row) => {
      seq += 1;
      const withSeq = { ...row, seq };
      const hash = auditHash(prev, withSeq);
      const full: AuditRow = { ...withSeq, prevHash: prev, hash };
      prev = hash;
      return full;
    });
    for (let i = 0; i < rows.length; i += BATCH_ROWS) await insertBatch(client, rows.slice(i, i + BATCH_ROWS));
    await client.query(`UPDATE core_schema.audit_chain SET last_seq = $1, last_hash = $2, updated_at = now() WHERE id = 1`, [seq, prev]);
    await client.query('COMMIT');
    return rows;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Ghi một lô sự kiện vào nhật ký của một tenant (một giao dịch, nối chuỗi). Thiếu phân vùng tháng (worker chưa kịp tạo) thì tạo rồi
 * ghi lại một lần. Trả các dòng đã ghi (có seq/hash).
 */
export async function writeAuditEvents(pool: Pool, inputs: readonly AuditRowInput[]): Promise<AuditRow[]> {
  if (inputs.length === 0) return [];
  try {
    return await writeOnce(pool, inputs);
  } catch (error) {
    if (!isMissingPartition(error)) throw error;
    await ensureAuditPartitions(pool, 24);
    return writeOnce(pool, inputs);
  }
}

interface StoredRow {
  seq: string;
  occurred_at: Date;
  actor_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  session_id: string | null;
  category: string;
  action: string;
  label: string;
  module: string | null;
  service: string | null;
  method: string | null;
  route: string | null;
  path: string | null;
  target_type: string | null;
  target_id: string | null;
  outcome: string;
  status: number | null;
  reason: string | null;
  ip: string | null;
  user_agent: string | null;
  device: string | null;
  request_id: string | null;
  duration_ms: number | null;
  detail: Record<string, unknown> | null;
  prev_hash: string | null;
  hash: string;
}

export function auditRowFromStored(row: StoredRow): AuditRow {
  return {
    seq: Number(row.seq),
    occurredAt: new Date(row.occurred_at).toISOString(),
    actorId: row.actor_id,
    actorName: row.actor_name,
    actorEmail: row.actor_email,
    sessionId: row.session_id,
    category: row.category,
    action: row.action,
    label: row.label,
    module: row.module,
    service: row.service,
    method: row.method,
    route: row.route,
    path: row.path,
    targetType: row.target_type,
    targetId: row.target_id,
    outcome: row.outcome,
    status: row.status,
    reason: row.reason,
    ip: row.ip,
    userAgent: row.user_agent,
    device: row.device,
    requestId: row.request_id,
    durationMs: row.duration_ms,
    detail: row.detail ?? {},
    prevHash: row.prev_hash?.trim() || null,
    hash: row.hash.trim(),
  };
}

export const AUDIT_STORED_COLUMNS = `seq, occurred_at, actor_id, actor_name, actor_email, session_id, category, action, label, module, service, method,
  route, path, target_type, target_id, outcome, status, reason, ip, user_agent, device, request_id, duration_ms, detail, prev_hash, hash`;

export interface AuditChainCheck {
  readonly checked: number;
  readonly ok: boolean;
  readonly fromSeq: number | null;
  readonly toSeq: number | null;
  readonly firstBrokenSeq: number | null;
  readonly problem: 'hash_mismatch' | 'gap' | 'prev_mismatch' | null;
}

/**
 * Kiểm chuỗi từ dòng còn trong DB đầu tiên (các tháng đã lưu trữ thì đối chiếu với hash cuối của bản lưu trữ) tới dòng cuối:
 * hash đúng nội dung, prev_hash khớp dòng trước, seq không hở. Đọc theo trang `pageSize` dòng.
 */
export async function verifyAuditChain(db: Pool, options: { readonly pageSize?: number; readonly maxRows?: number } = {}): Promise<AuditChainCheck> {
  const pageSize = options.pageSize ?? 5000;
  const maxRows = options.maxRows ?? Number.MAX_SAFE_INTEGER;
  const first = await db.query<{ seq: string | null }>(`SELECT min(seq) AS seq FROM core_schema.audit_events`);
  const firstSeq = first.rows[0]?.seq === null || first.rows[0]?.seq === undefined ? null : Number(first.rows[0].seq);
  if (firstSeq === null) return { checked: 0, ok: true, fromSeq: null, toSeq: null, firstBrokenSeq: null, problem: null };
  // Dòng đầu tiên còn trong DB phải nối với hash cuối của tháng đã lưu trữ ngay trước (nếu có).
  const archived = await db.query<{ last_seq: string | null; last_hash: string | null }>(
    `SELECT last_seq, last_hash FROM core_schema.audit_archives WHERE last_seq = $1 - 1 LIMIT 1`,
    [firstSeq],
  ).catch(() => ({ rows: [] as Array<{ last_seq: string | null; last_hash: string | null }> }));
  let expectedPrev: string | null | undefined = archived.rows[0]?.last_hash?.trim() ?? (firstSeq === 1 ? null : undefined);
  let expectedSeq = firstSeq;
  let checked = 0;
  let last = firstSeq - 1;
  for (;;) {
    const page = await db.query<StoredRow>(
      `SELECT ${AUDIT_STORED_COLUMNS} FROM core_schema.audit_events WHERE seq > $1 ORDER BY seq LIMIT $2`,
      [last, pageSize],
    );
    if (page.rows.length === 0) break;
    for (const stored of page.rows) {
      const row = auditRowFromStored(stored);
      if (row.seq !== expectedSeq) return { checked, ok: false, fromSeq: firstSeq, toSeq: last, firstBrokenSeq: expectedSeq, problem: 'gap' };
      if (expectedPrev !== undefined && row.prevHash !== expectedPrev) {
        return { checked, ok: false, fromSeq: firstSeq, toSeq: last, firstBrokenSeq: row.seq, problem: 'prev_mismatch' };
      }
      const { prevHash, hash, ...content } = row;
      if (auditHash(prevHash, content) !== hash) return { checked, ok: false, fromSeq: firstSeq, toSeq: last, firstBrokenSeq: row.seq, problem: 'hash_mismatch' };
      expectedPrev = hash;
      expectedSeq += 1;
      last = row.seq;
      checked += 1;
      if (checked >= maxRows) return { checked, ok: true, fromSeq: firstSeq, toSeq: last, firstBrokenSeq: null, problem: null };
    }
  }
  // Đầu chuỗi phải trỏ đúng dòng cuối (xoá dòng cuối cùng cũng bị phát hiện).
  const head = await db.query<{ last_seq: string; last_hash: string | null }>(`SELECT last_seq, last_hash FROM core_schema.audit_chain WHERE id = 1`);
  const headSeq = Number(head.rows[0]?.last_seq ?? 0);
  if (headSeq !== last) return { checked, ok: false, fromSeq: firstSeq, toSeq: last, firstBrokenSeq: last + 1, problem: 'gap' };
  if ((head.rows[0]?.last_hash?.trim() || null) !== (expectedPrev ?? null)) {
    return { checked, ok: false, fromSeq: firstSeq, toSeq: last, firstBrokenSeq: last, problem: 'hash_mismatch' };
  }
  return { checked, ok: true, fromSeq: firstSeq, toSeq: last, firstBrokenSeq: null, problem: null };
}

/**
 * Kiểm tăng dần (worker, hằng đêm): từ `audit_chain.verified_seq + 1` tới dòng cuối, nối với `verified_hash`; đúng thì dời mốc. Mốc nằm trong
 * phần đã chuyển kho lưu trữ (dòng không còn trong DB) thì bắt đầu lại từ dòng còn trong DB đầu tiên (kiểm đầy đủ một lần).
 */
export async function verifyAuditChainIncremental(db: Pool, options: { readonly pageSize?: number; readonly maxRows?: number } = {}): Promise<AuditChainCheck> {
  const pageSize = options.pageSize ?? 5000;
  const maxRows = options.maxRows ?? 2_000_000;
  const head = await db.query<{ verified_seq: string; verified_hash: string | null }>(`SELECT verified_seq, verified_hash FROM core_schema.audit_chain WHERE id = 1`);
  let verifiedSeq = Number(head.rows[0]?.verified_seq ?? 0);
  let expectedPrev: string | null | undefined = head.rows[0]?.verified_hash?.trim() || null;
  if (verifiedSeq > 0) {
    const still = await db.query(`SELECT 1 FROM core_schema.audit_events WHERE seq = $1 LIMIT 1`, [verifiedSeq]);
    if (still.rowCount === 0) {
      verifiedSeq = 0;
      expectedPrev = undefined;
    }
  }
  if (verifiedSeq === 0) {
    const first = await db.query<{ seq: string | null }>(`SELECT min(seq) AS seq FROM core_schema.audit_events`);
    const firstSeq = first.rows[0]?.seq === null || first.rows[0]?.seq === undefined ? null : Number(first.rows[0].seq);
    if (firstSeq === null) return { checked: 0, ok: true, fromSeq: null, toSeq: null, firstBrokenSeq: null, problem: null };
    verifiedSeq = firstSeq - 1;
    if (firstSeq === 1) expectedPrev = null;
    else {
      const archived = await db.query<{ last_hash: string | null }>(`SELECT last_hash FROM core_schema.audit_archives WHERE last_seq = $1 LIMIT 1`, [firstSeq - 1]);
      expectedPrev = archived.rows[0]?.last_hash?.trim() ?? undefined;
    }
  }
  const fromSeq = verifiedSeq + 1;
  let expectedSeq = fromSeq;
  let checked = 0;
  let last = verifiedSeq;
  for (;;) {
    const page = await db.query<StoredRow>(`SELECT ${AUDIT_STORED_COLUMNS} FROM core_schema.audit_events WHERE seq > $1 ORDER BY seq LIMIT $2`, [last, pageSize]);
    if (page.rows.length === 0) break;
    for (const stored of page.rows) {
      const row = auditRowFromStored(stored);
      if (row.seq !== expectedSeq) return { checked, ok: false, fromSeq, toSeq: last, firstBrokenSeq: expectedSeq, problem: 'gap' };
      if (expectedPrev !== undefined && row.prevHash !== expectedPrev) return { checked, ok: false, fromSeq, toSeq: last, firstBrokenSeq: row.seq, problem: 'prev_mismatch' };
      const { prevHash, hash, ...content } = row;
      if (auditHash(prevHash, content) !== hash) return { checked, ok: false, fromSeq, toSeq: last, firstBrokenSeq: row.seq, problem: 'hash_mismatch' };
      expectedPrev = hash;
      expectedSeq += 1;
      last = row.seq;
      checked += 1;
    }
    if (checked >= maxRows) break;
  }
  if (checked > 0) {
    await db.query(`UPDATE core_schema.audit_chain SET verified_seq = $1, verified_hash = $2, verified_at = now() WHERE id = 1`, [last, expectedPrev ?? null]);
  }
  return { checked, ok: true, fromSeq, toSeq: last, firstBrokenSeq: null, problem: null };
}
