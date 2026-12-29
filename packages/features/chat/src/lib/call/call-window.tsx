'use client';

import { authFetch, SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import {
  Circle,
  Crown,
  LayoutGrid,
  Link2,
  MessageSquare,
  Mic,
  MicOff,
  Maximize,
  Minimize,
  Minimize2,
  Maximize2,
  MonitorUp,
  MonitorOff,
  PhoneOff,
  Presentation,
  Settings,
  Square,
  UserMinus,
  UserPlus,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { copyText } from '../clipboard';
import { MemberPicker } from '../member-picker';
import { usePeople } from '../people-directory';
import { UserAvatar } from '../user-avatar';
import styles from './call.module.scss';
import { ChatPanel } from './call-chat';
import { ParticipantTile } from './call-tile';
import { formatDuration, type CallController, type CallSnapshot } from './call-controller';
import { canChooseSpeaker, deviceLabel } from './call-media';
import { PEER_AUDIO_WAITING_TEXT, peerAudioLine } from './call-peer-audio';

type Panel = 'people' | 'chat' | null;

const STATUS_TEXT: Record<string, string> = {
  invited: 'Đang gọi...',
  joined: 'Trong cuộc gọi',
  declined: 'Đã từ chối',
  missed: 'Không bắt máy',
  left: 'Đã rời',
  busy: 'Đang bận',
};

/** Đồng hồ cuộc gọi (mm:ss) từ `since` (epoch ms); `null` = chưa đếm (đang đổ chuông / đang kết nối). */
function useElapsed(since: number | null): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [since]);
  return since === null ? '' : formatDuration(now - since);
}

type ClockSnapshot = Pick<CallSnapshot, 'call' | 'meeting' | 'talkStartedAt'> & Partial<Pick<CallSnapshot, 'peerAudio'>>;

/**
 * Đếm giờ từ khi nào: họp bằng link từ lúc mở phòng; cuộc 1-1 khi người kia đã vào phòng thì chỉ từ lúc THẬT SỰ nghe được tiếng của họ (hoặc họ chưa có
 * micro quá 10 giây, xem `peerAudio`); còn lại từ lúc HAI BÊN CÓ TIẾNG (`talkStartedAt`), không phải lúc bấm Nhận (bấm Nhận mà chưa có tiếng thì hiện
 * "Đang kết nối…", như Zalo).
 */
export function callClockStart(snapshot: ClockSnapshot): number | null {
  const call = snapshot.call;
  if (!call) return null;
  if (snapshot.meeting || call.meeting) {
    const opened = call.answeredAt ? Date.parse(call.answeredAt) : Number.NaN;
    return Number.isFinite(opened) ? opened : null;
  }
  if (snapshot.peerAudio) return snapshot.peerAudio.status === 'heard' || snapshot.peerAudio.status === 'no_mic' ? snapshot.peerAudio.since : null;
  return snapshot.talkStartedAt ?? null;
}

/**
 * Chữ trạng thái khi chưa đếm giờ: người gọi chờ bắt máy thì "Đang đổ chuông"; cuộc 1-1 người kia đã vào phòng mà chưa nghe được tiếng thì "Đang chờ
 * tiếng…"; đã có người nhận mà chưa vào phòng / chưa có tiếng thì "Đang kết nối…".
 */
export function callWaitingText(snapshot: Pick<CallSnapshot, 'call' | 'me'> & Partial<Pick<CallSnapshot, 'peerAudio'>>): string {
  const call = snapshot.call;
  if (call && !call.answeredAt && call.initiatorId === snapshot.me && snapshot.peerAudio?.status !== 'waiting') return 'Đang đổ chuông';
  return snapshot.peerAudio?.status === 'waiting' ? PEER_AUDIO_WAITING_TEXT : 'Đang kết nối…';
}

/** Ghi chú kèm đồng hồ của cuộc 1-1: người kia vào phòng quá 10 giây mà chưa có micro ("Chưa nghe được tiếng của <tên>"); không có thì `null`. */
export function callPeerAudioNote(snapshot: Pick<CallSnapshot, 'nameOf'> & Partial<Pick<CallSnapshot, 'peerAudio'>>): string | null {
  return peerAudioLine(snapshot.peerAudio ?? null, snapshot.nameOf)?.note ?? null;
}

