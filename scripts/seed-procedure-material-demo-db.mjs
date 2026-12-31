// Nạp dữ liệu mẫu để thử "Yêu cầu cấp vật tư từ Quy trình" ở Kho (`#stock/queue`), vào DB tenant (procedure_schema):
//   - 1 mẫu quy trình "DEMO-QT-CVT" (Cấp vật tư (mẫu thử)) gồm 3 bước kèm ma trận RACI đầy đủ, đã công bố;
//   - 1 hồ sơ cha "xin vật tư" chạy từ mẫu đó, có đơn vật tư (`materialOrders`) loại xuất kho;
//   - 1 hồ sơ con "Yêu cầu cấp vật tư" (mã đơn) đã đi qua cả 3 bước tới Hoàn thành, nên Kho thấy là đã duyệt
//     và thủ kho bấm "Cấp vật tư" được (2 dòng: HH_0001 và HH_0002, xuất từ KHO-01).
// Mọi thao tác đi qua chính code ứng dụng của Quy trình (ProcedureEngineApplication + PostgresProcedureStore), được đóng gói
// tạm bằng esbuild, nên khoá chống lặp, nhật ký, bản chiếu bảng... đúng như khi dùng giao diện. Chỉ ghi procedure_schema;
// người dùng chỉ ĐỌC từ core_schema.users, vật tư chỉ ĐỌC từ inventory_schema.
//
// Cách chạy (không in mật khẩu; chuỗi kết nối lấy từ biến môi trường hoặc .env ở gốc repo):
//   Xem trước (không ghi gì):              node scripts/seed-procedure-material-demo-db.mjs --dry-run
//   Nạp thật:                              node scripts/seed-procedure-material-demo-db.mjs
//   Xoá đúng dữ liệu mẫu của script này:   node scripts/seed-procedure-material-demo-db.mjs --reset-demo
// Tuỳ chọn: --tenant-db=<tên DB tenant> (mặc định savina). Biến: TENANT_DATABASE_URL hoặc TENANT_DATABASE_URL_TEMPLATE
// có {databaseName}. Chạy lại an toàn: mẫu và hồ sơ đã có (theo mã/khoá chống lặp) thì dùng lại, chỉ làm tiếp phần còn dở.
// Chỉ dùng cho DB phát triển (từ chối host không phải localhost).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
if (flag('--help') || flag('-h')) {
  console.log('Dùng: node scripts/seed-procedure-material-demo-db.mjs [--dry-run | --reset-demo] [--tenant-db=savina]\nXem hướng dẫn ở đầu tệp.');
  process.exit(0);
}
const dryRun = flag('--dry-run');
const reset = flag('--reset-demo');
const tenantDb = option('--tenant-db') ?? process.env.PROCEDURE_SEED_TENANT_DB ?? 'savina';

