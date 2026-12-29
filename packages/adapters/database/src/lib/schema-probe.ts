/**
 * Nhớ kết quả kiểm tra "DB đã chạy migration X chưa" (`to_regclass(...)`, `information_schema.columns`...) trong tiến trình.
 *
 * Code nhiều phân hệ hỏi catalog ở MỖI request để chạy được cả trên DB chưa chạy migration mới. Một câu
 * `information_schema.columns` tốn ~5–7 ms CPU của Postgres (lập kế hoạch trên view lớn), `to_regclass` rẻ hơn nhưng vẫn là
 * một lượt mạng. Kết quả chỉ đổi khi migration được áp, nên:
 * - kết quả "đã có" (`settled`) nhớ mãi: migration chỉ thêm, không gỡ (luật repo), deploy mới khởi động lại tiến trình;
 * - kết quả "chưa có" nhớ ngắn ({@link SCHEMA_PROBE_NEGATIVE_TTL_MS}) để migration áp sau vẫn được nhận ra không cần khởi động lại;
 * - lỗi không được nhớ;
 * - các lời gọi đồng thời cùng khoá dùng chung một lần hỏi.
 *
 * Khoá theo DB thật (máy chủ, cổng, tên DB) đọc từ `pg.Pool`/`pg.Client`: mỗi tenant một DB nên không thể lẫn kết quả giữa
 * các tenant. Không xác định được DB (đối tượng giả trong test) thì không nhớ gì, luôn hỏi thẳng.
 */

/** Thời gian nhớ kết quả "chưa có". */
export const SCHEMA_PROBE_NEGATIVE_TTL_MS = 30_000;
/** Giới hạn số khoá để bộ nhớ không phình vô hạn (đủ cho hàng trăm tenant × vài trăm kiểm tra). */
const MAX_ENTRIES = 20_000;

/** Tối thiểu của `pg.Pool`/`pg.PoolClient` mà phần kiểm tra cần. */
export interface SchemaProbeQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

interface Entry {
  value: unknown;
  checkedAt: number;
  settled: boolean;
  running?: Promise<unknown>;
}

const entries = new Map<string, Entry>();
let clock: () => number = Date.now;

function text(value: unknown): string | undefined {
  if (typeof value === 'string' && value) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

/**
 * Định danh DB của một pool/client node-postgres, dạng `host:port/database`; `undefined` khi không đọc được.
 * `pg.Client` (cả client mượn từ pool) có sẵn `host`/`port`/`database`; `pg.Pool` giữ cấu hình ở `options`.
 */
export function databaseIdentity(db: unknown): string | undefined {
  if (!db || typeof db !== 'object') return undefined;
  const direct = db as { database?: unknown; host?: unknown; port?: unknown; options?: unknown };
  const database = text(direct.database);
  if (database) return `${text(direct.host) ?? ''}:${text(direct.port) ?? ''}/${database}`;
  const options = direct.options as
    | { connectionString?: unknown; database?: unknown; host?: unknown; port?: unknown }
    | undefined;
  if (!options || typeof options !== 'object') return undefined;
  const connectionString = text(options.connectionString);
  if (connectionString) {
    try {
      const url = new URL(connectionString);
      const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
      if (!name) return undefined;
      return `${url.hostname}:${url.port || '5432'}/${name}`;
    } catch {
      return undefined;
    }
  }
  const name = text(options.database);
  return name ? `${text(options.host) ?? ''}:${text(options.port) ?? ''}/${name}` : undefined;
}

/**
 * Nhớ một "sự thật về schema" của DB mà `db` trỏ tới. `load` chỉ chạy khi chưa nhớ, hoặc kết quả trước chưa `settled` và đã
 * quá {@link SCHEMA_PROBE_NEGATIVE_TTL_MS}. Mặc định `settled` = giá trị truthy (bảng/cột đã có).
 */
export async function rememberSchemaFact<T>(
  db: unknown,
  key: string,
  load: () => Promise<T>,
  settled: (value: T) => boolean = (value) => Boolean(value),
): Promise<T> {
  const identity = databaseIdentity(db);
  if (!identity) return load();
  const cacheKey = `${identity}|${key}`;
  const known = entries.get(cacheKey);
  if (known?.running) return known.running as Promise<T>;
  if (known && (known.settled || clock() - known.checkedAt < SCHEMA_PROBE_NEGATIVE_TTL_MS)) return known.value as T;
  const running = load().then(
    (value) => {
      if (entries.size >= MAX_ENTRIES && !entries.has(cacheKey)) entries.delete(entries.keys().next().value as string);
      entries.set(cacheKey, { value, checkedAt: clock(), settled: settled(value) });
      return value;
    },
    (error: unknown) => {
      // Không nhớ lỗi: trả lại trạng thái trước (nếu có) để lần sau hỏi lại.
      if (known) entries.set(cacheKey, known);
      else entries.delete(cacheKey);
      throw error;
    },
  );
  entries.set(cacheKey, { value: known?.value, checkedAt: known?.checkedAt ?? 0, settled: false, running });
  return running;
}

/** Bí danh cột kết quả (`... AS ok`, `AS "exists"`); bỏ qua `CAST(x AS kiểu)`. Lấy bí danh cuối cùng của câu. */
const ALIAS = /\bAS\s+"?([A-Za-z_][A-Za-z0-9_]*)"?(?!\s*\))/gi;

