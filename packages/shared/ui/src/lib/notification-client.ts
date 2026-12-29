import { io } from 'socket.io-client';
import {
  NOTIFICATION_MODULE_PREFERENCE_CATEGORY,
  findNotificationPreference,
  normalizeNotificationPreference,
  parseRealtimeEventEnvelope,
} from '@enterprise-platform/contracts-realtime';
import type {
  NotificationPreferenceCatalogItem,
  NotificationGroup,
  NotificationModule,
  NotificationPreference,
  NotificationPriority,
  NotificationRecord,
  NotificationSummary,
  NotificationSyncResult,
  RealtimeEventEnvelope,
} from '@enterprise-platform/contracts-realtime';
import { authFetch, refreshSession } from './auth-fetch';
import { getDesktopHost, parseHostMessage } from './desktop-assistant/desktop-bridge';

export { NOTIFICATION_MODULE_PREFERENCE_CATEGORY, findNotificationPreference, normalizeNotificationPreference };
export type { NotificationPreferenceCatalogItem };
export type {
  NotificationGroup,
  NotificationModule,
  NotificationPreference,
  NotificationPriority,
  NotificationRecord,
  NotificationSummary,
  NotificationSyncResult,
  RealtimeEventEnvelope,
};

export interface NotificationListOptions {
  readonly cursor?: string;
  readonly limit?: number;
  readonly unread?: boolean;
  readonly module?: NotificationModule;
  readonly category?: string;
  /** Từ khoá tìm trong tiêu đề và nội dung (không phân biệt hoa thường và dấu). */
  readonly query?: string;
}

export interface NotificationListResult {
  readonly items: readonly NotificationRecord[];
  readonly nextCursor?: string;
}

export interface NotificationSocketHandlers {
  readonly onConnected: () => void | Promise<void>;
  readonly onDisconnected?: () => void;
  readonly onEvent: (event: RealtimeEventEnvelope) => void;
  readonly onSessionRevoked?: (reason?: string) => void;
}

export interface NotificationSocketConnection {
  disconnect(): void;
  /**
   * Gửi một sự kiện lên máy chủ qua socket đang mở (ví dụ báo "đang nhập").
   * Im lặng bỏ qua nếu socket chưa nối: đây là tín hiệu tạm, không có hàng đợi.
   */
  emit?(event: string, payload: unknown): void;
  /**
   * Gửi một sự kiện và chờ máy chủ trả lời (acknowledgement của socket), ví dụ cuộc gọi. Từ chối ngay khi socket chưa nối và khi quá
   * `timeoutMs` mà máy chủ chưa trả lời.
   */
  request?(event: string, payload: unknown, timeoutMs: number): Promise<unknown>;
}

export interface NotificationClient {
  list(options?: NotificationListOptions): Promise<NotificationListResult>;
  groups(): Promise<readonly NotificationGroup[]>;
  summary(): Promise<NotificationSummary>;
  sync(afterSequence: number): Promise<NotificationSyncResult>;
  setRead(notificationId: string, read: boolean): Promise<NotificationRecord>;
  readAll(): Promise<NotificationSummary>;
  preferences(): Promise<readonly NotificationPreference[]>;
  setPreferences(
    preferences: readonly NotificationPreference[],
  ): Promise<readonly NotificationPreference[]>;
  /** Mọi loại thông báo hệ thống phát (để màn tuỳ chọn liệt kê đủ, kể cả loại chưa từng nhận). Máy khách giả có thể bỏ qua. */
  preferenceCatalog?(): Promise<readonly NotificationPreferenceCatalogItem[]>;
  connect(handlers: NotificationSocketHandlers): NotificationSocketConnection;
}

