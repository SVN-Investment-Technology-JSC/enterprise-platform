import type {
  AddChatMembersRequest,
  CreateDirectChatRequest,
  CreateGroupChatRequest,
  ForwardChatMessageRequest,
  InitiateChatAttachmentRequest,
  MarkChatReadRequest,
  ReactChatMessageRequest,
  SendChatMessageRequest,
  UpdateChatLocationRequest,
  SetChatGroupAvatarRequest,
  UpdateChatConversationRequest,
  UpdateChatMessageRequest,
  UpdateChatSettingsRequest,
} from '@enterprise-platform/contracts-chat';
import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ChatService } from './chat.service.js';

/**
 * Chat nội bộ của core. Mọi người dùng doanh nghiệp đều dùng được, không cần quyền phân hệ nào; quyền vào từng cuộc
 * trò chuyện do `ChatService` kiểm (thành viên, hoặc cuộc chung toàn công ty). Request ghi phải có mã CSRF.
 */
@Controller('platform/v1/chat')
export class ChatController {
  constructor(
    private readonly access: TenantCoreAccess,
    @Inject(ChatService) private readonly chat: ChatService,
  ) {}

  @Get('conversations')
  async conversations(@Req() request: Request) {
    return this.chat.conversations(await this.access.authorizedPrincipal(request));
  }

  @Get('unread')
  async unread(@Req() request: Request) {
    return this.chat.unread(await this.access.principal(request));
  }

  @Get('conversations/company')
  async company(@Req() request: Request) {
    return this.chat.company(await this.access.authorizedPrincipal(request));
  }

  /** "Đánh dấu đã đọc tất cả" của chính người gọi. Route tĩnh, đặt trước các route `conversations/:id/...`. */
  @Post('conversations/read-all')
  @HttpCode(200)
  async readAll(@Req() request: Request) {
    return this.chat.markAllRead(await this.writer(request));
  }

  @Post('conversations/direct')
  @HttpCode(200)
  async direct(@Req() request: Request, @Body() body: CreateDirectChatRequest) {
    const principal = await this.writer(request);
    return this.chat.openDirect(principal, body?.userId);
  }

  @Post('conversations/group')
  async group(@Req() request: Request, @Body() body: CreateGroupChatRequest) {
    const principal = await this.writer(request);
    return this.chat.createGroup(principal, body);
  }

  @Get('conversations/:id')
  async conversation(@Req() request: Request, @Param('id') id: string) {
    return this.chat.conversation(await this.access.authorizedPrincipal(request), id);
  }

  @Patch('conversations/:id')
  async update(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateChatConversationRequest) {
    const principal = await this.managerWriter(request);
    return this.chat.updateConversation(principal, id, body);
  }

  @Post('conversations/:id/members')
  @HttpCode(200)
  async addMembers(@Req() request: Request, @Param('id') id: string, @Body() body: AddChatMembersRequest) {
    const principal = await this.writer(request);
    return this.chat.addMembers(principal, id, body?.userIds);
  }

  @Delete('conversations/:id/members/:userId')
  async removeMember(@Req() request: Request, @Param('id') id: string, @Param('userId') userId: string) {
    const principal = await this.writer(request);
    return this.chat.removeMember(principal, id, userId);
  }

  @Post('conversations/:id/leave')
  @HttpCode(204)
  async leave(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.writer(request);
    await this.chat.leave(principal, id);
  }

  /** Xoá lịch sử trò chuyện phía mình; chỉ ảnh hưởng người gọi, người khác vẫn thấy đầy đủ. */
  @Post('conversations/:id/clear')
  @HttpCode(204)
  async clear(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.writer(request);
    await this.chat.clearHistory(principal, id);
  }

  /**
   * "Xoá hội thoại" phía mình: xoá lịch sử như `clear` và ẩn cuộc khỏi danh sách của người gọi (không rời nhóm, người
   * khác không bị ảnh hưởng). Có tin mới thì cuộc hiện lại, chỉ kèm tin sau mốc xoá.
   */
  @Post('conversations/:id/delete')
  @HttpCode(204)
  async deleteConversation(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.writer(request);
    await this.chat.deleteConversation(principal, id);
  }

  /** Mục chia sẻ: `kind` là `media` (ảnh, video), `file` hoặc `link`; `before` là `nextBefore` của trang trước. */
  @Get('conversations/:id/shared')
  async shared(
    @Req() request: Request,
    @Param('id') id: string,
    @Query('kind') kind?: string,
    @Query('before') before?: string,
    @Query('limit') limit?: string,
  ) {
    return this.chat.shared(await this.access.principal(request), id, { kind, before, limit });
  }

  @Put('conversations/:id/avatar')
  async setAvatar(@Req() request: Request, @Param('id') id: string, @Body() body: SetChatGroupAvatarRequest) {
    const principal = await this.managerWriter(request);
    return this.chat.setGroupAvatar(principal, id, body?.attachmentId);
  }

