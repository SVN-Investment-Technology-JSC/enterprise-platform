import { randomUUID } from 'node:crypto';
import {
  CONNECT_LIMIT_FILE_MB,
  CONNECT_LIMIT_STORAGE_MB,
  cleanDisplayName,
  type AttachmentUrl,
  type CustomerSessionRow,
  type InitiateAttachmentResponse,
  type RegisterDeviceBody,
} from '@enterprise-platform/contracts-connect';
import { isAllowedPushEndpoint } from '@enterprise-platform/contracts-chat';
import { resolveVapid } from '@enterprise-platform/platform-chat/push-config';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import type { ConnectDatabases, ConnectLimits, CustomerPrincipal } from './connect-deps.js';
import { cleanFileName, customerFileTypeAllowed, isSensitiveCustomerFile, DEFAULT_CONNECT_FILE_MB, isImageType, connectStorageName, type ConnectStorage, type FileScanner } from './connect-files.js';
import { ActionLimiter } from './connect-action-limiter.js';
import { requireUuid } from './connect-messaging.js';
import { ConnectChat, type Viewer } from './connect-chat.service.js';
import * as store from './connect-store.js';

const DOWNLOAD_TTL_SECONDS = 120;

/** Quy tắc tệp theo công ty và theo cấu hình Super admin: cờ "chỉ khách đã xác minh gửi tài liệu" và dung lượng tối đa của khách vãng lai (guestFileMaxMb). */
export const fileRulesFrom = (platform: { tenantOverrides(tenantId: string): Promise<{ verifiedOnlyFiles: boolean }>; settings(): Promise<{ guestFileMaxMb: number }> }) => async (tenantId: string) => ({
  verifiedOnlyFiles: (await platform.tenantOverrides(tenantId)).verifiedOnlyFiles,
  guestFileMaxMb: (await platform.settings()).guestFileMaxMb,
});

export const customerViewer = (p: CustomerPrincipal): Viewer => ({ type: 'customer', id: p.accountId, name: p.displayName });

/**
 * API của KHÁCH ngoài lõi chat (lõi chat mirror ở `ConnectChat`): tệp, phiên, thiết bị, hồ sơ, rời nhóm. Mọi hàm nhận `CustomerPrincipal` (thẻ THEO TENANT đã xác minh)
 * và chỉ chạm hội thoại mà khách là thành viên đang hoạt động; tenant luôn là tenant của thẻ.
 */
