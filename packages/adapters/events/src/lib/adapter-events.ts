import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { messageCipher, openOutboxEnvelope, outboxEnvelopeSealed, type MessageCipher } from '@enterprise-platform/contracts-integration/message-crypto';
import amqp, { type Channel, type ConfirmChannel, type ChannelModel, type ConsumeMessage } from 'amqplib';
import type { Pool } from 'pg';

const EXCHANGE = 'enterprise.events';
const DEAD_LETTER_EXCHANGE = 'enterprise.events.dlx';
const RETRY_EXCHANGE = 'enterprise.events.retry';

export const RABBITMQ_RETRY_DELAYS_MS = [5_000, 30_000, 300_000] as const;

export interface RetryQueueDefinition {
  readonly queue: string;
  readonly routingKey: string;
  readonly ttlMs: number;
}

export function buildRetryQueueDefinitions(queue: string): readonly RetryQueueDefinition[] {
  return RABBITMQ_RETRY_DELAYS_MS.map((ttlMs, index) => ({
    queue: `${queue}.retry.${index + 1}`,
    routingKey: `${queue}.retry.${index + 1}`,
    ttlMs,
  }));
}

export class PermanentMessageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentMessageError';
  }
}

export type RetryDisposition =
  | { readonly kind: 'retry'; readonly attempt: number; readonly delayMs: number }
  | { readonly kind: 'dead-letter'; readonly attempt: number; readonly reason: string };

export function retryDisposition(error: unknown, currentAttempt: number): RetryDisposition {
  const attempt = Math.max(0, Math.trunc(currentAttempt));
  const reason = error instanceof Error ? error.message : String(error);
  if (error instanceof PermanentMessageError || attempt >= RABBITMQ_RETRY_DELAYS_MS.length) {
    return { kind: 'dead-letter', attempt, reason };
  }
  return {
    kind: 'retry',
    attempt: attempt + 1,
    delayMs: RABBITMQ_RETRY_DELAYS_MS[attempt],
  };
}

type AmqpConnect = (url: string) => Promise<ChannelModel>;

/** AMQP yêu cầu timestamp là số; envelope thiếu/sai occurredAt không được làm hỏng việc phát. */
export function eventTimestamp(occurredAt: unknown): number {
  const parsed = typeof occurredAt === 'string' ? Date.parse(occurredAt) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Date.now();
}

export class RabbitMqPublisher {
  private connection?: ChannelModel;
  private channel?: ConfirmChannel;

  constructor(
    private readonly url: string,
    private readonly connect: AmqpConnect = (url) => amqp.connect(url),
  ) {}

  async publish(event: IntegrationEventEnvelope): Promise<void> {
    const channel = await this.ensureChannel();
    channel.publish(EXCHANGE, event.type, Buffer.from(JSON.stringify(event)), {
      contentType: 'application/json',
      deliveryMode: 2,
      messageId: event.id,
      timestamp: eventTimestamp(event.occurredAt),
      type: event.type,
      headers: { eventVersion: event.version, tenantId: event.tenantId },
    });
    await channel.waitForConfirms();
  }

  /**
   * Phát một lô sự kiện rồi chờ broker xác nhận MỘT lần cho cả lô (thay vì một vòng xác nhận cho mỗi sự kiện). Thứ tự gọi
   * `publish` giữ nguyên trong kênh. Lỗi (kể cả mất kết nối giữa chừng) được ném ra: nơi gọi tự lùi về `publish` từng sự kiện để
   * tách sự kiện hỏng, vì không biết sự kiện nào của lô đã được xác nhận.
   */
  async publishBatch(events: readonly IntegrationEventEnvelope[]): Promise<void> {
    if (events.length === 0) return;
    const channel = await this.ensureChannel();
    for (const event of events) {
      channel.publish(EXCHANGE, event.type, Buffer.from(JSON.stringify(event)), {
        contentType: 'application/json',
        deliveryMode: 2,
        messageId: event.id,
        timestamp: eventTimestamp(event.occurredAt),
        type: event.type,
        headers: { eventVersion: event.version, tenantId: event.tenantId },
      });
    }
    await channel.waitForConfirms();
  }

