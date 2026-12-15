import { deflateSync } from 'node:zlib';
import { DEV_FAKE_NAS_JPEG_BASE64 } from './dev-fake-nas-jpeg.js';

/**
 * Dữ liệu mẫu cho NAS giả lập (chỉ để phát triển cục bộ, xem `dev-fake-nas.ts`).
 *
 * Mỗi mục là một đường dẫn tương đối bắt đầu bằng tên thư mục chia sẻ ("SAVINA/a/b.pdf").
 * Mục có `data` là tệp, không có là thư mục. Các tệp PDF, PNG, JPG, DOCX, XLSX đều hợp lệ
 * thật: tải về, xem trước, mở bằng Word hay Excel được.
 */
export interface DevFakeNasEntry {
  readonly path: string;
  readonly data?: Buffer;
  readonly mtime: Date;
}

/* ------------------------------------------------------------------ byte */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function stripDiacritics(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
}

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Gói ZIP không nén (đủ cho DOCX, XLSX). */
function zip(files: readonly { readonly name: string; readonly text: string }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = Buffer.from(file.text, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10); // giờ 00:00:00
    local.writeUInt16LE(0x5a21, 12); // ngày 2025-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x5a21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/* ---------------------------------------------------------------- định dạng */

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export function fakeDocx(paragraphs: readonly string[]): Buffer {
  const body = paragraphs.map((text) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`).join('');
  return zip([
    {
      name: '[Content_Types].xml',
      text: `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    },
    {
      name: '_rels/.rels',
      text: `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    },
    {
      name: 'word/document.xml',
      text: `${XML_HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    },
  ]);
}

function columnName(index: number): string {
  return String.fromCharCode(65 + index);
}

