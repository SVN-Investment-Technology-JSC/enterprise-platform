import type { ObjectStorageManagementPort } from '@enterprise-platform/adapter-storage';
import type {
  SharedConfidentiality,
  SharedDocumentStatus,
  SharedDocumentVersion,
  SharedFolder,
  SharedStorageLocation,
} from '@enterprise-platform/contracts-shared';
import {
  SharedDocumentNotFoundError,
  SharedFolderNotFoundError,
  SharedForbiddenError,
  SharedValidationError,
} from '../domain/shared.error.js';
import { AssistantIndexService, assistantScope, isAssistantIndexable } from './assistant-index.service.js';
import { SHARED_SYSTEM_USER_ID } from './filing.service.js';
import type { SharedActor } from './shared-actor.js';
import type { AssistantIndexDocumentQuery, AssistantScopeFolder, DocumentRow, SharedStore } from './shared-store.port.js';
import { singleStorage } from './storage-router.port.js';

const TENANT = 'tenant-1';
const NOW = '2026-12-07T00:00:00.000Z';

/** Id dạng UUID, xếp theo `n` (route phân trang nhận con trỏ là UUID). */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function folder(id: string, name: string, options: Partial<AssistantScopeFolder> = {}): AssistantScopeFolder {
  return { id, name, isActive: true, assistantReadable: false, ...options };
}