  async close(): Promise<void> {
    // Giữ tham chiếu trước: đóng channel phát `close`, handler `reset` sẽ xoá
    // `this.connection` và connection không còn được đóng (treo tiến trình).
    const { channel, connection } = this;
    this.channel = undefined;
    this.connection = undefined;
    await channel?.close();
    await connection?.close();
  }

  private async ensureChannel(): Promise<ConfirmChannel> {
    if (this.channel) return this.channel;
    const connection = await this.connect(this.url);
    this.connection = connection;
    // Mất kết nối (heartbeat timeout khi máy ngủ, broker khởi động lại…) phát
    // `error` trên connection/channel. Không lắng nghe thì Node coi là lỗi
    // không bắt và thoát cả tiến trình. Bỏ kết nối hỏng; lần publish sau (relay
    // outbox tự thử lại) mở kết nối mới.
    const reset = () => {
      if (this.connection !== connection) return;
      this.channel = undefined;
      this.connection = undefined;
    };
    connection.on('error', (error: unknown) => {
      console.warn(
        `RabbitMQ publisher connection error: ${error instanceof Error ? error.message : String(error)}`,
      );
      reset();
    });
    connection.on('close', reset);
    const channel = await connection.createConfirmChannel();
    channel.on('error', (error: unknown) => {
      console.warn(
        `RabbitMQ publisher channel error: ${error instanceof Error ? error.message : String(error)}`,
      );
      reset();
    });
    channel.on('close', reset);
    await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
    await channel.assertExchange(DEAD_LETTER_EXCHANGE, 'topic', { durable: true });
    await channel.assertQueue('enterprise.events.dead', { durable: true });
    await channel.bindQueue('enterprise.events.dead', DEAD_LETTER_EXCHANGE, '#');
    this.channel = channel;
    return channel;
  }
}

interface OutboxRow {
  id: string;
  payload: IntegrationEventEnvelope;
  occurred_at: Date | string;
}

/** Sau số lần lỗi này sự kiện được "đỗ" lại (không chặn hàng đợi), vận hành xử lý bằng tay. */
export const OUTBOX_MAX_ATTEMPTS = 10;

/**
 * Sự kiện do consumer nội bộ đọc thẳng từ outbox của tenant (org-hrm-bridge) và tự đánh dấu đã xử lý;
 * relay không được phát/đánh dấu chúng để tránh tranh chấp làm mất đồng bộ.
 */
export const OUTBOX_INTERNALLY_CONSUMED_TYPES: readonly string[] = [
  'hrm.employee.offboarded',
  'core.org.assignment.created',
  'core.org.assignment.ended',
  'core.org.position.deleted',
];

/**
 * Bù các trường bắt buộc của envelope cho sự kiện do trigger SQL ghi (không có occurredAt/tenantId).
 */
export function normalizeOutboxEnvelope(
  row: Pick<OutboxRow, 'payload' | 'occurred_at'>,
  tenantId?: string,
): IntegrationEventEnvelope {
  const occurredAt = row.occurred_at instanceof Date ? row.occurred_at.toISOString() : String(row.occurred_at);
  return {
    ...row.payload,
    occurredAt: typeof row.payload.occurredAt === 'string' ? row.payload.occurredAt : occurredAt,
    tenantId: typeof row.payload.tenantId === 'string' ? row.payload.tenantId : (tenantId ?? ''),
  } as IntegrationEventEnvelope;
}

export class TransactionalOutboxRelay {
  constructor(
    private readonly pool: Pool,
    private readonly publisher: RabbitMqPublisher,
    private readonly batchSize = 50,
    private readonly mayPublish?: (event: IntegrationEventEnvelope) => Promise<boolean>,
    private readonly tenantId?: string,
    private readonly maxAttempts = OUTBOX_MAX_ATTEMPTS,
  ) {}

