import {
  exportedFileName,
  GOOGLE_DRIVE_BROWSE_VIEWS,
  GOOGLE_DRIVE_SCOPES,
  GOOGLE_DRIVE_STREAM_MAX_BYTES,
  googleAppExport,
  googleAppPreviewExport,
  SHARED_PREVIEWABLE_CONTENT_TYPES,
  type AddGoogleDriveShortcutsRequest,
  type AddGoogleDriveShortcutsResult,
  type GoogleDriveBrowseView,
  type GoogleDriveConnectRequest,
  type GoogleDriveExportFormat,
  type GoogleDriveFile,
  type GoogleDriveListing,
  type GoogleDrivePickerSession,
  type GoogleDriveScopeLevel,
  type GoogleDriveShortcut,
  type GoogleDriveStatus,
  type GoogleDriveViewAccess,
} from '@enterprise-platform/contracts-shared';
import { Logger } from '@nestjs/common';
import type { Readable } from 'node:stream';
import { SharedError, SharedForbiddenError, SharedValidationError } from '../domain/shared.error.js';
import { pkceChallenge, randomToken, sha256Hex, type GoogleDriveSecrets } from '../infrastructure/google-drive-secrets.js';
import { recordAdminLog } from './admin-log.js';
import { canWriteIn, type FolderAccessService } from './folder-access.js';
import {
  GoogleApiError,
  type GoogleDriveAppConfigReader,
  type GoogleDriveFeatureReader,
  type GoogleDriveGateway,
} from './google-drive.port.js';
import type { GoogleConnectionRow, GoogleDriveStore, GoogleShortcutRecord } from './google-drive-store.port.js';
import type { SharedActor } from './shared-actor.js';
import type { SharedStore } from './shared-store.port.js';

/** Phiên đăng nhập Google chờ tối đa chừng này. */
const OAUTH_STATE_TTL_SECONDS = 10 * 60;
/** Dùng mã truy cập còn ít hơn chừng này thì làm mới trước. */
const TOKEN_SKEW_MS = 60_000;
const MAX_BATCH = 100;
const SHORTCUT_LIMIT = 500;

export class GoogleDriveNotConnectedError extends SharedError {
  constructor(message = 'Bạn chưa kết nối Google Drive.') {
    super('GOOGLE_DRIVE_NOT_CONNECTED', message, 409);
    Object.setPrototypeOf(this, GoogleDriveNotConnectedError.prototype);
  }
}

export class GoogleDriveUnavailableError extends SharedError {
  constructor(message = 'Google Drive chưa được bật cho công ty của bạn.') {
    super('GOOGLE_DRIVE_DISABLED', message, 404);
    Object.setPrototypeOf(this, GoogleDriveUnavailableError.prototype);
  }
}

export interface GoogleDriveCallbackResult {
  readonly ok: boolean;
  readonly returnTo: 'web' | 'mobile';
  readonly message?: string;
  /** Deep link của ứng dụng di động (Super admin cấu hình); chỉ có khi `returnTo` là `mobile` và đã cấu hình. */
  readonly mobileReturnUrl?: string | null;
}

export interface OpenedGoogleContent {
  readonly status: number;
  readonly body: Readable;
  readonly contentType: string;
  readonly contentLength?: number;
  readonly contentRange?: string;
  readonly fileName: string;
  readonly inline: boolean;
}

export interface GoogleDriveServiceDeps {
  readonly store: GoogleDriveStore;
  readonly shared: SharedStore;
  readonly gateway: GoogleDriveGateway;
  readonly appConfig: GoogleDriveAppConfigReader;
  readonly feature: GoogleDriveFeatureReader;
  readonly secrets: GoogleDriveSecrets | undefined;
  readonly access: FolderAccessService;
  readonly now?: () => number;
}

/**
 * Google Drive cá nhân của khu Tài liệu: kết nối OAuth của từng người, lối tắt tới tệp trên Drive, và xem/tải tệp ngay trong ERP bằng
 * TÀI KHOẢN GOOGLE CỦA CHÍNH NGƯỜI ĐANG XEM (luồng chuyển tiếp, không lưu bản sao, không tính dung lượng ERP).
 *
 * - Mã làm mới (refresh token) luôn mã hoá, gắn (tenant, người dùng), chỉ giải mã trong bộ nhớ khi gọi Google; không có đường API nào trả ra.
 * - Mỗi người chỉ dùng kết nối của mình: mọi hàm lấy mã truy cập theo `actor.userId`, không hàm nào nhận id người dùng khác.
 * - Lối tắt đặt trong thư mục dùng chung thì ai thấy thư mục đều thấy lối tắt, nhưng mở được hay không là do quyền Drive của riêng họ.
 */
export class GoogleDriveService {
  private readonly logger = new Logger(GoogleDriveService.name);
  private readonly tokens = new Map<string, { token: string; expiresAt: number }>();
  private readonly now: () => number;

  constructor(private readonly deps: GoogleDriveServiceDeps) {
    this.now = deps.now ?? Date.now;
  }

  /* ------------------------------------------------------------------ trạng thái và kết nối */

