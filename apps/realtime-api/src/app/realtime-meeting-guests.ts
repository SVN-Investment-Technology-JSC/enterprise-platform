import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { cleanMeetingGuestName, normalizeMeetingCode } from '@enterprise-platform/contracts-chat';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { MeetingInfo } from './realtime-call-ports';
import { readCookie } from './realtime-runtime';

/**
 * KHÁCH vào họp bằng link (người ngoài, không có tài khoản, docs/meeting-link-api.md mục "Khách").
 *
 * Khách nhập tên ở trang `/meet/<mã>?org=<id công ty>`; realtime-api hỏi core (đường nội bộ) xem cuộc họp còn hạn VÀ đang cho khách không, rồi cấp
 * một "phiên khách": cookie HttpOnly `ep_meet_guest` chứa thẻ ký HMAC (không lưu máy chủ) gắn CHẶT với một công ty + một cuộc họp + một mã khách
 * ngẫu nhiên + tên, hết hạn sau {@link MEETING_GUEST_TTL_MS}. Thẻ này KHÔNG phải phiên đăng nhập: chỉ mở được socket để vào đúng cuộc họp đó, nhịp
 * tim, rời họp và xin thẻ LiveKit của phòng đó. Không đọc chat, thông báo, danh bạ hay bất kỳ dữ liệu công ty nào.
 */

export const MEETING_GUEST_COOKIE = 'ep_meet_guest';
/** Phiên khách sống 12 giờ (một buổi họp dài); hết thì khách nhập tên lại. */
export const MEETING_GUEST_TTL_MS = 12 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TOKEN_LENGTH = 1_000;

export interface MeetingGuest {
  readonly tenantId: string;
  readonly meetingId: string;
  readonly code: string;
  /** Mã khách ngẫu nhiên (UUID): là "userId" của khách trong phòng và danh tính LiveKit. */
  readonly guestId: string;
  readonly name: string;
  /** Hết hạn (epoch ms). */
  readonly expiresAt: number;
}

/**
 * Khoá ký thẻ khách: `MEETING_GUEST_SECRET` nếu đặt riêng, không thì dẫn xuất từ `INTERNAL_SERVICE_TOKEN` (HMAC với nhãn riêng nên thẻ khách không
 * bao giờ dùng được như mã dịch vụ). Không có cả hai thì tính năng khách tắt.
 */
export function meetingGuestSecret(env: NodeJS.ProcessEnv): string | undefined {
  const own = env['MEETING_GUEST_SECRET']?.trim();
  if (own && own.length >= 32) return own;
  const service = env['INTERNAL_SERVICE_TOKEN']?.trim();
  if (!service) return undefined;
  return createHmac('sha256', service).update('ep-meeting-guest-v1').digest('base64url');
}

const b64 = (value: string) => Buffer.from(value, 'utf8').toString('base64url');
const unb64 = (value: string) => Buffer.from(value, 'base64url').toString('utf8');

/** Ký / kiểm thẻ khách (không trạng thái). */
export class MeetingGuestTokens {
  constructor(
    private readonly secret: string,
    private readonly now: () => number = Date.now,
  ) {}

  issue(input: Omit<MeetingGuest, 'guestId' | 'expiresAt'> & { readonly guestId?: string }): { readonly token: string; readonly guest: MeetingGuest } {
    const guest: MeetingGuest = {
      tenantId: input.tenantId.toLowerCase(),
      meetingId: input.meetingId.toLowerCase(),
      code: input.code,
      guestId: (input.guestId ?? randomUUID()).toLowerCase(),
      name: input.name,
      expiresAt: this.now() + MEETING_GUEST_TTL_MS,
    };
    const body = b64(JSON.stringify({ v: 1, t: guest.tenantId, m: guest.meetingId, c: guest.code, g: guest.guestId, n: guest.name, e: guest.expiresAt }));
    return { token: `${body}.${this.sign(body)}`, guest };
  }

