import 'reflect-metadata';
import { Controller, Get, Module, Param, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AddressInfo } from 'node:net';
import { createCaseSensitiveExpressAdapter } from './case-sensitive-express-adapter';

let handled: string[] = [];

@Controller('v1')
class ProbeController {
  @Post('documents/:id')
  write(@Param('id') id: string) {
    handled.push(`documents:${id}`);
    return { id };
  }

  @Get('files/:ticket')
  file(@Param('ticket') ticket: string) {
    handled.push(`files:${ticket}`);
    return { ticket };
  }
}

@Module({ controllers: [ProbeController] })
class ProbeModule {}

/** Dựng app như `main.ts` của các API: tiền tố toàn cục rồi lắng nghe cổng thật. */
async function listen(app: NestExpressApplication): Promise<string> {
  app.setGlobalPrefix('api/workspace');
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

describe('createCaseSensitiveExpressAdapter', () => {
  let app: NestExpressApplication;
  let base: string;

  beforeAll(async () => {
    app = await NestFactory.create<NestExpressApplication>(ProbeModule, createCaseSensitiveExpressAdapter(), {
      logger: false,
    });
    base = await listen(app);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    handled = [];
  });

  it('đường viết thường như khai báo vẫn tới handler', async () => {
    const response = await fetch(`${base}/api/workspace/v1/documents/abc`, { method: 'POST' });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: 'abc' });
    expect(handled).toEqual(['documents:abc']);
  });

  it.each([
    '/api/workspace/v1/DOCUMENTS/abc',
    '/api/workspace/v1/Documents/abc',
    '/api/workspace/V1/documents/abc',
    '/api/WORKSPACE/v1/documents/abc',
    '/API/workspace/v1/documents/abc',
  ])('đường khác chữ hoa thường %s trả 404, không tới handler', async (path) => {
    const response = await fetch(`${base}${path}`, { method: 'POST' });
    expect(response.status).toBe(404);
    expect(handled).toEqual([]);
  });

  it('tham số đường dẫn vẫn khớp và giữ nguyên chữ hoa (phiếu tải tệp)', async () => {
    const ticket = 'eyJ0IjoiVGVuYW50QSIsImsiOiJLZXkifQ.Sig_-AbCxYz09';
    const response = await fetch(`${base}/api/workspace/v1/files/${ticket}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ticket });
    expect(handled).toEqual([`files:${ticket}`]);
  });
});

/*
 * Lý do phải tạo adapter riêng: `ExpressAdapter` gọi `instance.use(...)` ngay trong constructor, nên router của
 * Express được tạo với cấu hình lúc đó. Đặt cờ bằng `app.set(...)` sau `NestFactory.create` không còn tác dụng.
 */
describe('adapter mặc định của Nest', () => {
  let app: NestExpressApplication;
  let base: string;

  beforeAll(async () => {
    app = await NestFactory.create<NestExpressApplication>(ProbeModule, { logger: false });
    app.set('case sensitive routing', true);
    base = await listen(app);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    handled = [];
  });

  it('vẫn khớp đường viết hoa dù đặt cờ sau khi tạo app', async () => {
    const response = await fetch(`${base}/api/workspace/v1/DOCUMENTS/abc`, { method: 'POST' });
    expect(response.status).toBe(201);
    expect(handled).toEqual(['documents:abc']);
  });
});
