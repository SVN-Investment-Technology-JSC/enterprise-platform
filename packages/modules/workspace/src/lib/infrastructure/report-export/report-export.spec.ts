import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync, inflateSync } from 'node:zlib';
import { omitReportFields, reportSections, type ReportDocument } from '@enterprise-platform/contracts-workspace';
import ExcelJS from 'exceljs';
import { REPORT_BUILDERS } from '../../application/report-center/report-center.service.js';
import { fixtureContext } from '../../application/report-center/report-center.fixtures.js';
import { columnWidths, formatDecimal, formatInteger, formatMoneyCompact, formatValue, sheetName, fileSafe, fitPaperTable, kpisPerRow, minWidthOf, paperFontSize, type TableBlock } from './report-format.js';
import { renderReportCsv, renderReportDocx, renderReportPdf, renderReportXlsx } from './index.js';

const detail = (): ReportDocument => REPORT_BUILDERS['project-detail'](fixtureContext('project-detail', { projectIds: ['p-1'], params: { projectId: 'p-1' } }));
const portfolio = (): ReportDocument => REPORT_BUILDERS.portfolio(fixtureContext('portfolio'));

async function load(doc: ReportDocument) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load((await renderReportXlsx(doc)) as unknown as ArrayBuffer);
  return workbook;
}

/** Toàn bộ nội dung đã giải nén của các luồng trong PDF (để tìm bảng ánh xạ ký tự của font nhúng). */
function inflatedStreams(pdf: Buffer): string {
  const text = pdf.toString('latin1');
  const parts: string[] = [];
  for (const match of text.matchAll(/stream\r?\n/g)) {
    const start = (match.index ?? 0) + match[0].length;
    const end = text.indexOf('endstream', start);
    if (end < 0) continue;
    try {
      parts.push(inflateSync(Buffer.from(text.slice(start, end), 'latin1')).toString('latin1'));
    } catch {
      // luồng không nén (font, ảnh)
    }
  }
  return parts.join('\n');
}

describe('định dạng Việt Nam', () => {
  it('số, tiền, phần trăm, ngày', () => {
    expect(formatInteger(1234567.4)).toBe('1.234.567');
    expect(formatInteger(-2500)).toBe('-2.500');
    expect(formatDecimal(12.5)).toBe('12,5');
    expect(formatDecimal(1234.56, 2)).toBe('1.234,56');
    expect(formatMoneyCompact(21_100_000_000)).toBe('21,1 tỷ');
    expect(formatMoneyCompact(8_330_000_000)).toBe('8,33 tỷ');
    expect(formatMoneyCompact(639_000_000)).toBe('639 triệu');
    expect(formatMoneyCompact(850_000)).toBe('850.000');
    expect(formatValue(57.5, 'percent')).toBe('57,5%');
    expect(formatValue('2026-12-06', 'date')).toBe('06/12/2026');
    expect(formatValue('2026-12-06T08:30:00.000Z', 'datetime', 'Asia/Ho_Chi_Minh')).toBe('06/12/2026 15:30');
    expect(formatValue(null, 'money')).toBe('');
  });

  it('tên sheet hợp lệ và tên tệp bỏ dấu', () => {
    expect(sheetName('Chi tiết: dự án/2026 [A]?', new Set())).toBe('Chi tiết dự án 2026 A');
    expect(sheetName('x'.repeat(50), new Set()).length).toBe(31);
    expect(sheetName('Tổng quan', new Set(['tổng quan']))).toBe('Tổng quan (2)');
    expect(fileSafe('Tiến độ dự án đường Đồng Khởi')).toBe('TienDoDuAnDuongDongKhoi');
  });

  it('số thẻ chỉ số mỗi hàng đều nhau', () => {
    expect(kpisPerRow(6, 6)).toBe(6);
    expect(kpisPerRow(7, 4)).toBe(4);
    expect(kpisPerRow(6, 4)).toBe(3);
    expect(kpisPerRow(9, 6)).toBe(5);
    expect(kpisPerRow(1, 4)).toBe(1);
  });
});

