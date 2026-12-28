import { expectedSheetAmount, partsTotal, quoteSheetLine, type QuoteDetail, type QuoteExcelTemplate, type QuoteExcelField, type QuoteSheetRow } from '@enterprise-platform/contracts-crm';
import { columnName } from './quote-excel-layout';
import type { QuoteExcelStandard } from './quote-excel-library';

export function mappedWorkbook(detail: QuoteDetail, template: QuoteExcelTemplate) {
  const rows = detail.version.lines.map((line) => quoteSheetLine(detail.version, line));
  return buildWorkbook(template, rows, detail);
}

export function sampleWorkbook(standard: QuoteExcelStandard) {
  return buildWorkbook(standard.template, [standard.example]);
}

async function buildWorkbook(template: QuoteExcelTemplate, rows: QuoteSheetRow[], detail?: QuoteDetail) {
  const { Workbook } = await import('exceljs');
  const workbook = new Workbook();
  const version = detail?.version;
  const sheet = workbook.addWorksheet(version ? 'Lần ' + version.versionNo : 'Báo giá mẫu', {
    views: [{ state: 'frozen', ySplit: template.firstRow - 1 }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  const { columns, widths } = template;
  const keyColumn = widths.length + 1;
  widths.forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
  if (version) sheet.getColumn(keyColumn).hidden = true;
  const caption = (index: number, value: string) => {
    sheet.mergeCells(index, 1, index, widths.length);
    const cell = sheet.getCell(index, 1);
    cell.value = detail && version ? value.replace(/\{(khach_hang|bao_gia|ma|lan|ngay)\}/g, (_, key: string) => ({
      khach_hang: detail.customerName, bao_gia: version.form.quoteName ?? detail.code,
      ma: detail.code, lan: String(version.versionNo), ngay: version.form.quoteDate ?? '',
    })[key] ?? '') : value;
    cell.font = { bold: index === 1, size: index === 1 ? 15 : 11 };
    cell.alignment = { vertical: 'middle', wrapText: true };
    sheet.getRow(index).height = 24;
  };
  const heading = detail ? template.heading : template.name.toLocaleUpperCase('vi-VN') +
    '\nThay dòng minh họa bằng dữ liệu của công ty trước khi nhập vào CRM.';
  if (heading) heading.split('\n').forEach((value, i) => caption(i + 1, value));
  template.headers.forEach((values, i) => {
    const row = sheet.getRow(template.headerRow + i);
    row.values = values;
    row.height = 30;
    for (let j = 1; j <= widths.length; j++) {
      const cell = row.getCell(j);
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF225382' } };
    }
  });
  for (const [a, b, c, d] of template.merges)
    sheet.mergeCells(template.headerRow + a, b + 1, template.headerRow + c, d + 1);
  if (version) sheet.getCell(template.headerRow, keyColumn).value = 'CRM-LINE-ID';
  const numberFormat = '#,##0.##';
  rows.forEach((item, i) => {
    const index = template.firstRow + i;
    const row = sheet.getRow(index);
    const lineAmount = item.amount ?? expectedSheetAmount(item);
    const values: Record<QuoteExcelField, string | number | null> = {
      position: i + 1, name: item.name, code: item.code ?? '', origin: item.origin, unit: item.unit,
      quantity: item.quantity, material: columns.labor === undefined ? partsTotal(item) : item.material,
      labor: item.labor, amount: lineAmount,
    };
    for (const [key, col] of Object.entries(columns)) {
      const cell = row.getCell(col + 1);
      cell.value = values[key as QuoteExcelField];
      if (key === 'name') cell.alignment = { wrapText: true, vertical: 'middle' };
      if (key === 'material' || key === 'labor') cell.numFmt = numberFormat;
      if (key === 'amount') {
        cell.numFmt = '#,##0';
        if (Math.round(item.quantity * partsTotal(item)) === lineAmount) {
          const ref = (c: number) => columnName(c) + index;
          const prices = [columns.material, columns.labor].filter((v): v is number => v !== undefined).map(ref);
          cell.value = { formula: 'ROUND(' + ref(columns.quantity as number) + '*(' + prices.join('+') + '),0)', result: lineAmount };
        }
      }
      cell.border = { bottom: { style: 'thin', color: { argb: 'FFDDE6EF' } } };
    }
    if (version) row.getCell(keyColumn).value = version.lines[i].id;
  });
  // Tệp minh họa không có mã báo giá, khóa dòng hoặc dữ liệu khách hàng.
  if (!detail || !version) return workbook.xlsx.writeBuffer();
  let cursor = template.firstRow + version.lines.length;
  const { totalAmount, vatAmount } = version.totals;
  for (const [label, amount] of [['TỔNG CỘNG TRƯỚC THUẾ', totalAmount - vatAmount], ['THUẾ VAT', vatAmount], ['TỔNG CỘNG SAU THUẾ', totalAmount]] as const) {
    const row = sheet.getRow(cursor++);
    const to = columns.amount ?? widths.length - 1;
    const labelColumn = columns.name === to ? (to ? 0 : 1) : (columns.name ?? 0);
    row.getCell(labelColumn + 1).value = label;
    row.getCell(to + 1).value = amount;
    row.getCell(to + 1).numFmt = '#,##0';
    row.getCell(keyColumn).value = 'CRM-END';
    row.font = { bold: true };
  }
  if (template.footer) template.footer.split('\n').forEach((value) => caption(cursor++, value));
  const marker = sheet.getRow(cursor);
  marker.values = ['CRM-QUOTE', detail.code, version.versionNo, template.id];
  marker.hidden = true;
  return workbook.xlsx.writeBuffer();
}

export async function exportMappedSheet(detail: QuoteDetail, template: QuoteExcelTemplate) {
  download(await mappedWorkbook(detail, template), detail.code + '-lan-' + detail.version.versionNo + '.xlsx');
}

export async function exportStandardExample(standard: QuoteExcelStandard) {
  download(await sampleWorkbook(standard), standard.template.name + ' - mẫu.xlsx');
}

function download(bytes: Awaited<ReturnType<typeof buildWorkbook>>, fileName: string) {
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}
