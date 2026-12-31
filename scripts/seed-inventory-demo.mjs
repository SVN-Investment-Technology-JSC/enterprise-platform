// Nạp dữ liệu mẫu cho Kho để xem cách hiển thị bảng nhiều dòng: hai mặt hàng VT-T01 và VT-001, nhiều phiếu nhập,
// xuất, chuyển đã ghi sổ (có lịch sử xuất nhập), tồn ở nhiều kho và vị trí lưu trữ. Gọi API inventory-api đang chạy
// bằng đúng phiên đăng nhập của bạn nên đi qua quyền, đánh số và ghi sổ thật; KHÔNG ghi thẳng vào DB.
//
// Cách chạy:
//   1. Đăng nhập ERP bằng trình duyệt (tài khoản có quyền quản lý kho), mở DevTools > Network, chọn một request tới
//      /api/inventory/v1/..., chép NGUYÊN giá trị header "Cookie" của request đó (phải có ep_csrf).
//   2. Đặt biến môi trường (không ghi vào tệp, không commit):
//        INVENTORY_API_URL=http://localhost:3000/api/inventory/v1   (địa chỉ gateway + /api/inventory/v1)
//        INVENTORY_COOKIE='<giá trị header Cookie>'
//   3. Xem trước kế hoạch, không gọi mạng:   node scripts/seed-inventory-demo.mjs --dry-run
//      Chạy thật:                            node scripts/seed-inventory-demo.mjs
//   Chạy lại an toàn: mặt hàng đã có thì bỏ qua; mỗi phiếu có khoá chống lặp cố định nên không tạo lại, vị trí lưu
//   trữ ghi đè bằng đúng giá trị mẫu. Cần ít nhất một kho vật lý; có từ hai kho trở lên mới có phiếu chuyển kho.
//   Phiếu cần duyệt (theo Cài đặt > Duyệt chứng từ) sẽ được gửi duyệt và duyệt bằng chính tài khoản đang chạy nếu
//   tài khoản đó được phép; không được thì phiếu dừng ở trạng thái chờ và script báo rõ.

const args = new Set(process.argv.slice(2));
if (args.has('--help') || args.has('-h')) {
  console.log('Dùng: node scripts/seed-inventory-demo.mjs [--dry-run]\nXem hướng dẫn và biến môi trường ở đầu tệp.');
  process.exit(0);
}
const dryRun = args.has('--dry-run');

const MATERIALS = [
  { code: 'VT-T01', name: 'Máy biến áp 1 pha 50kVA (mẫu)', unit: 'Cái', salePrice: 48500000, minStock: 5, cost: 41000000 },
  { code: 'VT-001', name: 'Cáp điện 3 lõi 2.5mm2 (mẫu)', unit: 'Mét', salePrice: 32000, minStock: 500, cost: 24000 },
];

