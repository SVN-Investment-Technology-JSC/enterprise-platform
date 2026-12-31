// Nạp dữ liệu mẫu cho trang Mua hàng của Kho (`#stock/purchase-orders`), GHI THẲNG vào DB tenant (inventory_schema):
//   - đề xuất vật tư ĐÃ DUYỆT (Chờ xử lý, OPEN) từ 3 nguồn (đơn bán CRM, yêu cầu xuất của Kho, thủ kho tự lập), nhiều đề xuất
//     cùng cần một vật tư với ngày cần khác nhau, để xem khối "Nhu cầu cần mua" gộp theo vật tư;
//   - đơn mua mẫu cho đủ các giá trị "Mua cho": Bổ sung tồn kho, Đơn hàng bán, Dự án, Hợp đồng bán, Phiếu đề xuất vật tư
//     (một dòng mua gắn nhiều đề xuất, mua một phần).
// Mã đều bắt đầu bằng DEMO-MH-. Chỉ ghi schema của Kho; người dùng chỉ ĐỌC từ core_schema.users.
//
// Cách chạy (không in mật khẩu; chuỗi kết nối lấy từ biến môi trường hoặc .env ở gốc repo):
//   Xem trước (chạy thật rồi HUỶ giao dịch):  node scripts/seed-inventory-purchase-demo-db.mjs --dry-run
//   Nạp thật:                                 node scripts/seed-inventory-purchase-demo-db.mjs
//   Xoá đúng dữ liệu mẫu của script này:      node scripts/seed-inventory-purchase-demo-db.mjs --reset-demo
// Tuỳ chọn: --tenant-db=<tên DB tenant> (mặc định savina). Biến: TENANT_DATABASE_URL hoặc TENANT_DATABASE_URL_TEMPLATE
// có {databaseName}. Chạy lại an toàn: bản ghi đã có (theo mã) thì bỏ qua. Chỉ dùng cho DB phát triển.

import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';

const pg = (await import(new URL('../packages/adapters/database/node_modules/pg/lib/index.js', import.meta.url).href)).default;

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
if (flag('--help') || flag('-h')) {
  console.log('Dùng: node scripts/seed-inventory-purchase-demo-db.mjs [--dry-run | --reset-demo] [--tenant-db=savina]\nXem hướng dẫn ở đầu tệp.');
  process.exit(0);
}
const dryRun = flag('--dry-run');
const reset = flag('--reset-demo');
const tenantDb = option('--tenant-db') ?? process.env.INVENTORY_SEED_TENANT_DB ?? 'savina';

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
  console.error('Thiếu TENANT_DATABASE_URL hoặc TENANT_DATABASE_URL_TEMPLATE (biến môi trường hoặc .env). Không có gì được thay đổi.');
  process.exit(1);
}

const PFX = 'DEMO-MH';
const day = 86_400_000;
const ago = (days, hours = 0) => new Date(Date.now() - days * day - hours * 3_600_000);
const dateOf = (d) => d.toISOString().slice(0, 10);
const inDays = (n) => dateOf(new Date(Date.now() + n * day));
const hash = (s) => createHash('sha256').update(s).digest('hex');
const pad = (n, w = 3) => String(n).padStart(w, '0');

const stats = {};
const bump = (key, n = 1) => { stats[key] = (stats[key] ?? 0) + n; };
const skipped = {};
const skip = (key) => { skipped[key] = (skipped[key] ?? 0) + 1; };

async function pickUsers(client) {
  const rows = (await client.query(`SELECT id::text FROM core_schema.users WHERE is_active ORDER BY full_name LIMIT 3`)).rows;
  if (rows.length < 1) throw new Error('core_schema.users không có người dùng hoạt động.');
  return rows.map((r) => r.id);
}

async function loadMasters(client) {
  const warehouse = (await client.query(
    `SELECT id::text, code FROM inventory_schema.warehouses WHERE type = 'PHYSICAL' AND is_active IS NOT FALSE ORDER BY code LIMIT 1`,
  )).rows[0];
  const materials = (await client.query(
    `SELECT id::text, code, name FROM inventory_schema.materials
      WHERE is_active IS NOT FALSE AND kind = 'STOCK' AND tracking_mode = 'NONE' AND is_serialized IS NOT TRUE
      ORDER BY code LIMIT 4`,
  )).rows;
  if (!warehouse) throw new Error('Cần ít nhất 1 kho vật lý đang hoạt động.');
  if (materials.length < 4) throw new Error('Cần ít nhất 4 mặt hàng tồn kho (kind STOCK, không theo lô/serial).');
  return { warehouse, materials };
}

