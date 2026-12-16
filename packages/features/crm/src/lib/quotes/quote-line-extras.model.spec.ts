import type { QuoteLineColumn } from '@enterprise-platform/contracts-crm';
import { buildFreeLine, buildSavedLayout, cellDisplay, checkColumnLabel, columnRows, moveBefore, moveToken, newColumnId, parseCellText } from './quote-line-extras.model';

const COL: QuoteLineColumn = { id: 'abcd1234', label: 'Bảo hành', type: 'TEXT', visible: true };

describe('ô của cột thêm nhanh', () => {
  it('hiển thị: tiền, số theo vi-VN, ngày dd/mm/yyyy, chữ nguyên văn', () => {
    expect(cellDisplay({ type: 'MONEY' }, 1_500_000)).toBe('1.500.000');
    expect(cellDisplay({ type: 'NUMBER' }, 12.5)).toBe('12,5');
    expect(cellDisplay({ type: 'DATE' }, '2026-12-15')).toBe('15/12/2026');
    expect(cellDisplay({ type: 'TEXT' }, '<b>x</b>')).toBe('<b>x</b>');
    expect(cellDisplay({ type: 'TEXT' }, undefined)).toBe('');
  });

  it('nhập: rỗng là xoá ô, số sai và chữ quá dài bị chặn', () => {
    expect(parseCellText(COL, '  ')).toEqual({ ok: true, value: null });
    expect(parseCellText(COL, ' 12 tháng ')).toEqual({ ok: true, value: '12 tháng' });
    expect(parseCellText({ label: 'Số', type: 'NUMBER' }, '12.5')).toEqual({ ok: true, value: 12.5 });
    expect(parseCellText({ label: 'Số', type: 'NUMBER' }, 'abc')).toMatchObject({ ok: false });
    expect(parseCellText(COL, 'x'.repeat(1001))).toMatchObject({ ok: false });
  });
});

describe('tên cột', () => {
  it('kiểm: rỗng, trùng cột khác, trùng cột có sẵn (cột đã có từ trước được giữ), quá dài', () => {
    expect(checkColumnLabel(' ', [])).toMatch(/nhập tên/);
    expect(checkColumnLabel(' ghi  CHÚ ', [{ ...COL, label: 'Ghi chú' }])).toMatch(/bị trùng/);
    expect(checkColumnLabel('Ghi chú', [{ ...COL, label: 'Ghi chú' }], COL.id)).toBeUndefined();
    expect(checkColumnLabel('đơn giá', [])).toMatch(/cột có sẵn/);
    expect(checkColumnLabel('VAT', [{ ...COL, label: 'VAT' }], COL.id)).toBeUndefined();
    expect(checkColumnLabel('x'.repeat(101), [])).toMatch(/tối đa/);
    expect(checkColumnLabel('Bảo hành', [])).toBeUndefined();
  });
});

describe('dòng tự do', () => {
  const full = { name: '  Công lắp đặt ', unit: ' Gói ', quantity: '2', price: '1500000', vat: '8' };
  it('dựng yêu cầu thêm dòng', () => {
    expect(buildFreeLine(full, false)).toEqual({ ok: true, line: { freeName: 'Công lắp đặt', unit: 'Gói', quantity: 2, overrideUnitPrice: 1_500_000, overrideVatRate: 8 } });
    expect(buildFreeLine({ ...full, vat: '' }, false)).toEqual({ ok: true, line: { freeName: 'Công lắp đặt', unit: 'Gói', quantity: 2, overrideUnitPrice: 1_500_000 } });
    // Mẫu thuế theo tổng đơn: bỏ thuế suất dòng.
    expect(buildFreeLine(full, true)).toEqual({ ok: true, line: { freeName: 'Công lắp đặt', unit: 'Gói', quantity: 2, overrideUnitPrice: 1_500_000 } });
    expect(buildFreeLine({ ...full, price: '0' }, false)).toMatchObject({ ok: true });
  });

  it('báo lỗi đúng ô', () => {
    expect(buildFreeLine({ ...full, name: ' ' }, false)).toMatchObject({ ok: false, field: 'name' });
    expect(buildFreeLine({ ...full, unit: '' }, false)).toMatchObject({ ok: false, field: 'unit' });
    expect(buildFreeLine({ ...full, quantity: '0' }, false)).toMatchObject({ ok: false, field: 'quantity' });
    expect(buildFreeLine({ ...full, price: '' }, false)).toMatchObject({ ok: false, field: 'price' });
    expect(buildFreeLine({ ...full, vat: '101' }, false)).toMatchObject({ ok: false, field: 'vat' });
  });
});

