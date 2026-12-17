import {
  SHARED_NAS_HOME_LABEL,
  SHARED_NAS_HOME_SHARE,
  SHARED_NAS_HOMES_SHARE,
  SHARED_NAS_MAX_UPLOAD_BYTES,
  SHARED_NAS_PROVIDERS,
  SHARED_PRESIGNED_URL_TTL_SECONDS,
  type CreateSharedNasUploadRequest,
  type SaveSharedNasConnectionRequest,
  type SharedDownloadMode,
  type SharedDownloadTicket,
  type SharedNasAccess,
  type SharedNasAccount,
  type SharedNasConnectionSettings,
  type SharedNasLinkPreview,
  type SharedNasListing,
  type SharedNasSearchResult,
  type SharedNasOverview,
  type SharedNasPermission,
  type SharedNasProvider,
  type SharedNasShare,
  type SharedNasShareConfig,
  type SharedNasSyncResult,
  type SharedNasTestResult,
  type SharedNasUploadTicket,
} from '@enterprise-platform/contracts-shared';
import { Logger } from '@nestjs/common';
import type { Readable } from 'node:stream';
import {
  SharedForbiddenError,
  SharedNasNotFoundError,
  SharedNasUnavailableError,
  SharedStorageSettingsConflictError,
  SharedStorageUnavailableError,
  SharedValidationError,
} from '../domain/shared.error.js';
import type { NasCredentials, NasFileStream, NasGateway } from './nas-gateway.port.js';
import {
  hiddenNasEntry,
  nasAccess,
  nasDenied,
  nasEntryName,
  nasFirstSegment,
  nasFullPath,
  nasHomeFolderName,
  normalizeNasPath,
  suggestLinks,
  type NasAccountRecord,
  type NasRuleRecord,
} from './nas-rules.js';
import { recordAdminLog } from './admin-log.js';
import { isSharedManager, type SharedActor } from './shared-actor.js';
import type { NasConnectionRow, SharedStore } from './shared-store.port.js';
import type { ExternalStorageAdmin } from './storage-router.port.js';

/** Ký URL tải lên, tải xuống qua route chuyển tiếp của máy chủ cho tệp trên NAS. */
export interface NasTicketSigner {
  nasDownloadUrl(input: {
    readonly tenantId: string;
    readonly fullPath: string;
    readonly fileName: string;
    readonly inline: boolean;
    readonly contentType?: string;
  }): string;
  nasUploadUrl(input: {
    readonly tenantId: string;
    readonly folderFullPath: string;
    readonly fileName: string;
    readonly sizeBytes: number;
  }): string;
}

const PREVIEW_TYPES: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
};
const LIST_LIMIT_MAX = 1000;
const SEARCH_LIMIT = 200;
const SEARCH_MIN_LENGTH = 2;
const SEARCH_MAX_LENGTH = 100;
const HOMES = SHARED_NAS_HOMES_SHARE;
const HOME = SHARED_NAS_HOME_SHARE;
/** Nhớ tên thư mục cá nhân đã tìm thấy trên NAS trong ngần này (đỡ hỏi NAS mỗi thao tác). */
const HOME_CACHE_MS = 60_000;
/** Duyệt `homes` tìm thư mục cá nhân (khác hoa thường) tối đa ngần này trang. */
const HOME_SCAN_PAGES = 10;

const UNLINKED_MESSAGE = 'Chưa liên kết tài khoản NAS. Nhờ quản trị ghép trong Dung lượng → Kết nối NAS.';
const NO_HOME_MESSAGE =
  'Chưa có thư mục cá nhân trên NAS. Nhờ quản trị bật User Home trên DSM (Bảng điều khiển → Người dùng và Nhóm → Nâng cao).';

/**
 * Phạm vi một thao tác sau khi đã kiểm quyền: đường dẫn API (tương đối, "" là gốc) ứng với `root` trên NAS.
 *
 * - Thư mục chia sẻ thường, hay `homes` với người được DSM cấp quyền cả thư mục chia sẻ: `root` = "/<share>".
 * - `home` (Thư mục của tôi): `root` = "/homes/<thư mục của người xem>", quyền như chủ.
 * - `homes` với người KHÔNG có quyền cả thư mục chia sẻ: chỉ đường dẫn bắt đầu bằng đúng thư mục của mình (`owner`), hoặc
 *   xem gốc mà chỉ thấy thư mục của mình (`ownOnly`).
 */
interface NasScope {
  readonly credentials: NasCredentials;
  readonly access: Exclude<SharedNasAccess, 'none'>;
  readonly canWrite: boolean;
  readonly root: string;
  /** Tên thư mục cá nhân của người xem trong `homes` (đã kiểm có trên NAS); `ownOnly` thì có thể trống (chưa có thư mục). */
  readonly homeFolder?: string;
  /** Quyền có được vì là chủ thư mục cá nhân (không nhờ quyền cả `homes`). */
  readonly owner: boolean;
  readonly ownOnly: boolean;
}

const scopedPath = (scope: Pick<NasScope, 'root'>, path: string) => (path ? `${scope.root}/${path}` : scope.root);

/**
 * Kho NAS: ánh xạ thư mục chia sẻ của NAS công ty vào Tài liệu chung, không sao chép.
 *
 * NAS là gốc của dữ liệu và của quyền: người dùng, nhóm, quyền từng thư mục chia sẻ
 * đồng bộ về theo chu kỳ (`syncMinutes`), tính quyền đúng luật NAS (Không truy cập
 * thắng, rồi Đọc/Ghi, rồi Chỉ đọc). Tài khoản NAS ghép với nhân sự ERP: tự ghép theo
 * thư điện tử, theo quy tắc đặt tên; còn lại quản trị ghép tay, lượt đồng bộ sau không
 * ghi đè ghép tay. Chưa ghép thì không vào được kho NAS. Quyền ghi tài liệu của phân
 * hệ trong ERP vẫn là trần: NAS cho ghi mà ERP chỉ cho xem thì chỉ xem.
 */
