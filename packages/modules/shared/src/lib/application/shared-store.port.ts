import type {
  SharedAccessAction,
  SharedAccessLogEntry,
  SharedConfidentiality,
  SharedDocument,
  SharedDocumentKind,
  SharedDocumentStatus,
  SharedDocumentSummary,
  SharedDocumentVersion,
  SharedFolder,
  SharedNasProvider,
  SharedNasShareConfig,
  SharedShareGrant,
  SharedStorageAccessMode,
  SharedStorageLocation,
  SharedStorageLocationUsage,
  SharedTrashItem,
  StorageModuleUsage,
} from '@enterprise-platform/contracts-shared';
import type { AccessFolder, ShareRecord } from './folder-access.js';
import type { NasAccountRecord, NasRuleRecord } from './nas-rules.js';

export const SHARED_STORE = Symbol('SHARED_STORE');

/** Người dùng của tenant, để chia sẻ đích danh và hiện tên. */
export interface TenantPerson {
  readonly id: string;
  readonly name: string;
  readonly email?: string;
  /** Tài khoản còn hoạt động; tài khoản đã khoá vẫn trả về để hiện tên trên dòng chia sẻ cũ. */
  readonly active: boolean;
}

/** Thông tin hồ sơ khi ghi: `null` là xoá trường, `undefined` không có trong dòng ghi. */
export interface RecordMetaInput {
  readonly docKind: SharedDocumentKind | null;
  readonly docNumber: string | null;
  readonly partner: string | null;
  readonly issuedOn: string | null;
  readonly effectiveTo: string | null;
}

export interface FolderInsert extends RecordMetaInput {
  readonly parentId: string | null;
  readonly name: string;
  readonly depth: number;
  readonly note: string | null;
}

export interface FolderUpdate extends RecordMetaInput {
  readonly name: string;
  readonly parentId: string | null;
  /** Cả nhánh dời cùng: depth của thư mục và mọi con cháu cộng thêm số này. */
  readonly depthDelta: number;
  readonly note: string | null;
}

export interface DocumentInsert extends RecordMetaInput {
  readonly folderId: string;
  readonly name: string;
  readonly description: string | null;
  readonly effectiveFrom: string | null;
  readonly confidentiality: SharedConfidentiality;
  readonly tags: readonly string[];
  readonly sourceLabel: string | null;
  readonly storageKey: string;
  /** Kho giữ tệp; mặc định kho của nền tảng. */
  readonly storageLocation?: SharedStorageLocation;
  readonly fileName: string;
  readonly contentType: string;
  readonly changeNote: string | null;
}

export interface DocumentUpdate extends RecordMetaInput {
  readonly folderId: string;
  readonly name: string;
  readonly description: string | null;
  readonly effectiveFrom: string | null;
  readonly confidentiality: SharedConfidentiality;
  readonly tags: readonly string[];
}

export interface VersionInsert {
  readonly documentId: string;
  readonly versionNo: number;
  readonly storageKey: string;
  /** Kho giữ tệp; mặc định kho của nền tảng. */
  readonly storageLocation?: SharedStorageLocation;
  readonly fileName: string;
  readonly contentType: string;
  readonly changeNote: string | null;
}

export interface DocumentListQuery {
  readonly folderId?: string;
  /** Chỉ tài liệu trong các thư mục này — những thư mục người gọi được vào. Bỏ trống là cả kho. */
  readonly folderIds?: readonly string[];
  readonly search?: string;
  readonly kind?: SharedDocumentKind;
  readonly status: SharedDocumentStatus;
  readonly expiringWithinDays?: number;
  readonly limit: number;
}

/** Tài liệu kèm phiên bản hiện hành, trước khi tầng application gắn đường dẫn thư mục. */
export type DocumentRow = Omit<SharedDocumentSummary, 'folderPath'>;

/** Chỗ khôi phục một nhánh thư mục: thư mục cha, tên và độ lệch cấp của cả nhánh. */
export interface BranchRestoreTarget {
  readonly parentId: string | null;
  readonly name: string;
  readonly depthDelta: number;
}

/** Một thư mục đang ở Thùng rác, kèm cỡ nhánh đi theo nó. */
export interface TrashedFolder {
  readonly folder: SharedFolder;
  readonly deletedAt: string;
  /** Cấp sâu nhất trong nhánh, để kiểm giới hạn cấp trước khi khôi phục sang chỗ khác. */
  readonly maxDepth: number;
  readonly folders: number;
  readonly documents: number;
}

/**
 * Kết quả xoá vĩnh viễn. Dòng cơ sở dữ liệu đã xoá trong transaction; khoá
 * tệp trả về để tầng application xoá nốt trong kho đối tượng.
 */