  /**
   * Phát một lô sự kiện. Một sự kiện lỗi không chặn các sự kiện phía sau: lỗi được ghi nhận,
   * vòng lặp đi tiếp, và sự kiện vượt quá maxAttempts không còn được chọn nữa.
   */
  async flush(): Promise<number> {
    const client = await this.pool.connect();
    const failures: string[] = [];
    let published = 0;
    try {
      await client.query('BEGIN');
      const result = await client.query<OutboxRow>(
        `SELECT id, payload, occurred_at
           FROM integration_schema.outbox_events
          WHERE published_at IS NULL AND attempts < $2
            AND event_type <> ALL($3::text[])
          ORDER BY occurred_at
          FOR UPDATE SKIP LOCKED
          LIMIT $1`,
        [this.batchSize, this.maxAttempts, OUTBOX_INTERNALLY_CONSUMED_TYPES],
      );
      const done: string[] = [];
      const failed: { id: string; message: string }[] = [];
      // Bước 1: chuẩn hoá bao thư và hỏi `mayPublish` (nếu có); sự kiện bị từ chối vẫn được đánh dấu đã xử lý như trước.
      const ready: { id: string; event: IntegrationEventEnvelope }[] = [];
      // Nội dung trong bao thư có thể đã mã hoá khi lưu (docs/ma-hoa-tin-nhan.md): giải mã trước khi phát để consumer nhận bản rõ như cũ.
      // Khoá nạp một lần cho lô, chỉ khi có bao thư mã hoá; nạp trên pool (không trong giao dịch đang khoá dòng outbox).
      let cipher: MessageCipher | null = null;
      for (const row of result.rows) {
        try {
          let event = normalizeOutboxEnvelope(row, this.tenantId);
          if (outboxEnvelopeSealed(event)) {
            cipher ??= await messageCipher(this.pool);
            event = openOutboxEnvelope(cipher, event);
          }
          if (!this.mayPublish || await this.mayPublish(event)) ready.push({ id: row.id, event });
          else done.push(row.id);
        } catch (error) {
          failed.push({ id: row.id, message: error instanceof Error ? error.message : String(error) });
        }
      }
      // Bước 2: phát CẢ LÔ rồi chờ một lần xác nhận. Lô lỗi thì lùi về phát từng sự kiện để chỉ sự kiện hỏng bị tính lỗi.
      if (ready.length > 0) {
        let batchOk = false;
        if (ready.length > 1 && typeof this.publisher.publishBatch === 'function') {
          try {
            await this.publisher.publishBatch(ready.map((item) => item.event));
            batchOk = true;
          } catch {
            batchOk = false;
          }
        }
        if (batchOk) done.push(...ready.map((item) => item.id));
        else {
          for (const item of ready) {
            try {
              await this.publisher.publish(item.event);
              done.push(item.id);
            } catch (error) {
              failed.push({ id: item.id, message: error instanceof Error ? error.message : String(error) });
            }
          }
        }
      }
      // Bước 3: ghi kết quả bằng hai câu lệnh cho cả lô (trước đây một UPDATE cho mỗi sự kiện).
      if (done.length > 0) {
        await client.query(
          `UPDATE integration_schema.outbox_events
              SET published_at = now(), attempts = attempts + 1, last_error = NULL
            WHERE id = ANY($1::uuid[])`,
          [done],
        );
        published = done.length;
      }
      for (const item of failed) {
        failures.push(`${item.id}: ${item.message}`);
        await client.query(
          `UPDATE integration_schema.outbox_events
              SET attempts = attempts + 1, last_error = left($2, 2000)
            WHERE id = $1 AND published_at IS NULL`,
          [item.id, item.message],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    if (failures.length) {
      throw new Error(`Outbox: ${failures.length} sự kiện lỗi (đã phát ${published}); ${failures[0]}`);
    }
    return published;
  }

  /**
   * Phát liên tục từng lô cho tới khi hết sự kiện chờ hoặc hết `budgetMs`. Một lần `flush` mỗi giây giới hạn thông lượng ở
   * `batchSize` sự kiện/giây và làm tin chat trễ hàng chục giây khi có đợt dồn (vd. 300 người mở chat cùng lúc).
   */
  async flushUntilDrained(budgetMs = 800): Promise<number> {
    const deadline = Date.now() + budgetMs;
    let total = 0;
    for (;;) {
      const published = await this.flush();
      total += published;
      if (published < this.batchSize || Date.now() >= deadline) return total;
    }
  }
}

export class IdempotentInbox {
  constructor(private readonly pool: Pool, private readonly consumer: string) {}

  async process(event: IntegrationEventEnvelope, handler: () => Promise<void>): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query(
        `INSERT INTO integration_schema.inbox_messages (consumer, event_id)
         VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING event_id`,
        [this.consumer, event.id],
      );
      if (inserted.rowCount === 0) { await client.query('ROLLBACK'); return false; }
      await handler();
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
}

export interface RabbitMqConsumerOptions {
  readonly queue: string;
  readonly bindings: readonly string[];
  readonly prefetch?: number;
  /** Số lần giữ-lại-rồi-thử-lại cho lỗi tạm thời trước khi chuyển vào DLQ. */
  readonly maxTransientRetries?: number;
  /** Độ trễ cơ sở (ms) cho lỗi tạm thời; nhân theo số lần đã thử. */
  readonly transientRetryDelayMs?: number;
}

/** Lỗi tạm thời (tenant bận, chưa migrate...): thử lại có độ trễ, không vào DLQ ngay. */
export class TransientConsumerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransientConsumerError';
  }
}

export const RECONNECT_MIN_DELAY_MS = 1_000;
export const RECONNECT_MAX_DELAY_MS = 30_000;
export const RECONNECT_GIVE_UP_MS = 5 * 60_000;

/** Exponential backoff có jitter, nằm trong [1s, 30s]. */
export function reconnectDelayMs(attempt: number, random = Math.random): number {
  const capped = Math.min(
    RECONNECT_MAX_DELAY_MS,
    RECONNECT_MIN_DELAY_MS * 2 ** Math.max(0, attempt),
  );
  const jittered = capped * (0.5 + random() * 0.5);
  return Math.round(
    Math.min(RECONNECT_MAX_DELAY_MS, Math.max(RECONNECT_MIN_DELAY_MS, jittered)),
  );
}

export interface RabbitMqConsumerDeps {
  readonly connect?: (url: string) => Promise<ChannelModel>;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly exit?: (code: number) => void;
  readonly giveUpAfterMs?: number;
}

export class RabbitMqConsumer {
  private connection?: ChannelModel;
  private channel?: Channel;
  private handler?: (event: IntegrationEventEnvelope) => Promise<void>;
  private reconnecting?: Promise<void>;
  private stopped = false;
  private readonly deps: Required<RabbitMqConsumerDeps>;

