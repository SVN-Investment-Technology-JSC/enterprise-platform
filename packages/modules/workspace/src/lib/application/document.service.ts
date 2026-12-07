import {
  OfficePreviewConverter,
  S3ObjectStorage,
  isOfficePreviewable,
  officePreviewError,
  viewableContentType,
  type ObjectStoragePort,
} from '@enterprise-platform/adapter-storage';
import {
  ALLOWED_DOCUMENT_CONTENT_TYPES,
  DOCUMENT_AUDIENCES,
  DOCUMENT_LINK_ENTITY_TYPES,
  DOCUMENT_MAX_BYTES,
  DOCUMENT_PAGE_SIZE_DEFAULT,
  DOCUMENT_PAGE_SIZE_MAX,
  DOCUMENT_STATUSES,
  FOLDER_TREE_PAGE_SIZE,
  MAX_FOLDER_DEPTH,
  PRESIGNED_URL_TTL_SECONDS,
  PREVIEWABLE_DOCUMENT_CONTENT_TYPES,
  WORKSPACE_LAUNCH_URL,
  type AddFolderRefRequest,
  type DocumentAudience,
  type CreateDocumentRequest,
  type CreateDocumentResponse,
  type CreateFolderRequest,
  type CreateVersionRequest,
  type DocumentDetail,
  type DocumentBrowsePage,
  type DocumentFolder,
  type DocumentFolderHit,
  type DocumentFolderNodePage,
  type DocumentFolderRef,
  type DocumentLocationStep,
  type DocumentLinkEntityType,
  type DocumentStatus,
  type DocumentSummary,
  type DocumentVersion,
  type DownloadMode,
  type DownloadTicket,
  type LinkDocumentRequest,
  type UpdateFolderRequest,
  type UploadTicket,
  type WorkspaceDocument,
} from '@enterprise-platform/contracts-workspace';
import { randomUUID } from 'node:crypto';
import {
  DocumentLockedError,
  DocumentNotFoundError,
  DocumentUnlockForbiddenError,
  EventNotFoundError,
  FolderNotFoundError,
  ProjectForbiddenError,
  StandaloneTaskNotFoundError,
  WorkItemNotFoundError,
  WorkspaceValidationError,
} from '../domain/workspace.error.js';
import {
  assertProjectWritable,
  hasProjectRole,
  requireProjectRole,
  seesAllProjects,
  type ProjectService,
} from './project.service.js';
import {
  canSeeTaskDocument,
  seesAllTaskDocuments,
  standaloneTaskRoleFor,
} from './standalone-task-access.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { DocumentListQuery, DocumentScope, WorkspaceStore } from './workspace-store.port.js';

/** Người tải lên chỉ tự bỏ được tệp chưa gửi trong khoảng này kể từ lúc tải lên (xem `discardUnsentChatUpload`). */
const DISCARD_UPLOAD_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * Tài liệu của Workspace.
 *
 * **Máy chủ không bao giờ nhận hay gửi byte của tệp.** Nó chỉ ghi siêu dữ
 * liệu, sinh `storage_key`, và ký URL cho trình duyệt tự `PUT` hoặc `GET`
 * thẳng lên kho lưu trữ. Cùng khuôn với `AssetDocumentService` của Inventory
 * và `ProcedureAttachmentService` của Quy trình.
 */
export class DocumentService {
  constructor(
    private readonly store: WorkspaceStore,
    private readonly projects: ProjectService,
    private readonly storage: ObjectStoragePort = new S3ObjectStorage({
      /*
       * Hai đầu nối khác nhau, như Kho, Bảo trì và Quy trình đang làm:
       *
       * - `internalEndpoint` là đường server gọi kho trong mạng nội bộ;
       * - `publicEndpoint` là host đi vào **URL ký sẵn** mà trình duyệt mở.
       *
       * Gộp làm một là hỏng: ký bằng `http://minio:9000` thì chỉ máy nằm trong
       * mạng Docker mới tải lên hay tải xuống được, người dùng thật mở link sẽ
       * gặp lỗi không phân giải được tên miền.
       */
      internalEndpoint:
        process.env.S3_INTERNAL_ENDPOINT ?? process.env.S3_ENDPOINT ?? 'http://minio:9000',
      publicEndpoint:
        process.env.S3_PUBLIC_ENDPOINT ?? process.env.S3_ENDPOINT ?? 'http://localhost:9010',
      region: process.env.S3_REGION ?? 'us-east-1',
      bucket: process.env.S3_BUCKET ?? 'enterprise-platform',
      accessKeyId: process.env.S3_ACCESS_KEY_ID ?? 'platform',
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? 'platform-development-secret',
    }),
    /**
     * Chuyển .doc/.xls/.ppt… sang PDF để xem trước (docs/office-preview.md). Mặc định dựng từ `OFFICE_PREVIEW_URL` khi kho là
     * `S3ObjectStorage`; không đặt biến đó thì tắt và tệp chỉ tải về.
     */
    private readonly officePreview: OfficePreviewConverter | undefined = storage instanceof S3ObjectStorage
      ? OfficePreviewConverter.fromEnv(storage)
      : undefined,
  ) {}

  /* ------------------------------------------------------------ thư mục */

  /**
   * Thư mục người gọi được thấy, một danh sách phẳng. Lọc ngay trong SQL theo phạm vi (xem `documentScope`): thư mục dự án
   * chỉ cho thành viên, thư mục chỉ chứa tài liệu gắn Công việc khác chỉ cho người xem được việc.
   *
   * Có `projectId` thì chỉ trả thư mục của dự án đó và các thư mục cấp đơn vị dẫn tới chúng (không đổ nghìn thư mục việc).
   * Màn Tài liệu đầy đủ không dùng danh sách này: nó nạp cây theo cấp (`folderTree`) để không đưa cả kho về trình duyệt.
   */
  async folders(
    actor: WorkspaceActor,
    projectId?: string,
  ): Promise<readonly DocumentFolder[]> {
    if (projectId) await this.projects.access(actor, projectId);
    return this.store.document.listVisibleFolders(actor.tenantId, documentScope(actor), projectId);
  }

  /**
   * Một cấp của cây thư mục: gốc (kho đơn vị rồi các nhóm theo dự án), con của một thư mục, hoặc thư mục cấp dự án của một
   * dự án. Mỗi nút kèm số thư mục con và số tài liệu đã đếm gộp, chỉ tính phần người gọi được thấy.
   *
   * Thư mục/dự án ngoài phạm vi trả 404/403 như khi mở thẳng, không lộ tên.
   */
  async folderTree(
    actor: WorkspaceActor,
    query: { parentId?: string; projectId?: string; search?: string; offset?: unknown; limit?: unknown },
  ): Promise<DocumentFolderNodePage> {
    if (query.parentId) {
      const parent = await this.store.document.findVisibleFolder(
        actor.tenantId,
        documentScope(actor),
        query.parentId,
      );
      if (!parent) throw new FolderNotFoundError(query.parentId);
    } else if (query.projectId) {
      await this.projects.access(actor, query.projectId);
    }
    const offset = pageOffset(query.offset);
    const limit = pageLimit(query.limit, FOLDER_TREE_PAGE_SIZE);
    const page = await this.store.document.listFolderNodes(actor.tenantId, documentScope(actor), {
      parentId: query.parentId || undefined,
      projectId: query.parentId ? undefined : query.projectId || undefined,
      search: query.search?.trim() || undefined,
      offset,
      limit,
    });
    return { items: page.items, total: page.total, offset, limit };
  }

