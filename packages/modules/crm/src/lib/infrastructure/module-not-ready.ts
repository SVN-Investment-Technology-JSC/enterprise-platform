import { Logger } from '@nestjs/common';

/**
 * Sự kiện thuộc phần Bán hàng đã biết nhưng chưa xử lý được (migration chưa chạy, phân hệ chưa sẵn sàng): KHÔNG được ack.
 * Worker đổi thành lỗi tạm để thử lại, hết lượt thì vào DLQ (còn nguyên để phát lại).
 */
export class ModuleNotReadyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModuleNotReadyError';
  }
}

const notReadyLogger = new Logger('CrmEvents');

export function requireReady(ready: boolean, tenantId: string, type: string, what: string): void {
  if (ready) return;
  const message = `Bán hàng chưa sẵn sàng nhận ${type} (tenant ${tenantId}): chưa chạy migration ${what}`;
  notReadyLogger.warn(message);
  throw new ModuleNotReadyError(message);
}

