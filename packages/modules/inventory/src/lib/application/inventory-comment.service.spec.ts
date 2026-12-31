import type { InventoryComment, InventoryCommentTarget } from '@enterprise-platform/contracts-inventory';
import { InventoryError } from '../domain/inventory.error.js';
import type { InventoryCommentStore, NewInventoryComment } from './inventory-comment-store.port.js';
import { InventoryCommentService } from './inventory-comment.service.js';
import type { InventoryActor } from './inventory.application.js';

const ID = '11111111-1111-4111-8111-111111111111';
const actor = { tenantId: 'tenant', userId: '22222222-2222-4222-8222-222222222222', displayName: ' Bùi Hữu Vân ' } as InventoryActor;

function fakeStore(exists = true) {
  const saved: InventoryComment[] = [];
  const store: InventoryCommentStore = {
    targetExists: jest.fn(async (_tenant: string, _type: InventoryCommentTarget, _id: string) => exists),
    list: jest.fn(async () => saved),
    create: jest.fn(async (_tenant: string, input: NewInventoryComment) => {
      const comment: InventoryComment = { id: 'c1', ...input, createdAt: '2026-12-29T01:00:00.000Z' };
      saved.push(comment);
      return comment;
    }),
  };
  return { store, saved };
}

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error instanceof InventoryError ? error.code : 'OTHER';
  }
}

describe('InventoryCommentService', () => {
  it('cắt khoảng trắng, ghi người gửi từ actor và trả ý kiến vừa lưu', async () => {
    const { store } = fakeStore();
    const service = new InventoryCommentService(store);
    const result = await service.create(actor, { targetType: 'stock_document', targetId: ID, body: '  Nhập từ công trình  ' });
    expect(result.body).toBe('Nhập từ công trình');
    expect(store.create).toHaveBeenCalledWith('tenant', {
      targetType: 'stock_document',
      targetId: ID,
      authorId: actor.userId,
      authorName: 'Bùi Hữu Vân',
      body: 'Nhập từ công trình',
    });
  });

  it('từ chối nội dung rỗng, quá 2000 ký tự, loại chứng từ lạ và mã không phải uuid', async () => {
    const service = new InventoryCommentService(fakeStore().store);
    expect(await code(service.create(actor, { targetType: 'purchase_order', targetId: ID, body: '   ' }))).toBe('COMMENT_EMPTY');
    expect(await code(service.create(actor, { targetType: 'purchase_order', targetId: ID, body: 'a'.repeat(2001) }))).toBe('COMMENT_TOO_LONG');
    expect(await code(service.create(actor, { targetType: 'purchase_order', targetId: ID, body: 'a'.repeat(2000) }))).toBeUndefined();
    expect(await code(service.create(actor, { targetType: 'hrm_request' as never, targetId: ID, body: 'x' }))).toBe('COMMENT_TARGET_INVALID');
    expect(await code(service.create(actor, { targetType: 'purchase_order', targetId: 'abc', body: 'x' }))).toBe('COMMENT_TARGET_INVALID');
  });

  it('báo 404 khi chứng từ không tồn tại, cả lúc đọc lẫn lúc gửi', async () => {
    const { store } = fakeStore(false);
    const service = new InventoryCommentService(store);
    expect(await code(service.list(actor, { targetType: 'material_proposal', targetId: ID }))).toBe('COMMENT_TARGET_NOT_FOUND');
    expect(await code(service.create(actor, { targetType: 'material_proposal', targetId: ID, body: 'x' }))).toBe('COMMENT_TARGET_NOT_FOUND');
    expect(store.create).not.toHaveBeenCalled();
  });

  it('đọc danh sách theo đúng loại và mã chứng từ', async () => {
    const { store } = fakeStore();
    const service = new InventoryCommentService(store);
    await service.create(actor, { targetType: 'issue_request', targetId: ID, body: 'Yêu cầu bổ sung' });
    const list = await service.list(actor, { targetType: 'issue_request', targetId: ID });
    expect(list).toHaveLength(1);
    expect(store.list).toHaveBeenCalledWith('tenant', 'issue_request', ID);
  });
});
