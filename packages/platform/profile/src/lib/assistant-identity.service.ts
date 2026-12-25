import { randomUUID } from 'node:crypto';
import { AVATAR_MAX_UPLOAD_BYTES } from '@enterprise-platform/contracts-chat';
import {
  buildAssistantIdentity,
  canManageAssistantIdentity,
  sanitizeAssistantName,
  type AssistantIdentity,
  type TenantUserPrincipal,
} from '@enterprise-platform/contracts-identity';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { avatarExtension, avatarProblem, detectAvatarImage } from './avatar-image.js';
import { loadAssistantIdentity, replaceAssistantAvatar, saveAssistantName } from './assistant-identity.store.js';
import type { AvatarContent, AvatarStorage, ProfileDatabases } from './profile.service.js';

const PROBLEM_MESSAGES = {
  missing: 'Chưa chọn ảnh.',
  'too-large': `Ảnh vượt quá ${Math.round(AVATAR_MAX_UPLOAD_BYTES / 1024)} KB.`,
  unsupported: 'Chỉ nhận ảnh PNG, JPG hoặc WebP.',
} as const;

/**
 * Tên và ảnh đại diện của Trợ lý AI theo công ty (xem `contracts-identity/assistant-identity`). Mọi hàm nhận `tenantId` để dùng chung cho
 * quản trị công ty (route của tenant) và super admin (route theo `tenantId`); kiểm quyền nằm ở controller.
 */
export class AssistantIdentityService {
  constructor(
    private readonly databases: ProfileDatabases,
    private readonly storage: AvatarStorage,
    private readonly newId: () => string = randomUUID,
  ) {}

  async get(tenantId: string, avatarBase: string): Promise<AssistantIdentity> {
    return buildAssistantIdentity(await loadAssistantIdentity(await this.databases.pool(tenantId)), avatarBase);
  }

  /** Thân `{ name }`; rỗng / null là về "ERP AI". */
  async saveName(tenantId: string, actorId: string | null, input: unknown, avatarBase: string): Promise<AssistantIdentity> {
    const raw = input && typeof input === 'object' ? (input as { name?: unknown }).name : undefined;
    const { value, error } = sanitizeAssistantName(raw ?? null);
    if (error) throw new BadRequestException({ code: 'INVALID_ASSISTANT_NAME', message: error });
    const stored = await this.databases.transaction(tenantId, (db) => saveAssistantName(db, value, actorId));
    return buildAssistantIdentity(stored, avatarBase);
  }

  /** Ghi ảnh vào kho trước rồi đổi khoá trong DB; giao dịch lỗi thì xoá ảnh vừa ghi, thành công thì xoá ảnh cũ. */
  async setAvatar(tenantId: string, actorId: string | null, bytes: Uint8Array | undefined, avatarBase: string): Promise<AssistantIdentity> {
    const problem = avatarProblem(bytes);
    if (problem || !bytes) throw new BadRequestException(PROBLEM_MESSAGES[problem ?? 'missing']);
    const contentType = detectAvatarImage(bytes) as NonNullable<ReturnType<typeof detectAvatarImage>>;
    const key = `tenants/${tenantId}/core/assistant/${this.newId()}.${avatarExtension(contentType)}`;
    await this.storage.putObject({ key, contentType, body: bytes });
    let previousKey: string | null;
    try {
      previousKey = (
        await this.databases.transaction(tenantId, (db) => replaceAssistantAvatar(db, { key, contentType, sizeBytes: bytes.length }, actorId))
      ).previousKey;
    } catch (error) {
      await this.storage.deleteObjects([key]).catch(() => undefined);
      throw error;
    }
    if (previousKey) await this.storage.deleteObjects([previousKey]).catch(() => undefined);
    return this.get(tenantId, avatarBase);
  }

  async removeAvatar(tenantId: string, actorId: string | null, avatarBase: string): Promise<AssistantIdentity> {
    const { previousKey } = await this.databases.transaction(tenantId, (db) => replaceAssistantAvatar(db, null, actorId));
    if (previousKey) await this.storage.deleteObjects([previousKey]).catch(() => undefined);
    return this.get(tenantId, avatarBase);
  }

  /** Ảnh hiện tại; null khi chưa có hoặc ảnh đã mất khỏi kho. */
  async avatar(tenantId: string): Promise<AvatarContent | null> {
    const stored = await loadAssistantIdentity(await this.databases.pool(tenantId));
    if (!stored?.avatarKey || !stored.avatarContentType || stored.avatarVersion === null) return null;
    try {
      const content = await this.storage.getObject(stored.avatarKey, { maxBytes: AVATAR_MAX_UPLOAD_BYTES * 2 });
      return { body: content.body, contentType: stored.avatarContentType, version: stored.avatarVersion };
    } catch {
      return null;
    }
  }

  requireManager(principal: TenantUserPrincipal): void {
    if (!canManageAssistantIdentity(principal)) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Bạn không có quyền đổi Trợ lý AI của công ty.' });
    }
  }
}
