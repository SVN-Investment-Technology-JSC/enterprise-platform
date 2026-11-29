#!/usr/bin/env node
// Báo cáo rà soát CHỈ ĐỌC: dòng đơn bán (`crm_schema.sales_order_lines`) và dòng hợp đồng (`crm_schema.contract_lines`)
// còn giữ `material_id` mà Kho đã xoá (`inventory_schema.materials` không còn id đó). Đơn, hợp đồng có dòng như vậy không
// giữ hàng, không xuất kho, không đối soát được (Kho trả MATERIAL_NOT_FOUND). Người dùng xem danh sách rồi quyết định từng
// đơn: đổi vật tư (đơn Nháp, hợp đồng Nháp, trên giao diện), huỷ rồi lập lại, hoặc bỏ dòng. Script KHÔNG sửa gì.
//
//   node tools/crm/orphan-material-lines.mjs --tenant=<slug>                 # bảng chữ trên màn hình
//   node tools/crm/orphan-material-lines.mjs --tenant=<slug> --json          # JSON (đưa vào công cụ khác)
//   node tools/crm/orphan-material-lines.mjs --tenant=<slug> --csv > out.csv # CSV (mở bằng Excel)
//   node tools/crm/orphan-material-lines.mjs --url=postgres://user:pass@host:port/dbname --only=orders|contracts
//
// Kết nối (chọn một):
//   --url=<chuỗi kết nối> hoặc biến ORPHAN_REPORT_DATABASE_URL: DB của tenant.
//   --tenant=<slug>: lấy TENANT_DATABASE_URL_TEMPLATE trong .env (`{databaseName}` thay bằng slug, `-` thành `_`), như
//   các tool khác của thư mục này (script tự nạp `.env` ở gốc repo nếu có; biến đặt trong shell được ưu tiên).
//   DB prod đi qua `pnpm prod:tunnel` (cổng local khớp .env). Script không từ chối host không phải local vì nó chỉ đọc.
//
// An toàn: mở kết nối với `default_transaction_read_only = on` rồi mọi truy vấn chạy trong `BEGIN READ ONLY`; chỉ có
// câu SELECT (xem QUERIES). Không có cờ ghi, không có chế độ sửa.
//
// Đọc cả `inventory_schema.materials` của cùng DB tenant là việc của công cụ rà soát này (một lần SELECT, theo id); mã
// của phân hệ Bán hàng KHÔNG đọc DB Kho (đi qua API nội bộ của Kho). Cột "mã còn ở Kho" cho biết mã vật tư còn tồn tại
// với id khác (mặt hàng được tạo lại): dòng đó cũng cần chọn lại vật tư vì Bán hàng đối soát theo id.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '../..');

/** Dòng đơn bán mất vật tư; đơn đã huỷ vẫn liệt kê (cột trạng thái cho biết) để người dùng thấy đủ. */
export const ORDER_LINES_QUERY = `
  SELECT o.code            AS doc_code,
         o.status          AS status,
         o.source          AS source,
         c.code            AS customer_code,
         c.name            AS customer_name,
         l.line_no         AS line_no,
         l.material_id     AS material_id,
         l.material_code   AS material_code,
         l.material_name   AS material_name,
         l.material_kind   AS material_kind,
         l.unit            AS unit,
         l.quantity        AS quantity,
         l.unit_price      AS unit_price,
         l.line_total      AS line_total,
         l.reservation_status AS reservation_status,
         l.reserved_quantity  AS reserved_quantity,
         l.delivered_quantity AS delivered_quantity,
         o.owner_user_id   AS owner_user_id,
         o.created_by      AS created_by,
         o.created_at      AS created_at,
         EXISTS (SELECT 1 FROM inventory_schema.materials m2 WHERE upper(m2.code) = upper(l.material_code)) AS code_in_inventory
    FROM crm_schema.sales_order_lines l
    JOIN crm_schema.sales_orders o ON o.id = l.order_id
    JOIN crm_schema.customers c ON c.id = o.customer_id
   WHERE NOT EXISTS (SELECT 1 FROM inventory_schema.materials m WHERE m.id = l.material_id)
   ORDER BY o.code, l.line_no`;

