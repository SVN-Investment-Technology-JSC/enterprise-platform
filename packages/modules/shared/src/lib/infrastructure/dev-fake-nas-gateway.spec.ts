import { Readable } from 'node:stream';
import { SharedNasConflictError, SharedNasNotFoundError, SharedNasUnavailableError, SharedValidationError } from '../domain/shared.error.js';
import { devFakeNasFixture } from './dev-fake-nas-fixture.js';
import { DevFakeNasGateway } from './dev-fake-nas-gateway.js';

const credentials = { provider: 'synology' as const, baseUrl: 'http://khong-ton-tai:5000', username: 'x', password: 'y' };
const HD = '/SAVINA/01. HỢP ĐỒNG 2025';

async function read(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}

describe('DevFakeNasGateway (dev-only)', () => {
  const build = () => new DevFakeNasGateway(devFakeNasFixture());

  it('liệt kê thư mục chia sẻ và thư mục: thư mục trước, tên có dấu, @eaDir hiện như DSM thật', async () => {
    const gateway = build();
    const shares = (await gateway.shares(credentials)).map((share) => share.name);
    expect(shares).toEqual(expect.arrayContaining(['SAVINA', 'HC NS', 'KINH DOANH', 'PHÒNG OM', 'SVN DTS', 'THÍ NGHIỆM', 'DL CÁ NHÂN']));

    const listing = await gateway.list(credentials, `${HD}/2. HỢP ĐỒNG`, { offset: 0, limit: 100 });
    expect(listing.total).toBe(listing.entries.length);
    expect(listing.entries[0]).toMatchObject({ name: 'Phụ lục (đã ký)', isDir: true, path: `${HD}/2. HỢP ĐỒNG/Phụ lục (đã ký)` });
    const names = listing.entries.map((entry) => entry.name);
    expect(names).toEqual(expect.arrayContaining(['Scan hợp đồng #3.jpg', 'Hợp đồng cũ.lnk', 'Thumbs.db', 'HĐ 001-2025 - Công ty ABC (bản ký).pdf']));
    const pdf = listing.entries.find((entry) => entry.name.endsWith('(bản ký).pdf'))!;
    expect(pdf.isDir).toBe(false);
    expect(pdf.sizeBytes).toBeGreaterThan(300);
    expect(Date.parse(pdf.modifiedAt!)).toBeGreaterThan(0);

    const share = await gateway.list(credentials, '/SAVINA', { offset: 0, limit: 100 });
    expect(share.entries.map((entry) => entry.name)).toContain('@eaDir');
    const paged = await gateway.list(credentials, '/SAVINA', { offset: 1, limit: 2 });
    expect(paged.entries).toHaveLength(2);
    expect(paged.total).toBe(share.total);
    await expect(gateway.list(credentials, '/SAVINA/không có', { offset: 0, limit: 10 })).rejects.toBeInstanceOf(SharedNasNotFoundError);
  });

  it('info: tệp, thư mục, không thấy; không phân biệt hoa thường và dạng NFC/NFD', async () => {
    const gateway = build();
    expect(await gateway.info(credentials, `${HD}/2. HỢP ĐỒNG/Scan hợp đồng #3.jpg`)).toMatchObject({ name: 'Scan hợp đồng #3.jpg', isDir: false });
    expect(await gateway.info(credentials, `${HD}/2. HỢP ĐỒNG`)).toMatchObject({ isDir: true });
    expect(await gateway.info(credentials, `${HD}/không có.pdf`)).toBeUndefined();
    expect(await gateway.info(credentials, '/savina/01. hợp đồng 2025/2. hợp đồng')).toMatchObject({ name: '2. HỢP ĐỒNG' });
    expect(await gateway.info(credentials, `${HD}/2. HỢP ĐỒNG`.normalize('NFD'))).toMatchObject({ name: '2. HỢP ĐỒNG' });
    expect(await gateway.info(credentials, '/SAVINA/README - Hướng dẫn dùng Kho NAS.txt/con')).toBeUndefined();
  });

  it('tải xuống: nội dung thật, kiểu tệp, đoạn byte; PDF, PNG, JPG, DOCX, XLSX hợp lệ', async () => {
    const gateway = build();
    const pdf = await gateway.download(credentials, `${HD}/2. HỢP ĐỒNG/HĐ 001-2025 - Công ty ABC (bản ký).pdf`);
    expect(pdf).toMatchObject({ partial: false, contentType: 'application/pdf' });
    const pdfBytes = await read(pdf.body);
    expect(pdf.contentLength).toBe(pdfBytes.length);
    expect(pdfBytes.subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
    expect(pdfBytes.toString('latin1')).toContain('/Count 2');
    expect(pdfBytes.toString('latin1').trimEnd().endsWith('%%EOF')).toBe(true);
    // xref trỏ đúng vị trí các đối tượng
    const text = pdfBytes.toString('latin1');
    const xref = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(xref, xref + 4)).toBe('xref');
    const first = Number(/0000000000 65535 f \n(\d{10})/.exec(text)![1]);
    expect(text.slice(first, first + 7)).toBe('1 0 obj');

    const png = await read((await gateway.download(credentials, '/SAVINA/02. BÁO GIÁ & ĐẤU THẦU (2025)/Logo Savina.png')).body);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const jpg = await gateway.download(credentials, `${HD}/2. HỢP ĐỒNG/Scan hợp đồng #3.jpg`);
    expect(jpg.contentType).toBe('image/jpeg');
    expect((await read(jpg.body)).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    const xlsx = await gateway.download(credentials, `${HD}/1. THEO DÕI HỢP ĐỒNG/Theo dõi hợp đồng 2025.xlsx`);
    expect(xlsx.contentType).toContain('spreadsheetml');
    expect((await read(xlsx.body)).subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004');
    const docx = await read((await gateway.download(credentials, `${HD}/01. FORM MẪU HĐ/Mẫu phụ lục hợp đồng.docx`)).body);
    expect(docx.subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004');
    expect(docx.toString('utf8')).toContain('PHỤ LỤC HỢP ĐỒNG');

    const ranged = await gateway.download(credentials, `${HD}/Ghi chú chung.txt`, { range: 'bytes=0-9' });
    expect(ranged).toMatchObject({ partial: true, contentLength: 10 });
    expect(ranged.contentRange).toMatch(/^bytes 0-9\/\d+$/);
    expect((await read(ranged.body)).toString('utf8')).toBe('Ghi chú c');
    const tail = await gateway.download(credentials, `${HD}/Ghi chú chung.txt`, { range: 'bytes=-5' });
    expect(tail.contentLength).toBe(5);
    await expect(gateway.download(credentials, `${HD}/Ghi chú chung.txt`, { range: 'bytes=99999-' })).rejects.toBeInstanceOf(SharedValidationError);
    await expect(gateway.download(credentials, HD)).rejects.toBeInstanceOf(SharedNasNotFoundError);
    await expect(gateway.download(credentials, `${HD}/không có.pdf`)).rejects.toBeInstanceOf(SharedNasNotFoundError);
  });

  it('tải lên: tạo tệp, tạo thư mục cha thiếu, báo trùng, kiểm dung lượng khai, tên tệp xấu', async () => {
    const gateway = build();
    const body = (text: string) => Readable.from([Buffer.from(text)]);
    const size = (text: string) => Buffer.byteLength(text);
    await gateway.upload(credentials, '/HC NS/Mới/Con', 'Biên bản (1) & #2.txt', body('xin chào'), size('xin chào'));
    const info = await gateway.info(credentials, '/HC NS/Mới/Con/Biên bản (1) & #2.txt');
    expect(info).toMatchObject({ isDir: false, sizeBytes: size('xin chào') });
    expect((await read((await gateway.download(credentials, '/HC NS/Mới/Con/Biên bản (1) & #2.txt')).body)).toString()).toBe('xin chào');
    await expect(gateway.upload(credentials, '/HC NS/Mới/Con', 'BIÊN BẢN (1) & #2.TXT', body('x'), 1)).rejects.toBeInstanceOf(SharedNasConflictError);
    await gateway.upload(credentials, '/HC NS/Mới/Con', 'BIÊN BẢN (1) & #2.TXT', body('ghi đè'), size('ghi đè'), { overwrite: true });
    expect((await gateway.info(credentials, '/HC NS/Mới/Con/Biên bản (1) & #2.txt'))?.sizeBytes).toBe(size('ghi đè'));
    await expect(gateway.upload(credentials, '/HC NS', 'a.txt', body('quá dài'), 2)).rejects.toBeInstanceOf(SharedValidationError);
    await expect(gateway.upload(credentials, '/HC NS', 'a/b.txt', body('x'), 1)).rejects.toBeInstanceOf(SharedValidationError);
    await expect(gateway.upload(credentials, '/KHÔNG CÓ', 'a.txt', body('x'), 1)).rejects.toBeInstanceOf(SharedNasNotFoundError);
  });

  it('tạo thư mục, đổi tên, chuyển, xoá', async () => {
    const gateway = build();
    await gateway.createFolder(credentials, '/KINH DOANH', 'Báo giá (mới) & #1');
    expect(await gateway.info(credentials, '/KINH DOANH/Báo giá (mới) & #1')).toMatchObject({ isDir: true });
    await expect(gateway.createFolder(credentials, '/KINH DOANH', 'khách hàng')).rejects.toBeInstanceOf(SharedNasConflictError);
    await expect(gateway.createFolder(credentials, '/KINH DOANH/không có', 'x')).rejects.toBeInstanceOf(SharedNasNotFoundError);
    await expect(gateway.createFolder(credentials, '/', 'MỚI')).rejects.toBeInstanceOf(SharedValidationError);

    await gateway.rename(credentials, '/KINH DOANH/Báo giá (mới) & #1', 'Báo giá đã đổi');
    expect(await gateway.info(credentials, '/KINH DOANH/Báo giá (mới) & #1')).toBeUndefined();
    expect(await gateway.info(credentials, '/KINH DOANH/Báo giá đã đổi')).toMatchObject({ name: 'Báo giá đã đổi' });
    await expect(gateway.rename(credentials, '/KINH DOANH/Báo giá đã đổi', 'Khách hàng')).rejects.toBeInstanceOf(SharedNasConflictError);
    await gateway.rename(credentials, '/KINH DOANH/Báo giá đã đổi', 'BÁO GIÁ ĐÃ ĐỔI'); // đổi hoa thường chính nó
    expect(await gateway.info(credentials, '/KINH DOANH/báo giá đã đổi')).toMatchObject({ name: 'BÁO GIÁ ĐÃ ĐỔI' });
    await expect(gateway.rename(credentials, '/KINH DOANH', 'KD')).rejects.toBeInstanceOf(SharedValidationError);

    await gateway.move(credentials, ['/KINH DOANH/Báo cáo doanh số T11.xlsx'], '/KINH DOANH/Khách hàng');
    expect(await gateway.info(credentials, '/KINH DOANH/Báo cáo doanh số T11.xlsx')).toBeUndefined();
    expect(await gateway.info(credentials, '/KINH DOANH/Khách hàng/Báo cáo doanh số T11.xlsx')).toBeDefined();
    await expect(gateway.move(credentials, ['/KINH DOANH/Khách hàng'], '/KINH DOANH/Khách hàng')).rejects.toBeInstanceOf(SharedValidationError);
    await expect(gateway.move(credentials, ['/KINH DOANH/Chiến dịch 2026'], '/KINH DOANH/Chiến dịch 2026/x')).rejects.toBeInstanceOf(SharedNasNotFoundError);
    await expect(gateway.move(credentials, ['/KINH DOANH/Khách hàng/Hồ sơ năng lực.pdf'], '/HC NS/Nội quy công ty.pdf')).rejects.toBeInstanceOf(SharedNasNotFoundError);

    await gateway.remove(credentials, '/KINH DOANH/Khách hàng');
    expect(await gateway.info(credentials, '/KINH DOANH/Khách hàng/Hồ sơ năng lực.pdf')).toBeUndefined();
    await expect(gateway.remove(credentials, '/KINH DOANH/Khách hàng')).rejects.toBeInstanceOf(SharedNasNotFoundError);
    await expect(gateway.remove(credentials, '/KINH DOANH')).rejects.toBeInstanceOf(SharedValidationError);
  });

  it('tìm theo tên: không phân biệt hoa thường, khớp một phần, ký tự đại diện, giới hạn, thấy cả @eaDir như DSM', async () => {
    const gateway = build();
    const found = await gateway.search(credentials, '/SAVINA', 'hợp đồng', { limit: 100 });
    expect(found.complete).toBe(true);
    expect(found.entries.map((entry) => entry.path)).toEqual(expect.arrayContaining([`${HD}`, `${HD}/2. HỢP ĐỒNG/Hợp đồng cũ.lnk`]));
    expect((await gateway.search(credentials, '/SAVINA', '*.PDF', { limit: 100 })).entries.every((entry) => entry.name.toLowerCase().endsWith('.pdf'))).toBe(true);
    expect((await gateway.search(credentials, '/SAVINA', 'fileindexdb', { limit: 100 })).entries.length).toBeGreaterThan(0);
    const limited = await gateway.search(credentials, '/SAVINA', 'a', { limit: 3 });
    expect(limited.entries).toHaveLength(3);
    expect(limited.complete).toBe(false);
    expect((await gateway.search(credentials, `${HD}/01. FORM MẪU HĐ`, 'thumbs', { limit: 10 })).entries).toEqual([]);
    await expect(gateway.search(credentials, '/KHÔNG CÓ', 'a', { limit: 3 })).rejects.toBeInstanceOf(SharedNasNotFoundError);
  });

  it('chặn đường dẫn thoát ra ngoài (..) và tên không hợp lệ ở mọi thao tác', async () => {
    const gateway = build();
    const bad = '/SAVINA/../KINH DOANH';
    await expect(gateway.list(credentials, bad, { offset: 0, limit: 10 })).rejects.toBeInstanceOf(SharedValidationError);
    await expect(gateway.info(credentials, '/SAVINA/./x')).rejects.toBeInstanceOf(SharedValidationError);
    await expect(gateway.download(credentials, `${bad}/Báo cáo doanh số T11.xlsx`)).rejects.toBeInstanceOf(SharedValidationError);
    await expect(gateway.search(credentials, bad, 'a', { limit: 1 })).rejects.toBeInstanceOf(SharedValidationError);
    await expect(gateway.createFolder(credentials, '/SAVINA', '..')).rejects.toBeInstanceOf(SharedValidationError);
    await expect(gateway.rename(credentials, '/SAVINA/@eaDir', '../x')).rejects.toBeInstanceOf(SharedValidationError);
    await expect(gateway.remove(credentials, bad)).rejects.toBeInstanceOf(SharedValidationError);
    await expect(gateway.move(credentials, ['/SAVINA/@eaDir'], '/SAVINA/..')).rejects.toBeInstanceOf(SharedValidationError);
    await expect(gateway.upload(credentials, '/SAVINA/../KINH DOANH', 'x.txt', Readable.from([Buffer.from('x')]), 1)).rejects.toBeInstanceOf(SharedValidationError);
    expect(await gateway.info(credentials, '/KINH DOANH/x.txt')).toBeUndefined();
  });

  it('không đồng bộ tài khoản, quyền: báo rõ để ERP dev không ghi đè quyền thật', async () => {
    await expect(build().directory()).rejects.toBeInstanceOf(SharedNasUnavailableError);
  });
});