  constructor(
    private readonly url: string,
    private readonly options: RabbitMqConsumerOptions,
    deps: RabbitMqConsumerDeps = {},
  ) {
    this.deps = {
      connect: deps.connect ?? ((u) => amqp.connect(u)),
      sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
      now: deps.now ?? Date.now,
      random: deps.random ?? Math.random,
      exit: deps.exit ?? ((code) => process.exit(code)),
      giveUpAfterMs: deps.giveUpAfterMs ?? RECONNECT_GIVE_UP_MS,
    };
  }

  /** Kết nối và tiêu thụ; lỗi kết nối ban đầu cũng đi qua vòng retry. */
  async start(handler: (event: IntegrationEventEnvelope) => Promise<void>): Promise<void> {
    if (this.handler) return;
    this.handler = handler;
    this.stopped = false;
    await this.connectWithRetry();
  }

  private async connectWithRetry(): Promise<void> {
    const startedAt = this.deps.now();
    for (let attempt = 0; !this.stopped; attempt += 1) {
      try {
        await this.open();
        if (attempt > 0) console.warn(`Consumer ${this.options.queue} reconnected.`);
        return;
      } catch (error) {
        await this.teardown();
        const message = error instanceof Error ? error.message : String(error);
        if (this.deps.now() - startedAt >= this.deps.giveUpAfterMs) {
          console.error(`Consumer ${this.options.queue} could not reconnect in time (${message}); exiting.`);
          this.deps.exit(1);
          return;
        }
        const delay = reconnectDelayMs(attempt, this.deps.random);
        console.warn(`Consumer ${this.options.queue} connect failed (${message}); retry in ${delay}ms.`);
        await this.deps.sleep(delay);
      }
    }
  }

