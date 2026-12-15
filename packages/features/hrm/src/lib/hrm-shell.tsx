'use client';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ConfigProvider } from 'antd';
import viVN from 'antd/locale/vi_VN';
import { ModuleShell, type ModuleNavItem } from '@enterprise-platform/feature-module-shell';
import { AppIcon, tenantAntdToken, useTenantThemeVars, type AppIconProps } from '@enterprise-platform/shared-ui';
import {
  filterHrmNavigation,
  getActiveHrmNavId,
  hrmNavigation,
  hrmNavigationSections,
  normalizeHrmPath,
} from './hrm-navigation';
import {
  HrmPermissionsProvider,
  hrmPagePermissions,
  useHrmPermissions,
} from './hrm-permissions';
import { HrmCrumbsProvider } from './hrm-crumbs';

import { HrmQuickSearch, type HrmQuickSearchTarget } from './ui/hrm-quick-search';

const HRM_NAV_SLOT: Partial<Record<string, AppIconProps['slot']>> = {
  dashboard: 'nav.dashboard',
  people: 'nav.users',
  settings: 'nav.settings',
  attendance_monitor: 'sidebar.hrm.attendance-monitor',
  request_processing: 'sidebar.hrm.approvals',
  my_work: 'sidebar.hrm.my-work',
  requests: 'sidebar.hrm.requests',
  profile: 'sidebar.hrm.profile',
  timekeeping: 'sidebar.hrm.timekeeping',
  leave: 'sidebar.hrm.leave',
  payroll: 'sidebar.hrm.payroll',
  reports: 'sidebar.hrm.reports',
  secondments: 'custom.reassignment',
};

const COLLAPSED_KEY = 'hrm_sidebar_collapsed';

/** Trang form nhúng trong card của khung chat Trợ lý (`assistantFormPath` của contracts-assistant). */
const ASSISTANT_FORM_PATH = '/assistant/form';
/** Khu Đơn từ của trợ lý máy tính (trang nhúng riêng, tự có khung): không thanh bên và breadcrumb của khung HRM. */
const DESKTOP_REQUESTS_PATH = '/desktop/don-tu';

export function HrmShell({ children }: { children: ReactNode }) {
  const themeVars = useTenantThemeVars();
  // Trang form nhúng chỉ có form: không thanh bên, breadcrumb hay Trợ lý lồng trong card; vẫn có quyền HRM và giao diện antd.
  const current = normalizeHrmPath(usePathname());
  const embedded = current === ASSISTANT_FORM_PATH || current === DESKTOP_REQUESTS_PATH;
  return (
    <HrmPermissionsProvider>
      <ConfigProvider
        locale={viVN}
        componentSize="small"
        theme={{
          token: tenantAntdToken({ colorPrimary: '#d9ab00', colorLink: '#1d4ed8', fontSize: 13, borderRadius: 8 }, themeVars, { fontScale: '--fs-small' }),
          components: {
            Table: { cellPaddingBlockSM: 6, cellPaddingInlineSM: 8 },
            Button: { controlHeightSM: 28, primaryColor: '#1a1a1a' },
          },
        }}
      >
        {embedded ? children : <HrmShellContent>{children}</HrmShellContent>}
      </ConfigProvider>
    </HrmPermissionsProvider>
  );
}

/**
 * Khung HRM dùng chung khung sáng của các module khác (Không gian làm việc, Kho, Bảo trì...): thanh bên có khối người dùng,
 * nhóm menu theo quyền, breadcrumb ngay đầu nội dung và không có thanh tiêu đề riêng, để nhường chỗ cho dữ liệu.
 */
