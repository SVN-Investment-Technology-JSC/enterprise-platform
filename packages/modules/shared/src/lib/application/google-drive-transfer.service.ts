import {
  exportedFileName,
  googleAppExport,
  SHARED_DOCUMENT_MAX_BYTES,
  type GoogleDriveExportFormat,
  type GoogleDriveFile,
  type GoogleDriveTransfer,
  type GoogleDriveTransferBatch,
  type ExportToGoogleDriveRequest,
  type ImportGoogleDriveRequest,
} from '@enterprise-platform/contracts-shared';
import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { SharedError, SharedForbiddenError, SharedValidationError } from '../domain/shared.error.js';
import { recordAdminLog } from './admin-log.js';
import type { CompanyDocumentService } from './company-document.service.js';
import { canWriteIn, type FolderAccessService } from './folder-access.js';
import { GoogleApiError, type GoogleDriveGateway } from './google-drive.port.js';
import { GoogleDriveNotConnectedError, type GoogleDriveService } from './google-drive.service.js';
import type { GoogleDriveStore, GoogleTransferInsert, GoogleTransferJob } from './google-drive-store.port.js';
import type { SharedActor } from './shared-actor.js';
import type { SharedStore } from './shared-store.port.js';

const MAX_BATCH = 50;
const CONCURRENCY = 2;
/** Giữ chỗ một việc; việc còn sống gia hạn đều đặn, việc bị bỏ dở (máy chủ khởi động lại) được nhận lại sau chừng này. */
const LEASE_SECONDS = 5 * 60;
const HEARTBEAT_MS = 60_000;
/** Google Docs/Sheets/Slides xuất tối đa 10 MB theo Google; dùng làm ước lượng kiểm hạn mức lúc xếp hàng. */
const GOOGLE_APP_EXPORT_ESTIMATE = 10 * 1024 * 1024;
const DEFAULT_DRIVE_FOLDER = 'SVN ERP';

export interface GoogleDriveTransferDeps {
  readonly store: GoogleDriveStore;
  readonly shared: SharedStore;
  readonly drive: GoogleDriveService;
  readonly gateway: GoogleDriveGateway;
  readonly documents: CompanyDocumentService;
  readonly access: FolderAccessService;
  /** Kiểm hạn mức dung lượng ERP cho bản sao nhập vào (kho nền tảng). */
  readonly ensureCapacity: (tenantId: string, sizeBytes: number) => Promise<void>;
  readonly heartbeatMs?: number;
}

/** Tên tài liệu từ tên tệp: bỏ đuôi (đuôi vẫn nằm trong tên tệp của phiên bản). */
function titleOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 && fileName.length - dot <= 6 ? fileName.slice(0, dot) : fileName;
}

/**
 * Nhập bản sao từ Google Drive vào Tài liệu và xuất tệp Tài liệu lên Drive của người dùng. Việc lưu bền trong bảng `google_drive_transfers`
 * (hàng đợi): máy chủ khởi động lại giữa chừng thì việc dở được nhận lại; nhiều máy chủ cùng chạy không làm trùng việc (SKIP LOCKED).
 * Byte đi theo luồng (8 MiB một phần khi ghi kho, từng đoạn khi tải lên Drive), không bao giờ đọc cả tệp vào bộ nhớ.
 *
 * Nhập bản sao CHIẾM dung lượng ERP (qua hạn mức như tải lên thường); lối tắt thì không.
 */
export class GoogleDriveTransferService {
  private readonly logger = new Logger(GoogleDriveTransferService.name);
  private readonly draining = new Set<string>();
  private readonly pending = new Set<Promise<void>>();

  constructor(private readonly deps: GoogleDriveTransferDeps) {}

