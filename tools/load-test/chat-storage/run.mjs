// So sánh các phương án lưu tin chat trên cùng một bộ dữ liệu (xem seed.sql). Chạy: node run.mjs [tên phương án ...]
// Mỗi phương án nằm trong schema riêng, nạp từ bảng stage*, đo kích thước và độ trễ truy vấn rồi ghi results/<tên>.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, ms, percentile, relSizes, round, timed, walBytes } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const outDir = path.join(here, 'results');
fs.mkdirSync(outDir, { recursive: true });

const CHILD_DDL = (s, idType, fk = true) => `
CREATE TABLE ${s}.attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES ${s}.conversations(id) ON DELETE CASCADE,
  message_id ${idType} ${fk ? `REFERENCES ${s}.messages(id) ON DELETE CASCADE` : ''},
  uploaded_by uuid NOT NULL, file_name varchar(255) NOT NULL, content_type varchar(150) NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0), storage_key varchar(700) NOT NULL UNIQUE,
  is_image boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz);
CREATE INDEX idx_att_message ON ${s}.attachments(message_id) WHERE message_id IS NOT NULL;
CREATE INDEX idx_att_pending ON ${s}.attachments(uploaded_by, created_at) WHERE message_id IS NULL;
CREATE INDEX idx_att_conversation ON ${s}.attachments(conversation_id, message_id) WHERE message_id IS NOT NULL;
CREATE TABLE ${s}.reactions (
  message_id ${idType} NOT NULL ${fk ? `REFERENCES ${s}.messages(id) ON DELETE CASCADE` : ''},
  user_id uuid NOT NULL, reaction varchar(16) NOT NULL CHECK (reaction IN ('like','love','haha','wow','sad','angry')),
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (message_id, user_id));`;

const CONV_DDL = (s) => `
CREATE SCHEMA ${s};
CREATE TABLE ${s}.conversations (id uuid PRIMARY KEY, kind varchar(16) NOT NULL, title varchar(120), direct_key varchar(80),
  created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), last_message_at timestamptz);`;

