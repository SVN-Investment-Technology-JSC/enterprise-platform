import {
  formatMaterialCode,
  materialCodeParts,
  materialCodeTemplateError,
  nextMaterialCodeNumber,
  normalizeMaterialCodeTemplate,
} from './material-code.js';

const context = { year: 2026, month: 3 };
const code = (template: string, sequence: number) => formatMaterialCode(materialCodeParts(template, context), sequence);

describe('quy tắc đánh mã hàng hóa, dịch vụ', () => {
  it('sinh mã theo mẫu: HH_0001, DV_001, token năm và tháng', () => {
    expect(code('HH_{SO:4}', 1)).toBe('HH_0001');
    expect(code('DV_{SO:3}', 12)).toBe('DV_012');
    expect(code('VT-{NAM2}{THANG}-{SO:3}', 7)).toBe('VT-2603-007');
    expect(code('DV_{NAM}_{SO:3}', 1)).toBe('DV_2026_001');
  });

  it('chuẩn hóa: bỏ khoảng trắng, in hoa', () => {
    expect(normalizeMaterialCodeTemplate(' hh_{so:4} ')).toBe('HH_{SO:4}');
  });

  it('báo lỗi mẫu sai', () => {
    expect(materialCodeTemplateError('HH_{SO:4}')).toBeUndefined();
    expect(materialCodeTemplateError('')).toMatch(/không được để trống/);
    expect(materialCodeTemplateError('HH_')).toMatch(/đúng một token số thứ tự/);
    expect(materialCodeTemplateError('{SO:3}{SO:3}')).toMatch(/đúng một token/);
    expect(materialCodeTemplateError('HH_{SO:9}')).toMatch(/đúng một token|từ 2 đến 6/);
    expect(materialCodeTemplateError('HH_{SO:1}')).toMatch(/từ 2 đến 6/);
    expect(materialCodeTemplateError('HH {NHOM}_{SO:3}')).toMatch(/Token không hợp lệ/);
    expect(materialCodeTemplateError('HÀNG_{SO:3}')).toMatch(/chữ in hoa không dấu/);
    expect(materialCodeTemplateError(`${'A'.repeat(60)}{SO:3}`)).toMatch(/dài quá/);
    expect(materialCodeTemplateError('_{SO:3}')).toMatch(/bắt đầu bằng chữ hoặc số/);
  });

  it('số kế tiếp: lớn nhất cùng mẫu cộng một, bỏ qua mã khác mẫu, tính cả mã gõ tay và số vượt độ rộng', () => {
    const parts = materialCodeParts('DV_{SO:3}', context);
    expect(nextMaterialCodeNumber(parts, [])).toBe(1);
    expect(nextMaterialCodeNumber(parts, ['DV_001', 'DV_009', 'dv_010', 'DV-368', 'VC_TOPER', 'DV_12X'])).toBe(11);
    expect(nextMaterialCodeNumber(parts, ['DV_999', 'DV_1000'])).toBe(1001);
  });
});
