'use client';

import { CONNECT_PRESENCE_EVENT, CONNECT_PRESENCE_MAX_IDS, type ConnectPresenceItem, type ConnectPresenceResponse, type ConnectPresenceSignal } from '@enterprise-platform/contracts-connect';
import { lastSeenLabel } from '@enterprise-platform/feature-chat';
import { authFetch, getRealtimeStatus, subscribeRealtime, subscribeRealtimeStatus } from '@enterprise-platform/shared-ui';
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { CUSTOMER_API_ROOT, STAFF_API_ROOT, currentCustomerApiBridge, customerFetch, partnerFetcher } from './connect-api';
import styles from './presence.module.css';

/**
 * Trạng thái trực tuyến trong chat với khách (hợp đồng `connect-presence.ts`): một kho cho mỗi "phía" (nhân viên; khách ở cổng; khách qua cầu nối của từng doanh
 * nghiệp). Nơi dùng đăng ký mã hội thoại muốn biết; kho gom lại hỏi MỘT lần (tối đa 50 mã/lần), hỏi lại định kỳ khi tab hiện và khi socket nối lại. Nhân viên còn nhận
 * tín hiệu `connect.presence.changed` khi khách của mình vào/rời mạng. Máy chủ đã áp cài đặt riêng tư: không có mục = không hiện gì.
 */
const STAFF_REFRESH_MS = 60_000;
/** Nhân viên, socket đang sống: hỏi lại toàn bộ thưa hơn (tín hiệu `connect.presence.changed` đã đẩy thay đổi). */
const STAFF_CONNECTED_REFRESH_MS = 5 * 60_000;
const CUSTOMER_REFRESH_MS = 30_000;
const BATCH_DELAY_MS = 250;

export interface PresenceView {
  readonly online: boolean;
  readonly lastSeenAt: string | null;
}

interface Store {
  readonly key: string;
  readonly watched: Map<string, number>;
  items: ReadonlyMap<string, readonly ConnectPresenceItem[]>;
  readonly listeners: Set<() => void>;
  timer?: ReturnType<typeof setInterval>;
  pending?: ReturnType<typeof setTimeout>;
  /** Mã mới đăng ký chờ hỏi (gom các dòng vừa hiện trong một nhịp). */
  fresh?: Set<string>;
  /** Lần hỏi lại toàn bộ gần nhất (ms). */
  lastFull?: number;
  off?: () => void;
}

const stores = new Map<string, Store>();
const EMPTY: ReadonlyMap<string, readonly ConnectPresenceItem[]> = new Map();

type Side = { readonly kind: 'staff' } | { readonly kind: 'customer'; readonly bridge: string | null };

function sideKey(side: Side): string {
  return side.kind === 'staff' ? 'staff' : `customer:${side.bridge ?? ''}`;
}

async function fetchPresence(side: Side, ids: readonly string[]): Promise<ConnectPresenceItem[]> {
  const query = `conversationIds=${ids.map(encodeURIComponent).join(',')}`;
  const url = side.kind === 'staff' ? `${STAFF_API_ROOT}/chat/presence?${query}` : `${CUSTOMER_API_ROOT}/chat/presence?${query}`;
  const call = side.kind === 'staff'
    ? (target: string, init: RequestInit) => authFetch(target, { cache: 'no-store', ...init })
    : side.bridge
      ? partnerFetcher(side.bridge)
      : customerFetch;
  const response = await call(url, { method: 'GET' });
  if (!response.ok) return [];
  const body = (await response.json().catch(() => null)) as ConnectPresenceResponse | null;
  return Array.isArray(body?.items) ? body.items.filter((item) => typeof item?.conversationId === 'string' && typeof item.participantId === 'string') : [];
}

function publish(store: Store, next: ReadonlyMap<string, readonly ConnectPresenceItem[]>): void {
  store.items = next;
  for (const listener of [...store.listeners]) listener();
}

/** Hỏi trạng thái của `only` (vắng = mọi mã đang theo dõi). Hỏi một phần thì gộp vào kết quả cũ; hỏi hết thì thay cả kho. */
async function refresh(store: Store, side: Side, only?: readonly string[]): Promise<void> {
  const ids = (only ?? [...store.watched.keys()]).filter((id) => store.watched.has(id));
  if (ids.length === 0) return;
  if (!only) store.lastFull = Date.now();
  const next = new Map<string, readonly ConnectPresenceItem[]>(only ? store.items : []);
  for (const id of ids) next.delete(id);
  for (let at = 0; at < ids.length; at += CONNECT_PRESENCE_MAX_IDS) {
    const chunk = ids.slice(at, at + CONNECT_PRESENCE_MAX_IDS);
    try {
      for (const item of await fetchPresence(side, chunk)) {
        const id = item.conversationId.toLowerCase();
        next.set(id, [...(next.get(id) ?? []), item]);
      }
    } catch {
      // Giữ trạng thái cũ của phần này: lần sau hỏi lại.
      for (const id of chunk) {
        const old = store.items.get(id);
        if (old) next.set(id, [...old]);
      }
    }
  }
  publish(store, next);
}

