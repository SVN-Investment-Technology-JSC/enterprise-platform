import { assetStatusEquivalents, isOperatingStatus, normalizeAssetStatus } from './asset-status.js';

describe('chuẩn hoá trạng thái thiết bị', () => {
  it('ánh xạ nhãn tiếng Việt (có/không dấu, hoa thường) về enum', () => {
    expect(normalizeAssetStatus('Đang vận hành')).toBe('OPERATING');
    expect(normalizeAssetStatus('  Dang van hanh ')).toBe('OPERATING');
    expect(normalizeAssetStatus('ĐANG VẬN HÀNH')).toBe('OPERATING');
    expect(normalizeAssetStatus('Đang dừng')).toBe('STOPPED');
    expect(normalizeAssetStatus('Đang bảo trì')).toBe('MAINTENANCE');
    expect(normalizeAssetStatus('Đã thanh lý')).toBe('DISPOSED');
    expect(normalizeAssetStatus('operating')).toBe('OPERATING');
  });

  it('trống thì undefined, giá trị lạ giữ nguyên', () => {
    expect(normalizeAssetStatus(undefined)).toBeUndefined();
    expect(normalizeAssetStatus(null)).toBeUndefined();
    expect(normalizeAssetStatus('  ')).toBeUndefined();
    expect(normalizeAssetStatus('Chờ nghiệm thu')).toBe('Chờ nghiệm thu');
  });

  it('thiết bị đang vận hành gồm cả trạng thái tiếng Việt và để trống', () => {
    expect(isOperatingStatus('Đang vận hành')).toBe(true);
    expect(isOperatingStatus(undefined)).toBe(true);
    expect(isOperatingStatus('Đang dừng')).toBe(false);
    expect(isOperatingStatus('DISPOSED')).toBe(false);
  });

  it('danh sách tương đương dùng cho SQL gồm enum và nhãn tiếng Việt, không lẫn trạng thái khác', () => {
    const operating = assetStatusEquivalents('OPERATING');
    expect(operating).toEqual(expect.arrayContaining(['OPERATING', 'Đang vận hành']));
    expect(operating).not.toContain('STOPPED');
    expect(operating).not.toContain('Đang dừng');
    expect(assetStatusEquivalents('DISPOSED')).toEqual(expect.arrayContaining(['DISPOSED', 'Đã thanh lý']));
  });
});
