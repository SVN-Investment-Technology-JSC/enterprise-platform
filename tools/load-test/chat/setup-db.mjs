// Dựng DB cho bài đo tải chat: migration nền tảng + tenant thử + dữ liệu mẫu (không đụng DB thật).
// Chạy: source tools/load-test/chat/env.sh && node tools/load-test/chat/setup-db.mjs [--users=300] [--scale=1] [--skip-messages]
// Muốn làm lại từ đầu: dọn hạ tầng tạm (docker compose down -v) rồi dựng lại; script này chỉ THÊM dữ liệu.
import { spawnSync } from 'node:child_process';
import { randomBytes, scrypt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { TENANT_CORE_MIGRATIONS } from '../../../packages/platform/entitlement/src/lib/tenant-migrations.ts';

// pg nằm trong kho pnpm: nạp bằng require (NODE_PATH=<repo>/node_modules/.pnpm/node_modules, do env.sh đặt).
const pg = createRequire(import.meta.url)('pg');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const USERS = Number(arg('users', 300));
const MESSAGE_SCALE = process.argv.includes('--skip-messages') ? 0 : Number(arg('scale', 1));
const slug = process.env.LOAD_TENANT_SLUG;
const dbName = process.env.LOAD_TENANT_DB;
const tenantId = '11111111-1111-4111-8111-1111111111aa';

// Chặn nhầm tay: chỉ chạy với DB tạm trên 127.0.0.1.
for (const url of [process.env.PLATFORM_DATABASE_URL, process.env.TENANT_DATABASE_URL_TEMPLATE]) {
  if (!/@(127\.0\.0\.1|localhost):55\d{3}\//.test(url ?? '')) throw new Error('Từ chối: URL DB không phải DB tạm 127.0.0.1:55xxx.');
  if (/:2543[23]\//.test(url)) throw new Error('Từ chối: cổng tunnel tới DB thật.');
}

const migrator = spawnSync('node', [resolve(root, 'apps/migrator/dist/main.js'), '--migrate-only'], { env: process.env, stdio: 'inherit' });
if (migrator.status !== 0) throw new Error('Migrator nền tảng lỗi.');

const platform = new pg.Pool({ connectionString: process.env.PLATFORM_DATABASE_URL, max: 2 });
await platform.query(`INSERT INTO tenancy_schema.tenants (id, slug, name) VALUES ($1,$2,'Tenant thử tải') ON CONFLICT (id) DO NOTHING`, [tenantId, slug]);
await platform.query(
  `INSERT INTO tenancy_schema.tenant_db_configs (id, tenant_id, database_name, host, port, secret_ref, ssl)
   VALUES (gen_random_uuid(), $1, $2, '127.0.0.1', $3, 'LOAD_TENANT_DB_URL_UNSET', false) ON CONFLICT (tenant_id) DO NOTHING`,
  [tenantId, dbName, Number(process.env.LOAD_PG_PORT)],
);
await platform.end();

const tenant = new pg.Pool({ connectionString: process.env.TENANT_DATABASE_URL_TEMPLATE.replace('{databaseName}', dbName), max: 4 });
const sqlOf = (rel) => readFileSync(resolve(root, 'migrations', rel), 'utf8');
await tenant.query(sqlOf('tenant/0001-integration.sql'));
for (const m of TENANT_CORE_MIGRATIONS) await tenant.query(sqlOf(m.path));
console.log(`Đã áp ${TENANT_CORE_MIGRATIONS.length} migration core cho ${dbName}.`);

const derive = promisify(scrypt);
const salt = randomBytes(16).toString('base64url');
const hash = `scrypt$${salt}$${(await derive(process.env.LOAD_USER_PASSWORD, salt, 64)).toString('base64url')}`;

await tenant.query(
  `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, system_role)
   SELECT gen_random_uuid(), 'u'||lpad(g::text,4,'0'), 'Người dùng '||g, 'u'||lpad(g::text,4,'0')||'@${slug}.local', $1, 'tenant-user'
     FROM generate_series(1,$2) g`,
  [hash, USERS],
);
await tenant.query(`CREATE TABLE lt_u AS SELECT row_number() OVER (ORDER BY username)::int AS n, id FROM core_schema.users WHERE email LIKE '%@${slug}.local'`);
const admin = (await tenant.query(`SELECT id FROM lt_u WHERE n = 1`)).rows[0].id;

// 60 nhóm: 20 nhóm 12 người, 20 nhóm 30 người, 20 nhóm 50 người.
await tenant.query(
  `INSERT INTO chat_schema.conversations (kind, title, created_by) SELECT 'group', 'Nhóm thử tải '||g, $1 FROM generate_series(1,60) g`,
  [admin],
);
await tenant.query(
  `INSERT INTO chat_schema.members (conversation_id, user_id, role)
   SELECT c.id, u.id, 'member'
     FROM (SELECT id, row_number() OVER (ORDER BY title) AS r FROM chat_schema.conversations WHERE kind='group') c
     CROSS JOIN LATERAL (SELECT id FROM lt_u ORDER BY random() LIMIT CASE WHEN c.r <= 20 THEN 12 WHEN c.r <= 40 THEN 30 ELSE 50 END) u`,
);
// 1000 chat 1-1 (cặp khác nhau).
await tenant.query(
  `WITH pairs AS (SELECT a.id AS x, b.id AS y FROM lt_u a JOIN lt_u b ON a.n < b.n ORDER BY random() LIMIT 1000),
        ins AS (INSERT INTO chat_schema.conversations (kind, direct_key, created_by)
                SELECT 'direct', least(x::text,y::text)||':'||greatest(x::text,y::text), x FROM pairs
                RETURNING id, direct_key)
   INSERT INTO chat_schema.members (conversation_id, user_id)
   SELECT i.id, u FROM ins i CROSS JOIN LATERAL unnest(string_to_array(i.direct_key, ':')::uuid[]) u`,
);
await tenant.query(`INSERT INTO chat_schema.conversations (kind, created_by) VALUES ('company', $1) ON CONFLICT DO NOTHING`, [admin]);

if (MESSAGE_SCALE > 0) {
  console.log('Seed tin nhắn cũ (~500k × scale)...');
  const s = MESSAGE_SCALE;
  await tenant.query(
    `INSERT INTO chat_schema.messages (conversation_id, sender_id, kind, body, created_at)
     SELECT c.id, (SELECT id FROM lt_u WHERE n = 1 + (random()*($2-1))::int LIMIT 1), 'text', 'Tin cuộc chung số '||g||' '||md5(g::text), now() - random()*interval '60 days'
       FROM chat_schema.conversations c CROSS JOIN generate_series(1, (100000*$1)::int) g WHERE c.kind='company'`,
    [s, USERS],
  );
  await tenant.query(
    `INSERT INTO chat_schema.messages (conversation_id, sender_id, kind, body, created_at)
     SELECT c.id, c.mem[1 + floor(random()*cardinality(c.mem))::int], 'text', 'Tin thử tải số '||g||' '||md5(g::text), now() - random()*interval '60 days'
       FROM (SELECT cv.id, cv.kind, array_agg(m.user_id) AS mem FROM chat_schema.conversations cv JOIN chat_schema.members m ON m.conversation_id = cv.id WHERE cv.kind <> 'company' GROUP BY cv.id, cv.kind) c
       CROSS JOIN LATERAL generate_series(1, (CASE c.kind WHEN 'group' THEN 3500 ELSE 190 END * $1)::int) g`,
    [s],
  );
}
await tenant.query(
  `UPDATE chat_schema.conversations c SET last_message_at = m.last FROM (SELECT conversation_id, max(created_at) AS last FROM chat_schema.messages GROUP BY 1) m WHERE m.conversation_id = c.id`,
);
// Mốc đã đọc/đã nhận ngẫu nhiên: nhiều cuộc còn tin chưa đọc.
await tenant.query(`UPDATE chat_schema.members SET last_read_at = now() - random()*interval '5 days', last_delivered_at = now() - random()*interval '2 days'`);
await tenant.query(`ANALYZE`);
const counts = await tenant.query(
  `SELECT (SELECT count(*) FROM core_schema.users) AS users, (SELECT count(*) FROM chat_schema.conversations) AS conversations, (SELECT count(*) FROM chat_schema.members) AS members, (SELECT count(*) FROM chat_schema.messages) AS messages`,
);
console.log('Dữ liệu:', JSON.stringify(counts.rows[0]));
await tenant.end();
