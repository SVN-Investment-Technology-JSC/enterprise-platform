/**
 * Máy chủ cuộc gọi THẬT của realtime-api chạy ngay trong tiến trình robot:
 * - Nest + express + socket.io với `RedisStreamsIoAdapter` (như `main.ts`), tiền tố `api`;
 * - `RealtimeGateway` (socket `call.*`), `RealtimeCallsController` (REST `/api/realtime/v1/calls/...`), `RealtimeConnectCallsController` (khách SVN Connect);
 * - `RealtimeCalls` với `RedisCallStore` trên Valkey thật, `LiveKitMediaAdmin` trên LiveKit thật, `RealtimePresence` trên Valkey thật;
 * - các máy khách HTTP thật (xác thực, thành viên hội thoại, danh bạ, cuộc họp, Connect) trỏ tới core GIẢ (`core-fake.ts`);
 * - `RabbitCallPush` thật nhưng bộ phát RabbitMQ được thay bằng bộ GHI (push FCM và thẻ cuộc gọi chỉ được ghi lại để kiểm).
 * Không có Postgres, RabbitMQ, FCM: những phần đó là bên ngoài tính năng gọi.
 */
import 'reflect-metadata';
import { createWriteStream, readFileSync, type WriteStream } from 'node:fs';
import { join } from 'node:path';
import { Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createClient } from 'redis';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import type { CallState } from '@enterprise-platform/contracts-realtime';
import { CustomerTokens } from '@enterprise-platform/platform-connect/tokens';
import { RealtimeGateway, RealtimeOriginPolicy, RealtimeSessionRevalidator } from '../../../apps/realtime-api/src/app/realtime.gateway';
import { RealtimeCallsController } from '../../../apps/realtime-api/src/app/realtime-calls.controller';
import { RealtimeConnectCallsController } from '../../../apps/realtime-api/src/app/realtime-connect-calls.controller';
import { RealtimeLiveKitWebhookController } from '../../../apps/realtime-api/src/app/realtime-livekit-webhook.controller';
import { RealtimeCalls } from '../../../apps/realtime-api/src/app/realtime-calls';
import { RedisCallStore } from '../../../apps/realtime-api/src/app/realtime-call-store';
import { LiveKitMediaAdmin, liveKitConfig } from '../../../apps/realtime-api/src/app/realtime-livekit';
import { RealtimePresence, RedisPresenceStore } from '../../../apps/realtime-api/src/app/realtime-presence';
import { RealtimeMetrics } from '../../../apps/realtime-api/src/app/realtime-health';
import { RedisStreamsIoAdapter } from '../../../apps/realtime-api/src/app/realtime-io.adapter';
import { HttpRealtimeAuthClient } from '../../../apps/realtime-api/src/app/realtime-runtime';
import { HttpCoreChatTypingClient } from '../../../apps/realtime-api/src/app/realtime-core-chat-typing';
import { HttpCallDirectoryClient } from '../../../apps/realtime-api/src/app/realtime-call-directory';
import { HttpMeetingDirectoryClient } from '../../../apps/realtime-api/src/app/realtime-meeting-directory';
import { RabbitCallPush } from '../../../apps/realtime-api/src/app/realtime-call-push';
import { HttpConnectDirectory, RealtimeConnect } from '../../../apps/realtime-api/src/app/realtime-connect';
import { MeetingGuestTokens } from '../../../apps/realtime-api/src/app/realtime-meeting-guests';
import { REALTIME_AUTH_CLIENT, REALTIME_REDIS_CLIENT } from '../../../apps/realtime-api/src/app/realtime-tokens';

export interface PublishedEvent {
  readonly at: number;
  readonly type: string;
  readonly tenantId: string;
  readonly callId: string;
  readonly payload: any;
}

export interface LifecycleEntry {
  readonly at: number;
  readonly event: string;
  readonly [key: string]: unknown;
}

export interface MissedEntry {
  readonly at: number;
  readonly callId: string;
  readonly missedUserIds: readonly string[];
}

export interface RobotServerOptions {
  readonly redisUrl: string;
  readonly coreUrl: string;
  readonly serviceToken: string;
  readonly liveKit: { readonly url: string; readonly key: string; readonly secret: string };
  readonly ringTimeoutMs: number;
  readonly logFile: string;
  /** Thư mục gói trình duyệt (`.build`) và trang thiết bị (`client`). */
  readonly buildDir: string;
  readonly clientDir: string;
}

/** Nest đã tiêm được gì vào hai controller REST của cuộc gọi (đúng metadata của bản build thật). */
export interface InjectionReport {
  readonly callsController: { readonly gateway: boolean; readonly origins: boolean; readonly calls: boolean; readonly paramTypes: readonly string[] };
  readonly connectController: { readonly gateway: boolean; readonly origins: boolean; readonly connect: boolean; readonly paramTypes: readonly string[] };
  readonly webhookController: { readonly gateway: boolean; readonly calls: boolean; readonly paramTypes: readonly string[] };
}