  async status(actor: SharedActor): Promise<GoogleDriveStatus> {
    const ready = await this.readiness(actor.tenantId);
    if (!ready) {
      return { enabled: false, mode: 'picker', connected: false, canBrowse: false, needsMorePermission: false, pickerAvailable: false };
    }
    const connection = await this.deps.store.connections.find(actor.tenantId, actor.userId);
    const connected = connection?.state === 'active';
    const mode = ready.config.mode;
    return {
      enabled: true,
      mode,
      connected,
      email: connection?.email,
      displayName: connection?.displayName ?? undefined,
      state: connection?.state,
      scopeLevel: connection?.scopeLevel,
      canBrowse: mode === 'browse' && connected && connection?.scopeLevel === 'readonly',
      needsMorePermission: mode === 'browse' && connected && connection?.scopeLevel === 'file',
      pickerAvailable: Boolean(ready.config.pickerApiKey && ready.config.pickerAppId),
      lastError: connection?.state === 'active' ? undefined : (connection?.lastError ?? undefined),
    };
  }

  /** Bắt đầu kết nối: lưu state + PKCE (mã hoá) và trả địa chỉ đồng ý của Google. */
  async connect(actor: SharedActor, request: GoogleDriveConnectRequest | undefined): Promise<{ authUrl: string }> {
    const { config, secrets } = await this.requireReady(actor.tenantId);
    const wantsFull = request?.level === 'readonly' || (request?.level === undefined && config.mode === 'browse');
    if (wantsFull && config.mode !== 'browse') {
      throw new SharedValidationError('Chế độ duyệt đầy đủ chưa được bật cho hệ thống.');
    }
    const level: GoogleDriveScopeLevel = wantsFull ? 'readonly' : 'file';
    // Có tiền tố tenant để cổng callback biết mở DB nào mà không cần phiên đăng nhập (di động mở bằng trình duyệt trong app, không có cookie).
    const state = `${actor.tenantId}.${randomToken(32)}`;
    const verifier = randomToken(48);
    await this.deps.store.oauthStates.create(actor.tenantId, {
      stateHash: sha256Hex(state),
      userId: actor.userId,
      verifierEnc: secrets.encrypt(verifier, this.context(actor.tenantId, actor.userId)),
      scopeLevel: level,
      returnTo: request?.returnTo === 'mobile' ? 'mobile' : 'web',
      ttlSeconds: OAUTH_STATE_TTL_SECONDS,
    });
    // `drive.file` luôn xin để tạo được tệp khi xuất; `drive.readonly` thêm vào khi duyệt đầy đủ.
    const scopes = [
      GOOGLE_DRIVE_SCOPES.email,
      GOOGLE_DRIVE_SCOPES.profile,
      GOOGLE_DRIVE_SCOPES.file,
      ...(level === 'readonly' ? [GOOGLE_DRIVE_SCOPES.readonly] : []),
    ];
    return {
      authUrl: this.deps.gateway.authorizationUrl(config, { state, codeChallenge: pkceChallenge(verifier), scopes }),
    };
  }

  /**
   * Google gọi lại sau khi người dùng đồng ý (hoặc từ chối). Không cần phiên đăng nhập ERP: `state` là mã dùng một lần, bí mật, do chính
   * người bắt đầu giữ, gắn người đó và mã xác minh PKCE lưu ở máy chủ. Người cầm `state` của người khác không có `code` của Google cho
   * phiên đó nên không hoàn tất được; ai đó hoàn tất phiên của chính mình thì chỉ nối Google của mình vào tài khoản ERP của mình.
   */
  async completeConnection(tenantId: string, query: { code?: string; state?: string; error?: string }): Promise<GoogleDriveCallbackResult> {
    const result = await this.finishConnection(tenantId, query);
    const config = result.returnTo === 'mobile' ? await this.deps.appConfig.config() : undefined;
    return { ...result, mobileReturnUrl: config?.mobileReturnUrl ?? null };
  }

