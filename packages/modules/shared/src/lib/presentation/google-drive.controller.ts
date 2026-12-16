import { contentDispositionHeader } from '@enterprise-platform/adapter-storage';
import {
  GOOGLE_DRIVE_API_PATH,
  SHARED_LAUNCH_URL,
  type AddGoogleDriveShortcutsRequest,
  type ExportToGoogleDriveRequest,
  type GoogleDriveConnectRequest,
  type ImportGoogleDriveRequest,
} from '@enterprise-platform/contracts-shared';
import { Body, Controller, Delete, Get, HttpCode, HttpException, Inject, Logger, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { GoogleDriveService } from '../application/google-drive.service.js';
import { GoogleDriveTransferService } from '../application/google-drive-transfer.service.js';
import type { SharedActor } from '../application/shared-actor.js';
import { SharedError } from '../domain/shared.error.js';

interface SharedRequest extends IncomingMessage {
  sharedActor?: SharedActor;
  /** Guard gắn cho route callback: tenant lấy từ tiền tố của `state` (không có phiên đăng nhập). */
  googleCallbackTenant?: string;
}

/**
 * Google Drive cá nhân (`/v1/google-drive/*`). Mọi route chỉ làm việc với kết nối của CHÍNH người gọi (lấy từ `sharedActor`, không có
 * tham số nào nhận id người dùng khác); không route nào trả mã làm mới hay email của người khác. Quyền chi tiết (ghi tài liệu, tải
 * xuống, vào thư mục) kiểm ở tầng application; guard chỉ đòi `shared.read` và cho phép các thao tác ghi của riêng người dùng.
 */
@Controller(`v1/${GOOGLE_DRIVE_API_PATH}`)
export class GoogleDriveController {
  private readonly logger = new Logger(GoogleDriveController.name);

  constructor(
    @Inject(GoogleDriveService) private readonly drive: GoogleDriveService,
    @Inject(GoogleDriveTransferService) private readonly transfers: GoogleDriveTransferService,
  ) {}

  @Get('status')
  status(@Req() request: SharedRequest) {
    return this.execute(() => this.drive.status(this.actor(request)));
  }

  @Post('connect')
  @HttpCode(200)
  connect(@Req() request: SharedRequest, @Body() body: GoogleDriveConnectRequest | undefined) {
    return this.execute(() => this.drive.connect(this.actor(request), body));
  }

  /**
   * Google chuyển trình duyệt về đây. Không cần phiên đăng nhập (di động mở bằng trình duyệt trong app): `state` bí mật, dùng một lần,
   * đã gắn người bắt đầu. Chuyển tiếp về trang Tài liệu (hoặc deep link ứng dụng di động) kèm kết quả.
   */
  @Get('callback')
  async callback(
    @Req() request: SharedRequest,
    @Res() response: ServerResponse,
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('error') error?: string,
  ): Promise<void> {
    let target: string;
    try {
      if (!request.googleCallbackTenant) throw new SharedError('GOOGLE_DRIVE_STATE', 'Phiên kết nối Google không hợp lệ hoặc đã hết hạn. Hãy thử lại.', 400);
      const result = await this.drive.completeConnection(request.googleCallbackTenant, { code, state, error });
      const params = new URLSearchParams({ gdrive: result.ok ? 'ok' : 'error' });
      if (!result.ok && result.message) params.set('message', result.message);
      target =
        result.returnTo === 'mobile' && result.mobileReturnUrl
          ? `${result.mobileReturnUrl}${result.mobileReturnUrl.includes('?') ? '&' : '?'}${params}`
          : `${SHARED_LAUNCH_URL}?${params}#google-drive`;
    } catch (cause) {
      const message = cause instanceof SharedError ? cause.message : 'Không hoàn tất được kết nối Google.';
      target = `${SHARED_LAUNCH_URL}?${new URLSearchParams({ gdrive: 'error', message })}#google-drive`;
    }
    response.statusCode = 302;
    response.setHeader('Location', target);
    response.setHeader('Cache-Control', 'no-store');
    response.end();
  }

  @Delete('connection')
  @HttpCode(204)
  async disconnect(@Req() request: SharedRequest): Promise<void> {
    await this.execute(() => this.drive.disconnect(this.actor(request)));
  }

  @Post('picker-session')
  @HttpCode(200)
  picker(@Req() request: SharedRequest) {
    return this.execute(() => this.drive.pickerSession(this.actor(request)));
  }

  /* ------------------------------------------------------------ duyệt Drive */

  @Get('files')
  files(
    @Req() request: SharedRequest,
    @Query('view') view?: string,
    @Query('parentId') parentId?: string,
    @Query('q') search?: string,
    @Query('pageToken') pageToken?: string,
  ) {
    return this.execute(() => this.drive.browse(this.actor(request), { view, parentId, search, pageToken }));
  }

  @Get('folders')
  folders(@Req() request: SharedRequest, @Query('parentId') parentId?: string) {
    return this.execute(async () => ({ items: await this.drive.browseFolders(this.actor(request), parentId || undefined) }));
  }

  /* ------------------------------------------------------------ lối tắt */

  @Get('shortcuts')
  shortcuts(@Req() request: SharedRequest, @Query('folderId') folderId?: string, @Query('q') search?: string) {
    return this.execute(async () => ({ items: await this.drive.listShortcuts(this.actor(request), { folderId: folderId || undefined, search }) }));
  }

  @Post('shortcuts')
  addShortcuts(@Req() request: SharedRequest, @Body() body: AddGoogleDriveShortcutsRequest) {
    return this.execute(() => this.drive.addShortcuts(this.actor(request), body ?? ({} as AddGoogleDriveShortcutsRequest)));
  }

  @Post('shortcuts/refresh')
  @HttpCode(200)
  refresh(@Req() request: SharedRequest, @Body() body: { ids?: string[] } | undefined) {
    return this.execute(async () => ({ items: await this.drive.refreshShortcuts(this.actor(request), body?.ids) }));
  }

  @Patch('shortcuts/:id')
  moveShortcut(@Req() request: SharedRequest, @Param('id') id: string, @Body() body: { folderId?: string | null } | undefined) {
    return this.execute(() => this.drive.moveShortcut(this.actor(request), id, body?.folderId ?? null));
  }

  @Delete('shortcuts/:id')
  @HttpCode(204)
  async removeShortcut(@Req() request: SharedRequest, @Param('id') id: string): Promise<void> {
    await this.execute(() => this.drive.removeShortcut(this.actor(request), id));
  }

  /** Người đang xem có xem được lối tắt này không (theo tài khoản Google của chính họ). */
  @Get('shortcuts/:id/access')
  access(@Req() request: SharedRequest, @Param('id') id: string) {
    return this.execute(() => this.drive.viewAccess(this.actor(request), id));
  }

  /**
   * Nội dung tệp, chuyển tiếp từ Google bằng token của người xem (xem trước `mode=preview`, tải `mode=download`). Hỗ trợ `Range`.
   * Không lưu tệp nào ở ERP.
   */
  @Get('shortcuts/:id/content')
  async content(
    @Req() request: SharedRequest,
    @Res() response: ServerResponse,
    @Param('id') id: string,
    @Query('mode') mode?: string,
    @Query('format') format?: string,
  ): Promise<void> {
    const abort = new AbortController();
    response.on('close', () => abort.abort());
    const range = typeof request.headers.range === 'string' ? request.headers.range : undefined;
    const opened = await this.execute(() =>
      this.drive.openContent(this.actor(request), id, {
        mode: mode === 'download' ? 'download' : 'preview',
        format: format === 'pdf' ? 'pdf' : 'office',
        range,
        signal: abort.signal,
      }),
    );
    response.statusCode = opened.status === 206 ? 206 : 200;
    response.setHeader('Content-Type', opened.contentType);
    response.setHeader('Content-Disposition', contentDispositionHeader(opened.inline ? 'inline' : 'attachment', opened.fileName));
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Accept-Ranges', opened.contentRange || opened.contentLength !== undefined ? 'bytes' : 'none');
    // Tệp Google Docs/Sheets/Slides xuất ra không có `Content-Length` đáng tin; còn lại chuyển nguyên cho trình xem.
    if (opened.contentLength !== undefined) response.setHeader('Content-Length', String(opened.contentLength));
    if (opened.contentRange) response.setHeader('Content-Range', opened.contentRange);
    response.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; sandbox");
    try {
      await pipeline(opened.body, response);
    } catch (error) {
      opened.body.destroy();
      if (!response.destroyed) this.logger.warn(`Chuyển tiếp tệp Google Drive hỏng giữa chừng: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /* ------------------------------------------------------------ nhập bản sao, xuất */

  @Post('imports')
  @HttpCode(202)
  importFiles(@Req() request: SharedRequest, @Body() body: ImportGoogleDriveRequest) {
    return this.execute(() => this.transfers.enqueueImport(this.actor(request), body ?? ({} as ImportGoogleDriveRequest)));
  }

  @Post('exports')
  @HttpCode(202)
  exportFiles(@Req() request: SharedRequest, @Body() body: ExportToGoogleDriveRequest) {
    return this.execute(() => this.transfers.enqueueExport(this.actor(request), body ?? ({} as ExportToGoogleDriveRequest)));
  }

  @Get('transfers')
  listTransfers(@Req() request: SharedRequest, @Query('batchId') batchId?: string) {
    return this.execute(async () => ({ items: await this.transfers.list(this.actor(request), batchId || undefined) }));
  }

  @Post('transfers/:id/retry')
  @HttpCode(204)
  async retry(@Req() request: SharedRequest, @Param('id') id: string): Promise<void> {
    await this.execute(() => this.transfers.retry(this.actor(request), id));
  }

  @Delete('transfers/:id')
  @HttpCode(204)
  async removeTransfer(@Req() request: SharedRequest, @Param('id') id: string): Promise<void> {
    await this.execute(() => this.transfers.remove(this.actor(request), id));
  }

  private actor(request: SharedRequest): SharedActor {
    if (!request.sharedActor) {
      throw new HttpException({ statusCode: 401, code: 'UNAUTHENTICATED', message: 'Chưa đăng nhập.' }, 401);
    }
    return request.sharedActor;
  }

  private async execute<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if ((error as { code?: string } | null)?.code === '22P02') {
        throw new HttpException({ statusCode: 404, code: 'NOT_FOUND', message: 'Không tìm thấy mục được yêu cầu.' }, 404);
      }
      if (!(error instanceof SharedError)) throw error;
      throw new HttpException({ statusCode: error.statusCode, code: error.code, message: error.message }, error.statusCode);
    }
  }
}