export interface PurgeResult {
  /** Tệp ở kho của nền tảng. */
  readonly storageKeys: readonly string[];
  /** Tệp ở kho ngoài của tenant. */
  readonly externalKeys: readonly string[];
  readonly documents: number;
  readonly folders: number;
}

/** Khoá tệp cùng kho đang giữ nó. */
export interface StoredObjectRef {
  readonly key: string;
  readonly location: SharedStorageLocation;
}

/** Một tệp còn ở kho của nền tảng, chờ chuyển sang kho ngoài. */
export interface PlatformObject {
  readonly versionId: string;
  readonly key: string;
  readonly contentType: string;
  readonly sizeBytes: number;
}

/** Cấu hình kho ngoài đã lưu; khoá bí mật ở dạng đã mã hoá. */
export interface StorageSettingsRow {
  readonly enabled: boolean;
  readonly label: string;
  readonly accessMode: SharedStorageAccessMode;
  readonly endpoint: string;
  readonly publicEndpoint: string | null;
  readonly region: string;
  readonly bucket: string;
  readonly pathStyle: boolean;
  readonly accessKeyId: string;
  readonly secretCiphertext: string;
  readonly version: number;
  readonly updatedBy: string;
  readonly updatedAt: string;
}

export type StorageSettingsInput = Omit<StorageSettingsRow, 'version' | 'updatedBy' | 'updatedAt'>;

/** Cấu hình kết nối NAS đã lưu; mật khẩu ở dạng đã mã hoá. */
export interface NasConnectionRow {
  readonly enabled: boolean;
  readonly label: string;
  readonly provider: SharedNasProvider;
  readonly baseUrl: string;
  readonly username: string;
  readonly secretCiphertext: string;
  readonly shares: readonly SharedNasShareConfig[];
  readonly syncMinutes: number;
  readonly lastSyncAt?: string;
  readonly lastSyncOk?: boolean;
  readonly lastSyncMessage?: string;
  readonly version: number;
  readonly updatedBy: string;
  readonly updatedAt: string;
}

export type NasConnectionInput = Omit<
  NasConnectionRow,
  'lastSyncAt' | 'lastSyncOk' | 'lastSyncMessage' | 'version' | 'updatedBy' | 'updatedAt'
>;

export interface NasGroupRecord {
  readonly name: string;
  readonly description: string;
  readonly members: number;
}

export type NasAccessAction = 'view' | 'download' | 'upload' | 'create_folder' | 'rename' | 'move' | 'delete';

/** Một thư mục, kể cả trong Thùng rác, kèm cờ Trợ lý được đọc: đủ để tính phạm vi đọc sẵn. */
export interface AssistantScopeFolder {
  readonly id: string;
  readonly parentId?: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly assistantReadable: boolean;
}

export interface AssistantIndexDocumentQuery {
  /** Thư mục nằm trong phạm vi Trợ lý được đọc (đã tính kế thừa). */
  readonly folderIds: readonly string[];
  /** Chỉ tài liệu có id lớn hơn: phân trang keyset theo id. */
  readonly after?: string;
  readonly limit: number;
}

/** Một dòng nhật ký quản trị của Tài liệu chung: ai đổi gì, trên đối tượng nào. */
export interface SharedAdminLogEntry {
  /** Loại thao tác: `folder.create`, `folder.rename`, `folder.move`, `folder.delete`, `folder.share`, `document.confidentiality`... */
  readonly action: string;
  /** `folder`, `document`, `storage`, `nas`, `assistant`. */
  readonly entityType: string;
  readonly entityId?: string;
  /** Một câu mô tả cho người đọc nhật ký. */
  readonly summary: string;
  /** Chi tiết trước/sau, nhỏ gọn (không chứa bí mật). */
  readonly details?: Record<string, unknown>;
}

export interface SharedStore {
  /**
   * Nhật ký quản trị (chỉ ghi thêm, bảng `admin_log`): chia sẻ thư mục, đổi độ mật tài liệu, tạo/đổi tên/chuyển/xoá thư mục,
   * cấu hình kho ngoài và NAS, bật Trợ lý đọc thư mục. Bên gọi bắt lỗi (xem `recordAdminLog`).
   */
  readonly adminLog: {
    record(tenantId: string, userId: string, entry: SharedAdminLogEntry): Promise<void>;
  };

  readonly diagnostics: {
    schemaStatus(tenantId: string): Promise<{ schemaExists: boolean; tablesReady: boolean }>;
  };