/** Chữ trạng thái chờ, kèm ba chấm động khi đang chờ tiếng. */
function WaitingLabel({ text }: { text: string }) {
  if (text !== PEER_AUDIO_WAITING_TEXT) return text;
  return (
    <>
      {text.replace(/…$/, '')}
      <span className={styles.waitDots} aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
    </>
  );
}

/** Đồng hồ của bản ghi âm đang chạy (mm:ss), cập nhật mỗi giây. */
function useRecordingClock(startedAt: number | null): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? '' : formatDuration(now - startedAt);
}

/**
 * Nút Ghi âm / Dừng ghi (kèm đồng hồ đỏ nhấp nháy khi đang ghi). Chỉ người ghi thấy trạng thái này; người khác trong cuộc không được báo.
 * `compact`: bản trong thanh thu nhỏ (chỉ hiện khi đang ghi).
 */
function RecordButton({ snapshot, controller, compact = false }: { snapshot: CallSnapshot; controller: CallController; compact?: boolean }) {
  const { recording, recordingSave, recordingSupported } = snapshot;
  const clock = useRecordingClock(recording.status === 'recording' ? recording.startedAt : null);
  const active = recording.status === 'recording' || recording.status === 'stopping';
  if (compact && !active) return null;
  if (active) {
    return (
      <button
        type="button"
        className={`${styles.ctl} ${styles.ctlRecording}`}
        aria-label={`Dừng ghi âm (${clock || '00:00'})`}
        title="Dừng ghi âm rồi chọn nơi lưu bản ghi về máy"
        disabled={recording.status === 'stopping'}
        onClick={() => void controller.stopRecording()}
      >
        <Square aria-hidden="true" />
        {compact ? null : <span>Dừng ghi</span>}
        <span className={styles.recClock} role="timer" aria-live="off">
          {clock || '00:00'}
        </span>
      </button>
    );
  }
  const blockedReason = !recordingSupported
    ? 'Trình duyệt này không ghi âm được cuộc gọi.'
    : recordingSave
      ? 'Hãy lưu hoặc bỏ bản ghi âm trước rồi mới ghi tiếp.'
      : recording.status === 'starting'
        ? 'Đang bắt đầu ghi âm...'
        : null;
  return (
    <button
      type="button"
      className={styles.ctl}
      aria-label="Ghi âm"
      title={blockedReason ?? 'Ghi âm cuộc gọi (tiếng của bạn và mọi người) và lưu về máy của bạn, không lưu lên máy chủ'}
      disabled={blockedReason !== null}
      onClick={() => void controller.startRecording()}
    >
      <Circle aria-hidden="true" className={styles.recIcon} />
      <span>Ghi âm</span>
    </button>
  );
}

const columnsFor = (count: number) => (count <= 1 ? 1 : count <= 4 ? 2 : count <= 9 ? 3 : 4);

function DeviceMenu({ snapshot, controller }: { snapshot: CallSnapshot; controller: CallController }) {
  const { devices, prefs } = snapshot;
  const withDefault = (items: readonly MediaDeviceInfo[], kind: 'mic' | 'camera' | 'speaker') => [
    { value: '', label: 'Mặc định của hệ thống' },
    ...items.map((device, index) => ({ value: device.deviceId, label: deviceLabel(device, index, kind) })),
  ];
  return (
    <div className={styles.menu} role="dialog" aria-label="Thiết bị">
      <label>Micro</label>
      <SearchableSelect options={withDefault(devices.mics, 'mic')} value={prefs.micId ?? ''} onChange={(id) => void controller.switchDevice('audioinput', id)} searchInDropdown hideDropdownSearch height={34} />
      <label>Camera</label>
      <SearchableSelect options={withDefault(devices.cameras, 'camera')} value={prefs.cameraId ?? ''} onChange={(id) => void controller.switchDevice('videoinput', id)} searchInDropdown hideDropdownSearch height={34} />
      {canChooseSpeaker() ? (
        <>
          <label>Loa</label>
          <SearchableSelect options={withDefault(devices.speakers, 'speaker')} value={prefs.speakerId ?? ''} onChange={(id) => void controller.switchDevice('audiooutput', id)} searchInDropdown hideDropdownSearch height={34} />
        </>
      ) : null}
    </div>
  );
}

