import type { CallClientStage } from '@enterprise-platform/contracts-realtime';
import type { CallParticipantView, LocalMicEvent } from './call-room';

/**
 * Tiếng của NGƯỜI KIA trong cuộc 1-1 (thoại và video), theo máy này: dùng chung cho cuộc gọi nội bộ (`CallController`) và cuộc gọi với khách ERP Connect
 * (cổng khách, khung đối tác qua cầu nối), để hai bên hiện giống nhau và báo cùng các mốc đo đạc.
 *
 * Sự cố 29/12 (cuộc 17031500): người nhận vào phòng sau 1,8 giây nhưng micro của họ tới máy chủ 13 giây sau; người gọi đã hiện "đang nói chuyện" và chạy
 * đồng hồ khi chưa có tiếng. Từ đây đồng hồ chỉ chạy khi THẬT SỰ có tiếng:
 * - `absent`: người kia chưa vào phòng (đổ chuông / đang kết nối như cũ).
 * - `waiting`: người kia đã vào phòng mà chưa nghe được tiếng thật: "Đang chờ tiếng…", không đếm giờ.
 * - `heard`: đã nhận được tiếng thật (`audio_heard`), hoặc người kia có micro nhưng tự tắt (đã phát rồi tắt tiếng): đếm giờ từ `since`.
 * - `no_mic`: người kia vào phòng đã {@link PEER_NO_MIC_MS} mà vẫn chưa PHÁT micro: "Chưa nghe được tiếng của <tên>", vẫn đếm giờ từ `since` (họ có thể
 *   vẫn nghe mình). Đã phát micro mà chưa có gói tiếng thì vẫn là `waiting`, không phải `no_mic`. Micro của họ tới muộn thì thành `heard`: dòng báo biến
 *   mất, đồng hồ chạy tiếp (không về 0).
 * Đã đếm giờ thì không quay lại `waiting`. Cùng luật với app mobile.
 */
export type PeerAudio =
  | { readonly status: 'absent' }
  | { readonly status: 'waiting' }
  | { readonly status: 'heard'; readonly since: number }
  | { readonly status: 'no_mic'; readonly since: number; readonly peerId: string };

/** Người kia vào phòng chừng này mà chưa có micro của họ: thôi chờ, hiện "Chưa nghe được tiếng của <tên>" và đếm giờ. */
export const PEER_NO_MIC_MS = 10_000;

export const PEER_AUDIO_ABSENT: PeerAudio = { status: 'absent' };
export const PEER_AUDIO_WAITING_TEXT = 'Đang chờ tiếng…';

export interface PeerAudioMark {
  readonly stage: Extract<CallClientStage, 'remote_mic' | 'audio_heard'>;
  readonly detail?: string;
}

export interface PeerAudioUpdate {
  readonly peerAudio: PeerAudio;
  /** Mốc đo đạc cần ghi (mỗi mốc một lần mỗi cuộc). */
  readonly marks: readonly PeerAudioMark[];
  /** Gọi lại `update` sau chừng này (mốc 10 giây chưa có micro); `null` = không cần. */
  readonly recheckInMs: number | null;
}

/** Hai trạng thái giống nhau (để khỏi vẽ lại giao diện). */
export function samePeerAudio(a: PeerAudio | null, b: PeerAudio | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.status !== b.status) return false;
  if (a.status === 'heard' && b.status === 'heard') return a.since === b.since;
  if (a.status === 'no_mic' && b.status === 'no_mic') return a.since === b.since && a.peerId === b.peerId;
  return true;
}

/** Đã có micro của người này về máy mình (đã phát và đã đăng ký nhận). Phòng giả cũ không báo thông tin micro: có mặt là đủ. */
function micReceived(view: CallParticipantView): boolean {
  if (view.audioPublished === undefined && view.audioReceived === undefined) return true;
  return view.audioReceived === true;
}

/** Người này đã phát micro (kể cả đang tắt tiếng). Phòng giả cũ không báo thông tin micro: coi như có. */
function micPublished(view: CallParticipantView): boolean {
  if (view.audioPublished === undefined && view.audioReceived === undefined) return true;
  return view.audioPublished === true || view.audioReceived === true;
}

/** Tiếng của người này đã thật sự về tới máy; phòng không đo tiếng thật (`audioHeard` vắng) thì coi nhận được luồng tiếng là có tiếng, như trước. */
function heardFrom(view: CallParticipantView): boolean {
  if (view.audioHeard !== undefined) return view.audioHeard;
  return micReceived(view);
}

/** Người kia có micro nhưng tự tắt (đã phát rồi tắt tiếng): vẫn coi là thông. */
function mutedWithMic(view: CallParticipantView): boolean {
  return view.audioPublished === true && !view.micOn;
}