function HrmShellContent({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const permissions = useHrmPermissions();
  const currentPath = normalizeHrmPath(pathname);
  const pagePermissions = hrmPagePermissions[currentPath];
  const [collapsed, setCollapsed] = useState(false);
  // Các bậc breadcrumb do màn hình hiện tại đặt thêm (xem hrm-crumbs.tsx).
  const [crumbs, setCrumbs] = useState<readonly string[]>([]);
  // Trạng thái mở hộp thoại tìm kiếm nhanh toàn phân hệ (Ctrl+K)
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const openQuickSearch = useCallback(() => setQuickSearchOpen(true), []);
  const closeQuickSearch = useCallback(() => setQuickSearchOpen(false), []);

  const onQuickPick = useCallback(
    (target: HrmQuickSearchTarget) => {
      closeQuickSearch();
      if (target.kind === 'page') {
        router.push(target.href);
      } else if (target.kind === 'employee') {
        router.push(
          `/employees?search=${encodeURIComponent(target.employeeCode)}&id=${target.employeeId}`,
        );
      } else if (target.kind === 'position') {
        router.push(
          `/employees?search=${encodeURIComponent(target.positionName)}`,
        );
      } else if (target.kind === 'request-type') {
        router.push(`/requests?create=${encodeURIComponent(target.code)}`);
      }
    },
    [router, closeQuickSearch],
  );

  useEffect(() => {
    try {
      const saved = localStorage.getItem(COLLAPSED_KEY);
      if (saved !== null) setCollapsed(saved === 'true');
    } catch {
      /* không có localStorage thì giữ mặc định */
    }
  }, []);

  const changeCollapsed = useCallback((next: boolean) => {
    setCollapsed(next);
    try {
      localStorage.setItem(COLLAPSED_KEY, String(next));
    } catch {
      /* bỏ qua */
    }
  }, []);

  const activeNavId = getActiveHrmNavId(pathname) ?? 'dashboard';

  const nav = useMemo<ModuleNavItem[]>(() => {
    const sections = filterHrmNavigation(hrmNavigationSections, hrmPagePermissions, permissions.anyView);
    return sections.flatMap((section) =>
      section.items.flatMap((item) => item.children ?? [item]).map((item) => {
        const Icon = item.icon;
        const slot = HRM_NAV_SLOT[item.id];
        return {
          id: item.id,
          label: item.label,
          group: section.title,
          icon: slot ? (
            <AppIcon slot={slot} fallback={Icon} size={16} />
          ) : (
            <Icon className="size-4" aria-hidden />
          ),
        };
      }),
    );
    // permissions.any đổi theo danh sách quyền; không phụ thuộc vào các trường khác của context.
  }, [permissions.any]);

  const onViewChange = useCallback(
    (id: string) => {
      const target = hrmNavigation.find((item) => item.id === id);
      if (target?.href) router.push(target.href);
    },
    [router],
  );

  return (
    <HrmCrumbsProvider value={setCrumbs}>
      <ModuleShell
        appearance="light"
        moduleKey="hrm"
        title="Nhân sự & Công"
        nav={nav}
        view={activeNavId}
        onViewChange={onViewChange}
        homeHref="/applications"
        actor={permissions.displayName || undefined}
        crumbs={crumbs}
        collapsible
        collapsed={collapsed}
        onCollapsedChange={changeCollapsed}
        onQuickSearch={openQuickSearch}
      >
        <div className="hrm-workspace">
          {permissions.loading ? (
            <div role="status" className="flex items-center justify-center p-12 text-sm text-slate-500">
              <span className="mr-2 inline-block size-4 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
              Đang tải quyền HRM…
            </div>
          ) : permissions.error ? (
            <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-700 shadow-xs">
              <div className="mb-1 font-semibold">Không thể tải thông tin quyền hạn</div>
              <p>{permissions.error}</p>
            </div>
          ) : pagePermissions && !permissions.anyView(pagePermissions) ? (
            <div
              role="alert"
              className="mx-auto mt-6 max-w-2xl rounded-xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-800 shadow-xs"
            >
              <div className="mb-2 text-base font-bold">Chưa được cấp quyền truy cập</div>
              <p className="leading-relaxed">
                Tài khoản của bạn chưa được cấp quyền truy cập chức năng này. Quản trị tenant có thể cấp quyền tại màn hình
                Phân quyền của ERP.
              </p>
            </div>
          ) : (
            children
          )}
        </div>
      </ModuleShell>
      <HrmQuickSearch
        open={quickSearchOpen}
        onClose={closeQuickSearch}
        onPick={onQuickPick}
      />
    </HrmCrumbsProvider>
  );
}
