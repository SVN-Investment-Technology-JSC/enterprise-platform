import { randomUUID } from 'node:crypto';
import {
  CHAT_ALIAS_MAX_LENGTH,
  type ChatContactAliasList,
  type SetChatContactAliasResponse,
} from '@enterprise-platform/contracts-chat';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import * as aliases from './chat-alias.store.js';
import { writeChatSignal } from './chat-events.js';
import * as store from './chat.store.js';
import type { ChatDatabases } from './chat.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Tính năng này chưa sẵn sàng cho doanh nghiệp của bạn, vui lòng thử lại sau khi hệ thống được cập nhật.',
  );
}

/** Chuẩn hoá tên gợi nhớ: gọn khoảng trắng; rỗng hoặc null là xoá (trả null). */
export function cleanAlias(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new BadRequestException('Tên gợi nhớ không hợp lệ.');
  const alias = value.replace(/\s+/g, ' ').trim();
  if (!alias) return null;
  if (CONTROL_CHARS.test(alias)) throw new BadRequestException('Tên gợi nhớ không hợp lệ.');
  if (alias.length > CHAT_ALIAS_MAX_LENGTH) {
    throw new BadRequestException(`Tên gợi nhớ tối đa ${CHAT_ALIAS_MAX_LENGTH} ký tự.`);
  }
  return alias;
}

/**
 * Tên gợi nhớ riêng của từng người cho đồng nghiệp. Chỉ chủ của tên đọc và sửa được (id lấy từ phiên đăng nhập, không
 * nhận từ client); tên thật, tag tên và thông báo của máy chủ không bị ảnh hưởng.
 */
export class ChatAliasService {
  constructor(
    private readonly databases: ChatDatabases,
    private readonly newId: () => string = randomUUID,
  ) {}

  async list(principal: TenantUserPrincipal): Promise<ChatContactAliasList> {
    const pool = await this.databases.pool(principal.tenantId);
    try {
      return { aliases: await aliases.listAliases(pool, principal.userId) };
    } catch (error) {
      if (aliases.isMissingAliasTable(error)) return { aliases: [] };
      throw error;
    }
  }

  async set(principal: TenantUserPrincipal, userId: unknown, input: unknown): Promise<SetChatContactAliasResponse> {
    if (typeof userId !== 'string' || !UUID.test(userId)) throw new BadRequestException('Người nhận không hợp lệ.');
    const targetId = userId.toLowerCase();
    if (targetId === principal.userId.toLowerCase()) throw new BadRequestException('Không đặt tên gợi nhớ cho chính mình.');
    const body = input as { alias?: unknown } | null | undefined;
    if (body === null || typeof body !== 'object' || !('alias' in body)) throw new BadRequestException('Thiếu tên gợi nhớ.');
    const alias = cleanAlias(body.alias);
    try {
      await this.databases.transaction(principal.tenantId, async (db) => {
        const [target] = await store.activeUsers(db, [targetId]);
        if (!target) throw new NotFoundException('Người này không còn hoạt động.');
        if (alias) await aliases.upsertAlias(db, principal.userId, targetId, alias);
        else await aliases.deleteAlias(db, principal.userId, targetId);
        // Đồng bộ các thiết bị khác của chính người này: dùng cuộc chung làm mốc vì tên gợi nhớ không thuộc cuộc nào.
        const company = await store.ensureCompanyConversation(db, principal.userId);
        await writeChatSignal(
          db,
          {
            tenantId: principal.tenantId,
            conversationId: company.id,
            messageId: null,
            change: 'prefs.changed',
            actorUserId: principal.userId,
            audience: 'members',
            recipientUserIds: [principal.userId],
          },
          this.newId,
        );
      });
    } catch (error) {
      if (aliases.isMissingAliasTable(error)) throw unavailable();
      throw error;
    }
    return { userId: targetId, alias };
  }
}
