import { QUOTE_SIGNATURE_KEY } from '@enterprise-platform/contracts-crm';
import { decodeStoredCustomFields, encodeStoredCustomFields } from './extra-fields.js';
import { normalizeSignature, parseStoredSignature, quoteSignatureSettingKey } from './quote-signature.js';

describe('chữ ký báo giá', () => {
  it('chuẩn hoá: cắt khoảng trắng, gộp khoảng trắng, bỏ dòng trống', () => {
    expect(normalizeSignature({ name: '  Nguyễn  Văn   An ', title: 'Kinh doanh', phone: ' 0912 345 678', email: 'an@x.vn', lines: [' Zalo: 0912 ', '', '  '] })).toEqual({
      name: 'Nguyễn Văn An',
      title: 'Kinh doanh',
      phone: '0912 345 678',
      email: 'an@x.vn',
      lines: ['Zalo: 0912'],
    });
  });

  it('không có hoặc rỗng hẳn thì là null', () => {
    expect(normalizeSignature(undefined)).toBeNull();
    expect(normalizeSignature(null)).toBeNull();
    expect(normalizeSignature({})).toBeNull();
    expect(normalizeSignature({ name: '   ', lines: [''] })).toBeNull();
  });

  it('giới hạn độ dài và số dòng; kiểu sai bị chặn', () => {
    expect(() => normalizeSignature({ name: 'a'.repeat(101) })).toThrow(/tối đa 100/);
    expect(() => normalizeSignature({ phone: '1'.repeat(31) })).toThrow(/tối đa 30/);
    expect(() => normalizeSignature({ lines: ['a'.repeat(201)] })).toThrow(/tối đa 200/);
    expect(() => normalizeSignature({ lines: ['1', '2', '3', '4', '5', '6'] })).toThrow(/tối đa 5/);
    expect(normalizeSignature({ lines: ['1', '2', '3', '4', '5'] })?.lines).toHaveLength(5);
    expect(() => normalizeSignature({ name: 5 })).toThrow(/văn bản/);
    expect(() => normalizeSignature('x')).toThrow(/không hợp lệ/);
    expect(() => normalizeSignature({ lines: 'x' })).toThrow(/không hợp lệ/);
  });

  it('ký tự điều khiển (kể cả \\u0000) bị thay, không lọt vào JSONB; thẻ HTML giữ làm chữ', () => {
    const signature = normalizeSignature({ name: 'An\u0000\nB', lines: ['<b>x</b>\u0007'] });
    expect(signature?.name).toBe('An B');
    expect(signature?.lines).toEqual(['<b>x</b>']);
  });

  it('đọc lại bản lưu: dữ liệu hỏng coi như không có', () => {
    expect(parseStoredSignature(null)).toBeNull();
    expect(parseStoredSignature('x')).toBeNull();
    expect(parseStoredSignature({ name: 5, lines: 'x' })).toBeNull();
    expect(parseStoredSignature({ name: 'An', lines: ['a', 3] })).toEqual({ name: 'An', title: '', phone: '', email: '', lines: ['a'] });
  });

  it('khoá lưu theo từng người', () => {
    expect(quoteSignatureSettingKey('abc')).toBe('quote.signature.abc');
  });

  it('chụp vào custom_fields cùng trường khác và tách ra khi đọc, không lẫn vào customFields', () => {
    const signature = { name: 'An', title: '', phone: '', email: '', lines: [] };
    const stored = encodeStoredCustomFields({ d1: 'x' }, [], signature);
    expect(stored[QUOTE_SIGNATURE_KEY]).toEqual(signature);
    const decoded = decodeStoredCustomFields(stored);
    expect(decoded.signature).toEqual(signature);
    expect(decoded.customFields).toEqual({ d1: 'x' });
    expect(decodeStoredCustomFields({}).signature).toBeNull();
  });
});
