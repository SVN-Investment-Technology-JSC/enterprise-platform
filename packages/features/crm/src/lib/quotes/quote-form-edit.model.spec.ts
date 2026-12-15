import type { CustomFieldDefinition } from '@enterprise-platform/contracts-crm';
import {
  buildCustomFields,
  buildExtraFields,
  definitionNamed,
  extraRowsOf,
  newExtraRow,
  sameQuoteDetails,
  quoteDetailsOf,
  buildFees,
  buildOrderAmount,
  generalInfoError,
  hasLink,
  lockedOrderField,
  missingRequiredFields,
  newFeeRow,
  orderAmountText,
  parseDecimal,
  quoteFormErrorMessage,
  requiredFieldsMessage,
  setOrderAmountField,
  templateModes,
} from './quote-form-edit.model';

const field = (over: Partial<CustomFieldDefinition>): CustomFieldDefinition => ({
  id: 'f1',
  entityType: 'quote',
  name: 'Nguồn',
  fieldType: 'TEXT',
  options: [],
  required: false,
  sortOrder: 1,
  active: true,
  ...over,
});

describe('chiết khấu, thuế tổng đơn', () => {
  it('nhập một ô thì ô kia bị xoá và khoá', () => {
    const a = setOrderAmountField({ percent: '', amount: '5000' }, 'percent', '10');
    expect(a).toEqual({ percent: '10', amount: '' });
    expect(lockedOrderField(a)).toBe('amount');
    expect(lockedOrderField(setOrderAmountField(a, 'percent', ''))).toBeUndefined();
    expect(lockedOrderField({ percent: '', amount: '1' })).toBe('percent');
  });
  it('dựng yêu cầu: rỗng là null, phần trăm, số tiền, lỗi', () => {
    expect(buildOrderAmount({ percent: '', amount: '' }, 'thuế')).toEqual({ ok: true, value: null });
    expect(buildOrderAmount({ percent: '8,5', amount: '' }, 'thuế')).toEqual({ ok: true, value: { percent: 8.5 } });
    expect(buildOrderAmount({ percent: '', amount: '1.000.000' }, 'chiết khấu')).toEqual({ ok: true, value: { amount: 1000000 } });
    expect(buildOrderAmount({ percent: '101', amount: '' }, 'thuế').ok).toBe(false);
    expect(buildOrderAmount({ percent: '5', amount: '5' }, 'thuế').ok).toBe(false);
  });
  it('điền lại theo kiểu đã nhập', () => {
    expect(orderAmountText({ percent: 5, amount: 100, inputKind: 'PERCENT' })).toEqual({ percent: '5', amount: '' });
    expect(orderAmountText({ percent: 5, amount: 100, inputKind: 'AMOUNT' })).toEqual({ percent: '', amount: '100' });
    expect(orderAmountText({ percent: 0, amount: 0, inputKind: null })).toEqual({ percent: '', amount: '' });
  });
  it('mẫu quyết định chế độ', () => {
    expect(templateModes(undefined)).toEqual({ discount: 'LINE', tax: 'LINE' });
    expect(templateModes({ discountMode: 'ORDER', taxMode: 'LINE' })).toEqual({ discount: 'ORDER', tax: 'LINE' });
  });
  it('đọc số kiểu Việt và kiểu quốc tế', () => {
    expect(parseDecimal('1.234,5')).toBe(1234.5);
    expect(parseDecimal('1,234.5')).toBe(1234.5);
    expect(parseDecimal('abc')).toBeUndefined();
    expect(parseDecimal(' ')).toBeUndefined();
  });
});

describe('khoản phí', () => {
  it('bỏ dòng trống, kiểm số tiền', () => {
    expect(buildFees([newFeeRow('', ''), newFeeRow('Vận hành', '1000')])).toEqual({ ok: true, fees: [{ feeType: 'Vận hành', amount: 1000 }] });
    expect(buildFees([newFeeRow('A', '-1')]).ok).toBe(false);
    expect(buildFees([newFeeRow('A', '')]).ok).toBe(false);
  });
});