  /**
   * Tìm thư mục theo tên (hoặc mã/tên dự án) trong phạm vi người gọi thấy, kèm đường dẫn đọc được. Dùng cho ô lọc của cây
   * và cho hộp chọn thư mục (tải lên, chuyển, thêm vào thư mục) thay vì nạp mọi thư mục vào một danh sách chọn.
   */
  async searchFolders(
    actor: WorkspaceActor,
    query: {
      search?: string;
      projectId?: string;
      sharedOnly?: unknown;
      maxDepth?: unknown;
      excludeBranchOf?: string;
      limit?: unknown;
    },
  ): Promise<readonly DocumentFolderHit[]> {
    if (query.projectId) await this.projects.access(actor, query.projectId);
    const maxDepth = Number(query.maxDepth);
    const folders = await this.store.document.searchFolders(actor.tenantId, documentScope(actor), {
      search: query.search?.trim() || undefined,
      projectId: query.projectId || undefined,
      sharedOnly: query.sharedOnly === true || query.sharedOnly === 'true' || query.sharedOnly === '1',
      maxDepth: Number.isInteger(maxDepth) && query.maxDepth !== undefined && query.maxDepth !== '' ? maxDepth : undefined,
      excludeBranchOf: query.excludeBranchOf || undefined,
      limit: pageLimit(query.limit, 30, 100),
    });
    const chains = await this.store.document.folderChains(
      actor.tenantId,
      folders.map((folder) => folder.id),
    );
    return folders.map((folder) => ({
      ...folder,
      path: pathLabel(chains.get(folder.id) ?? [folder]),
    }));
  }

  /**
   * Một trang của vị trí đang mở trong màn Tài liệu (xem `DocumentBrowsePage`).
   *
   * Duyệt: thư mục con (đã đếm gộp) rồi tài liệu của thư mục, cắt trang trên dãy ghép. Tìm/lọc (từ khoá, loại tệp, "của
   * tôi", công việc gắn, phân loại): chỉ tài liệu khớp ở mọi thư mục trong phạm vi, tuỳ chọn thu hẹp theo dự án. Mọi bước
   * lọc phạm vi nằm trong SQL; trang trả về chỉ có dữ liệu người gọi được thấy.
   */
  async browse(
    actor: WorkspaceActor,
    query: {
      parentId?: string;
      projectId?: string;
      search?: string;
      kind?: string;
      mine?: unknown;
      audience?: string;
      linkedType?: string;
      linkedId?: string;
      sort?: string;
      dir?: string;
      offset?: unknown;
      limit?: unknown;
    },
  ): Promise<DocumentBrowsePage> {
    const scope = documentScope(actor);
    const offset = pageOffset(query.offset);
    const limit = pageLimit(query.limit, DOCUMENT_PAGE_SIZE_DEFAULT);
    const flat =
      Boolean(query.search?.trim()) ||
      Boolean(query.kind) ||
      isTrue(query.mine) ||
      Boolean(query.audience) ||
      Boolean(query.linkedType && query.linkedId);

    let folder: DocumentFolder | undefined;
    if (query.parentId) {
      folder = await this.store.document.findVisibleFolder(actor.tenantId, scope, query.parentId);
      if (!folder) throw new FolderNotFoundError(query.parentId);
    }
    let project: { id: string; name: string } | undefined;
    if (query.projectId && !query.parentId) {
      const access = await this.projects.access(actor, query.projectId);
      project = { id: access.project.id, name: `${access.project.code} · ${access.project.name}` };
    }

    const sort = query.sort === 'name' ? 'name' : 'updated';
    const direction = query.dir === 'asc' ? 'asc' : query.dir === 'desc' ? 'desc' : sort === 'name' ? 'asc' : 'desc';
    const documentFilter = {
      status: 'active' as DocumentStatus,
      audience: parseAudience(query.audience),
      search: query.search?.trim() || undefined,
      kind: query.kind || undefined,
      mineUserId: isTrue(query.mine) ? actor.userId : undefined,
      linkedTo:
        query.linkedType && query.linkedId
          ? { entityType: query.linkedType as DocumentLinkEntityType, entityId: query.linkedId }
          : undefined,
      sort,
      direction,
      scope,
    } as const;

    const path = folder
      ? await this.locationPath(actor, folder)
      : project
        ? [{ kind: 'project' as const, id: project.id, name: project.name, projectId: project.id }]
        : [];

    if (flat) {
      const result = await this.store.document.listPage(
        actor.tenantId,
        { ...documentFilter, projectId: query.projectId || undefined, folderId: query.parentId || undefined },
        { offset, limit },
      );
      return {
        folders: [],
        documents: await this.present(actor, result.items),
        foldersTotal: 0,
        documentsTotal: result.total,
        total: result.total,
        offset,
        limit,
        path,
      };
    }

    // Duyệt: thư mục con trước, tài liệu của thư mục sau.
    const nodes = await this.store.document.listFolderNodes(actor.tenantId, scope, {
      parentId: query.parentId || undefined,
      projectId: query.parentId ? undefined : query.projectId || undefined,
      offset,
      limit,
    });
    let documents: readonly DocumentSummary[] = [];
    let documentsTotal = 0;
    if (query.parentId) {
      const remaining = limit - nodes.items.length;
      const result = await this.store.document.listPage(
        actor.tenantId,
        { ...documentFilter, folderId: query.parentId },
        // Chưa tới phần tài liệu thì chỉ lấy tổng (một dòng); tới rồi thì cắt đúng chỗ tiếp theo.
        remaining > 0
          ? { offset: Math.max(0, offset - nodes.total), limit: remaining }
          : { offset: 0, limit: 1 },
      );
      documentsTotal = result.total;
      documents = remaining > 0 ? result.items : [];
    }
    return {
      folders: nodes.items,
      documents: await this.present(actor, documents),
      foldersTotal: nodes.total,
      documentsTotal,
      total: nodes.total + documentsTotal,
      offset,
      limit,
      path,
    };
  }

  /** Đường dẫn tới một thư mục: các cấp đơn vị, nhóm dự án, rồi các cấp trong dự án (bỏ thư mục chỉ lặp tên dự án). */
  private async locationPath(actor: WorkspaceActor, folder: DocumentFolder): Promise<DocumentLocationStep[]> {
    const chain = (await this.store.document.folderChains(actor.tenantId, [folder.id])).get(folder.id) ?? [folder];
    const steps: DocumentLocationStep[] = [];
    let projectAdded = false;
    for (const item of chain) {
      if (item.projectId && !projectAdded) {
        projectAdded = true;
        const title = `${item.projectCode ?? ''} · ${item.projectName ?? ''}`;
        steps.push({ kind: 'project', id: item.projectId, name: item.projectCode ? title : 'Dự án', projectId: item.projectId });
        // Thư mục cấp dự án mang đúng "MÃ · Tên" thì đã hiện ở bước dự án, không lặp lại.
        if (item.name === title) continue;
      }
      steps.push({ kind: 'folder', id: item.id, name: item.name, projectId: item.projectId });
    }
    return steps;
  }

