// Nạp dữ liệu mẫu cho màn "Cần xử lý" của Kho, GHI THẲNG vào DB tenant (schema inventory_schema), để thử duyệt:
//   - chứng từ kho: nhập/xuất ở mọi trạng thái (Nháp = phiếu yêu cầu vật tư, Chờ duyệt, Đã duyệt, Từ chối, Đã ghi sổ,
//     Đã huỷ), nhiều người lập, nhật ký xử lý để thấy timeline;
//   - đề xuất vật tư: Chờ duyệt (có/không đã qua bước duyệt đầu), Bị từ chối, Chờ xử lý (OPEN), Đã đóng, Đã huỷ;
//   - đơn mua: Nháp, Chờ duyệt (một người đã duyệt, còn chờ người thứ hai), Đã duyệt, Đang nhận hàng, Đã nhận đủ,
//     Bị từ chối, Đã huỷ; kèm nhà cung cấp và liên kết đề xuất - đơn mua.
// Chỉ ghi schema của Kho. Người dùng chỉ ĐỌC từ core_schema.users để lấy mã người lập/người duyệt.
//
// Cách chạy (không in mật khẩu; chuỗi kết nối lấy từ biến môi trường hoặc tệp .env ở gốc repo):
//   Xem trước (chạy thật trong một giao dịch rồi HUỶ, kiểm được ràng buộc, không đổi gì):
//        node scripts/seed-inventory-queue-demo-db.mjs --dry-run
//   Nạp thật:                                 node scripts/seed-inventory-queue-demo-db.mjs
//   Xoá đúng dữ liệu mẫu của script này:      node scripts/seed-inventory-queue-demo-db.mjs --reset-demo
// Tuỳ chọn: --tenant-db=<tên DB tenant> (mặc định savina), --users=<id1,id2,id3[,id4,id5]> (người lập/duyệt; mặc định
// lấy từ core_schema.users, ưu tiên các tên Nguyễn Đắc Sang, Bùi Xuân Thảo nếu có).
// Biến môi trường: TENANT_DATABASE_URL (đầy đủ) hoặc TENANT_DATABASE_URL_TEMPLATE có {databaseName}.
//
// Chạy lại an toàn: mọi bản ghi có mã DEMO-... và khoá chống lặp cố định, đã có thì bỏ qua. Phiếu "Đã ghi sổ" ghi cả
// bút toán sổ kho và cập nhật tồn (phiếu nhập cộng tồn, phiếu xuất trừ tồn) để số liệu nhất quán.
// --reset-demo xoá cả phiếu đã ghi sổ của script (tạm tắt trigger chống sửa sổ kho trong MỘT giao dịch, rồi bật lại và
// hoàn tác phần tồn đã cộng/trừ); lỗi thì giao dịch lùi toàn bộ. Chỉ dùng cho DB phát triển.
// Không đổi Cài đặt > Duyệt: muốn thấy mục "Chờ tôi xử lý" của người duyệt, cần khai người duyệt trong Cài đặt.

import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';

