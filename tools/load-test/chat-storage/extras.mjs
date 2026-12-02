// Các thí nghiệm phụ: tìm kiếm trigram, nén TOAST (pglz/lz4), BRIN, chỉ mục thừa của Workspace, tỉ lệ HOT khi sửa/xoá tin.
// Chạy sau seed.sql: node extras.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, ms, percentile, round } from './lib.mjs';

const out = {};
const here = path.dirname(fileURLToPath(import.meta.url));
const c = await connect();
const mb = (b) => round(Number(b) / 1048576, 1);
const size = async (rel) => Number((await c.query('SELECT pg_relation_size($1::regclass) AS b', [rel])).rows[0].b);
const bench = async (n, fn) => { const xs = []; for (let i = 0; i < n; i++) { const t = ms(); await fn(i); xs.push(ms() - t); } return { p50: round(percentile(xs, 50)), p95: round(percentile(xs, 95)) }; };

// Bảng gọn chỉ phục vụ tìm kiếm: 2 triệu tin của stage.
await c.query(`DROP SCHEMA IF EXISTS x CASCADE; CREATE SCHEMA x;
  CREATE TABLE x.msgs (id uuid PRIMARY KEY, conversation_id uuid NOT NULL, sender_id uuid NOT NULL, body text NOT NULL, is_deleted boolean NOT NULL, created_at timestamptz NOT NULL);
  INSERT INTO x.msgs SELECT id, conv_id, sender_id, body, is_deleted, created_at FROM stage ORDER BY n;
  CREATE INDEX ON x.msgs (conversation_id, created_at DESC, id DESC);`);
await c.query('VACUUM ANALYZE x.msgs');
const company = (await c.query('SELECT id FROM stage_conv WHERE idx = 1')).rows[0].id;
const convList = (await c.query('SELECT id FROM stage_conv WHERE idx BETWEEN 2 AND 41')).rows.map((r) => r.id);

// ---- E1: tìm kiếm ----
{
  const e = { baseBytes: await size('x.msgs') };
  const q = {
    rare_company: ['SELECT id FROM x.msgs WHERE conversation_id = $1 AND NOT is_deleted AND body ILIKE $2 ORDER BY created_at DESC LIMIT 50', [company, '%zzqx%']],
    common_company: ['SELECT id FROM x.msgs WHERE conversation_id = $1 AND NOT is_deleted AND body ILIKE $2 ORDER BY created_at DESC LIMIT 50', [company, '%thanh toán%']],
    rare_40convs: ['SELECT id FROM x.msgs WHERE conversation_id = ANY($1) AND NOT is_deleted AND body ILIKE $2 ORDER BY created_at DESC LIMIT 50', [convList, '%zzqx%']],
    common_40convs: ['SELECT id FROM x.msgs WHERE conversation_id = ANY($1) AND NOT is_deleted AND body ILIKE $2 ORDER BY created_at DESC LIMIT 50', [convList, '%thanh toán%']],
    rare_word_40convs: ['SELECT id FROM x.msgs WHERE conversation_id = ANY($1) AND NOT is_deleted AND body ILIKE $2 ORDER BY created_at DESC LIMIT 50', [convList, '%giải pháp%']],
  };
  e.before = {}; for (const [k, [sql, p]] of Object.entries(q)) e.before[k] = await bench(5, () => c.query(sql, p));
  const insertBench = async () => bench(800, async (i) => c.query(`INSERT INTO x.msgs VALUES (gen_random_uuid(), $1, $1, 'tin thử nghiệm đo tốc độ ghi cho tìm kiếm', false, now())`, [convList[i % 40]]));
  e.insert_before = await insertBench();
  let t = ms(); await c.query('CREATE INDEX trgm ON x.msgs USING gin (body gin_trgm_ops) WHERE NOT is_deleted'); e.trgm_build_s = round((ms() - t) / 1000, 1);
  e.trgm_bytes = await size('x.trgm');
  await c.query('ANALYZE x.msgs');
  e.after = {}; for (const [k, [sql, p]] of Object.entries(q)) e.after[k] = await bench(5, () => c.query(sql, p));
  e.insert_after = await insertBench();
  await c.query('DROP INDEX x.trgm');
  out.search = e;
}

