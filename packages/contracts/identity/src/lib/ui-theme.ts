/**
 * Giao diện (style) dùng chung cho toàn hệ thống, cấu hình riêng theo từng công ty (tenant).
 *
 * Mỗi "token" là một biến CSS toàn cục (font, cỡ chữ, màu, tiêu đề bảng...). Công ty chỉ lưu những token muốn ĐỔI so với
 * mặc định; token vắng thì dùng mặc định chung của hệ thống (khai báo trong `type-scale.css` của shared-ui, cùng giá trị với
 * `default` ở đây). Máy chủ kiểm từng giá trị bằng `sanitizeUiThemeOverrides` trước khi lưu và trước khi trả về, nên giao
 * diện chỉ nhận chuỗi CSS an toàn (màu `#rrggbb`, số px trong khoảng, giá trị trong danh sách cho phép) và không thể chèn CSS.
 */

import { COLOR_FAMILIES, COLOR_STEPS, FAMILY_DEFAULT_BASE, NEUTRAL_TONES, NEUTRAL_TONE_IDS, TAILWIND_PALETTES, colorRamp, contrastOn, type ColorFamily } from './ui-theme-color.js';

export type UiThemeTokenKind = 'color' | 'px' | 'weight' | 'font' | 'transform' | 'tone';
export type UiThemeGroup = 'font' | 'scale' | 'role' | 'menu' | 'icon' | 'brand' | 'color' | 'table';

export interface UiThemeToken {
  readonly key: string;
  /** Biến CSS được đặt ở `:root`. */
  readonly cssVar: string;
  readonly group: UiThemeGroup;
  readonly label: string;
  readonly hint?: string;
  /** Mục này đang điều khiển những chỗ nào trên giao diện (hiện ở trang cấu hình để người quản trị biết mình đang chỉnh gì). */
  readonly usedFor?: string;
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
  /** Nhóm hiển thị trong danh sách chọn. */
  readonly group: string;
  /** Chuỗi `font-family`; `null` là giữ font mặc định của hệ thống (Be Vietnam Pro). */
  readonly stack: string | null;
  /** Tệp CSS @font-face tự lưu của font (ứng dụng web phục vụ ở `/fonts/`); vắng với font có sẵn trên máy. */
  readonly css?: string;
}

/**
 * Font cho phép. Font hệ thống có sẵn trên máy người dùng; font "tự lưu" nằm trong `apps/web/public/fonts` (OFL, đủ bộ ký tự
 * tiếng Việt), chỉ tải khi công ty chọn nên không ảnh hưởng tốc độ khi dùng font mặc định.
 */
