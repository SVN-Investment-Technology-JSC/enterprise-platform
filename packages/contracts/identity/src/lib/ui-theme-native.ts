/**
 * Giao diện của công ty ở dạng ĐÃ TÍNH ĐỦ, cho ứng dụng không dùng CSS (mobile Flutter).
 *
 * `uiThemeCss` chỉ sinh biến cho token công ty đã đổi (web giữ mặc định trong stylesheet), nên ứng dụng native không lấy được giá
 * trị cuối cùng từ đó. Ở đây mục nào cũng có giá trị cuối (giá trị công ty đặt, hoặc mặc định của token), bảng sắc độ của từng họ
 * màu đã sinh sẵn: mobile chỉ việc ánh xạ khoá sang theme của mình, không tự giữ mặc định hay tự sinh sắc độ. Mặc định lấy thẳng từ
 * `UI_THEME_TOKENS`, nên đổi hoặc thêm mặc định trên web là mobile nhận theo (kèm tệp chụp `mobile/web-theme-defaults.json` của
 * gói này, xem `docs/mobile-theme-sync.md`).
 */

import { COLOR_FAMILIES, COLOR_STEPS, NEUTRAL_TONES, colorRamp, contrastOn, type ColorFamily, type ColorStep } from './ui-theme-color.js';
import {
  FAMILY_KEY,
  UI_THEME_ROLES,
  UI_THEME_TOKENS,
  sanitizeUiThemeOverrides,
  uiThemeCss,
  type UiThemeConfig,
  type UiThemeCss,
  type UiThemeOverrides,
} from './ui-theme.js';

/** Tăng khi đổi CẤU TRÚC của `UiThemeNative` (đổi tên, bỏ, đổi kiểu trường) để mobile biết bản mình đọc được; thêm trường thì không cần. */
export const UI_THEME_NATIVE_VERSION = 1;

/** Bậc sắc độ dạng chuỗi ('50', '100', ... '950') → màu `#rrggbb`. */
export type UiThemeNativeRamp = Readonly<Record<string, string>>;

export interface UiThemeNativeFamily {
  /** Màu gốc (bậc 500): màu công ty đặt, hoặc mặc định của họ. */
  readonly base: string;
  readonly overridden: boolean;
  /** Màu chữ đọc rõ trên nền `base` (đen `#18181b` hoặc trắng). */
  readonly contrast: string;
  readonly ramp: UiThemeNativeRamp;
}

export interface UiThemeNativeRole {
  readonly size: number;
  readonly weight: number;
}

export interface UiThemeNativeColors {
  readonly text: string;
  readonly textSub: string;
  readonly textMuted: string;
  readonly bg: string;
  readonly surface: string;
  readonly border: string;
  readonly borderStrong: string;
  /** Màu liên kết: bậc 700 của họ thông tin (như `--ept-link` trên web). */
  readonly link: string;
}

/** Thang cỡ chữ (px). */
export interface UiThemeNativeFontSizes {
  readonly caption: number;
  readonly small: number;
  readonly body: number;
  readonly title: number;
  readonly heading: number;
}

/** Cỡ icon năm mức (px). */
export interface UiThemeNativeIcons {
  readonly xs: number;
  readonly sm: number;
  readonly md: number;
  readonly lg: number;
  readonly xl: number;
}

/** Bảng dữ liệu: số là px hoặc độ đậm, chuỗi là màu `#rrggbb` hoặc kiểu chữ (`none` | `uppercase`). */
export interface UiThemeNativeTable {
  readonly thBg: string;
  readonly thColor: string;
  readonly thSize: number;
  readonly thWeight: number;
  readonly thTransform: string;
  readonly thHeight: number;
  readonly tdSize: number;
  readonly tdColor: string;
  readonly rowHeight: number;
  readonly rowHover: string;
  readonly border: string;
}

export interface UiThemeNative {
  readonly version: number;
  /** Key các token công ty đã đặt (theo thứ tự của `UI_THEME_TOKENS`); giá trị bằng mặc định vẫn tính là đã đặt. */
  readonly overridden: readonly string[];
  /** Mã font trong `UI_THEME_FONTS` (`default` là font mặc định của ứng dụng). */
  readonly font: { readonly id: string; readonly overridden: boolean };
  readonly families: Readonly<Record<ColorFamily, UiThemeNativeFamily>>;
  /** Tông xám (mã trong `NEUTRAL_TONES`) và 11 bậc của nó. */
  readonly neutral: { readonly tone: string; readonly overridden: boolean; readonly ramp: UiThemeNativeRamp };
  readonly colors: UiThemeNativeColors;
  readonly fontSizes: UiThemeNativeFontSizes;
  /** Mỗi vai trò trong `UI_THEME_ROLES` (khoá là `id` của vai trò). */
  readonly roles: Readonly<Record<string, UiThemeNativeRole>>;
  readonly icons: UiThemeNativeIcons;
  readonly table: UiThemeNativeTable;
}

/** Phản hồi của API: cấu hình kèm CSS đã dựng sẵn cho web và bản đã tính đủ cho mobile, để ứng dụng không phải biết danh sách token. */
export interface UiThemeResponse extends UiThemeConfig {
  readonly css: UiThemeCss;
  readonly native: UiThemeNative;
}

