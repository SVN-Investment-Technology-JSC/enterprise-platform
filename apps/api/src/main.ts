/**
 * This is not a production server yet!
 * This is only a minimal backend to get started.
 */

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AppModule } from './app/app.module';

function trustedProxyHops(value: string | undefined): number {
  const hops = Number(value ?? 2);
  return Number.isInteger(hops) && hops >= 0 ? hops : 2;
}

async function bootstrap() {
  try { process.loadEnvFile?.('.env'); } catch { /* environment can be injected by the runtime */ }
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Tài liệu icon của Brand Studio (PUT /api/platform/v1/brand/icons) có thể lớn hơn mức mặc định 100 KB;
  // máy chủ vẫn tự giới hạn tài liệu sau khi chuẩn hoá (BRAND_SPEC_MAX_BYTES).
  app.useBodyParser('json', { limit: '1mb' });
  app.use(cookieParser());
  // Trên VPS, yêu cầu đi qua Traefik rồi nginx gateway trước khi tới đây. Nếu không tin 2 tầng proxy đó,
  // request.ip luôn là IP của gateway: mọi người dùng chung một bộ đếm giới hạn đăng nhập theo IP,
  // một người gõ sai mật khẩu nhiều lần sẽ khóa đăng nhập của cả công ty.
  app.set('trust proxy', trustedProxyHops(process.env.TRUST_PROXY_HOPS));
  app.enableShutdownHooks();
  const globalPrefix = 'api';
  app.setGlobalPrefix(globalPrefix);
  const port = Number(process.env.PORT ?? 3333);
  await app.listen(port);
  Logger.log(
    `Application is running on: http://localhost:${port}/${globalPrefix}`,
  );
}

bootstrap();
