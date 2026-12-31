import { HttpException } from '@nestjs/common';
import { PROJECT_TAB_CONFIG_MAX_BYTES, type ProjectTabConfig } from '@enterprise-platform/contracts-workspace';
import type { WorkspaceActor } from '../application/workspace.application.js';
import type { StoredUserSetting, WorkspaceUserSettingsStore } from '../application/workspace-user-settings.port.js';
import { WorkspaceUserSettingsService } from '../application/workspace-user-settings.service.js';
import { WorkspaceSchemaNotReadyError } from '../domain/workspace.error.js';
import { WorkspaceUserSettingsController } from './workspace-user-settings.controller.js';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const actor = (userId = ME, patch: Partial<WorkspaceActor> = {}): WorkspaceActor =>
  ({ tenantId: 't-1', userId, displayName: 'Tôi', isTenantAdmin: false, canManage: false, canWriteTasks: false, ...patch }) as WorkspaceActor;

/** Kho trong bộ nhớ, khoá theo tenant + người dùng + khoá tuỳ chọn. */
function memoryStore(): WorkspaceUserSettingsStore & { readonly rows: Map<string, StoredUserSetting> } {
  const rows = new Map<string, StoredUserSetting>();
  const id = (tenantId: string, userId: string, key: string) => `${tenantId}|${userId}|${key}`;
  return {
    rows,
    get: jest.fn(async (tenantId: string, userId: string, key: string) => rows.get(id(tenantId, userId, key))),
    put: jest.fn(async (tenantId: string, userId: string, key: string, value: unknown) => {
      const stored = { value: JSON.parse(JSON.stringify(value)) as unknown, updatedAt: new Date('2026-12-29T03:00:00.000Z') };
      rows.set(id(tenantId, userId, key), stored);
      return stored;
    }),
  };
}

const CONFIG: ProjectTabConfig = {
  order: ['active', 'custom-a', 'all'],
  enabled: ['active', 'custom-a', 'all'],
  known: ['active', 'all'],
  custom: [{ id: 'custom-a', name: 'Tab A', role: 'manage', status: 'open', groups: [[{ field: 'name', text: 'cầu' }]] }],
};

function setup() {
  const store = memoryStore();
  const controller = new WorkspaceUserSettingsController(new WorkspaceUserSettingsService(store));
  return { store, controller };
}

