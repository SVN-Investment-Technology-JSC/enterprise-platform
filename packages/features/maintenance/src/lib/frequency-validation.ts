import type {
  MaintenanceFrequencyCatalog,
  MaintenanceFrequencyOption,
} from '@enterprise-platform/contracts-maintenance';

/** Số tần suất tối đa máy chủ giữ lại; dòng thứ 41 trở đi bị bỏ lặng lẽ nên giao diện chặn từ đầu. */
export const MAX_FREQUENCIES = 40;
export const MIN_INTERVAL_COUNT = 1;
export const MAX_INTERVAL_COUNT = 120;

const INTERVAL_UNITS: readonly MaintenanceFrequencyOption['intervalUnit'][] = ['day', 'week', 'month', 'year'];

/** Bỏ dấu và chuẩn hoá tên thành mã cấu hình (chữ thường, gạch nối). */
export function toFrequencyCode(label: string): string {
  return label
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Mã chưa bị trùng: thêm hậu tố -2, -3... khi tên cho ra mã đã có. */
export function uniqueFrequencyCode(label: string, taken: ReadonlySet<string>): string {
  const stem = toFrequencyCode(label) || 'tan-suat';
  let code = stem;
  let suffix = 2;
  while (taken.has(code)) code = `${stem}-${suffix++}`;
  return code;
}

const isValidCount = (count: unknown): boolean => {
  const value = Number(count);
  return Number.isInteger(value) && value >= MIN_INTERVAL_COUNT && value <= MAX_INTERVAL_COUNT;
};

export interface FrequencyFieldErrors {
  label?: string;
  count?: string;
}

/**
 * Kiểm hai ô của biểu mẫu tần suất, báo ngay dưới ô. `otherLabels` là tên các tần suất khác (trừ chính dòng đang sửa):
 * trùng tên (không phân biệt hoa thường) làm người chọn lịch không phân biệt được hai dòng.
 */
export function validateFrequencyFields(
  input: { readonly label: string; readonly count: number | string },
  otherLabels: readonly string[],
): FrequencyFieldErrors {
  const errors: FrequencyFieldErrors = {};
  const label = input.label.trim();
  if (!label) errors.label = 'Nhập tên tần suất.';
  else if (otherLabels.some((other) => other.trim().toLowerCase() === label.toLowerCase())) {
    errors.label = 'Đã có tần suất tên này. Hãy đặt tên khác để dễ phân biệt khi chọn.';
  }
  if (!isValidCount(input.count)) {
    errors.count = `Số kỳ phải là số nguyên từ ${MIN_INTERVAL_COUNT} đến ${MAX_INTERVAL_COUNT}.`;
  }
  return errors;
}

/**
 * Kiểm danh mục tần suất trước khi lưu, để báo lỗi ngay thay vì chờ máy chủ từ chối. Cùng luật với máy chủ: có ít nhất
 * một dòng, mã không trùng, tên không trống, đơn vị hợp lệ, số kỳ nguyên từ 1 đến 120; thêm giới hạn 40 dòng mà máy
 * chủ âm thầm cắt.
 */
export function validateFrequencyDraft(catalog: MaintenanceFrequencyCatalog): string[] {
  if (catalog.options.length === 0) return ['Danh mục tần suất phải có ít nhất một dòng.'];
  const errors: string[] = [];
  if (catalog.options.length > MAX_FREQUENCIES) {
    errors.push(`Danh mục chỉ giữ tối đa ${MAX_FREQUENCIES} tần suất.`);
  }
  const seen = new Set<string>();
  catalog.options.forEach((option, index) => {
    const name = option.label.trim() ? `"${option.label.trim()}"` : `Dòng ${index + 1}`;
    const code = option.code.trim().toLowerCase();
    if (!code) errors.push(`${name}: thiếu mã tần suất.`);
    else if (seen.has(code)) errors.push(`${name}: mã "${code}" bị trùng.`);
    seen.add(code);
    if (!option.label.trim()) errors.push(`${name}: tên tần suất không được để trống.`);
    if (!INTERVAL_UNITS.includes(option.intervalUnit)) errors.push(`${name}: đơn vị chu kỳ không hợp lệ.`);
    if (!isValidCount(option.intervalCount)) {
      errors.push(`${name}: số kỳ phải là số nguyên từ ${MIN_INTERVAL_COUNT} đến ${MAX_INTERVAL_COUNT}.`);
    }
  });
  return errors;
}
