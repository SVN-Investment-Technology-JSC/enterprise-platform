import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { InventoryApiModule } from './app/inventory-api.module';
import { applyTrustProxy, auditTrail } from '@enterprise-platform/platform-module-access';
import { useInventoryBodyParsers } from './app/inventory-body-parsers';

async function bootstrap() {
  try { process.loadEnvFile?.('.env'); } catch { /* environment can be injected by the runtime */ }
  const app = await NestFactory.create<NestExpressApplication>(InventoryApiModule);
  app.use(cookieParser());
  // IP thật của người dùng sau proxy + nhật ký hoạt động (docs/nhat-ky-hoat-dong.md).
  applyTrustProxy(app);
  app.use(auditTrail({ service: 'inventory-api', moduleKey: 'inventory' }));
  useInventoryBodyParsers(app);
  app.enableShutdownHooks();
  const globalPrefix = 'api/inventory';
  app.setGlobalPrefix(globalPrefix);
  const port = Number(process.env.PORT ?? 3336);
  await app.listen(port);
  Logger.log(`Application is running on: http://localhost:${port}/${globalPrefix}`);
}

bootstrap();
