// Nạp dự án mẫu cho Workspace và cho người dùng "Bùi Công Quyền" tham gia, để ô "Dự án liên quan"
// (GET /v1/project-options, ví dụ trong form Tạo đơn mua của Kho) có dữ liệu. GHI THẲNG vào workspace_schema của DB tenant;
// người dùng chỉ ĐỌC từ core_schema.users. Mã dự án bắt đầu bằng DEMO-DA-.
//
// Cách chạy (không in mật khẩu; chuỗi kết nối lấy từ biến môi trường hoặc .env ở gốc repo):
//   Xem trước (chạy thật rồi HUỶ giao dịch):  node scripts/seed-workspace-project-demo-db.mjs --dry-run
//   Nạp thật:                                 node scripts/seed-workspace-project-demo-db.mjs
//   Xoá đúng dữ liệu mẫu của script này:      node scripts/seed-workspace-project-demo-db.mjs --reset-demo
// Tuỳ chọn: --tenant-db=<tên DB tenant> (mặc định savina), --member="Bùi Công Quyền". Chạy lại an toàn (theo mã dự án).
// Chỉ dùng cho DB phát triển trên localhost.

import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const pg = (await import(new URL('../packages/adapters/database/node_modules/pg/lib/index.js', import.meta.url).href)).default;

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
if (flag('--help') || flag('-h')) {
  console.log('Dùng: node scripts/seed-workspace-project-demo-db.mjs [--dry-run | --reset-demo] [--tenant-db=savina] [--member="Bùi Công Quyền"]');
  process.exit(0);
}
const dryRun = flag('--dry-run');
const reset = flag('--reset-demo');
const tenantDb = option('--tenant-db') ?? 'savina';
const memberName = option('--member') ?? 'Bùi Công Quyền';

function loadEnv() {
  const env = { ...process.env };
  try {
    const text = fs.readFileSync(new URL('../.env', import.meta.url), 'utf8');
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
  console.error('Thiếu TENANT_DATABASE_URL hoặc TENANT_DATABASE_URL_TEMPLATE. Không có gì được thay đổi.');
  process.exit(1);
}
const host = new URL(connectionString).hostname;
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
  console.error('Script chỉ chạy trên DB localhost. Không có gì được thay đổi.');
  process.exit(1);
}

const PFX = 'DEMO-DA';
const PROJECTS = [
  { code: `${PFX}-001`, name: 'DEMO: Lắp đặt hệ thống điện nhà máy A', description: 'Dự án mẫu để thử ô "Dự án liên quan" ở Kho và Quy trình.', memberRole: 'member' },
];
const stats = {};
const skipped = {};
const bump = (k, n = 1) => { stats[k] = (stats[k] ?? 0) + n; };
const skip = (k) => { skipped[k] = (skipped[k] ?? 0) + 1; };

async function seed(client) {
  const found = (await client.query(
    `SELECT id::text, full_name FROM core_schema.users WHERE lower(full_name) = lower($1) LIMIT 2`, [memberName])).rows;
  if (found.length === 0) throw new Error(`Không tìm thấy người dùng "${memberName}" trong core_schema.users.`);
  const member = found[0].id;
  // Chủ dự án: người dùng khác (nếu có) để thấy cả vai owner lẫn member; không có thì chính người được thêm.
  const other = (await client.query(`SELECT id::text FROM core_schema.users WHERE id <> $1::uuid ORDER BY created_at LIMIT 1`, [member])).rows[0];
  const owner = other?.id ?? member;
  for (const spec of PROJECTS) {
    let projectId = (await client.query(`SELECT id::text FROM workspace_schema.projects WHERE code = $1`, [spec.code])).rows[0]?.id;
    if (projectId) skip('Dự án');
    else {
      projectId = randomUUID();
      await client.query(
        `INSERT INTO workspace_schema.projects (id, code, name, description, status, owner_user_id, start_date, created_by)
         VALUES ($1,$2,$3,$4,'active',$5,CURRENT_DATE,$5)`,
        [projectId, spec.code, spec.name, spec.description, owner]);
      bump('Dự án');
    }
    const members = [{ user: owner, role: 'owner' }];
    if (member !== owner) members.push({ user: member, role: spec.memberRole });
    for (const m of members) {
      const res = await client.query(
        `INSERT INTO workspace_schema.project_members (project_id, user_id, role, created_by)
         VALUES ($1,$2,$3,$4) ON CONFLICT (project_id, user_id) DO NOTHING`,
        [projectId, m.user, m.role, owner]);
      if (res.rowCount) bump('Thành viên'); else skip('Thành viên');
    }
  }
  // Kiểm đúng điều kiện của project-options cho người dùng được thêm (thành viên, đang thực hiện, chưa lưu trữ, chưa xoá).
  const visible = (await client.query(
    `SELECT p.code, p.name, m.role FROM workspace_schema.projects p
       JOIN workspace_schema.project_members m ON m.project_id = p.id AND m.user_id = $1
      WHERE p.archived_at IS NULL AND p.deleted_at IS NULL AND p.status = 'active' ORDER BY p.code`, [member])).rows;
  console.log(`"${found[0].full_name}" thấy ${visible.length} dự án trong project-options:`, visible.map((v) => `${v.code} (${v.role})`).join(', '));
}

async function resetDemo(client) {
  bump('Dự án đã xoá', (await client.query(`DELETE FROM workspace_schema.projects WHERE code LIKE $1`, [`${PFX}-%`])).rowCount);
}

const client = new pg.Client({ connectionString });
try {
  await client.connect();
} catch (error) {
  console.error(`Không kết nối được DB tenant "${tenantDb}" (${error.code ?? error.message}). Không có gì được thay đổi.`);
  process.exit(1);
}
try {
  await client.query('BEGIN');
  await client.query(`SET LOCAL lock_timeout = '5s'`);
  await client.query(`SET LOCAL statement_timeout = '60s'`);
  if (reset) await resetDemo(client); else await seed(client);
  if (dryRun) {
    await client.query('ROLLBACK');
    console.log(`XEM TRƯỚC trên DB "${tenantDb}": đã chạy thử và HUỶ giao dịch, chưa ghi gì.`);
  } else {
    await client.query('COMMIT');
    console.log(`${reset ? 'Đã xoá dữ liệu mẫu' : 'Đã nạp dữ liệu mẫu'} vào DB "${tenantDb}".`);
  }
  console.log('Số bản ghi mới:', Object.keys(stats).length ? stats : '(không có)');
  if (Object.keys(skipped).length) console.log('Đã có sẵn, bỏ qua:', skipped);
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined);
  console.error(`Lỗi, đã hoàn tác toàn bộ (không ghi gì): ${error.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
