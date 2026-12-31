import {
  INVENTORY_COMMENT_MAX_LENGTH,
  INVENTORY_COMMENT_TARGETS,
  type CreateInventoryCommentRequest,
  type InventoryComment,
  type InventoryCommentTarget,
} from '@enterprise-platform/contracts-inventory';
import { InventoryError } from '../domain/inventory.error.js';
import type { InventoryCommentStore } from './inventory-comment-store.port.js';
import type { InventoryActor } from './inventory.application.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseTarget(targetType: unknown, targetId: unknown): { type: InventoryCommentTarget; id: string } {
  const type = String(targetType ?? '');
  if (!(INVENTORY_COMMENT_TARGETS as readonly string[]).includes(type)) {
    throw new InventoryError('COMMENT_TARGET_INVALID', 'Loại chứng từ nhận ý kiến không hợp lệ.', 400);
  }
  const id = String(targetId ?? '').trim();
  if (!UUID_PATTERN.test(id)) {
    throw new InventoryError('COMMENT_TARGET_INVALID', 'Mã chứng từ nhận ý kiến không hợp lệ.', 400);
  }
  return { type: type as InventoryCommentTarget, id };
}

/**
 * Trao đổi và ý kiến trên chứng từ Kho. Đọc và gửi đều chỉ cần vào được Kho (guard đã kiểm): người duyệt có thể không
 * phải thủ kho nhưng vẫn cần góp ý. Nội dung chỉ ghi thêm, không sửa, không xoá.
 */
export class InventoryCommentService {
  constructor(private readonly store: InventoryCommentStore) {}

  async list(actor: InventoryActor, query: { targetType?: unknown; targetId?: unknown }): Promise<InventoryComment[]> {
    const target = parseTarget(query?.targetType, query?.targetId);
    await this.assertExists(actor, target.type, target.id);
    return this.store.list(actor.tenantId, target.type, target.id);
  }

  async create(actor: InventoryActor, request: Partial<CreateInventoryCommentRequest>): Promise<InventoryComment> {
    const target = parseTarget(request?.targetType, request?.targetId);
    const body = String(request?.body ?? '').trim();
    if (!body) throw new InventoryError('COMMENT_EMPTY', 'Nhập nội dung ý kiến trước khi gửi.', 400);
    if (body.length > INVENTORY_COMMENT_MAX_LENGTH) {
      throw new InventoryError('COMMENT_TOO_LONG', `Ý kiến tối đa ${INVENTORY_COMMENT_MAX_LENGTH} ký tự.`, 400);
    }
    await this.assertExists(actor, target.type, target.id);
    return this.store.create(actor.tenantId, {
      targetType: target.type,
      targetId: target.id,
      authorId: actor.userId,
      authorName: actor.displayName?.trim() || 'Người dùng',
      body,
    });
  }

  private async assertExists(actor: InventoryActor, type: InventoryCommentTarget, id: string): Promise<void> {
    if (!(await this.store.targetExists(actor.tenantId, type, id))) {
      throw new InventoryError('COMMENT_TARGET_NOT_FOUND', 'Không tìm thấy chứng từ cần trao đổi.', 404);
    }
  }
}
