import { PostgresPoolRegistry, TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import type { InventoryComment, InventoryCommentTarget } from '@enterprise-platform/contracts-inventory';
import type { Pool, QueryResultRow } from 'pg';
import type { InventoryCommentStore, NewInventoryComment } from '../application/inventory-comment-store.port.js';

type Row = QueryResultRow & Record<string, unknown>;

const LIST_LIMIT = 500;

/** Bảng chứa chứng từ theo loại; phiếu yêu cầu xuất cũng là một dòng của `stock_documents`. */
const TARGET_TABLE: Record<InventoryCommentTarget, string> = {
  stock_document: 'inventory_schema.stock_documents',
  issue_request: 'inventory_schema.stock_documents',
  material_proposal: 'inventory_schema.material_proposals',
  purchase_order: 'inventory_schema.purchase_orders',
};

function toComment(row: Row): InventoryComment {
  return {
    id: String(row['id']),
    targetType: String(row['target_type']) as InventoryCommentTarget,
    targetId: String(row['target_id']),
    authorId: String(row['author_id']),
    authorName: String(row['author_name']),
    body: String(row['body']),
    createdAt: row['created_at'] instanceof Date ? row['created_at'].toISOString() : String(row['created_at']),
  };
}

export class PostgresInventoryCommentStore implements InventoryCommentStore {
  constructor(
    private readonly references: TenantDatabaseRegistry,
    private readonly pools: PostgresPoolRegistry,
  ) {}

  private poolFor(tenantId: string): Promise<Pool> {
    return this.pools.forTenant(this.references.require(tenantId));
  }

  async targetExists(tenantId: string, targetType: InventoryCommentTarget, targetId: string): Promise<boolean> {
    const pool = await this.poolFor(tenantId);
    // Tên bảng lấy từ bảng tra cố định ở trên, không bao giờ từ dữ liệu người dùng.
    const result = await pool.query(`SELECT 1 FROM ${TARGET_TABLE[targetType]} WHERE id = $1`, [targetId]);
    return (result.rowCount ?? 0) > 0;
  }

  async list(tenantId: string, targetType: InventoryCommentTarget, targetId: string): Promise<InventoryComment[]> {
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `SELECT id, target_type, target_id, author_id, author_name, body, created_at
         FROM inventory_schema.document_comments
        WHERE target_type = $1 AND target_id = $2
        ORDER BY created_at, id
        LIMIT ${LIST_LIMIT}`,
      [targetType, targetId],
    );
    return result.rows.map(toComment);
  }

  async create(tenantId: string, input: NewInventoryComment): Promise<InventoryComment> {
    const pool = await this.poolFor(tenantId);
    const result = await pool.query<Row>(
      `INSERT INTO inventory_schema.document_comments (target_type, target_id, author_id, author_name, body)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, target_type, target_id, author_id, author_name, body, created_at`,
      [input.targetType, input.targetId, input.authorId, input.authorName, input.body],
    );
    return toComment(result.rows[0] as Row);
  }
}
