import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Body, Controller, Get, Inject, Param, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ChatAliasService } from './chat-alias.service.js';

/** Tên gợi nhớ của chat nội bộ: mọi người dùng doanh nghiệp đều dùng được; mỗi người chỉ đọc/sửa tên của chính mình. */
@Controller('platform/v1/chat/aliases')
export class ChatAliasController {
  constructor(
    private readonly access: TenantCoreAccess,
    @Inject(ChatAliasService) private readonly aliases: ChatAliasService,
  ) {}

  @Get()
  async list(@Req() request: Request) {
    return this.aliases.list(await this.access.principal(request));
  }

  @Put(':userId')
  async set(@Req() request: Request, @Param('userId') userId: string, @Body() body: unknown) {
    const principal = await this.access.principal(request);
    // Request ghi từ trình duyệt phải có mã CSRF (app di động dùng Bearer nên được miễn), như các controller chat khác.
    this.access.requireCsrf(request);
    return this.aliases.set(principal, userId, body);
  }
}
