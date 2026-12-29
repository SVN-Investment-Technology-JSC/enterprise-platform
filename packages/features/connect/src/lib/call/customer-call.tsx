'use client';

import { CALL_INCOMING_EVENT, CALL_STATE_EVENT, type CallIncoming, type CallState, type RealtimeEventEnvelope } from '@enterprise-platform/contracts-realtime';
import { createLiveKitCallRoom, prewarmLiveKit, type AttachableTrack } from '@enterprise-platform/feature-chat/call-room';
import { PEER_AUDIO_WAITING_TEXT, peerAudioLine } from '@enterprise-platform/feature-chat/call-peer-audio';
import { createCallTelemetry, type CallTelemetry } from '@enterprise-platform/feature-chat/call-telemetry';
import { DeviceMenuButton } from '@enterprise-platform/feature-chat/call-device-menu';
import { canShareScreen } from '@enterprise-platform/feature-chat/call-media';
import { getDesktopHost } from '@enterprise-platform/shared-ui';
import type { ConnectCallCandidate, ConnectCallCandidates } from '@enterprise-platform/contracts-connect';
import { Check, Mic, MicOff, MonitorOff, MonitorUp, Phone, PhoneOff, Settings, UserPlus, Users, Video, VideoOff, Volume2, VolumeX, Wifi, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import { customerCallApi, type CustomerCallApi } from './customer-call-api';
import { callInitials, callPeerTitle, callPersonName, callQualityText, CustomerCallController, formatCallClock, type CustomerCallSnapshot } from './customer-call-controller';
import styles from './customer-call.module.css';
import { registerConnectCallHandler } from '../call-slot';

interface CustomerCallContextValue {
  readonly controller: CustomerCallController;
  readonly snapshot: CustomerCallSnapshot;
  readonly enabled: boolean;
  /** Cổng REST của khách (để màn cuộc gọi hỏi người mời thêm được). */
  readonly api: CustomerCallApi;
}

const CustomerCallContext = createContext<CustomerCallContextValue | null>(null);

export function useCustomerCall(): CustomerCallContextValue | null {
  return useContext(CustomerCallContext);
}

/**
 * Cuộc gọi của KHÁCH trên cổng ERP Connect: bọc khu chat của khách. Nghe `call.incoming` / `call.state` qua socket riêng (phòng của chính khách), nhặt chuông đã lỡ khi
 * mở trang / trang hiện lại / socket nối lại (gồm cả khi bấm thông báo đẩy `?call=`), báo rời khi đóng trang. Màn cuộc gọi toàn màn hình: {@link CustomerCallScreen}.
 */
/**
 * `token`: VÙNG CÁ NHÂN (phần "fix gọi cá nhân") mở socket khách bằng thẻ `cx1` cá nhân (`auth.token`) thay vì cookie `ep_connect` của doanh nghiệp — để nhận chuông
 * ở phòng riêng của khách trong tenant cá nhân. `registerSlot=false`: KHÔNG đăng ký nút gọi toàn cục (`call-slot`) để không đè nút gọi của khu doanh nghiệp đang mở
 * cùng trang; khung chat cá nhân gọi thẳng qua `useCustomerCall().controller.start`.
 */
/**
 * `events`: nguồn sự kiện cuộc gọi THAY cho socket khách (cầu nối tài khoản ERP: socket chung của trang ERP nhận bản bọc `connect.partner.call`, đã lọc đúng khách). Có
 * `events` thì không mở socket khách nào; trả hàm gỡ.
 */
export type CustomerCallEvents = (handlers: {
  readonly incoming: (incoming: CallIncoming) => void;
  readonly state: (call: CallState) => void;
  /** Nguồn sự kiện vừa nối lại sau khi rớt: nhặt chuông đã lỡ, gửi nhịp tim ngay nếu đang gọi. */
  readonly reconnected?: () => void;
}) => () => void;

/** Đo đạc như cuộc gọi nội bộ (`POST .../calls/:id/events` của đúng cổng: khách, cá nhân, cầu nối); cổng không có `events` thì không đo. */
function customerTelemetry(api: CustomerCallApi): { telemetry?: CallTelemetry } {
  const send = api.events?.bind(api);
  if (!send) return {};
  let inAssistant = false;
  try {
    inAssistant = Boolean(getDesktopHost());
  } catch {
    inAssistant = false;
  }
  return {
    telemetry: createCallTelemetry({
      send,
      platform: inAssistant ? 'desktop' : 'web',
      ...(process.env.NEXT_PUBLIC_BUILD_ID ? { appVersion: `web-${process.env.NEXT_PUBLIC_BUILD_ID}` } : {}),
    }),
  };
}

export function CustomerCallProvider({ me, children, api = customerCallApi, token, registerSlot = true, events }: {
  readonly me?: string;
  readonly children?: ReactNode;
  readonly api?: CustomerCallApi;
  readonly token?: () => string | null | undefined;
  readonly registerSlot?: boolean;
  readonly events?: CustomerCallEvents;
}) {
  const controller = useMemo(
    () => new CustomerCallController({ ...(me ? { me } : {}), api, createRoom: createLiveKitCallRoom, prewarm: prewarmLiveKit, ...customerTelemetry(api) }),
    [me, api],
  );
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [enabled, setEnabled] = useState(false);
  // Hỏi máy chủ có bật gọi không. Chưa vào doanh nghiệp nào (401) hay doanh nghiệp tắt gọi thì hỏi lại mỗi 30 giây khi trang hiện (khách vừa vào / đổi doanh nghiệp).
  useEffect(() => {
    if (enabled) return undefined;
    let active = true;
    const check = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void api.config().then((config) => {
        if (!active || !config) return;
        controller.liveKitUrl = config.liveKitUrl;
        if (config.enabled) setEnabled(true);
      });
    };
    check();
    const timer = setInterval(check, 30_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [api, controller, enabled]);
  // Thiết bị mặc định của khách (Cài đặt "📞 Cuộc gọi & họp online"): micro, loa ngoài khi vào cuộc gọi.
  useEffect(() => {
    if (!enabled || !api.prefs) return;
    let active = true;
    void api.prefs().then((prefs) => {
      if (active) controller.setDefaults({ micOn: prefs.micOn, speakerOn: prefs.speakerOn });
    });
    return () => {
      active = false;
    };
  }, [api, controller, enabled]);
  // Nút gọi ở đầu khung chat của khách (chỗ cắm `call-slot`): gọi vào đúng hội thoại.
  useEffect(() => {
    if (!enabled || !registerSlot) return undefined;
    return registerConnectCallHandler('customer', (request) => controller.start(request.conversationId, request.mode === 'video' ? 'video' : 'audio'));
  }, [controller, enabled, registerSlot]);
  useEffect(() => {
    if (!enabled) return;
    let socket: Socket | undefined;
    let off: (() => void) | undefined;
    const data = <T,>(raw: unknown): T | null => {
      const envelope = raw as RealtimeEventEnvelope<T> | null;
      return envelope && typeof envelope === 'object' && 'data' in envelope ? (envelope.data as T) : null;
    };
    if (events) {
      off = events({
        incoming: (incoming) => {
          if (incoming?.call) controller.onIncoming(incoming);
        },
        state: (call) => {
          if (call?.callId) controller.applyState(call);
        },
        reconnected: () => {
          void controller.pickup();
          void controller.resync();
        },
      });
    } else {
      try {
        // Vùng cá nhân: xác thực socket bằng thẻ cá nhân (`auth.token`), không gửi cookie doanh nghiệp; hàm `auth` lấy thẻ mới mỗi lần nối lại. Doanh nghiệp: cookie `ep_connect` như cũ.
        socket = token
          ? io('/', { path: '/realtime/socket.io', transports: ['websocket'], withCredentials: false, auth: (cb: (data: { token: string }) => void) => cb({ token: token() ?? '' }) })
          : io('/', { path: '/realtime/socket.io', transports: ['websocket'], withCredentials: true });
        socket.on(CALL_INCOMING_EVENT, (raw: unknown) => {
          const incoming = data<CallIncoming>(raw);
          if (incoming?.call) controller.onIncoming(incoming);
        });
        socket.on(CALL_STATE_EVENT, (raw: unknown) => {
          const call = data<CallState>(raw);
          if (call?.callId) controller.applyState(call);
        });
        // Mã khách của phiên (cần cho cuộc gọi nhóm có nhiều khách): socket khách báo ngay khi vào phòng riêng.
        socket.on('session.ready', (raw: unknown) => {
          const info = raw as { userId?: unknown; customer?: unknown } | null;
          if (info && info.customer === true && typeof info.userId === 'string') controller.setMe(info.userId);
        });
        socket.on('connect', () => {
          void controller.pickup();
          // Nối lại giữa cuộc gọi: lấy ngay trạng thái đã lỡ (như cuộc gọi nội bộ).
          void controller.resync();
        });
      } catch {
        socket = undefined;
      }
    }
    void controller.pickup();
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      void controller.pickup();
      void controller.resync();
    };
    const onLeave = () => controller.onUnload();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pagehide', onLeave);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', onLeave);
      off?.();
      socket?.disconnect();
    };
  }, [controller, enabled, token, events]);
  useEffect(() => () => controller.dispose(), [controller]);
  // Đang gọi mà đóng tab: trình duyệt hỏi lại (lỡ tay).
  useEffect(() => {
    if (snapshot.phase !== 'active' && snapshot.phase !== 'outgoing') return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [snapshot.phase]);
  const value = useMemo(() => ({ controller, snapshot, enabled, api }), [controller, snapshot, enabled, api]);
  return (
    <CustomerCallContext.Provider value={value}>
      {children}
      <CustomerCallScreen />
    </CustomerCallContext.Provider>
  );
}

