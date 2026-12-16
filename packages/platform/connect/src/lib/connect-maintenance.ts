import type { ConnectDatabases } from './connect-deps.js';
import type { ConnectStorage } from './connect-files.js';
import type { ConnectPlatformStore } from './connect-platform-store.js';
import * as store from './connect-store.js';

/**
 * Dọn định kỳ (API, vài giờ một lần): (1) tệp khách/nhân viên xin tải lên nhưng không hoàn tất hoặc không gắn tin quá 24 giờ: xoá bản ghi VÀ object trong kho
 * (tệp tải lên mà không gọi "hoàn tất" trước đây không bao giờ bị dọn); (2) phiên khách hết hạn/thu hồi quá 30 ngày; (3) dữ liệu hết hạn ở DB nền tảng
 * (ghép thiết bị, yêu cầu OTP, nhật ký OTP, phiên danh tính). Chạy lại nhiều lần hay nhiều replica cùng lúc đều an toàn (chỉ xoá dòng quá hạn).
 */
export class ConnectMaintenance {
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly platform: ConnectPlatformStore,
    private readonly databases: ConnectDatabases,
    private readonly storage: ConnectStorage,
  ) {}

  async sweep(): Promise<{ attachments: number; sessions: number; platform: Awaited<ReturnType<ConnectPlatformStore['purgeExpired']>> }> {
    let attachments = 0;
    let sessions = 0;
    for (const tenantId of await this.platform.activeTenantIds()) {
      try {
        const db = await this.databases.pool(tenantId);
        if (!(await db.query<{ r: string | null }>(`SELECT to_regclass('connect_schema.attachments')::text AS r`)).rows[0]?.r) continue;
        const keys = await store.takeAllStaleAttachments(db, 24);
        if (keys.length > 0) await this.storage.deleteObjects(keys).catch(() => undefined);
        attachments += keys.length;
        sessions += (await db.query(`DELETE FROM connect_schema.customer_sessions WHERE (expires_at < now() - interval '30 days') OR (revoked_at < now() - interval '30 days')`)).rowCount ?? 0;
      } catch {
        /* tenant chưa sẵn sàng (chưa có DB/migration): bỏ qua, lần sau thử lại */
      }
    }
    return { attachments, sessions, platform: await this.platform.purgeExpired() };
  }

  start(intervalMs = 6 * 3_600_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sweep().catch(() => undefined), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
