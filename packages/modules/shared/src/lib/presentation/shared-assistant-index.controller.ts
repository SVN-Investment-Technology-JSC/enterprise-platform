import { Body, Controller, Get, HttpException, Param, Put, Query, Req } from '@nestjs/common';
import {
  SHARED_ASSISTANT_INDEX_PATH,
  SHARED_FOLDER_ASSISTANT_SEGMENT,
  type SharedFolderAssistantRequest,
} from '@enterprise-platform/contracts-shared';
import { AssistantIndexService } from '../application/assistant-index.service.js';
import type { SharedActor } from '../application/shared-actor.js';
import { SharedError } from '../domain/shared.error.js';

/** Guard gắn danh tính đã xác minh vào request dưới tên `sharedActor`. */
interface SharedRequest {
  sharedActor?: SharedActor;
}

/** Đường dẫn sau `v1/`: `internal/assistant-index`. */
const INDEX = SHARED_ASSISTANT_INDEX_PATH.replace(/^v1\//, '');

/**
 * Trợ lý đọc sẵn tài liệu công ty.
 *
 * - `PUT /v1/folders/:id/assistant-readable`: quản trị kho bật tắt cờ trên thư mục
 *   (phiên người dùng, CSRF như mọi lời gọi ghi).
 * - `/v1/internal/assistant-index/*`: Trợ lý đọc bằng token riêng `ASSISTANT_INDEX_TOKEN`.
 *   Guard của app đã kiểm token; ở đây kiểm lại cờ `assistantIndex` của actor để route
 *   không mở cho actor nào khác dù cấu hình guard sai.
 */
@Controller('v1')
export class SharedAssistantIndexController {
  constructor(private readonly index: AssistantIndexService) {}

  @Put(`folders/:id/${SHARED_FOLDER_ASSISTANT_SEGMENT}`)
  setReadable(@Req() request: SharedRequest, @Param('id') id: string, @Body() body: SharedFolderAssistantRequest) {
    return execute(() => this.index.setReadable(userActor(request), id, body ?? undefined));
  }

  @Get(`${INDEX}/folders`)
  folders(@Req() request: SharedRequest) {
    return execute(async () => ({ items: await this.index.folders(indexTenant(request)) }));
  }

  @Get(`${INDEX}/documents`)
  documents(@Req() request: SharedRequest, @Query('cursor') cursor?: string, @Query('limit') limit?: string) {
    return execute(() => this.index.documents(indexTenant(request), { cursor, limit }));
  }

  @Get(`${INDEX}/documents/:id/download`)
  download(@Req() request: SharedRequest, @Param('id') id: string, @Query('mode') mode?: string) {
    return execute(() => this.index.download(indexTenant(request), id, mode === 'preview' ? 'preview' : 'download'));
  }
}

function unauthenticated(message: string): HttpException {
  return new HttpException({ statusCode: 401, code: 'UNAUTHENTICATED', message }, 401);
}

function userActor(request: SharedRequest): SharedActor {
  const actor = request.sharedActor;
  // Guard luôn gắn actor trước khi tới đây; thiếu là cấu hình sai.
  if (!actor || actor.assistantIndex) throw unauthenticated('Chưa đăng nhập.');
  return actor;
}

function indexTenant(request: SharedRequest): string {
  const actor = request.sharedActor;
  if (!actor?.assistantIndex) {
    throw new HttpException(
      { statusCode: 401, code: 'SERVICE_IDENTITY_INVALID', message: 'Service identity không hợp lệ.' },
      401,
    );
  }
  return actor.tenantId;
}

/** Lỗi nghiệp vụ thành `{ statusCode, code, message }` như `SharedController`. */
async function execute<TValue>(operation: () => Promise<TValue>): Promise<TValue> {
  try {
    return await operation();
  } catch (error) {
    // Id trên URL không phải UUID: với người gọi, đó là "không tìm thấy".
    if ((error as { code?: string } | null)?.code === '22P02') {
      throw new HttpException({ statusCode: 404, code: 'NOT_FOUND', message: 'Không tìm thấy mục được yêu cầu.' }, 404);
    }
    if (!(error instanceof SharedError)) throw error;
    throw new HttpException({ statusCode: error.statusCode, code: error.code, message: error.message }, error.statusCode);
  }
}
