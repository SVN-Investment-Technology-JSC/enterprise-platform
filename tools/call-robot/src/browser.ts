/**
 * Trình duyệt thử: MỘT Chrome headless (Chrome của máy, không tải gì), mỗi "thiết bị" là một ngữ cảnh riêng (cookie phiên riêng) với một trang
 * chạy mã gọi thật của web (`client/harness.ts`). Micro/camera giả của Chrome (`--use-fake-device-for-media-stream`): micro phát tiếng bíp,
 * camera phát hình chạy.
 */
import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { FakeCore, FakeSession, FakeUser } from './core-fake';

// playwright-core lấy từ node_modules sẵn có (đường dẫn tuyệt đối do build.mjs truyền vào qua biến môi trường).
type Playwright = typeof import('playwright-core');
type Browser = import('playwright-core').Browser;
type BrowserContext = import('playwright-core').BrowserContext;
type Page = import('playwright-core').Page;

export const CHROME = process.env['ROBOT_CHROME'] ?? '/usr/bin/google-chrome';

export async function launchChrome(): Promise<Browser> {
  const modulePath = process.env['ROBOT_PLAYWRIGHT'];
  if (!modulePath) throw new Error('Thiếu ROBOT_PLAYWRIGHT (đường dẫn playwright-core).');
  const playwright = createRequire(__filename)(modulePath) as Playwright;
  return playwright.chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-features=WebRtcHideLocalIpsWithMdns',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--js-flags=--max-old-space-size=256',
    ],
  });
}

export interface HeardEntry {
  first: number | null;
  last: number | null;
  bytes: number;
  energy: number;
  packets: number;
  samples: number;
  level: number;
  peak: number;
  lastPacketAt: number | null;
  count: number;
}

export interface SeenEntry {
  first: number | null;
  last: number | null;
  frames: number;
  width: number;
  height: number;
}

export interface RobotEvent {
  readonly t: number;
  readonly type: string;
  readonly [key: string]: any;
}

export interface DeviceState {
  enabled: boolean;
  phase: 'idle' | 'preview' | 'joining' | 'in-call' | 'ended';
  incoming: { callId: string; ringOn: string } | null;
  call: {
    callId: string;
    status: string;
    mode: string;
    endReason: string | null;
    answeredAt: string | null;
    /** Máy chủ biết hai bên đã có tiếng (webhook LiveKit / đo đạc của máy khách / hỏi LiveKit). */
    connectedAt: string | null;
    hostId: string;
    participants: { userId: string; status: string }[];
  } | null;
  ended: { text: string; reason: string | null; canRedial?: boolean } | null;
  notice: string | null;
  error: string | null;
  connection: string;
  /** Đồng hồ cuộc gọi chạy từ mốc này (đã có tiếng bên kia); null = còn "Đang kết nối…". */
  talkStartedAt: number | null;
  /** Lần thử vào phòng LiveKit đang chạy (0 = không thử / đã vào). */
  joinAttempt: number;
  participants: { identity: string; micOn: boolean; cameraOn: boolean; isLocal: boolean }[];
  micOn: boolean;
  cameraOn: boolean;
  audioBlocked: boolean;
  isHost: boolean;
}

/** Một thiết bị thử (một trang Chrome đăng nhập bằng một phiên). */
export class Device {
  private consoleLines = 0;

  constructor(
    readonly label: string,
    readonly user: FakeUser,
    readonly session: FakeSession,
    readonly context: BrowserContext,
    readonly page: Page,
  ) {}

  get userId(): string {
    return this.user.id;
  }

  attachConsole(file: string): void {
    this.page.on('console', (message) => {
      const type = message.type();
      if (type !== 'error' && type !== 'warning') return;
      if (this.consoleLines++ > 400) return;
      appendFileSync(file, `${new Date().toISOString()} [${this.label}] ${type}: ${message.text().slice(0, 600)}\n`);
    });
    this.page.on('pageerror', (error) => appendFileSync(file, `${new Date().toISOString()} [${this.label}] pageerror: ${String(error?.stack ?? error).slice(0, 1500)}\n`));
  }

  eval<T>(fn: string, arg?: unknown): Promise<T> {
    // Hàm chạy trong trang: `robot` là window.robot của harness.
    return this.page.evaluate(
      ({ source, value }) => {
        const robot = (window as unknown as { robot: unknown }).robot;
        // eslint-disable-next-line no-new-func
        return new Function('robot', 'arg', `return (${source})(robot, arg);`)(robot, value);
      },
      { source: fn, value: arg },
    ) as Promise<T>;
  }

  state(): Promise<DeviceState> {
    return this.eval('(robot) => robot.state()');
  }

  events(since = 0): Promise<RobotEvent[]> {
    return this.eval('(robot, since) => robot.events.filter((e) => e.t >= since)', since);
  }

  heard(): Promise<Record<string, HeardEntry>> {
    return this.eval('(robot) => robot.heard()');
  }

  seen(): Promise<Record<string, SeenEntry>> {
    return this.eval('(robot) => robot.seen()');
  }

