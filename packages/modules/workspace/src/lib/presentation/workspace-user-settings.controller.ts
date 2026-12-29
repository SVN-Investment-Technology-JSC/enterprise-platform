import { Body, Controller, Get, HttpException, Param, Put, Req } from '@nestjs/common';
import type { WorkspaceActor } from '../application/workspace.application.js';
import { WorkspaceUserSettingsService } from '../application/workspace-user-settings.service.js';
import { WorkspaceError } from '../domain/workspace.error.js';

interface WorkspaceRequest {
  workspaceActor?: WorkspaceActor;
}

/**
 * Tuỳ chọn riêng của người đang đăng nhập (`/v1/me/settings/:key`), hiện có `project-tabs` (tab Danh sách dự án). Không có
 * tham số người dùng: luôn là người gọi đã được guard toàn cục của workspace-api xác minh. Guard miễn quyền ghi dự án cho
 * `PUT` ở đường này (tuỳ chọn hiển thị của chính người đó), vẫn đòi đăng nhập, CSRF và quyền dùng Workspace.
 */
@Controller('v1')
export class WorkspaceUserSettingsController {
  constructor(private readonly settings: WorkspaceUserSettingsService) {}

  @Get('me/settings/:key')
  get(@Req() request: WorkspaceRequest, @Param('key') key: string) {
    return this.execute(() => this.settings.get(this.actor(request), key));
  }

  @Put('me/settings/:key')
  put(@Req() request: WorkspaceRequest, @Param('key') key: string, @Body() body: unknown) {
    return this.execute(() => this.settings.put(this.actor(request), key, body));
  }

  private actor(request: WorkspaceRequest): WorkspaceActor {
    if (!request.workspaceActor) {
      throw new HttpException({ statusCode: 401, code: 'UNAUTHENTICATED', message: 'Thiếu trusted workspace context.' }, 401);
    }
    return request.workspaceActor;
  }

  /** Đổi lỗi nghiệp vụ thành phản hồi HTTP có mã máy đọc được. */
  private async execute<TValue>(operation: () => Promise<TValue>): Promise<TValue> {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof WorkspaceError)) throw error;
      throw new HttpException({ statusCode: error.statusCode, code: error.code, message: error.message }, error.statusCode);
    }
  }
}
