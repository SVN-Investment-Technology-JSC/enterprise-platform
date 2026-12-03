/**
 * Lọc nhanh dự án theo NGÀY TẠO (nút "Ngày tạo" trên thanh công cụ trang Dự án): chọn sẵn một khoảng hay tự nhập từ ngày
 * đến ngày. Ngày tạo là mốc ISO có giờ; so theo ngày ở giờ máy người dùng (dự án tạo 20 giờ ngày 3 là ngày 3, không phải
 * ngày 3 UTC).
 */

export const CREATED_RANGE_PRESETS = [
  { key: 'today', label: 'Hôm nay' },
  { key: 'last_7_days', label: '7 ngày qua' },
  { key: 'last_30_days', label: '30 ngày qua' },
  { key: 'this_month', label: 'Tháng này' },
  { key: 'last_month', label: 'Tháng trước' },
  { key: 'this_year', label: 'Năm nay' },
] as const;

export type CreatedRangePreset = (typeof CREATED_RANGE_PRESETS)[number]['key'];

/** Không lọc (`preset` rỗng), một khoảng chọn sẵn, hoặc tự nhập (`custom`, có thể chỉ một đầu). */
export interface CreatedRange {
  readonly preset: '' | CreatedRangePreset | 'custom';
  /** `YYYY-MM-DD`, chỉ dùng khi `custom`. */
  readonly from?: string;
  readonly to?: string;
}

export const NO_CREATED_RANGE: CreatedRange = { preset: '' };

const pad = (value: number) => String(value).padStart(2, '0');
const dayKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Khoảng ngày (gồm cả hai đầu) của lựa chọn, tính theo `today`. Đầu nào vắng thì không chặn đầu đó. */
export function resolveCreatedRange(range: CreatedRange, today: Date): { from?: string; to?: string } {
  const year = today.getFullYear();
  const month = today.getMonth();
  const daysAgo = (days: number) => dayKey(new Date(year, month, today.getDate() - days));
  switch (range.preset) {
    case '':
      return {};
    case 'today':
      return { from: dayKey(today), to: dayKey(today) };
    case 'last_7_days':
      return { from: daysAgo(6), to: dayKey(today) };
    case 'last_30_days':
      return { from: daysAgo(29), to: dayKey(today) };
    case 'this_month':
      return { from: dayKey(new Date(year, month, 1)), to: dayKey(new Date(year, month + 1, 0)) };
    case 'last_month':
      return { from: dayKey(new Date(year, month - 1, 1)), to: dayKey(new Date(year, month, 0)) };
    case 'this_year':
      return { from: `${year}-01-01`, to: `${year}-12-31` };
    case 'custom': {
      const from = range.from && PLAIN_DATE.test(range.from) ? range.from : undefined;
      const to = range.to && PLAIN_DATE.test(range.to) ? range.to : undefined;
      // Nhập ngược (từ sau đến) thì đổi chỗ thay vì ra danh sách rỗng.
      return from && to && from > to ? { from: to, to: from } : { from, to };
    }
  }
}

/** Đang lọc không: chọn sẵn, hoặc tự nhập có ít nhất một đầu. */
export function isCreatedRangeActive(range: CreatedRange): boolean {
  const { from, to } = resolveCreatedRange(range, new Date());
  return Boolean(from || to);
}

/** Dự án tạo lúc `createdAt` có nằm trong khoảng không. Chưa lọc thì mọi dự án đều qua; đang lọc mà thiếu ngày tạo thì loại. */
export function matchCreatedRange(createdAt: string | undefined, range: CreatedRange, today: Date): boolean {
  const { from, to } = resolveCreatedRange(range, today);
  if (!from && !to) return true;
  if (!createdAt) return false;
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return false;
  const day = dayKey(created);
  return (!from || day >= from) && (!to || day <= to);
}

const display = (value: string) => `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}`;

/** Chữ trên nút: "Ngày tạo", "Ngày tạo: Tháng này", "Ngày tạo: 01/12/2026 – 03/12/2026", "Ngày tạo: từ 01/12/2026". */
export function createdRangeLabel(range: CreatedRange): string {
  const preset = CREATED_RANGE_PRESETS.find((entry) => entry.key === range.preset);
  if (preset) return `Ngày tạo: ${preset.label}`;
  if (range.preset !== 'custom') return 'Ngày tạo';
  const { from, to } = resolveCreatedRange(range, new Date());
  if (from && to) return from === to ? `Ngày tạo: ${display(from)}` : `Ngày tạo: ${display(from)} – ${display(to)}`;
  if (from) return `Ngày tạo: từ ${display(from)}`;
  if (to) return `Ngày tạo: đến ${display(to)}`;
  return 'Ngày tạo';
}

/** Nhận lại giá trị đã lưu (bộ nhớ phiên): sai dạng thì coi như không lọc. */
export function parseCreatedRange(value: unknown): CreatedRange {
  if (typeof value !== 'object' || value === null) return NO_CREATED_RANGE;
  const { preset, from, to } = value as Record<string, unknown>;
  const known = preset === 'custom' || CREATED_RANGE_PRESETS.some((entry) => entry.key === preset);
  if (!known) return NO_CREATED_RANGE;
  if (preset !== 'custom') return { preset: preset as CreatedRangePreset };
  return {
    preset: 'custom',
    ...(typeof from === 'string' && PLAIN_DATE.test(from) ? { from } : {}),
    ...(typeof to === 'string' && PLAIN_DATE.test(to) ? { to } : {}),
  };
}
