/**
 * Tuỳ chỉnh giao diện khối chào ở Trang chủ ("Xin chào, ..."): màu nền (đơn sắc hoặc dải màu), màu chữ chính, chữ phụ, màu nhấn
 * cho tên và các con số, cỡ chữ (tiêu đề, mô tả, nút) và font chữ.
 *
 * Lưu theo người dùng ở máy chủ để đồng bộ web và mobile; quản trị công ty có thể đặt mặc định chung, người dùng ghi đè được.
 * Máy chủ chỉ nhận giá trị đã kiểm (màu `#rrggbb`, số nguyên trong khoảng, font trong danh sách cho phép) nên không thể chèn CSS.
 * Mọi logic thuần (kiểm đầu vào, ghép mặc định, tương phản) nằm ở đây để web, API và test dùng chung; mobile đọc giá trị đã ghép.
 */

import { contrastOn, luminance, parseHex } from './ui-theme-color.js';
import { UI_THEME_FONTS, type UiThemeFont } from './ui-theme.js';

export type HomeHeroBackgroundMode = 'solid' | 'gradient';

export interface HomeHeroSettings {
  readonly bgMode: HomeHeroBackgroundMode;
  /** Màu nền (đơn sắc) hoặc màu đầu của dải màu. */
  readonly bgFrom: string;
  /** Màu cuối của dải màu (bỏ qua khi nền đơn sắc). */
  readonly bgTo: string;
  /** Hướng dải màu, độ (0 = từ dưới lên, 90 = từ trái sang phải, 135 = chéo xuống phải). */
  readonly bgAngle: number;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly accent: string;
  /** Cỡ chữ tiêu đề lời chào (px). */
  readonly titleSize: number;
  /** Cỡ chữ đoạn mô tả (px). */
  readonly bodySize: number;
  /** Cỡ chữ ba nút (px). */
  readonly buttonSize: number;
  /** Mã font trong `UI_THEME_FONTS`; `default` là font chính của ứng dụng. */
  readonly fontFamily: string;
}

export type HomeHeroOverrides = Partial<HomeHeroSettings>;

/** Mặc định (đã chọn để mọi chữ đạt tương phản WCAG AA 4,5:1 trên cả hai đầu dải màu). */
export const HOME_HERO_DEFAULTS: HomeHeroSettings = {
  bgMode: 'gradient',
  bgFrom: '#072144',
  bgTo: '#0a5a96',
  bgAngle: 135,
  textPrimary: '#ffffff',
  textSecondary: '#e6eef8',
  accent: '#8be1ff',
  titleSize: 26,
  bodySize: 14,
  buttonSize: 14,
  fontFamily: 'default',
};

export const HOME_HERO_MIN_CONTRAST = 4.5;

export const HOME_HERO_SIZE_LIMITS = {
  titleSize: { min: 18, max: 40 },
  bodySize: { min: 12, max: 20 },
  buttonSize: { min: 11, max: 18 },
  bgAngle: { min: 0, max: 360 },
} as const;

export const HOME_HERO_FIELD_LABELS: Readonly<Record<keyof HomeHeroSettings, string>> = {
  bgMode: 'Kiểu nền',
  bgFrom: 'Màu nền (màu đầu)',
  bgTo: 'Màu cuối của dải màu',
  bgAngle: 'Hướng dải màu',
  textPrimary: 'Màu chữ chính',
  textSecondary: 'Màu chữ phụ',
  accent: 'Màu nhấn (tên và con số)',
  titleSize: 'Cỡ chữ lời chào',
  bodySize: 'Cỡ chữ mô tả',
  buttonSize: 'Cỡ chữ nút',
  fontFamily: 'Font chữ',
};

export interface HomeHeroPreset {
  readonly id: string;
  readonly label: string;
  readonly values: Pick<HomeHeroSettings, 'bgMode' | 'bgFrom' | 'bgTo' | 'bgAngle' | 'textPrimary' | 'textSecondary' | 'accent'>;
}

/** Bộ màu dựng sẵn; test bảo đảm mọi bộ đạt tương phản. */
export const HOME_HERO_PRESETS: readonly HomeHeroPreset[] = [
  { id: 'ocean', label: 'Xanh đại dương (mặc định)', values: { bgMode: 'gradient', bgFrom: '#072144', bgTo: '#0a5a96', bgAngle: 135, textPrimary: '#ffffff', textSecondary: '#e6eef8', accent: '#8be1ff' } },
  { id: 'forest', label: 'Xanh rừng', values: { bgMode: 'gradient', bgFrom: '#052e16', bgTo: '#166534', bgAngle: 135, textPrimary: '#ffffff', textSecondary: '#e7f5ec', accent: '#bbf7d0' } },
  { id: 'sunset', label: 'Hoàng hôn', values: { bgMode: 'gradient', bgFrom: '#4c1d95', bgTo: '#9a3412', bgAngle: 120, textPrimary: '#ffffff', textSecondary: '#fdf2e9', accent: '#fde68a' } },
  { id: 'graphite', label: 'Than chì', values: { bgMode: 'gradient', bgFrom: '#0f172a', bgTo: '#334155', bgAngle: 135, textPrimary: '#ffffff', textSecondary: '#e2e8f0', accent: '#fcd34d' } },
  { id: 'wine', label: 'Đỏ rượu', values: { bgMode: 'gradient', bgFrom: '#4a0d1c', bgTo: '#9f1239', bgAngle: 135, textPrimary: '#ffffff', textSecondary: '#ffe4ea', accent: '#fecdd3' } },
  { id: 'paper', label: 'Nền sáng', values: { bgMode: 'solid', bgFrom: '#eef4fb', bgTo: '#eef4fb', bgAngle: 135, textPrimary: '#0f172a', textSecondary: '#334155', accent: '#1d4ed8' } },
  { id: 'solid-navy', label: 'Xanh navy đơn sắc', values: { bgMode: 'solid', bgFrom: '#0b2a55', bgTo: '#0b2a55', bgAngle: 135, textPrimary: '#ffffff', textSecondary: '#e6eef8', accent: '#93e0ff' } },
];

