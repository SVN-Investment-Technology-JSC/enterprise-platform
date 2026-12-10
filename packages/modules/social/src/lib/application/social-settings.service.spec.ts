import type { SocialSettings, UpdateSocialSettingsRequest } from '@enterprise-platform/contracts-social';
import { SocialForbiddenError, SocialValidationError } from '../domain/social.error.js';
import type { SocialSettingsPort } from './ports/social-settings.port.js';
import type { SocialActor } from './social-actor.js';
import { SocialSettingsService } from './social-settings.service.js';
import { SocialTopicService } from './social-topic.service.js';
import type { SocialStore } from './social-store.port.js';

function actor(flags: Partial<SocialActor> = {}): SocialActor {
  return {
    tenantId: 't',
    userId: 'u',
    displayName: 'U',
    isTenantAdmin: false,
    canRead: true,
    canWrite: true,
    canModerate: false,
    canManage: false,
    ...flags,
  };
}

function fakePort() {
  let value: SocialSettings = { wallRequireApproval: false };
  const port: SocialSettingsPort = {
    get: async () => value,
    update: async (_tenant: string, patch: UpdateSocialSettingsRequest) => {
      value = { ...value, ...patch };
      return value;
    },
  };
  return port;
}

describe('SocialSettingsService (MX-01, MX-02)', () => {
  it('duyệt mọi bài lên Tường: cần social.settings.manage hoặc social.manage, thành viên thường không đổi được', async () => {
    const service = new SocialSettingsService(fakePort());
    await expect(service.update(actor(), { wallRequireApproval: true })).rejects.toBeInstanceOf(SocialForbiddenError);
    // Chỉ quản lý chuyên mục thì chưa đổi được cài đặt.
    await expect(service.update(actor({ canManageTopics: true }), { wallRequireApproval: true })).rejects.toBeInstanceOf(
      SocialForbiddenError,
    );
    await expect(service.update(actor({ canManageSettings: true }), { wallRequireApproval: true })).resolves.toMatchObject({
      wallRequireApproval: true,
    });
    await expect(service.update(actor({ canManage: true }), { wallRequireApproval: false })).resolves.toMatchObject({
      wallRequireApproval: false,
    });
  });

  it('chỉ quản trị tenant bật tắt "chỉ người được cấp quyền mới xem, đăng bài"; giá trị phải là boolean', async () => {
    const service = new SocialSettingsService(fakePort());
    await expect(service.update(actor({ canManage: true, canManageSettings: true }), { enforceMemberPermissions: true })).rejects.toBeInstanceOf(
      SocialForbiddenError,
    );
    await expect(service.update(actor({ isTenantAdmin: true }), { enforceMemberPermissions: 'yes' as never })).rejects.toBeInstanceOf(
      SocialValidationError,
    );
    await expect(service.update(actor({ isTenantAdmin: true }), { enforceMemberPermissions: true })).resolves.toMatchObject({
      enforceMemberPermissions: true,
    });
    // Cài đặt duyệt bài đổi riêng, không đụng cờ quyền.
    await expect(service.update(actor({ canManageSettings: true }), { wallRequireApproval: true })).resolves.toMatchObject({
      wallRequireApproval: true,
      enforceMemberPermissions: true,
    });
  });
});

describe('SocialTopicService: quyền quản lý chuyên mục (MX-02)', () => {
  const store = {
    topics: {
      list: jest.fn(async () => []),
      insert: jest.fn(async () => undefined),
      findById: jest.fn(async (_t: string, id: string) => ({ id, name: 'Tin tức', isActive: true, postCount: 0 })),
      update: jest.fn(async () => undefined),
      remove: jest.fn(async () => undefined),
    },
  } as unknown as SocialStore;

  it('social.topic.manage tạo được chuyên mục; thành viên thường và người chỉ quản lý cài đặt thì không', async () => {
    const service = new SocialTopicService(store);
    await expect(service.create(actor(), { name: 'Tin tức' })).rejects.toBeInstanceOf(SocialForbiddenError);
    await expect(service.create(actor({ canManageSettings: true }), { name: 'Tin tức' })).rejects.toBeInstanceOf(SocialForbiddenError);
    await expect(service.create(actor({ canManageTopics: true }), { name: 'Tin tức' })).resolves.toMatchObject({ name: 'Tin tức' });
    await expect(service.create(actor({ canManage: true }), { name: 'Sự kiện' })).resolves.toBeDefined();
  });
});
