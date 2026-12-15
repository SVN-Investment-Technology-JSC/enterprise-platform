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
import { MailExtrasService } from './mail-extras.service.js';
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
    @Inject(MailExtrasService) private readonly extras: MailExtrasService,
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

  // ---- chữ ký, mẫu thư, luật, trả lời tự động, nhóm, gợi ý, hẹn giờ, liên kết (xem MailExtrasService)
  @Get('signatures')
  async signatures(@Req() request: Request, @Query('account') account?: string) {
    return { signatures: await this.extras.signatures(await this.reader(request), account) };
  }

  @Put('accounts/:id/signatures')
  @HttpCode(204)
  async saveSignature(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    await this.extras.saveSignature(await this.writer(request), id, body);
  }

  @Delete('signatures/:id')
  @HttpCode(204)
  async deleteSignature(@Req() request: Request, @Param('id') id: string) {
    await this.extras.deleteSignature(await this.writer(request), id);
  }

  @Get('templates')
  async templates(@Req() request: Request) {
    return { templates: await this.extras.templates(await this.reader(request)) };
  }

  @Put('templates')
  @HttpCode(204)
  async saveTemplate(@Req() request: Request, @Body() body: unknown) {
    await this.extras.saveTemplate(await this.writer(request), body);
  }

  @Delete('templates/:id')
  @HttpCode(204)
  async deleteTemplate(@Req() request: Request, @Param('id') id: string) {
    await this.extras.deleteTemplate(await this.writer(request), id);
  }

  @Get('accounts/:id/rules')
  async rules(@Req() request: Request, @Param('id') id: string) {
    return { rules: await this.extras.rules(await this.reader(request), id) };
  }

  @Put('accounts/:id/rules')
  @HttpCode(204)
  async saveRule(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    await this.extras.saveRule(await this.writer(request), id, body);
  }

  @Delete('rules/:id')
  @HttpCode(204)
  async deleteRule(@Req() request: Request, @Param('id') id: string) {
    await this.extras.deleteRule(await this.writer(request), id);
  }

  @Post('accounts/:id/rules/run')
  @HttpCode(200)
  async runRules(@Req() request: Request, @Param('id') id: string, @Body() body: { folder?: string; minUid?: number } | undefined) {
    return this.extras.runRules(await this.writer(request), id, body?.folder, body?.minUid);
  }

  @Put('accounts/:id/rules/order')
  async reorderRules(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    return { rules: await this.extras.reorderRules(await this.writer(request), id, body) };
  }

  @Post('accounts/:id/block')
  @HttpCode(204)
  async block(@Req() request: Request, @Param('id') id: string, @Body() body: { address?: unknown } | undefined) {
    await this.extras.blockSender(await this.writer(request), id, body?.address);
  }

  @Get('accounts/:id/notify')
  async notifySettings(@Req() request: Request, @Param('id') id: string) {
    return this.extras.notifySettings(await this.reader(request), id);
  }

  @Put('accounts/:id/notify')
  async saveNotifySettings(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    return this.extras.saveNotifySettings(await this.writer(request), id, body);
  }

  @Get('accounts/:id/vacation')
  async vacation(@Req() request: Request, @Param('id') id: string) {
    return this.extras.vacation(await this.reader(request), id);
  }

  @Put('accounts/:id/vacation')
  async saveVacation(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    return this.extras.saveVacation(await this.writer(request), id, body);
  }

  @Get('contacts')
  async contacts(@Req() request: Request, @Query('q') q?: string) {
    return { contacts: await this.extras.contacts(await this.reader(request), q ?? '') };
  }

  @Put('contacts')
  async saveContact(@Req() request: Request, @Body() body: unknown) {
    return this.extras.saveContact(await this.writer(request), body);
  }

  @Post('contacts/import')
  async importContacts(@Req() request: Request, @Body() body: unknown) {
    return this.extras.importContacts(await this.writer(request), body);
  }

  @Delete('contacts/:id')
  @HttpCode(204)
  async deleteContact(@Req() request: Request, @Param('id') id: string) {
    await this.extras.deleteContact(await this.writer(request), id);
  }

  @Get('accounts/:id/folder-meta')
  async folderMeta(@Req() request: Request, @Param('id') id: string) {
    return { items: await this.extras.folderMeta(await this.reader(request), id) };
  }

  @Put('accounts/:id/folder-meta')
  async saveFolderMeta(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    return this.extras.saveFolderMeta(await this.writer(request), id, body);
  }

  @Get('groups')
  async groups(@Req() request: Request) {
    return { groups: await this.extras.groups(await this.reader(request)) };
  }

  @Put('groups')
  @HttpCode(204)
  async saveGroup(@Req() request: Request, @Body() body: unknown) {
    await this.extras.saveGroup(await this.writer(request), body);
  }

  @Delete('groups/:id')
  @HttpCode(204)
  async deleteGroup(@Req() request: Request, @Param('id') id: string) {
    await this.extras.deleteGroup(await this.writer(request), id);
  }

  @Get('suggest')
  async suggest(@Req() request: Request, @Query('q') q?: string, @Query('account') account?: string) {
    return { suggestions: await this.extras.suggest(await this.reader(request), q ?? '', account) };
  }

  @Get('known')
  async known(@Req() request: Request, @Query('account') account?: string) {
    return { addresses: await this.extras.known(await this.reader(request), account) };
  }

  @Get('scheduled')
  async scheduled(@Req() request: Request) {
    return { items: await this.extras.scheduled(await this.reader(request)) };
  }

  @Delete('scheduled/:id')
  @HttpCode(204)
  async cancelScheduled(@Req() request: Request, @Param('id') id: string) {
    await this.extras.cancelScheduled(await this.writer(request), id);
  }

  @Post('links')
  @HttpCode(204)
  async link(@Req() request: Request, @Body() body: unknown) {
    await this.extras.link(await this.writer(request), body);
  }

  @Get('links')
  async links(@Req() request: Request, @Query('type') type?: string, @Query('id') id?: string) {
    return { links: await this.extras.linksFor(await this.reader(request), type ?? '', id ?? '') };
  }

  @Delete('links/:id')
  @HttpCode(204)
  async unlink(@Req() request: Request, @Param('id') id: string) {
    await this.extras.unlink(await this.writer(request), id);
  }

  @Post('messages/:uid/invite-reply')
  @HttpCode(204)
  async inviteReply(@Req() request: Request, @Param('uid') uid: string, @Body() body: { accountId?: string; folder?: string; partstat?: string } | undefined) {
    const partstat = body?.partstat === 'DECLINED' ? 'DECLINED' : body?.partstat === 'TENTATIVE' ? 'TENTATIVE' : 'ACCEPTED';
    await this.mail.replyToInvite(await this.writer(request), { ...(body?.accountId ? { accountId: body.accountId } : {}), ...(body?.folder ? { folder: body.folder } : {}), uid: Number(uid), partstat });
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
    @Query('preview') preview?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.mail.list(await this.reader(request), { account, folder, filter, q, scope, since, before, preview: preview === '1', page, pageSize });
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
    @Query('inline') inline?: string,
  ) {
    const file = await this.mail.attachment(await this.reader(request), { account, folder, uid: Number(uid), part });
    const name = safeFileName(file.filename);
    response.setHeader('Content-Type', RISKY_TYPES.test(file.contentType) ? 'application/octet-stream' : file.contentType || 'application/octet-stream');
    // Xem trước (inline) chỉ cho loại không chạy được mã: PDF, ảnh (không SVG), văn bản thuần.
    const viewable = inline === '1' && /^(application\/pdf|image\/(png|jpe?g|gif|webp)|text\/plain)$/i.test(file.contentType);
    response.setHeader('Content-Disposition', `${viewable ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`);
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
    const principal = await this.writer(request);
    const payload = payloadOf(body ?? {});
    // Có giờ hẹn thì lưu ở ERP để worker gửi đúng giờ.
    if (payload && typeof payload === 'object' && (payload as { scheduleAt?: unknown }).scheduleAt) return this.extras.schedule(principal, payload, files ?? []);
    return this.mail.send(principal, payload, files ?? []);
  }

  @Post('drafts')
  @HttpCode(200)
  @UseInterceptors(UPLOAD)
  async draft(@Req() request: Request, @Body() body: Record<string, unknown>, @UploadedFiles() files: UploadedFile[] = []) {
    return this.mail.saveDraft(await this.writer(request), payloadOf(body ?? {}), files ?? []);
  }
}
