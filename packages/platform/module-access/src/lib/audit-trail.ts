import {
  AUDIT_INGEST_PATH,
  auditDevice,
  auditFieldNames,
  auditNamedAction,
  auditTarget,
  classifyAuditRequest,
  maskQueryString,
  type AuditEventInput,
  type AuditOutcome,
  type AuthenticatedPrincipal,
} from '@enterprise-platform/contracts-identity';
import { Logger, type INestApplication } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { platformTokenVerifier } from './module-access';

/**
 * Bộ ghi nhật ký hoạt động dùng chung cho mọi API (docs/nhat-ky-hoat-dong.md).
 *
 * Gắn bằng `app.use(auditTrail({ service, moduleKey }))` trong `main.ts`. Ghi mọi thao tác ghi dữ liệu (POST/PUT/PATCH/DELETE, trừ nhịp
 * nền như đang xem/đang gõ/đánh dấu đã đọc) và các GET xuất/tải/xem dữ liệu nhạy cảm (`classifyAuditRequest`), của người dùng đã đăng
 * nhập (token xác minh chữ ký). Ghi sau khi phản hồi xong (`finish`) để có mã kết quả; gửi về máy chủ nền tảng theo lô, không làm chậm
 * request. Chỉ ghi TÊN trường gửi lên, không ghi giá trị; chuỗi truy vấn đã che khoá bí mật.
 *
 * Tắt khẩn cấp: `AUDIT_TRAIL=off`.
 */

export interface AuditSink {
  push(event: AuditEventInput): void;
  flush(): Promise<void>;
}

export interface AuditTrailOptions {
  /** Tên dịch vụ ghi vào nhật ký (`hrm-api`, `api`…). */
  readonly service: string;
  /** Phân hệ mặc định (`hrm`, `workspace`…). */
  readonly moduleKey: string;
  /** Phân hệ theo đường dẫn (api nền tảng phục vụ nhiều phân hệ: chat, connect, mail…). */
  readonly moduleOf?: (route: string) => string | null;
  readonly sink?: AuditSink;
  readonly verifyToken?: (token: string) => Promise<AuthenticatedPrincipal>;
  readonly enabled?: boolean;
}

/** Hàng đợi trong bộ nhớ, gửi theo lô (mặc định 200 sự kiện hoặc 2 giây), thử lại khi lỗi, đầy thì bỏ sự kiện cũ nhất và đếm lại. */
export class BufferedAuditSink implements AuditSink {
  private readonly logger = new Logger('AuditTrail');
  private queue: AuditEventInput[] = [];
  private sending: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private failures = 0;
  private dropped = 0;

  constructor(
    private readonly send: (events: readonly AuditEventInput[]) => Promise<void>,
    private readonly options: { readonly batchSize?: number; readonly intervalMs?: number; readonly maxQueue?: number } = {},
  ) {}

  get size(): number {
    return this.queue.length;
  }

  push(event: AuditEventInput): void {
    const maxQueue = this.options.maxQueue ?? 20_000;
    if (this.queue.length >= maxQueue) {
      this.queue.shift();
      this.dropped += 1;
      if (this.dropped === 1 || this.dropped % 1000 === 0) this.logger.error(`Hàng đợi nhật ký đầy: đã bỏ ${this.dropped} sự kiện cũ nhất (máy chủ nền tảng không nhận).`);
    }
    this.queue.push(event);
    if (this.queue.length >= (this.options.batchSize ?? 200)) void this.flush();
    else this.schedule();
  }

