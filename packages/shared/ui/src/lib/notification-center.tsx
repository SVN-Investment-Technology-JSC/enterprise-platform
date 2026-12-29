'use client';
import { matchesSearch, notificationDeepLink } from '@enterprise-platform/contracts-realtime';

import {
  Bell,
  BellOff,
  Briefcase,
  CheckCheck,
  ChevronRight,
  Handshake,
  Stamp,
  Landmark,
  LoaderCircle,
  Package,
  Search,
  SearchX,
  Settings2,
  ShieldCheck,
  Users,
  Wifi,
  WifiOff,
  Workflow,
  Newspaper,
  CalendarDays,
  Mail,
  Megaphone,
  MessagesSquare,
  Smartphone,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import { AppIcon, useBrandSlot, type AppIconProps } from './brand-slots';
import {
  BrowserNotificationClient,
  type RealtimeClientKind,
  NOTIFICATION_MODULE_PREFERENCE_CATEGORY,
  findNotificationPreference,
  normalizeNotificationPreference,
  type NotificationPreferenceCatalogItem,
  type NotificationClient,
  type NotificationGroup,
  type NotificationListOptions,
  type NotificationPreference,
  type NotificationRecord,
  type NotificationSummary,
  type RealtimeEventEnvelope,
} from './notification-client';
import {
  publishRealtimeEvent,
  publishRealtimeStatus,
  registerRealtimeRequester,
  registerRealtimeSender,
} from './realtime-bus';
import { SearchableSelect, type SearchableSelectOption } from './searchable-select';
import { formatDate, formatDateTime, formatTime } from './date-format';
import { toast } from './sonner';
import styles from './notification-center.module.css';

type NotificationFilter = 'all' | 'unread';

/** '' = mọi nhóm, 'hrm' = cả module, 'hrm:approval' = một loại trong module. */
type NotificationGroupKey = string;

interface NotificationState {
  readonly notifications: readonly NotificationRecord[];
  readonly unreadCount: number;
  readonly lastSequence: number;
  readonly preferences: readonly NotificationPreference[];
  /** Mọi loại thông báo hệ thống phát (từ backend); rỗng khi chưa tải được: màn tuỳ chọn chỉ hiện các loại đã nhận. */
  readonly preferenceCatalog: readonly NotificationPreferenceCatalogItem[];
  readonly nextCursor?: string;
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly connected: boolean;
  readonly filter: NotificationFilter;
  readonly query: string;
  readonly group: NotificationGroupKey;
  readonly groups: readonly NotificationGroup[];
  readonly error?: string;
}

export interface RealtimeNotificationsValue extends NotificationState {
  readonly drawerOpen: boolean;
  setDrawerOpen(open: boolean): void;
  setFilter(filter: NotificationFilter): Promise<void>;
  setSearch(query: string): Promise<void>;
  setGroup(group: NotificationGroupKey): Promise<void>;
  refreshGroups(): Promise<void>;
  loadMore(): Promise<void>;
  markRead(notificationId: string, read: boolean): Promise<void>;
  markAllRead(): Promise<void>;
  updatePreference(preference: NotificationPreference): Promise<void>;
  openNotification(notification: NotificationRecord): Promise<void>;
}

type NotificationFilters = Pick<NotificationState, 'filter' | 'query' | 'group'>;

const initialState: NotificationState = {
  notifications: [],
  unreadCount: 0,
  lastSequence: 0,
  preferences: [],
  preferenceCatalog: [],
  loading: true,
  loadingMore: false,
  connected: false,
  filter: 'all',
  query: '',
  group: '',
  groups: [],
};

const NotificationContext = createContext<RealtimeNotificationsValue | null>(null);

export interface NotificationProviderProps {
  readonly children: ReactNode;
  readonly client?: NotificationClient;
  /** Bật toast cho thông báo mới (mặc định có). Cửa sổ chat của trợ lý máy tính tắt: app tự báo bằng thông báo Windows. */
  readonly toasts?: boolean;
  /** Nhãn loại máy khách gửi trong handshake realtime (xem `RealtimeClientKind`); vắng thì như web thường. */
  readonly realtimeClient?: RealtimeClientKind;
  /** Gọi khi máy chủ thu hồi phiên qua socket (ngoài việc người dùng tự đăng xuất). */
  readonly onSessionRevoked?: (reason?: string) => void;
}

export function NotificationProvider({ children, client: suppliedClient, toasts = true, onSessionRevoked, realtimeClient }: NotificationProviderProps) {
  const options = useRef({ toasts, onSessionRevoked });
  options.current = { toasts, onSessionRevoked };
  const client = useMemo(
    () => suppliedClient ?? new BrowserNotificationClient(undefined, realtimeClient),
    [realtimeClient, suppliedClient],
  );
  const [state, setReactState] = useState<NotificationState>(initialState);
  const stateRef = useRef<NotificationState>(initialState);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const commit = useCallback((update: (current: NotificationState) => NotificationState) => {
    const next = update(stateRef.current);
    stateRef.current = next;
    setReactState(next);
  }, []);

  // Mỗi lần đổi bộ lọc tăng số thứ tự; kết quả của yêu cầu cũ (đến muộn hơn yêu cầu mới) bị bỏ.
  const requestSeq = useRef(0);

  const loadPage = useCallback(
    async (filters: NotificationFilters, cursor?: string) => {
      const options: NotificationListOptions = {
        limit: 30,
        ...(filters.filter === 'unread' ? { unread: true } : {}),
        ...listGroupOptions(filters.group),
        ...(filters.query ? { query: filters.query } : {}),
        ...(cursor ? { cursor } : {}),
      };
      return client.list(options);
    },
    [client],
  );

  const hardReload = useCallback(async () => {
    const [page, summary] = await Promise.all([loadPage(stateRef.current), client.summary()]);
    commit((current) => ({
      ...current,
      notifications: page.items,
      nextCursor: page.nextCursor,
      unreadCount: summary.unreadCount,
      lastSequence: summary.lastSequence,
      loading: false,
      error: undefined,
    }));
  }, [client, commit, loadPage]);

  const reconcile = useCallback(async () => {
    const afterSequence = stateRef.current.lastSequence;
    const result = await client.sync(afterSequence);
    if (result.resetRequired) {
      await hardReload();
      return;
    }
    commit((current) => {
      let next = current;
      for (const event of [...result.events].sort((a, b) => a.sequence - b.sequence)) {
        if (event.sequence <= next.lastSequence) continue;
        next = applyRealtimeEvent(next, event);
      }
      return {
        ...next,
        unreadCount: result.summary.unreadCount,
        lastSequence: Math.max(next.lastSequence, result.summary.lastSequence),
        error: undefined,
      };
    });
    // Sự kiện tổng hợp đi kèm việc xoá thông báo (tin nguồn bị xoá/thu hồi): danh sách đang hiện có thể còn thông báo đã biến mất ở
    // máy chủ, nên tải lại trang đầu (đường realtime cũng làm vậy khi nhận `notification.summary-updated`).
    if (result.events.some((event) => event.event === 'notification.summary-updated')) {
      const seq = requestSeq.current;
      try {
        const page = await loadPage(stateRef.current);
        if (seq !== requestSeq.current) return;
        commit((stateNow) => ({ ...stateNow, notifications: page.items, nextCursor: page.nextCursor, error: undefined }));
      } catch (error) {
        commit((stateNow) => ({ ...stateNow, error: messageOf(error) }));
      }
    }
  }, [client, commit, hardReload, loadPage]);

  const handleRealtimeEvent = useCallback(
    async (event: RealtimeEventEnvelope) => {
      const current = stateRef.current;
      if (event.sequence <= current.lastSequence) return;
      if (event.sequence > current.lastSequence + 1) {
        await reconcile();
        return;
      }
      const notification = notificationFromEvent(event);
      commit((stateNow) => applyRealtimeEvent(stateNow, event));
      if (event.event === 'notification.summary-updated') {
        const seq = requestSeq.current;
        try {
          const page = await loadPage(stateRef.current);
          if (seq !== requestSeq.current) return;
          commit((stateNow) => ({
            ...stateNow,
            notifications: page.items,
            nextCursor: page.nextCursor,
            error: undefined,
          }));
        } catch (error) {
          commit((stateNow) => ({ ...stateNow, error: messageOf(error) }));
        }
        return;
      }
      // Thông báo đã đọc sẵn (vd. thông báo nhắc tên bị gỡ vì tin đã thu hồi) chỉ cập nhật danh sách, không bật toast.
      // Máy chủ đánh dấu `toastEnabled: false` cho các cập nhật chỉ đổi chữ (xoá/thu hồi tin): không bao giờ bật toast
      // cho chúng, kể cả khi thông báo đang chưa đọc (đó không phải thông báo mới).
      if (
        notification &&
        options.current.toasts &&
        eventData(event).toastEnabled !== false &&
        !notification.readAt &&
        shouldToast(notification, stateRef.current.preferences)
      ) {
        toast.info(notification.title, { description: notification.body });
      }
    },
    [commit, loadPage, reconcile],
  );

  useEffect(() => {
    let active = true;
    let connection: ReturnType<NotificationClient['connect']> | undefined;
    let queue = Promise.resolve();
    const enqueue = (job: () => Promise<void>) => {
      queue = queue.then(job, job).catch(() => undefined);
    };

    async function initialize() {
      try {
        const [page, summary, preferences, preferenceCatalog] = await Promise.all([
          loadPage(initialState),
          client.summary(),
          client.preferences(),
          (client.preferenceCatalog?.() ?? Promise.resolve([])).catch(() => []),
        ]);
        if (!active) return;
        commit((current) => ({
          ...current,
          notifications: page.items,
          nextCursor: page.nextCursor,
          unreadCount: summary.unreadCount,
          lastSequence: summary.lastSequence,
          preferences,
          preferenceCatalog,
          loading: false,
          error: undefined,
        }));
        connection = client.connect({
          onConnected: () => {
            if (!active) return;
            commit((current) => ({ ...current, connected: true }));
            enqueue(reconcile);
            publishRealtimeStatus(true);
          },
          onDisconnected: () => {
            if (!active) return;
            commit((current) => ({ ...current, connected: false }));
            publishRealtimeStatus(false);
          },
          onEvent: (event) => {
            if (!active) return;
            // Sự kiện không thuộc chuỗi thông báo (sequence riêng) phải đi đường
            // khác, nếu không sẽ làm lệch `lastSequence` và gây đồng bộ lại vô ích.
            if (
              event.event === 'workspace.chat.changed' ||
              event.event === 'workspace.chat.typing' ||
              event.event === 'procedure.comment.changed' ||
              event.event === 'procedure.comment.typing' ||
              event.event === 'procedure.instance.changed' ||
              event.event === 'authorization.changed' ||
              event.event === 'core.chat.changed' ||
              event.event === 'core.chat.typing' ||
              event.event === 'core.presence.changed' ||
              event.event === 'call.incoming' ||
              event.event === 'call.state' ||
              // ERP Connect: "hội thoại khách có thay đổi" (chỉ để tải lại danh sách chat có khách, không thuộc chuỗi thông báo).
              event.event === 'connect.staff.changed' ||
              // ERP Connect: "đang nhập" của khách/đồng nghiệp (tín hiệu tạm, `sequence` luôn 1: không được vào chuỗi thông báo).
              event.event === 'connect.typing' ||
              // ERP Connect: hội thoại mình là khách ở doanh nghiệp khác có thay đổi (tài khoản ERP làm khách).
              event.event === 'connect.customer.changed' ||
              // Cầu nối tài khoản ERP: cuộc gọi phía khách của mình ở doanh nghiệp khác (khung phía khách trong ERP nghe, không đổ chuông nội bộ).
              event.event === 'connect.partner.call' ||
              // ERP Connect: khách vào/rời mạng (tín hiệu tạm, không thuộc chuỗi thông báo).
              event.event === 'connect.presence.changed'
            ) {
              publishRealtimeEvent(event);
              return;
            }
            enqueue(() => handleRealtimeEvent(event));
          },
          onSessionRevoked: (reason) => {
            if (!active) return;
            registerRealtimeSender(undefined);
            registerRealtimeRequester(undefined);
            commit((current) => ({ ...current, connected: false }));
            // Người dùng tự đăng xuất thì không cần giải thích; chỉ báo khi phiên bị thu hồi từ phía quản trị.
            if (reason !== 'logout') {
              if (options.current.onSessionRevoked) options.current.onSessionRevoked(reason);
              else toast.error('Phiên đăng nhập đã kết thúc. Vui lòng đăng nhập lại.');
            }
          },
        });
        // Cho các màn hình khác gửi tín hiệu tạm (ví dụ "đang nhập") qua socket này.
        registerRealtimeSender(connection.emit?.bind(connection));
        registerRealtimeRequester(connection.request?.bind(connection));
      } catch (error) {
        if (!active) return;
        commit((current) => ({
          ...current,
          loading: false,
          error: messageOf(error),
        }));
      }
    }

    void initialize();
    return () => {
      active = false;
      connection?.disconnect();
      // Đóng kết nối chủ động không bắn `onDisconnected` (đã `active = false`):
      // báo ở đây để chỉ báo trạng thái không kẹt ở "đang nối".
      if (connection) {
        registerRealtimeSender(undefined);
        registerRealtimeRequester(undefined);
        publishRealtimeStatus(false);
      }
    };
  }, [client, commit, handleRealtimeEvent, loadPage, reconcile]);

  const applyFilters = useCallback(
    async (patch: Partial<Pick<NotificationState, 'filter' | 'query' | 'group'>>) => {
      const current = stateRef.current;
      const next = { filter: current.filter, query: current.query, group: current.group, ...patch };
      if (next.filter === current.filter && next.query === current.query && next.group === current.group) return;
      const seq = ++requestSeq.current;
      commit((value) => ({ ...value, ...next, loading: true, loadingMore: false, error: undefined }));
      try {
        const page = await loadPage(next);
        if (seq !== requestSeq.current) return;
        commit((value) => ({
          ...value,
          notifications: page.items,
          nextCursor: page.nextCursor,
          loading: false,
        }));
      } catch (error) {
        if (seq !== requestSeq.current) return;
        commit((value) => ({ ...value, loading: false, error: messageOf(error) }));
      }
    },
    [commit, loadPage],
  );

  const setFilter = useCallback((filter: NotificationFilter) => applyFilters({ filter }), [applyFilters]);
  const setSearch = useCallback((query: string) => applyFilters({ query: query.trim() }), [applyFilters]);
  const setGroup = useCallback((group: NotificationGroupKey) => applyFilters({ group }), [applyFilters]);

  const refreshGroups = useCallback(async () => {
    try {
      const groups = await client.groups();
      commit((value) => ({ ...value, groups }));
    } catch {
      // Bộ lọc nhóm là tiện ích phụ; lỗi tải không được làm hỏng danh sách thông báo.
    }
  }, [client, commit]);

  const loadMore = useCallback(async () => {
    const current = stateRef.current;
    if (!current.nextCursor || current.loadingMore) return;
    const seq = requestSeq.current;
    commit((value) => ({ ...value, loadingMore: true }));
    try {
      const page = await loadPage(current, current.nextCursor);
      if (seq !== requestSeq.current) return;
      commit((value) => ({
        ...value,
        notifications: mergeNotifications(value.notifications, page.items),
        nextCursor: page.nextCursor,
        loadingMore: false,
      }));
    } catch (error) {
      if (seq !== requestSeq.current) return;
      commit((value) => ({ ...value, loadingMore: false, error: messageOf(error) }));
    }
  }, [commit, loadPage]);

  const markRead = useCallback(
    async (notificationId: string, read: boolean) => {
      const before = stateRef.current;
      const existing = before.notifications.find((item) => item.id === notificationId);
      if (existing) {
        commit((current) => optimisticRead(current, notificationId, read));
      }
      try {
        const saved = await client.setRead(notificationId, read);
        commit((current) => ({
          ...current,
          notifications: current.notifications.map((item) =>
            item.id === saved.id ? saved : item,
          ),
          lastSequence: Math.max(current.lastSequence, saved.sequence),
        }));
      } catch (error) {
        stateRef.current = before;
        setReactState(before);
        toast.error('Không thể cập nhật trạng thái thông báo.', { description: messageOf(error) });
      }
    },
    [client, commit],
  );

  const markAllRead = useCallback(async () => {
    const before = stateRef.current;
    commit((current) => ({
      ...current,
      unreadCount: 0,
      notifications: current.filter === 'unread'
        ? []
        : current.notifications.map((item) =>
          item.readAt ? item : { ...item, readAt: new Date().toISOString() },
        ),
    }));
    try {
      const summary = await client.readAll();
      commit((current) => ({
        ...current,
        unreadCount: summary.unreadCount,
        lastSequence: Math.max(current.lastSequence, summary.lastSequence),
      }));
    } catch (error) {
      stateRef.current = before;
      setReactState(before);
      toast.error('Không thể đánh dấu tất cả đã đọc.', { description: messageOf(error) });
    }
  }, [client, commit]);

  const updatePreference = useCallback(
    async (requested: NotificationPreference) => {
      const normalized = normalizeNotificationPreference(requested);
      const before = stateRef.current;
      const nextPreferences = replacePreference(before.preferences, normalized);
      commit((current) => ({ ...current, preferences: nextPreferences }));
      try {
        const saved = await client.setPreferences(nextPreferences);
        commit((current) => ({ ...current, preferences: saved }));
      } catch (error) {
        stateRef.current = before;
        setReactState(before);
        toast.error('Không thể lưu tùy chọn thông báo.', { description: messageOf(error) });
      }
    },
    [client, commit],
  );

  const openNotification = useCallback(
    async (notification: NotificationRecord) => {
      if (!notification.readAt) await markRead(notification.id, true);
      const target = safeDeepLink(notification.deepLink);
      if (target && typeof window !== 'undefined') {
        // Liên kết chỉ đổi phần # của trang đang mở (vd. mở một công văn) không tải lại trang:
        // đóng ngăn thông báo để thấy ngay nội dung vừa mở.
        setDrawerOpen(false);
        window.location.assign(target);
      }
    },
    [markRead],
  );

  const value = useMemo<RealtimeNotificationsValue>(
    () => ({
      ...state,
      drawerOpen,
      setDrawerOpen,
      setFilter,
      setSearch,
      setGroup,
      refreshGroups,
      loadMore,
      markRead,
      markAllRead,
      updatePreference,
      openNotification,
    }),
    [
      state,
      drawerOpen,
      setFilter,
      setSearch,
      setGroup,
      refreshGroups,
      loadMore,
      markRead,
      markAllRead,
      updatePreference,
      openNotification,
    ],
  );

  return (
    <NotificationContext.Provider value={value}>
      {children}
      <NotificationDrawer />
    </NotificationContext.Provider>
  );
}

export function useRealtimeNotifications(): RealtimeNotificationsValue {
  const context = useContext(NotificationContext);
  if (!context) throw new Error('useRealtimeNotifications must be used inside NotificationProvider.');
  return context;
}

export function useRealtimeNotificationsOptional(): RealtimeNotificationsValue | null {
  return useContext(NotificationContext);
}

export function NotificationBell({ className = '' }: { readonly className?: string }) {
  const realtime = useRealtimeNotificationsOptional();
  if (!realtime) return null;
  const label = realtime.unreadCount
    ? `Thông báo, ${realtime.unreadCount} chưa đọc`
    : 'Thông báo';
  return (
    <button
      type="button"
      className={`${styles.bell} ${className}`.trim()}
      aria-label={label}
      aria-expanded={realtime.drawerOpen}
      title="Thông báo"
      onClick={() => realtime.setDrawerOpen(true)}
    >
      <AppIcon slot="header.notifications" fallback={Bell} size={17} />
      {realtime.unreadCount > 0 ? (
        <span className={styles.badge} data-ep-role="badge">{realtime.unreadCount > 99 ? '99+' : realtime.unreadCount}</span>
      ) : null}
    </button>
  );
}

function NotificationDrawer() {
  const realtime = useRealtimeNotifications();
  const { drawerOpen, setDrawerOpen, refreshGroups } = realtime;
  const [showPreferences, setShowPreferences] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (drawerOpen) void refreshGroups();
  }, [drawerOpen, refreshGroups]);

  useEffect(() => {
    if (!drawerOpen) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : undefined;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // Ô tìm kiếm và ô chọn nhóm dùng Escape để xoá/đóng chính chúng trước.
        if (event.defaultPrevented) return;
        setDrawerOpen(false);
        return;
      }
      if (event.key !== 'Tab' || !drawerRef.current) return;
      const focusable = drawerRef.current.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previouslyFocused?.focus();
    };
  }, [drawerOpen, setDrawerOpen]);

  if (!drawerOpen) return null;
  return (
    <div className={styles.overlay} onMouseDown={() => setDrawerOpen(false)}>
      <aside
        ref={drawerRef}
        className={styles.drawer}
        role="dialog"
        aria-modal="true"
        aria-labelledby="notification-drawer-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className={styles.drawerHeader}>
          <div className={styles.headerText}>
            <div className={styles.titleRow}>
              <h2 id="notification-drawer-title">Thông báo</h2>
              <span className={realtime.connected ? styles.connected : styles.disconnected}>
                {realtime.connected ? <Wifi size={12} /> : <WifiOff size={12} />}
                {realtime.connected ? 'Trực tuyến' : 'Đang kết nối lại'}
              </span>
            </div>
            <p>{realtime.unreadCount} thông báo chưa đọc</p>
          </div>
          <div className={styles.headerActions}>
            {showPreferences ? null : (
              <button
                type="button"
                className={styles.iconButton}
                aria-label="Đánh dấu tất cả đã đọc"
                title="Đánh dấu tất cả đã đọc"
                disabled={realtime.unreadCount === 0}
                onClick={() => void realtime.markAllRead()}
              >
                <CheckCheck size={17} />
              </button>
            )}
            <button
              type="button"
              className={`${styles.iconButton} ${showPreferences ? styles.iconButtonActive : ''}`.trim()}
              aria-label="Tùy chọn thông báo"
              title="Tùy chọn thông báo"
              aria-pressed={showPreferences}
              onClick={() => setShowPreferences((value) => !value)}
            >
              <Settings2 size={17} />
            </button>
            <button
              ref={closeRef}
              type="button"
              className={styles.iconButton}
              aria-label="Đóng thông báo"
              title="Đóng"
              onClick={() => setDrawerOpen(false)}
            >
              <X size={18} />
            </button>
          </div>
        </header>

        {showPreferences ? (
          <NotificationPreferences />
        ) : (
          <>
            <NotificationFilters />
            <NotificationList />
          </>
        )}
      </aside>
    </div>
  );
}

