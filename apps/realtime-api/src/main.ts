import { NestFactory } from '@nestjs/core';
import type { PostgresPoolRegistry } from '@enterprise-platform/adapter-database';
import type { Pool } from 'pg';
import type { RedisClientType } from 'redis';
import { AppModule } from './app/app.module';
import { RealtimeDeliveryConsumer } from './app/realtime-delivery';
import { RedisStreamsIoAdapter } from './app/realtime-io.adapter';
import { MeetingGuestTokens } from './app/realtime-meeting-guests';
import { RealtimeOriginPolicy } from './app/realtime.gateway';
import { RealtimeConnect } from './app/realtime-connect';
import { RealtimeMetrics } from './app/realtime-health';
import type { RealtimeAuthClient } from './app/realtime-runtime';
import { operationalLog } from './app/realtime-operational';
import {
  REALTIME_PLATFORM_POOL,
  REALTIME_AUTH_CLIENT,
  REALTIME_REDIS_CLIENT,
  REALTIME_TENANT_POOLS,
} from './app/realtime-tokens';
import { applyTrustProxy, auditTrail } from '@enterprise-platform/platform-module-access';

try {
  process.loadEnvFile?.('.env');
} catch {
  // Runtime environments may inject configuration directly.
}

let shutdown: (() => Promise<void>) | undefined;

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  // IP thật của người dùng sau proxy + nhật ký hoạt động (docs/nhat-ky-hoat-dong.md).
  applyTrustProxy(app);
  app.use(auditTrail({ service: 'realtime-api', moduleKey: 'realtime' }));
  const redis = app.get<RedisClientType>(REALTIME_REDIS_CLIENT);
  const platform = app.get<Pool>(REALTIME_PLATFORM_POOL);
  const tenantPools = app.get<PostgresPoolRegistry>(REALTIME_TENANT_POOLS);
  const delivery = app.get(RealtimeDeliveryConsumer);

  await redis.connect();
  app.useWebSocketAdapter(new RedisStreamsIoAdapter(
    app, redis, app.get<RealtimeAuthClient>(REALTIME_AUTH_CLIENT), app.get(RealtimeOriginPolicy), app.get(RealtimeMetrics),
    app.get<MeetingGuestTokens | null>(MeetingGuestTokens, { strict: false }),
    app.get<RealtimeConnect | null>(RealtimeConnect, { strict: false }),
  ));
  const globalPrefix = 'api';
  app.setGlobalPrefix(globalPrefix);
  const port = Number(process.env.PORT ?? 3338);
  await app.listen(port);
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await delivery.close();
    await app.close();
    if (redis.isOpen) await redis.quit();
    await tenantPools.closeAll();
    await platform.end();
  };
  shutdown = close;
  process.once('SIGINT', () => void close().finally(() => process.exit(0)));
  process.once('SIGTERM', () => void close().finally(() => process.exit(0)));

  await delivery.start();
  operationalLog('info', 'realtime_api_started', {
    port,
    globalPrefix,
    deliveryEnabled: process.env.REALTIME_DELIVERY_ENABLED ?? 'true',
  });
}

bootstrap().catch(async (error) => {
  operationalLog('error', 'realtime_api_start_failed', {
    error: error instanceof Error ? error.stack : String(error),
  });
  await shutdown?.();
  process.exitCode = 1;
});
