import { randomUUID } from 'node:crypto';
import {
  CHAT_COMPANY_TITLE,
  CHAT_EDIT_WINDOW_MINUTES,
  CHAT_FILE_SEARCH_SCAN,
  CHAT_GLOBAL_SEARCH_MIN_LENGTH,
  CHAT_GLOBAL_SEARCH_PAGE_MAX,
  CHAT_GLOBAL_SEARCH_PAGE_SIZE,
  type ChatGlobalFileSearchPage,
  type ChatGlobalMessageSearchPage,
  type ChatMyGroupsResponse,
  CHAT_GROUP_AVATAR_MAX_BYTES,
  CHAT_MAX_ATTACHMENT_BYTES,
  CHAT_MAX_ATTACHMENTS_PER_MESSAGE,
  CHAT_MAX_BODY_LENGTH,
  CHAT_MENTION_ALL_ID,
  CHAT_MENTION_ALL_PATTERN,
  CHAT_MAX_FORWARD_TARGETS,
  CHAT_MAX_GROUP_MEMBERS,
  CHAT_MAX_PAGE_SIZE,
  CHAT_MAX_PINS,
  CHAT_MAX_TITLE_LENGTH,
  CHAT_PAGE_SIZE,
  CHAT_RECEIPT_SIGNAL_MAX_MEMBERS,
  CHAT_SAVED_MESSAGES_MAX,
  CHAT_SAVED_PAGE_SIZE,
  CHAT_SEARCH_MAX_LENGTH,
  CHAT_SEARCH_PAGE_SIZE,
  CHAT_SHARED_KINDS,
  CHAT_SHARED_PAGE_SIZE,
  CHAT_STICKER_FALLBACK_BODY,
  directChatKey,
  isChatStickerId,
  isChatAllowedType,
  isChatImageType,
  isChatReaction,
  type ChatAttachmentPreview,
  type ChatAttachmentUrl,
  type ChatLocationTrailResponse,
  type ChatConversationList,
  type ChatConversationView,
  type ChatMarkUnreadResponse,
  type ChatMessagePage,
  type ChatMessageSearchPage,
  type ChatMessageView,
  type ChatPinList,
  type ChatSettings,
  type ChatReadAllResponse,
  type ChatSaveMessageResponse,
  type ChatSavedMessagePage,
  type ChatSharedItem,
  type ChatSharedKind,
  type ChatSharedPage,
  type ChatSystemEvent,
  type ChatTypingRecipients,
  type ChatUnreadSummary,
  type CoreChatChange,
  type CreateGroupChatRequest,
  type ForwardChatMessageRequest,
  type ForwardChatMessageResponse,
  type InitiateChatAttachmentRequest,
  type InitiateChatAttachmentResponse,
  type SendChatMessageRequest,
  type SendChatMessageResponse,
  type UpdateChatConversationRequest,
  type UpdateChatLocationRequest,
  type UpdateChatMessageRequest,
  type UpdateChatSettingsRequest,
} from '@enterprise-platform/contracts-chat';
import {
  OfficePreviewError,
  isBrowserViewable,
  isOfficePreviewable,
  officePreviewError,
  officePreviewKey,
  viewableContentType,
  type OfficePreviewConverter,
} from '@enterprise-platform/adapter-storage';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { CHAT_SELF_SIGNAL_CONVERSATION_ID, writeChatSignal, writeChatSignals, writeConversationReadEvent, writeMentionEvent, writeMessageEvent, writeMessageRecalledEvent, writePresencePrivacyChanged } from './chat-events.js';
import {
  CHAT_DEDUP_BACKGROUND_TIMEOUT_MS,
  CHAT_DEDUP_INLINE_MAX_BYTES,
  CHAT_DEDUP_INLINE_TIMEOUT_MS,
  CHAT_DEDUP_QUEUE_MAX,
  hashChatObject,
  type ChatObjectStream,
} from './chat-content-hash.js';
import { detectChatImage } from './chat-image.js';
import { CHAT_MAX_LINKS_PER_MESSAGE, extractLinks } from './chat-links.js';
import { ChatGroupService } from './chat-group.service.js';
import {
  effectiveGroupRole,
  effectiveMembership,
  mayEditCompanyIdentity,
  mayEditInfo,
  mayManageCompany,
  mayPin,
  mayPost,
} from './chat-group-policy.js';
import * as groupStore from './chat-group.store.js';
import * as store from './chat.store.js';
import {
  buildStaticMapUrl,
  clampMapSize,
  clampScale,
  clampZoom,
  mapProviderOf,
  type MapProvider,
} from './chat-static-map.js';
import {
  appendPoint,
  applyLocationUpdate,
  buildStoredLocation,
  cleanAccuracy,
  cleanCoordinates,
  insertFirstPoint,
  isLiveNow,
  lastPoint,
  listPoints,
  locationFallbackBody,
  locationView,
  lockLocationMessage,
  saveLocation,
  shouldRecordPoint,
} from './chat-location.js';
import type { ChatDb, ConversationRecord, MembershipRecord, SharedCursor } from './chat.store.js';
import { messageCipher } from '../message-crypto.js';

const toHttp = (error: OfficePreviewError) => new HttpException(error.message, error.httpStatus);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOWNLOAD_URL_TTL_SECONDS = 300;
/** Mục "Liên kết": mỗi lô đọc chừng này tin; một lần gọi đọc tối đa `LINK_SCAN_MAX_MESSAGES` tin rồi trả trang dở. */
const LINK_SCAN_BATCH = 50;
const LINK_SCAN_MAX_MESSAGES = 2000;
const SHARED_KEY = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(-1|\d{1,4})$/i;

/** Kho đối tượng cho tệp đính kèm (MinIO/S3 qua `adapter-storage`). */
export interface ChatStorage {
  createUploadUrl(input: { readonly key: string; readonly contentType: string; readonly expiresInSeconds?: number }): Promise<string>;
  createDownloadUrl(
    key: string,
    expiresInSeconds?: number,
    options?: { readonly inline?: boolean; readonly attachment?: boolean; readonly contentType?: string; readonly fileName?: string },
  ): Promise<string>;
  objectMetadata(key: string): Promise<{ sizeBytes: number; contentType: string }>;
  deleteObjects(keys: readonly string[]): Promise<{ readonly failed: readonly string[] }>;
  /** Đọc cả object (ảnh đại diện nhóm); ném lỗi khi không có hoặc lớn hơn `maxBytes`. */
  getObject(key: string, options?: { readonly maxBytes?: number }): Promise<{ readonly body: Uint8Array; readonly contentType: string }>;
  /** Sao chép ngay trong kho (chuyển tiếp tin kèm tệp); kho không có thì không chuyển tiếp được tệp. */
  copyObject?(input: { readonly from: string; readonly to: string }): Promise<void>;
  /** Đọc object theo luồng (tính SHA-256 để khử trùng); kho không có thì không khử trùng. */
  openStream?(key: string, options?: { readonly signal?: AbortSignal }): Promise<ChatObjectStream>;
}

/** Ảnh đại diện nhóm trả cho trình duyệt: byte đã kiểm chữ ký ảnh, loại ảnh lấy từ chữ ký chứ không theo lúc khai. */
export interface ChatGroupAvatarContent {
  readonly body: Uint8Array;
  readonly contentType: string;
  readonly version: number;
}

export type ChatDatabases = Pick<TenantCoreAccess, 'pool' | 'transaction'>;

interface Access {
  readonly conversation: ConversationRecord;
  /** Thành viên với vai trò HIỆU LỰC (nhóm chung: người có quyền quản lý cuộc chung được coi như phó nhóm, xem `effectiveMembership`). */
  readonly member: MembershipRecord | null;
  /** Vai trò lưu trong DB (trước khi nâng), để kiểm việc chỉ trưởng nhóm thật mới làm được. */
  readonly storedRole: MembershipRecord['role'] | null;
}

function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new BadRequestException(`${field} không hợp lệ.`);
  return value.toLowerCase();
}

function uuidList(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new BadRequestException(`${field} không hợp lệ.`);
  return [...new Set(value.map((item) => uuid(item, field)))];
}

function requireCompanyManage(principal: TenantUserPrincipal, what: string): void {
  if (!mayManageCompany(principal)) throw new ForbiddenException(`Bạn không có quyền ${what} của cuộc trò chuyện chung toàn công ty.`);
}

/**
 * Cuộc chung: người xem biết có được đổi ảnh/tên không (giao diện không phải đoán quyền). Nhóm chung (`companyWide`): thêm vai trò hiệu
 * lực (người có quyền quản lý cuộc chung là thành viên thường thì `myRole` = 'deputy') và `canManage` (quyền đó hoặc trưởng nhóm).
 * Nhóm thường và 1-1 giữ nguyên.
 */
function withManage(principal: TenantUserPrincipal, view: ChatConversationView): ChatConversationView {
  if (view.kind === 'company') return { ...view, canManage: mayManageCompany(principal) };
  if (view.kind === 'group' && view.companyWide) {
    return {
      ...view,
      myRole: view.myRole ? effectiveGroupRole(principal, { companyWide: true }, view.myRole) : view.myRole,
      canManage: mayEditCompanyIdentity(principal, view.myRole),
    };
  }
  return view;
}

function cleanTitle(value: unknown): string {
  const title = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!title) throw new BadRequestException('Nhập tên nhóm.');
  if (title.length > CHAT_MAX_TITLE_LENGTH) throw new BadRequestException(`Tên nhóm tối đa ${CHAT_MAX_TITLE_LENGTH} ký tự.`);
  return title;
}

function cleanBody(value: unknown): string {
  const body = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
  if (body.length > CHAT_MAX_BODY_LENGTH) throw new BadRequestException(`Tin nhắn tối đa ${CHAT_MAX_BODY_LENGTH} ký tự.`);
  return body;
}

/** Id nhãn dán gửi lên: vắng thì null; có mà không nằm trong danh sách của contracts-chat thì 400. */
function cleanSticker(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (!isChatStickerId(value)) throw new BadRequestException('Nhãn dán không hợp lệ.');
  return value;
}

/** Tên tệp an toàn để làm khoá trong kho và để tải về: bỏ đường dẫn, ký tự điều khiển, giới hạn độ dài. */
export function safeFileName(value: unknown): string {
  const raw = typeof value === 'string' ? value : '';
  const base = raw.split(/[\\/]/).pop() ?? '';
  const printable = [...base].filter((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code >= 32 && code !== 127;
  });
  const cleaned = printable.join('').replace(/\s+/g, ' ').trim();
  if (!cleaned) throw new BadRequestException('Tên tệp không hợp lệ.');
  return cleaned.length > 200 ? cleaned.slice(cleaned.length - 200) : cleaned;
}

const AVATAR_TYPE_MESSAGE = 'Ảnh đại diện nhóm phải là ảnh PNG, JPEG, WebP hoặc GIF.';

/**
 * Tệp được phép làm ảnh đại diện nhóm `conversationId`: thuộc đúng nhóm, và hoặc đã gửi kèm một tin chưa thu hồi,
 * hoặc do chính người gọi tải lên mà chưa gửi (tệp của người khác chưa gửi coi như không có). Đã tải xong, là ảnh,
 * không quá `CHAT_GROUP_AVATAR_MAX_BYTES`.
 */
function avatarCandidate(
  attachment: store.AttachmentRecord | null,
  conversationId: string,
  principal: TenantUserPrincipal,
): store.AttachmentRecord {
  const own = attachment?.uploadedBy.toLowerCase() === principal.userId.toLowerCase();
  if (!attachment || attachment.conversationId !== conversationId || (attachment.messageId ? attachment.messageDeleted : !own)) {
    throw new BadRequestException('Ảnh này không còn trong nhóm.');
  }
  if (!attachment.completed) throw new BadRequestException('Ảnh chưa tải lên xong. Vui lòng thử lại.');
  if (!attachment.isImage) throw new BadRequestException(AVATAR_TYPE_MESSAGE);
  if (attachment.sizeBytes > CHAT_GROUP_AVATAR_MAX_BYTES) {
    throw new BadRequestException(`Ảnh đại diện nhóm tối đa ${Math.round(CHAT_GROUP_AVATAR_MAX_BYTES / 1024 / 1024)} MB.`);
  }
  return attachment;
}

function pageLimit(value: unknown, fallback: number): number {
  return Math.min(Math.max(Number(value ?? fallback) || fallback, 1), CHAT_MAX_PAGE_SIZE);
}

function sharedKind(value: unknown): ChatSharedKind {
  if (typeof value === 'string' && (CHAT_SHARED_KINDS as readonly string[]).includes(value)) return value as ChatSharedKind;
  throw new BadRequestException('Loại mục chia sẻ không hợp lệ.');
}

function sharedCursor(value: unknown): SharedCursor {
  const match = typeof value === 'string' ? SHARED_KEY.exec(value) : null;
  if (!match) throw new BadRequestException('Mốc phân trang không hợp lệ.');
  return { messageId: match[1].toLowerCase(), index: Number(match[2]) };
}

const SAVED_CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Mốc phân trang "Tin nhắn đã lưu" (`nextBefore`): `<thời điểm lưu ISO, mili giây>_<id tin>`. */
function savedCursor(value: unknown): store.SavedCursor {
  const match = typeof value === 'string' ? SAVED_CURSOR.exec(value) : null;
  if (!match || !Number.isFinite(Date.parse(match[1]))) throw new BadRequestException('Mốc phân trang không hợp lệ.');
  return { savedAt: match[1], messageId: match[2].toLowerCase() };
}

function storageSafe(name: string): string {
  return name.normalize('NFKD').replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').slice(-120) || 'file';
}

/**
 * Đoạn cuối của khoá object trong kho. Khi tenant mã hoá tin nhắn, tên tệp gốc đã mã hoá trong DB nên khoá chỉ giữ phần mở rộng
 * (`file.pdf`): khoá nằm trong cột `storage_key` (bản rõ) và trong kho, không được lộ tên tệp.
 */
function storageName(name: string, encrypting: boolean): string {
  if (!encrypting) return storageSafe(name);
  const ext = /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1];
  return ext ? `file.${ext.toLowerCase()}` : 'file';
}

/** Dung lượng tối đa một tệp: `CHAT_MAX_FILE_MB` (env, MB) nếu hợp lệ, không vượt trần `CHAT_MAX_ATTACHMENT_BYTES` của giao diện. */
export function chatMaxAttachmentBytes(env: NodeJS.ProcessEnv = process.env): number {
  const mb = Number(env['CHAT_MAX_FILE_MB']);
  if (!Number.isFinite(mb) || mb <= 0) return CHAT_MAX_ATTACHMENT_BYTES;
  return Math.min(Math.floor(mb * 1024 * 1024), CHAT_MAX_ATTACHMENT_BYTES);
}

/**
 * Chat nội bộ của core: mọi người dùng doanh nghiệp đều dùng được, không cần bật phân hệ nào. Mọi thay đổi ghi
 * tín hiệu vào outbox cùng giao dịch (`core.chat.changed`, chỉ mang id); realtime-api chuyển tới trình duyệt.
 */
/** Ảnh bản đồ trả cho client. */
export interface StaticMapImage {
  readonly body: Uint8Array;
  readonly contentType: string;
}

const STATIC_MAP_MAX_BYTES = 2 * 1024 * 1024;
const MAP_LIMIT_PER_MINUTE = 120;

export class ChatService {
  private readonly mapWindows = new Map<string, { start: number; count: number }>();

