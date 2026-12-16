/**
 * Quy tắc đánh mã tự động cho hàng hóa và dịch vụ, dùng chung cho server (cấp mã khi tạo) và giao diện (xem trước ở
 * Cài đặt và form).
 *
 * Cùng cách làm với mã dự án của phân hệ Công việc: quy tắc là một mẫu gồm chữ cố định và token, vd `HH_{SO:4}` →
 * `HH_0001`, `DV_{NAM2}{SO:3}` → `DV26001`. Số thứ tự đếm riêng theo phần đứng trước và sau nó, nên `DV_{NAM}_…` sang
 * năm mới tự về 001. Khác mã dự án ở một điểm: người dùng vẫn được tự gõ mã; để trống thì hệ thống cấp.
 */

export const DEFAULT_GOODS_CODE_TEMPLATE = 'HH_{SO:4}';
export const DEFAULT_SERVICE_CODE_TEMPLATE = 'DV_{SO:3}';

/** Độ dài tối đa của mã mặt hàng (khớp cột `materials.code`). */
export const MATERIAL_CODE_MAX_LENGTH = 100;
/** Mã tự sinh giữ ngắn hơn trần để còn chỗ cho mã con và hậu tố. */
const GENERATED_CODE_MAX_LENGTH = 50;

export const MATERIAL_CODE_TOKENS = [
  { token: '{NAM}', label: 'Năm tạo, 4 chữ số (2026)' },
  { token: '{NAM2}', label: 'Năm tạo, 2 chữ số (26)' },
  { token: '{THANG}', label: 'Tháng tạo, 2 chữ số (01–12)' },
  { token: '{SO:4}', label: 'Số thứ tự, đủ số chữ số ghi sau dấu hai chấm (2–6), vd {SO:3} → 001' },
] as const;

/** Nhóm mặt hàng có quy tắc riêng. */
export type MaterialCodeGroup = 'GOODS' | 'SERVICE';

export interface MaterialCodeRule {
  readonly template: string;
}

/** Cài đặt đánh số mã của Kho: mỗi nhóm một quy tắc. */
export interface InventoryNumberingSettings {
  readonly goods: MaterialCodeRule;
  readonly service: MaterialCodeRule;
}

export const DEFAULT_NUMBERING_SETTINGS: InventoryNumberingSettings = {
  goods: { template: DEFAULT_GOODS_CODE_TEMPLATE },
  service: { template: DEFAULT_SERVICE_CODE_TEMPLATE },
};

export interface MaterialCodeContext {
  readonly year: number;
  /** 1–12. */
  readonly month: number;
}

/** Mã sau khi điền token, tách quanh số thứ tự. */
export interface MaterialCodeParts {
  readonly prefix: string;
  readonly suffix: string;
  /** Số chữ số tối thiểu của số thứ tự. */
  readonly width: number;
}

/** Mã dự kiến cho mặt hàng sắp tạo; server cấp số cuối cùng lúc lưu. */
export interface MaterialCodePreview {
  readonly code: string;
}

const TOKEN = /\{(NAM2|NAM|THANG|SO:(\d))\}/g;
const LITERAL = /^[A-Z0-9_-]*$/;
const MIN_WIDTH = 2;
const MAX_WIDTH = 6;

/** Chuẩn hoá quy tắc người dùng gõ: bỏ khoảng trắng, chữ in hoa. */
export function normalizeMaterialCodeTemplate(template: string): string {
  return String(template ?? '')
    .replace(/\s+/g, '')
    .toUpperCase();
}

/** Lỗi của quy tắc (để hiện cho người đặt), hoặc `undefined` khi hợp lệ. */
export function materialCodeTemplateError(template: string): string | undefined {
  const value = normalizeMaterialCodeTemplate(template);
  if (!value) return 'Quy tắc mã không được để trống.';
  const numbers = [...value.matchAll(TOKEN)].filter((match) => match[1]?.startsWith('SO'));
  if (numbers.length !== 1) return 'Quy tắc phải có đúng một token số thứ tự, vd {SO:4}.';
  const width = Number(numbers[0]?.[2]);
  if (width < MIN_WIDTH || width > MAX_WIDTH) {
    return `Số chữ số của {SO:n} phải từ ${MIN_WIDTH} đến ${MAX_WIDTH}.`;
  }
  const literal = value.replace(TOKEN, '');
  if (/[{}]/.test(literal)) return 'Token không hợp lệ. Dùng {NAM}, {NAM2}, {THANG}, {SO:n}.';
  if (!LITERAL.test(literal)) {
    return 'Ngoài các token, quy tắc chỉ được có chữ in hoa không dấu, số, gạch ngang (-) và gạch dưới (_).';
  }
  const sample = materialCodeParts(value, { year: 2026, month: 1 });
  if (sample.prefix.length + sample.width + sample.suffix.length > GENERATED_CODE_MAX_LENGTH) {
    return `Mã sinh ra dài quá ${GENERATED_CODE_MAX_LENGTH} ký tự; rút ngắn quy tắc.`;
  }
  if (!/^[A-Z0-9]/.test(sample.prefix || '0')) return 'Mã phải bắt đầu bằng chữ hoặc số.';
  return undefined;
}

/** Điền token (trừ số thứ tự) và tách mã quanh số thứ tự. */
export function materialCodeParts(template: string, context: MaterialCodeContext): MaterialCodeParts {
  const value = normalizeMaterialCodeTemplate(template);
  let width = 0;
  let prefix = '';
  let suffix = '';
  let seenNumber = false;
  let last = 0;
  const append = (text: string) => {
    if (seenNumber) suffix += text;
    else prefix += text;
  };
  for (const match of value.matchAll(TOKEN)) {
    append(value.slice(last, match.index));
    last = (match.index ?? 0) + match[0].length;
    const token = match[1] ?? '';
    if (token.startsWith('SO')) {
      width = Number(match[2]);
      seenNumber = true;
    } else if (token === 'NAM') append(String(context.year));
    else if (token === 'NAM2') append(String(context.year % 100).padStart(2, '0'));
    else if (token === 'THANG') append(String(context.month).padStart(2, '0'));
  }
  append(value.slice(last));
  return { prefix, suffix, width: width || MIN_WIDTH };
}

/** Mã hoàn chỉnh với số thứ tự `sequence`. */
export function formatMaterialCode(parts: MaterialCodeParts, sequence: number): string {
  return `${parts.prefix}${String(sequence).padStart(parts.width, '0')}${parts.suffix}`;
}

/**
 * Số thứ tự kế tiếp: lớn nhất trong các mã đã có cùng phần đầu và phần cuối, cộng một. Mã có số dài hơn độ rộng
 * (vd 1000 với {SO:3}) vẫn được tính, để dãy không quay lại số đã dùng. Mã gõ tay không khớp mẫu bị bỏ qua.
 */
export function nextMaterialCodeNumber(parts: MaterialCodeParts, existingCodes: readonly string[]): number {
  let max = 0;
  for (const raw of existingCodes) {
    const code = raw.toUpperCase();
    if (!code.startsWith(parts.prefix) || !code.endsWith(parts.suffix)) continue;
    const middle = code.slice(parts.prefix.length, code.length - parts.suffix.length);
    if (!/^\d+$/.test(middle)) continue;
    max = Math.max(max, Number(middle));
  }
  return max + 1;
}
