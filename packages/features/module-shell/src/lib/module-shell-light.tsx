'use client';

import { UserAvatar } from '@enterprise-platform/feature-chat/user-avatar';
import { LazyChatLauncher } from './lazy-chat-launcher';
import {
  AppIcon,
  DesktopAssistantInvite,
  OpenInAppPrompt,
  NotificationBell,
  NotificationProvider,
  SearchableSelect,
  SessionKeepAlive,
  useDesktopEmbed,
} from '@enterprise-platform/shared-ui';
import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import type {
  ModuleNavItem,
  ModuleShellProps,
  ModuleSidebarSection,
} from './module-shell.types';
import { useUnreadSummary } from './assistant-chat';
import { AssistantLauncher, useCreateTask } from './assistant-launcher';
import { AssistantReport } from './assistant-report';
import { BrandLogo } from './brand-logo';
import { EmbedTabs } from './embed-tabs';
import { ModuleSwitcher } from './module-switcher';
import {
  HomeFallback,
  LogoutFallback,
  PanelLeftFallback,
  SearchFallback,
  SettingsFallback,
} from './shell-icons';
import { useShellContextMenu } from './shell-context-menu';
import { goBack, useCanGoBack } from './use-can-go-back';
import { initialsOfName, useShellSession } from './use-shell-session';
import styles from './module-shell-light.module.scss';

/** Giới hạn độ rộng thanh bên khi kéo tay, và khoá lưu theo từng module. */
const SIDEBAR_MIN_WIDTH = 200;
const SIDEBAR_MAX_WIDTH = 480;
const SIDEBAR_WIDTH_STORAGE = 'ep-sidebar-width:';

/** Khoá nhớ "khu này cần dải tab" trong phiên của WebView (đổi màn trong module có thể làm mất `?tabs=1` trên địa chỉ). */
const EMBED_TABS_STORAGE = 'ep-desktop-embed-tabs';

/**
 * Trợ lý máy tính mở CẢ MỘT phân hệ (Dự án, Quy trình, Mạng nội bộ) ở khu riêng bằng `?desktop=1&tabs=1`: trang nhúng không có thanh bên, nên các
 * màn của phân hệ hiện thành dải tab ngang (`EmbedTabs`). Trang xử lý mở từ thông báo (`?desktop=1`, không `tabs=1`) giữ nguyên, không dải tab.
 * Chỉ có nghĩa khi đang ở chế độ nhúng; mở bằng trình duyệt thường thì luôn `false`.
 */
function useEmbedTabsRequested(desktop: boolean): boolean {
  const [requested, setRequested] = useState(false);
  useEffect(() => {
    if (!desktop) return;
    let asked = false;
    try {
      asked = new URLSearchParams(window.location.search).get('tabs') === '1';
      if (asked) window.sessionStorage.setItem(EMBED_TABS_STORAGE, '1');
      else asked = window.sessionStorage.getItem(EMBED_TABS_STORAGE) === '1';
    } catch {
      // sessionStorage bị chặn: chỉ theo địa chỉ hiện tại.
    }
    setRequested(asked);
  }, [desktop]);
  return requested;
}

/** Khoá nhớ màn con đang xem lần trước của một khu phân hệ trong trợ lý (theo `moduleKey`, bền qua các lần mở lại app). */
const EMBED_LAST_VIEW_STORAGE = 'ep-desktop-last-view:';

/**
 * Trợ lý máy tính nhớ màn con (tab) đang xem lần trước của khu phân hệ: mở lại app (khu nạp mới ở `?tabs=1`, đang ở màn đầu) thì tự về đúng màn đó nếu người này
 * vẫn thấy màn ấy; không đúng chỗ nào thì ở màn đầu như cũ. Chỉ chạy ở khu của trợ lý (`desktop` và `tabs=1` trên địa chỉ nạp), không ảnh hưởng web thường,
 * trang mở từ thông báo hay chỗ người dùng đã tự đổi màn. Trả hàm bọc `onViewChange` của dải tab để ghi nhận người dùng đã tự chọn.
 */
