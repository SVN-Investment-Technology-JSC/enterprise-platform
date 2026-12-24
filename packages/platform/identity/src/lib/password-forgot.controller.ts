import type { PasswordForgotResponse, PasswordForgotVerifyResponse } from '@enterprise-platform/contracts-identity';
import { Body, Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { PasswordForgotService } from './password-forgot.service.js';

const clientIp = (request: Request) => request.ip ?? request.socket?.remoteAddress ?? 'unknown';

/**
 * Quên mật khẩu của nhân viên doanh nghiệp (CÔNG KHAI, trang đăng nhập web và mobile): mã gửi tới email cá nhân đã xác nhận, nhập đúng thì
 * mật khẩu mới tự sinh được gửi tới email đó. Không cần CSRF vì không dùng cookie phiên; chống dò tài khoản và giới hạn ở `PasswordForgotService`.
 */
@Controller('auth/v1/password/forgot')
export class PasswordForgotController {
  constructor(@Inject(PasswordForgotService) private readonly forgot: PasswordForgotService) {}

  @Post()
  @HttpCode(200)
  start(@Req() request: Request, @Body() body: unknown): Promise<PasswordForgotResponse> {
    return this.forgot.forgot(body, clientIp(request));
  }

  @Post('verify')
  @HttpCode(200)
  verify(@Req() request: Request, @Body() body: unknown): Promise<PasswordForgotVerifyResponse> {
    return this.forgot.verify(body, clientIp(request));
  }

  @Post('resend')
  @HttpCode(200)
  resend(@Req() request: Request, @Body() body: unknown): Promise<PasswordForgotResponse> {
    return this.forgot.resend(body, clientIp(request));
  }
}
