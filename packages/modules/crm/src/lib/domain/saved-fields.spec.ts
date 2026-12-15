import type { CustomFieldDefinition } from '@enterprise-platform/contracts-crm';
import { decodeStoredCustomFields } from './extra-fields.js';
import { normalizeSavedFields, parseStoredSavedFields, quoteSavedFieldsSettingKey, savedFieldsToExtras } from './saved-fields.js';

const definition = (name: string, active = true): CustomFieldDefinition => ({ id: 'd-' + name, entityType: 'quote', name, fieldType: 'TEXT', options: [], required: false, sortOrder: 0, active });

describe('trường đã lưu của từng người', () => {
  it('khoá lưu theo từng người', () => {
    expect(quoteSavedFieldsSettingKey('abc')).toBe('quote.saved-fields.abc');
  });

  it('chuẩn hoá: cắt khoảng trắng, giữ thứ tự, bỏ mã dòng, mặc định kiểu văn bản', () => {
    expect(normalizeSavedFields([{ label: ' Bảo   hành ', value: ' 12 tháng ' }, { id: 'aaaa1111', label: 'Số lượng', type: 'NUMBER', value: '5' }])).toEqual([
      { label: 'Bảo hành', type: 'TEXT', value: '12 tháng' },
      { label: 'Số lượng', type: 'NUMBER', value: 5 },
    ]);
    expect(normalizeSavedFields(null)).toEqual([]);
    expect(normalizeSavedFields(undefined)).toEqual([]);
  });

  it('giới hạn 20 mục (SAVED_FIELD_LIMIT), nhãn ≤ 100, giá trị ≤ 1000, nhãn trùng bị chặn, kiểu sai bị chặn', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `T${i}`, value: 'x' }));
    expect(normalizeSavedFields(many(20))).toHaveLength(20);
    expect(() => normalizeSavedFields(many(21))).toThrow(/tối đa 20/);
    try {
      normalizeSavedFields(many(21));
    } catch (error) {
      expect(error).toMatchObject({ code: 'SAVED_FIELD_LIMIT' });
    }
    expect(() => normalizeSavedFields([{ label: 'a'.repeat(101) }])).toThrow(/100 ký tự/);
    expect(() => normalizeSavedFields([{ label: 'a', value: 'x'.repeat(1001) }])).toThrow(/1000 ký tự/);
    expect(() => normalizeSavedFields([{ label: 'A' }, { label: 'a' }])).toThrow(/bị trùng/);
    expect(() => normalizeSavedFields([{ label: 'a', type: 'KHAC' }])).toThrow(/Kiểu/);
    expect(() => normalizeSavedFields('x')).toThrow(/không hợp lệ/);
  });

  it('đọc lại: bỏ mục hỏng và trùng nhãn, cắt quá 20, không bao giờ ném lỗi', () => {
    expect(parseStoredSavedFields(null)).toEqual([]);
    expect(parseStoredSavedFields({ label: 'x' })).toEqual([]);
    expect(parseStoredSavedFields([{ label: 'A', type: 'NUMBER', value: 1 }, { label: 'a', value: 'dup' }, 5, { label: '', value: 'x' }, { label: 'B', value: [] }, { label: 'C', type: 'LẠ', value: 'x' }])).toEqual([
      { label: 'A', type: 'NUMBER', value: 1 },
      { label: 'C', type: 'TEXT', value: 'x' },
    ]);
    expect(parseStoredSavedFields(Array.from({ length: 30 }, (_, i) => ({ label: `T${i}`, value: 'x' })))).toHaveLength(20);
  });

  it('thành trường thêm nhanh (văn bản) cho báo giá mới, kể cả tên trùng trường cấu hình sẵn; mục kiểu số cũ thành chữ', () => {
    const extras = savedFieldsToExtras([definition('Điều khoản')], [
      { label: 'Điều khoản', type: 'TEXT', value: 'a' },
      { label: 'Số cũ', type: 'NUMBER', value: 5 },
      { label: 'Bảo hành', type: 'TEXT', value: '12 tháng' },
    ]);
    expect(extras.map((field) => [field.label, field.type, field.value])).toEqual([
      ['Điều khoản', 'TEXT', 'a'],
      ['Số cũ', 'TEXT', '5'],
      ['Bảo hành', 'TEXT', '12 tháng'],
    ]);
    expect(extras[0].id).toMatch(/^[a-z0-9]{4,16}$/);
  });

  it('chữ ký cũ (khoá s:) trong custom_fields bị bỏ qua khi đọc, không thành trường tuỳ biến', () => {
    const decoded = decodeStoredCustomFields({ 's:signature': 'HỒ THỌ\nDEV', 'def-1': 'x' });
    expect(decoded.customFields).toEqual({ 'def-1': 'x' });
    expect(decoded.extraFields).toEqual([]);
  });
});