const pg = (await import(new URL('../packages/adapters/database/node_modules/pg/lib/index.js', import.meta.url).href)).default;

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
if (flag('--help') || flag('-h')) {
  console.log('Dùng: node scripts/seed-inventory-queue-demo-db.mjs [--dry-run | --reset-demo] [--tenant-db=savina] [--users=id1,id2,id3]\nXem hướng dẫn ở đầu tệp.');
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

const PFX = 'DEMO';
const day = 86_400_000;
const ago = (days, hours = 0) => new Date(Date.now() - days * day - hours * 3_600_000);
const dateOf = (d) => d.toISOString().slice(0, 10);
const hash = (s) => createHash('sha256').update(s).digest('hex');
const pad = (n, w = 3) => String(n).padStart(w, '0');

const stats = {};
const bump = (key, n = 1) => {
  stats[key] = (stats[key] ?? 0) + n;
};
const skipped = {};
const skip = (key) => {
  skipped[key] = (skipped[key] ?? 0) + 1;
};

async function pickUsers(client) {
  const given = option('--users')?.split(',').map((s) => s.trim()).filter(Boolean);
  if (given?.length) {
    if (given.length < 3) throw new Error('--users cần ít nhất 3 mã người dùng.');
    return given;
  }
  const rows = (await client.query(`SELECT id::text, full_name FROM core_schema.users WHERE is_active ORDER BY full_name`)).rows;
  if (rows.length < 3) throw new Error('core_schema.users có dưới 3 người dùng hoạt động; truyền --users=id1,id2,id3.');
  const preferred = ['Nguyễn Đắc Sang', 'Bùi Xuân Thảo', 'Bùi Công Quyền', 'Bùi Duy Khánh', 'Cao Khánh Ngọc'];
  const picked = [];
  for (const name of preferred) {
    const hit = rows.find((r) => r.full_name === name && !picked.includes(r.id));
    if (hit) picked.push(hit.id);
  }
  for (const r of rows) if (picked.length < 5 && !picked.includes(r.id)) picked.push(r.id);
  return picked;
}

async function loadMasters(client) {
  const warehouses = (await client.query(
    `SELECT id::text, code FROM inventory_schema.warehouses WHERE type = 'PHYSICAL' AND is_active IS NOT FALSE ORDER BY code LIMIT 3`,
  )).rows;
  const materials = (await client.query(
    `SELECT id::text, code, name FROM inventory_schema.materials
      WHERE is_active IS NOT FALSE AND kind = 'STOCK' AND tracking_mode = 'NONE' AND is_serialized IS NOT TRUE
      ORDER BY code LIMIT 8`,
  )).rows;
  if (warehouses.length < 2) throw new Error('Cần ít nhất 2 kho vật lý đang hoạt động.');
  if (materials.length < 4) throw new Error('Cần ít nhất 4 mặt hàng tồn kho (kind STOCK, không theo lô/serial).');
  return { warehouses, materials };
}

// ---------------------------------------------------------------- chứng từ kho
async function addEvent(client, documentId, action, actorId, at, note = null) {
  await client.query(
    `INSERT INTO inventory_schema.stock_document_events (document_id, action, actor_id, self_approved, note, occurred_at)
     VALUES ($1, $2, $3, false, $4, $5)`,
    [documentId, action, actorId, note, at],
  );
}

/** Ghi sổ nhất quán: bút toán sổ kho + cập nhật tồn/giá vốn bình quân. Phiếu đã ghi sổ không sửa được nữa. */
async function applyLine(client, doc, line, lineNo, postedAt, actorId) {
  const delta = line.direction === 'IN' ? line.qty : -line.qty;
  const balance = (await client.query(
    `SELECT id, quantity, quantity_reserved, avg_cost FROM inventory_schema.material_inventory
      WHERE warehouse_id = $1 AND material_id = $2 AND location_id IS NULL FOR UPDATE`,
    [doc.warehouse.id, line.material.id],
  )).rows[0];
  const onHand = Number(balance?.quantity ?? 0);
  const avg = Number(balance?.avg_cost ?? 0);
  let unitCost = line.cost;
  if (line.direction === 'OUT') {
    if (onHand - Number(balance?.quantity_reserved ?? 0) < line.qty) {
      throw new Error(`Phiếu ${doc.code}: tồn ${line.material.code} ở ${doc.warehouse.code} không đủ để xuất ${line.qty} (còn ${onHand}).`);
    }
    unitCost = avg;
  }
  const newQty = onHand + delta;
  const newAvg = line.direction === 'IN' && newQty > 0 ? (onHand * avg + line.qty * line.cost) / newQty : avg || unitCost;
  if (balance) {
    await client.query(
      `UPDATE inventory_schema.material_inventory SET quantity = $2, avg_cost = $3, updated_at = now() WHERE id = $1`,
      [balance.id, newQty, newAvg],
    );
  } else {
    await client.query(
      `INSERT INTO inventory_schema.material_inventory (warehouse_id, location_id, material_id, quantity, quantity_reserved, quantity_blocked, avg_cost)
       VALUES ($1, NULL, $2, $3, 0, 0, $4)`,
      [doc.warehouse.id, line.material.id, newQty, newAvg],
    );
  }
  await client.query(
    `INSERT INTO inventory_schema.inventory_transactions
       (transaction_code, warehouse_id, material_id, type, quantity, unit_cost, reference_type, reference_id,
        workflow_status, note, created_by, created_at, document_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'APPROVED', $9, $10, $11, $12)`,
    [
      `${PFX}-LG-${doc.key}-${lineNo}`, doc.warehouse.id, line.material.id, line.direction === 'IN' ? 'IMPORT' : 'EXPORT',
      delta, unitCost, doc.sourceType ?? null, doc.sourceId ?? null, doc.note ?? null, actorId, postedAt, doc.id,
    ],
  );
  return unitCost;
}

async function seedDocument(client, ctx, spec) {
  const key = `demo-queue:${spec.key}`;
  const code = `${PFX}-${spec.prefix}-${pad(spec.no)}`;
  const exists = (await client.query(`SELECT id::text FROM inventory_schema.stock_documents WHERE idempotency_key = $1 OR code = $2`, [key, code])).rows[0];
  if (exists) {
    skip('Chứng từ kho');
    return exists.id;
  }
  const { users } = ctx;
  const creator = users[spec.creator];
  const createdAt = spec.created;
  const final = spec.status;
  const doc = {
    id: randomUUID(), key: spec.key, code, warehouse: spec.warehouse, sourceType: spec.sourceType, sourceId: spec.sourceId, note: spec.note,
  };
  const insertedStatus = final === 'POSTED' ? 'APPROVED' : final;
  const submitter = users[spec.submitter ?? spec.creator];
  const approver = users[spec.approver ?? 2];
  const submittedAt = new Date(createdAt.getTime() + 3_600_000);
  const decidedAt = new Date(createdAt.getTime() + 2 * 3_600_000 + (spec.decideDelayH ?? 4) * 3_600_000);
  const wentThroughApproval = ['PENDING', 'APPROVED', 'REJECTED', 'POSTED'].includes(final);
  await client.query(
    `INSERT INTO inventory_schema.stock_documents
       (id, code, doc_type, status, warehouse_id, target_warehouse_id, source_type, source_id, idempotency_key, document_date, note,
        reject_reason, created_by, submitted_by, submitted_at, approved_by, approved_at, rejected_by, rejected_at,
        cancelled_by, cancelled_at, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$22)`,
    [
      doc.id, code, spec.docType, insertedStatus, spec.warehouse.id, spec.target?.id ?? null, spec.sourceType ?? null, spec.sourceId ?? null,
      key, dateOf(createdAt), spec.note ?? null,
      final === 'REJECTED' ? spec.rejectReason : null, creator,
      wentThroughApproval ? submitter : null, wentThroughApproval ? submittedAt : null,
      final === 'APPROVED' || final === 'POSTED' ? approver : null, final === 'APPROVED' || final === 'POSTED' ? decidedAt : null,
      final === 'REJECTED' ? approver : null, final === 'REJECTED' ? decidedAt : null,
      final === 'CANCELLED' ? creator : null, final === 'CANCELLED' ? decidedAt : null, createdAt,
    ],
  );
  let lineNo = 0;
  const lineCosts = [];
  for (const line of spec.lines) {
    lineNo += 1;
    let unitCost = line.cost;
    if (final === 'POSTED') unitCost = await applyLine(client, doc, line, lineNo, new Date(decidedAt.getTime() + 3_600_000), users[spec.poster ?? 2]);
    lineCosts.push(unitCost);
    await client.query(
      `INSERT INTO inventory_schema.stock_document_lines (document_id, line_no, material_id, quantity, direction, unit_cost, cost_amount, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [doc.id, lineNo, line.material.id, line.qty, line.direction, unitCost, final === 'POSTED' ? Math.round(unitCost * line.qty * 100) / 100 : null, line.note ?? null],
    );
  }
  await addEvent(client, doc.id, 'CREATED', creator, createdAt, spec.note ?? null);
  if (wentThroughApproval) await addEvent(client, doc.id, 'SUBMITTED', submitter, submittedAt);
  if (final === 'APPROVED' || final === 'POSTED') await addEvent(client, doc.id, 'APPROVED', approver, decidedAt);
  if (final === 'REJECTED') await addEvent(client, doc.id, 'REJECTED', approver, decidedAt, spec.rejectReason);
  if (final === 'CANCELLED') await addEvent(client, doc.id, 'CANCELLED', creator, decidedAt, 'Huỷ theo yêu cầu người lập');
  if (final === 'POSTED') {
    const postedAt = new Date(decidedAt.getTime() + 3_600_000);
    await client.query(`UPDATE inventory_schema.stock_documents SET status = 'POSTED', posted_by = $2, posted_at = $3, updated_at = $3 WHERE id = $1`, [doc.id, users[spec.poster ?? 2], postedAt]);
    await addEvent(client, doc.id, 'POSTED', users[spec.poster ?? 2], postedAt);
  }
  bump(`Chứng từ kho ${final}`);
  return doc.id;
}

// ---------------------------------------------------------------- đề xuất vật tư
async function seedProposal(client, ctx, spec) {
  const code = `${PFX}-DXVT-${pad(spec.no)}`;
  const exists = (await client.query(`SELECT id::text FROM inventory_schema.material_proposals WHERE code = $1`, [code])).rows[0];
  if (exists) {
    skip('Đề xuất vật tư');
    const lines = (await client.query(`SELECT id::text, line_no FROM inventory_schema.material_proposal_lines WHERE proposal_id = $1 ORDER BY line_no`, [exists.id])).rows;
    return { id: exists.id, lineIds: lines.map((l) => l.id) };
  }
  const { users } = ctx;
  const creator = users[spec.creator];
  const id = randomUUID();
  const sourceId = randomUUID();
  const createdAt = spec.created;
  const submittedAt = new Date(createdAt.getTime() + 1_800_000);
  const decidedAt = new Date(createdAt.getTime() + 6 * 3_600_000);
  const submitted = spec.status !== 'CANCELLED';
  await client.query(
    `INSERT INTO inventory_schema.material_proposals
       (id, code, status, source_type, source_id, source_code, note, idempotency_key, request_hash, created_by, created_at,
        submitted_by, submitted_at, reject_note, approval_round, closed_by, closed_at, close_note)
     VALUES ($1,$2,$3,'inventory_manual',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
    [
      id, code, spec.status, sourceId, code, spec.note, `demo-queue:proposal:${spec.no}`, hash(`${code}:${spec.note}`), creator, createdAt,
      submitted ? creator : null, submitted ? submittedAt : null, spec.status === 'REJECTED' ? spec.rejectNote : null, spec.round ?? 1,
      spec.status === 'CLOSED' ? users[2] : null, spec.status === 'CLOSED' ? decidedAt : null, spec.status === 'CLOSED' ? 'Đã mua đủ, đóng đề xuất' : null,
    ],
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
      [lineId, id, lineNo, line.material.id, spec.warehouse.id, line.qty, dateOf(new Date(Date.now() + (line.neededInDays ?? 14) * day))],
    );
  }
  for (const approval of spec.approvals ?? []) {
    await client.query(
      `INSERT INTO inventory_schema.material_proposal_approvals (proposal_id, round, user_id, slot, decision, decided_at, note)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, spec.round ?? 1, users[approval.user], approval.slot, approval.decision, new Date(createdAt.getTime() + approval.afterH * 3_600_000), approval.note ?? null],
    );
  }
  bump(`Đề xuất vật tư ${spec.status}`);
  return { id, lineIds };
}

// ---------------------------------------------------------------- đơn mua
async function seedOrder(client, ctx, spec) {
  const code = `${PFX}-DMH-${pad(spec.no)}`;
  const exists = (await client.query(`SELECT id::text FROM inventory_schema.purchase_orders WHERE code = $1`, [code])).rows[0];
  if (exists) {
    skip('Đơn mua');
    return exists.id;
  }
  const { users } = ctx;
  const creator = users[spec.creator];
  const id = randomUUID();
  const createdAt = spec.created;
  const submittedAt = new Date(createdAt.getTime() + 3_600_000);
  const decidedAt = new Date(createdAt.getTime() + 5 * 3_600_000);
  const status = spec.status;
  const approvedStatuses = ['APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED'];
  const submitted = status !== 'DRAFT';
  await client.query(
    `INSERT INTO inventory_schema.purchase_orders
       (id, code, status, supplier_id, order_date, expected_on, note, created_by, created_at, updated_at, approved_by, approved_at,
        cancelled_by, cancelled_at, cancel_note, submitted_by, submitted_at, reject_note, approval_round, purpose, purpose_refs)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb)`,
    [
      id, code, status, spec.supplier, dateOf(createdAt), dateOf(new Date(Date.now() + (spec.expectedInDays ?? 10) * day)), spec.note, creator, createdAt,
      approvedStatuses.includes(status) ? users[2] : null, approvedStatuses.includes(status) ? decidedAt : null,
      status === 'CANCELLED' ? creator : null, status === 'CANCELLED' ? decidedAt : null, status === 'CANCELLED' ? 'Nhà cung cấp hết hàng, huỷ đơn' : null,
      submitted ? creator : null, submitted ? submittedAt : null, status === 'REJECTED' ? spec.rejectNote : null, spec.round ?? 1,
      spec.purpose ?? 'STOCK', JSON.stringify(spec.purposeRefs ?? []),
    ],
  );
  const lineIds = [];
  let lineNo = 0;
  for (const line of spec.lines) {
    lineNo += 1;
    const lineId = randomUUID();
    lineIds.push(lineId);
    await client.query(
      `INSERT INTO inventory_schema.purchase_order_lines (id, order_id, line_no, material_id, quantity, unit_price, vat_rate, note)
       VALUES ($1,$2,$3,$4,$5,$6,10,$7)`,
      [lineId, id, lineNo, line.material.id, line.qty, line.price, line.note ?? null],
    );
    if (line.proposalLineId) {
      await client.query(
        `INSERT INTO inventory_schema.purchase_order_line_sources (order_line_id, proposal_line_id, quantity) VALUES ($1,$2,$3)`,
        [lineId, line.proposalLineId, line.qty],
      );
    }
  }
  for (const approval of spec.approvals ?? []) {
    await client.query(
      `INSERT INTO inventory_schema.purchase_order_approvals (order_id, round, user_id, slot, decision, decided_at, note)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, spec.round ?? 1, users[approval.user], approval.slot, approval.decision, new Date(createdAt.getTime() + approval.afterH * 3_600_000), approval.note ?? null],
    );
  }
  bump(`Đơn mua ${status}`);
  return id;
}