const HEX = /^#[0-9a-fA-F]{6}$/;
const COLOR_KEYS = ['bgFrom', 'bgTo', 'textPrimary', 'textSecondary', 'accent'] as const;
const INT_KEYS = ['titleSize', 'bodySize', 'buttonSize', 'bgAngle'] as const;
const KNOWN_KEYS: ReadonlySet<string> = new Set(Object.keys(HOME_HERO_DEFAULTS));

export interface HomeHeroSanitized {
  readonly value: HomeHeroOverrides;
  readonly errors: string[];
}

/**
 * Kiểm và chuẩn hoá phần người dùng muốn đổi. Khoá lạ, hoặc giá trị rỗng/null (= về mặc định), bị bỏ qua không báo lỗi;
 * giá trị có mặt mà sai thì ghi vào `errors` (nơi gọi từ chối cả lượt, không ghi một phần).
 */
export function sanitizeHomeHeroOverrides(input: unknown): HomeHeroSanitized {
  const value: Record<string, string | number> = {};
  const errors: string[] = [];
  if (input === undefined || input === null) return { value, errors };
  if (typeof input !== 'object' || Array.isArray(input)) return { value, errors: ['Cấu hình khối chào phải là một đối tượng.'] };
  const record = input as Record<string, unknown>;
  for (const [key, raw] of Object.entries(record)) {
    if (!KNOWN_KEYS.has(key) || raw === null || raw === undefined || raw === '') continue;
    const label = HOME_HERO_FIELD_LABELS[key as keyof HomeHeroSettings];
    if ((COLOR_KEYS as readonly string[]).includes(key)) {
      if (typeof raw !== 'string' || !HEX.test(raw)) errors.push(`${label}: cần mã màu dạng #rrggbb.`);
      else value[key] = raw.toLowerCase();
    } else if ((INT_KEYS as readonly string[]).includes(key)) {
      const limits = HOME_HERO_SIZE_LIMITS[key as (typeof INT_KEYS)[number]];
      const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{1,3}$/.test(raw) ? Number(raw) : Number.NaN;
      if (!Number.isInteger(parsed) || parsed < limits.min || parsed > limits.max) errors.push(`${label}: số nguyên từ ${limits.min} đến ${limits.max}.`);
      else value[key] = parsed;
    } else if (key === 'bgMode') {
      if (raw !== 'solid' && raw !== 'gradient') errors.push(`${label}: chỉ nhận "solid" hoặc "gradient".`);
      else value[key] = raw;
    } else if (key === 'fontFamily') {
      if (typeof raw !== 'string' || !UI_THEME_FONTS.some((font) => font.id === raw)) errors.push(`${label}: font không nằm trong danh sách cho phép.`);
      else value[key] = raw;
    }
  }
  return { value: value as HomeHeroOverrides, errors };
}

/** Ghép theo thứ tự ưu tiên: mặc định hệ thống, mặc định công ty, tuỳ chỉnh của người dùng. Không sửa màu. */
export function mergeHomeHero(company: HomeHeroOverrides | undefined, user: HomeHeroOverrides | undefined): HomeHeroSettings {
  return { ...HOME_HERO_DEFAULTS, ...(company ?? {}), ...(user ?? {}) };
}

/** Tỉ lệ tương phản WCAG giữa hai màu `#rrggbb` (1 đến 21). */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Các màu nền thật sự xuất hiện (một màu nếu nền đơn sắc, hai đầu nếu dải màu): chữ phải đọc được trên mọi màu. */
export function homeHeroBackgroundStops(settings: Pick<HomeHeroSettings, 'bgMode' | 'bgFrom' | 'bgTo'>): string[] {
  return settings.bgMode === 'solid' ? [settings.bgFrom] : [settings.bgFrom, settings.bgTo];
}

export interface HomeHeroContrastIssue {
  readonly field: 'textPrimary' | 'textSecondary' | 'accent';
  readonly label: string;
  /** Tỉ lệ thấp nhất trên các màu nền. */
  readonly ratio: number;
  readonly min: number;
}