export function fakeXlsx(sheetName: string, rows: readonly (readonly (string | number)[])[]): Buffer {
  const sheetRows = rows
    .map((row, r) => {
      const cells = row
        .map((cell, c) => {
          const ref = `${columnName(c)}${r + 1}`;
          return typeof cell === 'number'
            ? `<c r="${ref}"><v>${cell}</v></c>`
            : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`;
        })
        .join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');
  return zip([
    {
      name: '[Content_Types].xml',
      text: `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    },
    {
      name: '_rels/.rels',
      text: `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      text: `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapeXml(sheetName.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      text: `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      text: `${XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
    },
  ]);
}

/**
 * PDF hợp lệ một hay nhiều trang (mỗi mảng con là một trang). Phông chuẩn của PDF không có
 * chữ có dấu nên nội dung trong PDF bỏ dấu; tên tệp vẫn có dấu.
 */
export function fakePdf(title: string, pages: readonly (readonly string[])[]): Buffer {
  const text = (value: string) => stripDiacritics(value).replace(/[\\()]/g, (char) => `\\${char}`).replace(/[^\x20-\x7e]/g, '?');
  const objects: string[] = [];
  const pageIds = pages.map((_, index) => 4 + index * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  pages.forEach((lines, index) => {
    const pageId = 4 + index * 2;
    const stream = [
      'BT /F1 18 Tf 56 780 Td',
      `(${text(index === 0 ? title : `${title} - trang ${index + 1}`)}) Tj`,
      '/F1 11 Tf 0 -30 Td 16 TL',
      ...lines.map((line) => `(${text(line)}) '`),
      'ET',
    ].join('\n');
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId + 1} 0 R >>`;
    objects[pageId + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** PNG RGB màu chuyển sắc, có khung và vài khối màu để nhìn ra là ảnh thật. */
export function fakePng(width: number, height: number, hue: readonly [number, number, number]): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const border = x < 4 || y < 4 || x >= width - 4 || y >= height - 4;
      const block = x > width / 4 && x < (width * 3) / 4 && y > height / 3 && y < (height * 5) / 6;
      const at = row + 1 + x * 3;
      raw[at] = border ? 255 : block ? 245 : Math.min(255, hue[0] + Math.floor((y / height) * 90));
      raw[at + 1] = border ? 255 : block ? 245 : Math.min(255, hue[1] + Math.floor((x / width) * 90));
      raw[at + 2] = border ? 255 : block ? 245 : hue[2];
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8 bit
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function fakeJpeg(): Buffer {
  return Buffer.from(DEV_FAKE_NAS_JPEG_BASE64, 'base64');
}

/** Lối tắt Windows (.lnk): chỉ có phần đầu 76 byte, đủ để Explorer nhận ra loại tệp. */
function fakeLnk(): Buffer {
  const header = Buffer.alloc(76);
  header.writeUInt32LE(0x4c, 0);
  Buffer.from('0114020000000000c000000000000046', 'hex').copy(header, 4);
  return header;
}

/** Thumbs.db của Windows: chữ ký OLE rồi đệm 0 cho đủ một sector. */
function fakeThumbsDb(): Buffer {
  const data = Buffer.alloc(512);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(data, 0);
  return data;
}

const text = (value: string) => Buffer.from(value, 'utf8');

/* ------------------------------------------------------------------- cây mẫu */

/**
 * Cây mẫu: tên thư mục chia sẻ khớp NAS của Savina. Có tên chứa dấu cách, `( ) & #`
 * để thử mã hoá liên kết, và thư mục `@eaDir` mà NAS Synology tự tạo (ERP phải ẩn).
 */
export function devFakeNasFixture(): DevFakeNasEntry[] {
  const entries: DevFakeNasEntry[] = [];
  const at = (iso: string) => new Date(iso);
  const dir = (path: string, iso = '2026-12-01T08:00:00+07:00') => entries.push({ path, mtime: at(iso) });
  const file = (path: string, data: Buffer, iso: string) => entries.push({ path, data, mtime: at(iso) });

  // ---- SAVINA
  const hd = 'SAVINA/01. HỢP ĐỒNG 2025';
  dir('SAVINA');
  dir(hd);
  dir(`${hd}/01. FORM MẪU HĐ`);
  dir(`${hd}/1. THEO DÕI HỢP ĐỒNG`);
  dir(`${hd}/2. HỢP ĐỒNG`);
  dir(`${hd}/2. HỢP ĐỒNG/Phụ lục (đã ký)`);
  file(
    `${hd}/01. FORM MẪU HĐ/Mẫu hợp đồng mua bán (v3).docx`,
    fakeDocx(['HỢP ĐỒNG MUA BÁN', 'Số: ……/2025/HĐMB', 'Bên A (Bên bán): CÔNG TY SAVINA', 'Bên B (Bên mua): ……………………', 'Điều 1. Hàng hoá, số lượng và giá cả', 'Điều 2. Thanh toán và giao nhận']),
    '2025-02-14T10:20:00+07:00',
  );
  file(`${hd}/01. FORM MẪU HĐ/Mẫu phụ lục hợp đồng.docx`, fakeDocx(['PHỤ LỤC HỢP ĐỒNG', 'Phụ lục số: …… kèm theo hợp đồng số ……', 'Nội dung điều chỉnh: ……']), '2025-02-14T10:25:00+07:00');
  file(`${hd}/01. FORM MẪU HĐ/Mẫu biên bản nghiệm thu.docx`, fakeDocx(['BIÊN BẢN NGHIỆM THU', 'Căn cứ hợp đồng số ……', 'Hai bên cùng nghiệm thu các hạng mục sau:']), '2025-03-02T15:00:00+07:00');
  file(
    `${hd}/1. THEO DÕI HỢP ĐỒNG/Theo dõi hợp đồng 2025.xlsx`,
    fakeXlsx('Theo dõi', [
      ['Số HĐ', 'Khách hàng', 'Giá trị (VND)', 'Ngày ký', 'Trạng thái'],
      ['001-2025', 'Công ty ABC', 1250000000, '2025-03-10', 'Đang thực hiện'],
      ['002-2025', 'Công ty Hoàng Long', 780000000, '2025-04-22', 'Đã nghiệm thu'],
      ['003-2025', 'Công ty Đại Phát', 2100000000, '2025-06-05', 'Chờ thanh toán'],
    ]),
    '2026-11-28T16:40:00+07:00',
  );
  file(
    `${hd}/1. THEO DÕI HỢP ĐỒNG/Công nợ theo hợp đồng & thanh toán.xlsx`,
    fakeXlsx('Công nợ', [
      ['Số HĐ', 'Đã thanh toán', 'Còn lại'],
      ['001-2025', 750000000, 500000000],
      ['002-2025', 780000000, 0],
      ['003-2025', 0, 2100000000],
    ]),
    '2026-12-03T09:10:00+07:00',
  );
  file(
    `${hd}/2. HỢP ĐỒNG/HĐ 001-2025 - Công ty ABC (bản ký).pdf`,
    fakePdf('HOP DONG 001-2025 - CONG TY ABC', [
      ['Ben A: Cong ty Savina', 'Ben B: Cong ty ABC', 'Gia tri hop dong: 1.250.000.000 VND', 'Ngay ky: 10/03/2025', '', 'Dieu 1. Pham vi cung cap', 'Dieu 2. Gia ca va thanh toan'],
      ['Dieu 3. Tien do thuc hien', 'Dieu 4. Bao hanh', '', 'Dai dien Ben A (ky, ghi ro ho ten)          Dai dien Ben B (ky, ghi ro ho ten)'],
    ]),
    '2025-03-10T17:30:00+07:00',
  );
  file(
    `${hd}/2. HỢP ĐỒNG/HĐ 002-2025 - Công ty Hoàng Long.pdf`,
    fakePdf('HOP DONG 002-2025 - CONG TY HOANG LONG', [['Gia tri hop dong: 780.000.000 VND', 'Ngay ky: 22/04/2025', 'Da nghiem thu va thanh ly.']]),
    '2025-04-22T11:05:00+07:00',
  );
  file(`${hd}/2. HỢP ĐỒNG/Phụ lục (đã ký)/PL01 - HĐ 001-2025.pdf`, fakePdf('PHU LUC 01 - HD 001-2025', [['Dieu chinh tien do giao hang them 15 ngay.']]), '2025-07-18T14:00:00+07:00');
  file(`${hd}/2. HỢP ĐỒNG/Scan hợp đồng #3.jpg`, fakeJpeg(), '2025-06-05T18:20:00+07:00');
  file(`${hd}/2. HỢP ĐỒNG/Hợp đồng cũ.lnk`, fakeLnk(), '2024-12-30T09:00:00+07:00');
  file(`${hd}/2. HỢP ĐỒNG/Thumbs.db`, fakeThumbsDb(), '2025-06-05T18:21:00+07:00');
  file(`${hd}/Ghi chú chung.txt`, text('Ghi chú chung cho thư mục hợp đồng 2025.\n- Bản ký đóng dấu để ở thư mục "2. HỢP ĐỒNG".\n- Mẫu mới nhất ở "01. FORM MẪU HĐ".\n'), '2025-03-11T08:30:00+07:00');
  dir(`${hd}/@eaDir`);
  file(`${hd}/@eaDir/SYNO@.fileindexdb`, Buffer.alloc(64, 1), '2026-12-01T03:00:00+07:00');
  dir('SAVINA/02. BÁO GIÁ & ĐẤU THẦU (2025)');
  file('SAVINA/02. BÁO GIÁ & ĐẤU THẦU (2025)/Báo giá #A1 (rev.2).pdf', fakePdf('BAO GIA #A1 (rev.2)', [['Kinh gui: Cong ty ABC', 'Hang muc 1: Thiet bi chinh ........ 640.000.000', 'Hang muc 2: Lap dat ........ 120.000.000', 'Tong cong: 760.000.000 VND (chua VAT)']]), '2025-02-20T09:45:00+07:00');
  file('SAVINA/02. BÁO GIÁ & ĐẤU THẦU (2025)/Bảng tính giá (nháp).xlsx', fakeXlsx('Giá', [['Hạng mục', 'Đơn giá', 'Số lượng', 'Thành tiền'], ['Thiết bị chính', 320000000, 2, 640000000], ['Lắp đặt', 120000000, 1, 120000000]]), '2025-02-19T20:15:00+07:00');
  file('SAVINA/02. BÁO GIÁ & ĐẤU THẦU (2025)/Logo Savina.png', fakePng(200, 120, [30, 90, 150]), '2024-08-01T10:00:00+07:00');
  dir('SAVINA/03. HÌNH ẢNH CÔNG TRƯỜNG');
  file('SAVINA/03. HÌNH ẢNH CÔNG TRƯỜNG/Công trường tháng 11.jpg', fakeJpeg(), '2026-11-19T07:50:00+07:00');
  file('SAVINA/03. HÌNH ẢNH CÔNG TRƯỜNG/Sơ đồ mặt bằng.png', fakePng(320, 200, [200, 120, 60]), '2026-10-05T13:30:00+07:00');
  file('SAVINA/README - Hướng dẫn dùng Kho NAS.txt', text('Đây là Kho NAS giả lập để phát triển cục bộ (SHARED_NAS_DEV_FAKE=1).\nDữ liệu nằm trong bộ nhớ, tắt máy chủ là về như ban đầu.\n'), '2026-12-15T08:00:00+07:00');
  dir('SAVINA/@eaDir');
  file('SAVINA/@eaDir/SYNO@.fileindexdb', Buffer.alloc(64, 2), '2026-12-01T03:00:00+07:00');

  // ---- HC NS
  dir('HC NS');
  dir('HC NS/01. HỒ SƠ NHÂN SỰ');
  dir('HC NS/02. TUYỂN DỤNG');
  file('HC NS/01. HỒ SƠ NHÂN SỰ/Danh sách nhân sự 2026.xlsx', fakeXlsx('Nhân sự', [['Mã NV', 'Họ tên', 'Phòng ban', 'Ngày vào'], ['NV001', 'Nguyễn Văn An', 'Kinh doanh', '2021-03-01'], ['NV002', 'Trần Thị Bình', 'Hành chính', '2022-07-15'], ['NV003', 'Lê Minh Châu', 'Kỹ thuật', '2023-01-09']]), '2026-12-02T14:00:00+07:00');
  file('HC NS/01. HỒ SƠ NHÂN SỰ/Quy chế làm việc (bản 2026).pdf', fakePdf('QUY CHE LAM VIEC 2026', [['Dieu 1. Thoi gian lam viec: 08h00 - 17h30', 'Dieu 2. Nghi phep va nghi le', 'Dieu 3. Ky luat lao dong'], ['Dieu 4. Che do phuc loi', 'Dieu 5. Hieu luc thi hanh tu 01/01/2026']]), '2025-12-20T10:00:00+07:00');
  file('HC NS/02. TUYỂN DỤNG/Mô tả công việc - Kỹ sư.docx', fakeDocx(['MÔ TẢ CÔNG VIỆC: KỸ SƯ HIỆN TRƯỜNG', 'Yêu cầu: tốt nghiệp đại học chuyên ngành xây dựng, 2 năm kinh nghiệm.', 'Quyền lợi: thu nhập cạnh tranh, bảo hiểm đầy đủ.']), '2026-09-12T09:30:00+07:00');
  file('HC NS/02. TUYỂN DỤNG/Lịch phỏng vấn (T12).xlsx', fakeXlsx('Lịch', [['Ngày', 'Ứng viên', 'Vị trí'], ['2026-12-18', 'Phạm Quốc Dũng', 'Kỹ sư hiện trường'], ['2026-12-19', 'Võ Thị Hà', 'Kế toán']]), '2026-12-10T11:00:00+07:00');
  file('HC NS/Nội quy công ty.pdf', fakePdf('NOI QUY CONG TY', [['1. Den lam dung gio.', '2. Mac dong phuc khi vao cong truong.', '3. Giu gin ve sinh noi lam viec.']]), '2024-01-05T08:00:00+07:00');
  file('HC NS/Thông báo nghỉ lễ.txt', text('THÔNG BÁO\nCông ty nghỉ Tết Dương lịch ngày 01/01/2027. Đi làm lại ngày 02/01/2027.\n'), '2026-12-14T16:00:00+07:00');

  // ---- KINH DOANH
  dir('KINH DOANH');
  dir('KINH DOANH/Khách hàng');
  dir('KINH DOANH/Chiến dịch 2026');
  file('KINH DOANH/Báo cáo doanh số T11.xlsx', fakeXlsx('Doanh số', [['Nhân viên', 'Doanh số (VND)', 'Chỉ tiêu'], ['Nguyễn Văn An', 920000000, 800000000], ['Hoàng Thị Mai', 650000000, 700000000]]), '2026-12-05T10:00:00+07:00');
  file('KINH DOANH/Khách hàng/Danh sách khách hàng (VIP).xlsx', fakeXlsx('VIP', [['Khách hàng', 'Người liên hệ', 'Điện thoại'], ['Công ty ABC', 'Anh Hùng', '0901 000 111'], ['Công ty Hoàng Long', 'Chị Lan', '0902 000 222']]), '2026-11-02T09:00:00+07:00');
  file('KINH DOANH/Khách hàng/Hồ sơ năng lực.pdf', fakePdf('HO SO NANG LUC - SAVINA', [['Gioi thieu cong ty', 'Linh vuc hoat dong', 'Cac du an tieu bieu'], ['Doi ngu nhan su', 'Chung chi, chung nhan']]), '2026-06-18T15:20:00+07:00');
  file('KINH DOANH/Chiến dịch 2026/Kế hoạch marketing.docx', fakeDocx(['KẾ HOẠCH MARKETING 2026', 'Mục tiêu: tăng 30% khách hàng mới.', 'Kênh: hội thảo, quảng cáo trực tuyến, giới thiệu.']), '2026-01-08T09:00:00+07:00');
  file('KINH DOANH/Chiến dịch 2026/Banner.png', fakePng(360, 120, [20, 140, 120]), '2026-01-20T16:45:00+07:00');

  // ---- PHÒNG OM
  dir('PHÒNG OM');
  dir('PHÒNG OM/Biểu mẫu');
  dir('PHÒNG OM/Nhật ký máy (thiết bị A&B)');
  file('PHÒNG OM/Quy trình vận hành.pdf', fakePdf('QUY TRINH VAN HANH', [['Buoc 1. Kiem tra thiet bi truoc ca.', 'Buoc 2. Ghi nhat ky van hanh.', 'Buoc 3. Ban giao ca.']]), '2026-03-03T08:30:00+07:00');
  file('PHÒNG OM/Biểu mẫu/Phiếu bảo trì #01.docx', fakeDocx(['PHIẾU BẢO TRÌ #01', 'Thiết bị: ……………', 'Nội dung bảo trì: ……………', 'Người thực hiện: ……………']), '2026-03-04T09:00:00+07:00');
  file('PHÒNG OM/Biểu mẫu/Lịch bảo trì.xlsx', fakeXlsx('Lịch', [['Thiết bị', 'Chu kỳ', 'Lần cuối'], ['Máy bơm A', '3 tháng', '2026-10-01'], ['Máy phát B', '6 tháng', '2026-07-15']]), '2026-11-30T13:00:00+07:00');
  file('PHÒNG OM/Nhật ký máy (thiết bị A&B)/Nhật ký 2026-12.txt', text('01/12 Máy bơm A chạy bình thường.\n05/12 Thay dầu máy phát B.\n12/12 Kiểm tra áp suất, đạt.\n'), '2026-12-12T17:00:00+07:00');

  // ---- SVN DTS
  dir('SVN DTS');
  dir('SVN DTS/Tài liệu kỹ thuật');
  dir('SVN DTS/Bản phát hành');
  file('SVN DTS/Tài liệu kỹ thuật/Đặc tả API v2.pdf', fakePdf('DAC TA API V2', [['GET /api/v2/projects', 'POST /api/v2/projects', 'GET /api/v2/tasks?projectId=...'], ['Xac thuc: Bearer token', 'Ma loi: 400, 401, 403, 404']]), '2026-08-21T11:00:00+07:00');
  file('SVN DTS/Tài liệu kỹ thuật/Sơ đồ kiến trúc.png', fakePng(400, 240, [60, 60, 160]), '2026-08-21T11:10:00+07:00');
  file('SVN DTS/Tài liệu kỹ thuật/Ghi chú triển khai.txt', text('Triển khai qua Coolify, ảnh đóng gói đẩy lên GHCR.\nKhông sửa trực tiếp trên máy chủ.\n'), '2026-09-02T10:00:00+07:00');
  file('SVN DTS/Bản phát hành/Phát hành 0.1.92 - ghi chú.txt', text('0.1.92\n- Chia khung trong một cửa sổ.\n- Họp toàn màn hình.\n'), '2026-12-13T18:00:00+07:00');
  file('SVN DTS/Thumbs.db', fakeThumbsDb(), '2026-05-05T09:00:00+07:00');

  // ---- THÍ NGHIỆM
  dir('THÍ NGHIỆM');
  dir('THÍ NGHIỆM/Kết quả thí nghiệm 2026');
  dir('THÍ NGHIỆM/Hiệu chuẩn thiết bị');
  file('THÍ NGHIỆM/Kết quả thí nghiệm 2026/Biên bản thử nghiệm mẫu #1.pdf', fakePdf('BIEN BAN THU NGHIEM MAU #1', [['Mau: Be tong M300', 'Ngay lay mau: 02/11/2026', 'Ngay thu: 30/11/2026 (28 ngay)', 'Cuong do nen: 32,4 MPa - Dat']]), '2026-11-30T15:30:00+07:00');
  file('THÍ NGHIỆM/Kết quả thí nghiệm 2026/Số liệu nén mẫu bê tông.xlsx', fakeXlsx('Nén mẫu', [['Mẫu', 'Tải trọng (kN)', 'Cường độ (MPa)'], ['M1', 730, 32.4], ['M2', 745, 33.1], ['M3', 718, 31.9]]), '2026-11-30T16:00:00+07:00');
  file('THÍ NGHIỆM/Hiệu chuẩn thiết bị/Chứng chỉ hiệu chuẩn (cân điện tử).pdf', fakePdf('CHUNG CHI HIEU CHUAN - CAN DIEN TU', [['So chung chi: HC-2026-0153', 'Hieu luc den: 31/05/2027']]), '2026-05-31T09:00:00+07:00');
  file('THÍ NGHIỆM/Ảnh mẫu thử.jpg', fakeJpeg(), '2026-11-02T10:10:00+07:00');

  // ---- DL CÁ NHÂN
  dir('DL CÁ NHÂN');
  dir('DL CÁ NHÂN/Nguyễn Văn An');
  dir('DL CÁ NHÂN/Trần Thị Bình');
  file('DL CÁ NHÂN/Nguyễn Văn An/CV (bản mới).docx', fakeDocx(['NGUYỄN VĂN AN', 'Kỹ sư xây dựng, 5 năm kinh nghiệm.', 'Kỹ năng: quản lý công trình, dự toán.']), '2026-10-10T20:00:00+07:00');
  file('DL CÁ NHÂN/Nguyễn Văn An/Ảnh thẻ.jpg', fakeJpeg(), '2025-05-05T08:00:00+07:00');
  file('DL CÁ NHÂN/Trần Thị Bình/Ghi chú cá nhân.txt', text('Việc cần làm tuần này:\n- Chốt bảng lương.\n- Gửi báo cáo nhân sự.\n'), '2026-12-14T21:00:00+07:00');
  file('DL CÁ NHÂN/Tệp tạm.tmp', Buffer.alloc(32, 7), '2026-12-15T07:00:00+07:00');

  return entries;
}