describe('trường tuỳ biến', () => {
  it('báo tên trường bắt buộc còn thiếu', () => {
    const defs = [field({ id: 'a', name: 'Nguồn', required: true }), field({ id: 'b', name: 'Ghi chú', required: true, sortOrder: 2 }), field({ id: 'c', required: true, active: false })];
    expect(missingRequiredFields(defs, { a: 'x' })).toEqual(['Ghi chú']);
    expect(requiredFieldsMessage(['Nguồn'])).toBe('Vui lòng nhập trường "Nguồn".');
    expect(requiredFieldsMessage(['A', 'B'])).toContain('"A", "B"');
  });
  it('dựng giá trị theo kiểu; rỗng là null', () => {
    const defs = [
      field({ id: 'n', fieldType: 'NUMBER' }),
      field({ id: 's', fieldType: 'SELECT', options: ['A', 'B'], sortOrder: 2 }),
      field({ id: 't', sortOrder: 3 }),
    ];
    expect(buildCustomFields(defs, { n: '12,5', s: 'A' })).toEqual({ ok: true, values: { n: 12.5, s: 'A', t: null } });
    expect(buildCustomFields(defs, { n: 'x' }).ok).toBe(false);
    expect(buildCustomFields(defs, { s: 'Z' }).ok).toBe(false);
  });
});

describe('khác', () => {
  it('tên báo giá bắt buộc, mã bắt buộc khi sửa', () => {
    expect(generalInfoError({ name: ' ', code: 'X', requireCode: false })).toMatch(/tên báo giá/);
    expect(generalInfoError({ name: 'A', code: '', requireCode: true })).toMatch(/mã báo giá/);
    expect(generalInfoError({ name: 'A', code: '', requireCode: false })).toBeUndefined();
  });
  it('lời lỗi: ưu tiên câu của server, rồi theo mã', () => {
    expect(quoteFormErrorMessage({ code: 'QUOTE_CODE_EXISTS', message: 'Mã trùng.' }, 'x')).toBe('Mã trùng.');
    expect(quoteFormErrorMessage({ code: 'QUOTE_CODE_EXISTS' }, 'x')).toMatch(/đã tồn tại/);
    expect(quoteFormErrorMessage({}, 'dự phòng')).toBe('dự phòng');
  });
  it('liên kết trùng', () => {
    expect(hasLink([{ targetType: 'CUSTOMER', targetId: '1' }], 'CUSTOMER', '1')).toBe(true);
    expect(hasLink([{ targetType: 'CUSTOMER', targetId: '1' }], 'QUOTE', '1')).toBe(false);
  });
});

