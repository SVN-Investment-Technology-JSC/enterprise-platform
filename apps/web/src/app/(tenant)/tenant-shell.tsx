'use client';

import { expandTenantActions, isTenantAdmin, type AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import {
  coreAppGlyph,
  isCoreApp,
  isLauncherOnlyModule,
  moduleSectionAllowed,
  moduleSectionsOf,
  moduleSectionUrl,
  withCoreApps,
  ModuleShell,
  type ModuleNavItem,
  type ModuleSidebarSection,
} from '@enterprise-platform/feature-module-shell';
import { moduleSlotId } from '@enterprise-platform/shared-brand-icon';
import { AppIcon, authFetch } from '@enterprise-platform/shared-ui';
import {
  GitBranch,
  LayoutDashboard,
  Gauge,
  Palette,
  PackageCheck,
  ShieldCheck,
  UserRound,
  Users,
  type LucideIcon,
  ScrollText,
} from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { moduleAbbr, moduleTint } from './module-tint';
import { TenantQuickSearch, type QuickSearchEntry } from './tenant-quick-search';

type TenantView =
  | 'dashboard'
  | 'applications'
  | 'plan'
  | 'organization'
  | 'users'
  | 'authorization'
  | 'audit'
  | 'appearance'
  | 'account';

interface TenantPage {
  readonly id: TenantView;
  readonly label: string;
  readonly href: string;
  readonly group: string;
  readonly icon: LucideIcon;
}

const PAGES: readonly TenantPage[] = [
  { id: 'dashboard', label: 'Bảng điều khiển', href: '/dashboard', group: 'Tổng quan & Ứng dụng', icon: LayoutDashboard },
  { id: 'applications', label: 'Ứng dụng phân hệ', href: '/applications', group: 'Tổng quan & Ứng dụng', icon: PackageCheck },
  { id: 'plan', label: 'Gói & hạn mức', href: '/plan', group: 'Tổng quan & Ứng dụng', icon: Gauge },
  { id: 'organization', label: 'Sơ đồ tổ chức', href: '/organization', group: 'Tổ chức & Bộ máy', icon: GitBranch },
  { id: 'users', label: 'Tài khoản người dùng', href: '/users', group: 'Quản trị danh tính & Truy cập', icon: Users },
  { id: 'authorization', label: 'Vai trò & phân quyền', href: '/authorization', group: 'Quản trị danh tính & Truy cập', icon: ShieldCheck },
  { id: 'audit', label: 'Nhật ký hoạt động', href: '/audit', group: 'Quản trị danh tính & Truy cập', icon: ScrollText },
  { id: 'account', label: 'Tài khoản của tôi', href: '/account', group: 'Cá nhân', icon: UserRound },
  { id: 'appearance', label: 'Giao diện', href: '/appearance', group: 'Cá nhân', icon: Palette },
];

/** Phần của danh mục phân hệ mà thanh bên cần (cùng dạng `TenantModuleCatalogItem`). */
interface CatalogModule {
  readonly key: string;
  readonly name: string;
  readonly launchUrl: string;
  readonly icon: string | null;
  readonly entitlementStatus: string;
}

const COLLAPSED_KEY = 'ep_sidebar_collapsed';

export function TenantShell({
  children,
  canManage,
  permissions,
  principal,
  displayName,
}: {
  children: ReactNode;
  canManage: boolean;
  permissions: readonly string[];
  principal?: AuthenticatedPrincipal;
  displayName?: string;
  role?: string;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [modules, setModules] = useState<readonly CatalogModule[]>([]);

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(COLLAPSED_KEY) === 'true');
    } catch {
      // Trình duyệt chặn localStorage thì giữ thanh bên mở.
    }
  }, []);

  useEffect(() => {
    let active = true;
    authFetch('/api/platform/v1/modules/catalog', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) return;
        const payload = (await response.json()) as { modules: CatalogModule[] };
        if (active) {
          // Trợ lý mở bằng nút cạnh chuông Thông báo, không nằm trong danh sách ứng dụng.
          setModules(
            payload.modules.filter(
              (item) => item.entitlementStatus === 'active' && !isLauncherOnlyModule(item.key),
            ),
          );
        }
      })
      .catch(() => {
        // Không tải được danh mục thì mục "Ứng dụng đang dùng" trống; trang
        // Ứng dụng phân hệ vẫn mở được từ thanh bên.
      });
    return () => {
      active = false;
    };
  }, []);

  const pages = useMemo(
    () =>
      PAGES.filter((page) => {
        // Không còn dùng: bỏ khỏi thanh bên (trang vẫn tồn tại để các liên kết cũ không hỏng).
        if (page.id === 'applications' || page.id === 'plan') return false;
        if (page.id === 'authorization') return canManage;
        // Chỉ quản trị doanh nghiệp (vai trò hệ thống), không mở bằng quyền tuỳ chỉnh (docs/nhat-ky-hoat-dong.md).
        if (page.id === 'audit') return principal?.kind === 'tenant-user' && isTenantAdmin(principal.roles);
        if (page.id === 'users') return canManage || permissions.includes('core.users.read');
        if (page.id === 'organization') {
          return canManage || permissions.includes('core.organization.read');
        }
        return true;
      }),
    [canManage, permissions, principal],
  );

  const view: TenantView =
    PAGES.find((page) => page.id !== 'dashboard' && pathname.startsWith(page.href))?.id ??
    'dashboard';

  const nav: ModuleNavItem<TenantView>[] = pages.map((page) => ({
    id: page.id,
    label: page.label,
    group: page.group,
    icon: <AppIcon slot={`nav.${page.id}`} fallback={page.icon} className="size-6" />,
  }));

  // Ứng dụng lõi (Lịch biểu) nối vào cuối danh sách ứng dụng; chỉ hiện cho người có quyền xem (quản trị tenant luôn thấy).
  const held = useMemo(() => expandTenantActions(permissions), [permissions]);
  const apps: readonly CatalogModule[] = useMemo(
    () => withCoreApps(modules, (app) => canManage || held.includes(app.requiredAction)),
    [modules, held, canManage],
  );

  // Ứng dụng lõi là trang của chính ứng dụng web này nên chuyển trang trong SPA; phân hệ là ứng dụng riêng nên tải trang.
  const openModule = (module: CatalogModule) =>
    isCoreApp(module.key) ? router.push(module.launchUrl as never) : window.location.assign(module.launchUrl);

  const appsSection: ModuleSidebarSection = {
    id: 'modules',
    title: 'Ứng dụng đang dùng',
    count: apps.length,
    items: apps.map((module) => ({
      id: module.key,
      label: module.name,
      active: isCoreApp(module.key) && pathname.startsWith(module.launchUrl),
      leading: <ModuleBadge module={module} />,
      onSelect: () => openModule(module),
    })),
    emptyText: 'Chưa có ứng dụng nào đang bật.',
  };

  const searchEntries: QuickSearchEntry[] = [
    ...pages.map((page) => ({
      id: `page:${page.id}`,
      group: 'Trang',
      label: page.label,
      hint: page.group,
      onSelect: () => router.push(page.href as never),
    })),
    // Tên + ảnh Trợ lý AI của công ty (mục trong Giao diện, chỉ quản trị công ty).
    ...(canManage
      ? [{
          id: 'page:appearance-assistant',
          group: 'Trang',
          label: 'Trợ lý AI',
          hint: 'Giao diện',
          keywords: 'ten anh dai dien tro ly ai erp ai',
          searchOnly: true,
          onSelect: () => router.push('/appearance?tab=assistant' as never),
        }]
      : []),
    ...apps.map((module) => ({
      id: `module:${module.key}`,
      group: 'Ứng dụng',
      label: module.name,
      onSelect: () => openModule(module),
    })),
    // Mục con (menu) của từng ứng dụng: chỉ hiện khi đã gõ từ khoá, mở thẳng tới mục đó trong ứng dụng.
    ...apps.flatMap((module) =>
      moduleSectionsOf(module.key)
        .filter((section) => moduleSectionAllowed(section, held, canManage))
        .map((section) => ({
          id: `section:${module.key}:${section.path}`,
          group: module.name,
          label: section.label,
          hint: section.hint,
          keywords: module.name,
          searchOnly: true,
          onSelect: () => window.location.assign(moduleSectionUrl(module.launchUrl, section)),
        })),
    ),
  ];

  return (
    <ModuleShell<TenantView>
      appearance="light"
      moduleKey="tenant-portal"
      title="Trang chủ"
      homeHref="/dashboard"
      nav={nav}
      view={view}
      onViewChange={(next) => {
        const page = PAGES.find((item) => item.id === next);
        if (page) router.push(page.href as never);
      }}
      actor={displayName ?? principal?.displayName}
      tenantSlug={principal?.kind === 'tenant-user' ? principal.tenantSlug : undefined}
      collapsible
      collapsed={collapsed}
      onCollapsedChange={(next) => {
        setCollapsed(next);
        try {
          localStorage.setItem(COLLAPSED_KEY, String(next));
        } catch {
          // Không lưu được thì lần sau mở lại theo mặc định.
        }
      }}
      onQuickSearch={() => setSearchOpen(true)}
      sidebarSections={[appsSection]}
      // Nhúng trong trợ lý (Thư, Báo cáo, Lịch...): không hiện các trang quản trị của công ty thành dải tab và không lặp breadcrumb "Trang chủ".
      noEmbedTabs
    >
      {children}
      <TenantQuickSearch
        open={searchOpen}
        entries={searchEntries}
        onClose={() => setSearchOpen(false)}
      />
    </ModuleShell>
  );
}

function ModuleBadge({ module }: { module: CatalogModule }) {
  const slot = moduleSlotId(module.key);
  const abbr = moduleAbbr(module);
  const tint = moduleTint(module.key);
  // Ứng dụng lõi chưa có icon thương hiệu thì dùng hình mặc định thay cho mã ngắn.
  const glyph = coreAppGlyph(module.key, 16);
  // Ô chữ viết tắt là fallback: chưa gán icon thương hiệu cho phân hệ thì giữ nguyên như cũ.
  const AbbrTile = useCallback(
    () => (
      <span
        aria-hidden
        data-ep-role="nav-tile"
        className={`grid h-6 min-w-[34px] place-items-center rounded-md px-1 text-[12px] font-extrabold ${tint}`}
      >
        {glyph ?? abbr}
      </span>
    ),
    [abbr, glyph, tint],
  );
  if (!slot) return <AbbrTile />;
  return (
    <span aria-hidden className="grid h-6 min-w-6 place-items-center">
      <AppIcon slot={slot} fallback={AbbrTile} className="size-6" />
    </span>
  );
}
