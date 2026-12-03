import { BadRequestException, Controller, Get, Headers, Inject, Query, UnauthorizedException } from '@nestjs/common';
import { PostgresAssistantInbox, type AssistantCategory } from './realtime-assistant';

const CATEGORIES: readonly AssistantCategory[] = ['notification', 'chat', 'work_chat'];
import { REALTIME_AUTH_CLIENT } from './realtime-tokens';
import type { RealtimeAuthClient } from './realtime-runtime';

/**
 * Bù thông báo bỏ lỡ cho trợ lý máy tính (máy tắt hoặc mất mạng): xác thực bằng khoá thiết bị (`Authorization: Bearer`),
 * chỉ trả thông báo của chính người dùng đã liên kết máy đó. Cũ → mới; `after` là mã mục mới nhất app đang có.
 */
@Controller('realtime/v1/desktop')
export class RealtimeAssistantController {
  constructor(
    @Inject(REALTIME_AUTH_CLIENT) private readonly auth: RealtimeAuthClient,
    private readonly inbox: PostgresAssistantInbox,
  ) {}

  @Get('notices')
  async notices(
    @Headers('authorization') authorization: string | undefined,
    @Query('after') after?: string,
    @Query('limit') limit?: string,
    @Query('before') before?: string,
    @Query('category') category?: string,
  ) {
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    if (!token || !this.auth.authenticateDevice) throw new UnauthorizedException();
    const identity = await this.auth.authenticateDevice(token);
    // `before`/`category`: cuộn xuống tải thêm mục CŨ hơn (cũ → mới, `hasMore` = còn cũ hơn nữa). Không có thì bù phần MỚI sau `after`.
    if (before !== undefined || category !== undefined) {
      if (category !== undefined && !CATEGORIES.includes(category as AssistantCategory)) throw new BadRequestException('category không hợp lệ.');
      return this.inbox.listOlder(identity.tenantId, identity.userId, before || undefined, category as AssistantCategory | undefined, Number(limit) || 30);
    }
    return this.inbox.list(identity.tenantId, identity.userId, after, Number(limit) || 100);
  }
}