function loadEnv() {
  const env = { ...process.env };
  try {
    const text = fs.readFileSync(path.join(root, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
      if (m && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch {
    /* không có .env thì chỉ dùng biến môi trường */
  }
  return env;
}
const env = loadEnv();
const connectionString = env.TENANT_DATABASE_URL ?? env.TENANT_DATABASE_URL_TEMPLATE?.replace('{databaseName}', tenantDb);
if (!connectionString) {
  console.error('Thiếu TENANT_DATABASE_URL hoặc TENANT_DATABASE_URL_TEMPLATE (biến môi trường hoặc .env). Không có gì được thay đổi.');
  process.exit(1);
}
if (!['localhost', '127.0.0.1'].includes(new URL(connectionString).hostname)) {
  console.error('Chỉ chạy trên DB phát triển cục bộ (localhost). Không có gì được thay đổi.');
  process.exit(1);
}

const DEFINITION_CODE = 'DEMO-QT-CVT';
const DEFINITION_NAME = 'Cấp vật tư (mẫu thử)';
const PARENT_KEY = 'demo-qt:cvt:parent';
const CHILD_KEY = 'demo-qt:cvt:child';
const PARENT_TITLE = 'DEMO-QT: Xin vật tư bảo trì thiết bị';
const CHILD_TITLE = 'DEMO-QT: Yêu cầu cấp vật tư cho bảo trì thiết bị';
const WAREHOUSE_CODE = 'KHO-01';
const MATERIAL_CODES = ['HH_0001', 'HH_0002'];

// ---------------------------------------------------------------- Đóng gói tạm code Quy trình (esbuild)

async function loadApplication() {
  const esbuild = await import(new URL('../node_modules/esbuild/lib/main.js', import.meta.url).href).catch(() => import('esbuild'));
  const entry = `
    export { ProcedureEngineApplication } from './packages/modules/procedure-engine/src/lib/application/procedure-engine.application.ts';
    export { PostgresProcedureStore } from './packages/modules/procedure-engine/src/lib/infrastructure/postgres-procedure-store.ts';
    export { PROCEDURE_EVERYONE_SUBJECT_ID } from './packages/contracts/procedure-engine/src/index.ts';
  `;
  const out = path.join(os.tmpdir(), `seed-procedure-bundle-${process.pid}.cjs`);
  await esbuild.build({
    stdin: { contents: entry, resolveDir: root, sourcefile: 'seed-entry.ts', loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: out,
    logLevel: 'error',
    tsconfig: path.join(root, 'tsconfig.base.json'),
    external: ['pg-native', 'class-validator', 'class-transformer', '@nestjs/microservices', '@nestjs/websockets', '@nestjs/platform-express'],
    absWorkingDir: root,
  });
  const mod = createRequire(import.meta.url)(out);
  fs.rmSync(out, { force: true });
  return mod;
}

// ---------------------------------------------------------------- Dữ liệu nguồn (chỉ đọc)

async function pickUsers(pool) {
  const rows = (await pool.query(`SELECT id::text, full_name FROM core_schema.users WHERE is_active ORDER BY full_name LIMIT 3`)).rows;
  if (rows.length < 1) throw new Error('core_schema.users không có người dùng hoạt động.');
  // Thiếu người thì dùng lại người đầu: vai vẫn gán đủ, chỉ là một người giữ nhiều vai.
  return [rows[0], rows[1] ?? rows[0], rows[2] ?? rows[rows.length - 1]];
}

// ---------------------------------------------------------------- Xoá dữ liệu mẫu

async function resetDemo(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const defs = (await client.query(`SELECT id::text FROM procedure_schema.definitions WHERE code = $1`, [DEFINITION_CODE])).rows.map((r) => r.id);
    if (!defs.length) {
      console.log('Không có dữ liệu mẫu để xoá.');
      await client.query('ROLLBACK');
      return;
    }
    const inst = await client.query(`DELETE FROM procedure_schema.instances WHERE definition_id = ANY($1::uuid[])`, [defs]);
    await client.query(`UPDATE procedure_schema.definitions SET current_version_id = NULL WHERE id = ANY($1::uuid[])`, [defs]);
    const ver = await client.query(`DELETE FROM procedure_schema.versions WHERE definition_id = ANY($1::uuid[])`, [defs]);
    await client.query(`DELETE FROM procedure_schema.definitions WHERE id = ANY($1::uuid[])`, [defs]);
    await client.query('COMMIT');
    console.log(`Đã xoá: ${defs.length} mẫu quy trình, ${ver.rowCount} phiên bản, ${inst.rowCount} hồ sơ.`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------- DB tạm và chép sang DB tenant

const CORE_PREREQUISITES = [
  'tenant/core/0001-core-schema.sql',
  'tenant/core/0002-organization-soft-delete.sql',
  'tenant/core/0003-organization-tree-layout.sql',
  'tenant/core/0004-organization-category.sql',
  'tenant/core/0005-organization-head-position.sql',
];

async function createScratchDatabase() {
  const adminUrl = new URL(env.TENANT_DATABASE_ADMIN_URL ?? connectionString);
  if (!['localhost', '127.0.0.1'].includes(adminUrl.hostname)) throw new Error('Chỉ dùng DB cục bộ.');
  const name = `procedure_seed_${randomUUID().replace(/-/g, '')}`;
  const adminPool = new pg.Pool({ connectionString: adminUrl.toString(), max: 1 });
  await adminPool.query(`CREATE DATABASE "${name}"`);
  const url = new URL(adminUrl.toString());
  url.pathname = `/${name}`;
  const scratchPool = new pg.Pool({ connectionString: url.toString(), max: 4 });
  const migrations = path.join(root, 'migrations');
  const run = (file) => scratchPool.query(fs.readFileSync(path.join(migrations, file), 'utf8'));
  await run('tenant/0001-integration.sql');
  for (const file of CORE_PREREQUISITES) await run(file);
  const directory = path.join(migrations, 'tenant/procedure');
  for (const file of fs.readdirSync(directory).filter((n) => n.endsWith('.sql')).sort()) await run(`tenant/procedure/${file}`);
  return {
    pool: scratchPool,
    async drop() {
      await scratchPool.end();
      await adminPool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await adminPool.end();
    },
  };
}

const COPY_ORDER = ['definitions', 'versions', 'steps', 'raci_assignments', 'instances', 'step_instances', 'subtasks', 'delegations', 'activity_logs', 'actions'];

/** Chép mọi dòng của procedure_schema từ DB tạm sang DB tenant trong một giao dịch (DB tạm chỉ chứa dữ liệu mẫu này). */
async function copyToTenant(from, to) {
  const tables = (await from.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'procedure_schema' AND table_type = 'BASE TABLE'`)).rows.map((r) => r.table_name);
  const ordered = COPY_ORDER.filter((t) => tables.includes(t));
  // Bảng khác (runtime_state cũ, cài đặt...) không chép: của DB tenant, không phải dữ liệu mẫu.
  const client = await to.connect();
  try {
    await client.query('BEGIN');
    const copied = {};
    for (const table of ordered) {
      const rows = (await from.query(`SELECT to_jsonb(t) AS row FROM procedure_schema."${table}" t`)).rows.map((r) => r.row);
      if (!rows.length) continue;
      const circular = table === 'definitions';
      const payload = circular ? rows.map((r) => ({ ...r, current_version_id: null })) : rows;
      await client.query(
        `INSERT INTO procedure_schema."${table}" SELECT * FROM jsonb_populate_recordset(NULL::procedure_schema."${table}", $1::jsonb)`,
        [JSON.stringify(payload)],
      );
      copied[table] = rows.length;
    }
    for (const row of (await from.query(`SELECT id::text, current_version_id::text FROM procedure_schema.definitions WHERE current_version_id IS NOT NULL`)).rows) {
      await client.query(`UPDATE procedure_schema.definitions SET current_version_id = $2::uuid WHERE id = $1::uuid`, [row.id, row.current_version_id]);
    }
    await client.query('COMMIT');
    console.log('Đã chép sang DB tenant:', JSON.stringify(copied));
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------- Chính

const { createRequire: _cr } = await import('node:module');
const pgRequire = _cr(path.join(root, 'packages/adapters/database/package.json'));
const pg = pgRequire('pg');
const pool = new pg.Pool({ connectionString, max: 4 });

try {
  if (reset) {
    await resetDemo(pool);
    process.exit(0);
  }

  const users = await pickUsers(pool);
  const [u1, u2, u3] = users;
  const found = (await pool.query(`SELECT id::text, current_version_id::text FROM procedure_schema.definitions WHERE code = $1`, [DEFINITION_CODE])).rows[0];
  const existingInstances = found
    ? (await pool.query(`SELECT code, title, status FROM procedure_schema.instances WHERE definition_id = $1::uuid ORDER BY started_at`, [found.id])).rows
    : [];

  console.log(`DB "${tenantDb}". Người tham gia: ${u1.full_name} (người xin), ${u2.full_name} (trưởng bộ phận), ${u3.full_name} (thủ kho).`);
  if (dryRun) {
    console.log(
      found
        ? `XEM TRƯỚC: mẫu ${DEFINITION_CODE} đã có, ${existingInstances.length} hồ sơ: ${existingInstances.map((r) => `${r.code} (${r.status})`).join(', ') || '(chưa có)'}. Chạy thật sẽ làm tiếp phần còn thiếu.`
        : `XEM TRƯỚC: sẽ tạo mẫu ${DEFINITION_CODE} (3 bước, RACI), 1 hồ sơ cha và 1 hồ sơ con "Yêu cầu cấp vật tư" cho ${MATERIAL_CODES.join(', ')}. Chưa ghi gì.`,
    );
    process.exit(0);
  }

  if (found) {
    console.log(`Mẫu ${DEFINITION_CODE} đã có (${existingInstances.map((r) => `${r.code}: ${r.status}`).join(', ') || 'chưa có hồ sơ'}). Muốn tạo lại thì chạy --reset-demo trước.`);
    process.exit(0);
  }

  const materials = (
    await pool.query(
      `SELECT m.code, m.name, m.unit AS unit FROM inventory_schema.materials m WHERE m.code = ANY($1::text[])`,
      [MATERIAL_CODES],
    ).catch(() => ({ rows: [] }))
  ).rows;
  const materialByCode = new Map(materials.map((m) => [m.code, m]));
  const wh = (await pool.query(`SELECT code FROM inventory_schema.warehouses WHERE code = $1`, [WAREHOUSE_CODE]).catch(() => ({ rows: [] }))).rows[0];
  if (!wh) console.warn(`Cảnh báo: chưa thấy kho ${WAREHOUSE_CODE} trong Kho; thủ kho sẽ chọn kho khi cấp.`);

  const { ProcedureEngineApplication, PostgresProcedureStore, PROCEDURE_EVERYONE_SUBJECT_ID } = await loadApplication();
  const tenantId = randomUUID(); // chỉ để dựng actor; DB tenant đã cố định bằng chuỗi kết nối
  // Chạy ứng dụng Quy trình trên một DB TẠM rồi chép đúng các dòng mới sang DB tenant. Lý do: lưu một định nghĩa mới làm
  // PostgresProcedureStore ghi lại TOÀN BỘ hồ sơ của tenant; DB phát triển có các hồ sơ chèn tay (MH-T001, YC-T001...) mang
  // id bước trùng nhau và không có dòng step_instances nên lần ghi lại toàn bộ đó vỡ khoá chính. Không đụng vào các hồ sơ ấy.
  const scratch = await createScratchDatabase();
  try {
  const store = new PostgresProcedureStore(
    { require: () => ({ tenantId }) },
    { forTenant: async () => scratch.pool },
  );
  const app = new ProcedureEngineApplication(store, { now: () => new Date() }, { next: () => randomUUID() });

  const person = (user, overrides = {}) => ({
    tenantId,
    userId: user.id,
    displayName: user.full_name,
    membershipId: user.id,
    canDesign: false,
    canPublish: false,
    canCreateInstances: true,
    isOverride: false,
    organizationUnitIds: [],
    positionIds: [],
    ...overrides,
  });
  const designer = person(u1, { canDesign: true, canPublish: true, isOverride: true });
  const actors = [person(u1), person(u2), person(u3)];
  const user = (u) => ({ subjectType: 'user', subjectId: u.id, subjectLabel: u.full_name });

  // 1) Mẫu quy trình 3 bước + ma trận RACI
  let definitionId = found?.id;
  if (!definitionId) {
    const created = await app.createDefinition(designer, {
      code: DEFINITION_CODE,
      name: DEFINITION_NAME,
      description: 'Mẫu thử cho Kho: người xin lập yêu cầu, trưởng bộ phận duyệt, thủ kho xác nhận rồi cấp vật tư.',
      kind: 'process',
      category: 'technical',
      attributes: [],
      steps: [
        {
          key: 'LAP',
          order: 1,
          name: 'Lập yêu cầu cấp vật tư',
          description: 'Người xin vật tư khai mục đích và danh sách vật tư.',
          assignments: [
            { role: 'S', subjectType: 'everyone', subjectId: PROCEDURE_EVERYONE_SUBJECT_ID },
            { role: 'I', ...user(u2) },
          ],
        },
        {
          key: 'DUYET',
          order: 2,
          name: 'Trưởng bộ phận xét duyệt',
          description: 'Xác nhận nhu cầu và số lượng hợp lý.',
          assignments: [
            { role: 'R', ...user(u2) },
            { role: 'A', ...user(u3) },
            { role: 'I', ...user(u1) },
          ],
        },
        {
          key: 'KHO',
          order: 3,
          name: 'Thủ kho xác nhận cấp vật tư',
          description: 'Kho kiểm tồn rồi lập phiếu xuất theo yêu cầu đã duyệt.',
          assignments: [
            { role: 'R', ...user(u3) },
            { role: 'A', ...user(u2) },
            { role: 'I', ...user(u1) },
          ],
        },
      ],
    });
    definitionId = (await app.publishDefinition(designer, created.id)).id;
    console.log(`Đã tạo và công bố mẫu ${DEFINITION_CODE} (3 bước, RACI).`);
  } else {
    console.log(`Mẫu ${DEFINITION_CODE} đã có, dùng lại.`);
  }

  // 2) Hồ sơ cha và hồ sơ con
  const start = (title, key, extra = {}) =>
    app.startInstance(actors[0], { definitionId, title, idempotencyKey: key, ...extra }, { projectOptional: true });
  const parent = await start(PARENT_TITLE, PARENT_KEY);
  const child = await start(CHILD_TITLE, CHILD_KEY);

  // 3) Ghi đơn vật tư loại xuất lên hồ sơ cha (đúng dạng `requestSubtaskMaterials` ghi), nối hồ sơ con với hồ sơ cha
  const now = new Date().toISOString();
  await store.transaction(tenantId, (state) => {
    const p = state.instances.find((item) => item.id === parent.id);
    const c = state.instances.find((item) => item.id === child.id);
    if (!p || !c) throw new Error('Không tìm thấy hồ sơ vừa tạo.');
    if (!(p.materialOrders ?? []).some((order) => order.code === c.code)) {
      p.materialOrders = [
        ...(p.materialOrders ?? []),
        {
          code: c.code,
          kind: 'issue',
          createdAt: now,
          lines: [
            { materialCode: 'HH_0001', quantity: 5, materialName: materialByCode.get('HH_0001')?.name, unit: materialByCode.get('HH_0001')?.unit },
            { materialCode: 'HH_0002', quantity: 3, materialName: materialByCode.get('HH_0002')?.name, unit: materialByCode.get('HH_0002')?.unit },
          ],
        },
      ];
      p.activity.unshift({
        id: randomUUID(),
        action: 'comment',
        actorId: u1.id,
        actorName: u1.full_name,
        summary: `Đã mở hồ sơ ${c.code} (mượn/xuất kho) cho “Xin vật tư bảo trì thiết bị”: HH_0001 5, HH_0002 3.`,
        createdAt: now,
        idempotencyKey: `${CHILD_KEY}:opened`,
      });
    }
    if (!c.sourceType || c.sourceType === 'manual') {
      c.sourceType = 'auto_from_parent';
      c.sourceId = p.id;
    }
  });

  // 4) Cho hồ sơ con đi qua đủ 3 bước tới Hoàn thành
  let current = await app.getInstance(actors[0], child.id);
  for (let guard = 0; guard < 12 && current.status === 'running'; guard += 1) {
    let acted = false;
    for (const actor of actors) {
      const view = await app.getInstance(actor, child.id);
      const available = view.authorization?.availableActions ?? [];
      const action = ['complete', 'approve'].find((item) => available.includes(item));
      if (!action) continue;
      current = await app.applyAction(actor, child.id, { action, idempotencyKey: `${CHILD_KEY}:${guard}:${actor.userId}:${action}` });
      acted = true;
      break;
    }
    if (!acted) break;
  }

  const finalChild = await app.getInstance(actors[0], child.id);
  const finalParent = await app.getInstance(actors[0], parent.id);
  if (finalChild.status !== 'completed') {
    throw new Error('Hồ sơ con chưa Hoàn thành nên không chép sang DB tenant; xem lại ma trận RACI. Không có gì bị thay đổi.');
  }
  await copyToTenant(scratch.pool, pool);
  console.log(`Hồ sơ cha: ${finalParent.code} (${finalParent.status}).`);
  console.log(`Hồ sơ con / mã đơn cấp vật tư: ${finalChild.code} (${finalChild.status}).`);
  } finally {
    await scratch.drop();
  }
} finally {
  await pool.end();
}
