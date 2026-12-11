import { viewableContentType } from '@enterprise-platform/adapter-storage';
import {
  SHARED_ASSISTANT_INDEX_MAX_PAGE_SIZE,
  SHARED_ASSISTANT_INDEX_PAGE_SIZE,
  SHARED_PRESIGNED_URL_TTL_SECONDS,
  SHARED_PREVIEWABLE_CONTENT_TYPES,
  type SharedAssistantIndexDocument,
  type SharedAssistantIndexDocumentPage,
  type SharedAssistantIndexFolder,
  type SharedDownloadMode,
  type SharedDownloadTicket,
  type SharedFolder,
  type SharedFolderAssistantRequest,
} from '@enterprise-platform/contracts-shared';
import {
  SharedDocumentNotFoundError,
  SharedFolderNotFoundError,
  SharedForbiddenError,
  SharedValidationError,
} from '../domain/shared.error.js';
import { sharedObjectStorage } from './company-document.service.js';
import { SHARED_SYSTEM_USER_ID } from './filing.service.js';
import { recordAdminLog } from './admin-log.js';
import { isSharedManager, type SharedActor } from './shared-actor.js';
import type { AssistantScopeFolder, DocumentRow, SharedStore } from './shared-store.port.js';
import { singleStorage, type SharedStorageRouter } from './storage-router.port.js';

/** Cây sâu tối đa 6 cấp; đi lên quá ngần này là dữ liệu vòng. */
const MAX_CHAIN = 10;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AssistantScope {
  /** Thư mục Trợ lý được đọc: có cờ, hoặc nằm dưới một thư mục có cờ. */
  readonly readable: ReadonlySet<string>;
  /** Thư mục đặt cờ còn hiệu lực, kèm đường dẫn từ gốc. */
  readonly flagged: readonly SharedAssistantIndexFolder[];
  /** Đường dẫn từ gốc ("A / B / C") của từng thư mục trong `readable`. */
  readonly paths: ReadonlyMap<string, string>;
}

/**
 * Phạm vi Trợ lý được đọc sẵn, từ toàn bộ cây thư mục (kể cả Thùng rác).
 *
 * Một thư mục thuộc phạm vi khi chính nó hoặc một thư mục cha có cờ, và cả đường
 * lên gốc đều đang dùng: cha nào ở Thùng rác thì cắt cả nhánh bên dưới, kể cả cờ
 * đặt bên dưới nó. Cha không có trong dữ liệu hay cây vòng cũng cắt (đóng khi nghi).
 */
export function assistantScope(folders: readonly AssistantScopeFolder[]): AssistantScope {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  /** `null`: đường lên gốc đứt (Thùng rác, mất cha, vòng). */
  const resolved = new Map<string, { readonly readable: boolean; readonly path: string } | null>();

  const resolve = (id: string, depth: number): { readonly readable: boolean; readonly path: string } | null => {
    const known = resolved.get(id);
    if (known !== undefined) return known;
    const folder = byId.get(id);
    let result: { readonly readable: boolean; readonly path: string } | null = null;
    if (folder?.isActive && depth <= MAX_CHAIN) {
      const parent = folder.parentId ? resolve(folder.parentId, depth + 1) : { readable: false, path: '' };
      if (parent) {
        result = {
          readable: parent.readable || folder.assistantReadable,
          path: parent.path ? `${parent.path} / ${folder.name}` : folder.name,
        };
      }
    }
    resolved.set(id, result);
    return result;
  };

  const readable = new Set<string>();
  const paths = new Map<string, string>();
  const flagged: SharedAssistantIndexFolder[] = [];
  for (const folder of folders) {
    const state = resolve(folder.id, 0);
    if (!state?.readable) continue;
    readable.add(folder.id);
    paths.set(folder.id, state.path);
    if (folder.assistantReadable) flagged.push({ id: folder.id, name: folder.name, path: state.path });
  }
  const collator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
  flagged.sort((left, right) => collator.compare(left.path, right.path));
  return { readable, flagged, paths };
}

/**
 * Tài liệu Trợ lý được đọc sẵn: đang dùng (không lưu trữ, không ở Thùng rác), độ mật
 * "Nội bộ", phiên bản hiện hành đã tải lên xong, trong thư mục thuộc phạm vi.
 */
export function isAssistantIndexable(document: DocumentRow, readable: ReadonlySet<string>): boolean {
  return (
    readable.has(document.folderId) &&
    !document.deletedAt &&
    document.status === 'active' &&
    document.confidentiality === 'internal' &&
    document.currentVersion?.sizeBytes !== undefined
  );
}

/**
 * Trợ lý Savina đọc sẵn tài liệu công ty ban đêm (route nội bộ `/v1/internal/assistant-index/*`).
 *
 * Bên gọi chỉ có token riêng (`ASSISTANT_INDEX_TOKEN`), không có phiên người dùng, nên
 * phạm vi do kho quyết: thư mục quản trị kho đã đánh dấu, tài liệu "Nội bộ". Lúc trả
 * lời, Trợ lý vẫn hỏi lại bằng phiên của người hỏi trước khi dùng đoạn nào.
 */
export class AssistantIndexService {
  constructor(
    private readonly store: SharedStore,
    private readonly storages: SharedStorageRouter = singleStorage(sharedObjectStorage()),
  ) {}

