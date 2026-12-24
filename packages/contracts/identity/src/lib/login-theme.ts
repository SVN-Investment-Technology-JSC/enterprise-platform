/**
 * Giao diện trang đăng nhập CHUNG của cả nền tảng (`/login` và `/login/admin`): một bộ cấu hình duy nhất do quản trị nền tảng chỉnh
 * ở `/platform/login-theme`, lưu ở DB platform, không theo công ty nào (trước khi đăng nhập chưa biết công ty).
 *
 * Mỗi mục là một "token": màu `#rrggbb`, số px trong khoảng, chữ ngắn, hoặc bật tắt `0`/`1`. Máy chủ kiểm từng giá trị bằng
 * `sanitizeLoginThemeOverrides` (không thể chèn CSS) và từ chối khi chữ khó đọc (`loginThemeContrastIssues`). Mặc định lấy từ hệ token
 * màu có sẵn (`FAMILY_DEFAULT_BASE`, `NEUTRAL_TONES`), nên đổi hệ màu gốc là mặc định đổi theo.
 *
 * Mọi logic thuần (kiểm đầu vào, ghép mặc định, bảng màu mẫu, tương phản) nằm ở đây để web, API và test dùng chung.
 */

import { FAMILY_DEFAULT_BASE, NEUTRAL_TONES, colorRamp, contrastOn, luminance, type ColorStep } from './ui-theme-color.js';
import { UI_THEME_TOKENS } from './ui-theme.js';

export type LoginThemeTokenKind = 'color' | 'px' | 'text' | 'toggle';
export type LoginThemeGroup = 'color' | 'text' | 'show';

export interface LoginThemeToken {
  readonly key: string;
  /** Biến CSS đặt trên khung trang đăng nhập (chỉ token màu và px). */
  readonly cssVar?: string;
  readonly group: LoginThemeGroup;
  readonly label: string;
  readonly usedFor?: string;
  readonly kind: LoginThemeTokenKind;
  readonly default: string;
  readonly min?: number;
  readonly max?: number;
  readonly maxLength?: number;
}

export const LOGIN_THEME_GROUP_LABELS: Readonly<Record<LoginThemeGroup, string>> = {
  color: 'Màu sắc',
  text: 'Chữ hiển thị',
  show: 'Khối hiển thị và kích thước',
};

export const LOGIN_THEME_ENDPOINT = '/api/platform/v1/public/login-theme';
export const LOGIN_THEME_ADMIN_ENDPOINT = '/api/platform/v1/brand/login-theme';

const info = colorRamp(FAMILY_DEFAULT_BASE.info);
const success = colorRamp(FAMILY_DEFAULT_BASE.success);
const danger = colorRamp(FAMILY_DEFAULT_BASE.danger);
const slate = (NEUTRAL_TONES['slate'] as { readonly ramp: Readonly<Record<ColorStep, string>> }).ramp;
const SURFACE = UI_THEME_TOKENS.find((token) => token.key === 'surface')?.default ?? '#ffffff';

