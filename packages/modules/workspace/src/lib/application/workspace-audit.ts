import { Logger } from '@nestjs/common';
import type { WorkspaceAuditEntry, WorkspaceStore } from './workspace-store.port.js';

const logger = new Logger('WorkspaceAudit');

/**
 * Ghi một dòng nhật ký hành động nhạy cảm (`workspace_audit_log`). Gọi SAU khi thao tác chính đã thành công. Nhật ký là
 * phụ: lỗi ghi (bảng chưa có ở bản triển khai cũ, mất kết nối) chỉ được ghi cảnh báo, không làm hỏng thao tác của người dùng.
 */
export async function recordWorkspaceAudit(
  store: WorkspaceStore,
  tenantId: string,
  entry: WorkspaceAuditEntry,
): Promise<void> {
  if (!store.audit) return;
  try {
    await store.audit.record(tenantId, entry);
  } catch (error) {
    logger.warn(`Không ghi được nhật ký ${entry.action}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