function document(
  id: string,
  folderId: string,
  options: {
    confidentiality?: SharedConfidentiality;
    status?: SharedDocumentStatus;
    deletedAt?: string;
    sizeBytes?: number | null;
    noVersion?: boolean;
    contentType?: string;
  } = {},
): DocumentRow {
  const versionId = `${id}-v1`;
  const currentVersion: SharedDocumentVersion | undefined = options.noVersion
    ? undefined
    : {
        id: versionId,
        documentId: id,
        versionNo: 1,
        fileName: `${id}.pdf`,
        contentType: options.contentType ?? 'application/pdf',
        sizeBytes: options.sizeBytes === null ? undefined : options.sizeBytes ?? 1000,
        uploadedBy: 'user-1',
        createdAt: NOW,
      };
  return {
    id,
    folderId,
    name: `Tài liệu ${id}`,
    confidentiality: options.confidentiality ?? 'internal',
    tags: [],
    status: options.status ?? 'active',
    deletedAt: options.deletedAt,
    currentVersionId: currentVersion?.id,
    currentVersion,
    versionCount: currentVersion ? 1 : 0,
    createdBy: 'user-1',
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/*
 * Cây dùng chung cho các ca phạm vi:
 *
 *   A  (cờ)              B (không cờ)        T (cờ, ở Thùng rác)
 *   └─ A1                └─ B1 (cờ)          └─ T1 (đang dùng — dữ liệu dựng tay)
 *      └─ A11
 */
const TREE: AssistantScopeFolder[] = [
  folder('A', '1. HỢP ĐỒNG', { assistantReadable: true }),
  folder('A1', 'HỒ SƠ 2026', { parentId: 'A' }),
  folder('A11', 'Phụ lục', { parentId: 'A1' }),
  folder('B', '2. NHÂN SỰ'),
  folder('B1', 'Quy chế', { parentId: 'B', assistantReadable: true }),
  folder('T', 'Cũ', { assistantReadable: true, isActive: false }),
  folder('T1', 'Con của thư mục đã xoá', { parentId: 'T' }),
];

describe('assistantScope: phạm vi thư mục Trợ lý được đọc', () => {
  it('cờ ở thư mục cha áp xuống mọi thư mục con, cháu', () => {
    const { readable } = assistantScope(TREE);
    expect([...readable].sort()).toEqual(['A', 'A1', 'A11', 'B1']);
  });

  it('thư mục không có cờ và không có cha nào có cờ thì ngoài phạm vi', () => {
    const { readable } = assistantScope(TREE);
    expect(readable.has('B')).toBe(false);
  });

  it('thư mục có cờ nằm ở Thùng rác thì không tính, kể cả cho thư mục con còn đang dùng', () => {
    const { readable, flagged } = assistantScope(TREE);
    expect(readable.has('T')).toBe(false);
    expect(readable.has('T1')).toBe(false);
    expect(flagged.map((entry) => entry.id)).not.toContain('T');
  });

  it('một thư mục cha giữa chừng ở Thùng rác thì cắt kế thừa dù trên nữa có cờ', () => {
    const { readable } = assistantScope([
      folder('R', 'Gốc', { assistantReadable: true }),
      folder('M', 'Giữa', { parentId: 'R', isActive: false }),
      folder('C', 'Cháu', { parentId: 'M' }),
      folder('D', 'Cháu có cờ riêng', { parentId: 'M', assistantReadable: true }),
    ]);
    expect([...readable]).toEqual(['R']);
  });

  it('thư mục cha không có trong dữ liệu hoặc cây vòng thì không tính', () => {
    const { readable } = assistantScope([
      folder('O', 'Mồ côi', { parentId: 'khong-co', assistantReadable: true }),
      folder('X', 'Vòng 1', { parentId: 'Y', assistantReadable: true }),
      folder('Y', 'Vòng 2', { parentId: 'X' }),
    ]);
    expect(readable.size).toBe(0);
  });

  it('danh sách thư mục chỉ gồm thư mục đặt cờ, kèm đường dẫn từ gốc', () => {
    const { flagged } = assistantScope(TREE);
    expect(flagged).toEqual([
      { id: 'A', name: '1. HỢP ĐỒNG', path: '1. HỢP ĐỒNG' },
      { id: 'B1', name: 'Quy chế', path: '2. NHÂN SỰ / Quy chế' },
    ]);
  });
});

describe('isAssistantIndexable: tài liệu Trợ lý được đọc sẵn', () => {
  const readable = new Set(['A', 'A1']);

  it('tài liệu Nội bộ đã tải xong trong thư mục thuộc phạm vi thì được đọc', () => {
    expect(isAssistantIndexable(document('d1', 'A1'), readable)).toBe(true);
  });

  it('chỉ độ mật Nội bộ: Hạn chế và Mật thì không', () => {
    expect(isAssistantIndexable(document('d1', 'A', { confidentiality: 'restricted' }), readable)).toBe(false);
    expect(isAssistantIndexable(document('d1', 'A', { confidentiality: 'confidential' }), readable)).toBe(false);
  });

  it('phiên bản hiện hành chưa tải xong, hoặc chưa có phiên bản, thì không', () => {
    expect(isAssistantIndexable(document('d1', 'A', { sizeBytes: null }), readable)).toBe(false);
    expect(isAssistantIndexable(document('d1', 'A', { noVersion: true }), readable)).toBe(false);
  });

  it('tài liệu ở Thùng rác hoặc đã lưu trữ thì không', () => {
    expect(isAssistantIndexable(document('d1', 'A', { deletedAt: NOW }), readable)).toBe(false);
    expect(isAssistantIndexable(document('d1', 'A', { status: 'archived' }), readable)).toBe(false);
  });

  it('thư mục ngoài phạm vi thì không', () => {
    expect(isAssistantIndexable(document('d1', 'B'), readable)).toBe(false);
  });
});

/* ------------------------------------------------------------ dịch vụ */

/**
 * Kho giả: `assistantIndex.documents` chỉ lọc theo thư mục, con trỏ và số dòng như
 * câu SQL, **không** lọc độ mật, Thùng rác hay phiên bản — để ca dưới đây thấy dịch
 * vụ tự áp lại quy tắc chứ không dựa hẳn vào câu truy vấn.
 */
function setup(options: { folders?: AssistantScopeFolder[]; documents?: DocumentRow[] } = {}) {
  const folders = new Map((options.folders ?? TREE).map((entry) => [entry.id, { ...entry }]));
  const documents = new Map((options.documents ?? []).map((entry) => [entry.id, entry]));
  const queries: AssistantIndexDocumentQuery[] = [];
  const logs: { userId: string; documentId: string; versionId?: string; action: string }[] = [];
  const downloads: { key: string; options?: unknown }[] = [];

  const asSharedFolder = (entry: AssistantScopeFolder): SharedFolder => ({
    id: entry.id,
    parentId: entry.parentId,
    name: entry.name,
    depth: 0,
    isActive: entry.isActive,
    assistantReadable: entry.assistantReadable,
    documentCount: 0,
    totalDocumentCount: 0,
    totalBytes: 0,
    createdBy: 'user-1',
    createdAt: NOW,
    updatedAt: NOW,
  });

  const store = {
    folders: {
      find: async (_tenant: string, id: string) => {
        const entry = folders.get(id);
        return entry ? asSharedFolder(entry) : undefined;
      },
      setAssistantReadable: async (_tenant: string, id: string, readable: boolean) => {
        const entry = folders.get(id);
        if (!entry || !entry.isActive) return undefined;
        folders.set(id, { ...entry, assistantReadable: readable });
        return asSharedFolder({ ...entry, assistantReadable: readable });
      },
    },
    assistantIndex: {
      folders: async () => [...folders.values()],
      documents: async (_tenant: string, query: AssistantIndexDocumentQuery) => {
        queries.push(query);
        return [...documents.values()]
          .filter((entry) => query.folderIds.includes(entry.folderId) && (!query.after || entry.id > query.after))
          .sort((left, right) => (left.id < right.id ? -1 : 1))
          .slice(0, query.limit);
      },
    },
    documents: {
      find: async (_tenant: string, id: string) => documents.get(id),
      storageRefOf: async (_tenant: string, versionId: string) => ({
        key: `tenants/${TENANT}/shared/${versionId}`,
        location: 'platform' as SharedStorageLocation,
      }),
      log: async (_tenant: string, userId: string, entry: { documentId: string; versionId?: string; action: string }) => {
        logs.push({ userId, ...entry });
      },
    },
  } as unknown as SharedStore;

  const port = {
    createDownloadUrl: async (key: string, _ttl: number, options?: unknown) => {
      downloads.push({ key, options });
      return `https://files.example/download/${key}`;
    },
  } as unknown as ObjectStorageManagementPort;

  return {
    service: new AssistantIndexService(store, singleStorage(port)),
    folders,
    queries,
    logs,
    downloads,
  };
}

function actor(overrides: Partial<SharedActor> = {}): SharedActor {
  return {
    tenantId: TENANT,
    userId: 'user-1',
    displayName: 'Người dùng',
    isTenantAdmin: false,
    canManage: false,
    canWriteDocuments: true,
    canDeleteDocuments: true,
    ...overrides,
  };
}

describe('AssistantIndexService.setReadable (PUT /v1/folders/:id/assistant-readable)', () => {
  it('quản trị kho bật và tắt cờ của một thư mục đang dùng', async () => {
    const { service, folders } = setup();
    const keeper = actor({ canManage: true });
    await expect(service.setReadable(keeper, 'B', { readable: true })).resolves.toMatchObject({
      id: 'B',
      assistantReadable: true,
    });
    expect(folders.get('B')?.assistantReadable).toBe(true);
    await service.setReadable(keeper, 'B', { readable: false });
    expect(folders.get('B')?.assistantReadable).toBe(false);
  });

  it('quản trị công ty cũng bật được', async () => {
    const { service } = setup();
    await expect(service.setReadable(actor({ isTenantAdmin: true }), 'B', { readable: true })).resolves.toMatchObject({
      assistantReadable: true,
    });
  });

  it('người có quyền ghi, xoá nhưng không quản trị kho thì bị từ chối và cờ giữ nguyên', async () => {
    const { service, folders } = setup();
    await expect(service.setReadable(actor(), 'B', { readable: true })).rejects.toBeInstanceOf(SharedForbiddenError);
    expect(folders.get('B')?.assistantReadable).toBe(false);
  });

  it('thư mục ở Thùng rác hoặc không có thì như không tìm thấy', async () => {
    const { service } = setup();
    const keeper = actor({ canManage: true });
    await expect(service.setReadable(keeper, 'T', { readable: false })).rejects.toBeInstanceOf(SharedFolderNotFoundError);
    await expect(service.setReadable(keeper, 'khong-co', { readable: true })).rejects.toBeInstanceOf(
      SharedFolderNotFoundError,
    );
  });

  it.each([undefined, {}, { readable: 'true' }, { readable: 1 }])('thân yêu cầu sai (%p) thì 400', async (body) => {
    const { service } = setup();
    await expect(
      service.setReadable(actor({ canManage: true }), 'B', body as never),
    ).rejects.toBeInstanceOf(SharedValidationError);
  });
});

describe('AssistantIndexService.folders', () => {
  it('trả thư mục đặt cờ còn đang dùng, kèm đường dẫn', async () => {
    const { service } = setup();
    await expect(service.folders(TENANT)).resolves.toEqual([
      { id: 'A', name: '1. HỢP ĐỒNG', path: '1. HỢP ĐỒNG' },
      { id: 'B1', name: 'Quy chế', path: '2. NHÂN SỰ / Quy chế' },
    ]);
  });
});

describe('AssistantIndexService.documents', () => {
  const docs = [
    document(uuid(1), 'A11'),
    document(uuid(2), 'B'),
    document(uuid(3), 'A', { confidentiality: 'confidential' }),
    document(uuid(4), 'B1'),
    document(uuid(5), 'A1', { sizeBytes: null }),
    document(uuid(6), 'A', { deletedAt: NOW }),
    document(uuid(7), 'T1'),
    document(uuid(8), 'A', { status: 'archived' }),
    document(uuid(9), 'A1', { confidentiality: 'restricted' }),
  ];

  it('chỉ tài liệu trong phạm vi, hỏi kho đúng các thư mục trong phạm vi', async () => {
    const { service, queries } = setup({ documents: docs });
    const page = await service.documents(TENANT, {});
    expect(page.items.map((item) => item.id)).toEqual([uuid(1), uuid(4)]);
    expect(page.nextCursor).toBeNull();
    expect([...queries[0].folderIds].sort()).toEqual(['A', 'A1', 'A11', 'B1']);
  });

  it('mỗi tài liệu mang đường dẫn đầy đủ thư mục chứa nó, tên từ gốc nối bằng " / "', async () => {
    const { service } = setup({
      documents: [document(uuid(1), 'A'), document(uuid(2), 'A1'), document(uuid(3), 'B1')],
    });
    const page = await service.documents(TENANT, {});
    expect(page.items.map((item) => [item.id, item.folderPath])).toEqual([
      [uuid(1), '1. HỢP ĐỒNG'],
      [uuid(2), '1. HỢP ĐỒNG / HỒ SƠ 2026'],
      // Thư mục cha không có cờ vẫn đứng trong đường dẫn: đường dẫn tính từ gốc kho.
      [uuid(3), '2. NHÂN SỰ / Quy chế'],
    ]);
  });

  it('mỗi dòng mang đúng các trường của hợp đồng, phiên bản hiện hành có dung lượng', async () => {
    const { service } = setup({ documents: [document(uuid(1), 'A11')] });
    const page = await service.documents(TENANT, {});
    expect(page.items[0]).toEqual({
      id: uuid(1),
      name: `Tài liệu ${uuid(1)}`,
      folderId: 'A11',
      folderPath: '1. HỢP ĐỒNG / HỒ SƠ 2026 / Phụ lục',
      confidentiality: 'internal',
      updatedAt: NOW,
      currentVersion: {
        id: `${uuid(1)}-v1`,
        fileName: `${uuid(1)}.pdf`,
        contentType: 'application/pdf',
        sizeBytes: 1000,
        createdAt: NOW,
      },
    });
  });

  it('phân trang keyset theo id: còn nữa thì trả con trỏ là id dòng cuối trang', async () => {
    const many = Array.from({ length: 5 }, (_, index) => document(uuid(index + 1), 'A'));
    const { service, queries } = setup({ documents: many });
    const first = await service.documents(TENANT, { limit: '2' });
    expect(first.items.map((item) => item.id)).toEqual([uuid(1), uuid(2)]);
    expect(first.nextCursor).toBe(uuid(2));
    const second = await service.documents(TENANT, { limit: '2', cursor: first.nextCursor });
    expect(queries[1].after).toBe(uuid(2));
    expect(second.items.map((item) => item.id)).toEqual([uuid(3), uuid(4)]);
    const last = await service.documents(TENANT, { limit: '2', cursor: second.nextCursor });
    expect(last.items.map((item) => item.id)).toEqual([uuid(5)]);
    expect(last.nextCursor).toBeNull();
  });

  it('con trỏ lấy theo dòng cuối của trang kho trả, kể cả khi dòng đó bị lọc bỏ', async () => {
    const { service } = setup({
      documents: [document(uuid(1), 'A'), document(uuid(2), 'A', { confidentiality: 'confidential' }), document(uuid(3), 'A')],
    });
    const first = await service.documents(TENANT, { limit: '2' });
    expect(first.items.map((item) => item.id)).toEqual([uuid(1)]);
    expect(first.nextCursor).toBe(uuid(2));
  });

  it('mặc định 200 dòng, tối đa 500', async () => {
    const { service, queries } = setup({ documents: [document(uuid(1), 'A')] });
    await service.documents(TENANT, {});
    await service.documents(TENANT, { limit: '5000' });
    // Hỏi kho thêm một dòng để biết còn trang sau.
    expect(queries.map((query) => query.limit)).toEqual([201, 501]);
  });

  it.each([{ limit: '0' }, { limit: '-3' }, { limit: 'abc' }, { limit: '1.5' }, { cursor: 'khong-phai-uuid' }])(
    'tham số sai (%p) thì 400',
    async (query) => {
      const { service } = setup();
      await expect(service.documents(TENANT, query)).rejects.toBeInstanceOf(SharedValidationError);
    },
  );

  it('không thư mục nào có cờ thì trả rỗng, không hỏi kho tài liệu', async () => {
    const { service, queries } = setup({ folders: [folder('A', 'A')], documents: [document(uuid(1), 'A')] });
    await expect(service.documents(TENANT, {})).resolves.toEqual({ items: [], nextCursor: null });
    expect(queries).toHaveLength(0);
  });
});

describe('AssistantIndexService.download', () => {
  const docs = [
    document(uuid(1), 'A11'),
    document(uuid(2), 'B'),
    document(uuid(3), 'A', { confidentiality: 'restricted' }),
    document(uuid(4), 'A', { sizeBytes: null }),
    document(uuid(5), 'A', { deletedAt: NOW }),
    document(uuid(6), 'T1'),
    document(uuid(7), 'A', { contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
  ];

  it('tài liệu trong phạm vi: trả vé tải, ghi nhật ký bằng người dùng hệ thống', async () => {
    const { service, logs, downloads } = setup({ documents: docs });
    const ticket = await service.download(TENANT, uuid(1), 'download');
    expect(ticket).toMatchObject({ fileName: `${uuid(1)}.pdf`, contentType: 'application/pdf', expiresInSeconds: 300 });
    expect(ticket.downloadUrl).toContain(`${uuid(1)}-v1`);
    expect(downloads[0].options).toMatchObject({ attachment: true });
    expect(logs).toEqual([
      { userId: SHARED_SYSTEM_USER_ID, documentId: uuid(1), versionId: `${uuid(1)}-v1`, action: 'download' },
    ]);
  });

  it('xem trước ghi nhật ký là "xem"; định dạng không xem trước được thì 400', async () => {
    const { service, logs } = setup({ documents: docs });
    await service.download(TENANT, uuid(1), 'preview');
    expect(logs[0].action).toBe('view');
    await expect(service.download(TENANT, uuid(7), 'preview')).rejects.toBeInstanceOf(SharedValidationError);
  });

  it.each([
    ['thư mục ngoài phạm vi', 2],
    ['độ mật Hạn chế', 3],
    ['chưa tải lên xong', 4],
    ['ở Thùng rác', 5],
    ['dưới thư mục có cờ đã vào Thùng rác', 6],
    ['không có', 99],
  ])('tài liệu %s thì 404 như không có và không ghi nhật ký', async (_case, n) => {
    const { service, logs, downloads } = setup({ documents: docs });
    await expect(service.download(TENANT, uuid(n), 'download')).rejects.toBeInstanceOf(SharedDocumentNotFoundError);
    expect(logs).toHaveLength(0);
    expect(downloads).toHaveLength(0);
  });
});