// ---------------------------------------------------------------- kịch bản
async function seed(client) {
  const users = await pickUsers(client);
  const { warehouses, materials } = await loadMasters(client);
  const ctx = { users };
  const [wh1, wh2, wh3] = [warehouses[0], warehouses[1], warehouses[2] ?? warehouses[1]];
  const m = materials;
  const L = (material, qty, direction, cost = 0, note) => ({ material, qty, direction, cost, note });

  // Nhà cung cấp
  const suppliers = [];
  for (const [i, s] of [['Công ty TNHH Thiết bị Điện Minh Phát', '0312345671'], ['Công ty CP Vật tư Công nghiệp Đại Dương', '0106789012'], ['Công ty TNHH Cơ khí Hoàng Gia', '0201234567']].entries()) {
    const code = `${PFX}-NCC-${pad(i + 1, 2)}`;
    const found = (await client.query(`SELECT id::text FROM inventory_schema.suppliers WHERE code = $1`, [code])).rows[0];
    if (found) {
      skip('Nhà cung cấp');
      suppliers.push(found.id);
      continue;
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO inventory_schema.suppliers (id, code, name, tax_code, contact_name, phone, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, code, s[0], s[1], ['Anh Phúc', 'Chị Lan', 'Anh Hùng'][i], `09000000${pad(i + 1, 2)}`, users[0]],
    );
    suppliers.push(id);
    bump('Nhà cung cấp');
  }

  // Chứng từ kho. creator/approver/submitter là chỉ số trong danh sách người dùng.
  const docs = [
    // Đã ghi sổ: nhập trước để có tồn, xuất sau.
    { key: 'r-open1', prefix: 'PN', no: 1, docType: 'RECEIPT_PURCHASE', status: 'POSTED', warehouse: wh1, creator: 0, created: ago(40), note: 'Nhập mua đầu kỳ lô 1', sourceType: 'OPENING_BALANCE', sourceId: randomUUID(), lines: [L(m[0], 120, 'IN', 85000), L(m[1], 80, 'IN', 120000), L(m[2], 200, 'IN', 15000)] },
    { key: 'r-open2', prefix: 'PN', no: 2, docType: 'RECEIPT_PURCHASE', status: 'POSTED', warehouse: wh2, creator: 1, created: ago(35), note: 'Nhập mua đầu kỳ lô 2', lines: [L(m[0], 60, 'IN', 86000), L(m[3], 150, 'IN', 42000)] },
    { key: 'r-other1', prefix: 'PN', no: 3, docType: 'RECEIPT_OTHER', status: 'POSTED', warehouse: wh1, creator: 1, created: ago(28), note: 'Nhập tồn thực tế sau kiểm kê', lines: [L(m[1], 20, 'IN', 120000), L(m[3], 30, 'IN', 42000)] },
    { key: 'i-proj1', prefix: 'PX', no: 1, docType: 'ISSUE_PROJECT', status: 'POSTED', warehouse: wh1, creator: 3, created: ago(20), note: 'Xuất cho dự án trạm biến áp A', lines: [L(m[0], 15, 'OUT'), L(m[2], 40, 'OUT')] },
    { key: 'i-other1', prefix: 'PX', no: 2, docType: 'ISSUE_OTHER', status: 'POSTED', warehouse: wh2, creator: 1, created: ago(14), note: 'Xuất thay thế thiết bị hỏng', lines: [L(m[3], 25, 'OUT')] },
    { key: 'i-proj2', prefix: 'PX', no: 3, docType: 'ISSUE_PROJECT', status: 'POSTED', warehouse: wh1, creator: 0, created: ago(9), note: 'Xuất cho dự án nhà máy B', lines: [L(m[1], 10, 'OUT'), L(m[0], 8, 'OUT')] },
    // Đã duyệt, chưa ghi sổ
    { key: 'r-appr1', prefix: 'PN', no: 4, docType: 'RECEIPT_OTHER', status: 'APPROVED', warehouse: wh1, creator: 4, created: ago(3), approver: 2, note: 'Nhập hàng khách trả lại bảo hành', lines: [L(m[2], 12, 'IN', 15000)] },
    { key: 'i-appr1', prefix: 'PX', no: 4, docType: 'ISSUE_PROJECT', status: 'APPROVED', warehouse: wh1, creator: 3, created: ago(2), approver: 3, note: 'Xuất vật tư dự án C đợt 1', lines: [L(m[2], 30, 'OUT'), L(m[0], 5, 'OUT')] },
    // Chờ duyệt: nhiều người lập, có phiếu quá hạn
    { key: 'r-pend1', prefix: 'PN', no: 5, docType: 'RECEIPT_PURCHASE', status: 'PENDING', warehouse: wh1, creator: 0, created: ago(6), note: 'Nhập mua theo hợp đồng HĐ-0412', lines: [L(m[0], 50, 'IN', 87000), L(m[1], 25, 'IN', 118000)] },
    { key: 'r-pend2', prefix: 'PN', no: 6, docType: 'RECEIPT_PURCHASE', status: 'PENDING', warehouse: wh2, creator: 1, created: ago(1, 5), note: 'Nhập mua bổ sung kho Dung Quất', lines: [L(m[3], 100, 'IN', 41000)] },
    { key: 'r-pend3', prefix: 'PN', no: 7, docType: 'RECEIPT_OTHER', status: 'PENDING', warehouse: wh1, creator: 4, created: ago(0, 6), note: 'Nhập từ công trình hoàn thành', lines: [L(m[2], 18, 'IN', 15000), L(m[1], 4, 'IN', 120000)] },
    { key: 'r-pend4', prefix: 'PN', no: 8, docType: 'RECEIPT_SALES_RETURN', status: 'PENDING', warehouse: wh2, creator: 3, created: ago(2), note: 'Khách trả hàng lỗi', sourceType: 'crm_return', sourceId: randomUUID(), lines: [L(m[3], 3, 'IN', 42000)] },
    { key: 'i-pend1', prefix: 'PX', no: 5, docType: 'ISSUE_PROJECT', status: 'PENDING', warehouse: wh1, creator: 3, created: ago(5), note: 'Xuất vật tư dự án D', lines: [L(m[0], 20, 'OUT'), L(m[2], 25, 'OUT')] },
    { key: 'i-pend2', prefix: 'PX', no: 6, docType: 'ISSUE_OTHER', status: 'PENDING', warehouse: wh1, creator: 0, created: ago(1, 2), note: 'Xuất dùng nội bộ phòng bảo trì', lines: [L(m[1], 6, 'OUT')] },
    { key: 'i-pend3', prefix: 'PX', no: 7, docType: 'ISSUE_OTHER', status: 'PENDING', warehouse: wh2, creator: 4, created: ago(0, 3), note: 'Xuất loại bỏ hàng hỏng', lines: [L(m[3], 8, 'OUT')] },
    { key: 'tr-pend1', prefix: 'PC', no: 1, docType: 'TRANSFER', status: 'PENDING', warehouse: wh1, target: wh2, creator: 1, created: ago(1), note: 'Điều chuyển hàng sang kho Dung Quất', lines: [L(m[0], 10, 'OUT')] },
    // Bị từ chối, đã huỷ
    { key: 'r-rej1', prefix: 'PN', no: 9, docType: 'RECEIPT_OTHER', status: 'REJECTED', warehouse: wh1, creator: 4, created: ago(8), approver: 2, rejectReason: 'Thiếu chứng từ gốc, bổ sung biên bản rồi gửi lại', note: 'Nhập không rõ nguồn', lines: [L(m[2], 70, 'IN', 15000)] },
    { key: 'i-rej1', prefix: 'PX', no: 8, docType: 'ISSUE_PROJECT', status: 'REJECTED', warehouse: wh1, creator: 3, created: ago(7), approver: 3, rejectReason: 'Số lượng vượt định mức dự án', note: 'Xuất vượt định mức', lines: [L(m[0], 40, 'OUT')] },
    { key: 'i-canc1', prefix: 'PX', no: 9, docType: 'ISSUE_OTHER', status: 'CANCELLED', warehouse: wh2, creator: 1, created: ago(10), note: 'Lập nhầm kho', lines: [L(m[3], 5, 'OUT')] },
    // Phiếu yêu cầu vật tư (Nháp do Bán hàng gửi sang)
    { key: 'req-sales1', prefix: 'PYC', no: 1, docType: 'ISSUE_SALES', status: 'DRAFT', warehouse: wh1, creator: 3, created: ago(2), note: 'Yêu cầu xuất theo đơn bán DEMO-DH-0101', sourceType: 'crm_order', sourceId: randomUUID(), lines: [L(m[0], 6, 'OUT'), L(m[1], 3, 'OUT')] },
    { key: 'req-sales2', prefix: 'PYC', no: 2, docType: 'ISSUE_SALES', status: 'DRAFT', warehouse: wh2, creator: 4, created: ago(1), note: 'Yêu cầu xuất theo đơn bán DEMO-DH-0102', sourceType: 'crm_order', sourceId: randomUUID(), lines: [L(m[3], 12, 'OUT')] },
    { key: 'req-warr1', prefix: 'PYC', no: 3, docType: 'ISSUE_WARRANTY', status: 'DRAFT', warehouse: wh1, creator: 0, created: ago(0, 8), note: 'Yêu cầu xuất bảo hành BH26-DEMO-01', sourceType: 'crm_warranty', sourceId: randomUUID(), lines: [L(m[2], 4, 'OUT')] },
  ];
  for (const spec of docs) await seedDocument(client, ctx, spec);

  // Đề xuất vật tư
  const p = [];
  const proposals = [
    { no: 1, status: 'PENDING_APPROVAL', creator: 0, created: ago(5), warehouse: wh1, note: 'Bổ sung vật tư bảo trì quý 1', lines: [{ material: m[0], qty: 40 }, { material: m[1], qty: 20 }] },
    // Đã qua bước 1 (chức danh chính duyệt), còn chờ người dự phòng: thấy timeline nhiều bước.
    { no: 2, status: 'PENDING_APPROVAL', creator: 1, created: ago(2), warehouse: wh1, note: 'Vật tư cho dự án trạm biến áp E', approvals: [{ user: 2, slot: 'P', decision: 'APPROVED', afterH: 6, note: 'Đồng ý về mặt kỹ thuật' }], lines: [{ material: m[2], qty: 300 }, { material: m[3], qty: 90, neededInDays: 7 }] },
    { no: 3, status: 'PENDING_APPROVAL', creator: 4, created: ago(0, 4), warehouse: wh2, note: 'Hàng tồn dưới mức tối thiểu kho Dung Quất', lines: [{ material: m[3], qty: 200 }] },
    { no: 4, status: 'REJECTED', creator: 3, created: ago(9), warehouse: wh1, note: 'Mua thiết bị ngoài kế hoạch', rejectNote: 'Chưa có trong kế hoạch mua quý, điều chỉnh số lượng rồi gửi lại', approvals: [{ user: 2, slot: 'P', decision: 'REJECTED', afterH: 8, note: 'Chưa có trong kế hoạch mua quý' }], lines: [{ material: m[0], qty: 100 }] },
    { no: 5, status: 'REJECTED', creator: 0, created: ago(12), warehouse: wh2, note: 'Đề xuất trùng nhu cầu đã có', rejectNote: 'Trùng với đề xuất DEMO-DXVT-006', approvals: [{ user: 3, slot: 'U:demo', decision: 'REJECTED', afterH: 10, note: 'Trùng đề xuất khác' }], lines: [{ material: m[1], qty: 15 }] },
    { no: 6, status: 'OPEN', creator: 1, created: ago(14), warehouse: wh1, note: 'Vật tư dự án nhà máy B giai đoạn 2', approvals: [{ user: 2, slot: 'P', decision: 'APPROVED', afterH: 5 }, { user: 3, slot: 'F', decision: 'APPROVED', afterH: 20 }], lines: [{ material: m[0], qty: 60 }, { material: m[2], qty: 150 }] },
    { no: 7, status: 'OPEN', creator: 4, created: ago(6), warehouse: wh2, note: 'Bổ sung tồn kho Dung Quất', approvals: [{ user: 2, slot: 'OVERRIDE', decision: 'APPROVED', afterH: 3, note: 'Quản lý Kho duyệt thay' }], lines: [{ material: m[3], qty: 120, neededInDays: 5 }, { material: m[1], qty: 30 }] },
    { no: 8, status: 'OPEN', creator: 3, created: ago(3), warehouse: wh1, note: 'Vật tư bảo hành đơn DEMO-DH-0101', approvals: [{ user: 3, slot: 'P', decision: 'APPROVED', afterH: 4 }], lines: [{ material: m[1], qty: 12 }] },
    { no: 9, status: 'CLOSED', creator: 0, created: ago(30), warehouse: wh1, note: 'Đã mua đủ theo đơn DEMO-DMH-005', approvals: [{ user: 2, slot: 'P', decision: 'APPROVED', afterH: 4 }], lines: [{ material: m[2], qty: 100 }] },
    { no: 10, status: 'CANCELLED', creator: 4, created: ago(20), warehouse: wh2, note: 'Người lập huỷ do đổi kế hoạch', lines: [{ material: m[3], qty: 50 }] },
  ];
  for (const spec of proposals) p[spec.no] = await seedProposal(client, ctx, spec);

  // Đơn mua. slot P/F là chức danh chính/dự phòng: yêu cầu ALL nên một người duyệt là chưa đủ.
  const orders = [
    { no: 1, status: 'DRAFT', creator: 0, created: ago(1), supplier: suppliers[0], note: 'Đơn nháp chờ chốt giá', lines: [{ material: m[0], qty: 30, price: 87000 }] },
    { no: 2, status: 'PENDING_APPROVAL', creator: 0, created: ago(4), supplier: suppliers[0], purpose: 'PROPOSAL', note: 'Mua theo đề xuất DEMO-DXVT-006', lines: [{ material: m[0], qty: 60, price: 86500, proposalLineId: p[6].lineIds[0] }, { material: m[2], qty: 150, price: 15500, proposalLineId: p[6].lineIds[1] }] },
    { no: 3, status: 'PENDING_APPROVAL', creator: 1, created: ago(2), supplier: suppliers[1], purpose: 'PROJECT', purposeRefs: [{ type: 'PROJECT', code: 'DA-2026-014', label: 'Dự án trạm biến áp E' }], note: 'Mua trước cho dự án E, chờ đề xuất', approvals: [{ user: 2, slot: 'P', decision: 'APPROVED', afterH: 7, note: 'Đồng ý giá' }], lines: [{ material: m[3], qty: 90, price: 41500 }, { material: m[2], qty: 100, price: 15200 }] },
    { no: 4, status: 'PENDING_APPROVAL', creator: 4, created: ago(0, 5), supplier: suppliers[2], purpose: 'STOCK', note: 'Bổ sung tồn kho', lines: [{ material: m[1], qty: 40, price: 119000 }] },
    { no: 5, status: 'APPROVED', creator: 0, created: ago(9), supplier: suppliers[1], purpose: 'PROPOSAL', note: 'Đơn đã duyệt, chờ hàng về', approvals: [{ user: 2, slot: 'P', decision: 'APPROVED', afterH: 4 }, { user: 3, slot: 'F', decision: 'APPROVED', afterH: 9 }], lines: [{ material: m[2], qty: 100, price: 15000, proposalLineId: p[9].lineIds[0] }] },
    { no: 6, status: 'APPROVED', creator: 1, created: ago(5), supplier: suppliers[0], purpose: 'SALES_ORDER', purposeRefs: [{ type: 'SALES_ORDER', code: 'DEMO-DH-0101', label: 'Đơn bán DEMO-DH-0101' }], note: 'Mua cho đơn bán', approvals: [{ user: 2, slot: 'OVERRIDE', decision: 'APPROVED', afterH: 3, note: 'Duyệt thay' }], lines: [{ material: m[1], qty: 12, price: 121000, proposalLineId: p[8].lineIds[0] }] },
    { no: 7, status: 'PARTIALLY_RECEIVED', creator: 0, created: ago(18), supplier: suppliers[0], purpose: 'PROPOSAL', note: 'Đã nhận một phần', approvals: [{ user: 2, slot: 'P', decision: 'APPROVED', afterH: 4 }, { user: 3, slot: 'F', decision: 'APPROVED', afterH: 8 }], lines: [{ material: m[0], qty: 80, price: 86000 }, { material: m[3], qty: 60, price: 41800 }] },
    { no: 8, status: 'RECEIVED', creator: 1, created: ago(26), supplier: suppliers[2], purpose: 'STOCK', note: 'Đã nhận đủ', approvals: [{ user: 2, slot: 'OVERRIDE', decision: 'APPROVED', afterH: 2 }], lines: [{ material: m[2], qty: 50, price: 14800 }] },
    { no: 9, status: 'REJECTED', creator: 4, created: ago(11), supplier: suppliers[1], purpose: 'STOCK', note: 'Giá cao hơn báo giá', rejectNote: 'Giá cao hơn báo giá 8%, thương lượng lại', approvals: [{ user: 2, slot: 'P', decision: 'REJECTED', afterH: 6, note: 'Giá cao hơn báo giá' }], lines: [{ material: m[1], qty: 25, price: 135000 }] },
    { no: 10, status: 'CANCELLED', creator: 0, created: ago(15), supplier: suppliers[2], purpose: 'STOCK', note: 'Đơn đã huỷ', lines: [{ material: m[3], qty: 10, price: 42000 }] },
  ];
  const orderIds = {};
  for (const spec of orders) orderIds[spec.no] = await seedOrder(client, ctx, spec);

  // Phiếu nhập mua đã ghi sổ theo đơn: DMH-007 nhận 80/80 mã 0 và 20/60 mã 3 (một phần); DMH-008 nhận đủ.
  await seedDocument(client, ctx, { key: 'r-po7', prefix: 'PN', no: 10, docType: 'RECEIPT_PURCHASE', status: 'POSTED', warehouse: wh1, creator: 0, created: ago(8), note: 'Nhập theo đơn DEMO-DMH-007 (đợt 1)', sourceType: 'purchase_order', sourceId: orderIds[7], lines: [L(m[0], 80, 'IN', 86000), L(m[3], 20, 'IN', 41800)] });
  await seedDocument(client, ctx, { key: 'r-po8', prefix: 'PN', no: 11, docType: 'RECEIPT_PURCHASE', status: 'POSTED', warehouse: wh1, creator: 1, created: ago(15), note: 'Nhập theo đơn DEMO-DMH-008', sourceType: 'purchase_order', sourceId: orderIds[8], lines: [L(m[2], 50, 'IN', 14800)] });
  // Phiếu nhập theo đơn đang chờ duyệt: DMH-005 (đã duyệt) về một phần chờ ghi sổ.
  await seedDocument(client, ctx, { key: 'r-po5', prefix: 'PN', no: 12, docType: 'RECEIPT_PURCHASE', status: 'PENDING', warehouse: wh1, creator: 4, created: ago(0, 9), note: 'Nhập theo đơn DEMO-DMH-005 (chờ duyệt)', sourceType: 'purchase_order', sourceId: orderIds[5], lines: [L(m[2], 60, 'IN', 15000)] });

  return { users, warehouses: [wh1.code, wh2.code, wh3.code], materials: m.map((x) => x.code) };
}

