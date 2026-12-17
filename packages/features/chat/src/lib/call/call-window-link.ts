import type { CallMedia } from '@enterprise-platform/contracts-realtime';

/**
 * Cuộc gọi trên WEB chạy trong một CỬA SỔ RIÊNG (`/call`), tách khỏi trang của phân hệ: đang gọi vẫn chuyển phân hệ (tải lại trang) mà không
 * rớt cuộc gọi. Các tab ERP chỉ còn chuông, nút gọi và thanh "Quay lại cuộc gọi"; tab và cửa sổ nói chuyện với nhau qua BroadcastChannel (không
 * có thì qua sự kiện `storage`). Tệp này là phần điều phối thuần (không React) để thử nghiệm được.
 */

export const CALL_WINDOW_PATH = '/call';
/** Tên cửa sổ: mở lại cùng tên thì trình duyệt dùng lại cửa sổ cũ thay vì mở cửa sổ thứ hai. */
export const CALL_WINDOW_NAME = 'ep-call-window';
const CHANNEL = 'ep-call';
const ALIVE_KEY = 'ep-call-window';
const RING_PREFIX = 'ep-call-ring:';
/** Cửa sổ cuộc gọi báo "còn sống" mỗi chừng này; quá ALIVE_TTL_MS không báo thì coi như đã đóng. */
export const ALIVE_INTERVAL_MS = 2_000;
export const ALIVE_TTL_MS = 6_000;

export type CallWindowRequest =
  /** `connect`: gọi KHÁCH trong hội thoại SVN Connect (`conversationId` là hội thoại Connect). */
  | { readonly kind: 'start'; readonly conversationId: string; readonly media: CallMedia; readonly title: string; readonly connect?: boolean }
  | { readonly kind: 'accept'; readonly callId: string; readonly preview: boolean }
  /** Vào họp bằng link: cửa sổ riêng là trang `/meet/<mã>` (không phải `/call`). */
  | { readonly kind: 'meeting'; readonly code: string };

export function callWindowUrl(request: CallWindowRequest): string {
  if (request.kind === 'meeting') return `/meet/${encodeURIComponent(request.code)}`;
  const params = new URLSearchParams();
  if (request.kind === 'start') {
    params.set('start', request.conversationId);
    params.set('media', request.media);
    params.set('title', request.title.slice(0, 120));
    if (request.connect) params.set('connect', '1');
  } else {
    params.set('accept', request.callId);
    if (request.preview) params.set('preview', '1');
  }
  return `${CALL_WINDOW_PATH}?${params.toString()}`;
}

const ID = /^[0-9a-f-]{36}$/i;

/** Đọc tham số của trang cửa sổ cuộc gọi; sai dạng thì `null` (trang báo lỗi, không gọi ai). */
export function parseCallWindowRequest(search: string): CallWindowRequest | null {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const start = params.get('start');
  const accept = params.get('accept');
  if (start && ID.test(start)) {
    const media = params.get('media') === 'video' ? 'video' : 'audio';
    const connect = params.get('connect') === '1';
    return { kind: 'start', conversationId: start, media, title: (params.get('title') ?? '').slice(0, 120), ...(connect ? { connect: true } : {}) };
  }
  if (accept && ID.test(accept)) return { kind: 'accept', callId: accept, preview: params.get('preview') === '1' };
  return null;
}

/** Kích thước vừa cho lưới video, đặt giữa màn hình. */
function features(win: Window): string {
  const width = Math.min(1180, Math.max(720, (win.screen?.availWidth ?? 1280) - 80));
  const height = Math.min(800, Math.max(560, (win.screen?.availHeight ?? 800) - 80));
  const left = Math.max(0, Math.round(((win.screen?.availWidth ?? width) - width) / 2));
  const top = Math.max(0, Math.round(((win.screen?.availHeight ?? height) - height) / 2));
  return `popup=yes,width=${width},height=${height},left=${left},top=${top}`;
}

/**
 * Mở (hoặc dùng lại) cửa sổ cuộc gọi. PHẢI gọi trong thao tác của người dùng (bấm nút), không thì trình duyệt chặn: khi đó trả `null` để giao
 * diện hiện nút "Mở cửa sổ cuộc gọi" cho người dùng bấm.
 */
