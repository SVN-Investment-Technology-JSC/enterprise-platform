import type {
  ConnectAccountTermsAdmin,
  ConnectAdminOverview,
  SaveConnectAccountTermsBody,
  OtpSettings,
  SaveZaloOaBody,
  SendTestOtpBody,
  SendTestOtpResponse,
  TenantConnectOverrides,
} from '@enterprise-platform/contracts-connect';
import {
  accessLogRange,
  accessLogRetentionProblem,
  CONNECT_ACCESS_EVENTS,
  CONNECT_ACCESS_LOG_EXPORT_LIMIT,
  CONNECT_ACCESS_LOG_PAGE_LIMIT,
  normalizePhone,
  type ConnectAccessEvent,
  type ConnectAccessLogPage,
  type ConnectAccessLogQuery,
  type ConnectAccessLogRetention,
} from '@enterprise-platform/contracts-connect';
import type { AuthenticatedPrincipal, PlatformAdminPrincipal } from '@enterprise-platform/contracts-identity';
import { PlatformIdentityService } from '@enterprise-platform/platform-identity';
import {
  BadGatewayException,
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { ConnectAccountService } from './connect-account.service.js';
import { ConnectPlatformStore } from './connect-platform-store.js';
import { accessEntryDto } from './connect-moderation.service.js';
import { ZaloOaService } from './zalo-oa.service.js';
import type { OtpChannel } from '@enterprise-platform/contracts-connect';

const TEST_LIMIT = 5;
const TEST_WINDOW_MS = 10 * 60_000;
const INT = (value: unknown, label: string, min: number, max: number): number => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new BadRequestException(`${label} phải là số nguyên từ ${min} đến ${max}.`);
  return n;
};
const NULLABLE_INT = (value: unknown, label: string, min: number, max: number): number | null => (value === null || value === undefined || value === '' ? null : INT(value, label, min, max));

/**
 * Cấu hình ERP Connect ở cổng quản trị nền tảng (CHỈ web): Zalo OA chung, công tắc kênh OTP, thông số OTP, ghi đè theo tenant, thoả thuận ứng dụng của khách.
 * Chỉ super admin; ghi cần CSRF.
 * API KHÔNG BAO GIỜ trả app secret, refresh token hay access token: chỉ trả trạng thái.
 */
@Controller('platform/v1/connect-admin')
export class ConnectAdminController {
  private readonly tests = new Map<string, number[]>();

  constructor(
    @Inject(PlatformIdentityService) private readonly identity: PlatformIdentityService,
    @Inject(ConnectPlatformStore) private readonly platform: ConnectPlatformStore,
    @Inject(ZaloOaService) private readonly zalo: ZaloOaService,
    @Inject(ConnectAccountService) private readonly accounts: ConnectAccountService,
  ) {}

  /** "Thoả thuận ứng dụng" của khách (tài khoản dùng chung): khách đăng ký/nhận tài khoản phải đồng ý đúng phiên bản hiện hành. */
  @Get('terms')
  @Header('Cache-Control', 'no-store')
  async terms(@Req() request: Request): Promise<ConnectAccountTermsAdmin> {
    await this.platformAdmin(request);
    return this.accounts.adminTerms();
  }

  /** Sửa nội dung thì phiên bản tự tăng (theo ngày). */
  @Put('terms')
  async saveTerms(@Req() request: Request, @Body() body: SaveConnectAccountTermsBody): Promise<ConnectAccountTermsAdmin> {
    const admin = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.accounts.saveAdminTerms(body, admin.userId);
  }

  /**
   * Nhật ký truy cập của khách (NĐ 147/2024), mọi doanh nghiệp + phiên tài khoản chung. Lọc theo số điện thoại (đúng số hoặc ≥ 4 số cuối), doanh nghiệp, ngày, sự kiện.
   * `limit` tối đa 20.000 (xuất tệp); mặc định 500 dòng mới nhất.
   */
  @Get('access-log')
  @Header('Cache-Control', 'no-store')
  async accessLog(@Req() request: Request, @Query() query: ConnectAccessLogQuery): Promise<ConnectAccessLogPage> {
    await this.platformAdmin(request);
    const log = this.platform.accessLog;
    const phone = typeof query?.phone === 'string' ? query.phone.trim() : '';
    const identityIds = phone ? await log.identitiesByPhone(phone) : null;
    const months = await log.retentionMonths();
    if (identityIds && identityIds.length === 0) return { entries: [], truncated: false, retentionMonths: months };
    const range = accessLogRange(query?.from, query?.to);
    const tenantId = typeof query?.tenantId === 'string' && /^[0-9a-f-]{36}$/i.test(query.tenantId) ? query.tenantId : null;
    const event = CONNECT_ACCESS_EVENTS.includes(query?.event as ConnectAccessEvent) ? (query?.event as ConnectAccessEvent) : null;
    const requested = Number(query?.limit);
    const limit = Number.isFinite(requested) && requested > 0 ? Math.min(CONNECT_ACCESS_LOG_EXPORT_LIMIT, Math.floor(requested)) : CONNECT_ACCESS_LOG_PAGE_LIMIT;
    const { rows, truncated } = await log.list({ tenantId, identityIds, from: range.from, to: range.to, event, limit });
    return { entries: rows.map((row) => accessEntryDto(row, { fullPhone: true })), truncated, retentionMonths: months };
  }