  /** Lần đầu nghe được tiếng của `identity` kể từ `since`. */
  heardAfter(identity: string, since: number): Promise<number | null> {
    return this.eval('(robot, arg) => robot.heardAfter(arg.identity, arg.since)', { identity, since });
  }

  longestGap(identity: string, from: number, to: number): Promise<number> {
    return this.eval('(robot, arg) => robot.longestGap(arg.identity, arg.from, arg.to)', { identity, from, to });
  }

  audibleCount(identity: string, from: number, to: number): Promise<number> {
    return this.eval('(robot, arg) => robot.audibleCount(arg.identity, arg.from, arg.to)', { identity, from, to });
  }

  seenAfter(identity: string, since: number): Promise<number | null> {
    return this.eval('(robot, arg) => robot.seenAfter(arg.identity, arg.since)', { identity, since });
  }

  liveKit(): Promise<{ state: string; name: string; local: string; remotes: string[]; micPublished: boolean; cameraPublished: boolean; canPlaybackAudio: boolean } | null> {
    return this.eval('(robot) => robot.liveKit()');
  }

  transport(): Promise<{ protocol: string | null; candidateType: string | null; relayProtocol: string | null } | null> {
    return this.eval('(robot) => robot.transport()');
  }

  realtimeConnected(): Promise<boolean> {
    return this.eval('(robot) => robot.realtimeConnected()');
  }

  /** Bấm "Gọi" (thoại/video) trong một hội thoại; trả mốc thời gian bấm. `connect`: gọi KHÁCH ERP Connect. */
  async start(conversationId: string, media: 'audio' | 'video' = 'audio', options: { connect?: boolean } = {}): Promise<number> {
    const at = Date.now();
    await this.eval('(robot, arg) => robot.start(arg.conversationId, arg.media, arg.options)', { conversationId, media, options });
    return at;
  }

  async accept(options: { preview?: boolean; camera?: boolean } = {}): Promise<number> {
    const at = Date.now();
    await this.eval('(robot, arg) => robot.accept(arg)', options);
    return at;
  }

  async acceptRemote(callId: string): Promise<number> {
    const at = Date.now();
    await this.eval('(robot, arg) => robot.acceptRemote(arg)', callId);
    return at;
  }

  async decline(): Promise<number> {
    const at = Date.now();
    await this.eval('(robot) => robot.decline()');
    return at;
  }

  async hangup(): Promise<number> {
    const at = Date.now();
    await this.eval('(robot) => robot.hangup()');
    return at;
  }

  async endForAll(): Promise<number> {
    const at = Date.now();
    await this.eval('(robot) => robot.endForAll()');
    return at;
  }

  addPeople(userIds: string[]): Promise<boolean> {
    return this.eval('(robot, arg) => robot.addPeople(arg)', userIds);
  }

  restAccept(callId: string): Promise<{ ok: boolean; error: string | null; token: boolean } | null> {
    return this.eval('(robot, arg) => robot.restAccept(arg)', callId);
  }

  socketCall(event: string, payload: unknown): Promise<any> {
    return this.eval('(robot, arg) => robot.socketCall(arg.event, arg.payload)', { event, payload });
  }

  rest(path: string, method = 'POST'): Promise<{ status: number; body: any }> {
    return this.eval('(robot, arg) => robot.rest(arg.path, arg.method)', { path, method });
  }

  connectRealtime(): Promise<void> {
    return this.eval('(robot) => robot.connectRealtime()');
  }

  socketDown(): Promise<void> {
    return this.eval('(robot) => robot.socketDown()');
  }

  socketUp(): Promise<void> {
    return this.eval('(robot) => robot.socketUp()');
  }

  simulate(scenario: string): Promise<string> {
    return this.eval('(robot, arg) => robot.simulate(arg)', scenario);
  }

  mark(type: string, fields: Record<string, unknown> = {}): Promise<void> {
    return this.eval('(robot, arg) => robot.mark(arg.type, arg.fields)', { type, fields });
  }

  dismissEnded(): Promise<void> {
    return this.eval('(robot) => robot.dismissEnded()');
  }

  /** Bấm "Gọi lại" trên màn kết thúc. */
  async redial(): Promise<number> {
    const at = Date.now();
    await this.eval('(robot) => robot.redial()');
    return at;
  }

  /** Mạng chậm lúc vào phòng: `rooms` phòng LiveKit tạo tiếp theo chờ `ms` rồi mới nối. */
  delayJoin(ms: number, rooms = 1): Promise<void> {
    return this.eval('(robot, arg) => robot.delayJoin(arg.ms, arg.rooms)', { ms, rooms });
  }

  toggleMic(): Promise<void> {
    return this.eval('(robot) => robot.toggleMic()');
  }

  /** Chờ một điều kiện trên trạng thái (chạy trong trang, hỏi mỗi 50 ms). Trả `true` nếu đạt trước hạn. */
  async waitState(predicate: string, timeoutMs: number, arg?: unknown): Promise<boolean> {
    try {
      await this.page.waitForFunction(
        ({ source, value }) => {
          const robot = (window as unknown as { robot: { state(): unknown } }).robot;
          // eslint-disable-next-line no-new-func
          return Boolean(new Function('s', 'arg', 'robot', `return (${source})(s, arg, robot);`)(robot.state(), value, robot));
        },
        { source: predicate, value: arg },
        { polling: 50, timeout: timeoutMs },
      );
      return true;
    } catch {
      return false;
    }
  }

