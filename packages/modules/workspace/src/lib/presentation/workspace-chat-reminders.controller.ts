import { Body, Controller, Delete, Get, HttpCode, HttpException, Param, Patch, Post, Req } from '@nestjs/common';
import { WorkspaceChatReminderService } from '../application/workspace-chat-reminder.service.js';
import type { WorkspaceActor } from '../application/workspace.application.js';
import { WorkspaceError } from '../domain/workspace.error.js';

interface WorkspaceRequest {
  workspaceActor?: WorkspaceActor;
}

/**
 * Nhắc hẹn trong trao đổi của công việc (`work_item`) và trao đổi chung của dự án (`project`).
 *
 * Controller riêng, không thêm vào `WorkspaceController`, để tính năng mới không đụng file cũ. Đi qua cùng guard toàn cục của
 * workspace-api nên `workspaceActor` đã được xác minh.
 */
@Controller('v1')
export class WorkspaceChatRemindersController {
  constructor(private readonly reminders: WorkspaceChatReminderService) {}

  @Get('chat-reminders/:entityType/:entityId')
  list(@Req() request: WorkspaceRequest, @Param('entityType') entityType: string, @Param('entityId') entityId: string) {
    return this.execute(() => this.reminders.list(this.actor(request), entityType, entityId));
  }

  @Post('chat-reminders/:entityType/:entityId')
  @HttpCode(201)
  create(
    @Req() request: WorkspaceRequest,
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
    @Body() body: unknown,
  ) {
    return this.execute(() => this.reminders.create(this.actor(request), entityType, entityId, body));
  }

  @Patch('chat-reminders/:id')
  update(@Req() request: WorkspaceRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.execute(() => this.reminders.update(this.actor(request), id, body));
  }

  @Delete('chat-reminders/:id')
  @HttpCode(204)
  remove(@Req() request: WorkspaceRequest, @Param('id') id: string) {
    return this.execute(() => this.reminders.remove(this.actor(request), id));
  }

  private actor(request: WorkspaceRequest): WorkspaceActor {
    if (!request.workspaceActor) {
      throw new HttpException({ statusCode: 401, code: 'UNAUTHENTICATED', message: 'Thiếu trusted workspace context.' }, 401);
    }
    return request.workspaceActor;
  }

  /** Đổi lỗi nghiệp vụ thành phản hồi HTTP có mã máy đọc được; id sai định dạng UUID coi là không tìm thấy. */
  private async execute<TValue>(operation: () => Promise<TValue>): Promise<TValue> {
    try {
      return await operation();
    } catch (error) {
      if ((error as { code?: string } | null)?.code === '22P02') {
        throw new HttpException({ statusCode: 404, code: 'NOT_FOUND', message: 'Không tìm thấy mục được yêu cầu.' }, 404);
      }
      if (!(error instanceof WorkspaceError)) throw error;
      throw new HttpException({ statusCode: error.statusCode, code: error.code, message: error.message }, error.statusCode);
    }
  }
}