  private async finishConnection(tenantId: string, query: { code?: string; state?: string; error?: string }): Promise<GoogleDriveCallbackResult> {
    const { config, secrets } = await this.requireReady(tenantId);
    const stateRow = query.state ? await this.deps.store.oauthStates.consume(tenantId, sha256Hex(query.state)) : undefined;
    if (!stateRow) {
      return { ok: false, returnTo: 'web', message: 'Phiên kết nối Google không hợp lệ hoặc đã hết hạn. Hãy thử lại.' };
    }
    // Danh tính lấy từ phiên đã lưu lúc bắt đầu, không từ người gọi.
    const actor: SharedActor = {
      tenantId,
      userId: stateRow.userId,
      displayName: '',
      isTenantAdmin: false,
      canManage: false,
      canWriteDocuments: false,
      canDeleteDocuments: false,
    };
    const returnTo = stateRow.returnTo;
    if (query.error || !query.code) {
      return {
        ok: false,
        returnTo,
        message: query.error === 'access_denied' ? 'Bạn đã từ chối cấp quyền Google Drive.' : 'Google không hoàn tất kết nối.',
      };
    }
    try {
      const verifier = secrets.decrypt(stateRow.verifierEnc, this.context(actor.tenantId, actor.userId));
      const tokens = await this.deps.gateway.exchangeCode(config, { code: query.code, codeVerifier: verifier });
      if (!tokens.refreshToken) {
        await this.deps.gateway.revoke(tokens.accessToken).catch(() => undefined);
        return { ok: false, returnTo, message: 'Google không cấp quyền truy cập lâu dài. Hãy thử kết nối lại.' };
      }
      const granted = tokens.scope.split(/\s+/);
      const hasFile = granted.includes(GOOGLE_DRIVE_SCOPES.file);
      const hasReadonly = granted.includes(GOOGLE_DRIVE_SCOPES.readonly);
      if (!hasFile && !hasReadonly) {
        await this.deps.gateway.revoke(tokens.refreshToken).catch(() => undefined);
        return { ok: false, returnTo, message: 'Bạn chưa cấp quyền Google Drive cho ERP, nên chưa dùng được.' };
      }
      const level: GoogleDriveScopeLevel = hasReadonly ? 'readonly' : 'file';
      const info = await this.deps.gateway.userInfo(tokens.accessToken);
      const previous = await this.deps.store.connections.find(actor.tenantId, actor.userId);
      await this.deps.store.connections.upsert(actor.tenantId, {
        userId: actor.userId,
        googleSub: info.sub,
        email: info.email,
        displayName: info.name ?? null,
        scopeLevel: level,
        scope: tokens.scope,
        refreshTokenEnc: secrets.encrypt(tokens.refreshToken, this.context(actor.tenantId, actor.userId)),
      });
      this.tokens.set(this.cacheKey(actor), { token: tokens.accessToken, expiresAt: this.now() + tokens.expiresInSeconds * 1000 });
      // Đổi sang tài khoản Google khác: thu hồi mã của tài khoản cũ ở Google.
      if (previous && previous.googleSub !== info.sub) {
        try {
          await this.deps.gateway.revoke(secrets.decrypt(previous.refreshTokenEnc, this.context(actor.tenantId, actor.userId)));
        } catch {
          // Mã cũ đã hỏng hoặc đã thu hồi: không ảnh hưởng.
        }
      }
      await recordAdminLog(this.deps.shared, actor, {
        action: 'google_drive.connect',
        entityType: 'google_drive',
        summary: 'Kết nối Google Drive cá nhân',
        details: { scopeLevel: level },
      });
      return { ok: true, returnTo };
    } catch (error) {
      this.logger.warn(`Kết nối Google lỗi: ${error instanceof Error ? error.message : String(error)}`);
      return { ok: false, returnTo, message: 'Không hoàn tất được kết nối Google. Hãy thử lại sau.' };
    }
  }

  /** Thu hồi mã ở Google rồi xoá khỏi DB. Lối tắt đã tạo vẫn còn (chỉ là tham chiếu), nhưng không mở được cho tới khi kết nối lại. */
  async disconnect(actor: SharedActor): Promise<void> {
    const connection = await this.deps.store.connections.find(actor.tenantId, actor.userId);
    if (!connection) return;
    const secrets = this.deps.secrets;
    if (secrets) {
      try {
        await this.deps.gateway.revoke(secrets.decrypt(connection.refreshTokenEnc, this.context(actor.tenantId, actor.userId)));
      } catch {
        // Google không thu hồi được (đã thu hồi, mất mạng): vẫn xoá phía ERP.
      }
    }
    await this.deps.store.connections.remove(actor.tenantId, actor.userId);
    this.tokens.delete(this.cacheKey(actor));
    await recordAdminLog(this.deps.shared, actor, {
      action: 'google_drive.disconnect',
      entityType: 'google_drive',
      summary: 'Ngắt kết nối Google Drive cá nhân',
    });
  }

  /** Mã truy cập NGẮN HẠN của chính người dùng cho Google Picker chạy ở trình duyệt. Mã làm mới không bao giờ rời máy chủ. */
  async pickerSession(actor: SharedActor): Promise<GoogleDrivePickerSession> {
    const { config } = await this.requireReady(actor.tenantId);
    if (!config.pickerApiKey || !config.pickerAppId) {
      throw new SharedValidationError('Chọn tệp bằng Google Picker chưa được cấu hình.');
    }
    const { token, expiresAt } = await this.accessToken(actor);
    return {
      accessToken: token,
      expiresInSeconds: Math.max(60, Math.floor((expiresAt - this.now()) / 1000)),
      clientId: config.clientId,
      apiKey: config.pickerApiKey,
      appId: config.pickerAppId,
    };
  }

  /* ------------------------------------------------------------------ duyệt Drive (chế độ browse) */