// ---------------------------------------------------------------- xoá dữ liệu mẫu
async function resetDemo(client) {
  const docIds = (await client.query(`SELECT id::text FROM inventory_schema.stock_documents WHERE code LIKE $1`, [`${PFX}-%`])).rows.map((r) => r.id);
  const triggers = [
    ['inventory_transactions', 'inventory_transactions_append_only'],
    ['stock_documents', 'stock_documents_posted_immutable'],
    ['stock_document_lines', 'stock_document_lines_posted_immutable'],
    ['stock_document_events', 'trg_stock_document_events_immutable'],
  ];
  for (const [table, trigger] of triggers) await client.query(`ALTER TABLE inventory_schema.${table} DISABLE TRIGGER ${trigger}`);
  try {
    if (docIds.length) {
      // Hoàn tác tồn theo bút toán của phiếu mẫu rồi xoá sổ, dòng, nhật ký, phiếu.
      const net = (await client.query(
        `SELECT warehouse_id::text, material_id::text, SUM(quantity)::numeric AS qty
           FROM inventory_schema.inventory_transactions WHERE document_id = ANY($1::uuid[]) GROUP BY 1, 2`, [docIds],
      )).rows;
      for (const row of net) {
        await client.query(
          `UPDATE inventory_schema.material_inventory SET quantity = quantity - $3, updated_at = now()
            WHERE warehouse_id = $1 AND material_id = $2 AND location_id IS NULL`,
          [row.warehouse_id, row.material_id, row.qty],
        );
      }
      bump('Bút toán sổ kho đã gỡ', (await client.query(`DELETE FROM inventory_schema.inventory_transactions WHERE document_id = ANY($1::uuid[])`, [docIds])).rowCount);
      await client.query(`DELETE FROM inventory_schema.stock_document_events WHERE document_id = ANY($1::uuid[])`, [docIds]);
      await client.query(`DELETE FROM inventory_schema.stock_document_lines WHERE document_id = ANY($1::uuid[])`, [docIds]);
      bump('Chứng từ kho đã xoá', (await client.query(`DELETE FROM inventory_schema.stock_documents WHERE id = ANY($1::uuid[])`, [docIds])).rowCount);
    }
  } finally {
    for (const [table, trigger] of triggers) await client.query(`ALTER TABLE inventory_schema.${table} ENABLE TRIGGER ${trigger}`);
  }
  bump('Đơn mua đã xoá', (await client.query(`DELETE FROM inventory_schema.purchase_orders WHERE code LIKE $1`, [`${PFX}-%`])).rowCount);
  bump('Đề xuất vật tư đã xoá', (await client.query(`DELETE FROM inventory_schema.material_proposals WHERE code LIKE $1`, [`${PFX}-%`])).rowCount);
  bump('Nhà cung cấp đã xoá', (await client.query(`DELETE FROM inventory_schema.suppliers WHERE code LIKE $1`, [`${PFX}-%`])).rowCount);
}

// ---------------------------------------------------------------- chạy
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
  if (reset) {
    await resetDemo(client);
  } else {
    const info = await seed(client);
    console.log(`Người dùng dùng làm người lập/duyệt: ${info.users.length}; kho: ${info.warehouses.join(', ')}; mặt hàng: ${info.materials.join(', ')}.`);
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