export interface RobotServer {
  readonly origin: string;
  readonly port: number;
  readonly calls: RealtimeCalls;
  readonly store: RedisCallStore;
  readonly redis: ReturnType<typeof createClient>;
  readonly published: PublishedEvent[];
  readonly lifecycle: LifecycleEntry[];
  readonly missed: MissedEntry[];
  readonly customerTokens: CustomerTokens;
  readonly injection: InjectionReport;
  get(tenantId: string, callId: string): Promise<CallState | null>;
  stop(): Promise<void>;
}

/** Ghi log của Nest vào tệp (không làm rối màn hình); lỗi thật vẫn in ra. */
class FileLogger implements LoggerService {
  constructor(private readonly out: WriteStream) {}
  private write(level: string, message: unknown, context?: unknown): void {
    this.out.write(`${new Date().toISOString()} ${level} [${String(context ?? '')}] ${typeof message === 'string' ? message : JSON.stringify(message)}\n`);
  }
  log(message: unknown, context?: unknown): void {
    this.write('LOG', message, context);
  }
  error(message: unknown, ...rest: unknown[]): void {
    this.write('ERROR', message, rest.at(-1));
  }
  warn(message: unknown, context?: unknown): void {
    this.write('WARN', message, context);
  }
  debug(message: unknown, context?: unknown): void {
    this.write('DEBUG', message, context);
  }
  verbose(): void {
    // bỏ
  }
}