function NotificationFilters() {
  const realtime = useRealtimeNotifications();
  const { setSearch, setGroup } = realtime;
  const [text, setText] = useState(realtime.query);
  const options = useMemo(
    () => groupSelectOptions(realtime.groups, realtime.notifications),
    [realtime.groups, realtime.notifications],
  );

  // Đợi người dùng ngừng gõ rồi mới hỏi máy chủ, để không gửi một yêu cầu cho mỗi phím.
  useEffect(() => {
    const timer = setTimeout(() => void setSearch(text), 300);
    return () => clearTimeout(timer);
  }, [text, setSearch]);

  return (
    <div className={styles.filters}>
      <label className={styles.searchBox}>
        <Search size={16} aria-hidden="true" />
        <input
          type="search"
          value={text}
          placeholder="Tìm trong thông báo…"
          aria-label="Tìm trong thông báo"
          maxLength={100}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && text) {
              event.preventDefault();
              setText('');
            }
          }}
        />
        {text ? (
          <button type="button" className={styles.clearSearch} aria-label="Xóa nội dung tìm kiếm" onClick={() => setText('')}>
            <X size={13} aria-hidden="true" />
          </button>
        ) : null}
      </label>
      <div className={styles.filterRow}>
        <div className={styles.tabs} role="tablist" aria-label="Bộ lọc thông báo">
          <button
            type="button"
            role="tab"
            aria-selected={realtime.filter === 'all'}
            className={realtime.filter === 'all' ? styles.tabActive : styles.tab}
            onClick={() => void realtime.setFilter('all')}
          >
            Tất cả
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={realtime.filter === 'unread'}
            className={realtime.filter === 'unread' ? styles.tabActive : styles.tab}
            onClick={() => void realtime.setFilter('unread')}
          >
            Chưa đọc
          </button>
        </div>
        <div className={styles.groupFilter} aria-label="Lọc theo nhóm thông báo">
          <SearchableSelect
            options={options}
            value={realtime.group}
            placeholder="Tất cả nhóm"
            searchPlaceholder="Tìm nhóm…"
            emptyText="Không có nhóm phù hợp"
            onChange={(value) => void setGroup(value)}
          />
        </div>
      </div>
    </div>
  );
}

