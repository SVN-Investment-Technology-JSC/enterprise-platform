/**
 * Giao diện (style) dùng chung cho toàn hệ thống, cấu hình riêng theo từng công ty (tenant).
 *
 * Mỗi "token" là một biến CSS toàn cục (font, cỡ chữ, màu, tiêu đề bảng...). Công ty chỉ lưu những token muốn ĐỔI so với
 * mặc định; token vắng thì dùng mặc định chung của hệ thống (khai báo trong `type-scale.css` của shared-ui, cùng giá trị với
 * `default` ở đây). Máy chủ kiểm từng giá trị bằng `sanitizeUiThemeOverrides` trước khi lưu và trước khi trả về, nên giao
 * diện chỉ nhận chuỗi CSS an toàn (màu `#rrggbb`, số px trong khoảng, giá trị trong danh sách cho phép) và không thể chèn CSS.
 */

export type UiThemeTokenKind = 'color' | 'px' | 'weight' | 'font' | 'transform';
export type UiThemeGroup = 'font' | 'color' | 'table';

export interface UiThemeToken {
  readonly key: string;
  /** Biến CSS được đặt ở `:root`. */
  readonly cssVar: string;
  readonly group: UiThemeGroup;
  readonly label: string;
  readonly hint?: string;
  readonly kind: UiThemeTokenKind;
  /** Giá trị mặc định lưu dạng như khi cấu hình (màu `#rrggbb`, số px không kèm đơn vị, id font...). */
  readonly default: string;
  readonly min?: number;
  readonly max?: number;
  /**
   * Chỉ áp dụng khi công ty đã đặt giá trị (mặc định để các bảng giữ chiều cao riêng): thêm cờ `data-ep-<flag>` lên `<html>`
   * để stylesheet chung bật quy tắc tương ứng.
   */
  readonly flag?: string;
}

export interface UiThemeFont {
  readonly id: string;
  readonly label: string;
  /** Chuỗi `font-family`; `null` là giữ font mặc định của hệ thống (Be Vietnam Pro). */
  readonly stack: string | null;
}