  verify(token: string | undefined): MeetingGuest | undefined {
    if (!token || token.length > MAX_TOKEN_LENGTH) return undefined;
    const dot = token.indexOf('.');
    if (dot <= 0) return undefined;
    const body = token.slice(0, dot);
    const given = Buffer.from(token.slice(dot + 1), 'utf8');
    const expected = Buffer.from(this.sign(body), 'utf8');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(unb64(body)) as Record<string, unknown>;
    } catch {
      return undefined;
    }
    const { v, t, m, c, g, n, e } = raw;
    if (v !== 1 || typeof e !== 'number' || e <= this.now()) return undefined;
    if (typeof t !== 'string' || !UUID.test(t) || typeof m !== 'string' || !UUID.test(m) || typeof g !== 'string' || !UUID.test(g)) return undefined;
    const code = normalizeMeetingCode(c);
    const name = cleanMeetingGuestName(n);
    if (!code || !name) return undefined;
    return { tenantId: t, meetingId: m, code, guestId: g, name, expiresAt: e };
  }

  fromCookie(cookieHeader: string | undefined): MeetingGuest | undefined {
    return this.verify(readCookie(cookieHeader, MEETING_GUEST_COOKIE));
  }

  private sign(body: string): string {
    return createHmac('sha256', this.secret).update(body).digest('base64url');
  }
}

/**
 * Khách dưới dạng người dùng của công ty, CHỈ để đưa vào các hàm của cuộc gọi vốn chỉ đọc `tenantId`/`userId` (rời họp, nhịp tim, xin thẻ). Không có
 * vai trò, không có quyền, phiên riêng `guest:<mã khách>`. Cổng socket không bao giờ đưa khách vào các đường của người dùng thật.
 */
export function guestAsPrincipal(guest: MeetingGuest): TenantUserPrincipal {
  return {
    kind: 'tenant-user',
    tenantId: guest.tenantId,
    tenantSlug: '',
    membershipId: '',
    userId: guest.guestId,
    sessionId: `guest:${guest.guestId}`,
    email: '',
    displayName: guest.name,
    roles: [],
    permissions: [],
  };
}

/** Cuộc họp khách được vào (core trả), kèm công ty. */
export type MeetingGuestLookup =
  | { readonly ok: true; readonly meeting: MeetingInfo & { readonly tenantId: string } }
  | { readonly ok: false; readonly reason: 'not_found' | 'rate_limited' | 'unavailable' };

export interface MeetingGuestDirectory {
  lookup(tenantId: string, code: string): Promise<MeetingGuestLookup>;
}

type FetchLike = (
  input: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/**
 * Hỏi core (`GET /api/platform/internal/v1/meetings/guest/:tenantId/:code`, `x-service-token`): cuộc họp còn hạn VÀ đang cho khách. Mỗi lần khách
 * xin phiên / vào phòng đều hỏi lại nên người tạo tắt "cho khách" hay thu hồi link là có hiệu lực ngay với lượt vào mới.
 */
export class HttpMeetingGuestDirectory implements MeetingGuestDirectory {
  private readonly baseUrl: string;

  constructor(
    baseUrl: string,
    private readonly serviceToken: string,
    private readonly fetcher: FetchLike = globalThis.fetch as unknown as FetchLike,
    private readonly timeoutMs = 3_000,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async lookup(tenantId: string, code: string): Promise<MeetingGuestLookup> {
    if (!UUID.test(tenantId)) return { ok: false, reason: 'not_found' };
    const response = await this.fetcher(
      `${this.baseUrl}/api/platform/internal/v1/meetings/guest/${encodeURIComponent(tenantId)}/${encodeURIComponent(code)}`,
      { headers: { 'x-service-token': this.serviceToken }, signal: AbortSignal.timeout(this.timeoutMs) },
    );
    if (response.status === 429) return { ok: false, reason: 'rate_limited' };
    if (response.status === 404) return { ok: false, reason: 'not_found' };
    if (!response.ok) return { ok: false, reason: 'unavailable' };
    const body = (await response.json()) as Record<string, unknown>;
    const { id, title, createdBy } = body;
    if (typeof id !== 'string' || !UUID.test(id) || typeof title !== 'string' || typeof createdBy !== 'string' || !UUID.test(createdBy)) {
      return { ok: false, reason: 'unavailable' };
    }
    return { ok: true, meeting: { id: id.toLowerCase(), code, title, createdBy: createdBy.toLowerCase(), tenantId: tenantId.toLowerCase() } };
  }
}
