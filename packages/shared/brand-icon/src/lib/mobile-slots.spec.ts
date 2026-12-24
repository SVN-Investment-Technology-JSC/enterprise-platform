import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP_SHARED_MOBILE_USAGE, APP_SHARED_SLOTS } from './app-slots';
import {
  MOBILE_ICON_SLOTS,
  MOBILE_SHARED_SLOTS,
  MOBILE_SLOT_GROUP,
  buildMobileIconSlotsFile,
  mobileUsageOf,
} from './mobile-slots';
import {
  BUILT_IN_SLOT_GROUPS,
  ICON_SLOTS,
  getIconSlotMeta,
  isBuiltInSlotId,
  isReservedMobileSlotId,
  slotPlatforms,
} from './slots';

/**
 * Bản sao danh sách vị trí cho mobile. Mobile chép đúng tệp này vào `tool/mobile-icon-slots.json` và test của mobile so mã
 * dùng trong code với nó. Đổi danh sách vị trí mobile thì sinh lại tệp:
 *   UPDATE_MOBILE_ICON_SLOTS=1 npx jest packages/shared/brand-icon/src/lib/mobile-slots.spec.ts
 */
const FILE = join(__dirname, '..', '..', 'mobile', 'mobile-icon-slots.json');

describe('vị trí icon của ứng dụng di động', () => {
  it('tệp chép sang mobile khớp danh sách trong code', () => {
    const expected = `${JSON.stringify(buildMobileIconSlotsFile(), null, 2)}\n`;
    if (process.env['UPDATE_MOBILE_ICON_SLOTS'] === '1') writeFileSync(FILE, expected);
    expect(readFileSync(FILE, 'utf-8')).toBe(expected);
  });

  it('vị trí chỉ có trên mobile nằm trong danh mục có sẵn, mã mobile.*, nhóm Ứng dụng di động, có nhãn và mô tả', () => {
    expect(MOBILE_ICON_SLOTS.length).toBeGreaterThan(30);
    for (const slot of MOBILE_ICON_SLOTS) {
      expect(isBuiltInSlotId(slot.id)).toBe(true);
      expect(slot.id.startsWith('mobile.')).toBe(true);
      expect(slot.group).toBe(MOBILE_SLOT_GROUP);
      expect(slot.label).toMatch(/\(mobile\)$/);
      expect(slot.description.length).toBeGreaterThan(10);
      expect(slotPlatforms(slot)).toEqual(['mobile']);
    }
    expect(BUILT_IN_SLOT_GROUPS.find((group) => group.key === MOBILE_SLOT_GROUP)?.label).toBe('Ứng dụng di động');
  });

  it('vị trí web dùng lại trên mobile là vị trí web có sẵn, không trùng, có ghi chú chỗ hiện trên mobile', () => {
    const ids = MOBILE_SHARED_SLOTS.map((slot) => slot.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { id, mobileUsage } of MOBILE_SHARED_SLOTS) {
      expect(getIconSlotMeta(id)).toBeDefined();
      expect(id.startsWith('mobile.')).toBe(false);
      expect(mobileUsage.length).toBeGreaterThan(10);
      expect(slotPlatforms({ id })).toEqual(['web', 'mobile']);
    }
    // Ví dụ đúng yêu cầu: đổi icon Phân hệ Nhân sự hay mục Phép năm trên web thì mobile đổi theo.
    expect(mobileUsageOf('sidebar.hrm.leave')).toBeDefined();
    expect(mobileUsageOf('module.hrm')).toBeDefined();
  });

  it('vị trí web không dùng trên mobile và vị trí tùy chỉnh chỉ có nền tảng web', () => {
    expect(slotPlatforms({ id: 'nav.tenants' })).toEqual(['web']);
    expect(slotPlatforms({ id: 'custom.help', isCustom: true })).toEqual(['web']);
    const webOnly = ICON_SLOTS.filter((slot) => slotPlatforms(slot).length === 1 && slotPlatforms(slot)[0] === 'web');
    expect(webOnly.length).toBeGreaterThan(0);
  });

  it('vị trí dùng chung bổ sung (app-slots) nằm trong danh mục có sẵn, đúng nhóm có sẵn, có icon mặc định và chỗ hiện trên mobile', () => {
    const groups = new Set(BUILT_IN_SLOT_GROUPS.map((group) => group.key));
    expect(APP_SHARED_SLOTS.length).toBe(APP_SHARED_MOBILE_USAGE.length);
    for (const slot of APP_SHARED_SLOTS) {
      expect(isBuiltInSlotId(slot.id)).toBe(true);
      expect(slot.id.startsWith('mobile.')).toBe(false);
      expect(groups.has(slot.group)).toBe(true);
      expect(slot.group).not.toBe(MOBILE_SLOT_GROUP);
      expect(slot.label.trim().length).toBeGreaterThan(3);
      expect(slot.description).toMatch(/^Mặc định: \S/);
      expect(slotPlatforms(slot)).toEqual(['web', 'mobile']);
      expect((mobileUsageOf(slot.id) ?? '').length).toBeGreaterThan(10);
    }
    for (const group of ['account', 'chat', 'call', 'calendar', 'notification', 'admin', 'common', 'connect']) {
      expect(groups.has(group)).toBe(true);
    }
  });

  it('đủ vị trí đã chốt cho mobile: toàn bộ ERP Connect, QR công ty, email khôi phục, quên mật khẩu, thông báo Ứng dụng di động', () => {
    const file = buildMobileIconSlotsFile();
    const shared = new Set(file.slots.filter((slot) => slot.kind === 'shared').map((slot) => slot.id));
    for (const id of ['connect.action.company-qr', 'profile.recovery-email', 'auth.forgot-password', 'notification.app', 'notification.crm']) {
      expect(shared.has(id)).toBe(true);
    }
    // Mọi vị trí ERP Connect có sẵn (kể cả 12 dòng Cài đặt của cổng khách) đều có trên mobile.
    const connect = ICON_SLOTS.filter((slot) => slot.group === 'connect').map((slot) => slot.id);
    expect(connect.filter((id) => id.startsWith('connect.portal.settings.'))).toHaveLength(12);
    expect(connect.filter((id) => !shared.has(id))).toEqual([]);
    // Một mã chỉ một loại: không vừa riêng mobile vừa dùng chung.
    const ids = file.slots.map((slot) => slot.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('tiền tố mobile. dành riêng cho vị trí có sẵn', () => {
    expect(isReservedMobileSlotId('mobile.foo')).toBe(true);
    expect(isReservedMobileSlotId('custom.mobile')).toBe(false);
  });
});
