'use client';

import { formatConnectMeetingTime, type ConnectMeetingView } from '@enterprise-platform/contracts-connect';
import { createLiveKitCallRoom, type AttachableTrack, type CallRoom, type CallRoomHandlers } from '@enterprise-platform/feature-chat/call-room';
import { ChevronLeft, Hand, MessageSquare, Mic, MicOff, MonitorUp, Square, Video, VideoOff, Volume2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { callInitials } from '../call/customer-call-controller';
import { customerMeetingsApi, type CustomerMeetingsApi } from './connect-meetings-api';
import { handRaised, MeetingRoomController, tileLabel, type MeetingRoomSnapshot } from './meeting-room-controller';
import styles from './meetings.module.css';

function TrackVideo({ track, className, muted }: { readonly track: AttachableTrack; readonly className: string; readonly muted?: boolean }) {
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

/** Đồng hồ nhẹ để dấu ✋ tự tắt sau 2 phút. */
function useTick(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

/** Lưới "Trong phòng họp" như mẫu: ô tối "Lan (đang nói)", "Bạn", ô "Màn hình chia sẻ". */
export function MeetingGrid({ snapshot, names, now }: { readonly snapshot: MeetingRoomSnapshot; readonly names?: Readonly<Record<string, string>>; readonly now: number }) {
  const people = [...snapshot.participants].sort((a, b) => Number(a.isLocal) - Number(b.isLocal));
  const sharing = snapshot.participants.find((p) => p.screenOn && p.screenTrack);
  return (
    <div className={styles.grid} data-count={Math.min(people.length + (sharing ? 1 : 0), 9)} aria-label="Người trong phòng họp">
      {sharing?.screenTrack ? (
        <div className={`${styles.tile} ${styles.tileShare}`}>
          <TrackVideo track={sharing.screenTrack} className={styles.tileVideo ?? ''} muted />
          <span className={styles.tileLabel}>Màn hình chia sẻ · {tileLabel({ ...sharing, speaking: false }, names)}</span>
        </div>
      ) : null}
      {people.map((p) => (
        <div key={p.identity} className={`${styles.tile} ${p.speaking ? styles.tileSpeaking : ''}`} data-identity={p.identity}>
          {p.cameraOn && p.cameraTrack ? <TrackVideo track={p.cameraTrack} className={styles.tileVideo ?? ''} muted={p.isLocal} /> : <span className={styles.tileAvatar} aria-hidden="true">{callInitials(p.isLocal ? 'Bạn' : (names?.[p.identity] ?? p.name ?? '?'))}</span>}
          <span className={styles.tileLabel}>
            {tileLabel(p, names)}
            {!p.micOn ? <MicOff size={12} aria-label="Đã tắt micro" /> : null}
          </span>
          {handRaised(snapshot, p.identity, now) ? (
            <span className={styles.hand} role="img" aria-label="Đang giơ tay">
              <Hand size={16} aria-hidden="true" />
            </span>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function ChatPanel({ snapshot, names, onSend }: { readonly snapshot: MeetingRoomSnapshot; readonly names?: Readonly<Record<string, string>>; readonly onSend: (text: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState('');
  const me = snapshot.participants.find((p) => p.isLocal)?.identity;
  const nameOf = (id: string) => (id === me ? 'Bạn' : (names?.[id] ?? snapshot.participants.find((p) => p.identity === id)?.name ?? 'Người tham gia'));
  return (
    <aside className={styles.chat} aria-label="Trò chuyện trong cuộc họp">
      <div className={styles.chatHead}>Trò chuyện</div>
      <div className={styles.chatList}>
        {snapshot.messages.length === 0 ? <span className={styles.empty}>Tin trong cuộc họp chỉ người đang ở trong phòng thấy, không lưu lại.</span> : null}
        {snapshot.messages.map((m) => (
          <div key={m.id} className={styles.chatItem}>
            <b>{nameOf(m.from)}</b>
            <span>{m.text}</span>
          </div>
        ))}
      </div>
      <form
        className={styles.chatForm}
        onSubmit={(event) => {
          event.preventDefault();
          void onSend(draft).then((ok) => ok && setDraft(''));
        }}
      >
        <input className={styles.input} aria-label="Nhập tin" placeholder="Nhập tin…" value={draft} maxLength={1000} onChange={(e) => setDraft(e.target.value)} />
        <button type="submit" className={styles.btn} style={{ width: 'auto' }} disabled={!draft.trim()}>
          Gửi
        </button>
      </form>
    </aside>
  );
}

/**
 * Phòng họp của KHÁCH (mẫu màn 14 "Trong phòng họp"): lưới người tham gia (đang nói có viền), ô màn hình chia sẻ, hàng nút 🎤 📹 🖥 💬 ✋ ⏹ và ghi chú
 * "Ghi hình, chia sẻ màn hình, biên bản họp tự gắn vào kênh/đơn hàng." Phòng chưa có nhân viên: "Đang chờ nhân viên vào phòng…" và tự thử lại.
 */
export function CustomerMeetingRoom({
  meetingId,
  api = customerMeetingsApi,
  createRoom = createLiveKitCallRoom,
  onLeave,
}: {
  readonly meetingId: string;
  readonly api?: CustomerMeetingsApi;
  readonly createRoom?: (handlers: CallRoomHandlers) => CallRoom;
  /** Rời phòng / quay lại (trang "Họp online" hoặc khung chat). */
  readonly onLeave?: () => void;
}) {
  const [meeting, setMeeting] = useState<ConnectMeetingView>();
  const [loadError, setLoadError] = useState<string>();
  const [prefs, setPrefs] = useState<{ micOn: boolean; cameraOn: boolean }>();
  const controller = useMemo(() => (prefs ? new MeetingRoomController({ api, createRoom, defaults: prefs }) : null), [api, createRoom, prefs]);
  const empty = useMemo(() => new MeetingRoomController({ api, createRoom }), [api, createRoom]);
  const active = controller ?? empty;
  const snapshot = useSyncExternalStore(active.subscribe, active.getSnapshot, active.getSnapshot);
  const now = useTick(15_000);
  useEffect(() => {
    let alive = true;
    void api
      .get(meetingId)
      .then((value) => alive && setMeeting(value))
      .catch((cause: unknown) => alive && setLoadError(cause instanceof Error ? cause.message : 'Không tìm thấy cuộc họp.'));
    void api.prefs().then((value) => alive && setPrefs({ micOn: value.micOn, cameraOn: value.cameraOn }));
    return () => {
      alive = false;
    };
  }, [api, meetingId]);
  useEffect(() => {
    if (!controller || !meeting || meeting.status === 'cancelled') return;
    void controller.join(meeting.id);
  }, [controller, meeting]);
  useEffect(() => () => controller?.dispose(), [controller]);
  useEffect(() => {
    if (!controller) return undefined;
    const onUnload = () => controller.onUnload();
    window.addEventListener('pagehide', onUnload);
    return () => window.removeEventListener('pagehide', onUnload);
  }, [controller]);
  const names = useMemo(() => {
    const map: Record<string, string> = {};
    for (const person of meeting?.participants ?? []) map[person.id] = person.name;
    for (const [id, name] of Object.entries(snapshot.call?.guests ?? {})) map[id] = name;
    return map;
  }, [meeting, snapshot.call]);
  const s = snapshot;
  const title = meeting?.title ?? 'Họp online';
  const leave = () => void active.leave().then(() => onLeave?.());
  return (
    <div className={`${styles.page} ${styles.room}`}>
      <div className={styles.top}>
        <button type="button" className={styles.topBtn} onClick={leave} aria-label="Rời phòng họp">
          <ChevronLeft size={18} aria-hidden="true" /> {title}
        </button>
        {meeting ? <span style={{ fontWeight: 400, fontSize: 12 }}>{formatConnectMeetingTime(meeting.scheduledAt, meeting.endAt, now)}</span> : null}
      </div>
      {loadError ? (
        <div className={styles.waiting}>
          <p className={styles.error} role="alert">
            {loadError}
          </p>
          {onLeave ? <button type="button" className={`${styles.btn} ${styles.btnOutline}`} style={{ width: 'auto' }} onClick={onLeave}>Quay lại</button> : null}
        </div>
      ) : meeting?.status === 'cancelled' ? (
        <div className={styles.waiting}>
          <p>Cuộc họp này đã bị huỷ.</p>
          {onLeave ? <button type="button" className={`${styles.btn} ${styles.btnOutline}`} style={{ width: 'auto' }} onClick={onLeave}>Quay lại</button> : null}
        </div>
      ) : s.phase === 'in-room' ? (
        <div className={`${styles.stage} ${s.chatOpen ? styles.stageWithChat : ''}`}>
          <div style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
            <b className={styles.section}>Trong phòng họp</b>
            {s.audioBlocked ? (
              <button type="button" className={styles.banner} onClick={() => void active.unblockAudio()}>
                <Volume2 size={16} aria-hidden="true" /> Bấm để nghe
              </button>
            ) : null}
            <MeetingGrid snapshot={s} names={names} now={now} />
          </div>
          {s.chatOpen ? <ChatPanel snapshot={s} names={names} onSend={(text) => active.sendChat(text)} /> : null}
        </div>
      ) : (
        <div className={styles.waiting} aria-live="polite">
          {s.phase === 'waiting' || s.phase === 'joining' || s.phase === 'idle' ? <span className={styles.spinner} aria-hidden="true" /> : null}
          <p>{s.phase === 'left' ? (s.notice ?? 'Bạn đã rời phòng họp.') : (s.notice ?? 'Đang vào phòng họp…')}</p>
          {s.phase === 'left' ? (
            <div className={styles.row} style={{ width: 'min(360px, 100%)' }}>
              {onLeave ? <button type="button" className={`${styles.btn} ${styles.btnOutline}`} onClick={onLeave}>Quay lại</button> : null}
              {meeting && meeting.status !== 'ended' ? <button type="button" className={styles.btn} onClick={() => void active.join(meeting.id)}>Vào lại</button> : null}
            </div>
          ) : s.phase === 'waiting' ? (
            <button type="button" className={`${styles.btn} ${styles.btnOutline}`} style={{ width: 'auto' }} onClick={() => active.stopWaiting()}>
              Thôi chờ
            </button>
          ) : null}
        </div>
      )}
      {s.error ? (
        <p className={styles.error} role="alert" style={{ textAlign: 'center' }}>
          {s.error}
        </p>
      ) : null}
      {s.phase === 'in-room' ? (
        <div className={styles.controls}>
          <button type="button" className={`${styles.ctl} ${s.micOn ? '' : styles.ctlOff}`} aria-label={s.micOn ? 'Tắt micro' : 'Bật micro'} title={s.micOn ? 'Tắt micro' : 'Bật micro'} aria-pressed={!s.micOn} onClick={() => void active.toggleMic()}>
            {s.micOn ? <Mic aria-hidden="true" /> : <MicOff aria-hidden="true" />}
          </button>
          <button type="button" className={`${styles.ctl} ${s.cameraOn ? styles.ctlOn : ''}`} aria-label={s.cameraOn ? 'Tắt camera' : 'Bật camera'} title={s.cameraOn ? 'Tắt camera' : 'Bật camera'} aria-pressed={s.cameraOn} onClick={() => void active.toggleCamera()}>
            {s.cameraOn ? <Video aria-hidden="true" /> : <VideoOff aria-hidden="true" />}
          </button>
          <button type="button" className={`${styles.ctl} ${s.screenOn ? styles.ctlOn : ''}`} aria-label={s.screenOn ? 'Dừng chia sẻ màn hình' : 'Chia sẻ màn hình'} title={s.screenOn ? 'Dừng chia sẻ màn hình' : 'Chia sẻ màn hình'} aria-pressed={s.screenOn} onClick={() => void active.toggleScreen()}>
            <MonitorUp aria-hidden="true" />
          </button>
          <button type="button" className={`${styles.ctl} ${s.chatOpen ? styles.ctlOn : ''}`} aria-label="Trò chuyện" title="Trò chuyện" aria-pressed={s.chatOpen} onClick={() => active.toggleChat()}>
            <MessageSquare aria-hidden="true" />
            {s.unread > 0 ? <span className={styles.badge}>{s.unread > 9 ? '9+' : s.unread}</span> : null}
          </button>
          <button type="button" className={`${styles.ctl} ${active.me && handRaised(s, active.me, now) ? styles.ctlOn : ''}`} aria-label="Giơ tay" title="Giơ tay phát biểu" onClick={() => void active.raiseHand()}>
            <Hand aria-hidden="true" />
          </button>
          <button type="button" className={`${styles.ctl} ${styles.ctlStop}`} aria-label="Rời phòng họp" title="Rời phòng họp" onClick={leave}>
            <Square aria-hidden="true" />
          </button>
        </div>
      ) : null}
      <p className={styles.roomNote}>Ghi hình, chia sẻ màn hình, biên bản họp tự gắn vào kênh/đơn hàng.</p>
    </div>
  );
}