export class ConnectCustomerService {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly limits: ConnectLimits,
    readonly chat: ConnectChat,
    private readonly storage: ConnectStorage,
    private readonly scanner: FileScanner,
    /** Cờ "chỉ khách đã xác minh gửi tệp" theo công ty (cấu hình ở Super admin); vắng = không chặn. */
    private readonly fileRules: (tenantId: string) => Promise<{ verifiedOnlyFiles: boolean; guestFileMaxMb: number | null }> = async () => ({ verifiedOnlyFiles: false, guestFileMaxMb: null }),
    private readonly limiter: ActionLimiter | null = null,
  ) {}

  private relay: {
    beforeDownload(tenantId: string, accountId: string, attachment: Pick<store.AttachmentRow, 'id' | 'uploaded_by'>): Promise<void>;
    /** Trần dung lượng mỗi tệp của vùng Cá nhân (MB, Super admin chỉnh); null = không phải vùng cá nhân. */
    maxFileMb(tenantId: string): Promise<number | null>;
  } | null = null;

  /** Module gắn vùng Cá nhân: theo dõi lượt tải của tệp chuyển tạm (không đưa vào hàm dựng để kiểm thử cũ không phải đổi). */
  setRelayObserver(relay: ConnectCustomerService['relay']): void {
    this.relay = relay;
  }

  /** Hội thoại khách là thành viên (mọi loại), cho danh sách. */
  async conversationIds(p: CustomerPrincipal): Promise<string[]> {
    const db = await this.databases.pool(p.tenantId);
    return (await store.customerConversations(db, p.accountId)).map((row) => row.id);
  }

  async list(p: CustomerPrincipal) {
    return this.chat.list(p.tenantId, customerViewer(p), await this.conversationIds(p));
  }

  /** Khách được RỜI nhóm (không rời được hội thoại riêng với doanh nghiệp; khách là trưởng nhóm thì nhường quyền trước). Không tự tạo nhóm hay thêm người. */
  async leave(p: CustomerPrincipal, conversationId: string): Promise<void> {
    await this.chat.groups.leave(p.tenantId, customerViewer(p), conversationId);
  }

  /* ------------------------------------ Tệp ------------------------------------ */

  async initiateAttachment(p: CustomerPrincipal, input: { conversationId?: unknown; fileName?: unknown; contentType?: unknown; sizeBytes?: unknown }): Promise<InitiateAttachmentResponse> {
    const access = await this.chat.access(p.tenantId, customerViewer(p), input?.conversationId);
    this.chat.assertActive(access);
    const fileName = cleanFileName(input?.fileName);
    if (!fileName) throw new BadRequestException('Tên tệp không hợp lệ.');
    const contentType = typeof input?.contentType === 'string' ? input.contentType.toLowerCase().split(';')[0].trim() : '';
    if (!customerFileTypeAllowed(contentType)) throw new BadRequestException('Loại tệp này không gửi được. Chỉ nhận ảnh, PDF, tài liệu văn phòng và văn bản.');
    await this.limiter?.check('upload', p.tenantId, p.accountId);
    const rules = await this.fileRules(p.tenantId);
    const verification = (await (await this.databases.pool(p.tenantId)).query<{ verification: string }>(`SELECT verification FROM connect_schema.customer_accounts WHERE id = $1`, [p.accountId])).rows[0]?.verification;
    if (isSensitiveCustomerFile(contentType) && rules.verifiedOnlyFiles && verification !== 'verified') throw new ForbiddenException('Công ty chỉ nhận tài liệu từ khách đã xác minh số điện thoại. Bạn vẫn gửi được ảnh, ghi âm và video.');
    const sizeBytes = Number(input?.sizeBytes);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) throw new BadRequestException('Dung lượng tệp không hợp lệ.');
    const configuredMb = Number(process.env['CONNECT_MAX_FILE_MB'] ?? DEFAULT_CONNECT_FILE_MB) || DEFAULT_CONNECT_FILE_MB;
    // Khách vãng lai còn bị giới hạn theo cấu hình Super admin (guestFileMaxMb).
    const maxMb = verification === 'guest' && rules.guestFileMaxMb ? Math.min(configuredMb, rules.guestFileMaxMb) : configuredMb;
    if (sizeBytes > maxMb * 1024 * 1024) throw new BadRequestException(`Mỗi tệp tối đa ${maxMb} MB.`);
    const personalMb = this.relay ? await this.relay.maxFileMb(p.tenantId) : null;
    if (personalMb !== null && sizeBytes > personalMb * 1024 * 1024) throw new BadRequestException(`Mỗi tệp tối đa ${personalMb} MB.`);
    const sizeMb = Math.max(1, Math.ceil(sizeBytes / 1_048_576));
    await this.limits.assertWithin(p.tenantId, CONNECT_LIMIT_FILE_MB, sizeMb).catch(rethrowLimit);
    await this.limits.assertWithin(p.tenantId, CONNECT_LIMIT_STORAGE_MB, sizeMb).catch(rethrowLimit);
    const attachmentId = randomUUID();
    const storageKey = `tenants/${p.tenantId}/connect/${access.conversation.id}/${attachmentId}/${connectStorageName(fileName, (await store.messageCipher(await this.databases.pool(p.tenantId))).encrypting)}`;
    const stale = await this.databases.transaction(p.tenantId, async (db) => {
      await store.insertAttachment(db, { id: attachmentId, conversationId: access.conversation.id, uploadedByType: 'customer', uploadedBy: p.accountId, fileName, contentType, sizeBytes, storageKey, isImage: isImageType(contentType) });
      return store.takeStaleAttachments(db, 'customer', p.accountId);
    });
    if (stale.length > 0) await this.storage.deleteObjects(stale).catch(() => undefined);
    return {
      attachment: { id: attachmentId, fileName, contentType, sizeBytes, isImage: isImageType(contentType) },
      uploadUrl: await this.storage.createUploadUrl({ key: storageKey, contentType, sizeBytes }),
      uploadHeaders: { 'content-type': contentType },
    };
  }

  async completeAttachment(p: CustomerPrincipal, attachmentId: string): Promise<{ readonly id: string }> {
    const id = requireUuid(attachmentId, 'Mã tệp');
    const db = await this.databases.pool(p.tenantId);
    const attachment = await store.attachmentById(db, id);
    if (!attachment || attachment.uploaded_by_type !== 'customer' || attachment.uploaded_by !== p.accountId) throw new NotFoundException('Không tìm thấy tệp.');
    if (attachment.completed) return { id };
    let actual: number;
    try {
      actual = (await this.storage.objectMetadata(attachment.storage_key)).sizeBytes;
    } catch {
      throw new ConflictException('Tệp chưa tải lên xong. Vui lòng thử lại.');
    }
    if (actual !== Number(attachment.size_bytes)) {
      // Tải lên lệch khai báo (có thể là tệp lớn tuỳ ý): xoá object và bản ghi, không để tệp chiếm dung lượng.
      await this.storage.deleteObjects([attachment.storage_key]).catch(() => undefined);
      await store.deleteAttachment(db, id);
      throw new ConflictException('Dung lượng tệp không khớp với khai báo nên đã bị xoá. Vui lòng tải lại.');
    }
    if ((await this.scanner.scan(attachment.storage_key)) === 'infected') {
      await this.storage.deleteObjects([attachment.storage_key]).catch(() => undefined);
      throw new BadRequestException('Tệp bị từ chối vì không an toàn.');
    }
    await store.completeAttachment(db, id);
    return { id };
  }

  /** URL tải có hạn ngắn; chỉ tệp trong hội thoại khách là thành viên (kể cả tin chưa gửi của chính mình không tải được). */
  async attachmentUrl(p: CustomerPrincipal, attachmentId: string, download = false): Promise<AttachmentUrl> {
    const id = requireUuid(attachmentId, 'Mã tệp');
    const db = await this.databases.pool(p.tenantId);
    const attachment = await store.attachmentById(db, id);
    if (!attachment || !attachment.completed || !attachment.message_id || !(await store.isParticipant(db, attachment.conversation_id, 'customer', p.accountId))) throw new NotFoundException('Không tìm thấy tệp.');
    // Tệp của tin đã tự xoá: không ai tải được nữa (tệp vẫn giữ trong kho cho kiểm toán).
    if (await this.chat.privacy.expired(p.tenantId, db, attachment.message_id)) throw new NotFoundException('Không tìm thấy tệp.');
    // Tin đã bị gỡ (kiểm duyệt) / thu hồi: tệp giữ trong kho cho nhật ký kiểm duyệt nhưng không ai tải được.
    if (await store.messageDeleted(db, attachment.message_id)) throw new NotFoundException('Không tìm thấy tệp.');
    // Vùng Cá nhân (phần W7): tệp "chỉ lưu điện thoại" đã xoá khỏi kho → 410; người nhận tải → ghi "đã tải" (đủ người thì xoá tệp).
    if (this.relay) await this.relay.beforeDownload(p.tenantId, p.accountId, attachment);
    const url = await this.storage.createDownloadUrl(attachment.storage_key, DOWNLOAD_TTL_SECONDS, {
      ...(download || !attachment.is_image ? { attachment: true } : { inline: true }), contentType: attachment.content_type, fileName: attachment.file_name,
    });
    return { url, expiresAt: new Date(Date.now() + DOWNLOAD_TTL_SECONDS * 1000).toISOString() };
  }

  /* ---------------------------- Phiên, thiết bị, hồ sơ ---------------------------- */

  async sessions(p: CustomerPrincipal): Promise<CustomerSessionRow[]> {
    const rows = await store.listSessions(await this.databases.pool(p.tenantId), p.accountId);
    return rows.map((row) => ({ id: row.id, platform: row.platform, userAgent: row.user_agent, createdAt: store.iso(row.created_at) as string, lastUsedAt: store.iso(row.last_used_at) as string, current: row.id === p.sessionId }));
  }

  async revokeSession(p: CustomerPrincipal, sessionId: string): Promise<void> {
    const id = requireUuid(sessionId, 'Mã phiên');
    await this.databases.transaction(p.tenantId, async (db) => {
      await store.revokeSession(db, id, p.accountId);
      await store.audit(db, { actorType: 'customer', actorId: p.accountId, action: 'session.revoke', targetType: 'session', targetId: id });
    });
  }

  async updateName(p: CustomerPrincipal, name: unknown): Promise<{ readonly displayName: string }> {
    const displayName = cleanDisplayName(name);
    if (displayName.length < 1) throw new BadRequestException('Tên hiển thị không được trống.');
    await (await this.databases.pool(p.tenantId)).query(`UPDATE connect_schema.customer_accounts SET display_name = $2, updated_at = now() WHERE id = $1`, [p.accountId, displayName]);
    return { displayName };
  }

  async registerDevice(p: CustomerPrincipal, body: RegisterDeviceBody): Promise<void> {
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    if (!token || token.length > 2048) throw new BadRequestException('Mã thiết bị không hợp lệ.');
    if (body.kind !== 'webpush' && body.kind !== 'fcm') throw new BadRequestException('Loại thiết bị không hợp lệ.');
    // Chỉ nhận địa chỉ của các dịch vụ push đã biết (chặn khách bắt máy chủ gọi địa chỉ tuỳ ý) và token FCM đúng dạng.
    if (body.kind === 'webpush' && (!isAllowedPushEndpoint(token) || !body.keys?.p256dh || !body.keys?.auth)) throw new BadRequestException('Đăng ký thông báo trình duyệt không hợp lệ.');
    if (body.kind === 'fcm' && !/^[\x21-\x7E]{20,4096}$/.test(token)) throw new BadRequestException('Mã thiết bị không hợp lệ.');
    const platform = ['web', 'android', 'ios'].includes(String(body.platform)) ? String(body.platform) : body.kind === 'webpush' ? 'web' : 'android';
    // iPhone: token VoIP (PushKit, chuỗi hex) để đổ chuông cuộc gọi khi app đã tắt hẳn; sai dạng thì bỏ qua (vẫn nhận FCM).
    const voip = body.kind === 'fcm' && platform === 'ios' && typeof body.voipToken === 'string' && /^[0-9a-f]{32,200}$/i.test(body.voipToken.trim()) ? body.voipToken.trim().toLowerCase() : null;
    const db = await this.databases.pool(p.tenantId);
    // Đăng ký qua cầu nối tài khoản ERP: máy này giờ thuộc phiên nhân viên → tắt các dòng cũ cùng token (kể cả của khách khác trong doanh nghiệp này) để
    // không còn VoIP nào đổ CallKit vào máy, và để dòng mới không bị dòng cũ chặn.
    if (await store.isBridgeSession(db, p.sessionId)) await store.releaseDeviceTokens(db, { kind: body.kind, token, voipToken: voip });
    const ok = await store.upsertDevice(db, {
      accountId: p.accountId, sessionId: p.sessionId, kind: body.kind, platform, token, keys: body.kind === 'webpush' ? { p256dh: body.keys?.p256dh, auth: body.keys?.auth } : null,
      voipToken: voip, apnsSandbox: voip ? body.apnsSandbox === true : false,
    });
    if (!ok) throw new ConflictException('Thiết bị này đang đăng ký cho một tài khoản khác. Hãy đăng xuất ở tài khoản kia rồi thử lại.');
  }

  async removeDevice(p: CustomerPrincipal, kind: unknown, token: unknown): Promise<void> {
    if ((kind !== 'webpush' && kind !== 'fcm') || typeof token !== 'string') throw new BadRequestException('Thiết bị không hợp lệ.');
    await store.removeDevice(await this.databases.pool(p.tenantId), p.accountId, kind, token);
  }

  /** Tuỳ chọn nhận thông báo của khách (trình duyệt / ứng dụng / Zalo); mặc định bật. Chỉ ảnh hưởng nơi gửi, không đổi dữ liệu hội thoại. */
  async notifyPrefs(p: CustomerPrincipal): Promise<{ browser: boolean; app: boolean; zalo: boolean; preview: boolean }> {
    return store.notifyPrefsOf(await this.databases.pool(p.tenantId), p.accountId);
  }

  async setNotifyPrefs(p: CustomerPrincipal, body: { browser?: unknown; app?: unknown; zalo?: unknown; preview?: unknown }): Promise<{ browser: boolean; app: boolean; zalo: boolean; preview: boolean }> {
    const db = await this.databases.pool(p.tenantId);
    const current = await store.notifyPrefsOf(db, p.accountId);
    const next = {
      browser: typeof body?.browser === 'boolean' ? body.browser : current.browser,
      app: typeof body?.app === 'boolean' ? body.app : current.app,
      zalo: typeof body?.zalo === 'boolean' ? body.zalo : current.zalo,
      preview: typeof body?.preview === 'boolean' ? body.preview : current.preview,
    };
    await store.setNotifyPrefs(db, p.accountId, next);
    return next;
  }

  /** Khoá công khai Web Push (VAPID) để trình duyệt của khách đăng ký nhận thông báo. */
  async pushConfig(p: CustomerPrincipal): Promise<{ vapidPublicKey: string }> {
    const db = await this.databases.pool(p.tenantId);
    const vapid = await resolveVapid(db as never);
    return { vapidPublicKey: vapid.publicKey };
  }

  /** Nhịp "đang mở hội thoại này" từ cổng/ứng dụng của khách (vài chục giây một lần khi trang hiện): worker không đẩy thông báo cho hội thoại đang xem. */
  async viewing(p: CustomerPrincipal, conversationId: unknown): Promise<void> {
    const access = await this.chat.access(p.tenantId, customerViewer(p), conversationId);
    await (await this.databases.pool(p.tenantId)).query(`UPDATE connect_schema.customer_accounts SET viewing_conversation_id = $2, viewing_at = now() WHERE id = $1`, [p.accountId, access.conversation.id]);
  }

  /** Người nhận "đang nhập" của một khách trong hội thoại (đường nội bộ của realtime-api). Chỉ khi khách là thành viên. */
  async typingRecipients(tenantId: string, customerId: string, conversationId: string): Promise<{ customers: string[]; staffUserIds: string[] } | null> {
    const id = requireUuid(conversationId, 'Mã hội thoại');
    const db = await this.databases.pool(tenantId);
    const conversation = await store.conversationById(db, id);
    if (!conversation || conversation.dissolved_at || !(await store.isParticipant(db, id, 'customer', customerId))) return null;
    // Khách tắt "Hiện trạng thái 'đang nhập'": không ai nhận tín hiệu (realtime-api bỏ `connect.typing` khi danh sách rỗng).
    if (!(await this.chat.privacy.one(tenantId, db, customerId)).typingIndicator) return { customers: [], staffUserIds: [] };
    const participants = await store.activeParticipants(db, id);
    const staff = participants.filter((m) => m.participant_type === 'staff').map((m) => m.participant_id);
    if (conversation.assigned_user_id) staff.push(conversation.assigned_user_id);
    return { customers: participants.filter((m) => m.participant_type === 'customer' && m.participant_id !== customerId).map((m) => m.participant_id), staffUserIds: [...new Set(staff)] };
  }
}

function rethrowLimit(error: unknown): never {
  if (error instanceof HttpException && error.getStatus() === 402) throw new ForbiddenException('Doanh nghiệp đã hết dung lượng cho tệp trong kênh khách hàng.');
  throw error;
}