/** Dòng hợp đồng mất vật tư. */
export const CONTRACT_LINES_QUERY = `
  SELECT k.code            AS doc_code,
         k.status          AS status,
         k.type            AS source,
         c.code            AS customer_code,
         c.name            AS customer_name,
         l.line_no         AS line_no,
         l.material_id     AS material_id,
         l.material_code   AS material_code,
         l.material_name   AS material_name,
         l.material_kind   AS material_kind,
         l.unit            AS unit,
         l.quantity        AS quantity,
         l.unit_price      AS unit_price,
         l.line_amount     AS line_total,
         NULL              AS reservation_status,
         NULL              AS reserved_quantity,
         NULL              AS delivered_quantity,
         k.owner_user_id   AS owner_user_id,
         k.created_by      AS created_by,
         k.created_at      AS created_at,
         EXISTS (SELECT 1 FROM inventory_schema.materials m2 WHERE upper(m2.code) = upper(l.material_code)) AS code_in_inventory
    FROM crm_schema.contract_lines l
    JOIN crm_schema.contracts k ON k.id = l.contract_id
    JOIN crm_schema.customers c ON c.id = k.customer_id
   WHERE NOT EXISTS (SELECT 1 FROM inventory_schema.materials m WHERE m.id = l.material_id)
   ORDER BY k.code, l.line_no`;

export const QUERIES = { orders: ORDER_LINES_QUERY, contracts: CONTRACT_LINES_QUERY };

/** Việc nên làm theo loại chứng từ, trạng thái, nguồn (luật sửa dòng hiện hành của Bán hàng). */
export function suggestion(kind, row) {
  const status = row.status;
  if (kind === 'orders') {
    if (status === 'CANCELLED' || status === 'DONE') return 'Không cần xử lý (đơn đã đóng).';
    if (status === 'DRAFT') {
      return row.source === 'QUOTE'
        ? 'Đơn Nháp lập từ báo giá, dòng bị khoá: huỷ đơn, đổi vật tư ở báo giá rồi lập đơn mới.'
        : 'Đơn Nháp: dùng "Đổi vật tư" hoặc bỏ dòng trên màn chi tiết đơn.';
    }
    if (status === 'CREDIT_PENDING' || status === 'CONFIRMED') {
      return 'Đơn đã khoá dòng: huỷ đơn (nhả phần giữ) rồi lập đơn mới với vật tư thay thế.';
    }
    return 'Đơn đã có hàng xuất kho: quản lý kinh doanh huỷ (nhập trả) rồi lập đơn mới, hoặc xử lý tay cùng Kho.';
  }
  if (status === 'DRAFT') {
    return row.source === 'QUOTE'
      ? 'Hợp đồng Nháp (lập từ báo giá, dòng bị khoá): đổi vật tư ở báo giá rồi lập lại hợp đồng.'
      : 'Hợp đồng Nháp: dùng "Đổi vật tư" hoặc bỏ dòng trên màn chi tiết hợp đồng.';
  }
  if (status === 'ACTIVE') return 'Hợp đồng hiệu lực khoá dòng: nếu chưa có đơn giao hàng thì huỷ và lập hợp đồng mới; đơn mới chọn vật tư thay thế.';
  return 'Không cần xử lý (hợp đồng đã đóng).';
}

function loadEnv() {
  const file = resolve(root, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

export function resolveUrl({ url, tenant }, env = process.env) {
  const direct = url ?? env.ORPHAN_REPORT_DATABASE_URL;
  if (direct) return direct;
  if (!tenant) throw new Error('Thiếu --tenant=<slug> (hoặc --url=..., hoặc biến ORPHAN_REPORT_DATABASE_URL).');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tenant)) throw new Error(`Tenant slug không hợp lệ: ${tenant}`);
  const template = env.TENANT_DATABASE_URL_TEMPLATE;
  if (!template) throw new Error('Thiếu TENANT_DATABASE_URL_TEMPLATE (trong .env).');
  return template.replace('{databaseName}', tenant.replace(/-/g, '_'));
}

const number = (value) => (value === null || value === undefined ? null : Number(value));

export function normalize(kind, rows) {
  return rows.map((row) => ({
    kind: kind === 'orders' ? 'Đơn bán' : 'Hợp đồng',
    docCode: row.doc_code,
    status: row.status,
    source: row.source,
    customer: `${row.customer_code} ${row.customer_name}`,
    lineNo: Number(row.line_no),
    materialCode: row.material_code,
    materialName: row.material_name,
    materialId: row.material_id,
    materialKind: row.material_kind,
    unit: row.unit,
    quantity: number(row.quantity),
    unitPrice: number(row.unit_price),
    lineTotal: number(row.line_total),
    reservationStatus: row.reservation_status ?? null,
    reservedQuantity: number(row.reserved_quantity),
    deliveredQuantity: number(row.delivered_quantity),
    ownerUserId: row.owner_user_id,
    createdBy: row.created_by,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    codeStillInInventory: row.code_in_inventory === true,
    suggestion: suggestion(kind, row),
  }));
}