  async browse(
    actor: SharedActor,
    query: { view?: string; parentId?: string; search?: string; pageToken?: string },
  ): Promise<GoogleDriveListing> {
    const status = await this.status(actor);
    if (!status.enabled) throw new GoogleDriveUnavailableError();
    if (!status.connected) throw new GoogleDriveNotConnectedError();
    if (!status.canBrowse) {
      throw new SharedForbiddenError('Duyệt toàn bộ Drive cần cấp thêm quyền cho ERP.');
    }
    const view = GOOGLE_DRIVE_BROWSE_VIEWS.includes(query.view as GoogleDriveBrowseView) ? (query.view as GoogleDriveBrowseView) : 'mine';
    return this.call(actor, (token) =>
      this.deps.gateway.list(token, {
        view,
        parentId: query.parentId || undefined,
        search: query.search,
        pageToken: query.pageToken || undefined,
      }),
    );
  }

  /** Thư mục Drive để chọn nơi xuất (chỉ thư mục). */
  async browseFolders(actor: SharedActor, parentId?: string): Promise<GoogleDriveFile[]> {
    const listing = await this.browse(actor, { view: 'mine', parentId });
    return listing.items.filter((item) => item.isFolder);
  }

  /* ------------------------------------------------------------------ lối tắt */

  async listShortcuts(
    actor: SharedActor,
    query: { scope?: string; folderId?: string; search?: string },
  ): Promise<GoogleDriveShortcut[]> {
    await this.requireReady(actor.tenantId);
    if (query.folderId) {
      const access = await this.deps.access.forActor(actor);
      // Thư mục người gọi không được vào thì coi như không có lối tắt nào.
      if (!access.roleOf(query.folderId)) return [];
      const rows = await this.deps.store.shortcuts.list(actor.tenantId, { folderId: query.folderId, search: query.search, limit: SHORTCUT_LIMIT });
      return rows.map((row) => this.present(row, actor));
    }
    const rows = await this.deps.store.shortcuts.list(actor.tenantId, { ownerUserId: actor.userId, search: query.search, limit: SHORTCUT_LIMIT });
    return rows.map((row) => this.present(row, actor));
  }

  async addShortcuts(actor: SharedActor, request: AddGoogleDriveShortcutsRequest): Promise<AddGoogleDriveShortcutsResult> {
    await this.requireReady(actor.tenantId);
    const ids = [...new Set((request?.fileIds ?? []).map((id) => String(id).trim()).filter(Boolean))];
    if (ids.length === 0) throw new SharedValidationError('Chưa chọn tệp nào.');
    if (ids.length > MAX_BATCH) throw new SharedValidationError(`Mỗi lần thêm tối đa ${MAX_BATCH} tệp.`);
    const folderId = request.folderId || null;
    if (folderId) await this.requireWritableFolder(actor, folderId);
    const status = await this.status(actor);
    if (!status.connected) throw new GoogleDriveNotConnectedError();

    const added: GoogleDriveShortcut[] = [];
    const failed: { fileId: string; message: string }[] = [];
    for (const fileId of ids) {
      try {
        const file = await this.call(actor, (token) => this.deps.gateway.getFile(token, fileId));
        const record = await this.deps.store.shortcuts.insert(actor.tenantId, {
          ownerUserId: actor.userId,
          ownerName: actor.displayName,
          driveFileId: file.id,
          name: file.name,
          mimeType: file.mimeType,
          isFolder: file.isFolder,
          sizeBytes: file.sizeBytes ?? null,
          webViewLink: file.webViewLink ?? null,
          iconLink: file.iconLink ?? null,
          thumbnailLink: file.thumbnailLink ?? null,
          driveOwner: file.owner ?? null,
          driveModifiedAt: file.modifiedAt ?? null,
          folderId,
        });
        added.push(this.present(record, actor));
      } catch (error) {
        failed.push({ fileId, message: this.fileError(error, status.scopeLevel) });
      }
    }
    if (added.length > 0) {
      await recordAdminLog(this.deps.shared, actor, {
        action: 'google_drive.shortcut.add',
        entityType: 'google_drive_shortcut',
        summary: `Thêm ${added.length} lối tắt Google Drive`,
        details: { count: added.length, folderId, names: added.slice(0, 10).map((item) => item.name) },
      });
    }
    return { added, failed };
  }

  async moveShortcut(actor: SharedActor, id: string, folderId: string | null): Promise<GoogleDriveShortcut> {
    await this.requireReady(actor.tenantId);
    const shortcut = await this.requireOwn(actor, id);
    if (folderId) await this.requireWritableFolder(actor, folderId);
    const moved = await this.deps.store.shortcuts.move(actor.tenantId, shortcut.id, folderId || null);
    if (!moved) throw this.notFound();
    await recordAdminLog(this.deps.shared, actor, {
      action: 'google_drive.shortcut.move',
      entityType: 'google_drive_shortcut',
      entityId: shortcut.id,
      summary: `Chuyển lối tắt "${shortcut.name}"`,
      details: { from: shortcut.folderId, to: folderId },
    });
    return this.present(moved, actor);
  }