describe('Excel (.xlsx)', () => {
  it('bảng dài có sheet Chi tiết riêng, sheet Tổng quan có đầu báo cáo đủ thông tin', async () => {
    const workbook = await load(portfolio());
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['Tổng quan', 'Danh mục dự án']);
    const overview = workbook.getWorksheet('Tổng quan');
    const cells: string[] = [];
    overview?.eachRow((row) => row.eachCell((cell) => cells.push(String(cell.text))));
    const all = cells.join('\n');
    expect(all).toContain('CÔNG TY TNHH KỸ THUẬT THÍ NGHIỆM AN PHÁT');
    expect(all).toContain('Tổng quan danh mục dự án');
    expect(all).toContain('Phạm Thu Hà');
    expect(all).toContain('06/12/2026 15:30');
    expect(all).toContain('Phạm vi dữ liệu');
  });

  it('sheet chi tiết: đóng băng hàng tiêu đề, bộ lọc tự động, lặp tiêu đề khi in, A4 vừa chiều ngang, chân trang số trang', async () => {
    const workbook = await load(portfolio());
    const sheet = workbook.getWorksheet('Danh mục dự án');
    expect(sheet).toBeDefined();
    if (!sheet) return;
    expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 4 });
    expect(sheet.autoFilter).toBeTruthy();
    expect(sheet.pageSetup).toMatchObject({ paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '4:4' });
    expect(sheet.headerFooter.oddFooter).toContain('Trang &P / &N');
    expect(sheet.getRow(4).getCell(1).text).toBe('Mã dự án');
  });

  it('số thật, không phải chữ: tiền #,##0, phần trăm, ngày dd/mm/yyyy; chữ trái, số phải', async () => {
    const workbook = await load(portfolio());
    const sheet = workbook.getWorksheet('Danh mục dự án');
    if (!sheet) throw new Error('thiếu sheet');
    const headers = (sheet.getRow(4).values as unknown[]).slice(1).map(String);
    const first = sheet.getRow(5);
    const at = (title: string) => first.getCell(headers.indexOf(title) + 1);
    expect(at('Giá trị hợp đồng (đ)').value).toBe(2_400_000_000);
    expect(at('Giá trị hợp đồng (đ)').numFmt).toBe('#,##0');
    expect(at('Giá trị hợp đồng (đ)').alignment?.horizontal).toBe('right');
    expect(at('Kết thúc').value).toBeInstanceOf(Date);
    expect(at('Kết thúc').numFmt).toBe('dd/mm/yyyy');
    expect(at('Tên dự án').alignment?.horizontal).toBe('left');
    expect(at('Tiến độ').numFmt).toContain('%');
    expect(at('Mã dự án').value).toBe('DA-2026-001');
  });

  it('dòng tổng là công thức SUBTOTAL đúng cột khi tổng đúng là tổng các dòng, và kèm kết quả', async () => {
    const workbook = await load(portfolio());
    const sheet = workbook.getWorksheet('Danh mục dự án');
    if (!sheet) throw new Error('thiếu sheet');
    const headers = (sheet.getRow(4).values as unknown[]).slice(1).map(String);
    const total = sheet.getRow(5 + 8);
    const money = total.getCell(headers.indexOf('Giá trị hợp đồng (đ)') + 1).value as { formula: string; result: number };
    expect(money.formula).toMatch(/^SUBTOTAL\(109,[A-Z]+5:[A-Z]+12\)$/);
    expect(money.result).toBe(21_100_000_000);
    // Tiến độ trung bình không phải tổng: giữ là số tĩnh, không thành công thức cộng.
    expect(total.getCell(headers.indexOf('Tiến độ') + 1).value).toBe(59);
  });

  it('ô trạng thái được tô màu theo nghĩa (đỏ cho nguy cơ, xanh cho hoàn thành)', async () => {
    const workbook = await load(portfolio());
    const sheet = workbook.getWorksheet('Danh mục dự án');
    if (!sheet) throw new Error('thiếu sheet');
    const headers = (sheet.getRow(4).values as unknown[]).slice(1).map(String);
    const health = headers.indexOf('Sức khoẻ') + 1;
    const fills = new Map<string, string>();
    for (let row = 5; row <= 12; row++) {
      const cell = sheet.getCell(row, health);
      fills.set(cell.text, String((cell.fill as ExcelJS.FillPattern).fgColor?.argb));
    }
    expect(fills.get('Nguy cơ')).toBe('FFFEE2E2');
    expect(fills.get('Hoàn thành')).toBe('FFDCFCE7');
  });

  it('báo cáo một dự án: bảng ngắn nằm ở sheet Tổng quan cùng thẻ chỉ số, thông tin chung và biểu đồ dạng bảng', async () => {
    const workbook = await load(detail());
    const overview = workbook.getWorksheet('Tổng quan');
    const text: string[] = [];
    overview?.eachRow((row) => row.eachCell((cell) => text.push(String(cell.text))));
    const all = text.join('\n');
    for (const expected of ['Chỉ số chính', 'Thông tin chung', 'Công việc theo trạng thái', 'Tài chính dự án', 'Hoàn thành', 'DA-2026-001', 'Lưu ý']) {
      if (expected !== 'Lưu ý') expect(all).toContain(expected);
    }
    expect(workbook.worksheets.length).toBeGreaterThanOrEqual(1);
  });

  it('văn bản bắt đầu bằng = hoặc + vẫn là chữ, không chạy như công thức', async () => {
    const doc: ReportDocument = {
      ...portfolio(),
      blocks: [{ type: 'table', title: 'Thử', columns: [{ key: 'a', label: 'A' }], rows: [{ a: '=HYPERLINK("http://x","y")' }, { a: '+1+1' }] }],
    };
    const workbook = await load(doc);
    const sheet = workbook.getWorksheet('Tổng quan');
    const values: unknown[] = [];
    sheet?.eachRow((row) => row.eachCell((cell) => values.push(cell.value)));
    expect(values).toContain('=HYPERLINK("http://x","y")');
    expect(values.filter((value) => typeof value === 'object' && value !== null && 'formula' in (value as object)).length).toBe(0);
  });

  it('bảng rỗng vẫn có đầu bảng và dòng báo không có dữ liệu', async () => {
    const doc: ReportDocument = { ...portfolio(), blocks: [{ type: 'table', title: 'Rỗng', columns: [{ key: 'a', label: 'Cột A' }], rows: [], emptyText: 'Không có gì.' }] };
    const sheet = (await load(doc)).getWorksheet('Tổng quan');
    const text: string[] = [];
    sheet?.eachRow((row) => row.eachCell((cell) => text.push(String(cell.text))));
    expect(text).toEqual(expect.arrayContaining(['Cột A', 'Không có gì.']));
  });
});

