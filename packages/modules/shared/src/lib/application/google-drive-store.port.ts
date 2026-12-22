import type {
  GoogleDriveConnectionState,
  GoogleDriveScopeLevel,
  GoogleDriveShortcut,
  GoogleDriveShortcutStatus,
  GoogleDriveTransfer,
  GoogleDriveTransferDirection,
  GoogleDriveTransferStatus,
} from '@enterprise-platform/contracts-shared';
import type { SharedActor } from './shared-actor.js';

/** Kết nối Google của một người dùng. `refreshTokenEnc` là bản mã, chỉ service giải mã khi cần gọi Google. */
export interface GoogleConnectionRow {
  readonly userId: string;
  readonly googleSub: string | null;
  readonly email: string;
  readonly displayName: string | null;
  readonly scopeLevel: GoogleDriveScopeLevel;
  readonly scope: string;
  readonly refreshTokenEnc: string;
  readonly state: GoogleDriveConnectionState;
  readonly lastError: string | null;
  readonly connectedAt: string;
  readonly updatedAt: string;
}

export interface GoogleOAuthStateRow {
  readonly userId: string;
  readonly verifierEnc: string;
  readonly scopeLevel: GoogleDriveScopeLevel;
  readonly returnTo: 'web' | 'mobile';
}

export interface GoogleShortcutInsert {
  readonly ownerUserId: string;
  readonly ownerName: string;
  readonly driveFileId: string;
  readonly name: string;
  readonly mimeType: string;
  readonly isFolder: boolean;
  readonly sizeBytes: number | null;
  readonly webViewLink: string | null;
  readonly iconLink: string | null;
  readonly thumbnailLink: string | null;
  readonly driveOwner: string | null;
  readonly driveModifiedAt: string | null;
  readonly folderId: string | null;
}

export interface GoogleShortcutRecord extends Omit<GoogleDriveShortcut, 'mine'> {
  readonly sizeBytes: number | null;
}

export interface GoogleShortcutMetaPatch {
  readonly name?: string;
  readonly mimeType?: string;
  readonly isFolder?: boolean;
  readonly sizeBytes?: number | null;
  readonly webViewLink?: string | null;
  readonly iconLink?: string | null;
  readonly thumbnailLink?: string | null;
  readonly driveOwner?: string | null;
  readonly driveModifiedAt?: string | null;
  readonly status: GoogleDriveShortcutStatus;
}

export interface GoogleShortcutQuery {
  /** Lối tắt của người này (mọi nơi chứa). */
  readonly ownerUserId?: string;
  /** Lối tắt đặt trong thư mục này. */
  readonly folderId?: string;
  /** Hoặc đặt trong một trong các thư mục này. */
  readonly folderIds?: readonly string[];
  readonly search?: string;
  readonly limit: number;
}

export interface GoogleTransferInsert {
  readonly batchId: string;
  readonly userId: string;
  readonly actor: SharedActor;
  readonly direction: GoogleDriveTransferDirection;
  readonly name: string;
  readonly driveFileId?: string;
  readonly driveMimeType?: string;
  readonly exportFormat?: string;
  readonly erpFolderId?: string;
  readonly documentId?: string;
  readonly driveFolderId?: string;
  readonly sizeBytes?: number;
  /** Mặc định `queued`. Dòng bị từ chối ngay lúc xếp hàng thì vào thẳng `failed` kèm lý do (không bao giờ được nhận chạy). */
  readonly status?: 'queued' | 'failed';
  readonly error?: string;
}

/** Dòng hàng đợi đầy đủ, dùng khi chạy nền. */
export interface GoogleTransferJob extends GoogleDriveTransfer {
  readonly userId: string;
  readonly actor: SharedActor;
  readonly driveMimeType: string | null;
  readonly exportFormat: string | null;
  readonly erpFolderId: string | null;
  readonly driveFolderId: string | null;
}

export interface GoogleTransferResult {
  readonly status: GoogleDriveTransferStatus;
  readonly error?: string | null;
  readonly documentId?: string | null;
  readonly versionId?: string | null;
  readonly driveFileId?: string | null;
  readonly webViewLink?: string | null;
  readonly sizeBytes?: number | null;
}

/** Lưu trữ của Google Drive cá nhân (trong DB tenant). */
export interface GoogleDriveStore {
  readonly connections: {
    find(tenantId: string, userId: string): Promise<GoogleConnectionRow | undefined>;
    upsert(tenantId: string, row: Omit<GoogleConnectionRow, 'connectedAt' | 'updatedAt' | 'state' | 'lastError'>): Promise<void>;
    setState(tenantId: string, userId: string, state: GoogleDriveConnectionState, lastError?: string): Promise<void>;
    remove(tenantId: string, userId: string): Promise<void>;
  };
  readonly oauthStates: {
    create(
      tenantId: string,
      row: GoogleOAuthStateRow & { readonly stateHash: string; readonly ttlSeconds: number },
    ): Promise<void>;
    /** Lấy và xoá (dùng một lần). Hết hạn hoặc không có thì `undefined`. */
    consume(tenantId: string, stateHash: string): Promise<GoogleOAuthStateRow | undefined>;
  };
  readonly shortcuts: {
    insert(tenantId: string, input: GoogleShortcutInsert): Promise<GoogleShortcutRecord>;
    find(tenantId: string, id: string): Promise<GoogleShortcutRecord | undefined>;
    list(tenantId: string, query: GoogleShortcutQuery): Promise<GoogleShortcutRecord[]>;
    move(tenantId: string, id: string, folderId: string | null): Promise<GoogleShortcutRecord | undefined>;
    remove(tenantId: string, id: string): Promise<void>;
    updateMeta(tenantId: string, id: string, patch: GoogleShortcutMetaPatch): Promise<void>;
    /** Xoá mọi lối tắt của một người (khi họ rời công ty, không dùng nữa). */
    removeAllOf(tenantId: string, userId: string): Promise<void>;
  };
  readonly transfers: {
    enqueue(tenantId: string, rows: readonly GoogleTransferInsert[]): Promise<GoogleDriveTransfer[]>;
    /** Nhận tối đa `limit` dòng chờ (hoặc đang chạy nhưng hết hạn giữ chỗ), đặt giữ chỗ `leaseSeconds`. An toàn khi nhiều máy chủ cùng nhận. */
    claim(tenantId: string, limit: number, leaseSeconds: number): Promise<GoogleTransferJob[]>;
    extendLease(tenantId: string, id: string, leaseSeconds: number): Promise<void>;
    finish(tenantId: string, id: string, result: GoogleTransferResult): Promise<void>;
    listForUser(tenantId: string, userId: string, batchId?: string): Promise<GoogleDriveTransfer[]>;
    find(tenantId: string, id: string): Promise<(GoogleDriveTransfer & { readonly userId: string }) | undefined>;
    requeue(tenantId: string, id: string): Promise<void>;
    remove(tenantId: string, id: string): Promise<void>;
    /** Có việc chờ hoặc đang chạy bị bỏ dở (hết hạn giữ chỗ) của người này. */
    hasPending(tenantId: string, userId: string): Promise<boolean>;
  };
}

export const GOOGLE_DRIVE_STORE = Symbol('GOOGLE_DRIVE_STORE');
