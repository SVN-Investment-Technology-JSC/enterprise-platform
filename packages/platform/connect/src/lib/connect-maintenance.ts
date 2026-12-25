import type { ConnectAccessLog } from './connect-access-log.js';
import type { ConnectDatabases } from './connect-deps.js';
import type { ConnectStorage } from './connect-files.js';
import type { ConnectPlatformStore } from './connect-platform-store.js';
import * as store from './connect-store.js';

/**
 * Dọn định kỳ (API, vài giờ một lần): (1) tệp khách/nhân viên xin tải lên nhưng không hoàn tất hoặc không gắn tin quá 24 giờ: xoá bản ghi VÀ object trong kho
 * (tệp tải lên mà không gọi "hoàn tất" trước đây không bao giờ bị dọn); (2) phiên khách hết hạn/thu hồi quá 30 ngày; (3) dữ liệu hết hạn ở DB nền tảng
 * (ghép thiết bị, yêu cầu OTP, nhật ký OTP, phiên danh tính); (4) nhật ký truy cập của khách (NĐ 147/2024): bù dòng đăng nhập / hết phiên / thu hồi từ bảng phiên
 * TRƯỚC khi xoá phiên cũ, rồi xoá dòng quá thời hạn giữ (Super admin đặt, tối thiểu 24 tháng). Chạy lại nhiều lần hay nhiều replica cùng lúc đều an toàn
 * (chỉ xoá dòng quá hạn, ghi trùng bị bỏ qua). Lượt đầu chạy vài phút sau khi api khởi động (api hay được deploy lại trước 6 giờ).
 */
export class ConnectMaintenance {
  private timer: ReturnType<typeof setInterval> | undefined;
  private first: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly platform: ConnectPlatformStore,
    private readonly databases: ConnectDatabases,
    private readonly storage: ConnectStorage,
    private readonly accessLog: ConnectAccessLog | null = null,
  ) {}

  async sweep(): Promise<{ attachments: number; sessions: number; accessLogged: number; accessPurged: number; platform: Awaited<ReturnType<ConnectPlatformStore['purgeExpired']>> }> {
    let attachments = 0;
    let sessions = 0;
    let accessLogged = 0;
    let accessPurged = 0;
    for (const tenantId of await this.platform.activeTenantIds()) {
      try {
        const db = await this.databases.pool(tenantId);
        if (!(await db.query<{ r: string | null }>(`SELECT to_regclass('connect_schema.attachments')::text AS r`)).rows[0]?.r) continue;
        const keys = await store.takeAllStaleAttachments(db, 24);
        if (keys.length > 0) await this.storage.deleteObjects(keys).catch(() => undefined);
        attachments += keys.length;
        // Nhật ký truy cập phải có đủ phiên TRƯỚC khi phiên cũ bị xoá; ghi nhật ký lỗi thì giữ phiên lại cho lượt sau.
        let logged = true;
        if (this.accessLog) {
          try {
            accessLogged += await this.accessLog.syncCompanySessions(tenantId, db);
            accessPurged += await this.accessLog.purgeCompany(db);
          } catch {
            logged = false;
          }
        }
        if (logged) sessions += (await db.query(`DELETE FROM connect_schema.customer_sessions WHERE (expires_at < now() - interval '30 days') OR (revoked_at < now() - interval '30 days')`)).rowCount ?? 0;
      } catch {
        /* tenant chưa sẵn sàng (chưa có DB/migration): bỏ qua, lần sau thử lại */
      }
    }
    if (this.accessLog) {
      accessLogged += await this.accessLog.syncAccountSessions().catch(() => 0);
      const purged = await this.accessLog.purge().catch(() => ({ accessLog: 0, identityAudit: 0 }));
      accessPurged += purged.accessLog + purged.identityAudit;
    }
    return { attachments, sessions, accessLogged, accessPurged, platform: await this.platform.purgeExpired() };
  }

  start(intervalMs = 6 * 3_600_000, firstDelayMs = 3 * 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sweep().catch(() => undefined), intervalMs);
    this.timer.unref?.();
    this.first = setTimeout(() => void this.sweep().catch(() => undefined), firstDelayMs);
    this.first.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.first) clearTimeout(this.first);
    this.timer = undefined;
    this.first = undefined;
  }
}
