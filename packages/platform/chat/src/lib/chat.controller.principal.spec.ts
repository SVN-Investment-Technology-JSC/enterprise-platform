import type { Request } from 'express';
import { ChatController } from './chat.controller.js';
import { ChatAliasController } from './chat-alias.controller.js';

jest.mock('@enterprise-platform/platform-identity', () => ({
  TenantCoreAccess: class TenantCoreAccess {},
}));

/**
 * Token đăng nhập không mang quyền, nên các route chạm cuộc chat chung toàn công ty (cờ `canManage`, đổi tên, đổi ảnh)
 * phải giải quyền từ DB qua `authorizedPrincipal`; nếu không `core.chat.company.manage` không bao giờ có hiệu lực.
 */
describe('Chat: nguồn người dùng của từng route', () => {
  const plain = { userId: 'u', tenantId: 't', permissions: [] };
  const resolved = { userId: 'u', tenantId: 't', permissions: ['core.chat.company.manage'] };
  const request = {} as Request;

  function make() {
    const access = {
      principal: jest.fn().mockResolvedValue(plain),
      authorizedPrincipal: jest.fn().mockResolvedValue(resolved),
      requireCsrf: jest.fn(),
    };
    const chat = {
      conversations: jest.fn().mockResolvedValue({}),
      company: jest.fn().mockResolvedValue({}),
      conversation: jest.fn().mockResolvedValue({}),
      messages: jest.fn().mockResolvedValue({}),
      updateConversation: jest.fn().mockResolvedValue({}),
      setGroupAvatar: jest.fn().mockResolvedValue({}),
      removeGroupAvatar: jest.fn().mockResolvedValue({}),
      send: jest.fn().mockResolvedValue({}),
      unread: jest.fn().mockResolvedValue({}),
    };
    return { access, chat, controller: new ChatController(access as never, chat as never) };
  }

  it('đọc danh sách, cuộc chung, chi tiết, tin nhắn: giải quyền để trả đúng canManage', async () => {
    const { access, chat, controller } = make();
    await controller.conversations(request);
    await controller.company(request);
    await controller.conversation(request, 'c');
    await controller.messages(request, 'c');
    expect(access.authorizedPrincipal).toHaveBeenCalledTimes(4);
    expect(chat.conversations).toHaveBeenCalledWith(resolved);
    expect(chat.company).toHaveBeenCalledWith(resolved);
    expect(chat.conversation).toHaveBeenCalledWith(resolved, 'c');
    expect(chat.messages.mock.calls[0][0]).toBe(resolved);
  });

  it('đổi tên và đổi/gỡ ảnh: giải quyền và vẫn đòi CSRF', async () => {
    const { access, chat, controller } = make();
    await controller.update(request, 'c', { title: 'Tên mới' });
    await controller.setAvatar(request, 'c', { attachmentId: 'a' } as never);
    await controller.removeAvatar(request, 'c');
    expect(access.authorizedPrincipal).toHaveBeenCalledTimes(3);
    expect(access.requireCsrf).toHaveBeenCalledTimes(3);
    expect(chat.updateConversation.mock.calls[0][0]).toBe(resolved);
    expect(chat.setGroupAvatar.mock.calls[0][0]).toBe(resolved);
    expect(chat.removeGroupAvatar.mock.calls[0][0]).toBe(resolved);
  });

  it('route không đụng cuộc chung (số chưa đọc) vẫn dùng đường nhẹ, không truy vấn quyền', async () => {
    const { access, controller } = make();
    await controller.unread(request);
    expect(access.principal).toHaveBeenCalledTimes(1);
    expect(access.authorizedPrincipal).not.toHaveBeenCalled();
  });

  it('đặt tên gợi nhớ (PUT) phải qua CSRF trước khi chạm dịch vụ', async () => {
    const access = {
      principal: jest.fn().mockResolvedValue(plain),
      requireCsrf: jest.fn(() => {
        throw new Error('csrf');
      }),
    };
    const aliases = { set: jest.fn(), list: jest.fn() };
    const controller = new ChatAliasController(access as never, aliases as never);
    await expect(controller.set(request, 'u2', { alias: 'x' })).rejects.toThrow('csrf');
    expect(aliases.set).not.toHaveBeenCalled();
  });
});