async function seedProposal(client, ctx, spec) {
  const code = `${PFX}-DX-${pad(spec.no)}`;
  const exists = (await client.query(`SELECT id::text FROM inventory_schema.material_proposals WHERE code = $1`, [code])).rows[0];
  if (exists) {
    skip('Đề xuất vật tư');
    const lines = (await client.query(`SELECT id::text FROM inventory_schema.material_proposal_lines WHERE proposal_id = $1 ORDER BY line_no`, [exists.id])).rows;
    return { code, id: exists.id, lineIds: lines.map((l) => l.id) };
  }
  const creator = ctx.users[0];
  const id = randomUUID();
  await client.query(
    `INSERT INTO inventory_schema.material_proposals
       (id, code, status, source_type, source_id, source_code, note, idempotency_key, request_hash, created_by, created_at,
        submitted_by, submitted_at, approval_round)
     VALUES ($1,$2,'OPEN',$3,$4,$5,$6,$7,$8,$9,$10,$9,$11,1)`,
    [id, code, spec.sourceType, randomUUID(), spec.sourceCode, spec.note, `demo-purchase:proposal:${spec.no}`, hash(`${code}:${spec.note}`),
      creator, spec.created, new Date(spec.created.getTime() + 1_800_000)],
  );
  const lineIds = [];
  let lineNo = 0;
  for (const line of spec.lines) {
    lineNo += 1;
    const lineId = randomUUID();
    lineIds.push(lineId);
    await client.query(
      `INSERT INTO inventory_schema.material_proposal_lines (id, proposal_id, line_no, material_id, warehouse_id, quantity, needed_on)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [lineId, id, lineNo, line.material.id, ctx.warehouse.id, line.qty, inDays(line.neededInDays)],
    );
  }
  bump('Đề xuất vật tư');
  return { code, id, lineIds };
}

async function seedOrder(client, ctx, spec) {
  const code = `${PFX}-DMH-${pad(spec.no, 2)}`;
  const exists = (await client.query(`SELECT id::text FROM inventory_schema.purchase_orders WHERE code = $1`, [code])).rows[0];
  if (exists) {
    skip('Đơn mua');
    return exists.id;
  }
  const creator = ctx.users[0];
  const id = randomUUID();
  const approved = spec.status === 'APPROVED';
  const submitted = spec.status !== 'DRAFT';
  await client.query(
    `INSERT INTO inventory_schema.purchase_orders
       (id, code, status, supplier_id, order_date, expected_on, note, created_by, created_at, updated_at, approved_by, approved_at,
        submitted_by, submitted_at, approval_round, purpose, purpose_refs)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,$12,$13,1,$14,$15::jsonb)`,
    [id, code, spec.status, ctx.supplier, dateOf(spec.created), inDays(spec.expectedInDays ?? 10), spec.note, creator, spec.created,
      approved ? ctx.users[ctx.users.length - 1] : null, approved ? new Date(spec.created.getTime() + 5 * 3_600_000) : null,
      submitted ? creator : null, submitted ? new Date(spec.created.getTime() + 3_600_000) : null, spec.purpose, JSON.stringify(spec.purposeRefs ?? [])],
  );
  let lineNo = 0;
  for (const line of spec.lines) {
    lineNo += 1;
    const lineId = randomUUID();
    await client.query(
      `INSERT INTO inventory_schema.purchase_order_lines (id, order_id, line_no, material_id, quantity, unit_price, vat_rate, note)
       VALUES ($1,$2,$3,$4,$5,$6,10,NULL)`,
      [lineId, id, lineNo, line.material.id, line.qty, line.price],
    );
    for (const source of line.sources ?? []) {
      await client.query(
        `INSERT INTO inventory_schema.purchase_order_line_sources (order_line_id, proposal_line_id, quantity) VALUES ($1,$2,$3)`,
        [lineId, source.lineId, source.qty],
      );
    }
  }
  bump(`Đơn mua ${spec.status} (${spec.purpose})`);
  return id;
}

async function seed(client) {
  const users = await pickUsers(client);
  const { warehouse, materials: m } = await loadMasters(client);

  const supCode = `${PFX}-NCC-01`;
  let supplier = (await client.query(`SELECT id::text FROM inventory_schema.suppliers WHERE code = $1`, [supCode])).rows[0]?.id;
  if (!supplier) {
    supplier = randomUUID();
    await client.query(
      `INSERT INTO inventory_schema.suppliers (id, code, name, tax_code, contact_name, phone, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [supplier, supCode, 'Công ty TNHH Thiết bị Điện Minh Phát (mẫu mua hàng)', '0312345699', 'Anh Phúc', '0900000099', users[0]],
    );
    bump('Nhà cung cấp');
  } else skip('Nhà cung cấp');
  const ctx = { users, warehouse, supplier };

  // Mỗi vật tư m0, m1, m2 có 3 đề xuất OPEN, nguồn và ngày cần khác nhau.
  const dx = [];
  const specs = [
    { no: 1, sourceType: 'inventory_issue_request', sourceCode: 'YCX-MH-001', note: 'Yêu cầu xuất từ đơn bán, thiếu hàng', created: ago(6), lines: [{ material: m[0], qty: 20, neededInDays: 5 }, { material: m[1], qty: 10, neededInDays: 7 }] },
    { no: 2, sourceType: 'crm_order', sourceCode: 'SO-MH-0101', note: 'Đơn bán SO-MH-0101 thiếu tồn', created: ago(5), lines: [{ material: m[0], qty: 15, neededInDays: 10 }, { material: m[2], qty: 30, neededInDays: 6 }] },
    { no: 3, sourceType: 'inventory_manual', sourceCode: `${PFX}-DX-003`, note: 'Thủ kho tự lập để bổ sung dự trữ', created: ago(4), lines: [{ material: m[0], qty: 10, neededInDays: 20 }, { material: m[1], qty: 25, neededInDays: 3 }] },
    { no: 4, sourceType: 'crm_order', sourceCode: 'SO-MH-0102', note: 'Đơn bán SO-MH-0102 thiếu tồn', created: ago(3), lines: [{ material: m[1], qty: 12, neededInDays: 12 }, { material: m[2], qty: 18, neededInDays: 9 }] },
    { no: 5, sourceType: 'inventory_manual', sourceCode: `${PFX}-DX-005`, note: 'Bổ sung vật tư tiêu hao', created: ago(2), lines: [{ material: m[2], qty: 8, neededInDays: 15 }] },
  ];
  for (const spec of specs) dx[spec.no] = await seedProposal(client, ctx, spec);

  const orders = [
    { no: 1, status: 'APPROVED', purpose: 'STOCK', created: ago(7), note: 'Mua bổ sung tồn kho', lines: [{ material: m[3], qty: 40, price: 42000 }] },
    { no: 2, status: 'APPROVED', purpose: 'SALES_ORDER', purposeRefs: [{ type: 'SALES_ORDER', code: 'SO-MH-0101', label: 'Đơn bán cho khách A' }], created: ago(6), note: 'Mua riêng cho đơn bán', lines: [{ material: m[2], qty: 20, price: 15000 }] },
    { no: 3, status: 'PENDING_APPROVAL', purpose: 'PROJECT', purposeRefs: [{ type: 'PROJECT', code: 'PRJ-MH-01', label: 'Dự án trạm biến áp A' }], created: ago(2), note: 'Mua cho dự án', lines: [{ material: m[3], qty: 15, price: 43000 }] },
    { no: 4, status: 'APPROVED', purpose: 'CONTRACT', purposeRefs: [{ type: 'CONTRACT', code: 'HD-MH-014', label: 'Hợp đồng cung cấp thiết bị' }], created: ago(4), note: 'Mua cho hợp đồng bán', lines: [{ material: m[3], qty: 25, price: 42500 }] },
    {
      no: 5, status: 'APPROVED', purpose: 'PROPOSAL', created: ago(1), note: 'Mua gộp cho 3 đề xuất, đặt một phần',
      purposeRefs: [1, 2, 3].map((n) => ({ type: 'PROPOSAL', code: dx[n].code, label: null })),
      lines: [
        { material: m[0], qty: 30, price: 86000, sources: [{ lineId: dx[1].lineIds[0], qty: 12 }, { lineId: dx[2].lineIds[0], qty: 8 }, { lineId: dx[3].lineIds[0], qty: 10 }] },
        { material: m[1], qty: 16, price: 120000, sources: [{ lineId: dx[1].lineIds[1], qty: 10 }, { lineId: dx[3].lineIds[1], qty: 6 }] },
      ],
    },
    {
      no: 6, status: 'PENDING_APPROVAL', purpose: 'PROPOSAL', created: ago(0, 5), note: 'Đơn gắn đề xuất, chờ duyệt',
      purposeRefs: [{ type: 'PROPOSAL', code: dx[4].code, label: null }],
      lines: [{ material: m[2], qty: 18, price: 15200, sources: [{ lineId: dx[4].lineIds[1], qty: 18 }] }],
    },
  ];
  for (const spec of orders) await seedOrder(client, ctx, spec);
  return { warehouse: warehouse.code, materials: m.map((x) => x.code) };
}

