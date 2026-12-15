import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { mailInvalid } from './mail-errors.js';
import { safeFileName } from './mail-parse.js';
import { MailService, type UploadedFile } from './mail.service.js';

const UPLOAD = FilesInterceptor('files', 10, { limits: { fileSize: 50 * 1024 * 1024, files: 10, fields: 5 } });

/** Loại tệp có thể chạy script khi mở trực tiếp: luôn tải xuống dạng nhị phân. */
const RISKY_TYPES = /^(text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml|text\/javascript|application\/javascript)/i;

function payloadOf(body: Record<string, unknown>): unknown {
  if (typeof body.payload === 'string') {
    try {
      return JSON.parse(body.payload);
    } catch {
      throw mailInvalid('Nội dung thư không hợp lệ.');
    }
  }
  return body;
}

/**
 * Mail của core (`/api/platform/v1/mail`): đọc và gửi thư của chính người dùng qua IMAP/SMTP. Quyền (`mail.use`, `mail.settings`)
 * kiểm trong `MailService` ở máy chủ. Request ghi phải có mã CSRF.
 */
@Controller('platform/v1/mail')
export class MailController {
  constructor(
    private readonly access: TenantCoreAccess,
    @Inject(MailService) private readonly mail: MailService,
  ) {}

  private async reader(request: Request) {
    return this.access.authorizedPrincipal(request);
  }

  private async writer(request: Request) {
    this.access.requireCsrf(request);
    return this.access.authorizedPrincipal(request);
  }

  @Get('status')
  async status(@Req() request: Request) {
    return this.mail.status(await this.reader(request));
  }

  @Get('settings')
  async settings(@Req() request: Request) {
    return this.mail.getSettings(await this.reader(request));
  }

  @Put('settings')
  async saveSettings(@Req() request: Request, @Body() body: unknown) {
    return this.mail.saveSettings(await this.writer(request), body);
  }

  @Post('settings/test')
  @HttpCode(200)
  async testSettings(@Req() request: Request, @Body() body: unknown) {
    return this.mail.testSettings(await this.writer(request), body);
  }

  /** Thêm hộp thư mới, hoặc sửa mật khẩu/thông tin đăng nhập của hộp đã có (body có `id`). */
  @Post('accounts')
  @HttpCode(200)
  async connect(@Req() request: Request, @Body() body: unknown) {
    return this.mail.connectAccount(await this.writer(request), body);
  }

  @Put('accounts/:id')
  async profile(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    return this.mail.updateProfile(await this.writer(request), id, body);
  }

  @Delete('accounts/:id')
  @HttpCode(204)
  async disconnect(@Req() request: Request, @Param('id') id: string) {
    await this.mail.disconnectAccount(await this.writer(request), id);
  }

  @Get('folders')
  async folders(@Req() request: Request, @Query('account') account?: string) {
    return { accountId: account ?? null, folders: await this.mail.folders(await this.reader(request), account) };
  }

  @Get('poll')
  async poll(@Req() request: Request, @Query('account') account?: string, @Query('folder') folder?: string) {
    return this.mail.poll(await this.reader(request), account, folder);
  }

  @Get('messages')
  async list(
    @Req() request: Request,
    @Query('account') account?: string,
    @Query('folder') folder?: string,
    @Query('filter') filter?: string,
    @Query('q') q?: string,
    @Query('scope') scope?: string,
    @Query('since') since?: string,
    @Query('before') before?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.mail.list(await this.reader(request), { account, folder, filter, q, scope, since, before, page, pageSize });
  }

  @Get('messages/:uid')
  async read(
    @Req() request: Request,
    @Param('uid') uid: string,
    @Query('account') account?: string,
    @Query('folder') folder?: string,
    @Query('images') images?: string,
    @Query('peek') peek?: string,
  ) {
    return this.mail.read(await this.reader(request), { account, folder, uid: Number(uid), images: images === '1', peek: peek === '1' });
  }

  @Get('messages/:uid/raw')
  async raw(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Param('uid') uid: string, @Query('account') account?: string, @Query('folder') folder?: string) {
    const data = await this.mail.raw(await this.reader(request), { account, folder, uid: Number(uid) });
    response.setHeader('Content-Type', 'message/rfc822');
    response.setHeader('Content-Disposition', `attachment; filename="thu-${Number(uid) || 0}.eml"`);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Content-Length', String(data.length));
    return new StreamableFile(data);
  }

  @Get('messages/:uid/attachments/:part')
  async attachment(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('uid') uid: string,
    @Param('part') part: string,
    @Query('account') account?: string,
    @Query('folder') folder?: string,
  ) {
    const file = await this.mail.attachment(await this.reader(request), { account, folder, uid: Number(uid), part });
    const name = safeFileName(file.filename);
    response.setHeader('Content-Type', RISKY_TYPES.test(file.contentType) ? 'application/octet-stream' : file.contentType || 'application/octet-stream');
    response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Content-Length', String(file.data.length));
    return new StreamableFile(file.data);
  }

  @Post('messages/flag')
  @HttpCode(204)
  async flag(@Req() request: Request, @Body() body: unknown) {
    await this.mail.flag(await this.writer(request), body);
  }

  @Post('messages/category')
  @HttpCode(204)
  async category(@Req() request: Request, @Body() body: unknown) {
    await this.mail.category(await this.writer(request), body);
  }

  @Post('folders')
  @HttpCode(204)
  async createFolder(@Req() request: Request, @Body() body: unknown) {
    await this.mail.manageFolder(await this.writer(request), 'create', body);
  }

  @Put('folders')
  @HttpCode(204)
  async renameFolder(@Req() request: Request, @Body() body: unknown) {
    await this.mail.manageFolder(await this.writer(request), 'rename', body);
  }

  @Delete('folders')
  @HttpCode(204)
  async deleteFolder(@Req() request: Request, @Query('account') account: string | undefined, @Query('path') path: string | undefined) {
    await this.mail.manageFolder(await this.writer(request), 'delete', { accountId: account, path });
  }

  @Post('messages/move')
  @HttpCode(200)
  async move(@Req() request: Request, @Body() body: unknown) {
    return this.mail.move(await this.writer(request), body);
  }

  @Post('send')
  @HttpCode(200)
  @UseInterceptors(UPLOAD)
  async send(@Req() request: Request, @Body() body: Record<string, unknown>, @UploadedFiles() files: UploadedFile[] = []) {
    return this.mail.send(await this.writer(request), payloadOf(body ?? {}), files ?? []);
  }

  @Post('drafts')
  @HttpCode(200)
  @UseInterceptors(UPLOAD)
  async draft(@Req() request: Request, @Body() body: Record<string, unknown>, @UploadedFiles() files: UploadedFile[] = []) {
    return this.mail.saveDraft(await this.writer(request), payloadOf(body ?? {}), files ?? []);
  }
}