export const LOGIN_THEME_TOKENS: readonly LoginThemeToken[] = [
  { key: 'bgFrom', cssVar: '--ept-login-bg-from', group: 'color', label: 'Nền: màu đầu', usedFor: 'Điểm dừng đầu của nền gradient (góc trên trái)', kind: 'color', default: info[50] },
  { key: 'bgMid', cssVar: '--ept-login-bg-mid', group: 'color', label: 'Nền: màu giữa', usedFor: 'Điểm dừng giữa của nền gradient', kind: 'color', default: info[100] },
  { key: 'bgTo', cssVar: '--ept-login-bg-to', group: 'color', label: 'Nền: màu cuối', usedFor: 'Điểm dừng cuối của nền gradient (góc dưới phải)', kind: 'color', default: info[200] },
  { key: 'wave', cssVar: '--ept-login-wave', group: 'color', label: 'Màu đường sóng', usedFor: 'Các đường cong sóng ở nền', kind: 'color', default: info[500] },
  { key: 'accentFrom', cssVar: '--ept-login-accent-from', group: 'color', label: 'Nút đăng nhập: màu đầu', usedFor: 'Đầu gradient của nút đăng nhập và vùng nhấn', kind: 'color', default: info[500] },
  { key: 'accentTo', cssVar: '--ept-login-accent-to', group: 'color', label: 'Nút đăng nhập: màu cuối', usedFor: 'Cuối gradient của nút đăng nhập', kind: 'color', default: info[700] },
  { key: 'title', cssVar: '--ept-login-title', group: 'color', label: 'Màu chữ tiêu đề', usedFor: 'Tiêu đề thẻ đăng nhập và tên thương hiệu', kind: 'color', default: slate[950] },
  { key: 'label', cssVar: '--ept-login-label', group: 'color', label: 'Màu nhãn nhỏ và liên kết', usedFor: 'Dòng nhãn trên tiêu đề và liên kết "Quên mật khẩu?"', kind: 'color', default: info[700] },
  { key: 'text', cssVar: '--ept-login-text', group: 'color', label: 'Màu chữ thường', usedFor: 'Nhãn ô nhập, khẩu hiệu, tên thẻ phân hệ', kind: 'color', default: slate[800] },
  { key: 'muted', cssVar: '--ept-login-muted', group: 'color', label: 'Màu chữ phụ', usedFor: 'Chữ mô tả nhỏ và dòng cuối thẻ', kind: 'color', default: slate[600] },
  { key: 'card', cssVar: '--ept-login-card', group: 'color', label: 'Nền thẻ đăng nhập', usedFor: 'Thẻ đăng nhập và các thẻ phân hệ', kind: 'color', default: SURFACE },
  { key: 'fieldBorder', cssVar: '--ept-login-field-border', group: 'color', label: 'Viền ô nhập', kind: 'color', default: slate[500] },
  { key: 'icon', cssVar: '--ept-login-icon', group: 'color', label: 'Màu icon thẻ phân hệ', usedFor: 'Icon các thẻ phân hệ và ba điểm mạnh', kind: 'color', default: info[600] },
  { key: 'leaf', cssVar: '--ept-login-leaf', group: 'color', label: 'Màu cây trong ảnh minh hoạ', kind: 'color', default: success[500] },
  { key: 'error', cssVar: '--ept-login-error', group: 'color', label: 'Màu báo lỗi', kind: 'color', default: danger[600] },

  { key: 'brandName', group: 'text', label: 'Tên thương hiệu', usedFor: 'Chữ cạnh logo; từ cuối được nhấn màu', kind: 'text', default: 'SVN ERP', maxLength: 30 },
  { key: 'tagline', group: 'text', label: 'Khẩu hiệu', usedFor: 'Dòng chữ giãn rộng dưới logo ở cột trái', kind: 'text', default: 'ENTERPRISE RESOURCE PLANNING', maxLength: 60 },
  { key: 'eyebrow', group: 'text', label: 'Nhãn trên tiêu đề', usedFor: 'Trang đăng nhập doanh nghiệp', kind: 'text', default: 'ĐĂNG NHẬP DOANH NGHIỆP', maxLength: 40 },
  { key: 'titleText', group: 'text', label: 'Tiêu đề thẻ đăng nhập', usedFor: 'Trang đăng nhập doanh nghiệp', kind: 'text', default: 'Không gian làm việc số', maxLength: 60 },
  { key: 'adminEyebrow', group: 'text', label: 'Nhãn trên tiêu đề (quản trị)', usedFor: 'Trang đăng nhập quản trị nền tảng', kind: 'text', default: 'QUẢN TRỊ NỀN TẢNG', maxLength: 40 },
  { key: 'adminTitleText', group: 'text', label: 'Tiêu đề (quản trị)', usedFor: 'Trang đăng nhập quản trị nền tảng', kind: 'text', default: 'Cổng quản trị hệ thống', maxLength: 60 },
  // Mặc định trống: chỉ hiện khi Super admin tự đặt chữ (web và mobile cùng luật).
  { key: 'footer', group: 'text', label: 'Dòng cuối thẻ', kind: 'text', default: '', maxLength: 120 },
  { key: 'strength1Title', group: 'text', label: 'Điểm mạnh 1: tiêu đề', kind: 'text', default: 'Triển khai nhanh', maxLength: 30 },
  { key: 'strength1Sub', group: 'text', label: 'Điểm mạnh 1: mô tả', kind: 'text', default: 'Sẵn sàng sử dụng', maxLength: 40 },
  { key: 'strength2Title', group: 'text', label: 'Điểm mạnh 2: tiêu đề', kind: 'text', default: 'An toàn dữ liệu', maxLength: 30 },
  { key: 'strength2Sub', group: 'text', label: 'Điểm mạnh 2: mô tả', kind: 'text', default: 'Phân quyền linh hoạt', maxLength: 40 },
  { key: 'strength3Title', group: 'text', label: 'Điểm mạnh 3: tiêu đề', kind: 'text', default: 'Đa doanh nghiệp', maxLength: 30 },
  { key: 'strength3Sub', group: 'text', label: 'Điểm mạnh 3: mô tả', kind: 'text', default: 'Multi-Tenant SaaS', maxLength: 40 },

  { key: 'showModules', group: 'show', label: 'Hiện lưới phân hệ', usedFor: 'Tám thẻ phân hệ ở cột trái (chỉ trang doanh nghiệp)', kind: 'toggle', default: '1' },
  { key: 'showIllustration', group: 'show', label: 'Hiện ảnh minh hoạ', usedFor: 'Hình laptop dashboard và cây ở cột trái', kind: 'toggle', default: '1' },
  { key: 'showStrengths', group: 'show', label: 'Hiện ba điểm mạnh', usedFor: 'Ba mục ở dưới cột trái', kind: 'toggle', default: '1' },
  { key: 'radius', cssVar: '--ept-login-radius', group: 'show', label: 'Bo góc thẻ đăng nhập', kind: 'px', default: '28', min: 0, max: 48 },
  { key: 'titleSize', cssVar: '--ept-login-title-size', group: 'show', label: 'Cỡ chữ tiêu đề', kind: 'px', default: '32', min: 22, max: 44 },
];

