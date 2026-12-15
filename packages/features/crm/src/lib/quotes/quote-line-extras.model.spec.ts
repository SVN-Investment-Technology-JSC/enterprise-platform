import type { QuoteLineColumn } from '@enterprise-platform/contracts-crm';
import { buildFreeLine, cellDisplay, checkColumnLabel, parseCellText } from './quote-line-extras.model';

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
