import type { PartnerMergeBody } from '@enterprise-platform/contracts-connect';
import { Body, Controller, Header, HttpCode, Inject, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { requestContext } from './connect-cookies.js';
import { ConnectIdentityMerge } from './connect-identity-merge.js';
import { ConnectPartnerBridge } from './connect-partner.service.js';

/**
 * Gộp tài khoản khách bằng SĐT vào tài khoản ERP (docs/connect-tai-khoan-erp.md mục 3.6). Thẻ NHÂN VIÊN (JWT; cookie thì phải có `x-csrf-token`, Bearer miễn), công ty
 * bật Khách hàng, DB nền tảng đã chạy 0043 (như mọi route `partner/*`). Hai route đều nhận số + mật khẩu nên đều là POST và không lưu đệm.
 * Đường một đoạn (`partner/merge`, `partner/merge-preview`) nên không đi qua bộ định tuyến cầu nối `partner/<mã-dn>/<đường>`.
 */
@Controller('platform/v1/connect/partner')
export class ConnectIdentityMergeController {
  constructor(
    @Inject(ConnectPartnerBridge) private readonly bridge: ConnectPartnerBridge,
    @Inject(ConnectIdentityMerge) private readonly merges: ConnectIdentityMerge,
  ) {}

  @Post('merge-preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async preview(@Req() request: Request, @Body() body: PartnerMergeBody) {
    const staff = await this.bridge.staff(request);
    this.bridge.requireCsrf(request);
    return this.merges.preview(staff, body, requestContext(request));
  }

  @Post('merge')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async merge(@Req() request: Request, @Body() body: PartnerMergeBody) {
    const staff = await this.bridge.staff(request);
    this.bridge.requireCsrf(request);
    return this.merges.merge(staff, body, requestContext(request));
  }
}
