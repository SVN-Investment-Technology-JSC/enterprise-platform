/** Trạng thái chuẩn của thiết bị, tài sản (khoá enum lưu trong DB). */
export const ASSET_STATUSES = ['OPERATING', 'STOPPED', 'MAINTENANCE', 'DISPOSED'] as const;
export type AssetStatusKey = (typeof ASSET_STATUSES)[number];

const fold = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim();

/** Nhãn tiếng Việt (và biến thể không dấu, tiếng Anh) → khoá chuẩn. Khoá so sánh đã bỏ dấu, chữ thường. */
const ALIASES: Readonly<Record<string, AssetStatusKey>> = {
  operating: 'OPERATING',
  'dang van hanh': 'OPERATING',
  'van hanh': 'OPERATING',
  'hoat dong': 'OPERATING',
  'dang hoat dong': 'OPERATING',
  'dang su dung': 'OPERATING',
  active: 'OPERATING',
  stopped: 'STOPPED',
  'dang dung': 'STOPPED',
  'ngung hoat dong': 'STOPPED',
  'tam dung': 'STOPPED',
  maintenance: 'MAINTENANCE',
  'dang bao tri': 'MAINTENANCE',
  'bao tri': 'MAINTENANCE',
  'dang sua chua': 'MAINTENANCE',
  disposed: 'DISPOSED',
  'da thanh ly': 'DISPOSED',
  'thanh ly': 'DISPOSED',
};

/**
 * Chuẩn hoá trạng thái thiết bị về khoá enum. Trống, null → undefined (giữ nguyên/mặc định ở nơi gọi). Giá trị lạ không
 * đoán được trả lại nguyên văn để không làm mất dữ liệu.
 */
export function normalizeAssetStatus(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  const text = String(value).trim();
  if (!text) return undefined;
  const upper = text.toUpperCase();
  if ((ASSET_STATUSES as readonly string[]).includes(upper)) return upper;
  return ALIASES[fold(text)] ?? text;
}

/**
 * Mọi giá trị DB cùng nghĩa với `status` chuẩn, để lọc SQL (`status = ANY(...)`) tới khi dữ liệu cũ được chuyển (migration
 * `normalize-asset-status`). Gồm khoá chuẩn và các nhãn tiếng Việt phổ biến, có dấu và không dấu.
 */
export function assetStatusEquivalents(status: AssetStatusKey): string[] {
  const values = new Set<string>([status]);
  for (const [alias, key] of Object.entries(ALIASES)) {
    if (key !== status) continue;
    values.add(alias);
    values.add(alias.charAt(0).toUpperCase() + alias.slice(1));
  }
  // Nhãn có dấu đúng như giao diện (các giá trị thực tế đã ghi vào DB).
  const labelled: Record<AssetStatusKey, string[]> = {
    OPERATING: ['Đang vận hành', 'Đang hoạt động'],
    STOPPED: ['Đang dừng'],
    MAINTENANCE: ['Đang bảo trì'],
    DISPOSED: ['Đã thanh lý'],
  };
  for (const label of labelled[status]) values.add(label);
  return [...values];
}

/** Thiết bị đang vận hành (đủ điều kiện cấp phát) theo nghĩa, kể cả khi trạng thái chưa chuẩn hoá hay để trống. */
export function isOperatingStatus(status: string | null | undefined): boolean {
  const normalized = normalizeAssetStatus(status);
  return normalized === undefined || normalized === 'OPERATING';
}