  /** Chờ các lượt chạy nền đang có xong (dùng trong test và khi tắt máy chủ). */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }

  /* ------------------------------------------------------------------ xếp hàng */

  async enqueueImport(actor: SharedActor, request: ImportGoogleDriveRequest): Promise<GoogleDriveTransferBatch> {
    const status = await this.deps.drive.status(actor);
    if (!status.enabled) throw new SharedError('GOOGLE_DRIVE_DISABLED', 'Google Drive chưa được bật cho công ty của bạn.', 404);
    if (!status.connected) throw new GoogleDriveNotConnectedError();
    const ids = this.ids(request?.fileIds);
    const folderId = String(request?.folderId ?? '');
    if (!folderId) throw new SharedValidationError('Cần chọn thư mục Tài liệu để nhập vào.');
    const role = (await this.deps.access.forActor(actor)).roleOf(folderId);
    if (!role) throw new SharedError('FOLDER_NOT_FOUND', 'Thư mục không tồn tại hoặc bạn không được vào.', 404);
    if (!canWriteIn(actor, role)) throw new SharedForbiddenError('Bạn không có quyền tải tài liệu lên thư mục này.');
    const format: GoogleDriveExportFormat = request.exportFormat === 'pdf' ? 'pdf' : 'office';

    const batchId = randomUUID();
    const valid: GoogleTransferInsert[] = [];
    const rejected: { name: string; message: string }[] = [];
    for (const fileId of ids) {
      let file: GoogleDriveFile;
      try {
        file = await this.deps.drive.call(actor, (token) => this.deps.gateway.getFile(token, fileId));
      } catch (error) {
        if (error instanceof GoogleDriveNotConnectedError) throw error;
        rejected.push({ name: fileId, message: this.describe(error) });
        continue;
      }
      const reason = await this.importRejection(actor, file, format);
      if (reason) {
        rejected.push({ name: file.name, message: reason });
        continue;
      }
      valid.push({
        batchId,
        userId: actor.userId,
        actor,
        direction: 'import',
        name: file.name,
        driveFileId: file.id,
        driveMimeType: file.mimeType,
        exportFormat: file.isGoogleApp ? format : undefined,
        erpFolderId: folderId,
        sizeBytes: file.sizeBytes,
      });
    }
    const created = await this.deps.store.transfers.enqueue(actor.tenantId, valid);
    const failedRows = await this.recordRejected(actor, batchId, 'import', rejected);
    this.kick(actor.tenantId);
    return { batchId, items: [...created, ...failedRows] };
  }

  async enqueueExport(actor: SharedActor, request: ExportToGoogleDriveRequest): Promise<GoogleDriveTransferBatch> {
    const status = await this.deps.drive.status(actor);
    if (!status.enabled) throw new SharedError('GOOGLE_DRIVE_DISABLED', 'Google Drive chưa được bật cho công ty của bạn.', 404);
    if (!status.connected) throw new GoogleDriveNotConnectedError();
    const ids = this.ids(request?.documentIds);
    let driveFolderId: string | undefined;
    if (request.destinationFolderId) {
      const folder = await this.deps.drive.call(actor, (token) => this.deps.gateway.getFile(token, request.destinationFolderId as string)).catch((error) => {
        if (error instanceof GoogleApiError && (error.isNotFound || error.isForbidden)) {
          throw new SharedValidationError('Không mở được thư mục đích trên Google Drive. Hãy chọn lại.');
        }
        throw error;
      });
      if (!folder.isFolder) throw new SharedValidationError('Đích xuất phải là thư mục trên Google Drive.');
      driveFolderId = folder.id;
    }

    const batchId = randomUUID();
    const valid: GoogleTransferInsert[] = [];
    const rejected: { name: string; message: string }[] = [];
    for (const documentId of ids) {
      try {
        const source = await this.deps.documents.exportSource(actor, documentId);
        valid.push({
          batchId,
          userId: actor.userId,
          actor,
          direction: 'export',
          name: source.fileName,
          documentId,
          driveFolderId,
          sizeBytes: source.sizeBytes,
        });
      } catch (error) {
        rejected.push({ name: documentId, message: error instanceof SharedError ? error.message : this.describe(error) });
      }
    }
    const created = await this.deps.store.transfers.enqueue(actor.tenantId, valid);
    const failedRows = await this.recordRejected(actor, batchId, 'export', rejected);
    this.kick(actor.tenantId);
    return { batchId, items: [...created, ...failedRows] };
  }

  /* ------------------------------------------------------------------ theo dõi */

  async list(actor: SharedActor, batchId?: string): Promise<GoogleDriveTransfer[]> {
    const items = await this.deps.store.transfers.listForUser(actor.tenantId, actor.userId, batchId);
    // Máy chủ khởi động lại giữa chừng: việc dở của người này được nhận lại khi họ mở danh sách.
    if (await this.deps.store.transfers.hasPending(actor.tenantId, actor.userId)) this.kick(actor.tenantId);
    return items;
  }

  async retry(actor: SharedActor, id: string): Promise<void> {
    const item = await this.own(actor, id);
    if (item.status !== 'failed') throw new SharedValidationError('Chỉ chạy lại được việc đã lỗi.');
    await this.deps.store.transfers.requeue(actor.tenantId, item.id);
    this.kick(actor.tenantId);
  }

  async remove(actor: SharedActor, id: string): Promise<void> {
    const item = await this.own(actor, id);
    if (item.status === 'queued' || item.status === 'running') throw new SharedValidationError('Việc đang chạy, chưa xoá được.');
    await this.deps.store.transfers.remove(actor.tenantId, item.id);
  }

  /* ------------------------------------------------------------------ chạy nền */

  /** Khởi động vòng chạy cho tenant (nếu chưa có); không chờ. */
  kick(tenantId: string): void {
    if (this.draining.has(tenantId)) return;
    this.draining.add(tenantId);
    const run = this.drain(tenantId)
      .catch((error) => this.logger.error(`Vòng chạy Google Drive hỏng: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        this.draining.delete(tenantId);
        this.pending.delete(run);
      });
    this.pending.add(run);
  }

  /** Nhận và chạy việc cho tới khi hết. Công khai để worker hay test gọi thẳng. */
  async drain(tenantId: string): Promise<void> {
    for (;;) {
      const jobs = await this.deps.store.transfers.claim(tenantId, CONCURRENCY, LEASE_SECONDS);
      if (jobs.length === 0) return;
      await Promise.all(jobs.map((job) => this.runJob(tenantId, job)));
    }
  }

  private async runJob(tenantId: string, job: GoogleTransferJob): Promise<void> {
    const abort = new AbortController();
    const beat = setInterval(() => {
      void this.deps.store.transfers.extendLease(tenantId, job.id, LEASE_SECONDS).catch(() => undefined);
    }, this.deps.heartbeatMs ?? HEARTBEAT_MS);
    const actor: SharedActor = { ...job.actor, tenantId, userId: job.userId };
    try {
      const outcome = job.direction === 'import' ? await this.runImport(actor, job, abort.signal) : await this.runExport(actor, job, abort.signal);
      await this.deps.store.transfers.finish(tenantId, job.id, { status: 'done', ...outcome });
      await recordAdminLog(this.deps.shared, actor, {
        action: job.direction === 'import' ? 'google_drive.import' : 'google_drive.export',
        entityType: 'google_drive_transfer',
        entityId: job.id,
        summary: `${job.direction === 'import' ? 'Nhập từ' : 'Xuất lên'} Google Drive: "${job.name}"`,
        details: { documentId: outcome.documentId ?? job.documentId, driveFileId: outcome.driveFileId ?? job.driveFileId, sizeBytes: outcome.sizeBytes },
      });
    } catch (error) {
      await this.deps.store.transfers.finish(tenantId, job.id, { status: 'failed', error: this.describe(error) }).catch(() => undefined);
    } finally {
      clearInterval(beat);
    }
  }

  private async runImport(actor: SharedActor, job: GoogleTransferJob, signal: AbortSignal) {
    if (!job.driveFileId || !job.erpFolderId) throw new SharedValidationError('Việc nhập thiếu thông tin.');
    const fileId = job.driveFileId;
    const file = await this.deps.drive.call(actor, (token) => this.deps.gateway.getFile(token, fileId));
    const reason = await this.importRejection(actor, file, job.exportFormat === 'pdf' ? 'pdf' : 'office');
    if (reason) throw new SharedValidationError(reason);
    const target = file.isGoogleApp ? googleAppExport(file.mimeType, job.exportFormat === 'pdf' ? 'pdf' : 'office') : undefined;
    const fileName = target ? exportedFileName(file.name, target) : file.name;
    const opened = await this.deps.drive.call(actor, (token) =>
      this.deps.gateway.open(token, file.id, { exportMimeType: target?.mimeType, signal }),
    );
    try {
      const result = await this.deps.documents.importStream(actor, {
        folderId: job.erpFolderId,
        name: titleOf(fileName),
        fileName,
        contentType: target?.mimeType ?? file.mimeType,
        body: opened.body,
        expectedSizeBytes: file.isGoogleApp ? undefined : file.sizeBytes,
        sourceLabel: 'Google Drive',
        changeNote: 'Nhập từ Google Drive',
        signal,
      });
      return { documentId: result.documentId, versionId: result.versionId, sizeBytes: result.sizeBytes, driveFileId: file.id, webViewLink: file.webViewLink ?? null };
    } finally {
      opened.body.destroy();
    }
  }

  private async runExport(actor: SharedActor, job: GoogleTransferJob, signal: AbortSignal) {
    if (!job.documentId) throw new SharedValidationError('Việc xuất thiếu thông tin.');
    // Kiểm quyền lại với quyền lúc xếp hàng; không ghi nhật ký tải xuống lần thứ hai.
    const source = await this.deps.documents.exportSource(actor, job.documentId, { log: false });
    const { token } = await this.deps.drive.accessToken(actor);
    const parentId = job.driveFolderId ?? (await this.deps.drive.call(actor, (t) => this.deps.gateway.ensureFolder(t, DEFAULT_DRIVE_FOLDER))).id;
    const opened = await this.deps.documents.openStored(actor.tenantId, source.stored, signal);
    try {
      const uploaded = await this.deps.gateway.upload(token, {
        name: source.fileName,
        mimeType: source.contentType,
        parentId,
        sizeBytes: source.sizeBytes,
        body: opened.body,
        signal,
      });
      return { driveFileId: uploaded.id, webViewLink: uploaded.webViewLink ?? null, sizeBytes: source.sizeBytes, documentId: job.documentId };
    } finally {
      opened.body.destroy();
    }
  }

  /* ------------------------------------------------------------------ nội bộ */

  private ids(value: readonly string[] | undefined): string[] {
    const ids = [...new Set((value ?? []).map((id) => String(id).trim()).filter(Boolean))];
    if (ids.length === 0) throw new SharedValidationError('Chưa chọn mục nào.');
    if (ids.length > MAX_BATCH) throw new SharedValidationError(`Mỗi lần tối đa ${MAX_BATCH} mục.`);
    return ids;
  }

  /** Lý do không nhập được (thư mục, loại Google không xuất được, quá lớn, hết hạn mức); `undefined` là nhập được. */
  private async importRejection(actor: SharedActor, file: GoogleDriveFile, format: GoogleDriveExportFormat): Promise<string | undefined> {
    if (file.isFolder) return 'Thư mục chưa nhập bản sao được. Chọn từng tệp, hoặc thêm lối tắt thư mục.';
    if (file.isGoogleApp) {
      if (!googleAppExport(file.mimeType, format)) return 'Loại tệp Google này (biểu mẫu, trang web...) không nhập bản sao được.';
    } else if (file.sizeBytes !== undefined && file.sizeBytes > SHARED_DOCUMENT_MAX_BYTES) {
      return `Tệp lớn hơn ${Math.round(SHARED_DOCUMENT_MAX_BYTES / 1024 / 1024)} MB, chưa nhập bản sao được. Dùng lối tắt.`;
    }
    try {
      await this.deps.ensureCapacity(actor.tenantId, file.isGoogleApp ? GOOGLE_APP_EXPORT_ESTIMATE : (file.sizeBytes ?? 0));
    } catch (error) {
      if (error instanceof SharedError) return error.message;
      throw error;
    }
    return undefined;
  }

  private async recordRejected(
    actor: SharedActor,
    batchId: string,
    direction: 'import' | 'export',
    rejected: readonly { name: string; message: string }[],
  ): Promise<GoogleDriveTransfer[]> {
    if (rejected.length === 0) return [];
    return this.deps.store.transfers.enqueue(
      actor.tenantId,
      rejected.map((item) => ({ batchId, userId: actor.userId, actor, direction, name: item.name, status: 'failed' as const, error: item.message })),
    );
  }

  private async own(actor: SharedActor, id: string) {
    const item = await this.deps.store.transfers.find(actor.tenantId, id).catch((error) => {
      if ((error as { code?: string })?.code === '22P02') return undefined;
      throw error;
    });
    if (!item || item.userId !== actor.userId) throw new SharedError('TRANSFER_NOT_FOUND', 'Không tìm thấy việc này.', 404);
    return item;
  }

  /** Câu tiếng Việt cho người dùng; chi tiết kỹ thuật chỉ vào nhật ký máy chủ. */
  private describe(error: unknown): string {
    if (error instanceof SharedError) return error.message;
    if (error instanceof GoogleApiError) {
      if (error.isNotFound || error.isForbidden) return 'Tài khoản Google của bạn không còn quyền trên tệp này.';
      if (error.isTransient) return 'Mất kết nối tới Google Drive giữa chừng. Bấm "Thử lại".';
      return 'Google Drive từ chối yêu cầu.';
    }
    this.logger.error(`Việc Google Drive lỗi: ${error instanceof Error ? error.stack : String(error)}`);
    return 'Có lỗi khi xử lý tệp. Bấm "Thử lại", nếu vẫn lỗi hãy báo quản trị.';
  }
}