  private async open(): Promise<void> {
    const connection = await this.deps.connect(this.url);
    this.connection = connection;
    connection.on('error', (error: unknown) => {
      console.error(`Consumer ${this.options.queue} connection error:`, error instanceof Error ? error.message : error);
    });
    connection.on('close', () => this.onLost(connection));
    const channel = await connection.createConfirmChannel();
    this.channel = channel;
    channel.on('error', (error: unknown) => {
      console.error(`Consumer ${this.options.queue} channel error:`, error instanceof Error ? error.message : error);
    });
    channel.on('close', () => this.onLost(connection));
    await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
    await channel.assertExchange(DEAD_LETTER_EXCHANGE, 'topic', { durable: true });
    await channel.assertExchange(RETRY_EXCHANGE, 'direct', { durable: true });
    await channel.assertQueue(this.options.queue, {
      durable: true,
      arguments: { 'x-dead-letter-exchange': DEAD_LETTER_EXCHANGE },
    });
    await channel.assertQueue('enterprise.events.dead', { durable: true });
    await channel.bindQueue('enterprise.events.dead', DEAD_LETTER_EXCHANGE, '#');
    for (const retry of buildRetryQueueDefinitions(this.options.queue)) {
      await channel.assertQueue(retry.queue, {
        durable: true,
        arguments: {
          'x-message-ttl': retry.ttlMs,
          'x-dead-letter-exchange': '',
          'x-dead-letter-routing-key': this.options.queue,
        },
      });
      await channel.bindQueue(retry.queue, RETRY_EXCHANGE, retry.routingKey);
    }
    for (const binding of this.options.bindings) {
      await channel.bindQueue(this.options.queue, EXCHANGE, binding);
    }
    await channel.prefetch(this.options.prefetch ?? 8);
    await channel.consume(this.options.queue, (message) => {
      if (!message) return;
      void this.handle(channel, message);
    });
  }

  private async handle(channel: ConfirmChannel, message: ConsumeMessage): Promise<void> {
    try {
      let event: IntegrationEventEnvelope;
      try {
        event = JSON.parse(message.content.toString('utf8')) as IntegrationEventEnvelope;
      } catch {
        throw new PermanentMessageError('Message is not valid JSON.');
      }
      await this.handler?.(event);
      this.safely(() => channel.ack(message));
    } catch (error) {
      console.error(`Consumer ${this.options.queue} failed:`, error instanceof Error ? error.message : error);
      const headers = message.properties.headers;
      if (error instanceof TransientConsumerError) {
        const retries = Number(headers?.['x-transient-retries'] ?? 0);
        if (retries < (this.options.maxTransientRetries ?? 5)) {
          // Giữ tin chưa ack trong lúc chờ; sập process thì broker giao lại.
          await this.deps.sleep((this.options.transientRetryDelayMs ?? 2_000) * (retries + 1));
          await this.relocate(channel, message, () =>
            channel.sendToQueue(this.options.queue, message.content, {
              ...message.properties,
              persistent: true,
              headers: { ...headers, 'x-transient-retries': retries + 1 },
            }),
          );
          return;
        }
        // Hết ngân sách thử lại tạm thời: vào DLQ kèm lý do thay vì nack trần.
        await this.settle(channel, message, { kind: 'dead-letter', attempt: retries, reason: error.message });
        return;
      }
      const rawAttempt = headers?.['x-retry-attempt'];
      const currentAttempt = typeof rawAttempt === 'number' && Number.isFinite(rawAttempt) ? rawAttempt : 0;
      await this.settle(channel, message, retryDisposition(error, currentAttempt));
    }
  }

