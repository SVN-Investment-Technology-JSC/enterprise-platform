import type { QuoteLineColumn } from '@enterprise-platform/contracts-crm';
import { buildColumnPatch, buildFreeLine, cellDisplay, parseCellText, rowsFromColumns, type ColumnRow } from './quote-line-extras.model';

const COL: QuoteLineColumn = { id: 'abcd1234', label: 'Bảo hành', type: 'TEXT', visible: true };
const row = (patch: Partial<ColumnRow> = {}): ColumnRow => ({ key: 'k', id: '', label: 'Ghi chú', type: 'TEXT', visible: true, save: false, ...patch });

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

describe('hộp quản lý cột', () => {
  it('dựng cột gửi server giữ id cũ, cột mới không id; tick Lưu dùng lại thêm vào danh sách dùng lại, bỏ tick gỡ ra', () => {
    const rows = [...rowsFromColumns([COL], [{ label: 'Bảo hành', type: 'TEXT' }]), row({ label: ' Giá  nhập ', type: 'MONEY', save: true })];
    expect(rows[0].save).toBe(true);
    const built = buildColumnPatch(rows, [COL], [{ label: 'Bảo hành', type: 'TEXT' }, { label: 'Khác', type: 'TEXT' }]);
    expect(built).toEqual({
      ok: true,
      columns: [
        { id: 'abcd1234', label: 'Bảo hành', type: 'TEXT', visible: true },
        { label: 'Giá nhập', type: 'MONEY', visible: true },
      ],
      saved: [{ label: 'Khác', type: 'TEXT' }, { label: 'Bảo hành', type: 'TEXT' }, { label: 'Giá nhập', type: 'MONEY' }],
    });
    const untick = buildColumnPatch([{ ...rows[0], save: false }], [COL], [{ label: 'Bảo hành', type: 'TEXT' }]);
    expect(untick).toMatchObject({ ok: true, saved: [] });
    // Không đổi gì ở danh sách dùng lại: không gửi lại.
    expect(buildColumnPatch([rows[0]], [COL], [{ label: 'Bảo hành', type: 'TEXT' }])).toMatchObject({ ok: true, saved: undefined });
    // Chưa tải được danh sách dùng lại: không đụng tới.
    expect(buildColumnPatch([rows[0]], [COL], undefined)).toMatchObject({ ok: true, saved: undefined });
  });

  it('kiểm: tên rỗng, trùng, trùng cột chuẩn (cột đã có từ trước được giữ), quá 10 cột', () => {
    expect(buildColumnPatch([row({ label: ' ' })], [], [])).toMatchObject({ ok: false });
    expect(buildColumnPatch([row({ label: 'a' }), row({ key: 'k2', label: ' A ' })], [], [])).toMatchObject({ ok: false, error: expect.stringContaining('trùng') });
    expect(buildColumnPatch([row({ label: 'đơn giá' })], [], [])).toMatchObject({ ok: false, error: expect.stringContaining('cột có sẵn') });
    expect(buildColumnPatch([row({ id: 'abcd1234', label: 'VAT' })], [{ ...COL, label: 'VAT' }], [])).toMatchObject({ ok: true });
    expect(buildColumnPatch(Array.from({ length: 11 }, (_, index) => row({ key: `k${index}`, label: `C${index}` })), [], [])).toMatchObject({ ok: false });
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
