import {
  applyLineColumnOrder,
  applyLineCells,
  applyLineColumns,
  decodeStoredLineExtras,
  encodeStoredLineExtras,
  normalizeSavedColumns,
  parseStoredSavedColumns,
  pruneLineCells,
  remapLineCells,
  savedColumnsToLineColumns,
} from './line-extras.js';
import { decodeStoredCustomFields, encodeStoredCustomFields } from './extra-fields.js';
import { normalizeSavedItems, parseStoredSavedItems } from './saved-items.js';

const COL = { id: 'abcd1234', label: 'Bảo hành', type: 'TEXT' as const, visible: true };

describe('cột thêm nhanh của bảng dòng hàng', () => {
  it('lưu rồi đọc lại đúng thứ tự, giữ ẩn/hiện, bỏ ô của dòng, cột không còn; khoá không lẫn vào trường tuỳ biến', () => {
    const columns = [COL, { id: 'zzzz0001', label: 'Tiền phụ', type: 'MONEY' as const, visible: false }];
    const stored = encodeStoredCustomFields({ f1: 'x' }, [], encodeStoredLineExtras(columns, { l1: { abcd1234: 'A', zzzz0001: 5 }, l2: {} }));
    expect(Object.keys(stored).sort()).toEqual(['c:abcd1234', 'c:zzzz0001', 'f1', 'v:l1']);
    expect(decodeStoredLineExtras(JSON.parse(JSON.stringify(stored)))).toEqual({ columns, values: { l1: { abcd1234: 'A', zzzz0001: 5 } }, hidden: [], order: [] });
    expect(decodeStoredCustomFields(stored)).toEqual({ customFields: { f1: 'x' }, extraFields: [] });
  });

  it('dữ liệu hỏng hoặc cũ không làm vỡ: bỏ qua mục sai, báo giá cũ không có cột', () => {
    expect(decodeStoredLineExtras(null)).toEqual({ columns: [], values: {}, hidden: [], order: [] });
    expect(decodeStoredLineExtras({ f1: 'x' })).toEqual({ columns: [], values: {}, hidden: [], order: [] });
    const raw = {
      'c:abcd1234': { label: 'Ghi chú', type: 'TEXT', order: 0 },
      'c:bad': { label: 'Sai mã', type: 'TEXT' },
      'c:efgh5678': { label: 'Sai kiểu', type: 'BOOLEAN' },
      'v:l1': { abcd1234: 5, nope: 'x' },
      'v:l2': 'hỏng',
      'v:__proto__': { abcd1234: 'x' },
    };
    expect(decodeStoredLineExtras(raw)).toEqual({ columns: [{ id: 'abcd1234', label: 'Ghi chú', type: 'TEXT', visible: true }], values: {}, hidden: [], order: [] });
  });

  it('cột chuẩn bị tắt: lưu ở h:cols, đọc lại đúng thứ tự khai báo, bỏ khoá lạ và trùng; không lẫn vào trường tuỳ biến', () => {
    const stored = encodeStoredCustomFields({}, [], encodeStoredLineExtras([], {}, ['vat', 'listPrice', 'vat', 'khong-co']));
    expect(stored).toEqual({ 'h:cols': ['listPrice', 'vat'] });
    expect(decodeStoredLineExtras(stored).hidden).toEqual(['listPrice', 'vat']);
    expect(decodeStoredCustomFields(stored)).toEqual({ customFields: {}, extraFields: [] });
    expect(decodeStoredLineExtras({ 'h:cols': 'hỏng' }).hidden).toEqual([]);
    expect(encodeStoredLineExtras([], {}, [])).toEqual({});
  });

  it('thứ tự cột: chỉ lưu khi khác mặc định (o:cols), đọc lại đầy đủ, mã lạ và trùng bị bỏ, cột thiếu thêm vào cuối', () => {
    const col = { id: 'abcd1234', label: 'Ghi chú', type: 'TEXT' as const, visible: true };
    expect(encodeStoredLineExtras([col], {}, [], [])).toEqual({ 'c:abcd1234': expect.anything() });
    const custom = ['std:material', 'abcd1234', 'std:lineNo', 'x', 'std:lineNo'];
    const stored = encodeStoredLineExtras([col], {}, [], custom);
    const order = stored['o:cols'] as string[];
    expect(order.slice(0, 3)).toEqual(['std:material', 'abcd1234', 'std:lineNo']);
    expect(order).toHaveLength(14);
    expect(decodeStoredLineExtras(JSON.parse(JSON.stringify(stored))).order).toEqual(order);
    expect(decodeStoredCustomFields(stored)).toEqual({ customFields: {}, extraFields: [] });
    expect(decodeStoredLineExtras({ 'o:cols': 'hỏng' }).order).toEqual([]);
    expect(applyLineColumnOrder([col], order, undefined)).toEqual(order);
    expect(applyLineColumnOrder([], order, null)[0]).toBe('std:lineNo');
    expect(() => applyLineColumnOrder([col], order, 'x')).toThrow(/Thứ tự cột/);
  });

  it('applyLineColumns: giữ khi không gửi, xoá khi null, sinh mã, kiểm tên và giới hạn', () => {
    expect(applyLineColumns([COL], undefined)).toEqual([COL]);
    expect(applyLineColumns([COL], null)).toEqual([]);
    const made = applyLineColumns([], [{ label: 'Ghi chú' }]);
    expect(made[0]).toMatchObject({ label: 'Ghi chú', type: 'TEXT', visible: true });
    expect(made[0].id).toMatch(/^[a-z0-9]{4,16}$/);
    expect(() => applyLineColumns([], [{ label: 'Số lượng' }])).toThrow(/cột có sẵn/);
    // Cột đã có tên trùng cột chuẩn từ trước (cấu hình thay đổi) không bị chặn khi giữ nguyên.
    expect(applyLineColumns([{ ...COL, label: 'VAT' }], [{ id: COL.id, label: 'VAT' }])[0].label).toBe('VAT');
    expect(() => applyLineColumns([], [{ id: 'ab', label: 'x' }])).toThrow(/Mã cột/);
    expect(() => applyLineColumns([], 'x')).toThrow(/không hợp lệ/);
  });

  it('applyLineCells: kiểu số, tiền, ngày, văn bản; xoá ô; lỗi dòng hoặc cột lạ', () => {
    const columns = applyLineColumns(
      [],
      ['TEXT', 'NUMBER', 'DATE', 'MONEY'].map((type, index) => ({ id: `col${index}xx`, label: `Cột ${type}`, type })),
    );
    const lines = new Set(['l1']);
    const set = (patch: unknown, current = {}) => applyLineCells(columns, lines, current, patch);
    expect(set({ l1: { col0xx: ' Văn bản ', col1xx: '12.5', col2xx: '2026-12-15', col3xx: 1_000_000 } })).toEqual({
      l1: { col0xx: 'Văn bản', col1xx: 12.5, col2xx: '2026-12-15', col3xx: 1_000_000 },
    });
    expect(set({ l1: { col0xx: null } }, { l1: { col0xx: 'A', col1xx: 2 } })).toEqual({ l1: { col1xx: 2 } });
    expect(() => set({ l1: { col1xx: 'abc' } })).toThrow(/số hợp lệ/);
    expect(() => set({ l1: { col1xx: 1e16 } })).toThrow(/số hợp lệ/);
    expect(() => set({ l1: { col2xx: '15/12/2026' } })).toThrow(/ngày/);
    expect(() => set({ l9: { col0xx: 'x' } })).toThrow(/tải lại/);
    expect(() => set({ l1: { khong: 'x' } })).toThrow(/tải lại/);
    expect(() => set({ l1: { col0xx: 'x'.repeat(1001) } })).toThrow(/tối đa 1000/);
    expect(set(undefined, { l1: { col0xx: 'A' } })).toEqual({ l1: { col0xx: 'A' } });
  });

  it('prune và remap', () => {
    expect(pruneLineCells([COL], new Set(['l1']), { l1: { abcd1234: 'A', other: 'x' }, l2: { abcd1234: 'B' } })).toEqual({ l1: { abcd1234: 'A' } });
    expect(remapLineCells({ l1: { abcd1234: 'A' }, l2: { abcd1234: 'B' } }, new Map([['l1', 'n1']]))).toEqual({ n1: { abcd1234: 'A' } });
  });
});

