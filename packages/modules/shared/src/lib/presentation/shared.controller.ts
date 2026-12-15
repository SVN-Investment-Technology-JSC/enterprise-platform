import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  SHARED_TRASH_PATHS,
  type SaveSharedExternalStorageRequest,
  type SaveSharedNasConnectionRequest,
  type CreateSharedNasUploadRequest,
  type LinkSharedNasAccountRequest,
  type SharedDownloadMode,
  type CompleteSharedUploadRequest,
  type CreateSharedDocumentRequest,
  type CreateSharedFolderRequest,
  type CreateSharedVersionRequest,
  type RestoreSharedTrashRequest,
  type SharedFilingDocumentRequest,
  type SharedFilingFolderUpdateRequest,
  type SharedFilingVersionRequest,
  type SharedDocumentKind,
  type SharedDocumentStatus,
  type SharedStatus,
  type SharedTrashKind,
  type UpdateSharedDocumentRequest,
  type UpdateSharedFolderRequest,
  type UpdateSharedFolderSharesRequest,
} from '@enterprise-platform/contracts-shared';
import { CompanyDocumentService } from '../application/company-document.service.js';
import { FilingService } from '../application/filing.service.js';
import { FolderSharingService } from '../application/folder-sharing.service.js';
import { NasService } from '../application/nas.service.js';
import type { SharedActor } from '../application/shared-actor.js';
import { StorageQuotaService } from '../application/storage-quota.service.js';
import { StorageSettingsService } from '../application/storage-settings.service.js';
import { SHARED_STORE, type SharedStore } from '../application/shared-store.port.js';
import { SharedError, StorageQuotaExceededError } from '../domain/shared.error.js';

/** Đoạn đường dẫn `folders`/`documents` của Thùng rác → loại mục. Lạ thì coi như không có route. */
function trashKind(segment: string): SharedTrashKind {
  const kind = (Object.keys(SHARED_TRASH_PATHS) as SharedTrashKind[]).find(
    (key) => SHARED_TRASH_PATHS[key] === segment,
  );
  if (!kind) {
    throw new HttpException(
      { statusCode: 404, code: 'NOT_FOUND', message: 'Không tìm thấy mục được yêu cầu.' },
      404,
    );
  }
  return kind;
}

/** Guard gắn danh tính đã xác minh vào request dưới tên `sharedActor`. */
interface SharedRequest {
  sharedActor?: SharedActor;
}

@Controller('v1')
export class SharedController {
  constructor(
    private readonly documents: CompanyDocumentService,
    private readonly sharing: FolderSharingService,
    private readonly quota: StorageQuotaService,
    private readonly filings: FilingService,
    @Inject(SHARED_STORE) private readonly store: SharedStore,
    private readonly storageSettings: StorageSettingsService,
    private readonly nas: NasService,
  ) {}

  /** Mức sẵn sàng của phân hệ và quyền của người đang đăng nhập (chỉ để ẩn hiện). */
  @Get('status')
  status(@Req() request: SharedRequest): Promise<SharedStatus> {
    return this.execute(async () => {
      const actor = this.actor(request);
      const schema = await this.store.diagnostics.schemaStatus(actor.tenantId);
      // Bảng kết nối NAS chưa có (migration chưa tới) thì coi như chưa bật.
      const nas = schema.tablesReady ? await this.store.nas.connection(actor.tenantId).catch(() => undefined) : undefined;
      return {
        tenantId: actor.tenantId,
        ...schema,
        nasEnabled: Boolean(nas?.enabled),
        capabilities: {
          isTenantAdmin: actor.isTenantAdmin,
          canManage: actor.canManage,
          canWriteDocuments: actor.canWriteDocuments,
          canDeleteDocuments: actor.canDeleteDocuments,
          canShareFolders: actor.canShareFolders === true,
          canReadConfidential: actor.canReadConfidential === true || actor.isTenantAdmin,
          canConfigureStorage: actor.canConfigureStorage === true || actor.isTenantAdmin,
          canDownloadDocuments: actor.canDownloadDocuments === true,
          canPurgeTrash: actor.canPurgeTrash === true,
        },
      };
    });
  }

  @Get('storage')
  storage(@Req() request: SharedRequest) {
    return this.execute(() => this.quota.usage(this.actor(request).tenantId));
  }

  /* ------------------------------------------------------- kho lưu trữ ngoài */

