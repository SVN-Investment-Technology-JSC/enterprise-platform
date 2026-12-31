/**
 * This is not a production server yet!
 * This is only a minimal backend to get started.
 */

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AuditService } from '@enterprise-platform/platform-identity';
import { auditTrail, BufferedAuditSink } from '@enterprise-platform/platform-module-access';
import { AppModule } from './app/app.module';

async function bootstrap() {
  try { process.loadEnvFile?.('.env'); } catch { /* environment can be injected by the runtime */ }
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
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
  // Nhật ký hoạt động (docs/nhat-ky-hoat-dong.md): api nền tảng ghi thẳng trong tiến trình (không gửi HTTP vòng về chính nó).
  const audit = app.get(AuditService);
  app.use(auditTrail({
    service: 'api',
    moduleKey: 'platform',
    moduleOf: apiAuditModule,
    sink: new BufferedAuditSink(async (events) => {
      await audit.ingest({ events });
    }),
  }));
  app.enableShutdownHooks();
  const globalPrefix = 'api';
  app.setGlobalPrefix(globalPrefix);
  const port = Number(process.env.PORT ?? 3333);
  await app.listen(port);
  Logger.log(
    `Application is running on: http://localhost:${port}/${globalPrefix}`,
  );
}

/** Phân hệ của một đường dẫn trên api nền tảng (phục vụ nhiều phân hệ). */
function apiAuditModule(route: string): string | null {
  const match = /^\/api\/(platform|connect)\/v\d+\/([^/]+)/.exec(route);
  if (!match) return null;
  if (match[1] === 'connect') return 'connect';
  const segment = match[2] ?? '';
  const map: Record<string, string> = {
    chat: 'chat', connect: 'connect', mail: 'mail', calendar: 'calendar', reports: 'report', report: 'report', brand: 'brand', audit: 'audit',
    'assistant-identity': 'assistant', users: 'identity', 'tenant-users': 'identity', roles: 'identity', permissions: 'identity',
    'data-scopes': 'identity', organization: 'identity', 'organization-nodes': 'identity', people: 'identity', authorization: 'identity',
  };
  return map[segment] ?? 'platform';
}

bootstrap();