  /** Đưa tin vào retry queue (TTL) hoặc DLQ theo `disposition`. */
  private async settle(channel: ConfirmChannel, message: ConsumeMessage, disposition: RetryDisposition): Promise<void> {
    const base = {
      contentType: message.properties.contentType ?? 'application/json',
      deliveryMode: 2,
      messageId: message.properties.messageId,
      timestamp: message.properties.timestamp,
      type: message.properties.type,
      correlationId: message.properties.correlationId,
    };
    const originalRoutingKey = message.fields.routingKey;
    if (disposition.kind === 'retry') {
      const retry = buildRetryQueueDefinitions(this.options.queue)[disposition.attempt - 1];
      await this.relocate(channel, message, () =>
        channel.publish(RETRY_EXCHANGE, retry.routingKey, message.content, {
          ...base,
          headers: {
            ...message.properties.headers,
            'x-retry-attempt': disposition.attempt,
            'x-retry-delay-ms': disposition.delayMs,
            'x-original-routing-key': originalRoutingKey,
          },
        }),
      );
      return;
    }
    await this.relocate(channel, message, () =>
      channel.publish(DEAD_LETTER_EXCHANGE, originalRoutingKey || this.options.queue, message.content, {
        ...base,
        headers: {
          ...message.properties.headers,
          'x-retry-attempt': disposition.attempt,
          'x-failure-reason': disposition.reason.slice(0, 1_000),
          'x-original-routing-key': originalRoutingKey,
        },
      }),
    );
  }

  /** Ghi tin sang nơi khác và chỉ ack khi broker đã xác nhận; lỗi thì trả tin về hàng đợi để không mất. */
  private async relocate(channel: ConfirmChannel, message: ConsumeMessage, send: () => void): Promise<void> {
    try {
      send();
      await channel.waitForConfirms();
    } catch (error) {
      console.error(
        `Consumer ${this.options.queue} could not persist retry/DLQ:`,
        error instanceof Error ? error.message : error,
      );
      this.safely(() => channel.nack(message, false, true));
      return;
    }
    this.safely(() => channel.ack(message));
  }

  private safely(action: () => void): void {
    try {
      action();
    } catch (error) {
      // Kênh đã đóng (đang reconnect): broker sẽ giao lại tin chưa ack.
      console.warn(`Consumer ${this.options.queue} ack skipped:`, error instanceof Error ? error.message : error);
    }
  }

  private onLost(connection: ChannelModel): void {
    if (this.stopped || this.connection !== connection || this.reconnecting) return;
    console.warn(`Consumer ${this.options.queue} lost its broker connection; reconnecting.`);
    this.channel = undefined;
    this.connection = undefined;
    this.reconnecting = this.connectWithRetry().finally(() => {
      this.reconnecting = undefined;
    });
  }

  private async teardown(): Promise<void> {
    const { channel, connection } = this;
    this.channel = undefined;
    this.connection = undefined;
    await channel?.close().catch(() => undefined);
    await connection?.close().catch(() => undefined);
  }

  isReady(): boolean {
    return this.channel !== undefined;
  }

