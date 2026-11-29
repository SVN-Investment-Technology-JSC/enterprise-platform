import { isUuid } from './uuid.js';

describe('isUuid', () => {
  it('nhận uuid hợp lệ, không phân biệt hoa thường', () => {
    expect(isUuid('11111111-1111-4111-8111-111111111111')).toBe(true);
    expect(isUuid('ABCDEF12-1111-4111-8111-111111111111')).toBe(true);
  });

  it('từ chối chuỗi lạ và giá trị không phải chuỗi', () => {
    expect(isUuid('khong-phai-uuid')).toBe(false);
    expect(isUuid('')).toBe(false);
    expect(isUuid(undefined)).toBe(false);
    expect(isUuid(null)).toBe(false);
    expect(isUuid(123)).toBe(false);
  });
});
