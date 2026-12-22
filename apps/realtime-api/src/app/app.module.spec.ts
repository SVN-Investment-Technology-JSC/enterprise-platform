import type { PostgresPoolRegistry } from '@enterprise-platform/adapter-database';
import { Test } from '@nestjs/testing';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';
import type { RedisClientType } from 'redis';
import { AppModule } from './app.module';
import { RealtimeCallsController } from './realtime-calls.controller';
import { RealtimeConnectCallsController } from './realtime-connect-calls.controller';
import { RealtimeDeliveryConsumer } from './realtime-delivery';
import { RealtimeLiveKitWebhookController } from './realtime-livekit-webhook.controller';
import { RealtimeGateway, RealtimeOriginPolicy } from './realtime.gateway';
import {
  REALTIME_PLATFORM_POOL,
  REALTIME_REDIS_CLIENT,
  REALTIME_TENANT_POOLS,
} from './realtime-tokens';

// `platform-module-access` (TenantLimitsClient) kéo theo jose, bản ESM mà Jest không nạp được; test này không dùng tới.
jest.mock('jose', () => ({}));

describe('AppModule realtime wiring', () => {
  it('resolves the gateway and delivery consumer without opening external connections', async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const platform = module.get<Pool>(REALTIME_PLATFORM_POOL);
    const pools = module.get<PostgresPoolRegistry>(REALTIME_TENANT_POOLS);
    const redis = module.get<RedisClientType>(REALTIME_REDIS_CLIENT);

    expect(module.get(RealtimeGateway)).toBeInstanceOf(RealtimeGateway);
    expect(module.get(RealtimeDeliveryConsumer)).toBeInstanceOf(RealtimeDeliveryConsumer);
    expect(redis.isOpen).toBe(false);

    // Sự cố 22/12: controller REST của cuộc gọi bị tiêm `gateway = undefined` (kiểu `X | null` thành `Object` trong design:paramtypes) nên REST
    // nhận/từ chối/rời không báo ai qua socket, và không kiểm Origin. Dựng qua Nest phải nhận đúng đối tượng.
    const gateway = module.get(RealtimeGateway);
    const origins = module.get(RealtimeOriginPolicy);
    for (const type of [RealtimeCallsController, RealtimeConnectCallsController, RealtimeLiveKitWebhookController]) {
      const controller = module.get(type) as unknown as { gateway?: unknown };
      expect({ controller: type.name, gateway: controller.gateway === gateway }).toEqual({ controller: type.name, gateway: true });
    }
    for (const type of [RealtimeCallsController, RealtimeConnectCallsController]) {
      const controller = module.get(type) as unknown as { origins?: unknown };
      expect({ controller: type.name, origins: controller.origins === origins }).toEqual({ controller: type.name, origins: true });
    }

    await module.close();
    await pools.closeAll();
    await platform.end();
  });

  it('không có tham số @Optional() kiểu `Lớp | null` mà thiếu @Inject (TypeScript ghi kiểu đó thành Object, Nest tiêm undefined)', () => {
    // Jest biên dịch bằng SWC (ghi metadata khác tsc) nên kiểm thẳng mã nguồn: bản build thật (tsc) mới lộ lỗi.
    const offenders: string[] = [];
    for (const file of readdirSync(__dirname).filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))) {
      const source = readFileSync(join(__dirname, file), 'utf8');
      for (const match of source.matchAll(/@Optional\(\)\s+(?!@Inject)(?:private |protected |public )?(?:readonly )?(\w+)\??:\s*([A-Z]\w*)\s*\|\s*(?:null|undefined)/g)) {
        offenders.push(`${file}: ${match[1]}: ${match[2]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
