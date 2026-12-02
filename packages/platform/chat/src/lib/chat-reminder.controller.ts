import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ChatReminderService } from './chat-reminder.service.js';

/**
 * Nhắc hẹn của chat nội bộ: mọi người dùng doanh nghiệp đều dùng được, quyền vào từng hội thoại do
 * `ChatReminderService` kiểm. Request ghi phải có mã CSRF.
 */
@Controller('platform/v1/chat/reminders')
export class ChatReminderController {
  constructor(
    private readonly access: TenantCoreAccess,
    @Inject(ChatReminderService) private readonly reminders: ChatReminderService,
  ) {}

  @Get('conversations/:conversationId')
  async list(@Req() request: Request, @Param('conversationId') conversationId: string) {
    return this.reminders.list(await this.access.principal(request), conversationId);
  }

  @Post('conversations/:conversationId')
  async create(@Req() request: Request, @Param('conversationId') conversationId: string, @Body() body: unknown) {
    return this.reminders.create(await this.writer(request), conversationId, body);
  }

  @Patch(':reminderId')
  async update(@Req() request: Request, @Param('reminderId') reminderId: string, @Body() body: unknown) {
    return this.reminders.update(await this.writer(request), reminderId, body);
  }

  @Delete(':reminderId')
  @HttpCode(204)
  async remove(@Req() request: Request, @Param('reminderId') reminderId: string): Promise<void> {
    await this.reminders.remove(await this.writer(request), reminderId);
  }

  private async writer(request: Request) {
    const principal = await this.access.principal(request);
    this.access.requireCsrf(request);
    return principal;
  }
}
