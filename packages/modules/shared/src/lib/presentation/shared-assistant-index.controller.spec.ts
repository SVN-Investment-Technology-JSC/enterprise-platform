import type { AssistantIndexService } from '../application/assistant-index.service.js';
import type { SharedActor } from '../application/shared-actor.js';
import { SharedDocumentNotFoundError, SharedForbiddenError } from '../domain/shared.error.js';
import { SharedAssistantIndexController } from './shared-assistant-index.controller.js';

const base: SharedActor = {
  tenantId: 't1',
  userId: '00000000-0000-0000-0000-000000000000',
  displayName: 'Hệ thống',
  isTenantAdmin: false,
  canManage: false,
  canWriteDocuments: false,
  canDeleteDocuments: false,
};
/** Actor do guard gắn khi token đọc sẵn đúng. */
const indexer: SharedActor = { ...base, displayName: 'Trợ lý Savina', assistantIndex: true };
/** Actor của token nội bộ chung (capacity-check, filings). */
const internal: SharedActor = base;
const keeper: SharedActor = { ...base, userId: 'u1', displayName: 'Quản trị kho', canManage: true, canWriteDocuments: true };

function setup() {
  const service = {
    setReadable: jest.fn().mockResolvedValue({ id: 'f1', assistantReadable: true }),
    folders: jest.fn().mockResolvedValue([{ id: 'f1', name: 'A', path: 'A' }]),
    documents: jest.fn().mockResolvedValue({ items: [], nextCursor: null }),
    download: jest.fn().mockResolvedValue({ downloadUrl: 'https://files.example/x', expiresInSeconds: 300 }),
  };
  return { service, controller: new SharedAssistantIndexController(service as unknown as AssistantIndexService) };
}

describe('SharedAssistantIndexController route nội bộ', () => {
  it('actor đọc sẵn: gọi dịch vụ với tenant của actor và đúng tham số', async () => {
    const { service, controller } = setup();
    await expect(controller.folders({ sharedActor: indexer })).resolves.toEqual({
      items: [{ id: 'f1', name: 'A', path: 'A' }],
    });
    expect(service.folders).toHaveBeenCalledWith('t1');
    await controller.documents({ sharedActor: indexer }, 'c1', '50');
    expect(service.documents).toHaveBeenCalledWith('t1', { cursor: 'c1', limit: '50' });
    await controller.download({ sharedActor: indexer }, 'd1', 'preview');
    await controller.download({ sharedActor: indexer }, 'd1', 'khac');
    expect(service.download.mock.calls).toEqual([
      ['t1', 'd1', 'preview'],
      ['t1', 'd1', 'download'],
    ]);
  });

  it('actor không mang cờ đọc sẵn (token chung, người dùng, thiếu actor) thì 401 và không gọi dịch vụ', async () => {
    const { service, controller } = setup();
    for (const request of [{ sharedActor: internal }, { sharedActor: keeper }, {}]) {
      await expect(controller.folders(request)).rejects.toMatchObject({ status: 401 });
      await expect(controller.documents(request)).rejects.toMatchObject({ status: 401 });
      await expect(controller.download(request, 'd1')).rejects.toMatchObject({ status: 401 });
    }
    expect(service.folders).not.toHaveBeenCalled();
    expect(service.documents).not.toHaveBeenCalled();
    expect(service.download).not.toHaveBeenCalled();
  });

  it('lỗi nghiệp vụ thành mã HTTP của nó; id không phải UUID là 404', async () => {
    const { service, controller } = setup();
    service.download.mockRejectedValueOnce(new SharedDocumentNotFoundError('d9'));
    await expect(controller.download({ sharedActor: indexer }, 'd9')).rejects.toMatchObject({ status: 404 });
    service.download.mockRejectedValueOnce(Object.assign(new Error('invalid input syntax for type uuid'), { code: '22P02' }));
    await expect(controller.download({ sharedActor: indexer }, 'x')).rejects.toMatchObject({ status: 404 });
  });
});

describe('SharedAssistantIndexController PUT /v1/folders/:id/assistant-readable', () => {
  it('chuyển actor người dùng và thân yêu cầu cho dịch vụ', async () => {
    const { service, controller } = setup();
    await expect(controller.setReadable({ sharedActor: keeper }, 'f1', { readable: true })).resolves.toMatchObject({
      assistantReadable: true,
    });
    expect(service.setReadable).toHaveBeenCalledWith(keeper, 'f1', { readable: true });
  });

  it('dịch vụ từ chối (không phải quản trị kho) thì 403', async () => {
    const { service, controller } = setup();
    service.setReadable.mockRejectedValueOnce(new SharedForbiddenError());
    await expect(controller.setReadable({ sharedActor: keeper }, 'f1', { readable: true })).rejects.toMatchObject({
      status: 403,
    });
  });

  it('actor đọc sẵn của Trợ lý không đổi được cờ', async () => {
    const { service, controller } = setup();
    await expect(controller.setReadable({ sharedActor: indexer }, 'f1', { readable: true })).rejects.toMatchObject({
      status: 401,
    });
    expect(service.setReadable).not.toHaveBeenCalled();
  });
});