const BY_KEY: ReadonlyMap<string, LoginThemeToken> = new Map(LOGIN_THEME_TOKENS.map((token) => [token.key, token]));

/** Các mục đã đặt: key → giá trị đã chuẩn hoá. Mục vắng thì dùng mặc định. */
export type LoginThemeOverrides = Readonly<Record<string, string>>;

export interface LoginThemeConfig {
  readonly overrides: LoginThemeOverrides;
  readonly updatedAt: string | null;
}

const COLOR = /^#[0-9a-f]{6}$/i;
const INTEGER = /^\d{1,3}$/;

function normalizeValue(token: LoginThemeToken, raw: unknown): string | null {
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  switch (token.kind) {
    case 'color':
      return COLOR.test(text) ? text.toLowerCase() : null;
    case 'px': {
      if (!INTEGER.test(text)) return null;
      const number = Number(text);
      return number >= (token.min ?? 0) && number <= (token.max ?? 999) ? String(number) : null;
    }
    case 'toggle':
      return text === '0' || text === '1' ? text : null;
    case 'text': {
      // Chữ hiển thị: gộp khoảng trắng, không nhận ký tự điều khiển hay dấu < > (phòng nơi khác đưa vào HTML).
      const clean = text.replace(/\s+/g, ' ');
      const hasControl = [...clean].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
      return clean.length >= 1 && clean.length <= (token.maxLength ?? 100) && !hasControl && !/[<>]/.test(clean) ? clean : null;
    }
  }
}

export interface LoginThemeSanitized {
  readonly value: LoginThemeOverrides;
  readonly errors: readonly string[];
}

/** Kiểm và chuẩn hoá cấu hình gửi lên. Khoá lạ hoặc giá trị sai bị bỏ và ghi vào `errors`; giá trị rỗng nghĩa là về mặc định. */
export function sanitizeLoginThemeOverrides(input: unknown): LoginThemeSanitized {
  const value: Record<string, string> = {};
  const errors: string[] = [];
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { value, errors: ['Cấu hình giao diện đăng nhập không hợp lệ.'] };
  for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
    const token = BY_KEY.get(key);
    if (!token) {
      errors.push(`Không có mục "${key}".`);
      continue;
    }
    if (raw === '' || raw === null || raw === undefined) continue;
    const normalized = normalizeValue(token, raw);
    if (normalized === null) errors.push(`Giá trị của "${token.label}" không hợp lệ.`);
    else value[key] = normalized;
  }
  return { value, errors };
}

/** Bảng màu mẫu chọn nhanh: một màu gốc, các màu còn lại sinh từ bảng sắc độ của màu đó. */
export interface LoginThemePreset {
  readonly id: string;
  readonly label: string;
  readonly base: string;
}