  readonly folders: {
    /** Mọi thư mục đang dùng, kèm số tài liệu và dung lượng của cả nhánh. */
    list(tenantId: string): Promise<SharedFolder[]>;
    /** Mọi thư mục, kể cả trong Thùng rác, chỉ những cột cần để tính quyền. */
    skeleton(tenantId: string): Promise<AccessFolder[]>;
    find(tenantId: string, folderId: string): Promise<SharedFolder | undefined>;
    create(tenantId: string, userId: string, input: FolderInsert): Promise<SharedFolder>;
    /** Thư mục gốc đang dùng do phân hệ `module` quản lý. */
    systemRoot(tenantId: string, module: string): Promise<SharedFolder | undefined>;
    /** Tạo thư mục gốc của phân hệ; tên trùng thư mục gốc khác thì ném `SharedNameTakenError`. */
    createSystemRoot(tenantId: string, userId: string, module: string, name: string): Promise<SharedFolder>;
    /** Thư mục con đang dùng có tên `name` (không phân biệt hoa thường). */
    activeChild(tenantId: string, parentId: string, name: string): Promise<SharedFolder | undefined>;
    /** Thư mục gốc của nhánh chứa `folderId`, và cả đường lên gốc có đang dùng hết không. */
    rootOf(
      tenantId: string,
      folderId: string,
    ): Promise<{ rootId: string; systemModule?: string; active: boolean } | undefined>;
    update(tenantId: string, folderId: string, input: FolderUpdate): Promise<SharedFolder>;
    /** Bật tắt cờ Trợ lý được đọc trên một thư mục đang dùng; `undefined` khi thư mục không còn. */
    setAssistantReadable(tenantId: string, folderId: string, readable: boolean): Promise<SharedFolder | undefined>;
    /**
     * Chuyển thư mục cùng cả nhánh và mọi tài liệu bên trong vào Thùng rác, một
     * transaction. `folderId` làm mã lượt xoá của cả nhánh.
     */
    trash(tenantId: string, folderId: string, userId: string): Promise<{ folders: number; documents: number }>;
    /** Thư mục là gốc của một lượt xoá còn nằm trong Thùng rác. */
    findTrashed(tenantId: string, folderId: string): Promise<TrashedFolder | undefined>;
    /** Khôi phục cả nhánh; tên trùng thư mục đang dùng ở chỗ đó thì ném `SharedNameTakenError`. */
    restoreBranch(tenantId: string, folderId: string, target: BranchRestoreTarget): Promise<SharedFolder>;
    /** Xoá vĩnh viễn cả nhánh trong Thùng rác, kể cả tài liệu từng bị xoá riêng khỏi nhánh đó. */
    purgeBranch(tenantId: string, folderId: string, userId: string): Promise<PurgeResult>;
  };

  readonly documents: {
    list(tenantId: string, query: DocumentListQuery): Promise<DocumentRow[]>;
    find(tenantId: string, documentId: string): Promise<DocumentRow | undefined>;
    create(
      tenantId: string,
      userId: string,
      input: DocumentInsert,
    ): Promise<{ document: SharedDocument; version: SharedDocumentVersion }>;
    update(tenantId: string, documentId: string, input: DocumentUpdate): Promise<void>;
    setLock(tenantId: string, documentId: string, userId: string | null): Promise<void>;
    setStatus(tenantId: string, documentId: string, status: SharedDocumentStatus): Promise<void>;
    /** Chuyển một tài liệu vào Thùng rác; tự mở khoá. */
    trash(tenantId: string, documentId: string, userId: string): Promise<void>;
    /** Đưa tài liệu ra khỏi Thùng rác vào `folderId` với tên `name`; trùng tên thì ném `SharedNameTakenError`. */
    restoreFromTrash(
      tenantId: string,
      documentId: string,
      target: { folderId: string; name: string },
    ): Promise<void>;
    /** Xoá vĩnh viễn một tài liệu đang ở Thùng rác, kèm phiên bản và nhật ký truy cập. */
    purge(tenantId: string, documentId: string, userId: string): Promise<PurgeResult>;
    /** Số tài liệu trong các thư mục này đang bị người khác (không phải `userId`) khoá. */
    countLockedByOthers(tenantId: string, folderIds: readonly string[], userId: string): Promise<number>;
    /** Số tài liệu trong các thư mục này mà người xem không được thấy theo độ mật. */
    countHiddenFrom(
      tenantId: string,
      folderIds: readonly string[],
      viewer: { userId: string; canSeeRestricted: boolean },
    ): Promise<number>;
    listVersions(tenantId: string, documentId: string): Promise<SharedDocumentVersion[]>;
    findVersion(tenantId: string, versionId: string): Promise<SharedDocumentVersion | undefined>;
    addVersion(tenantId: string, userId: string, input: VersionInsert): Promise<SharedDocumentVersion>;
    completeVersion(
      tenantId: string,
      versionId: string,
      sizeBytes: number,
    ): Promise<SharedDocumentVersion | undefined>;
    storageKeyOf(tenantId: string, versionId: string): Promise<string | undefined>;
    storageRefOf(tenantId: string, versionId: string): Promise<StoredObjectRef | undefined>;
    log(
      tenantId: string,
      userId: string,
      entry: { documentId: string; versionId?: string; action: SharedAccessAction },
    ): Promise<void>;
    accessLog(tenantId: string, documentId: string, limit: number): Promise<SharedAccessLogEntry[]>;
  };