/** Phương án kiểu hiện tại, có tuỳ chọn: id (uuid|bigint|v7), tuned (chỉ mục gọn), modern (bảng thiết kế lại), part (phân vùng tháng). */
function aLike(name, o = {}) {
  const s = `v_${name}`;
  const idType = o.id === 'bigint' ? 'bigint' : 'uuid';
  const idExpr = o.id === 'bigint' ? 's.n' : o.id === 'v7' ? 's.id7' : 's.id';
  const replyExpr = o.id === 'bigint' ? 'r.n' : o.id === 'v7' ? 's.reply_to_id7' : 's.reply_to_id';
  const kindType = o.modern ? 'smallint' : "varchar(16)";
  const kindText = o.modern ? "kind = 0" : "kind = 'text'";
  const kindSystem = o.modern ? "kind = 1" : "kind = 'system'";
  const kindCol = o.modern ? 'kind smallint NOT NULL DEFAULT 0 CHECK (kind IN (0, 1))' : "kind varchar(16) NOT NULL DEFAULT 'text' CHECK (kind IN ('text','system'))";
  const kindInsert = o.modern ? "(CASE WHEN s.kind = 'system' THEN 1 ELSE 0 END)" : 's.kind';
  const noClient = !!(o.modern || o.noClient);
  const clientCol = noClient ? '' : 'client_id varchar(64),';
  const idDef = o.id === 'bigint' ? 'bigint' : 'uuid';
  const pk = o.part ? 'PRIMARY KEY (id, created_at)' : 'PRIMARY KEY (id)';
  const selfFk = o.part ? '' : `, CONSTRAINT fk_reply FOREIGN KEY (reply_to_id) REFERENCES ${s}.messages(id) ON DELETE SET NULL`;
  const convFk = o.part ? '' : `, CONSTRAINT fk_conv FOREIGN KEY (conversation_id) REFERENCES ${s}.conversations(id) ON DELETE CASCADE`;
  const cols = o.modern
    ? `created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT now(),
       id ${idDef} NOT NULL, conversation_id uuid NOT NULL, sender_id uuid NOT NULL, reply_to_id ${idDef},
       ${kindCol}, is_edited boolean NOT NULL DEFAULT false, is_deleted boolean NOT NULL DEFAULT false,
       body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 5000), mentions uuid[] NOT NULL DEFAULT '{}', system_event jsonb`
    : `id ${idDef} NOT NULL, conversation_id uuid NOT NULL, sender_id uuid NOT NULL, ${kindCol},
       body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 5000), mentions uuid[] NOT NULL DEFAULT '{}', reply_to_id ${idDef},
       ${clientCol} system_event jsonb, is_edited boolean NOT NULL DEFAULT false, is_deleted boolean NOT NULL DEFAULT false,
       created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT now()`;
  const ginPred = o.tuned || o.modern ? ' WHERE cardinality(mentions) > 0' : '';
  let ddl = CONV_DDL(s) + `
CREATE TABLE ${s}.messages (${cols}, ${pk}${convFk}${selfFk},
  CONSTRAINT ck_system CHECK ((${kindSystem}) = (system_event IS NOT NULL)))${o.part ? ' PARTITION BY RANGE (created_at)' : ''};`;
  if (o.part) {
    for (let m = 1; m <= 12; m++) {
      const a = `2026-${String(m).padStart(2, '0')}-01`;
      const b = m === 12 ? '2027-01-01' : `2026-${String(m + 1).padStart(2, '0')}-01`;
      ddl += `CREATE TABLE ${s}.messages_p${String(m).padStart(2, '0')} PARTITION OF ${s}.messages FOR VALUES FROM ('${a}') TO ('${b}');`;
    }
    ddl += `CREATE TABLE ${s}.messages_pdef PARTITION OF ${s}.messages DEFAULT;`;
  }
  ddl += `
CREATE INDEX idx_conversation ON ${s}.messages(conversation_id, created_at DESC, id DESC);
CREATE INDEX idx_mentions ON ${s}.messages USING GIN (mentions)${ginPred};
CREATE INDEX idx_links ON ${s}.messages(conversation_id, created_at DESC, id DESC) WHERE ${kindText} AND NOT is_deleted AND body ~* 'https?://';
CREATE INDEX idx_reply ON ${s}.messages(reply_to_id) WHERE reply_to_id IS NOT NULL;`;
  if (noClient) {
    ddl += `CREATE TABLE ${s}.client_keys (sender_id uuid NOT NULL, client_id uuid NOT NULL, message_id ${idDef} NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (sender_id, client_id));`;
  } else if (o.tuned) {
    ddl += `CREATE UNIQUE INDEX uq_client ON ${s}.messages(sender_id, client_id) WHERE client_id IS NOT NULL;`;
  } else {
    ddl += `CREATE UNIQUE INDEX uq_client ON ${s}.messages(conversation_id, sender_id, client_id) WHERE client_id IS NOT NULL;`;
  }
  ddl += CHILD_DDL(s, idDef, !o.part);
  const insertCols = o.modern
    ? 'created_at, updated_at, id, conversation_id, sender_id, reply_to_id, kind, is_edited, is_deleted, body, mentions, system_event'
    : `id, conversation_id, sender_id, kind, body, mentions, reply_to_id, ${clientCol ? 'client_id, ' : ''}system_event, is_edited, is_deleted, created_at, updated_at`;
  const insertSel = o.modern
    ? `s.created_at, s.created_at, ${idExpr}, s.conv_id, s.sender_id, ${replyExpr}, ${kindInsert}, s.is_edited, s.is_deleted, s.body, s.mentions, s.system_event`
    : `${idExpr}, s.conv_id, s.sender_id, ${kindInsert}, s.body, s.mentions, ${replyExpr}, ${clientCol ? 's.client_id, ' : ''}s.system_event, s.is_edited, s.is_deleted, s.created_at, s.created_at`;
  const msgId = o.id === 'bigint' ? 'a.n' : o.id === 'v7' ? 'sm.id7' : 'sm.id';
  const load = [
    `INSERT INTO ${s}.conversations SELECT id, kind, CASE WHEN kind = 'group' THEN 'Nhóm ' || idx END, CASE WHEN kind = 'direct' THEN id::text END, (SELECT id FROM stage_users LIMIT 1), now(), now(), now() FROM stage_conv`,
    `INSERT INTO ${s}.messages (${insertCols}) SELECT ${insertSel} FROM stage s LEFT JOIN stage r ON r.id = s.reply_to_id ORDER BY s.n`,
    noClient ? `INSERT INTO ${s}.client_keys (sender_id, client_id, message_id, created_at) SELECT s.sender_id, s.client_id::uuid, ${idExpr}, s.created_at FROM stage s WHERE s.client_id IS NOT NULL AND s.created_at >= timestamptz '2026-12-30'` : null,
    `INSERT INTO ${s}.attachments (id, conversation_id, message_id, uploaded_by, file_name, content_type, size_bytes, storage_key, is_image, created_at, completed_at)
       SELECT a.id, a.conv_id, ${msgId}, a.uploaded_by, a.file_name, a.content_type, a.size_bytes, a.storage_key, a.is_image, a.created_at, a.created_at
         FROM stage_att a JOIN stage sm ON sm.n = a.n ORDER BY a.n`,
    `INSERT INTO ${s}.reactions (message_id, user_id, reaction, created_at)
       SELECT ${o.id === 'bigint' ? 'x.n' : o.id === 'v7' ? 'sm.id7' : 'sm.id'}, x.user_id, x.reaction, x.created_at FROM stage_rx x JOIN stage sm ON sm.n = x.n ORDER BY x.n`,
  ].filter(Boolean);
  return {
    name, schema: s, ddl, load, idType: idDef, tables: ['messages', 'attachments', 'reactions', ...(noClient ? ['client_keys'] : [])],
    hydrate: 'children',
    page: `SELECT id, sender_id, kind, body, mentions, reply_to_id, system_event, is_edited, is_deleted, created_at FROM ${s}.messages WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200`,
    unread: `SELECT count(*) FROM ${s}.messages WHERE conversation_id = $1 AND created_at > $2 AND sender_id <> $3 AND NOT is_deleted`,
    search: `SELECT id FROM ${s}.messages WHERE conversation_id = $1 AND NOT is_deleted AND body ILIKE $2 ORDER BY created_at DESC LIMIT 50`,
    softDelete: `UPDATE ${s}.messages SET body = '', mentions = '{}', is_deleted = true, updated_at = now() WHERE id = $1`,
    delConv: `DELETE FROM ${s}.messages WHERE conversation_id = $1`,
    insertOne: o.id === 'bigint'
      ? (kind) => [`INSERT INTO ${s}.messages (id, conversation_id, sender_id, ${o.modern ? 'kind, ' : 'kind, client_id, '}body, mentions) VALUES ($1, $2, $3, ${o.modern ? '0' : "'text', $4"}, 'tin thử nghiệm đo tốc độ ghi', '{}')`, !o.modern]
      : (kind) => noClient
        ? [`INSERT INTO ${s}.messages (id, conversation_id, sender_id, kind, body, mentions) VALUES ($1, $2, $3, 'text', 'tin thử nghiệm đo tốc độ ghi', '{}')`, false]
        : [`INSERT INTO ${s}.messages (id, conversation_id, sender_id, kind, client_id, body, mentions) VALUES ($1, $2, $3, 'text', $4, 'tin thử nghiệm đo tốc độ ghi', '{}')`, true],
    idMode: o.id ?? 'uuid', modern: !!o.modern, part: !!o.part, s,
  };
}