export const LOGIN_THEME_PRESETS: readonly LoginThemePreset[] = [
  { id: 'blue', label: 'Xanh dương', base: FAMILY_DEFAULT_BASE.info },
  { id: 'violet', label: 'Tím', base: '#7c3aed' },
  { id: 'green', label: 'Xanh lục', base: '#15803d' },
  { id: 'orange', label: 'Cam', base: '#c2410c' },
  { id: 'teal', label: 'Xanh ngọc', base: '#0f766e' },
  { id: 'rose', label: 'Hồng đậm', base: '#be123c' },
  { id: 'graphite', label: 'Xám than', base: slate[600] },
];

/** Các mục màu đổi theo bảng màu mẫu (chữ và nền thẻ giữ nguyên để luôn đọc rõ). */
export function loginPresetOverrides(base: string): LoginThemeOverrides {
  const ramp = colorRamp(base);
  return {
    bgFrom: ramp[50],
    bgMid: ramp[100],
    bgTo: ramp[200],
    wave: ramp[500],
    accentFrom: ramp[500],
    accentTo: ramp[700],
    label: ramp[700],
    icon: ramp[600],
  };
}

export interface LoginTexts {
  readonly brandName: string;
  readonly tagline: string;
  readonly eyebrow: string;
  readonly title: string;
  readonly adminEyebrow: string;
  readonly adminTitle: string;
  readonly footer: string;
  readonly strengths: readonly { readonly title: string; readonly sub: string }[];
}

export interface LoginShow {
  readonly modules: boolean;
  readonly illustration: boolean;
  readonly strengths: boolean;
}

/** Mọi thứ trang đăng nhập cần để vẽ; luôn đủ trường, dù là mặc định hay đã cấu hình. Đây cũng là toàn bộ nội dung API công khai trả ra. */
export interface LoginThemeResponse {
  /** Biến CSS đặt trên khung trang đăng nhập (đủ mọi `--ept-login-*` kèm `--ept-login-on-accent`). */
  readonly vars: Readonly<Record<string, string>>;
  readonly texts: LoginTexts;
  readonly show: LoginShow;
}

function token(key: string): LoginThemeToken {
  return BY_KEY.get(key) as LoginThemeToken;
}

function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Màu chữ trên nút gradient: trắng hoặc tối, bên nào cho tương phản thấp nhất ở hai đầu gradient cao hơn. */
export function loginOnAccent(from: string, to: string): string {
  const dark = contrastOn(SURFACE);
  const worst = (text: string) => Math.min(contrastRatio(text, from), contrastRatio(text, to));
  return worst(SURFACE) >= worst(dark) ? SURFACE : dark;
}

/** Ghép giao diện đăng nhập: mặc định của token, rồi cấu hình đã lưu đè lên. Giá trị sai bị bỏ (dùng mặc định). */
export function resolveLoginTheme(overrides?: LoginThemeOverrides | null): LoginThemeResponse {
  const clean = overrides ? sanitizeLoginThemeOverrides(overrides).value : {};
  const get = (key: string): string => clean[key] ?? token(key).default;
  const vars: Record<string, string> = {};
  for (const entry of LOGIN_THEME_TOKENS) {
    if (!entry.cssVar) continue;
    vars[entry.cssVar] = entry.kind === 'px' ? `${get(entry.key)}px` : get(entry.key);
  }
  vars['--ept-login-on-accent'] = loginOnAccent(get('accentFrom'), get('accentTo'));
  return {
    vars,
    texts: {
      brandName: get('brandName'),
      tagline: get('tagline'),
      eyebrow: get('eyebrow'),
      title: get('titleText'),
      adminEyebrow: get('adminEyebrow'),
      adminTitle: get('adminTitleText'),
      footer: get('footer'),
      strengths: [1, 2, 3].map((n) => ({ title: get(`strength${n}Title`), sub: get(`strength${n}Sub`) })),
    },
    show: { modules: get('showModules') === '1', illustration: get('showIllustration') === '1', strengths: get('showStrengths') === '1' },
  };
}

/** Giao diện mặc định trong code (khi chưa cấu hình hoặc API lỗi). */
export function defaultLoginTheme(): LoginThemeResponse {
  return resolveLoginTheme(null);
}

/** Một cặp chữ-nền chưa đạt tương phản. */
export interface LoginContrastIssue {
  readonly label: string;
  readonly ratio: number;
  readonly min: number;
}

/**
 * Tương phản sau khi ghép (WCAG): chữ trên thẻ và trên nền cần 4,5:1; chữ nút trên hai đầu gradient và viền ô nhập cần 3:1.
 * Dùng để chặn lưu cấu hình khó đọc.
 */