  private schedule(delay = this.options.intervalMs ?? 2000): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delay);
    this.timer.unref?.();
  }

  async flush(): Promise<void> {
    if (this.sending) return this.sending;
    this.sending = (async () => {
      const batchSize = this.options.batchSize ?? 200;
      while (this.queue.length > 0) {
        const batch = this.queue.slice(0, batchSize);
        try {
          await this.send(batch);
          this.queue.splice(0, batch.length);
          this.failures = 0;
        } catch (error) {
          this.failures += 1;
          if (this.failures === 1 || this.failures % 20 === 0) {
            this.logger.warn(`Chưa gửi được ${this.queue.length} sự kiện nhật ký (lần ${this.failures}): ${error instanceof Error ? error.message : String(error)}`);
          }
          // Thử lại sau, giãn dần tới 60 giây.
          if (this.timer) clearTimeout(this.timer);
          this.timer = null;
          this.schedule(Math.min(60_000, 1000 * 2 ** Math.min(this.failures, 6)));
          return;
        }
      }
    })().finally(() => {
      this.sending = null;
    });
    return this.sending;
  }
}

function ingestUrl(): string {
  const explicit = process.env.PLATFORM_AUDIT_URL?.trim();
  if (explicit) return explicit;
  const decision = process.env.PLATFORM_ACCESS_DECISION_URL?.trim();
  if (decision) {
    try {
      const url = new URL(decision);
      return `${url.origin}${AUDIT_INGEST_PATH}`;
    } catch {
      /* dùng mặc định */
    }
  }
  return `http://localhost:3333${AUDIT_INGEST_PATH}`;
}

/** Gửi lô về `POST /api/platform/internal/v1/audit-events` bằng service token. */
export function httpAuditSink(fetcher: typeof fetch = (input, init) => fetch(input, init)): BufferedAuditSink {
  const url = ingestUrl();
  return new BufferedAuditSink(async (events) => {
    const token = process.env.INTERNAL_SERVICE_TOKEN;
    if (!token) throw new Error('INTERNAL_SERVICE_TOKEN chưa đặt');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetcher(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-service-token': token },
        body: JSON.stringify({ events }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`máy chủ trả ${response.status}`);
    } finally {
      clearTimeout(timeout);
    }
  });
}

/** Ghép mẫu đường dẫn (`/api/hrm/v1/leave-requests/:id`) với đường dẫn thật để lấy tham số (không phụ thuộc `req.params` lúc `finish`). */
export function routeParams(route: string, path: string): Record<string, string> {
  const r = route.split('/');
  const p = path.split('?')[0]?.split('/') ?? [];
  const out: Record<string, string> = {};
  for (let i = 0; i < r.length && i < p.length; i += 1) {
    const seg = r[i] as string;
    if (seg.startsWith(':')) {
      const name = seg.slice(1).replace(/[?*+].*$/, '');
      try {
        out[name] = decodeURIComponent(p[i] as string);
      } catch {
        out[name] = p[i] as string;
      }
    }
  }
  return out;
}

function outcomeOf(status: number): AuditOutcome {
  if (status < 400) return 'success';
  if (status === 401 || status === 403) return 'denied';
  if (status >= 500) return 'error';
  return 'failed';
}