export class NasService {
  private readonly logger = new Logger(NasService.name);
  private readonly syncing = new Map<string, Promise<SharedNasSyncResult>>();
  private readonly homes = new Map<string, { readonly folder: string; readonly at: number }>();

  constructor(
    private readonly store: SharedStore,
    private readonly gateway: NasGateway,
    private readonly secrets: Pick<ExternalStorageAdmin, 'available' | 'encryptSecret' | 'decryptSecret' | 'checkEndpoint'>,
    private readonly tickets: NasTicketSigner,
    private readonly now: () => number = Date.now,
  ) {}

  /* ------------------------------------------------------------ quản trị */

  async settings(actor: SharedActor): Promise<SharedNasConnectionSettings> {
    if (!isSharedManager(actor)) throw new SharedForbiddenError('Chỉ quản trị kho xem được kết nối NAS.');
    const [row, accounts] = await Promise.all([this.store.nas.connection(actor.tenantId), this.store.nas.accounts(actor.tenantId)]);
    const updatedByName = row
      ? (await this.store.people.list(actor.tenantId)).find((person) => person.id === row.updatedBy)?.name
      : undefined;
    return {
      available: this.secrets.available,
      editable: actor.isTenantAdmin || actor.canConfigureStorage === true,
      configured: Boolean(row),
      enabled: row?.enabled ?? false,
      label: row?.label ?? '',
      provider: row?.provider ?? 'synology',
      baseUrl: row?.baseUrl ?? '',
      username: row?.username ?? '',
      hasSecret: Boolean(row?.secretCiphertext),
      shares: row?.shares ?? [],
      syncMinutes: row?.syncMinutes ?? 15,
      lastSync:
        row?.lastSyncAt !== undefined
          ? { at: row.lastSyncAt, ok: row.lastSyncOk ?? false, message: row.lastSyncMessage ?? '' }
          : undefined,
      version: row?.version ?? 0,
      updatedAt: row?.updatedAt,
      updatedByName,
      accounts: accounts.length,
      linkedAccounts: accounts.filter((account) => account.erpUserId).length,
    };
  }

  async test(actor: SharedActor, input?: Partial<SaveSharedNasConnectionRequest>): Promise<SharedNasTestResult> {
    this.requireAdmin(actor);
    const current = await this.store.nas.connection(actor.tenantId);
    try {
      const credentials = await this.credentialsFrom(input, current);
      const shares = await this.gateway.shares(credentials);
      return { ok: true, message: `Kết nối tốt: đọc được ${shares.length} thư mục chia sẻ.`, shares };
    } catch (error) {
      if (error instanceof SharedValidationError || error instanceof SharedNasUnavailableError || error instanceof SharedStorageUnavailableError) {
        return { ok: false, message: error.message };
      }
      throw error;
    }
  }