function NotificationList() {
  const realtime = useRealtimeNotifications();
  const { loadMore, nextCursor } = realtime;
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!nextCursor || typeof IntersectionObserver === 'undefined') return;
    const element = sentinelRef.current;
    if (!element) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMore();
    }, { rootMargin: '160px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [loadMore, nextCursor]);

  if (realtime.loading) {
    return <div className={styles.state}><LoaderCircle className={styles.spin} size={18} />Đang tải thông báo…</div>;
  }
  if (realtime.error && realtime.notifications.length === 0) {
    return <div className={styles.state} role="alert">{realtime.error}</div>;
  }
  if (realtime.notifications.length === 0) {
    const filtering = Boolean(realtime.query || realtime.group);
    return (
      <div className={styles.state}>
        <span className={styles.stateIcon} aria-hidden="true">
          {filtering ? <SearchX size={22} /> : <BellOff size={22} />}
        </span>
        {filtering ? 'Không tìm thấy thông báo phù hợp với bộ lọc hiện tại.' : 'Không có thông báo phù hợp.'}
      </div>
    );
  }
  return (
    <div className={styles.list}>
      {realtime.notifications.map((notification) => {
        const system = isSystemAnnouncement(notification);
        const ModuleIcon = system ? Megaphone : (MODULE_ICONS[notification.module] ?? Bell);
        return (
          <button
            type="button"
            key={notification.id}
            className={`${styles.item} ${notification.readAt ? '' : styles.unreadItem}`.trim()}
            onClick={() => void realtime.openNotification(notification)}
          >
            <NotificationAvatar module={notification.module} system={system} fallback={ModuleIcon} />
            <span className={styles.itemContent}>
              <span className={styles.itemTop}>
                <strong title={notification.title}>{notification.title}</strong>
                <span className={styles.itemTime}>
                  {notification.readAt ? null : <span className={styles.unreadDot} title="Chưa đọc" />}
                  <time dateTime={notification.createdAt} title={formatDateTime(notification.createdAt)}>
                    {formatNotificationTime(notification.createdAt)}
                  </time>
                </span>
              </span>
              <span className={styles.body} title={notification.body}>{notification.body}</span>
              <span className={styles.itemTags}>
                <span className={`${styles.tag} ${styles.moduleTag}`}>{system ? 'Hệ thống' : moduleLabel(notification.module)}</span>
                {notification.priority === 'required' ? (
                  <span className={`${styles.tag} ${styles.priorityRequired}`}>{priorityLabel(notification.priority)}</span>
                ) : notification.priority === 'actionable' ? (
                  <span className={`${styles.tag} ${styles.priorityActionable}`}>{priorityLabel(notification.priority)}</span>
                ) : null}
                {notification.aggregateCount > 1 ? (
                  <span className={styles.aggregate}>×{notification.aggregateCount}</span>
                ) : notification.deepLink ? (
                  <ChevronRight className={styles.chevron} size={15} />
                ) : null}
              </span>
            </span>
          </button>
        );
      })}
      <div ref={sentinelRef} className={styles.sentinel} aria-hidden="true" />
      {realtime.loadingMore ? (
        <div className={styles.loadingMore}><LoaderCircle className={styles.spin} size={15} />Đang tải thêm…</div>
      ) : null}
      {realtime.nextCursor && typeof IntersectionObserver === 'undefined' ? (
        <button type="button" className={styles.loadMore} onClick={() => void realtime.loadMore()}>
          Tải thêm
        </button>
      ) : null}
    </div>
  );
}