describe('cột và dòng tự do đã lưu của từng người', () => {
  it('cột: chuẩn hoá, trùng tên và quá 20 bị từ chối; đọc lại bỏ mục hỏng; báo giá mới lấy tối đa 10 cột hợp lệ', () => {
    expect(normalizeSavedColumns([{ label: ' Bảo  hành ', type: 'TEXT', junk: 1 }, { label: 'Ngày giao', type: 'DATE' }])).toEqual([
      { label: 'Bảo hành', type: 'TEXT' },
      { label: 'Ngày giao', type: 'DATE' },
    ]);
    expect(normalizeSavedColumns(undefined)).toEqual([]);
    expect(() => normalizeSavedColumns([{ label: 'A' }, { label: 'a' }])).toThrow(/trùng/);
    expect(() => normalizeSavedColumns(Array.from({ length: 21 }, (_, i) => ({ label: `C${i}` })))).toThrow(/tối đa 20/);
    expect(normalizeSavedColumns(Array.from({ length: 15 }, (_, i) => ({ label: `C${i}` })))).toHaveLength(15);
    expect(parseStoredSavedColumns([{ label: 'A', type: 'TEXT' }, { label: 'a', type: 'TEXT' }, { label: 'B', type: 'X' }, 5, null])).toEqual([{ label: 'A', type: 'TEXT' }]);
    const many = Array.from({ length: 15 }, (_, i) => ({ label: `C${i}`, type: 'TEXT' as const }));
    expect(savedColumnsToLineColumns([{ label: 'Đơn giá', type: 'TEXT' }, ...many])).toHaveLength(10);
  });

  it('dòng tự do đã nhớ: kiểm tên, đơn vị, giá; trùng tên và đơn vị thì giữ mục sau', () => {
    const items = normalizeSavedItems([
      { name: 'Công lắp đặt', unit: 'Gói', unitPrice: 1_000_000, vatRate: 8 },
      { name: ' công  lắp đặt ', unit: 'gói', unitPrice: 2_000_000, vatRate: null },
    ]);
    expect(items).toEqual([{ name: 'công lắp đặt', unit: 'gói', unitPrice: 2_000_000, vatRate: null }]);
    expect(() => normalizeSavedItems([{ name: 'A', unit: '', unitPrice: 1 }])).toThrow(/hợp lệ/);
    expect(() => normalizeSavedItems([{ name: 'A', unit: 'x', unitPrice: -1 }])).toThrow(/hợp lệ/);
    expect(parseStoredSavedItems([{ name: 'A', unit: 'x', unitPrice: 1, vatRate: 500 }, { name: '' }])).toEqual([{ name: 'A', unit: 'x', unitPrice: 1, vatRate: null }]);
  });
});
