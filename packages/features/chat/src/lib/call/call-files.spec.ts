import { fileTypeOf, problemOfCallFile, sanitizeFileName } from './call-files';

const MB = 1024 * 1024;

describe('luật tệp trong chat cuộc gọi', () => {
  it('làm sạch tên tệp: bỏ đường dẫn, ký tự điều khiển/cấm và ký tự đảo chiều; cắt độ dài nhưng giữ đuôi', () => {
    expect(sanitizeFileName('C:\\Users\\a\\Báo giá.pdf')).toBe('Báo giá.pdf');
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFileName('  a\u0000b\u0007c: d?.txt ')).toBe('abc d.txt');
    expect(sanitizeFileName('doc\u202Efdp.exe')).toBe('docfdp.exe');
    expect(sanitizeFileName('...ẩn.txt')).toBe('ẩn.txt');
    expect(sanitizeFileName('')).toBe('tep');
    expect(sanitizeFileName(undefined)).toBe('tep');
    expect(sanitizeFileName('/')).toBe('tep');
    const long = sanitizeFileName(`${'a'.repeat(300)}.xlsx`);
    expect(long).toHaveLength(120);
    expect(long.endsWith('.xlsx')).toBe(true);
  });

  it('loại nội dung: theo đuôi tệp trước, rồi theo loại khai báo hợp lệ; loại kịch bản/lạ thì thành loại chung', () => {
    expect(fileTypeOf('a.PDF', 'text/html')).toBe('application/pdf');
    expect(fileTypeOf('a.png', '')).toBe('image/png');
    expect(fileTypeOf('lạ.abc', 'application/x-custom')).toBe('application/x-custom');
    expect(fileTypeOf('lạ.abc', 'text/html')).toBe('application/octet-stream');
    expect(fileTypeOf('lạ.abc', 'image/svg+xml')).toBe('application/octet-stream');
    expect(fileTypeOf('lạ.abc', 'rác')).toBe('application/octet-stream');
    expect(fileTypeOf('khong-duoi')).toBe('application/octet-stream');
  });

  it('từ chối tệp rỗng, quá 20 MB, loại chạy được/kịch bản; nhận đúng 20 MB', () => {
    expect(problemOfCallFile({ name: 'a.pdf', size: 20 * MB })).toBeNull();
    expect(problemOfCallFile({ name: 'a.pdf', size: 20 * MB + 1 })).toBe('a.pdf: vượt quá 20 MB, không gửi được.');
    expect(problemOfCallFile({ name: 'a.pdf', size: 0 })).toContain('tệp rỗng');
    expect(problemOfCallFile({ name: 'a.pdf', size: Number.NaN })).toContain('tệp rỗng');
    for (const name of ['a.exe', 'A.BAT', 'x.js', 'x.html', 'x.svg', 'x.ps1', 'x.msi']) expect(problemOfCallFile({ name, size: 5 })).toContain('loại tệp này không gửi được');
    for (const name of ['a.docx', 'a.xlsx', 'a.png', 'a.zip', 'a.mp4', 'ghi-chu', 'a.txt']) expect(problemOfCallFile({ name, size: 5 })).toBeNull();
  });
});