/**
 * Bảng "Tùy chọn nhận thông báo" đứng riêng (không cần mở ngăn thông báo): dùng cho trang của trợ lý máy tính. Phải nằm trong
 * `NotificationProvider`.
 */
export function NotificationPreferencesPanel() {
  return <NotificationPreferences />;
}

function NotificationPreferences() {
  const realtime = useRealtimeNotifications();
  const sections = useMemo(
    () => buildPreferenceSections(realtime.preferences, realtime.preferenceCatalog, realtime.notifications),
    [realtime.preferences, realtime.preferenceCatalog, realtime.notifications],
  );
  return (
    <div className={styles.preferences}>
      <div className={styles.preferencesIntro}>
        <h3>Tùy chọn nhận thông báo</h3>
        <p>
          <strong>Lưu trong danh sách</strong>: xem lại ở chuông thông báo. <strong>Hiện popup</strong>: cửa sổ nhỏ báo ở góc màn hình.
          Loại bắt buộc không tắt được; loại cần xử lý chỉ tắt được popup.
        </p>
      </div>
      {sections.length === 0 ? (
        <div className={styles.state}>Chưa có nhóm thông báo để cấu hình.</div>
      ) : (
        sections.map((section) => (
          <div className={styles.preferenceModule} key={section.module} data-module={section.module}>
            <div className={styles.preferenceModuleHead}>
              <strong>{moduleLabel(section.module)}</strong>
              <label>
                <input
                  type="checkbox"
                  aria-label={`Nhận thông báo của ${moduleLabel(section.module)}`}
                  checked={!section.muted}
                  onChange={(event) =>
                    void realtime.updatePreference({
                      module: section.module,
                      category: NOTIFICATION_MODULE_PREFERENCE_CATEGORY,
                      priority: 'informational',
                      feedEnabled: event.target.checked,
                      toastEnabled: event.target.checked,
                    })
                  }
                />
                Nhận thông báo
              </label>
            </div>
            {section.muted ? <p className={styles.preferenceMuted}>Đã tắt: không nhận thông báo thông tin và popup của phân hệ này.</p> : null}
            {section.rows.map((preference) => {
              const required = preference.priority === 'required';
              const feedLocked = required || preference.priority === 'actionable';
              return (
                <section className={styles.preferenceRow} key={`${preference.module}:${preference.category}`}>
                  <div>
                    <strong>{categoryLabel(preference.category)}</strong>
                    <span>{priorityLabel(preference.priority)}</span>
                  </div>
                  <label title={feedLocked ? 'Luôn lưu trong danh sách, không tắt được.' : 'Lưu trong chuông thông báo để đọc lại sau.'}>
                    <input
                      type="checkbox"
                      checked={preference.feedEnabled}
                      disabled={feedLocked}
                      onChange={(event) => void realtime.updatePreference({ ...preference, feedEnabled: event.target.checked })}
                    />
                    Lưu trong danh sách
                  </label>
                  <label title={required ? 'Bắt buộc, không tắt được.' : 'Báo ở góc màn hình khi có thông báo mới.'}>
                    <input
                      type="checkbox"
                      checked={preference.toastEnabled}
                      disabled={required}
                      onChange={(event) => void realtime.updatePreference({ ...preference, toastEnabled: event.target.checked })}
                    />
                    Hiện popup
                  </label>
                </section>
              );
            })}
          </div>
        ))
      )}
    </div>
  );
}

