/**
 * Khung chạy kịch bản: mỗi kịch bản có các "điều kiện đạt" rõ ràng (check), số đo (metric, có thể kèm ngưỡng), ghi chú quan sát và bằng chứng.
 * Kịch bản không dựng được thì `skip(lý do)`: được ghi rõ trong báo cáo, không bỏ âm thầm.
 */
import { RoomServiceClient } from 'livekit-server-sdk';
import { callRoomName, type CallState } from '@enterprise-platform/contracts-realtime';
import { callMetaOf, parseCallEndedPayload } from '../../../packages/platform/chat/src/lib/call-message';
import { callCardText, parseCallCard } from '../../../packages/features/chat/src/lib/call-card';
import type { Device, DeviceFactory, DeviceOptions } from './browser';
import type { FakeConversation, FakeCore, FakeUser } from './core-fake';
import type { PublishedEvent, RobotServer } from './server';

export type ScenarioStatus = 'pass' | 'fail' | 'error' | 'skip';

export interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: string;
  /** Điều kiện là MỤC TIÊU cho nhánh sửa (hành vi hiện tại đã biết là chưa có). */
  readonly target?: boolean;
}

export interface Metric {
  readonly name: string;
  readonly ms: number | null;
  readonly limitMs?: number;
  readonly unit?: 'ms' | 'count' | 'sec';
}

export interface ScenarioResult {
  readonly id: string;
  readonly title: string;
  status: ScenarioStatus;
  durationMs: number;
  readonly checks: Check[];
  readonly metrics: Metric[];
  readonly notes: string[];
  readonly evidence: string[];
  error?: string;
  skipReason?: string;
}

export interface Scenario {
  readonly id: string;
  readonly title: string;
  /** Chạy lâu (> 40 giây): bỏ được bằng `--nhanh`. */
  readonly slow?: boolean;
  readonly timeoutMs: number;
  run(ctx: ScenarioContext): Promise<void>;
}

export interface RobotEnv {
  readonly core: FakeCore;
  readonly server: RobotServer;
  readonly devices: DeviceFactory;
  readonly liveKitAdmin: RoomServiceClient;
  readonly ringTimeoutMs: number;
  /** LiveKit có gửi webhook sự kiện phòng tới máy chủ robot không (`--webhook`). */
  readonly webhook: boolean;
  readonly log: (message: string) => void;
}

export class SkipScenario extends Error {}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class ScenarioContext {
  private readonly opened: Device[] = [];

  constructor(
    readonly env: RobotEnv,
    readonly result: ScenarioResult,
  ) {}

  get core(): FakeCore {
    return this.env.core;
  }

  get server(): RobotServer {
    return this.env.server;
  }

  get tenantId(): string {
    return this.env.core.tenantId;
  }

  check(name: string, ok: boolean, detail?: string, options: { target?: boolean } = {}): boolean {
    this.result.checks.push({ name, ok, ...(detail ? { detail } : {}), ...(options.target ? { target: true } : {}) });
    this.env.log(`  ${ok ? 'ĐẠT ' : 'KHÔNG'} ${name}${detail ? ` (${detail})` : ''}`);
    return ok;
  }

  /** Số đo (ms). Có `limitMs` thì thành một điều kiện đạt "≤ ngưỡng". */
  metric(name: string, ms: number | null, limitMs?: number): number | null {
    this.result.metrics.push({ name, ms, ...(limitMs !== undefined ? { limitMs } : {}) });
    this.env.log(`  đo: ${name} = ${ms === null ? 'không đo được' : `${ms} ms`}${limitMs !== undefined ? ` (ngưỡng ≤ ${limitMs} ms)` : ''}`);
    if (limitMs !== undefined) this.result.checks.push({ name: `${name} ≤ ${limitMs} ms`, ok: ms !== null && ms <= limitMs, detail: ms === null ? 'không đo được' : `${ms} ms` });
    return ms;
  }

  count(name: string, value: number): void {
    this.result.metrics.push({ name, ms: value, unit: 'count' });
  }

  note(text: string): void {
    this.result.notes.push(text);
    this.env.log(`  ghi chú: ${text}`);
  }

  evidence(text: string): void {
    this.result.evidence.push(text);
  }

  skip(reason: string): never {
    throw new SkipScenario(reason);
  }

  user(label: string): FakeUser {
    return this.env.core.user(`${this.result.id}-${label}`);
  }

  conversation(members: readonly FakeUser[], kind?: FakeConversation['kind']): FakeConversation {
    return this.env.core.conversation(members, kind);
  }

  async open(label: string, user: FakeUser, options: DeviceOptions = {}): Promise<Device> {
    const device = await this.env.devices.open(`${this.result.id}:${label}`, user, options);
    this.opened.push(device);
    return device;
  }

