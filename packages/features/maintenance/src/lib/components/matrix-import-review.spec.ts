import { parseImportDate, parseImportSheet, revalidateImportRows, type ImportContext } from './matrix-import-review';

const CONTEXT: ImportContext = {
  assets: [
    { code: 'MBA-01', name: 'Máy biến áp 1' },
    { code: 'MC-901', name: 'Máy cắt 901' },
  ],
  frequencies: [
    { id: 'month', label: 'Tháng' },
    { id: 'quarter', label: 'Quý' },
  ],
  procedures: [{ definitionId: 'def-1', code: 'QT-01' }],
  today: '2026-11-29',
};

describe('đọc file Excel nhập ma trận', () => {
  it('nhận mã thiết bị và tần suất không phân biệt hoa thường, dấu; nhiều tần suất cách nhau dấu phẩy', () => {
    const review = parseImportSheet(
      [{ 'Mã thiết bị': 'mba-01', 'Tần suất': 'THANG, quy', 'Ngày bắt đầu': '05/12/2026', 'Mã quy trình': 'qt-01', 'Mức ưu tiên': 'Cao' }],
      CONTEXT,
    );
    expect(review.invalidRows).toHaveLength(0);
    expect(review.rows[0]).toMatchObject({
      assetCode: 'MBA-01',
      assetName: 'Máy biến áp 1',
      frequencies: ['month', 'quarter'],
      startDate: '2026-12-05',
      procedureDefinitionId: 'def-1',
      priority: 'High',
      rowNumber: 2,
    });
  });

  it('nhận cột "Ngày đến hạn đầu tiên" (tên mới) và vẫn nhận "Ngày bắt đầu" của file mẫu cũ', () => {
    const [fresh] = parseImportSheet([{ 'Mã thiết bị': 'MC-901', 'Tần suất': 'Tháng', 'Ngày đến hạn đầu tiên': '04/12/2026' }], CONTEXT).rows;
    expect(fresh.startDate).toBe('2026-12-04');
    const [old] = parseImportSheet([{ 'Mã thiết bị': 'MC-901', 'Tần suất': 'Tháng', 'Ngày bắt đầu': '05/12/2026' }], CONTEXT).rows;
    expect(old.startDate).toBe('2026-12-05');
  });

  it('bỏ trống ngày bắt đầu thì lấy hôm nay; bỏ trống ưu tiên thì giữ nguyên (không ép Thường)', () => {
    const [row] = parseImportSheet([{ 'Mã thiết bị': 'MC-901', 'Tần suất': 'Tháng' }], CONTEXT).rows;
    expect(row.startDate).toBe('2026-11-29');
    expect(row.priority).toBeUndefined();
    expect(row.errors).toEqual([]);
  });

  it('báo lỗi bằng tiếng Việt cho thiết bị, tần suất, ngày, quy trình sai', () => {
    const review = parseImportSheet(
      [
        { 'Mã thiết bị': 'XYZ', 'Tần suất': 'Tháng' },
        { 'Mã thiết bị': 'MBA-01', 'Tần suất': '' },
        { 'Mã thiết bị': 'MBA-01', 'Tần suất': 'Tháng', 'Ngày bắt đầu': 'không phải ngày' },
        { 'Mã thiết bị': 'MBA-01', 'Tần suất': 'Tháng', 'Mã quy trình': 'KHONG-CO' },
      ],
      CONTEXT,
    );
    expect(review.validRows).toHaveLength(0);
    expect(review.rows.map((row) => row.errors[0])).toEqual([
      'Mã thiết bị "XYZ" không có trong hệ thống',
      'Thiếu tần suất',
      'Ngày đến hạn đầu tiên "không phải ngày" không đúng định dạng, hãy nhập dd/MM/yyyy (VD: 05/12/2026)',
      'Mã quy trình "KHONG-CO" không có trong danh mục đã công bố',
    ]);
  });

  it('kiểm tra lại sau khi sửa ô: sửa mã thiết bị đúng thì hết lỗi và điền tên thiết bị', () => {
    const review = parseImportSheet([{ 'Mã thiết bị': 'XYZ', 'Tần suất': 'Tháng' }], CONTEXT);
    const fixed = revalidateImportRows([{ ...review.rows[0], assetCode: 'MC-901' }], CONTEXT);
    expect(fixed.validRows).toHaveLength(1);
    expect(fixed.rows[0].assetName).toBe('Máy cắt 901');
  });

  it('bỏ chọn hết chu kỳ thì thành dòng lỗi', () => {
    const [row] = parseImportSheet([{ 'Mã thiết bị': 'MC-901', 'Tần suất': 'Tháng' }], CONTEXT).rows;
    const review = revalidateImportRows([{ ...row, frequencies: [] }], CONTEXT);
    expect(review.invalidRows[0].errors).toContain('Thiếu tần suất');
  });
});

describe('ngày trong file Excel', () => {
  it('ngày không tồn tại là lỗi, không tự đổi sang ngày khác', () => {
    expect(parseImportDate('31/02/2026')).toEqual({ error: 'Ngày đến hạn đầu tiên "31/02/2026" không tồn tại' });
    expect(parseImportDate('2026-02-30').error).toContain('không tồn tại');
    expect(parseImportDate('29/02/2027').error).toContain('không tồn tại');
    expect(parseImportDate('15/13/2026').error).toContain('không tồn tại');
    expect(parseImportDate('00/05/2026').error).toContain('không tồn tại');
  });

  it('nhận dd/MM/yyyy (kể cả 1 chữ số), yyyy-MM-dd và 29/02 năm nhuận', () => {
    expect(parseImportDate('5/1/2026').iso).toBe('2026-01-05');
    expect(parseImportDate('29/02/2028').iso).toBe('2028-02-29');
    expect(parseImportDate('2026-12-31').iso).toBe('2026-12-31');
  });

  it('dạng khác (tháng chữ, MM/dd lệch múi giờ...) báo lỗi định dạng thay vì đoán', () => {
    for (const raw of ['Dec 5, 2026', '2026/12/05', '12-05-2026', 'mai']) {
      expect(parseImportDate(raw).error).toContain('không đúng định dạng');
    }
  });

  it('dòng có ngày 31/02 thành dòng lỗi và vẫn lỗi sau khi kiểm tra lại', () => {
    const review = parseImportSheet([{ 'Mã thiết bị': 'MC-901', 'Tần suất': 'Tháng', 'Ngày bắt đầu': '31/02/2026' }], CONTEXT);
    expect(review.invalidRows).toHaveLength(1);
    expect(review.rows[0].errors).toEqual(['Ngày đến hạn đầu tiên "31/02/2026" không tồn tại']);
    expect(review.rows[0].startDate).toBeUndefined();
    expect(revalidateImportRows(review.rows, CONTEXT).rows[0].errors).toEqual(['Ngày đến hạn đầu tiên "31/02/2026" không tồn tại']);
  });

  it('số serial Excel được đổi đúng ngày', () => {
    const [row] = parseImportSheet([{ 'Mã thiết bị': 'MC-901', 'Tần suất': 'Tháng', 'Ngày bắt đầu': 46_361 }], CONTEXT).rows;
    expect(row.errors).toEqual([]);
    expect(row.startDate).toBe('2026-12-05');
  });
});