export interface PreferenceSection {
  readonly module: NotificationRecord['module'];
  /** Người dùng đã tắt cả phân hệ (dòng "cả phân hệ" không bật). */
  readonly muted: boolean;
  /** Từng loại với giá trị ĐANG CÓ HIỆU LỰC (dòng riêng nếu có, không thì theo cả phân hệ). */
  readonly rows: readonly NotificationPreference[];
}

/**
 * Gom tuỳ chọn theo phân hệ: loại thông báo lấy từ danh mục backend (đủ mọi loại), cộng loại đã lưu và loại đã nhận; mỗi loại hiện giá trị đang
 * có hiệu lực. Dòng "cả phân hệ" (`category = '*'`) chỉ điều khiển công tắc phân hệ, không hiện thành một loại.
 */
export function buildPreferenceSections(
  saved: readonly NotificationPreference[],
  catalog: readonly NotificationPreferenceCatalogItem[],
  notifications: readonly NotificationRecord[],
): readonly PreferenceSection[] {
  const kinds = new Map<string, { module: NotificationRecord['module']; category: string; priority: NotificationRecord['priority'] }>();
  const add = (module: NotificationRecord['module'], category: string, priority: NotificationRecord['priority']) => {
    if (category === NOTIFICATION_MODULE_PREFERENCE_CATEGORY) return;
    const key = `${module}:${category}`;
    if (!kinds.has(key)) kinds.set(key, { module, category, priority });
  };
  for (const item of catalog) add(item.module, item.category, item.priority);
  for (const item of saved) add(item.module, item.category, item.priority);
  for (const item of notifications) add(item.module, item.category, item.priority);
  const modules = new Set<NotificationRecord['module']>([...kinds.values()].map((kind) => kind.module));
  for (const item of saved) modules.add(item.module);
  return [...modules]
    .sort((a, b) => moduleLabel(a).localeCompare(moduleLabel(b), 'vi'))
    .map((module) => {
      const moduleRow = saved.find((item) => item.module === module && item.category === NOTIFICATION_MODULE_PREFERENCE_CATEGORY);
      const rows = [...kinds.values()]
        .filter((kind) => kind.module === module)
        .sort((a, b) => categoryLabel(a.category).localeCompare(categoryLabel(b.category), 'vi'))
        .map((kind) =>
          // Độ ưu tiên luôn theo loại hiện tại (dòng đã lưu có thể cũ); giá trị bật/tắt theo dòng riêng, không có thì theo cả phân hệ.
          normalizeNotificationPreference({
            ...(findNotificationPreference(saved, module, kind.category) ?? { feedEnabled: true, toastEnabled: true }),
            module,
            category: kind.category,
            priority: kind.priority,
          }),
        );
      return { module, muted: Boolean(moduleRow && !moduleRow.feedEnabled && !moduleRow.toastEnabled), rows };
    });
}

