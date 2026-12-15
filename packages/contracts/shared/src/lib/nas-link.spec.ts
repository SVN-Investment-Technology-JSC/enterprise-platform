import {
  buildNasLink,
  nasLinkPath,
  nasLinkTrail,
  nasParentPath,
  normalizeNasLinkPath,
  parseNasLink,
} from './nas-link.js';

const ORIGIN = 'https://erp.example.vn';

describe('liên kết Kho NAS', () => {
  it('dựng liên kết đọc được: chữ có dấu, dấu cách, ngoặc và ký tự đặc biệt được mã hoá; "/" giữa các đoạn giữ nguyên', () => {
    const link = buildNasLink(ORIGIN, { share: 'SAVINA', path: '01. HỢP ĐỒNG 2025/HĐ (bản 1) & #2+.pdf' });
    expect(link).toBe(
      `${ORIGIN}/modules/shared/nas?share=SAVINA&path=01.%20H%E1%BB%A2P%20%C4%90%E1%BB%92NG%202025/H%C4%90%20%28b%E1%BA%A3n%201%29%20%26%20%232%2B.pdf`,
    );
    expect(link).not.toMatch(/[()'!*\s]/);
    expect(parseNasLink(link, ORIGIN)).toEqual({ share: 'SAVINA', path: '01. HỢP ĐỒNG 2025/HĐ (bản 1) & #2+.pdf' });
  });

  it('gốc thư mục chia sẻ: không có path; tên thư mục chia sẻ có dấu cách', () => {
    const link = buildNasLink(`${ORIGIN}/`, { share: 'PHÒNG OM', path: '' });
    expect(link).toBe(`${ORIGIN}/modules/shared/nas?share=PH%C3%92NG%20OM`);
    expect(parseNasLink(link, ORIGIN)).toEqual({ share: 'PHÒNG OM', path: '' });
  });

  it('chỉ nhận liên kết cùng gốc ERP, đúng đường dẫn; chấp nhận đường dẫn tương đối, dấu "/" cuối, mã hoá kiểu cũ', () => {
    const path = nasLinkPath({ share: 'KINH DOANH', path: 'A/B' });
    expect(parseNasLink(path, ORIGIN)).toEqual({ share: 'KINH DOANH', path: 'A/B' });
    expect(parseNasLink(`${ORIGIN}/modules/shared/nas/?share=X&path=a%2Fb%2F`, ORIGIN)).toEqual({ share: 'X', path: 'a/b' });
    expect(parseNasLink(`https://khac.example.vn${path}`, ORIGIN)).toBeUndefined();
    expect(parseNasLink(`${ORIGIN}/modules/shared?share=X`, ORIGIN)).toBeUndefined();
    expect(parseNasLink(`${ORIGIN}/modules/shared/nasx?share=X`, ORIGIN)).toBeUndefined();
    expect(parseNasLink(`${ORIGIN}/modules/shared/nas`, ORIGIN)).toBeUndefined();
    expect(parseNasLink(`ftp://erp.example.vn/modules/shared/nas?share=X`)).toBeUndefined();
    expect(parseNasLink('javascript:alert(1)')).toBeUndefined();
  });

  it('chặn path traversal, "\\", ký tự điều khiển, mã hoá hỏng, quá dài', () => {
    for (const path of ['../KINH DOANH', 'a/../b', 'a/./b', 'a%5Cb', 'a%00b', 'a%0Ab']) {
      expect(parseNasLink(`${ORIGIN}/modules/shared/nas?share=SAVINA&path=${path}`, ORIGIN)).toBeUndefined();
    }
    expect(parseNasLink(`${ORIGIN}/modules/shared/nas?share=SAVINA&path=%E0%A4%A`, ORIGIN)).toBeUndefined();
    expect(parseNasLink(`${ORIGIN}/modules/shared/nas?share=..`, ORIGIN)).toBeUndefined();
    expect(parseNasLink(`${ORIGIN}/modules/shared/nas?share=a%2Fb`, ORIGIN)).toBeUndefined();
    expect(parseNasLink(`${ORIGIN}/modules/shared/nas?share=${'x'.repeat(256)}`, ORIGIN)).toBeUndefined();
    expect(parseNasLink(`${ORIGIN}/modules/shared/nas?share=S&path=${'a/'.repeat(2100)}`, ORIGIN)).toBeUndefined();
    expect(() => nasLinkPath({ share: 'S', path: '../x' })).toThrow();
    expect(() => nasLinkPath({ share: 'a/b', path: '' })).toThrow();
  });

  it('chuẩn hoá đường dẫn: bỏ "/" thừa, trống là gốc', () => {
    expect(normalizeNasLinkPath('/a//b/')).toBe('a/b');
    expect(normalizeNasLinkPath('')).toBe('');
    expect(normalizeNasLinkPath(null)).toBe('');
    expect(normalizeNasLinkPath('a'.repeat(256))).toBeUndefined();
  });

  it('dòng đường dẫn rút gọn cho thẻ', () => {
    expect(nasParentPath('A/B/c.pdf')).toBe('A/B');
    expect(nasParentPath('c.pdf')).toBe('');
    expect(nasLinkTrail('SAVINA', '01. HỢP ĐỒNG 2025')).toBe('SAVINA › 01. HỢP ĐỒNG 2025');
    expect(nasLinkTrail('SAVINA', '')).toBe('SAVINA');
    expect(nasLinkTrail('SAVINA', 'A/B/C/D')).toBe('SAVINA › … › C › D');
  });
});
