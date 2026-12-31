/** Loại chứng từ Kho nhận trao đổi và ý kiến. */
export type InventoryCommentTarget = 'stock_document' | 'material_proposal' | 'purchase_order' | 'issue_request';

export const INVENTORY_COMMENT_TARGETS: readonly InventoryCommentTarget[] = ['stock_document', 'material_proposal', 'purchase_order', 'issue_request'];

/** Độ dài tối đa của một ý kiến (ký tự, sau khi cắt khoảng trắng hai đầu). */
export const INVENTORY_COMMENT_MAX_LENGTH = 2000;

export interface InventoryComment {
  readonly id: string;
  readonly targetType: InventoryCommentTarget;
  readonly targetId: string;
  readonly authorId: string;
  readonly authorName: string;
  readonly body: string;
  readonly createdAt: string;
}

export interface CreateInventoryCommentRequest {
  readonly targetType: InventoryCommentTarget;
  readonly targetId: string;
  readonly body: string;
}