function applyRealtimeEvent(state: NotificationState, event: RealtimeEventEnvelope): NotificationState {
  if (event.sequence <= state.lastSequence) return state;
  const notification = notificationFromEvent(event);
  if (event.event === 'notification.created' || event.event === 'notification.updated') {
    if (!notification) return { ...state, lastSequence: event.sequence };
    const existing = state.notifications.find((item) => item.id === notification.id);
    const unreadDelta = !notification.readAt && (!existing || Boolean(existing.readAt)) ? 1 : 0;
    const readDelta = notification.readAt && existing && !existing.readAt ? -1 : 0;
    // Thông báo không còn khớp bộ lọc đang chọn (đã đọc khi lọc "Chưa đọc", khác nhóm, không chứa từ khoá)
    // thì không được hiện trong danh sách, dù vẫn được tính vào số chưa đọc.
    const notifications = matchesFilters(notification, state)
      ? mergeNotifications([notification], state.notifications)
      : state.notifications.filter((item) => item.id !== notification.id);
    return {
      ...state,
      notifications,
      unreadCount: Math.max(0, state.unreadCount + unreadDelta + readDelta),
      lastSequence: event.sequence,
    };
  }
  if (event.event === 'notification.read') {
    const data = eventData(event);
    const notificationId = typeof data.notificationId === 'string' ? data.notificationId : '';
    const read = data.read === true;
    const item = state.notifications.find((candidate) => candidate.id === notificationId);
    const delta = item && Boolean(item.readAt) !== read ? (read ? -1 : 1) : 0;
    const notifications = state.notifications
      .map((candidate) =>
        candidate.id === notificationId
          ? { ...candidate, readAt: read ? String(data.readAt ?? event.occurredAt) : undefined, sequence: event.sequence }
          : candidate,
      )
      .filter((candidate) => !(state.filter === 'unread' && candidate.readAt));
    return {
      ...state,
      notifications,
      unreadCount: Math.max(0, state.unreadCount + delta),
      lastSequence: event.sequence,
    };
  }
  if (event.event === 'notification.summary-updated') {
    const summary = summaryFromEvent(event);
    // Thông báo bị xoá vì việc đã xong: dòng biến mất ngay, không chờ tải lại trang đầu.
    const removed = new Set(removedIdsFromEvent(event));
    const remaining = removed.size > 0 ? state.notifications.filter((item) => !removed.has(item.id)) : state.notifications;
    return {
      ...state,
      notifications: summary?.unreadCount === 0
        ? remaining.map((item) => item.readAt ? item : { ...item, readAt: event.occurredAt })
        : remaining,
      unreadCount: summary?.unreadCount ?? state.unreadCount,
      lastSequence: event.sequence,
    };
  }
  return { ...state, lastSequence: event.sequence };
}