  /** Tenant đã chạy migration 0022 chưa (kiểm bằng information_schema, xem `prefsReady`). */
  private readonly prefsColumns = new Map<string, { ready: boolean; checkedAt: number }>();
  /** Tenant đã chạy migration 0049 (cài đặt chat theo người) chưa; xem `settingsReady`. */
  private readonly settingsTable = new Map<string, { ready: boolean; checkedAt: number }>();
  /** Tenant đã chạy migration 0095 (lưu tin, xoá ở phía tôi) chưa; xem `actionsReady`. */
  private readonly actionsTables = new Map<string, { ready: boolean; checkedAt: number }>();
  /**
   * Tính năng lưu trữ mà từng tenant đã có (migration 0029: khoá chống gửi trùng tạm, cột has_link; 0069: cột reply_to_attachment_id);
   * xem `storageFeatures`.
   */
  private readonly storageCache = new Map<string, { features: store.StorageFeatures; checkedAt: number }>();
  /** Lần dọn khoá chống gửi trùng gần nhất của từng tenant (dọn theo lô, tối đa vài phút một lần). */
  private readonly keysPrunedAt = new Map<string, number>();
  /** Khử trùng ở nền (tệp lớn, hoặc tính ngay bị quá hạn): làm lần lượt từng tệp để không dồn băng thông/CPU. */
  private dedupChain: Promise<void> = Promise.resolve();
  private dedupPending = 0;
  /** Số tin mỗi người gửi trong cửa sổ hiện tại (chặn vòng lặp lỗi/kịch bản gửi dồn dập làm nghẽn cả cuộc trò chuyện). */
  private readonly sendWindows = new Map<string, { start: number; count: number }>();
  /** Lần "Đánh dấu đã đọc tất cả" gần nhất của từng người (chống bấm đúp: lần thứ hai trong vài giây không làm gì). */
  private readonly readAllAt = new Map<string, number>();

  constructor(
    private readonly databases: ChatDatabases,
    private readonly storage: ChatStorage,
    private readonly now: () => Date = () => new Date(),
    private readonly newId: () => string = randomUUID,
    /** Chuyển .doc/.xls/.ppt… sang PDF để xem trước; vắng hoặc tắt (không đặt OFFICE_PREVIEW_URL) thì tệp chỉ tải về. */
    private readonly officePreview?: OfficePreviewConverter,
    /** Gọi Google Static Maps (thay được khi thử nghiệm). */
    private readonly staticMapFetch: (url: string, init: { signal: AbortSignal }) => Promise<Response> = (url, init) => fetch(url, init),
  ) {
    this.groups = new ChatGroupService(databases, now, newId, (db, tenantId) => this.actionsReady(db, tenantId));
  }

  /** Quản lý nhóm kiểu Zalo (vai trò, thiết lập, liên kết mời, ghi chú, bình chọn). */
  readonly groups: ChatGroupService;

  /* ----------------------------- Cuộc trò chuyện ----------------------------- */

  /**
   * Danh sách cuộc trò chuyện. Tải danh sách nghĩa là trình duyệt của người này đã nhận tin mới: dời mốc "đã nhận"
   * và báo cho người gửi ở các cuộc nhỏ.
   */
  async conversations(principal: TenantUserPrincipal): Promise<ChatConversationList> {
    await this.markDeliveredAndSignal(principal, null);
    const pool = await this.databases.pool(principal.tenantId);
    const hides = await this.actionsReady(pool, principal.tenantId);
    const items = (await store.listConversations(pool, principal.userId, undefined, { hides })).map((view) => withManage(principal, view));
    return { items, unreadTotal: unreadTotal(items) };
  }

  async unread(principal: TenantUserPrincipal): Promise<ChatUnreadSummary> {
    const pool = await this.databases.pool(principal.tenantId);
    const items = await store.listConversations(pool, principal.userId, undefined, { hides: await this.actionsReady(pool, principal.tenantId) });
    return { unreadTotal: unreadTotal(items) };
  }