  /** Thời điểm sự kiện đầu tiên khớp (trong trang) kể từ `since`, hoặc null. */
  async eventAt(type: string, since: number, match: Record<string, unknown> = {}): Promise<number | null> {
    const list = await this.events(since);
    const hit = list.find((event) => event.type === type && Object.entries(match).every(([key, value]) => event[key] === value));
    return hit ? hit.t : null;
  }

  async close(): Promise<void> {
    await this.context.close().catch(() => undefined);
  }
}

export interface DeviceOptions {
  readonly autoConnect?: boolean;
  readonly session?: FakeSession;
}

export class DeviceFactory {
  readonly opened = new Set<Device>();
  peak = 0;

  constructor(
    private readonly browser: Browser,
    private readonly core: FakeCore,
    private readonly origin: string,
    private readonly consoleFile: string,
  ) {}

  async open(label: string, user: FakeUser, options: DeviceOptions = {}): Promise<Device> {
    const session = options.session ?? this.core.session(user);
    const context = await this.browser.newContext({ permissions: ['microphone', 'camera'] });
    await context.grantPermissions(['microphone', 'camera'], { origin: this.origin });
    await context.addCookies([{ name: 'ep_access', value: session.token, url: this.origin, httpOnly: true, sameSite: 'Lax' }]);
    const names: Record<string, string> = {};
    const robotConfig = { label, me: user.id, autoConnect: options.autoConnect ?? true, names };
    await context.addInitScript({ content: `window.__ROBOT__ = ${JSON.stringify(robotConfig)};` });
    const page = await context.newPage();
    const device = new Device(label, user, session, context, page);
    device.attachConsole(this.consoleFile);
    await page.goto(`${this.origin}/robot/device.html?d=${encodeURIComponent(label)}`);
    await page.waitForFunction(() => Boolean((window as unknown as { robot?: { ready?: boolean } }).robot?.ready), undefined, { timeout: 15_000 });
    if (robotConfig.autoConnect) {
      await page.waitForFunction(() => (window as unknown as { robot: { realtimeConnected(): boolean } }).robot.realtimeConnected(), undefined, { timeout: 15_000 });
      await page.waitForFunction(() => (window as unknown as { robot: { state(): { enabled: boolean } } }).robot.state().enabled, undefined, { timeout: 15_000 });
    }
    this.opened.add(device);
    this.peak = Math.max(this.peak, this.opened.size);
    return device;
  }

  /** Thiết bị của KHÁCH ERP Connect (cookie `ep_connect` = thẻ `cx1` thật do CustomerTokens ký). */
  async openCustomer(label: string, customer: FakeUser, token: string): Promise<Device> {
    const context = await this.browser.newContext({ permissions: ['microphone', 'camera'] });
    await context.grantPermissions(['microphone', 'camera'], { origin: this.origin });
    await context.addCookies([{ name: 'ep_connect', value: token, url: this.origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.addInitScript({ content: `window.__ROBOT__ = ${JSON.stringify({ label, me: customer.id })};` });
    const page = await context.newPage();
    const device = new Device(label, customer, { token, sessionId: '', userId: customer.id }, context, page);
    device.attachConsole(this.consoleFile);
    await page.goto(`${this.origin}/robot/customer.html?d=${encodeURIComponent(label)}`);
    await page.waitForFunction(() => Boolean((window as unknown as { robot?: { ready?: boolean } }).robot?.ready), undefined, { timeout: 15_000 });
    await page.waitForFunction(() => (window as unknown as { robot: { realtimeConnected(): boolean; enabled(): boolean } }).robot.realtimeConnected(), undefined, { timeout: 15_000 });
    await page.waitForFunction(() => (window as unknown as { robot: { enabled(): boolean } }).robot.enabled(), undefined, { timeout: 15_000 });
    this.opened.add(device);
    this.peak = Math.max(this.peak, this.opened.size);
    return device;
  }

  /** Mở thêm một trang (cùng phiên) của thiết bị: cửa sổ cuộc gọi riêng của web (`?mode=window`). */
  async openWindow(of: Device, label: string): Promise<Device> {
    const page = await of.context.newPage();
    const device = new Device(label, of.user, of.session, of.context, page);
    device.attachConsole(this.consoleFile);
    await page.goto(`${this.origin}/robot/device.html?d=${encodeURIComponent(label)}&mode=window`);
    await page.waitForFunction(() => Boolean((window as unknown as { robot?: { ready?: boolean } }).robot?.ready), undefined, { timeout: 15_000 });
    return device;
  }

  async close(device: Device): Promise<void> {
    this.opened.delete(device);
    await device.close();
  }

  async closeAll(): Promise<void> {
    for (const device of [...this.opened]) await this.close(device);
  }
}

/** Thư mục trang thiết bị (bundle chạy ở `.build`, trang ở `client`). */
export const CLIENT_DIR = join(__dirname, '..', 'client');
