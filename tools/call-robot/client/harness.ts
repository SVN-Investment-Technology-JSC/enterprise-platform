/**
 * Một "thiết bị" thử = một trang Chrome chạy ĐÚNG mã gọi của web:
 * - `BrowserNotificationClient` (socket realtime như trang ERP), cầu nối `realtime-bus`, `authFetch`;
 * - `CallController` + `callApi` + phòng LiveKit thật (`createLiveKitCallRoom`, `prewarmLiveKit`).
 * Lớp vỏ ở đây chỉ làm phần React của `CallProvider`/`NotificationCenter` (nối sự kiện, hỏi cấu hình, nhịp tim khi nối lại, nhặt chuông),
 * ghi lại mọi biến động kèm thời điểm, và đo tiếng/hình nhận được bằng `getStats` để robot (Playwright) đọc qua `window.robot`.
 * Chế độ như `CallProvider`: mặc định `embedded` (một trang vừa đổ chuông vừa gọi, như khung chat của trợ lý); `?mode=window` là cửa sổ
 * cuộc gọi riêng của web (không đổ chuông, không nhặt chuông).
 */
import type { CallIncoming, CallMedia, CallState, RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import {
  BrowserNotificationClient,
  authFetch,
  getRealtimeStatus,
  publishRealtimeEvent,
  publishRealtimeStatus,
  registerRealtimeRequester,
  registerRealtimeSender,
  requestRealtime,
  subscribeRealtime,
  subscribeRealtimeStatus,
} from '@enterprise-platform/shared-ui';
import { CallController, type CallSnapshot } from '../../../packages/features/chat/src/lib/call/call-controller';
import { callApi } from '../../../packages/features/chat/src/lib/call/call-api';
import { createLiveKitCallRoom, prewarmLiveKit, type CallRoom } from '../../../packages/features/chat/src/lib/call/call-room';
import { PICKUP_MIN_GAP_MS } from '../../../packages/features/chat/src/lib/call/call-ringing';
import { createCallTelemetry } from '../../../packages/features/chat/src/lib/call/call-telemetry';
import { createProbe, sockets } from './probe';

interface RobotConfig {
  readonly label: string;
  readonly me: string;
  /** false: chưa nối socket realtime (giả lập máy đang offline); robot gọi `connectRealtime()` sau. */
  readonly autoConnect: boolean;
  readonly names: Record<string, string>;
}

const config = (window as unknown as { __ROBOT__?: RobotConfig }).__ROBOT__ ?? {
  label: 'device',
  me: '00000000-0000-4000-8000-000000000000',
  autoConnect: true,
  names: {},
};
const mode = new URLSearchParams(location.search).get('mode') === 'window' ? 'window' : 'embedded';

/* ------------------------------------------------------------ phòng LiveKit (để đo và giả lập rớt mạng) */

let currentRoom: CallRoom | null = null;
let roomCount = 0;
const probe = createProbe(() => (currentRoom as unknown as { real?: { room?: unknown } } | null)?.real?.room ?? null);
const log = probe.log;
/** Giả lập mạng chậm lúc vào phòng: `delayJoin(ms, số phòng)` làm `connect` của các phòng tạo tiếp theo chờ `ms` rồi mới nối LiveKit. */
let joinDelay = { ms: 0, rooms: 0 };

/* ------------------------------------------------------------ bộ điều khiển cuộc gọi thật */

const sendEvents = callApi.sendEvents;
const controller = new CallController({
  me: config.me,
  api: callApi,
  // Đo đạc như CallProvider của web (`call-context.tsx`): gửi `POST /calls/:id/events` thật; robot ghi lại từng lần gửi.
  ...(sendEvents
    ? {
        telemetry: createCallTelemetry({
          send: (callId, body, keepalive) => {
            log('tm:send', { callId, stages: body.events.map((event) => event.stage).join(','), keepalive });
            sendEvents(callId, body, keepalive);
          },
          platform: 'web',
          appVersion: 'robot',
        }),
      }
    : {}),
  createRoom: (handlers) => {
    roomCount += 1;
    const index = roomCount;
    log('lk:create', { index });
    const delayMs = joinDelay.rooms > 0 ? joinDelay.ms : 0;
    if (joinDelay.rooms > 0) joinDelay = { ms: joinDelay.ms, rooms: joinDelay.rooms - 1 };
    const room = createLiveKitCallRoom({
      ...handlers,
      onConnection: (state) => {
        log('lk:connection', { state, index });
        handlers.onConnection(state);
      },
      onDisconnected: (reason) => {
        log('lk:disconnected', { reason, index });
        handlers.onDisconnected(reason);
      },
      onAudioBlocked: (blocked) => {
        log('lk:audio-blocked', { blocked, index });
        handlers.onAudioBlocked?.(blocked);
      },
      onDeviceError: (error, kind) => {
        log('lk:device-error', { kind, message: String((error as Error)?.message ?? error) });
        handlers.onDeviceError(error, kind);
      },
    });
    if (delayMs > 0) {
      const connect = room.connect.bind(room);
      room.connect = async (url, token, media) => {
        log('lk:delay-join', { ms: delayMs, index });
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return connect(url, token, media);
      };
    }
    currentRoom = room;
    return room;
  },
  prewarm: prewarmLiveKit,
  nameOf: (userId) => config.names[userId.toLowerCase()] ?? 'Người dùng',
  inAssistant: false,
});

function statusOfMe(call: CallState): string | null {
  return call.participants.find((p) => p.userId.toLowerCase() === config.me.toLowerCase())?.status ?? null;
}

/** Ghi các thay đổi đáng kể của ảnh chụp (giai đoạn, chuông, trạng thái cuộc gọi, kết thúc, thông báo, lỗi). */
let previous: CallSnapshot = controller.getSnapshot();
controller.subscribe(() => {
  const next = controller.getSnapshot();
  const before = previous;
  previous = next;
  if (next.phase !== before.phase) log('snap:phase', { phase: next.phase, callId: next.call?.callId ?? null });
  const incomingId = next.incoming?.call.callId ?? null;
  if (incomingId !== (before.incoming?.call.callId ?? null)) {
    log('snap:incoming', { callId: incomingId, ringOn: next.incoming?.ringOn ?? null, ringTimeoutMs: next.incoming?.ringTimeoutMs ?? null });
  }
  const call = next.call;
  const prev = before.call;
  if (call && (call.callId !== prev?.callId || call.status !== prev?.status || call.answeredAt !== prev?.answeredAt || call.endReason !== prev?.endReason)) {
    log('snap:call', { callId: call.callId, status: call.status, answeredAt: call.answeredAt ?? null, endReason: call.endReason ?? null, mine: statusOfMe(call) });
  }
  if (next.ended !== before.ended && next.ended) log('snap:ended', { reason: next.ended.reason ?? null, text: next.ended.text });
  if (next.notice !== before.notice && next.notice) log('snap:notice', { text: next.notice });
  if (next.error !== before.error && next.error) log('snap:error', { text: next.error });
  if (next.connection !== before.connection) log('snap:connection', { connection: next.connection });
  if (next.talkStartedAt !== before.talkStartedAt) log('snap:talk', { talkStartedAt: next.talkStartedAt });
  if (next.joinAttempt !== before.joinAttempt) log('snap:join-attempt', { attempt: next.joinAttempt });
  if (next.audioBlocked !== before.audioBlocked) log('snap:audio-blocked', { blocked: next.audioBlocked });
  const ids = next.participants.map((p) => p.identity).sort().join(',');
  if (ids !== before.participants.map((p) => p.identity).sort().join(',')) log('snap:participants', { identities: ids ? ids.split(',') : [] });
});

/* ------------------------------------------------------------ phần React của CallProvider / NotificationCenter */

subscribeRealtime((event: RealtimeEventEnvelope) => {
  if (event.event === 'call.incoming') {
    const data = event.data as CallIncoming;
    log('rt:call.incoming', { callId: data.call.callId, ringOn: data.ringOn ?? null, ringTimeoutMs: data.ringTimeoutMs });
    // CallProvider: cửa sổ cuộc gọi riêng không đổ chuông.
    if (mode !== 'window') controller.onIncoming(data);
  } else if (event.event === 'call.state') {
    const data = event.data as CallState;
    log('rt:call.state', { callId: data.callId, status: data.status, endReason: data.endReason ?? null, mine: statusOfMe(data) });
    controller.onState(data);
  }
});

// `useRingingPickup`: lúc khởi động và mỗi khi trạng thái realtime đổi (+ khi tab hiện lại); hai lần cách nhau dưới 1,5 giây thì bỏ lần sau.
let lastPickup = Number.NEGATIVE_INFINITY;
function runPickup(reason: string): void {
  if (mode === 'window') return;
  const at = Date.now();
  if (at - lastPickup < PICKUP_MIN_GAP_MS) return;
  lastPickup = at;
  log('pickup', { reason });
  void controller.pickupRinging();
}

// `CallProvider`: hỏi cấu hình mỗi khi trạng thái realtime đổi; nối lại thì nhịp tim ngay (`resync`).
function loadConfig(): void {
  callApi
    .config()
    .then((value) => {
      controller.setConfig(value);
      log('config', { enabled: value.enabled, liveKitUrl: value.liveKitUrl ?? null });
    })
    .catch((error: unknown) => {
      controller.setConfig(null);
      log('config:error', { message: String((error as Error)?.message ?? error) });
    });
}

let lastStatus = getRealtimeStatus();
subscribeRealtimeStatus((connected) => {
  if (connected === lastStatus) return;
  lastStatus = connected;
  log(connected ? 'rt:connected' : 'rt:disconnected');
  loadConfig();
  if (connected) controller.resync();
  runPickup(connected ? 'connected' : 'disconnected');
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') runPickup('visible');
});

let connection: ReturnType<BrowserNotificationClient['connect']> | null = null;
function connectRealtime(): void {
  if (connection) return;
  const client = new BrowserNotificationClient();
  connection = client.connect({
    onConnected: () => publishRealtimeStatus(true),
    onDisconnected: () => publishRealtimeStatus(false),
    onEvent: (event) => {
      if (event.event === 'call.incoming' || event.event === 'call.state') publishRealtimeEvent(event);
    },
    onSessionRevoked: () => {
      registerRealtimeSender(undefined);
      registerRealtimeRequester(undefined);
      log('rt:session-revoked');
    },
  });
  registerRealtimeSender(connection.emit?.bind(connection));
  registerRealtimeRequester(connection.request?.bind(connection));
  log('rt:connect-requested');
}

/* ------------------------------------------------------------ điều khiển cho robot (Playwright) */

function compact(snapshot: CallSnapshot) {
  const call = snapshot.call;
  return {
    enabled: snapshot.enabled,
    phase: snapshot.phase,
    incoming: snapshot.incoming ? { callId: snapshot.incoming.call.callId, ringOn: snapshot.incoming.ringOn } : null,
    call: call
      ? {
          callId: call.callId,
          status: call.status,
          mode: call.mode,
          endReason: call.endReason ?? null,
          answeredAt: call.answeredAt ?? null,
          connectedAt: call.connectedAt ?? null,
          hostId: call.hostId,
          participants: call.participants.map((p) => ({ userId: p.userId, status: p.status })),
        }
      : null,
    ended: snapshot.ended,
    notice: snapshot.notice,
    error: snapshot.error,
    connection: snapshot.connection,
    /** Mốc đồng hồ cuộc gọi bắt đầu chạy (có tiếng bên kia); null = đang kết nối. */
    talkStartedAt: snapshot.talkStartedAt,
    joinAttempt: snapshot.joinAttempt,
    participants: snapshot.participants.map((p) => ({ identity: p.identity, micOn: p.micOn, cameraOn: p.cameraOn, isLocal: p.isLocal })),
    micOn: snapshot.micOn,
    cameraOn: snapshot.cameraOn,
    audioBlocked: snapshot.audioBlocked,
    isHost: snapshot.isHost,
  };
}

async function waitEnabled(timeoutMs = 10_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!controller.getSnapshot().enabled) {
    if (Date.now() > until) throw new Error('Tính năng gọi chưa bật (calls/config).');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const robot = {
  ...probe,
  ready: true,
  kind: 'staff',
  mode,
  label: config.label,
  me: config.me,
  controller,
  state: () => compact(controller.getSnapshot()),
  realtimeConnected: () => getRealtimeStatus() === true,
  roomCount: () => roomCount,

  async start(conversationId: string, media: CallMedia, options: { connect?: boolean } = {}): Promise<void> {
    await waitEnabled();
    controller.beginStart(conversationId, media, 'robot', options.connect ? { connect: true } : {});
    const snapshot = controller.getSnapshot();
    if (snapshot.phase !== 'preview') throw new Error(`Không mở được màn xem trước: ${snapshot.error ?? snapshot.phase}`);
    log('act:start', { conversationId, media, connect: Boolean(options.connect) });
    void controller.confirmPreview({ ...snapshot.prefs, micOn: true, cameraOn: media === 'video' });
  },
  accept(options: { preview?: boolean; camera?: boolean } = {}): void {
    const incoming = controller.getSnapshot().incoming;
    log('act:accept', { callId: incoming?.call.callId ?? null, preview: Boolean(options.preview) });
    if (!options.preview) {
      controller.beginAccept(false);
      return;
    }
    controller.beginAccept(true);
    const prefs = controller.getSnapshot().prefs;
    void controller.confirmPreview({ ...prefs, micOn: true, cameraOn: Boolean(options.camera) });
  },
  /** Cửa sổ cuộc gọi riêng mở bằng "Nhận" ở tab khác: `/call?accept=<callId>` (beginAcceptRemote). */
  acceptRemote(callId: string): void {
    log('act:accept-remote', { callId });
    void controller.beginAcceptRemote(callId, false);
  },
  decline(): void {
    log('act:decline', { callId: controller.getSnapshot().incoming?.call.callId ?? null });
    void controller.decline();
  },
  hangup(): void {
    log('act:hangup', { callId: controller.getSnapshot().call?.callId ?? null });
    void controller.hangup();
  },
  endForAll(): void {
    log('act:end-all', { callId: controller.getSnapshot().call?.callId ?? null });
    void controller.endForAll();
  },
  async addPeople(userIds: string[]): Promise<boolean> {
    log('act:add', { userIds });
    return controller.addPeople(userIds);
  },
  dismissEnded: () => controller.dismissEnded(),
  redial(): void {
    log('act:redial');
    void controller.redial();
  },
  delayJoin(ms: number, rooms = 1): void {
    log('act:delay-join', { ms, rooms });
    joinDelay = { ms: Math.max(0, ms), rooms: Math.max(0, rooms) };
  },
  async toggleMic(): Promise<void> {
    log('act:toggle-mic');
    await controller.toggleMic();
  },

  /* thao tác giao thức thô (đua, bấm hai lần, app treo) */
  async restAccept(callId: string) {
    const result = await callApi.acceptWithToken?.(callId);
    return result ? { ok: result.ack.ok, error: result.ack.ok ? null : result.ack.error, token: Boolean(result.token) } : null;
  },
  async socketCall(event: string, payload: unknown) {
    try {
      return await requestRealtime(event, payload);
    } catch (error) {
      return { ok: false, error: 'socket', message: String((error as Error)?.message ?? error) };
    }
  },
  async rest(path: string, method = 'POST') {
    const response = await authFetch(path, { method, cache: 'no-store', headers: { 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body: '{}' }) });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, body };
  },

  /* mạng */
  connectRealtime,
  socketDown(): void {
    log('act:socket-down');
    for (const socket of sockets()) socket.disconnect();
  },
  socketUp(): void {
    log('act:socket-up');
    for (const socket of sockets()) socket.connect();
  },
};

(window as unknown as { robot: typeof robot }).robot = robot;
log('boot', { label: config.label, me: config.me, mode });
loadConfig();
runPickup('boot');
if (config.autoConnect) connectRealtime();
