import { defaultLineColumnOrder, isDefaultLineColumnOrder, isQuoteFreeMaterialId, lineColumnAlign, looksNumeric, normalizeHiddenLineColumns, resolveLineColumnOrder } from './quote-line-extras.js';

describe('cột thêm nhanh, dòng tự do (contracts)', () => {
  it('nội dung trông như số', () => {
    for (const text of ['1500', '1.500.000', '12,5', '-3', '+7', '10%', ' 1 200 ']) expect(looksNumeric(text)).toBe(true);
    for (const text of ['', 'SN-12', '12 tháng', '1.2.x', 'abc', '--1']) expect(looksNumeric(text)).toBe(false);
  });

  it('canh lề cột: kiểu cũ theo kiểu; cột chữ canh phải khi mọi ô có chữ trông như số, rỗng thì trái', () => {
    expect(lineColumnAlign('MONEY', ['x'])).toBe('right');
    expect(lineColumnAlign('NUMBER', [])).toBe('right');
    expect(lineColumnAlign('DATE', [])).toBe('center');
    expect(lineColumnAlign('TEXT', ['1.500', '', '12,5'])).toBe('right');
    expect(lineColumnAlign('TEXT', ['1.500', 'SN-1'])).toBe('left');
    expect(lineColumnAlign('TEXT', ['', ' '])).toBe('left');
  });

  it('khoá cột chuẩn tắt: bỏ khoá lạ và trùng, theo thứ tự khai báo', () => {
    expect(normalizeHiddenLineColumns(['vat', 'x', 'listPrice', 'vat'])).toEqual(['listPrice', 'vat']);
    expect(normalizeHiddenLineColumns(null)).toEqual([]);
    expect(normalizeHiddenLineColumns('vat')).toEqual([]);
  });

  it('nhận biết dòng tự do theo mã giả', () => {
    expect(isQuoteFreeMaterialId('00000000-0000-4000-8000-0000000000AA')).toBe(true);
    expect(isQuoteFreeMaterialId('11111111-1111-4111-8111-111111111111')).toBe(false);
    expect(isQuoteFreeMaterialId(null)).toBe(false);
  });

  it('thứ tự cột: mặc định, chuẩn hoá (mã lạ, trùng bỏ; thiếu thêm cuối), nhận biết mặc định', () => {
    const base = defaultLineColumnOrder(['abcd1234']);
    expect(base).toHaveLength(14);
    expect(base.slice(0, 3)).toEqual(['std:lineNo', 'std:material', 'std:quantity']);
    expect(base.at(-1)).toBe('abcd1234');
    expect(resolveLineColumnOrder(undefined, ['abcd1234'])).toEqual(base);
    expect(resolveLineColumnOrder('hỏng', [])).toEqual(defaultLineColumnOrder([]));
    const custom = resolveLineColumnOrder(['abcd1234', 'std:vat', 'abcd1234', 'x', 'std:khong-co', 'efgh5678'], ['abcd1234']);
    expect(custom.slice(0, 2)).toEqual(['abcd1234', 'std:vat']);
    expect(custom).toHaveLength(14);
    expect(new Set(custom).size).toBe(14);
    expect(custom).not.toContain('efgh5678');
    expect(isDefaultLineColumnOrder(base, ['abcd1234'])).toBe(true);
    expect(isDefaultLineColumnOrder(custom, ['abcd1234'])).toBe(false);
    expect(isDefaultLineColumnOrder([], [])).toBe(false);
  });
});