  /** Thêm `launchUrl` và gỡ việc gắn của dự án người xem không tham gia khỏi từng dòng. */
  private async present(actor: WorkspaceActor, items: readonly DocumentSummary[]): Promise<DocumentSummary[]> {
    const visible = await this.filterVisible(actor, items);
    return visible.map((item) => ({ ...item, launchUrl: `${WORKSPACE_LAUNCH_URL}#documents/${item.id}` }));
  }

  async createFolder(
    actor: WorkspaceActor,
    input: CreateFolderRequest,
  ): Promise<DocumentFolder> {
    const name = requireText(input.name, 'Tên thư mục', 180);

    // Thư mục cấp đơn vị dùng chung cho cả tenant, nên chỉ quản trị viên
    // tenant được tạo; thư mục dự án mượn hàng rào thành viên của dự án.
    if (!input.projectId) {
      if (!actor.canManage && !actor.isTenantAdmin) throw new ProjectForbiddenError();
    } else {
      // Thư mục chung của dự án: mọi thành viên (trừ người chỉ xem) tự tạo và
      // quản lý được, không cần thêm quyền nào ở cấp Platform.
      await this.requireProjectMember(actor, input.projectId);
    }

    let depth = 0;
    if (input.parentId) {
      const parent = await this.store.document.findFolder(actor.tenantId, input.parentId);
      if (!parent) throw new FolderNotFoundError(input.parentId);
      // Thư mục của dự án ĐƯỢC nằm trong thư mục cấp đơn vị: đó là cách kho
      // chung của văn thư gom tài liệu theo từng dự án ("Hợp đồng / DA-001 ·
      // … / CV-003 · …"). Chiều ngược lại vẫn cấm — một thư mục dùng chung
      // toàn tenant mà nằm trong dự án thì người ngoài dự án không tới được
      // nó — và cũng cấm trộn hai dự án khác nhau.
      const parentScope = parent.projectId ?? null;
      const childScope = input.projectId ?? null;
      if (parentScope !== childScope && !(parentScope === null && childScope !== null)) {
        throw new WorkspaceValidationError('Thư mục con phải cùng phạm vi với thư mục cha.');
      }
      depth = parent.depth + 1;
      if (depth > MAX_FOLDER_DEPTH - 1) {
        throw new WorkspaceValidationError(
          `Cây thư mục tối đa ${MAX_FOLDER_DEPTH} cấp.`,
        );
      }
    }

    return this.store.document.createFolder(actor.tenantId, actor.userId, {
      projectId: input.projectId ?? null,
      parentId: input.parentId ?? null,
      name,
      depth,
    });
  }

  /**
   * Đổi tên hoặc chuyển một thư mục sang cha khác.
   *
   * Cùng luật với lúc tạo: thư mục dự án được nằm trong kho đơn vị nhưng
   * không ngược lại, không trộn hai dự án, cây tối đa 5 cấp — tính cả nhánh
   * con cháu đi theo. Không cho chuyển vào chính nó hay vào con cháu của nó.
   */
  async updateFolder(
    actor: WorkspaceActor,
    folderId: string,
    input: UpdateFolderRequest,
  ): Promise<DocumentFolder> {
    const folder = await this.store.document.findFolder(actor.tenantId, folderId);
    if (!folder || !folder.isActive) throw new FolderNotFoundError(folderId);
    await this.requireFolderWrite(actor, folder);

    const name =
      input?.name === undefined ? folder.name : requireText(input.name, 'Tên thư mục', 180);
    const currentParent = folder.parentId ?? null;
    const parentId = input?.parentId === undefined ? currentParent : input.parentId || null;

    let depthDelta = 0;
    if (parentId !== currentParent) {
      const folders = await this.store.document.listFolders(actor.tenantId, folder.projectId);
      // Nhánh của thư mục đang chuyển: chính nó và mọi con cháu còn hoạt động.
      const branch = new Set([folder.id]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const item of folders) {
          if (item.parentId && branch.has(item.parentId) && !branch.has(item.id)) {
            branch.add(item.id);
            grew = true;
          }
        }
      }

      let newDepth = 0;
      if (parentId) {
        if (branch.has(parentId)) {
          throw new WorkspaceValidationError(
            'Không chuyển được thư mục vào chính nó hoặc vào thư mục con của nó.',
          );
        }
        const parent =
          folders.find((item) => item.id === parentId) ??
          (await this.store.document.findFolder(actor.tenantId, parentId));
        if (!parent || !parent.isActive) throw new FolderNotFoundError(parentId);
        const parentScope = parent.projectId ?? null;
        const childScope = folder.projectId ?? null;
        if (parentScope !== childScope && !(parentScope === null && childScope !== null)) {
          throw new WorkspaceValidationError('Thư mục con phải cùng phạm vi với thư mục cha.');
        }
        newDepth = parent.depth + 1;
      }

      depthDelta = newDepth - folder.depth;
      const deepest = Math.max(
        folder.depth,
        ...folders.filter((item) => branch.has(item.id)).map((item) => item.depth),
      );
      if (deepest + depthDelta > MAX_FOLDER_DEPTH - 1) {
        throw new WorkspaceValidationError(`Cây thư mục tối đa ${MAX_FOLDER_DEPTH} cấp.`);
      }
    }

