import type { CrmCatalogMaterial } from '@enterprise-platform/contracts-crm';
import {
  addLinesLabel,
  buildLines,
  describeLineErrors,
  duplicatePicks,
  hasNoWarehousePrice,
  lineErrorsByMaterial,
  lineErrorsHint,
  lineErrorsOf,
  parseQuantity,
  setPicked,
  setPickedOverridePrice,
  setPickedOverrideVat,
  vatPlaceholder,
  setPickedQuantity,
  type PickedMap,
} from './quote-line-picker.model';

const material = (id: string): CrmCatalogMaterial =>
  ({ id, code: `MH-${id}`, name: `Mặt hàng ${id}`, unit: 'Cái', category: null, kind: 'STOCK', avgCost: 1, totalAvailable: 5 }) as CrmCatalogMaterial;
const [a, b, c] = ['a', 'b', 'c'].map(material);
const empty: PickedMap = new Map();

describe('chọn nhiều mặt hàng (TC-FB-01..04)', () => {
  it('TC-FB-01: chọn 3 mặt hàng, nhãn nút hiện đúng số dòng', () => {
    const picked = setPicked(empty, [a, b, c], true);
    expect(picked.size).toBe(3);
    expect(addLinesLabel(picked.size)).toBe('Thêm 3 dòng');
    expect(addLinesLabel(0)).toBe('Thêm dòng');
    expect(addLinesLabel(2, true)).toBe('Vẫn thêm 2 dòng');
  });

  it('TC-FB-02: giữ tập đã chọn khi danh sách tìm kiếm đổi; bỏ chọn một mặt hàng không ảnh hưởng mặt hàng khác', () => {
    let picked = setPicked(empty, [a], true);
    picked = setPickedQuantity(picked, 'a', '7');
    // Kết quả tìm mới chỉ có b; a không còn trong bảng nhưng vẫn được chọn, giữ số lượng.
    picked = setPicked(picked, [b], true);
    expect([...picked.keys()]).toEqual(['a', 'b']);
    expect(picked.get('a')?.quantity).toBe('7');
    // Chọn lại a khi nó quay về bảng không đặt lại số lượng.
    expect(setPicked(picked, [a], true).get('a')?.quantity).toBe('7');
    expect([...setPicked(picked, [b], false).keys()]).toEqual(['a']);
  });

  it('TC-FB-03: mỗi mặt hàng có số lượng riêng, mặc định 1', () => {
    let picked = setPicked(empty, [a, b], true);
    expect(picked.get('a')?.quantity).toBe('1');
    picked = setPickedQuantity(setPickedQuantity(picked, 'a', '2'), 'b', '5');
    expect(buildLines(picked)).toEqual({
      ok: true,
      lines: [
        { materialId: 'a', quantity: 2 },
        { materialId: 'b', quantity: 5 },
      ],
    });
  });

  it.each(['0', '-1', '', 'abc'])('TC-FB-03: số lượng "%s" không hợp lệ thì không dựng dòng nào', (text) => {
    const picked = setPickedQuantity(setPicked(empty, [a, b], true), 'b', text);
    expect(buildLines(picked)).toEqual({ ok: false, error: 'Số lượng phải lớn hơn 0.', invalidIds: ['b'] });
  });

  it('C4.10: đơn giá ghi đè (mặt hàng chưa nhập giá ở Kho) gửi kèm dòng; sai thì báo lỗi', () => {
    const picked = setPickedOverridePrice(setPicked(empty, [a, b], true), 'b', '12.500');
    expect(buildLines(picked)).toEqual({
      ok: true,
      lines: [
        { materialId: 'a', quantity: 1 },
        { materialId: 'b', quantity: 1, overrideUnitPrice: 12500 },
      ],
    });
    expect(buildLines(setPickedOverridePrice(picked, 'b', '-1'))).toEqual({ ok: false, error: 'Đơn giá ghi đè phải là số không âm.', invalidIds: ['b'] });
  });

  it('thuế suất sửa tay "8,5" gửi overrideVatRate 8.5; sai thì báo lỗi; mẫu thuế theo tổng đơn thì không gửi', () => {
    const picked = setPickedOverrideVat(setPicked(empty, [a, b], true), 'b', '8,5');
    expect(buildLines(picked)).toEqual({
      ok: true,
      lines: [
        { materialId: 'a', quantity: 1 },
        { materialId: 'b', quantity: 1, overrideVatRate: 8.5 },
      ],
    });
    for (const bad of ['abc', '101', '8,555']) {
      expect(buildLines(setPickedOverrideVat(picked, 'b', bad))).toMatchObject({ ok: false, invalidIds: ['b'] });
    }
    expect(buildLines(picked, { taxByOrder: true })).toEqual({
      ok: true,
      lines: [
        { materialId: 'a', quantity: 1 },
        { materialId: 'b', quantity: 1 },
      ],
    });
  });

  it('gợi ý ô thuế suất: thuế suất Kho (rỗng là 10%), chưa có thông tin thì "Theo bảng giá"', () => {
    expect(vatPlaceholder({ vatRate: 8 })).toBe('Kho: 8%');
    expect(vatPlaceholder({ vatRate: null })).toBe('Kho: 10%');
    expect(vatPlaceholder({})).toBe('Theo bảng giá');
  });

  it('chưa chọn gì thì báo chọn ít nhất một mặt hàng', () => {
    expect(buildLines(empty)).toMatchObject({ ok: false, error: 'Vui lòng chọn ít nhất một mặt hàng.' });
  });

  it('TC-FB-04: nhận ra mặt hàng đã có trong báo giá', () => {
    const picked = setPicked(empty, [a, b], true);
    expect(duplicatePicks(picked, new Set(['b', 'z'])).map((entry) => entry.material.id)).toEqual(['b']);
    expect(duplicatePicks(picked, new Set())).toEqual([]);
  });

  it('lỗi theo dòng từ API được đọc và gắn mã mặt hàng', () => {
    const picked = setPicked(empty, [a, b, c], true);
    const cause = { statusCode: 400, code: 'LINES_INVALID', errors: [{ line: 2, materialId: 'b', code: 'PRICE_NOT_FOUND', message: 'Chưa có giá bán.' }] };
    expect(describeLineErrors(lineErrorsOf(cause), picked)).toEqual(['Dòng 2 (MH-b): Chưa có giá bán.']);
    expect(lineErrorsOf({ message: 'x' })).toEqual([]);
    expect(lineErrorsOf(undefined)).toEqual([]);
  });
});