/** Áp tín hiệu "khách vào/rời mạng" (nhân viên) vào kho: mọi hội thoại có khách đó. Tách ra để kiểm thử. */
export function applyConnectPresenceSignal(items: ReadonlyMap<string, readonly ConnectPresenceItem[]>, signal: ConnectPresenceSignal): ReadonlyMap<string, readonly ConnectPresenceItem[]> {
  const id = signal.participantId.toLowerCase();
  let changed = false;
  const next = new Map<string, readonly ConnectPresenceItem[]>();
  for (const [conversationId, list] of items) {
    next.set(conversationId, list.map((item) => {
      if (item.participantId.toLowerCase() !== id) return item;
      changed = true;
      return { ...item, online: signal.online, lastSeenAt: signal.online ? null : (signal.lastSeenAt ?? item.lastSeenAt) };
    }));
  }
  return changed ? next : items;
}

function storeFor(side: Side): Store {
  const key = sideKey(side);
  let store = stores.get(key);
  if (!store) {
    store = { key, watched: new Map(), items: EMPTY, listeners: new Set() };
    stores.set(key, store);
  }
  return store;
}

function start(store: Store, side: Side): void {
  const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
  store.lastFull = Date.now();
  store.timer = setInterval(() => {
    if (!visible()) return;
    // Nhân viên nhận tín hiệu vào/rời mạng qua socket chung: socket đang sống thì chỉ hỏi lại thưa (phòng lỡ tín hiệu); socket rớt thì 60 giây như cũ.
    if (side.kind === 'staff' && getRealtimeStatus() === true && Date.now() - (store.lastFull ?? 0) < STAFF_CONNECTED_REFRESH_MS) return;
    void refresh(store, side);
  }, side.kind === 'staff' ? STAFF_REFRESH_MS : CUSTOMER_REFRESH_MS);
  // Socket chung của trang ERP (nhân viên, và khách qua cầu nối): nối lại thì hỏi lại; nhân viên nhận thêm tín hiệu đẩy.
  if (side.kind === 'staff' || side.bridge) {
    try {
      const offEvent = subscribeRealtime((event) => {
        if (side.kind !== 'staff' || event.event !== CONNECT_PRESENCE_EVENT) return;
        const signal = event.data as ConnectPresenceSignal | undefined;
        if (signal && typeof signal.participantId === 'string') publish(store, applyConnectPresenceSignal(store.items, signal));
      });
      const offStatus = subscribeRealtimeStatus((connected) => {
        if (connected) void refresh(store, side);
      });
      store.off = () => {
        offEvent();
        offStatus();
      };
    } catch {
      // Trang không có bus realtime chung: chỉ còn hỏi lại định kỳ (trạng thái trực tuyến là phụ, không được làm hỏng khung chat).
    }
  }
}

function stop(store: Store): void {
  if (store.timer) clearInterval(store.timer);
  if (store.pending) clearTimeout(store.pending);
  store.timer = undefined;
  store.pending = undefined;
  store.fresh = undefined;
  store.off?.();
  store.off = undefined;
  store.items = EMPTY;
  stores.delete(store.key);
}

function watch(store: Store, side: Side, ids: readonly string[]): () => void {
  const fresh = ids.filter((id) => !store.watched.has(id));
  if (store.watched.size === 0 && ids.length > 0) start(store, side);
  for (const id of ids) store.watched.set(id, (store.watched.get(id) ?? 0) + 1);
  if (fresh.length > 0) {
    store.fresh = new Set([...(store.fresh ?? []), ...fresh]);
    // Gom các nơi đăng ký cùng lúc (mỗi dòng vừa hiện trên màn hình) thành một lần hỏi, CHỈ cho các mã mới (mã đã có giữ trạng thái, cập nhật bằng tín hiệu).
    store.pending ??= setTimeout(() => {
      const ids = [...(store.fresh ?? [])];
      store.pending = undefined;
      store.fresh = undefined;
      void refresh(store, side, ids);
    }, BATCH_DELAY_MS);
  }
  return () => {
    for (const id of ids) {
      const count = (store.watched.get(id) ?? 1) - 1;
      if (count <= 0) store.watched.delete(id);
      else store.watched.set(id, count);
    }
    if (store.watched.size === 0) stop(store);
  };
}