const NOTIFICATION_EVENTS = [
  'notification.created',
  'notification.updated',
  'notification.read',
  'notification.summary-updated',
  // Không phải thông báo, nhưng đi chung một kết nối; `NotificationCenter`
  // chuyển nó sang `realtime-bus` thay vì đưa vào chuỗi thông báo có thứ tự.
  'workspace.chat.changed',
  'workspace.chat.typing',
  'procedure.comment.changed',
  'procedure.comment.typing',
  'procedure.instance.changed',
  'authorization.changed',
  'core.chat.changed',
  'core.chat.typing',
  'core.presence.changed',
  // Cuộc gọi thoại/video (tín hiệu mời/chuông; hình và tiếng đi qua LiveKit).
  'call.incoming',
  'call.state',
  // ERP Connect: hội thoại khách có thay đổi (chỉ báo "tải lại"; danh sách chat có khách tự gọi API đã lọc phạm vi).
  'connect.staff.changed',
  // ERP Connect: "đang nhập" trong hội thoại khách (khách hoặc đồng nghiệp), khung chat khách của nhân viên nghe qua `realtime-bus`.
  'connect.typing',
  // ERP Connect: tín hiệu phía KHÁCH khi người dùng ERP là khách của doanh nghiệp khác (socket nhân viên vào thêm phòng khách của mình ở đó).
  'connect.customer.changed',
  // Cầu nối tài khoản ERP: sự kiện cuộc gọi phía khách của chính mình ở doanh nghiệp khác (tên bọc, màn cuộc gọi nội bộ không nghe).
  'connect.partner.call',
  // ERP Connect: khách của mình vừa vào/rời mạng (theo cài đặt riêng tư của khách), khung chat khách và danh sách Khách hàng nghe qua `realtime-bus`.
  'connect.presence.changed',
] as const;

/**
 * Loại máy khách báo cho máy chủ realtime trong handshake (`auth.client`). Vắng = trang web thường (giữ nguyên như cũ).
 * `desktop-chat`: cửa sổ chat của trợ lý máy tính; máy chủ không tính kết nối này là "người dùng đang mở web" (hợp đồng 5c).
 * `desktop-chat-calls`: như `desktop-chat` và trang này đổ chuông cuộc gọi (`auth.calls = true`): khi có kết nối này, máy chủ chỉ cho
 * trợ lý đổ chuông cuộc gọi đến, web chỉ hiện chỉ báo im (docs/internal-calls.md).
 * Chỉ là nhãn, không phải thông tin xác thực: đăng nhập vẫn bằng cookie phiên như mọi trang.
 */
export type RealtimeClientKind = 'desktop-chat' | 'desktop-chat-calls';

function handshakeAuth(kind: RealtimeClientKind): { readonly client: 'desktop-chat'; readonly calls?: true } {
  return kind === 'desktop-chat-calls' ? { client: 'desktop-chat', calls: true } : { client: 'desktop-chat' };
}

export class BrowserNotificationClient implements NotificationClient {
  constructor(
    private readonly baseUrl = '/api/realtime/v1',
    private readonly clientKind?: RealtimeClientKind,
  ) {}

  list(options: NotificationListOptions = {}): Promise<NotificationListResult> {
    const query = new URLSearchParams();
    if (options.cursor) query.set('cursor', options.cursor);
    if (options.limit) query.set('limit', String(options.limit));
    if (options.unread !== undefined) query.set('unread', String(options.unread));
    if (options.module) query.set('module', options.module);
    if (options.category) query.set('category', options.category);
    if (options.query?.trim()) query.set('q', options.query.trim());
    return this.get(`/notifications${query.size ? `?${query.toString()}` : ''}`);
  }

  groups(): Promise<readonly NotificationGroup[]> {
    return this.get('/notifications/groups');
  }

  summary(): Promise<NotificationSummary> {
    return this.get('/summary');
  }

  sync(afterSequence: number): Promise<NotificationSyncResult> {
    return this.get(`/sync?afterSequence=${encodeURIComponent(String(afterSequence))}`);
  }