function jsonVariant(name) {
  const s = `v_${name}`;
  const attJ = `CREATE UNLOGGED TABLE IF NOT EXISTS stage_att_j AS SELECT n, jsonb_agg(jsonb_build_object('id', id, 'n', file_name, 't', content_type, 's', size_bytes, 'k', storage_key, 'i', is_image)) AS j FROM stage_att GROUP BY n`;
  const rxJ = `CREATE UNLOGGED TABLE IF NOT EXISTS stage_rx_j AS SELECT n, jsonb_object_agg(user_id::text, reaction) AS j FROM stage_rx GROUP BY n`;
  const isB = name === 'b_jsonb_all';
  let ddl = CONV_DDL(s);
  if (isB) {
    ddl += `CREATE TABLE ${s}.messages (id uuid PRIMARY KEY, conversation_id uuid NOT NULL REFERENCES ${s}.conversations(id) ON DELETE CASCADE,
      sender_id uuid NOT NULL, kind varchar(16) NOT NULL DEFAULT 'text', body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 5000),
      client_id varchar(64), meta jsonb, is_edited boolean NOT NULL DEFAULT false, is_deleted boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX idx_conversation ON ${s}.messages(conversation_id, created_at DESC, id DESC);
    CREATE INDEX idx_meta_mentions ON ${s}.messages USING GIN (meta jsonb_path_ops) WHERE meta ? 'm';
    CREATE INDEX idx_links ON ${s}.messages(conversation_id, created_at DESC, id DESC) WHERE kind = 'text' AND NOT is_deleted AND body ~* 'https?://';
    CREATE INDEX idx_reply ON ${s}.messages((meta->>'r')) WHERE meta ? 'r';
    CREATE UNIQUE INDEX uq_client ON ${s}.messages(conversation_id, sender_id, client_id) WHERE client_id IS NOT NULL;`;
  } else {
    ddl += `CREATE TABLE ${s}.messages (id uuid PRIMARY KEY, conversation_id uuid NOT NULL REFERENCES ${s}.conversations(id) ON DELETE CASCADE,
      sender_id uuid NOT NULL, kind varchar(16) NOT NULL DEFAULT 'text', body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 5000),
      mentions uuid[] NOT NULL DEFAULT '{}', reply_to_id uuid REFERENCES ${s}.messages(id) ON DELETE SET NULL, client_id varchar(64),
      system_event jsonb, extra jsonb, is_edited boolean NOT NULL DEFAULT false, is_deleted boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX idx_conversation ON ${s}.messages(conversation_id, created_at DESC, id DESC);
    CREATE INDEX idx_mentions ON ${s}.messages USING GIN (mentions);
    CREATE INDEX idx_links ON ${s}.messages(conversation_id, created_at DESC, id DESC) WHERE kind = 'text' AND NOT is_deleted AND body ~* 'https?://';
    CREATE INDEX idx_reply ON ${s}.messages(reply_to_id) WHERE reply_to_id IS NOT NULL;
    CREATE UNIQUE INDEX uq_client ON ${s}.messages(conversation_id, sender_id, client_id) WHERE client_id IS NOT NULL;`;
  }
  const load = [
    `INSERT INTO ${s}.conversations SELECT id, kind, CASE WHEN kind = 'group' THEN 'Nhóm ' || idx END, CASE WHEN kind = 'direct' THEN id::text END, (SELECT id FROM stage_users LIMIT 1), now(), now(), now() FROM stage_conv`,
    attJ, rxJ,
    isB
      ? `INSERT INTO ${s}.messages (id, conversation_id, sender_id, kind, body, client_id, meta, is_edited, is_deleted, created_at, updated_at)
         SELECT s.id, s.conv_id, s.sender_id, s.kind, s.body, s.client_id,
                nullif(jsonb_strip_nulls(jsonb_build_object('m', nullif(to_jsonb(s.mentions), '[]'::jsonb), 'r', s.reply_to_id, 'e', s.system_event, 'a', a.j, 'x', x.j)), '{}'::jsonb),
                s.is_edited, s.is_deleted, s.created_at, s.created_at
           FROM stage s LEFT JOIN stage_att_j a ON a.n = s.n LEFT JOIN stage_rx_j x ON x.n = s.n ORDER BY s.n`
      : `INSERT INTO ${s}.messages (id, conversation_id, sender_id, kind, body, mentions, reply_to_id, client_id, system_event, extra, is_edited, is_deleted, created_at, updated_at)
         SELECT s.id, s.conv_id, s.sender_id, s.kind, s.body, s.mentions, s.reply_to_id, s.client_id, s.system_event,
                nullif(jsonb_strip_nulls(jsonb_build_object('a', a.j, 'x', x.j)), '{}'::jsonb), s.is_edited, s.is_deleted, s.created_at, s.created_at
           FROM stage s LEFT JOIN stage_att_j a ON a.n = s.n LEFT JOIN stage_rx_j x ON x.n = s.n ORDER BY s.n`,
  ];
  const cols = isB ? 'id, sender_id, kind, body, meta, is_edited, is_deleted, created_at' : 'id, sender_id, kind, body, mentions, reply_to_id, system_event, extra, is_edited, is_deleted, created_at';
  return {
    name, schema: s, ddl, load, idType: 'uuid', tables: ['messages'], hydrate: 'inline', s,
    page: `SELECT ${cols} FROM ${s}.messages WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200`,
    unread: `SELECT count(*) FROM ${s}.messages WHERE conversation_id = $1 AND created_at > $2 AND sender_id <> $3 AND NOT is_deleted`,
    search: `SELECT id FROM ${s}.messages WHERE conversation_id = $1 AND NOT is_deleted AND body ILIKE $2 ORDER BY created_at DESC LIMIT 50`,
    softDelete: isB ? `UPDATE ${s}.messages SET body = '', meta = NULL, is_deleted = true, updated_at = now() WHERE id = $1`
                    : `UPDATE ${s}.messages SET body = '', mentions = '{}', extra = NULL, is_deleted = true, updated_at = now() WHERE id = $1`,
    delConv: `DELETE FROM ${s}.messages WHERE conversation_id = $1`,
    insertOne: () => [`INSERT INTO ${s}.messages (id, conversation_id, sender_id, kind, client_id, body) VALUES ($1, $2, $3, 'text', $4, 'tin thử nghiệm đo tốc độ ghi')`, true],
    idMode: 'uuid', s,
  };
}