  @Delete('conversations/:id/avatar')
  async removeAvatar(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.managerWriter(request);
    return this.chat.removeGroupAvatar(principal, id);
  }

  /**
   * Ảnh đại diện nhóm, chỉ thành viên xem được. Byte đã kiểm chữ ký ảnh, trả kèm `nosniff` và CSP chặn mọi thứ để
   * trình duyệt chỉ coi đây là ảnh (cùng kiểu ảnh đại diện người dùng). `v` khớp phiên bản hiện tại thì cache lâu dài.
   */
  @Get('conversations/:id/avatar')
  @HttpCode(200)
  async avatar(
    @Req() request: Request,
    @Res() response: Response,
    @Param('id') id: string,
    @Query('v') version?: string,
  ): Promise<void> {
    const avatar = await this.chat.groupAvatar(await this.access.principal(request), id);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (!avatar) {
      response.setHeader('Cache-Control', 'private, no-cache');
      response.status(404).end();
      return;
    }
    const etag = `"chat-avatar-${id.toLowerCase()}-${avatar.version}"`;
    response.setHeader('ETag', etag);
    response.setHeader(
      'Cache-Control',
      version === String(avatar.version) ? 'private, max-age=31536000, immutable' : 'private, no-cache',
    );
    if (request.get('if-none-match') === etag) {
      response.status(304).end();
      return;
    }
    response.setHeader('Content-Type', avatar.contentType);
    response.setHeader('Content-Security-Policy', "default-src 'none'");
    response.setHeader('Content-Disposition', 'inline');
    response.status(200).send(Buffer.from(avatar.body));
  }

  @Get('conversations/:id/messages')
  async messages(
    @Req() request: Request,
    @Param('id') id: string,
    @Query('before') before?: string,
    @Query('limit') limit?: string,
  ) {
    return this.chat.messages(await this.access.authorizedPrincipal(request), id, { before, limit });
  }

  /**
   * Tìm tin chữ trong một cuộc (mới → cũ): `q` là từ khoá, `before` là id tin cuối trang trước. Ba đoạn sau `conversations`
   * nên không đụng `conversations/:id/messages`.
   */
  @Get('conversations/:id/messages/search')
  async searchMessages(
    @Req() request: Request,
    @Param('id') id: string,
    @Query('q') q?: string | string[],
    @Query('before') before?: string,
  ) {
    // Tham số lặp (`?q=a&q=b`) Express đưa vào dạng mảng; chỉ lấy giá trị đầu.
    return this.chat.searchMessages(await this.access.principal(request), id, { q: Array.isArray(q) ? q[0] : q, before });
  }

  @Post('conversations/:id/messages')
  async send(@Req() request: Request, @Param('id') id: string, @Body() body: SendChatMessageRequest) {
    const principal = await this.writer(request);
    return this.chat.send(principal, id, body);
  }

  /** Bản đồ dùng cho thẻ vị trí: `google` (ảnh qua máy chủ) hoặc `osm`. */
  @Get('map-config')
  @Header('Cache-Control', 'private, max-age=300')
  async mapConfig(@Req() request: Request) {
    await this.access.principal(request);
    return this.chat.mapConfig();
  }

  /** Ảnh bản đồ kiểu Google quanh một toạ độ (xem trước khi gửi vị trí). */
  @Get('static-map')
  async staticMap(@Req() request: Request, @Res() response: Response, @Query() query: Record<string, string>) {
    const image = await this.chat.staticMapAt(await this.access.principal(request), query ?? {});
    response.set({ 'Content-Type': image.contentType, 'Cache-Control': 'private, max-age=3600' }).send(Buffer.from(image.body));
  }

  /** Ảnh bản đồ của một tin vị trí (kèm hành trình nếu chia sẻ trực tiếp). `v` trong địa chỉ là dấu thời gian cập nhật để trình duyệt tải lại khi vị trí đổi. */
  @Get('conversations/:id/messages/:messageId/map')
  async messageMap(
    @Req() request: Request,
    @Res() response: Response,
    @Param('id') id: string,
    @Param('messageId') messageId: string,
    @Query() query: Record<string, string>,
  ) {
    const image = await this.chat.staticMapOfMessage(await this.access.principal(request), id, messageId, query ?? {});
    response.set({ 'Content-Type': image.contentType, 'Cache-Control': 'private, max-age=60' }).send(Buffer.from(image.body));
  }

  /** Người gửi báo vị trí mới khi đang chia sẻ trực tiếp. */
  @Post('conversations/:id/messages/:messageId/location')
  @HttpCode(200)
  async updateLocation(@Req() request: Request, @Param('id') id: string, @Param('messageId') messageId: string, @Body() body: UpdateChatLocationRequest) {
    const principal = await this.writer(request);
    return this.chat.updateLiveLocation(principal, id, messageId, body);
  }

