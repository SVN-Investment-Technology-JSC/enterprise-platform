import { newUuid } from './hrm-uuid';

describe('newUuid', () => {
  const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it('trả UUID v4 hợp lệ', () => {
    expect(newUuid()).toMatch(V4);
  });

  it('vẫn dùng được khi trình duyệt không có crypto.randomUUID (HTTP qua IP LAN)', () => {
    const original = crypto.randomUUID;
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      const a = newUuid();
      expect(a).toMatch(V4);
      expect(newUuid()).not.toBe(a);
    } finally {
      Object.defineProperty(crypto, 'randomUUID', { value: original, configurable: true });
    }
  });
});