  @Get('access-log/retention')
  @Header('Cache-Control', 'no-store')
  async accessLogRetention(@Req() request: Request): Promise<ConnectAccessLogRetention> {
    await this.platformAdmin(request);
    return { months: await this.platform.accessLog.retentionMonths() };
  }

  /** Thời hạn giữ nhật ký truy cập (tháng): từ 24 tới 120. Quá hạn thì nhịp dọn định kỳ tự xoá. */
  @Put('access-log/retention')
  async saveAccessLogRetention(@Req() request: Request, @Body() body: ConnectAccessLogRetention): Promise<ConnectAccessLogRetention> {
    const admin = await this.platformAdmin(request);
    this.requireCsrf(request);
    const problem = accessLogRetentionProblem(body?.months);
    if (problem) throw new BadRequestException(problem);
    const months = Number(body.months);
    await this.platform.accessLog.setRetentionMonths(months, admin.userId);
    await this.platform.audit(null, 'admin.access-log-retention', { months, adminId: admin.userId }).catch(() => undefined);
    return { months };
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async overview(@Req() request: Request): Promise<ConnectAdminOverview> {
    await this.platformAdmin(request);
    const [zalo, settings, counts] = await Promise.all([this.zalo.status(), this.platform.settings(), this.platform.otpCounts()]);
    const active: OtpChannel = settings.zaloEnabled && zalo.configured ? 'zalo' : 'none';
    return { zalo, settings, activeChannel: active, otpSentToday: counts.today, otpSentMonth: counts.month };
  }

  @Put('zalo')
  async saveZalo(@Req() request: Request, @Body() body: SaveZaloOaBody) {
    const admin = await this.platformAdmin(request);
    this.requireCsrf(request);
    return this.zalo.save(body ?? {}, admin.userId);
  }

  @Post('zalo/refresh')
  @HttpCode(200)
  async refresh(@Req() request: Request) {
    await this.platformAdmin(request);
    this.requireCsrf(request);
    try {
      await this.zalo.refreshNow(true);
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      throw new BadGatewayException(error instanceof Error ? error.message : 'Không làm mới được token.');
    }
    return this.zalo.status();
  }

  @Post('zalo/test')
  @HttpCode(200)
  async test(@Req() request: Request, @Body() body: SendTestOtpBody): Promise<SendTestOtpResponse> {
    const admin = await this.platformAdmin(request);
    this.requireCsrf(request);
    const phone = normalizePhone(body?.phone);
    if (!phone) throw new BadRequestException('Số điện thoại không hợp lệ.');
    if (!(await this.zalo.configured())) throw new ConflictException('Chưa cấu hình đủ Zalo OA (App ID, OA ID, mẫu OTP, App Secret, refresh token) hoặc chưa đặt CONNECT_SECRET_KEY.');
    this.throttle(admin.userId);
    try {
      await this.zalo.sendTest(phone);
      await this.platform.logOtp({ tenantId: '00000000-0000-0000-0000-000000000000', channel: 'zalo', outcome: 'test', phoneHash: null, phoneTail: phone.slice(-3), ipHash: null, errorCode: null, messageId: null }).catch(() => undefined);
      return { ok: true, message: 'Zalo đã nhận yêu cầu gửi tin thử. Tin có tới số điện thoại hay không còn tuỳ số đó có dùng Zalo.' };
    } catch (error) {
      throw new BadGatewayException(error instanceof Error ? error.message : 'Gửi thử không thành công.');
    }
  }

  @Put('settings')
  async saveSettings(@Req() request: Request, @Body() body: Partial<OtpSettings>): Promise<OtpSettings> {
    const admin = await this.platformAdmin(request);
    this.requireCsrf(request);
    const current = await this.platform.settings();
    const next: OtpSettings = {
      zaloEnabled: body?.zaloEnabled === undefined ? current.zaloEnabled : Boolean(body.zaloEnabled),
      guestSessionDays: body?.guestSessionDays === undefined ? current.guestSessionDays : INT(body.guestSessionDays, 'Số ngày nhớ phiên khách vãng lai', 1, 365),
      guestFileMaxMb: body?.guestFileMaxMb === undefined ? current.guestFileMaxMb : INT(body.guestFileMaxMb, 'Tệp tối đa của khách vãng lai (MB)', 1, 100),
      guestStartPerIpHour: body?.guestStartPerIpHour === undefined ? current.guestStartPerIpHour : INT(body.guestStartPerIpHour, 'Số lần Bắt đầu mỗi IP mỗi giờ', 1, 1000),
      otpTtlSeconds: body?.otpTtlSeconds === undefined ? current.otpTtlSeconds : INT(body.otpTtlSeconds, 'Hạn mã', 60, 1800),
      otpMaxAttempts: body?.otpMaxAttempts === undefined ? current.otpMaxAttempts : INT(body.otpMaxAttempts, 'Số lần thử', 1, 20),
      otpResendSeconds: body?.otpResendSeconds === undefined ? current.otpResendSeconds : INT(body.otpResendSeconds, 'Giãn cách gửi lại', 10, 900),
      lockSeconds: body?.lockSeconds === undefined ? current.lockSeconds : INT(body.lockSeconds, 'Thời gian khoá tạm', 60, 86400),
      perPhoneHour: body?.perPhoneHour === undefined ? current.perPhoneHour : INT(body.perPhoneHour, 'Giới hạn mỗi số điện thoại mỗi giờ', 1, 100),
      perIpHour: body?.perIpHour === undefined ? current.perIpHour : INT(body.perIpHour, 'Giới hạn mỗi IP mỗi giờ', 1, 1000),
    };
    if (next.zaloEnabled && !(await this.zalo.configured())) throw new ConflictException('Chưa cấu hình đủ Zalo OA nên chưa bật được kênh Zalo.');
    await this.platform.saveSettings(next, admin.userId);
    return next;
  }

  @Get('tenants/:tenantId/overrides')
  @Header('Cache-Control', 'no-store')
  async getOverrides(@Req() request: Request, @Param('tenantId') tenantId: string): Promise<TenantConnectOverrides> {
    await this.platformAdmin(request);
    if (!(await this.platform.tenantById(tenantId))) throw new NotFoundException('Không tìm thấy doanh nghiệp.');
    return this.platform.tenantOverrides(tenantId);
  }

  @Put('tenants/:tenantId/overrides')
  async saveOverrides(@Req() request: Request, @Param('tenantId') tenantId: string, @Body() body: Partial<TenantConnectOverrides>): Promise<TenantConnectOverrides> {
    const admin = await this.platformAdmin(request);
    this.requireCsrf(request);
    if (!(await this.platform.tenantById(tenantId))) throw new NotFoundException('Không tìm thấy doanh nghiệp.');
    const value: TenantConnectOverrides = {
      tenantId,
      otpTtlSeconds: NULLABLE_INT(body?.otpTtlSeconds, 'Hạn mã', 60, 1800),
      otpMaxAttempts: NULLABLE_INT(body?.otpMaxAttempts, 'Số lần thử', 1, 20),
      otpResendSeconds: NULLABLE_INT(body?.otpResendSeconds, 'Giãn cách gửi lại', 10, 900),
      guestEnabled: body?.guestEnabled === undefined ? true : Boolean(body.guestEnabled),
      verifiedOnlyFiles: body?.verifiedOnlyFiles === undefined ? false : Boolean(body.verifiedOnlyFiles),
    };
    await this.platform.saveTenantOverrides(value, admin.userId);
    return value;
  }

  private throttle(userId: string): void {
    const now = Date.now();
    const recent = (this.tests.get(userId) ?? []).filter((at) => now - at < TEST_WINDOW_MS);
    if (recent.length >= TEST_LIMIT) throw new HttpException('Đã gửi thử nhiều lần. Vui lòng thử lại sau ít phút.', HttpStatus.TOO_MANY_REQUESTS);
    recent.push(now);
    this.tests.set(userId, recent);
  }

  private async platformAdmin(request: Request): Promise<PlatformAdminPrincipal> {
    const bearer = request.headers.authorization;
    const token = bearer?.startsWith('Bearer ') ? bearer.slice(7) : (request.cookies?.['ep_access'] as string | undefined);
    if (!token) throw new UnauthorizedException();
    let principal: AuthenticatedPrincipal;
    try {
      principal = await this.identity.verifyAccessToken(token);
    } catch {
      throw new UnauthorizedException();
    }
    if (principal.kind !== 'platform-admin') throw new ForbiddenException();
    return principal;
  }

  private requireCsrf(request: Request): void {
    const header = request.headers['x-csrf-token'];
    const value = Array.isArray(header) ? header[0] : header;
    if (!value || value !== request.cookies?.['ep_csrf']) throw new ForbiddenException({ code: 'CSRF_INVALID' });
  }
}