    return this.store.document.updateFolder(actor.tenantId, folderId, {
      name,
      parentId,
      depthDelta,
    });
  }

  /**
   * Dọn sẵn đường dẫn `<gốc>/<dự án>/<công việc>` rồi trả về thư mục lá.
   *
   * Người dùng chỉ chọn **thư mục gốc** (ví dụ "Hợp đồng" của kho văn thư);
   * phần còn lại hệ thống tự lo, và lần sau tải lên cùng công việc đó thì dùng
   * lại đúng thư mục cũ chứ không đẻ thêm. Tìm theo tên trong cùng thư mục cha
   * nên hai lượt tải song song cùng lắm tạo trùng một lần, không dựng hai
   * nhánh khác nhau.
   *
   * Không có `workItemId` thì dừng ở cấp dự án — vẫn đúng khi tải tài liệu
   * chung của cả dự án.
   */
  async ensurePath(
    actor: WorkspaceActor,
    input: { rootFolderId?: string; projectId: string; workItemId?: string },
  ): Promise<DocumentFolder> {
    const root = input.rootFolderId
      ? await this.store.document.findFolder(actor.tenantId, input.rootFolderId)
      : undefined;
    if (input.rootFolderId && !root) throw new FolderNotFoundError(input.rootFolderId);

    const access = await this.projects.access(actor, input.projectId);
    requireProjectRole(access, 'member');
    assertProjectWritable(access.project);
    if (!actor.canWriteDocuments) throw new ProjectForbiddenError();

    // Gốc phải là kho chung hoặc kho của chính dự án này.
    if (root?.projectId && root.projectId !== input.projectId) {
      throw new WorkspaceValidationError(
        'Thư mục gốc thuộc dự án khác, không đặt tài liệu của dự án này vào được.',
      );
    }

    const project = await this.store.project.findById(actor.tenantId, input.projectId);
    if (!project) throw new WorkspaceValidationError('Không tìm thấy dự án.');

    // `parent` rỗng: thư mục nằm ở cấp gốc của kho, thuộc riêng dự án.
    const ensureChild = async (
      parent: DocumentFolder | undefined,
      name: string,
    ): Promise<DocumentFolder> => {
      const siblings = await this.store.document.listFolders(actor.tenantId, input.projectId);
      const existing = siblings.find(
        (folder) =>
          (folder.parentId ?? null) === (parent?.id ?? null) &&
          (parent || folder.projectId === input.projectId) &&
          folder.isActive &&
          folder.name.trim().toLowerCase() === name.trim().toLowerCase(),
      );
      if (existing) return existing;
      return this.createFolder(actor, {
        projectId: input.projectId,
        parentId: parent?.id,
        name,
      });
    };

    const projectFolder = await ensureChild(root, `${project.code} · ${project.name}`);
    if (!input.workItemId) return projectFolder;

    const item = await this.store.workItem.findById(actor.tenantId, input.workItemId);
    if (!item || item.projectId !== input.projectId) {
      throw new WorkspaceValidationError('Công việc không thuộc dự án đã chọn.');
    }
    return ensureChild(projectFolder, `${item.code} · ${item.title}`);
  }

  /**
   * Gỡ một thư mục khỏi cây.
   *
   * **Chỉ gỡ thư mục rỗng.** Còn tài liệu hay thư mục con thì từ chối và nói rõ
   * còn bao nhiêu: xoá dây chuyền một nhánh tài liệu là thao tác không có
   * đường lùi, và người bấm thường không biết bên dưới có gì.
   *
   * Thư mục không bị xoá khỏi CSDL, chỉ `is_active = false`, để tài liệu đã lưu
   * trữ vẫn còn đường dẫn mà tra ngược.
   */
  async removeFolder(actor: WorkspaceActor, folderId: string): Promise<void> {
    const folder = await this.store.document.findFolder(actor.tenantId, folderId);
    if (!folder) throw new FolderNotFoundError(folderId);

    // Thư mục chung của dự án do thành viên tự quản lý, nên thành viên xoá
    // được thư mục rỗng. Kho cấp đơn vị dùng chung cả tenant: vẫn cần quyền
    // xoá riêng, người soạn tài liệu không đương nhiên được dọn cây đó.
    if (folder.projectId) {
      await this.requireProjectMember(actor, folder.projectId);
    } else if (!actor.canDeleteDocuments) {
      throw new ProjectForbiddenError();
    }

    const siblings = await this.store.document.listFolders(actor.tenantId, folder.projectId);
    const children = siblings.filter((item) => item.parentId === folderId && item.isActive);
    if (children.length > 0) {
      throw new WorkspaceValidationError(
        `Thư mục còn ${children.length} thư mục con. Hãy xoá hoặc chuyển chúng đi trước.`,
      );
    }
    const documents = await this.store.document.countActiveDocuments(actor.tenantId, folderId);
    if (documents > 0) {
      throw new WorkspaceValidationError(
        `Thư mục còn ${documents} tài liệu. Hãy lưu trữ chúng trước khi xoá thư mục.`,
      );
    }

    await this.store.document.deactivateFolder(actor.tenantId, folderId);
  }

  /* ----------------------------------------------------------- tài liệu */

  async list(actor: WorkspaceActor, query: DocumentListParams): Promise<readonly DocumentSummary[]> {
    const filter = await this.listFilter(actor, query);
    return this.present(actor, await this.store.document.list(actor.tenantId, filter));
  }

  /** Như `list` nhưng một trang (`offset`/`limit`, mặc định 50, tối đa 200) kèm tổng số khớp bộ lọc và phạm vi. */
  async listPaged(
    actor: WorkspaceActor,
    query: DocumentListParams,
  ): Promise<{ items: readonly DocumentSummary[]; total: number; offset: number; limit: number }> {
    const filter = await this.listFilter(actor, query);
    const offset = pageOffset(query.offset);
    const limit = pageLimit(query.limit, DOCUMENT_PAGE_SIZE_DEFAULT);
    const result = await this.store.document.listPage(actor.tenantId, filter, { offset, limit });
    return { items: await this.present(actor, result.items), total: result.total, offset, limit };
  }

  private async listFilter(actor: WorkspaceActor, query: DocumentListParams): Promise<DocumentListQuery> {
    if (query.projectId) await this.projects.access(actor, query.projectId);
    if (query.folderId) {
      const folder = await this.store.document.findVisibleFolder(
        actor.tenantId,
        documentScope(actor),
        query.folderId,
      );
      if (!folder) throw new FolderNotFoundError(query.folderId);
    }
    const sort = query.sort === 'name' ? ('name' as const) : ('updated' as const);
    return {
      projectId: query.projectId,
      folderId: query.folderId,
      status: parseStatus(query.status) ?? 'active',
      audience: parseAudience(query.audience),
      search: query.search?.trim() || undefined,
      linkedTo:
        query.linkedType && query.linkedId
          ? { entityType: query.linkedType as DocumentLinkEntityType, entityId: query.linkedId }
          : undefined,
      kind: query.kind || undefined,
      mineUserId: isTrue(query.mine) ? actor.userId : undefined,
      sort,
      direction: query.dir === 'asc' ? 'asc' : query.dir === 'desc' ? 'desc' : sort === 'name' ? 'asc' : 'desc',
      // Phạm vi xem (dự án người xem tham gia, tài liệu gắn việc xem được) lọc ngay trong SQL, nên tổng và trang đều đúng.
      scope: documentScope(actor),
    };
  }

  /**
   * Tài liệu đang hoạt động đã gắn vào một Công việc khác (việc ngoài dự án).
   *
   * Ai xem được việc (cùng luật với màn Công việc khác) thì xem được; quản trị Workspace cũng xem được như mọi tài liệu
   * khác. Người không liên quan nhận 404 như khi mở chính việc đó. Tải xuống đi qua `download` như tài liệu thường.
   */
  async listForStandaloneTask(
    actor: WorkspaceActor,
    taskId: string,
  ): Promise<readonly DocumentSummary[]> {
    const task = await this.store.standaloneTask.findById(actor.tenantId, taskId);
    if (!task) throw new StandaloneTaskNotFoundError();
    if (
      !seesAllTaskDocuments(actor) &&
      !(await standaloneTaskRoleFor(this.store, actor.tenantId, task, actor.userId))
    ) {
      throw new StandaloneTaskNotFoundError();
    }
    const items = await this.store.document.list(actor.tenantId, {
      status: 'active',
      linkedTo: { entityType: 'standalone_task', entityId: task.id },
      scope: documentScope(actor),
    });
    return this.filterVisible(actor, items);
  }

  async detail(actor: WorkspaceActor, documentId: string): Promise<DocumentDetail> {
    const document = await this.loadVisible(actor, documentId);
    const [versions, links, refs] = await Promise.all([
      this.store.document.listVersions(actor.tenantId, documentId),
      this.store.document.listLinks(actor.tenantId, documentId),
      this.store.document.listFolderRefs(actor.tenantId, documentId),
    ]);
    await this.store.document.log(actor.tenantId, actor.userId, {
      documentId,
      action: 'view',
    });
    // Đường dẫn đọc được của thư mục gốc và các thư mục tham chiếu; thư mục tham chiếu người xem không thấy thì không trả.
    const scope = documentScope(actor);
    const visibleRefs = (
      await Promise.all(
        refs.map(async (ref) =>
          (await this.store.document.findVisibleFolder(actor.tenantId, scope, ref.folderId)) ? ref : undefined,
        ),
      )
    ).filter((ref): ref is DocumentFolderRef => ref !== undefined);
    const chains = await this.store.document.folderChains(actor.tenantId, [
      document.folderId,
      ...visibleRefs.map((ref) => ref.folderId),
    ]);
    const labelOf = (folderId: string) => {
      const chain = chains.get(folderId);
      return chain && chain.length > 0 ? pathLabel(chain) : undefined;
    };
    return {
      ...document,
      versions,
      links,
      folderRefs: visibleRefs.map((ref) => ({ ...ref, path: labelOf(ref.folderId) })),
      folderPath: labelOf(document.folderId),
    };
  }

  /**
   * Chặng 1 của luồng ba chặng: ghi siêu dữ liệu và trả URL ký trước.
   *
   * Chặng 2 là trình duyệt `PUT` thẳng lên `uploadUrl`; chặng 3 là trình
   * duyệt gọi `completeUpload`. Kho lưu trữ không báo lại cho server, nên cho
   * tới chặng 3 `size_bytes` để rỗng — rỗng là tín hiệu "chưa tải lên xong".
   * Ghi luôn con số client khai ở chặng 1 thì một lượt `PUT` hỏng vẫn trông
   * như tài liệu hoàn chỉnh.
   */
  async create(
    actor: WorkspaceActor,
    input: CreateDocumentRequest,
  ): Promise<CreateDocumentResponse> {
    const folder = await this.store.document.findFolder(actor.tenantId, input.folderId ?? '');
    if (!folder) throw new FolderNotFoundError(String(input.folderId ?? '(trống)'));
    await this.requireWriteAccess(actor, folder.projectId);

    const name = requireText(input.name, 'Tên tài liệu', 255);
    const file = this.validateFile(input.fileName, input.contentType, input.sizeBytes);
    // Kiểm đích gắn TRƯỚC khi ghi, để một đích sai không để lại tài liệu mồ côi.
    if (input.linkTo?.entityType && input.linkTo.entityId) {
      await this.requireLinkTarget(actor, folder.projectId, input.linkTo);
    }

    const storageKey = this.storageKey(actor, folder.projectId, 1, file.fileName);
    const created = await this.store.document.create(actor.tenantId, actor.userId, {
      folderId: folder.id,
      projectId: folder.projectId ?? null,
      name,
      description: input.description ?? null,
      storageKey,
      fileName: file.fileName,
      contentType: file.contentType,
      // Rỗng cho tới khi trình duyệt báo tải lên xong — xem `completeUpload`.
      sizeBytes: null,
      changeNote: input.note ?? null,
    });

    if (input.linkTo?.entityType && input.linkTo.entityId) {
      await this.store.document.addLink(actor.tenantId, actor.userId, {
        documentId: created.document.id,
        entityType: input.linkTo.entityType,
        entityId: input.linkTo.entityId,
      });
    }

    await this.store.document.log(actor.tenantId, actor.userId, {
      documentId: created.document.id,
      versionId: created.version.id,
      action: 'upload',
    });

    return {
      document: created.document,
      version: created.version,
      uploadUrl: await this.storage.createUploadUrl({
        key: storageKey,
        contentType: file.contentType,
        expiresInSeconds: PRESIGNED_URL_TTL_SECONDS,
      }),
      expiresInSeconds: PRESIGNED_URL_TTL_SECONDS,
    };
  }

  /** Phiên bản mới. Phải đang giữ khoá, và bắt buộc có ghi chú thay đổi. */
  async addVersion(
    actor: WorkspaceActor,
    documentId: string,
    input: CreateVersionRequest,
  ): Promise<UploadTicket> {
    const document = await this.loadVisible(actor, documentId);
    await this.requireWriteAccess(actor, document.projectId);

    // Giữ khoá trước khi tạo phiên bản là cách duy nhất tránh hai người cùng
    // soạn rồi ghi đè nhau mà không ai biết.
    if (document.lockedByUserId !== actor.userId) {
      throw new DocumentLockedError(document.lockedByUserId ?? 'người khác');
    }

    const changeNote = requireText(input.changeNote, 'Ghi chú thay đổi', 500);
    const file = this.validateFile(input.fileName, input.contentType, input.sizeBytes);

    const versions = await this.store.document.listVersions(actor.tenantId, documentId);
    const versionNo = Math.max(0, ...versions.map((entry) => entry.versionNo)) + 1;
    const storageKey = this.storageKey(actor, document.projectId, versionNo, file.fileName);

    const version = await this.store.document.addVersion(actor.tenantId, actor.userId, {
      documentId,
      versionNo,
      storageKey,
      fileName: file.fileName,
      contentType: file.contentType,
      // Rỗng cho tới khi trình duyệt báo tải lên xong — xem `completeUpload`.
      sizeBytes: null,
      changeNote,
    });

    await this.store.document.log(actor.tenantId, actor.userId, {
      documentId,
      versionId: version.id,
      action: 'upload',
    });

    return {
      version,
      uploadUrl: await this.storage.createUploadUrl({
        key: storageKey,
        contentType: file.contentType,
        expiresInSeconds: PRESIGNED_URL_TTL_SECONDS,
      }),
      expiresInSeconds: PRESIGNED_URL_TTL_SECONDS,
    };
  }

  /**
   * Chặng 3: trình duyệt báo đã `PUT` xong.
   *
   * Server không kiểm được tệp có thật trên kho hay không — adapter không có
   * lệnh `HEAD`. Chặng này chỉ bảo đảm một điều: lượt `PUT` **hỏng** thì
   * không bao giờ tới đây, nên phiên bản ở lại "chưa tải lên xong".
   */
  async completeUpload(
    actor: WorkspaceActor,
    documentId: string,
    versionId: string,
    sizeBytes: unknown,
  ): Promise<DocumentVersion> {
    const document = await this.loadVisible(actor, documentId);
    await this.requireWriteAccess(actor, document.projectId);

    const version = await this.store.document.findVersion(actor.tenantId, versionId);
    if (!version || version.documentId !== documentId) throw new DocumentNotFoundError(versionId);

    const size = Number(sizeBytes);
    if (!Number.isInteger(size) || size < 0) {
      throw new WorkspaceValidationError('Dung lượng tệp phải là số nguyên không âm.');
    }
    if (size > DOCUMENT_MAX_BYTES) {
      throw new WorkspaceValidationError(
        `Tệp không được vượt quá ${Math.round(DOCUMENT_MAX_BYTES / 1024 / 1024)} MB.`,
      );
    }

    const completed = await this.store.document.completeVersion(actor.tenantId, versionId, size);
    if (!completed) throw new DocumentNotFoundError(versionId);
    return completed;
  }

  /** URL tải xuống ký trước. `versionId` rỗng nghĩa là phiên bản hiện hành. */
  /**
   * Cấp URL ký sẵn để lấy tệp của một phiên bản.
   *
   * `preview`: chỉ cho loại tệp xem trước được, URL ép trình duyệt mở ngay tại
   * chỗ (`inline`) thay vì tải về, và nhật ký ghi là "xem" chứ không phải "tải
   * xuống".
   */
  async download(
    actor: WorkspaceActor,
    documentId: string,
    versionId?: string,
    mode: DownloadMode = 'download',
  ): Promise<DownloadTicket> {
    const document = await this.loadVisible(actor, documentId);
    const targetId = versionId ?? document.currentVersionId;
    if (!targetId) throw new DocumentNotFoundError(documentId);

    const version = await this.store.document.findVersion(actor.tenantId, targetId);
    if (!version || version.documentId !== documentId) throw new DocumentNotFoundError(targetId);
    // `sizeBytes` rỗng nghĩa là lượt tải lên chưa hoàn tất; ký URL cho một
    // object không tồn tại chỉ dẫn tới lỗi khó hiểu ở trình duyệt.
    if (version.sizeBytes == null) {
      throw new WorkspaceValidationError(
        'Phiên bản này chưa tải lên xong, chưa tải xuống được.',
      );
    }

    const preview = mode === 'preview';
    if (preview && !PREVIEWABLE_DOCUMENT_CONTENT_TYPES.includes(version.contentType)) {
      throw new WorkspaceValidationError(
        'Định dạng này chưa xem trước được, hãy tải xuống để mở.',
      );
    }

    const key = await this.store.document.storageKeyOf(actor.tenantId, version.id);
    if (!key) throw new DocumentNotFoundError(version.id);

    if (mode === 'pdf') {
      // Tệp Office đời cũ: chuyển sang PDF ở máy chủ (lỗi/tắt thì ném `OfficePreviewError` tiếng Việt, tầng HTTP trả đúng mã).
      if (!isOfficePreviewable(version.fileName)) throw officePreviewError('unsupported');
      if (!this.officePreview) throw officePreviewError('disabled');
      const pdf = await this.officePreview.preview({ key, fileName: version.fileName, ttlSeconds: PRESIGNED_URL_TTL_SECONDS });
      await this.store.document.log(actor.tenantId, actor.userId, { documentId, versionId: version.id, action: 'view' });
      return { downloadUrl: pdf.url, expiresInSeconds: pdf.expiresInSeconds, fileName: pdf.fileName, contentType: pdf.contentType };
    }

    await this.store.document.log(actor.tenantId, actor.userId, {
      documentId,
      versionId: version.id,
      action: preview ? 'view' : 'download',
    });

    return {
      downloadUrl: await this.storage.createDownloadUrl(
        key,
        PRESIGNED_URL_TTL_SECONDS,
        preview
          ? // Nhãn chung chung (octet-stream) mà đuôi là PDF/ảnh/video: suy từ đuôi, không thì trình duyệt tải về thay vì hiện.
            { inline: true, contentType: viewableContentType(version.fileName, version.contentType), fileName: version.fileName }
          : { attachment: true, fileName: version.fileName },
      ),
      expiresInSeconds: PRESIGNED_URL_TTL_SECONDS,
      fileName: version.fileName,
      contentType: version.contentType,
    };
  }

  async lock(actor: WorkspaceActor, documentId: string): Promise<WorkspaceDocument> {
    const document = await this.loadVisible(actor, documentId);
    await this.requireWriteAccess(actor, document.projectId);
    if (document.lockedByUserId && document.lockedByUserId !== actor.userId) {
      throw new DocumentLockedError(document.lockedByUserId);
    }
    await this.store.document.log(actor.tenantId, actor.userId, {
      documentId,
      action: 'lock',
    });
    return this.store.document.setLock(actor.tenantId, documentId, actor.userId);
  }

  /**
   * Mở khoá.
   *
   * Người đang giữ khoá tự mở được. Khoá của người khác cần vai trò quản lý
   * dự án — khoá không tự hết hạn, nên phải có đường gỡ khi người giữ đi vắng.
   */
  async unlock(actor: WorkspaceActor, documentId: string): Promise<WorkspaceDocument> {
    const document = await this.loadVisible(actor, documentId);
    if (!document.lockedByUserId) return document;

    if (document.lockedByUserId !== actor.userId) {
      const canModerate = document.projectId
        ? hasProjectRole(await this.projects.access(actor, document.projectId), 'manager')
        : actor.canManage || actor.isTenantAdmin;
      if (!canModerate) throw new DocumentUnlockForbiddenError();
    }

    await this.store.document.log(actor.tenantId, actor.userId, {
      documentId,
      action: 'unlock',
    });
    return this.store.document.setLock(actor.tenantId, documentId, null);
  }

  /**
   * Đổi phân loại nội bộ/khách hàng.
   *
   * Cùng hàng rào với việc sửa hay chuyển một tài liệu trong dự án: thành viên
   * dự án (trừ người chỉ xem), hoặc quản trị Workspace với tài liệu dùng chung.
   */
  async setAudience(
    actor: WorkspaceActor,
    documentId: string,
    audience: unknown,
  ): Promise<WorkspaceDocument> {
    const document = await this.loadVisible(actor, documentId);
    await this.requireWriteAccess(actor, document.projectId);
    const next = parseAudience(audience);
    if (!next) {
      throw new WorkspaceValidationError('Phân loại tài liệu phải là "internal" hoặc "customer".');
    }
    return this.store.document.setAudience(actor.tenantId, documentId, next);
  }

  /**
   * Lưu trữ tài liệu.
   *
   * Chỉ chuyển `status = archived`; **tệp vật lý vẫn nằm trong kho**. Adapter
   * storage chỉ có `createUploadUrl` và `createDownloadUrl`, không có API xoá
   * object, nên dọn kho phải là một job riêng — hiện chưa module nào có.
   */
  async archive(actor: WorkspaceActor, documentId: string): Promise<WorkspaceDocument> {
    const document = await this.loadVisible(actor, documentId);
    // Quyền xoá riêng: mặc định chỉ quản trị tenant, xem `WorkspaceActor`.
    if (!actor.canDeleteDocuments) throw new ProjectForbiddenError();
    if (document.projectId) {
      const access = await this.projects.access(actor, document.projectId);
      requireProjectRole(access, 'manager');
      assertProjectWritable(access.project);
    } else if (!actor.canManage && !actor.isTenantAdmin) {
      throw new ProjectForbiddenError();
    }
    return this.store.document.archive(actor.tenantId, documentId);
  }

  /**
   * Bỏ tệp vừa tải lên khung trao đổi công việc nhưng người dùng không gửi (bấm "Bỏ", đóng khung soạn, đổi sang việc khác).
   *
   * Khác `archive` (cần quyền xoá riêng và vai trò quản lý dự án): người tải lên được bỏ CHÍNH tệp của mình khi thoả cả ba điều
   * kiện hẹp: do chính họ tải lên, vừa tải lên (trong `DISCARD_UPLOAD_WINDOW_MS`) và chưa nằm trong tin nhắn nào. Vẫn cần quyền
   * ghi dự án như lúc tải lên. Cũng chỉ chuyển `status = archived` như `archive` (tệp vật lý chưa có API xoá); gọi lại là không đổi.
   */
  async discardUnsentChatUpload(actor: WorkspaceActor, documentId: string): Promise<void> {
    const document = await this.loadVisible(actor, documentId);
    await this.requireWriteAccess(actor, document.projectId);
    if (document.createdBy !== actor.userId) throw new ProjectForbiddenError();
    if (document.status === 'archived') return;
    if (Date.now() - Date.parse(document.createdAt) > DISCARD_UPLOAD_WINDOW_MS) {
      throw new WorkspaceValidationError('Chỉ bỏ được tệp vừa tải lên (trong 2 giờ gần đây) mà chưa gửi.');
    }
    if (await this.store.chat.isDocumentAttached(actor.tenantId, documentId)) {
      throw new WorkspaceValidationError('Tệp đã được gửi trong một tin nhắn nên không bỏ được.');
    }
    await this.store.document.archive(actor.tenantId, documentId);
  }

  async link(actor: WorkspaceActor, documentId: string, input: LinkDocumentRequest) {
    const document = await this.loadVisible(actor, documentId);
    await this.requireWriteAccess(actor, document.projectId);
    if (!input?.entityType || !input.entityId) {
      throw new WorkspaceValidationError('Cần chỉ rõ loại và định danh thực thể để gắn.');
    }
    await this.requireLinkTarget(actor, document.projectId, input);
    return this.store.document.addLink(actor.tenantId, actor.userId, {
      documentId,
      entityType: input.entityType,
      entityId: input.entityId,
    });
  }

  async unlink(actor: WorkspaceActor, documentId: string, linkId: string): Promise<void> {
    const document = await this.loadVisible(actor, documentId);
    await this.requireWriteAccess(actor, document.projectId);

    // Xác minh liên kết thuộc đúng tài liệu này, để một id lạ không gỡ được
    // liên kết của tài liệu khác.
    const links = await this.store.document.listLinks(actor.tenantId, documentId);
    const link = links.find((item) => item.id === linkId);
    if (!link) throw new DocumentNotFoundError(linkId);
    // Liên kết Công việc khác là thứ giữ tệp riêng của việc: gỡ nó thì tệp thành tài liệu dùng chung ai cũng xem được.
    // Cùng luật với `requireLinkTarget`: API không tạo và không gỡ liên kết loại này.
    if (link.entityType === 'standalone_task') {
      throw new WorkspaceValidationError('Không gỡ được liên kết với Công việc khác.');
    }
    await this.store.document.removeLink(actor.tenantId, linkId);
  }

  /**
   * Cho tài liệu hiện thêm ở một thư mục khác, không nhân bản tệp.
   *
   * Người gọi phải xem được tài liệu và ghi được ở thư mục đích. Thư mục đích
   * có thể thuộc dự án khác: thành viên dự án đó chỉ thấy dòng tham chiếu nếu
   * họ cũng xem được tài liệu gốc — `list` lọc theo dự án gốc.
   */
  async addFolderRef(
    actor: WorkspaceActor,
    documentId: string,
    input: AddFolderRefRequest,
  ): Promise<DocumentFolderRef> {
    const document = await this.loadVisible(actor, documentId);
    if (document.status !== 'active') {
      throw new WorkspaceValidationError('Tài liệu đã lưu trữ, không thêm vào thư mục được.');
    }
    if (!input?.folderId) throw new WorkspaceValidationError('Cần chọn thư mục.');
    const folder = await this.store.document.findFolder(actor.tenantId, input.folderId);
    if (!folder || !folder.isActive) throw new FolderNotFoundError(input.folderId);
    if (folder.id === document.folderId) {
      throw new WorkspaceValidationError('Tài liệu đã nằm sẵn trong thư mục này.');
    }
    await this.requireFolderWrite(actor, folder);
    return this.store.document.addFolderRef(actor.tenantId, actor.userId, {
      documentId,
      folderId: folder.id,
    });
  }

  /** Gỡ tài liệu khỏi một thư mục tham chiếu; tài liệu gốc không đổi. */
  async removeFolderRef(actor: WorkspaceActor, documentId: string, refId: string): Promise<void> {
    await this.loadVisible(actor, documentId);
    // Tham chiếu phải thuộc đúng tài liệu này, để một id lạ không gỡ được
    // tham chiếu của tài liệu khác.
    const refs = await this.store.document.listFolderRefs(actor.tenantId, documentId);
    const ref = refs.find((item) => item.id === refId);
    if (!ref) throw new DocumentNotFoundError(refId);
    const folder = await this.store.document.findFolder(actor.tenantId, ref.folderId);
    if (folder) await this.requireFolderWrite(actor, folder);
    await this.store.document.removeFolderRef(actor.tenantId, refId);
  }

  /* ------------------------------------------------------------ nội bộ */

  /**
   * Ghi được vào một thư mục: tạo con, đổi tên, chuyển, thêm tham chiếu.
   *
   * Thư mục của dự án là việc của thành viên dự án; kho cấp đơn vị dùng
   * chung cả tenant nên cần quyền quản trị Workspace.
   */
  private async requireFolderWrite(actor: WorkspaceActor, folder: DocumentFolder): Promise<void> {
    if (folder.projectId) {
      await this.requireProjectMember(actor, folder.projectId);
      return;
    }
    if (!actor.canManage && !actor.isTenantAdmin) throw new ProjectForbiddenError();
  }

  /**
   * Đích gắn phải tồn tại, người gọi phải thấy được nó, và — với tài liệu của
   * một dự án — phải thuộc chính dự án đó.
   *
   * `document_links.entity_id` là cột đa hình, không có khoá ngoại. Không kiểm
   * ở đây thì tài liệu dự án A gắn được vào công việc dự án B, và hiện ra
   * trước mặt những người không có quyền xem dự án A. Loại đích sai thì rơi
   * xuống ràng buộc `CHECK` thành lỗi 500 thay vì một thông báo rõ ràng.
   */
  private async requireLinkTarget(
    actor: WorkspaceActor,
    documentProjectId: string | undefined,
    target: { readonly entityType: string; readonly entityId: string },
  ): Promise<void> {
    if (!(DOCUMENT_LINK_ENTITY_TYPES as readonly string[]).includes(target.entityType)) {
      throw new WorkspaceValidationError(
        `Không gắn được tài liệu vào loại "${target.entityType}".`,
      );
    }

    // Tài liệu của Công việc khác chỉ đến từ dữ liệu nhập. Gắn một tài liệu dùng chung vào việc sẽ giấu nó khỏi mọi
    // người ngoài việc, nên API không cho gắn loại này.
    if (target.entityType === 'standalone_task') {
      throw new WorkspaceValidationError('Không gắn được tài liệu vào Công việc khác.');
    }

    let targetProjectId: string | undefined;
    if (target.entityType === 'project') {
      targetProjectId = target.entityId;
    } else if (target.entityType === 'work_item') {
      const item = await this.store.workItem.findById(actor.tenantId, target.entityId);
      if (!item) throw new WorkItemNotFoundError(target.entityId);
      targetProjectId = item.projectId;
    } else {
      const event = await this.store.calendar.findEvent(actor.tenantId, target.entityId);
      if (!event) throw new EventNotFoundError(target.entityId);
      targetProjectId = event.projectId;
    }

    if (documentProjectId && targetProjectId !== documentProjectId) {
      throw new WorkspaceValidationError('Chỉ gắn được tài liệu vào mục thuộc cùng dự án.');
    }
    // Tài liệu dùng chung gắn được vào mục của bất kỳ dự án nào — miễn người
    // gọi thấy được dự án đó.
    if (targetProjectId) {
      const access = await this.projects.access(actor, targetProjectId);
      // Gắn tài liệu là ghi vào đích: đích thuộc dự án đã lưu trữ thì từ chối, kể cả tài liệu dùng chung.
      assertProjectWritable(access.project);
    }
  }

  private async loadVisible(
    actor: WorkspaceActor,
    documentId: string,
  ): Promise<WorkspaceDocument> {
    const document = await this.store.document.findById(actor.tenantId, documentId);
    if (!document) throw new DocumentNotFoundError(documentId);
    // Tài liệu gắn dự án mượn hàng rào thành viên của dự án đó; tài liệu cấp
    // đơn vị thì mọi người trong tenant đọc được.
    if (document.projectId) await this.projects.access(actor, document.projectId);
    // Trừ tài liệu gắn Công việc khác: chỉ người xem được việc. Mọi lối theo id (xem, tải, khoá, gắn, tham chiếu…) đi
    // qua đây; id của tệp nhập đoán được nên không thể dựa vào việc nó không hiện trong danh sách.
    if (!(await canSeeTaskDocument(this.store, actor, document.id))) {
      throw new DocumentNotFoundError(documentId);
    }
    return document;
  }

  private async requireWriteAccess(
    actor: WorkspaceActor,
    projectId: string | undefined,
  ): Promise<void> {
    if (!actor.canWriteDocuments) throw new ProjectForbiddenError();
    if (!projectId) {
      if (!actor.canManage && !actor.isTenantAdmin) throw new ProjectForbiddenError();
      return;
    }
    await this.requireProjectMember(actor, projectId);
  }

  /** Thành viên có quyền cập nhật, và dự án chưa lưu trữ. */
  private async requireProjectMember(actor: WorkspaceActor, projectId: string): Promise<void> {
    const access = await this.projects.access(actor, projectId);
    requireProjectRole(access, 'member');
    assertProjectWritable(access.project);
  }

  /**
   * Bỏ những tài liệu thuộc dự án người gọi không tham gia.
   *
   * `checkedProjectId` là dự án đã kiểm quyền ở đầu lời gọi, khỏi hỏi lại.
   */
  /**
   * Bỏ những tài liệu thuộc dự án người gọi không tham gia, và bỏ cả mã công
   * việc đã gắn thuộc dự án đó: tài liệu dùng chung gắn được vào việc của bất
   * kỳ dự án nào, mà cột "Gắn với" không được để lộ việc của dự án người xem
   * không vào được.
   */
  private async filterVisible(
    actor: WorkspaceActor,
    items: readonly DocumentSummary[],
    checkedProjectId?: string,
  ): Promise<DocumentSummary[]> {
    if (seesAllProjects(actor)) return [...items];

    const allowed = new Set<string>(checkedProjectId ? [checkedProjectId] : []);
    const projectIds = [
      ...new Set(
        items.flatMap((item) => [
          item.projectId,
          ...(item.linkedWorkItems ?? []).map((link) => link.projectId),
        ]),
      ),
    ].filter((projectId): projectId is string => Boolean(projectId) && !allowed.has(projectId as string));
    // Một truy vấn cho cả trang thay vì mỗi dự án một lượt.
    const roles = await this.store.member.rolesIn(actor.tenantId, actor.userId, projectIds);
    for (const projectId of projectIds) if (roles.has(projectId)) allowed.add(projectId);
    return items
      .filter((item) => !item.projectId || allowed.has(item.projectId))
      .map((item) =>
        item.linkedWorkItems
          ? {
              ...item,
              linkedWorkItems: item.linkedWorkItems.filter((link) => allowed.has(link.projectId)),
            }
          : item,
      );
  }

  /**
   * Khoá object trong kho.
   *
   * Một bucket dùng chung, phân tách bằng prefix theo tenant. Thêm một UUID
   * ngẫu nhiên vào tên: hai lần tải cùng một tệp lên cùng một phiên bản sẽ
   * đụng ràng buộc UNIQUE trên `storage_key` nếu khoá chỉ dựa vào tên tệp.
   */
  private storageKey(
    actor: WorkspaceActor,
    projectId: string | undefined,
    versionNo: number,
    fileName: string,
  ): string {
    const scope = projectId ?? 'shared';
    const safeName = fileName
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(-80);
    return `tenants/${actor.tenantId}/workspace/${scope}/${randomUUID()}/v${versionNo}-${safeName || 'file'}`;
  }

  /**
   * Kiểm tra tệp trước khi ký URL.
   *
   * `sizeBytes` do client khai và **không kiểm chứng được**: URL ký trước chỉ
   * ghim bucket, khoá và content-type, không ghim độ dài. Kiểm ở đây là để
   * chặn nhầm lẫn, không phải để chống gian lận.
   */
  private validateFile(
    fileName: unknown,
    contentType: unknown,
    sizeBytes: number | undefined,
  ): { fileName: string; contentType: string } {
    const name = requireText(fileName, 'Tên tệp', 255);
    const type = String(contentType ?? '').trim();
    if (!ALLOWED_DOCUMENT_CONTENT_TYPES.includes(type)) {
      throw new WorkspaceValidationError(`Không hỗ trợ loại tệp "${type || '(trống)'}".`);
    }
    if (sizeBytes != null && sizeBytes > DOCUMENT_MAX_BYTES) {
      throw new WorkspaceValidationError(
        `Tệp không được vượt quá ${Math.round(DOCUMENT_MAX_BYTES / 1024 / 1024)} MB.`,
      );
    }
    return { fileName: name, contentType: type };
  }
}

