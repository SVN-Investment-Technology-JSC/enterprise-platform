import type { ObjectStoragePort, OfficePreviewConverter } from '@enterprise-platform/adapter-storage';
import type {
  DocumentFolder,
  DocumentFolderRef,
  DocumentSummary,
  ProjectRole,
  WorkspaceDocument,
} from '@enterprise-platform/contracts-workspace';
import { DocumentService } from './document.service.js';
import { ProjectService } from './project.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { WorkspaceStore } from './workspace-store.port.js';

/**
 * Store giả cho nhánh gắn tài liệu. Hai dự án `p1`, `p2`; người gọi là
 * `member` của cả hai trừ khi test nói khác.
 */
function makeStore(roles: Record<string, ProjectRole> = { p1: 'member', p2: 'member' }) {
  const added: { entityType: string; entityId: string }[] = [];
  const completed: { id: string; sizeBytes: number }[] = [];
  const documents: Record<string, Partial<WorkspaceDocument>> = {
    doc1: { id: 'doc1', projectId: 'p1', folderId: 'f1' },
    shared: { id: 'shared', projectId: undefined, folderId: 'f0' },
  };
  const store = {
    project: {
      findById: async (_tenant: string, id: string) =>
        id === 'p1' || id === 'p2' ? ({ id } as never) : undefined,
    },
    member: {
      roleOf: async (_tenant: string, projectId: string) => roles[projectId],
    },
    workItem: {
      findById: async (_tenant: string, id: string) =>
        ({ w1: { id: 'w1', projectId: 'p1' }, w2: { id: 'w2', projectId: 'p2' } })[id] as never,
    },
    calendar: {
      findEvent: async (_tenant: string, id: string) =>
        id === 'e1' ? ({ id: 'e1', projectId: 'p1' } as never) : undefined,
    },
    document: {
      findById: async (_tenant: string, id: string) => documents[id] as WorkspaceDocument,
      listLinks: async () => [],
      findVersion: async (_tenant: string, id: string) =>
        id === 'v1' ? { id: 'v1', documentId: 'doc1' } : undefined,
      completeVersion: async (_tenant: string, id: string, sizeBytes: number) => {
        completed.push({ id, sizeBytes });
        return { id, documentId: 'doc1', sizeBytes };
      },
      addLink: async (_tenant: string, _actor: string, input: { entityType: string; entityId: string }) => {
        added.push({ entityType: input.entityType, entityId: input.entityId });
        return { id: 'link-new', ...input };
      },
    },
  };
  return { store: store as unknown as WorkspaceStore, added, completed };
}

/** `member.rolesIn` của store giả, suy ra từ bảng vai theo dự án. */
function rolesInOf(roles: Record<string, ProjectRole | undefined>) {
  return async (_tenant: string, _userId: string, projectIds: readonly string[]) =>
    new Map(projectIds.flatMap((id) => (roles[id] ? [[id, roles[id] as ProjectRole] as const] : [])));
}

const me: WorkspaceActor = {
  tenantId: 't1',
  userId: 'u1',
  displayName: 'u1',
  isTenantAdmin: false,
  canManage: false,
  canWriteTasks: true,
  canWriteDocuments: true,
  canDeleteDocuments: true,
};

function serviceFor(store: WorkspaceStore) {
  return new DocumentService(store, new ProjectService(store), {} as ObjectStoragePort);
}

