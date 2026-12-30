import {
  excelFieldKeys, type QuoteExcelField, type QuoteExcelTemplate, type QuoteSheetRow,
} from '@enterprise-platform/contracts-crm';

type Column = [QuoteExcelField, string, number];

export interface QuoteExcelStandard {
  kind: 'basic' | 'construction' | 'equipment' | 'service';
  template: QuoteExcelTemplate;
  description: string;
  example: QuoteSheetRow;
}

const position: Column = ['position', 'STT', 7];
const unit: Column = ['unit', 'ĐVT', 11];
const quantity: Column = ['quantity', 'Số lượng', 12];
const price: Column = ['material', 'Đơn giá (đ)', 18];
const amount: Column = ['amount', 'Thành tiền (đ)', 21];

function standard(
  kind: QuoteExcelStandard['kind'],
  name: string,
  description: string,
  fields: Column[],
  example: QuoteSheetRow,
): QuoteExcelStandard {
  const columns: QuoteExcelTemplate['columns'] = {};
  fields.forEach(([key], i) => { columns[key] = i; });
  const headerRow = 5;
  const headers = [fields.map(([, label]) => label)];
  const merges: number[][] = [];
  const { material, labor } = columns;
  if (material !== undefined && labor !== undefined) {
    headers.push(headers[0].map((label, i) => i === material || i === labor ? label : ''));
    headers[0][material] = 'Đơn giá (đ)';
    headers[0][labor] = '';
    merges.push([0, material, 0, labor]);
    fields.forEach((_, i) => {
      if (i !== material && i !== labor) merges.push([0, i, 1, i]);
    });
  }
  return {
    kind, description, example,
    template: {
      id: 'crm-standard-' + kind + '-v1', name, active: true, isDefault: false,
      headerRow, firstRow: headerRow + headers.length, columns, headers, merges,
      widths: fields.map(([, , width]) => width),
      heading: [name.toLocaleUpperCase('vi-VN'), '{bao_gia}', 'Kính gửi {khach_hang}', 'Số {ma}     •     Lần {lan}     •     Ngày {ngay}'].join('\n'),
      footer: '',
    },
  };
}

// Mẫu hệ thống chỉ dùng để đọc. Mỗi công ty lưu bản sao riêng khi quản trị viên xác nhận.
export const quoteExcelLibrary: readonly QuoteExcelStandard[] = [
  standard('basic', 'Báo giá cơ bản', 'Bán hàng thông thường, mỗi mặt hàng có một đơn giá.',
    [position, ['code', 'Mã hàng', 16], ['name', 'Tên hàng hóa', 44], unit, quantity, price, amount],
    { code: 'HH-01', name: 'Giấy in A4', unit: 'Ram', quantity: 10, material: 75000, labor: null, origin: '' }),
  standard('construction', 'Báo giá vật tư và nhân công', 'Công trình, cơ điện và thi công cần tách hai thành phần giá.',
    [position, ['code', 'Mã vật tư', 16], ['name', 'Tên vật tư / Hạng mục', 38], ['origin', 'Xuất xứ', 18], unit, quantity,
      ['material', 'Vật tư', 16], ['labor', 'Nhân công', 16], amount],
    { code: 'VT-01', name: 'Cáp điện 2 × 2,5 mm²', unit: 'm', quantity: 50, material: 28000, labor: 7000, origin: 'Việt Nam' }),
  standard('equipment', 'Báo giá thiết bị', 'Nhận diện thiết bị theo mã, nhãn hiệu và xuất xứ.',
    [position, ['code', 'Mã thiết bị / Model', 21], ['name', 'Tên thiết bị', 38], ['origin', 'Nhãn hiệu / Xuất xứ', 24],
      unit, quantity, price, amount],
    { code: 'MB-150', name: 'Máy bơm nước 1,5 kW', unit: 'Bộ', quantity: 2, material: 4200000, labor: null, origin: 'Việt Nam' }),
  standard('service', 'Báo giá dịch vụ', 'Tính phí theo giờ, ngày công, lần thực hiện hoặc gói dịch vụ.',
    [position, ['code', 'Mã dịch vụ', 16], ['name', 'Nội dung dịch vụ', 44], ['unit', 'Đơn vị tính', 14],
      ['quantity', 'Khối lượng', 14], ['material', 'Đơn giá dịch vụ (đ)', 22], amount],
    { code: 'DV-01', name: 'Bảo trì hệ thống', unit: 'Giờ', quantity: 8, material: 350000, labor: null, origin: '' }),
];

export const basicExcelTemplate = quoteExcelLibrary[0].template;

export function exportTemplates(templates: QuoteExcelTemplate[]) {
  const active = templates.filter((item) => item.active);
  return active.length ? active.sort((a, b) => Number(b.isDefault) - Number(a.isDefault)) : [basicExcelTemplate];
}

export function sameExcelLayout(left: QuoteExcelTemplate, right: QuoteExcelTemplate): boolean {
  return left.headerRow === right.headerRow && left.firstRow === right.firstRow &&
    excelFieldKeys.every((field) => left.columns[field] === right.columns[field]) &&
    JSON.stringify(left.headers) === JSON.stringify(right.headers);
}

export function copyStandardTemplate(standard: QuoteExcelStandard, current: QuoteExcelTemplate[]): QuoteExcelTemplate {
  const source = standard.template;
  const names = new Set(current.map((item) => item.name.trim().normalize('NFC').toLowerCase()));
  let name = source.name;
  for (let n = 2; names.has(name.toLowerCase()); n++) name = source.name + ' (' + n + ')';
  return {
    ...source, id: crypto.randomUUID(), name, isDefault: current.length === 0,
    columns: { ...source.columns }, headers: source.headers.map((row) => row.slice()),
    merges: source.merges.map((range) => range.slice()), widths: source.widths.slice(),
  };
}