const TEXT_FIELDS = ['textPrimary', 'textSecondary', 'accent'] as const;

function worstRatio(color: string, stops: readonly string[]): number {
  return Math.min(...stops.map((stop) => contrastRatio(color, stop)));
}

/** Màu chữ nào chưa đạt tương phản tối thiểu so với nền. Rỗng nghĩa là đạt. */
export function homeHeroContrastIssues(settings: HomeHeroSettings, min: number = HOME_HERO_MIN_CONTRAST): HomeHeroContrastIssue[] {
  const stops = homeHeroBackgroundStops(settings);
  const issues: HomeHeroContrastIssue[] = [];
  for (const field of TEXT_FIELDS) {
    const ratio = worstRatio(settings[field], stops);
    if (ratio < min) issues.push({ field, label: HOME_HERO_FIELD_LABELS[field], ratio: Math.round(ratio * 100) / 100, min });
  }
  return issues;
}

/** Trắng hoặc đen (#18181b), bên nào đọc rõ hơn trên mọi màu nền. */
function readableOn(stops: readonly string[]): string {
  if (stops.length === 1) return contrastOn(stops[0] as string);
  return worstRatio('#ffffff', stops) >= worstRatio('#18181b', stops) ? '#ffffff' : '#18181b';
}

/**
 * Cấu hình dùng khi vẽ: ghép rồi ép tương phản. Màu chữ nào không đạt thì thay bằng trắng hoặc đen đọc rõ nhất, nên dù công
 * ty đổi mặc định sau khi người dùng đã chọn, hay dữ liệu cũ, chữ vẫn đọc được. Phần đã đạt thì giữ nguyên.
 */
export function resolveHomeHero(company: HomeHeroOverrides | undefined, user: HomeHeroOverrides | undefined): HomeHeroSettings {
  const merged = mergeHomeHero(company, user);
  const fix = homeHeroContrastIssues(merged);
  if (fix.length === 0) return merged;
  const fallback = readableOn(homeHeroBackgroundStops(merged));
  const out: Record<string, string | number> = { ...merged };
  for (const issue of fix) out[issue.field] = fallback;
  return out as unknown as HomeHeroSettings;
}

export interface HomeHeroResponse {
  /** Phần người dùng đã chỉnh (rỗng: chưa chỉnh). */
  readonly user: HomeHeroOverrides;
  /** Mặc định chung do quản trị công ty đặt (rỗng: dùng mặc định hệ thống). */
  readonly company: HomeHeroOverrides;
  /** Giá trị cuối cùng để vẽ (đã ghép và ép tương phản). Web và mobile dùng đúng bản này. */
  readonly effective: HomeHeroSettings;
  /** Thời điểm đổi gần nhất (ISO), `null` nếu chưa ai chỉnh. */
  readonly updatedAt: string | null;
}

export function buildHomeHeroResponse(company: HomeHeroOverrides, user: HomeHeroOverrides, updatedAt: string | null): HomeHeroResponse {
  return { user, company, effective: resolveHomeHero(company, user), updatedAt };
}

export interface HomeHeroCss {
  /** Giá trị `background` (một màu hoặc `linear-gradient(...)`). */
  readonly background: string;
  /** Biến CSS đặt trên chính khối chào (không đặt ở `:root`, nên không ảnh hưởng khối khác). */
  readonly vars: Readonly<Record<string, string>>;
  /** `font-family` cần đặt; `null` là kế thừa font của ứng dụng. */
  readonly fontStack: string | null;
  /** Tệp CSS của font tự lưu cần nạp (nếu có). */
  readonly fontCss: string | null;
}

export function homeHeroFont(id: string): UiThemeFont | undefined {
  return UI_THEME_FONTS.find((font) => font.id === id);
}

export function homeHeroBackground(settings: Pick<HomeHeroSettings, 'bgMode' | 'bgFrom' | 'bgTo' | 'bgAngle'>): string {
  return settings.bgMode === 'solid' ? settings.bgFrom : `linear-gradient(${settings.bgAngle}deg, ${settings.bgFrom} 0%, ${settings.bgTo} 100%)`;
}

/** Biến CSS cho khối chào. Mọi giá trị đã qua `sanitizeHomeHeroOverrides` hoặc là hằng, nên an toàn để đặt vào `style`. */
export function homeHeroCss(settings: HomeHeroSettings): HomeHeroCss {
  const font = homeHeroFont(settings.fontFamily);
  const [r, g, b] = parseHex(settings.textPrimary);
  return {
    background: homeHeroBackground(settings),
    vars: {
      '--hero-text': settings.textPrimary,
      '--hero-text-muted': settings.textSecondary,
      '--hero-accent': settings.accent,
      '--hero-title-size': `${settings.titleSize}px`,
      '--hero-body-size': `${settings.bodySize}px`,
      '--hero-button-size': `${settings.buttonSize}px`,
      '--hero-line': `rgba(${r}, ${g}, ${b}, 0.28)`,
      '--hero-chip': `rgba(${r}, ${g}, ${b}, 0.12)`,
    },
    fontStack: font?.stack ?? null,
    fontCss: font?.css ?? null,
  };
}
