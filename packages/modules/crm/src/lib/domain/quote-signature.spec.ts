import { QUOTE_SIGNATURE_KEY } from '@enterprise-platform/contracts-crm';
import { decodeStoredCustomFields, encodeStoredCustomFields } from './extra-fields.js';
import { normalizeSignature, parseStoredSignature, quoteSignatureSettingKey } from './quote-signature.js';

describe('chữ ký báo giá (một ô văn bản)', () => {
  it('chuẩn hoá: xuống dòng, khoảng trắng cuối dòng, dòng trống đầu cuối và liền nhau', () => {
    expect(normalizeSignature('\r\n  HỒ THỌ  \r\nDEV\t\n\n\n\nĐiện thoại: 0912 \n')).toBe('HỒ THỌ\nDEV\n\nĐiện thoại: 0912');
  });

  it('không có hoặc rỗng hẳn thì là null', () => {
    expect(normalizeSignature(undefined)).toBeNull();
    expect(normalizeSignature(null)).toBeNull();
    expect(normalizeSignature('')).toBeNull();
    expect(normalizeSignature(' \n \n')).toBeNull();
    expect(normalizeSignature({})).toBeNull();
  });

  it('giới hạn 1000 ký tự và 10 dòng; kiểu sai bị chặn', () => {
    expect(normalizeSignature('a'.repeat(1000))).toHaveLength(1000);
    expect(() => normalizeSignature('a'.repeat(1001))).toThrow(/1000 ký tự/);
    expect(normalizeSignature(Array.from({ length: 10 }, (_, i) => `d${i}`).join('\n'))).not.toBeNull();
    expect(() => normalizeSignature(Array.from({ length: 11 }, (_, i) => `d${i}`).join('\n'))).toThrow(/10 dòng/);
    expect(() => normalizeSignature(5)).toThrow(/không hợp lệ/);
    expect(() => normalizeSignature(['x'])).toThrow(/không hợp lệ/);
    try {
      normalizeSignature('a'.repeat(1001));
    } catch (error) {
      expect(error).toMatchObject({ code: 'SIGNATURE_INVALID' });
    }
  });

  it('ký tự điều khiển (kể cả \\u0000) bị thay, không lọt vào JSONB; thẻ HTML giữ làm chữ', () => {
    const value = normalizeSignature('An\u0000B\u0007\n<b>x</b>');
    expect(value).toBe('An B\n<b>x</b>');
    expect(value).not.toMatch(/\u0000|\u0007/);
  });

  it('tương thích ngược: dạng đối tượng cũ được đổi thành văn bản nhiều dòng (gửi lên hoặc đọc lại)', () => {
    const legacy = { name: 'Nguyễn Văn An', title: 'Trưởng phòng KD', phone: '0912 345 678', email: 'an@x.vn', lines: ['Zalo: 0912', ''] };
    const text = 'Nguyễn Văn An\nTrưởng phòng KD\nĐiện thoại: 0912 345 678\nEmail: an@x.vn\nZalo: 0912';
    expect(parseStoredSignature(legacy)).toBe(text);
    expect(normalizeSignature(legacy)).toBe(text);
    expect(parseStoredSignature({ name: 'An' })).toBe('An');
  });

  it('đọc lại bản lưu: dữ liệu hỏng coi như không có', () => {
    expect(parseStoredSignature(null)).toBeNull();
    expect(parseStoredSignature(5)).toBeNull();
    expect(parseStoredSignature([])).toBeNull();
    expect(parseStoredSignature({ name: 5, lines: 'x' })).toBeNull();
    expect(parseStoredSignature('  ')).toBeNull();
    expect(parseStoredSignature('HỒ THỌ\nDEV')).toBe('HỒ THỌ\nDEV');
  });

  it('khoá lưu theo từng người', () => {
    expect(quoteSignatureSettingKey('abc')).toBe('quote.signature.abc');
  });

  it('chụp vào custom_fields cùng trường khác và tách ra khi đọc, kể cả bản cũ dạng đối tượng', () => {
    const stored = encodeStoredCustomFields({ d1: 'x' }, [], 'HỒ THỌ\nDEV');
    expect(stored[QUOTE_SIGNATURE_KEY]).toBe('HỒ THỌ\nDEV');
    const decoded = decodeStoredCustomFields(stored);
    expect(decoded.signature).toBe('HỒ THỌ\nDEV');
    expect(decoded.customFields).toEqual({ d1: 'x' });
    expect(decodeStoredCustomFields({}).signature).toBeNull();
    expect(decodeStoredCustomFields({ [QUOTE_SIGNATURE_KEY]: { name: 'An', title: 'KD', phone: '', email: '', lines: [] } }).signature).toBe('An\nKD');
  });
});