function matchesFilters(notification: NotificationRecord, filters: NotificationFilters): boolean {
  if (filters.filter === 'unread' && notification.readAt) return false;
  const group = parseGroup(filters.group);
  if (group.module && notification.module !== group.module) return false;
  if (group.category && notification.category !== group.category) return false;
  return matchesSearch(notification, filters.query);
}

function parseGroup(key: NotificationGroupKey): { module?: NotificationRecord['module']; category?: string } {
  if (!key) return {};
  const separator = key.indexOf(':');
  if (separator < 0) return { module: key as NotificationRecord['module'] };
  return {
    module: key.slice(0, separator) as NotificationRecord['module'],
    category: key.slice(separator + 1),
  };
}

function listGroupOptions(key: NotificationGroupKey): Pick<NotificationListOptions, 'module' | 'category'> {
  const group = parseGroup(key);
  return {
    ...(group.module ? { module: group.module } : {}),
    ...(group.category ? { category: group.category } : {}),
  };
}

/**
 * Các lựa chọn của bộ lọc nhóm. Nhóm do máy chủ trả về (đủ, không bị cắt theo trang) cộng thêm
 * nhóm của các thông báo vừa đến qua socket mà máy chủ chưa kịp liệt kê.
 */
function groupSelectOptions(
  groups: readonly NotificationGroup[],
  notifications: readonly NotificationRecord[],
): readonly SearchableSelectOption[] {
  const pairs = new Map<string, NotificationGroup>();
  for (const item of [...groups, ...notifications]) {
    pairs.set(`${item.module}:${item.category}`, { module: item.module, category: item.category });
  }
  const byModule = new Map<NotificationRecord['module'], NotificationGroup[]>();
  for (const pair of pairs.values()) byModule.set(pair.module, [...(byModule.get(pair.module) ?? []), pair]);
  const options: SearchableSelectOption[] = [];
  for (const [module, items] of [...byModule.entries()].sort((a, b) =>
    moduleLabel(a[0]).localeCompare(moduleLabel(b[0]), 'vi'),
  )) {
    // Module chỉ có một loại thì chọn theo loại là đủ; nhiều loại mới cần thêm mục "cả module".
    if (items.length > 1) options.push({ value: module, label: `${moduleLabel(module)} (tất cả)` });
    for (const item of items.sort((a, b) => categoryLabel(a.category).localeCompare(categoryLabel(b.category), 'vi'))) {
      options.push({ value: `${module}:${item.category}`, label: `${moduleLabel(module)} · ${categoryLabel(item.category)}` });
    }
  }
  return options;
}

function optimisticRead(state: NotificationState, id: string, read: boolean): NotificationState {
  const existing = state.notifications.find((item) => item.id === id);
  if (!existing || Boolean(existing.readAt) === read) return state;
  const notifications = state.notifications
    .map((item) =>
      item.id === id ? { ...item, readAt: read ? new Date().toISOString() : undefined } : item,
    )
    .filter((item) => !(state.filter === 'unread' && item.readAt));
  return {
    ...state,
    unreadCount: Math.max(0, state.unreadCount + (read ? -1 : 1)),
    notifications,
  };
}

function mergeNotifications(
  first: readonly NotificationRecord[],
  second: readonly NotificationRecord[],
): readonly NotificationRecord[] {
  const merged = new Map<string, NotificationRecord>();
  for (const item of [...first, ...second]) if (!merged.has(item.id)) merged.set(item.id, item);
  return [...merged.values()].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  );
}

function notificationFromEvent(event: RealtimeEventEnvelope): NotificationRecord | undefined {
  const data = eventData(event);
  const value = data.notification;
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.title !== 'string') return undefined;
  return value as unknown as NotificationRecord;
}

function summaryFromEvent(event: RealtimeEventEnvelope): NotificationSummary | undefined {
  const summary = eventData(event).summary;
  if (!isRecord(summary) || !Number.isSafeInteger(summary.unreadCount) || !Number.isSafeInteger(summary.lastSequence)) {
    return undefined;
  }
  return summary as unknown as NotificationSummary;
}

function removedIdsFromEvent(event: RealtimeEventEnvelope): string[] {
  const ids = eventData(event).removedNotificationIds;
  return Array.isArray(ids) ? ids.filter((item): item is string => typeof item === 'string') : [];
}

function eventData(event: RealtimeEventEnvelope): Record<string, unknown> {
  return isRecord(event.data) ? event.data : {};
}

function replacePreference(
  current: readonly NotificationPreference[],
  next: NotificationPreference,
): readonly NotificationPreference[] {
  const rest = current.filter(
    (item) => item.module !== next.module || item.category !== next.category,
  );
  return [...rest, next].sort((a, b) =>
    `${a.module}:${a.category}`.localeCompare(`${b.module}:${b.category}`),
  );
}

function shouldToast(
  notification: NotificationRecord,
  preferences: readonly NotificationPreference[],
): boolean {
  const saved = findNotificationPreference(preferences, notification.module, notification.category);
  return normalizeNotificationPreference(saved ?? {
    module: notification.module,
    category: notification.category,
    priority: notification.priority,
    feedEnabled: true,
    toastEnabled: true,
  }).toastEnabled;
}

function safeDeepLink(value: string | undefined): string | undefined {
  if (!value || typeof window === 'undefined') return undefined;
  try {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin) return undefined;
    return notificationDeepLink(`${url.pathname}${url.search}${url.hash}`);
  } catch {
    return undefined;
  }
}

const MODULE_ICONS: Readonly<Record<NotificationRecord['module'], LucideIcon>> = {
  identity: ShieldCheck,
  procedure: Workflow,
  workspace: Briefcase,
  hrm: Users,
  finance: Landmark,
  inventory: Package,
  maintenance: Wrench,
  social: Newspaper,
  crm: Handshake,
  correspondence: Stamp,
  chat: MessagesSquare,
  calendar: CalendarDays,
  mail: Mail,
  app: Smartphone,
};