describe('danh sách cột duy nhất', () => {
  const order = ['std:lineNo', 'std:material', 'abcd1234', 'std:quantity', 'std:cost', 'std:vat'];
  const columns: QuoteLineColumn[] = [COL];

  it('hàng theo thứ tự; cột bắt buộc không tắt được; ẩn theo cột chuẩn và theo cột thêm nhanh; giá vốn ẩn cho người không có quyền', () => {
    const rows = columnRows(order, [{ ...COL, visible: false }], ['vat'], true);
    expect(rows.map((row) => [row.token, row.label, row.fixed, row.visible])).toEqual([
      ['std:lineNo', 'STT', true, true],
      ['std:material', 'Mặt hàng', true, true],
      ['abcd1234', 'Bảo hành', false, false],
      ['std:quantity', 'Số lượng', true, true],
      ['std:vat', 'VAT', false, false],
    ]);
    expect(columnRows(order, columns, [], false).some((row) => row.token === 'std:cost')).toBe(true);
    // Mã lạ trong thứ tự bị bỏ qua.
    expect(columnRows(['x-la', 'std:lineNo'], [], [], false)).toHaveLength(1);
  });

  it('dời lên xuống theo hàng đang hiện (bỏ qua hàng không hiện), chèn trước, sau, cuối', () => {
    const shown = ['std:lineNo', 'std:material', 'abcd1234', 'std:quantity', 'std:vat'];
    // Hàng giá vốn không hiện nên VAT đi lên đứng trước Số lượng (hàng hiện kề trên), không dừng ở sau hàng ẩn.
    expect(moveToken(order, shown, 'std:vat', -1)).toEqual(['std:lineNo', 'std:material', 'abcd1234', 'std:vat', 'std:quantity', 'std:cost']);
    expect(moveToken(order, shown, 'std:lineNo', -1)).toEqual(order);
    expect(moveToken(order, shown, 'std:lineNo', 1)).toEqual(['std:material', 'std:lineNo', 'abcd1234', 'std:quantity', 'std:cost', 'std:vat']);
    expect(moveBefore(order, 'std:vat', 'std:material')).toEqual(['std:lineNo', 'std:vat', 'std:material', 'abcd1234', 'std:quantity', 'std:cost']);
    expect(moveBefore(order, 'std:lineNo', null)).toEqual(['std:material', 'abcd1234', 'std:quantity', 'std:cost', 'std:vat', 'std:lineNo']);
    expect(moveBefore(order, 'zzzz', null, 'std:material')).toEqual(['std:lineNo', 'std:material', 'zzzz', 'abcd1234', 'std:quantity', 'std:cost', 'std:vat']);
  });

  it('mã cột mới 10 ký tự [a-z0-9]', () => {
    expect(newColumnId()).toMatch(/^[a-z0-9]{10}$/);
    expect(newColumnId()).not.toBe(newColumnId());
  });

  it('bố cục lưu: cột chuẩn đủ thứ tự và ẩn hiện, chỉ cột thêm nhanh đã tick', () => {
    const second: QuoteLineColumn = { id: 'efgh5678', label: 'Khác', type: 'TEXT', visible: true };
    const items = buildSavedLayout(['std:lineNo', 'abcd1234', 'efgh5678', 'std:vat'], [COL, second], ['vat'], new Set(['bảo hành']));
    expect(items).toEqual([
      { kind: 'std', key: 'lineNo', visible: true },
      { kind: 'col', label: 'Bảo hành', type: 'TEXT', visible: true },
      { kind: 'std', key: 'vat', visible: false },
    ]);
  });
});