/** Font cho phép. Chỉ gồm font có sẵn trên máy người dùng nên không cần tải thêm. */
export const UI_THEME_FONTS: readonly UiThemeFont[] = [
  { id: 'default', label: 'Mặc định (Be Vietnam Pro)', stack: null },
  { id: 'system', label: 'Font hệ thống', stack: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif" },
  { id: 'arial', label: 'Arial', stack: "Arial, 'Helvetica Neue', Helvetica, sans-serif" },
  { id: 'tahoma', label: 'Tahoma', stack: "Tahoma, Verdana, 'Segoe UI', sans-serif" },
  { id: 'verdana', label: 'Verdana', stack: "Verdana, Tahoma, 'Segoe UI', sans-serif" },
  { id: 'times', label: 'Times New Roman', stack: "'Times New Roman', Times, serif" },
];

export const UI_THEME_WEIGHTS: readonly string[] = ['400', '500', '600', '700', '800'];
export const UI_THEME_TRANSFORMS: readonly string[] = ['none', 'uppercase'];

export const UI_THEME_GROUP_LABELS: Readonly<Record<UiThemeGroup, string>> = {
  font: 'Font và cỡ chữ',
  color: 'Màu sắc',
  table: 'Bảng dữ liệu',
};

export const UI_THEME_TOKENS: readonly UiThemeToken[] = [
  { key: 'fontFamily', cssVar: '--font-sans', group: 'font', label: 'Font chữ', kind: 'font', default: 'default', flag: 'font' },
  { key: 'fsCaption', cssVar: '--fs-caption', group: 'font', label: 'Chữ chú thích', hint: 'Nhãn nhỏ, ghi chú', kind: 'px', default: '12', min: 10, max: 16, flag: 'fs' },
  { key: 'fsSmall', cssVar: '--fs-small', group: 'font', label: 'Chữ nhỏ', hint: 'Nội dung phụ, ô bảng', kind: 'px', default: '13', min: 11, max: 18, flag: 'fs' },
  { key: 'fsBody', cssVar: '--fs-body', group: 'font', label: 'Chữ nội dung', hint: 'Cỡ chữ chính', kind: 'px', default: '14', min: 12, max: 20, flag: 'fs' },
  { key: 'fsTitle', cssVar: '--fs-title', group: 'font', label: 'Chữ tiêu đề nhỏ', kind: 'px', default: '16', min: 13, max: 24, flag: 'fs' },
  { key: 'fsHeading', cssVar: '--fs-heading', group: 'font', label: 'Chữ tiêu đề trang', kind: 'px', default: '20', min: 16, max: 32, flag: 'fs' },

  { key: 'accent', cssVar: '--ept-accent', group: 'color', label: 'Màu chủ đạo', hint: 'Nút chính, mục đang chọn', kind: 'color', default: '#ffc90a', flag: 'accent' },
  { key: 'accentStrong', cssVar: '--ept-accent-strong', group: 'color', label: 'Màu chủ đạo đậm', kind: 'color', default: '#d9ab00', flag: 'accent' },
  { key: 'link', cssVar: '--ept-link', group: 'color', label: 'Màu liên kết', kind: 'color', default: '#1d4ed8' },
  { key: 'text', cssVar: '--ept-text', group: 'color', label: 'Màu chữ chính', kind: 'color', default: '#18181b' },
  { key: 'textSub', cssVar: '--ept-text-sub', group: 'color', label: 'Màu chữ phụ', kind: 'color', default: '#4b5563' },
  { key: 'textMuted', cssVar: '--ept-text-muted', group: 'color', label: 'Màu chữ mờ', kind: 'color', default: '#6b7280' },
  { key: 'bg', cssVar: '--ept-bg', group: 'color', label: 'Màu nền trang', kind: 'color', default: '#f6f7f9' },
  { key: 'surface', cssVar: '--ept-surface', group: 'color', label: 'Màu nền thẻ, hộp thoại', kind: 'color', default: '#ffffff' },
  { key: 'border', cssVar: '--ept-border', group: 'color', label: 'Màu đường kẻ nhạt', kind: 'color', default: '#eef0f3' },
  { key: 'borderStrong', cssVar: '--ept-border-strong', group: 'color', label: 'Màu đường kẻ đậm', kind: 'color', default: '#e5e7eb' },

  { key: 'thBg', cssVar: '--ep-th-bg', group: 'table', label: 'Nền tiêu đề cột', kind: 'color', default: '#f8fafc' },
  { key: 'thColor', cssVar: '--ep-th-color', group: 'table', label: 'Màu chữ tiêu đề cột', kind: 'color', default: '#475569' },
  { key: 'thSize', cssVar: '--ep-th-size', group: 'table', label: 'Cỡ chữ tiêu đề cột', kind: 'px', default: '12', min: 10, max: 16 },
  { key: 'thWeight', cssVar: '--ep-th-weight', group: 'table', label: 'Độ đậm tiêu đề cột', kind: 'weight', default: '700' },
  { key: 'thTransform', cssVar: '--ep-th-transform', group: 'table', label: 'Kiểu chữ tiêu đề cột', hint: 'IN HOA hoặc giữ nguyên', kind: 'transform', default: 'uppercase' },
  { key: 'thHeight', cssVar: '--ep-th-height', group: 'table', label: 'Chiều cao tiêu đề cột', hint: 'Để trống: mỗi bảng giữ chiều cao riêng', kind: 'px', default: '40', min: 28, max: 64, flag: 'th-height' },
  { key: 'tdSize', cssVar: '--ep-td-size', group: 'table', label: 'Cỡ chữ ô dữ liệu', kind: 'px', default: '13', min: 11, max: 18 },
  { key: 'tdColor', cssVar: '--ep-td-color', group: 'table', label: 'Màu chữ ô dữ liệu', kind: 'color', default: '#18181b' },
  { key: 'rowHeight', cssVar: '--ep-row-height', group: 'table', label: 'Chiều cao dòng', hint: 'Để trống: mỗi bảng giữ chiều cao riêng', kind: 'px', default: '44', min: 28, max: 80, flag: 'row-height' },
  { key: 'rowHover', cssVar: '--ep-row-hover', group: 'table', label: 'Màu dòng khi rê chuột', hint: 'Để trống: mỗi bảng giữ màu riêng', kind: 'color', default: '#f4f6f9', flag: 'row-hover' },
  { key: 'tableBorder', cssVar: '--ep-table-border', group: 'table', label: 'Màu đường kẻ bảng', kind: 'color', default: '#eef0f3' },
];

const TOKEN_BY_KEY: ReadonlyMap<string, UiThemeToken> = new Map(UI_THEME_TOKENS.map((token) => [token.key, token]));
const COLOR = /^#[0-9a-f]{6}$/i;
const INTEGER = /^\d{1,3}$/;

/** Các token đã đặt: key → giá trị đã chuẩn hoá. */
export type UiThemeOverrides = Readonly<Record<string, string>>;

export interface UiThemeConfig {
  readonly overrides: UiThemeOverrides;
  readonly updatedAt: string | null;
}

/** Phản hồi của API: cấu hình kèm CSS đã dựng sẵn, để mọi ứng dụng chỉ việc áp dụng mà không phải biết danh sách token. */
export interface UiThemeResponse extends UiThemeConfig {
  readonly css: UiThemeCss;
}

export interface UiThemeSanitized {
  /** Chỉ gồm các cặp hợp lệ, đã chuẩn hoá (màu chữ thường, số nguyên). */
  readonly value: UiThemeOverrides;
  readonly errors: readonly string[];
}

function normalizeValue(token: UiThemeToken, raw: unknown): string | null {
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  switch (token.kind) {
    case 'color':
      return COLOR.test(text) ? text.toLowerCase() : null;
    case 'px': {
      if (!INTEGER.test(text)) return null;
      const number = Number(text);
      return number >= (token.min ?? 0) && number <= (token.max ?? 999) ? String(number) : null;
    }
    case 'weight':
      return UI_THEME_WEIGHTS.includes(text) ? text : null;
    case 'transform':
      return UI_THEME_TRANSFORMS.includes(text) ? text : null;
    case 'font':
      return UI_THEME_FONTS.some((font) => font.id === text) ? text : null;
  }
}

/**
 * Kiểm và chuẩn hoá cấu hình do người dùng gửi lên. Khoá lạ hoặc giá trị sai bị bỏ và ghi vào `errors` (máy chủ trả 400 khi
 * ghi, và lặng lẽ bỏ khi đọc dữ liệu cũ). Giá trị bằng mặc định vẫn giữ để người quản trị thấy mình đã chọn.
 */
export function sanitizeUiThemeOverrides(input: unknown): UiThemeSanitized {
  const value: Record<string, string> = {};
  const errors: string[] = [];
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { value, errors: ['Cấu hình giao diện không hợp lệ.'] };
  for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
    const token = TOKEN_BY_KEY.get(key);
    if (!token) {
      errors.push(`Không có mục giao diện "${key}".`);
      continue;
    }
    if (raw === '' || raw === null || raw === undefined) continue;
    const normalized = normalizeValue(token, raw);
    if (normalized === null) errors.push(`Giá trị của "${token.label}" không hợp lệ.`);
    else value[key] = normalized;
  }
  return { value, errors };
}

export interface UiThemeCss {
  /** Biến CSS cần đặt ở `:root`. */
  readonly vars: Readonly<Record<string, string>>;
  /** Cờ `data-ep-*` cần đặt trên `<html>`. */
  readonly flags: readonly string[];
}

/** Đổi cấu hình đã kiểm thành biến CSS và cờ. Chỉ token có trong cấu hình mới sinh biến (còn lại giữ mặc định). */
export function uiThemeCss(overrides: UiThemeOverrides): UiThemeCss {
  const vars: Record<string, string> = {};
  const flags: string[] = [];
  for (const token of UI_THEME_TOKENS) {
    const value = overrides[token.key];
    if (value === undefined) continue;
    if (token.kind === 'font') {
      const stack = UI_THEME_FONTS.find((font) => font.id === value)?.stack;
      if (stack) vars[token.cssVar] = stack;
    } else {
      vars[token.cssVar] = token.kind === 'px' ? `${value}px` : value;
    }
    if (token.flag && !flags.includes(token.flag)) flags.push(token.flag);
  }
  return { vars, flags };
}

export function withUiThemeCss(config: UiThemeConfig): UiThemeResponse {
  return { ...config, css: uiThemeCss(config.overrides) };
}