export const UI_THEME_FONTS: readonly UiThemeFont[] = [
  { id: 'default', label: 'Mặc định (Be Vietnam Pro)', group: 'Mặc định', stack: null },
  { id: 'system', label: 'Font hệ thống (Segoe UI, San Francisco...)', group: 'Có sẵn trên máy', stack: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif" },
  { id: 'arial', label: 'Arial', group: 'Có sẵn trên máy', stack: "Arial, 'Helvetica Neue', Helvetica, sans-serif" },
  { id: 'tahoma', label: 'Tahoma', group: 'Có sẵn trên máy', stack: "Tahoma, Verdana, 'Segoe UI', sans-serif" },
  { id: 'verdana', label: 'Verdana', group: 'Có sẵn trên máy', stack: "Verdana, Tahoma, 'Segoe UI', sans-serif" },
  { id: 'trebuchet', label: 'Trebuchet MS', group: 'Có sẵn trên máy', stack: "'Trebuchet MS', 'Lucida Grande', Tahoma, sans-serif" },
  { id: 'times', label: 'Times New Roman', group: 'Có sẵn trên máy', stack: "'Times New Roman', Times, serif" },
  { id: 'georgia', label: 'Georgia', group: 'Có sẵn trên máy', stack: "Georgia, 'Times New Roman', serif" },
  { id: 'inter', label: 'Inter', group: 'Không chân', stack: "'Inter Variable', sans-serif", css: '/fonts/inter.css' },
  { id: 'roboto', label: 'Roboto', group: 'Không chân', stack: "'Roboto Variable', sans-serif", css: '/fonts/roboto.css' },
  { id: 'open-sans', label: 'Open Sans', group: 'Không chân', stack: "'Open Sans Variable', sans-serif", css: '/fonts/open-sans.css' },
  { id: 'noto-sans', label: 'Noto Sans', group: 'Không chân', stack: "'Noto Sans Variable', sans-serif", css: '/fonts/noto-sans.css' },
  { id: 'montserrat', label: 'Montserrat', group: 'Không chân', stack: "'Montserrat Variable', sans-serif", css: '/fonts/montserrat.css' },
  { id: 'nunito', label: 'Nunito', group: 'Không chân', stack: "'Nunito Variable', sans-serif", css: '/fonts/nunito.css' },
  { id: 'source-sans-3', label: 'Source Sans 3', group: 'Không chân', stack: "'Source Sans 3 Variable', sans-serif", css: '/fonts/source-sans-3.css' },
  { id: 'mulish', label: 'Mulish', group: 'Không chân', stack: "'Mulish Variable', sans-serif", css: '/fonts/mulish.css' },
  { id: 'lexend', label: 'Lexend', group: 'Không chân', stack: "'Lexend Variable', sans-serif", css: '/fonts/lexend.css' },
  { id: 'public-sans', label: 'Public Sans', group: 'Không chân', stack: "'Public Sans Variable', sans-serif", css: '/fonts/public-sans.css' },
  { id: 'raleway', label: 'Raleway', group: 'Không chân', stack: "'Raleway Variable', sans-serif", css: '/fonts/raleway.css' },
  { id: 'quicksand', label: 'Quicksand', group: 'Không chân', stack: "'Quicksand Variable', sans-serif", css: '/fonts/quicksand.css' },
  { id: 'ibm-plex-sans', label: 'IBM Plex Sans', group: 'Không chân', stack: "'IBM Plex Sans', sans-serif", css: '/fonts/ibm-plex-sans.css' },
  { id: 'roboto-condensed', label: 'Roboto Condensed', group: 'Không chân', stack: "'Roboto Condensed', sans-serif", css: '/fonts/roboto-condensed.css' },
  { id: 'merriweather', label: 'Merriweather', group: 'Có chân', stack: "'Merriweather Variable', serif", css: '/fonts/merriweather.css' },
  { id: 'playfair-display', label: 'Playfair Display', group: 'Có chân', stack: "'Playfair Display Variable', serif", css: '/fonts/playfair-display.css' },
  { id: 'noto-serif', label: 'Noto Serif', group: 'Có chân', stack: "'Noto Serif Variable', serif", css: '/fonts/noto-serif.css' },
];

export const UI_THEME_WEIGHTS: readonly string[] = ['400', '500', '600', '700', '800'];
export const UI_THEME_TRANSFORMS: readonly string[] = ['none', 'uppercase'];

export const UI_THEME_GROUP_LABELS: Readonly<Record<UiThemeGroup, string>> = {
  font: 'Font chữ',
  scale: 'Thang cỡ chữ',
  role: 'Chữ theo vai trò',
  menu: 'Thanh menu trái',
  icon: 'Cỡ icon',
  brand: 'Màu thương hiệu và trạng thái',
  color: 'Màu nền, chữ và đường kẻ',
  table: 'Bảng dữ liệu',
};

/** Một câu ngắn mô tả mỗi nhóm. */
export const UI_THEME_GROUP_HINTS: Readonly<Record<UiThemeGroup, string>> = {
  font: 'Font cho toàn bộ chữ.',
  scale: 'Năm mốc cỡ chữ gốc; mọi cỡ chữ khác tính từ đây.',
  role: 'Chỉnh riêng từng loại chữ; để trống thì theo thang cỡ chữ.',
  menu: 'Từng loại chữ trên thanh menu bên trái; xem tên gọi ngay trong khung demo.',
  icon: 'Cỡ icon theo năm mức.',
  brand: 'Chọn một màu gốc, hệ thống tự sinh các sắc độ.',
  color: 'Màu nền, chữ và đường kẻ chung.',
  table: 'Tiêu đề cột và ô dữ liệu của mọi bảng, kể cả danh sách dạng lưới.',
};

/** Các tab của trang cấu hình giao diện: mỗi tab gom một vài nhóm token theo chức năng. */
export interface UiThemeTab {
  readonly id: 'colors' | 'text' | 'roles' | 'menu' | 'icons' | 'tables';
  readonly label: string;
  readonly groups: readonly UiThemeGroup[];
}

export const UI_THEME_TABS: readonly UiThemeTab[] = [
  { id: 'colors', label: 'Màu sắc', groups: ['brand', 'color'] },
  { id: 'text', label: 'Chữ', groups: ['font', 'scale'] },
  { id: 'roles', label: 'Vai trò chữ', groups: ['role'] },
  { id: 'menu', label: 'Thanh menu', groups: ['menu'] },
  { id: 'icons', label: 'Icon', groups: ['icon'] },
  { id: 'tables', label: 'Bảng', groups: ['table'] },
];

interface RoleDef {
  readonly id: string;
  readonly label: string;
  readonly usedFor: string;
  readonly size: string;
  readonly weight: string;
  readonly noWeight?: boolean;
  /** Vai trò của thanh menu trái (hiện ở tab "Thanh menu" thay vì "Vai trò chữ"). */
  readonly area?: 'menu';
}

/** Các vai trò chữ. `id` cũng là giá trị của thuộc tính `data-ep-role` gắn trên các phần tử (xem `ui-theme.css`). */
export const UI_THEME_ROLES: readonly RoleDef[] = [
  { id: 'page-title', label: 'Tiêu đề trang', usedFor: 'Tiêu đề đầu mỗi màn hình (thẻ h1)', size: '20', weight: '700' },
  { id: 'section-title', label: 'Tiêu đề khối', usedFor: 'Tiêu đề thẻ, hộp thoại (thẻ h2, h3)', size: '16', weight: '600' },
  { id: 'nav-group', label: 'Tiêu đề nhóm menu', usedFor: 'Nhóm trên menu trái, như "QUẢN LÝ"', size: '12', weight: '700', area: 'menu' },
  { id: 'nav-item', label: 'Mục menu', usedFor: 'Từng mục trên menu trái', size: '14', weight: '500', area: 'menu' },
  { id: 'nav-user', label: 'Tên người dùng', usedFor: 'Tên ở đầu menu, như "admin"', size: '14', weight: '600', area: 'menu' },
  { id: 'nav-user-sub', label: 'Chức vụ người dùng', usedFor: 'Dòng nhỏ dưới tên, như "Quản trị viên · …"', size: '12', weight: '400', area: 'menu' },
  { id: 'nav-search', label: 'Ô tìm nhanh', usedFor: 'Chữ "Tìm nhanh" và phím tắt Ctrl K', size: '14', weight: '400', area: 'menu' },
  { id: 'nav-count', label: 'Số đếm của nhóm', usedFor: 'Số cạnh tiêu đề nhóm, như "11" ở "Ứng dụng đang dùng"', size: '11', weight: '600', area: 'menu' },
  { id: 'nav-tile', label: 'Ô viết tắt phân hệ', usedFor: 'Ô MT, WS, DC, IV… cạnh tên ứng dụng', size: '12', weight: '800', area: 'menu' },
  { id: 'badge', label: 'Huy hiệu và nhãn trạng thái', usedFor: 'Huy hiệu, chip, số đếm', size: '12', weight: '600' },
  { id: 'button', label: 'Chữ nút bấm', usedFor: 'Chữ trên mọi nút bấm', size: '13', weight: '600' },
  { id: 'label', label: 'Nhãn ô nhập', usedFor: 'Nhãn đứng trên ô nhập', size: '13', weight: '600' },
  { id: 'input', label: 'Chữ trong ô nhập', usedFor: 'Chữ gõ trong ô nhập', size: '14', weight: '400' },
  { id: 'tab', label: 'Tab', usedFor: 'Các tab chuyển mục', size: '13', weight: '600' },
  { id: 'breadcrumb', label: 'Đường dẫn (breadcrumb)', usedFor: 'Dòng "Trang chủ > ..." đầu màn hình', size: '14', weight: '500' },
];

const roleTokens = (): UiThemeToken[] =>
  UI_THEME_ROLES.flatMap((role) => [
    { key: `role_${role.id}_size`, cssVar: `--ept-role-${role.id}-size`, group: (role.area === 'menu' ? 'menu' : 'role') as UiThemeGroup, label: `${role.label}: cỡ chữ`, usedFor: role.usedFor, kind: 'px' as const, default: role.size, min: 10, max: 32, flag: `role-${role.id}-size` },
    { key: `role_${role.id}_weight`, cssVar: `--ept-role-${role.id}-weight`, group: (role.area === 'menu' ? 'menu' : 'role') as UiThemeGroup, label: `${role.label}: độ đậm`, usedFor: role.usedFor, kind: 'weight' as const, default: role.weight, flag: `role-${role.id}-weight` },
  ]);

export const UI_THEME_TOKENS: readonly UiThemeToken[] = [
  { key: 'fontFamily', cssVar: '--font-sans', group: 'font', label: 'Font chữ', usedFor: 'Mọi chữ trong hệ thống', kind: 'font', default: 'default', flag: 'font' },

  { key: 'fsCaption', cssVar: '--fs-caption', group: 'scale', label: 'Chữ chú thích (mốc 12)', usedFor: 'Ghi chú, huy hiệu, tiêu đề cột', kind: 'px', default: '12', min: 10, max: 16, flag: 'fs' },
  { key: 'fsSmall', cssVar: '--fs-small', group: 'scale', label: 'Chữ nhỏ (mốc 13)', usedFor: 'Ô bảng, mô tả, nút nhỏ', kind: 'px', default: '13', min: 11, max: 18, flag: 'fs' },
  { key: 'fsBody', cssVar: '--fs-body', group: 'scale', label: 'Chữ nội dung (mốc 14)', usedFor: 'Nội dung chính, mục menu, ô nhập', kind: 'px', default: '14', min: 12, max: 20, flag: 'fs' },
  { key: 'fsTitle', cssVar: '--fs-title', group: 'scale', label: 'Chữ tiêu đề nhỏ (mốc 16)', usedFor: 'Tiêu đề thẻ, hộp thoại', kind: 'px', default: '16', min: 13, max: 24, flag: 'fs' },
  { key: 'fsHeading', cssVar: '--fs-heading', group: 'scale', label: 'Chữ tiêu đề trang (mốc 20)', usedFor: 'Tiêu đề trang, số liệu lớn', kind: 'px', default: '20', min: 16, max: 32, flag: 'fs' },

  ...roleTokens(),

  { key: 'iconXs', cssVar: '--ept-icon-xs', group: 'icon', label: 'Icon rất nhỏ', usedFor: 'Icon 11 đến 13px', kind: 'px', default: '12', min: 10, max: 20, flag: 'icons' },
  { key: 'iconSm', cssVar: '--ept-icon-sm', group: 'icon', label: 'Icon nhỏ', usedFor: 'Icon 14 đến 15px', kind: 'px', default: '14', min: 12, max: 24, flag: 'icons' },
  { key: 'iconMd', cssVar: '--ept-icon-md', group: 'icon', label: 'Icon vừa', usedFor: 'Icon 16 đến 17px, trong nút', kind: 'px', default: '16', min: 12, max: 28, flag: 'icons' },
  { key: 'iconLg', cssVar: '--ept-icon-lg', group: 'icon', label: 'Icon lớn', usedFor: 'Icon 18 đến 20px, trong menu', kind: 'px', default: '20', min: 14, max: 32, flag: 'icons' },
  { key: 'iconXl', cssVar: '--ept-icon-xl', group: 'icon', label: 'Icon rất lớn', usedFor: 'Icon từ 22px trở lên', kind: 'px', default: '24', min: 16, max: 40, flag: 'icons' },

  { key: 'accent', cssVar: '--ept-primary-500', group: 'brand', label: 'Màu chủ đạo (thương hiệu)', usedFor: 'Nút chính, mục đang chọn, vùng nhấn', kind: 'color', default: FAMILY_DEFAULT_BASE.primary },
  { key: 'info', cssVar: '--ept-info-500', group: 'brand', label: 'Màu thông tin và liên kết', usedFor: 'Liên kết, nút phụ, chip thông tin', kind: 'color', default: FAMILY_DEFAULT_BASE.info },
  { key: 'success', cssVar: '--ept-success-500', group: 'brand', label: 'Màu thành công', usedFor: 'Hoàn thành, đã duyệt, đúng hạn', kind: 'color', default: FAMILY_DEFAULT_BASE.success },
  { key: 'warning', cssVar: '--ept-warning-500', group: 'brand', label: 'Màu cảnh báo', usedFor: 'Sắp hết hạn, cần chú ý', kind: 'color', default: FAMILY_DEFAULT_BASE.warning },
  { key: 'danger', cssVar: '--ept-danger-500', group: 'brand', label: 'Màu lỗi và nguy hiểm', usedFor: 'Lỗi, từ chối, quá hạn, nút xoá', kind: 'color', default: FAMILY_DEFAULT_BASE.danger },

  { key: 'neutralTone', cssVar: '--ept-neutral-tone', group: 'color', label: 'Tông màu xám', usedFor: 'Chữ phụ, viền, nền nhạt', kind: 'tone', default: 'slate' },
  { key: 'text', cssVar: '--ept-text', group: 'color', label: 'Màu chữ chính', kind: 'color', default: '#18181b' },
  { key: 'textSub', cssVar: '--ept-text-sub', group: 'color', label: 'Màu chữ phụ', kind: 'color', default: '#4b5563' },
  { key: 'textMuted', cssVar: '--ept-text-muted', group: 'color', label: 'Màu chữ mờ', kind: 'color', default: '#6b7280' },
  { key: 'bg', cssVar: '--ept-bg', group: 'color', label: 'Màu nền trang', kind: 'color', default: '#f6f7f9' },
  { key: 'surface', cssVar: '--ept-surface', group: 'color', label: 'Màu nền thẻ, hộp thoại', kind: 'color', default: '#ffffff' },
  { key: 'border', cssVar: '--ept-border', group: 'color', label: 'Màu đường kẻ nhạt', kind: 'color', default: '#eef0f3' },
  { key: 'borderStrong', cssVar: '--ept-border-strong', group: 'color', label: 'Màu đường kẻ đậm', kind: 'color', default: '#e5e7eb' },

  { key: 'thBg', cssVar: '--ep-th-bg', group: 'table', label: 'Nền tiêu đề cột', kind: 'color', default: '#f8fafc', flag: 'th' },
  { key: 'thColor', cssVar: '--ep-th-color', group: 'table', label: 'Màu chữ tiêu đề cột', kind: 'color', default: '#475569', flag: 'th' },
  { key: 'thSize', cssVar: '--ep-th-size', group: 'table', label: 'Cỡ chữ tiêu đề cột', kind: 'px', default: '12', min: 10, max: 16, flag: 'th' },
  { key: 'thWeight', cssVar: '--ep-th-weight', group: 'table', label: 'Độ đậm tiêu đề cột', kind: 'weight', default: '700', flag: 'th' },
  { key: 'thTransform', cssVar: '--ep-th-transform', group: 'table', label: 'Kiểu chữ tiêu đề cột', hint: 'IN HOA hoặc giữ nguyên', kind: 'transform', default: 'uppercase', flag: 'th' },
  { key: 'thHeight', cssVar: '--ep-th-height', group: 'table', label: 'Chiều cao tiêu đề cột', hint: 'Để trống: bảng giữ cỡ riêng', kind: 'px', default: '40', min: 28, max: 64, flag: 'th-height' },
  { key: 'tdSize', cssVar: '--ep-td-size', group: 'table', label: 'Cỡ chữ ô dữ liệu', kind: 'px', default: '13', min: 11, max: 18 },
  { key: 'tdColor', cssVar: '--ep-td-color', group: 'table', label: 'Màu chữ ô dữ liệu', kind: 'color', default: '#18181b' },
  { key: 'rowHeight', cssVar: '--ep-row-height', group: 'table', label: 'Chiều cao dòng', hint: 'Để trống: bảng giữ cỡ riêng', kind: 'px', default: '44', min: 28, max: 80, flag: 'row-height' },
  { key: 'rowHover', cssVar: '--ep-row-hover', group: 'table', label: 'Màu dòng khi rê chuột', hint: 'Để trống: bảng giữ màu riêng', kind: 'color', default: '#f4f6f9', flag: 'row-hover' },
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
    case 'tone':
      return NEUTRAL_TONE_IDS.includes(text) ? text : null;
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
  /** Tệp CSS @font-face cần nạp cho font đã chọn (rỗng với font hệ thống). */
  readonly fonts: readonly string[];
  /** Cờ `data-ep-*` cần đặt trên `<html>`. */
  readonly flags: readonly string[];
}

const FAMILY_KEY: Readonly<Record<ColorFamily, string>> = { primary: 'accent', info: 'info', success: 'success', warning: 'warning', danger: 'danger' };

/** Đổi cấu hình đã kiểm thành biến CSS và cờ. Chỉ token có trong cấu hình mới sinh biến (còn lại giữ mặc định). */
export function uiThemeCss(overrides: UiThemeOverrides): UiThemeCss {
  const vars: Record<string, string> = {};
  const flags: string[] = [];
  const fonts: string[] = [];
  const flag = (name: string | undefined) => {
    if (name && !flags.includes(name)) flags.push(name);
  };
  for (const token of UI_THEME_TOKENS) {
    const value = overrides[token.key];
    if (value === undefined) continue;
    if (token.kind === 'font') {
      const font = UI_THEME_FONTS.find((entry) => entry.id === value);
      if (font?.stack) vars[token.cssVar] = font.stack;
      if (font?.css) fonts.push(font.css);
    } else if (token.group === 'brand' || token.kind === 'tone') {
      continue; // sinh bảng sắc độ ở dưới
    } else {
      vars[token.cssVar] = token.kind === 'px' ? `${value}px` : value;
    }
    flag(token.flag);
  }
  // Họ màu: một màu gốc sinh 11 sắc độ, màu chữ đọc được trên nền họ đó, và biến cũ (`--ept-accent`, `--ept-link`) cho các chỗ chưa chuyển.
  for (const family of COLOR_FAMILIES) {
    const base = overrides[FAMILY_KEY[family]];
    if (!base) continue;
    const ramp = colorRamp(base);
    for (const step of COLOR_STEPS) vars[`--ept-${family}-${step}`] = ramp[step];
    vars[`--ept-${family}-contrast`] = contrastOn(base);
    for (const palette of TAILWIND_PALETTES[family]) for (const step of COLOR_STEPS) vars[`--color-${palette}-${step}`] = ramp[step];
    flag(`c-${family}`);
    if (family === 'primary') {
      vars['--ept-accent'] = ramp[500];
      vars['--ept-accent-strong'] = ramp[600];
      flag('accent');
    }
    if (family === 'info') vars['--ept-link'] = ramp[700];
  }
  const tone = overrides['neutralTone'];
  if (tone && tone !== 'slate' && NEUTRAL_TONES[tone]) {
    const ramp = NEUTRAL_TONES[tone].ramp;
    for (const step of COLOR_STEPS) {
      vars[`--ept-neutral-${step}`] = ramp[step];
      vars[`--color-slate-${step}`] = ramp[step];
    }
    flag('c-neutral');
  }
  return { vars, flags, fonts };
}


export function withUiThemeCss(config: UiThemeConfig): UiThemeResponse {
  return { ...config, css: uiThemeCss(config.overrides) };
}
