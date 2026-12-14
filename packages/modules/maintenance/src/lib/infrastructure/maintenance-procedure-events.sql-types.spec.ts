import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * PostgreSQL không suy được kiểu của một tham số dùng ở hai chỗ có kiểu khác nhau (`procedure_status = $4` là varchar, `$4 = 'running'` là text):
 * lỗi "inconsistent types deduced for parameter $4" làm mọi sự kiện bước hồ sơ của phiếu bảo trì thất bại và lặp lại mãi (sự cố 14/12/2026).
 * Tham số dùng nhiều lần trong câu cập nhật bản chiếu hồ sơ phải ép kiểu rõ ở MỌI chỗ.
 */
describe('câu cập nhật bản chiếu hồ sơ của phiếu bảo trì', () => {
  it('tham số trạng thái dùng hai lần đều ép kiểu varchar', () => {
    const source = readFileSync(join(__dirname, 'maintenance-procedure-events.ts'), 'utf8');
    expect(source).toContain('procedure_status = $4::varchar,');
    expect(source).toContain("CASE WHEN $4::varchar = 'running'");
    expect(source).not.toMatch(/procedure_status = \$4,/);
    expect(source).not.toMatch(/WHEN \$4 = 'running'/);
  });
});
