import { cleanMeetingGuestName, normalizeMeetingCode } from '@enterprise-platform/contracts-chat';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Optional,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { RealtimeCalls } from './realtime-calls';
import { MEETING_GUEST_COOKIE, MEETING_GUEST_TTL_MS, MeetingGuestTokens, type MeetingGuest } from './realtime-meeting-guests';
import { RealtimeOriginPolicy } from './realtime.gateway';

/** Câu chung cho mọi lý do khách không vào được (không có / hết hạn / thu hồi / không cho khách / công ty sai): không lộ gì thêm. */
export const GUEST_NOT_FOUND_MESSAGE = 'Cuộc họp không tồn tại, đã đóng hoặc không cho khách tham gia.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MeetingGuestSessionView {
  readonly guestId: string;
  readonly name: string;
  readonly code: string;
  readonly org: string;
  readonly expiresAt: string;
}

/** Giới hạn tần suất theo IP (trong một replica): `limit` lần mỗi phút. */
class IpLimiter {
  private readonly log = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly now: () => number = Date.now,
  ) {}

  allow(key: string): boolean {
    const at = this.now();
    const recent = (this.log.get(key) ?? []).filter((time) => at - time < 60_000);
    if (recent.length >= this.limit) {
      this.log.set(key, recent);
      return false;
    }
    recent.push(at);
    if (this.log.size > 10_000) this.log.clear();
    this.log.set(key, recent);
    return true;
  }
}

function clientIp(request: Request): string {
  const real = request.headers['x-real-ip'];
  const value = Array.isArray(real) ? real[0] : real;
  return (value?.trim() || request.socket?.remoteAddress || 'unknown').slice(0, 64);
}

function secureCookies(): boolean {
  const configured = process.env['AUTH_COOKIE_SECURE']?.trim().toLowerCase();
  if (configured === 'true') return true;
  if (configured === 'false') return false;
  return process.env['NODE_ENV'] === 'production';
}

const view = (guest: MeetingGuest): MeetingGuestSessionView => ({
  guestId: guest.guestId,
  name: guest.name,
  code: guest.code,
  org: guest.tenantId,
  expiresAt: new Date(guest.expiresAt).toISOString(),
});

/**
 * KHÁCH vào họp bằng link (docs/meeting-link-api.md mục "Khách"): người ngoài, không có tài khoản, vào qua trình duyệt (máy tính hay điện thoại).
 * Mọi đường ở đây đều KHÔNG cần đăng nhập nên: kiểm Origin (chỉ trang ERP gọi được), giới hạn tần suất theo IP, câu lỗi chung, và chỉ hoạt động
 * khi cuộc họp còn hạn VÀ người tạo đang bật "cho khách" (hỏi core mỗi lần).
 */
@Controller('realtime/v1/meetings/guest')
export class RealtimeMeetingGuestController {
  private readonly previewLimit = new IpLimiter(30);
  private readonly joinLimit = new IpLimiter(10);

  constructor(
    private readonly calls: RealtimeCalls,
    private readonly origins: RealtimeOriginPolicy,
    @Optional() @Inject(MeetingGuestTokens) private readonly tokens?: MeetingGuestTokens | null,
  ) {}

  /** Tên cuộc họp để trang khách hiện trước khi nhập tên. */
  @Get('preview')
  @Header('Cache-Control', 'no-store')
  async preview(@Req() request: Request, @Query('org') org?: string, @Query('code') code?: string): Promise<{ readonly title: string; readonly code: string }> {
    this.requireEnabled();
    if (!this.previewLimit.allow(clientIp(request))) throw new HttpException('Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.', HttpStatus.TOO_MANY_REQUESTS);
    const meeting = await this.lookup(org, code);
    return { title: meeting.title, code: meeting.code };
  }

  /** Phiên khách hiện tại (tải lại trang vẫn giữ tên đã nhập). Không có thì `session: null`. */
  @Get('session')
  @Header('Cache-Control', 'no-store')
  session(@Req() request: Request): { readonly session: MeetingGuestSessionView | null } {
    const guest = this.tokens?.fromCookie(request.headers.cookie);
    return { session: guest ? view(guest) : null };
  }

  /**
   * Xin phiên khách: `{ org, code, name }`. Đổi tên = gọi lại với tên mới (giữ mã khách cũ nếu vẫn là cuộc họp đó). Đặt cookie HttpOnly
   * `ep_meet_guest` (SameSite=Lax) rồi trả phiên; trang dùng cookie đó để mở socket và xin thẻ LiveKit.
   */
  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async join(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Body() body: { org?: unknown; code?: unknown; name?: unknown } | undefined,
  ): Promise<{ readonly session: MeetingGuestSessionView; readonly meeting: { readonly title: string; readonly code: string } }> {
    const tokens = this.requireEnabled();
    this.requireOrigin(request);
    if (!this.joinLimit.allow(clientIp(request))) throw new HttpException('Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.', HttpStatus.TOO_MANY_REQUESTS);
    const name = cleanMeetingGuestName(body?.name);
    if (!name) throw new BadRequestException('Vui lòng nhập tên hiển thị (tối đa 60 ký tự).');
    const meeting = await this.lookup(body?.org, body?.code);
    const previous = tokens.fromCookie(request.headers.cookie);
    const sameMeeting = previous && previous.tenantId === meeting.tenantId && previous.meetingId === meeting.id;
    const { token, guest } = tokens.issue({
      tenantId: meeting.tenantId,
      meetingId: meeting.id,
      code: meeting.code,
      name,
      ...(sameMeeting ? { guestId: previous.guestId } : {}),
    });
    response.cookie(MEETING_GUEST_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: secureCookies(), path: '/', maxAge: MEETING_GUEST_TTL_MS });
    return { session: view(guest), meeting: { title: meeting.title, code: meeting.code } };
  }

  /** Rời phiên khách (xoá cookie). */
  @Delete()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  leave(@Req() request: Request, @Res({ passthrough: true }) response: Response): { readonly ok: true } {
    this.requireOrigin(request);
    response.clearCookie(MEETING_GUEST_COOKIE, { httpOnly: true, sameSite: 'lax', secure: secureCookies(), path: '/' });
    return { ok: true };
  }

  private requireEnabled(): MeetingGuestTokens {
    if (!this.tokens || !this.calls.guestsEnabled) throw new ServiceUnavailableException('Khách chưa vào họp được trên hệ thống này.');
    return this.tokens;
  }

  private requireOrigin(request: Request): void {
    const origin = request.headers.origin;
    if (!this.origins.allows(Array.isArray(origin) ? origin[0] : origin)) throw new ForbiddenException('Yêu cầu không hợp lệ.');
  }

  private async lookup(rawOrg: unknown, rawCode: unknown) {
    const code = normalizeMeetingCode(rawCode);
    if (typeof rawOrg !== 'string' || !UUID.test(rawOrg) || !code) throw new NotFoundException(GUEST_NOT_FOUND_MESSAGE);
    const result = await this.calls.guestMeeting(rawOrg.toLowerCase(), code);
    if (result.ok) return result.meeting;
    if ('error' in result) throw new ServiceUnavailableException(result.message);
    if (result.reason === 'rate_limited') throw new HttpException('Có quá nhiều lượt vào họp, vui lòng thử lại sau ít phút.', HttpStatus.TOO_MANY_REQUESTS);
    if (result.reason === 'unavailable') throw new ServiceUnavailableException('Chưa kiểm tra được cuộc họp, vui lòng thử lại.');
    throw new NotFoundException(GUEST_NOT_FOUND_MESSAGE);
  }
}