function normalizedVariant(name) {
  const base = aLike(name, {});
  const s = base.schema;
  let ddl = base.ddl
    .replace(/mentions uuid\[\] NOT NULL DEFAULT '\{\}', /, '')
    .replace(/CREATE INDEX idx_mentions[^;]*;/, '');
  ddl += `CREATE TABLE ${s}.message_mentions (message_id uuid NOT NULL REFERENCES ${s}.messages(id) ON DELETE CASCADE, user_id uuid NOT NULL, PRIMARY KEY (message_id, user_id));
          CREATE INDEX idx_mention_user ON ${s}.message_mentions (user_id, message_id);`;
  const load = base.load.map((sql) => sql.replace(/body, mentions, reply_to_id/, 'body, reply_to_id').replace(/s\.body, s\.mentions, /, 's.body, '));
  load.splice(2, 0, `INSERT INTO ${s}.message_mentions (message_id, user_id) SELECT s.id, m FROM stage s CROSS JOIN LATERAL unnest(s.mentions) m ORDER BY s.n`);
  return {
    ...base, name, ddl, load, tables: ['messages', 'message_mentions', 'attachments', 'reactions'], hydrate: 'children+mentions',
    page: `SELECT id, sender_id, kind, body, reply_to_id, system_event, is_edited, is_deleted, created_at FROM ${s}.messages WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200`,
    insertOne: () => [`INSERT INTO ${s}.messages (id, conversation_id, sender_id, kind, client_id, body) VALUES ($1, $2, $3, 'text', $4, 'tin thử nghiệm đo tốc độ ghi')`, true],
    softDelete: `WITH d AS (DELETE FROM ${s}.message_mentions WHERE message_id = $1) UPDATE ${s}.messages SET body = '', is_deleted = true, updated_at = now() WHERE id = $1`,
  };
}