describe('đánh dấu lỗi theo mặt hàng', () => {
  it('gắn câu lỗi vào đúng mặt hàng theo materialId, hoặc theo thứ tự dòng khi server không trả materialId', () => {
    const picked = setPicked(empty, [a, b, c], true);
    const byId = lineErrorsByMaterial([{ line: 3, materialId: 'b', code: 'PRICE_NOT_FOUND', message: 'Thiếu giá b' }], picked);
    expect([...byId]).toEqual([['b', 'Thiếu giá b']]);
    const byLine = lineErrorsByMaterial([{ line: 3, materialId: null, code: 'PRICE_NOT_FOUND', message: 'Thiếu giá c' }], picked);
    expect([...byLine]).toEqual([['c', 'Thiếu giá c']]);
    expect(lineErrorsByMaterial([{ line: 9, materialId: null, code: 'X', message: 'ngoài phạm vi' }], picked).size).toBe(0);
  });

  it('chỉ mặt hàng Kho khai giá rỗng (null) mới bị nhắc "chưa có giá"; undefined là chưa rõ', () => {
    expect(hasNoWarehousePrice({ salePrice: null })).toBe(true);
    expect(hasNoWarehousePrice({ salePrice: 0 })).toBe(false);
    expect(hasNoWarehousePrice({})).toBe(false);
  });
});

describe('gợi ý khi thiếu giá bán', () => {
  it('có PRICE_NOT_FOUND thì gợi ý thêm dòng giá; lỗi khác thì không', () => {
    const missing = [{ line: 1, materialId: 'a', code: 'PRICE_NOT_FOUND', message: 'x' }];
    expect(lineErrorsHint(missing)).toContain('Cài đặt > Bảng giá');
    expect(lineErrorsHint(missing)).toContain('Đơn giá ghi đè');
    expect(lineErrorsHint([{ line: 1, materialId: 'a', code: 'QUANTITY_INVALID', message: 'x' }])).toBeUndefined();
    expect(lineErrorsHint([])).toBeUndefined();
  });
});


describe('parseQuantity (giá trị chuẩn của VnNumberInput)', () => {
  it('"1.234" là một phẩy hai ba bốn, không phải một nghìn hai trăm; chữ kiểu Việt cũ vẫn đọc được', () => {
    expect(parseQuantity('1.234')).toBe(1.234);
    expect(parseQuantity('12')).toBe(12);
    expect(parseQuantity(' 2.5 ')).toBe(2.5);
    expect(parseQuantity('2,5')).toBe(2.5);
    expect(parseQuantity('1.000.000')).toBe(1000000);
    expect(parseQuantity('')).toBeUndefined();
    expect(parseQuantity('abc')).toBeUndefined();
  });

  it('buildLines dùng số lượng có 3 chữ số thập phân đúng giá trị', () => {
    const picked = setPickedQuantity(setPicked(new Map(), [a], true), 'a', '1.234');
    expect(buildLines(picked)).toEqual({ ok: true, lines: [{ materialId: 'a', quantity: 1.234 }] });
  });
});
