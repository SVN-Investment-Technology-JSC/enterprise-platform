import type {
  CustomFieldDefinition,
  QuoteExtraField,
} from '@enterprise-platform/contracts-crm';
import {
  applyExtraFields,
  decodeStoredCustomFields,
  encodeStoredCustomFields,
  extraLabelCounts,
} from './extra-fields.js';

const definition = (name: string, active = true): CustomFieldDefinition => ({
  id: 'd-' + name,
  entityType: 'quote',
  name,
  fieldType: 'TEXT',
  options: [],
  required: false,
  sortOrder: 0,
  active,
});

describe('trường thêm nhanh của báo giá', () => {
  it('lưu và đọc lại đúng thứ tự dù JSONB không giữ thứ tự khoá', () => {
    const fields: QuoteExtraField[] = [
      { id: 'bbbb1111', label: 'Bảo hành', type: 'TEXT', value: '12 tháng' },
      { id: 'aaaa2222', label: 'Số lượng', type: 'NUMBER', value: 5 },
      { id: 'cccc3333', label: 'Ngày giao', type: 'DATE', value: '2026-12-20' },
    ];
    const stored = encodeStoredCustomFields({ 'def-1': 'x' }, fields);
    expect(stored['x:bbbb1111']).toEqual({
      label: 'Bảo hành',
      value: '12 tháng',
      type: 'TEXT',
      order: 0,
    });
    // Đảo thứ tự khoá như Postgres có thể làm.
    const shuffled = Object.fromEntries(Object.entries(stored).reverse());
    const decoded = decodeStoredCustomFields(shuffled);
    expect(decoded.extraFields).toEqual(fields);
    expect(decoded.customFields).toEqual({ 'def-1': 'x' });
  });

  it('báo giá cũ (không có khoá x:) và dữ liệu hỏng vẫn đọc được', () => {
    expect(decodeStoredCustomFields({})).toEqual({
      customFields: {},
      extraFields: [],
      signature: null,
    });
    expect(decodeStoredCustomFields(null)).toEqual({
      customFields: {},
      extraFields: [],
      signature: null,
    });
    const decoded = decodeStoredCustomFields({
      'x:aaaa1111': 'không phải đối tượng',
      'x:bbbb2222': { label: '', value: 1 },
      'x:cccc3333': { label: 'Ok', value: 'v' },
      a: 3,
    });
    expect(decoded.extraFields).toEqual([
      { id: 'cccc3333', label: 'Ok', type: 'TEXT', value: 'v' },
    ]);
    expect(decoded.customFields).toEqual({ a: 3 });
  });

  it('gửi lên: thay toàn bộ, thứ tự theo mảng, sinh mã khi thiếu, giữ mã đã có', () => {
    const out = applyExtraFields(
      [],
      [],
      [
        { label: ' Bảo   hành ', value: ' 12 tháng ' },
        { id: 'AAAA1111', label: 'Số lượng', type: 'NUMBER', value: '5' },
      ],
    );
    expect(out.map((field) => field.label)).toEqual(['Bảo hành', 'Số lượng']);
    expect(out[0]).toMatchObject({ type: 'TEXT', value: '12 tháng' });
    expect(out[0].id).toMatch(/^[a-z0-9]{4,16}$/);
    expect(out[1]).toMatchObject({ id: 'aaaa1111', value: 5 });
  });

  it('không gửi thì giữ nguyên; null hoặc [] thì xoá hết', () => {
    const previous: QuoteExtraField[] = [
      { id: 'aaaa1111', label: 'A', type: 'TEXT', value: 'x' },
    ];
    expect(applyExtraFields([], previous, undefined)).toEqual(previous);
    expect(applyExtraFields([], previous, null)).toEqual([]);
    expect(applyExtraFields([], previous, [])).toEqual([]);
  });

  it('giới hạn: tối đa 30 trường, nhãn 100 ký tự, giá trị 1000 ký tự, nhãn bắt buộc', () => {
    const many = Array.from({ length: 31 }, (_, index) => ({
      label: `Trường ${index}`,
      value: 'x',
    }));
    expect(() => applyExtraFields([], [], many)).toThrow(/tối đa 30/);
    expect(applyExtraFields([], [], many.slice(0, 30))).toHaveLength(30);
    expect(() =>
      applyExtraFields([], [], [{ label: 'a'.repeat(101) }]),
    ).toThrow(/100 ký tự/);
    expect(() =>
      applyExtraFields([], [], [{ label: 'a', value: 'x'.repeat(1001) }]),
    ).toThrow(/1000 ký tự/);
    expect(() =>
      applyExtraFields([], [], [{ label: '   ', value: 'x' }]),
    ).toThrow(/tên/);
    expect(() => applyExtraFields([], [], 'sai' as never)).toThrow(
      /không hợp lệ/,
    );
  });

  it('kiểm giá trị theo kiểu; để trống được', () => {
    expect(() =>
      applyExtraFields([], [], [{ label: 'n', type: 'NUMBER', value: 'abc' }]),
    ).toThrow(/số hợp lệ/);
    expect(() =>
      applyExtraFields(
        [],
        [],
        [{ label: 'd', type: 'DATE', value: '2026-02-30' }],
      ),
    ).toThrow(/ngày/);
    expect(() =>
      applyExtraFields(
        [],
        [],
        [{ label: 'k', type: 'KHAC' as never, value: 'x' }],
      ),
    ).toThrow(/Kiểu/);
    expect(
      applyExtraFields(
        [],
        [],
        [
          { label: 'n', type: 'NUMBER', value: '' },
          { label: 'd', type: 'DATE', value: null },
        ],
      ),
    ).toMatchObject([{ value: '' }, { value: '' }]);
  });

  it('nhãn trùng (không phân biệt hoa thường) bị chặn; trùng trường cấu hình sẵn bị chặn, dòng cũ thì không', () => {
    expect(() =>
      applyExtraFields([], [], [{ label: 'Bảo hành' }, { label: 'BẢO HÀNH' }]),
    ).toThrow(/bị trùng/);
    expect(() =>
      applyExtraFields(
        [definition('Điều khoản')],
        [],
        [{ label: 'điều khoản' }],
      ),
    ).toThrow(/cấu hình sẵn/);
    expect(
      applyExtraFields(
        [definition('Điều khoản', false)],
        [],
        [{ label: 'điều khoản' }],
      ),
    ).toHaveLength(1);
    const previous: QuoteExtraField[] = [
      { id: 'aaaa1111', label: 'Điều khoản', type: 'TEXT', value: 'cũ' },
    ];
    expect(
      applyExtraFields([definition('Điều khoản')], previous, [
        { id: 'aaaa1111', label: 'Điều khoản', value: 'mới' },
      ]),
    ).toHaveLength(1);
  });

  it('làm sạch ký tự điều khiển; chữ có thẻ HTML giữ nguyên làm chữ (nơi in tự escape)', () => {
    const [field] = applyExtraFields(
      [],
      [],
      [
        {
          label: 'Gh\u0000i chú',
          value: 'a\u0007b <script>alert(1)</script>\r\nc',
        },
      ],
    );
    expect(field.label).toBe('Ghi chú');
    expect(field.value).toBe('ab <script>alert(1)</script>\nc');
    expect(JSON.stringify(field)).not.toContain('\\u0000');
  });

  it('đếm nhãn đã dùng để gợi ý, nhiều trước, gộp theo chữ không phân biệt hoa thường', () => {
    const row = (...labels: string[]) =>
      encodeStoredCustomFields(
        {},
        labels.map((label, index) => ({
          id: `id${index}aaaa`,
          label,
          type: 'TEXT' as const,
          value: 'v',
        })),
      );
    expect(
      extraLabelCounts([
        row('Bảo hành', 'Giao hàng'),
        row('bảo hành'),
        {},
        null,
      ]),
    ).toEqual([
      { label: 'Bảo hành', count: 2 },
      { label: 'Giao hàng', count: 1 },
    ]);
  });
});