  @Get('settings/storage')
  externalStorage(@Req() request: SharedRequest) {
    return this.execute(() => this.storageSettings.get(this.actor(request)));
  }

  @Put('settings/storage')
  saveExternalStorage(@Req() request: SharedRequest, @Body() body: SaveSharedExternalStorageRequest) {
    return this.execute(() => this.storageSettings.save(this.actor(request), body));
  }

  /** Thử kết nối với giá trị đang nhập (chưa lưu). Kết quả hỏng vẫn là 200 `{ ok: false }`. */
  @Post('settings/storage/test')
  @HttpCode(200)
  testExternalStorage(@Req() request: SharedRequest, @Body() body: Partial<SaveSharedExternalStorageRequest> | undefined) {
    return this.execute(() => this.storageSettings.test(this.actor(request), body));
  }

  /* ------------------------------------------------------------- kết nối NAS */

  @Get('settings/nas')
  nasSettings(@Req() request: SharedRequest) {
    return this.execute(() => this.nas.settings(this.actor(request)));
  }

  @Put('settings/nas')
  saveNasSettings(@Req() request: SharedRequest, @Body() body: SaveSharedNasConnectionRequest) {
    return this.execute(() => this.nas.save(this.actor(request), body));
  }

  /** Thử đăng nhập NAS với giá trị đang nhập; trả danh sách thư mục chia sẻ để chọn. */
  @Post('settings/nas/test')
  @HttpCode(200)
  testNas(@Req() request: SharedRequest, @Body() body: Partial<SaveSharedNasConnectionRequest> | undefined) {
    return this.execute(() => this.nas.test(this.actor(request), body));
  }

  @Post('settings/nas/sync')
  @HttpCode(200)
  syncNas(@Req() request: SharedRequest) {
    return this.execute(() => this.nas.sync(this.actor(request)));
  }

  @Get('settings/nas/accounts')
  nasAccounts(@Req() request: SharedRequest) {
    return this.execute(() => this.nas.accounts(this.actor(request)));
  }

  @Put('settings/nas/accounts/:name')
  linkNasAccount(@Req() request: SharedRequest, @Param('name') name: string, @Body() body: LinkSharedNasAccountRequest | undefined) {
    return this.execute(() => this.nas.link(this.actor(request), name, body?.erpUserId));
  }

  /** Kho NAS của người đang xem: thư mục chia sẻ được vào và quyền trên từng thư mục. */
  @Get('nas')
  nasOverview(@Req() request: SharedRequest) {
    return this.execute(() => this.nas.overview(this.actor(request)));
  }

  /** Hỏi nhanh liên kết Kho NAS (thẻ liên kết trong chat, trang mở liên kết). Luôn 200; người không có quyền không thấy gì về mục. */
  @Get('nas/link-preview')
  nasLinkPreview(@Req() request: SharedRequest, @Query('share') share?: string, @Query('path') path?: string) {
    return this.execute(() => this.nas.linkPreview(this.actor(request), share, path));
  }

  @Get('nas/shares/:share/entries')
  nasEntries(
    @Req() request: SharedRequest,
    @Param('share') share: string,
    @Query('path') path?: string,
    @Query('offset') offset?: string,
    @Query('limit') limit?: string,
  ) {
    return this.execute(() => this.nas.list(this.actor(request), share, path, offset, limit));
  }

  @Get('nas/shares/:share/search')
  nasSearch(@Req() request: SharedRequest, @Param('share') share: string, @Query('path') path?: string, @Query('q') query?: string) {
    return this.execute(() => this.nas.search(this.actor(request), share, path, query));
  }

  @Get('nas/shares/:share/download')
  nasDownload(
    @Req() request: SharedRequest,
    @Param('share') share: string,
    @Query('path') path?: string,
    @Query('mode') mode?: string,
  ) {
    const parsed: SharedDownloadMode = mode === 'preview' ? 'preview' : 'download';
    return this.execute(() => this.nas.download(this.actor(request), share, path, parsed));
  }

  @Get('nas/shares/:share/permissions')
  nasPermissions(@Req() request: SharedRequest, @Param('share') share: string) {
    return this.execute(() => this.nas.permissions(this.actor(request), share));
  }

  @Post('nas/shares/:share/uploads')
  nasUpload(@Req() request: SharedRequest, @Param('share') share: string, @Body() body: CreateSharedNasUploadRequest) {
    return this.execute(() => this.nas.uploadTicket(this.actor(request), share, body));
  }

