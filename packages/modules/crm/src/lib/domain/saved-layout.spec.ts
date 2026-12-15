import { normalizeSavedLayout, parseStoredSavedLayout, savedLayoutToQuote } from './saved-layout.js';

describe('bố cục cột đã lưu của từng người', () => {
  it('chuẩn hoá: cột bắt buộc luôn hiện, cột chuẩn không lặp, cột thêm nhanh theo luật tên; khoá lạ, mục sai bị 400', () => {
    const items = normalizeSavedLayout([
      { kind: 'std', key: 'material', visible: false },
      { kind: 'col', label: ' Bảo  hành ', type: 'TEXT', visible: true },
      { kind: 'std', key: 'vat', visible: false },
    ]);
    expect(items).toEqual([
      { kind: 'std', key: 'material', visible: true },
      { kind: 'col', label: 'Bảo hành', type: 'TEXT', visible: true },
      { kind: 'std', key: 'vat', visible: false },
    ]);
    expect(normalizeSavedLayout(null)).toEqual([]);
    expect(() => normalizeSavedLayout([{ kind: 'std', key: 'khong-co', visible: true }])).toThrow(/không hợp lệ/);
    expect(() => normalizeSavedLayout([{ kind: 'std', key: 'vat' }, { kind: 'std', key: 'vat' }])).toThrow(/lặp/);
    expect(() => normalizeSavedLayout([{ kind: 'col', label: 'Đơn giá', type: 'TEXT' }])).toThrow(/cột có sẵn/);
    expect(() => normalizeSavedLayout([{ kind: 'col', label: 'A' }, { kind: 'col', label: 'a' }])).toThrow(/trùng/);
    expect(() => normalizeSavedLayout('x')).toThrow(/không hợp lệ/);
    expect(() => normalizeSavedLayout(Array.from({ length: 41 }, () => ({})))).toThrow(/tối đa/);
  });

  it('đọc lại bỏ mục hỏng, trùng; không ném lỗi', () => {
    expect(parseStoredSavedLayout([{ kind: 'std', key: 'vat', visible: false }, { kind: 'std', key: 'vat' }, { kind: 'x' }, 5, { kind: 'col', label: 'A', type: 'Z' }])).toEqual([
      { kind: 'std', key: 'vat', visible: false },
    ]);
    expect(parseStoredSavedLayout('hỏng')).toEqual([]);
  });

  it('áp cho báo giá mới: thứ tự đúng, cột thêm nhanh có id, cột chuẩn tắt, cột ẩn; mục không hợp lệ bị bỏ', () => {
    const applied = savedLayoutToQuote([
      { kind: 'std', key: 'lineNo', visible: true },
      { kind: 'col', label: 'Bảo hành', type: 'TEXT', visible: false },
      { kind: 'std', key: 'material', visible: true },
      { kind: 'std', key: 'vat', visible: false },
      { kind: 'col', label: 'Đơn giá', type: 'TEXT', visible: true },
    ]);
    expect(applied.columns).toHaveLength(1);
    expect(applied.columns[0]).toMatchObject({ label: 'Bảo hành', visible: false });
    expect(applied.order).toEqual(['std:lineNo', applied.columns[0].id, 'std:material', 'std:vat']);
    expect(applied.hidden).toEqual(['vat']);
  });
});