function header(request: Request, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function tokenOf(request: Request): string | undefined {
  const bearer = request.headers.authorization;
  if (bearer?.startsWith('Bearer ')) return bearer.slice(7).trim() || undefined;
  const cookie = (request.cookies as Record<string, unknown> | undefined)?.['ep_access'];
  if (typeof cookie === 'string' && cookie) return cookie;
  // Dịch vụ chưa gắn cookie-parser: đọc thẳng header Cookie.
  const raw = request.headers.cookie;
  const match = typeof raw === 'string' ? /(?:^|;\s*)ep_access=([^;]+)/.exec(raw) : null;
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function routeOf(request: Request): string | null {
  const path = (request.route as { path?: unknown } | undefined)?.path;
  if (typeof path === 'string') return `${request.baseUrl ?? ''}${path}`;
  if (Array.isArray(path) && typeof path[0] === 'string') return `${request.baseUrl ?? ''}${path[0]}`;
  return null;
}

/** Dựng sự kiện từ một request đã xong (tách riêng để test). */
export function auditEventFromRequest(
  request: Request,
  status: number,
  principal: AuthenticatedPrincipal,
  options: Pick<AuditTrailOptions, 'service' | 'moduleKey' | 'moduleOf'>,
  category: AuditEventInput['category'],
  durationMs: number,
): AuditEventInput {
  const route = routeOf(request);
  const path = request.originalUrl || request.url;
  const params = route ? routeParams(route, path) : {};
  const { targetType, targetId } = route ? auditTarget(route, params) : { targetType: null, targetId: null };
  const agent = header(request, 'user-agent') ?? '';
  const fields = request.method === 'GET' || request.method === 'DELETE' ? [] : auditFieldNames(request.body);
  const app = header(request, 'x-app-platform') ?? header(request, 'x-client-platform') ?? header(request, 'x-platform');
  const named = route ? auditNamedAction(route, params, request.body) : null;
  return {
    tenantId: principal.kind === 'tenant-user' ? principal.tenantId : null,
    occurredAt: new Date().toISOString(),
    actorId: principal.userId,
    actorKind: principal.kind,
    actorName: principal.displayName ?? null,
    actorEmail: principal.email ?? null,
    sessionId: principal.sessionId ?? null,
    category: named?.category ?? category,
    ...(named ? { label: named.label } : {}),
    action: `${request.method} ${route ?? path.split('?')[0]}`.slice(0, 240),
    module: (route && options.moduleOf?.(route)) || options.moduleKey,
    service: options.service,
    method: request.method,
    route,
    path: maskQueryString(path).slice(0, 600),
    targetType,
    targetId,
    outcome: outcomeOf(status),
    status,
    ip: request.ip ?? request.socket?.remoteAddress ?? null,
    userAgent: agent.slice(0, 400) || null,
    device: auditDevice(agent, app) || null,
    requestId: (header(request, 'x-request-id') ?? '').slice(0, 100) || null,
    durationMs,
    detail: fields.length > 0 ? { fields } : {},
  };
}

/** Middleware Express ghi nhật ký hoạt động. */
export function auditTrail(options: AuditTrailOptions): (request: Request, response: Response, next: NextFunction) => void {
  const enabled = options.enabled ?? process.env.AUDIT_TRAIL?.trim().toLowerCase() !== 'off';
  const sink = options.sink ?? (enabled ? httpAuditSink() : null);
  const verify = options.verifyToken ?? platformTokenVerifier();
  const logger = new Logger('AuditTrail');
  if (enabled && sink) {
    // Gửi nốt hàng đợi khi dịch vụ dừng (deploy): tối đa 3 giây.
    process.once('SIGTERM', () => {
      void Promise.race([sink.flush(), new Promise((resolve) => setTimeout(resolve, 3000))]);
    });
  }
  return (request, response, next) => {
    if (!enabled || !sink) return next();
    const klass = classifyAuditRequest(request.method, request.originalUrl || request.url);
    if (!klass.record) return next();
    const token = tokenOf(request);
    // Không có token: người chưa đăng nhập (bị 401 ở guard) — đăng nhập thất bại do máy chủ nền tảng ghi riêng.
    if (!token) return next();
    const started = Date.now();
    const principal = verify(token).catch(() => null);
    response.once('finish', () => {
      void principal
        .then((who) => {
          if (!who) return;
          sink.push(auditEventFromRequest(request, response.statusCode, who, options, klass.category, Date.now() - started));
        })
        .catch((error: unknown) => logger.warn(`Không dựng được sự kiện nhật ký: ${error instanceof Error ? error.message : String(error)}`));
    });
    next();
  };
}

/**
 * Tin cậy các chặng proxy nội bộ (Traefik/Coolify → nginx gateway) để `request.ip` là IP thật của người dùng (X-Forwarded-For), không
 * phải IP của proxy. `TRUST_PROXY=false` để tắt, hoặc số chặng / danh sách dải mạng theo định dạng của Express.
 */
export function applyTrustProxy(app: INestApplication): void {
  const raw = process.env.TRUST_PROXY?.trim();
  const value = raw === undefined || raw === '' ? 'loopback, linklocal, uniquelocal' : raw === 'false' ? false : /^\d+$/.test(raw) ? Number(raw) : raw;
  const instance = app.getHttpAdapter().getInstance() as { set?: (key: string, value: unknown) => void };
  instance.set?.('trust proxy', value);
}