export function withUiThemeCss(config: UiThemeConfig): UiThemeResponse {
  return { ...config, css: uiThemeCss(config.overrides), native: nativeUiTheme(config.overrides) };
}

const TOKEN_DEFAULT: ReadonlyMap<string, string> = new Map(UI_THEME_TOKENS.map((token) => [token.key, token.default]));

/** Mốc của thang cỡ chữ, cỡ mặc định tăng dần. */
const SCALE_TOKENS = UI_THEME_TOKENS.filter((token) => token.group === 'scale').sort((a, b) => Number(a.default) - Number(b.default));

function tokenDefault(key: string): string {
  const value = TOKEN_DEFAULT.get(key);
  // Chỉ xảy ra khi đổi tên hoặc gỡ token trên web mà quên sửa tệp này; kiểm thử của gói bắt được trước khi phát hành.
  if (value === undefined) throw new Error(`Không có token giao diện "${key}": sửa ui-theme-native.ts theo danh sách token mới.`);
  return value;
}

function rampOf(ramp: Readonly<Record<ColorStep, string>>): UiThemeNativeRamp {
  return Object.fromEntries(COLOR_STEPS.map((step) => [String(step), ramp[step]]));
}

/**
 * Cỡ chữ của một vai trò CHƯA chỉnh riêng. Trên web chữ đó theo thang cỡ chữ ("để trống thì theo thang cỡ chữ"): lớp cỡ chữ của nó
 * đổi theo mốc gần nhất, cỡ lệch mốc giữ nguyên khoảng chênh, cách đều hai mốc thì theo mốc dưới (xem `html[data-ep-fs]` trong
 * `ui-theme.css`). Công ty chưa đổi thang thì kết quả đúng bằng cỡ mặc định của vai trò.
 */
function followScale(size: number, scale: (key: string) => number): number {
  let anchor = SCALE_TOKENS[0];
  if (!anchor) return size;
  for (const token of SCALE_TOKENS) if (Math.abs(Number(token.default) - size) < Math.abs(Number(anchor.default) - size)) anchor = token;
  return scale(anchor.key) + (size - Number(anchor.default));
}

/**
 * Giá trị cuối cùng của mọi mục giao diện. Chỉ dùng phần đã kiểm của `overrides` (khoá lạ, giá trị sai bị bỏ về mặc định), nên
 * không bao giờ ném lỗi vì dữ liệu của công ty.
 */
export function nativeUiTheme(overrides: UiThemeOverrides): UiThemeNative {
  const set = sanitizeUiThemeOverrides(overrides).value;
  const changed = (key: string) => set[key] !== undefined;
  const text = (key: string): string => set[key] ?? tokenDefault(key);
  const num = (key: string): number => Number(text(key));

  const families = Object.fromEntries(
    COLOR_FAMILIES.map((family): [ColorFamily, UiThemeNativeFamily] => {
      const key = FAMILY_KEY[family];
      const base = text(key);
      return [family, { base, overridden: changed(key), contrast: contrastOn(base), ramp: rampOf(colorRamp(base)) }];
    }),
  ) as Record<ColorFamily, UiThemeNativeFamily>;

  // Như `uiThemeCss`: tông và font bằng mặc định thì coi như chưa đổi (web không sinh biến nào).
  const defaultTone = tokenDefault('neutralTone');
  const tone = text('neutralTone');
  const neutralRamp = (NEUTRAL_TONES[tone] ?? NEUTRAL_TONES[defaultTone])?.ramp;
  if (!neutralRamp) throw new Error(`Không có tông xám "${tone}".`);
  const fontId = text('fontFamily');

  const roles = Object.fromEntries(
    UI_THEME_ROLES.map((role): [string, UiThemeNativeRole] => {
      const size = `role_${role.id}_size`;
      return [role.id, { size: changed(size) ? num(size) : followScale(num(size), num), weight: num(`role_${role.id}_weight`) }];
    }),
  );

  return {
    version: UI_THEME_NATIVE_VERSION,
    overridden: UI_THEME_TOKENS.filter((token) => changed(token.key)).map((token) => token.key),
    font: { id: fontId, overridden: fontId !== tokenDefault('fontFamily') },
    families,
    neutral: { tone, overridden: tone !== defaultTone, ramp: rampOf(neutralRamp) },
    colors: {
      text: text('text'),
      textSub: text('textSub'),
      textMuted: text('textMuted'),
      bg: text('bg'),
      surface: text('surface'),
      border: text('border'),
      borderStrong: text('borderStrong'),
      link: families.info.ramp['700'],
    },
    fontSizes: { caption: num('fsCaption'), small: num('fsSmall'), body: num('fsBody'), title: num('fsTitle'), heading: num('fsHeading') },
    roles,
    icons: { xs: num('iconXs'), sm: num('iconSm'), md: num('iconMd'), lg: num('iconLg'), xl: num('iconXl') },
    table: {
      thBg: text('thBg'),
      thColor: text('thColor'),
      thSize: num('thSize'),
      thWeight: num('thWeight'),
      thTransform: text('thTransform'),
      thHeight: num('thHeight'),
      tdSize: num('tdSize'),
      tdColor: text('tdColor'),
      rowHeight: num('rowHeight'),
      rowHover: text('rowHover'),
      border: text('tableBorder'),
    },
  };
}