const VARIANTS = {
  a_current: () => ({ ...aLike('a_current', {}), repo: true }),
  // Sau khi áp dụng khuyến nghị: ĐÚNG migration thật của repo gồm 0029 (khoá tạm, has_link, fillfactor, trigram) và 0030 (gỡ chỉ mục cũ).
  a8_applied: () => ({ ...aLike('a8_applied', { noClient: true }), repo: true, applied: true }),
  // Như a8 nhưng bỏ chỉ mục trigram và fillfactor: tách riêng tác dụng của bảng khoá tạm + gỡ chỉ mục cũ (đo ảnh hưởng của hai thứ kia).
  a9_applied_lean: () => ({ ...aLike('a9_applied_lean', { noClient: true }), repo: true, applied: true, lean: true }),
  a1_bigint: () => aLike('a1_bigint', { id: 'bigint' }),
  a2_uuidv7: () => aLike('a2_uuidv7', { id: 'v7' }),
  a3_tuned_idx: () => aLike('a3_tuned_idx', { tuned: true }),
  a6_no_clientid: () => aLike('a6_no_clientid', { noClient: true }),
  a4_modern: () => aLike('a4_modern', { id: 'bigint', modern: true }),
  a5_modern_part: () => aLike('a5_modern_part', { id: 'bigint', modern: true, part: true }),
  b_jsonb_all: () => jsonVariant('b_jsonb_all'),
  c_hot_plus_jsonb: () => jsonVariant('c_hot_plus_jsonb'),
  d_normalized: () => normalizedVariant('d_normalized'),
};

