import { RabbitMqPublisher, TransactionalOutboxRelay } from './adapter-events.js';

interface Row {
  readonly id: string;
  readonly payload: Record<string, unknown>;
  readonly occurred_at: string;
}

/** Pool giả: SELECT trả các dòng còn lại theo LIMIT, ghi lại mọi câu lệnh. */
class FakePool {
  readonly queries: { sql: string; params: unknown[] }[] = [];
  constructor(private rows: Row[]) {}
  async connect() {
    return {
      query: async (sql: string, params: unknown[] = []) => {
        this.queries.push({ sql, params });
        if (/SELECT id, payload/.test(sql)) return { rows: this.rows.splice(0, Number(params[0])) };
        return { rows: [] };
      },
      release: () => undefined,
    };
  }
  updates() {
    return this.queries.filter((q) => /UPDATE integration_schema\.outbox_events/.test(q.sql));
  }
}

const rows = (count: number, from = 0): Row[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(from + i).padStart(12, '0')}`,
    payload: { id: `evt-${from + i}`, type: 'chat.test', version: 1, tenantId: 't1', occurredAt: '2026-12-02T00:00:00.000Z', payload: {} },
    occurred_at: '2026-12-02T00:00:00.000Z',
  }));

const relayOf = (pool: FakePool, publisher: unknown, batchSize = 50) =>
  new TransactionalOutboxRelay(pool as never, publisher as RabbitMqPublisher, batchSize);

describe('TransactionalOutboxRelay', () => {
  it('phát cả lô bằng MỘT lần xác nhận và đánh dấu bằng MỘT câu UPDATE', async () => {
    const pool = new FakePool(rows(5));
    const publisher = { publish: jest.fn(), publishBatch: jest.fn(async (_events: readonly { id: string }[]) => undefined) };
    await expect(relayOf(pool, publisher).flush()).resolves.toBe(5);
    expect(publisher.publishBatch).toHaveBeenCalledTimes(1);
    expect(publisher.publishBatch.mock.calls[0][0]).toHaveLength(5);
    expect(publisher.publish).not.toHaveBeenCalled();
    expect(pool.updates()).toHaveLength(1);
    expect((pool.updates()[0].params[0] as string[]).length).toBe(5);
  });

  it('lô lỗi thì lùi về từng sự kiện: chỉ sự kiện hỏng bị tính lỗi, các sự kiện còn lại vẫn được đánh dấu đã phát', async () => {
    const pool = new FakePool(rows(3));
    const publisher = {
      publishBatch: jest.fn(async () => {
        throw new Error('mất kết nối');
      }),
      publish: jest.fn(async (event: { id: string }) => {
        if (event.id === 'evt-1') throw new Error('sự kiện hỏng');
      }),
    };
    await expect(relayOf(pool, publisher).flush()).rejects.toThrow(/1 sự kiện lỗi \(đã phát 2\)/);
    expect(publisher.publish).toHaveBeenCalledTimes(3);
    const updates = pool.updates();
    const done = updates.find((q) => /published_at = now\(\)/.test(q.sql));
    expect((done?.params[0] as string[]).length).toBe(2);
    const failed = updates.find((q) => /last_error = left/.test(q.sql));
    expect(failed?.params[1]).toBe('sự kiện hỏng');
  });

  it('publisher chỉ có publish (không có publishBatch) vẫn chạy như trước', async () => {
    const pool = new FakePool(rows(4));
    const publisher = { publish: jest.fn(async () => undefined) };
    await expect(relayOf(pool, publisher).flush()).resolves.toBe(4);
    expect(publisher.publish).toHaveBeenCalledTimes(4);
  });

  it('mayPublish từ chối thì sự kiện vẫn được đánh dấu đã xử lý nhưng không phát', async () => {
    const pool = new FakePool(rows(3));
    const publisher = { publish: jest.fn(), publishBatch: jest.fn(async (_events: readonly { id: string }[]) => undefined) };
    const relay = new TransactionalOutboxRelay(pool as never, publisher as never, 50, async (event) => event.id !== 'evt-0');
    await expect(relay.flush()).resolves.toBe(3);
    expect(publisher.publishBatch.mock.calls[0][0].map((e: { id: string }) => e.id)).toEqual(['evt-1', 'evt-2']);
  });

  it('flushUntilDrained phát liên tục từng lô tới khi hết sự kiện chờ', async () => {
    const pool = new FakePool(rows(450));
    const publisher = { publish: jest.fn(), publishBatch: jest.fn(async (_events: readonly { id: string }[]) => undefined) };
    await expect(relayOf(pool, publisher, 200).flushUntilDrained(10_000)).resolves.toBe(450);
    expect(publisher.publishBatch).toHaveBeenCalledTimes(3);
  });

  it('flushUntilDrained dừng khi hết ngân sách thời gian (không giữ tick của worker quá lâu)', async () => {
    const pool = new FakePool(rows(450));
    const publisher = { publish: jest.fn(), publishBatch: jest.fn(async (_events: readonly { id: string }[]) => undefined) };
    await expect(relayOf(pool, publisher, 200).flushUntilDrained(0)).resolves.toBe(200);
    expect(publisher.publishBatch).toHaveBeenCalledTimes(1);
  });
});

describe('RabbitMqPublisher.publishBatch', () => {
  it('gọi publish cho từng sự kiện theo thứ tự rồi chờ xác nhận đúng một lần', async () => {
    const order: string[] = [];
    const channel = {
      assertExchange: jest.fn(async () => undefined),
      assertQueue: jest.fn(async () => undefined),
      bindQueue: jest.fn(async () => undefined),
      publish: jest.fn((_ex: string, type: string) => {
        order.push(`publish:${type}`);
        return true;
      }),
      waitForConfirms: jest.fn(async () => {
        order.push('confirm');
      }),
      on: jest.fn(),
    };
    const connection = { on: jest.fn(), createConfirmChannel: jest.fn(async () => channel) };
    const publisher = new RabbitMqPublisher('amqp://localhost', (async () => connection) as never);
    const event = (type: string) => ({ id: type, type, version: 1, tenantId: 't', occurredAt: '2026-12-02T00:00:00.000Z', payload: {} }) as never;
    await publisher.publishBatch([event('a'), event('b'), event('c')]);
    expect(order).toEqual(['publish:a', 'publish:b', 'publish:c', 'confirm']);
    expect(channel.waitForConfirms).toHaveBeenCalledTimes(1);
  });
});