  /** Đọc sẵn của Trợ lý (route nội bộ `/v1/internal/assistant-index/*`). */
  readonly assistantIndex: {
    /** Mọi thư mục, kể cả trong Thùng rác, kèm cờ Trợ lý được đọc. */
    folders(tenantId: string): Promise<AssistantScopeFolder[]>;
    /**
     * Tài liệu đang dùng, độ mật "Nội bộ", phiên bản hiện hành đã tải lên xong, nằm
     * trong `folderIds`; xếp theo id tăng dần.
     */
    documents(tenantId: string, query: AssistantIndexDocumentQuery): Promise<DocumentRow[]>;
  };

  readonly trash: {
    /** Mọi dòng Thùng rác: thư mục gốc của mỗi lượt xoá và tài liệu xoá riêng lẻ, mới xoá trước. */
    list(tenantId: string): Promise<SharedTrashItem[]>;
  };

  readonly shares: {
    /** Mọi dòng chia sẻ của kho, kể cả dòng đã quá hạn. */
    list(tenantId: string): Promise<ShareRecord[]>;
    /**
     * Thay toàn bộ chia sẻ đặt trên một thư mục bằng `grants`, một transaction.
     * Dòng giữ nguyên quyền và thời hạn thì giữ cả người, lúc sửa cuối.
     */
    replace(tenantId: string, folderId: string, userId: string, grants: readonly SharedShareGrant[]): Promise<void>;
  };

  readonly people: {
    /** Người dùng của tenant, kể cả tài khoản đã khoá. */
    list(tenantId: string): Promise<TenantPerson[]>;
  };

  readonly storage: {
    /** Dung lượng đã dùng theo từng phân hệ, cộng mọi bảng tệp có trong DB tenant. */
    usageByModule(tenantId: string): Promise<StorageModuleUsage[]>;
    /** Số tệp, dung lượng của Tài liệu chung theo nơi lưu. */
    locationUsage(tenantId: string): Promise<Record<SharedStorageLocation, SharedStorageLocationUsage>>;
    /** Tệp đã tải lên xong còn ở kho của nền tảng, cũ trước. */
    platformObjects(tenantId: string, limit: number): Promise<PlatformObject[]>;
    countPlatformObjects(tenantId: string): Promise<number>;
    /** Ghi phiên bản đã nằm ở kho ngoài; `false` khi phiên bản không còn hoặc đã chuyển. */
    markExternal(tenantId: string, versionId: string): Promise<boolean>;
  };

  readonly nas: {
    connection(tenantId: string): Promise<NasConnectionRow | undefined>;
    /** `undefined` khi `expectedVersion` không còn khớp. */
    saveConnection(
      tenantId: string,
      userId: string,
      input: NasConnectionInput,
      expectedVersion?: number,
    ): Promise<NasConnectionRow | undefined>;
    recordSync(tenantId: string, status: { readonly ok: boolean; readonly message: string }): Promise<void>;
    accounts(tenantId: string): Promise<NasAccountRecord[]>;
    accountForUser(tenantId: string, erpUserId: string): Promise<NasAccountRecord | undefined>;
    /**
     * Thay toàn bộ bản sao người dùng, nhóm, quyền bằng bản mới đọc từ NAS, trong một
     * transaction. Ghép tài khoản đi kèm `accounts` (tầng application đã giữ ghép tay).
     */
    replaceDirectory(
      tenantId: string,
      snapshot: {
        readonly accounts: readonly NasAccountRecord[];
        readonly groups: readonly NasGroupRecord[];
        readonly rules: readonly NasRuleRecord[];
      },
    ): Promise<void>;
    /** Ghép tay (hoặc bỏ ghép khi `erpUserId` rỗng); người đó đang ghép tài khoản khác thì gỡ ở tài khoản kia. */
    linkAccount(tenantId: string, name: string, erpUserId: string | null): Promise<boolean>;
    rules(tenantId: string): Promise<NasRuleRecord[]>;
    groups(tenantId: string): Promise<NasGroupRecord[]>;
    log(
      tenantId: string,
      userId: string,
      entry: { readonly share: string; readonly path: string; readonly action: NasAccessAction; readonly detail?: string },
    ): Promise<void>;
  };

  readonly storageSettings: {
    get(tenantId: string): Promise<StorageSettingsRow | undefined>;
    /** `undefined` khi `expectedVersion` không còn khớp (người khác vừa lưu). */
    save(
      tenantId: string,
      userId: string,
      input: StorageSettingsInput,
      expectedVersion?: number,
    ): Promise<StorageSettingsRow | undefined>;
  };
}
