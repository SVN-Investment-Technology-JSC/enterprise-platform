import {
  NEAR_MIN_FACTOR,
  normalizeScannedCode,
  qrContentForCode,
  stockLevelStatus,
  stockShortage,
  suggestedOrderQuantity,
} from './contracts-inventory-insight.js';

describe('trạng thái tồn so với định mức', () => {
  it('chưa đặt tối thiểu thì không có ngưỡng', () => {
    expect(stockLevelStatus(0, 0)).toBe('NO_NORM');
    expect(stockLevelStatus(50, 0)).toBe('NO_NORM');
  });

  it('hết hàng khi khả dụng ≤ 0 và có định mức', () => {
    expect(stockLevelStatus(0, 10)).toBe('OUT');
    expect(stockLevelStatus(-2, 10)).toBe('OUT');
  });

  it('dưới tối thiểu khi khả dụng < tối thiểu (khớp điều kiện cảnh báo lowStock)', () => {
    expect(stockLevelStatus(9.999, 10)).toBe('BELOW_MIN');
    expect(stockLevelStatus(1, 10)).toBe('BELOW_MIN');
  });

  it('sắp hết từ đúng mức tối thiểu tới 120% tối thiểu', () => {
    expect(stockLevelStatus(10, 10)).toBe('NEAR_MIN');
    expect(stockLevelStatus(10 * NEAR_MIN_FACTOR, 10)).toBe('NEAR_MIN');
    expect(stockLevelStatus(12.001, 10)).toBe('OK');
  });

  it('đủ khi trên 120% tối thiểu', () => {
    expect(stockLevelStatus(100, 10)).toBe('OK');
  });
});

describe('số còn thiếu', () => {
  it('tối thiểu − khả dụng nếu dương, không thì 0', () => {
    expect(stockShortage(3, 10)).toBe(7);
    expect(stockShortage(10, 10)).toBe(0);
    expect(stockShortage(20, 10)).toBe(0);
    expect(stockShortage(-1, 10)).toBe(11);
  });

  it('không có định mức thì không thiếu', () => {
    expect(stockShortage(0, 0)).toBe(0);
  });
});

describe('đề xuất nhập', () => {
  it('có tối đa: đưa về mức tối đa', () => {
    expect(suggestedOrderQuantity(3, 10, 50)).toBe(47);
    expect(suggestedOrderQuantity(0, 10, 50)).toBe(50);
  });

  it('không có tối đa: 2 × tối thiểu − khả dụng', () => {
    expect(suggestedOrderQuantity(3, 10, 0)).toBe(17);
    expect(suggestedOrderQuantity(0, 10, 0)).toBe(20);
  });

  it('tối đa nhỏ hơn tối thiểu (dữ liệu lệch) thì bỏ qua tối đa', () => {
    expect(suggestedOrderQuantity(3, 10, 5)).toBe(17);
  });

  it('sắp hết cũng được đề xuất; đủ hoặc chưa có định mức thì không', () => {
    expect(suggestedOrderQuantity(11, 10, 50)).toBe(39);
    expect(suggestedOrderQuantity(100, 10, 50)).toBe(0);
    expect(suggestedOrderQuantity(0, 0, 0)).toBe(0);
  });

  it('khả dụng âm tính như 0 và làm tròn 3 chữ số thập phân', () => {
    expect(suggestedOrderQuantity(-5, 10, 50)).toBe(50);
    expect(suggestedOrderQuantity(0.1234, 1, 0)).toBe(1.877);
  });
});

describe('nội dung mã QR và chuỗi quét', () => {
  it('QR chính là mã thuần', () => {
    expect(qrContentForCode(' AST-MBA-KHO-01 ')).toBe('AST-MBA-KHO-01');
  });

  it('bỏ ký tự điều khiển của máy quét USB', () => {
    expect(normalizeScannedCode('VT-001\r\n')).toBe('VT-001');
    expect(normalizeScannedCode('  VT-001  ')).toBe('VT-001');
  });

  it('lấy mã từ liên kết quét', () => {
    expect(normalizeScannedCode('https://erp.example/modules/inventory#stock/scan/AST%20A-1')).toBe('AST A-1');
    expect(normalizeScannedCode('#stock/scan/VT-9')).toBe('VT-9');
  });

  it('chuỗi rỗng giữ rỗng', () => {
    expect(normalizeScannedCode('  \n')).toBe('');
  });
});
