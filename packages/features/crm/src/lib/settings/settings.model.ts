/**
 * Mục lục của trang Cấu hình bán hàng (hàm thuần, không JSX): nhóm, mục, câu mô tả hiện ở menu trái và đầu trang
 * của từng mục. `id` của mục cũng là đoạn hash thứ hai (`#settings/price-lists`).
 */

/** Thẻ của trang Cấu hình; id cũng là đoạn hash thứ hai (`#settings/price-lists`). */
export type CrmSettingsTab =
  | 'general'
  | 'price-lists'
  | 'discount-policies'
  | 'quote-preview'
  | 'approval'
  | 'document-types'
  | 'pipelines'
  | 'quote-forms'
  | 'sales-organizations'
  | 'promotions';

export interface SettingsTabInfo {
  readonly id: CrmSettingsTab;
  readonly label: string;
  /** Một câu nói mục này cấu hình gì (menu trái và đầu trang). */
  readonly description: string;
}

export interface SettingsGroup {
  readonly id: string;
  readonly label: string;
  readonly tabs: readonly SettingsTabInfo[];
}

/** Các mục của trang Cấu hình, chia nhóm theo việc quản trị; thứ tự trong nhóm là thứ tự thường cấu hình. */
export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  {
    id: 'general',
    label: 'Chung',
    tabs: [
      { id: 'general', label: 'Thiết lập chung', description: 'Mã khách hàng, nhắc việc, hạn giữ hàng, nhóm và phân loại khách hàng.' },
      { id: 'pipelines', label: 'Cấu hình luồng', description: 'Luồng cơ hội, giai đoạn, bước chuyển, điều kiện chuyển và người đảm nhận.' },
      { id: 'document-types', label: 'Loại tài liệu', description: 'Các loại tài liệu dùng khi tải lên và làm điều kiện chuyển giai đoạn.' },
    ],
  },
  {
    id: 'pricing',
    label: 'Giá và khuyến mãi',
    tabs: [
      { id: 'price-lists', label: 'Bảng giá', description: 'Bảng giá mặc định đồng bộ từ Kho và các bảng giá theo tỷ lệ.' },
      { id: 'discount-policies', label: 'Chính sách chiết khấu', description: 'Chính sách chiết khấu tự áp khi lập báo giá và trần tổng chiết khấu.' },
      { id: 'promotions', label: 'Khuyến mãi và chiết khấu', description: 'Danh mục chương trình khuyến mãi gắn vào dự án, báo giá.' },
      { id: 'quote-preview', label: 'Thử tính giá', description: 'Kiểm bảng giá và chính sách áp đúng trước khi báo giá dùng.' },
    ],
  },
  {
    id: 'quotes',
    label: 'Báo giá',
    tabs: [
      { id: 'quote-forms', label: 'Mẫu và loại báo giá', description: 'Mẫu in, loại báo giá, mẫu mã, cột chọn hàng và trường tuỳ biến.' },
      { id: 'sales-organizations', label: 'Tổ chức báo giá', description: 'Công ty con, pháp nhân đứng tên trên báo giá.' },
      { id: 'approval', label: 'Duyệt báo giá', description: 'Hạn mức chiết khấu theo vai trò, so lệch phương án và cách duyệt.' },
    ],
  },
];

const SETTINGS_TABS = SETTINGS_GROUPS.flatMap((group) => group.tabs);

/** Mục theo đoạn hash; lạ hoặc trống thì về mục chung (đường dẫn cũ vẫn mở đúng). */
export function settingsTab(value: string | undefined): CrmSettingsTab {
  return SETTINGS_TABS.find((tab) => tab.id === value)?.id ?? 'general';
}

export function settingsTabInfo(id: CrmSettingsTab): SettingsTabInfo {
  return SETTINGS_TABS.find((tab) => tab.id === id) ?? SETTINGS_TABS[0];
}

/** Nhóm chứa mục (để menu trái và đầu trang ghi "Giá và khuyến mãi / Bảng giá"). */
export function settingsGroupOf(id: CrmSettingsTab): SettingsGroup {
  return SETTINGS_GROUPS.find((group) => group.tabs.some((tab) => tab.id === id)) ?? SETTINGS_GROUPS[0];
}

/** Chữ thường, bỏ dấu tiếng Việt (đ thành d), gộp khoảng trắng: để tìm "bang gia" ra "Bảng giá". */
export function foldSearch(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Dòng khớp ô tìm khi mọi từ đã gõ đều nằm trong một trong các trường (không phân biệt dấu, hoa thường). */
export function matchesSearch(query: string, ...fields: readonly (string | number | null | undefined)[]): boolean {
  const words = foldSearch(query).split(' ').filter(Boolean);
  if (!words.length) return true;
  const haystack = fields.map((field) => foldSearch(field === null || field === undefined ? '' : String(field))).join(' ');
  return words.every((word) => haystack.includes(word));
}

/** Lọc danh sách theo ô tìm; ô tìm trống thì giữ nguyên. */
export function filterBySearch<T>(rows: readonly T[], query: string, fields: (row: T) => readonly (string | number | null | undefined)[]): T[] {
  if (!foldSearch(query)) return [...rows];
  return rows.filter((row) => matchesSearch(query, ...fields(row)));
}

/** Giá trị số (dạng chuẩn `12.5` của ô số) thành chuỗi cho ô số; trống khi rỗng. */
export function numberText(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? '' : String(value);
}

function displayDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value;
}

/** Hiệu lực dạng "01/01/2026 – 31/12/2026", "Từ 01/01/2026", "Đến 31/12/2026" hoặc "Không giới hạn". */
export function validityText(from: string | null | undefined, to: string | null | undefined): string {
  if (from && to) return `${displayDate(from)} – ${displayDate(to)}`;
  if (from) return `Từ ${displayDate(from)}`;
  if (to) return `Đến ${displayDate(to)}`;
  return 'Không giới hạn';
}
