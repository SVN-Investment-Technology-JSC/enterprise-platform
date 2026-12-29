import { Body, Controller, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AddressInfo } from 'node:net';
import { useInventoryBodyParsers } from './inventory-body-parsers';

@Controller()
class EchoController {
  @Post('v1/internal/reservations')
  reservations(@Body() body: { items: unknown[] }) {
    return { count: body.items.length };
  }
}

@Module({ controllers: [EchoController] })
class EchoModule {}

describe('giới hạn thân JSON của inventory-api', () => {
  let app: NestExpressApplication;
  let url: string;

  beforeAll(async () => {
    app = await NestFactory.create<NestExpressApplication>(EchoModule, { logger: false });
    useInventoryBodyParsers(app);
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/internal/reservations`;
  });

  afterAll(async () => {
    await app.close();
  });

  const send = (nameLength: number) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items: Array.from({ length: 1000 }, () => ({ materialCode: 'x'.repeat(nameLength), quantityReserved: 1 })),
      }),
    });

  it('nhận 1000 dòng vượt 100 KB', async () => {
    const response = await send(200);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ count: 1000 });
  });

  it('từ chối thân trên 1 MB', async () => {
    expect((await send(1100)).status).toBe(413);
  });
});
