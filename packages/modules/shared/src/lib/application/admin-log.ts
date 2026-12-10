import { Logger } from '@nestjs/common';
import type { SharedActor } from './shared-actor.js';
import type { SharedAdminLogEntry, SharedStore } from './shared-store.port.js';

const logger = new Logger('SharedAdminLog');

/**
 * Ghi nhật ký quản trị của Tài liệu chung sau khi thao tác đã thành công. Lỗi ghi (bảng chưa có, mất kết nối) chỉ cảnh
 * báo, không làm hỏng thao tác chính: nhật ký là dấu vết, không phải một phần của giao dịch nghiệp vụ.
 */
export async function recordAdminLog(store: SharedStore, actor: SharedActor, entry: SharedAdminLogEntry): Promise<void> {
  try {
    await store.adminLog?.record(actor.tenantId, actor.userId, entry);
  } catch (error) {
    logger.warn(`Không ghi được nhật ký quản trị (${entry.action}): ${error instanceof Error ? error.message : String(error)}`);
  }
}