  setRead(notificationId: string, read: boolean): Promise<NotificationRecord> {
    return this.request(`/notifications/${encodeURIComponent(notificationId)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ read }),
    });
  }

  readAll(): Promise<NotificationSummary> {
    return this.request('/notifications/read-all', { method: 'POST' });
  }

  preferences(): Promise<readonly NotificationPreference[]> {
    return this.get('/preferences');
  }

  async preferenceCatalog(): Promise<readonly NotificationPreferenceCatalogItem[]> {
    const body = await this.get<{ items?: readonly NotificationPreferenceCatalogItem[] }>('/preference-catalog');
    return Array.isArray(body?.items) ? body.items : [];
  }

  setPreferences(
    preferences: readonly NotificationPreference[],
  ): Promise<readonly NotificationPreference[]> {
    return this.request('/preferences', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ preferences }),
    });
  }

  connect(handlers: NotificationSocketHandlers): NotificationSocketConnection {
    const socket = io({
      path: '/realtime/socket.io',
      transports: ['websocket'],
      withCredentials: true,
      reconnection: true,
      reconnectionDelay: 2_000,
      reconnectionDelayMax: 30_000,
      randomizationFactor: 1,
      ...(this.clientKind ? { auth: handshakeAuth(this.clientKind) } : {}),
    });

    // Máy chủ kiểm lại phiên của socket định kỳ bằng cookie LÚC BẮT TAY; access token chỉ sống 1 giờ nên sau đó máy chủ ngắt socket
    // ("io server disconnect") dù trang vẫn đăng nhập (cookie mới đã được làm mới). Với ngắt kiểu này socket.io KHÔNG tự nối lại, nên trang mở lâu
    // (cửa sổ chat của trợ lý máy tính) đứng im, tin mới không tới. Ở đây: làm mới phiên rồi nối lại để bắt tay mang cookie mới.
    //
    // Nối lại NGAY (có mạng lại, trang hiện lại, trợ lý máy tính báo máy vừa thức dậy / đổi mạng bằng tin `{type:'wake'}`): socket đang nối tốt thì
    // KHÔNG đụng (đang gọi vẫn giữ nguyên). Socket đang đứt mà socket.io đang chờ nhịp lùi (tới 30 giây) thì `connect()` không làm gì, nên đóng
    // hẳn rồi mở lại để bắt tay ngay (nhịp lùi đặt lại). Nối xong, trang nhận `connected` và tự nhặt cuộc gọi đang đổ chuông (`GET calls/ringing`).
    let closedByUs = false;
    let recovering = false;
    const recover = async (): Promise<void> => {
      if (closedByUs || recovering || socket.connected) return;
      recovering = true;
      try {
        await refreshSession().catch(() => false);
      } finally {
        recovering = false;
      }
      if (closedByUs || socket.connected) return;
      socket.disconnect();
      socket.connect();
    };
    // Trang hiện lại / được chọn: chỉ khi trang đang hiện (tab nền không cần vội).
    const onWake = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void recover();
    };
    // Có mạng lại: nối ngay cả khi trang đang ẩn (khung chat của trợ lý thường ẩn nhưng vẫn phải đổ chuông được).
    const onOnline = () => void recover();
    // Tin của trợ lý máy tính (WebView2): `{type:'wake', reason}` lúc máy thức dậy / đổi mạng.
    const host = getDesktopHost();
    const onHostMessage = (event: { data: unknown }) => {
      if (parseHostMessage(event.data)?.type === 'wake') void recover();
    };
    host?.addEventListener('message', onHostMessage);
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
      window.addEventListener('focus', onWake);
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onWake);

    // Báo máy chủ "người dùng đang NHÌN trang này" (tab hiện + cửa sổ được chọn) để trợ lý máy tính biết có nên báo: có tab mở ở nền mà không nhìn
    // thì trợ lý vẫn báo. Chỉ trang web thường; cửa sổ của trợ lý (`clientKind`) không báo (máy chủ cũng bỏ qua).
    const stopLooking = this.clientKind ? () => undefined : startLookingReport(socket);

    socket.on('connect', () => {
      void handlers.onConnected();
    });
    socket.on('disconnect', (reason?: string) => {
      handlers.onDisconnected?.();
      if (reason === 'io server disconnect' && !closedByUs) {
        // Rải đều thời điểm nối lại để nhiều máy bị ngắt cùng lúc (cùng hết hạn) không dồn vào máy chủ một nhịp.
        setTimeout(() => void recover(), 500 + Math.random() * 2_500);
      }
    });
    // Nối hỏng ngay từ đầu (máy chủ tắt, phiên hết hạn) chỉ bắn `connect_error`,
    // không bắn `disconnect`; coi như mất kết nối để giao diện báo đúng.
    socket.on('connect_error', () => handlers.onDisconnected?.());
    socket.on('session.revoked', (payload: unknown) => {
      const reason = isRecord(payload) && typeof payload.reason === 'string' ? payload.reason : undefined;
      handlers.onSessionRevoked?.(reason);
    });
    for (const eventName of NOTIFICATION_EVENTS) {
      socket.on(eventName, (value: unknown) => {
        try {
          handlers.onEvent(parseRealtimeEventEnvelope(value));
        } catch {
          // Ignore malformed server frames; REST sync remains the recovery path.
        }
      });
    }

    return {
      disconnect: () => {
        closedByUs = true;
        stopLooking();
        if (typeof window !== 'undefined') {
          window.removeEventListener('online', onOnline);
          window.removeEventListener('focus', onWake);
        }
        host?.removeEventListener('message', onHostMessage);
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onWake);
        socket.disconnect();
      },
      emit: (event, payload) => {
        if (socket.connected) socket.emit(event, payload);
      },
      request: (event, payload, timeoutMs) =>
        new Promise<unknown>((resolve, reject) => {
          if (!socket.connected) {
            reject(new Error('Chưa kết nối máy chủ.'));
            return;
          }
          socket.timeout(timeoutMs).emit(event, payload, (error: unknown, response: unknown) => {
            if (error) reject(new Error('Máy chủ không phản hồi.'));
            else resolve(response);
          });
        }),
    };
  }

  private get<T>(path: string): Promise<T> {
    return this.request(path, { method: 'GET', cache: 'no-store' });
  }

  private async request<T>(path: string, init: RequestInit): Promise<T> {
    const response = await authFetch(`${this.baseUrl}${path}`, init);
    if (!response.ok) {
      throw new Error(`Máy chủ trả về lỗi (HTTP ${response.status}). Vui lòng thử lại sau.`);
    }
    return (await response.json()) as T;
  }
}

/** Nhịp nhắc lại "đang nhìn" khi còn nhìn: nhỏ hơn hạn phía máy chủ (75 giây) để không bị hết hạn giữa hai lần nhắc. */
export const LOOKING_HEARTBEAT_MS = 30_000;
/** Gom các lần đổi liền nhau (chuyển tab, bấm ra ngoài rồi vào lại) thành một lần gửi. */
const LOOKING_DEBOUNCE_MS = 300;

/** Người dùng đang nhìn trang này: tab đang hiện VÀ cửa sổ trình duyệt đang được chọn. */
export function isLookingAtThisPage(): boolean {
  if (typeof document === 'undefined') return false;
  return document.visibilityState === 'visible' && (typeof document.hasFocus !== 'function' || document.hasFocus());
}

/**
 * Gửi `presence.looking {looking}` lên socket: khi nối (lại), khi trạng thái đổi (gom 300 ms) và nhắc lại mỗi 30 giây khi còn nhìn. Trả hàm dừng.
 * Gửi `false` khi không còn nhìn; mất kết nối thì máy chủ tự bỏ (hạn 75 giây hoặc ngắt socket).
 */
export function startLookingReport(socket: {
  readonly connected: boolean;
  emit: (event: string, payload: unknown) => unknown;
  on: (event: string, listener: () => void) => unknown;
}): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => undefined;
  let last: boolean | undefined;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  const send = (force: boolean) => {
    if (!socket.connected) return;
    const looking = isLookingAtThisPage();
    // Nhắc định kỳ (`force`) luôn gửi để gia hạn; còn lại chỉ gửi khi trạng thái vừa đổi.
    if (!force && looking === last) return;
    last = looking;
    socket.emit('presence.looking', { looking });
  };
  const onChange = () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => send(false), LOOKING_DEBOUNCE_MS);
  };
  const heartbeat = setInterval(() => {
    if (isLookingAtThisPage()) send(true);
  }, LOOKING_HEARTBEAT_MS);
  socket.on('connect', () => {
    last = undefined;
    send(true);
  });
  window.addEventListener('focus', onChange);
  window.addEventListener('blur', onChange);
  document.addEventListener('visibilitychange', onChange);
  return () => {
    clearTimeout(debounce);
    clearInterval(heartbeat);
    window.removeEventListener('focus', onChange);
    window.removeEventListener('blur', onChange);
    document.removeEventListener('visibilitychange', onChange);
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