  /** Chủ lối tắt, quản trị kho hoặc người quản lý thư mục chứa nó gỡ được. Không động tới tệp trên Drive. */
  async removeShortcut(actor: SharedActor, id: string): Promise<void> {
    await this.requireReady(actor.tenantId);
    const shortcut = await this.visibleShortcut(actor, id);
    let allowed = shortcut.ownerUserId === actor.userId || actor.isTenantAdmin || actor.canManage;
    if (!allowed && shortcut.folderId) allowed = (await this.deps.access.forActor(actor)).roleOf(shortcut.folderId) === 'manager';
    if (!allowed) throw new SharedForbiddenError('Chỉ người tạo lối tắt hoặc người quản lý thư mục gỡ được.');
    await this.deps.store.shortcuts.remove(actor.tenantId, shortcut.id);
    await recordAdminLog(this.deps.shared, actor, {
      action: 'google_drive.shortcut.remove',
      entityType: 'google_drive_shortcut',
      entityId: shortcut.id,
      summary: `Gỡ lối tắt "${shortcut.name}"`,
    });
  }

  /** Chủ lối tắt đọc lại thông tin từ Drive (cần còn kết nối); không còn truy cập được thì báo trạng thái, không tự xoá mục. */
  async refreshShortcuts(actor: SharedActor, ids?: readonly string[]): Promise<GoogleDriveShortcut[]> {
    await this.requireReady(actor.tenantId);
    const all = await this.deps.store.shortcuts.list(actor.tenantId, { ownerUserId: actor.userId, limit: SHORTCUT_LIMIT });
    const targets = (ids?.length ? all.filter((row) => ids.includes(row.id)) : all).slice(0, MAX_BATCH);
    const status = await this.status(actor);
    if (!status.connected) throw new GoogleDriveNotConnectedError();
    for (const row of targets) {
      try {
        const file = await this.call(actor, (token) => this.deps.gateway.getFile(token, row.driveFileId));
        await this.deps.store.shortcuts.updateMeta(actor.tenantId, row.id, {
          name: file.name,
          mimeType: file.mimeType,
          isFolder: file.isFolder,
          sizeBytes: file.sizeBytes ?? null,
          webViewLink: file.webViewLink ?? null,
          iconLink: file.iconLink ?? null,
          thumbnailLink: file.thumbnailLink ?? null,
          driveOwner: file.owner ?? null,
          driveModifiedAt: file.modifiedAt ?? null,
          status: 'ok',
        });
      } catch (error) {
        if (error instanceof GoogleApiError && (error.isNotFound || error.isForbidden)) {
          await this.deps.store.shortcuts.updateMeta(actor.tenantId, row.id, { status: error.isNotFound ? 'missing' : 'no_access', thumbnailLink: row.thumbnailLink });
        } else if (error instanceof GoogleDriveNotConnectedError) {
          throw error;
        }
        // Lỗi tạm của Google: giữ trạng thái cũ.
      }
    }
    const fresh = await this.deps.store.shortcuts.list(actor.tenantId, { ownerUserId: actor.userId, limit: SHORTCUT_LIMIT });
    return fresh.map((row) => this.present(row, actor));
  }

  /* ------------------------------------------------------------------ xem, tải trong ERP */

  /** Tình trạng của người đang xem với lối tắt này, theo tài khoản Google của chính họ. */
  async viewAccess(actor: SharedActor, shortcutId: string): Promise<GoogleDriveViewAccess> {
    const ready = await this.readiness(actor.tenantId);
    const shortcut = await this.visibleShortcut(actor, shortcutId);
    const base = {
      shortcutId: shortcut.id,
      driveFileId: shortcut.driveFileId,
      mode: ready?.config.mode ?? ('picker' as const),
      pickerAvailable: Boolean(ready?.config.pickerApiKey && ready.config.pickerAppId),
    };
    if (!ready) {
      return { ...base, state: 'unavailable', message: 'Google Drive chưa được bật cho công ty của bạn.' };
    }
    const resolved = await this.resolveViewer(actor, shortcut);
    if (resolved.state !== 'ok') {
      return { ...base, state: resolved.state, email: resolved.email, scopeLevel: resolved.scopeLevel, message: resolved.message };
    }
    const file = resolved.file;
    const target = file.isGoogleApp ? googleAppPreviewExport(file.mimeType) : undefined;
    return {
      ...base,
      state: 'ok',
      email: resolved.email,
      scopeLevel: resolved.scopeLevel,
      message: null,
      preview: {
        fileName: target ? exportedFileName(file.name, target) : file.name,
        contentType: target?.mimeType ?? file.mimeType,
        sizeBytes: file.sizeBytes,
        isFolder: file.isFolder,
        isGoogleApp: file.isGoogleApp,
      },
    };
  }

