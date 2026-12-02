// Tiện ích dùng chung cho bài đo lưu trữ chat.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Client } = require(process.env.CS_PG_MODULE ?? '/home/tho/ERP/node_modules/.pnpm/pg@8.23.0/node_modules/pg');

// Mật khẩu KHÔNG nằm trong repo: đặt CS_PG_URL, hoặc CS_PG_PASSWORD (mật khẩu của container Postgres thử, xem README).
export const PG_URL =
  process.env.CS_PG_URL ??
  (process.env.CS_PG_PASSWORD
    ? `postgres://postgres:${encodeURIComponent(process.env.CS_PG_PASSWORD)}@127.0.0.1:55490/postgres`
    : (() => {
        throw new Error('Đặt CS_PG_URL hoặc CS_PG_PASSWORD (mật khẩu container Postgres thử).');
      })());

export async function connect() {
  const client = new Client({ connectionString: PG_URL });
  await client.connect();
  return client;
}

export const ms = () => Number(process.hrtime.bigint() / 1000n) / 1000;

export async function timed(fn) {
  const t0 = ms();
  const value = await fn();
  return { value, ms: ms() - t0 };
}

export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

export const round = (value, digits = 2) => (value === null || value === undefined ? null : Number(value.toFixed(digits)));

export async function walBytes(client, fn) {
  const { rows: a } = await client.query('SELECT pg_current_wal_lsn() AS lsn');
  const out = await fn();
  const { rows: b } = await client.query('SELECT pg_current_wal_lsn() AS lsn');
  const { rows: d } = await client.query('SELECT pg_wal_lsn_diff($1, $2)::bigint AS bytes', [b[0].lsn, a[0].lsn]);
  return { out, wal: Number(d[0].bytes) };
}

/** Kích thước một bảng (heap, TOAST, chỉ mục) và từng chỉ mục, tính cả bảng con nếu là bảng phân vùng. */
export async function relSizes(client, schema, table) {
  const { rows } = await client.query(
    `WITH RECURSIVE parts AS (
       SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2
       UNION ALL SELECT i.inhrelid FROM pg_inherits i JOIN parts p ON p.oid = i.inhparent)
     SELECT (SELECT sum(pg_relation_size(c.oid)) FROM pg_class c JOIN parts p ON p.oid = c.oid WHERE c.relkind IN ('r')) AS heap,
            (SELECT sum(pg_relation_size(c.reltoastrelid)) FROM pg_class c JOIN parts p ON p.oid = c.oid WHERE c.reltoastrelid <> 0) AS toast,
            (SELECT sum(pg_indexes_size(c.oid)) FROM pg_class c JOIN parts p ON p.oid = c.oid WHERE c.relkind IN ('r')) AS idx,
            (SELECT count(*) FROM parts p JOIN pg_class c ON c.oid = p.oid WHERE c.relkind = 'r') AS parts`,
    [schema, table],
  );
  const { rows: idx } = await client.query(
    `WITH RECURSIVE parts AS (
       SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2
       UNION ALL SELECT i.inhrelid FROM pg_inherits i JOIN parts p ON p.oid = i.inhparent)
     SELECT regexp_replace(ic.relname, '_p[0-9_]+', '', 'g') AS name, sum(pg_relation_size(ic.oid))::bigint AS bytes
       FROM pg_index x JOIN parts p ON p.oid = x.indrelid JOIN pg_class ic ON ic.oid = x.indexrelid
      GROUP BY 1 ORDER BY 2 DESC`,
    [schema, table],
  );
  const r = rows[0];
  return {
    heap: Number(r.heap ?? 0), toast: Number(r.toast ?? 0), idx: Number(r.idx ?? 0), parts: Number(r.parts),
    indexes: Object.fromEntries(idx.map((i) => [i.name, Number(i.bytes)])),
  };
}