  async close(): Promise<void> {
    this.stopped = true;
    await this.teardown();
    this.handler = undefined;
  }
}

export interface OutboxHealth {
  /** Số sự kiện chưa phát và chưa vượt quá maxAttempts (đang hoạt động). */
  readonly pending: number;
  /** Số sự kiện đã bị đỗ lại do lỗi quá nhiều lần (attempts >= max); cần vận hành xử lý. */
  readonly parked: number;
  /** Tuổi (giây) của sự kiện chưa phát cũ nhất đang chờ; null nếu không có. */
  readonly oldestPendingAgeSeconds: number | null;
}

export async function outboxHealth(
  pool: Pick<Pool, 'query'>,
  maxAttempts = OUTBOX_MAX_ATTEMPTS,
): Promise<OutboxHealth> {
  const result = await pool.query<{ pending: string; parked: string; oldest_age: string | null }>(
    `SELECT count(*) FILTER (WHERE attempts < $1)::text AS pending,
            count(*) FILTER (WHERE attempts >= $1)::text AS parked,
            extract(epoch FROM now() - min(occurred_at) FILTER (WHERE attempts < $1))::text AS oldest_age
       FROM integration_schema.outbox_events
      WHERE published_at IS NULL AND event_type <> ALL($2::text[])`,
    [maxAttempts, OUTBOX_INTERNALLY_CONSUMED_TYPES],
  );
  const row = result.rows[0];
  return {
    pending: Number(row?.pending ?? 0),
    parked: Number(row?.parked ?? 0),
    oldestPendingAgeSeconds: row?.oldest_age == null ? null : Math.max(0, Math.round(Number(row.oldest_age))),
  };
}

export const OUTBOX_BACKLOG_WARN_COUNT = 500;
export const OUTBOX_BACKLOG_WARN_AGE_SECONDS = 15 * 60;

/** Trả thông điệp cảnh báo (hoặc null nếu bình thường). */
export function outboxHealthWarning(
  health: OutboxHealth,
  limits = { count: OUTBOX_BACKLOG_WARN_COUNT, ageSeconds: OUTBOX_BACKLOG_WARN_AGE_SECONDS },
): string | null {
  const parts: string[] = [];
  if (health.parked > 0) parts.push(`${health.parked} sự kiện bị đỗ (attempts>=${OUTBOX_MAX_ATTEMPTS})`);
  if (health.pending > limits.count) parts.push(`backlog ${health.pending} sự kiện (> ${limits.count})`);
  if ((health.oldestPendingAgeSeconds ?? 0) > limits.ageSeconds)
    parts.push(`sự kiện cũ nhất chờ ${health.oldestPendingAgeSeconds}s (> ${limits.ageSeconds}s)`);
  return parts.length ? parts.join('; ') : null;
}

/** Số ngày giữ sự kiện outbox ĐÃ GIAO trước khi xoá (biến `OUTBOX_RETENTION_DAYS`, mặc định 7; 0 = tắt dọn). */
export const OUTBOX_RETENTION_DEFAULT_DAYS = 7;

export function outboxRetentionDaysFromEnv(env: Readonly<Record<string, string | undefined>>): number {
  const raw = env.OUTBOX_RETENTION_DAYS?.trim();
  if (!raw) return OUTBOX_RETENTION_DEFAULT_DAYS;
  const days = Number(raw);
  return Number.isFinite(days) && days >= 0 ? Math.floor(days) : OUTBOX_RETENTION_DEFAULT_DAYS;
}

/**
 * Xoá các sự kiện outbox đã giao (`published_at` có giá trị) quá `olderThanDays` ngày, theo lô nhỏ (mỗi lô một câu DELETE tự commit, không khoá
 * bảng lâu) cho tới khi hết hoặc hết `budgetMs`. Không đụng sự kiện chưa giao hay đang bị đỗ lỗi (`published_at` rỗng). Sự kiện mang bản sao nội
 * dung (đoạn trích tin...) vì vậy không còn mãi trong DB. Trả số dòng đã xoá.
 */
export async function purgeDeliveredOutbox(
  pool: Pick<Pool, 'query'>,
  options: { readonly olderThanDays: number; readonly batchSize?: number; readonly budgetMs?: number; readonly now?: () => number },
): Promise<number> {
  if (!(options.olderThanDays > 0)) return 0;
  const now = options.now ?? Date.now;
  const deadline = now() + (options.budgetMs ?? 5_000);
  const batch = Math.min(Math.max(Math.trunc(options.batchSize ?? 2_000), 1), 20_000);
  let removed = 0;
  for (;;) {
    const result = await pool.query(
      `DELETE FROM integration_schema.outbox_events
        WHERE id IN (SELECT id FROM integration_schema.outbox_events
                      WHERE published_at IS NOT NULL AND published_at < now() - make_interval(days => $1::int)
                      LIMIT $2)`,
      [options.olderThanDays, batch],
    );
    const count = result.rowCount ?? 0;
    removed += count;
    if (count < batch || now() >= deadline) return removed;
  }
}