/** Nút gọi thoại / video ở đầu khung chat của khách (hội thoại riêng). Ẩn khi doanh nghiệp chưa bật gọi. */
export function CustomerCallButtons({ conversationId }: { readonly conversationId: string }) {
  const ctx = useCustomerCall();
  if (!ctx?.enabled) return null;
  const busy = ctx.snapshot.phase !== 'idle' && ctx.snapshot.phase !== 'ended';
  const label = (text: string) => (busy ? 'Bạn đang trong một cuộc gọi' : text);
  return (
    <>
      <button type="button" className={styles.headBtn} aria-label="Gọi thoại" title={label('Gọi thoại')} disabled={busy} onClick={() => void ctx.controller.start(conversationId, 'audio')}>
        <Phone aria-hidden="true" />
      </button>
      <button type="button" className={styles.headBtn} aria-label="Gọi video" title={label('Gọi video')} disabled={busy} onClick={() => void ctx.controller.start(conversationId, 'video')}>
        <Video aria-hidden="true" />
      </button>
    </>
  );
}

function VideoTrack({ track, className, muted }: { readonly track: AttachableTrack; readonly className: string; readonly muted?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [track]);
  return <video ref={ref} className={className} autoPlay playsInline muted={muted} />;
}

/** Tiếng chuông (đến) / chuông chờ (đi) bằng WebAudio: không cần tệp âm thanh (CSP chặt), kèm rung trên điện thoại. */
function useTone(kind: 'ring' | 'back' | null): void {
  useEffect(() => {
    if (!kind || typeof window === 'undefined') return;
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    let ctx: AudioContext | null = null;
    try {
      ctx = Ctx ? new Ctx() : null;
    } catch {
      ctx = null;
    }
    const beep = () => {
      if (kind === 'ring') navigator.vibrate?.([400, 200, 400]);
      if (!ctx) return;
      void ctx.resume().catch(() => undefined);
      const start = ctx.currentTime;
      const notes = kind === 'ring' ? [[880, 0, 0.35], [660, 0.4, 0.35]] : [[440, 0, 1]];
      for (const [freq, at, length] of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, start + at);
        gain.gain.exponentialRampToValueAtTime(kind === 'ring' ? 0.25 : 0.08, start + at + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + at + length);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start + at);
        osc.stop(start + at + length + 0.05);
      }
    };
    beep();
    const timer = setInterval(beep, kind === 'ring' ? 2_000 : 3_000);
    return () => {
      clearInterval(timer);
      navigator.vibrate?.(0);
      void ctx?.close().catch(() => undefined);
    };
  }, [kind]);
}