  /**
   * Mở luồng nội dung bằng token của người xem. Không lưu bản sao nào: byte đi từ Google thẳng ra trình duyệt. `Range` được chuyển cho
   * Google (video, PDF lớn). Ghi nhật ký (chỉ thông tin lối tắt, không có nội dung) khi mở từ đầu.
   */
  async openContent(
    actor: SharedActor,
    shortcutId: string,
    options: { mode: 'preview' | 'download'; range?: string; format?: GoogleDriveExportFormat; signal?: AbortSignal },
  ): Promise<OpenedGoogleContent> {
    await this.requireReady(actor.tenantId);
    const shortcut = await this.visibleShortcut(actor, shortcutId);
    const resolved = await this.resolveViewer(actor, shortcut);
    if (resolved.state === 'not_connected') throw new GoogleDriveNotConnectedError(resolved.message ?? undefined);
    if (resolved.state === 'needs_grant') {
      throw new SharedError('GOOGLE_DRIVE_NEEDS_GRANT', resolved.message ?? 'Hãy cho phép ERP mở tệp này bằng Google.', 403);
    }
    if (resolved.state === 'no_access') throw new SharedError('GOOGLE_DRIVE_NO_ACCESS', resolved.message ?? 'Bạn chưa có quyền trên tệp này.', 403);
    if (resolved.state !== 'ok') throw new SharedError('GOOGLE_DRIVE_UNAVAILABLE', resolved.message ?? 'Google Drive đang không trả lời.', 503);
    const file = resolved.file;
    if (file.isFolder) throw new SharedValidationError('Đây là thư mục, chỉ xem nội dung tệp được. Mở thư mục trong Google Drive.');
    if (options.mode === 'download' && !(shortcut.ownerUserId === actor.userId || actor.isTenantAdmin || actor.canDownloadDocuments === true)) {
      throw new SharedForbiddenError('Bạn không có quyền tải xuống tài liệu.');
    }

    let exportMimeType: string | undefined;
    let fileName = file.name;
    let contentType = file.mimeType;
    if (file.isGoogleApp) {
      const target =
        options.mode === 'preview' ? googleAppPreviewExport(file.mimeType) : googleAppExport(file.mimeType, options.format ?? 'office');
      if (!target) throw new SharedValidationError('Loại tệp Google này (biểu mẫu, trang web...) không xem hay tải trong ERP được.');
      exportMimeType = target.mimeType;
      contentType = target.mimeType;
      fileName = exportedFileName(file.name, target);
    } else if (file.sizeBytes !== undefined && file.sizeBytes > GOOGLE_DRIVE_STREAM_MAX_BYTES) {
      throw new SharedError(
        'GOOGLE_DRIVE_TOO_LARGE',
        `Tệp lớn hơn ${Math.round(GOOGLE_DRIVE_STREAM_MAX_BYTES / 1024 / 1024 / 1024)} GB, hãy mở trực tiếp trên Google Drive.`,
        413,
      );
    }

    let opened;
    try {
      opened = await this.call(actor, (token) =>
        this.deps.gateway.open(token, file.id, { exportMimeType, range: options.range, signal: options.signal }),
      );
    } catch (error) {
      throw this.viewError(error);
    }
    if (opened.contentLength !== undefined && opened.contentLength > GOOGLE_DRIVE_STREAM_MAX_BYTES) {
      opened.body.destroy();
      throw new SharedError('GOOGLE_DRIVE_TOO_LARGE', 'Tệp quá lớn để xem hay tải qua ERP, hãy mở trực tiếp trên Google Drive.', 413);
    }
    const fromStart = !options.range || /^bytes=0-/.test(options.range);
    if (fromStart) {
      await recordAdminLog(this.deps.shared, actor, {
        action: options.mode === 'preview' ? 'google_drive.shortcut.view' : 'google_drive.shortcut.download',
        entityType: 'google_drive_shortcut',
        entityId: shortcut.id,
        summary: `${options.mode === 'preview' ? 'Xem' : 'Tải'} lối tắt Google Drive "${shortcut.name}"`,
        details: { driveFileId: shortcut.driveFileId, mimeType: file.mimeType, ownerUserId: shortcut.ownerUserId },
      });
    }
    const mime = contentType.split(';')[0].trim().toLowerCase();
    return {
      status: opened.status,
      body: opened.body,
      contentType,
      contentLength: opened.contentLength,
      contentRange: opened.contentRange,
      fileName,
      inline: options.mode === 'preview' && SHARED_PREVIEWABLE_CONTENT_TYPES.includes(mime),
    };
  }

  /* ------------------------------------------------------------------ dùng chung với dịch vụ nhập/xuất */

