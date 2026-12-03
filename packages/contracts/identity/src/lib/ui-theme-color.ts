/**
 * Bảng sắc độ (ramp) sinh từ MỘT màu gốc, cho giao diện cấu hình theo công ty.
 *
 * Vấn đề cũ: mỗi nơi trong giao diện khoá cứng một mã màu riêng (hàng trăm mã), nên đổi "màu chủ đạo" chỉ đổi đúng một mã và các sắc
 * độ đi kèm (đậm hơn, nhạt hơn, nền mờ, viền) vẫn giữ màu cũ, ra nút nửa đỏ nửa vàng. Giờ mỗi HỌ MÀU có một màu gốc và 11 bậc sinh
 * ra từ nó; mọi nơi dùng màu của họ đó lấy đúng một bậc (`--ept-<họ>-<bậc>`), nên đổi màu gốc là cả họ đổi theo, đồng bộ.
 *
 * Họ màu: `primary` (thương hiệu, vàng), `info` (xanh dương: liên kết, thông tin), `success` (xanh lá), `warning` (cam), `danger` (đỏ).
 */

export const COLOR_STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
export type ColorStep = (typeof COLOR_STEPS)[number];
export type ColorFamily = 'primary' | 'info' | 'success' | 'warning' | 'danger';
export const COLOR_FAMILIES: readonly ColorFamily[] = ['primary', 'info', 'success', 'warning', 'danger'];

/** Màu gốc mặc định của từng họ (bậc 500). */
export const FAMILY_DEFAULT_BASE: Readonly<Record<ColorFamily, string>> = {
  primary: '#ffc90a',
  info: '#2563eb',
  success: '#16a34a',
  warning: '#f59e0b',
  danger: '#dc2626',
};

/** Trộn với trắng (tint) hoặc đen (shade) theo bậc; bậc 500 là màu gốc. */
const MIX: Readonly<Record<ColorStep, { readonly with: 'white' | 'black'; readonly amount: number }>> = {
  50: { with: 'white', amount: 0.92 },
  100: { with: 'white', amount: 0.84 },
  200: { with: 'white', amount: 0.68 },
  300: { with: 'white', amount: 0.5 },
  400: { with: 'white', amount: 0.25 },
  500: { with: 'white', amount: 0 },
  600: { with: 'black', amount: 0.12 },
  700: { with: 'black', amount: 0.28 },
  800: { with: 'black', amount: 0.44 },
  900: { with: 'black', amount: 0.6 },
  950: { with: 'black', amount: 0.76 },
};

const HEX = /^#[0-9a-f]{6}$/i;

export function parseHex(hex: string): [number, number, number] {
  if (!HEX.test(hex)) throw new Error(`Mã màu không hợp lệ: ${hex}`);
  return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)];
}

export function toHex(rgb: readonly [number, number, number]): string {
  return `#${rgb.map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')).join('')}`;
}

function mix(base: readonly [number, number, number], target: number, amount: number): [number, number, number] {
  return [base[0] + (target - base[0]) * amount, base[1] + (target - base[1]) * amount, base[2] + (target - base[2]) * amount];
}

/** 11 bậc của một màu gốc. */
export function colorRamp(base: string): Readonly<Record<ColorStep, string>> {
  const rgb = parseHex(base);
  const out = {} as Record<ColorStep, string>;
  for (const step of COLOR_STEPS) {
    const rule = MIX[step];
    out[step] = toHex(mix(rgb, rule.with === 'white' ? 255 : 0, rule.amount));
  }
  return out;
}

/** Độ sáng tương đối (WCAG), 0 là đen, 1 là trắng. */
export function luminance(hex: string): number {
  const channel = (value: number) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = parseHex(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Màu chữ đọc rõ nhất trên nền `background`: đen (#18181b) hoặc trắng, chọn bên có độ tương phản cao hơn. */
export function contrastOn(background: string): string {
  const light = luminance(background);
  const contrastWithDark = (light + 0.05) / (luminance('#18181b') + 0.05);
  const contrastWithWhite = 1.05 / (light + 0.05);
  return contrastWithDark >= contrastWithWhite ? '#18181b' : '#ffffff';
}

/** Họ Tailwind nào theo họ màu nào khi công ty đổi màu (Tailwind lấy màu từ biến `--color-<tên>-<bậc>`). */
export const TAILWIND_PALETTES: Readonly<Record<ColorFamily, readonly string[]>> = {
  primary: ['amber', 'yellow'],
  info: ['blue', 'sky', 'indigo', 'cyan'],
  success: ['green', 'emerald', 'teal', 'lime'],
  warning: ['orange'],
  danger: ['red', 'rose'],
};

/** Tông xám: bảng xám của Tailwind thay cho `slate` (chữ phụ, viền, nền nhạt trong mọi phân hệ). */
export const NEUTRAL_TONES: Readonly<Record<string, { readonly label: string; readonly ramp: Readonly<Record<ColorStep, string>> }>> = {
  slate: {
    label: 'Xám xanh (mặc định)',
    ramp: { 50: '#f8fafc', 100: '#f1f5f9', 200: '#e2e8f0', 300: '#cbd5e1', 400: '#94a3b8', 500: '#64748b', 600: '#475569', 700: '#334155', 800: '#1e293b', 900: '#0f172a', 950: '#020617' },
  },
  gray: {
    label: 'Xám trung tính',
    ramp: { 50: '#f9fafb', 100: '#f3f4f6', 200: '#e5e7eb', 300: '#d1d5db', 400: '#9ca3af', 500: '#6b7280', 600: '#4b5563', 700: '#374151', 800: '#1f2937', 900: '#111827', 950: '#030712' },
  },
  zinc: {
    label: 'Xám kẽm',
    ramp: { 50: '#fafafa', 100: '#f4f4f5', 200: '#e4e4e7', 300: '#d4d4d8', 400: '#a1a1aa', 500: '#71717a', 600: '#52525b', 700: '#3f3f46', 800: '#27272a', 900: '#18181b', 950: '#09090b' },
  },
  stone: {
    label: 'Xám ấm',
    ramp: { 50: '#fafaf9', 100: '#f5f5f4', 200: '#e7e5e4', 300: '#d6d3d1', 400: '#a8a29e', 500: '#78716c', 600: '#57534e', 700: '#44403c', 800: '#292524', 900: '#1c1917', 950: '#0c0a09' },
  },
};

export const NEUTRAL_TONE_IDS: readonly string[] = Object.keys(NEUTRAL_TONES);
