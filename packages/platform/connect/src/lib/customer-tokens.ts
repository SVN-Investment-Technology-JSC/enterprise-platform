import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Thẻ phiên của KHÁCH (không phải JWT của nhân viên): khoá, định dạng và cookie RIÊNG. Thẻ nhân viên là JWT RS256 (iss/aud
 * `enterprise-platform`); thẻ khách có dạng `cx1.<payload>.<chữ ký HMAC>`, nên bộ kiểm JWT của nhân viên không bao giờ chấp nhận nó và
 * ngược lại. Dùng chung cho `api` (đăng nhập, API khách) và `realtime-api` (socket khách).
 *
 * Khoá: `CONNECT_SESSION_SECRET` nếu đặt riêng (>= 32 ký tự), không thì dẫn xuất từ `INTERNAL_SERVICE_TOKEN` với nhãn riêng
 * (cùng cách thẻ khách họp). Không có cả hai thì cổng khách tắt.
 */
export const CUSTOMER_ACCESS_TTL_MS = 30 * 60 * 1000;
const PREFIX = 'cx1';
const MAX_TOKEN_LENGTH = 1_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CustomerAccessClaims {
  readonly tenantId: string;
  readonly accountId: string;
  readonly sessionId: string;
  /** Hết hạn (epoch ms). */
  readonly expiresAt: number;
}

export function customerSessionSecret(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const own = env['CONNECT_SESSION_SECRET']?.trim();
  if (own && own.length >= 32) return own;
  const service = env['INTERNAL_SERVICE_TOKEN']?.trim();
  if (!service) return undefined;
  return Buffer.from(hkdfSync('sha256', Buffer.from(service, 'utf8'), Buffer.alloc(0), 'ep-connect-customer-session-v1', 32)).toString('base64url');
}

const b64 = (value: string) => Buffer.from(value, 'utf8').toString('base64url');
const unb64 = (value: string) => Buffer.from(value, 'base64url').toString('utf8');

export class CustomerTokens {
  constructor(
    private readonly secret: string,
    private readonly now: () => number = Date.now,
  ) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env): CustomerTokens | undefined {
    const secret = customerSessionSecret(env);
    return secret ? new CustomerTokens(secret) : undefined;
  }

  issue(input: Omit<CustomerAccessClaims, 'expiresAt'>): { readonly token: string; readonly claims: CustomerAccessClaims } {
    const claims: CustomerAccessClaims = {
      tenantId: input.tenantId.toLowerCase(),
      accountId: input.accountId.toLowerCase(),
      sessionId: input.sessionId.toLowerCase(),
      expiresAt: this.now() + CUSTOMER_ACCESS_TTL_MS,
    };
    const body = b64(JSON.stringify({ v: 1, t: claims.tenantId, a: claims.accountId, s: claims.sessionId, e: claims.expiresAt, n: randomBytes(6).toString('base64url') }));
    return { token: `${PREFIX}.${body}.${this.sign(body)}`, claims };
  }

  verify(token: string | undefined): CustomerAccessClaims | undefined {
    if (!token || token.length > MAX_TOKEN_LENGTH) return undefined;
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== PREFIX) return undefined;
    const [, body, signature] = parts;
    const given = Buffer.from(signature, 'utf8');
    const expected = Buffer.from(this.sign(body), 'utf8');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(unb64(body)) as Record<string, unknown>;
    } catch {
      return undefined;
    }
    const { v, t, a, s, e } = raw;
    if (v !== 1 || typeof e !== 'number' || e <= this.now()) return undefined;
    if (![t, a, s].every((value) => typeof value === 'string' && UUID.test(value))) return undefined;
    return { tenantId: t as string, accountId: a as string, sessionId: s as string, expiresAt: e };
  }

  private sign(body: string): string {
    return createHmac('sha256', this.secret).update(`${PREFIX}.${body}`).digest('base64url');
  }
}

/** Lấy thẻ khách từ header `Authorization: Bearer cx1...` hoặc cookie. Thẻ không đúng dạng khách (vd. JWT nhân viên) bị bỏ qua. */
export function customerTokenFrom(authorization: string | undefined, cookie: string | undefined): string | undefined {
  if (authorization?.startsWith('Bearer ')) {
    const bearer = authorization.slice(7).trim();
    return bearer.startsWith(`${PREFIX}.`) ? bearer : undefined;
  }
  return cookie?.startsWith(`${PREFIX}.`) ? cookie : undefined;
}

/* ------------------------------ Thẻ DANH TÍNH (xuyên tenant) ------------------------------ */

const IDENTITY_PREFIX = 'cid1';

export interface IdentityAccessClaims {
  readonly identityId: string;
  readonly sessionId: string;
  readonly expiresAt: number;
}

/**
 * Thẻ danh tính của khách: chỉ dùng để liệt kê doanh nghiệp của mình và ĐỔI LẤY thẻ theo tenant (`CustomerTokens`). Dạng `cid1.<payload>.<chữ ký>` với nhãn ký
 * riêng, nên API dữ liệu chat (chỉ nhận `cx1.`) không bao giờ chấp nhận nó và ngược lại.
 */
export class IdentityTokens {
  constructor(
    private readonly secret: string,
    private readonly now: () => number = Date.now,
  ) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env): IdentityTokens | undefined {
    const secret = customerSessionSecret(env);
    return secret ? new IdentityTokens(secret) : undefined;
  }

  issue(input: Omit<IdentityAccessClaims, 'expiresAt'>): { readonly token: string; readonly claims: IdentityAccessClaims } {
    const claims: IdentityAccessClaims = { identityId: input.identityId.toLowerCase(), sessionId: input.sessionId.toLowerCase(), expiresAt: this.now() + CUSTOMER_ACCESS_TTL_MS };
    const body = b64(JSON.stringify({ v: 1, i: claims.identityId, s: claims.sessionId, e: claims.expiresAt, n: randomBytes(6).toString('base64url') }));
    return { token: `${IDENTITY_PREFIX}.${body}.${this.sign(body)}`, claims };
  }

  verify(token: string | undefined): IdentityAccessClaims | undefined {
    if (!token || token.length > MAX_TOKEN_LENGTH) return undefined;
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== IDENTITY_PREFIX) return undefined;
    const given = Buffer.from(parts[2], 'utf8');
    const expected = Buffer.from(this.sign(parts[1]), 'utf8');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(unb64(parts[1])) as Record<string, unknown>;
    } catch {
      return undefined;
    }
    const { v, i, s, e } = raw;
    if (v !== 1 || typeof e !== 'number' || e <= this.now()) return undefined;
    if (![i, s].every((value) => typeof value === 'string' && UUID.test(value))) return undefined;
    return { identityId: i as string, sessionId: s as string, expiresAt: e };
  }

  private sign(body: string): string {
    return createHmac('sha256', this.secret).update(`${IDENTITY_PREFIX}.${body}`).digest('base64url');
  }
}

export function identityTokenFrom(authorization: string | undefined, cookie: string | undefined): string | undefined {
  if (authorization?.startsWith('Bearer ')) {
    const bearer = authorization.slice(7).trim();
    return bearer.startsWith(`${IDENTITY_PREFIX}.`) ? bearer : undefined;
  }
  return cookie?.startsWith(`${IDENTITY_PREFIX}.`) ? cookie : undefined;
}