  /** Mã truy cập của người gọi (làm mới nếu cần); thất bại thì `GoogleDriveNotConnectedError`. */
  async accessToken(actor: SharedActor, forceRefresh = false): Promise<{ token: string; expiresAt: number; connection: GoogleConnectionRow }> {
    const { config, secrets } = await this.requireReady(actor.tenantId);
    const connection = await this.deps.store.connections.find(actor.tenantId, actor.userId);
    if (!connection || connection.state !== 'active') {
      throw new GoogleDriveNotConnectedError(
        connection?.state === 'revoked' ? 'Kết nối Google Drive đã bị thu hồi. Hãy kết nối lại.' : undefined,
      );
    }
    const key = this.cacheKey(actor);
    const cached = this.tokens.get(key);
    if (!forceRefresh && cached && cached.expiresAt - TOKEN_SKEW_MS > this.now()) return { ...cached, connection };
    let refreshToken: string;
    try {
      refreshToken = secrets.decrypt(connection.refreshTokenEnc, this.context(actor.tenantId, actor.userId));
    } catch {
      await this.deps.store.connections.setState(actor.tenantId, actor.userId, 'error', 'Không giải mã được mã kết nối.');
      throw new GoogleDriveNotConnectedError('Kết nối Google Drive bị lỗi. Hãy kết nối lại.');
    }
    try {
      const refreshed = await this.deps.gateway.refresh(config, refreshToken);
      const entry = { token: refreshed.accessToken, expiresAt: this.now() + refreshed.expiresInSeconds * 1000 };
      this.tokens.set(key, entry);
      return { ...entry, connection };
    } catch (error) {
      this.tokens.delete(key);
      if (error instanceof GoogleApiError && error.isRevoked) {
        // Người dùng thu hồi quyền ở Google (hoặc mật khẩu đổi, quá hạn): đánh dấu, không thử lại mãi.
        await this.deps.store.connections.setState(actor.tenantId, actor.userId, 'revoked', 'Quyền truy cập đã bị thu hồi ở Google.');
        throw new GoogleDriveNotConnectedError('Quyền truy cập Google Drive đã bị thu hồi. Hãy kết nối lại.');
      }
      throw error;
    }
  }

  /** Gọi Google bằng mã của người gọi; mã bị từ chối (401) thì làm mới một lần rồi thử lại. */
  async call<T>(actor: SharedActor, operation: (token: string) => Promise<T>): Promise<T> {
    const first = await this.accessToken(actor);
    try {
      return await operation(first.token);
    } catch (error) {
      if (!(error instanceof GoogleApiError) || !error.isUnauthorized) throw error;
    }
    const second = await this.accessToken(actor, true);
    return operation(second.token);
  }

  /* ------------------------------------------------------------------ nội bộ */

  private async readiness(tenantId: string) {
    const [enabled, config] = await Promise.all([this.deps.feature.enabled(tenantId), this.deps.appConfig.config()]);
    if (!enabled || !config || !this.deps.secrets) return undefined;
    return { config, secrets: this.deps.secrets };
  }

  private async requireReady(tenantId: string) {
    const ready = await this.readiness(tenantId);
    if (!ready) throw new GoogleDriveUnavailableError();
    return ready;
  }

  private context(tenantId: string, userId: string): string {
    return `${tenantId}:${userId}`;
  }

  private cacheKey(actor: SharedActor): string {
    return `${actor.tenantId}:${actor.userId}`;
  }

  private present(row: GoogleShortcutRecord, actor: SharedActor): GoogleDriveShortcut {
    return {
      id: row.id,
      driveFileId: row.driveFileId,
      name: row.name,
      mimeType: row.mimeType,
      isFolder: row.isFolder,
      webViewLink: row.webViewLink,
      iconLink: row.iconLink,
      thumbnailLink: row.thumbnailLink,
      driveOwner: row.driveOwner,
      driveModifiedAt: row.driveModifiedAt,
      status: row.status,
      checkedAt: row.checkedAt,
      folderId: row.folderId,
      ownerUserId: row.ownerUserId,
      ownerName: row.ownerName,
      mine: row.ownerUserId === actor.userId,
      createdAt: row.createdAt,
    };
  }

  private notFound(): SharedError {
    return new SharedError('SHORTCUT_NOT_FOUND', 'Không tìm thấy lối tắt.', 404);
  }

  /** Lối tắt của chính người gọi, hoặc trong thư mục họ được vào. Còn lại coi như không có. */
  private async visibleShortcut(actor: SharedActor, id: string): Promise<GoogleShortcutRecord> {
    const shortcut = await this.deps.store.shortcuts.find(actor.tenantId, id).catch((error) => {
      if ((error as { code?: string })?.code === '22P02') return undefined;
      throw error;
    });
    if (!shortcut) throw this.notFound();
    if (shortcut.ownerUserId === actor.userId) return shortcut;
    if (shortcut.folderId && (await this.deps.access.forActor(actor)).roleOf(shortcut.folderId)) return shortcut;
    throw this.notFound();
  }

  private async requireOwn(actor: SharedActor, id: string): Promise<GoogleShortcutRecord> {
    const shortcut = await this.visibleShortcut(actor, id);
    if (shortcut.ownerUserId !== actor.userId) throw new SharedForbiddenError('Chỉ người tạo lối tắt mới sửa được.');
    return shortcut;
  }

  /** Đặt lối tắt vào thư mục dùng chung: cần quyền ghi như tải tài liệu lên thư mục đó. */
  private async requireWritableFolder(actor: SharedActor, folderId: string): Promise<void> {
    const access = await this.deps.access.forActor(actor);
    const role = access.roleOf(folderId);
    if (!role) throw new SharedError('FOLDER_NOT_FOUND', 'Thư mục không tồn tại hoặc bạn không được vào.', 404);
    if (!canWriteIn(actor, role)) throw new SharedForbiddenError('Bạn không có quyền thêm vào thư mục này.');
  }