  /** Người gửi dừng chia sẻ trực tiếp. */
  @Post('conversations/:id/messages/:messageId/location/stop')
  @HttpCode(200)
  async stopLocation(@Req() request: Request, @Param('id') id: string, @Param('messageId') messageId: string) {
    const principal = await this.writer(request);
    return { message: await this.chat.stopLiveLocation(principal, id, messageId) };
  }

  /** Hành trình của lần chia sẻ vị trí trực tiếp. */
  @Get('conversations/:id/messages/:messageId/location/trail')
  async locationTrail(@Req() request: Request, @Param('id') id: string, @Param('messageId') messageId: string) {
    return this.chat.locationTrail(await this.access.principal(request), id, messageId);
  }

  /** Cài đặt chat của chính người gọi (ví dụ "Ẩn trạng thái đã xem"). */
  @Get('settings')
  async settings(@Req() request: Request) {
    return this.chat.getSettings(await this.access.principal(request));
  }

  @Put('settings')
  async updateSettings(@Req() request: Request, @Body() body: UpdateChatSettingsRequest) {
    return this.chat.updateSettings(await this.writer(request), body);
  }

  @Post('conversations/:id/read')
  @HttpCode(200)
  async read(@Req() request: Request, @Param('id') id: string, @Body() body: MarkChatReadRequest) {
    const principal = await this.writer(request);
    return this.chat.markRead(principal, id, body?.messageId);
  }

  /** realtime-api hỏi (bằng cookie của người đang gõ) ai nhận tín hiệu "đang nhập". */
  @Get('conversations/:id/typing-recipients')
  async typingRecipients(@Req() request: Request, @Param('id') id: string) {
    return this.chat.typingRecipients(await this.access.principal(request), id);
  }

  @Patch('messages/:id')
  async edit(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateChatMessageRequest) {
    const principal = await this.writer(request);
    return this.chat.edit(principal, id, body);
  }

  @Delete('messages/:id')
  async recall(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.writer(request);
    return this.chat.recall(principal, id);
  }

  /** Ghim tin ở đầu cuộc (tối đa `CHAT_MAX_PINS`); trả danh sách tin ghim. */
  @Put('messages/:id/pin')
  async pin(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.writer(request);
    return this.chat.pinMessage(principal, id);
  }

  /** Bỏ ghim; trả danh sách tin ghim còn lại. */
  @Delete('messages/:id/pin')
  async unpin(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.writer(request);
    return this.chat.unpinMessage(principal, id);
  }

  /** Chuyển tiếp tin (chữ và tệp) sang các cuộc khác của người gọi. */
  @Post('messages/:id/forward')
  async forward(@Req() request: Request, @Param('id') id: string, @Body() body: ForwardChatMessageRequest) {
    const principal = await this.writer(request);
    return this.chat.forwardMessage(principal, id, body);
  }

  @Put('messages/:id/reaction')
  async react(@Req() request: Request, @Param('id') id: string, @Body() body: ReactChatMessageRequest) {
    const principal = await this.writer(request);
    return this.chat.react(principal, id, body?.reaction ?? null);
  }

  @Post('attachments/uploads')
  async initiate(@Req() request: Request, @Body() body: InitiateChatAttachmentRequest) {
    const principal = await this.writer(request);
    return this.chat.initiateAttachment(principal, body);
  }

  @Post('attachments/:id/complete')
  @HttpCode(200)
  async complete(@Req() request: Request, @Param('id') id: string) {
    const principal = await this.writer(request);
    return this.chat.completeAttachment(principal, id);
  }

  @Get('attachments/:id/url')
  async attachmentUrl(@Req() request: Request, @Param('id') id: string, @Query('download') download?: string) {
    return this.chat.attachmentUrl(await this.access.principal(request), id, download === '1' || download === 'true');
  }

  /** Bản xem trước PDF của tệp Office đời cũ (.doc, .xls, .ppt...): cùng kiểm quyền với `url`. */
  @Get('attachments/:id/preview')
  async attachmentPreview(@Req() request: Request, @Param('id') id: string) {
    return this.chat.attachmentPreview(await this.access.principal(request), id);
  }

  /**
   * Các route chạm cuộc chung toàn công ty (xem `canManage`, đổi tên, ảnh) cần quyền `core.chat.company.manage`. Token không
   * mang quyền nên phải giải lại từ DB (kết quả được cache 30 giây); các route chat còn lại không cần quyền nên giữ `principal`.
   */
  private async managerWriter(request: Request) {
    const principal = await this.access.authorizedPrincipal(request);
    this.access.requireCsrf(request);
    return principal;
  }

  private async writer(request: Request) {
    const principal = await this.access.principal(request);
    this.access.requireCsrf(request);
    return principal;
  }
}