// Mỗi bước: [khoá, loại phiếu, mã vật tư, số lượng, chỉ số kho (0 = kho đầu, 1 = kho thứ hai), ngày cách đây, ghi chú].
// Số lượng nhập lớn hơn tổng xuất để tồn luôn dương ở cả hai kho.
const STEPS = [
  ['rc1', 'RECEIPT_OTHER', 'VT-T01', 12, 0, 40, 'Nhập đầu kỳ'],
  ['rc2', 'RECEIPT_OTHER', 'VT-T01', 6, 0, 31, 'Nhập bổ sung lô 2'],
  ['rc3', 'RECEIPT_OTHER', 'VT-T01', 8, 1, 24, 'Nhập kho phụ'],
  ['is1', 'ISSUE_OTHER', 'VT-T01', 3, 0, 20, 'Xuất cho công trình A'],
  ['is2', 'ISSUE_OTHER', 'VT-T01', 2, 0, 12, 'Xuất cho công trình B'],
  ['tr1', 'TRANSFER', 'VT-T01', 4, 0, 9, 'Chuyển sang kho phụ'],
  ['is3', 'ISSUE_OTHER', 'VT-T01', 1, 1, 3, 'Xuất bảo hành'],
  ['rc4', 'RECEIPT_OTHER', 'VT-001', 3000, 0, 38, 'Nhập đầu kỳ'],
  ['rc5', 'RECEIPT_OTHER', 'VT-001', 1500, 0, 29, 'Nhập bổ sung'],
  ['rc6', 'RECEIPT_OTHER', 'VT-001', 2000, 1, 22, 'Nhập kho phụ'],
  ['is4', 'ISSUE_OTHER', 'VT-001', 450, 0, 18, 'Xuất cho công trình A'],
  ['is5', 'ISSUE_OTHER', 'VT-001', 700, 0, 15, 'Xuất cho công trình C'],
  ['is6', 'ISSUE_OTHER', 'VT-001', 320, 1, 11, 'Xuất cho công trình B'],
  ['tr2', 'TRANSFER', 'VT-001', 800, 0, 7, 'Chuyển sang kho phụ'],
  ['is7', 'ISSUE_OTHER', 'VT-001', 150, 1, 2, 'Xuất lẻ'],
];

const LOCATIONS = [
  { material: 'VT-T01', warehouse: 0, locations: [{ locationText: 'Khu A / Kệ 2 / Ngăn 1', isPrimary: true }, { locationText: 'Khu A / Kệ 3 / Ngăn 4' }] },
  { material: 'VT-T01', warehouse: 1, locations: [{ locationText: 'Khu B / Kệ 1 / Ngăn 2', isPrimary: true }] },
  { material: 'VT-001', warehouse: 0, locations: [{ locationText: 'Khu C / Giá cuộn 5', isPrimary: true }] },
  { material: 'VT-001', warehouse: 1, locations: [{ locationText: 'Khu B / Giá cuộn 1', isPrimary: true }, { locationText: 'Khu B / Giá cuộn 2' }] },
];