/** Nhóm thông báo đã có vị trí icon thương hiệu; nhóm khác giữ icon lucide cũ. */
const MODULE_SLOTS: Readonly<Partial<Record<NotificationRecord['module'], AppIconProps['slot']>>> = {
  identity: 'nav.account',
  procedure: 'notification.procedure',
  workspace: 'notification.workspace',
  hrm: 'notification.hrm',
  finance: 'notification.finance',
  inventory: 'notification.inventory',
  maintenance: 'notification.maintenance',
  social: 'notification.social',
  crm: 'notification.crm',
  correspondence: 'module.correspondence',
  chat: 'module.chat',
  calendar: 'module.calendar',
  mail: 'module.mail',
  app: 'notification.app',
};

/** Nhóm có icon phân hệ (tự mang nền và bo góc) thì icon lấp đầy ô; còn lại là icon nhỏ trên nền màu theo nhóm. */
const FILLED_MODULE_SLOTS: ReadonlySet<NotificationRecord['module']> = new Set([
  'correspondence', 'chat', 'calendar', 'mail', 'procedure', 'workspace', 'hrm', 'finance', 'inventory', 'maintenance', 'social', 'crm', 'app',
]);

/** Thông báo hệ thống do quản trị nền tảng gửi (bảo trì, nghỉ lễ): nhóm `identity`, loại `system`; có icon và nhãn riêng. */
function isSystemAnnouncement(notification: Pick<NotificationRecord, 'module' | 'category'>): boolean {
  return notification.module === 'identity' && notification.category === 'system';
}

function NotificationAvatar({
  module,
  system = false,
  fallback: Fallback,
}: {
  module: NotificationRecord['module'];
  system?: boolean;
  fallback: ComponentType<{ size?: number | string }>;
}) {
  const slot = system ? 'notification.system' : MODULE_SLOTS[module];
  const { hasCustom } = useBrandSlot(slot ?? 'brand.logo');
  const filled = Boolean(slot && hasCustom && (system || FILLED_MODULE_SLOTS.has(module)));
  const className = filled
    ? `${styles.avatar} ${styles.avatarFilled}`
    : `${styles.avatar} ${styles[`module_${module}`] ?? ''}`.trim();
  return (
    <span className={className} aria-hidden="true">
      {slot ? (
        <AppIcon slot={slot as AppIconProps['slot']} fallback={Fallback} size={filled ? 36 : 17} />
      ) : (
        <Fallback size={17} />
      )}
    </span>
  );
}

function moduleLabel(module: NotificationRecord['module']): string {
  return ({
    identity: 'Tài khoản',
    procedure: 'Quy trình',
    workspace: 'Dự án & Công việc',
    hrm: 'Nhân sự & Công',
    finance: 'Tài chính',
    inventory: 'Kho & Tài sản',
    maintenance: 'Bảo trì',
    social: 'Mạng nội bộ',
    crm: 'Kinh doanh',
    correspondence: 'Văn thư',
    chat: 'Chat',
    calendar: 'Lịch biểu',
    mail: 'Mail',
    app: 'Ứng dụng di động',
  } as const)[module];
}

function priorityLabel(priority: NotificationRecord['priority']): string {
  return ({ required: 'Bắt buộc', actionable: 'Cần xử lý', informational: 'Thông tin' } as const)[priority];
}



/**
 * Định dạng thời gian cho thông báo trong bell (kèm giờ HH:mm):
 * - Hôm nay: "HH:mm · vừa xong" hoặc "HH:mm · X phút trước" / "HH:mm · X giờ trước"
 * - Hôm qua: "HH:mm · hôm qua"
 * - Các ngày trước đó: "HH:mm · dd/mm/yyyy"
 */
export function formatNotificationTime(
  value: string | null | undefined,
  now: Date = new Date(),
): string {
  if (!value) return '';
  const time = Date.parse(value);
  if (Number.isNaN(time)) return value;
  const date = new Date(time);
  const timeStr = formatTime(date);

  const isSameDay =
    date.getDate() === now.getDate() &&
    date.getMonth() === now.getMonth() &&
    date.getFullYear() === now.getFullYear();

  if (isSameDay) {
    const seconds = Math.round((time - now.getTime()) / 1000);
    const absSeconds = Math.abs(seconds);
    // Trong ngày chỉ ghi "x phút trước" cho gọn; giờ chính xác nằm ở tooltip của thẻ <time>.
    if (absSeconds < 60) return 'vừa xong';
    const minutes = Math.round(absSeconds / 60);
    if (minutes < 60) return `${minutes} phút trước`;
    const hours = Math.round(minutes / 60);
    return `${hours} giờ trước`;
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getDate() === yesterday.getDate() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getFullYear() === yesterday.getFullYear();

  if (isYesterday) {
    return `${timeStr} · hôm qua`;
  }

  return `${timeStr} · ${formatDate(date)}`;
}

const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  announcement: 'Thông báo và bài cần đọc',
  approval: 'Phê duyệt',
  assignment: 'Giao việc',
  calendar: 'Lịch',
  'calendar-fleet': 'Điều xe',
  'calendar-reminder': 'Nhắc lịch',
  mail: 'Thư mới',
  meeting: 'Mời họp trực tuyến',
  'chat-reminder': 'Nhắc hẹn trong chat',
  'customer-chat': 'Khách hàng',
  comment: 'Trao đổi',
  deadline: 'Hạn xử lý',
  dispatch: 'Điều phối',
  document: 'Tài liệu',
  entitlement: 'Quyền sử dụng module',
  group: 'Nhóm thảo luận',
  'low-stock': 'Tồn kho thấp',
  mention: 'Được nhắc đến',
  moderation: 'Kiểm duyệt nội dung',
  payslip: 'Phiếu lương',
  project: 'Dự án',
  'request-comment': 'Trao đổi đơn từ',
  'request-status': 'Trạng thái yêu cầu',
  'voucher-status': 'Trạng thái phiếu',
  reservation: 'Giữ chỗ vật tư',
  result: 'Kết quả',
  security: 'Bảo mật',
  sla: 'SLA',
  stocktake: 'Kiểm kê',
  system: 'Thông báo hệ thống',
  update: 'Cập nhật ứng dụng',
  'wall-post': 'Bài viết mới trên Tường công ty',
};

/** Mã category là khoá kỹ thuật; hiển thị tiếng Việt, chưa biết thì giữ nguyên mã. */
export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Đã xảy ra lỗi không xác định.';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