  async save(actor: SharedActor, input: SaveSharedNasConnectionRequest): Promise<SharedNasConnectionSettings> {
    this.requireAdmin(actor);
    const current = await this.store.nas.connection(actor.tenantId);
    const credentials = await this.credentialsFrom(input, current);
    const shares = parseShares(input?.shares);
    const syncMinutes = input?.syncMinutes === undefined ? (current?.syncMinutes ?? 15) : Number(input.syncMinutes);
    if (!Number.isInteger(syncMinutes) || syncMinutes < 5 || syncMinutes > 1440) {
      throw new SharedValidationError('Chu kỳ đồng bộ từ 5 đến 1440 phút.');
    }
    const enabled = input?.enabled === true;
    if (enabled) {
      if (shares.length === 0) throw new SharedValidationError('Chọn ít nhất một thư mục chia sẻ để ánh xạ.');
      const available = new Set((await this.gateway.shares(credentials)).map((share) => share.name));
      const missing = shares.filter((share) => !available.has(share.name)).map((share) => share.name);
      if (missing.length > 0) throw new SharedValidationError(`NAS không có thư mục chia sẻ: ${missing.join(', ')}.`);
    }
    const label = typeof input?.label === 'string' ? input.label.trim().slice(0, 120) : '';
    const expected = Number.isInteger(input?.version) && current ? input.version : undefined;
    const saved = await this.store.nas.saveConnection(
      actor.tenantId,
      actor.userId,
      {
        enabled,
        label,
        provider: credentials.provider,
        baseUrl: credentials.baseUrl,
        username: credentials.username,
        secretCiphertext: this.secrets.encryptSecret(credentials.password),
        shares,
        syncMinutes,
      },
      expected,
    );
    if (!saved) throw new SharedStorageSettingsConflictError();
    this.logger.log(`Tenant ${actor.tenantId}: kết nối NAS ${enabled ? 'bật' : 'tắt'} (${credentials.baseUrl}, ${shares.length} thư mục) bởi ${actor.userId}.`);
    // Không ghi mật khẩu: chỉ địa chỉ, tài khoản, thư mục ánh xạ, và có đổi mật khẩu hay không.
    await recordAdminLog(this.store, actor, {
      action: 'nas.save_connection',
      entityType: 'nas',
      summary: `Lưu kết nối NAS (${enabled ? 'bật' : 'tắt'}, ${credentials.baseUrl}, ${shares.length} thư mục)`,
      details: {
        enabled,
        baseUrl: credentials.baseUrl,
        username: credentials.username,
        shares: shares.map((share) => share.name),
        syncMinutes,
        passwordChanged: typeof input?.password === 'string' && input.password.length > 0,
        before: current ? { enabled: current.enabled, baseUrl: current.baseUrl, username: current.username } : null,
      },
    });
    if (enabled) {
      await this.syncTenant(actor.tenantId).catch((error) =>
        this.logger.warn(`Đồng bộ NAS sau khi lưu hỏng: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
    return this.settings(actor);
  }

  async sync(actor: SharedActor): Promise<SharedNasSyncResult> {
    if (!isSharedManager(actor)) throw new SharedForbiddenError('Chỉ quản trị kho đồng bộ được với NAS.');
    return this.syncTenant(actor.tenantId);
  }

  /**
   * Đọc người dùng, nhóm, quyền từ NAS rồi thay bản sao trong ERP. Mỗi tenant chạy
   * một lượt một lúc. Giữ ghép tay; ghép tự động tính lại mỗi lượt.
   */
  syncTenant(tenantId: string): Promise<SharedNasSyncResult> {
    const running = this.syncing.get(tenantId);
    if (running) return running;
    const task = this.runSync(tenantId).finally(() => this.syncing.delete(tenantId));
    this.syncing.set(tenantId, task);
    return task;
  }

  async accounts(actor: SharedActor): Promise<SharedNasAccount[]> {
    if (!isSharedManager(actor)) throw new SharedForbiddenError('Chỉ quản trị kho xem được tài khoản NAS.');
    const [accounts, people] = await Promise.all([this.store.nas.accounts(actor.tenantId), this.store.people.list(actor.tenantId)]);
    const names = new Map(people.map((person) => [person.id, person.name]));
    return accounts.map((account) => ({
      name: account.name,
      description: account.description,
      disabled: account.disabled,
      groups: account.groups,
      erpUserId: account.erpUserId,
      erpUserName: account.erpUserId ? names.get(account.erpUserId) : undefined,
      linkSource: account.linkSource,
    }));
  }

  async link(actor: SharedActor, name: string, erpUserId: unknown): Promise<SharedNasAccount[]> {
    this.requireAdmin(actor);
    const target = typeof erpUserId === 'string' && erpUserId ? erpUserId : null;
    if (target && !(await this.store.people.list(actor.tenantId)).some((person) => person.id === target)) {
      throw new SharedValidationError('Không thấy nhân sự này trong ERP.');
    }
    if (!(await this.store.nas.linkAccount(actor.tenantId, name, target))) {
      throw new SharedNasNotFoundError(`Không thấy tài khoản NAS ${name}; đồng bộ lại rồi thử.`);
    }
    await recordAdminLog(this.store, actor, {
      action: 'nas.link_account',
      entityType: 'nas',
      entityId: name,
      summary: target ? `Ghép tài khoản NAS “${name}” với một nhân sự ERP` : `Bỏ ghép tài khoản NAS “${name}”`,
      details: { account: name, erpUserId: target },
    });
    return this.accounts(actor);
  }

  async permissions(actor: SharedActor, share: string): Promise<SharedNasPermission[]> {
    if (!isSharedManager(actor)) throw new SharedForbiddenError('Chỉ quản trị kho xem được bảng quyền của NAS.');
    const connection = await this.enabledConnection(actor.tenantId);
    this.mappedShare(connection, share);
    const [rules, groups] = await Promise.all([this.store.nas.rules(actor.tenantId), this.store.nas.groups(actor.tenantId)]);
    const members = new Map(groups.map((group) => [group.name, group.members]));
    return rules
      .filter((rule) => rule.share === share)
      .map((rule) => ({
        principalType: rule.principalType,
        principalName: rule.principalName,
        rule: rule.rule,
        members: rule.principalType === 'group' ? members.get(rule.principalName) : undefined,
      }));
  }

  /* ---------------------------------------------------------- người dùng */

  async overview(actor: SharedActor): Promise<SharedNasOverview> {
    const connection = await this.store.nas.connection(actor.tenantId);
    if (!connection?.enabled) return { enabled: false, label: '', shares: [] };
    this.refreshIfStale(actor.tenantId, connection);
    const [account, rules] = await Promise.all([
      this.store.nas.accountForUser(actor.tenantId, actor.userId),
      this.store.nas.rules(actor.tenantId),
    ]);
    const shares: SharedNasShare[] = connection.shares.flatMap((share) => {
      // `home` là thư mục chia sẻ ảo của DSM (không có bảng quyền): hiện thành "Thư mục của tôi" bên dưới.
      if (share.name === HOME) return [];
      const { access, via } = nasAccess(account, rules, share.name);
      if (access === 'none') return [];
      return [
        {
          name: share.name,
          label: share.label || share.name,
          access,
          via,
          writeCappedByErp: access === 'write' && !this.erpCanWrite(actor),
        },
      ];
    });
    if (account && this.homeMapped(connection) && this.homeAllowed(account, rules)) {
      shares.unshift({
        name: HOME,
        label: this.homeLabel(connection),
        access: 'write',
        via: [`thư mục cá nhân của tài khoản ${account.name}`],
        writeCappedByErp: !this.erpCanWrite(actor),
        personal: true,
      });
    }
    return {
      enabled: true,
      label: connection.label || 'Kho NAS',
      account: account?.name,
      shares,
      lastSyncAt: connection.lastSyncAt,
    };
  }

  async list(actor: SharedActor, share: string, pathValue: unknown, offsetValue?: unknown, limitValue?: unknown): Promise<SharedNasListing> {
    const path = normalizeNasPath(pathValue);
    const scope = await this.resolve(actor, share, 'read', [path]);
    const offset = Math.max(0, Number.parseInt(String(offsetValue ?? 0), 10) || 0);
    const limit = Math.min(LIST_LIMIT_MAX, Math.max(1, Number.parseInt(String(limitValue ?? LIST_LIMIT_MAX), 10) || LIST_LIMIT_MAX));
    const base = {
      share,
      path,
      access: scope.access,
      canWrite: scope.canWrite,
      canDelete: this.canDelete(actor, scope),
      ...(share === HOME ? { homeFolder: scope.homeFolder } : {}),
      offset,
    };
    // Gốc `homes` với người chỉ được vào thư mục của mình: chỉ hiện đúng thư mục đó, không hỏi NAS danh sách người khác.
    if (scope.ownOnly) {
      const entries = scope.homeFolder && offset === 0 ? [{ name: scope.homeFolder, path: scope.homeFolder, isDir: true }] : [];
      return { ...base, entries, total: scope.homeFolder ? 1 : 0 };
    }
    const prefix = `${scope.root}/`;
    const result = await this.gateway.list(scope.credentials, scopedPath(scope, path), { offset, limit });
    return {
      ...base,
      entries: result.entries
        .filter((entry) => !hiddenNasEntry(entry.name))
        .map((entry) => ({
          name: entry.name,
          path: entry.path.startsWith(prefix) ? entry.path.slice(prefix.length) : path ? `${path}/${entry.name}` : entry.name,
          isDir: entry.isDir,
          sizeBytes: entry.sizeBytes,
          modifiedAt: entry.modifiedAt,
        })),
      total: result.total,
    };
  }

  /**
   * Hỏi nhanh một liên kết Kho NAS (thẻ liên kết trong chat, trang mở liên kết): người xem có được vào thư mục chia sẻ không, mục còn ở đó không,
   * là tệp hay thư mục. Quyền theo ĐÚNG luật của `list`/`download` (tài khoản NAS ghép với người xem, quyền đọc thư mục chia sẻ); người không có
   * quyền (hoặc thư mục chia sẻ không được ánh xạ, hoặc chưa ghép tài khoản NAS) nhận cùng một kết quả `no_access`, không kèm tên, loại, dung lượng,
   * không cho biết mục có tồn tại. Mọi kết quả trả bình thường (không ném lỗi) để thẻ liên kết không sinh lỗi mạng; chỉ đường dẫn sai dạng mới
   * ném `SharedValidationError`. Không ghi nhật ký, không tải dữ liệu tệp.
   */
  async linkPreview(actor: SharedActor, share: unknown, pathValue: unknown): Promise<SharedNasLinkPreview> {
    if (typeof share !== 'string' || !share || share.length > 255 || share.includes('/') || share.includes('\\')) {
      throw new SharedValidationError('Liên kết Kho NAS không hợp lệ.');
    }
    const requested = normalizeNasPath(pathValue);
    const connection = await this.store.nas.connection(actor.tenantId);
    if (!connection?.enabled) return { status: 'disabled', message: 'Kho NAS chưa được bật cho công ty của bạn.' };
    const denied: SharedNasLinkPreview = { status: 'no_access', message: 'Bạn không có quyền xem mục này.' };
    if (!this.findShare(connection, share)) return denied;
    const account = await this.store.nas.accountForUser(actor.tenantId, actor.userId);
    if (!account) return denied;
    let scope: NasScope;
    try {
      scope = await this.scopeFor(actor, connection, account, await this.store.nas.rules(actor.tenantId), share, 'read', [requested]);
    } catch (error) {
      if (error instanceof SharedForbiddenError) return denied;
      if (error instanceof SharedNasNotFoundError) return { status: 'missing', message: error.message };
      if (error instanceof SharedNasUnavailableError) return { status: 'unavailable', message: error.message };
      throw error;
    }
    // Chủ thư mục mở liên kết `homes/<mình>/…` mà không có quyền cả `homes`: mở trong "Thư mục của tôi".
    let view = { share, root: scope.root, path: requested, label: share === HOME ? this.homeLabel(connection) : (this.findShare(connection, share)?.label || share) };
    if (share === HOMES && (scope.owner || scope.ownOnly)) {
      if (!scope.homeFolder) return denied;
      const inner = requested === scope.homeFolder ? '' : requested.slice(scope.homeFolder.length + 1);
      view = { share: HOME, root: nasFullPath(HOMES, scope.homeFolder), path: scope.ownOnly ? '' : inner, label: this.homeLabel(connection) };
    }
    const path = view.path;
    const shareLabel = view.label;
    const shown = view.share;
    if (!path) return { status: 'ok', share: shown, shareLabel, path: '', name: shareLabel, isDir: true, folderPath: '' };
    const credentials = scope.credentials;
    try {
      // Mục hệ thống (thư mục chỉ mục, ảnh chụp nhanh) không hiện ở danh sách nên cũng không có liên kết tới.
      const hidden = path.split('/').some(hiddenNasEntry);
      const found = hidden ? undefined : await this.infoOrUndefined(credentials, scopedPath(view, path));
      if (found) {
        return {
          status: 'ok',
          share: shown,
          shareLabel,
          path,
          name: found.name,
          isDir: found.isDir,
          sizeBytes: found.sizeBytes,
          modifiedAt: found.modifiedAt,
          folderPath: found.isDir ? path : path.split('/').slice(0, -1).join('/'),
        };
      }
      // Không còn ở vị trí cũ: tìm thư mục cha gần nhất còn tồn tại (người xem đã có quyền vào thư mục chia sẻ nên không lộ gì thêm).
      let ancestor = path.split('/').slice(0, -1);
      while (ancestor.length > 0) {
        const entry = await this.infoOrUndefined(credentials, scopedPath(view, ancestor.join('/')));
        if (entry?.isDir) break;
        ancestor = ancestor.slice(0, -1);
      }
      return {
        status: 'missing',
        message: 'Tệp hoặc thư mục này không còn ở vị trí cũ.',
        share: shown,
        shareLabel,
        nearestFolder: ancestor.join('/'),
      };
    } catch (error) {
      if (error instanceof SharedNasUnavailableError) return { status: 'unavailable', message: error.message };
      throw error;
    }
  }

  /** Tìm tệp, thư mục theo tên trong `path` và mọi thư mục con (như ô tìm kiếm của Windows). */
  async search(actor: SharedActor, share: string, pathValue: unknown, queryValue: unknown): Promise<SharedNasSearchResult> {
    const path = normalizeNasPath(pathValue);
    const scope = await this.resolve(actor, share, 'read', [path]);
    const query = typeof queryValue === 'string' ? queryValue.trim().replace(/\s+/g, ' ') : '';
    if (query.length < SEARCH_MIN_LENGTH) throw new SharedValidationError(`Gõ ít nhất ${SEARCH_MIN_LENGTH} ký tự để tìm.`);
    if (query.length > SEARCH_MAX_LENGTH) throw new SharedValidationError(`Từ khoá tìm kiếm tối đa ${SEARCH_MAX_LENGTH} ký tự.`);
    // Gốc `homes` với người chỉ được vào thư mục của mình: chỉ tìm trong thư mục đó.
    const folder = scope.ownOnly ? scope.homeFolder : path;
    if (folder === undefined) return { share, path, query, entries: [], truncated: false };
    const prefix = `${scope.root}/`;
    const result = await this.gateway.search(scope.credentials, scopedPath(scope, folder), query, { limit: SEARCH_LIMIT });
    const within = `${scopedPath(scope, folder)}/`;
    const confined = share === HOME || scope.owner || scope.ownOnly;
    const entries = result.entries
      // Thư mục cá nhân: bỏ mọi kết quả NAS trả nằm ngoài thư mục đang tìm, không đoán.
      .filter((entry) => !confined || entry.path.startsWith(within))
      .map((entry) => ({
        name: entry.name,
        path: entry.path.startsWith(prefix) ? entry.path.slice(prefix.length) : entry.path.replace(/^\/+/, ''),
        isDir: entry.isDir,
        sizeBytes: entry.sizeBytes,
        modifiedAt: entry.modifiedAt,
      }))
      // Mục hệ thống (thư mục chỉ mục, ảnh chụp nhanh) nằm ở bất kỳ cấp nào cũng không hiện.
      .filter((entry) => !entry.path.split('/').some(hiddenNasEntry));
    return { share, path, query, entries, truncated: !result.complete };
  }

  async download(actor: SharedActor, share: string, pathValue: unknown, mode: SharedDownloadMode = 'download'): Promise<SharedDownloadTicket> {
    if (mode !== 'preview' && !actor.isTenantAdmin && actor.canDownloadDocuments !== true) {
      throw new SharedForbiddenError('Bạn không có quyền tải xuống tài liệu.');
    }
    const path = normalizeNasPath(pathValue);
    if (!path) throw new SharedValidationError('Chọn một tệp để tải.');
    const scope = await this.resolve(actor, share, 'read', [path]);
    const fileName = path.split('/').pop()!;
    const previewType = PREVIEW_TYPES[fileName.split('.').pop()?.toLowerCase() ?? ''];
    const inline = mode === 'preview';
    if (inline && !previewType) throw new SharedValidationError('Định dạng này chưa xem trước được, hãy tải xuống để mở.');
    await this.store.nas.log(actor.tenantId, actor.userId, { ...this.logTarget(scope, share, path), action: inline ? 'view' : 'download' });
    return {
      downloadUrl: this.tickets.nasDownloadUrl({
        tenantId: actor.tenantId,
        fullPath: scopedPath(scope, path),
        fileName,
        inline,
        contentType: previewType,
      }),
      expiresInSeconds: SHARED_PRESIGNED_URL_TTL_SECONDS,
      fileName,
      contentType: previewType ?? 'application/octet-stream',
    };
  }

  async uploadTicket(actor: SharedActor, share: string, input: CreateSharedNasUploadRequest): Promise<SharedNasUploadTicket> {
    const folder = normalizeNasPath(input?.path);
    const scope = await this.resolve(actor, share, 'write', [folder]);
    const fileName = nasEntryName(input?.fileName, 'Tên tệp');
    const sizeBytes = Number(input?.sizeBytes);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) throw new SharedValidationError('Dung lượng tệp không hợp lệ.');
    if (sizeBytes > SHARED_NAS_MAX_UPLOAD_BYTES) throw new SharedValidationError('Tệp tải lên qua ERP tối đa 5 GB; tệp lớn hơn chép thẳng vào NAS.');
    await this.store.nas.log(actor.tenantId, actor.userId, {
      ...this.logTarget(scope, share, folder ? `${folder}/${fileName}` : fileName),
      action: 'upload',
      detail: `${sizeBytes} byte`,
    });
    return {
      uploadUrl: this.tickets.nasUploadUrl({ tenantId: actor.tenantId, folderFullPath: scopedPath(scope, folder), fileName, sizeBytes }),
      expiresInSeconds: SHARED_PRESIGNED_URL_TTL_SECONDS,
    };
  }

  async createFolder(actor: SharedActor, share: string, input: { path?: unknown; name?: unknown }): Promise<void> {
    const parent = normalizeNasPath(input?.path);
    const scope = await this.resolve(actor, share, 'write', [parent]);
    const name = nasEntryName(input?.name, 'Tên thư mục');
    await this.gateway.createFolder(scope.credentials, scopedPath(scope, parent), name);
    await this.store.nas.log(actor.tenantId, actor.userId, { ...this.logTarget(scope, share, parent ? `${parent}/${name}` : name), action: 'create_folder' });
  }

  async rename(actor: SharedActor, share: string, input: { path?: unknown; name?: unknown }): Promise<void> {
    const path = normalizeNasPath(input?.path);
    if (!path) throw new SharedValidationError('Không đổi tên được thư mục chia sẻ từ ERP.');
    const scope = await this.resolve(actor, share, 'write', [path]);
    this.keepHomeFolder(scope, [path]);
    const name = nasEntryName(input?.name, 'Tên mới');
    await this.gateway.rename(scope.credentials, scopedPath(scope, path), name);
    await this.store.nas.log(actor.tenantId, actor.userId, { ...this.logTarget(scope, share, path), action: 'rename', detail: name });
  }

  /**
   * Chuyển tệp, thư mục (kéo thả trong Kho NAS) vào thư mục khác của cùng thư mục chia sẻ.
   * Không chuyển được thư mục vào chính nó hay thư mục con của nó; mục đã nằm sẵn ở đích thì bỏ qua.
   */
  async move(actor: SharedActor, share: string, input: { paths?: unknown; to?: unknown }): Promise<{ moved: number }> {
    const destination = normalizeNasPath(input?.to);
    const raw = Array.isArray(input?.paths) ? input.paths : [];
    if (raw.length === 0 || raw.length > 200) throw new SharedValidationError('Chọn từ 1 đến 200 mục để chuyển.');
    const paths = [...new Set(raw.map((value) => normalizeNasPath(value)))];
    if (paths.some((path) => !path)) throw new SharedValidationError('Không chuyển được thư mục chia sẻ.');
    // Kiểm quyền trên MỌI nguồn và đích: không kéo được tệp từ thư mục người khác vào, hay từ thư mục mình ra ngoài.
    const scope = await this.resolve(actor, share, 'write', [...paths, destination]);
    this.keepHomeFolder(scope, paths);
    for (const path of paths) {
      if (destination === path || destination.startsWith(`${path}/`)) {
        throw new SharedValidationError('Không chuyển được thư mục vào chính nó hay thư mục con của nó.');
      }
    }
    const parentOf = (path: string) => path.split('/').slice(0, -1).join('/');
    const moving = paths.filter((path) => parentOf(path) !== destination);
    if (moving.length === 0) return { moved: 0 };
    await this.gateway.move(
      scope.credentials,
      moving.map((path) => scopedPath(scope, path)),
      scopedPath(scope, destination),
    );
    const to = this.logTarget(scope, share, destination).path;
    for (const path of moving) {
      await this.store.nas.log(actor.tenantId, actor.userId, { ...this.logTarget(scope, share, path), action: 'move', detail: to || '/' });
    }
    return { moved: moving.length };
  }

  async remove(actor: SharedActor, share: string, input: { path?: unknown }): Promise<void> {
    const path = normalizeNasPath(input?.path);
    if (!path) throw new SharedValidationError('Không xoá được thư mục chia sẻ từ ERP.');
    const scope = await this.resolve(actor, share, 'write', [path]);
    if (!this.canDelete(actor, scope)) throw new SharedForbiddenError('Bạn không có quyền xoá trên Kho NAS.');
    this.keepHomeFolder(scope, [path]);
    await this.gateway.remove(scope.credentials, scopedPath(scope, path));
    await this.store.nas.log(actor.tenantId, actor.userId, { ...this.logTarget(scope, share, path), action: 'delete' });
  }

  /* ------------------------------------------- route chuyển tiếp (phiếu đã ký) */

  async openDownload(tenantId: string, fullPath: string, range?: string, signal?: AbortSignal): Promise<NasFileStream> {
    const connection = await this.enabledConnection(tenantId);
    return this.gateway.download(this.decrypt(connection), fullPath, { range, signal });
  }

  async acceptUpload(tenantId: string, folderFullPath: string, fileName: string, body: Readable, sizeBytes: number, signal?: AbortSignal): Promise<void> {
    const connection = await this.enabledConnection(tenantId);
    await this.gateway.upload(this.decrypt(connection), folderFullPath, fileName, body, sizeBytes, { overwrite: false, signal });
  }

  /* ------------------------------------------------------------ nội bộ */

  private async runSync(tenantId: string): Promise<SharedNasSyncResult> {
    const connection = await this.enabledConnection(tenantId);
    try {
      // `home` là thư mục chia sẻ ảo của DSM, không có bảng quyền riêng (DSM trả mã 402): không hỏi.
      const snapshot = await this.gateway.directory(
        this.decrypt(connection),
        connection.shares.map((share) => share.name).filter((name) => name !== HOME),
      );
      const [existing, people] = await Promise.all([this.store.nas.accounts(tenantId), this.store.people.list(tenantId)]);
      const personIds = new Set(people.map((person) => person.id));
      const manual = new Map(existing.filter((account) => account.linkSource === 'manual').map((account) => [account.name, account]));
      const takenByManual = new Set([...manual.values()].map((account) => account.erpUserId).filter((id): id is string => Boolean(id)));
      const proposals = suggestLinks(
        snapshot.accounts.filter((account) => !manual.has(account.name)),
        people.filter((person) => person.active && !takenByManual.has(person.id)).map((person) => ({ userId: person.id, name: person.name, email: person.email })),
      );
      const accounts: NasAccountRecord[] = snapshot.accounts.map((account) => {
        const kept = manual.get(account.name);
        if (kept) {
          return { ...account, erpUserId: kept.erpUserId && personIds.has(kept.erpUserId) ? kept.erpUserId : undefined, linkSource: 'manual' as const };
        }
        const proposed = proposals.get(account.name);
        return { ...account, erpUserId: proposed, linkSource: proposed ? ('auto' as const) : ('none' as const) };
      });
      await this.store.nas.replaceDirectory(tenantId, {
        accounts,
        groups: snapshot.groups,
        rules: snapshot.permissions.map((rule) => ({ ...rule })),
      });
      const linked = accounts.filter((account) => account.erpUserId).length;
      const message = `Đã đồng bộ ${accounts.length} tài khoản, ${snapshot.groups.length} nhóm, quyền của ${connection.shares.length} thư mục; ${linked} tài khoản đã ghép nhân sự.`;
      await this.store.nas.recordSync(tenantId, { ok: true, message });
      return { at: new Date(this.now()).toISOString(), ok: true, message, accounts: accounts.length, groups: snapshot.groups.length, linked };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.store.nas.recordSync(tenantId, { ok: false, message }).catch(() => undefined);
      throw error;
    }
  }

  private refreshIfStale(tenantId: string, connection: NasConnectionRow): void {
    const last = connection.lastSyncAt ? Date.parse(connection.lastSyncAt) : 0;
    if (this.now() - last < connection.syncMinutes * 60_000 || this.syncing.has(tenantId)) return;
    void this.syncTenant(tenantId).catch((error) =>
      this.logger.warn(`Đồng bộ NAS định kỳ của tenant ${tenantId} hỏng: ${error instanceof Error ? error.message : String(error)}`),
    );
  }

  /** Kiểm quyền của người xem trên `share` cho các đường dẫn `paths` (đã chuẩn hoá) rồi trả phạm vi thao tác. */
  private async resolve(actor: SharedActor, share: string, need: 'read' | 'write', paths: readonly string[] = ['']): Promise<NasScope> {
    const connection = await this.enabledConnection(actor.tenantId);
    this.mappedShare(connection, share);
    const account = await this.store.nas.accountForUser(actor.tenantId, actor.userId);
    if (!account) throw new SharedForbiddenError(UNLINKED_MESSAGE);
    return this.scopeFor(actor, connection, account, await this.store.nas.rules(actor.tenantId), share, need, paths);
  }

  /**
   * Luật như DSM. Thư mục chia sẻ thường: quyền đồng bộ từ NAS. `home`: thư mục cá nhân của người xem, quyền như chủ.
   * `homes`: ai được DSM cấp Đọc/Ghi cả thư mục chia sẻ thì duyệt hết; còn lại chỉ đường dẫn nằm trong ĐÚNG thư mục của mình
   * (so khớp chính xác tên thư mục trên NAS), quyền như chủ; người có Chỉ đọc cả `homes` vẫn đọc được thư mục người khác.
   * Quản trị ERP không có thêm quyền gì ở đây: chỉ tài khoản NAS ghép với họ quyết định.
   */
  private async scopeFor(
    actor: SharedActor,
    connection: NasConnectionRow,
    account: NasAccountRecord,
    rules: readonly NasRuleRecord[],
    share: string,
    need: 'read' | 'write',
    paths: readonly string[],
  ): Promise<NasScope> {
    const credentials = this.decrypt(connection);
    if (share === HOME) {
      if (!this.homeAllowed(account, rules)) throw new SharedForbiddenError(`Tài khoản NAS ${account.name} không được vào thư mục cá nhân trên NAS.`);
      const folder = await this.homeFolder(actor.tenantId, credentials, account);
      if (!folder) throw new SharedNasNotFoundError(NO_HOME_MESSAGE);
      return this.grant(actor, need, account, share, { credentials, access: 'write', root: nasFullPath(HOMES, folder), homeFolder: folder, owner: true, ownOnly: false });
    }
    const { access } = nasAccess(account, rules, share);
    if (share === HOMES && access !== 'write' && this.homeAllowed(account, rules)) {
      const own = account.name.toLowerCase();
      if (paths.length > 0 && paths.every((path) => path !== '' && nasFirstSegment(path).toLowerCase() === own)) {
        const folder = await this.homeFolder(actor.tenantId, credentials, account);
        // Khớp chính xác tên thư mục trên NAS (hệ tệp phân biệt hoa thường): "THUY" không phải thư mục của "thuy".
        if (folder && paths.every((path) => nasFirstSegment(path) === folder)) {
          return this.grant(actor, need, account, share, { credentials, access: 'write', root: nasFullPath(HOMES, ''), homeFolder: folder, owner: true, ownOnly: false });
        }
      }
      if (access === 'none' && need === 'read' && paths.every((path) => path === '')) {
        const folder = await this.homeFolder(actor.tenantId, credentials, account);
        return { credentials, access: 'read', canWrite: false, root: nasFullPath(HOMES, ''), homeFolder: folder, owner: false, ownOnly: true };
      }
      if (access === 'none') throw new SharedForbiddenError(`Trong ${share} bạn chỉ vào được thư mục cá nhân của mình.`);
    }
    if (access === 'none') throw new SharedForbiddenError(`Tài khoản NAS ${account.name} không có quyền vào thư mục ${share}.`);
    return this.grant(actor, need, account, share, { credentials, access, root: nasFullPath(share, ''), owner: false, ownOnly: false });
  }

  /** Áp trần quyền ghi của ERP; thao tác ghi mà không được ghi thì báo lý do. */
  private grant(
    actor: SharedActor,
    need: 'read' | 'write',
    account: NasAccountRecord,
    share: string,
    scope: Omit<NasScope, 'canWrite'>,
  ): NasScope {
    const canWrite = scope.access === 'write' && this.erpCanWrite(actor);
    if (need === 'write' && !canWrite) {
      throw new SharedForbiddenError(
        scope.access === 'write'
          ? 'NAS cho bạn ghi nhưng tài khoản ERP chưa có quyền ghi tài liệu công ty.'
          : `Tài khoản NAS ${account.name} chỉ có quyền đọc thư mục ${share}.`,
      );
    }
    return { ...scope, canWrite };
  }

  /** Xoá: cần quyền ghi; trong thư mục cá nhân của mình thì xoá như chủ, nơi khác cần quyền xoá trên Kho NAS của ERP. */
  private canDelete(actor: SharedActor, scope: NasScope): boolean {
    return scope.canWrite && (scope.owner || actor.isTenantAdmin || actor.canDeleteNas === true);
  }

  /** Chính thư mục cá nhân (trong `homes`) không đổi tên, xoá, chuyển được từ ERP: DSM quản lý nó theo tài khoản. */
  private keepHomeFolder(scope: NasScope, paths: readonly string[]): void {
    if (scope.owner && scope.root === nasFullPath(HOMES, '') && paths.some((path) => path === scope.homeFolder)) {
      throw new SharedValidationError('Không đổi tên, xoá hay chuyển được thư mục cá nhân.');
    }
  }

  /** Nhật ký ghi vị trí thật trên NAS: "Thư mục của tôi" ghi thành `homes/<thư mục>/…`. */
  private logTarget(scope: NasScope, share: string, path: string): { share: string; path: string } {
    if (share === HOME && scope.homeFolder) return { share: HOMES, path: path ? `${scope.homeFolder}/${path}` : scope.homeFolder };
    return { share, path };
  }

  /** Thư mục cá nhân dùng được: tài khoản không bị khoá, không bị đặt Không truy cập trên `homes`. */
  private homeAllowed(account: NasAccountRecord, rules: readonly NasRuleRecord[]): boolean {
    return !account.disabled && !nasDenied(account, rules, HOMES);
  }

  private homeMapped(connection: NasConnectionRow): boolean {
    return connection.shares.some((share) => share.name === HOMES || share.name === HOME);
  }

  private homeLabel(connection: NasConnectionRow): string {
    return connection.shares.find((share) => share.name === HOME)?.label || SHARED_NAS_HOME_LABEL;
  }

  /**
   * Tên thật của thư mục cá nhân trong `homes` (DSM đặt theo tên tài khoản). Hỏi đúng tên trước; không có thì duyệt `homes`
   * tìm thư mục trùng tên không phân biệt hoa thường (tài khoản "ThuyPTD" có thể có thư mục "thuyptd"). Chưa có thì `undefined`.
   */
  private async homeFolder(tenantId: string, credentials: NasCredentials, account: NasAccountRecord): Promise<string | undefined> {
    const name = nasHomeFolderName(account.name);
    if (!name) return undefined;
    const key = `${tenantId}|${name.toLowerCase()}`;
    const cached = this.homes.get(key);
    if (cached && this.now() - cached.at < HOME_CACHE_MS) return cached.folder;
    const matches = (candidate: string | undefined) =>
      candidate !== undefined && candidate.toLowerCase() === name.toLowerCase() && nasHomeFolderName(candidate) === candidate;
    const direct = await this.infoOrUndefined(credentials, nasFullPath(HOMES, name));
    let folder = direct?.isDir && matches(direct.name) ? direct.name : undefined;
    for (let page = 0, offset = 0; !folder && page < HOME_SCAN_PAGES; page += 1) {
      const result = await this.gateway.list(credentials, nasFullPath(HOMES, ''), { offset, limit: LIST_LIMIT_MAX });
      folder = result.entries.find((entry) => entry.isDir && matches(entry.name))?.name;
      offset += result.entries.length;
      if (result.entries.length === 0 || offset >= result.total) break;
    }
    if (folder) this.homes.set(key, { folder, at: this.now() });
    else this.homes.delete(key);
    return folder;
  }

  /** `gateway.info`; NAS báo "không thấy" bằng lỗi thì cũng coi là không có. */
  private async infoOrUndefined(credentials: NasCredentials, fullPath: string) {
    try {
      return await this.gateway.info(credentials, fullPath);
    } catch (error) {
      if (error instanceof SharedNasNotFoundError) return undefined;
      throw error;
    }
  }

  private erpCanWrite(actor: SharedActor): boolean {
    return actor.canWriteDocuments || isSharedManager(actor);
  }

  private async enabledConnection(tenantId: string): Promise<NasConnectionRow> {
    const connection = await this.store.nas.connection(tenantId);
    if (!connection?.enabled) throw new SharedNasNotFoundError('Kho NAS chưa được bật.');
    return connection;
  }

  /** Cấu hình thư mục chia sẻ được ánh xạ; `home` (Thư mục của tôi) có khi `home` hay `homes` được ánh xạ. */
  private findShare(connection: NasConnectionRow, share: string): SharedNasShareConfig | undefined {
    const found = connection.shares.find((item) => item.name === share);
    if (found) return found;
    return share === HOME && this.homeMapped(connection) ? { name: HOME, label: this.homeLabel(connection) } : undefined;
  }

  private mappedShare(connection: NasConnectionRow, share: string): SharedNasShareConfig {
    const found = this.findShare(connection, share);
    if (!found) throw new SharedNasNotFoundError(`Thư mục ${share} không nằm trong các thư mục NAS được ánh xạ.`);
    return found;
  }

  private decrypt(connection: NasConnectionRow): NasCredentials {
    let password: string;
    try {
      password = this.secrets.decryptSecret(connection.secretCiphertext);
    } catch {
      throw new SharedStorageUnavailableError('Không giải mã được mật khẩu NAS. Quản trị tenant nhập lại mật khẩu trong Kết nối NAS.');
    }
    return { provider: connection.provider, baseUrl: connection.baseUrl, username: connection.username, password };
  }

  private requireAdmin(actor: SharedActor): void {
    if (!actor.isTenantAdmin && actor.canConfigureStorage !== true) throw new SharedForbiddenError('Chỉ quản trị tenant được thay đổi kết nối NAS.');
  }

  /** Thông tin đăng nhập từ form; mật khẩu trống thì dùng mật khẩu đã lưu. */
  private async credentialsFrom(
    input: Partial<SaveSharedNasConnectionRequest> | undefined,
    current: NasConnectionRow | undefined,
  ): Promise<NasCredentials> {
    if (!this.secrets.available) {
      throw new SharedStorageUnavailableError('Máy chủ chưa bật khoá mã hoá (SHARED_STORAGE_SECRET_KEY). Liên hệ quản trị nền tảng.');
    }
    const provider = (input?.provider ?? current?.provider ?? 'synology') as SharedNasProvider;
    if (!SHARED_NAS_PROVIDERS.includes(provider)) throw new SharedValidationError('Loại NAS chưa được hỗ trợ.');
    const baseUrl = (typeof input?.baseUrl === 'string' ? input.baseUrl : (current?.baseUrl ?? '')).trim().replace(/\/+$/, '');
    if (!baseUrl) throw new SharedValidationError('Nhập địa chỉ NAS (ví dụ http://100.64.10.20:5000).');
    if (baseUrl.length > 500) throw new SharedValidationError('Địa chỉ NAS dài quá 500 ký tự.');
    const problem = await this.secrets.checkEndpoint(baseUrl);
    if (problem) throw new SharedValidationError(problem.replace('Địa chỉ kho', 'Địa chỉ NAS'));
    const username = (typeof input?.username === 'string' ? input.username : (current?.username ?? '')).trim();
    if (!username || username.length > 255) throw new SharedValidationError('Nhập tài khoản NAS.');
    const typed = typeof input?.password === 'string' ? input.password : '';
    let password = typed;
    if (!password) {
      if (!current?.secretCiphertext || current.username !== username || current.baseUrl !== baseUrl) {
        throw new SharedValidationError('Nhập mật khẩu tài khoản NAS.');
      }
      password = this.decrypt(current).password;
    }
    return { provider, baseUrl, username, password };
  }
}

function parseShares(value: unknown): SharedNasShareConfig[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const shares: SharedNasShareConfig[] = [];
  for (const item of value as { name?: unknown; label?: unknown }[]) {
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!name || name.includes('/') || name.length > 255 || seen.has(name)) continue;
    seen.add(name);
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, 120) : '';
    shares.push(label ? { name, label } : { name });
  }
  return shares;
}
