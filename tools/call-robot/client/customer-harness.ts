/**
 * "Thiết bị" của KHÁCH SVN Connect: chạy ĐÚNG mã gọi của cổng khách (`CustomerCallController` + `customerCallApi` + phòng LiveKit thật), nối
 * socket như `customer-call.tsx` (cookie `ep_connect`, chỉ nghe `call.incoming` / `call.state` của phòng riêng khách, nhặt chuông khi nối/mở trang).
 */
import { CALL_INCOMING_EVENT, CALL_STATE_EVENT, type CallIncoming, type CallMedia, type CallState, type RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import { io } from 'socket.io-client';
import { CustomerCallController, type CustomerCallSnapshot } from '../../../packages/features/connect/src/lib/call/customer-call-controller';
import { customerCallApi } from '../../../packages/features/connect/src/lib/call/customer-call-api';
import { createLiveKitCallRoom, prewarmLiveKit, type CallRoom } from '../../../packages/features/chat/src/lib/call/call-room';
import { createProbe, sockets } from './probe';

const config = (window as unknown as { __ROBOT__?: { label: string; me: string } }).__ROBOT__ ?? { label: 'khach', me: '' };

let currentRoom: CallRoom | null = null;
let roomCount = 0;
const probe = createProbe(() => (currentRoom as unknown as { real?: { room?: unknown } } | null)?.real?.room ?? null);
const log = probe.log;

const controller = new CustomerCallController({
  me: config.me,
  api: customerCallApi,
  createRoom: (handlers) => {
    roomCount += 1;
    const index = roomCount;
    log('lk:create', { index });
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
    });
    currentRoom = room;
    return room;
  },
  prewarm: prewarmLiveKit,
});

let previous: CustomerCallSnapshot = controller.getSnapshot();
controller.subscribe(() => {
  const next = controller.getSnapshot();
  const before = previous;
  previous = next;
  if (next.phase !== before.phase) log('snap:phase', { phase: next.phase, callId: next.call?.callId ?? null, endedText: next.endedText });
  if (next.call && (next.call.status !== before.call?.status || next.call.callId !== before.call?.callId)) log('snap:call', { callId: next.call.callId, status: next.call.status, endReason: next.call.endReason ?? null });
  if (next.error && next.error !== before.error) log('snap:error', { text: next.error });
});

let enabled = false;
customerCallApi.config().then((value) => {
  (controller as unknown as { liveKitUrl?: string }).liveKitUrl = value.liveKitUrl;
  enabled = value.enabled;
  log('config', { enabled: value.enabled });
});

// Như `customer-call.tsx`: socket riêng của khách, nhặt chuông khi nối và khi mở trang.
const data = <T,>(raw: unknown): T | null => {
  const envelope = raw as RealtimeEventEnvelope | null;
  return envelope && typeof envelope === 'object' && 'data' in envelope ? (envelope.data as T) : null;
};
const socket = io('/', { path: '/realtime/socket.io', transports: ['websocket'], withCredentials: true });
socket.on(CALL_INCOMING_EVENT, (raw: unknown) => {
  const incoming = data<CallIncoming>(raw);
  log('rt:call.incoming', { callId: incoming?.call.callId ?? null });
  if (incoming?.call) controller.onIncoming(incoming);
});
socket.on(CALL_STATE_EVENT, (raw: unknown) => {
  const call = data<CallState>(raw);
  log('rt:call.state', { callId: call?.callId ?? null, status: call?.status ?? null, endReason: call?.endReason ?? null });
  if (call?.callId) controller.applyState(call);
});
socket.on('connect', () => {
  log('rt:connected');
  void controller.pickup();
});
socket.on('disconnect', () => log('rt:disconnected'));
void controller.pickup();

const robot = {
  ...probe,
  ready: true,
  kind: 'customer',
  label: config.label,
  me: config.me,
  controller,
  realtimeConnected: () => socket.connected,
  enabled: () => enabled,
  roomCount: () => roomCount,
  state: () => {
    const s = controller.getSnapshot();
    return { phase: s.phase, callId: s.call?.callId ?? null, status: s.call?.status ?? null, endReason: s.call?.endReason ?? null, endedText: s.endedText, error: s.error, connection: s.connection };
  },
  start(conversationId: string, media: CallMedia): void {
    log('act:start', { conversationId, media });
    void controller.start(conversationId, media);
  },
  accept(): void {
    log('act:accept', { callId: controller.getSnapshot().call?.callId ?? null });
    void controller.accept();
  },
  decline(): void {
    log('act:decline');
    void controller.decline();
  },
  hangup(): void {
    log('act:hangup', { callId: controller.getSnapshot().call?.callId ?? null });
    void controller.hangup();
  },
  socketDown: () => sockets().forEach((s) => s.disconnect()),
  socketUp: () => sockets().forEach((s) => s.connect()),
};

(window as unknown as { robot: typeof robot }).robot = robot;
log('boot', { label: config.label, me: config.me, kind: 'customer' });