// ---- E2: nén TOAST ----
{
  const e = {};
  const make = async (name, opts, lenSql) => {
    await c.query(`DROP TABLE IF EXISTS x.${name}; CREATE TABLE x.${name} (id bigserial PRIMARY KEY, body text NOT NULL) ${opts};`);
    await c.query('SELECT setseed(0.42)');
    const t = ms();
    await c.query(`INSERT INTO x.${name} (body)
      SELECT (SELECT string_agg(w, ' ') FROM unnest(ARRAY(SELECT (ARRAY['anh','chị','em','dạ','công việc','dự án','báo cáo','họp','khách hàng','hợp đồng','thanh toán','phiếu chi','đơn hàng','kho','vật tư','bảo trì','lịch','gấp','duyệt','kiểm tra','gửi','đính kèm','xem giúp','nhờ','xong rồi','chưa','sẽ','cần','không','được','nhé'])[1 + floor(random() * 31)::int] FROM generate_series(1, ${lenSql} + 0 * i) g)) w) FROM generate_series(1, 100000) i`);
    const s = (await c.query(`SELECT pg_relation_size('x.${name}') AS heap, pg_relation_size(reltoastrelid) AS toast FROM pg_class WHERE oid = 'x.${name}'::regclass`)).rows[0];
    e[name] = { heapMB: mb(s.heap), toastMB: mb(s.toast), totalMB: mb(Number(s.heap) + Number(s.toast)), insertS: round((ms() - t) / 1000, 1),
      avgLen: Math.round(Number((await c.query(`SELECT avg(length(body)) AS a FROM x.${name}`)).rows[0].a)) };
  };
  await c.query("SET default_toast_compression = 'pglz'");
  await make('long_pglz', '', '400 + floor(random()*400)::int');
  await c.query("SET default_toast_compression = 'lz4'");
  await make('long_lz4', '', '400 + floor(random()*400)::int');
  await c.query("SET default_toast_compression = 'pglz'");
  await make('mid_pglz', '', '80 + floor(random()*120)::int');
  await c.query("SET default_toast_compression = 'lz4'");
  await make('mid_lz4', '', '80 + floor(random()*120)::int');
  await make('mid_lz4_tt256', 'WITH (toast_tuple_target = 256)', '80 + floor(random()*120)::int');
  await c.query("SET default_toast_compression = 'pglz'");
  out.toast = e;
}

// ---- E3: BRIN và chỉ mục theo thời gian ----
{
  const e = {};
  await c.query('CREATE INDEX x_btree_ts ON x.msgs (created_at)');
  await c.query('CREATE INDEX x_brin_ts ON x.msgs USING brin (created_at) WITH (pages_per_range = 32)');
  e.btreeMB = mb(await size('x.x_btree_ts')); e.brinMB = mb(await size('x.x_brin_ts'));
  await c.query('ANALYZE x.msgs');
  e.range_btree = await bench(5, () => c.query("SELECT count(*) FROM x.msgs WHERE created_at < timestamptz '2026-02-01'"));
  await c.query('DROP INDEX x.x_btree_ts');
  e.range_brin = await bench(5, () => c.query("SELECT count(*) FROM x.msgs WHERE created_at < timestamptz '2026-02-01'"));
  await c.query('DROP INDEX x.x_brin_ts');
  out.brin = e;
}