/** Tham số của `GET /documents` (chuỗi từ query string). */
export interface DocumentListParams {
  projectId?: string;
  folderId?: string;
  status?: string;
  audience?: string;
  search?: string;
  linkedType?: string;
  linkedId?: string;
  kind?: string;
  mine?: unknown;
  sort?: string;
  dir?: string;
  offset?: unknown;
  limit?: unknown;
}

/** Phạm vi xem tài liệu của người gọi, để tầng lưu trữ lọc trong SQL. */
export function documentScope(actor: WorkspaceActor): DocumentScope {
  return {
    viewerUserId: actor.userId,
    allProjects: seesAllProjects(actor),
    allTaskDocuments: seesAllTaskDocuments(actor),
  };
}

function isTrue(value: unknown): boolean {
  return value === true || value === 'true' || value === '1';
}

function pageOffset(value: unknown): number {
  const offset = Math.trunc(Number(value));
  return Number.isFinite(offset) && offset > 0 ? offset : 0;
}

function pageLimit(value: unknown, fallback: number, max = DOCUMENT_PAGE_SIZE_MAX): number {
  const limit = Math.trunc(Number(value));
  return Number.isFinite(limit) && limit > 0 ? Math.min(limit, max) : fallback;
}

/** "Kho / Thư mục / …"; thư mục dự án ghi theo "MÃ · Tên dự án" thay cho tên thư mục gốc lặp lại tên đó. */
function pathLabel(chain: readonly DocumentFolder[]): string {
  const names: string[] = [];
  let projectAdded = false;
  for (const item of chain) {
    if (item.projectId && !projectAdded && item.projectCode) {
      projectAdded = true;
      const title = `${item.projectCode} · ${item.projectName ?? ''}`;
      names.push(title);
      if (item.name === title) continue;
    }
    names.push(item.name);
  }
  return names.join(' / ') || '—';
}

function parseStatus(value: unknown): DocumentStatus | undefined {
  if (!value) return undefined;
  const text = String(value);
  return (DOCUMENT_STATUSES as readonly string[]).includes(text)
    ? (text as DocumentStatus)
    : undefined;
}

function parseAudience(value: unknown): DocumentAudience | undefined {
  if (!value) return undefined;
  const text = String(value);
  return (DOCUMENT_AUDIENCES as readonly string[]).includes(text)
    ? (text as DocumentAudience)
    : undefined;
}

function requireText(value: unknown, label: string, maxLength: number): string {
  const text = String(value ?? '').trim();
  if (!text) throw new WorkspaceValidationError(`${label} không được để trống.`);
  if (text.length > maxLength) {
    throw new WorkspaceValidationError(`${label} không được dài quá ${maxLength} ký tự.`);
  }
  return text;
}
