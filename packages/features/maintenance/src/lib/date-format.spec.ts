import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Chặn tái phạm định dạng ngày: mọi ngày hiển thị trong package Bảo trì đi qua `formatDate` / `formatDateTime` của
 * shared-ui (dd/MM/yyyy, dd/MM/yyyy HH:mm). Quét mã nguồn (trừ file test) tìm các cách in ngày thô.
 */
const SRC = join(__dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.(ts|tsx)$/.test(name) && !/\.spec\.tsx?$/.test(name) ? [full] : [];
  });
}

const FORBIDDEN: readonly (readonly [RegExp, string])[] = [
  [/\.toDateString\(/, 'toDateString() in ra "Sat Nov 28 2026"'],
  [/\.toLocale(Date|Time)?String\(/, 'toLocale*String() đổi theo ngôn ngữ trình duyệt, không đúng dd/MM/yyyy'],
  [/Intl\.DateTimeFormat/, 'Intl.DateTimeFormat không theo chuẩn dd/MM/yyyy'],
  [/\bformatDay\b|\bformatISODay\b/, 'hàm định dạng ngày tự viết: dùng formatDate của shared-ui'],
  [/\.toUTCString\(|\bString\(\s*new Date/, 'chuỗi ngày thô của JavaScript'],
];

describe('định dạng ngày thống nhất', () => {
  const files = sources(SRC).filter((file) => !file.endsWith('maintenance-demo.ts'));

  it('có file để quét', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it.each(FORBIDDEN)('không còn %s trong mã nguồn (%s)', (pattern, reason) => {
    const offenders = files.filter((file) => pattern.test(readFileSync(file, 'utf8'))).map((file) => file.slice(SRC.length + 1));
    expect({ reason, offenders }).toEqual({ reason, offenders: [] });
  });

  it('không in thẳng ngày ISO ra màn hình: .toISOString().slice(0, 10) chỉ để đổi qua lại, không hiển thị', () => {
    // Cho phép: cộng chu kỳ theo UTC (schedule-rules), serial Excel (matrix-import). Không cho phép ở file giao diện .tsx.
    const offenders = files.filter((file) => file.endsWith('.tsx') && /toISOString\(\)\.slice\(0,\s*10\)/.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