  @Post('nas/shares/:share/folders')
  @HttpCode(204)
  nasCreateFolder(@Req() request: SharedRequest, @Param('share') share: string, @Body() body: { path?: string; name?: string } | undefined) {
    return this.execute(() => this.nas.createFolder(this.actor(request), share, body ?? {}));
  }

  @Post('nas/shares/:share/rename')
  @HttpCode(204)
  nasRename(@Req() request: SharedRequest, @Param('share') share: string, @Body() body: { path?: string; name?: string } | undefined) {
    return this.execute(() => this.nas.rename(this.actor(request), share, body ?? {}));
  }

  @Post('nas/shares/:share/move')
  @HttpCode(200)
  nasMove(@Req() request: SharedRequest, @Param('share') share: string, @Body() body: { paths?: string[]; to?: string } | undefined) {
    return this.execute(() => this.nas.move(this.actor(request), share, body ?? {}));
  }

  @Post('nas/shares/:share/delete')
  @HttpCode(204)
  nasDelete(@Req() request: SharedRequest, @Param('share') share: string, @Body() body: { path?: string } | undefined) {
    return this.execute(() => this.nas.remove(this.actor(request), share, body ?? {}));
  }

  /** Chuyển một lô tệp từ kho của nền tảng sang kho ngoài. */
  @Post('settings/storage/transfer')
  @HttpCode(200)
  transferToExternalStorage(
    @Req() request: SharedRequest,
    @Body() body: { limit?: unknown; removePlatformCopy?: unknown } | undefined,
  ) {
    return this.execute(() => this.storageSettings.transfer(this.actor(request), body));
  }

  /**
   * Phân hệ khác (Mạng nội bộ...) hỏi trước khi ký URL tải lên. Xác thực bằng
   * service token ở guard. Vượt hạn mức vẫn là 200 `{ allowed: false }` để bên gọi
   * phân biệt với lỗi hạ tầng (bên gọi cho qua khi lỗi).
   */
  @Post('internal/storage/capacity-check')
  @HttpCode(200)
  capacityCheck(
    @Req() request: SharedRequest,
    @Body() body: { sizeBytes?: unknown } | undefined,
  ): Promise<{ allowed: true } | { allowed: false; message: string }> {
    const sizeBytes = body?.sizeBytes;
    if (typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
      throw new HttpException(
        {
          statusCode: 400,
          code: 'VALIDATION',
          message: 'sizeBytes phải là số nguyên byte không âm.',
        },
        400,
      );
    }
    const tenantId = this.actor(request).tenantId;
    return this.execute(async () => {
      try {
        await this.quota.ensureCapacity(tenantId, sizeBytes);
        return { allowed: true as const };
      } catch (error) {
        if (error instanceof StorageQuotaExceededError) {
          return { allowed: false as const, message: error.message };
        }
        throw error;
      }
    });
  }

  /* ------------------------------------------------------- lưu hồ sơ (nội bộ) */

  /**
   * Phân hệ khác (Văn thư) lưu tệp của nó vào kho: tạo tài liệu dưới thư mục gốc
   * của phân hệ đó và trả URL tải lên. Phân hệ gọi đã kiểm quyền người dùng.
   */
  @Post('internal/filings/documents')
  createFiling(@Req() request: SharedRequest, @Body() body: SharedFilingDocumentRequest) {
    return this.execute(() =>
      this.filings.createDocument(this.actor(request).tenantId, body ?? ({} as SharedFilingDocumentRequest)),
    );
  }

  @Post('internal/filings/documents/:id/versions')
  addFilingVersion(@Req() request: SharedRequest, @Param('id') id: string, @Body() body: SharedFilingVersionRequest) {
    return this.execute(() =>
      this.filings.addVersion(this.actor(request).tenantId, id, body ?? ({} as SharedFilingVersionRequest)),
    );
  }

  @Post('internal/filings/documents/:id/versions/:versionId/complete')
  @HttpCode(200)
  completeFiling(
    @Req() request: SharedRequest,
    @Param('id') id: string,
    @Param('versionId') versionId: string,
    @Body() body: { module?: string; sizeBytes?: unknown } | undefined,
  ) {
    return this.execute(() =>
      this.filings.completeUpload(this.actor(request).tenantId, body?.module, id, versionId, body?.sizeBytes),
    );
  }