/** Loa tắt: im các phần tử <audio> mà phòng gắn vào trang (tiếng của người bên kia). */
function useSpeaker(on: boolean, phase: CustomerCallSnapshot['phase'], remote: unknown): void {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    for (const element of Array.from(document.body.querySelectorAll(':scope > audio'))) (element as HTMLAudioElement).muted = !on;
  }, [on, phase, remote]);
}

function useClock(from: number | null): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!from) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [from]);
  return from ? formatCallClock((now - from) / 1000) : '';
}

/** Loại mạng của máy (Network Information API: `wifi`, `cellular`...); trình duyệt không cho biết thì `undefined`. Theo dõi khi đổi mạng. */
export function useNetworkType(): string | undefined {
  const read = () => {
    if (typeof navigator === 'undefined') return undefined;
    const connection = (navigator as unknown as { connection?: { type?: string } }).connection;
    return typeof connection?.type === 'string' ? connection.type : undefined;
  };
  const [type, setType] = useState<string | undefined>(read);
  useEffect(() => {
    const connection = (navigator as unknown as { connection?: EventTarget & { type?: string } }).connection;
    if (!connection?.addEventListener) return undefined;
    const sync = () => setType(read());
    connection.addEventListener('change', sync);
    return () => connection.removeEventListener('change', sync);
  }, []);
  return type;
}

