/**
 * Phần đo của một thiết bị thử (dùng chung cho trang nhân viên và trang khách): nhật ký sự kiện có mốc thời gian, đo tiếng/hình NHẬN được
 * bằng `getStats` của WebRTC (inbound-rtp: gói tới + năng lượng tiếng đã giải mã), đường truyền đang dùng (UDP/TCP), giả lập rớt mạng LiveKit.
 */

export interface ProbeEvent {
  readonly t: number;
  readonly type: string;
  readonly [key: string]: unknown;
}

interface HeardEntry {
  first: number | null;
  last: number | null;
  bytes: number;
  energy: number;
  packets: number;
  samples: number;
  /** Mức tiếng (RMS 0..1) của lần lấy mẫu gần nhất có tiếng. */
  level: number;
  /** Mức tiếng lớn nhất đã đo (để hiệu chỉnh ngưỡng). */
  peak: number;
  /** Lần cuối thấy gói tiếng mới tới. */
  lastPacketAt: number | null;
  /** Các mốc lấy mẫu "nghe được" (mỗi 100 ms), giữ 3000 mốc gần nhất. */
  timeline: number[];
}

interface SeenEntry {
  first: number | null;
  last: number | null;
  frames: number;
  width: number;
  height: number;
  timeline: number[];
}

/** Ngưỡng mức tiếng (RMS 0..1, ~ -50 dBFS): trên mức này là tiếng bíp của micro giả, dưới là im lặng/tiếng nền. */
const AUDIBLE_LEVEL = 0.003;

