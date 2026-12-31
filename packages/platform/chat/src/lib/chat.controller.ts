import type {
  AddChatMembersRequest,
  CreateChatPollRequest,
  CreateDirectChatRequest,
  CreateGroupChatRequest,
  ForwardChatMessageRequest,
  InitiateChatAttachmentRequest,
  MarkChatReadRequest,
  ReactChatMessageRequest,
  LeaveChatGroupRequest,
  SaveChatNoteRequest,
  SendChatMessageRequest,
  SetChatMemberRoleRequest,
  TransferChatOwnerRequest,
  UpdateChatGroupSettingsRequest,
  VoteChatPollRequest,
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

  /* ------------------ Quản lý nhóm (vai trò, thiết lập, liên kết mời, ghi chú, bình chọn) ------------------ */

  /** Xem trước nhóm của một liên kết mời (route tĩnh, đặt trước `conversations/:id`). */
  @Get('conversations/join/:token')
  async joinPreview(@Req() request: Request, @Param('token') token: string) {
    return this.chat.groups.joinPreview(await this.access.authorizedPrincipal(request), token);
  }

  /** Vào nhóm bằng liên kết mời: vào ngay hoặc gửi yêu cầu chờ duyệt. */
  @Post('conversations/join/:token')
  @HttpCode(200)
  async join(@Req() request: Request, @Param('token') token: string) {
    return this.chat.groups.join(await this.writer(request), token);
  }

  @Get('conversations/:id/group-info')
  async groupInfo(@Req() request: Request, @Param('id') id: string) {
    return this.chat.groups.info(await this.access.authorizedPrincipal(request), id);
  }

  @Patch('conversations/:id/group-settings')
  async groupSettings(@Req() request: Request, @Param('id') id: string, @Body() body: UpdateChatGroupSettingsRequest) {
    return this.chat.groups.updateSettings(await this.writer(request), id, body);
  }

  @Put('conversations/:id/members/:userId/role')
  async memberRole(@Req() request: Request, @Param('id') id: string, @Param('userId') userId: string, @Body() body: SetChatMemberRoleRequest) {
    return this.chat.groups.setRole(await this.writer(request), id, userId, body?.role);
  }

  @Post('conversations/:id/transfer-owner')
  @HttpCode(200)
  async transferOwner(@Req() request: Request, @Param('id') id: string, @Body() body: TransferChatOwnerRequest) {
    return this.chat.groups.transferOwner(await this.writer(request), id, body?.userId);
  }

  @Post('conversations/:id/dissolve')
  @HttpCode(204)
  async dissolve(@Req() request: Request, @Param('id') id: string) {
    await this.chat.groups.dissolve(await this.writer(request), id);
  }

  @Post('conversations/:id/invite')
  @HttpCode(200)
  async createInvite(@Req() request: Request, @Param('id') id: string) {
    return this.chat.groups.createInvite(await this.writer(request), id);
  }

  @Delete('conversations/:id/invite')
  async revokeInvite(@Req() request: Request, @Param('id') id: string) {
    return this.chat.groups.revokeInvite(await this.writer(request), id);
  }

  @Post('conversations/:id/join-requests/:userId/approve')
  @HttpCode(200)
  async approveRequest(@Req() request: Request, @Param('id') id: string, @Param('userId') userId: string) {
    return this.chat.groups.approveRequest(await this.writer(request), id, userId);
  }

  @Delete('conversations/:id/join-requests/:userId')
  async rejectRequest(@Req() request: Request, @Param('id') id: string, @Param('userId') userId: string) {
    return this.chat.groups.rejectRequest(await this.writer(request), id, userId);
  }

  @Get('conversations/:id/notes')
  async notes(@Req() request: Request, @Param('id') id: string) {
    return { notes: await this.chat.groups.notes(await this.access.authorizedPrincipal(request), id) };
  }

  @Post('conversations/:id/notes')
  async createNote(@Req() request: Request, @Param('id') id: string, @Body() body: SaveChatNoteRequest) {
    return this.chat.groups.createNote(await this.writer(request), id, body);
  }

  @Patch('conversations/:id/notes/:noteId')
  async updateNote(@Req() request: Request, @Param('id') id: string, @Param('noteId') noteId: string, @Body() body: SaveChatNoteRequest) {
    return this.chat.groups.updateNote(await this.writer(request), id, noteId, body);
  }

  @Delete('conversations/:id/notes/:noteId')
  @HttpCode(204)
  async deleteNote(@Req() request: Request, @Param('id') id: string, @Param('noteId') noteId: string) {
    await this.chat.groups.deleteNote(await this.writer(request), id, noteId);
  }

  @Get('conversations/:id/polls')
  async polls(@Req() request: Request, @Param('id') id: string) {
    return { polls: await this.chat.groups.polls(await this.access.authorizedPrincipal(request), id) };
  }

  @Post('conversations/:id/polls')
  async createPoll(@Req() request: Request, @Param('id') id: string, @Body() body: CreateChatPollRequest) {
    return this.chat.groups.createPoll(await this.writer(request), id, body);
  }

  @Put('conversations/:id/polls/:pollId/votes')
  async votePoll(@Req() request: Request, @Param('id') id: string, @Param('pollId') pollId: string, @Body() body: VoteChatPollRequest) {
    return this.chat.groups.vote(await this.writer(request), id, pollId, body?.optionIds);
  }

  @Post('conversations/:id/polls/:pollId/options')
  async addPollOption(@Req() request: Request, @Param('id') id: string, @Param('pollId') pollId: string, @Body() body: { label?: string }) {
    return this.chat.groups.addOption(await this.writer(request), id, pollId, body?.label);
  }

  @Post('conversations/:id/polls/:pollId/close')
  @HttpCode(200)
  async closePoll(@Req() request: Request, @Param('id') id: string, @Param('pollId') pollId: string) {
    return this.chat.groups.closePoll(await this.writer(request), id, pollId);
  }

  @Delete('conversations/:id/polls/:pollId')
  @HttpCode(204)
  async deletePoll(@Req() request: Request, @Param('id') id: string, @Param('pollId') pollId: string) {
    await this.chat.groups.deletePoll(await this.writer(request), id, pollId);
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
  async leave(@Req() request: Request, @Param('id') id: string, @Body() body?: LeaveChatGroupRequest) {
    const principal = await this.writer(request);
    await this.chat.leave(principal, id, { silent: body?.silent });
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

  /** Mục chia sẻ: `kind` là `media` (ảnh, video), `file` hoặc `link`; `before` là `nextBefore` của trang trước; `after` lấy các mục mới hơn mốc (cũ đến mới). */
  @Get('conversations/:id/shared')
  async shared(
    @Req() request: Request,
    @Param('id') id: string,
    @Query('kind') kind?: string,
    @Query('before') before?: string,
    @Query('limit') limit?: string,
    @Query('after') after?: string,
  ) {
    return this.chat.shared(await this.access.principal(request), id, { kind, before, after, limit });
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

  /** Ô tìm của danh sách chat (như Zalo): tin chữ trên mọi cuộc mình tham gia, không phân biệt dấu; trang kế `before` = `nextBefore`. */
  @Get('search/messages')
  async searchAllMessages(@Req() request: Request, @Query('q') q?: string | string[], @Query('before') before?: string, @Query('limit') limit?: string) {
    return this.chat.searchAllMessages(await this.access.principal(request), { q, before, limit });
  }

  /** Ô tìm của danh sách chat, phần "File": tệp đã gửi theo tên, không phân biệt dấu. */
  @Get('search/files')
  async searchAllFiles(@Req() request: Request, @Query('q') q?: string | string[], @Query('limit') limit?: string) {
    return this.chat.searchAllFiles(await this.access.principal(request), { q, limit });
  }

  /** "Nhóm của tôi (N)": mọi nhóm mình đang tham gia, kể cả nhóm đã ẩn. */
  @Get('groups')
  async myGroups(@Req() request: Request) {
    return this.chat.myGroups(await this.access.principal(request));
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

  /* ---- Thao tác tin theo từng người (migration 0095; hợp đồng ở contracts-chat, mục "Thao tác tin nhắn theo từng người") ---- */

  /** "Xoá chỉ ở phía tôi": tin chỉ ẩn với người gọi (mọi thiết bị), người khác vẫn thấy. */
  @Post('messages/:id/hide')
  @HttpCode(204)
  async hide(@Req() request: Request, @Param('id') id: string): Promise<void> {
    await this.chat.hideMessage(await this.writer(request), id);
  }

  /** "Lưu tin nhắn" (chỉ người gọi thấy). */
  @Put('messages/:id/save')
  async save(@Req() request: Request, @Param('id') id: string) {
    return this.chat.saveMessage(await this.writer(request), id, true);
  }

  /** Bỏ lưu tin nhắn. */
  @Delete('messages/:id/save')
  async unsave(@Req() request: Request, @Param('id') id: string) {
    return this.chat.saveMessage(await this.writer(request), id, false);
  }

  /** "Đánh dấu chưa đọc từ tin này" (chỉ phía người gọi). */
  @Post('messages/:id/unread')
  @HttpCode(200)
  async unreadFrom(@Req() request: Request, @Param('id') id: string) {
    return this.chat.markUnreadFrom(await this.writer(request), id);
  }

  /** "Tin nhắn đã lưu" của người gọi, mới lưu trước; `before` là `nextBefore` của trang trước. */
  @Get('saved-messages')
  @Header('Cache-Control', 'no-store')
  async savedMessages(
    @Req() request: Request,
    @Query('conversationId') conversationId?: string | string[],
    @Query('before') before?: string | string[],
    @Query('limit') limit?: string | string[],
  ) {
    // Tham số lặp (`?before=a&before=b`) Express đưa vào dạng mảng; chỉ lấy giá trị đầu.
    const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
    return this.chat.savedMessages(await this.access.principal(request), { conversationId: first(conversationId), before: first(before), limit: first(limit) });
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