/**
 * Trạng thái trực tuyến của người ở phía bên kia trong các hội thoại `conversationIds` (nhân viên: khách; khách: nhân viên đã hiện với mình). Trả map mã hội thoại →
 * các mục máy chủ trả (không có mục = không hiện gì).
 */
export function useConnectPresence(kind: 'staff' | 'customer', conversationIds: readonly string[], partnerCode?: string): ReadonlyMap<string, readonly ConnectPresenceItem[]> {
  // Phía khách: cầu nối đang mở (khung chat phía khách trong ERP), hoặc mã doanh nghiệp truyền vào (dòng danh sách của hội thoại mình là khách ở đó).
  const bridge = kind === 'customer' ? (partnerCode ?? currentCustomerApiBridge()) : null;
  const side: Side = useMemo(() => (kind === 'staff' ? { kind } : { kind, bridge }), [kind, bridge]);
  const ids = useMemo(() => [...new Set(conversationIds.map((id) => id.toLowerCase()).filter(Boolean))], [conversationIds]);
  const idsKey = ids.join(',');
  const store = storeFor(side);
  const items = useSyncExternalStore(
    (listener) => {
      store.listeners.add(listener);
      return () => store.listeners.delete(listener);
    },
    () => store.items,
    () => EMPTY,
  );
  // `idsKey` thay cho `ids` (mảng mới mỗi lần vẽ): chỉ đăng ký lại khi danh sách mã thật sự đổi.
  const stableIds = useMemo(() => (idsKey ? idsKey.split(',') : []), [idsKey]);
  useEffect(() => watch(storeFor(side), side, stableIds), [side, stableIds]);
  return items;
}

/**
 * Phần tử đang nằm trong vùng nhìn thấy (dòng danh sách đang hiện trên màn hình): chỉ những dòng này mới hỏi trạng thái trực tuyến. Trình duyệt không có
 * IntersectionObserver: coi như luôn thấy (như cũ).
 */
export function useInView(ref: RefObject<Element | null>): boolean {
  const [inView, setInView] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) setInView(entry.isIntersecting);
    }, { rootMargin: '120px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return inView;
}

/** Trạng thái của MỘT người (ưu tiên `participantId` nếu có; không có thì người trực tuyến đầu tiên, rồi người hoạt động gần nhất). */
export function presenceOf(items: readonly ConnectPresenceItem[] | undefined, participantId?: string | null): PresenceView | null {
  if (!items || items.length === 0) return null;
  if (participantId) {
    const match = items.find((item) => item.participantId.toLowerCase() === participantId.toLowerCase());
    if (match) return { online: match.online, lastSeenAt: match.lastSeenAt };
  }
  const online = items.find((item) => item.online);
  if (online) return { online: true, lastSeenAt: null };
  const latest = [...items].filter((item) => item.lastSeenAt).sort((a, b) => Date.parse(b.lastSeenAt as string) - Date.parse(a.lastSeenAt as string))[0];
  return latest ? { online: false, lastSeenAt: latest.lastSeenAt } : null;
}

/** Chữ ở đầu khung như chat nội bộ: "Đang trực tuyến" / "Hoạt động 5 phút trước"; chưa biết lần cuối thì null (giữ dòng phụ cũ). */
export function presenceText(view: PresenceView | null, now: Date = new Date()): string | null {
  if (!view) return null;
  if (view.online) return 'Đang trực tuyến';
  if (!view.lastSeenAt) return null;
  const label = lastSeenLabel(view.lastSeenAt, now);
  return label === 'Ngoại tuyến' ? null : label;
}

/** Chấm trạng thái ở góc ảnh (xanh: đang trực tuyến, xám: ngoại tuyến). Không có trạng thái: chỉ ảnh. */
export function PresenceBadge({ view, children }: { readonly view: PresenceView | null; readonly children: ReactNode }) {
  if (!view) return <>{children}</>;
  return (
    <span className={styles.wrap} data-presence={view.online ? 'online' : 'offline'}>
      {children}
      <span className={view.online ? `${styles.dot} ${styles.online}` : styles.dot} role="img" aria-label={view.online ? 'Đang trực tuyến' : 'Ngoại tuyến'} />
    </span>
  );
}

/** Chỉ cho kiểm thử: xoá mọi kho. */
export function resetConnectPresenceForTest(): void {
  for (const store of [...stores.values()]) stop(store);
}