  @Get('internal/filings/documents/:id/download')
  filingDownload(
    @Req() request: SharedRequest,
    @Param('id') id: string,
    @Query('module') module?: string,
    @Query('userId') userId?: string,
    @Query('mode') mode?: string,
  ) {
    return this.execute(() =>
      this.filings.download(this.actor(request).tenantId, module, id, userId, mode === 'preview' ? 'preview' : 'download'),
    );
  }

  @Delete('internal/filings/documents/:id')
  @HttpCode(204)
  async trashFiling(
    @Req() request: SharedRequest,
    @Param('id') id: string,
    @Query('module') module?: string,
    @Query('userId') userId?: string,
  ): Promise<void> {
    await this.execute(() => this.filings.trashDocument(this.actor(request).tenantId, module, id, userId));
  }

  @Patch('internal/filings/folders/:id')
  updateFilingFolder(
    @Req() request: SharedRequest,
    @Param('id') id: string,
    @Body() body: SharedFilingFolderUpdateRequest,
  ) {
    return this.execute(() =>
      this.filings.updateFolder(this.actor(request).tenantId, id, body ?? ({} as SharedFilingFolderUpdateRequest)),
    );
  }

  /* ------------------------------------------------------------ thư mục */

  @Get('folders')
  folders(@Req() request: SharedRequest) {
    return this.execute(async () => ({ items: await this.documents.folders(this.actor(request)) }));
  }

  @Post('folders')
  createFolder(@Req() request: SharedRequest, @Body() body: CreateSharedFolderRequest) {
    return this.execute(() =>
      this.documents.createFolder(this.actor(request), body ?? ({} as CreateSharedFolderRequest)),
    );
  }

  @Patch('folders/:id')
  updateFolder(
    @Req() request: SharedRequest,
    @Param('id') id: string,
    @Body() body: UpdateSharedFolderRequest,
  ) {
    return this.execute(() => this.documents.updateFolder(this.actor(request), id, body ?? {}));
  }