async function resetDemo(client) {
  bump('Đơn mua đã xoá', (await client.query(`DELETE FROM inventory_schema.purchase_orders WHERE code LIKE $1`, [`${PFX}-%`])).rowCount);
  bump('Đề xuất vật tư đã xoá', (await client.query(`DELETE FROM inventory_schema.material_proposals WHERE code LIKE $1`, [`${PFX}-%`])).rowCount);
  bump('Nhà cung cấp đã xoá', (await client.query(`DELETE FROM inventory_schema.suppliers WHERE code LIKE $1`, [`${PFX}-%`])).rowCount);
}

const client = new pg.Client({ connectionString });
try {
  await client.connect();
} catch (error) {
  console.error(`Không kết nối được DB tenant "${tenantDb}" (${error.code ?? error.message}). Hãy bật Postgres (pnpm infra:up) và chạy lại. Không có gì được thay đổi.`);
  process.exit(1);
}
try {
  await client.query('BEGIN');
  await client.query(`SET LOCAL lock_timeout = '5s'`);
  await client.query(`SET LOCAL statement_timeout = '120s'`);
  if (reset) await resetDemo(client);
  else {
    const info = await seed(client);
    console.log(`Kho: ${info.warehouse}; mặt hàng dùng: ${info.materials.join(', ')}.`);
  }
  if (dryRun) {
    await client.query('ROLLBACK');
    console.log(`XEM TRƯỚC trên DB "${tenantDb}": đã chạy thử toàn bộ và HUỶ giao dịch, chưa ghi gì.`);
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