/**
 * Đọc kết quả câu kiểm tra theo đúng cách các nơi gọi cũ đọc: câu có bí danh cột (`AS ok`) thì đọc cột đó (true, số khác 0,
 * chuỗi khác rỗng là "có"); câu không có bí danh (`SELECT 1 FROM information_schema.columns WHERE ...`) thì có dòng là "có".
 */
function readProbe(sql: string, rows: unknown[]): boolean {
  const aliases = [...sql.matchAll(ALIAS)].map((match) => match[1]);
  if (aliases.length === 0) return rows.length > 0;
  const row = rows[0];
  if (!row || typeof row !== 'object') return false;
  const value = (row as Record<string, unknown>)[aliases[aliases.length - 1]];
  return value !== null && value !== undefined && value !== false && value !== 0 && value !== '0' && value !== '';
}

/** Gọi `query` đúng như nơi gọi cũ: không có tham số thì không truyền đối số thứ hai. */
function run(db: SchemaProbeQueryable, sql: string, values?: readonly unknown[]) {
  return values?.length ? db.query(sql, [...values]) : db.query(sql);
}

/**
 * Chạy một câu kiểm tra catalog trả về một giá trị (`SELECT to_regclass('x') IS NOT NULL AS ok`,
 * `SELECT EXISTS (SELECT 1 FROM information_schema.columns ...) AS ready`, `SELECT 1 FROM information_schema.columns ...`,
 * `SELECT to_regclass('x')::text AS relation`) và nhớ kết quả như {@link rememberSchemaFact}. Khoá là chính câu SQL và
 * tham số. Cách đọc kết quả xem `readProbe`.
 */
export function schemaReady(db: SchemaProbeQueryable, sql: string, values?: readonly unknown[]): Promise<boolean> {
  const key = values?.length ? `${sql}\u0000${JSON.stringify(values)}` : sql;
  return rememberSchemaFact(db, key, async () => readProbe(sql, (await run(db, sql, values)).rows));
}

/** Như {@link schemaReady}, cho câu kiểm nhiều cột cùng lúc: nhớ mãi khi mọi cột đều đúng, chưa đủ thì hỏi lại sau TTL. */
export function schemaFlags<T extends Record<string, unknown>>(
  db: SchemaProbeQueryable,
  sql: string,
  values?: readonly unknown[],
): Promise<T> {
  const key = `flags\u0000${sql}\u0000${values?.length ? JSON.stringify(values) : ''}`;
  return rememberSchemaFact(
    db,
    key,
    async () => ((await run(db, sql, values)).rows[0] ?? {}) as T,
    (row) => Object.keys(row).length > 0 && Object.values(row).every((value) => value === true || (typeof value === 'number' && value > 0) || (typeof value === 'string' && value !== '')),
  );
}

/** Chỉ cho test: xoá mọi kết quả đã nhớ và (tuỳ chọn) thay đồng hồ. */
export function resetSchemaProbeCache(now: () => number = Date.now): void {
  entries.clear();
  clock = now;
}
