/**
 * This is not a production server yet!
 * This is only a minimal backend to get started.
 */

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { AppModule } from './app/app.module';
import { applyTrustProxy, auditTrail } from '@enterprise-platform/platform-module-access';

async function bootstrap() {
  try { process.loadEnvFile?.('.env'); } catch { /* environment can be injected by the runtime */ }
  const app = await NestFactory.create(AppModule);
  app.use(cookieParser());
  // IP thật của người dùng sau proxy + nhật ký hoạt động (docs/nhat-ky-hoat-dong.md).
  applyTrustProxy(app);
  app.use(auditTrail({ service: 'maintenance-api', moduleKey: 'maintenance' }));
  app.enableShutdownHooks();
  const globalPrefix = 'api/maintenance';
  app.setGlobalPrefix(globalPrefix);
  const port = Number(process.env.PORT ?? 3335);
  await app.listen(port);
  Logger.log(
    `Application is running on: http://localhost:${port}/${globalPrefix}`,
  );
}

bootstrap();