// ---- E4: chỉ mục thừa của Workspace (bảng giả lập đúng 0004, không khoá ngoại) ----
{
  const e = {};
  await c.query(`DROP TABLE IF EXISTS x.ws; CREATE TABLE x.ws (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), channel_id UUID NOT NULL, parent_id UUID, body TEXT NOT NULL, mentions UUID[] NOT NULL DEFAULT '{}',
    attachment_document_id UUID, attachment_document_ids UUID[] NOT NULL DEFAULT '{}', quoted_message_id UUID,
    is_edited BOOLEAN NOT NULL DEFAULT false, is_deleted BOOLEAN NOT NULL DEFAULT false, created_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
    INSERT INTO x.ws (id, channel_id, parent_id, body, mentions, created_by, created_at, updated_at)
      SELECT id, conv_id, reply_to_id, body, mentions, sender_id, created_at, created_at FROM stage ORDER BY n;
    CREATE INDEX ws_channel ON x.ws (channel_id, created_at DESC);
    CREATE INDEX ws_parent_full ON x.ws (parent_id);
    CREATE INDEX ws_mentions_full ON x.ws USING GIN (mentions);
    CREATE INDEX ws_parent_part ON x.ws (parent_id) WHERE parent_id IS NOT NULL;
    CREATE INDEX ws_mentions_part ON x.ws USING GIN (mentions) WHERE cardinality(mentions) > 0;`);
  await c.query('VACUUM ANALYZE x.ws');
  e.rows = 2000000;
  e.heapMB = mb(await size('x.ws'));
  for (const n of ['ws_channel', 'ws_parent_full', 'ws_parent_part', 'ws_mentions_full', 'ws_mentions_part']) e[`${n}_MB`] = mb(await size(`x.${n}`));
  out.workspace = e;
}

// ---- E5: tỉ lệ HOT khi sửa/xoá tin (bảng giả lập đúng chỉ mục của core) ----
{
  const e = {};
  const variants = {
    core_full: { fill: 100, drop: [] },
    core_no_links: { fill: 100, drop: ['x.h_links'] },
    core_no_links_ff90: { fill: 90, drop: ['x.h_links'] },
    core_no_links_no_gin_ff90: { fill: 90, drop: ['x.h_links', 'x.h_gin'] },
  };
  for (const [name, v] of Object.entries(variants)) {
    await c.query(`DROP TABLE IF EXISTS x.h; CREATE TABLE x.h WITH (fillfactor = ${v.fill}) AS SELECT id, conv_id AS conversation_id, sender_id, kind, body, mentions, reply_to_id, client_id, is_edited, is_deleted, created_at, created_at AS updated_at FROM stage ORDER BY n;
      ALTER TABLE x.h ADD PRIMARY KEY (id);
      CREATE INDEX h_conv ON x.h (conversation_id, created_at DESC, id DESC);
      CREATE INDEX h_gin ON x.h USING GIN (mentions);
      CREATE INDEX h_links ON x.h (conversation_id, created_at DESC, id DESC) WHERE kind = 'text' AND NOT is_deleted AND body ~* 'https?://';
      CREATE UNIQUE INDEX h_client ON x.h (conversation_id, sender_id, client_id) WHERE client_id IS NOT NULL;
      CREATE INDEX h_reply ON x.h (reply_to_id) WHERE reply_to_id IS NOT NULL;`);
    for (const d of v.drop) await c.query(`DROP INDEX ${d}`);
    await c.query('VACUUM ANALYZE x.h');
    await c.query("SELECT pg_stat_reset_single_table_counters('x.h'::regclass)");
    const t0 = (await c.query("SELECT pg_total_relation_size('x.h') AS b")).rows[0].b;
    // 20.000 lần sửa nội dung (body) và 20.000 lần xoá mềm (body='', mentions='{}', is_deleted=true) trên tin ngẫu nhiên.
    await c.query(`UPDATE x.h SET body = body || ' (đã sửa)', is_edited = true, updated_at = now() WHERE abs(hashtext(id::text)) % 100 = 0`);
    await c.query(`UPDATE x.h SET body = '', mentions = '{}', is_deleted = true, updated_at = now() WHERE abs(hashtext(id::text)) % 100 = 1`);
    await c.query('SELECT pg_stat_force_next_flush()');
    const st = (await c.query("SELECT n_tup_upd, n_tup_hot_upd FROM pg_stat_user_tables WHERE relid = 'x.h'::regclass")).rows[0];
    const t1 = (await c.query("SELECT pg_total_relation_size('x.h') AS b")).rows[0].b;
    e[name] = { updates: Number(st.n_tup_upd), hot: Number(st.n_tup_hot_upd), hotPct: round(100 * Number(st.n_tup_hot_upd) / Math.max(1, Number(st.n_tup_upd)), 1), growthMB: mb(Number(t1) - Number(t0)) };
  }
  out.hot = e;
}

fs.mkdirSync(path.join(here, 'results'), { recursive: true });
fs.writeFileSync(path.join(here, 'results/extras.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
await c.query('DROP SCHEMA x CASCADE');
await c.end();