  /** `PUT /v1/folders/:id/assistant-readable`: chỉ quản trị kho (hoặc quản trị công ty). */
  async setReadable(
    actor: SharedActor,
    folderId: string,
    input: SharedFolderAssistantRequest | undefined,
  ): Promise<SharedFolder> {
    if (!isSharedManager(actor)) {
      throw new SharedForbiddenError('Chỉ quản trị kho được đổi quyền đọc của Trợ lý.');
    }
    if (typeof input?.readable !== 'boolean') {
      throw new SharedValidationError('Giá trị "readable" phải là true hoặc false.');
    }
    const folder = await this.store.folders.find(actor.tenantId, folderId);
    if (!folder?.isActive) throw new SharedFolderNotFoundError(folderId);
    const updated = await this.store.folders.setAssistantReadable(actor.tenantId, folderId, input.readable);
    if (!updated) throw new SharedFolderNotFoundError(folderId);
    await recordAdminLog(this.store, actor, {
      action: 'assistant.readable',
      entityType: 'folder',
      entityId: folderId,
      summary: `${input.readable ? 'Cho' : 'Thôi cho'} Trợ lý đọc thư mục “${folder.name}”`,
      details: { readable: input.readable },
    });
    // Quản trị kho là Quản lý ở mọi thư mục.
    return { ...updated, access: 'manager' };
  }

  async folders(tenantId: string): Promise<SharedAssistantIndexFolder[]> {
    return [...assistantScope(await this.store.assistantIndex.folders(tenantId)).flagged];
  }

  async documents(
    tenantId: string,
    query: { cursor?: unknown; limit?: unknown },
  ): Promise<SharedAssistantIndexDocumentPage> {
    const limit = parseLimit(query?.limit);
    const after = parseCursor(query?.cursor);
    const { readable, paths } = assistantScope(await this.store.assistantIndex.folders(tenantId));
    if (readable.size === 0) return { items: [], nextCursor: null };
    // Hỏi thêm một dòng để biết còn trang sau mà không phải trả một trang rỗng cuối.
    const rows = await this.store.assistantIndex.documents(tenantId, {
      folderIds: [...readable],
      after,
      limit: limit + 1,
    });
    const page = rows.slice(0, limit);
    const nextCursor = rows.length > limit ? (page.at(-1)?.id ?? null) : null;
    return {
      // Câu truy vấn đã lọc; lọc lại bằng cùng quy tắc với route tải để hai bên không lệch nhau.
      items: page.flatMap((row) =>
        isAssistantIndexable(row, readable) ? toIndexDocument(row, paths.get(row.folderId) ?? '') : [],
      ),
      nextCursor,
    };
  }

  /** Vé tải tệp hiện hành. Tài liệu ngoài phạm vi trả 404 như không có. */
  async download(tenantId: string, documentId: string, mode: SharedDownloadMode): Promise<SharedDownloadTicket> {
    const document = await this.store.documents.find(tenantId, documentId);
    const { readable } = document
      ? assistantScope(await this.store.assistantIndex.folders(tenantId))
      : { readable: new Set<string>() };
    const version = document?.currentVersion;
    if (!document || !version || !isAssistantIndexable(document, readable)) {
      throw new SharedDocumentNotFoundError(documentId);
    }
    const preview = mode === 'preview';
    if (preview && !SHARED_PREVIEWABLE_CONTENT_TYPES.includes(version.contentType)) {
      throw new SharedValidationError('Định dạng này chưa xem trước được, hãy tải xuống để mở.');
    }
    const stored = await this.store.documents.storageRefOf(tenantId, version.id);
    if (!stored) throw new SharedDocumentNotFoundError(documentId);
    const storage = await this.storages.at(tenantId, stored.location);
    // Nhật ký hiện người xem là Trợ lý (xem `accessLog` của kho).
    await this.store.documents.log(tenantId, SHARED_SYSTEM_USER_ID, {
      documentId,
      versionId: version.id,
      action: preview ? 'view' : 'download',
    });
    return {
      downloadUrl: await storage.createDownloadUrl(
        stored.key,
        SHARED_PRESIGNED_URL_TTL_SECONDS,
        preview
          ? { inline: true, contentType: viewableContentType(version.fileName, version.contentType), fileName: version.fileName }
          : { attachment: true, fileName: version.fileName },
      ),
      expiresInSeconds: SHARED_PRESIGNED_URL_TTL_SECONDS,
      fileName: version.fileName,
      contentType: version.contentType,
    };
  }
}

function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') return SHARED_ASSISTANT_INDEX_PAGE_SIZE;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1) {
    throw new SharedValidationError('limit phải là số nguyên dương.');
  }
  return Math.min(limit, SHARED_ASSISTANT_INDEX_MAX_PAGE_SIZE);
}

function parseCursor(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const cursor = String(value);
  if (!UUID_PATTERN.test(cursor)) throw new SharedValidationError('cursor không hợp lệ.');
  return cursor.toLowerCase();
}

/** Dòng đã qua `isAssistantIndexable` nên luôn có phiên bản hiện hành đã tải xong. */
function toIndexDocument(row: DocumentRow, folderPath: string): SharedAssistantIndexDocument[] {
  const version = row.currentVersion;
  if (version?.sizeBytes === undefined) return [];
  return [{
    id: row.id,
    name: row.name,
    folderId: row.folderId,
    folderPath,
    confidentiality: row.confidentiality,
    updatedAt: row.updatedAt,
    currentVersion: {
      id: version.id,
      fileName: version.fileName,
      contentType: version.contentType,
      sizeBytes: version.sizeBytes,
      createdAt: version.createdAt,
    },
  }];
}
