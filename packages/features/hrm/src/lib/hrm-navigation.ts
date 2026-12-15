import {
  Activity,
  ArrowRightLeft,
  CalendarClock,
  CalendarDays,
  ClipboardCheck,
  Clock,
  FileBarChart,
  FileText,
  Home,
  Sliders,
  UserCircle,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { HrmAction } from '@enterprise-platform/contracts-identity';

export interface NavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  href?: string;
  badge?: string;
  children?: NavItem[];
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

/**
 * Menu HRM (10 mục, các chức năng liên quan gộp thành tab của một trang `?view=`). Quyền hiện từng mục nằm ở một nơi duy nhất: `hrmPagePermissions` (hrm-permissions.tsx),
 * dùng chung cho ẩn menu và chặn trang. Nhóm không còn mục nào sau khi lọc quyền sẽ bị ẩn.
 */
export const hrmNavigationSections: NavSection[] = [
  {
    title: 'TỔNG QUAN',
    items: [
      { id: 'dashboard', label: 'Bàn làm việc', icon: Home, href: '/' },
      { id: 'attendance_monitor', label: 'Giám sát chấm công', icon: Activity, href: '/attendance-monitor' },
      { id: 'request_processing', label: 'Đơn từ cần xử lý', icon: ClipboardCheck, href: '/approvals' },
    ],
  },
  {
    title: 'CÁ NHÂN',
    items: [
      { id: 'my_work', label: 'Công của tôi', icon: Clock, href: '/my-work' },
      { id: 'requests', label: 'Đơn từ của tôi', icon: FileText, href: '/requests' },
      { id: 'profile', label: 'Hồ sơ và lương', icon: UserCircle, href: '/profile' },
    ],
  },
  {
    title: 'QUẢN LÝ',
    items: [
      { id: 'people', label: 'Nhân sự', icon: Users, href: '/employees' },
      { id: 'secondments', label: 'Điều động', icon: ArrowRightLeft, href: '/secondments' },
      { id: 'timekeeping', label: 'Bảng công', icon: CalendarClock, href: '/timekeeping' },
      { id: 'leave', label: 'Phép năm', icon: CalendarDays, href: '/leave' },
      { id: 'payroll', label: 'Tiền lương', icon: Wallet, href: '/payroll' },
      { id: 'reports', label: 'Báo cáo', icon: FileBarChart, href: '/reports' },
    ],
  },
  {
    title: 'HỆ THỐNG',
    items: [{ id: 'settings', label: 'Cấu hình', icon: Sliders, href: '/settings' }],
  },
];

/** Ẩn mục menu mà người dùng không có quyền (cùng nguồn quyền với kiểm tra route trong shell). */
export function filterHrmNavigation<A extends string>(
  sections: readonly NavSection[],
  pagePermissions: Record<string, readonly A[]>,
  any: (permissions: readonly A[]) => boolean,
): NavSection[] {
  const allowed = (item: NavItem) =>
    !item.href || !pagePermissions[item.href] || any(pagePermissions[item.href]);
  return sections
    .map((sec) => ({
      ...sec,
      items: sec.items
        .map((item) => {
          if (item.children?.length) {
            const children = item.children.filter(allowed);
            return children.length ? { ...item, children } : null;
          }
          return allowed(item) ? item : null;
        })
        .filter((item): item is NavItem => Boolean(item)),
    }))
    .filter((sec) => sec.items.length);
}
export const hrmNavigation = hrmNavigationSections.flatMap((section) =>
  section.items.flatMap((item) => item.children ?? [item]),
);

/** Tiêu đề trang theo đường dẫn (lấy từ nhãn menu, một nguồn duy nhất). */
export function hrmPageTitle(pathname: string): string | undefined {
  const path = normalizeHrmPath(pathname);
  return hrmNavigation.find((item) => item.href === path)?.label;
}

/** Nhóm có chứa trang đang mở (nhóm này luôn được mở). */
export function sectionContainsNav(
  section: NavSection,
  activeNavId: string | null,
): boolean {
  return (
    !!activeNavId &&
    section.items.some(
      (item) =>
        item.id === activeNavId ||
        item.children?.some((c) => c.id === activeNavId),
    )
  );
}

/** Khóa lưu trạng thái thu gọn các nhóm menu. */
export const NAV_COLLAPSED_STORAGE_KEY = 'hrm_nav_collapsed_groups';

export function normalizeHrmPath(pathname: string) {
  return (
    pathname
      .split(/[?#]/)[0]
      .replace(/^\/modules\/hrm(?=\/|$)/, '')
      .replace(/\/+$/, '') || '/'
  );
}

export function getActiveHrmNavId(pathname: string): string | null {
  const path = normalizeHrmPath(pathname);
  return (
    hrmNavigation
      .filter(
        (item) =>
          item.href &&
          (path === item.href ||
            (item.href !== '/' && path.startsWith(item.href + '/'))),
      )
      .sort((a, b) => (b.href?.length || 0) - (a.href?.length || 0))[0]
      ?.id || null
  );
}

export function resolveTimeSettingsTab(
  tab: string | null,
  allowed: readonly string[],
) {
  return tab && allowed.includes(tab) ? tab : allowed[0] || '';
}

/**
 * Các mục của tab Tiền lương → Thiết lập (cấu hình một lần, ít khi sửa). Mục hiện khi có BẤT KỲ quyền trong `permissions`.
 * Mục "Nâng cao" (công thức tự gõ, tham số riêng từng người) luôn thu gọn khi mở trang.
 */
export const PAYROLL_SETUP_SECTIONS = [
  { id: 'trip-allowance', label: 'Công tác phí', permissions: ['hrm.payroll.configure'] },
  { id: 'overtime', label: 'Hệ số tăng ca', permissions: ['hrm.payroll.configure'] },
  { id: 'sod', label: 'Duyệt và tách nhiệm vụ tính, duyệt, chốt, phát hành', permissions: ['hrm.payroll.configure'] },
  { id: 'payslip', label: 'Phiếu lương, chốt lương và quyền xem lương', permissions: ['hrm.payroll.configure'] },
  { id: 'advanced', label: 'Nâng cao: công thức lương và tham số riêng', permissions: ['hrm.payroll.configure'] },
] as const satisfies readonly { id: string; label: string; permissions: readonly HrmAction[] }[];

export type PayrollSetupSectionId = (typeof PAYROLL_SETUP_SECTIONS)[number]['id'];

/** Tab cũ của "Cấu hình → Lương" (gồm id cũ hơn `policies`, `inputs`) → mục tương ứng ở Tiền lương → Thiết lập. */
const LEGACY_PAYROLL_SETTINGS_SECTIONS: Record<string, PayrollSetupSectionId> = {
  formula: 'advanced',
  policies: 'advanced',
  'employee-params': 'advanced',
  inputs: 'advanced',
  'trip-allowance': 'trip-allowance',
  sod: 'sod',
};

/**
 * Đích chuyển hướng của liên kết cũ `/settings?view=payroll&tab=<tab>` và `/payroll/settings?tab=<tab>`: lương đã gom về mục
 * Tiền lương. Tab "Hồ sơ lương" sang Mức lương nhân viên, các tab cấu hình sang Thiết lập (mở đúng mục).
 */
export function legacyPayrollSettingsPath(tab?: string | null): string {
  if (tab === 'profiles') return '/employees?view=salaries';
  const section = tab ? LEGACY_PAYROLL_SETTINGS_SECTIONS[tab] : undefined;
  return section ? `/payroll?view=setup&section=${section}` : '/payroll?view=setup';
}