  async conversation(principal: TenantUserPrincipal, conversationId: string): Promise<ChatConversationView> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const pool = await this.databases.pool(principal.tenantId);
    await this.requireAccess(pool, principal, id);
    // Giao diện chỉ làm mới đúng cuộc có tín hiệu (không tải cả danh sách), nên "đã nhận" của cuộc này ghi ở đây.
    await this.markDeliveredAndSignal(principal, id);
    const [view] = await store.listConversations(pool, principal.userId, id, { hides: await this.actionsReady(pool, principal.tenantId) });
    if (!view) throw new NotFoundException('Không tìm thấy cuộc trò chuyện.');
    return withManage(principal, view);
  }

  /**
   * "Đã nhận": dời mốc đã nhận của người này (tới mọi cuộc, hoặc chỉ cuộc `conversationId`) rồi báo cho người gửi ở các cuộc
   * nhỏ. Thành viên của mọi cuộc vừa dời lấy bằng MỘT truy vấn và các tín hiệu ghi bằng MỘT câu lệnh (trước đây mỗi cuộc hai lần).
   * Không có gì để dời thì không mở giao dịch ghi nào ngoài một câu UPDATE rỗng.
   */
  private async markDeliveredAndSignal(principal: TenantUserPrincipal, conversationId: string | null): Promise<void> {
    await this.databases.transaction(principal.tenantId, async (db) => {
      const delivered = await store.markDeliveredWithSenders(db, principal.userId, conversationId);
      if (delivered.length === 0) return;
      const membersOf = await store.activeMemberIdsOf(db, delivered.map((item) => item.conversationId));
      const signals = delivered.flatMap((item) => {
        const members = new Set(membersOf.get(item.conversationId) ?? []);
        // Chỉ người GỬI tin vừa được nhận mới cần tín hiệu (dấu ✓✓ nằm trên tin của họ); người gửi đã rời nhóm thì bỏ.
        const senders = item.senderIds.filter((id) => members.has(id));
        if (senders.length === 0 || senders.length > CHAT_RECEIPT_SIGNAL_MAX_MEMBERS) return [];
        return [{ conversationId: item.conversationId, messageId: null, change: 'delivered' as const, audience: 'members' as const, recipientUserIds: senders }];
      });
      await writeChatSignals(db, principal.tenantId, principal.userId, signals, this.newId);
    });
  }

  /**
   * GET conversations/company, giữ cho client cũ: KHÔNG còn tự tạo cuộc chung. Trả nhóm chung toàn công ty (`companyWide`) mà người gọi
   * đang là thành viên (tenant chưa chạy migration 0080: cuộc 'company' cũ); không có thì 404 như mọi cuộc người ngoài không thấy.
   */
  async company(principal: TenantUserPrincipal): Promise<ChatConversationView> {
    const record = await store.findCompanyConversation(await this.databases.pool(principal.tenantId), principal.userId);
    if (!record) throw new NotFoundException('Không tìm thấy cuộc trò chuyện chung toàn công ty.');
    return this.conversation(principal, record.id);
  }

  async openDirect(principal: TenantUserPrincipal, peer: unknown): Promise<ChatConversationView> {
    const peerId = uuid(peer, 'Người nhận');
    if (peerId === principal.userId.toLowerCase()) throw new BadRequestException('Không thể nhắn tin cho chính mình.');
    const id = await this.databases.transaction(principal.tenantId, async (db) => {
      const [user] = await store.activeUsers(db, [peerId]);
      if (!user) throw new NotFoundException('Người nhận không còn hoạt động.');
      const record = await store.ensureDirectConversation(db, directChatKey(principal.userId, peerId), principal.userId, peerId);
      // Mở lại chat 1-1 đã ẩn (từ danh sách "Mọi người"): hiện lại để lần tải sau không ẩn mất.
      if (await this.prefsReady(db, principal.tenantId)) await store.resetOpenState(db, record.id, principal.userId);
      return record.id;
    });
    return this.conversation(principal, id);
  }

  async createGroup(principal: TenantUserPrincipal, input: CreateGroupChatRequest): Promise<ChatConversationView> {
    const title = cleanTitle(input?.title);
    const requested = uuidList(input?.memberIds, 'Thành viên').filter((id) => id !== principal.userId.toLowerCase());
    if (requested.length === 0) throw new BadRequestException('Chọn ít nhất một người vào nhóm.');
    if (requested.length + 1 > CHAT_MAX_GROUP_MEMBERS) throw new BadRequestException(`Nhóm tối đa ${CHAT_MAX_GROUP_MEMBERS} người.`);
    const id = await this.databases.transaction(principal.tenantId, async (db) => {
      const users = await store.activeUsers(db, requested);
      if (users.length === 0) throw new BadRequestException('Những người đã chọn không còn hoạt động.');
      const record = await store.createGroupConversation(db, title, principal.userId, users.map((u) => u.id));
      await this.systemMessage(db, principal, record.id, { type: 'group.created', title });
      await this.signal(db, principal, record.id, null, 'members.changed', 'members', users.map((u) => u.id));
      return record.id;
    });
    return this.conversation(principal, id);
  }

  async updateConversation(
    principal: TenantUserPrincipal,
    conversationId: string,
    input: UpdateChatConversationRequest,
  ): Promise<ChatConversationView> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const prefs = parsePrefs(input, this.now());
    await this.databases.transaction(principal.tenantId, async (db) => {
      const access = await this.requireAccess(db, principal, id, true);
      if (input?.title !== undefined) {
        if (access.conversation.kind === 'company') {
          // Cuộc chung: chỉ người có quyền quản lý; chuỗi rỗng là quay về tên mặc định.
          requireCompanyManage(principal, 'đổi tên');
          const typed = typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim() : '';
          const custom = typed ? cleanTitle(typed) : null;
          const effective = custom ?? CHAT_COMPANY_TITLE;
          if (effective !== access.conversation.title) {
            await store.setTitle(db, id, custom);
            await this.systemMessage(db, principal, id, { type: 'title.changed', title: effective });
            await this.signalMembers(db, principal, access.conversation, null, 'conversation.updated');
          }
        } else {
          if (access.conversation.kind !== 'group') throw new BadRequestException('Chỉ đổi được tên nhóm.');
          await this.requireEditInfo(db, principal, access);
          const title = cleanTitle(input.title);
          if (title !== access.conversation.title) {
            await store.setTitle(db, id, title);
            await this.systemMessage(db, principal, id, { type: 'title.changed', title });
            await this.signalMembers(db, principal, access.conversation, null, 'conversation.updated');
          }
        }
      }
      if (prefs.touched) {
        const ready = await this.prefsReady(db, principal.tenantId);
        if (access.conversation.kind === 'company') await store.ensureMemberRow(db, id, principal.userId);
        if (prefs.muted !== undefined) {
          if (!ready && prefs.mutedUntil) throw prefsUnavailable();
          await store.setMuted(db, id, principal.userId, prefs.muted, prefs.mutedUntil, ready);
        }
        if (prefs.pinned !== undefined) {
          if (!ready) throw prefsUnavailable();
          await store.setPinned(db, id, principal.userId, prefs.pinned);
        }
        if (prefs.markedUnread !== undefined) {
          if (!ready) throw prefsUnavailable();
          await store.setMarkedUnread(db, id, principal.userId, prefs.markedUnread);
        }
        if (prefs.hidden !== undefined) {
          if (!ready) throw prefsUnavailable();
          await store.setHidden(db, id, principal.userId, prefs.hidden);
        }
        if (ready) await this.signalSelf(db, principal, id);
      }
    });
    return this.conversation(principal, id);
  }

  async addMembers(principal: TenantUserPrincipal, conversationId: string, userIds: unknown): Promise<ChatConversationView> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const requested = uuidList(userIds, 'Thành viên');
    if (requested.length === 0) throw new BadRequestException('Chọn người cần thêm.');
    await this.databases.transaction(principal.tenantId, async (db) => {
      const access = await this.requireAccess(db, principal, id, true);
      if (access.conversation.kind !== 'group') throw new BadRequestException('Chỉ thêm được người vào nhóm.');
      const current = await store.activeMembers(db, id);
      if (current.length + requested.length > CHAT_MAX_GROUP_MEMBERS) throw new BadRequestException(`Nhóm tối đa ${CHAT_MAX_GROUP_MEMBERS} người.`);
      const users = await store.activeUsers(db, requested);
      // Nhóm bật "duyệt thành viên mới": thành viên thường chỉ gửi được yêu cầu chờ trưởng/phó nhóm duyệt.
      const activeIds = new Set(current.map((m) => m.userId.toLowerCase()));
      const fresh = users.map((u) => u.id).filter((userId) => !activeIds.has(userId.toLowerCase()));
      if (fresh.length > 0 && (await this.groups.queueIfApprovalNeeded(db, principal, access, fresh))) return;
      const added = await store.addMembers(db, id, users.map((u) => u.id));
      if (added.length === 0) return;
      await this.systemMessage(db, principal, id, { type: 'members.added', userIds: added });
      await this.signal(db, principal, id, null, 'members.changed', 'members', [...current.map((m) => m.userId), ...added]);
    });
    return this.conversation(principal, id);
  }

  async removeMember(principal: TenantUserPrincipal, conversationId: string, userId: string): Promise<ChatConversationView> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const target = uuid(userId, 'Thành viên');
    if (target === principal.userId.toLowerCase()) throw new BadRequestException('Dùng "Rời nhóm" để tự rời khỏi nhóm.');
    await this.databases.transaction(principal.tenantId, async (db) => {
      const access = await this.requireAccess(db, principal, id, true);
      if (access.conversation.kind !== 'group') throw new BadRequestException('Chỉ mời được người ra khỏi nhóm.');
      this.groups.assertMayRemove(access.member, await store.membershipOf(db, id, target));
      const before = await store.activeMembers(db, id);
      if (!(await store.setMemberLeft(db, id, target))) throw new NotFoundException('Người này không còn trong nhóm.');
      await this.systemMessage(db, principal, id, { type: 'member.removed', userId: target });
      await this.signal(db, principal, id, null, 'members.changed', 'members', before.map((m) => m.userId));
    });
    return this.conversation(principal, id);
  }

  /**
   * Rời nhóm; trưởng nhóm rời thì phó nhóm (hoặc người vào nhóm sớm nhất) còn lại làm trưởng nhóm.
   * `silent` = "Rời nhóm trong im lặng" (như Zalo): tin "đã rời nhóm" chỉ trưởng/phó nhóm (sau khi kế nhiệm) thấy, thành viên khác không
   * thấy tin nào và nhóm không nhảy lên đầu danh sách của ai; danh sách thành viên vẫn cập nhật như thường.
   */
  async leave(principal: TenantUserPrincipal, conversationId: string, options: { readonly silent?: unknown } = {}): Promise<void> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const silent = options.silent === true;
    await this.databases.transaction(principal.tenantId, async (db) => {
      const access = await this.requireAccess(db, principal, id, true);
      if (access.conversation.kind !== 'group') throw new BadRequestException('Chỉ rời được nhóm.');
      const before = await store.activeMembers(db, id);
      await store.setMemberLeft(db, id, principal.userId);
      const rest = before.filter((m) => m.userId.toLowerCase() !== principal.userId.toLowerCase());
      if (access.member?.role === 'owner' && rest.length > 0 && !rest.some((m) => m.role === 'owner')) {
        // Phó nhóm (vào nhóm sớm nhất) kế nhiệm trước; không có phó nhóm thì người vào nhóm sớm nhất.
        await store.setMemberRole(db, id, (rest.find((m) => m.role === 'deputy') ?? rest[0]).userId, 'owner');
      }
      if (silent) {
        const leaders = (await store.activeMembers(db, id)).filter((m) => m.role === 'owner' || m.role === 'deputy');
        // Không còn ai quản lý nhóm (rời người cuối) thì không cần tin.
        if (leaders.length > 0) {
          await this.systemMessage(
            db,
            principal,
            id,
            { type: 'member.left', silent: true, audience: leaders.map((m) => m.userId.toLowerCase()) } as ChatSystemEvent,
            { touchConversation: false },
          );
        }
      } else {
        await this.systemMessage(db, principal, id, { type: 'member.left' });
      }
      await this.signal(db, principal, id, null, 'members.changed', 'members', before.map((m) => m.userId));
    });
  }

  /**
   * "Xoá lịch sử trò chuyện" phía mình (như Zalo): chỉ đặt mốc cho người gọi, không xoá tin, người khác vẫn thấy đủ.
   * Từ đó với người này: trang tin, tin cuối, chưa đọc, nhắc tên và mục chia sẻ chỉ tính tin tạo sau mốc; cuộc vẫn
   * nằm trong danh sách. Không phát tín hiệu: tín hiệu `core.chat.changed` luôn bỏ chính người làm (cả ở realtime-api)
   * nên không tới được thiết bị khác của họ, còn phát cho cả cuộc thì lộ việc này cho người khác. Thiết bị khác thấy
   * khi tải lại danh sách hoặc mở lại cuộc.
   */
  async clearHistory(principal: TenantUserPrincipal, conversationId: string): Promise<void> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    await this.databases.transaction(principal.tenantId, async (db) => {
      // Khoá cuộc trò chuyện như lúc gửi tin: mốc xoá không chen giữa một tin đang ghi.
      const access = await this.requireAccess(db, principal, id, true);
      if (access.conversation.kind === 'company') await store.ensureMemberRow(db, id, principal.userId);
      await store.clearHistory(db, id, principal.userId);
    });
  }

  /**
   * "Xoá hội thoại" phía mình (như Zalo): xoá lịch sử như {@link clearHistory} và ẩn cuộc khỏi danh sách (bỏ ghim, bỏ
   * dấu chưa đọc). Không rời nhóm, người khác không bị ảnh hưởng. Có tin mới thì cuộc hiện lại, chỉ kèm các tin sau
   * mốc xoá. Phát `prefs.changed` cho chính người này để các thiết bị khác của họ làm mới danh sách.
   */
  async deleteConversation(principal: TenantUserPrincipal, conversationId: string): Promise<void> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    await this.databases.transaction(principal.tenantId, async (db) => {
      const access = await this.requireAccess(db, principal, id, true);
      if (!(await this.prefsReady(db, principal.tenantId))) throw prefsUnavailable();
      if (access.conversation.kind === 'company') await store.ensureMemberRow(db, id, principal.userId);
      await store.deleteForMe(db, id, principal.userId);
      await this.signalSelf(db, principal, id);
    });
  }

  /* ---------------------------- Ảnh đại diện nhóm ---------------------------- */

  /**
   * Đặt ảnh đại diện nhóm. Thành viên nào cũng đặt được, như đổi tên nhóm. Ảnh lấy từ một trong hai nguồn:
   * - ảnh đã gửi trong chính nhóm (tin chưa thu hồi), của bất kỳ ai;
   * - ảnh chính người gọi vừa tải lên cho nhóm (POST attachments/uploads + complete) mà chưa gửi kèm tin nào.
   * Ảnh phải là PNG/JPEG/WebP/GIF thật (kiểm chữ ký đầu tệp trong kho) và không quá `CHAT_GROUP_AVATAR_MAX_BYTES`.
   * Ghi tin hệ thống `avatar.changed` và báo `conversation.updated` cho cả nhóm. Ảnh cũ nếu là ảnh tải riêng để làm
   * ảnh nhóm (không gắn tin) thì xoá khỏi bảng và kho; ảnh cũ lấy từ tin thì giữ nguyên.
   */
  async setGroupAvatar(principal: TenantUserPrincipal, conversationId: string, attachmentId: unknown): Promise<ChatConversationView> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const target = uuid(attachmentId, 'Ảnh đại diện');
    // Kiểm byte ảnh trước giao dịch: đọc tới 5 MB từ kho không nên giữ khoá cuộc trò chuyện.
    const pool = await this.databases.pool(principal.tenantId);
    const checked = await this.requireAccess(pool, principal, id);
    this.requireAvatarTarget(principal, checked.conversation.kind, 'đặt');
    const candidate = avatarCandidate(await store.findAttachment(pool, target), id, principal);
    if (checked.conversation.avatarAttachmentId !== target) await this.requireRealImage(candidate.storageKey);

    const removed = await this.databases.transaction(principal.tenantId, async (db) => {
      const access = await this.requireAccess(db, principal, id, true);
      this.requireAvatarTarget(principal, access.conversation.kind, 'đặt');
      await this.requireEditInfo(db, principal, access);
      avatarCandidate(await store.findAttachment(db, target), id, principal);
      const previous = access.conversation.avatarAttachmentId;
      if (previous === target) return [];
      try {
        await store.setGroupAvatar(db, id, target);
      } catch (error) {
        // Doanh nghiệp chưa chạy migration 0027 (ràng buộc cũ chỉ cho nhóm có ảnh): cuộc chung chưa đặt được ảnh.
        if (access.conversation.kind === 'company' && (error as { code?: string }).code === '23514') throw prefsUnavailable();
        throw error;
      }
      const keys = previous ? await store.dropDetachedAvatar(db, previous) : [];
      await this.systemMessage(db, principal, id, { type: 'avatar.changed' });
      await this.signalMembers(db, principal, access.conversation, null, 'conversation.updated');
      return keys;
    });
    if (removed.length > 0) await this.storage.deleteObjects(removed).catch(() => undefined);
    return this.conversation(principal, id);
  }

  /**
   * Ai được đặt/gỡ ảnh đại diện: nhóm thì mọi thành viên (như trước); cuộc chung toàn công ty chỉ người có quyền
   * `core.chat.company.manage`; chat 1-1 không có ảnh đại diện.
   */
  private requireAvatarTarget(principal: TenantUserPrincipal, kind: ConversationRecord['kind'], verb: 'đặt' | 'gỡ'): void {
    if (kind === 'company') return requireCompanyManage(principal, `${verb} ảnh đại diện`);
    if (kind !== 'group') throw new BadRequestException('Chỉ nhóm hoặc cuộc trò chuyện chung mới có ảnh đại diện.');
  }

  /** Gỡ ảnh đại diện nhóm (giao diện quay về chữ viết tắt). Chưa có ảnh thì không làm gì. */
  async removeGroupAvatar(principal: TenantUserPrincipal, conversationId: string): Promise<ChatConversationView> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const removed = await this.databases.transaction(principal.tenantId, async (db) => {
      const access = await this.requireAccess(db, principal, id, true);
      this.requireAvatarTarget(principal, access.conversation.kind, 'gỡ');
      await this.requireEditInfo(db, principal, access);
      const previous = access.conversation.avatarAttachmentId;
      if (!previous) return [];
      await store.setGroupAvatar(db, id, null);
      const keys = await store.dropDetachedAvatar(db, previous);
      await this.systemMessage(db, principal, id, { type: 'avatar.changed', removed: true });
      await this.signalMembers(db, principal, access.conversation, null, 'conversation.updated');
      return keys;
    });
    if (removed.length > 0) await this.storage.deleteObjects(removed).catch(() => undefined);
    return this.conversation(principal, id);
  }

  /**
   * Byte ảnh đại diện nhóm cho thành viên. Null khi nhóm chưa có ảnh, ảnh đã mất khỏi kho, hoặc tệp không phải ảnh
   * thật (chữ ký đầu tệp không khớp PNG/JPEG/WebP/GIF).
   */
  async groupAvatar(principal: TenantUserPrincipal, conversationId: string): Promise<ChatGroupAvatarContent | null> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const pool = await this.databases.pool(principal.tenantId);
    await this.requireAccess(pool, principal, id);
    const stored = await store.groupAvatar(pool, id);
    if (!stored) return null;
    let body: Uint8Array;
    try {
      body = (await this.storage.getObject(stored.storageKey, { maxBytes: CHAT_GROUP_AVATAR_MAX_BYTES })).body;
    } catch {
      return null;
    }
    const contentType = detectChatImage(body);
    return contentType ? { body, contentType, version: stored.version } : null;
  }

  /* --------------------------------- Tin nhắn --------------------------------- */

  async messages(
    principal: TenantUserPrincipal,
    conversationId: string,
    options: { readonly before?: string; readonly limit?: string | number } = {},
  ): Promise<ChatMessagePage> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const before = options.before ? uuid(options.before, 'Mốc phân trang') : null;
    const limit = pageLimit(options.limit, CHAT_PAGE_SIZE);
    const pool = await this.databases.pool(principal.tenantId);
    const access = await this.requireAccess(pool, principal, id);
    const clearedAt = access.member?.clearedAt ?? null;
    const viewer = await this.viewerOf(pool, principal);
    const [page, members, views, pins] = await Promise.all([
      store.listMessages(pool, id, before, limit, clearedAt, principal.userId, viewer.actions),
      store.memberWatermarks(pool, id, access.conversation.kind, { viewerId: principal.userId, hideReceipts: await this.settingsReady(pool, principal.tenantId) }),
      store.listConversations(pool, principal.userId, id, { hides: viewer.actions }),
      // Tin ghim chỉ cần ở trang mới nhất (trang cũ hơn chỉ là cuộn lại quá khứ).
      before ? Promise.resolve(undefined) : store.listPins(pool, id, clearedAt, viewer),
    ]);
    if (!views[0]) throw new NotFoundException('Không tìm thấy cuộc trò chuyện.');
    return { conversation: withManage(principal, views[0]), messages: page.messages, hasMore: page.hasMore, members, ...(pins ? { pins } : {}) };
  }

  /**
   * Tìm tin chữ trong MỘT cuộc theo nội dung, mới → cũ (không phân biệt hoa thường); trang kế bằng `before` = id tin cuối
   * danh sách. Chỉ thành viên (hoặc mọi người với cuộc chung) tìm được; tin trước mốc "Xoá lịch sử" của người xem và tin đã
   * thu hồi không có trong kết quả.
   */
  async searchMessages(
    principal: TenantUserPrincipal,
    conversationId: string,
    options: { readonly q?: unknown; readonly before?: string } = {},
  ): Promise<ChatMessageSearchPage> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const query = typeof options.q === 'string' ? options.q.trim() : '';
    if (!query) throw new BadRequestException('Nhập từ khoá cần tìm.');
    if (query.length > CHAT_SEARCH_MAX_LENGTH) throw new BadRequestException(`Từ khoá tìm kiếm tối đa ${CHAT_SEARCH_MAX_LENGTH} ký tự.`);
    // Postgres không nhận byte NUL trong chuỗi, nên chặn ở đây thay vì để thành lỗi 500.
    if (query.includes('\u0000')) throw new BadRequestException('Từ khoá tìm kiếm chứa ký tự không hợp lệ.');
    const before = options.before ? uuid(options.before, 'Mốc phân trang') : null;
    const pool = await this.databases.pool(principal.tenantId);
    const access = await this.requireAccess(pool, principal, id);
    return store.searchMessages(pool, id, query, before, CHAT_SEARCH_PAGE_SIZE, access.member?.clearedAt ?? null, await this.viewerOf(pool, principal));
  }

  /**
   * Tìm tin chữ trên mọi cuộc mình đang tham gia (ô tìm của danh sách chat, như Zalo): không phân biệt hoa thường và dấu. Câu tìm ngắn hơn
   * `CHAT_GLOBAL_SEARCH_MIN_LENGTH` trả trang rỗng.
   */
  async searchAllMessages(
    principal: TenantUserPrincipal,
    options: { readonly q?: unknown; readonly before?: unknown; readonly limit?: unknown } = {},
  ): Promise<ChatGlobalMessageSearchPage> {
    const query = globalSearchQuery(options.q);
    if (query === null) return { hits: [], hasMore: false, nextBefore: null };
    const before = typeof options.before === 'string' && options.before ? uuid(options.before, 'Mốc phân trang') : null;
    const pool = await this.databases.pool(principal.tenantId);
    const page = await store.searchAllMessages(pool, await this.viewerOf(pool, principal), query, before, globalSearchLimit(options.limit));
    const last = page.hits[page.hits.length - 1];
    return { hits: page.hits, hasMore: page.hasMore, nextBefore: page.hasMore && last ? last.message.id : null };
  }

  /** Tìm tệp đã gửi theo tên trên mọi cuộc mình đang tham gia (không phân biệt hoa thường và dấu), mới → cũ. */
  async searchAllFiles(principal: TenantUserPrincipal, options: { readonly q?: unknown; readonly limit?: unknown } = {}): Promise<ChatGlobalFileSearchPage> {
    const query = globalSearchQuery(options.q);
    if (query === null) return { hits: [], hasMore: false };
    const pool = await this.databases.pool(principal.tenantId);
    return store.searchAllFiles(pool, await this.viewerOf(pool, principal), query, globalSearchLimit(options.limit), CHAT_FILE_SEARCH_SCAN);
  }

  /** "Nhóm của tôi (N)": mọi nhóm mình đang tham gia, kể cả nhóm đã "Ẩn trò chuyện". */
  async myGroups(principal: TenantUserPrincipal): Promise<ChatMyGroupsResponse> {
    const pool = await this.databases.pool(principal.tenantId);
    const result = await store.listMyGroups(pool, principal.userId, { hides: await this.actionsReady(pool, principal.tenantId) });
    return { groups: result.groups.map((view) => withManage(principal, view)), hiddenIds: result.hiddenIds };
  }

  /** Ghim một tin (chữ, chưa thu hồi) ở đầu cuộc, tối đa `CHAT_MAX_PINS` tin; ghim lại tin đã ghim là không đổi gì. */
  async pinMessage(principal: TenantUserPrincipal, messageId: string): Promise<ChatPinList> {
    const id = uuid(messageId, 'Mã tin nhắn');
    const conversationId = await this.databases.transaction(principal.tenantId, async (db) => {
      const message = await store.findMessage(db, id);
      if (!message) throw new NotFoundException('Không tìm thấy tin nhắn.');
      // Khoá dòng cuộc trò chuyện: hai người cùng ghim không vượt số tin tối đa.
      const access = await this.requireAccess(db, principal, message.conversationId, true);
      if (message.isDeleted || message.kind !== 'text') throw new BadRequestException('Không ghim được tin này.');
      if (access.conversation.kind === 'group' && !mayPin(access.member?.role, await groupStore.readGroupSettings(db, access.conversation.id))) {
        throw new ForbiddenException('Trưởng nhóm chỉ cho phép trưởng nhóm và phó nhóm ghim tin nhắn.');
      }
      if (!(await store.hasPinsTable(db))) throw prefsUnavailable();
      const outcome = await store.pinMessage(db, message.conversationId, id, principal.userId, CHAT_MAX_PINS);
      if (outcome === 'full') throw new BadRequestException(`Chỉ ghim được tối đa ${CHAT_MAX_PINS} tin. Hãy bỏ ghim bớt một tin rồi thử lại.`);
      // Dùng lại tín hiệu `message.edited` để các thành viên khác tải lại cuộc (không thêm loại tín hiệu mới nên không phải
      // deploy realtime-api cùng lúc).
      if (outcome === 'pinned') await this.signalMembers(db, principal, access.conversation, id, 'message.edited');
      return message.conversationId;
    });
    return this.pinList(principal, conversationId);
  }

  /** Bỏ ghim một tin; thành viên nào của cuộc cũng bỏ được. Trả danh sách tin ghim còn lại. */
  async unpinMessage(principal: TenantUserPrincipal, messageId: string): Promise<ChatPinList> {
    const id = uuid(messageId, 'Mã tin nhắn');
    const conversationId = await this.databases.transaction(principal.tenantId, async (db) => {
      const message = await store.findMessage(db, id);
      if (!message) throw new NotFoundException('Không tìm thấy tin nhắn.');
      const access = await this.requireAccess(db, principal, message.conversationId, true);
      if ((await store.hasPinsTable(db)) && (await store.unpinMessage(db, id))) {
        await this.signalMembers(db, principal, access.conversation, id, 'message.edited');
      }
      return message.conversationId;
    });
    return this.pinList(principal, conversationId);
  }

  private async pinList(principal: TenantUserPrincipal, conversationId: string): Promise<ChatPinList> {
    const pool = await this.databases.pool(principal.tenantId);
    const access = await this.requireAccess(pool, principal, conversationId);
    return { pins: await store.listPins(pool, conversationId, access.member?.clearedAt ?? null, await this.viewerOf(pool, principal)) };
  }

  /**
   * Chuyển tiếp một tin (chữ và tệp) sang tối đa `CHAT_MAX_FORWARD_TARGETS` cuộc khác của người gọi. Mỗi cuộc đích nhận một
   * tin MỚI do người gọi gửi (qua đúng đường gửi tin: thông báo, tín hiệu, quyền thành viên); nhắc tên không chuyển theo, tệp
   * được sao chép trong kho sang cuộc đích nên thu hồi bản gốc không làm mất bản chuyển.
   */
  async forwardMessage(principal: TenantUserPrincipal, messageId: string, input: ForwardChatMessageRequest): Promise<ForwardChatMessageResponse> {
    const id = uuid(messageId, 'Mã tin nhắn');
    const targets = uuidList(input?.conversationIds, 'Cuộc trò chuyện đích');
    if (targets.length === 0) throw new BadRequestException('Chọn ít nhất một cuộc trò chuyện để chuyển tiếp.');
    if (targets.length > CHAT_MAX_FORWARD_TARGETS) throw new BadRequestException(`Chỉ chuyển tiếp được tới tối đa ${CHAT_MAX_FORWARD_TARGETS} cuộc cùng lúc.`);
    const pool = await this.databases.pool(principal.tenantId);
    const source = await store.loadMessageView(pool, id);
    if (!source || source.isDeleted || source.kind !== 'text') throw new NotFoundException('Không tìm thấy tin nhắn.');
    const sourceAccess = await this.requireAccess(pool, principal, source.conversationId);
    const cleared = sourceAccess.member?.clearedAt;
    if (cleared && source.createdAt <= cleared) throw new NotFoundException('Không tìm thấy tin nhắn.');
    // Kiểm quyền mọi cuộc đích TRƯỚC khi sao chép tệp hay gửi gì, để không chuyển dở dang.
    for (const target of targets) await this.requireAccess(pool, principal, target);
    const messages: ChatMessageView[] = [];
    for (const target of targets) {
      const attachmentIds = await this.copyAttachments(principal, source, target);
      const sent = await this.send(
        principal,
        target,
        source.sticker ? { body: '', sticker: source.sticker } : { body: source.body, mentions: [], attachmentIds },
      );
      messages.push(sent.message);
    }
    return { messages };
  }

  /**
   * Tệp của một tin cho cuộc đích (bản tải lên đã hoàn tất, chưa gắn tin); trả id các bản ghi mới. Bản ghi mới DÙNG CHUNG object với
   * tệp gốc (không sao chép trong kho): quyền xem vẫn theo bản ghi của cuộc đích, và object chỉ bị xoá khi không còn bản ghi nào trỏ tới
   * (thu hồi bản gốc không làm mất bản chuyển).
   */
  private async copyAttachments(principal: TenantUserPrincipal, source: ChatMessageView, targetConversationId: string): Promise<string[]> {
    if (source.attachments.length === 0) return [];
    const pool = await this.databases.pool(principal.tenantId);
    const copied: string[] = [];
    for (const attachment of source.attachments) {
      const original = await store.findAttachment(pool, attachment.id);
      if (!original || !original.completed || original.messageDeleted) throw new NotFoundException('Tệp đính kèm không còn để chuyển tiếp.');
      const newId = this.newId();
      if (!(await this.storageFeatures(pool, principal.tenantId)).contentHash) {
        // Tenant chưa chạy migration 0086 (`storage_key` còn UNIQUE): sao chép object như trước.
        if (!this.storage.copyObject) throw new ServiceUnavailableException('Chưa chuyển tiếp được tệp đính kèm trên hệ thống này.');
        const storageKey = `tenants/${principal.tenantId}/core/chat/${targetConversationId}/${newId}/${storageName(original.fileName, (await messageCipher(pool)).encrypting)}`;
        await this.storage.copyObject({ from: original.storageKey, to: storageKey });
        await store.insertAttachment(pool, {
          id: newId,
          conversationId: targetConversationId,
          uploadedBy: principal.userId,
          fileName: original.fileName,
          contentType: original.contentType,
          sizeBytes: original.sizeBytes,
          storageKey,
          isImage: original.isImage,
        });
        await store.completeAttachment(pool, newId);
        copied.push(newId);
        continue;
      }
      const shared = await this.databases.transaction(principal.tenantId, async (db) =>
        store.shareAttachment(db, { sourceId: original.id, id: newId, conversationId: targetConversationId, uploadedBy: principal.userId }),
      );
      if (!shared) throw new NotFoundException('Tệp đính kèm không còn để chuyển tiếp.');
      copied.push(newId);
    }
    return copied;
  }

  /**
   * Mục chia sẻ trong "Thông tin hội thoại", mới đến cũ: `media` (ảnh, video), `file` (tệp khác), `link` (liên kết
   * http(s) trong tin chữ). Phân trang theo khoá `<messageId>:<index>` của mục cuối trang trước; `after` (chỉ ảnh/video và tệp)
   * đi ngược lại: các mục mới hơn mốc, cũ đến mới (để màn xem ảnh duyệt cả hai chiều). Bỏ tin đã thu hồi và
   * tin trước mốc "Xoá lịch sử trò chuyện" của người xem.
   */
  async shared(
    principal: TenantUserPrincipal,
    conversationId: string,
    options: { readonly kind?: unknown; readonly before?: string; readonly after?: string; readonly limit?: string | number } = {},
  ): Promise<ChatSharedPage> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const kind = sharedKind(options.kind);
    const before = options.before ? sharedCursor(options.before) : null;
    const after = options.after ? sharedCursor(options.after) : null;
    if (before && after) throw new BadRequestException('Chỉ chọn một mốc phân trang: trước hoặc sau.');
    if (after && kind === 'link') throw new BadRequestException('Liên kết chỉ phân trang từ mới đến cũ.');
    const limit = pageLimit(options.limit, CHAT_SHARED_PAGE_SIZE);
    const pool = await this.databases.pool(principal.tenantId);
    const access = await this.requireAccess(pool, principal, id);
    const clearedAt = access.member?.clearedAt ?? null;
    // Tệp/liên kết của tin người xem đã "Xoá chỉ ở phía tôi" không hiện với riêng họ.
    const hiddenFor = (await this.actionsReady(pool, principal.tenantId)) ? principal.userId : null;
    if (kind === 'link') return this.sharedLinks(pool, principal.tenantId, id, clearedAt, before, limit, hiddenFor);
    const page = await store.listSharedAttachments(pool, { conversationId: id, media: kind === 'media', clearedAt, before, after, limit, hiddenFor });
    const lastKey = page.hasMore ? (page.items[page.items.length - 1]?.key ?? null) : null;
    // `after`: trang cũ đến mới, mốc kế tiếp là `nextAfter`; ngược lại mới đến cũ với `nextBefore`.
    return after
      ? { items: page.items, hasMore: page.hasMore, nextBefore: null, nextAfter: lastKey }
      : { items: page.items, hasMore: page.hasMore, nextBefore: lastKey };
  }

  /* ------------------------ Thao tác tin theo từng người (migration 0095) ------------------------ */

  /**
   * "Xoá chỉ ở phía tôi" (như Zalo): tin biến mất với riêng người gọi trên mọi thiết bị (trang tin, tìm kiếm, tin ghim, mục chia sẻ, chưa đọc,
   * tin cuối ở danh sách cuộc); người khác vẫn thấy đủ. Được với mọi tin người gọi đang thấy (của mình hay người khác, cả tin đã thu hồi, tin hệ
   * thống); gọi lại không đổi gì. Tin đã lưu thì bỏ lưu luôn. Phát `prefs.changed` cho chính người gọi. Chưa có bảng (migration 0095): 503.
   */
  async hideMessage(principal: TenantUserPrincipal, messageId: string): Promise<void> {
    const id = uuid(messageId, 'Mã tin nhắn');
    await this.databases.transaction(principal.tenantId, async (db) => {
      if (!(await this.actionsReady(db, principal.tenantId))) throw prefsUnavailable();
      const { message } = await this.visibleMessage(db, principal, id, { ignoreHidden: true });
      if (await store.hideMessage(db, { userId: principal.userId, messageId: id, conversationId: message.conversationId })) {
        await this.signalSelf(db, principal, message.conversationId);
      }
    });
  }

  /**
   * "Lưu tin nhắn" (`on`) / bỏ lưu, chỉ của riêng người gọi. Lưu: tin chữ (kể cả kèm tệp, nhãn dán, vị trí) người gọi đang thấy, chưa thu hồi (409),
   * tối đa `CHAT_SAVED_MESSAGES_MAX` tin mỗi người (409); lưu lại tin đã lưu giữ nguyên thời điểm. Bỏ lưu: chỉ cần còn vào được cuộc (bỏ được cả
   * tin đã thu hồi). Có đổi thì phát `prefs.changed` cho chính người gọi. Chưa có bảng (migration 0095): 503.
   */
  async saveMessage(principal: TenantUserPrincipal, messageId: string, on: boolean): Promise<ChatSaveMessageResponse> {
    const id = uuid(messageId, 'Mã tin nhắn');
    return this.databases.transaction(principal.tenantId, async (db) => {
      if (!(await this.actionsReady(db, principal.tenantId))) throw prefsUnavailable();
      if (!on) {
        const { message } = await this.messageAccess(db, principal, id);
        if (await store.unsaveMessage(db, principal.userId, id)) await this.signalSelf(db, principal, message.conversationId);
        return { messageId: id, saved: false, savedAt: null };
      }
      const { message } = await this.visibleMessage(db, principal, id);
      if (message.isDeleted) throw new ConflictException('Tin nhắn đã được thu hồi.');
      if (message.kind !== 'text') throw new BadRequestException('Không lưu được tin này.');
      const existing = await store.savedAtOf(db, principal.userId, id);
      if (existing) return { messageId: id, saved: true, savedAt: existing };
      if ((await store.countSavedMessages(db, principal.userId)) >= CHAT_SAVED_MESSAGES_MAX) {
        throw new ConflictException(`Bạn đã lưu tối đa ${CHAT_SAVED_MESSAGES_MAX} tin nhắn. Hãy bỏ lưu bớt tin cũ rồi thử lại.`);
      }
      const savedAt = await store.saveMessage(db, { userId: principal.userId, messageId: id, conversationId: message.conversationId });
      await this.signalSelf(db, principal, message.conversationId);
      return { messageId: id, saved: true, savedAt };
    });
  }

  /**
   * "Tin nhắn đã lưu" của người gọi, mới lưu trước (`conversationId`: chỉ một cuộc, phải vào được cuộc đó). Tin trả về giải mã như trang tin.
   * Tin đã thu hồi, tin trước mốc "Xoá lịch sử", tin ở cuộc đã rời không hiện. Chưa có bảng (migration 0095): trang rỗng.
   */
  async savedMessages(
    principal: TenantUserPrincipal,
    query: { readonly conversationId?: unknown; readonly before?: unknown; readonly limit?: unknown } = {},
  ): Promise<ChatSavedMessagePage> {
    const given = (value: unknown) => value !== undefined && value !== null && value !== '';
    const conversationId = given(query.conversationId) ? uuid(query.conversationId, 'Mã cuộc trò chuyện') : null;
    const before = given(query.before) ? savedCursor(query.before) : null;
    const limit = pageLimit(query.limit, CHAT_SAVED_PAGE_SIZE);
    const pool = await this.databases.pool(principal.tenantId);
    if (conversationId) await this.requireAccess(pool, principal, conversationId);
    if (!(await this.actionsReady(pool, principal.tenantId))) return { items: [], hasMore: false, nextBefore: null };
    const page = await store.listSavedMessages(pool, principal.userId, { conversationId, before, limit });
    const refs = await store.conversationRefs(pool, page.items.map((item) => item.conversationId), principal.userId);
    return {
      items: page.items.map((item) => {
        const ref = refs.get(item.conversationId);
        return {
          message: item.message,
          conversationId: item.conversationId,
          conversationKind: ref?.kind ?? 'direct',
          conversationTitle: ref?.title ?? null,
          peerUserId: ref?.peerUserId ?? null,
          savedAt: item.savedAt,
        };
      }),
      hasMore: page.hasMore,
      nextBefore: page.hasMore && page.last ? `${page.last.savedAt}_${page.last.messageId}` : null,
    };
  }

  /**
   * "Đánh dấu chưa đọc từ tin này": mốc đã đọc của CHÍNH người gọi lùi về ngay trước tin (chỉ lùi) và bật dấu "chưa đọc" của cuộc như
   * `PATCH conversations/:id { markedUnread: true }`; mở/đọc lại cuộc là hết. Trả số chưa đọc mới (tin của mình không tính). Phát `prefs.changed`
   * cho chính người gọi. Mốc đọc cũng là mốc "đã xem" người khác thấy, nên tin từ đó hiện lại "Đã nhận" với họ cho tới khi đọc lại.
   */
  async markUnreadFrom(principal: TenantUserPrincipal, messageId: string): Promise<ChatMarkUnreadResponse> {
    const id = uuid(messageId, 'Mã tin nhắn');
    const conversationId = await this.databases.transaction(principal.tenantId, async (db) => {
      const { message, access } = await this.visibleMessage(db, principal, id);
      if (!(await this.prefsReady(db, principal.tenantId))) throw prefsUnavailable();
      if (access.conversation.kind === 'company') await store.ensureMemberRow(db, message.conversationId, principal.userId);
      await store.markUnreadFrom(db, message.conversationId, principal.userId, id);
      await this.signalSelf(db, principal, message.conversationId);
      return message.conversationId;
    });
    const pool = await this.databases.pool(principal.tenantId);
    const [view] = await store.listConversations(pool, principal.userId, conversationId, { hides: await this.actionsReady(pool, principal.tenantId) });
    return { conversationId, unreadCount: view?.unreadCount ?? 0 };
  }

  /** Tin có thật và người gọi vào được cuộc của nó; không thì 404 cùng một câu (không lộ tin có tồn tại hay không). */
  private async messageAccess(db: ChatDb, principal: TenantUserPrincipal, messageId: string): Promise<{ message: store.MessageRecord; access: Access }> {
    const message = await store.findMessage(db, messageId);
    if (!message) throw new NotFoundException('Không tìm thấy tin nhắn.');
    try {
      return { message, access: await this.requireAccess(db, principal, message.conversationId) };
    } catch (error) {
      if (error instanceof NotFoundException) throw new NotFoundException('Không tìm thấy tin nhắn.');
      throw error;
    }
  }

  /**
   * Tin người gọi đang THẤY: như {@link messageAccess}, thêm đúng `audience`, sau mốc "Xoá lịch sử" của mình và (trừ khi `ignoreHidden`) chưa bị
   * mình "Xoá chỉ ở phía tôi". Không thấy: 404.
   */
  private async visibleMessage(
    db: ChatDb,
    principal: TenantUserPrincipal,
    messageId: string,
    options: { readonly ignoreHidden?: boolean } = {},
  ): Promise<{ message: store.MessageRecord; access: Access }> {
    const found = await this.messageAccess(db, principal, messageId);
    const viewer = options.ignoreHidden ? { userId: principal.userId, actions: false } : await this.viewerOf(db, principal);
    if (!(await store.isMessageVisible(db, messageId, viewer, found.access.member?.clearedAt ?? null))) throw new NotFoundException('Không tìm thấy tin nhắn.');
    return found;
  }

  /* ------------------------------ Cài đặt chat của người dùng ------------------------------ */

  /** Cài đặt của chính người gọi (bảng chưa có thì mặc định: không ẩn). */
  async getSettings(principal: TenantUserPrincipal): Promise<ChatSettings> {
    const pool = await this.databases.pool(principal.tenantId);
    if (!(await this.settingsReady(pool, principal.tenantId))) return { hideReadReceipts: false, hidePresence: false };
    return store.readUserSettings(pool, principal.userId);
  }

  /**
   * Đổi cài đặt của chính người gọi (id lấy từ phiên, không nhận từ client). Chỉ đổi trường được gửi (bản app cũ chỉ gửi `hideReadReceipts`). Phát `prefs.changed`
   * cho các thiết bị khác của họ; đổi "Ẩn trạng thái hoạt động" thì phát thêm `core.presence.privacy-changed` để realtime-api báo đồng nghiệp. Chưa có bảng
   * (migration 0049) thì 503 như các tuỳ chọn khác; chưa có cột của 0094 mà đổi trạng thái hoạt động: 503.
   */
  async updateSettings(principal: TenantUserPrincipal, input: UpdateChatSettingsRequest): Promise<ChatSettings> {
    const receipts = input?.hideReadReceipts;
    const presence = input?.hidePresence;
    if ((receipts !== undefined && typeof receipts !== 'boolean') || (presence !== undefined && typeof presence !== 'boolean') || (receipts === undefined && presence === undefined)) {
      throw new BadRequestException('Cài đặt không hợp lệ.');
    }
    return this.databases.transaction(principal.tenantId, async (db) => {
      if (!(await this.settingsReady(db, principal.tenantId))) throw prefsUnavailable();
      const withPresence = await store.hasHidePresenceColumn(db);
      if (presence !== undefined && !withPresence) throw prefsUnavailable();
      // Khoá dòng của người này (nếu có) để hai thiết bị đổi cùng lúc không ghi đè nhau.
      await db.query(`SELECT 1 FROM chat_schema.user_settings WHERE user_id = $1 FOR UPDATE`, [principal.userId]);
      const current = await store.readUserSettings(db, principal.userId);
      const next: ChatSettings = { hideReadReceipts: receipts ?? current.hideReadReceipts, hidePresence: presence ?? current.hidePresence };
      await store.writeUserSettings(db, principal.userId, next, withPresence);
      // Đồng bộ các thiết bị khác của chính người này: cài đặt không thuộc cuộc nào (như tên gợi nhớ) nên dùng mã mốc cố định.
      await this.signalSelf(db, principal, CHAT_SELF_SIGNAL_CONVERSATION_ID);
      if (next.hidePresence !== current.hidePresence) await writePresencePrivacyChanged(db, principal.tenantId, principal.userId, next.hidePresence, this.newId);
      return next;
    });
  }

  /** Người đã bật "Ẩn trạng thái hoạt động" của một doanh nghiệp (realtime-api đọc cùng luật ở `PostgresPresenceHidden`). */
  async presenceHiddenUserIds(tenantId: string): Promise<string[]> {
    return store.presenceHiddenUserIds(await this.databases.pool(tenantId));
  }

  /** Người dùng đã xem tới tin `messageId` (giao diện gọi khi cuộc đang mở và cửa sổ đang hiện). */
  async markRead(principal: TenantUserPrincipal, conversationId: string, messageId: unknown): Promise<ChatConversationView> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const target = uuid(messageId, 'Mã tin nhắn');
    await this.databases.transaction(principal.tenantId, async (db) => {
      const access = await this.requireAccess(db, principal, id);
      if (access.conversation.kind === 'company') await store.ensureMemberRow(db, id, principal.userId);
      const moved = await store.markRead(db, id, principal.userId, target);
      // Gỡ thông báo đẩy của cuộc này trên điện thoại của chính người đọc (đã đọc ở máy khác).
      if (moved) await writeConversationReadEvent(db, principal.tenantId, { userId: principal.userId, conversationIds: [id], readThroughMessageId: target }, this.newId);
      // Mở/đọc cuộc: bỏ dấu "chưa đọc" đánh tay và hiện lại nếu đang ẩn; thiết bị khác của người này làm mới theo.
      if ((await this.prefsReady(db, principal.tenantId)) && (await store.resetOpenState(db, id, principal.userId))) {
        await this.signalSelf(db, principal, id);
      }
      if (!moved || access.conversation.kind === 'company') return;
      // Người đã bật "Ẩn trạng thái đã xem": không báo "đã xem" cho người khác (mốc đọc cũng không lộ qua API).
      if (await this.hidesReceipts(db, principal.tenantId, principal.userId)) return;
      const members = await store.activeMembers(db, id);
      if (members.length > CHAT_RECEIPT_SIGNAL_MAX_MEMBERS) return;
      await this.signal(db, principal, id, target, 'read', 'members', members.map((m) => m.userId));
    });
    return this.conversation(principal, id);
  }

  /**
   * "Đánh dấu đã đọc tất cả": đọc tới tin mới nhất ở mọi cuộc của CHÍNH người gọi (userId lấy từ phiên, không nhận từ client) và gỡ dấu "chưa
   * đọc" đánh tay, bằng các câu lệnh theo lô trong MỘT giao dịch. Chỉ MỘT tín hiệu `prefs.changed` cho các thiết bị khác của họ; tín hiệu
   * "đã xem" cho người gửi chỉ báo ở các cuộc nhỏ (tối đa `READ_ALL_RECEIPT_MAX_CONVERSATIONS` cuộc, mỗi cuộc không quá
   * `READ_ALL_RECEIPT_MAX_MEMBERS` người), các cuộc lớn tự cập nhật khi người gửi mở lại. Bấm lại trong vài giây thì trả 0 (không làm gì).
   */
  async markAllRead(principal: TenantUserPrincipal): Promise<ChatReadAllResponse> {
    const key = `${principal.tenantId}:${principal.userId.toLowerCase()}`;
    const nowMs = this.now().getTime();
    const last = this.readAllAt.get(key);
    if (last !== undefined && nowMs - last < READ_ALL_MIN_INTERVAL_MS) return { count: 0 };
    if (this.readAllAt.size >= SEND_WINDOWS_MAX_ENTRIES) {
      for (const [entryKey, at] of this.readAllAt) if (nowMs - at >= READ_ALL_MIN_INTERVAL_MS) this.readAllAt.delete(entryKey);
    }
    this.readAllAt.set(key, nowMs);
    const count = await this.databases.transaction(principal.tenantId, async (db) => {
      const items = await store.markAllRead(db, principal.userId, await this.prefsReady(db, principal.tenantId));
      const first = items[0];
      if (!first) return 0;
      await this.signalSelf(db, principal, first.conversationId);
      // Gỡ thông báo đẩy trên điện thoại của chính người đọc: một sự kiện, cắt ở CHAT_CONVERSATION_READ_MAX_CONVERSATIONS cuộc.
      await writeConversationReadEvent(db, principal.tenantId, { userId: principal.userId, conversationIds: items.map((item) => item.conversationId) }, this.newId);
      const small = (await this.hidesReceipts(db, principal.tenantId, principal.userId))
        ? []
        : items.filter((item) => item.kind !== 'company').slice(0, READ_ALL_RECEIPT_MAX_CONVERSATIONS);
      const ids = small.map((item) => item.conversationId);
      const [membersOf, latest] = await Promise.all([store.activeMemberIdsOf(db, ids), store.latestMessageIds(db, ids)]);
      const signals = ids.flatMap((id) => {
        const members = membersOf.get(id) ?? [];
        const messageId = latest.get(id);
        if (!messageId || members.length === 0 || members.length > READ_ALL_RECEIPT_MAX_MEMBERS) return [];
        return [{ conversationId: id, messageId, change: 'read' as const, audience: 'members' as const, recipientUserIds: members }];
      });
      await writeChatSignals(db, principal.tenantId, principal.userId, signals, this.newId);
      return items.filter((item) => item.visible).length;
    });
    return { count };
  }

  async send(principal: TenantUserPrincipal, conversationId: string, input: SendChatMessageRequest): Promise<SendChatMessageResponse> {
    this.throttleSend(principal.tenantId, principal.userId);
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    // Tin vị trí: kiểm toạ độ trước; chữ dự phòng (cho bản app cũ) tự dựng nếu người gửi không nhập gì.
    const sharedLocation = input?.location ? buildStoredLocation(input.location, this.now()) : null;
    // Tin nhãn dán: id phải nằm trong danh sách của contracts-chat; chữ dự phòng cho bản app cũ; không kèm tệp hay vị trí.
    const stickerId = cleanSticker(input?.sticker);
    if (stickerId && input?.location) throw new BadRequestException('Tin nhãn dán không kèm vị trí.');
    const typedBody = stickerId ? '' : cleanBody(input?.body);
    const body = stickerId
      ? CHAT_STICKER_FALLBACK_BODY
      : sharedLocation
        ? [typedBody, locationFallbackBody({ lat: sharedLocation.stored.lat, lng: sharedLocation.stored.lng, label: sharedLocation.stored.label, live: sharedLocation.live })].filter(Boolean).join('\n')
        : typedBody;
    const attachmentIds = uuidList(input?.attachmentIds, 'Tệp đính kèm');
    if (stickerId && attachmentIds.length > 0) throw new BadRequestException('Tin nhãn dán không kèm tệp đính kèm.');
    if (!body && attachmentIds.length === 0) throw new BadRequestException('Nhập nội dung tin nhắn.');
    if (attachmentIds.length > CHAT_MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new BadRequestException(`Mỗi tin gửi kèm tối đa ${CHAT_MAX_ATTACHMENTS_PER_MESSAGE} tệp.`);
    }
    const requestedMentions = uuidList(input?.mentions, 'Người được nhắc');
    const replyToId = input?.replyToId ? uuid(input.replyToId, 'Tin được trả lời') : null;
    // Trả lời đúng một ảnh/tệp của tin gốc (một ảnh trong album): chỉ có nghĩa khi có tin được trả lời.
    const replyToAttachmentId = input?.replyToAttachmentId ? uuid(input.replyToAttachmentId, 'Ảnh được trả lời') : null;
    if (replyToAttachmentId && !replyToId) throw new BadRequestException('Chọn ảnh để trả lời thì phải kèm tin chứa ảnh đó.');
    const clientId = typeof input?.clientId === 'string' && input.clientId.trim() ? input.clientId.trim().slice(0, 64) : null;

    const outcome = await this.databases.transaction(principal.tenantId, async (db) => {
      const access = await this.requireAccess(db, principal, id, true);
      if (access.conversation.kind === 'group' && access.member?.role === 'member') {
        if (!mayPost(access.member.role, await groupStore.readGroupSettings(db, id))) {
          throw new ForbiddenException('Trưởng nhóm đã tắt quyền gửi tin của thành viên: chỉ trưởng nhóm và phó nhóm được gửi tin.');
        }
      }
      const features = await this.storageFeatures(db, principal.tenantId);
      // Chống gửi trùng: doanh nghiệp đã chạy migration 0029 dùng bảng khoá tạm (tin mới ghi client_id = NULL); chưa chạy thì dùng cột
      // `client_id` + chỉ mục duy nhất như cũ. Tin cũ gửi bằng cột `client_id` vẫn được nhận ra trong cửa sổ 2 ngày.
      let newMessageId: string | undefined;
      if (clientId) {
        const legacy = await store.findByClientId(db, id, principal.userId, clientId, features.clientKeys);
        if (legacy) return { messageId: legacy, droppedMentions: [] as string[] };
        if (features.clientKeys) {
          newMessageId = this.newId();
          const duplicate = await store.reserveClientKey(db, { conversationId: id, senderId: principal.userId, clientId, messageId: newMessageId });
          if (duplicate) return { messageId: duplicate, droppedMentions: [] as string[] };
        }
      }
      // Chia sẻ trực tiếp gửi tín hiệu cho cả cuộc mỗi vài giây: không cho ở cuộc chung toàn công ty (hàng trăm người).
      if (sharedLocation?.live && access.conversation.kind === 'company') {
        throw new BadRequestException('Chia sẻ vị trí trực tiếp chỉ dùng trong chat 1-1 hoặc nhóm, không dùng ở cuộc chung toàn công ty.');
      }
      let replyFile: string | null = null;
      if (replyToId) {
        const parent = await store.findMessage(db, replyToId);
        if (!parent || parent.conversationId !== id || parent.kind !== 'text') throw new BadRequestException('Tin được trả lời không còn trong cuộc trò chuyện.');
        // Ảnh được chọn phải là tệp của CHÍNH tin được trả lời. Tin gốc vừa bị thu hồi (tệp đã xoá) thì bỏ qua, trích dẫn hiện "đã thu hồi".
        if (replyToAttachmentId && !parent.isDeleted) {
          const file = await store.findAttachment(db, replyToAttachmentId);
          if (!file || file.messageId !== replyToId) throw new BadRequestException('Ảnh được trả lời không thuộc tin được trả lời.');
          replyFile = replyToAttachmentId;
        }
      }
      const { kept, dropped, all } = await this.filterMentions(db, access.conversation, requestedMentions, body);
      // @all: MỌI thành viên (cuộc chung: mọi người đang hoạt động), kể cả người đã tắt thông báo, như `@tên` đích danh.
      const allRecipients = all ? await store.pushRecipients(db, access.conversation, principal.userId, [], true) : [];
      const mentionedNow = [...new Set([...kept, ...allRecipients])];
      const created = await store.insertMessage(db, {
        conversationId: id,
        senderId: principal.userId,
        kind: 'text',
        body,
        mentions: all ? [...kept, CHAT_MENTION_ALL_ID] : kept,
        replyToId,
        clientId: features.clientKeys ? null : clientId,
        systemEvent: null,
        ...(newMessageId ? { id: newMessageId } : {}),
        ...(features.hasLink ? { hasLink: store.bodyHasLink(body) } : {}),
        ...(sharedLocation ? { locationMeta: sharedLocation.stored } : {}),
        ...(stickerId ? { stickerId } : {}),
        // Tenant chưa chạy migration 0069: không lưu được ảnh đã chọn, trích dẫn lấy ảnh đầu (tin vẫn gửi được).
        ...(replyFile && features.replyAttachment ? { replyToAttachmentId: replyFile } : {}),
      });
      if (sharedLocation?.live) await insertFirstPoint(db, created.id, sharedLocation.stored);
      const attached = await store.attachToMessage(db, { messageId: created.id, conversationId: id, uploadedBy: principal.userId, attachmentIds });
      if (attached !== attachmentIds.length) throw new BadRequestException('Có tệp đính kèm chưa tải lên xong hoặc không thuộc cuộc trò chuyện này.');
      if (access.conversation.kind === 'company') await store.ensureMemberRow(db, id, principal.userId);
      await store.markOwnMessage(db, id, principal.userId, created.createdAt);
      // Gửi tin vào cuộc đang ẩn thì hiện lại cho người gửi.
      if ((await this.prefsReady(db, principal.tenantId)) && (await store.resetOpenState(db, id, principal.userId))) {
        await this.signalSelf(db, principal, id);
      }
      await this.signalMembers(db, principal, access.conversation, created.id, 'message.created');
      const attachments = await db.query<{ n: string; images: string }>(
        `SELECT count(*) AS n, count(*) FILTER (WHERE is_image) AS images FROM chat_schema.attachments WHERE message_id = $1`,
        [created.id],
      );
      await writeMessageEvent(
        db,
        principal.tenantId,
        {
          conversationId: id,
          conversationKind: access.conversation.kind,
          conversationTitle: access.conversation.kind === 'direct' ? null : access.conversation.title,
          messageId: created.id,
          actorUserId: principal.userId,
          actorName: principal.displayName,
          excerpt: store.excerptOf(body),
          attachmentCount: Number(attachments.rows[0]?.n ?? 0),
          hasImage: Number(attachments.rows[0]?.images ?? 0) > 0,
          mentionedUserIds: mentionedNow,
          recipientUserIds: await store.pushRecipients(db, access.conversation, principal.userId, mentionedNow),
          // Người tắt thông báo: không báo nhưng vẫn tăng số trên biểu tượng app (gói im lặng chỉ đổi số).
          silentUserIds: await store.mutedRecipients(db, access.conversation, principal.userId, mentionedNow),
        },
        this.newId,
      );
      if (mentionedNow.length > 0) {
        await writeMentionEvent(
          db,
          {
            tenantId: principal.tenantId,
            conversationId: id,
            messageId: created.id,
            mentionedUserIds: mentionedNow,
            actorUserId: principal.userId,
            actorName: principal.displayName,
            conversationTitle: access.conversation.kind === 'direct' ? null : access.conversation.title,
            excerpt: store.excerptOf(body) || 'Đã gửi tệp đính kèm.',
            mentionAll: all,
          },
          this.newId,
        );
      }
      return { messageId: created.id, droppedMentions: dropped };
    });
    void this.pruneClientKeys(principal.tenantId);
    const message = await this.loadMessage(principal, outcome.messageId);
    return { message, droppedMentions: outcome.droppedMentions };
  }

  async edit(principal: TenantUserPrincipal, messageId: string, input: UpdateChatMessageRequest): Promise<ChatMessageView> {
    const id = uuid(messageId, 'Mã tin nhắn');
    const body = cleanBody(input?.body);
    const requestedMentions = uuidList(input?.mentions, 'Người được nhắc');
    await this.databases.transaction(principal.tenantId, async (db) => {
      const message = await this.ownMessage(db, principal, id);
      if (await store.isStickerMessage(db, id)) throw new ConflictException('Nhãn dán không sửa được. Hãy thu hồi và gửi lại.');
      if ((await lockLocationMessage(db, id))?.stored) throw new ConflictException('Tin chia sẻ vị trí không sửa được. Hãy thu hồi và gửi lại.');
      const ageMinutes = (this.now().getTime() - Date.parse(message.createdAt)) / 60_000;
      if (ageMinutes > CHAT_EDIT_WINDOW_MINUTES) throw new ConflictException(`Chỉ sửa được tin trong ${CHAT_EDIT_WINDOW_MINUTES} phút sau khi gửi.`);
      const access = await this.requireAccess(db, principal, message.conversationId, true);
      const attachments = await db.query<{ n: string }>(`SELECT count(*) AS n FROM chat_schema.attachments WHERE message_id = $1`, [id]);
      if (!body && Number(attachments.rows[0]?.n ?? 0) === 0) throw new BadRequestException('Nhập nội dung tin nhắn.');
      const { kept, all } = await this.filterMentions(db, access.conversation, requestedMentions, body);
      const features = await this.storageFeatures(db, principal.tenantId);
      await store.updateMessageBody(db, id, body, all ? [...kept, CHAT_MENTION_ALL_ID] : kept, features.hasLink ? store.bodyHasLink(body) : undefined);
      await this.signalMembers(db, principal, access.conversation, id, 'message.edited');
      const before = message.mentions.map((m) => m.toLowerCase());
      const newlyNamed = kept.filter((userId) => !before.includes(userId));
      // Sửa tin thêm @all thì nhắc một lần; đã nhắc @all trước đó thì không bắn lại.
      const newlyAll = all && !before.includes(CHAT_MENTION_ALL_ID);
      const allRecipients = newlyAll ? await store.pushRecipients(db, access.conversation, principal.userId, [], true) : [];
      const newly = [...new Set([...newlyNamed, ...allRecipients])];
      if (newly.length > 0) {
        await writeMentionEvent(
          db,
          {
            tenantId: principal.tenantId,
            conversationId: message.conversationId,
            messageId: id,
            mentionedUserIds: newly,
            actorUserId: principal.userId,
            actorName: principal.displayName,
            conversationTitle: access.conversation.kind === 'direct' ? null : access.conversation.title,
            excerpt: store.excerptOf(body),
            mentionAll: newlyAll,
          },
          this.newId,
        );
      }
    });
    return this.loadMessage(principal, id);
  }

  /**
   * Thu hồi tin của chính mình (lúc nào cũng được): nội dung, tệp và cảm xúc bị xoá hẳn. Cùng giao dịch ghi
   * `core.chat.message.recalled` để thông báo "nhắc đến bạn" của tin này cũng bị gỡ nội dung.
   */
  async recall(principal: TenantUserPrincipal, messageId: string): Promise<ChatMessageView> {
    const id = uuid(messageId, 'Mã tin nhắn');
    const keys = await this.databases.transaction(principal.tenantId, async (db) => {
      const message = await this.ownMessage(db, principal, id);
      const access = await this.requireAccess(db, principal, message.conversationId, true);
      // Tính trước khi thu hồi (thu hồi xoá danh sách người được nhắc).
      const pushed = await store.pushRecipientsAt(db, access.conversation, principal.userId, message.mentions, message.createdAt);
      const removed = await store.recallMessage(db, id, (await this.storageFeatures(db, principal.tenantId)).hasLink);
      await this.signalMembers(db, principal, access.conversation, id, 'message.deleted');
      await writeMessageRecalledEvent(
        db,
        principal.tenantId,
        { messageId: id, conversationId: message.conversationId, actorUserId: principal.userId, recipientUserIds: pushed },
        this.newId,
      );
      return removed;
    });
    // Kèm bản PDF xem trước (nếu đã từng chuyển) của tệp bị thu hồi; khoá không có thì kho coi như đã xoá.
    if (keys.length > 0) await this.storage.deleteObjects([...keys, ...keys.map(officePreviewKey)]).catch(() => undefined);
    return this.loadMessage(principal, id);
  }

  async react(principal: TenantUserPrincipal, messageId: string, reaction: unknown): Promise<ChatMessageView> {
    const id = uuid(messageId, 'Mã tin nhắn');
    if (reaction !== null && !isChatReaction(reaction)) throw new BadRequestException('Cảm xúc không hợp lệ.');
    await this.databases.transaction(principal.tenantId, async (db) => {
      const message = await store.findMessage(db, id);
      if (!message) throw new NotFoundException('Không tìm thấy tin nhắn.');
      const access = await this.requireAccess(db, principal, message.conversationId);
      if (message.isDeleted || message.kind !== 'text') throw new BadRequestException('Không thả cảm xúc được cho tin này.');
      await store.setReaction(db, id, principal.userId, reaction);
      await this.signalMembers(db, principal, access.conversation, id, 'reaction.changed');
    });
    return this.loadMessage(principal, id);
  }

  /** Ai nhận "đang nhập": realtime-api hỏi bằng cookie của người gõ, nên người ngoài cuộc bị từ chối ở đây. */
  async typingRecipients(principal: TenantUserPrincipal, conversationId: string): Promise<ChatTypingRecipients> {
    const id = uuid(conversationId, 'Mã cuộc trò chuyện');
    const pool = await this.databases.pool(principal.tenantId);
    const access = await this.requireAccess(pool, principal, id);
    if (access.conversation.kind === 'company') return { audience: 'company' };
    const members = await store.activeMembers(pool, id);
    return {
      audience: 'members',
      userIds: members.map((m) => m.userId).filter((userId) => userId.toLowerCase() !== principal.userId.toLowerCase()),
    };
  }

  /* ------------------------------- Tệp đính kèm ------------------------------- */

  async initiateAttachment(principal: TenantUserPrincipal, input: InitiateChatAttachmentRequest): Promise<InitiateChatAttachmentResponse> {
    const conversationId = uuid(input?.conversationId, 'Mã cuộc trò chuyện');
    const fileName = safeFileName(input?.fileName);
    const contentType = typeof input?.contentType === 'string' ? input.contentType.toLowerCase().split(';')[0].trim() : '';
    if (!isChatAllowedType(contentType)) throw new BadRequestException('Loại tệp này không gửi được qua chat.');
    const sizeBytes = Number(input?.sizeBytes);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) throw new BadRequestException('Dung lượng tệp không hợp lệ.');
    const maxBytes = chatMaxAttachmentBytes();
    if (sizeBytes > maxBytes) {
      throw new BadRequestException(`Mỗi tệp tối đa ${Math.round(maxBytes / 1024 / 1024)} MB.`);
    }
    const attachmentId = this.newId();
    const encrypting = (await messageCipher(await this.databases.pool(principal.tenantId))).encrypting;
    const storageKey = `tenants/${principal.tenantId}/core/chat/${conversationId}/${attachmentId}/${storageName(fileName, encrypting)}`;
    const stale = await this.databases.transaction(principal.tenantId, async (db) => {
      await this.requireAccess(db, principal, conversationId);
      await store.insertAttachment(db, {
        id: attachmentId,
        conversationId,
        uploadedBy: principal.userId,
        fileName,
        contentType,
        sizeBytes,
        storageKey,
        isImage: isChatImageType(contentType),
      });
      return store.takeStaleUploads(db, principal.userId);
    });
    if (stale.length > 0) await this.storage.deleteObjects(stale).catch(() => undefined);
    const uploadUrl = await this.storage.createUploadUrl({ key: storageKey, contentType });
    return {
      attachment: { id: attachmentId, fileName, contentType, sizeBytes, isImage: isChatImageType(contentType) },
      uploadUrl,
      uploadHeaders: { 'content-type': contentType },
    };
  }

  /**
   * Xác nhận đã tải lên: đối chiếu dung lượng thật trong kho với dung lượng đã khai, rồi khử trùng theo nội dung (`dedupObject`). Tệp nhỏ
   * (tới `CHAT_DEDUP_INLINE_MAX_BYTES`) khử trùng NGAY, trước khi đánh dấu xong: lúc đó chưa ai lấy được URL của tệp nên đổi khoá không
   * làm hỏng gì. Tệp lớn (hoặc đọc kho quá hạn) báo xong ngay rồi khử trùng ở nền. Lỗi khử trùng không bao giờ làm hỏng tệp/tin nhắn.
   */
  async completeAttachment(principal: TenantUserPrincipal, attachmentId: string): Promise<{ readonly id: string }> {
    const id = uuid(attachmentId, 'Mã tệp');
    const pool = await this.databases.pool(principal.tenantId);
    const attachment = await store.findAttachment(pool, id);
    if (!attachment || attachment.uploadedBy.toLowerCase() !== principal.userId.toLowerCase()) throw new NotFoundException('Không tìm thấy tệp.');
    if (attachment.completed) return { id };
    let actual: number;
    try {
      actual = (await this.storage.objectMetadata(attachment.storageKey)).sizeBytes;
    } catch {
      throw new ConflictException('Tệp chưa tải lên xong. Vui lòng thử lại.');
    }
    if (actual !== attachment.sizeBytes) throw new ConflictException('Dung lượng tệp không khớp với khai báo.');
    const dedup = await this.dedupReady(pool, principal.tenantId);
    let deduped = false;
    if (dedup && attachment.sizeBytes <= CHAT_DEDUP_INLINE_MAX_BYTES) {
      const released = await this.dedupObject(principal.tenantId, attachment.storageKey, attachment.sizeBytes, CHAT_DEDUP_INLINE_TIMEOUT_MS);
      if (released) {
        deduped = true;
        if (released.length > 0) await this.storage.deleteObjects([...released, ...released.map(officePreviewKey)]).catch(() => undefined);
      }
    }
    await store.completeAttachment(pool, id);
    if (dedup && !deduped) this.queueDedup(principal.tenantId, id);
    return { id };
  }

  /** Tenant đã có cột hash (migration 0086) và kho đọc được theo luồng. */
  private async dedupReady(db: ChatDb, tenantId: string): Promise<boolean> {
    if (!this.storage.openStream) return false;
    try {
      return (await this.storageFeatures(db, tenantId)).contentHash;
    } catch {
      return false;
    }
  }

  /**
   * Khử trùng một object: máy chủ tự đọc object trong kho và tính SHA-256 (KHÔNG nhận hash từ máy khách, nên không ai lấy được tệp của
   * người khác bằng cách khai hash). Trong cùng tenant đã có object cùng hash + cùng dung lượng thì mọi bản ghi đang trỏ tới object này
   * chuyển sang object cũ; không thì lưu hash cho lần sau. Trả các khoá không còn ai dùng (xoá khỏi kho), hoặc `null` khi không tính
   * được (đọc kho lỗi/quá hạn, lỗi DB) — người gọi coi như chưa khử trùng.
   */
  private async dedupObject(tenantId: string, storageKey: string, sizeBytes: number, timeoutMs: number): Promise<string[] | null> {
    const open = this.storage.openStream;
    if (!open) return null;
    try {
      const sha256 = await hashChatObject((key, options) => open.call(this.storage, key, options), storageKey, sizeBytes, timeoutMs);
      return await this.databases.transaction(tenantId, async (db) => {
        const duplicate = await store.findDuplicateObject(db, { sha256, sizeBytes, excludeKey: storageKey });
        // Object cũ phải còn trong kho đúng dung lượng (dòng đã khoá nên không bị xoá giữa chừng); không thì giữ bản vừa tải.
        const usable = duplicate ? await this.storage.objectMetadata(duplicate).then((meta) => meta.sizeBytes === sizeBytes, () => false) : false;
        if (!duplicate || !usable) {
          await store.setContentHash(db, storageKey, sha256);
          return [];
        }
        return store.repointObject(db, { fromKey: storageKey, toKey: duplicate, sha256 });
      });
    } catch {
      return null;
    }
  }

  /**
   * Khử trùng ở nền cho tệp đã báo xong (đã có thể có người đang xem): đổi khoá ngay nhưng chỉ xoá object cũ sau khi mọi URL ký cho nó đã
   * hết hạn (`DOWNLOAD_URL_TTL_SECONDS` + 1 phút), và chỉ khi lúc đó vẫn không còn bản ghi nào trỏ tới. Tiến trình dừng giữa chừng thì
   * object thừa ở lại (không mất dữ liệu; script dọn `--orphans` tìm được).
   */
  private queueDedup(tenantId: string, attachmentId: string): void {
    if (this.dedupPending >= CHAT_DEDUP_QUEUE_MAX) return;
    this.dedupPending += 1;
    this.dedupChain = this.dedupChain
      .then(async () => {
        const pool = await this.databases.pool(tenantId);
        const attachment = await store.findAttachment(pool, attachmentId);
        if (!attachment || !attachment.completed) return;
        const released = await this.dedupObject(tenantId, attachment.storageKey, attachment.sizeBytes, CHAT_DEDUP_BACKGROUND_TIMEOUT_MS);
        if (released && released.length > 0) this.releaseLater(tenantId, released);
      })
      .catch(() => undefined)
      .then(() => {
        this.dedupPending -= 1;
      });
  }

  private releaseLater(tenantId: string, keys: readonly string[]): void {
    const timer = setTimeout(() => {
      void (async () => {
        const pool = await this.databases.pool(tenantId);
        const free = await store.releasableKeys(pool, keys);
        if (free.length > 0) await this.storage.deleteObjects([...free, ...free.map(officePreviewKey)]);
      })().catch(() => undefined);
    }, (DOWNLOAD_URL_TTL_SECONDS + 60) * 1000);
    timer.unref?.();
  }

  /** Chờ các việc khử trùng ở nền đang xếp hàng (dùng khi thử nghiệm). */
  async settleBackgroundWork(): Promise<void> {
    await this.dedupChain;
  }

  /**
   * URL có hạn ngắn. Mặc định ảnh và PDF mở thẳng trong trình duyệt (xem trước), tệp khác tải về với đúng tên.
   * `download` = bấm tải về: luôn `attachment`, kể cả ảnh và PDF, để tệp xuống máy chứ không mở trang kho.
   */
  async attachmentUrl(principal: TenantUserPrincipal, attachmentId: string, download = false): Promise<ChatAttachmentUrl> {
    const attachment = await this.readableAttachment(principal, attachmentId);
    // Tệp lưu nhãn chung chung (octet-stream: kéo thả từ Windows, app mobile...) mà đuôi là PDF/ảnh/video: suy loại từ đuôi, để xem
    // trước hiện được thay vì tải về (giao diện quyết định xem trước theo đuôi tệp).
    const contentType = viewableContentType(attachment.fileName, attachment.contentType);
    const url = await this.storage.createDownloadUrl(attachment.storageKey, DOWNLOAD_URL_TTL_SECONDS, {
      ...(download || !(attachment.isImage || isBrowserViewable(contentType)) ? { attachment: true } : { inline: true }),
      contentType,
      fileName: attachment.fileName,
    });
    return { url, expiresAt: new Date(this.now().getTime() + DOWNLOAD_URL_TTL_SECONDS * 1000).toISOString() };
  }

  /**
   * Bản xem trước PDF của tệp Office đời cũ (.doc, .xls, .ppt, .pptx, .odt, .ods, .odp, .rtf): cùng kiểm quyền với `attachmentUrl`, rồi
   * chuyển sang PDF ở máy chủ (lưu lại, lần sau dùng lại) và cấp URL ký `inline`. Chưa bật chuyển đổi hoặc chuyển lỗi thì trả lỗi
   * tiếng Việt để giao diện hiện lời báo kèm nút Tải về.
   */
  async attachmentPreview(principal: TenantUserPrincipal, attachmentId: string): Promise<ChatAttachmentPreview> {
    const attachment = await this.readableAttachment(principal, attachmentId);
    if (!isOfficePreviewable(attachment.fileName)) throw toHttp(officePreviewError('unsupported'));
    if (!this.officePreview) throw toHttp(officePreviewError('disabled'));
    try {
      const ticket = await this.officePreview.preview({
        key: attachment.storageKey,
        fileName: attachment.fileName,
        ttlSeconds: DOWNLOAD_URL_TTL_SECONDS,
      });
      return {
        url: ticket.url,
        expiresAt: new Date(this.now().getTime() + ticket.expiresInSeconds * 1000).toISOString(),
        contentType: ticket.contentType,
        fileName: ticket.fileName,
      };
    } catch (error) {
      if (error instanceof OfficePreviewError) throw toHttp(error);
      throw error;
    }
  }

  /** Tệp đã gửi mà người này được đọc: đã tải lên xong, tin chưa bị xoá, và người xem là thành viên cuộc trò chuyện. */
  private async readableAttachment(principal: TenantUserPrincipal, attachmentId: string) {
    const id = uuid(attachmentId, 'Mã tệp');
    const pool = await this.databases.pool(principal.tenantId);
    const attachment = await store.findAttachment(pool, id);
    if (!attachment || !attachment.completed || attachment.messageDeleted) throw new NotFoundException('Không tìm thấy tệp.');
    const own = attachment.uploadedBy.toLowerCase() === principal.userId.toLowerCase();
    if (!attachment.messageId && !own) throw new NotFoundException('Không tìm thấy tệp.');
    await this.requireAccess(pool, principal, attachment.conversationId);
    return attachment;
  }

  /* --------------------------------- Nội bộ --------------------------------- */

  /** Tệp trong kho phải đúng là ảnh PNG/JPEG/WebP/GIF (theo chữ ký), không tin loại tệp trình duyệt đã khai. */
  private async requireRealImage(storageKey: string): Promise<void> {
    let body: Uint8Array;
    try {
      body = (await this.storage.getObject(storageKey, { maxBytes: CHAT_GROUP_AVATAR_MAX_BYTES })).body;
    } catch {
      throw new BadRequestException('Không đọc được ảnh trong kho hoặc ảnh quá lớn. Vui lòng tải ảnh lên lại.');
    }
    if (!detectChatImage(body)) throw new BadRequestException(AVATAR_TYPE_MESSAGE);
  }

  /**
   * Liên kết không có bảng riêng: đọc lần lượt từng lô tin có "http(s)://" (chỉ mục riêng: `idx_chat_messages_has_link` của migration 0029, hoặc chỉ mục điều kiện cũ khi chưa áp) rồi tách
   * trong mã, tới khi đủ một trang và biết còn nữa hay không. Đọc quá `LINK_SCAN_MAX_MESSAGES` tin mà chưa đủ trang thì
   * trả trang dở, mốc là tin cuối đã đọc với chỉ số vượt mọi liên kết của tin đó.
   */
  private async sharedLinks(
    db: ChatDb,
    tenantId: string,
    conversationId: string,
    clearedAt: string | null,
    before: SharedCursor | null,
    limit: number,
    hiddenFor: string | null = null,
  ): Promise<ChatSharedPage> {
    const items: ChatSharedItem[] = [];
    let cursor = before?.messageId ?? null;
    let inclusive = before !== null;
    let scanned = 0;
    for (;;) {
      const batch = await store.listLinkMessages(db, {
        conversationId,
        clearedAt,
        before: cursor,
        inclusive,
        limit: LINK_SCAN_BATCH,
        hasLink: (await this.storageFeatures(db, tenantId)).hasLink,
        hiddenFor,
      });
      for (const message of batch) {
        extractLinks(message.body).forEach((url, index) => {
          if (before && message.id === before.messageId && index <= before.index) return;
          items.push({
            kind: 'link',
            key: `${message.id}:${index}`,
            messageId: message.id,
            senderId: message.senderId,
            createdAt: message.createdAt,
            attachment: null,
            url,
            isVideo: false,
          });
        });
        if (items.length > limit) break;
      }
      scanned += batch.length;
      if (items.length > limit) {
        const page = items.slice(0, limit);
        return { items: page, hasMore: true, nextBefore: page[page.length - 1].key };
      }
      if (batch.length < LINK_SCAN_BATCH) return { items, hasMore: false, nextBefore: null };
      cursor = batch[batch.length - 1].id;
      inclusive = false;
      if (scanned >= LINK_SCAN_MAX_MESSAGES) {
        return { items, hasMore: true, nextBefore: `${cursor}:${CHAT_MAX_LINKS_PER_MESSAGE}` };
      }
    }
  }

  /**
   * Quyền vào một cuộc trò chuyện: cuộc chung toàn công ty là của mọi người; 1-1 và nhóm phải đang là thành viên.
   * Người ngoài nhận "không tìm thấy" để không lộ cuộc trò chuyện có tồn tại.
   */
  /* ---------------------------- Bản đồ kiểu Google ---------------------------- */

  /** Client hỏi dùng bản đồ nào: `google` khi đã đặt `GOOGLE_MAPS_API_KEY` (ảnh lấy qua máy chủ), không thì `osm` (client tự vẽ ô OpenStreetMap). */
  mapConfig(): { readonly provider: MapProvider } {
    return { provider: mapProviderOf(process.env) };
  }

  /** Ảnh bản đồ quanh một toạ độ (xem trước ở hộp chia sẻ vị trí trước khi gửi). */
  async staticMapAt(principal: TenantUserPrincipal, query: { lat?: unknown; lng?: unknown; zoom?: unknown; w?: unknown; h?: unknown; scale?: unknown }): Promise<StaticMapImage> {
    const { lat, lng } = cleanCoordinates(Number(query.lat), Number(query.lng));
    const size = clampMapSize(query.w, query.h);
    return this.fetchStaticMap(principal, { ...size, scale: clampScale(query.scale), marker: { lat, lng }, zoom: clampZoom(query.zoom, 17) });
  }

  /** Ảnh bản đồ của một tin vị trí: ghim ở vị trí mới nhất, kèm đường đã đi nếu là chia sẻ trực tiếp. Thành viên của cuộc mới xem được. */
  async staticMapOfMessage(
    principal: TenantUserPrincipal,
    conversationId: string,
    messageId: string,
    query: { w?: unknown; h?: unknown; scale?: unknown },
  ): Promise<StaticMapImage> {
    const cid = uuid(conversationId, 'Mã cuộc trò chuyện');
    const mid = uuid(messageId, 'Mã tin nhắn');
    const loaded = await this.databases.transaction(principal.tenantId, async (db) => {
      await this.requireAccess(db, principal, cid, false);
      const message = await lockLocationMessage(db, mid);
      if (!message || message.conversationId !== cid || !message.stored || message.isDeleted) throw new NotFoundException('Không tìm thấy tin chia sẻ vị trí.');
      return { stored: message.stored, points: message.stored.liveUntil ? await listPoints(db, mid) : [] };
    });
    const size = clampMapSize(query.w, query.h);
    return this.fetchStaticMap(principal, { ...size, scale: clampScale(query.scale), marker: { lat: loaded.stored.lat, lng: loaded.stored.lng }, path: loaded.points });
  }

  private async fetchStaticMap(principal: TenantUserPrincipal, request: Parameters<typeof buildStaticMapUrl>[0]): Promise<StaticMapImage> {
    const key = process.env['GOOGLE_MAPS_API_KEY']?.trim();
    if (!key) throw new NotFoundException('Chưa cấu hình bản đồ Google.');
    this.throttleMap(principal.tenantId, principal.userId);
    let response: Response;
    try {
      response = await this.staticMapFetch(buildStaticMapUrl(request, key), { signal: AbortSignal.timeout(8_000) });
    } catch {
      // Không ghi lỗi gốc: địa chỉ yêu cầu chứa khoá.
      throw new ServiceUnavailableException('Chưa tải được bản đồ, vui lòng thử lại.');
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (!response.ok || !contentType.startsWith('image/')) throw new ServiceUnavailableException('Chưa tải được bản đồ, vui lòng thử lại.');
    const body = new Uint8Array(await response.arrayBuffer());
    if (body.byteLength > STATIC_MAP_MAX_BYTES) throw new ServiceUnavailableException('Chưa tải được bản đồ, vui lòng thử lại.');
    return { body, contentType };
  }

  /** Tối đa 120 ảnh bản đồ mỗi phút cho một người (chống lạm dụng khoá Google). */
  private throttleMap(tenantId: string, userId: string): void {
    const now = this.now().getTime();
    const key = `${tenantId}:${userId.toLowerCase()}`;
    const current = this.mapWindows.get(key);
    if (!current || now - current.start >= 60_000) {
      if (this.mapWindows.size >= 5_000) this.mapWindows.clear();
      this.mapWindows.set(key, { start: now, count: 1 });
      return;
    }
    current.count += 1;
    if (current.count > MAP_LIMIT_PER_MINUTE) throw new HttpException('Bạn xem bản đồ quá nhanh. Vui lòng chờ một chút.', HttpStatus.TOO_MANY_REQUESTS);
  }

  /* ------------------------ Vị trí / hành trình trực tiếp ------------------------ */

  /**
   * Người gửi báo vị trí mới khi đang chia sẻ trực tiếp. Chỉ người gửi, chỉ khi còn hạn và chưa dừng; đến quá dày thì bỏ qua êm (không lỗi). Ghi thêm
   * điểm hành trình khi đã đi đủ xa hoặc đã lâu, rồi báo `location.updated` cho cả cuộc để người xem tải lại tin.
   */
  async updateLiveLocation(
    principal: TenantUserPrincipal,
    conversationId: string,
    messageId: string,
    input: UpdateChatLocationRequest,
  ): Promise<{ readonly live: boolean }> {
    const cid = uuid(conversationId, 'Mã cuộc trò chuyện');
    const mid = uuid(messageId, 'Mã tin nhắn');
    const { lat, lng } = cleanCoordinates(input?.lat, input?.lng);
    const accuracy = cleanAccuracy(input?.accuracy);
    return this.databases.transaction(principal.tenantId, async (db) => {
      const access = await this.requireAccess(db, principal, cid, false);
      const message = await lockLocationMessage(db, mid);
      if (!message || message.conversationId !== cid || !message.stored || message.isDeleted) throw new NotFoundException('Không tìm thấy tin chia sẻ vị trí.');
      if (message.senderId.toLowerCase() !== principal.userId.toLowerCase()) throw new ForbiddenException('Chỉ người chia sẻ mới cập nhật được vị trí.');
      const now = this.now();
      const outcome = applyLocationUpdate(message.stored, { lat, lng, accuracy }, now);
      if (outcome.kind !== 'updated') return { live: isLiveNow(outcome.stored, now) };
      await saveLocation(db, mid, outcome.stored);
      const last = await lastPoint(db, mid);
      if (shouldRecordPoint(last, { lat, lng }, now)) await appendPoint(db, mid, (last?.seq ?? -1) + 1, { lat, lng, accuracy }, now);
      await this.signalMembers(db, principal, access.conversation, mid, 'location.updated');
      return { live: true };
    });
  }

  /** Người gửi dừng chia sẻ trực tiếp (hoặc người gửi thu hồi tin thì tự dừng). Gọi lại khi đã dừng thì không làm gì. */
  async stopLiveLocation(principal: TenantUserPrincipal, conversationId: string, messageId: string): Promise<ChatMessageView> {
    const cid = uuid(conversationId, 'Mã cuộc trò chuyện');
    const mid = uuid(messageId, 'Mã tin nhắn');
    await this.databases.transaction(principal.tenantId, async (db) => {
      const access = await this.requireAccess(db, principal, cid, false);
      const message = await lockLocationMessage(db, mid);
      if (!message || message.conversationId !== cid || !message.stored || message.isDeleted) throw new NotFoundException('Không tìm thấy tin chia sẻ vị trí.');
      if (message.senderId.toLowerCase() !== principal.userId.toLowerCase()) throw new ForbiddenException('Chỉ người chia sẻ mới dừng được.');
      if (message.stored.endedAt || !message.stored.liveUntil) return;
      await saveLocation(db, mid, { ...message.stored, endedAt: this.now().toISOString() });
      await this.signalMembers(db, principal, access.conversation, mid, 'location.updated');
    });
    return this.loadMessage(principal, mid);
  }

  /** Hành trình của một lần chia sẻ trực tiếp (các điểm theo thứ tự) kèm vị trí hiện tại. Mọi thành viên của cuộc xem được. */
  async locationTrail(principal: TenantUserPrincipal, conversationId: string, messageId: string): Promise<ChatLocationTrailResponse> {
    const cid = uuid(conversationId, 'Mã cuộc trò chuyện');
    const mid = uuid(messageId, 'Mã tin nhắn');
    return this.databases.transaction(principal.tenantId, async (db) => {
      await this.requireAccess(db, principal, cid, false);
      const message = await lockLocationMessage(db, mid);
      if (!message || message.conversationId !== cid || !message.stored || message.isDeleted) throw new NotFoundException('Không tìm thấy tin chia sẻ vị trí.');
      return { points: await listPoints(db, mid), location: locationView(message.stored, this.now()) };
    });
  }

  private async requireAccess(db: ChatDb, principal: TenantUserPrincipal, conversationId: string, lock = false): Promise<Access> {
    const conversation = await store.findConversation(db, conversationId, lock);
    if (!conversation) throw new NotFoundException('Không tìm thấy cuộc trò chuyện.');
    const member = await store.membershipOf(db, conversationId, principal.userId);
    if (conversation.kind !== 'company' && (!member || member.leftAt)) throw new NotFoundException('Không tìm thấy cuộc trò chuyện.');
    return { conversation, member: effectiveMembership(principal, conversation, member), storedRole: member?.role ?? null };
  }

  /**
   * Nhóm: đổi tên/ảnh theo thiết lập nhóm (trưởng/phó nhóm luôn được). Nhóm chung toàn công ty: chỉ người có quyền quản lý cuộc chung
   * hoặc trưởng nhóm, bất kể thiết lập. Cuộc 'company' cũ đã kiểm bằng quyền quản lý.
   */
  private async requireEditInfo(db: ChatDb, principal: TenantUserPrincipal, access: Access): Promise<void> {
    if (access.conversation.kind !== 'group') return;
    if (access.conversation.companyWide) {
      if (!mayEditCompanyIdentity(principal, access.storedRole)) {
        throw new ForbiddenException('Chỉ trưởng nhóm hoặc người có quyền quản lý cuộc trò chuyện chung mới đổi được tên và ảnh của nhóm chung công ty.');
      }
      return;
    }
    if (!mayEditInfo(access.member?.role, await groupStore.readGroupSettings(db, access.conversation.id))) {
      throw new ForbiddenException('Trưởng nhóm chỉ cho phép trưởng nhóm và phó nhóm đổi tên và ảnh nhóm.');
    }
  }

  private async ownMessage(db: ChatDb, principal: TenantUserPrincipal, messageId: string) {
    const message = await store.findMessage(db, messageId, true);
    if (!message) throw new NotFoundException('Không tìm thấy tin nhắn.');
    if (message.senderId.toLowerCase() !== principal.userId.toLowerCase() || message.kind !== 'text') {
      throw new ForbiddenException('Chỉ người gửi mới sửa hoặc thu hồi được tin này.');
    }
    if (message.isDeleted) throw new ConflictException('Tin nhắn đã được thu hồi.');
    return message;
  }

  /** Chỉ nhắc được người trong cuộc trò chuyện (cuộc chung: mọi người đang hoạt động). */
  /**
   * Lọc người được nhắc. Id đặc biệt `CHAT_MENTION_ALL_ID` (thẻ @all) tách riêng: công nhận ở NHÓM có từ 2 thành viên và ở cuộc
   * chung toàn công ty, khi nội dung thật sự có chữ `@all` (ai là thành viên cũng dùng được; giới hạn tốc độ gửi tin là chống lạm
   * dụng). Ở chat 1-1 hay thiếu chữ `@all` thì bỏ qua êm (không lỗi, không vào `dropped`).
   */
  private async filterMentions(db: ChatDb, conversation: ConversationRecord, requested: readonly string[], body = '') {
    const wantsAll = requested.includes(CHAT_MENTION_ALL_ID);
    const named = requested.filter((id) => id !== CHAT_MENTION_ALL_ID);
    if (named.length === 0 && !wantsAll) return { kept: [] as string[], dropped: [] as string[], all: false };
    const members = conversation.kind === 'company' ? [] : await store.activeMembers(db, conversation.id);
    const allowed =
      conversation.kind === 'company'
        ? new Set((await store.activeUsers(db, named)).map((u) => u.id.toLowerCase()))
        : new Set(members.map((m) => m.userId.toLowerCase()));
    return {
      kept: named.filter((id) => allowed.has(id)),
      dropped: named.filter((id) => !allowed.has(id)),
      all:
        wantsAll &&
        (conversation.kind === 'company' || (conversation.kind === 'group' && members.length >= 2)) &&
        CHAT_MENTION_ALL_PATTERN.test(body),
    };
  }

  private async systemMessage(
    db: ChatDb,
    principal: TenantUserPrincipal,
    conversationId: string,
    event: ChatSystemEvent,
    options: { readonly touchConversation?: boolean } = {},
  ): Promise<void> {
    const created = await store.insertMessage(db, {
      ...(options.touchConversation === false ? { touchConversation: false } : {}),
      conversationId,
      senderId: principal.userId,
      kind: 'system',
      body: '',
      mentions: [],
      replyToId: null,
      clientId: null,
      systemEvent: event,
    });
    await store.markOwnMessage(db, conversationId, principal.userId, created.createdAt);
  }

  /**
   * Giới hạn tần suất gửi tin theo người: tối đa `SEND_LIMIT_PER_WINDOW` tin mỗi `SEND_WINDOW_MS` (6 tin/giây kéo dài, thừa sức cho người
   * thật kể cả dán nhiều dòng liền nhau). Đếm trong bộ nhớ từng tiến trình API nên khi chạy nhiều bản sao là giới hạn gần đúng, đủ để
   * một vòng lặp lỗi hay kịch bản không làm nghẽn khoá của cả cuộc trò chuyện.
   */
  private throttleSend(tenantId: string, userId: string): void {
    const now = this.now().getTime();
    const key = `${tenantId}:${userId.toLowerCase()}`;
    const current = this.sendWindows.get(key);
    if (!current || now - current.start >= SEND_WINDOW_MS) {
      if (this.sendWindows.size >= SEND_WINDOWS_MAX_ENTRIES) {
        for (const [entryKey, entry] of this.sendWindows) if (now - entry.start >= SEND_WINDOW_MS) this.sendWindows.delete(entryKey);
      }
      this.sendWindows.set(key, { start: now, count: 1 });
      return;
    }
    current.count += 1;
    if (current.count > SEND_LIMIT_PER_WINDOW) {
      throw new HttpException('Bạn gửi tin quá nhanh. Vui lòng chờ vài giây rồi gửi tiếp.', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /** Doanh nghiệp đã có cột tuỳ chọn cuộc trò chuyện (migration 0022)? Có rồi thì nhớ mãi; chưa có thì hỏi lại sau 1 phút. */
  /** Tenant đã chạy migration 0049 (bảng cài đặt chat) chưa: có rồi thì nhớ mãi, chưa có thì hỏi lại sau mỗi phút. */
  private async settingsReady(db: ChatDb, tenantId: string): Promise<boolean> {
    const known = this.settingsTable.get(tenantId);
    if (known && (known.ready || this.now().getTime() - known.checkedAt < PREFS_RECHECK_MS)) return known.ready;
    const ready = await store.hasUserSettingsTable(db);
    this.settingsTable.set(tenantId, { ready, checkedAt: this.now().getTime() });
    return ready;
  }

  /** Tenant đã chạy migration 0095 (bảng `saved_messages` + `message_hides`) chưa: có rồi thì nhớ mãi, chưa có thì hỏi lại sau mỗi phút. */
  private async actionsReady(db: ChatDb, tenantId: string): Promise<boolean> {
    const known = this.actionsTables.get(tenantId);
    if (known && (known.ready || this.now().getTime() - known.checkedAt < PREFS_RECHECK_MS)) return known.ready;
    const ready = await store.hasMessageActionTables(db);
    this.actionsTables.set(tenantId, { ready, checkedAt: this.now().getTime() });
    return ready;
  }

  /** Người gọi với tư cách người xem danh sách tin (lọc tin đã ẩn, đánh dấu tin đã lưu khi tenant đã có bảng 0095). */
  private async viewerOf(db: ChatDb, principal: TenantUserPrincipal): Promise<store.MessageViewer> {
    return { userId: principal.userId, actions: await this.actionsReady(db, principal.tenantId) };
  }

  /** Người này đã bật "Ẩn trạng thái đã xem"? (bảng chưa có thì không). */
  private async hidesReceipts(db: ChatDb, tenantId: string, userId: string): Promise<boolean> {
    return (await this.settingsReady(db, tenantId)) && (await store.readUserSettings(db, userId)).hideReadReceipts;
  }

  private async prefsReady(db: ChatDb, tenantId: string): Promise<boolean> {
    const known = this.prefsColumns.get(tenantId);
    if (known && (known.ready || this.now().getTime() - known.checkedAt < PREFS_RECHECK_MS)) return known.ready;
    const ready = await store.hasPrefsColumns(db);
    this.prefsColumns.set(tenantId, { ready, checkedAt: this.now().getTime() });
    return ready;
  }

  /**
   * Tính năng lưu trữ của migration 0029 mà tenant đã có. Đã có thì nhớ mãi (migration không bị gỡ); chưa có thì hỏi lại sau mỗi phút để
   * tự nhận ra khi migration vừa được áp, không cần khởi động lại.
   */
  private async storageFeatures(db: ChatDb, tenantId: string): Promise<store.StorageFeatures> {
    const known = this.storageCache.get(tenantId);
    const complete = known?.features.clientKeys && known.features.hasLink && known.features.replyAttachment && known.features.contentHash;
    if (known && (complete || this.now().getTime() - known.checkedAt < PREFS_RECHECK_MS)) return known.features;
    const features = await store.storageFeatures(db);
    this.storageCache.set(tenantId, { features, checkedAt: this.now().getTime() });
    return features;
  }

  /**
   * Dọn khoá chống gửi trùng quá hạn (2 ngày) theo lô nhỏ, tối đa 10 phút một lần cho mỗi tenant, sau khi gửi tin; lỗi bỏ qua (khoá thừa
   * không làm sai gì, lần sau dọn tiếp). Không cần tác vụ nền riêng.
   */
  private async pruneClientKeys(tenantId: string): Promise<void> {
    const now = this.now().getTime();
    if (now - (this.keysPrunedAt.get(tenantId) ?? 0) < KEYS_PRUNE_INTERVAL_MS) return;
    this.keysPrunedAt.set(tenantId, now);
    try {
      if (!this.storageCache.get(tenantId)?.features.clientKeys) return;
      const pool = await this.databases.pool(tenantId);
      for (let round = 0; round < 5; round += 1) {
        if ((await store.pruneClientKeys(pool, 1000)) < 1000) break;
      }
    } catch {
      // Khoá thừa vô hại; lần sau dọn tiếp.
    }
  }

  /** Báo cho các thiết bị khác của chính người này (tuỳ chọn cuộc trò chuyện chỉ của riêng họ, người khác không biết). */
  private signalSelf(db: ChatDb, principal: TenantUserPrincipal, conversationId: string): Promise<void> {
    return this.signal(db, principal, conversationId, null, 'prefs.changed', 'members', [principal.userId]);
  }

  private async signalMembers(
    db: ChatDb,
    principal: TenantUserPrincipal,
    conversation: ConversationRecord,
    messageId: string | null,
    change: CoreChatChange,
  ): Promise<void> {
    if (conversation.kind === 'company') {
      await this.signal(db, principal, conversation.id, messageId, change, 'company', []);
      return;
    }
    const members = await store.activeMembers(db, conversation.id);
    await this.signal(db, principal, conversation.id, messageId, change, 'members', members.map((m) => m.userId));
  }

  private signal(
    db: ChatDb,
    principal: TenantUserPrincipal,
    conversationId: string,
    messageId: string | null,
    change: CoreChatChange,
    audience: 'members' | 'company',
    recipientUserIds: readonly string[],
  ): Promise<void> {
    return writeChatSignal(
      db,
      { tenantId: principal.tenantId, conversationId, messageId, change, actorUserId: principal.userId, audience, recipientUserIds },
      this.newId,
    );
  }

  /** Tin vừa thao tác, trả cho chính người gọi (kèm `saved` của họ để giao diện thay tin không làm mất dấu đã lưu). */
  private async loadMessage(principal: TenantUserPrincipal, messageId: string): Promise<ChatMessageView> {
    const pool = await this.databases.pool(principal.tenantId);
    const message = await store.loadMessageView(pool, messageId, await this.viewerOf(pool, principal));
    if (!message) throw new NotFoundException('Không tìm thấy tin nhắn.');
    return message;
  }
}

/**
 * Tổng chưa đọc: cuộc đang tắt thông báo chỉ tính các tin nhắc đích danh người xem (`@tên`, `@all`: vẫn vượt qua việc tắt); cuộc
 * "đánh dấu chưa đọc" mà không có tin chưa đọc tính 1 (như chấm đỏ Zalo).
 */
function unreadTotal(items: readonly ChatConversationView[]): number {
  return items.reduce((sum, item) => {
    if (item.muted) return sum + item.unreadMentionCount;
    return sum + (item.unreadCount > 0 ? item.unreadCount : item.markedUnread ? 1 : 0);
  }, 0);
}

const PREFS_RECHECK_MS = 60_000;
/** Khoảng cách tối thiểu giữa hai lần dọn khoá chống gửi trùng của một tenant. */
const KEYS_PRUNE_INTERVAL_MS = 10 * 60_000;
const SEND_WINDOW_MS = 10_000;
/** "Đánh dấu đã đọc tất cả": khoảng cách tối thiểu giữa hai lần của cùng một người. */
const READ_ALL_MIN_INTERVAL_MS = 2_000;
const READ_ALL_RECEIPT_MAX_CONVERSATIONS = 30;
const READ_ALL_RECEIPT_MAX_MEMBERS = 20;
const SEND_LIMIT_PER_WINDOW = 60;
const SEND_WINDOWS_MAX_ENTRIES = 5_000;
/** Tắt thông báo có hạn tối đa 1 năm kể từ bây giờ. */
const MUTE_MAX_MS = 365 * 24 * 60 * 60 * 1000;

function prefsUnavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException('Tính năng này chưa sẵn sàng cho doanh nghiệp của bạn, vui lòng thử lại sau khi hệ thống được cập nhật.');
}

interface ParsedPrefs {
  readonly touched: boolean;
  readonly muted: boolean | undefined;
  /** ISO; null là vô thời hạn hoặc đang bật lại thông báo. */
  readonly mutedUntil: string | null;
  readonly pinned: boolean | undefined;
  readonly markedUnread: boolean | undefined;
  readonly hidden: boolean | undefined;
}

function optionalBoolean(value: unknown, label: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new BadRequestException(`Giá trị ${label} không hợp lệ.`);
  return value;
}

/**
 * Kiểm đầu vào tuỳ chọn cuộc trò chuyện trước khi mở giao dịch. `muted: true` không kèm hạn là tắt vô thời hạn; có
 * `mutedUntil` thì phải là thời điểm tương lai trong vòng 1 năm (gửi `mutedUntil` mà không có `muted` thì coi như
 * `muted: true`); `muted: false` bật lại và xoá hạn.
 */
function parsePrefs(input: UpdateChatConversationRequest | undefined, now: Date): ParsedPrefs {
  let muted = optionalBoolean(input?.muted, 'tắt thông báo');
  const pinned = optionalBoolean(input?.pinned, 'ghim');
  const markedUnread = optionalBoolean(input?.markedUnread, 'đánh dấu chưa đọc');
  const hidden = optionalBoolean(input?.hidden, 'ẩn trò chuyện');
  let mutedUntil: string | null = null;
  const rawUntil = input?.mutedUntil;
  if (rawUntil !== undefined && rawUntil !== null && muted !== false) {
    const ms = typeof rawUntil === 'string' ? Date.parse(rawUntil) : Number.NaN;
    if (!Number.isFinite(ms)) throw new BadRequestException('Thời hạn tắt thông báo không hợp lệ.');
    if (ms <= now.getTime()) throw new BadRequestException('Thời hạn tắt thông báo phải ở tương lai.');
    if (ms > now.getTime() + MUTE_MAX_MS) throw new BadRequestException('Chỉ tắt thông báo có hạn tối đa 1 năm.');
    mutedUntil = new Date(ms).toISOString();
    muted = true;
  }
  return { touched: [muted, pinned, markedUnread, hidden].some((value) => value !== undefined), muted, mutedUntil, pinned, markedUnread, hidden };
}

/** Câu tìm của ô tìm chung (đã trim); null khi ngắn hơn `CHAT_GLOBAL_SEARCH_MIN_LENGTH`. Quá dài hoặc có NUL thì báo lỗi 400. */
function globalSearchQuery(value: unknown): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const query = typeof raw === 'string' ? raw.trim() : '';
  if (Array.from(query).length < CHAT_GLOBAL_SEARCH_MIN_LENGTH) return null;
  if (query.length > CHAT_SEARCH_MAX_LENGTH) throw new BadRequestException(`Từ khoá tìm kiếm tối đa ${CHAT_SEARCH_MAX_LENGTH} ký tự.`);
  // Postgres không nhận byte NUL trong chuỗi, nên chặn ở đây thay vì để thành lỗi 500.
  if (query.includes('\u0000')) throw new BadRequestException('Từ khoá tìm kiếm chứa ký tự không hợp lệ.');
  return query;
}

function globalSearchLimit(value: unknown): number {
  const raw = Number(Array.isArray(value) ? value[0] : value);
  return Number.isFinite(raw) && raw >= 1 ? Math.min(Math.floor(raw), CHAT_GLOBAL_SEARCH_PAGE_MAX) : CHAT_GLOBAL_SEARCH_PAGE_SIZE;
}