const COLUMNS = [
  ['kind', 'Loại'],
  ['docCode', 'Mã'],
  ['status', 'Trạng thái'],
  ['source', 'Nguồn'],
  ['customer', 'Khách hàng'],
  ['lineNo', 'Dòng'],
  ['materialCode', 'Mã vật tư'],
  ['materialName', 'Tên vật tư'],
  ['materialId', 'Id vật tư (đã mất)'],
  ['unit', 'ĐVT'],
  ['quantity', 'Số lượng'],
  ['unitPrice', 'Đơn giá'],
  ['lineTotal', 'Thành tiền'],
  ['reservationStatus', 'Giữ hàng'],
  ['deliveredQuantity', 'Đã giao'],
  ['ownerUserId', 'Người phụ trách (id)'],
  ['createdBy', 'Người tạo (id)'],
  ['createdAt', 'Ngày tạo'],
  ['codeStillInInventory', 'Mã còn ở Kho'],
  ['suggestion', 'Hướng xử lý'],
];

const csvCell = (value) => {
  const text = value === null || value === undefined ? '' : typeof value === 'boolean' ? (value ? 'có' : 'không') : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function toCsv(rows) {
  const head = COLUMNS.map(([, title]) => csvCell(title)).join(',');
  return `﻿${[head, ...rows.map((row) => COLUMNS.map(([key]) => csvCell(row[key])).join(','))].join('\n')}\n`;
}

/** Bản chữ: một khối cho mỗi đơn, hợp đồng, liệt kê các dòng mất vật tư bên dưới. */
export function toText(rows) {
  if (!rows.length) return 'Không có dòng đơn bán, hợp đồng nào dùng vật tư đã bị xoá khỏi Kho.\n';
  const documents = new Map();
  for (const row of rows) {
    const key = `${row.kind}|${row.docCode}`;
    documents.set(key, [...(documents.get(key) ?? []), row]);
  }
  const lines = [`${documents.size} chứng từ, ${rows.length} dòng dùng vật tư không còn trong Kho:`, ''];
  for (const group of documents.values()) {
    const [first] = group;
    lines.push(`${first.kind} ${first.docCode} · ${first.status} · ${first.source} · ${first.customer}`);
    lines.push(`  Người phụ trách ${first.ownerUserId} · người tạo ${first.createdBy ?? '(không rõ)'} · tạo ${first.createdAt ?? ''}`);
    for (const row of group) {
      const money = row.unitPrice === null ? '' : ` · giá ${row.unitPrice}`;
      const held = row.reservationStatus ? ` · giữ hàng ${row.reservationStatus}` : '';
      const recreated = row.codeStillInInventory ? ' · MÃ CÒN Ở KHO (id khác, đã tạo lại)' : '';
      lines.push(`  - Dòng ${row.lineNo}: ${row.materialCode} "${row.materialName}" · SL ${row.quantity ?? '(không có)'} ${row.unit}${money}${held}${recreated}`);
    }
    lines.push(`  => ${first.suggestion}`, '');
  }
  return `${lines.join('\n')}\n`;
}

async function main() {
  loadEnv();
  const { values } = parseArgs({
    options: {
      tenant: { type: 'string' },
      url: { type: 'string' },
      only: { type: 'string' },
      json: { type: 'boolean', default: false },
      csv: { type: 'boolean', default: false },
    },
  });
  if (values.only && !['orders', 'contracts'].includes(values.only)) throw new Error('--only chỉ nhận orders hoặc contracts.');
  const { Client } = createRequire(join(root, 'packages/adapters/database/package.json'))('pg');
  const client = new Client({ connectionString: resolveUrl(values), options: '-c default_transaction_read_only=on' });
  await client.connect();
  const result = [];
  try {
    await client.query('BEGIN READ ONLY');
    for (const kind of ['orders', 'contracts']) {
      if (values.only && values.only !== kind) continue;
      const { rows } = await client.query(QUERIES[kind]);
      result.push(...normalize(kind, rows));
    }
    await client.query('ROLLBACK');
  } finally {
    await client.end();
  }
  process.stdout.write(values.json ? `${JSON.stringify(result, null, 2)}\n` : values.csv ? toCsv(result) : toText(result));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