  /**
   * Tình trạng của NGƯỜI XEM với tệp (theo token Google của chính họ):
   * - có quyền → `ok` (kèm thông tin tệp);
   * - quyền hẹp mà Google trả 404 → `needs_grant` (không phân biệt được "không có quyền" với "ERP chưa được cấp tệp này", nên để Picker xác nhận);
   * - quyền rộng mà 403/404 → `no_access`.
   * Chỉ chủ lối tắt mới làm thay đổi trạng thái đã lưu của lối tắt (người khác lỗi không đánh dấu hộ).
   */
  private async resolveViewer(
    actor: SharedActor,
    shortcut: GoogleShortcutRecord,
  ): Promise<
    | { state: 'ok'; file: GoogleDriveFile; email: string; scopeLevel: GoogleDriveScopeLevel; message: null }
    | { state: 'not_connected' | 'no_access' | 'needs_grant' | 'unavailable'; email?: string; scopeLevel?: GoogleDriveScopeLevel; message: string }
  > {
    const owner = shortcut.ownerUserId === actor.userId;
    let connection: GoogleConnectionRow;
    try {
      connection = (await this.accessToken(actor)).connection;
    } catch (error) {
      if (error instanceof GoogleDriveNotConnectedError) {
        return { state: 'not_connected', message: error.message === 'Bạn chưa kết nối Google Drive.' ? 'Kết nối Google Drive của bạn để xem tệp này.' : error.message };
      }
      if (error instanceof GoogleApiError) return { state: 'unavailable', message: 'Google Drive đang không trả lời, hãy thử lại sau.' };
      throw error;
    }
    try {
      const file = await this.call(actor, (token) => this.deps.gateway.getFile(token, shortcut.driveFileId));
      if (owner) {
        await this.deps.store.shortcuts.updateMeta(actor.tenantId, shortcut.id, {
          name: file.name,
          mimeType: file.mimeType,
          isFolder: file.isFolder,
          sizeBytes: file.sizeBytes ?? null,
          webViewLink: file.webViewLink ?? null,
          iconLink: file.iconLink ?? null,
          thumbnailLink: file.thumbnailLink ?? null,
          driveOwner: file.owner ?? null,
          driveModifiedAt: file.modifiedAt ?? null,
          status: 'ok',
        });
      }
      return { state: 'ok', file, email: connection.email, scopeLevel: connection.scopeLevel, message: null };
    } catch (error) {
      if (error instanceof GoogleDriveNotConnectedError) return { state: 'not_connected', message: error.message };
      if (error instanceof GoogleApiError && (error.isNotFound || error.isForbidden)) {
        if (owner) {
          await this.deps.store.shortcuts.updateMeta(actor.tenantId, shortcut.id, {
            status: error.isNotFound ? 'missing' : 'no_access',
            thumbnailLink: shortcut.thumbnailLink,
          });
        }
        if (connection.scopeLevel === 'file') {
          return {
            state: 'needs_grant',
            email: connection.email,
            scopeLevel: connection.scopeLevel,
            message: `Cho phép ERP mở tệp này bằng tài khoản Google ${connection.email}.`,
          };
        }
        return {
          state: 'no_access',
          email: connection.email,
          scopeLevel: connection.scopeLevel,
          message: `Tài khoản Google của bạn (${connection.email}) chưa có quyền xem tệp này. Hãy nhờ chủ tệp chia sẻ.`,
        };
      }
      return { state: 'unavailable', email: connection.email, scopeLevel: connection.scopeLevel, message: 'Google Drive đang không trả lời, hãy thử lại sau.' };
    }
  }

  private viewError(error: unknown): SharedError {
    if (error instanceof SharedError) return error;
    if (error instanceof GoogleApiError) {
      if (error.isNotFound || error.isForbidden) {
        return new SharedError('GOOGLE_DRIVE_NO_ACCESS', 'Tài khoản Google của bạn chưa có quyền xem tệp này.', 403);
      }
      if (error.status === 416) return new SharedError('RANGE_NOT_SATISFIABLE', 'Đoạn dữ liệu yêu cầu không hợp lệ.', 416);
      if (error.status === 403 || error.reason === 'exportSizeLimitExceeded') {
        return new SharedError('GOOGLE_DRIVE_TOO_LARGE', 'Tệp quá lớn để xuất, hãy mở trực tiếp trên Google Drive.', 413);
      }
      return new SharedError('GOOGLE_DRIVE_UNAVAILABLE', 'Google Drive đang không trả lời, hãy thử lại sau.', 503);
    }
    throw error;
  }

  private fileError(error: unknown, level: GoogleDriveScopeLevel | undefined): string {
    if (error instanceof GoogleDriveNotConnectedError) return error.message;
    if (error instanceof GoogleApiError) {
      if (error.isNotFound || error.isForbidden) {
        return level === 'file'
          ? 'ERP chưa được cấp quyền mở tệp này. Hãy chọn lại tệp bằng Google Picker.'
          : 'Tài khoản Google của bạn không có quyền trên tệp này.';
      }
      if (error.status === 400) return 'Mã tệp không hợp lệ.';
      return 'Google Drive đang không trả lời, hãy thử lại sau.';
    }
    throw error;
  }
}