export function loginThemeContrastIssues(overrides: LoginThemeOverrides): readonly LoginContrastIssue[] {
  const clean = sanitizeLoginThemeOverrides(overrides).value;
  const get = (key: string): string => clean[key] ?? token(key).default;
  const card = get('card');
  const onAccent = loginOnAccent(get('accentFrom'), get('accentTo'));
  const pairs: readonly (readonly [string, string, string, number])[] = [
    ['Màu chữ tiêu đề trên nền thẻ', get('title'), card, 4.5],
    ['Màu nhãn nhỏ trên nền thẻ', get('label'), card, 4.5],
    ['Màu chữ thường trên nền thẻ', get('text'), card, 4.5],
    ['Màu chữ phụ trên nền thẻ', get('muted'), card, 4.5],
    ['Màu báo lỗi trên nền thẻ', get('error'), card, 4.5],
    ['Viền ô nhập trên nền thẻ', get('fieldBorder'), card, 3],
    ['Màu chữ thường trên nền (màu đầu)', get('text'), get('bgFrom'), 4.5],
    ['Màu chữ thường trên nền (màu giữa)', get('text'), get('bgMid'), 4.5],
    ['Màu chữ thường trên nền (màu cuối)', get('text'), get('bgTo'), 4.5],
    ['Màu chữ tiêu đề trên nền (màu giữa)', get('title'), get('bgMid'), 4.5],
    ['Chữ nút trên màu đầu của nút', onAccent, get('accentFrom'), 3],
    ['Chữ nút trên màu cuối của nút', onAccent, get('accentTo'), 3],
  ];
  const issues: LoginContrastIssue[] = [];
  for (const [label, foreground, background, min] of pairs) {
    const ratio = Math.round(contrastRatio(foreground, background) * 100) / 100;
    if (ratio < min) issues.push({ label, ratio, min });
  }
  return issues;
}

/** Kiểm dữ liệu nhận về từ API (hoặc nơi khác): đúng hình dạng thì giữ, sai thì rơi về mặc định từng phần. */
export function parseLoginThemeResponse(input: unknown): LoginThemeResponse {
  const fallback = defaultLoginTheme();
  if (!input || typeof input !== 'object') return fallback;
  const raw = input as Record<string, unknown>;
  const vars = raw['vars'];
  const texts = raw['texts'] as Partial<LoginTexts> | undefined;
  const show = raw['show'] as Partial<LoginShow> | undefined;
  if (!vars || typeof vars !== 'object' || !texts || typeof texts !== 'object' || !show || typeof show !== 'object') return fallback;
  const safeVars: Record<string, string> = {};
  for (const [name, text] of Object.entries(vars as Record<string, unknown>)) {
    if (name in fallback.vars && typeof text === 'string' && /^[#a-zA-Z0-9]+$/.test(text)) safeVars[name] = text;
  }
  const str = (value: unknown, back: string, max: number) => (typeof value === 'string' && value.length > 0 && value.length <= max && !/[<>]/.test(value) ? value : back);
  const strengths = Array.isArray(texts.strengths) ? texts.strengths : [];
  const flag = (value: unknown, back: boolean) => (typeof value === 'boolean' ? value : back);
  return {
    vars: { ...fallback.vars, ...safeVars },
    texts: {
      brandName: str(texts.brandName, fallback.texts.brandName, 30),
      tagline: str(texts.tagline, fallback.texts.tagline, 60),
      eyebrow: str(texts.eyebrow, fallback.texts.eyebrow, 40),
      title: str(texts.title, fallback.texts.title, 60),
      adminEyebrow: str(texts.adminEyebrow, fallback.texts.adminEyebrow, 40),
      adminTitle: str(texts.adminTitle, fallback.texts.adminTitle, 60),
      footer: str(texts.footer, fallback.texts.footer, 120),
      strengths: fallback.texts.strengths.map((back, index) => {
        const item = strengths[index] as { title?: unknown; sub?: unknown } | undefined;
        return { title: str(item?.title, back.title, 30), sub: str(item?.sub, back.sub, 40) };
      }),
    },
    show: { modules: flag(show.modules, fallback.show.modules), illustration: flag(show.illustration, fallback.show.illustration), strengths: flag(show.strengths, fallback.show.strengths) },
  };
}