export async function startRobotServer(options: RobotServerOptions): Promise<RobotServer> {
  // `liveKitConfig(process.env)` được đọc ở controller mỗi lần cấp thẻ: đặt biến như realtime-api thật trên VPS.
  process.env['LIVEKIT_URL'] = options.liveKit.url;
  process.env['LIVEKIT_API_KEY'] = options.liveKit.key;
  process.env['LIVEKIT_API_SECRET'] = options.liveKit.secret;
  process.env['CALL_ENABLED'] = 'true';
  process.env['INTERNAL_SERVICE_TOKEN'] = options.serviceToken;
  delete process.env['LIVEKIT_API_URL'];
  delete process.env['CONNECT_LIVEKIT_URL'];

  const out = createWriteStream(options.logFile, { flags: 'a' });
  const logger = new FileLogger(out);
  const redis = createClient({ url: options.redisUrl });
  redis.on('error', (error) => out.write(`${new Date().toISOString()} REDIS ${String(error)}\n`));
  await redis.connect();

  const published: PublishedEvent[] = [];
  const lifecycle: LifecycleEntry[] = [];
  const missed: MissedEntry[] = [];
  const config = liveKitConfig(process.env);
  if (!config) throw new Error('Thiếu cấu hình LiveKit cho robot.');

  const auth = new HttpRealtimeAuthClient(options.coreUrl);
  const presence = new RealtimePresence(new RedisPresenceStore(redis), true);
  const store = new RedisCallStore(redis);
  // Bộ phát RabbitMQ GIẢ: ghi lại gói `core.call.push.*`, `core.call.ended`, `connect.call.*` mà RabbitCallPush (mã thật) dựng ra.
  const push = new RabbitCallPush(
    {
      async publish(event: IntegrationEventEnvelope) {
        const payload = event.payload as { callId?: string };
        published.push({ at: Date.now(), type: event.type, tenantId: event.tenantId ?? '', callId: payload?.callId ?? '', payload: event.payload });
      },
    },
    { pushEnabled: true, log: (message, error) => logger.warn(`[call-push] ${message}: ${String(error ?? '')}`, 'CallPush') },
  );
  const customerTokens = CustomerTokens.fromEnv(process.env);
  if (!customerTokens) throw new Error('Không dựng được khoá thẻ khách Connect.');
  const connectDirectory = new HttpConnectDirectory(options.coreUrl, options.serviceToken);
  const connect = new RealtimeConnect(customerTokens, connectDirectory);

  const calls = new RealtimeCalls(
    store,
    new HttpCoreChatTypingClient(options.coreUrl),
    new LiveKitMediaAdmin(config),
    new HttpCallDirectoryClient(options.coreUrl),
    {
      enabled: true,
      ringTimeoutMs: options.ringTimeoutMs,
      ringDevices: { desktopOnline: (tenantId, userId) => presence.hasDesktopCalls(tenantId, userId) },
      push,
      ended: push,
      meetings: new HttpMeetingDirectoryClient(options.coreUrl),
      connectDirectory,
      connectEvents: push.connect,
      log: (event, fields) => {
        lifecycle.push({ at: Date.now(), event, ...fields });
        out.write(`${new Date().toISOString()} LIFECYCLE ${JSON.stringify({ event, ...fields })}\n`);
      },
    },
  );
  calls.onMissed((_tenantId, call, missedUserIds) => missed.push({ at: Date.now(), callId: call.callId, missedUserIds: [...missedUserIds] }));

  const metrics = new RealtimeMetrics();
  // Cổng thật được biết sau khi listen; chính sách Origin cần biết trước nên chọn cổng ở đây.
  const port = await freeTcpPort();
  const origin = `http://127.0.0.1:${port}`;
  const origins = new RealtimeOriginPolicy([origin]);

  @Module({
    // Webhook LiveKit: chỉ có người gọi tới khi robot chạy `--webhook` (LiveKit có LIVEKIT_WEBHOOK_URL).
    controllers: [RealtimeCallsController, RealtimeConnectCallsController, RealtimeLiveKitWebhookController],
    providers: [
      { provide: REALTIME_AUTH_CLIENT, useValue: auth },
      { provide: REALTIME_REDIS_CLIENT, useValue: redis },
      { provide: RealtimeOriginPolicy, useValue: origins },
      { provide: RealtimeSessionRevalidator, useValue: new RealtimeSessionRevalidator(auth) },
      { provide: RealtimeMetrics, useValue: metrics },
      { provide: RealtimePresence, useValue: presence },
      { provide: RealtimeCalls, useValue: calls },
      { provide: MeetingGuestTokens, useValue: null },
      { provide: RealtimeConnect, useValue: connect },
      RealtimeGateway,
    ],
  })
  class RobotRealtimeModule {}

  const app: INestApplication = await NestFactory.create(RobotRealtimeModule, { logger, abortOnError: false });
  app.useWebSocketAdapter(new RedisStreamsIoAdapter(app, redis as never, auth, origins, metrics, null, connect));
  app.setGlobalPrefix('api');
  // Trang "thiết bị" và gói mã web của robot phục vụ CÙNG gốc với API (cookie phiên + socket như ERP thật).
  const http = app.getHttpAdapter().getInstance();
  const files: Record<string, [string, string]> = {
    'device.html': [join(options.clientDir, 'device.html'), 'text/html; charset=utf-8'],
    'customer.html': [join(options.clientDir, 'customer.html'), 'text/html; charset=utf-8'],
    'harness.js': [join(options.buildDir, 'harness.js'), 'application/javascript; charset=utf-8'],
    'customer-harness.js': [join(options.buildDir, 'customer-harness.js'), 'application/javascript; charset=utf-8'],
  };
  http.get('/robot/:file', (request: { params: { file: string } }, response: any) => {
    const file = files[request.params.file];
    if (!file) return response.status(404).send('không có');
    return response.set('content-type', file[1]).set('cache-control', 'no-store').send(readFileSync(file[0], 'utf8'));
  });
  await app.listen(port, '127.0.0.1');

  // Ghi lại Nest đã tiêm gì vào gateway/controller (biên dịch giống hệt bản build thật, nên đây cũng là tình trạng trên VPS).
  const controller = app.get(RealtimeCallsController) as unknown as { gateway?: unknown; origins?: unknown; calls?: unknown };
  const connectController = app.get(RealtimeConnectCallsController) as unknown as { gateway?: unknown; origins?: unknown; connect?: unknown };
  const webhookController = app.get(RealtimeLiveKitWebhookController) as unknown as { gateway?: unknown; calls?: unknown };
  const gateway = app.get(RealtimeGateway) as unknown as { calls?: unknown; presence?: unknown; server?: unknown };
  if (gateway.calls !== calls || gateway.presence !== presence || !gateway.server) {
    throw new Error('RealtimeGateway không nhận đủ phụ thuộc (calls/presence/server): robot không chạy được.');
  }
  const paramTypes = (target: unknown) =>
    ((Reflect as unknown as { getMetadata(key: string, target: unknown): unknown[] | undefined }).getMetadata('design:paramtypes', target) ?? []).map(
      (type) => (typeof type === 'function' ? type.name : String(type)),
    );
  const injection: InjectionReport = {
    callsController: {
      gateway: controller.gateway instanceof RealtimeGateway,
      origins: controller.origins === origins,
      calls: controller.calls === calls,
      paramTypes: paramTypes(RealtimeCallsController),
    },
    connectController: {
      gateway: connectController.gateway instanceof RealtimeGateway,
      origins: connectController.origins === origins,
      connect: connectController.connect === connect,
      paramTypes: paramTypes(RealtimeConnectCallsController),
    },
    webhookController: {
      gateway: webhookController.gateway instanceof RealtimeGateway,
      calls: webhookController.calls === calls,
      paramTypes: paramTypes(RealtimeLiveKitWebhookController),
    },
  };

  return {
    origin,
    port,
    calls,
    store,
    redis,
    published,
    lifecycle,
    missed,
    customerTokens,
    injection,
    get: (tenantId, callId) => store.get(tenantId, callId),
    async stop() {
      try {
        presence.stop();
        await app.close();
      } finally {
        if (redis.isOpen) await redis.quit().catch(() => undefined);
        await new Promise<void>((resolve) => out.end(resolve));
      }
    },
  };
}

async function freeTcpPort(): Promise<number> {
  const { createServer } = await import('node:net');
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}
