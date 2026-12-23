import type { ConnectClearAllResponse, ConnectPrivacyState, ConnectStorageSummary, UpdateConnectPrivacyBody } from '@enterprise-platform/contracts-connect';
import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ConnectAuthService } from './connect-auth.service.js';
import { ConnectCustomerSettingsService } from './connect-customer-settings.service.js';

const NO_STORE = 'no-store';

/**
 * Cài đặt của KHÁCH ở phía doanh nghiệp (`/api/connect/v1`, thẻ THEO TENANT `cx1`; phần W1 của đợt "Connect theo mẫu khách hàng").
 * Route ghi bằng cookie phải kèm `x-connect-csrf` như mọi route khách. Cài đặt dùng chung mọi doanh nghiệp của TÀI KHOẢN nằm ở `account/*` (phần W0).
 */
@Controller('connect/v1')
export class ConnectCustomerSettingsController {
  constructor(
    @Inject(ConnectAuthService) private readonly auth: ConnectAuthService,
    @Inject(ConnectCustomerSettingsService) private readonly settings: ConnectCustomerSettingsService,
  ) {}

  /** Quyền riêng tư của khách ở doanh nghiệp này + công ty có cho tự xoá / xuất PDF không. */
  @Get('me/privacy')
  @Header('Cache-Control', NO_STORE)
  async privacy(@Req() request: Request): Promise<ConnectPrivacyState> {
    return this.settings.privacyState(await this.auth.principal(request));
  }

  /** Khách CHƯA có tài khoản đổi quyền riêng tư (có tài khoản thì `account/privacy`, đồng bộ xuống mọi doanh nghiệp). */
  @Put('me/privacy')
  @Header('Cache-Control', NO_STORE)
  async updatePrivacy(@Req() request: Request, @Body() body: UpdateConnectPrivacyBody): Promise<ConnectPrivacyState> {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    return this.settings.updatePrivacy(principal, body);
  }

  /** "Xoá toàn bộ cuộc trò chuyện" (mẫu màn 11): chỉ phía khách; doanh nghiệp vẫn lưu theo chính sách. */
  @Post('chat/conversations/clear-all')
  @HttpCode(200)
  async clearAll(@Req() request: Request): Promise<ConnectClearAllResponse> {
    const principal = await this.auth.principal(request);
    this.auth.requireCsrf(request);
    return this.settings.clearAll(principal);
  }

  /** "Xuất cuộc trò chuyện (PDF)": đúng những gì khách đang thấy trong cuộc này. */
  @Get('chat/conversations/:id/export.pdf')
  @Header('Cache-Control', NO_STORE)
  async exportPdf(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Param('id') id: string): Promise<StreamableFile> {
    const { fileName, pdf } = await this.settings.exportPdf(await this.auth.principal(request), id);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`, length: pdf.length });
  }

  /** "Dung lượng & lưu trữ": ảnh/tệp khách đã gửi và nhận ở doanh nghiệp này. */
  @Get('chat/storage')
  @Header('Cache-Control', NO_STORE)
  async storage(@Req() request: Request, @Query() query: { limit?: string }): Promise<ConnectStorageSummary> {
    return this.settings.storage(await this.auth.principal(request), query);
  }
}
