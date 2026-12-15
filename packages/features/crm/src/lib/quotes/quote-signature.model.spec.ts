import { buildSignature, EMPTY_SIGNATURE_STATE, isSignatureStateEmpty, previewSignature, sameSignature, signatureStateOf, signatureSummary } from './quote-signature.model';

describe('chữ ký báo giá (model)', () => {
  it('đổi qua lại giữa chữ ký lưu và ô nhập', () => {
    const state = signatureStateOf({ name: 'An', title: 'KD', phone: '09', email: 'a@x', lines: ['Zalo', 'Địa chỉ'] });
    expect(state.lines).toBe('Zalo\nĐịa chỉ');
    expect(signatureStateOf(null)).toEqual(EMPTY_SIGNATURE_STATE);
    expect(buildSignature(state)).toEqual({ ok: true, signature: { name: 'An', title: 'KD', phone: '09', email: 'a@x', lines: ['Zalo', 'Địa chỉ'] } });
  });

  it('rỗng hẳn là null; bỏ dòng trống và khoảng trắng', () => {
    expect(buildSignature(EMPTY_SIGNATURE_STATE)).toEqual({ ok: true, signature: null });
    expect(isSignatureStateEmpty({ ...EMPTY_SIGNATURE_STATE, lines: ' \n ' })).toBe(true);
    expect(buildSignature({ ...EMPTY_SIGNATURE_STATE, name: ' An ', lines: '\n x \n\n' })).toMatchObject({ ok: true, signature: { name: 'An', lines: ['x'] } });
  });

  it('báo lỗi tiếng Việt khi quá giới hạn', () => {
    expect(buildSignature({ ...EMPTY_SIGNATURE_STATE, name: 'a'.repeat(101) })).toMatchObject({ ok: false, error: expect.stringContaining('Họ tên') });
    expect(buildSignature({ ...EMPTY_SIGNATURE_STATE, lines: '1\n2\n3\n4\n5\n6' })).toMatchObject({ ok: false, error: expect.stringContaining('tối đa 5') });
    expect(buildSignature({ ...EMPTY_SIGNATURE_STATE, lines: 'a'.repeat(201) })).toMatchObject({ ok: false });
  });

  it('so sánh bỏ qua khoảng trắng; tóm tắt; bản xem trước', () => {
    expect(sameSignature({ ...EMPTY_SIGNATURE_STATE, name: 'An ' }, { ...EMPTY_SIGNATURE_STATE, name: 'An' })).toBe(true);
    expect(sameSignature({ ...EMPTY_SIGNATURE_STATE, lines: 'a\nb' }, { ...EMPTY_SIGNATURE_STATE, lines: 'a' })).toBe(false);
    expect(signatureSummary(EMPTY_SIGNATURE_STATE)).toBe('Chưa có chữ ký');
    expect(signatureSummary({ ...EMPTY_SIGNATURE_STATE, name: 'An', title: 'KD', phone: '09' })).toBe('An · KD · 09');
    expect(previewSignature(undefined)).toBeNull();
    expect(previewSignature({ ...EMPTY_SIGNATURE_STATE, name: 'An' })).toEqual({ name: 'An', title: '', phone: '', email: '', lines: [] });
  });
});