function PeoplePanel({ snapshot, controller, onAdd }: { snapshot: CallSnapshot; controller: CallController; onAdd: () => void }) {
  const call = snapshot.call;
  if (!call) return null;
  const live = new Map(snapshot.participants.map((participant) => [participant.identity, participant]));
  return (
    <aside className={styles.side} aria-label="Người tham gia">
      <h3>Người tham gia ({call.participants.filter((p) => p.status === 'joined').length})</h3>
      <div className={styles.sideList}>
        {call.participants.map((participant) => {
          const view = live.get(participant.userId);
          const isMe = participant.userId === snapshot.me;
          const name = snapshot.nameOf(participant.userId);
          const joined = participant.status === 'joined';
          return (
            <div key={participant.userId} className={styles.person}>
              <UserAvatar userId={participant.userId} name={name} size={32} />
              <span>
                <span>
                  {isMe ? `${name} (Bạn)` : name}
                  {call.hostId === participant.userId ? ' · Chủ phòng' : ''}
                </span>
                <small>{STATUS_TEXT[participant.status] ?? participant.status}</small>
              </span>
              {joined && view && !view.micOn ? <MicOff aria-label="Đã tắt micro" size={16} /> : null}
              {snapshot.isHost && joined && !isMe ? (
                <span className={styles.personActions}>
                  <button type="button" className={styles.mini} aria-label={`Tắt micro của ${name}`} title="Tắt micro" onClick={() => void controller.moderate(participant.userId, 'mute')}>
                    <VolumeX aria-hidden="true" />
                  </button>
                  <button type="button" className={styles.mini} aria-label={`Chuyển quyền chủ phòng cho ${name}`} title="Chuyển quyền chủ phòng" onClick={() => void controller.moderate(participant.userId, 'make-host')}>
                    <Crown aria-hidden="true" />
                  </button>
                  <button type="button" className={styles.mini} aria-label={`Mời ${name} ra khỏi phòng`} title="Mời ra khỏi phòng" onClick={() => void controller.moderate(participant.userId, 'kick')}>
                    <UserMinus aria-hidden="true" />
                  </button>
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
      {canInvite(snapshot) ? (
        <div className={styles.chatForm}>
          <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} style={{ width: '100%' }} onClick={onAdd}>
            <UserPlus aria-hidden="true" /> Mời thêm người
          </button>
        </div>
      ) : null}
    </aside>
  );
}

/** Người mời thêm được của cuộc gọi với KHÁCH (ERP Connect), máy chủ trả theo hội thoại (`call-candidates`). Khai báo tại chỗ: feature-chat không phụ thuộc contracts-connect. */
interface ConnectAddCandidates {
  readonly enabled: boolean;
  readonly customers: readonly { readonly id: string; readonly name: string; readonly subtitle: string | null }[];
}

/** "Mời thêm người": chủ phòng / cuộc họp như cũ; cuộc gọi với khách thì mọi nhân viên đang trong cuộc (máy chủ kiểm công ty có bật gọi nhóm không). */
function canInvite(snapshot: CallSnapshot): boolean {
  const call = snapshot.call;
  if (snapshot.isHost || snapshot.meeting) return true;
  return Boolean(call?.connect && call.participants.some((p) => p.userId === snapshot.me && p.status === 'joined'));
}

function useConnectCustomers(conversationId: string | undefined): ConnectAddCandidates | null {
  const [value, setValue] = useState<ConnectAddCandidates | null>(null);
  useEffect(() => {
    if (!conversationId) return undefined;
    let alive = true;
    void authFetch(`/api/platform/v1/connect/chat/conversations/${encodeURIComponent(conversationId)}/call-candidates`, { cache: 'no-store' })
      .then(async (response) => (response.ok ? ((await response.json()) as Partial<ConnectAddCandidates>) : null))
      .then((body) => {
        if (alive && body) setValue({ enabled: body.enabled === true, customers: Array.isArray(body.customers) ? body.customers : [] });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [conversationId]);
  return value;
}

function AddPeopleDialog({ snapshot, controller, onClose }: { snapshot: CallSnapshot; controller: CallController; onClose: () => void }) {
  const { people } = usePeople();
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const locked = useMemo(
    () => new Set((snapshot.call?.participants ?? []).filter((p) => p.status === 'joined' || p.status === 'invited').map((p) => p.userId.toLowerCase())),
    [snapshot.call],
  );
  const connect = snapshot.call?.connect;
  const candidates = useConnectCustomers(connect?.conversationId);
  const [customers, setCustomers] = useState<string[]>([]);
  // Cuộc gọi với khách 1-1 ghi trần 2 người; mời thêm thì máy chủ nâng trần theo cài đặt công ty, nên ở đây dùng trần chung của tính năng gọi.
  const room = Math.max(0, snapshot.maxParticipants - locked.size - customers.length);
  const submit = async () => {
    setBusy(true);
    const ok = await controller.addPeople(selected, customers);
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <div className={styles.backdrop} role="dialog" aria-modal="true" aria-label="Mời thêm người vào cuộc gọi">
      <div className={styles.pickerBody}>
        <h2>Mời thêm người vào cuộc gọi</h2>
        <div className={styles.pickerMain}>
          {candidates && candidates.customers.length > 0 ? (
            <fieldset className={styles.connectPick}>
              <legend>Khách trong hội thoại</legend>
              {candidates.customers.map((customer) => {
                const inCall = locked.has(customer.id.toLowerCase());
                const on = customers.includes(customer.id);
                return (
                  <label key={customer.id} className={styles.connectPickRow}>
                    <input
                      type="checkbox"
                      checked={inCall || on}
                      disabled={inCall || (!on && room <= selected.length)}
                      onChange={(event) => setCustomers((list) => (event.target.checked ? [...list, customer.id] : list.filter((id) => id !== customer.id)))}
                    />
                    <span>
                      {customer.name}
                      {inCall ? <small> · Đã trong cuộc gọi</small> : customer.subtitle ? <small> · {customer.subtitle}</small> : null}
                    </span>
                  </label>
                );
              })}
            </fieldset>
          ) : null}
          <MemberPicker people={people} me={snapshot.me} locked={locked} lockedLabel="Đã trong cuộc gọi" selected={selected} onChange={setSelected} maxSelected={room} />
        </div>
        <div className={styles.rowEnd}>
          <button type="button" className={styles.btn} onClick={onClose}>
            Huỷ
          </button>
          <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} disabled={selected.length + customers.length === 0 || busy} onClick={() => void submit()}>
            Mời {selected.length + customers.length > 0 ? `(${selected.length + customers.length})` : ''}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Toàn màn hình (Fullscreen API) cho cuộc họp/cuộc gọi: trình duyệt phủ kín màn hình; trong trợ lý máy tính, cửa sổ họp cũng phủ kín theo
 * (app nghe sự kiện toàn màn hình của WebView2). Esc hoặc bấm lại để thoát. Trình duyệt không hỗ trợ thì không hiện nút.
 */
export function useFullscreen(): { supported: boolean; active: boolean; toggle: () => void } {
  const supported = typeof document !== 'undefined' && document.fullscreenEnabled === true && typeof document.documentElement.requestFullscreen === 'function';
  const [active, setActive] = useState(() => typeof document !== 'undefined' && Boolean(document.fullscreenElement));
  useEffect(() => {
    const sync = () => setActive(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  const toggle = () => {
    const done = document.fullscreenElement ? document.exitFullscreen?.() : document.documentElement.requestFullscreen?.();
    void done?.catch(() => toast.error('Không bật được chế độ toàn màn hình.'));
  };
  return { supported, active, toggle };
}

/** Cửa sổ cuộc gọi toàn màn hình (thu nhỏ được thành thanh nhỏ để dùng tiếp trang). */
/** `standalone`: chạy trong cửa sổ cuộc gọi riêng (không thu nhỏ; đóng cửa sổ là rời cuộc gọi, trình duyệt hỏi xác nhận). */
export function CallWindow({ snapshot, controller, standalone = false }: { snapshot: CallSnapshot; controller: CallController; standalone?: boolean }) {
  const [panel, setPanel] = useState<Panel>(null);
  const [menu, setMenu] = useState(false);
  const [adding, setAdding] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const fullscreen = useFullscreen();
  const call = snapshot.call;
  const elapsed = useElapsed(callClockStart(snapshot));
  const waitingText = callWaitingText(snapshot);
  const peerNote = callPeerAudioNote(snapshot);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';

  // Rời trang khi đang gọi sẽ ngắt cuộc gọi: nhắc trước. Trang đóng thật thì báo máy chủ cho mình rời NGAY (không chờ thời gian nối lại).
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    const leave = () => controller.leaveOnUnload();
    window.addEventListener('beforeunload', warn);
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('pagehide', leave);
    };
  }, [controller]);

  // Trình duyệt chặn phát tiếng: thao tác ĐẦU TIÊN của người dùng ở bất kỳ đâu trên trang (bấm, gõ phím) cũng mở lại tiếng.
  useEffect(() => {
    if (!snapshot.audioBlocked) return undefined;
    const unlock = () => controller.startAudio();
    document.addEventListener('pointerdown', unlock, true);
    document.addEventListener('keydown', unlock, true);
    return () => {
      document.removeEventListener('pointerdown', unlock, true);
      document.removeEventListener('keydown', unlock, true);
    };
  }, [controller, snapshot.audioBlocked]);

  useEffect(() => controller.setChatOpen(panel === 'chat' && !minimized), [controller, panel, minimized]);

  const { participants, activeSpeakers, pinned, layout } = snapshot;
  const sharer = participants.find((participant) => participant.screenOn);
  const waiting = (call?.participants ?? []).filter((p) => p.status === 'invited' && !participants.some((view) => view.identity === p.userId));
  const mainId = sharer ? `${sharer.identity}:screen` : pinned ?? activeSpeakers.find((id) => id !== snapshot.me) ?? participants.find((p) => !p.isLocal)?.identity ?? snapshot.me;
  const nameOf = snapshot.nameOf;
  const meeting = snapshot.meeting;
  const copyLink = async () => {
    if (!meeting) return;
    if (await copyText(meeting.url)) toast.success('Đã sao chép link cuộc họp.');
    else toast.error('Không sao chép được, hãy chọn và chép link thủ công.');
  };
  const title = meeting ? meeting.title : call ? (call.participants.length > 2 ? 'Cuộc gọi nhóm' : `Cuộc gọi với ${nameOf(call.participants.find((p) => p.userId !== snapshot.me)?.userId ?? snapshot.me)}`) : 'Cuộc gọi';

  const tiles = participants.map((participant) => (
    <ParticipantTile
      key={participant.identity}
      participant={participant}
      name={nameOf(participant.identity)}
      pinned={pinned === participant.identity}
      onPin={() => controller.pin(pinned === participant.identity ? null : participant.identity)}
    />
  ));
  const screenTiles = participants.filter((p) => p.screenOn).map((p) => <ParticipantTile key={`${p.identity}:screen`} participant={p} name={nameOf(p.identity)} screen />);
  // Đã bấm Nhận nhưng chưa vào được phòng (chưa có tiếng): cho người gọi thấy "bên kia đã nghe, đang kết nối" thay vì im lặng.
  const joining = (call?.participants ?? []).filter(
    (p) => !meeting && p.status === 'joined' && p.userId !== snapshot.me && !participants.some((view) => view.identity === p.userId),
  );
  const waitingTiles = [
    ...waiting.map((p) => ({ userId: p.userId, label: 'Đang gọi...' })),
    ...joining.map((p) => ({ userId: p.userId, label: 'Đang kết nối…' })),
  ].map((p) => (
    <div key={p.userId} className={styles.tile}>
      <span className={styles.tileAvatar}>
        <UserAvatar userId={p.userId} name={nameOf(p.userId)} size={72} />
      </span>
      <span className={styles.tileName}>
        {nameOf(p.userId)} · {p.label}
      </span>
    </div>
  ));

  const mainTile = (() => {
    if (mainId.endsWith(':screen')) return screenTiles.find((tile) => tile.key === mainId);
    return tiles.find((tile) => tile.key === mainId) ?? tiles[0];
  })();
  const strip = [...screenTiles, ...tiles, ...waitingTiles].filter((tile) => tile !== mainTile && tile.key !== mainId);
  const all = [...screenTiles, ...tiles, ...waitingTiles];

  if (minimized) {
    return (
      <div className={styles.callMini} role="region" aria-label="Cuộc gọi đang diễn ra">
        <strong title={peerNote ?? undefined}>{elapsed || <WaitingLabel text={waitingText} />}</strong>
        <RecordButton snapshot={snapshot} controller={controller} compact />
        <button type="button" className={`${styles.ctl} ${!snapshot.micOn ? styles.ctlOff : ''}`} aria-label={snapshot.micOn ? 'Tắt micro' : 'Bật micro'} title={snapshot.micOn ? 'Tắt micro (mọi người sẽ không nghe thấy bạn)' : 'Bật micro'} onClick={() => void controller.toggleMic()}>
          {snapshot.micOn ? <Mic aria-hidden="true" /> : <MicOff aria-hidden="true" />}
        </button>
        <button type="button" className={styles.ctl} aria-label="Mở lại cuộc gọi" title="Mở lại cửa sổ cuộc gọi" onClick={() => setMinimized(false)}>
          <Maximize2 aria-hidden="true" />
        </button>
        <button type="button" className={`${styles.ctl} ${styles.ctlLeave}`} aria-label="Rời cuộc gọi" title="Rời cuộc gọi" onClick={() => void controller.hangup()}>
          <PhoneOff aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <div className={styles.callWindow} role="dialog" aria-modal="true" aria-label={title}>
      <div className={styles.callTop}>
        <strong>{title}</strong>
        <span className={styles.callBadge}>{meeting ? 'Họp' : call?.media === 'video' ? 'Video' : 'Thoại'}</span>
        {elapsed ? (
          <span className={styles.callBadge}>{elapsed}</span>
        ) : meeting || (snapshot.connection !== 'connected' && waitingText !== 'Đang đổ chuông') ? null : (
          // Đường truyền của chính mình đang nối/nối lại thì nhãn cảnh báo bên cạnh đã nói, không lặp "Đang kết nối…" hai lần.
          <span className={styles.callBadge} aria-live="polite">
            <WaitingLabel text={waitingText} />
          </span>
        )}
        {elapsed && peerNote ? (
          <span className={`${styles.callBadge} ${styles.callBadgeWarn} ${styles.callBadgeNote}`} role="status" title={peerNote}>
            {peerNote}
          </span>
        ) : null}
        {snapshot.isHost ? <span className={styles.callBadge}>Chủ phòng</span> : null}
        {snapshot.connection !== 'connected' ? <span className={`${styles.callBadge} ${styles.callBadgeWarn}`}>{snapshot.connection === 'reconnecting' ? 'Đang kết nối lại…' : 'Đang kết nối…'}</span> : null}
        {snapshot.connection === 'connected' && (snapshot.quality === 'poor' || snapshot.quality === 'lost') ? (
          <span className={`${styles.callBadge} ${styles.callBadgeWarn}`} role="status" title="Đường truyền của bạn đang kém, tiếng/hình có thể bị giật">
            {snapshot.quality === 'lost' ? <WifiOff aria-hidden="true" size={12} /> : <Wifi aria-hidden="true" size={12} />} Mạng yếu
          </span>
        ) : null}
        <span className={styles.spacer} />
        {meeting ? (
          <button type="button" className={styles.ctl} aria-label="Sao chép link cuộc họp" title="Sao chép link cuộc họp để mời người khác" onClick={() => void copyLink()}>
            <Link2 aria-hidden="true" />
          </button>
        ) : null}
        <button type="button" className={styles.ctl} aria-label={layout === 'grid' ? 'Chuyển sang chế độ diễn giả' : 'Chuyển sang chế độ lưới'} title={layout === 'grid' ? 'Chế độ diễn giả' : 'Chế độ lưới'} onClick={() => controller.setLayout(layout === 'grid' ? 'speaker' : 'grid')}>
          {layout === 'grid' ? <Presentation aria-hidden="true" /> : <LayoutGrid aria-hidden="true" />}
        </button>
        {fullscreen.supported ? (
          <button type="button" className={`${styles.ctl} ${fullscreen.active ? styles.ctlOn : ''}`} aria-pressed={fullscreen.active} aria-label={fullscreen.active ? 'Thoát toàn màn hình' : 'Toàn màn hình'} title={fullscreen.active ? 'Thoát toàn màn hình (Esc)' : 'Toàn màn hình'} onClick={fullscreen.toggle}>
            {fullscreen.active ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}
          </button>
        ) : null}
        {standalone ? null : (
          <button type="button" className={styles.ctl} aria-label="Thu nhỏ cuộc gọi" title="Thu nhỏ cuộc gọi để dùng tiếp trang" onClick={() => setMinimized(true)}>
            <Minimize2 aria-hidden="true" />
          </button>
        )}
      </div>

      <div className={styles.callBody}>
        {snapshot.connection === 'reconnecting' ? (
          <div className={styles.banner} role="status">
            Mất kết nối, đang kết nối lại… Cuộc gọi vẫn giữ, có mạng lại là nghe tiếp.
          </div>
        ) : null}
        {snapshot.audioBlocked && snapshot.connection !== 'reconnecting' ? (
          <button type="button" className={`${styles.banner} ${styles.bannerAction}`} onClick={() => controller.startAudio()}>
            <Volume2 aria-hidden="true" size={16} /> Bấm để bật âm thanh
          </button>
        ) : null}
        {snapshot.recordingBy.length > 0 ? (
          <div className={`${styles.banner} ${styles.recBanner}`} role="status">
            <Circle aria-hidden="true" className={styles.recIcon} />
            {snapshot.recordingBy.map((id) => (id === snapshot.me ? 'Bạn' : nameOf(id))).join(', ')} đang ghi âm cuộc {meeting ? 'họp' : 'gọi'} này.
          </div>
        ) : null}
        <div className={styles.stage}>
          {layout === 'grid' && !sharer ? (
            <div className={styles.grid} style={{ gridTemplateColumns: `repeat(${columnsFor(all.length)}, minmax(0, 1fr))` }}>
              {all}
            </div>
          ) : (
            <>
              <div className={styles.speakerMain}>{mainTile}</div>
              <div className={styles.strip}>{strip}</div>
            </>
          )}
        </div>
        {panel === 'chat' ? <ChatPanel snapshot={snapshot} controller={controller} /> : null}
        {panel === 'people' ? <PeoplePanel snapshot={snapshot} controller={controller} onAdd={() => setAdding(true)} /> : null}
      </div>

      <div className={styles.controls} role="toolbar" aria-label="Điều khiển cuộc gọi">
        <button type="button" className={`${styles.ctl} ${!snapshot.micOn ? styles.ctlOff : ''}`} aria-pressed={snapshot.micOn} aria-label={snapshot.micOn ? 'Tắt micro' : 'Bật micro'} title={snapshot.micOn ? 'Tắt micro (mọi người sẽ không nghe thấy bạn)' : 'Bật micro'} onClick={() => void controller.toggleMic()}>
          {snapshot.micOn ? <Mic aria-hidden="true" /> : <MicOff aria-hidden="true" />}
        </button>
        <button type="button" className={`${styles.ctl} ${!snapshot.cameraOn ? styles.ctlOff : ''}`} aria-pressed={snapshot.cameraOn} aria-label={snapshot.cameraOn ? 'Tắt camera' : 'Bật camera'} title={snapshot.cameraOn ? 'Tắt camera (mọi người sẽ không thấy hình của bạn)' : 'Bật camera'} onClick={() => void controller.toggleCamera()}>
          {snapshot.cameraOn ? <Video aria-hidden="true" /> : <VideoOff aria-hidden="true" />}
        </button>
        {canShare ? (
          <button type="button" className={`${styles.ctl} ${snapshot.screenOn ? styles.ctlOn : ''}`} aria-pressed={snapshot.screenOn} aria-label={snapshot.screenOn ? 'Dừng chia sẻ màn hình' : 'Chia sẻ màn hình'} title={snapshot.screenOn ? 'Dừng chia sẻ màn hình' : 'Chia sẻ màn hình, cửa sổ hoặc thẻ trình duyệt cho mọi người xem'} onClick={() => void controller.toggleScreen()}>
            {snapshot.screenOn ? <MonitorOff aria-hidden="true" /> : <MonitorUp aria-hidden="true" />}
          </button>
        ) : null}
        <RecordButton snapshot={snapshot} controller={controller} />
        <button type="button" className={`${styles.ctl} ${panel === 'people' ? styles.ctlOn : ''}`} aria-pressed={panel === 'people'} aria-label="Người tham gia" title="Xem danh sách người tham gia" onClick={() => setPanel(panel === 'people' ? null : 'people')}>
          <Users aria-hidden="true" />
        </button>
        <button type="button" className={`${styles.ctl} ${panel === 'chat' ? styles.ctlOn : ''}`} aria-pressed={panel === 'chat'} aria-label={meeting ? 'Chat trong cuộc họp' : 'Chat trong cuộc gọi'} title="Chat trong cuộc họp/cuộc gọi: tin, biểu tượng, tệp (chỉ người đang ở trong cuộc thấy, không lưu lại)" onClick={() => setPanel(panel === 'chat' ? null : 'chat')}>
          <MessageSquare aria-hidden="true" />
          {snapshot.unreadChat > 0 ? <span className={styles.ctlDot} aria-label={`${snapshot.unreadChat} tin chưa đọc`} /> : null}
        </button>
        {canInvite(snapshot) ? (
          <button type="button" className={styles.ctl} aria-label="Mời thêm người" title={meeting ? 'Mời thêm người vào cuộc họp' : 'Mời thêm người vào cuộc gọi'} onClick={() => setAdding(true)}>
            <UserPlus aria-hidden="true" />
          </button>
        ) : null}
        <div style={{ position: 'relative' }}>
          <button type="button" className={`${styles.ctl} ${menu ? styles.ctlOn : ''}`} aria-haspopup="dialog" aria-expanded={menu} aria-label="Thiết bị" title="Chọn micro, camera và loa" onClick={() => setMenu((open) => !open)}>
            <Settings aria-hidden="true" />
          </button>
          {menu ? <DeviceMenu snapshot={snapshot} controller={controller} /> : null}
        </div>
        <button type="button" className={`${styles.ctl} ${styles.ctlLeave}`} aria-label={meeting ? 'Rời cuộc họp' : 'Rời cuộc gọi'} title={meeting ? 'Rời cuộc họp (cuộc họp vẫn tiếp tục với người còn lại)' : 'Rời cuộc gọi'} onClick={() => void controller.hangup()}>
          <PhoneOff aria-hidden="true" /> Rời
        </button>
        {snapshot.isHost && call && call.participants.filter((p) => p.status === 'joined').length > 1 ? (
          <button type="button" className={`${styles.ctl} ${styles.ctlLeave}`} aria-label="Kết thúc cho tất cả" title={meeting ? 'Kết thúc cuộc họp cho tất cả mọi người' : 'Kết thúc cuộc gọi cho tất cả mọi người'} onClick={() => void controller.endForAll()}>
            <X aria-hidden="true" /> Kết thúc cho tất cả
          </button>
        ) : null}
      </div>
      {adding ? <AddPeopleDialog snapshot={snapshot} controller={controller} onClose={() => setAdding(false)} /> : null}
    </div>
  );
}