describe('DocumentService — gắn tài liệu', () => {
  it('gắn tài liệu dự án vào công việc cùng dự án', async () => {
    const { store, added } = makeStore();
    await serviceFor(store).link(me, 'doc1', { entityType: 'work_item', entityId: 'w1' });
    expect(added).toEqual([{ entityType: 'work_item', entityId: 'w1' }]);
  });

  it('từ chối gắn tài liệu dự án A vào công việc dự án B', async () => {
    const { store, added } = makeStore();
    await expect(
      serviceFor(store).link(me, 'doc1', { entityType: 'work_item', entityId: 'w2' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(added).toHaveLength(0);
  });

  it('từ chối loại đích không hỗ trợ bằng 400, không để rơi xuống CHECK thành 500', async () => {
    const { store } = makeStore();
    await expect(
      serviceFor(store).link(me, 'doc1', { entityType: 'invoice' as never, entityId: 'x' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('đích không tồn tại trả 404', async () => {
    const { store } = makeStore();
    await expect(
      serviceFor(store).link(me, 'doc1', { entityType: 'calendar_event', entityId: 'ghost' }),
    ).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND' });
  });

  it('tài liệu dùng chung gắn được vào mục của dự án người gọi tham gia', async () => {
    const { store, added } = makeStore();
    // Tài liệu dùng chung cần quyền quản trị để ghi.
    await serviceFor(store).link({ ...me, canManage: true }, 'shared', {
      entityType: 'work_item',
      entityId: 'w2',
    });
    expect(added).toEqual([{ entityType: 'work_item', entityId: 'w2' }]);
  });

  it('tài liệu dùng chung không gắn được vào dự án người gọi không tham gia', async () => {
    const { store } = makeStore({ p1: 'member' });
    await expect(
      serviceFor(store).link({ ...me, canManage: true }, 'shared', {
        entityType: 'work_item',
        entityId: 'w2',
      }),
    ).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
  });
});

describe('DocumentService — báo tải lên xong', () => {
  it('ghi dung lượng của đúng phiên bản', async () => {
    const { store, completed } = makeStore();
    await serviceFor(store).completeUpload(me, 'doc1', 'v1', 2048);
    expect(completed).toEqual([{ id: 'v1', sizeBytes: 2048 }]);
  });

  it('phiên bản không thuộc tài liệu thì 404', async () => {
    const { store, completed } = makeStore();
    await expect(serviceFor(store).completeUpload(me, 'doc1', 'v-other', 10)).rejects.toMatchObject({
      code: 'DOCUMENT_NOT_FOUND',
    });
    expect(completed).toHaveLength(0);
  });

  it('dung lượng âm, lẻ hoặc vượt 50 MB bị từ chối', async () => {
    const { store } = makeStore();
    for (const bad of [-1, 1.5, 'abc', 51 * 1024 * 1024]) {
      await expect(serviceFor(store).completeUpload(me, 'doc1', 'v1', bad)).rejects.toMatchObject({
        code: 'VALIDATION',
      });
    }
  });

  it('viewer không báo được', async () => {
    const { store } = makeStore({ p1: 'viewer', p2: 'member' });
    await expect(serviceFor(store).completeUpload(me, 'doc1', 'v1', 10)).rejects.toMatchObject({
      code: 'PROJECT_ROLE_FORBIDDEN',
    });
  });
});

/**
 * Store giả cho thư mục chung và tham chiếu. Thư mục:
 * - `u0` kho đơn vị (gốc), `pa` gốc dự án `p1`, `pa1` con của `pa`, `pa2` con của `pa1`;
 * - `pb` gốc dự án `p2`.
 * Tài liệu `doc1` thuộc `p1`, gốc ở `pa`; `docB` thuộc `p2`, gốc ở `pb`.
 */
function makeFolderStore(roles: Record<string, ProjectRole> = { p1: 'member', p2: 'member' }) {
  const folders: Record<string, DocumentFolder> = {
    u0: folder('u0', undefined, undefined, 0),
    pa: folder('pa', 'p1', undefined, 0),
    pa1: folder('pa1', 'p1', 'pa', 1),
    pa2: folder('pa2', 'p1', 'pa1', 2),
    pb: folder('pb', 'p2', undefined, 0),
  };
  const documents: Record<string, Partial<DocumentSummary>> = {
    doc1: { id: 'doc1', projectId: 'p1', folderId: 'pa', status: 'active' },
    docB: { id: 'docB', projectId: 'p2', folderId: 'pb', status: 'active' },
  };
  const refs: DocumentFolderRef[] = [];
  const calls: { op: string; args: unknown }[] = [];
  const store = {
    project: {
      findById: async (_tenant: string, id: string) =>
        id === 'p1' || id === 'p2' ? ({ id } as never) : undefined,
    },
    member: {
      roleOf: async (_tenant: string, projectId: string) => roles[projectId],
      rolesIn: rolesInOf(roles),
    },
    document: {
      findById: async (_tenant: string, id: string) => documents[id] as WorkspaceDocument,
      listLinks: async () => [],
      findFolder: async (_tenant: string, id: string) => folders[id],
      listFolders: async (_tenant: string, projectId?: string) =>
        Object.values(folders).filter(
          (item) => !projectId || !item.projectId || item.projectId === projectId,
        ),
      updateFolder: async (_tenant: string, id: string, input: unknown) => {
        calls.push({ op: 'updateFolder', args: { id, ...(input as object) } });
        return folders[id];
      },
      deactivateFolder: async (_tenant: string, id: string) => {
        calls.push({ op: 'deactivateFolder', args: id });
      },
      countActiveDocuments: async () => 0,
      listFolderRefs: async (_tenant: string, documentId: string) =>
        refs.filter((ref) => ref.documentId === documentId),
      addFolderRef: async (_tenant: string, _actor: string, input: { documentId: string; folderId: string }) => {
        const ref = { id: `r${refs.length + 1}`, createdBy: 'u1', createdAt: '', ...input };
        refs.push(ref);
        return ref;
      },
      removeFolderRef: async (_tenant: string, id: string) => {
        calls.push({ op: 'removeFolderRef', args: id });
      },
      list: async () => Object.values(documents) as DocumentSummary[],
    },
  };
  return { store: store as unknown as WorkspaceStore, refs, calls };
}

function folder(id: string, projectId: string | undefined, parentId: string | undefined, depth: number) {
  return { id, projectId, parentId, depth, name: id, isActive: true, createdBy: 'u1', createdAt: '' } as DocumentFolder;
}

/** Người dùng thường: không quản trị Workspace, không có quyền xoá riêng. */
const member: WorkspaceActor = { ...me, canManage: false, canDeleteDocuments: false };

describe('DocumentService — thư mục chung của dự án', () => {
  it('thành viên dự án đổi tên được thư mục của dự án', async () => {
    const { store, calls } = makeFolderStore();
    await serviceFor(store).updateFolder(member, 'pa1', { name: 'Bản vẽ' });
    expect(calls).toEqual([
      { op: 'updateFolder', args: { id: 'pa1', name: 'Bản vẽ', parentId: 'pa', depthDelta: 0 } },
    ]);
  });

  it('người chỉ xem không đổi được thư mục', async () => {
    const { store } = makeFolderStore({ p1: 'viewer' });
    await expect(
      serviceFor(store).updateFolder(member, 'pa1', { name: 'X' }),
    ).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
  });

  it('kho cấp đơn vị cần quyền quản trị Workspace', async () => {
    const { store } = makeFolderStore();
    await expect(
      serviceFor(store).updateFolder(member, 'u0', { name: 'X' }),
    ).rejects.toMatchObject({ code: 'PROJECT_FORBIDDEN' });
  });

  it('chuyển về gốc thì cả nhánh dịch lên đúng số cấp', async () => {
    const { store, calls } = makeFolderStore();
    await serviceFor(store).updateFolder(member, 'pa1', { parentId: null });
    expect(calls[0]?.args).toMatchObject({ id: 'pa1', parentId: null, depthDelta: -1 });
  });

  it('không chuyển được vào thư mục con của chính nó', async () => {
    const { store } = makeFolderStore();
    await expect(
      serviceFor(store).updateFolder(member, 'pa', { parentId: 'pa2' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('không chuyển thư mục dự án này sang dự án khác', async () => {
    const { store } = makeFolderStore();
    await expect(
      serviceFor(store).updateFolder(member, 'pa1', { parentId: 'pb' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('thư mục dự án được đặt vào kho cấp đơn vị', async () => {
    const { store, calls } = makeFolderStore();
    await serviceFor(store).updateFolder(member, 'pa1', { parentId: 'u0' });
    expect(calls[0]?.args).toMatchObject({ parentId: 'u0', depthDelta: 0 });
  });

  it('thành viên xoá được thư mục rỗng của dự án dù không có quyền xoá riêng', async () => {
    const { store, calls } = makeFolderStore();
    await serviceFor(store).removeFolder(member, 'pa2');
    expect(calls).toEqual([{ op: 'deactivateFolder', args: 'pa2' }]);
  });

  it('kho cấp đơn vị vẫn cần quyền xoá riêng', async () => {
    const { store } = makeFolderStore();
    await expect(serviceFor(store).removeFolder(member, 'u0')).rejects.toMatchObject({
      code: 'PROJECT_FORBIDDEN',
    });
  });
});

describe('DocumentService — tham chiếu tài liệu vào thư mục', () => {
  it('thêm tham chiếu vào thư mục khác của dự án', async () => {
    const { store, refs } = makeFolderStore();
    await serviceFor(store).addFolderRef(member, 'doc1', { folderId: 'pa2' });
    expect(refs.map((ref) => ref.folderId)).toEqual(['pa2']);
  });

  it('không tham chiếu vào chính thư mục gốc', async () => {
    const { store } = makeFolderStore();
    await expect(
      serviceFor(store).addFolderRef(member, 'doc1', { folderId: 'pa' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('phải ghi được ở thư mục đích', async () => {
    const { store, refs } = makeFolderStore({ p1: 'member', p2: 'viewer' });
    await expect(
      serviceFor(store).addFolderRef(member, 'doc1', { folderId: 'pb' }),
    ).rejects.toMatchObject({ code: 'PROJECT_ROLE_FORBIDDEN' });
    expect(refs).toHaveLength(0);
  });

  it('gỡ tham chiếu không thuộc tài liệu thì 404', async () => {
    const { store, calls } = makeFolderStore();
    await expect(
      serviceFor(store).removeFolderRef(member, 'doc1', 'ghost'),
    ).rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
    expect(calls).toHaveLength(0);
  });

  it('danh sách theo dự án bỏ tài liệu tham chiếu từ dự án mình không tham gia', async () => {
    const { store } = makeFolderStore({ p1: 'member' });
    const items = await serviceFor(store).list(member, { projectId: 'p1' });
    expect(items.map((item) => item.id)).toEqual(['doc1']);
  });
});

describe('DocumentService — tải xuống và xem trước', () => {
  /** Store giả có một tài liệu `doc1` (dự án p1) với hai bản: PDF và ZIP. */
  function setup(officePreview?: OfficePreviewConverter) {
    const logged: string[] = [];
    const signed: { key: string; options?: unknown }[] = [];
    const versions: Record<string, object> = {
      vpdf: { id: 'vpdf', documentId: 'doc1', fileName: 'Bien-ban.pdf', contentType: 'application/pdf', sizeBytes: 10 },
      vzip: { id: 'vzip', documentId: 'doc1', fileName: 'Goi.zip', contentType: 'application/zip', sizeBytes: 10 },
      vdoc: { id: 'vdoc', documentId: 'doc1', fileName: 'Báo cáo.doc', contentType: 'application/msword', sizeBytes: 10 },
    };
    const store = {
      project: { findById: async () => ({ id: 'p1' }) },
      member: { roleOf: async () => 'member' },
      document: {
        findById: async () => ({ id: 'doc1', projectId: 'p1', folderId: 'f1', currentVersionId: 'vpdf' }),
        listLinks: async () => [],
        findVersion: async (_tenant: string, id: string) => versions[id],
        storageKeyOf: async (_tenant: string, id: string) => `key/${id}`,
        log: async (_tenant: string, _actor: string, input: { action: string }) => {
          logged.push(input.action);
        },
      },
    } as unknown as WorkspaceStore;
    const storage = {
      createDownloadUrl: async (key: string, _ttl?: number, options?: unknown) => {
        signed.push({ key, options });
        return `https://s3.test/${key}`;
      },
    } as unknown as ObjectStoragePort;
    const service = new DocumentService(store, new ProjectService(store), storage, officePreview);
    return { service, logged, signed };
  }

  const converter = (preview: jest.Mock) => ({ preview }) as unknown as OfficePreviewConverter;

  it('mode=pdf: chuyển tệp Word đời cũ sang PDF, trả URL của bản PDF và ghi nhật ký "view"', async () => {
    const preview = jest.fn(async () => ({ url: 'https://s3.test/pdf', expiresInSeconds: 300, contentType: 'application/pdf', fileName: 'Báo cáo.pdf' }));
    const { service, logged, signed } = setup(converter(preview));
    const ticket = await service.download(me, 'doc1', 'vdoc', 'pdf');
    expect(preview).toHaveBeenCalledWith({ key: 'key/vdoc', fileName: 'Báo cáo.doc', ttlSeconds: 300 });
    expect(ticket).toEqual({ downloadUrl: 'https://s3.test/pdf', expiresInSeconds: 300, fileName: 'Báo cáo.pdf', contentType: 'application/pdf' });
    expect(logged).toEqual(['view']);
    expect(signed).toHaveLength(0);
  });

  it('mode=pdf: loại không chuyển được thì 400, chưa bật thì 503; không chuyển, không ghi nhật ký', async () => {
    const preview = jest.fn();
    const enabled = setup(converter(preview));
    await expect(enabled.service.download(me, 'doc1', 'vpdf', 'pdf')).rejects.toMatchObject({ code: 'unsupported', httpStatus: 400 });
    await expect(enabled.service.download(me, 'doc1', 'vzip', 'pdf')).rejects.toMatchObject({ code: 'unsupported' });
    const off = setup();
    await expect(off.service.download(me, 'doc1', 'vdoc', 'pdf')).rejects.toMatchObject({ code: 'disabled', httpStatus: 503 });
    expect(preview).not.toHaveBeenCalled();
    expect(enabled.logged).toHaveLength(0);
    expect(off.logged).toHaveLength(0);
  });

  it('mode=pdf: lỗi chuyển đổi được chuyển tiếp nguyên văn (tiếng Việt)', async () => {
    const { OfficePreviewError } = jest.requireActual('@enterprise-platform/adapter-storage') as typeof import('@enterprise-platform/adapter-storage');
    const preview = jest.fn().mockRejectedValue(new OfficePreviewError('failed', 'Không chuyển được tệp để xem trước, hãy tải về.', 502));
    const { service, logged } = setup(converter(preview));
    await expect(service.download(me, 'doc1', 'vdoc', 'pdf')).rejects.toMatchObject({ httpStatus: 502, message: expect.stringContaining('hãy tải về') });
    expect(logged).toHaveLength(0);
  });

  it('tải xuống buộc tải về (attachment) và ghi nhật ký "download"', async () => {
    const { service, logged, signed } = setup();
    const ticket = await service.download(me, 'doc1');
    expect(ticket).toMatchObject({ fileName: 'Bien-ban.pdf', contentType: 'application/pdf' });
    expect(signed).toEqual([{ key: 'key/vpdf', options: { attachment: true, fileName: 'Bien-ban.pdf' } }]);
    expect(logged).toEqual(['download']);
  });

  it('xem trước PDF ký URL mở tại chỗ và ghi nhật ký "view"', async () => {
    const { service, logged, signed } = setup();
    await service.download(me, 'doc1', 'vpdf', 'preview');
    expect(signed).toEqual([
      {
        key: 'key/vpdf',
        options: { inline: true, contentType: 'application/pdf', fileName: 'Bien-ban.pdf' },
      },
    ]);
    expect(logged).toEqual(['view']);
  });

  it('loại tệp không xem trước được thì 400, không ký URL', async () => {
    const { service, logged, signed } = setup();
    await expect(service.download(me, 'doc1', 'vzip', 'preview')).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    expect(signed).toHaveLength(0);
    expect(logged).toHaveLength(0);
  });
});

describe('DocumentService — phân loại nội bộ/khách hàng', () => {
  /** Store giả: `doc1` thuộc dự án p1; ghi lại lời gọi setAudience và list. */
  function setup(roles: Record<string, ProjectRole> = { p1: 'member' }) {
    const audienceCalls: { id: string; audience: string }[] = [];
    const listOptions: unknown[] = [];
    const store = {
      project: { findById: async (_t: string, id: string) => (id === 'p1' ? { id } : undefined) },
      member: { roleOf: async (_t: string, projectId: string) => roles[projectId], rolesIn: rolesInOf(roles) },
      document: {
        findById: async (_t: string, id: string) =>
          id === 'doc1'
            ? ({ id: 'doc1', projectId: 'p1', folderId: 'f1', audience: 'internal' } as WorkspaceDocument)
            : undefined,
        listLinks: async () => [],
        setAudience: async (_t: string, id: string, audience: string) => {
          audienceCalls.push({ id, audience });
          return { id, projectId: 'p1', audience } as unknown as WorkspaceDocument;
        },
        list: async (_t: string, options: unknown) => {
          listOptions.push(options);
          return [] as DocumentSummary[];
        },
      },
    } as unknown as WorkspaceStore;
    return { service: serviceFor(store), audienceCalls, listOptions };
  }

  it('thành viên đổi được tài liệu dự án sang khách hàng', async () => {
    const { service, audienceCalls } = setup();
    await service.setAudience(me, 'doc1', 'customer');
    expect(audienceCalls).toEqual([{ id: 'doc1', audience: 'customer' }]);
  });

  it('người chỉ xem không đổi được phân loại', async () => {
    const { service, audienceCalls } = setup({ p1: 'viewer' });
    await expect(service.setAudience(me, 'doc1', 'customer')).rejects.toMatchObject({
      code: 'PROJECT_ROLE_FORBIDDEN',
    });
    expect(audienceCalls).toHaveLength(0);
  });

  it('phân loại không hợp lệ bị từ chối 400', async () => {
    const { service, audienceCalls } = setup();
    await expect(service.setAudience(me, 'doc1', 'public')).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    expect(audienceCalls).toHaveLength(0);
  });

  it('lọc danh sách theo phân loại khách hàng được chuyển xuống store', async () => {
    const { service, listOptions } = setup();
    await service.list(me, { projectId: 'p1', audience: 'customer' });
    expect(listOptions[0]).toMatchObject({ audience: 'customer' });
  });

  it('phân loại không hợp lệ trong bộ lọc bị bỏ qua, không rơi xuống store', async () => {
    const { service, listOptions } = setup();
    await service.list(me, { projectId: 'p1', audience: 'nonsense' });
    expect(listOptions[0]).toMatchObject({ audience: undefined });
  });
});

describe('DocumentService — cột "Gắn với" trên danh sách', () => {
  it('bỏ mã công việc thuộc dự án người xem không tham gia', async () => {
    const summary = {
      id: 'shared-doc',
      projectId: undefined,
      folderId: 'f0',
      versionCount: 1,
      linkedWorkItems: [
        { id: 'w1', code: 'TA-3.1', title: 'Điểm đo', projectId: 'p1' },
        { id: 'w9', code: 'BM-1.2', title: 'Việc mật', projectId: 'p9' },
      ],
    } as unknown as DocumentSummary;
    const store = {
      member: {
        roleOf: async (_tenant: string, projectId: string) => (projectId === 'p1' ? 'member' : undefined),
        rolesIn: rolesInOf({ p1: 'member' }),
      },
      document: { list: async () => [summary] },
    } as unknown as WorkspaceStore;
    const service = new DocumentService(store, new ProjectService(store), {} as ObjectStoragePort);
    const [item] = await service.list(me, {});
    expect(item.linkedWorkItems?.map((link) => link.code)).toEqual(['TA-3.1']);
  });
});

/**
 * Tài liệu gắn Công việc khác (việc ngoài dự án), nằm ở kho cấp đơn vị. Người gọi `u1`:
 * - `t-mine`: u1 là người phụ trách;
 * - `t-tree`: u1 không có vai trực tiếp nhưng có mặt ở việc khác cùng cây `t-root` (thấy với vai "viewer");
 * - `t-other`: u1 không liên quan.
 * Tài liệu `td-<việc>` gắn đúng việc đó; `td-orphan` gắn một việc đã xoá; `shared` không gắn việc nào.
 */
describe('DocumentService — tài liệu của Công việc khác', () => {
  function task(id: string, rootId: string, assigneeUserId: string) {
    return {
      id,
      rootId,
      code: id,
      title: id,
      createdBy: 'boss',
      assigneeUserId,
      participantUserIds: [],
      followerUserIds: [],
    };
  }

  function setup() {
    const tasks: Record<string, object> = {
      't-mine': task('t-mine', 't-mine', 'u1'),
      't-tree': task('t-tree', 't-root', 'x'),
      't-other': task('t-other', 't-other', 'x'),
    };
    const links: Record<string, { id: string; entityType: string; entityId: string }[]> = {
      'td-mine': [{ id: 'l-mine', entityType: 'standalone_task', entityId: 't-mine' }],
      'td-tree': [{ id: 'l-tree', entityType: 'standalone_task', entityId: 't-tree' }],
      'td-other': [{ id: 'l-other', entityType: 'standalone_task', entityId: 't-other' }],
      'td-orphan': [{ id: 'l-orphan', entityType: 'standalone_task', entityId: 'ghost' }],
      shared: [],
    };
    const listOptions: Record<string, unknown>[] = [];
    const folderScopes: unknown[] = [];
    const removedLinks: string[] = [];
    const store = {
      project: { findById: async () => undefined },
      member: { roleOf: async () => undefined, rolesIn: rolesInOf({}) },
      standaloneTask: {
        findById: async (_t: string, id: string) => tasks[id],
        isTreeMember: async (_t: string, rootId: string, userId: string) => rootId === 't-root' && userId === 'u1',
      },
      document: {
        findById: async (_t: string, id: string) =>
          id in links
            ? ({ id, projectId: undefined, folderId: 'f0', currentVersionId: `v:${id}` } as WorkspaceDocument)
            : undefined,
        listLinks: async (_t: string, id: string) => links[id] ?? [],
        findVersion: async (_t: string, versionId: string) => ({
          id: versionId,
          documentId: versionId.slice(2),
          fileName: 'a.pdf',
          contentType: 'application/pdf',
          sizeBytes: 1,
        }),
        storageKeyOf: async () => 'key',
        log: async () => undefined,
        list: async (_t: string, options: Record<string, unknown>) => {
          listOptions.push(options);
          return [{ id: 'td-mine', projectId: undefined, folderId: 'f-mine', versionCount: 1 }] as unknown as DocumentSummary[];
        },
        listVisibleFolders: async (_t: string, scope: unknown) => {
          folderScopes.push(scope);
          return [folder('f-root', undefined, undefined, 0), folder('f-mine', undefined, 'f-root', 1)];
        },
        findVisibleFolder: async (_t: string, _scope: unknown, id: string) =>
          id.startsWith('f-') ? folder(id, undefined, undefined, 0) : undefined,
        removeLink: async (_t: string, linkId: string) => {
          removedLinks.push(linkId);
        },
      },
    } as unknown as WorkspaceStore;
    const storage = { createDownloadUrl: async (key: string) => `https://s3.test/${key}` } as unknown as ObjectStoragePort;
    return {
      service: new DocumentService(store, new ProjectService(store), storage),
      listOptions,
      folderScopes,
      removedLinks,
    };
  }

  const user: WorkspaceActor = { ...me, canManage: false };

  it('người xem được việc tải được tệp, kể cả người chỉ có mặt trong cây việc', async () => {
    const { service } = setup();
    await expect(service.download(user, 'td-mine')).resolves.toMatchObject({ downloadUrl: 'https://s3.test/key' });
    await expect(service.download(user, 'td-tree')).resolves.toMatchObject({ fileName: 'a.pdf' });
  });

  it('người không liên quan nhận 404 khi mở hay tải theo id, kể cả liên kết trỏ vào việc đã xoá', async () => {
    const { service } = setup();
    for (const id of ['td-other', 'td-orphan']) {
      await expect(service.download(user, id)).rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
    }
  });

  it('tài liệu cấp đơn vị không gắn việc vẫn ai cũng mở được như trước', async () => {
    const { service } = setup();
    await expect(service.download(user, 'shared')).resolves.toBeDefined();
  });

  it('quản trị tenant, workspace.project.admin và workspace.manage thấy mọi tài liệu của việc', async () => {
    const { service } = setup();
    for (const actor of [
      { ...user, isTenantAdmin: true },
      { ...user, canAdminProjects: true },
      { ...user, canManage: true },
    ]) {
      await expect(service.download(actor, 'td-other')).resolves.toBeDefined();
    }
  });

  it('danh sách tài liệu lọc theo người xem được việc; quản trị thì không lọc', async () => {
    const { service, listOptions } = setup();
    await service.list(user, { search: 'hợp đồng' });
    await service.list(user, { folderId: 'f-mine' });
    await service.list({ ...user, isTenantAdmin: true }, {});
    // Phạm vi xem đi xuống store để lọc trong SQL: người thường bị lọc theo việc xem được, quản trị thì không.
    expect(listOptions.map((options) => options.scope)).toEqual([
      { viewerUserId: 'u1', allProjects: false, allTaskDocuments: false },
      { viewerUserId: 'u1', allProjects: false, allTaskDocuments: false },
      { viewerUserId: 'u1', allProjects: true, allTaskDocuments: true },
    ]);
  });

  it('tài liệu của một việc: người xem được việc thấy danh sách đang hoạt động gắn đúng việc đó', async () => {
    const { service, listOptions } = setup();
    const items = await service.listForStandaloneTask(user, 't-tree');
    expect(items.map((item) => item.id)).toEqual(['td-mine']);
    expect(listOptions).toEqual([
      {
        status: 'active',
        linkedTo: { entityType: 'standalone_task', entityId: 't-tree' },
        scope: { viewerUserId: 'u1', allProjects: false, allTaskDocuments: false },
      },
    ]);
  });

  it('tài liệu của một việc: người không liên quan và việc không tồn tại đều 404', async () => {
    const { service, listOptions } = setup();
    await expect(service.listForStandaloneTask(user, 't-other')).rejects.toMatchObject({
      code: 'STANDALONE_TASK_NOT_FOUND',
    });
    await expect(service.listForStandaloneTask(user, 'ghost')).rejects.toMatchObject({
      code: 'STANDALONE_TASK_NOT_FOUND',
    });
    expect(listOptions).toHaveLength(0);
    await expect(service.listForStandaloneTask({ ...user, isTenantAdmin: true }, 't-other')).resolves.toHaveLength(1);
  });

  it('cây thư mục lọc ngay trong SQL theo phạm vi người xem; quản trị Workspace không bị lọc việc', async () => {
    const { service, folderScopes } = setup();
    await service.folders(user);
    await service.folders({ ...user, canManage: true });
    await service.folders({ ...user, isTenantAdmin: true });
    expect(folderScopes).toEqual([
      { viewerUserId: 'u1', allProjects: false, allTaskDocuments: false },
      { viewerUserId: 'u1', allProjects: false, allTaskDocuments: true },
      { viewerUserId: 'u1', allProjects: true, allTaskDocuments: true },
    ]);
  });

  it('API gắn tài liệu từ chối đích Công việc khác', async () => {
    const { service } = setup();
    await expect(
      service.link({ ...user, canManage: true }, 'shared', { entityType: 'standalone_task', entityId: 't-mine' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('API không gỡ được liên kết Công việc khác, kể cả quản trị (gỡ thì tệp của việc thành tài liệu dùng chung)', async () => {
    const { service, removedLinks } = setup();
    await expect(service.unlink({ ...user, canManage: true }, 'td-other', 'l-other')).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    await expect(service.unlink({ ...user, isTenantAdmin: true }, 'td-mine', 'l-mine')).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    expect(removedLinks).toHaveLength(0);
  });
});

/**
 * Màn Tài liệu duyệt theo cấp: phạm vi xem đi xuống store, 404 cho nơi ngoài phạm vi, cắt trang trên dãy thư mục rồi tài
 * liệu (phần SQL được kiểm bằng PostgreSQL thật ở `postgres-document-explorer.integration.spec.ts`).
 */
describe('DocumentService — duyệt tài liệu theo cấp, phân trang', () => {
  function setup(foldersTotal = 3, documentsTotal = 120) {
    const nodeCalls: { scope: unknown; query: Record<string, unknown> }[] = [];
    const pageCalls: { scope: unknown; offset: number; limit: number; folderId?: string }[] = [];
    const visibleFolders = new Set(['f-open']);
    const store = {
      project: { findById: async (_t: string, id: string) => (id === 'p1' ? { id, code: 'DA-1', name: 'Alpha' } : undefined) },
      member: {
        roleOf: async (_t: string, projectId: string) => (projectId === 'p1' ? 'member' : undefined),
        rolesIn: rolesInOf({ p1: 'member' }),
      },
      document: {
        findVisibleFolder: async (_t: string, _scope: unknown, id: string) =>
          visibleFolders.has(id) ? folder(id, undefined, undefined, 0) : undefined,
        folderChains: async (_t: string, ids: readonly string[]) =>
          new Map(ids.map((id) => [id, [folder(id, undefined, undefined, 0)]])),
        listFolderNodes: async (_t: string, scope: unknown, query: { offset: number; limit: number }) => {
          nodeCalls.push({ scope, query });
          const items = Array.from({ length: Math.max(0, Math.min(query.limit, foldersTotal - query.offset)) }, (_, index) => ({
            kind: 'folder',
            id: `n${query.offset + index}`,
            name: `N${query.offset + index}`,
            depth: 1,
            childCount: 0,
            documentCount: 0,
          }));
          return { items, total: foldersTotal };
        },
        listPage: async (
          _t: string,
          options: { scope: unknown; folderId?: string },
          page: { offset: number; limit: number },
        ) => {
          pageCalls.push({ scope: options.scope, ...page, folderId: options.folderId });
          const items = Array.from({ length: Math.max(0, Math.min(page.limit, documentsTotal - page.offset)) }, (_, index) => ({
            id: `d${page.offset + index}`,
            folderId: 'f-open',
            versionCount: 1,
          }));
          return { items, total: documentsTotal };
        },
      },
    } as unknown as WorkspaceStore;
    return { service: serviceFor(store), nodeCalls, pageCalls };
  }

  it('trang đầu: thư mục con trước rồi tài liệu cho đủ kích thước trang; tổng là tổng hai phần', async () => {
    const { service, nodeCalls, pageCalls } = setup(3, 120);
    const result = await service.browse(me, { parentId: 'f-open', limit: 50 });
    expect(result.folders).toHaveLength(3);
    expect(result.documents).toHaveLength(47);
    expect(result).toMatchObject({ foldersTotal: 3, documentsTotal: 120, total: 123, offset: 0, limit: 50 });
    expect(nodeCalls[0]?.scope).toEqual({ viewerUserId: 'u1', allProjects: false, allTaskDocuments: false });
    expect(pageCalls[0]).toMatchObject({ offset: 0, limit: 47 });
  });

  it('trang sau: không còn thư mục, tài liệu bắt đầu đúng chỗ đã bỏ qua phần thư mục', async () => {
    const { service, pageCalls } = setup(3, 120);
    const result = await service.browse(me, { parentId: 'f-open', limit: 50, offset: 50 });
    expect(result.folders).toHaveLength(0);
    expect(pageCalls[0]).toMatchObject({ offset: 47, limit: 50 });
    expect(result.documents).toHaveLength(50);
  });

  it('kích thước trang bị chặn trong [1, 200]; offset âm hay chữ về 0', async () => {
    const { service, nodeCalls } = setup(500, 0);
    await service.browse(me, { limit: 9999, offset: -5 });
    await service.browse(me, { limit: 'abc', offset: 'x' });
    expect(nodeCalls.map((call) => [call.query.limit, call.query.offset])).toEqual([
      [200, 0],
      [50, 0],
    ]);
  });

  it('thư mục ngoài phạm vi và dự án không tham gia: 404/403, không gọi tiếp store', async () => {
    const { service, nodeCalls } = setup();
    await expect(service.browse(me, { parentId: 'f-secret' })).rejects.toMatchObject({ code: 'FOLDER_NOT_FOUND' });
    await expect(service.folderTree(me, { parentId: 'f-secret' })).rejects.toMatchObject({ code: 'FOLDER_NOT_FOUND' });
    await expect(service.browse(me, { projectId: 'p2' })).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
    expect(nodeCalls).toHaveLength(0);
  });

  it('có từ khoá hay bộ lọc thì chuyển sang danh sách phẳng, chỉ tài liệu', async () => {
    const { service, nodeCalls, pageCalls } = setup();
    const result = await service.browse(me, { search: 'báo cáo', kind: 'pdf', limit: 25 });
    expect(nodeCalls).toHaveLength(0);
    expect(pageCalls[0]).toMatchObject({ offset: 0, limit: 25 });
    expect(result.folders).toHaveLength(0);
    expect(result.total).toBe(120);
  });

  it('quản trị tenant được phạm vi đầy đủ; quản lý kho thấy mọi tài liệu việc nhưng không thêm dự án', async () => {
    const { service, nodeCalls } = setup();
    await service.browse({ ...me, isTenantAdmin: true }, {});
    await service.browse({ ...me, canManage: true }, {});
    await service.browse({ ...me, canAdminProjects: true }, {});
    expect(nodeCalls.map((call) => call.scope)).toEqual([
      { viewerUserId: 'u1', allProjects: true, allTaskDocuments: true },
      { viewerUserId: 'u1', allProjects: false, allTaskDocuments: true },
      { viewerUserId: 'u1', allProjects: true, allTaskDocuments: true },
    ]);
  });
});
