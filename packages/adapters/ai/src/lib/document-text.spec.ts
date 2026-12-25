import { crc32 } from 'node:zlib';
import { AiAdapterError } from './ai-errors.js';
import { detectDocumentFormat, DocumentTextExtractor } from './document-text.js';

/**
 * Dựng tài liệu nhỏ ngay khi chạy test (repo không chứa tệp Office/PDF). Chỉ dùng trong spec.
 */

function zip(entries: Record<string, string>): Buffer {
  const files: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content, 'utf8');
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // tên UTF-8
    local.writeUInt16LE(0, 8); // lưu thẳng, không nén
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    files.push(local, nameBytes, data);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(nameBytes.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, centralBuffer, end]);
}

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** DOCX tối giản: mỗi phần tử là một đoạn; phần tử mảng là một dòng bảng. */
function buildDocx(blocks: readonly (string | readonly string[])[]): Buffer {
  const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
  const rows: string[] = [];
  const body: string[] = [];
  const flushTable = () => {
    if (rows.length) body.push(`<w:tbl>${rows.join('')}</w:tbl>`);
    rows.length = 0;
  };
  for (const block of blocks) {
    if (typeof block === 'string') {
      flushTable();
      body.push(paragraph(block));
    } else {
      rows.push(`<w:tr>${block.map((cell) => `<w:tc>${paragraph(cell)}</w:tc>`).join('')}</w:tr>`);
    }
  }
  flushTable();
  return zip({
    '[Content_Types].xml':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join('')}</w:body></w:document>`,
  });
}

/**
 * PDF tối giản, mỗi trang một khối chữ (phông Helvetica chuẩn, mã WinAnsi nên chỉ có các chữ có dấu thuộc Latin-1 như
 * à á â ê ô). Trang rỗng (`''`) giả lập trang ảnh scan: không có lớp chữ.
 */
function buildPdf(pages: readonly string[]): Buffer {
  const objects: string[] = [];
  const pageIds: number[] = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  let next = 4;
  for (const text of pages) {
    const lines = text ? text.split('\n') : [];
    const ops = lines
      .map((line, index) => `BT /F1 11 Tf 50 ${780 - index * 16} Td (${Buffer.from(line.replace(/[\\()]/g, '\\$&'), 'latin1').toString('latin1')}) Tj ET`)
      .join('\n');
    const contentId = next++;
    const pageId = next++;
    objects[contentId] = `<< /Length ${Buffer.byteLength(ops, 'latin1')} >>\nstream\n${ops}\nendstream`;
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
    pageIds.push(pageId);
  }
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = Buffer.byteLength(out, 'latin1');
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}


const CONTRACT_LINES = [
  'HỢP ĐỒNG MUA BÁN THIẾT BỊ ĐIỆN',
  'Điều 1. Phạm vi công việc',
  'Bên bán cung cấp, vận chuyển và lắp đặt tủ điện hạ thế cho nhà máy theo phụ lục đính kèm.',
  'Điều 2. Tiến độ',
  'Giao hàng trong vòng 30 ngày kể từ ngày ký hợp đồng và nhận tạm ứng.',
  'Điều 3. Thanh toán',
  'Đợt 1 tạm ứng 30% sau khi ký; đợt 2 thanh toán 70% sau khi nghiệm thu bàn giao.',
];

describe('detectDocumentFormat', () => {
  it('nhận đúng loại theo byte đầu và đuôi', () => {
    expect(detectDocumentFormat(buildDocx(['a']), 'hop-dong.docx')).toBe('docx');
    expect(detectDocumentFormat(buildPdf(['a']), 'HOP-DONG.PDF')).toBe('pdf');
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(100)]);
    expect(detectDocumentFormat(ole, 'cu.DOC')).toBe('doc');
  });

  it('từ chối đuôi không khớp nội dung hoặc loại không hỗ trợ (BE-06, BE-07)', () => {
    const fake = Buffer.from('Đây là văn bản thường đổi đuôi thành docx');
    expect(() => detectDocumentFormat(fake, 'fake.docx')).toThrow(AiAdapterError);
    expect(() => detectDocumentFormat(buildPdf(['a']), 'hop-dong.docx')).toThrow(AiAdapterError);
    expect(() => detectDocumentFormat(buildDocx(['a']), 'bang.xlsx')).toThrow(AiAdapterError);
    // ZIP không phải Word (ví dụ xlsx đổi đuôi)
    expect(() => detectDocumentFormat(Buffer.from('PK\u0003\u0004xl/workbook.xml'), 'a.docx')).toThrow(AiAdapterError);
  });
});

describe('DocumentTextExtractor', () => {
  const extractor = new DocumentTextExtractor();
  const codeOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'ok';
    } catch (error) {
      return (error as AiAdapterError).code;
    }
  };

  it('đọc DOCX tiếng Việt có bảng (BE-01)', async () => {
    const docx = buildDocx([...CONTRACT_LINES, ['STT', 'Hạng mục', 'Số lượng'], ['1', 'Tủ điện hạ thế', '2']]);
    const result = await extractor.extract(docx, 'hop-dong.docx');
    expect(result.format).toBe('docx');
    expect(result.markdown).toContain('Điều 1. Phạm vi công việc');
    expect(result.markdown).toContain('nghiệm thu bàn giao');
    expect(result.markdown).toMatch(/\|\s*Tủ điện hạ thế\s*\|/);
  });

  // pdfjs cần dynamic import mà Jest (không bật --experimental-vm-modules) không hỗ trợ: phần PDF dùng bộ đọc giả có dấu
  // phân trang `-- n of N --` như markitdown-ts trả về; đọc PDF thật được kiểm ở UI-14 và khi chạy API.
  const pdfText = (pages: readonly string[]) => pages.map((page, index) => `${page}\n\n-- ${index + 1} of ${pages.length} --`).join('\n\n');
  const withPdf = (pages: readonly string[]) => new DocumentTextExtractor({ readers: { pdf: async () => pdfText(pages) } });

  it('đọc PDF có lớp chữ và đếm trang (BE-03)', async () => {
    const page = CONTRACT_LINES.join('\n');
    const result = await withPdf([page, page]).extract(buildPdf(['a']), 'hop-dong.pdf');
    expect(result.format).toBe('pdf');
    expect(result.pages).toBe(2);
    expect(result.markdown).toContain('Điều 3. Thanh toán');
  });

  it('PDF chỉ có ảnh (không lớp chữ) là bản scan (BE-04)', async () => {
    expect(await codeOf(withPdf(['', '', '']).extract(buildPdf(['', '', '']), 'scan.pdf'))).toBe('CONTRACT_SCANNED_UNSUPPORTED');
  });

  it('PDF có lớp OCR mất dấu là bản scan (BE-05)', async () => {
    const ocr = 'CQNG HOA XA HQI CHU NGHiA VI~T NAM Doc lap Tu do Hanh phuc HOP DONG CUNG CAP HANG HOA VA DICH VU';
    expect(await codeOf(withPdf(Array.from({ length: 3 }, () => ocr.repeat(4))).extract(buildPdf(['a']), 'ocr.pdf'))).toBe(
      'CONTRACT_SCANNED_UNSUPPORTED',
    );
  });

  it('PDF có chữ nhưng quá ít chữ mỗi trang là bản scan', async () => {
    const page = CONTRACT_LINES.join(' ');
    const pages = [page, ...Array.from({ length: 9 }, () => '')];
    expect(await codeOf(withPdf(pages).extract(buildPdf(['a']), 'it-chu.pdf'))).toBe('CONTRACT_SCANNED_UNSUPPORTED');
  });

  it('DOCX không có chữ là bản scan (BE-08)', async () => {
    expect(await codeOf(extractor.extract(buildDocx(['']), 'anh.docx'))).toBe('CONTRACT_SCANNED_UNSUPPORTED');
  });

  it('tệp rỗng, quá lớn, sai định dạng, hỏng', async () => {
    expect(await codeOf(extractor.extract(Buffer.alloc(0), 'a.docx'))).toBe('CONTRACT_EMPTY');
    const small = new DocumentTextExtractor({ maxBytes: 10 });
    expect(await codeOf(small.extract(buildDocx(['abc']), 'a.docx'))).toBe('CONTRACT_TOO_LARGE');
    expect(await codeOf(extractor.extract(Buffer.from('xin chào'), 'a.pdf'))).toBe('CONTRACT_FORMAT_UNSUPPORTED');
    const brokenOle = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]);
    expect(await codeOf(extractor.extract(brokenOle, 'hong.doc'))).toBe('CONTRACT_FORMAT_UNSUPPORTED');
  });
});