  async openCustomer(label: string, customer: FakeUser, token: string): Promise<Device> {
    const device = await this.env.devices.openCustomer(`${this.result.id}:${label}`, customer, token);
    this.opened.push(device);
    return device;
  }

  /** Cửa sổ cuộc gọi riêng của web (trang mới, cùng phiên với `of`). Đóng theo ngữ cảnh của `of`. */
  openWindow(of: Device, label: string): Promise<Device> {
    return this.env.devices.openWindow(of, `${this.result.id}:${label}`);
  }

  async closeDevice(device: Device): Promise<void> {
    await this.env.devices.close(device);
  }

  async closeAll(): Promise<void> {
    for (const device of this.opened.splice(0)) await this.env.devices.close(device);
  }

  async waitFor(probe: () => Promise<boolean>, timeoutMs: number, intervalMs = 100): Promise<boolean> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      if (await probe().catch(() => false)) return true;
      if (Date.now() >= until) return false;
      await sleep(intervalMs);
    }
  }

  /**
   * Người gọi bấm gọi; chờ người gọi có mã cuộc gọi và từng thiết bị nhận hiện cuộc gọi đến. Trả mã cuộc gọi, mốc bấm gọi, mốc từng máy đổ chuông
   * (theo đồng hồ của trang, cùng một máy nên so được).
   */
  async ring(input: {
    readonly caller: Device;
    readonly callees: readonly Device[];
    readonly conversationId: string;
    readonly media?: 'audio' | 'video';
    readonly timeoutMs?: number;
  }): Promise<{ callId: string | null; startAt: number; ringAt: Map<Device, number | null>; callerState: Awaited<ReturnType<Device['state']>> }> {
    const { caller, callees } = input;
    const startAt = await caller.start(input.conversationId, input.media ?? 'audio');
    await caller.waitState('(s) => Boolean(s.call && s.call.callId) || s.phase === "ended" || (s.phase === "idle" && s.error)', input.timeoutMs ?? 10_000);
    const callerState = await caller.state();
    const callId = callerState.call?.callId ?? null;
    const ringAt = new Map<Device, number | null>();
    for (const callee of callees) {
      if (!callId) {
        ringAt.set(callee, null);
        continue;
      }
      const ok = await callee.waitState('(s, id) => s.incoming && s.incoming.callId === id', input.timeoutMs ?? 10_000, callId);
      ringAt.set(callee, ok ? await callee.eventAt('snap:incoming', startAt, { callId }) : null);
    }
    return { callId, startAt, ringAt, callerState };
  }

  /** Mọi cặp trong nhóm nghe được nhau kể từ `since`: trả mốc muộn nhất (khi cặp cuối cùng nghe được) hoặc null + những cặp chưa nghe. */
  async hearEachOther(devices: readonly Device[], since: number, timeoutMs: number): Promise<{ at: number | null; missing: string[]; pairs: Map<string, number | null> }> {
    const pairs = new Map<string, number | null>();
    const until = Date.now() + timeoutMs;
    for (;;) {
      let complete = true;
      for (const listener of devices) {
        for (const speaker of devices) {
          if (listener === speaker || listener.userId === speaker.userId) continue;
          const key = `${listener.label}<-${speaker.label}`;
          if (pairs.get(key)) continue;
          const at = await listener.heardAfter(speaker.userId, since);
          pairs.set(key, at);
          if (at === null) complete = false;
        }
      }
      if (complete || Date.now() >= until) break;
      await sleep(100);
    }
    const missing = [...pairs.entries()].filter(([, at]) => at === null).map(([key]) => key);
    const times = [...pairs.values()].filter((at): at is number => at !== null);
    return { at: missing.length === 0 && times.length > 0 ? Math.max(...times) : null, missing, pairs };
  }

  /** Khoảng lặng dài nhất giữa mọi cặp trong [from, to]. */
  async worstGap(devices: readonly Device[], from: number, to: number): Promise<{ gap: number; pair: string }> {
    let worst = { gap: 0, pair: '' };
    for (const listener of devices) {
      for (const speaker of devices) {
        if (listener === speaker || listener.userId === speaker.userId) continue;
        const gap = await listener.longestGap(speaker.userId, from, to);
        if (gap > worst.gap) worst = { gap, pair: `${listener.label}<-${speaker.label}` };
      }
    }
    return worst;
  }

  /** Mốc thiết bị vào giai đoạn "đã kết thúc" (hoặc mất chuông rồi về rảnh) kể từ `since`. */
  async endedAt(device: Device, since: number, timeoutMs: number): Promise<number | null> {
    const ok = await device.waitState('(s) => s.phase === "ended" || (s.phase === "idle" && !s.incoming)', timeoutMs);
    if (!ok) return null;
    const events = await device.events(since);
    const hit = events.find((e) => (e.type === 'snap:phase' && (e['phase'] === 'ended' || e['phase'] === 'idle')) || (e.type === 'snap:incoming' && e['callId'] === null));
    return hit ? hit.t : null;
  }

  published(callId: string, type?: string): PublishedEvent[] {
    return this.env.server.published.filter((event) => event.callId === callId && (!type || event.type === type));
  }

  record(callId: string): Promise<CallState | null> {
    return this.env.server.get(this.tenantId, callId);
  }

  /** Người còn trong phòng LiveKit của cuộc gọi (null nếu phòng không còn). */
  async liveKitParticipants(callId: string): Promise<string[] | null> {
    const room = callRoomName(this.tenantId, callId);
    const rooms = await this.env.liveKitAdmin.listRooms([room]);
    if (rooms.length === 0) return null;
    const participants = await this.env.liveKitAdmin.listParticipants(room);
    return participants.map((p) => p.identity);
  }

  busyCall(userId: string): Promise<string | null> {
    return this.env.server.store.userCall(this.tenantId, userId);
  }

  /**
   * Sau khi cuộc gọi kết thúc: bản ghi đã "ended", dấu bận được nhả, phòng LiveKit không còn ai, đúng MỘT sự kiện `core.call.ended`
   * (thẻ cuộc gọi), không ai còn kẹt trong cuộc. Trả bản ghi cuối.
   */
  async verifyClean(callId: string, users: readonly FakeUser[], label = '', endedType = 'core.call.ended'): Promise<CallState | null> {
    const prefix = label ? `${label}: ` : '';
    let record: CallState | null = null;
    await this.waitFor(async () => {
      record = await this.record(callId);
      return !record || record.status === 'ended';
    }, 5_000);
    record = await this.record(callId);
    this.check(`${prefix}bản ghi cuộc gọi đã kết thúc`, !record || record.status === 'ended', record ? `status=${record.status}` : 'đã xoá');
    const stuck: string[] = [];
    await this.waitFor(async () => {
      stuck.length = 0;
      for (const user of users) if ((await this.busyCall(user.id)) === callId) stuck.push(user.name);
      return stuck.length === 0;
    }, 5_000);
    this.check(`${prefix}dấu bận đã nhả cho mọi người`, stuck.length === 0, stuck.length ? `còn giữ: ${stuck.join(', ')}` : undefined);
    let inRoom: string[] | null = null;
    await this.waitFor(async () => {
      inRoom = await this.liveKitParticipants(callId);
      return !inRoom || inRoom.length === 0;
    }, 8_000, 250);
    this.check(`${prefix}phòng LiveKit không còn ai (không có cuộc "ma")`, !inRoom || (inRoom as string[]).length === 0, inRoom ? `còn: ${(inRoom as string[]).join(', ')}` : 'phòng đã đóng');
    await sleep(300);
    const ended = this.published(callId, endedType);
    this.check(`${prefix}đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi)`, ended.length === 1, `${ended.length} sự kiện ${endedType}`);
    return record;
  }

  /** Thẻ cuộc gọi như worker ghi (callMetaOf) và chữ mỗi người thấy (callCardText của web). */
  card(callId: string, viewers: readonly FakeUser[]): { meta: ReturnType<typeof callMetaOf>; texts: Record<string, string> } | null {
    const ended = this.published(callId, 'core.call.ended')[0];
    const payload = ended ? parseCallEndedPayload(ended.payload) : null;
    if (!payload) return null;
    const meta = callMetaOf(payload);
    const card = parseCallCard(meta);
    const texts: Record<string, string> = {};
    if (card) {
      for (const viewer of viewers) {
        const text = callCardText(card, viewer.id);
        texts[viewer.name] = `${text.title} · ${text.subtitle}`;
      }
    }
    return { meta, texts };
  }
}

export async function runScenario(scenario: Scenario, env: RobotEnv): Promise<ScenarioResult> {
  const result: ScenarioResult = { id: scenario.id, title: scenario.title, status: 'pass', durationMs: 0, checks: [], metrics: [], notes: [], evidence: [] };
  const ctx = new ScenarioContext(env, result);
  const started = Date.now();
  env.log(`▶ ${scenario.id}: ${scenario.title}`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      scenario.run(ctx),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Kịch bản chạy quá ${Math.round(scenario.timeoutMs / 1000)} giây`)), scenario.timeoutMs);
      }),
    ]);
    result.status = result.checks.every((check) => check.ok) ? 'pass' : 'fail';
  } catch (error) {
    if (error instanceof SkipScenario) {
      result.status = 'skip';
      result.skipReason = error.message;
    } else {
      result.status = 'error';
      result.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
    }
  } finally {
    clearTimeout(timer);
    await ctx.closeAll().catch(() => undefined);
    result.durationMs = Date.now() - started;
  }
  env.log(`◀ ${scenario.id}: ${result.status.toUpperCase()} (${(result.durationMs / 1000).toFixed(1)} s)`);
  return result;
}