/**
 * "👥 Thêm người": chọn khách khác của hội thoại và nhân viên khách đã thấy (máy chủ lọc), mời vào cuộc đang gọi. Ẩn khi công ty không cho khách thêm người.
 */
function AddPeopleSheet({
  candidates,
  busyIds,
  onInvite,
  onClose,
}: {
  readonly candidates: ConnectCallCandidates;
  readonly busyIds: ReadonlySet<string>;
  readonly onInvite: (picked: readonly ConnectCallCandidate[]) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [sending, setSending] = useState(false);
  const all = [...candidates.customers, ...candidates.staff];
  const room = Math.max(0, candidates.maxParticipants - busyIds.size);
  const toggle = (id: string) => setPicked((list) => (list.includes(id) ? list.filter((x) => x !== id) : list.length >= room ? list : [...list, id]));
  const submit = async () => {
    setSending(true);
    const ok = await onInvite(all.filter((c) => picked.includes(c.id)));
    setSending(false);
    if (ok) onClose();
  };
  const section = (title: string, list: readonly ConnectCallCandidate[]) =>
    list.length === 0 ? null : (
      <div className={styles.sheetGroup}>
        <span className={styles.sheetTitle}>{title}</span>
        {list.map((c) => {
          const inCall = busyIds.has(c.id.toLowerCase());
          const on = picked.includes(c.id);
          return (
            <button key={`${c.type}:${c.id}`} type="button" className={`${styles.sheetRow} ${on ? styles.sheetRowOn : ''}`} disabled={inCall || sending} aria-pressed={on} onClick={() => toggle(c.id)}>
              <span className={styles.sheetAvatar} aria-hidden="true">{callInitials(c.name)}</span>
              <span className={styles.sheetName}>
                {c.name}
                {inCall ? <small>Đang trong cuộc gọi</small> : c.subtitle ? <small>{c.subtitle}</small> : null}
              </span>
              {on ? <Check size={18} aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>
    );
  return (
    <div className={styles.sheet} role="dialog" aria-modal="true" aria-label="Thêm người vào cuộc gọi">
      <div className={styles.sheetHead}>
        <b>Thêm người</b>
        <button type="button" className={styles.sheetClose} aria-label="Đóng" onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      {all.length === 0 ? <p className={styles.sheetEmpty}>Không còn ai trong cuộc trò chuyện để mời.</p> : null}
      {section('Khách trong cuộc trò chuyện', candidates.customers)}
      {section('Nhân viên', candidates.staff)}
      <button type="button" className={styles.sheetSubmit} disabled={picked.length === 0 || sending} onClick={() => void submit()}>
        {sending ? 'Đang mời…' : `Mời${picked.length ? ` (${picked.length})` : ''}`}
      </button>
    </div>
  );
}

/** Lưới người tham gia của cuộc gọi nhóm (từ 3 người): tên, đang nói (viền sáng), hình nếu bật camera. */
function ParticipantGrid({ snapshot }: { readonly snapshot: CustomerCallSnapshot }) {
  const people = [...(snapshot.local ? [snapshot.local] : []), ...snapshot.remotes];
  return (
    <div className={styles.grid} data-count={Math.min(people.length, 9)}>
      {people.map((p) => {
        const name = p.isLocal ? 'Bạn' : callPersonName(snapshot.call, p.identity, p.name || 'Người tham gia');
        return (
          <div key={p.identity} className={`${styles.tile} ${p.speaking ? styles.tileSpeaking : ''}`}>
            {p.cameraOn && p.cameraTrack ? <VideoTrack track={p.cameraTrack} className={styles.tileVideo} muted={p.isLocal} /> : <span className={styles.tileAvatar} aria-hidden="true">{callInitials(name)}</span>}
            <span className={styles.tileName}>
              {name}
              {p.speaking ? ' (đang nói)' : ''}
              {!p.micOn ? <MicOff size={12} aria-label="Đã tắt micro" /> : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Màn cuộc gọi toàn màn hình của KHÁCH theo mẫu màn 13: nền xanh đậm, ảnh đại diện tròn lớn, "<người bên kia> – <doanh nghiệp>", "Đang gọi… 00:24",
 * "Cuộc gọi mã hoá · Wi-Fi tốt" (chất lượng thật từ LiveKit), hàng nút Tắt tiếng / Loa ngoài / Video / Thêm người, nút kết thúc đỏ, chân "Lịch sử gọi được lưu
 * vào hồ sơ khách hàng ERP". Cuộc nhóm (từ 3 người) hiện lưới người tham gia thay cho ảnh đại diện.
 */
export function CustomerCallScreen() {
  const ctx = useCustomerCall();
  const snapshot = ctx?.snapshot;
  const phase = snapshot?.phase ?? 'idle';
  useTone(phase === 'incoming' ? 'ring' : phase === 'outgoing' ? 'back' : null);
  useSpeaker(snapshot?.speakerOn ?? true, phase, snapshot?.remote);
  // Cuộc 1-1: đồng hồ chỉ chạy khi THẬT SỰ có tiếng (dùng chung luật với cuộc gọi nội bộ); cuộc nhóm: từ lúc nhận máy như cũ.
  const line = snapshot?.peerAudio ? peerAudioLine(snapshot.peerAudio, (id) => callPersonName(snapshot.call, id, snapshot.remote?.name || 'người bên kia')) : null;
  const clockFrom = phase !== 'active' ? null : snapshot?.peerAudio ? (line?.clockFrom ?? null) : (snapshot?.answeredAt ?? null);
  const clock = useClock(clockFrom);
  const network = useNetworkType();
  const [adding, setAdding] = useState<ConnectCallCandidates | null>(null);
  const [canAdd, setCanAdd] = useState(false);
  const controller = ctx?.controller;
  const conversationId = snapshot?.call?.connect?.conversationId;
  const api = ctx?.api;
  // Có ai để mời không (công ty cho khách "Thêm người"): hỏi một lần mỗi cuộc gọi.
  useEffect(() => {
    setCanAdd(false);
    if (!conversationId || !api?.candidates || !api.add) return undefined;
    let active = true;
    void api.candidates(conversationId).then((list) => {
      if (active) setCanAdd(list.enabled);
    });
    return () => {
      active = false;
    };
  }, [api, conversationId]);
  const openAdd = useCallback(() => {
    if (!conversationId || !api?.candidates) return;
    void api.candidates(conversationId).then((list) => setAdding(list));
  }, [api, conversationId]);
  if (!ctx || !snapshot || !controller || phase === 'idle') return null;
  const s = snapshot;
  const connect = s.call?.connect;
  const title = callPeerTitle(s.call, controller.me);
  const video = s.media === 'video';
  const status =
    phase === 'incoming'
      ? connect?.group
        ? `Mời bạn vào cuộc gọi nhóm ${video ? 'video' : 'thoại'}`
        : `Cuộc gọi ${video ? 'video' : 'thoại'} đến`
      : phase === 'outgoing'
        ? 'Đang gọi…'
        : phase === 'connecting'
          ? 'Đang kết nối…'
          : phase === 'active'
            ? s.connection === 'reconnecting'
              ? 'Đang kết nối lại…'
              : clockFrom !== null
                ? `Đang gọi… ${clock}`
                : (line?.text ?? 'Đang kết nối…')
            : (s.endedText ?? 'Đã kết thúc');
  const waitingDots = status === PEER_AUDIO_WAITING_TEXT;
  const quality = callQualityText([s.local, ...s.remotes], network);
  // Có người chia sẻ màn hình: màn hình của họ lên khung chính (cả cuộc nhóm), như cuộc gọi nội bộ.
  const sharer = s.remotes.find((p) => p.screenOn && p.screenTrack);
  const remoteVideo = sharer?.screenTrack ?? (s.remotes.length <= 1 ? s.remote?.cameraTrack : undefined);
  const canShare = canShareScreen();
  const localVideo = s.cameraOn ? s.local?.cameraTrack : undefined;
  const group = s.remotes.length >= 2;
  const avatarName = connect?.group ? (connect.businessName || 'Nhóm') : title.split(' – ')[0] ?? title;
  const inCall = new Set((s.call?.participants ?? []).filter((p) => p.status === 'joined' || p.status === 'invited').map((p) => p.userId.toLowerCase()));
  const weak = s.remote?.quality === 'poor' || s.remote?.quality === 'lost' || s.local?.quality === 'poor' || s.local?.quality === 'lost';
  return (
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-label={`Cuộc gọi với ${title}`}>
      <div className={styles.stage}>
        {s.audioBlocked ? (
          <button type="button" className={styles.banner} onClick={() => void controller.unblockAudio()}>
            <Volume2 size={16} aria-hidden="true" /> Bấm để nghe
          </button>
        ) : null}
        {s.screenOn && phase === 'active' ? (
          <p className={styles.sharing} role="status">
            <MonitorUp size={14} aria-hidden="true" /> Bạn đang chia sẻ màn hình
          </p>
        ) : null}
        {phase === 'active' && sharer?.screenTrack ? (
          <VideoTrack track={sharer.screenTrack} className={styles.remoteVideo} />
        ) : phase === 'active' && group ? (
          <ParticipantGrid snapshot={s} />
        ) : phase === 'active' && remoteVideo ? (
          <VideoTrack track={remoteVideo} className={styles.remoteVideo} />
        ) : (
          <span className={`${styles.avatar} ${phase === 'incoming' || phase === 'outgoing' ? styles.pulse : ''}`} aria-hidden="true">
            {connect?.group ? <Users size={40} /> : callInitials(avatarName)}
          </span>
        )}
        {localVideo && phase !== 'ended' && !group ? <VideoTrack track={localVideo} className={styles.localVideo} muted /> : null}
      </div>
      <div className={styles.top}>
        <h3 className={styles.name}>{title}</h3>
        <p className={styles.status} aria-live="polite">
          {waitingDots ? (
            <>
              {status.replace(/…$/, '')}
              <span className={styles.waitDots} aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
            </>
          ) : (
            status
          )}
        </p>
        {phase === 'active' && line?.note && s.connection !== 'reconnecting' ? (
          <p className={styles.statusNote} role="status">
            {line.note}
          </p>
        ) : null}
        {phase !== 'incoming' && phase !== 'ended' ? (
          <p className={`${styles.quality} ${weak ? styles.qualityWeak : ''}`}>
            {weak ? <Wifi size={13} aria-hidden="true" /> : null}
            {quality}
          </p>
        ) : null}
      </div>
      {phase === 'incoming' ? (
        <div className={styles.answerRow}>
          <button type="button" className={styles.control} onClick={() => void controller.decline()}>
            <span className={`${styles.circle} ${styles.circleDanger}`}>
              <PhoneOff aria-hidden="true" />
            </span>
            Từ chối
          </button>
          <button type="button" className={styles.control} onClick={() => void controller.accept()}>
            <span className={`${styles.circle} ${styles.circleOk}`}>{video ? <Video aria-hidden="true" /> : <Phone aria-hidden="true" />}</span>
            Nghe
          </button>
        </div>
      ) : phase === 'ended' ? (
        <div className={styles.answerRow} />
      ) : (
        <>
          <div className={styles.controls}>
            <button type="button" className={styles.control} aria-pressed={!s.micOn} onClick={() => void controller.toggleMic()}>
              <span className={`${styles.icon} ${s.micOn ? '' : styles.iconOff}`}>{s.micOn ? <Mic aria-hidden="true" /> : <MicOff aria-hidden="true" />}</span>
              {s.micOn ? 'Tắt tiếng' : 'Bật tiếng'}
            </button>
            <button type="button" className={styles.control} aria-pressed={s.speakerOn} onClick={() => controller.toggleSpeaker()}>
              <span className={`${styles.icon} ${s.speakerOn ? '' : styles.iconOff}`}>{s.speakerOn ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}</span>
              Loa ngoài
            </button>
            <button type="button" className={styles.control} aria-pressed={s.cameraOn} disabled={phase === 'connecting'} onClick={() => void controller.toggleCamera()}>
              <span className={`${styles.icon} ${s.cameraOn ? styles.iconOn : ''}`}>{s.cameraOn ? <Video aria-hidden="true" /> : <VideoOff aria-hidden="true" />}</span>
              Video
            </button>
            {canShare ? (
              <button type="button" className={styles.control} aria-pressed={s.screenOn} disabled={phase !== 'active'} onClick={() => void controller.toggleScreen()}>
                <span className={`${styles.icon} ${s.screenOn ? styles.iconOn : ''}`}>{s.screenOn ? <MonitorOff aria-hidden="true" /> : <MonitorUp aria-hidden="true" />}</span>
                {s.screenOn ? 'Dừng chia sẻ' : 'Màn hình'}
              </button>
            ) : null}
            <DeviceMenuButton
              buttonClassName={styles.control}
              menuClassName={styles.deviceMenu}
              devices={s.devices}
              selected={s.deviceIds}
              onChoose={(kind, id) => void controller.switchDevice(kind, id)}
              onOpen={() => void controller.refreshDevices()}
            >
              <span className={styles.icon}>
                <Settings aria-hidden="true" />
              </span>
              Thiết bị
            </DeviceMenuButton>
            {canAdd && controller.canAdd ? (
              <button type="button" className={styles.control} onClick={openAdd}>
                <span className={styles.icon}>
                  <UserPlus aria-hidden="true" />
                </span>
                Thêm người
              </button>
            ) : null}
          </div>
          <button type="button" className={styles.end} aria-label="Kết thúc cuộc gọi" title="Kết thúc" onClick={() => void controller.hangup()}>
            <Phone aria-hidden="true" />
          </button>
        </>
      )}
      {s.error ? (
        <p className={styles.error} role="alert">
          {s.error}
        </p>
      ) : null}
      {adding ? (
        <AddPeopleSheet
          candidates={adding}
          busyIds={inCall}
          onClose={() => setAdding(null)}
          onInvite={(picked) =>
            controller.addPeople({ userIds: picked.filter((c) => c.type === 'staff').map((c) => c.id), customerIds: picked.filter((c) => c.type === 'customer').map((c) => c.id) })
          }
        />
      ) : null}
    </div>
  );
}

/**
 * Gắn MỘT lần ở cổng khách (cạnh `CustomerPortalApp`): nghe chuông, màn cuộc gọi toàn màn hình, và đăng ký nút gọi của khung chat khách (`registerConnectCallHandler('customer')`).
 * Không cần biết khách là ai trước (lấy từ cuộc gọi); chưa vào doanh nghiệp nào thì im lặng.
 */
export function ConnectCustomerCalls() {
  return <CustomerCallProvider />;
}
