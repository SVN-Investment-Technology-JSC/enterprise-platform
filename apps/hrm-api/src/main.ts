import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { assertProductionEnvironment } from './app/assert-production-env.js';
import { HrmApiModule } from './app/hrm-api.module.js';
import { applyTrustProxy, auditTrail } from '@enterprise-platform/platform-module-access';

async function bootstrap() {
  try {
    process.loadEnvFile?.('.env');
  } catch {
    /* environment can be injected by runtime */
  }

  assertProductionEnvironment();
  const app = await NestFactory.create(HrmApiModule);
  app.use(cookieParser());
  // IP thật của người dùng sau proxy + nhật ký hoạt động (docs/nhat-ky-hoat-dong.md).
  applyTrustProxy(app);
  app.use(auditTrail({ service: 'hrm-api', moduleKey: 'hrm' }));
  app.enableShutdownHooks();

  const globalPrefix = 'api/hrm';
  app.setGlobalPrefix(globalPrefix);

  const port = Number(process.env.PORT ?? 3339);
  await app.listen(port);
  Logger.log(`Application is running on: http://localhost:${port}/${globalPrefix}`);
}

void bootstrap();
