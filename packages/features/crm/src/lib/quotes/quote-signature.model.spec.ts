import { buildSignature, isSignatureEmpty, previewSignature, sameSignature, signatureSummary } from './quote-signature.model';

describe('thông tin liên hệ mặc định (một ô văn bản)', () => {
  it('rỗng hẳn là null; cắt khoảng trắng đầu cuối từng dòng, gộp dòng trống thừa', () => {
    expect(buildSignature('  \n ')).toEqual({ ok: true, signature: null });
    expect(isSignatureEmpty(' \n')).toBe(true);
    expect(buildSignature('  HỒ THỌ \n DEV \n\n\n\nĐT: 09 ')).toEqual({ ok: true, signature: 'HỒ THỌ\nDEV\n\nĐT: 09' });
  });

  it('báo lỗi tiếng Việt khi quá 1000 ký tự hoặc 10 dòng', () => {
    expect(buildSignature('a'.repeat(1001))).toMatchObject({ ok: false, error: expect.stringContaining('1000') });
    expect(buildSignature(Array.from({ length: 11 }, (_, i) => `d${i}`).join('\n'))).toMatchObject({ ok: false, error: expect.stringContaining('10 dòng') });
    expect(buildSignature(Array.from({ length: 10 }, (_, i) => `d${i}`).join('\n')).ok).toBe(true);
  });

  it('so sánh bỏ qua khoảng trắng thừa; tóm tắt là dòng đầu; bản xem trước', () => {
    expect(sameSignature('An \nKD', ' An\nKD ')).toBe(true);
    expect(sameSignature('An', 'An\nKD')).toBe(false);
    expect(signatureSummary('\n An\nKD')).toBe('An');
    expect(signatureSummary('')).toBe('');
    expect(previewSignature(undefined)).toBeNull();
    expect(previewSignature(' An ')).toBe('An');
  });
});