/** `room()` trả phòng `livekit-client` hiện tại của thiết bị (hoặc null). */
export function createProbe(room: () => any) {
  const events: ProbeEvent[] = [];
  const log = (type: string, fields: Record<string, unknown> = {}) => {
    events.push({ t: Date.now(), type, ...fields });
    if (events.length > 5_000) events.splice(0, events.length - 5_000);
  };

  const heard: Record<string, HeardEntry> = {};
  const seen: Record<string, SeenEntry> = {};
  const lastAudio = new Map<string, { bytes: number; energy: number; duration: number; packets: number }>();
  const lastVideo = new Map<string, { frames: number }>();
  let sent = { bytes: 0, at: 0 };

  async function sample(): Promise<void> {
    const current = room();
    if (!current || current.state !== 'connected') return;
    const now = Date.now();
    for (const participant of current.remoteParticipants.values()) {
      const identity = String(participant.identity).toLowerCase();
      for (const publication of participant.trackPublications.values()) {
        const receiver = publication.track?.receiver as RTCRtpReceiver | undefined;
        if (!receiver) continue;
        const report = await receiver.getStats();
        report.forEach((stat: any) => {
          if (stat.type !== 'inbound-rtp') return;
          const key = `${identity}:${publication.trackSid}`;
          if (stat.kind === 'audio') {
            const prev = lastAudio.get(key);
            const next = {
              bytes: Number(stat.bytesReceived ?? 0),
              energy: Number(stat.totalAudioEnergy ?? 0),
              duration: Number(stat.totalSamplesDuration ?? 0),
              packets: Number(stat.packetsReceived ?? 0),
            };
            lastAudio.set(key, next);
            const entry = (heard[identity] ??= { first: null, last: null, bytes: 0, energy: 0, packets: 0, samples: 0, level: 0, peak: 0, lastPacketAt: null, timeline: [] });
            entry.bytes = next.bytes;
            entry.energy = next.energy;
            entry.packets = next.packets;
            entry.samples = next.duration;
            if (!prev) return;
            if (next.packets > prev.packets) entry.lastPacketAt = now;
            const energy = next.energy - prev.energy;
            const duration = next.duration - prev.duration;
            const level = duration > 0 && energy > 0 ? Math.sqrt(energy / duration) : 0;
            entry.peak = Math.max(entry.peak, level);
            // "Nghe được": tiếng đã giải mã có mức rõ (không phải im lặng/tiếng nền DTX) VÀ gói tiếng vẫn đang tới (không phải đoạn "che lỗi"
            // bộ giải mã tự sinh khi mất gói).
            if (level > AUDIBLE_LEVEL && entry.lastPacketAt !== null && now - entry.lastPacketAt <= 600) {
              entry.first ??= now;
              entry.last = now;
              entry.level = level;
              entry.timeline.push(now);
              if (entry.timeline.length > 3_000) entry.timeline.splice(0, entry.timeline.length - 3_000);
            }
          } else if (stat.kind === 'video') {
            const prev = lastVideo.get(key);
            const frames = Number(stat.framesDecoded ?? 0);
            lastVideo.set(key, { frames });
            const entry = (seen[identity] ??= { first: null, last: null, frames: 0, width: 0, height: 0, timeline: [] });
            entry.frames = frames;
            entry.width = Number(stat.frameWidth ?? entry.width);
            entry.height = Number(stat.frameHeight ?? entry.height);
            if (prev && frames > prev.frames) {
              entry.first ??= now;
              entry.last = now;
              entry.timeline.push(now);
              if (entry.timeline.length > 3_000) entry.timeline.splice(0, entry.timeline.length - 3_000);
            }
          }
        });
      }
    }
    for (const publication of current.localParticipant.audioTrackPublications.values()) {
      const sender = publication.track?.sender as RTCRtpSender | undefined;
      if (!sender) continue;
      const report = await sender.getStats();
      report.forEach((stat: any) => {
        if (stat.type === 'outbound-rtp' && stat.kind === 'audio') sent = { bytes: Number(stat.bytesSent ?? 0), at: now };
      });
    }
  }

  let sampling = false;
  setInterval(() => {
    if (sampling) return;
    sampling = true;
    void sample()
      .catch(() => undefined)
      .finally(() => {
        sampling = false;
      });
  }, 100);

  /** Cặp ứng viên đang dùng của đường nhận (UDP hay TCP, trực tiếp hay relay). */
  async function transport(): Promise<{ protocol: string | null; candidateType: string | null; relayProtocol: string | null } | null> {
    const current = room();
    if (!current) return null;
    for (const participant of current.remoteParticipants.values()) {
      for (const publication of participant.trackPublications.values()) {
        const receiver = publication.track?.receiver as RTCRtpReceiver | undefined;
        if (!receiver) continue;
        const report = await receiver.getStats();
        const all = new Map<string, any>();
        report.forEach((stat: any) => all.set(stat.id, stat));
        for (const stat of all.values()) {
          if (stat.type !== 'transport' || !stat.selectedCandidatePairId) continue;
          const pair = all.get(stat.selectedCandidatePairId);
          const local = pair ? all.get(pair.localCandidateId) : undefined;
          const remote = pair ? all.get(pair.remoteCandidateId) : undefined;
          return { protocol: remote?.protocol ?? local?.protocol ?? null, candidateType: local?.candidateType ?? null, relayProtocol: local?.relayProtocol ?? null };
        }
      }
    }
    return null;
  }

  return {
    events,
    log,
    sent: () => ({ ...sent }),
    heard: () => {
      const out: Record<string, Omit<HeardEntry, 'timeline'> & { count: number }> = {};
      for (const [identity, entry] of Object.entries(heard)) {
        const { timeline, ...rest } = entry;
        out[identity] = { ...rest, count: timeline.length };
      }
      return out;
    },
    /** Lần đầu nghe được `identity` kể từ mốc `since` (ms), hoặc null. */
    heardAfter: (identity: string, since: number): number | null => heard[identity.toLowerCase()]?.timeline.find((at) => at >= since) ?? null,
    /** Khoảng lặng dài nhất (ms) khi nghe `identity` trong [from, to] (tính cả hai đầu). */
    longestGap: (identity: string, from: number, to: number): number => {
      const points = (heard[identity.toLowerCase()]?.timeline ?? []).filter((at) => at >= from && at <= to);
      let gap = 0;
      let previousAt = from;
      for (const at of points) {
        gap = Math.max(gap, at - previousAt);
        previousAt = at;
      }
      return Math.max(gap, to - previousAt);
    },
    audibleCount: (identity: string, from: number, to: number): number => (heard[identity.toLowerCase()]?.timeline ?? []).filter((at) => at >= from && at <= to).length,
    seen: () => {
      const out: Record<string, Omit<SeenEntry, 'timeline'>> = {};
      for (const [identity, entry] of Object.entries(seen)) {
        const { timeline, ...rest } = entry;
        void timeline;
        out[identity] = rest;
      }
      return out;
    },
    seenAfter: (identity: string, since: number): number | null => seen[identity.toLowerCase()]?.timeline.find((at) => at >= since) ?? null,
    transport,
    liveKit: () => {
      const current = room();
      if (!current) return null;
      return {
        state: current.state,
        name: current.name,
        local: current.localParticipant?.identity ?? null,
        remotes: [...current.remoteParticipants.values()].map((p: any) => String(p.identity).toLowerCase()),
        micPublished: Boolean(current.localParticipant?.isMicrophoneEnabled),
        cameraPublished: Boolean(current.localParticipant?.isCameraEnabled),
        canPlaybackAudio: current.canPlaybackAudio,
      };
    },
    async simulate(scenario: string): Promise<string> {
      const current = room();
      if (!current) return 'no-room';
      log('act:simulate', { scenario });
      try {
        await current.simulateScenario(scenario);
        return 'ok';
      } catch (error) {
        return `error: ${String((error as Error)?.message ?? error)}`;
      }
    },
    mark: (type: string, fields: Record<string, unknown> = {}) => log(`mark:${type}`, fields),
  };
}

/** Lấy các socket.io mà trang tạo (qua lớp bọc `shims/socket-io-client.ts`). */
export function sockets(): any[] {
  return ((globalThis as unknown as { __robotSockets?: unknown[] }).__robotSockets ?? []) as any[];
}
