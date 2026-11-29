import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QUERIES, normalize, resolveUrl, suggestion, toCsv, toText } from './orphan-material-lines.mjs';

const row = (extra = {}) => ({
  doc_code: 'DH2600002',
  status: 'CONFIRMED',
  source: 'DIRECT',
  customer_code: 'KH001',
  customer_name: 'Công ty A',
  line_no: 3,
  material_id: '99999999-9999-4999-8999-999999999999',
  material_code: '22222',
  material_name: 'Vật tư, cũ "A"',
  material_kind: 'STOCK',
  unit: 'Cái',
  quantity: '4.000',
  unit_price: '1500000.00',
  line_total: '6000000.00',
  reservation_status: 'HELD',
  reserved_quantity: '4.000',
  delivered_quantity: '0.000',
  owner_user_id: 'u-1',
  created_by: 'u-2',
  created_at: new Date('2026-11-01T01:00:00Z'),
  code_in_inventory: false,
  ...extra,
});

test('truy vấn chỉ SELECT: không có câu ghi hay đổi cấu trúc', () => {
  for (const [name, sql] of Object.entries(QUERIES)) {
    assert.match(sql.trim(), /^SELECT\b/i, name);
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT)\b/i, name);
  }
});

test('truy vấn đối chiếu theo id với inventory_schema.materials', () => {
  for (const sql of Object.values(QUERIES)) {
    assert.match(sql, /NOT EXISTS \(SELECT 1 FROM inventory_schema\.materials m WHERE m\.id = l\.material_id\)/);
  }
});

test('URL kết nối: --url, biến môi trường, hoặc mẫu của tenant; thiếu thì báo lỗi', () => {
  assert.equal(resolveUrl({ url: 'postgres://x/y' }, {}), 'postgres://x/y');
  assert.equal(resolveUrl({}, { ORPHAN_REPORT_DATABASE_URL: 'postgres://env/db' }), 'postgres://env/db');
  assert.equal(resolveUrl({ tenant: 'nguyen-anh' }, { TENANT_DATABASE_URL_TEMPLATE: 'postgres://u:p@h:1/{databaseName}' }), 'postgres://u:p@h:1/nguyen_anh');
  assert.throws(() => resolveUrl({}, {}), /Thiếu --tenant/);
  assert.throws(() => resolveUrl({ tenant: 'x' }, {}), /TENANT_DATABASE_URL_TEMPLATE/);
  assert.throws(() => resolveUrl({ tenant: 'Bad Slug' }, { TENANT_DATABASE_URL_TEMPLATE: 'postgres://h/{databaseName}' }), /không hợp lệ/);
});

test('hướng xử lý theo trạng thái và nguồn', () => {
  assert.match(suggestion('orders', { status: 'DRAFT', source: 'DIRECT' }), /Đổi vật tư/);
  assert.match(suggestion('orders', { status: 'DRAFT', source: 'QUOTE' }), /báo giá/);
  assert.match(suggestion('orders', { status: 'CONFIRMED', source: 'DIRECT' }), /huỷ đơn/);
  assert.match(suggestion('orders', { status: 'PARTIAL', source: 'DIRECT' }), /quản lý kinh doanh/);
  assert.match(suggestion('orders', { status: 'CANCELLED', source: 'DIRECT' }), /Không cần xử lý/);
  assert.match(suggestion('contracts', { status: 'ACTIVE', source: 'SALE' }), /huỷ và lập hợp đồng mới/);
  assert.match(suggestion('contracts', { status: 'DRAFT', source: 'SALE' }), /Đổi vật tư/);
});

test('bản chữ gom theo chứng từ, có mã, số lượng, giá, người tạo; không có dòng thì báo rỗng', () => {
  const rows = normalize('orders', [row(), row({ line_no: 4, material_code: 'BO DO', code_in_inventory: true })]);
  const text = toText(rows);
  assert.match(text, /1 chứng từ, 2 dòng/);
  assert.match(text, /Đơn bán DH2600002 · CONFIRMED · DIRECT · KH001 Công ty A/);
  assert.match(text, /người tạo u-2/);
  assert.match(text, /Dòng 3: 22222 .*SL 4 Cái · giá 1500000 · giữ hàng HELD/);
  assert.match(text, /Dòng 4: BO DO .*MÃ CÒN Ở KHO/);
  assert.match(toText([]), /Không có dòng/);
});

test('CSV có BOM, tiêu đề tiếng Việt, escape dấu phẩy và nháy kép', () => {
  const csv = toCsv(normalize('contracts', [row({ doc_code: 'HD2600002', status: 'ACTIVE', source: 'SALE', reservation_status: null })]));
  assert.ok(csv.startsWith('﻿Loại,Mã,Trạng thái'));
  assert.match(csv, /"Vật tư, cũ ""A"""/);
  assert.match(csv, /Hợp đồng,HD2600002,ACTIVE,SALE/);
});
