import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { assertProductionEnvironment } from './app/assert-production-env';
import { FinanceApiModule } from './app/finance-api.module';
import { applyTrustProxy, auditTrail } from '@enterprise-platform/platform-module-access';

async function bootstrap() {
  try { process.loadEnvFile?.('.env'); } catch { /* environment can be injected by the runtime */ }
  assertProductionEnvironment();
  const app = await NestFactory.create(FinanceApiModule);
  app.use(cookieParser());
  // IP thật của người dùng sau proxy + nhật ký hoạt động (docs/nhat-ky-hoat-dong.md).
  applyTrustProxy(app);
  app.use(auditTrail({ service: 'finance-api', moduleKey: 'finance' }));
  app.enableShutdownHooks();
  const globalPrefix = 'api/finance';
  app.setGlobalPrefix(globalPrefix);
  const port = Number(process.env.PORT ?? 3341);
  await app.listen(port);
  Logger.log(`Application is running on: http://localhost:${port}/${globalPrefix}`);
}

bootstrap();
