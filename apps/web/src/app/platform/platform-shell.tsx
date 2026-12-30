'use client';

import type { AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import {
  ModuleShell,
  type ModuleNavItem,
} from '@enterprise-platform/feature-module-shell';
import { AppIcon, GoogleDriveIcon, type AppIconProps } from '@enterprise-platform/shared-ui';
import {
  BarChart3,
  Calculator,
  FileUp,
  LayoutDashboard,
  LayoutGrid,
  Layers,
  LogIn,
  Mail,
  Megaphone,
  MessagesSquare,
  Palette,
  Phone,
  ReceiptText,
  Smartphone,
  SlidersHorizontal,
  Sparkles,
  Users,
  type LucideIcon,
  ScrollText,
} from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { CONNECT_SEARCH } from './connect/connect-search';
import { TenantQuickSearch, type QuickSearchEntry } from '../(tenant)/tenant-quick-search';

export type PlatformView =
  | 'dashboard'
  | 'tenants'
  | 'plans'
  | 'limit-defaults'
  | 'support-contact'
  | 'mobile-app-version'
  | 'announcements'
  | 'audit'
  | 'brand-studio'
  | 'brand-standards'
  | 'brand-slots'
  | 'login-theme'
  | 'data-import'
  | 'mail'
  | 'connect'
  | 'google-drive'
  | 'amis'
  | 'billing'
  | 'reports';

interface PlatformPage {
  readonly id: PlatformView;
  readonly label: string;
  readonly href: string;
  readonly group: string;
  readonly icon: LucideIcon;
  readonly disabled?: boolean;
  /** Menu cha thu gọn được chứa mục này trên thanh bên. */
  readonly parent?: string;
  /** Từ khoá thêm cho tìm nhanh (không dấu). */
  readonly keywords?: string;
}

const PAGES: readonly PlatformPage[] = [
  { id: 'dashboard', label: 'Bảng điều khiển', href: '/platform', group: 'Tổng quan & Quản trị', icon: LayoutDashboard },
  { id: 'tenants', label: 'Khách hàng (Tenants)', href: '/platform/tenants', group: 'Tổng quan & Quản trị', icon: Users },
  { id: 'plans', label: 'Gói dịch vụ & Hạn mức', href: '/platform/plans', group: 'Tổng quan & Quản trị', icon: Layers },
  { id: 'limit-defaults', label: 'Mặc định hệ thống', href: '/platform/limit-defaults', group: 'Tổng quan & Quản trị', icon: SlidersHorizontal },
  { id: 'support-contact', label: 'Thông tin liên hệ', href: '/platform/support-contact', group: 'Tổng quan & Quản trị', icon: Phone },
  { id: 'mobile-app-version', label: 'Phiên bản ứng dụng di động', href: '/platform/mobile-app-version', group: 'Tổng quan & Quản trị', icon: Smartphone },
  { id: 'announcements', label: 'Thông báo hệ thống', href: '/platform/announcements', group: 'Tổng quan & Quản trị', icon: Megaphone, keywords: 'bao tri nghi le tet phat thong bao toan he thong' },
  { id: 'audit', label: 'Nhật ký hoạt động', href: '/platform/audit', group: 'Tổng quan & Quản trị', icon: ScrollText, keywords: 'audit log nhat ky dang nhap thao tac luu vet bao mat' },
  { id: 'brand-studio', label: 'Thư viện icon', href: '/platform/brand-studio', group: 'Thương hiệu & Thiết kế', parent: 'Thương hiệu & Thiết kế', icon: Sparkles },
  { id: 'brand-standards', label: 'Bảng màu & quy chuẩn', href: '/platform/brand-studio/standards', group: 'Thương hiệu & Thiết kế', parent: 'Thương hiệu & Thiết kế', icon: Palette },
  { id: 'brand-slots', label: 'Vị trí sử dụng', href: '/platform/brand-studio/slots', group: 'Thương hiệu & Thiết kế', parent: 'Thương hiệu & Thiết kế', icon: LayoutGrid },
  { id: 'login-theme', label: 'Giao diện đăng nhập', href: '/platform/login-theme', group: 'Thương hiệu & Thiết kế', parent: 'Thương hiệu & Thiết kế', icon: LogIn },
  { id: 'data-import', label: 'Nhập dữ liệu', href: '/platform/data-import', group: 'Dữ liệu & Tích hợp', icon: FileUp },
  { id: 'mail', label: 'Thư điện tử', href: '/platform/mail', group: 'Dữ liệu & Tích hợp', icon: Mail },
  { id: 'connect', label: 'ERP Connect', href: '/platform/connect', group: 'Dữ liệu & Tích hợp', icon: MessagesSquare },
  { id: 'google-drive', label: 'Google Drive', href: '/platform/google-drive', group: 'Dữ liệu & Tích hợp', icon: GoogleDriveIcon },
  { id: 'amis', label: 'AMIS Kế toán', href: '/platform/amis', group: 'Dữ liệu & Tích hợp', icon: Calculator, keywords: 'misa amis ke toan kho open api' },
  { id: 'billing', label: 'Phí dịch vụ', href: '/platform/billing', group: 'Phí & báo cáo', icon: ReceiptText },
  { id: 'reports', label: 'Sử dụng & cảnh báo', href: '/platform/reports', group: 'Phí & báo cáo', icon: BarChart3 },
];

const PLATFORM_VIEW_SLOT: Partial<Record<PlatformView, AppIconProps['slot']>> = {
  dashboard: 'nav.dashboard',
  tenants: 'nav.tenants',
  plans: 'nav.plans',
  'brand-studio': 'nav.brand-studio',
  'brand-standards': 'nav.brand-standards',
  'brand-slots': 'nav.brand-slots',
  'data-import': 'nav.data-import',
  'google-drive': 'nav.google-drive',
  amis: 'nav.amis',
  announcements: 'nav.system-announcements',
  reports: 'nav.reports',
};

const COLLAPSED_KEY = 'ep_platform_sidebar_collapsed';

export function PlatformShell({
  children,
  principal,
  displayName,
}: {
  children: ReactNode;
  principal?: AuthenticatedPrincipal;
  displayName?: string;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(COLLAPSED_KEY) === 'true');
    } catch {
      // Trình duyệt chặn localStorage
    }
  }, []);

  const view: PlatformView = useMemo(() => {
    // Trang trình thiết kế (/platform/brand-studio/editor/...) thuộc về mục Thư viện icon.
    if (pathname.startsWith('/platform/login-theme')) return 'login-theme';
    if (pathname.startsWith('/platform/brand-studio/slots')) return 'brand-slots';
    if (pathname.startsWith('/platform/brand-studio/standards')) return 'brand-standards';
    if (pathname.startsWith('/platform/brand-studio')) return 'brand-studio';
    if (pathname.startsWith('/platform/tenants')) return 'tenants';
    if (pathname.startsWith('/platform/data-import')) return 'data-import';
    if (pathname.startsWith('/platform/mail')) return 'mail';
    if (pathname.startsWith('/platform/connect')) return 'connect';
    if (pathname.startsWith('/platform/google-drive')) return 'google-drive';
    if (pathname.startsWith('/platform/amis')) return 'amis';
    if (pathname.startsWith('/platform/plans')) return 'plans';
    if (pathname.startsWith('/platform/limit-defaults')) return 'limit-defaults';
    if (pathname.startsWith('/platform/support-contact')) return 'support-contact';
    if (pathname.startsWith('/platform/mobile-app-version')) return 'mobile-app-version';
    if (pathname.startsWith('/platform/announcements')) return 'announcements';
    if (pathname.startsWith('/platform/billing')) return 'billing';
    if (pathname.startsWith('/platform/reports')) return 'reports';
    return 'dashboard';
  }, [pathname]);

  const nav: ModuleNavItem<PlatformView>[] = useMemo(() => {
    return PAGES.map((page) => {
      const Icon = page.icon;
      const slot = PLATFORM_VIEW_SLOT[page.id];
      const disabledClass = page.disabled ? 'opacity-40 text-slate-400' : undefined;
      return {
        id: page.id,
        label: page.label,
        group: page.parent ? undefined : page.group,
        parent: page.parent,
        parentIcon: page.parent ? <Sparkles size={16} aria-hidden /> : undefined,
        icon: slot ? (
          <AppIcon
            slot={slot}
            fallback={page.icon}
            className={disabledClass ? `size-4 ${disabledClass}` : 'size-4'}
          />
        ) : (
          <Icon size={16} aria-hidden className={disabledClass} />
        ),
        badge: page.disabled ? 'Sắp ra mắt' : undefined,
      };
    });
  }, []);

  const searchEntries: QuickSearchEntry[] = useMemo(() => {
    const pages = PAGES.filter((p) => !p.disabled && p.href !== '#').map((page) => ({
      id: `page:${page.id}`,
      group: page.group,
      label: page.label,
      hint: page.href,
      ...(page.keywords ? { keywords: page.keywords } : {}),
      onSelect: () => router.push(page.href as never),
    }));
    // Điểm vào sâu của ERP Connect (tìm không dấu): cấu hình Zalo OA, kênh xác minh, hạn mức và bật tính năng theo công ty.
    const connect = CONNECT_SEARCH.map((entry) => ({ id: `connect:${entry.label}`, group: 'Dữ liệu & Tích hợp', label: entry.label, hint: entry.hint, keywords: entry.keywords, searchOnly: true, onSelect: () => router.push(entry.href as never) }));
    return [...pages, ...connect];
  }, [router]);

  return (
    <ModuleShell<PlatformView>
      actor={displayName ?? principal?.displayName}
      appearance="light"
      collapsed={collapsed}
      collapsible
      hideHomeButton
      hideModuleSwitcher
      dashboardHref="/platform"
      homeHref="/platform"
      moduleKey="platform"
      nav={nav}
      onCollapsedChange={(next) => {
        setCollapsed(next);
        try {
          localStorage.setItem(COLLAPSED_KEY, String(next));
        } catch {
          // Bỏ qua nếu lỗi storage
        }
      }}
      onQuickSearch={() => setSearchOpen(true)}
      onViewChange={(next) => {
        const page = PAGES.find((item) => item.id === next);
        if (page?.disabled) {
          return; // Menu bị vô hiệu hóa, không thực hiện chuyển hướng
        }
        if (page && page.href !== '#') {
          router.push(page.href as never);
        }
      }}
      title="Platform Superadmin"
      view={view}
    >
      {children}
      <TenantQuickSearch
        entries={searchEntries}
        onClose={() => setSearchOpen(false)}
        open={searchOpen}
      />
    </ModuleShell>
  );
}