export function openCallWindow(request: CallWindowRequest, win: Window = window): Window | null {
  try {
    const opened = win.open(callWindowUrl(request), CALL_WINDOW_NAME, features(win));
    if (!opened) return null;
    try {
      opened.focus();
    } catch {
      // Trình duyệt không cho đưa lên trước: cửa sổ vẫn đã mở.
    }
    return opened;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ cửa sổ còn sống */

export interface WindowAlive {
  readonly callId: string | null;
  readonly at: number;
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Cửa sổ cuộc gọi đang mở ở đâu đó trong trình duyệt này (mọi tab cùng thấy)? */
export function readWindowAlive(now: number = Date.now()): WindowAlive | null {
  try {
    const parsed = JSON.parse(storage()?.getItem(ALIVE_KEY) ?? 'null') as Partial<WindowAlive> | null;
    if (!parsed || typeof parsed.at !== 'number' || now - parsed.at > ALIVE_TTL_MS) return null;
    return { at: parsed.at, callId: typeof parsed.callId === 'string' ? parsed.callId : null };
  } catch {
    return null;
  }
}

export function writeWindowAlive(callId: string | null, now: number = Date.now()): void {
  try {
    storage()?.setItem(ALIVE_KEY, JSON.stringify({ callId, at: now }));
  } catch {
    // Bộ nhớ bị chặn: chỉ mất phần "đã có cửa sổ cuộc gọi" giữa các tab.
  }
}

export function clearWindowAlive(): void {
  try {
    storage()?.removeItem(ALIVE_KEY);
  } catch {
    // như trên
  }
}

/* ------------------------------------------------------------ kênh giữa các tab */

export type CallChannelMessage =
  /** Cửa sổ cuộc gọi: còn mở, đang ở cuộc gọi nào (null: đang ở màn xem trước / chưa vào). */
  | { readonly type: 'alive'; readonly callId: string | null }
  /** Cửa sổ cuộc gọi vừa đóng. */
  | { readonly type: 'gone' }
  /** Tab xin cửa sổ cuộc gọi đưa lên trước ("Quay lại cuộc gọi"). */
  | { readonly type: 'focus' }
  /** Tab đã giành quyền đổ chuông cho cuộc gọi này (các tab khác thôi chuông). */
  | { readonly type: 'ringing'; readonly callId: string; readonly tabId: string }
  /** Cuộc gọi đến đã được xử lý ở một tab (nhận/từ chối): mọi tab tắt chuông. */
  | { readonly type: 'handled'; readonly callId: string };

export interface CallChannel {
  post(message: CallChannelMessage): void;
  subscribe(listener: (message: CallChannelMessage) => void): () => void;
  close(): void;
}

const STORAGE_EVENT_KEY = 'ep-call-channel';

/** BroadcastChannel nếu trình duyệt có; không thì sự kiện `storage` của localStorage (mọi trình duyệt đều có). */
export function createCallChannel(): CallChannel {
  const listeners = new Set<(message: CallChannelMessage) => void>();
  const emit = (data: unknown) => {
    if (!data || typeof data !== 'object' || typeof (data as { type?: unknown }).type !== 'string') return;
    for (const listener of [...listeners]) listener(data as CallChannelMessage);
  };
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event) => emit(event.data);
    return {
      post: (message) => channel.postMessage(message),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      close: () => channel.close(),
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_EVENT_KEY || !event.newValue) return;
    try {
      emit((JSON.parse(event.newValue) as { message?: unknown }).message);
    } catch {
      // bỏ qua
    }
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return {
    post: (message) => {
      try {
        storage()?.setItem(STORAGE_EVENT_KEY, JSON.stringify({ message, nonce: Math.random() }));
      } catch {
        // bỏ qua
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: () => {
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
    },
  };
}

/* ------------------------------------------------------------ chỉ MỘT tab đổ chuông */

/**
 * Độ ưu tiên đổ chuông của tab này: tab người dùng đang nhìn (hiện + đang được chọn) giành trước, tab đang hiện nhưng không được chọn sau
 * đó, tab ẩn cuối cùng. Đổi thành thời gian chờ trước khi giành.
 */
export function ringDelay(doc: Pick<Document, 'visibilityState' | 'hasFocus'> = document): number {
  if (doc.visibilityState === 'visible' && doc.hasFocus()) return 0;
  if (doc.visibilityState === 'visible') return 150;
  return 400;
}

/**
 * Giành quyền đổ chuông cho một cuộc gọi đến (một trình duyệt chỉ MỘT tab đổ chuông và hiện hộp Nhận/Từ chối). Chờ theo độ ưu tiên, rồi ghi
 * tên mình vào localStorage nếu chưa ai ghi, đọc lại sau một nhịp để chắc không bị tab khác ghi đè. Không có localStorage thì luôn giành
 * được (thà đổ chuông trùng còn hơn không ai đổ).
 */
export async function claimRing(callId: string, tabId: string, delayMs: number, wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))): Promise<boolean> {
  const store = storage();
  if (!store) return true;
  const key = `${RING_PREFIX}${callId}`;
  await wait(delayMs);
  try {
    const current = store.getItem(key);
    if (current && current !== tabId) return false;
    store.setItem(key, tabId);
    await wait(40);
    return store.getItem(key) === tabId;
  } catch {
    return true;
  }
}

/** Dọn khoá đổ chuông cũ (cuộc gọi đã xong) để localStorage không phình. */
export function releaseRing(callId: string): void {
  try {
    storage()?.removeItem(`${RING_PREFIX}${callId}`);
  } catch {
    // bỏ qua
  }
}
