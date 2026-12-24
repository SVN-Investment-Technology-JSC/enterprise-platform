import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

  it('tiền tố mobile. dành riêng cho vị trí có sẵn', () => {
    expect(isReservedMobileSlotId('mobile.foo')).toBe(true);
    expect(isReservedMobileSlotId('custom.mobile')).toBe(false);
  });
});