async function hydrate(client, v, rows) {
  if (v.hydrate === 'inline' || rows.length === 0) return;
  const ids = rows.map((r) => r.id);
  const cast = v.idType === 'bigint' ? 'bigint[]' : 'uuid[]';
  await client.query(`SELECT message_id, user_id, reaction FROM ${v.s}.reactions WHERE message_id = ANY($1::${cast})`, [ids]);
  await client.query(`SELECT message_id, id, file_name, content_type, size_bytes, storage_key, is_image FROM ${v.s}.attachments WHERE message_id = ANY($1::${cast})`, [ids]);
  if (v.hydrate === 'children+mentions') await client.query(`SELECT message_id, user_id FROM ${v.s}.message_mentions WHERE message_id = ANY($1::${cast})`, [ids]);
}

async function run(name) {
  const v = VARIANTS[name]();
  const client = await connect();
  const log = (m) => console.log(`[${name}] ${m}`);
  const res = { name, startedAt: new Date().toISOString() };
  await client.query(`DROP SCHEMA IF EXISTS ${v.s} CASCADE`);
  if (v.repo) {
    // Dùng ĐÚNG file migration của repo cho phương án nền (chat_schema), kèm bảng core_schema.users giả.
    await client.query('DROP SCHEMA IF EXISTS chat_schema CASCADE; CREATE SCHEMA IF NOT EXISTS core_schema; CREATE TABLE IF NOT EXISTS core_schema.users (id uuid PRIMARY KEY)');
    const files = ['0015-core-chat.sql', '0019-chat-clear-history-group-avatar.sql', '0023-chat-pinned-messages.sql', '0026-chat-reply-index.sql'];
    if (v.applied) files.push('0029-chat-storage-optimizations.sql', '0030-chat-drop-legacy-indexes.sql');
    for (const f of files) {
      const sql = fs.readFileSync(path.join(repo, 'migrations/tenant/core', f), 'utf8');
      await client.query('BEGIN'); await client.query(sql); await client.query('COMMIT');
    }
    v.s = 'chat_schema'; v.schema = 'chat_schema';
    const from = v.lean ? 'v_a9_applied_lean.' : v.applied ? 'v_a8_applied.' : 'v_a_current.';
    if (v.lean) await client.query('DROP INDEX IF EXISTS chat_schema.idx_chat_messages_body_trgm; ALTER TABLE chat_schema.messages SET (fillfactor = 100)');
    for (const k of ['page', 'unread', 'search', 'softDelete', 'delConv']) v[k] = v[k].replaceAll(from, 'chat_schema.');
    v.insertOne = v.applied
      ? () => ["INSERT INTO chat_schema.messages (id, conversation_id, sender_id, kind, body, mentions, has_link) VALUES ($1, $2, $3, 'text', 'tin thử nghiệm đo tốc độ ghi', '{}', false)", false]
      : () => ["INSERT INTO chat_schema.messages (id, conversation_id, sender_id, kind, client_id, body, mentions) VALUES ($1, $2, $3, 'text', $4, 'tin thử nghiệm đo tốc độ ghi', '{}')", true];
    // Phương án áp dụng: mỗi lần gửi tin ghi thêm một khoá chống gửi trùng (bảng tạm) cùng giao dịch.
    if (v.applied) v.tables = ['messages', 'attachments', 'reactions', 'message_client_keys'];
    if (v.applied) v.keyInsert = "INSERT INTO chat_schema.message_client_keys (conversation_id, sender_id, client_id, message_id) VALUES ($1, $2, $3::text, $4)";
    v.load = v.load.map((sql) => sql.replaceAll(from, 'chat_schema.'));
    if (v.applied) v.load = v.load.map((sql) => sql.includes('.client_keys') ? `INSERT INTO chat_schema.message_client_keys (conversation_id, sender_id, client_id, message_id, created_at) SELECT s.conv_id, s.sender_id, s.client_id, s.id, s.created_at FROM stage s WHERE s.client_id IS NOT NULL AND s.created_at >= timestamptz '2026-12-30'` : sql);
    // Bảng conversations của repo có thêm cột bắt buộc; nạp riêng.
    v.load[0] = `INSERT INTO chat_schema.conversations (id, kind, title, direct_key, created_by) SELECT id, kind, CASE WHEN kind = 'group' THEN 'Nhóm ' || idx END, CASE WHEN kind = 'direct' THEN id::text END, (SELECT id FROM stage_users LIMIT 1) FROM stage_conv`;
  } else {
    await client.query(v.ddl);
  }
  log('nạp dữ liệu…');
  await client.query('CHECKPOINT');
  const load = await walBytes(client, async () => {
    const t = ms();
    for (const sql of v.load) await client.query(sql);
    return ms() - t;
  });
  res.loadSeconds = round(load.out / 1000, 1);
  res.walMB = round(load.wal / 1048576, 0);
  await client.query(`VACUUM (ANALYZE) ${v.s}.messages`);
  for (const t of v.tables.filter((x) => x !== 'messages')) await client.query(`VACUUM (ANALYZE) ${v.s}.${t}`);
  await client.query('CHECKPOINT');
  const { rows: cnt } = await client.query(`SELECT count(*)::int AS n FROM ${v.s}.messages`);
  res.messages = cnt[0].n;
  res.sizes = {};
  for (const t of v.tables) res.sizes[t] = await relSizes(client, v.s, t);
  const total = Object.values(res.sizes).reduce((a, s) => a + s.heap + s.toast + s.idx, 0);
  res.totalBytes = total;
  res.bytesPerMessage = round(total / res.messages, 1);
  res.messagesBytesPerMessage = round((res.sizes.messages.heap + res.sizes.messages.toast + res.sizes.messages.idx) / res.messages, 1);
  log(`kích thước ${round(total / 1048576, 0)} MB, ${res.bytesPerMessage} B/tin; nạp ${res.loadSeconds}s`);

  // ---- truy vấn ----
  const { rows: convs } = await client.query(`
    SELECT c.id, count(*) AS n FROM ${v.s}.messages m JOIN stage_conv c ON c.id = m.conversation_id GROUP BY c.id ORDER BY n DESC`);
  const company = (await client.query(`SELECT id FROM stage_conv WHERE idx = 1`)).rows[0].id;
  const mid = convs.reduce((best, c) => (Math.abs(Number(c.n) - 20000) < Math.abs(Number(best.n) - 20000) ? c : best));
  const pool = convs.slice(1, 120).map((c) => c.id);
  const user = (await client.query('SELECT id FROM stage_users WHERE idx = 5')).rows[0].id;
  res.convSizes = { company: Number(convs[0].n), mid: Number(mid.n) };
  const bench = async (label, n, fn) => {
    const xs = [];
    for (let i = 0; i < n; i++) { const t = ms(); await fn(i); xs.push(ms() - t); }
    res[label] = { p50: round(percentile(xs, 50)), p95: round(percentile(xs, 95)), n };
  };
  await bench('page200', 80, async (i) => { const r = await client.query(v.page, [pool[i % pool.length]]); await hydrate(client, v, r.rows); });
  await bench('page200_company', 30, async () => { const r = await client.query(v.page, [company]); await hydrate(client, v, r.rows); });
  await bench('unread_40convs', 5, async () => { for (let i = 0; i < 40; i++) await client.query(v.unread, [pool[i], '2026-12-29', user]); });
  await bench('search_rare_mid', 5, async () => { await client.query(v.search, [mid.id, '%zzqx%']); });
  await bench('search_rare_company', 3, async () => { await client.query(v.search, [company, '%zzqx%']); });
  await bench('search_common_company', 10, async () => { await client.query(v.search, [company, '%thanh toán%']); });

  // ---- ghi ----
  const newIds = [];
  const { rows: sampleIds } = await client.query(`SELECT ${v.idMode === 'bigint' ? 's.n' : v.idMode === 'v7' ? 's.id7' : 's.id'} AS id FROM stage s WHERE s.is_deleted = false AND s.kind = 'text' ORDER BY random() LIMIT 500`);
  await bench('single_insert', 1, async () => {});
  { const xs = []; const [sql, withClient] = v.insertOne();
    for (let i = 0; i < 1500; i++) {
      const id = v.idMode === 'bigint' ? 100000000 + i : (await client.query('SELECT gen_random_uuid() AS id')).rows[0].id;
      const t = ms();
      if (v.keyInsert) await client.query(v.keyInsert, [pool[i % pool.length], user, id, id]);
      await client.query(sql, withClient ? [id, pool[i % pool.length], user, id] : [id, pool[i % pool.length], user]);
      xs.push(ms() - t); }
    res.single_insert = { p50: round(percentile(xs, 50)), p95: round(percentile(xs, 95)), n: xs.length }; }
  { const xs = [];
    for (const r of sampleIds) { const t = ms(); await client.query(v.softDelete, [r.id]); xs.push(ms() - t); }
    res.soft_delete = { p50: round(percentile(xs, 50)), p95: round(percentile(xs, 95)), n: xs.length }; }
  if (v.part) {
    const t = ms(); await client.query(`DROP TABLE ${v.s}.messages_p01`); res.drop_oldest_month_ms = round(ms() - t);
  } else {
    const t = ms(); const r = await client.query(v.delConv, [mid.id]); res.delete_mid_conv = { rows: r.rowCount, ms: round(ms() - t) };
  }
  fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(res, null, 1));
  log(`xong: page200 p50 ${res.page200.p50} ms, search rare mid ${res.search_rare_mid.p50} ms, insert ${res.single_insert.p50} ms`);
  if (!process.env.CS_KEEP) await client.query(`DROP SCHEMA IF EXISTS ${v.s} CASCADE`);
  await client.end();
}

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(VARIANTS);
for (const n of names) { try { await run(n); } catch (e) { console.error(`[${n}] LỖI`, e.message); } }
