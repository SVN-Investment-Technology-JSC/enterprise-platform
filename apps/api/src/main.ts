/**
 * This is not a production server yet!
 * This is only a minimal backend to get started.
 */

import { createCaseSensitiveExpressAdapter } from '@enterprise-platform/platform-module-access';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AppModule } from './app/app.module';

async function bootstrap() {
  try { process.loadEnvFile?.('.env'); } catch { /* environment can be injected by the runtime */ }
  const app = await NestFactory.create<NestExpressApplication>(AppModule, createCaseSensitiveExpressAdapter());
  // Tài liệu icon của Brand Studio (PUT /api/platform/v1/brand/icons) có thể lớn hơn mức mặc định 100 KB;
  // máy chủ vẫn tự giới hạn tài liệu sau khi chuẩn hoá (BRAND_SPEC_MAX_BYTES).
  app.useBodyParser('json', { limit: '1mb' });
  // API chạy sau proxy (Traefik/Coolify rồi nginx gateway) nên `request.ip` mặc định là IP của proxy: mọi người dùng chung MỘT
  // bộ đếm đăng nhập sai theo IP và một nhóm đăng nhập sai làm cả hệ thống bị "Quá nhiều yêu cầu". Tin cậy các chặng proxy
  // thuộc dải nội bộ để lấy IP thật của client từ X-Forwarded-For. Đặt TRUST_PROXY=false để tắt, hoặc số chặng / danh sách
  // dải mạng theo định dạng của Express nếu hạ tầng khác.
  const trustProxy = process.env.TRUST_PROXY?.trim();
  app.set(
    'trust proxy',
    trustProxy === undefined || trustProxy === ''
      ? 'loopback, linklocal, uniquelocal'
      : trustProxy === 'false'
        ? false
        : /^\d+$/.test(trustProxy)
          ? Number(trustProxy)
          : trustProxy,
  );
  app.use(cookieParser());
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