function useRestoreEmbedView<TViewId extends string>(
  desktop: boolean,
  tabsRequested: boolean,
  moduleKey: string,
  visibleIds: readonly TViewId[],
  view: TViewId,
  onViewChange: (next: TViewId) => void,
): (next: TViewId) => void {
  const settled = useRef(false);
  const savedAtMount = useRef<string | null | undefined>(undefined);
  // Màn đang chuyển tới khi khôi phục: chưa ghi cho tới khi màn đó thật sự hiện, kẻo màn đầu đè mất.
  const restoring = useRef<string | null>(null);
  const firstId = visibleIds[0];
  const key = `${EMBED_LAST_VIEW_STORAGE}${moduleKey}`;
  const idsKey = visibleIds.join('\u0000');
  useEffect(() => {
    if (!desktop || !tabsRequested || settled.current || firstId === undefined) return;
    if (savedAtMount.current === undefined) {
      try {
        savedAtMount.current = new URLSearchParams(window.location.search).get('tabs') === '1' ? window.localStorage.getItem(key) : null;
      } catch {
        savedAtMount.current = null;
      }
    }
    const saved = savedAtMount.current;
    // Nạp lần đầu không có `tabs=1` trên địa chỉ (đã đổi màn trong phiên), hoặc đã rời màn đầu: không tự chuyển.
    if (!saved || view !== firstId) {
      settled.current = true;
      return;
    }
    if (saved !== view && idsKey.split('\u0000').includes(saved)) {
      settled.current = true;
      restoring.current = saved;
      onViewChange(saved as TViewId);
    }
    // Chưa thấy màn đã lưu (nav còn nạp quyền): đợi lần nav kế tiếp.
  }, [desktop, tabsRequested, firstId, idsKey, key, view, onViewChange]);
  useEffect(() => {
    if (!desktop || !tabsRequested) return;
    // Chưa xử lý xong việc khôi phục thì chưa ghi, kẻo màn đầu đè mất màn đã lưu.
    if (!settled.current && view === firstId) return;
    if (restoring.current !== null) {
      if (view !== restoring.current) return;
      restoring.current = null;
    }
    if (!idsKey.split('\u0000').includes(view)) return;
    try {
      window.localStorage.setItem(key, view);
    } catch {
      // Không có localStorage thì không nhớ được; vẫn dùng bình thường.
    }
  }, [desktop, tabsRequested, view, firstId, idsKey, key]);
  return useCallback(
    (next: TViewId) => {
      settled.current = true;
      restoring.current = null;
      onViewChange(next);
    },
    [onViewChange],
  );
}

/**
 * Khung sáng: thanh bên trắng có khối người dùng và các mục điều hướng; không
 * có thanh trên.
 *
 * Breadcrumb và nút thao tác của trang nằm ngay đầu vùng nội dung, nên phần
 * trên cùng của màn hình dành cho nội dung chứ không cho một thanh tiêu đề lặp
 * lại tên trang.
 */