  /** Chuyển cả nhánh vào Thùng rác; trả số thư mục và tài liệu đã chuyển. */
  @Delete('folders/:id')
  deleteFolder(@Req() request: SharedRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.deleteFolder(this.actor(request), id));
  }

  /* ------------------------------------------------------------ chia sẻ */

  /** Chủ sở hữu, chia sẻ đặt trên thư mục và chia sẻ kế thừa từ thư mục cha. */
  @Get('folders/:id/shares')
  folderShares(@Req() request: SharedRequest, @Param('id') id: string) {
    return this.execute(() => this.sharing.sharing(this.actor(request), id));
  }

  /** Thay toàn bộ chia sẻ đặt trên thư mục. */
  @Put('folders/:id/shares')
  updateFolderShares(
    @Req() request: SharedRequest,
    @Param('id') id: string,
    @Body() body: UpdateSharedFolderSharesRequest,
  ) {
    return this.execute(() =>
      this.sharing.updateSharing(this.actor(request), id, body ?? ({} as UpdateSharedFolderSharesRequest)),
    );
  }

  /** Người dùng, phòng ban và chức danh để chọn khi chia sẻ. */
  @Get('directory')
  directory(@Req() request: SharedRequest) {
    return this.execute(() => this.sharing.directory(this.actor(request)));
  }

  /* ----------------------------------------------------------- tài liệu */

  @Get('documents')
  list(
    @Req() request: SharedRequest,
    @Query('folderId') folderId?: string,
    @Query('search') search?: string,
    @Query('kind') kind?: string,
    @Query('status') status?: string,
    @Query('expiringWithinDays') expiringWithinDays?: string,
  ) {
    return this.execute(async () => ({
      items: await this.documents.list(this.actor(request), {
        folderId: folderId || undefined,
        search,
        kind: (kind || undefined) as SharedDocumentKind | undefined,
        status: (status || undefined) as SharedDocumentStatus | undefined,
        expiringWithinDays:
          expiringWithinDays === undefined || expiringWithinDays === ''
            ? undefined
            : Number(expiringWithinDays),
      }),
    }));
  }

  @Post('documents')
  create(@Req() request: SharedRequest, @Body() body: CreateSharedDocumentRequest) {
    return this.execute(() =>
      this.documents.create(this.actor(request), body ?? ({} as CreateSharedDocumentRequest)),
    );
  }

  @Get('documents/:id')
  detail(@Req() request: SharedRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.detail(this.actor(request), id));
  }

  @Patch('documents/:id')
  update(
    @Req() request: SharedRequest,
    @Param('id') id: string,
    @Body() body: UpdateSharedDocumentRequest,
  ) {
    return this.execute(() => this.documents.update(this.actor(request), id, body ?? {}));
  }

  @Post('documents/:id/versions')
  addVersion(
    @Req() request: SharedRequest,
    @Param('id') id: string,
    @Body() body: CreateSharedVersionRequest,
  ) {
    return this.execute(() =>
      this.documents.addVersion(this.actor(request), id, body ?? ({} as CreateSharedVersionRequest)),
    );
  }

  @Post('documents/:id/versions/:versionId/complete')
  completeUpload(
    @Req() request: SharedRequest,
    @Param('id') id: string,
    @Param('versionId') versionId: string,
    @Body() body: CompleteSharedUploadRequest,
  ) {
    return this.execute(() =>
      this.documents.completeUpload(this.actor(request), id, versionId, body?.sizeBytes),
    );
  }

  @Get('documents/:id/download')
  download(
    @Req() request: SharedRequest,
    @Param('id') id: string,
    @Query('versionId') versionId?: string,
    @Query('mode') mode?: string,
  ) {
    return this.execute(() =>
      this.documents.download(
        this.actor(request),
        id,
        versionId || undefined,
        mode === 'preview' ? 'preview' : 'download',
      ),
    );
  }

  @Post('documents/:id/lock')
  lock(@Req() request: SharedRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.lock(this.actor(request), id));
  }

  @Delete('documents/:id/lock')
  unlock(@Req() request: SharedRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.unlock(this.actor(request), id));
  }

  @Post('documents/:id/archive')
  archive(@Req() request: SharedRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.archive(this.actor(request), id));
  }

  @Post('documents/:id/restore')
  restore(@Req() request: SharedRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.restore(this.actor(request), id));
  }

  @Post('documents/:id/duplicate')
  duplicate(@Req() request: SharedRequest, @Param('id') id: string) {
    return this.execute(() => this.documents.duplicate(this.actor(request), id));
  }

  /** Chuyển tài liệu vào Thùng rác. */
  @Delete('documents/:id')
  @HttpCode(204)
  async deleteDocument(@Req() request: SharedRequest, @Param('id') id: string): Promise<void> {
    await this.execute(() => this.documents.deleteDocument(this.actor(request), id));
  }

  /* ---------------------------------------------------------- Thùng rác */

  @Get('trash')
  trash(@Req() request: SharedRequest) {
    return this.execute(async () => ({ items: await this.documents.trash(this.actor(request)) }));
  }

  @Post('trash/:kind/:id/restore')
  restoreFromTrash(
    @Req() request: SharedRequest,
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Body() body?: RestoreSharedTrashRequest,
  ) {
    return this.execute(() =>
      this.documents.restoreFromTrash(this.actor(request), trashKind(kind), id, body ?? undefined),
    );
  }

  @Delete('trash/:kind/:id')
  @HttpCode(204)
  async purge(
    @Req() request: SharedRequest,
    @Param('kind') kind: string,
    @Param('id') id: string,
  ): Promise<void> {
    await this.execute(() => this.documents.purge(this.actor(request), trashKind(kind), id));
  }

  /** Dọn sạch Thùng rác. */
  @Delete('trash')
  emptyTrash(@Req() request: SharedRequest) {
    return this.execute(() => this.documents.emptyTrash(this.actor(request)));
  }

  /* ------------------------------------------------------------ nội bộ */

  private actor(request: SharedRequest): SharedActor {
    if (!request.sharedActor) {
      // Guard luôn gắn actor trước khi tới đây; thiếu là cấu hình sai.
      throw new HttpException({ statusCode: 401, code: 'UNAUTHENTICATED', message: 'Chưa đăng nhập.' }, 401);
    }
    return request.sharedActor;
  }

  private async execute<TValue>(operation: () => Promise<TValue>): Promise<TValue> {
    try {
      return await operation();
    } catch (error) {
      // Id trên URL không phải UUID: với người gọi, đó là "không tìm thấy".
      if ((error as { code?: string } | null)?.code === '22P02') {
        throw new HttpException(
          { statusCode: 404, code: 'NOT_FOUND', message: 'Không tìm thấy mục được yêu cầu.' },
          404,
        );
      }
      if (!(error instanceof SharedError)) throw error;
      throw new HttpException(
        { statusCode: error.statusCode, code: error.code, message: error.message },
        error.statusCode,
      );
    }
  }
}
