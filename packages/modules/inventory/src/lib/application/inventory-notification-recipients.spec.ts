import type { SettingsEntry } from '@enterprise-platform/contracts-inventory';
import { InventoryApplication, type InventoryActor } from './inventory.application.js';
import { INVENTORY_SETTINGS_DEFAULTS, normalizeInventorySetting } from './inventory-settings.js';
import type { InventoryOrganizationPort } from './organization.port.js';
import type { InventoryStore } from './inventory-store.port.js';
import type { StockDocumentStore } from './stock-document-store.port.js';

const POSITION = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

const manager: InventoryActor = { tenantId: 't1', userId: 'u1', displayName: 'Hải', canManage: true, canWriteTransactions: true };
const clerk: InventoryActor = { ...manager, userId: 'u2', canManage: false };

function setup(positions: string[] = [POSITION]) {
  const settings = {
    get: jest.fn(async () => null),
    list: jest.fn(async () => []),
    put: jest.fn(async (_t: string, key: string, value: unknown): Promise<SettingsEntry<unknown>> => ({
      key,
      value,
      version: 1,
      updatedAt: new Date(0).toISOString(),
    })),
  };
  const organization: InventoryOrganizationPort = {
    positions: jest.fn(async () => positions.map((id) => ({ id, name: `Chức danh ${id.slice(0, 2)}` }))),
    heldPositionIds: jest.fn(async () => []),
  };
  const app = new InventoryApplication(
    { settings } as unknown as InventoryStore,
    {} as StockDocumentStore,
    undefined,
    organization,
  );
  return { app, settings, organization };
}

describe('cài đặt người nhận thông báo của Kho', () => {
  it('mặc định chưa có ai nhận', () => {
    expect(INVENTORY_SETTINGS_DEFAULTS['notifications.recipients']).toEqual({ routes: {} });
  });

  it('chuẩn hoá: bỏ loại lạ, id không hợp lệ, id trùng và loại không còn ai nhận', () => {
    expect(
      normalizeInventorySetting('notifications.recipients', {
        routes: {
          ISSUE_REQUEST_CREATED: { positionIds: [POSITION, POSITION.toUpperCase(), 'abc'], userIds: [USER, 5] },
          STOCK_LOW: { positionIds: [], userIds: [] },
          KHONG_CO: { positionIds: [POSITION], userIds: [] },
        },
      }),
    ).toEqual({ routes: { ISSUE_REQUEST_CREATED: { positionIds: [POSITION], userIds: [USER] } } });
    expect(normalizeInventorySetting('notifications.recipients', 'hỏng')).toEqual({ routes: {} });
  });

  it('lưu bản đã chuẩn hoá khi chức danh có trong sơ đồ tổ chức', async () => {
    const { app, settings } = setup();
    await app.updateSetting(manager, 'notifications.recipients', {
      value: { routes: { RETURN_PENDING: { positionIds: [POSITION], userIds: [USER] } } },
      expectedVersion: 0,
    });
    expect(settings.put).toHaveBeenCalledWith(
      't1',
      'notifications.recipients',
      { routes: { RETURN_PENDING: { positionIds: [POSITION], userIds: [USER] } } },
      'u1',
      0,
      undefined,
    );
  });

  it('từ chối chức danh không còn trong sơ đồ tổ chức', async () => {
    const { app, settings } = setup([]);
    await expect(
      app.updateSetting(manager, 'notifications.recipients', {
        value: { routes: { STOCK_LOW: { positionIds: [POSITION], userIds: [] } } },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(settings.put).not.toHaveBeenCalled();
  });

  it('chỉ chọn nhân viên thì không cần sơ đồ tổ chức', async () => {
    const { app, organization } = setup();
    await app.updateSetting(manager, 'notifications.recipients', {
      value: { routes: { STOCK_LOW: { positionIds: [], userIds: [USER] } } },
    });
    expect(organization.positions).not.toHaveBeenCalled();
  });

  it('chỉ quản trị Kho được sửa', async () => {
    const { app } = setup();
    await expect(
      app.updateSetting(clerk, 'notifications.recipients', { value: { routes: {} } }),
    ).rejects.toBeDefined();
  });
});