/**
 * Theo dõi {@link PeerAudio} của một cuộc 1-1 qua các lần phòng đổi. Thuần (không hẹn giờ, không gửi gì): bộ điều khiển gọi {@link update} mỗi khi phòng
 * đổi và khi tới `recheckInMs`, rồi tự ghi mốc / hẹn giờ.
 */
export class PeerAudioTracker {
  /** Lần đầu thấy từng người khác trong phòng (giờ máy này). */
  private readonly seenAt = new Map<string, number>();
  private state: PeerAudio = PEER_AUDIO_ABSENT;
  private remoteMicMarked = false;
  private heardMarked = false;

  /** Cuộc mới: quên hết. */
  reset(): void {
    this.seenAt.clear();
    this.state = PEER_AUDIO_ABSENT;
    this.remoteMicMarked = false;
    this.heardMarked = false;
  }

  get current(): PeerAudio {
    return this.state;
  }

  update(participants: readonly CallParticipantView[], now: number): PeerAudioUpdate {
    const remotes = participants.filter((participant) => !participant.isLocal);
    for (const remote of remotes) if (!this.seenAt.has(remote.identity)) this.seenAt.set(remote.identity, now);
    const marks: PeerAudioMark[] = [];
    const withMic = remotes.find(micReceived);
    if (withMic && !this.remoteMicMarked) {
      this.remoteMicMarked = true;
      const seen = this.seenAt.get(withMic.identity);
      marks.push({ stage: 'remote_mic', ...(seen !== undefined ? { detail: `ms=${Math.max(0, now - seen)}` } : {}) });
    }
    // `audio_heard` chỉ khi phòng đo được tiếng thật (không suy từ phòng không đo).
    if (!this.heardMarked && remotes.some((remote) => remote.audioHeard === true)) {
      this.heardMarked = true;
      marks.push({ stage: 'audio_heard' });
    }
    let recheckInMs: number | null = null;
    const previous = this.state;
    if (previous.status !== 'heard') {
      if (remotes.some((remote) => heardFrom(remote) || mutedWithMic(remote))) {
        // Đang đếm theo nhánh "chưa có micro" thì đếm tiếp, không về 0.
        this.state = { status: 'heard', since: previous.status === 'no_mic' ? previous.since : now };
      } else if (previous.status === 'no_mic') {
        // Micro của họ tới muộn (đã phát, có thể chưa có gói tiếng): thôi dòng báo, đồng hồ chạy tiếp.
        if (remotes.some(micPublished)) this.state = { status: 'heard', since: previous.since };
      } else {
        const silent = remotes.filter((remote) => !micPublished(remote));
        if (remotes.length === 0) {
          this.state = PEER_AUDIO_ABSENT;
        } else {
          const first = silent.reduce<CallParticipantView | null>((best, remote) => {
            if (!best) return remote;
            return (this.seenAt.get(remote.identity) ?? now) < (this.seenAt.get(best.identity) ?? now) ? remote : best;
          }, null);
          const since = first ? (this.seenAt.get(first.identity) ?? now) : now;
          if (first && now - since >= PEER_NO_MIC_MS) {
            this.state = { status: 'no_mic', since: now, peerId: first.identity };
          } else {
            this.state = { status: 'waiting' };
            if (first) recheckInMs = PEER_NO_MIC_MS - (now - since);
          }
        }
      }
    }
    return { peerAudio: this.state, marks, recheckInMs };
  }
}

/** Mốc đo đạc của một diễn biến mở micro ({@link LocalMicEvent}). */
export function localMicMark(event: LocalMicEvent): { readonly stage: Extract<CallClientStage, 'mic_opening' | 'mic_published' | 'mic_failed'>; readonly detail?: string } {
  if (event.stage === 'opening') return { stage: 'mic_opening' };
  if (event.stage === 'published') return { stage: 'mic_published', detail: `ms=${Math.max(0, Math.round(event.ms))}` };
  return { stage: 'mic_failed', detail: event.reason };
}

/**
 * Dòng trạng thái của cuộc 1-1 theo {@link PeerAudio}: `clockFrom` (đếm giờ từ đây; `null` = không đếm), `text` khi không đếm ("Đang chờ tiếng…"), `note` kèm
 * đồng hồ ("Chưa nghe được tiếng của <tên>"). `null` khi người kia chưa vào phòng (giao diện giữ chữ cũ: đổ chuông / đang kết nối).
 */
export function peerAudioLine(
  peerAudio: PeerAudio | null,
  nameOf: (id: string) => string,
): { readonly clockFrom: number | null; readonly text?: string; readonly note?: string } | null {
  if (!peerAudio || peerAudio.status === 'absent') return null;
  if (peerAudio.status === 'waiting') return { clockFrom: null, text: PEER_AUDIO_WAITING_TEXT };
  if (peerAudio.status === 'no_mic') return { clockFrom: peerAudio.since, note: `Chưa nghe được tiếng của ${nameOf(peerAudio.peerId)}` };
  return { clockFrom: peerAudio.since };
}