function dateDaysAgo(days) {
  const d = new Date(Date.now() - days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

if (dryRun) {
  console.log('Chế độ xem trước, không gọi mạng. Kế hoạch:');
  for (const m of MATERIALS) console.log(`- Mặt hàng ${m.code} "${m.name}" (${m.unit}), tồn tối thiểu ${m.minStock}: tạo nếu chưa có.`);
  for (const [key, type, code, qty, wh, ago, note] of STEPS) {
    console.log(`- Phiếu ${key}: ${type} ${qty} ${code}, kho thứ ${wh + 1}, ngày ${dateDaysAgo(ago)} (${note}).`);
  }
  for (const l of LOCATIONS) console.log(`- Vị trí ${l.material} ở kho thứ ${l.warehouse + 1}: ${l.locations.map((x) => x.locationText).join('; ')}.`);
  process.exit(0);
}

const base = (process.env.INVENTORY_API_URL ?? '').replace(/\/+$/, '');
const cookie = process.env.INVENTORY_COOKIE ?? '';
if (!base || !cookie) {
  console.error('Thiếu INVENTORY_API_URL hoặc INVENTORY_COOKIE; xem hướng dẫn ở đầu tệp. Không có gì được thay đổi.');
  process.exit(1);
}
const csrf = /(?:^|;\s*)ep_csrf=([^;]+)/.exec(cookie)?.[1];
if (!csrf) {
  console.error('INVENTORY_COOKIE không có ep_csrf; hãy chép lại đủ header Cookie của một request. Không có gì được thay đổi.');
  process.exit(1);
}

async function call(method, path, body) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { cookie, 'content-type': 'application/json', ...(method === 'GET' ? {} : { 'x-csrf-token': decodeURIComponent(csrf) }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }
  if (!response.ok) {
    const message = typeof data === 'object' && data && 'message' in data ? data.message : text.slice(0, 200);
    throw new Error(`${method} ${path} -> ${response.status}: ${message}`);
  }
  return data;
}

const warehouses = (await call('GET', '/warehouses')).filter((w) => w.isActive !== false && (w.type ?? 'PHYSICAL') === 'PHYSICAL');
if (warehouses.length === 0) {
  console.error('Chưa có kho vật lý nào; hãy tạo kho trước. Không có gì được thay đổi.');
  process.exit(1);
}
console.log(`Dùng ${warehouses.length} kho: ${warehouses.slice(0, 2).map((w) => w.code).join(', ')}.`);

const existing = new Set((await call('GET', '/materials?all=true')).map((m) => m.code));
for (const m of MATERIALS) {
  if (existing.has(m.code)) {
    console.log(`Mặt hàng ${m.code}: đã có, bỏ qua.`);
    continue;
  }
  await call('POST', '/materials', {
    code: m.code, name: m.name, unit: m.unit, category: 'CONSUMABLE', kind: 'STOCK', trackingMode: 'NONE',
    salePrice: m.salePrice, currency: 'VND', vatRate: 10, minStock: m.minStock,
  });
  console.log(`Mặt hàng ${m.code}: đã tạo.`);
}

const costOf = Object.fromEntries(MATERIALS.map((m) => [m.code, m.cost]));
for (const [key, type, code, qty, whIndex, ago, note] of STEPS) {
  const warehouse = warehouses[whIndex];
  if (!warehouse) {
    console.log(`Phiếu ${key}: bỏ qua vì chỉ có ${warehouses.length} kho.`);
    continue;
  }
  const isTransfer = type === 'TRANSFER';
  const target = isTransfer ? warehouses[whIndex === 0 ? 1 : 0] : undefined;
  if (isTransfer && !target) {
    console.log(`Phiếu ${key}: bỏ qua vì cần hai kho để chuyển.`);
    continue;
  }
  const doc = await call('POST', '/stock-documents', {
    docType: type,
    warehouseCode: warehouse.code,
    ...(target ? { targetWarehouseCode: target.code } : {}),
    idempotencyKey: `seed-inventory-demo:${key}`,
    documentDate: dateDaysAgo(ago),
    note: `${note} (dữ liệu mẫu)`,
    lines: [{ materialCode: code, quantity: qty, ...(type === 'RECEIPT_OTHER' ? { unitCost: costOf[code] } : {}) }],
  });
  if (doc.status === 'POSTED') {
    console.log(`Phiếu ${key} (${doc.code}): đã ghi sổ từ trước.`);
    continue;
  }
  try {
    let current = doc;
    if (current.status === 'DRAFT') {
      await call('POST', `/stock-documents/${current.id}/post`).catch(async () => {
        current = await call('POST', `/stock-documents/${current.id}/submit`);
        if (current.status === 'PENDING_APPROVAL') await call('POST', `/stock-documents/${current.id}/approve`);
        await call('POST', `/stock-documents/${current.id}/post`);
      });
    } else if (current.status === 'APPROVED' || current.status === 'PENDING_APPROVAL') {
      if (current.status === 'PENDING_APPROVAL') await call('POST', `/stock-documents/${current.id}/approve`);
      await call('POST', `/stock-documents/${current.id}/post`);
    }
    console.log(`Phiếu ${key} (${doc.code}): đã ghi sổ.`);
  } catch (error) {
    console.error(`Phiếu ${key} (${doc.code}): dừng ở trạng thái ${doc.status}, chưa ghi sổ được: ${error.message}`);
  }
}

for (const l of LOCATIONS) {
  const warehouse = warehouses[l.warehouse];
  if (!warehouse) continue;
  await call('PUT', `/materials/${encodeURIComponent(l.material)}/storage-locations/${encodeURIComponent(warehouse.code)}`, { locations: l.locations });
  console.log(`Vị trí ${l.material} ở ${warehouse.code}: đã ghi.`);
}
console.log('Xong. Mở /modules/inventory#stock/warehouse để xem tồn, lịch sử và vị trí của VT-T01, VT-001.');
