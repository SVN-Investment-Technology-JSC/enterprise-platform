import { CONNECT_FEATURE_KEY, CONNECT_PERMISSIONS, type ConnectCallSettings, type ConnectCustomerCallPrefs } from '@enterprise-platform/contracts-connect';
import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { goiHopTablesReady, readCallSettings, readCustomerCallPrefs, writeCallSettings, writeCustomerCallPrefs } from './connect-call-settings.js';
import type { ConnectDatabases, ConnectLimits, CustomerPrincipal } from './connect-deps.js';
import { staffCan, type ConnectStaffService, type StaffPrincipal } from './connect-staff.service.js';
import * as store from './connect-store.js';

/**
 * Cài đặt "📞 Cuộc gọi & họp online": của CÔNG TY (nhân viên quản lý hộp thư khách chỉnh; mọi người có quyền hộp thư khách đọc để giao diện biết nút nào hiện) và thiết bị
 * mặc định của từng KHÁCH (Cài đặt của khách, phần W1 vẽ giao diện).
 */
export class ConnectGoiHopService {
  constructor(
    private readonly databases: ConnectDatabases,
    private readonly limits: ConnectLimits,
    private readonly staff: Pick<ConnectStaffService, 'chatFor'>,
  ) {}

  async settings(p: StaffPrincipal): Promise<ConnectCallSettings> {
    await this.staff.chatFor(p);
    return readCallSettings(await this.databases.pool(p.tenantId));
  }

  /** Ghi cài đặt: cần `connect.inbox.manage` (hoặc quản trị công ty). Có nhật ký. */
  async updateSettings(p: StaffPrincipal, body: Partial<Record<keyof ConnectCallSettings, unknown>>): Promise<ConnectCallSettings> {
    await this.limits.assertFeature(p.tenantId, CONNECT_FEATURE_KEY);
    if (!staffCan(p, CONNECT_PERMISSIONS.inboxManage)) throw new ForbiddenException('Bạn chưa được cấp quyền quản lý hộp thư khách.');
    return this.databases.transaction(p.tenantId, async (tx) => {
      if (!(await goiHopTablesReady(tx))) throw new ServiceUnavailableException('Cài đặt cuộc gọi & họp chưa sẵn sàng (chưa cập nhật dữ liệu).');
      const before = await readCallSettings(tx);
      const next = await writeCallSettings(tx, typeof body === 'object' && body !== null ? body : {}, p.userId);
      const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) => before[key as keyof ConnectCallSettings] !== value));
      await store.audit(tx, { actorType: 'staff', actorId: p.userId, action: 'call_settings.update', targetType: 'settings', targetId: null, detail: changed });
      return next;
    });
  }

  async prefs(c: CustomerPrincipal): Promise<ConnectCustomerCallPrefs> {
    return readCustomerCallPrefs(await this.databases.pool(c.tenantId), c.accountId);
  }

  async updatePrefs(c: CustomerPrincipal, body: Partial<Record<keyof ConnectCustomerCallPrefs, unknown>>): Promise<ConnectCustomerCallPrefs> {
    const db = await this.databases.pool(c.tenantId);
    if (!(await goiHopTablesReady(db))) throw new ServiceUnavailableException('Cài đặt cuộc gọi chưa sẵn sàng, vui lòng thử lại sau.');
    return writeCustomerCallPrefs(db, c.accountId, typeof body === 'object' && body !== null ? body : {});
  }
}