describe('tuỳ chọn riêng của người dùng (GET/PUT v1/me/settings/:key)', () => {
  it('chưa lưu thì value rỗng; lưu rồi đọc lại đúng bản đã chuẩn hoá', async () => {
    const { controller } = setup();
    await expect(controller.get({ workspaceActor: actor() }, 'project-tabs')).resolves.toEqual({
      key: 'project-tabs',
      value: null,
      updatedAt: null,
    });
    const saved = await controller.put({ workspaceActor: actor() }, 'project-tabs', { value: CONFIG });
    expect(saved).toEqual({ key: 'project-tabs', value: CONFIG, updatedAt: '2026-12-29T03:00:00.000Z' });
    await expect(controller.get({ workspaceActor: actor() }, 'project-tabs')).resolves.toMatchObject({ value: CONFIG });
  });

  it('chỉ của chính người gọi: người khác (và tenant khác) không thấy, body không chọn được người dùng', async () => {
    const { controller, store } = setup();
    await controller.put({ workspaceActor: actor() }, 'project-tabs', { value: CONFIG, userId: OTHER });
    expect(store.put).toHaveBeenCalledWith('t-1', ME, 'project-tabs', expect.anything());
    await expect(controller.get({ workspaceActor: actor(OTHER) }, 'project-tabs')).resolves.toMatchObject({ value: null });
    await expect(
      controller.get({ workspaceActor: actor(ME, { tenantId: 't-2' }) }, 'project-tabs'),
    ).resolves.toMatchObject({ value: null });
    // Quản trị tenant cũng chỉ đọc được của chính mình.
    await expect(
      controller.get({ workspaceActor: actor(OTHER, { isTenantAdmin: true }) }, 'project-tabs'),
    ).resolves.toMatchObject({ value: null });
  });

  it('chuẩn hoá trước khi lưu: bỏ phần lạ, tab tự tạo hỏng, cắt tên dài', async () => {
    const { controller, store } = setup();
    await controller.put({ workspaceActor: actor() }, 'project-tabs', {
      value: {
        ...CONFIG,
        order: [...CONFIG.order, 42, ''],
        extra: 'rác',
        custom: [...CONFIG.custom, { id: 'custom-b', name: 'x'.repeat(90), role: 'any', status: 'any' }, { id: 'hỏng', role: 'nope' }],
      },
    });
    const stored = store.rows.get(`t-1|${ME}|project-tabs`)?.value as ProjectTabConfig & { extra?: unknown };
    expect(stored.order).toEqual(CONFIG.order);
    expect(stored.extra).toBeUndefined();
    expect(stored.custom.map((entry) => entry.id)).toEqual(['custom-a', 'custom-b']);
    expect(stored.custom[1]?.name).toHaveLength(40);
  });

  it('sai dạng, thiếu giá trị hoặc quá cỡ thì 400, không ghi', async () => {
    const { controller, store } = setup();
    for (const body of [undefined, {}, { value: null }, { value: 'chuỗi' }, { value: { order: 'x', enabled: [] } }, { value: [] }]) {
      await expect(controller.put({ workspaceActor: actor() }, 'project-tabs', body)).rejects.toMatchObject({ status: 400 });
    }
    const huge = {
      ...CONFIG,
      custom: Array.from({ length: 20 }, (_, index) => ({
        id: `custom-${index}`,
        name: `Tab ${index}`,
        role: 'any',
        status: 'any',
        groups: Array.from({ length: 5 }, () => [{ field: 'owner', values: Array.from({ length: 200 }, (_, n) => `${OTHER}-${n}`) }]),
      })),
    };
    expect(JSON.stringify(huge).length).toBeGreaterThan(PROJECT_TAB_CONFIG_MAX_BYTES);
    await expect(controller.put({ workspaceActor: actor() }, 'project-tabs', { value: huge })).rejects.toMatchObject({
      status: 400,
      response: expect.objectContaining({ code: 'VALIDATION' }),
    });
    expect(store.put).not.toHaveBeenCalled();
  });

  it('khoá lạ thì 404 (kho không chứa dữ liệu tuỳ ý)', async () => {
    const { controller, store } = setup();
    await expect(controller.get({ workspaceActor: actor() }, 'toString')).rejects.toMatchObject({ status: 404 });
    await expect(controller.put({ workspaceActor: actor() }, 'bat-ky', { value: {} })).rejects.toMatchObject({ status: 404 });
    expect(store.put).not.toHaveBeenCalled();
  });

  it('dữ liệu đã lưu bị hỏng thì đọc ra như chưa lưu', async () => {
    const { controller, store } = setup();
    store.rows.set(`t-1|${ME}|project-tabs`, { value: { order: 3 }, updatedAt: new Date() });
    await expect(controller.get({ workspaceActor: actor() }, 'project-tabs')).resolves.toEqual({
      key: 'project-tabs',
      value: null,
      updatedAt: null,
    });
  });

  it('thiếu ngữ cảnh người dùng đã xác minh thì 401; bảng chưa có thì 503', async () => {
    const { controller } = setup();
    await expect(controller.get({}, 'project-tabs')).rejects.toBeInstanceOf(HttpException);
    await expect(controller.get({}, 'project-tabs')).rejects.toMatchObject({ status: 401 });
    const notReady = new WorkspaceUserSettingsController(
      new WorkspaceUserSettingsService({
        get: jest.fn().mockRejectedValue(new WorkspaceSchemaNotReadyError()),
        put: jest.fn(),
      }),
    );
    await expect(notReady.get({ workspaceActor: actor() }, 'project-tabs')).rejects.toMatchObject({ status: 503 });
  });
});
