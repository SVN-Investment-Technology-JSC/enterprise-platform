/**
 * Mục lục của trang Cấu hình bán hàng (hàm thuần, không JSX): nhóm, mục hiện ở menu trái và đầu trang
 * của từng mục. `id` của mục cũng là đoạn hash thứ hai (`#settings/price-lists`).
 */

/** Thẻ của trang Cấu hình; id cũng là đoạn hash thứ hai (`#settings/price-lists`). */
export type CrmSettingsTab =
  | 'general'
  | 'price-lists'
  | 'discount-policies'
  | 'quote-preview'
  | 'sales-process'
  | 'approval-flows'
  | 'document-types'
  | 'pipelines'
  | 'quote-forms'
  | 'sales-organizations'
  | 'promotions';

export interface SettingsTabInfo {
  readonly id: CrmSettingsTab;
  readonly label: string;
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
      { id: 'general', label: 'Thiết lập chung' },
      { id: 'pipelines', label: 'Cấu hình luồng' },
      { id: 'sales-process', label: 'Quy trình bán hàng' },
      { id: 'document-types', label: 'Loại tài liệu' },
    ],
  },
  {
    id: 'pricing',
    label: 'Giá và khuyến mãi',
    tabs: [
      { id: 'price-lists', label: 'Bảng giá' },
      { id: 'discount-policies', label: 'Chính sách chiết khấu' },
      { id: 'promotions', label: 'Khuyến mãi và chiết khấu' },
      { id: 'quote-preview', label: 'Thử tính giá' },
    ],
  },
  {
    id: 'quotes',
    label: 'Báo giá',
    tabs: [
      { id: 'quote-forms', label: 'Mẫu và loại báo giá' },
      { id: 'sales-organizations', label: 'Tổ chức báo giá' },
    ],
  },
  {
    id: 'flows',
    label: 'Phê duyệt',
    tabs: [{ id: 'approval-flows', label: 'Quy trình duyệt' }],
  },
];

/** Mục chỉ cần quyền xem Quy trình duyệt (`crm.approval_flow.read`), không cần quyền Quản trị bán hàng. */
export const APPROVAL_FLOW_TABS: readonly CrmSettingsTab[] = ['approval-flows'];

/** Mục người có các quyền này được vào: quản trị bán hàng thấy mọi mục trừ Quy trình duyệt (quyền riêng). */
export function settingsTabAllowed(
  tab: CrmSettingsTab,
  capabilities: { isTenantAdmin: boolean; canManage: boolean; canReadApprovalFlow?: boolean },
): boolean {
  if (capabilities.isTenantAdmin) return true;
  return APPROVAL_FLOW_TABS.includes(tab) ? capabilities.canReadApprovalFlow === true : capabilities.canManage;
}

const SETTINGS_TABS = SETTINGS_GROUPS.flatMap((group) => group.tabs);

/** Đoạn hash cũ chuyển sang mục mới: "Duyệt báo giá" nay là trang Ngưỡng duyệt của Quy trình duyệt. */
export const LEGACY_SETTINGS_TABS: Readonly<Record<string, CrmSettingsTab>> = { approval: 'approval-flows' };

/** Mục theo đoạn hash; lạ hoặc trống thì về mục chung (đường dẫn cũ vẫn mở đúng). */
export function settingsTab(value: string | undefined): CrmSettingsTab {
  if (value && LEGACY_SETTINGS_TABS[value]) return LEGACY_SETTINGS_TABS[value];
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
