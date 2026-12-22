import type { Server } from 'socket.io';
import type { IncomingMessage } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { RealtimeAuthClient } from './realtime-runtime';
import type { RealtimeOriginPolicy } from './realtime.gateway';
import type { RealtimeMetrics } from './realtime-health';
import type { MeetingGuest, MeetingGuestTokens } from './realtime-meeting-guests';

const verifiedRequests = new WeakMap<IncomingMessage, TenantUserPrincipal>();
const verifiedGuests = new WeakMap<IncomingMessage, MeetingGuest>();

export function verifiedSocketPrincipal(request: IncomingMessage): TenantUserPrincipal | undefined {
  return verifiedRequests.get(request);
}

/** Khách vào họp (thẻ `ep_meet_guest` hợp lệ, không có phiên đăng nhập) đã được kiểm ở lượt bắt tay. */
export function verifiedSocketGuest(request: IncomingMessage): MeetingGuest | undefined {
  return verifiedGuests.get(request);
}

/** Khoá thiết bị trong tiêu đề `Authorization: Bearer ...` của lượt nâng cấp websocket (chỉ trợ lý máy tính dùng). */
export function deviceBearer(request: Pick<IncomingMessage, 'headers'>): string | undefined {
  const header = request.headers.authorization;
  const value = Array.isArray(header) ? header[0] : header;
  if (!value?.startsWith('Bearer ')) return undefined;
  const token = value.slice(7).trim();
  return token.length >= 20 && token.length <= 200 ? token : undefined;
}

export function secureRealtimeRecovery(
  server: Server,
  auth: RealtimeAuthClient,
  origins: RealtimeOriginPolicy,
  metrics: Pick<RealtimeMetrics, 'authFailed'>,
  /** Phiên khách vào họp; vắng/null thì không nhận khách (như trước). */
  guests?: Pick<MeetingGuestTokens, 'fromCookie'> | null,
  /**
   * Khách SVN Connect; vắng/null thì không nhận. Trình duyệt: cookie `ep_connect` hợp lệ (Origin vẫn phải đúng). App: không cookie, không Origin, thẻ nằm trong
   * `auth.token` của gói CONNECT nên chưa đọc được ở lượt bắt tay: cho qua để gateway tự kiểm thẻ (không có thẻ khách hợp lệ là ngắt), không khôi phục phiên.
   */
  customers?: { fromCookie(cookieHeader: string | undefined): boolean } | null,
): void {
  const context = new AsyncLocalStorage<TenantUserPrincipal>();
  server.engine.opts.allowRequest = (request, done) => {
    // Trợ lý máy tính (docs/desktop-assistant.md mục 2): không phải trình duyệt nên không có Origin lẫn cookie phiên, chỉ có khoá thiết
    // bị trong `Authorization: Bearer` của lượt nâng cấp websocket. Chỉ nhận khi khoá đó còn hiệu lực; còn lại giữ nguyên luật cũ.
    const bearer = deviceBearer(request);
    if (bearer && !request.headers.cookie && auth.authenticateDevice) {
      void auth.authenticateDevice(bearer).then(() => done(null, true), () => {
        metrics.authFailed('session');
        done('Device is not active.', false);
      });
      return;
    }
    if (customers && !request.headers.origin && !request.headers.cookie) {
      done(null, true);
      return;
    }
    if (!origins.allows(request.headers.origin)) {
      metrics.authFailed('origin');
      done('Origin is not allowed.', false);
      return;
    }
    void auth.authenticate(request.headers.cookie).then((principal) => {
      verifiedRequests.set(request, principal);
      done(null, true);
    }, () => {
      // Không có phiên đăng nhập: chỉ còn khách vào họp (thẻ ký, gắn một cuộc họp). Khách không có khôi phục phiên socket (không vào `context`).
      const guest = guests?.fromCookie(request.headers.cookie);
      if (guest) {
        verifiedGuests.set(request, guest);
        done(null, true);
        return;
      }
      if (customers?.fromCookie(request.headers.cookie)) {
        done(null, true);
        return;
      }
      metrics.authFailed('session');
      done('Session is not active.', false);
    });
  };
  // Namespace middleware runs after Socket.IO has replayed recovered packets.
  // Carry the verified Engine.IO identity into restoreSession instead.
  server.engine.prependListener('connection', (connection) => {
    const principal = verifiedRequests.get(connection.request);
    const emit = connection.emit.bind(connection);
    connection.emit = ((event: string, ...args: unknown[]) => {
      if ((event === 'packet' || event === 'data') && principal) {
        return context.run(principal, () => emit(event, ...args));
      }
      return emit(event, ...args);
    }) as typeof connection.emit;
  });
  const adapter = server.of('/').adapter;
  const restore = adapter.restoreSession.bind(adapter);
  adapter.restoreSession = async (pid, offset) => {
    const current = context.getStore();
    // The adapter type omits null although Socket.IO's recovery contract allows it.
    if (!current) return null as never;
    const session = await restore(pid, offset);
    const previous = (session?.data as { principal?: TenantUserPrincipal } | undefined)?.principal;
    if (!previous || previous.tenantId !== current.tenantId ||
        previous.userId !== current.userId || previous.sessionId !== current.sessionId) {
      return null as never;
    }
    return session;
  };
}
