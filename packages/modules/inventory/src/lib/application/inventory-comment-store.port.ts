import type { InventoryComment, InventoryCommentTarget } from '@enterprise-platform/contracts-inventory';

export const INVENTORY_COMMENT_STORE = Symbol('INVENTORY_COMMENT_STORE');

export interface NewInventoryComment {
  readonly targetType: InventoryCommentTarget;
  readonly targetId: string;
  readonly authorId: string;
  readonly authorName: string;
  readonly body: string;
}

/** Lưu trao đổi và ý kiến trên chứng từ Kho (`inventory_schema.document_comments`). */
export interface InventoryCommentStore {
  /** Chứng từ có tồn tại trong schema Kho không (phiếu yêu cầu xuất nằm ở bảng phiếu kho). */
  targetExists(tenantId: string, targetType: InventoryCommentTarget, targetId: string): Promise<boolean>;
  list(tenantId: string, targetType: InventoryCommentTarget, targetId: string): Promise<InventoryComment[]>;
  create(tenantId: string, input: NewInventoryComment): Promise<InventoryComment>;
}