export function ModuleShellLight<TViewId extends string = string>(
  props: ModuleShellProps<TViewId>,
) {
  const visible = props.nav.filter((item) => !item.hidden);
  // Tìm cả trong mục ẩn: một trang có thể không có dòng riêng trên thanh bên
  // (mở từ mục khác) mà breadcrumb vẫn phải mang tên trang đó.
  const activeItem = props.nav.find((item) => item.id === props.view);
  const firstItem = visible[0];
  const { principal, loggingOut, logoutError, logout } = useShellSession();
  // Trang mở trong khung xử lý của trợ lý máy tính: không thanh bên, không nút chat nổi/lời mời; app vẽ khung của nó (mục 6 hợp đồng).
  const desktop = useDesktopEmbed();
  const tabsRequested = useEmbedTabsRequested(desktop);
  const onEmbedTabChange = useRestoreEmbedView(desktop, tabsRequested, props.moduleKey, visible.map((item) => item.id), props.view, props.onViewChange);
  const hideNavigation = props.hideNavigation || desktop;
  const canGoBack = useCanGoBack();
  const collapsed = Boolean(props.collapsible && props.collapsed);
  const createTask = useCreateTask();
  const renderUnread = useUnreadSummary();
  // Menu cha mặc định mở; người dùng thu lại thì nhớ trong phiên.
  const [closedParents, setClosedParents] = useState<ReadonlySet<string>>(new Set());
  const homeHref = props.homeHref || '/applications';
  const dashboardHref = props.dashboardHref || '/dashboard';
  const displayName = props.actor || principal?.displayName || 'Thành viên';
  const isTenantAdmin =
    principal?.systemRole === 'tenant-admin' || (principal?.roles ?? []).includes('tenant-admin');
  const tenantSlug =
    props.tenantSlug ||
    (principal?.kind === 'tenant-user' ? principal.tenantSlug : undefined) ||
    'savina';
  /**
   * Bậc giữa mang nhãn của trang đang mở (ví dụ "Dự án") bấm được để quay về
   * trang mặc định của trang đó — hữu ích khi đang xem chi tiết một mục và muốn
   * về danh sách. Các bậc do `props.crumbs` cung cấp là văn bản tĩnh.
   */
  const crumbs: readonly { readonly label: string; readonly onClick?: () => void }[] = [
    ...(activeItem && activeItem.id !== firstItem?.id
      ? [{ label: activeItem.label, onClick: () => props.onViewChange(activeItem.id) }]
      : []),
    ...(props.crumbs ?? []).map((label) => ({ label })),
  ];
  const { onQuickSearch } = props;
  useShellContextMenu({ nav: props.nav, view: props.view, onViewChange: props.onViewChange, onQuickSearch });

  /**
   * Độ rộng thanh bên do người dùng kéo. `undefined` nghĩa là chưa đụng tới,
   * dùng mặc định trong scss; vì vậy module nào không kéo thì giữ nguyên như cũ.
   */
  const [sidebarWidth, setSidebarWidth] = useState<number | undefined>();
  const [resizing, setResizing] = useState(false);
  const draggingRef = useRef(false);

  // Khôi phục độ rộng đã lưu theo từng module (mỗi module một thói quen riêng).
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE + props.moduleKey);
      const value = saved ? Number(saved) : NaN;
      if (Number.isFinite(value)) {
        setSidebarWidth(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, value)));
      }
    } catch {
      // localStorage có thể bị chặn (chế độ riêng tư); bỏ qua, dùng mặc định.
    }
  }, [props.moduleKey]);

  const startResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      draggingRef.current = true;
      setResizing(true);
      // Thanh bên bám sát cạnh trái màn hình, nên con trỏ theo trục X chính là
      // độ rộng mong muốn.
      const onMove = (move: PointerEvent) => {
        if (!draggingRef.current) return;
        const next = Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, move.clientX));
        setSidebarWidth(next);
      };
      const onUp = () => {
        draggingRef.current = false;
        setResizing(false);
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.body.style.removeProperty('cursor');
        document.body.style.removeProperty('user-select');
        setSidebarWidth((current) => {
          if (current !== undefined) {
            try {
              window.localStorage.setItem(
                SIDEBAR_WIDTH_STORAGE + props.moduleKey,
                String(current),
              );
            } catch {
              // bỏ qua nếu không ghi được.
            }
          }
          return current;
        });
      };
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    },
    [props.moduleKey],
  );

  // Chỉ ghi đè độ rộng khi không thu gọn: lúc thu gọn phải nhường cho dải 64px.
  const shellStyle =
    !collapsed && sidebarWidth !== undefined
      ? ({ '--ep-sidebar-w': `${sidebarWidth}px` } as CSSProperties)
      : undefined;

  useEffect(() => {
    if (!onQuickSearch) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onQuickSearch();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onQuickSearch]);

  return (
    <NotificationProvider toasts={!desktop} realtimeClient={desktop ? 'desktop-chat' : undefined}>
      <SessionKeepAlive />
      <div
        className={[
          styles.shell,
          collapsed ? styles.shellCollapsed : '',
          props.compact ? styles.shellCompact : '',
          desktop ? styles.shellDesktop : '',
        ]
          .filter(Boolean)
          .join(' ')}
        style={shellStyle}
      >
        {hideNavigation ? null : (
        <nav
          className={resizing ? `${styles.sidebar} ${styles.sidebarResizing}` : styles.sidebar}
          aria-label={`Điều hướng ${props.title}`}
        >
          <div className={styles.brand}>
            <BrandLogo className={styles.brandLogo} />
            {collapsed ? null : (
              <div className={styles.brandText}>
                <span className={styles.brandTitle}>{props.title}</span>
              </div>
            )}
            {collapsed || props.hideModuleSwitcher ? null : (
              <ModuleSwitcher moduleKey={props.moduleKey} homeHref={homeHref} dashboardHref={dashboardHref} />
            )}
          </div>

          <div className={styles.user}>
            <a className={styles.userLink} href={dashboardHref} title="Về Bảng điều khiển">
              {principal?.kind === 'tenant-user' && principal.userId ? (
                <UserAvatar userId={principal.userId} name={displayName} size={38} className={styles.avatar} />
              ) : (
                <span className={styles.avatar} aria-hidden>
                  {initialsOfName(displayName)}
                </span>
              )}
              {collapsed ? null : (
                <span className={styles.userText}>
                  <span className={styles.userName} data-ep-role="nav-user">{displayName}</span>
                  <span className={styles.userRole} data-ep-role="nav-user-sub">
                    {principal?.kind === 'platform-admin' ? 'Quản trị nền tảng' : `${isTenantAdmin ? 'Quản trị viên' : 'Thành viên'} · ${tenantSlug.toUpperCase()}`}
                  </span>
                </span>
              )}
            </a>
            {collapsed ? null : <NotificationBell className={styles.bell} />}
            {collapsed ? null : <AssistantLauncher className={styles.bell} />}
          </div>

          {onQuickSearch ? (
            <div className={styles.searchWrap}>
              <button
                type="button"
                className={collapsed ? styles.squareButton : styles.search}
                aria-label="Tìm nhanh (Ctrl+K)"
                title="Tìm nhanh (Ctrl+K)"
                onClick={onQuickSearch}
              >
                <AppIcon slot="header.search" fallback={SearchFallback} className={styles.icon} />
                {collapsed ? null : (
                  <>
                    <span className={styles.searchLabel} data-ep-role="nav-search">Tìm nhanh</span>
                    <kbd className={styles.kbd} data-ep-role="nav-search">Ctrl K</kbd>
                  </>
                )}
              </button>
            </div>
          ) : null}

          <div className={styles.scroll}>
            {props.navSwitcher ? <div className={styles.navSwitcher}>{props.navSwitcher}</div> : null}
            <div className={styles.navList}>
              {visible.map((item, index) => {
                const previous = visible[index - 1];
                const parent = item.parent;
                const startsParent = parent !== undefined && parent !== previous?.parent;
                const parentOpen = parent !== undefined && (collapsed || !closedParents.has(parent));
                const groupMembers = parent === undefined ? [] : visible.filter((entry) => entry.parent === parent);
                const containsActive = groupMembers.some((entry) => entry.id === props.view);
                if (parent !== undefined && !parentOpen && !startsParent) return null;
                return (
                  <Fragment key={item.id}>
                    {startsParent && !collapsed ? (
                      <NavParent
                        active={containsActive}
                        icon={item.parentIcon ?? item.icon}
                        label={parent}
                        onToggle={() =>
                          setClosedParents((current) => {
                            const next = new Set(current);
                            if (next.has(parent)) next.delete(parent);
                            else next.add(parent);
                            return next;
                          })
                        }
                        open={parentOpen}
                      />
                    ) : null}
                    {parent !== undefined && !parentOpen ? null : (
                      <NavEntry
                        item={item}
                        active={item.id === props.view}
                        child={parent !== undefined && !collapsed}
                        groupHeading={
                          !collapsed &&
                          item.group !== undefined &&
                          item.group !== previous?.group
                        }
                        collapsed={collapsed}
                        onSelect={() => props.onViewChange(item.id)}
                      />
                    )}
                  </Fragment>
                );
              })}
            </div>
            {props.settings ? (
              <>
                <hr className={styles.navDivider} />
                <div className={styles.navList}>
                  <NavEntry
                    item={{
                      id: 'settings' as TViewId,
                      label: props.settings.label ?? 'Cài đặt',
                      icon: <AppIcon slot="nav.settings" fallback={SettingsFallback} className={styles.icon} />,
                    }}
                    active={Boolean(props.settings.active)}
                    groupHeading={false}
                    collapsed={collapsed}
                    onSelect={() => props.settings?.onOpen()}
                  />
                </div>
              </>
            ) : null}
            {(props.sidebarSections ?? []).map((section) => (
              <SidebarSection key={section.id} section={section} collapsed={collapsed} />
            ))}
          </div>

          {props.pinnedFooter ? (
            <div className={styles.pinned} data-shell-region="pinned-footer">
              {props.pinnedFooter}
            </div>
          ) : null}

          <div className={styles.foot}>
            {!props.hideHomeButton ? (
              <a
                className={styles.squareButton}
                href={dashboardHref}
                title="Trang chủ"
                aria-label="Trang chủ"
              >
                <AppIcon slot="shell.home" fallback={HomeFallback} className={styles.icon} />
              </a>
            ) : null}
            {props.collapsible ? (
              <button
                type="button"
                className={styles.squareButton}
                aria-expanded={!collapsed}
                aria-label={collapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên'}
                title={collapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên'}
                onClick={() => props.onCollapsedChange?.(!collapsed)}
              >
                <AppIcon slot="shell.sidebar-toggle" fallback={PanelLeftFallback} className={styles.icon} />
              </button>
            ) : null}
            <span className={styles.footSpacer} />
            <button
              type="button"
              className={styles.squareButton}
              onClick={() => void logout()}
              disabled={loggingOut}
              aria-label="Đăng xuất"
              title={logoutError || (loggingOut ? 'Đang đăng xuất…' : 'Đăng xuất')}
            >
              <AppIcon slot="shell.logout" fallback={LogoutFallback} className={styles.icon} />
            </button>
          </div>
          {logoutError ? (
            <p className={styles.logoutError} role="alert">
              {logoutError}
            </p>
          ) : null}

          {/* Kéo cạnh phải để đổi độ rộng thanh bên. Ẩn khi thu gọn và trên
              màn hẹp (thanh bên lúc đó nằm ngang trên nội dung). */}
          {collapsed ? null : (
            <div
              className={styles.resizeHandle}
              role="separator"
              aria-orientation="vertical"
              aria-label="Kéo để đổi độ rộng thanh bên"
              onPointerDown={startResize}
            />
          )}
        </nav>
        )}

        <main
          className={props.contentMaxWidth ? `${styles.main} ${styles.mainBounded}` : styles.main}
          style={
            props.contentMaxWidth
              ? ({ '--shell-content-max': `${props.contentMaxWidth}px` } as CSSProperties)
              : undefined
          }
        >
          {desktop && (props.embedTabs || tabsRequested) ? <EmbedTabs nav={props.nav} view={props.view} onChange={onEmbedTabChange} label={props.title} settings={props.settings} /> : null}
          {props.hideBreadcrumb && !props.actions ? null : (
          <div className={styles.head}>
            {canGoBack ? (
              <button
                type="button"
                className={styles.backButton}
                aria-label="Quay lại trang trước"
                title="Quay lại trang trước (Alt + ←)"
                onClick={() => goBack(dashboardHref)}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M19 12H5" />
                  <path d="m12 19-7-7 7-7" />
                </svg>
                <span>Quay lại</span>
              </button>
            ) : null}
            {props.hideBreadcrumb ? null : (
            <nav className={styles.breadcrumb} aria-label="Đường dẫn" data-ep-role="breadcrumb">
              {!props.hideHomeButton && !desktop ? (
                <>
                  {/* "Trang chủ" (Bảng điều khiển) luôn là bậc đầu, có cả chữ để người dùng biết quay về đâu. */}
                  <a className={styles.crumbHome} href={dashboardHref}>
                    <AppIcon slot="shell.home" fallback={HomeFallback} className={styles.icon} />
                    <span>Trang chủ</span>
                  </a>
                  <span className={styles.crumbSep} aria-hidden>
                    ›
                  </span>
                </>
              ) : null}
              {crumbs.length > 0 && firstItem ? (
                <button
                  type="button"
                  className={styles.crumbLink}
                  onClick={() => props.onViewChange(firstItem.id)}
                >
                  {props.title}
                </button>
              ) : (
                <span className={styles.crumbCurrent} aria-current="page">
                  {props.title}
                </span>
              )}
              {crumbs.map((crumb, index) => (
                <span key={`${index}-${crumb.label}`} className={styles.crumbItem}>
                  <span className={styles.crumbSep} aria-hidden>
                    ›
                  </span>
                  {index === crumbs.length - 1 ? (
                    <span className={styles.crumbCurrent} aria-current="page">
                      {crumb.label}
                    </span>
                  ) : crumb.onClick ? (
                    <button type="button" className={styles.crumbLink} onClick={crumb.onClick}>
                      {crumb.label}
                    </button>
                  ) : (
                    <span className={styles.crumbParent}>{crumb.label}</span>
                  )}
                </span>
              ))}
            </nav>
            )}
            {props.actions ? <div className={styles.actions} data-ctx-page-actions="">{props.actions}</div> : null}
          </div>
          )}

          {props.banner ? <div className={styles.banner}>{props.banner}</div> : null}
          <div className={styles.body}>{props.children}</div>
        </main>
      </div>
      {desktop ? null : (
        <>
          {/* Chat nội bộ của core: nút ở góc phải dưới, có ở mọi trang, không phụ thuộc phân hệ nào được bật. */}
          {/* Ngăn Trợ lý nằm trong thanh bên: thanh bên thu gọn hay ẩn thì không có chỗ mở. */}
          <LazyChatLauncher onCreateTask={collapsed || hideNavigation ? undefined : createTask} renderUnread={renderUnread} />
          <AssistantReport userId={principal?.kind === 'tenant-user' ? principal.userId : undefined}>
            {/* Lời mời cài trợ lý thông báo cho Windows (thẻ nổi, chỉ hiện khi chưa liên kết máy nào). */}
            <DesktopAssistantInvite userId={principal?.kind === 'tenant-user' ? principal.userId : undefined} />
          </AssistantReport>
          {/* Điện thoại: hỏi mở bằng ứng dụng Savina (trình duyệt trong Zalo… chặn link mở app). Không hỏi ở trang quản trị nền tảng. */}
          <OpenInAppPrompt enabled={principal?.kind !== 'platform-admin'} />
        </>
      )}
    </NotificationProvider>
  );
}

/** Mục riêng của module trên thanh bên (xem `ModuleSidebarSection`). */
/** Tên dòng ở mục riêng của thanh bên: chỉ khi bị cắt bằng dấu "…" mới có chú thích đủ tên khi rê chuột. */
function SidebarItemLabel({ label }: { label: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const measure = () => setTruncated(element.scrollWidth > element.clientWidth + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [label]);
  return (
    <span ref={ref} className={styles.navLabel} title={truncated ? label : undefined}>
      {label}
    </span>
  );
}

function SidebarSection(props: { section: ModuleSidebarSection; collapsed: boolean }) {
  const { section, collapsed } = props;
  return (
    <div className={styles.section}>
      {collapsed ? null : (
        <div className={styles.sectionHead}>
          {section.onTitleClick ? (
            <button
              type="button"
              className={
                section.titleActive
                  ? `${styles.sectionTitle} ${styles.sectionTitleButton} ${styles.sectionTitleActive}`
                  : `${styles.sectionTitle} ${styles.sectionTitleButton}`
              }
              aria-current={section.titleActive ? 'page' : undefined}
              data-ep-role="nav-group"
              onClick={section.onTitleClick}
            >
              {section.title}
              {section.count !== undefined ? (
                <span className={styles.sectionCount} data-ep-role="nav-count">{section.count}</span>
              ) : null}
            </button>
          ) : (
            <span className={styles.sectionTitle} data-ep-role="nav-group">
              {section.title}
              {section.count !== undefined ? (
                <span className={styles.sectionCount} data-ep-role="nav-count">{section.count}</span>
              ) : null}
            </span>
          )}
          {section.action ? (
            <button
              type="button"
              className={styles.sectionAction}
              aria-label={section.action.label}
              title={section.action.label}
              onClick={section.action.onClick}
            >
              {section.action.icon ?? (
                <svg viewBox="0 0 24 24" className={styles.icon} aria-hidden>
                  <path d="M12 5v14" />
                  <path d="M5 12h14" />
                </svg>
              )}
            </button>
          ) : null}
        </div>
      )}
      {!collapsed && section.filter ? (
        // Combobox gõ-để-lọc theo quy chuẩn chung (không dùng `<select>` tĩnh);
        // ô to hơn, tìm nhanh theo tên loại.
        <div
          className={styles.sectionFilter}
          role="group"
          aria-label={section.filter.label}
          title={section.filter.label}
        >
          <SearchableSelect
            options={section.filter.options}
            value={section.filter.value}
            placeholder={section.filter.label}
            clearable
            onChange={(value) => section.filter?.onChange(value)}
          />
        </div>
      ) : null}
      {section.items.map((item, index) => (
        <Fragment key={item.id}>
          {!collapsed && item.group && item.group !== section.items[index - 1]?.group ? (
            <span className={styles.sectionGroup} data-ep-role="nav-group">{item.group}</span>
          ) : null}
        <button
          type="button"
          className={item.active ? `${styles.navItem} ${styles.navItemActive}` : styles.navItem}
          data-ep-role="nav-item"
          aria-current={item.active ? 'page' : undefined}
          title={item.title ?? (collapsed ? item.label : undefined)}
          aria-label={collapsed ? item.label : undefined}
          onClick={item.onSelect}
        >
          {item.leading ? <span className={styles.navIcon}>{item.leading}</span> : null}
          {collapsed ? null : <SidebarItemLabel label={item.label} />}
          {!collapsed && item.trailing !== undefined ? (
            <span className={styles.sectionTrailing}>{item.trailing}</span>
          ) : null}
        </button>
        </Fragment>
      ))}
      {!collapsed && section.items.length === 0 && section.emptyText ? (
        <span className={styles.sectionEmpty}>{section.emptyText}</span>
      ) : null}
      {!collapsed && section.footer ? (
        <button type="button" className={styles.sectionFooter} onClick={section.footer.onClick}>
          {section.footer.label}
        </button>
      ) : null}
    </div>
  );
}

function NavParent(props: { label: string; icon?: ReactNode; active: boolean; open: boolean; onToggle: () => void }) {
  return (
    <button
      aria-expanded={props.open}
      data-ep-role="nav-item"
      className={props.active ? `${styles.navItem} ${styles.navParent} ${styles.navParentActive}` : `${styles.navItem} ${styles.navParent}`}
      onClick={props.onToggle}
      type="button"
    >
      {props.icon ? <span className={styles.navIcon}>{props.icon}</span> : null}
      <span className={styles.navLabel}>{props.label}</span>
      <svg
        aria-hidden="true"
        className={props.open ? `${styles.navChevron} ${styles.navChevronOpen}` : styles.navChevron}
        fill="none"
        height="14"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        viewBox="0 0 24 24"
        width="14"
      >
        <path d="m9 18 6-6-6-6" />
      </svg>
    </button>
  );
}

function NavEntry<TViewId extends string>(props: {
  item: ModuleNavItem<TViewId>;
  active: boolean;
  child?: boolean;
  groupHeading: boolean;
  collapsed: boolean;
  onSelect: () => void;
}) {
  const { item } = props;
  return (
    <>
      {props.groupHeading ? <span className={styles.groupHeading} data-ep-role="nav-group">{item.group}</span> : null}
      <button
        type="button"
        className={[styles.navItem, props.active ? styles.navItemActive : '', props.child ? styles.navChild : '']
          .filter(Boolean)
          .join(' ')}
        aria-current={props.active ? 'page' : undefined}
        data-ep-role="nav-item"
        title={props.collapsed ? item.label : undefined}
        aria-label={props.collapsed ? item.label : undefined}
        onClick={props.onSelect}
      >
        {item.icon ? <span className={styles.navIcon}>{item.icon}</span> : null}
        {props.collapsed ? null : <span className={styles.navLabel}>{item.label}</span>}
        {item.badge !== undefined && !props.collapsed ? (
          <span className={styles.navBadge}>{item.badge}</span>
        ) : null}
      </button>
    </>
  );
}