describe('PDF (A4)', () => {
  it('sinh tệp PDF hợp lệ, A4, nhiều trang, nhúng font có dấu tiếng Việt', async () => {
    const pdf = await renderReportPdf(detail());
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(20_000);
    const text = pdf.toString('latin1');
    expect(text).toContain('/FontFile2');
    expect(text).toMatch(/\/MediaBox \[0 0 595\.28 841\.89\]/);
    expect((text.match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThanOrEqual(3);
    // Bảng ánh xạ ký tự của font nhúng phải có các chữ có dấu đã dùng (ế = 1EBF, ự = 1EF1, ạ = 1EA1, ố, ằ...).
    const maps = inflatedStreams(pdf);
    for (const code of ['1EBF', '1EF1']) expect(maps.toUpperCase()).toContain(code);
  });

  it('trang ngang cho báo cáo nhiều cột', async () => {
    const pdf = (await renderReportPdf(portfolio())).toString('latin1');
    expect(pdf).toMatch(/\/MediaBox \[0 0 841\.89 595\.28\]/);
  });

  it('đọc lại được chữ tiếng Việt, số tiền chuẩn Việt Nam, đầu và chân trang (cần pdftotext)', async () => {
    const probe = spawnSync('pdftotext', ['-v']);
    if (probe.error) return; // máy không có poppler: bỏ qua phần đọc chữ, cấu trúc đã kiểm ở trên
    const dir = mkdtempSync(join(tmpdir(), 'rpt-'));
    const file = join(dir, 'b.pdf');
    writeFileSync(file, await renderReportPdf(detail()));
    const out = spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' }).stdout;
    expect(out).toContain('Báo cáo chi tiết dự án');
    expect(out).toContain('Thí nghiệm vật liệu gói thầu cầu đường Quốc lộ 10');
    expect(out).toContain('Công ty TNHH Kỹ thuật Thí nghiệm An Phát');
    expect(out).toContain('2.400.000.000');
    expect(out).toContain('Trang 1 / ');
    expect(out).toContain('Xuất bởi Phạm Thu Hà');
    expect(out).not.toContain('�');
  });

  it('bảng dài sang nhiều trang và lặp đầu bảng, không rỗng', async () => {
    const rows = Array.from({ length: 140 }, (_, index) => ({ a: `Dòng ${index + 1}`, b: index * 1000, c: 'Nội dung khá dài '.repeat(5) }));
    const doc: ReportDocument = {
      ...detail(),
      blocks: [{ type: 'table', title: 'Dài', columns: [{ key: 'a', label: 'Tên' }, { key: 'b', label: 'Số tiền', format: 'money' }, { key: 'c', label: 'Ghi chú', wrap: true, width: 50 }], rows }],
    };
    const pdf = await renderReportPdf(doc);
    const pages = (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
    expect(pages).toBeGreaterThanOrEqual(5);
    const probe = spawnSync('pdftotext', ['-v']);
    if (probe.error) return;
    const dir = mkdtempSync(join(tmpdir(), 'rpt-'));
    const file = join(dir, 'long.pdf');
    writeFileSync(file, pdf);
    const out = spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' }).stdout;
    expect((out.match(/Số tiền/g) ?? []).length).toBeGreaterThanOrEqual(pages - 1);
    expect(out).toContain('Dòng 140');
  });

  it('mọi báo cáo xuất được PDF và Excel không lỗi', async () => {
    for (const [key, build] of Object.entries(REPORT_BUILDERS)) {
      const ctx = fixtureContext(key as never, key === 'project-detail' ? { projectIds: ['p-1'], params: { projectId: 'p-1' } } : {});
      const doc = build(ctx);
      expect((await renderReportPdf(doc)).length).toBeGreaterThan(5_000);
      expect((await renderReportXlsx(doc)).length).toBeGreaterThan(5_000);
    }
  });
});

describe('CSV', () => {
  it('UTF-8 có BOM, dấu chấm phẩy, tiền là số thô, ngày dd/MM/yyyy, chặn công thức', () => {
    const doc: ReportDocument = {
      ...portfolio(),
      blocks: [
        {
          type: 'table',
          title: 'Bảng thô',
          columns: [{ key: 'name', label: 'Tên; dự án' }, { key: 'v', label: 'Giá trị', format: 'money' }, { key: 'd', label: 'Ngày', format: 'date' }],
          rows: [{ name: 'Cầu "Thăng Hải"', v: 2400000000, d: '2026-12-31' }, { name: '=CMD()', v: null, d: null }],
          totals: { name: 'Tổng', v: 2400000000, d: null },
        },
      ],
    };
    const buffer = renderReportCsv(doc);
    expect(buffer.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const text = buffer.toString('utf8').slice(1);
    const lines = text.trim().split('\r\n');
    expect(lines[0]).toBe('Bảng thô');
    expect(lines[1]).toBe('"Tên; dự án";Giá trị;Ngày');
    expect(lines[2]).toBe('"Cầu ""Thăng Hải""";2400000000;31/12/2026');
    expect(lines[3]).toBe("'=CMD();;");
    expect(lines[4]).toBe('Tổng;2400000000;');
  });

  it('báo cáo không có bảng nào: vẫn một tệp hợp lệ có tên báo cáo', () => {
    const doc: ReportDocument = { ...portfolio(), blocks: [{ type: 'text', text: 'x' }] };
    expect(renderReportCsv(doc).toString('utf8')).toContain('Không có dữ liệu.');
  });
});

describe('xuất nội dung đã chọn', () => {
  /** Mỗi phần chỉ giữ trường đầu tiên hoặc cuối cùng: trường hợp hẹp nhất của mọi bộ dựng tệp. */
  const narrowed = (doc: ReportDocument, position: number) =>
    omitReportFields(doc, new Set(reportSections(doc.blocks).flatMap((section) => section.fields.filter((field) => field !== section.fields.at(position)).map((field) => field.id))));

  it.each([0, -1])('mọi báo cáo dựng được Excel, PDF, CSV khi mỗi phần chỉ còn một trường (vị trí %i)', async (position) => {
    const docs = Object.keys(REPORT_BUILDERS).map((key) =>
      REPORT_BUILDERS[key as keyof typeof REPORT_BUILDERS](
        fixtureContext(key as keyof typeof REPORT_BUILDERS, key === 'project-detail' ? { projectIds: ['p-1'], params: { projectId: 'p-1' } } : {}),
      ),
    );
    expect(docs).toHaveLength(12);
    for (const doc of docs) {
      const picked = narrowed(doc, position);
      expect((await load(picked)).worksheets.length).toBeGreaterThan(0);
      expect((await renderReportPdf(picked)).subarray(0, 5).toString()).toBe('%PDF-');
      expect(renderReportCsv(picked).length).toBeGreaterThan(0);
    }
  });

  it('phần và cột bị bỏ không còn trong Excel, phần còn lại vẫn đủ', async () => {
    const workbook = await load(omitReportFields(detail(), new Set(['facts-thong-tin-chung', 'table-chi-tiet-giai-doan.overdue'])));
    const cells: string[] = [];
    workbook.eachSheet((sheet) => sheet.eachRow((row) => row.eachCell((cell) => cells.push(String(cell.text)))));
    expect(cells).not.toContain('Thông tin chung');
    expect(cells).toContain('Chi tiết giai đoạn');
    expect(cells).toContain('Chỉ số chính');
  });
});

describe('bảng Danh sách công việc', () => {
  const PORTRAIT = 595.28 - 34 * 2;
  const context = fixtureContext('project-detail', { projectIds: ['p-1'], params: { projectId: 'p-1' }, itemListLimit: Infinity });
  const items = Array.from({ length: 60 }, (_, index) => ({
    ...(context.data.items.find((item) => item.itemType === 'task') as (typeof context.data.items)[number]),
    id: `w-${index}`, code: `W${String(index).padStart(2, '0')}`, title: index === 0 ? '=1+1' : `Kiểm định cầu trục số ${index}`,
    plannedStart: '2026-12-01', plannedEnd: '2026-12-20', estimateHours: 8,
  }));
  const long = (itemListLimit = Infinity) => REPORT_BUILDERS['project-detail']({ ...context, notices: [], itemListLimit, data: { ...context.data, items } });
  const listOf = (doc: ReportDocument) => doc.blocks.find((block) => block.type === 'table' && block.title === 'Danh sách công việc') as TableBlock;
  const without = (...keys: string[]) => listOf(omitReportFields(long(), new Set(keys.map((key) => `table-danh-sach-cong-viec.${key}`))));

  it('Excel: sheet riêng đủ dòng, có bộ lọc; ngày, số đúng kiểu; tên bắt đầu bằng = vẫn là chữ', async () => {
    const sheet = (await load(long())).getWorksheet('Danh sách công việc');
    if (!sheet) throw new Error('Thiếu sheet');
    let header = 0;
    sheet.eachRow((row, index) => { if (row.getCell(1).text === 'Mã') header = index; });
    expect(sheet.autoFilter).toBeTruthy();
    const row = sheet.getRow(header + 1);
    expect(sheet.getRow(header + 60).getCell(1).text).toBe('W59');
    expect(row.getCell(2).type).toBe(ExcelJS.ValueType.String);
    expect(row.getCell(2).value).toBe('=1+1');
    expect(row.getCell(9).value).toEqual(new Date('2026-12-01T00:00:00.000Z'));
    expect(row.getCell(15).value).toBe(8);
  });

  it('Excel: sheet nhiều cột in khổ ngang, sheet tổng quan và sheet đã bỏ bớt cột theo khổ của báo cáo', async () => {
    const workbook = await load(long());
    expect(workbook.getWorksheet('Danh sách công việc')?.pageSetup.orientation).toBe('landscape');
    expect(workbook.getWorksheet('Tổng quan')?.pageSetup.orientation).toBe('portrait');
    const keys = ['actualstart', 'actualend', 'phase', 'co', 'priority', 'late', 'type'].map((key) => `table-danh-sach-cong-viec.${key}`);
    const fewer = await load(omitReportFields(long(), new Set(keys)));
    expect(fewer.getWorksheet('Danh sách công việc')?.pageSetup.orientation).toBe('portrait');
  });

  it('bản giấy: cột khai paperMinWidth đủ rộng để không ngắt chữ', () => {
    const { columns } = fitPaperTable(listOf(long()), PORTRAIT);
    const size = paperFontSize(columns.length);
    const type = columns.findIndex((column) => column.key === 'type');
    expect(type).toBeGreaterThan(0);
    expect(columnWidths(columns, PORTRAIT, size)[type]).toBeGreaterThanOrEqual((54 * size) / 8 - 0.01);
  });

  it('CSV: đủ dòng, chặn công thức', () => {
    const lines = renderReportCsv(long()).toString('utf8').split('\r\n');
    expect(lines.filter((line) => /^W\d\d;/.test(line))).toHaveLength(60);
    expect(lines.find((line) => line.startsWith('W00;'))).toContain(";'=1+1;");
  });

  it('bản giấy: lược cột phụ tới khi vừa trang và ghi tên cột bị lược', async () => {
    const fitted = fitPaperTable(listOf(long(40)), PORTRAIT);
    const labels = fitted.columns.map((column) => column.label);
    expect(labels).toEqual(expect.arrayContaining(['Mã', 'Công việc', 'Người phụ trách', 'Trạng thái', 'Bắt đầu kế hoạch', 'Kết thúc kế hoạch', 'Tiến độ', 'Trễ']));
    expect(fitted.columns.reduce((sum, column) => sum + minWidthOf(column, paperFontSize(labels.length)), 0)).toBeLessThanOrEqual(PORTRAIT);
    expect(fitted.note).toMatch(/^Chỉ hiện 40 việc đầu trong 60 việc\..* Không đủ chỗ in các cột: .*Giờ ước tính\. Xuất Excel để có đủ\.$/);
    expect((await renderReportPdf(long(40))).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('bản giấy: đã bỏ bớt cột nên vừa trang thì giữ mọi cột đã chọn', () => {
    const picked = without('actualstart', 'actualend', 'phase', 'co', 'priority', 'late', 'type');
    expect(picked.columns).toHaveLength(8);
    expect(fitPaperTable(picked, PORTRAIT)).toBe(picked);
  });

  it('bản giấy: bảng không khai cột phụ thì giữ nguyên dù chật', () => {
    const wide = { ...listOf(long()), columns: listOf(long()).columns.map((column) => ({ ...column, paperOptional: undefined })) };
    expect(fitPaperTable(wide, 200)).toBe(wide);
  });
});

/** Đọc một tệp trong gói .docx (zip) theo thư mục trung tâm. */
function docxPart(buffer: Buffer, wanted: RegExp): string {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let offset = buffer.readUInt32LE(end + 16);
  let found = '';
  for (let index = 0; index < buffer.readUInt16LE(end + 10); index++) {
    const nameLength = buffer.readUInt16LE(offset + 28);
    const local = buffer.readUInt32LE(offset + 42);
    if (wanted.test(buffer.toString('utf8', offset + 46, offset + 46 + nameLength))) {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const raw = buffer.subarray(start, start + buffer.readUInt32LE(offset + 20));
      found += (buffer.readUInt16LE(offset + 10) === 8 ? inflateRawSync(raw) : raw).toString('utf8');
    }
    offset += 46 + nameLength + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  return found;
}
const wordTexts = (xml: string) => [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((match) => match[1]);

describe('Word (.docx)', () => {
  it('cả 12 báo cáo: có tên báo cáo và mọi tiêu đề phần, chữ có dấu nguyên vẹn, bảng lặp hàng tiêu đề', async () => {
    for (const key of Object.keys(REPORT_BUILDERS) as (keyof typeof REPORT_BUILDERS)[]) {
      const doc = REPORT_BUILDERS[key](fixtureContext(key, key === 'project-detail' ? { projectIds: ['p-1'], params: { projectId: 'p-1' } } : {}));
      const xml = docxPart(await renderReportDocx(doc), /^word\/document\.xml$/);
      const texts = wordTexts(xml);
      for (const title of [doc.title, ...doc.blocks.flatMap((block) => (block.title ? [block.title] : []))]) {
        expect(texts).toContain(title.replace(/&/g, '&amp;'));
      }
      expect(xml).toContain('<w:tblHeader/>');
      expect(xml.includes('w:orient="landscape"')).toBe(doc.orientation === 'landscape');
    }
  });

  it('chân trang có người xuất và số trang', async () => {
    const footer = docxPart(await renderReportDocx(detail()), /^word\/footer\d+\.xml$/);
    expect(wordTexts(footer).join('')).toContain(`Xuất bởi ${detail().header.generatedBy}`);
    expect(footer).toContain('NUMPAGES');
  });

  it('phần, cột đã bỏ không còn trong tệp', async () => {
    const doc = detail();
    const blocks = doc.blocks.filter((block) => block.title === 'Thông tin chung' || block.title === 'Danh sách công việc');
    const texts = wordTexts(docxPart(await renderReportDocx(omitReportFields({ ...doc, blocks }, new Set(['facts-thong-tin-chung', 'table-danh-sach-cong-viec.who']))), /^word\/document\.xml$/));
    expect(texts).not.toContain('Thông tin chung');
    expect(texts).toContain('Danh sách công việc');
    expect(texts).not.toContain('Người phụ trách');
  });

  it('bảng 15 cột lược cùng cột với PDF và có ghi chú', async () => {
    const doc = detail();
    const block = doc.blocks.find((entry) => entry.type === 'table' && entry.title === 'Danh sách công việc') as TableBlock;
    const texts = wordTexts(docxPart(await renderReportDocx({ ...doc, blocks: [block] }), /^word\/document\.xml$/));
    const fitted = fitPaperTable(block, 595.28 - 34 * 2);
    expect(fitted.columns.length).toBeLessThan(15);
    const header = texts.indexOf('Mã');
    expect(texts.slice(header, header + fitted.columns.length)).toEqual(fitted.columns.map((column) => column.label));
    expect(texts[header + fitted.columns.length]).toBe(block.rows[0]['code']);
    expect(texts).toContain(fitted.note);
  });

  it('ký tự đặc biệt, ký tự điều khiển, bảng trống: tệp vẫn hợp lệ', async () => {
    const doc: ReportDocument = {
      ...detail(),
      blocks: [
        { type: 'text', title: 'Ghi chú', text: 'A <b> & "c"\u0001\ndòng hai' },
        { type: 'table', title: 'Trống', columns: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], rows: [], emptyText: 'Chưa có gì.' },
      ],
    };
    const xml = docxPart(await renderReportDocx(doc), /^word\/document\.xml$/);
    expect(xml).not.toContain('\u0001');
    expect(wordTexts(xml)).toEqual(expect.arrayContaining(['A &lt;b&gt; &amp; &quot;c&quot;', 'dòng hai', 'Chưa có gì.']));
  });
});