describe('trường thêm nhanh (model)', () => {
  const row = (
    label: string,
    value = '',
    type: 'TEXT' | 'NUMBER' | 'DATE' = 'TEXT',
    id = '',
  ) => ({ ...newExtraRow(label, type), value, id });

  it('bỏ dòng trống hẳn, giữ thứ tự, cắt khoảng trắng, đổi số', () => {
    const built = buildExtraFields([
      row(' Bảo   hành ', ' 12 tháng '),
      row(''),
      row('Số lượng', '1.234,5', 'NUMBER'),
      row('Ngày', '2026-12-24', 'DATE'),
    ]);
    expect(built).toEqual({
      ok: true,
      fields: [
        { label: 'Bảo hành', type: 'TEXT', value: '12 tháng' },
        { label: 'Số lượng', type: 'NUMBER', value: 1234.5 },
        { label: 'Ngày', type: 'DATE', value: '2026-12-24' },
      ],
    });
  });

  it('giữ mã của dòng đã lưu', () => {
    expect(buildExtraFields([row('A', 'x', 'TEXT', 'aaaa1111')])).toEqual({
      ok: true,
      fields: [{ id: 'aaaa1111', label: 'A', type: 'TEXT', value: 'x' }],
    });
  });

  it('báo lỗi: có giá trị mà thiếu tên, tên trùng, tên quá dài, số sai, quá 30 dòng', () => {
    expect(buildExtraFields([row('', 'x')])).toMatchObject({
      ok: false,
      error: expect.stringContaining('tên'),
    });
    expect(
      buildExtraFields([row('Bảo hành', '1'), row('BẢO HÀNH', '2')]),
    ).toMatchObject({ ok: false, error: expect.stringContaining('trùng') });
    expect(buildExtraFields([row('a'.repeat(101), '1')])).toMatchObject({
      ok: false,
    });
    expect(buildExtraFields([row('n', 'abc', 'NUMBER')])).toMatchObject({
      ok: false,
      error: expect.stringContaining('số'),
    });
    expect(
      buildExtraFields(
        Array.from({ length: 31 }, (_, index) => row(`T${index}`, 'x')),
      ),
    ).toMatchObject({ ok: false });
  });

  it('tên trùng trường cấu hình sẵn: dòng mới bị chặn, dòng đã lưu thì không', () => {
    const defs = [field({ name: 'Điều khoản' })];
    expect(definitionNamed(defs, ' điều  khoản ')?.name).toBe('Điều khoản');
    expect(
      definitionNamed(
        [field({ name: 'Điều khoản', active: false })],
        'điều khoản',
      ),
    ).toBeUndefined();
    expect(buildExtraFields([row('điều khoản', 'x')], defs)).toMatchObject({
      ok: false,
    });
    expect(
      buildExtraFields([row('điều khoản', 'x', 'TEXT', 'aaaa1111')], defs),
    ).toMatchObject({ ok: true });
  });

  it('đọc từ báo giá: giá trị số thành chữ; so sánh bỏ qua dòng trống và thấy đổi thứ tự', () => {
    const rows = extraRowsOf([
      { id: 'aaaa1111', label: 'A', type: 'TEXT', value: 'x' },
      { id: 'bbbb2222', label: 'B', type: 'NUMBER', value: 5 },
    ]);
    expect(rows.map((item) => [item.id, item.value])).toEqual([
      ['aaaa1111', 'x'],
      ['bbbb2222', '5'],
    ]);
    const base = {
      priceDate: '',
      shipping: '',
      shippingVat: '',
      shippingCost: '',
      discount: { percent: '', amount: '' },
      tax: { percent: '', amount: '' },
      fees: [],
      note: '',
      custom: {},
      signature: { name: '', title: '', phone: '', email: '', lines: '' },
    } as const;
    const a = { ...base, extra: rows } as Parameters<
      typeof sameQuoteDetails
    >[0];
    expect(sameQuoteDetails(a, { ...a, extra: [...rows, newExtraRow()] })).toBe(
      true,
    );
    expect(sameQuoteDetails(a, { ...a, extra: [rows[1], rows[0]] })).toBe(
      false,
    );
    expect(typeof quoteDetailsOf).toBe('function');
  });
});

describe('chữ ký trong khối thông tin báo giá', () => {
  it('đổi chữ ký thì báo có thay đổi chưa lưu; chữ ký rỗng gửi null', () => {
    const base = { priceDate: '', shipping: '', shippingVat: '', shippingCost: '', discount: { percent: '', amount: '' }, tax: { percent: '', amount: '' }, fees: [], note: '', custom: {}, extra: [], signature: { name: '', title: '', phone: '', email: '', lines: '' } } as Parameters<typeof sameQuoteDetails>[0];
    expect(sameQuoteDetails(base, { ...base, signature: { ...base.signature, name: 'An' } })).toBe(false);
    expect(sameQuoteDetails(base, { ...base, signature: { ...base.signature, name: ' ' } })).toBe(true);
  });
});
