import { randomUUID } from 'node:crypto';
import { isTenantAdmin, tenantActionHeld, type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import {
  MAIL_ABSOLUTE_MAX_ATTACHMENT_MB,
  MAIL_ACCOUNT_COLORS,
  isMailColor,
  mailDomainOf,
  mailSettingsProblem as settingsProblem,
  MAIL_MAX_ATTACHMENT_FILES,
  MAIL_MAX_RECIPIENTS,
  MAIL_MAX_SIGNATURE,
  MAIL_MAX_SUBJECT,
  MAIL_PAGE_SIZE,
  isMailAddress,
  mailSettingsProblem,
  splitMailAddresses,
  type ComposeMailRequest,
  type ConnectMailAccountRequest,
  type MailAccountInfo,
  type MailAccountServerOverride,
  type MailDraftResult,
  type MailCategoryRequest,
  type MailFlagRequest,
  type MailFolderRequest,
  type MailFolder,
  type MailListFilter,
  type MailListResult,
  type MailMessageDetail,
  type MailMoveRequest,
  type MailNotReady,
  type MailSearchScope,
  type MailSendResult,
  type MailServerSettings,
  type MailSettingsTestResult,
  type MailStatus,
  type SaveMailServerSettingsRequest,
  type UpdateMailProfileRequest,
} from '@enterprise-platform/contracts-mail';
import type { Transporter } from 'nodemailer';
import { simpleParser } from 'mailparser';
import {
  MailFailure,
  explainMailError,
  mailForbidden,
  mailInvalid,
  mailNotFound,
  mailNotReady,
} from './mail-errors.js';
import { MailHostBlocked, MailHostPolicy } from './mail-host-policy.js';
import { buildIcs } from './mail-ics.js';
import {
  addKeyword,
  appendMessage,
  deleteDraft,
  downloadAttachment,
  fetchSource,
  findFolder,
  folderStatus,
  listFolders,
  listMessages,
  moveMessages,
  readMessage,
  setCategory,
  createFolder,
  renameFolder,
  deleteFolder,
  replyHeaders,
  setFlags,
  type DownloadedAttachment,
} from './mail-imap.js';
import { ImapSessions, createImapClient, type ImapConnection } from './mail-imap-sessions.js';
import { probeImap, probeSmtp } from './mail-probe.js';
import { MailSecrets } from './mail-secrets.js';
import { buildMessage, createSmtpTransport, sendRaw, singleLine, type OutgoingAttachment, type SmtpConnection } from './mail-smtp.js';
import { MailStore, type MailAccountRow, type MailDatabases, type MailStorePort, type ProfilePatch } from './mail-store.js';

export interface MailServiceOptions {
  readonly sessions?: ImapSessions;
  readonly policy?: MailHostPolicy;
  /** `null` là chưa có khoá (Mail báo chưa sẵn sàng); bỏ trống thì đọc từ biến môi trường. */
  readonly secrets?: MailSecrets | null;
  readonly smtpTransport?: (connection: SmtpConnection) => Transporter;
  readonly now?: () => number;
  /** Số thư gửi tối đa mỗi người mỗi giờ (chống spam khi tài khoản bị lợi dụng). */
  readonly sendPerHour?: number;
  /** Thay kho dữ liệu (test). */
  readonly store?: MailStorePort;
}

export interface UploadedFile {
  readonly originalname: string;
  readonly mimetype: string;
  readonly buffer: Buffer;
  readonly size: number;
}

interface MailContext {
  readonly key: string;
  readonly owner: string;
  readonly settings: MailServerSettings;
  readonly account: MailAccountRow;
  readonly imap: ImapConnection;
  readonly smtp: () => Promise<SmtpConnection>;
}

interface NormalizedCompose {
  readonly accountId?: string;
  readonly to: string[];
  readonly cc: string[];
  readonly bcc: string[];
  readonly subject: string;
  readonly html: string;
  readonly priority?: 'high' | 'low';
  readonly readReceipt?: boolean;
  readonly meeting?: { summary: string; start: string; end: string; location: string };
  readonly replyTo?: ComposeMailRequest['replyTo'];
  readonly forwardOf?: ComposeMailRequest['forwardOf'];
  readonly replaceDraft?: ComposeMailRequest['replaceDraft'];
}

interface ServerView {
  readonly imap: { host: string; port: number; security: 'ssl' | 'starttls' };
  readonly smtp: { host: string; port: number; security: 'ssl' | 'starttls' };
  readonly tlsServername: string;
  readonly allowInvalidCertificate: boolean;
}

const NO_ACCOUNT = 'Bạn chưa nối hộp thư. Nhập mật khẩu hộp thư của bạn ở phần Tài khoản.';

function held(principal: Pick<TenantUserPrincipal, 'permissions' | 'roles'>, action: string): boolean {
  const permissions = principal.permissions ?? [];
  return isTenantAdmin(principal.roles) || permissions.includes('tenant.manage') || tenantActionHeld(permissions, action);
}

function toInfo(row: MailAccountRow): MailAccountInfo {
  return {
    id: row.id,
    email: row.email,
    username: row.username,
    displayName: row.displayName,
    signature: row.signature,
    color: row.color,
    isDefault: row.isDefault,
    sortOrder: row.sortOrder,
    notify: row.notify,
    customServer: row.serverOverride !== null,
    status: row.status,
    lastError: row.lastError,
    lastCheckedAt: row.lastCheckedAt,
  };
}

/** Hộp thư được chọn: theo mã, không có mã thì hộp mặc định (hoặc hộp đầu tiên). */
function pickAccount(accounts: readonly MailAccountRow[], accountId: string | undefined): MailAccountRow | undefined {
  if (accountId) return accounts.find((account) => account.id === accountId);
  return accounts.find((account) => account.isDefault) ?? accounts[0];
}

const isFolderPath = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 500;

/**
 * Mail: đọc và gửi thư của CHÍNH người dùng qua IMAP/SMTP của nhà cung cấp mail hosting. Mọi thao tác chạy bằng mật khẩu hộp thư
 * của người đó (mã hoá trong DB); quản trị chỉ cấu hình máy chủ, không có đường nào đọc thư người khác. ERP không lưu thư.
 */
export class MailService {
  private readonly store: MailStorePort;
  private readonly sessions: ImapSessions;
  private readonly policy: MailHostPolicy;
  private readonly secrets: MailSecrets | undefined;
  private readonly smtpTransport: (connection: SmtpConnection) => Transporter;
  private readonly now: () => number;
  private readonly sendPerHour: number;
  private readonly settingsCache = new Map<string, { value: MailServerSettings; expires: number }>();
  private readonly addressCache = new Map<string, { ip: string; expires: number }>();
  private readonly sendLog = new Map<string, number[]>();
  private readonly touched = new Map<string, number>();

  constructor(databases: MailDatabases, options: MailServiceOptions = {}) {
    this.store = options.store ?? new MailStore(databases);
    this.sessions = options.sessions ?? new ImapSessions();
    this.policy = options.policy ?? new MailHostPolicy();
    this.secrets = options.secrets === null ? undefined : (options.secrets ?? MailSecrets.fromEnv());
    this.smtpTransport = options.smtpTransport ?? createSmtpTransport;
    this.now = options.now ?? Date.now;
    this.sendPerHour = options.sendPerHour ?? Number(process.env.MAIL_SEND_PER_HOUR ?? 60);
  }

  get imapSessions(): ImapSessions {
    return this.sessions;
  }

  // ---------------------------------------------------------------- trạng thái, cấu hình

  async status(principal: TenantUserPrincipal): Promise<MailStatus> {
    const canUse = held(principal, 'mail.use');
    const canConfigure = held(principal, 'mail.settings');
    if (!canUse && !canConfigure) throw mailForbidden('Bạn chưa được dùng Mail. Liên hệ quản trị để được cấp quyền.');
    const base = {
      capabilities: { canUse: canUse || canConfigure, canConfigure },
      limits: { maxAttachmentMb: 20, maxRecipients: MAIL_MAX_RECIPIENTS, pageSize: MAIL_PAGE_SIZE, maxAccounts: 10, allowServerOverride: false },
    };
    let settings: MailServerSettings;
    let accounts: MailAccountRow[] = [];
    try {
      settings = await this.settings(principal.tenantId);
      accounts = await this.store.accounts(principal.tenantId, principal.userId);
    } catch (error) {
      if (error instanceof MailFailure && error.code === 'MAIL_NOT_READY') {
        return { ...base, notReady: 'schema', notReadyMessage: error.message, accounts: [], emailDomain: '', usernameMode: 'email', suggestedEmail: '', suggestedName: principal.displayName };
      }
      throw error;
    }
    const notReady = this.notReady(settings);
    return {
      ...base,
      limits: { ...base.limits, maxAttachmentMb: settings.maxAttachmentMb, maxAccounts: settings.maxAccountsPerUser, allowServerOverride: settings.allowServerOverride },
      notReady: notReady?.kind ?? null,
      notReadyMessage: notReady?.message ?? '',
      accounts: accounts.map(toInfo),
      emailDomain: settings.emailDomain,
      usernameMode: settings.usernameMode,
      suggestedEmail: !settings.emailDomain || mailDomainOf(principal.email) === settings.emailDomain ? principal.email : '',
      suggestedName: principal.displayName,
    };
  }

  private notReady(settings: MailServerSettings): { kind: MailNotReady; message: string } | null {
    if (!this.secrets) return { kind: 'key', message: 'Máy chủ chưa có khoá mã hoá hộp thư (MAIL_SECRET_KEY). Liên hệ quản trị nền tảng.' };
    if (!settings.configured) return { kind: 'server', message: 'Công ty chưa cấu hình máy chủ Mail. Liên hệ quản trị.' };
    if (!settings.enabled) return { kind: 'disabled', message: 'Quản trị đã tạm tắt Mail.' };
    return null;
  }

  private async settings(tenantId: string): Promise<MailServerSettings> {
    const cached = this.settingsCache.get(tenantId);
    if (cached && cached.expires > this.now()) return cached.value;
    const value = await this.store.settings(tenantId);
    this.settingsCache.set(tenantId, { value, expires: this.now() + 15_000 });
    return value;
  }

  async getSettings(principal: TenantUserPrincipal): Promise<MailServerSettings> {
    this.requireConfigure(principal);
    this.settingsCache.delete(principal.tenantId);
    return this.store.settings(principal.tenantId);
  }

  async saveSettings(principal: TenantUserPrincipal, input: unknown): Promise<MailServerSettings> {
    this.requireConfigure(principal);
    const settings = await this.normalizeSettings(input);
    const saved = await this.store.saveSettings(principal.tenantId, principal.userId, settings);
    this.settingsCache.delete(principal.tenantId);
    return saved;
  }

  async testSettings(principal: TenantUserPrincipal, input: unknown): Promise<MailSettingsTestResult> {
    this.requireConfigure(principal);
    const settings = await this.normalizeSettings(input);
    const servername = settings.tlsServername || undefined;
    const part = async (where: 'IMAP' | 'SMTP') => {
      const endpoint = where === 'IMAP' ? settings.imap : settings.smtp;
      try {
        const host = await this.address(endpoint.host);
        const base = { host, port: endpoint.port, security: endpoint.security, servername: servername ?? endpoint.host, allowInvalidCertificate: settings.allowInvalidCertificate };
        const message = where === 'IMAP' ? await probeImap(base) : await probeSmtp({ ...base, clientName: 'erp-mail' });
        return { ok: true, message };
      } catch (error) {
        return { ok: false, message: this.explain(error, where).message };
      }
    };
    const [imap, smtp] = await Promise.all([part('IMAP'), part('SMTP')]);
    return { imap, smtp };
  }

  private async normalizeSettings(input: unknown): Promise<SaveMailServerSettingsRequest> {
    if (!input || typeof input !== 'object') throw mailInvalid('Cấu hình không hợp lệ.');
    const value = input as Record<string, unknown>;
    const endpoint = (raw: unknown) => {
      const item = (raw ?? {}) as Record<string, unknown>;
      return {
        host: typeof item.host === 'string' ? item.host.trim().toLowerCase() : '',
        port: Number(item.port),
        security: item.security === 'starttls' ? ('starttls' as const) : item.security === 'ssl' ? ('ssl' as const) : ('' as never),
      };
    };
    const settings: SaveMailServerSettingsRequest = {
      enabled: value.enabled !== false,
      imap: endpoint(value.imap),
      smtp: endpoint(value.smtp),
      emailDomain: typeof value.emailDomain === 'string' ? value.emailDomain.trim().toLowerCase() : '',
      tlsServername: typeof value.tlsServername === 'string' ? value.tlsServername.trim().toLowerCase() : '',
      usernameMode: value.usernameMode === 'local' ? 'local' : 'email',
      allowInvalidCertificate: value.allowInvalidCertificate === true,
      maxAttachmentMb: Number(value.maxAttachmentMb ?? 20),
      maxAccountsPerUser: Number(value.maxAccountsPerUser ?? 10),
      allowServerOverride: value.allowServerOverride === true,
      saveSentCopy: value.saveSentCopy !== false,
    };
    const problem = mailSettingsProblem(settings);
    if (problem) throw mailInvalid(problem);
    for (const host of new Set([settings.imap.host, settings.smtp.host])) {
      try {
        await this.address(host);
      } catch (error) {
        throw mailInvalid(error instanceof MailHostBlocked ? error.message : `Không phân giải được máy chủ ${host}.`);
      }
    }
    return settings;
  }

  private requireConfigure(principal: TenantUserPrincipal): void {
    if (!held(principal, 'mail.settings')) throw mailForbidden('Chỉ người được cấp quyền cấu hình Mail mới làm được việc này.');
  }

  private requireUse(principal: TenantUserPrincipal): void {
    if (!held(principal, 'mail.use')) throw mailForbidden('Bạn chưa được dùng Mail. Liên hệ quản trị để được cấp quyền.');
  }

  /** IP đã kiểm của một máy chủ (nhớ 60 giây). */
  private async address(host: string): Promise<string> {
    const cached = this.addressCache.get(host);
    if (cached && cached.expires > this.now()) return cached.ip;
    const ip = await this.policy.resolve(host);
    this.addressCache.set(host, { ip, expires: this.now() + 60_000 });
    return ip;
  }

  private explain(error: unknown, where: 'IMAP' | 'SMTP'): MailFailure {
    if (error instanceof MailHostBlocked) return mailInvalid(error.message);
    return explainMailError(error, where);
  }

  // ---------------------------------------------------------------- tài khoản

  /**
   * Thêm hộp thư mới, hoặc (có `id`) đổi mật khẩu và thông tin đăng nhập của hộp thư đã có. Thử đăng nhập IMAP và SMTP đúng một lần
   * bằng kết nối riêng; sai thì dừng và báo, không lưu.
   */
  async connectAccount(principal: TenantUserPrincipal, input: unknown): Promise<MailAccountInfo> {
    this.requireUse(principal);
    const body = (input ?? {}) as Partial<ConnectMailAccountRequest>;
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!isMailAddress(email)) throw mailInvalid('Nhập địa chỉ email của hộp thư (ví dụ ten@congty.vn).');
    const settings = await this.settings(principal.tenantId);
    const notReady = this.notReady(settings);
    if (notReady) throw mailNotReady(notReady.message);
    const accounts = await this.store.accounts(principal.tenantId, principal.userId);
    const existing = body.id ? accounts.find((account) => account.id === body.id) : undefined;
    if (body.id && !existing) throw mailNotFound('Không tìm thấy hộp thư cần sửa.');
    if (!existing && accounts.length >= settings.maxAccountsPerUser) throw mailInvalid(`Mỗi người tối đa ${settings.maxAccountsPerUser} hộp thư.`);
    const override = settings.allowServerOverride ? this.normalizeOverride(body.serverOverride === undefined ? existing?.serverOverride : body.serverOverride) : null;
    const defaultUsername = settings.usernameMode === 'local' ? email.slice(0, email.lastIndexOf('@')) : email;
    const username = (typeof body.username === 'string' && body.username.trim() ? body.username.trim() : existing && existing.email === email ? existing.username : defaultUsername).slice(0, 254);
    const displayName = (typeof body.displayName === 'string' && body.displayName.trim() ? singleLine(body.displayName) : (existing?.displayName ?? principal.displayName)).slice(0, 200);
    const color = isMailColor(body.color) ? body.color : (existing?.color ?? MAIL_ACCOUNT_COLORS[accounts.length % MAIL_ACCOUNT_COLORS.length]!);
    const id = existing?.id ?? randomUUID();
    let password = typeof body.password === 'string' ? body.password : '';
    if (!password) {
      if (!existing) throw mailInvalid('Nhập mật khẩu hộp thư.');
      password = this.decrypt(existing);
    }
    if (password.length > 256) throw mailInvalid('Mật khẩu hộp thư quá dài.');
    const effective = this.effectiveServer(settings, override);
    const imap = await this.imapConnection(effective, username, password);
    const smtp = await this.smtpConnection(effective, username, password, email);
    try {
      const client = createImapClient(imap);
      client.on('error', () => undefined);
      await client.connect();
      await client.logout().catch(() => client.close());
    } catch (error) {
      throw this.explain(error, 'IMAP');
    }
    try {
      const transport = this.smtpTransport(smtp);
      try {
        await transport.verify();
      } finally {
        transport.close();
      }
    } catch (error) {
      const failure = this.explain(error, 'SMTP');
      throw new MailFailure(failure.code, `Nhận thư được nhưng gửi thư (SMTP) lỗi. ${failure.message}`, failure.getStatus());
    }
    const row = await this.store.saveAccount(principal.tenantId, {
      id,
      userId: principal.userId,
      email,
      username,
      passwordCipher: this.encrypt(password, id),
      displayName: displayName || email,
      color,
      serverOverride: override,
      maxAccounts: settings.maxAccountsPerUser,
    });
    this.sessions.invalidate(this.sessionKey(principal, id));
    return toInfo(row);
  }

  private normalizeOverride(raw: unknown): MailAccountServerOverride | null {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Record<string, unknown>;
    const endpoint = (item: unknown) => {
      const part = (item ?? {}) as Record<string, unknown>;
      return {
        host: typeof part.host === 'string' ? part.host.trim().toLowerCase() : '',
        port: Number(part.port),
        security: part.security === 'starttls' ? ('starttls' as const) : part.security === 'ssl' ? ('ssl' as const) : ('' as never),
      };
    };
    const override: MailAccountServerOverride = {
      imap: endpoint(value.imap),
      smtp: endpoint(value.smtp),
      tlsServername: typeof value.tlsServername === 'string' ? value.tlsServername.trim().toLowerCase() : '',
      allowInvalidCertificate: value.allowInvalidCertificate === true,
    };
    const problem = settingsProblem({
      enabled: true,
      ...override,
      emailDomain: '',
      usernameMode: 'email',
      maxAttachmentMb: 1,
      maxAccountsPerUser: 1,
      allowServerOverride: false,
      saveSentCopy: true,
    });
    if (problem) throw mailInvalid(problem);
    return override;
  }

  /** Cấu hình máy chủ áp cho một hộp thư: máy chủ riêng (nếu được phép) hoặc máy chủ chung của công ty. */
  private effectiveServer(settings: MailServerSettings, override: MailAccountServerOverride | null) {
    if (settings.allowServerOverride && override) return override;
    return { imap: settings.imap, smtp: settings.smtp, tlsServername: settings.tlsServername, allowInvalidCertificate: settings.allowInvalidCertificate };
  }

  /** Đổi tên, màu, chữ ký, mặc định, thông báo, thứ tự của một hộp thư (không đụng mật khẩu). */
  async updateProfile(principal: TenantUserPrincipal, accountId: string, input: unknown): Promise<MailAccountInfo> {
    this.requireUse(principal);
    const body = (input ?? {}) as Partial<UpdateMailProfileRequest>;
    const patch: ProfilePatch = {
      ...(typeof body.displayName === 'string' ? { displayName: singleLine(body.displayName).slice(0, 200) } : {}),
      ...(typeof body.signature === 'string' ? { signature: body.signature } : {}),
      ...(isMailColor(body.color) ? { color: body.color } : {}),
      ...(typeof body.isDefault === 'boolean' ? { isDefault: body.isDefault } : {}),
      ...(typeof body.notify === 'boolean' ? { notify: body.notify } : {}),
      ...(Number.isInteger(body.sortOrder) ? { sortOrder: Number(body.sortOrder) } : {}),
    };
    if (patch.signature !== undefined && patch.signature.length > MAIL_MAX_SIGNATURE) throw mailInvalid(`Chữ ký tối đa ${MAIL_MAX_SIGNATURE} ký tự.`);
    const row = await this.store.updateProfile(principal.tenantId, principal.userId, accountId, patch);
    if (!row) throw mailNotFound('Không tìm thấy hộp thư.');
    return toInfo(row);
  }

  /** Ngắt một hộp thư (xoá mật khẩu đã lưu); các hộp thư khác của người này không bị ảnh hưởng. */
  async disconnectAccount(principal: TenantUserPrincipal, accountId: string): Promise<void> {
    this.requireUse(principal);
    this.sessions.invalidate(this.sessionKey(principal, accountId));
    await this.store.deleteAccount(principal.tenantId, principal.userId, accountId);
  }

  private sessionKey(principal: TenantUserPrincipal, accountId: string): string {
    return `${principal.tenantId}:${principal.userId}:${accountId}`;
  }

  private encrypt(password: string, accountId: string): string {
    if (!this.secrets) throw mailNotReady('Máy chủ chưa có khoá mã hoá hộp thư (MAIL_SECRET_KEY). Liên hệ quản trị nền tảng.');
    return this.secrets.encrypt(password, accountId);
  }

  private decrypt(account: MailAccountRow): string {
    if (!this.secrets) throw mailNotReady('Máy chủ chưa có khoá mã hoá hộp thư (MAIL_SECRET_KEY). Liên hệ quản trị nền tảng.');
    try {
      return this.secrets.decrypt(account.passwordCipher, account.id);
    } catch {
      throw new MailFailure('MAIL_AUTH_FAILED', 'Không đọc được mật khẩu hộp thư đã lưu. Nhập lại mật khẩu ở Cài đặt Mail → Hộp thư.', 422);
    }
  }

  // ---------------------------------------------------------------- kết nối

  private async imapConnection(settings: ServerView, username: string, password: string): Promise<ImapConnection> {
    try {
      return {
        host: await this.address(settings.imap.host),
        port: settings.imap.port,
        security: settings.imap.security,
        servername: settings.tlsServername || settings.imap.host,
        allowInvalidCertificate: settings.allowInvalidCertificate,
        username,
        password,
      };
    } catch (error) {
      throw this.explain(error, 'IMAP');
    }
  }

  private async smtpConnection(settings: ServerView, username: string, password: string, email: string): Promise<SmtpConnection> {
    try {
      return {
        host: await this.address(settings.smtp.host),
        port: settings.smtp.port,
        security: settings.smtp.security,
        servername: settings.tlsServername || settings.smtp.host,
        allowInvalidCertificate: settings.allowInvalidCertificate,
        username,
        password,
        clientName: email.slice(email.lastIndexOf('@') + 1) || 'erp-mail',
      };
    } catch (error) {
      throw this.explain(error, 'SMTP');
    }
  }

  private async context(principal: TenantUserPrincipal, accountId?: string): Promise<MailContext> {
    this.requireUse(principal);
    const settings = await this.settings(principal.tenantId);
    const notReady = this.notReady(settings);
    if (notReady) throw mailNotReady(notReady.message);
    const accounts = await this.store.accounts(principal.tenantId, principal.userId);
    const account = pickAccount(accounts, accountId);
    if (!account) throw new MailFailure('MAIL_NO_ACCOUNT', accountId ? 'Không tìm thấy hộp thư này.' : NO_ACCOUNT, accountId ? 404 : 409);
    if (account.status === 'auth_failed') {
      throw new MailFailure('MAIL_AUTH_FAILED', `Mật khẩu hộp thư ${account.email} không còn đúng. Nhập lại mật khẩu ở Cài đặt Mail → Hộp thư (hệ thống đã dừng tự thử lại để tránh bị khoá tài khoản).`, 422);
    }
    let password: string;
    try {
      password = this.decrypt(account);
    } catch (error) {
      // Không giải mã được (khoá máy chủ đổi, dữ liệu hỏng): đánh dấu như sai mật khẩu để giao diện hiện dải "Nhập lại" và ngừng tự thử.
      if (error instanceof MailFailure && error.code === 'MAIL_AUTH_FAILED') {
        await this.store.markStatus(principal.tenantId, account.id, 'auth_failed', error.message);
      }
      throw error;
    }
    const server = this.effectiveServer(settings, account.serverOverride);
    const imap = await this.imapConnection(server, account.username, password);
    this.touch(principal, account.id);
    return {
      key: this.sessionKey(principal, account.id),
      owner: `${principal.tenantId}:${principal.userId}`,
      settings,
      account,
      imap,
      smtp: () => this.smtpConnection(server, account.username, password, account.email),
    };
  }

  private touch(principal: TenantUserPrincipal, accountId: string): void {
    if ((this.touched.get(accountId) ?? 0) > this.now() - 30_000) return;
    this.touched.set(accountId, this.now());
    void this.store.touchActive(principal.tenantId, accountId).catch(() => undefined);
  }

  /** Chạy thao tác IMAP trên kết nối dùng chung của người này; đổi lỗi sang tiếng Việt và ghi trạng thái hộp thư khi cần. */
  private async imap<T>(
    principal: TenantUserPrincipal,
    accountId: string | undefined,
    work: (client: Parameters<Parameters<ImapSessions['withClient']>[2]>[0], context: MailContext) => Promise<T>,
  ): Promise<T> {
    const context = await this.context(principal, accountId);
    try {
      const result = await this.sessions.withClient(context.key, context.imap, (client) => work(client, context), context.owner);
      if (context.account.status !== 'ok') void this.store.markStatus(principal.tenantId, context.account.id, 'ok', '').catch(() => undefined);
      return result;
    } catch (error) {
      if (error instanceof MailFailure && error.code !== 'MAIL_AUTH_FAILED') throw error;
      const failure = this.explain(error, 'IMAP');
      if (failure.code === 'MAIL_AUTH_FAILED') {
        await this.store.markStatus(principal.tenantId, context.account.id, 'auth_failed', failure.message);
      } else if (failure.code === 'MAIL_SERVER_UNREACHABLE' || failure.code === 'MAIL_CERTIFICATE' || failure.code === 'MAIL_TLS_MISMATCH') {
        if (context.account.status !== 'error') await this.store.markStatus(principal.tenantId, context.account.id, 'error', failure.message).catch(() => undefined);
      }
      throw failure;
    }
  }

  // ---------------------------------------------------------------- dùng cho các dịch vụ mở rộng (luật, hẹn giờ, lời mời họp)

  /** Người này được dùng Mail (nếu không thì ném 403). */
  assertUse(principal: TenantUserPrincipal): void {
    this.requireUse(principal);
  }

  /** Thông tin hộp thư của chính người này (không mở kết nối). Không có thì 404/409. */
  async resolveAccount(principal: TenantUserPrincipal, accountId?: string): Promise<MailAccountRow> {
    this.requireUse(principal);
    const account = pickAccount(await this.store.accounts(principal.tenantId, principal.userId), accountId);
    if (!account) throw new MailFailure('MAIL_NO_ACCOUNT', accountId ? 'Không tìm thấy hộp thư này.' : NO_ACCOUNT, accountId ? 404 : 409);
    return account;
  }

  /** Chạy thao tác IMAP trên kết nối dùng chung của một hộp thư của người này. */
  runImap<T>(principal: TenantUserPrincipal, accountId: string | undefined, work: (client: Parameters<Parameters<ImapSessions['withClient']>[2]>[0]) => Promise<T>): Promise<T> {
    return this.imap(principal, accountId, (client) => work(client));
  }

  /** Phản hồi lời mời họp (iTIP REPLY) tới người tổ chức bằng SMTP của chính hộp thư. */
  async replyToInvite(principal: TenantUserPrincipal, input: { accountId?: string; folder?: string; uid: number; partstat: 'ACCEPTED' | 'DECLINED' | 'TENTATIVE' }): Promise<void> {
    const context = await this.context(principal, input.accountId);
    const message = await this.imap(principal, context.account.id, (client) => readMessage(client, { folder: this.folder(input.folder), uid: this.uid(input.uid), markSeen: false, allowRemoteImages: false }));
    const invite = message.invite;
    if (!invite || !invite.start || !invite.end || !invite.organizer || !isMailAddress(invite.organizer)) throw mailInvalid('Thư này không có lời mời họp hợp lệ để phản hồi.');
    const ics = buildIcs({ uid: invite.uid, summary: invite.summary, start: invite.start, end: invite.end, location: invite.location, organizer: invite.organizer }, 'REPLY', { attendee: context.account.email, partstat: input.partstat });
    const label = input.partstat === 'ACCEPTED' ? 'Chấp nhận' : input.partstat === 'DECLINED' ? 'Từ chối' : 'Tạm chấp nhận';
    const built = await buildMessage({
      from: { name: context.account.displayName, address: context.account.email },
      to: [invite.organizer],
      cc: [],
      bcc: [],
      subject: `${label}: ${invite.summary}`,
      html: `<p>${context.account.displayName || context.account.email} ${label.toLowerCase()} lời mời họp "${invite.summary.replace(/</g, '&lt;')}".</p>`,
      attachments: [],
      icalEvent: { method: 'REPLY', content: ics },
    });
    const transport = this.smtpTransport(await context.smtp());
    try {
      await sendRaw(transport, context.account.email, built);
    } catch (error) {
      throw this.explain(error, 'SMTP');
    } finally {
      transport.close();
    }
  }

  // ---------------------------------------------------------------- đọc

  folders(principal: TenantUserPrincipal, accountId?: string): Promise<MailFolder[]> {
    return this.imap(principal, accountId, (client) => listFolders(client));
  }

  list(
    principal: TenantUserPrincipal,
    query: { account?: string; folder?: string; filter?: string; q?: string; scope?: string; since?: string; before?: string; preview?: boolean; page?: string | number; pageSize?: string | number },
  ): Promise<MailListResult> {
    const filter: MailListFilter = query.filter === 'unread' || query.filter === 'starred' || query.filter === 'attachments' ? query.filter : 'all';
    return this.imap(principal, query.account, async (client, context) => ({
      ...(await listMessages(client, {
        folder: isFolderPath(query.folder) ? query.folder : 'INBOX',
        filter,
        q: query.q,
        scope: ['from', 'to', 'subject', 'body'].includes(String(query.scope)) ? (query.scope as MailSearchScope) : 'all',
        ...(query.since ? { since: query.since } : {}),
        ...(query.before ? { before: query.before } : {}),
        ...(query.preview ? { preview: true } : {}),
        page: Number(query.page ?? 1) || 1,
        pageSize: Number(query.pageSize ?? MAIL_PAGE_SIZE) || MAIL_PAGE_SIZE,
      })),
      accountId: context.account.id,
    }));
  }

  read(principal: TenantUserPrincipal, input: { account?: string; folder?: string; uid: number; images?: boolean; peek?: boolean }): Promise<MailMessageDetail> {
    const uid = this.uid(input.uid);
    return this.imap(principal, input.account, (client) =>
      readMessage(client, { folder: this.folder(input.folder), uid, markSeen: !input.peek, allowRemoteImages: input.images === true }),
    );
  }

  /** Thư gốc dạng .eml để tải về. */
  async raw(principal: TenantUserPrincipal, input: { account?: string; folder?: string; uid: number }): Promise<Buffer> {
    const uid = this.uid(input.uid);
    return this.imap(principal, input.account, (client) => fetchSource(client, this.folder(input.folder), uid));
  }

  attachment(principal: TenantUserPrincipal, input: { account?: string; folder?: string; uid: number; part: string }): Promise<DownloadedAttachment> {
    return this.imap(principal, input.account, (client) => downloadAttachment(client, { folder: this.folder(input.folder), uid: this.uid(input.uid), part: input.part }));
  }

  async poll(principal: TenantUserPrincipal, accountId?: string, folder?: string) {
    return this.imap(principal, accountId, (client) => folderStatus(client, this.folder(folder)));
  }

  // ---------------------------------------------------------------- thao tác

  async flag(principal: TenantUserPrincipal, input: unknown): Promise<void> {
    const body = (input ?? {}) as Partial<MailFlagRequest>;
    if (!['seen', 'unseen', 'flag', 'unflag', 'pin', 'unpin'].includes(String(body.action))) throw mailInvalid('Thao tác không hợp lệ.');
    await this.imap(principal, body.accountId, (client) =>
      setFlags(client, { folder: this.folder(body.folder), uids: this.uids(body.uids), action: body.action as MailFlagRequest['action'] }),
    );
  }

  async category(principal: TenantUserPrincipal, input: unknown): Promise<void> {
    const body = (input ?? {}) as Partial<MailCategoryRequest>;
    await this.imap(principal, body.accountId, (client) =>
      setCategory(client, { folder: this.folder(body.folder), uids: this.uids(body.uids), category: Number(body.category), on: body.on !== false }),
    );
  }

  /** Tạo, đổi tên hoặc xoá thư mục tuỳ chỉnh của một hộp thư (thư mục hệ thống không đổi được). */
  async manageFolder(principal: TenantUserPrincipal, action: 'create' | 'rename' | 'delete', input: unknown): Promise<void> {
    const body = (input ?? {}) as Partial<MailFolderRequest>;
    if (!isFolderPath(body.path)) throw mailInvalid('Thư mục không hợp lệ.');
    const path = body.path;
    await this.imap(principal, body.accountId, async (client) => {
      if (action === 'create') await createFolder(client, path);
      else if (action === 'rename') {
        if (!isFolderPath(body.newPath)) throw mailInvalid('Nhập tên mới cho thư mục.');
        await renameFolder(client, path, body.newPath);
      } else await deleteFolder(client, path);
    });
  }

  async move(principal: TenantUserPrincipal, input: unknown): Promise<{ deleted: boolean }> {
    const body = (input ?? {}) as Partial<MailMoveRequest>;
    return this.imap(principal, body.accountId, (client) =>
      moveMessages(client, {
        folder: this.folder(body.folder),
        uids: this.uids(body.uids),
        ...(body.target !== undefined ? { target: this.folder(body.target) } : {}),
      }),
    );
  }

  // ---------------------------------------------------------------- soạn, gửi

  /** Gửi bằng SMTP của CHÍNH hộp thư được chọn ("Gửi từ"); không bao giờ qua SMTP thông báo của hệ thống. */
  async send(principal: TenantUserPrincipal, input: unknown, files: readonly UploadedFile[]): Promise<MailSendResult> {
    const compose = this.normalizeCompose(input, false);
    const context = await this.context(principal, compose.accountId);
    const accountId = context.account.id;
    this.checkSendRate(principal, compose.to.length + compose.cc.length + compose.bcc.length);
    const attachments = this.attachments(files, context.settings.maxAttachmentMb);
    const headers = compose.replyTo
      ? await this.imap(principal, accountId, (client) => replyHeaders(client, this.folder(compose.replyTo!.folder), this.uid(compose.replyTo!.uid)))
      : undefined;
    const forwarded = compose.forwardOf?.includeAttachments
      ? await this.imap(principal, accountId, async (client) => this.forwardAttachments(await fetchSource(client, this.folder(compose.forwardOf!.folder), this.uid(compose.forwardOf!.uid))))
      : [];
    const all = [...attachments, ...forwarded];
    this.checkTotalSize(all, context.settings.maxAttachmentMb);
    const built = await buildMessage({
      from: { name: context.account.displayName, address: context.account.email },
      to: compose.to,
      cc: compose.cc,
      bcc: compose.bcc,
      subject: compose.subject,
      html: compose.html,
      ...(compose.priority ? { priority: compose.priority } : {}),
      ...(compose.readReceipt ? { readReceipt: true } : {}),
      ...(compose.meeting ? { icalEvent: { method: 'REQUEST', content: buildIcs({ uid: `${randomUUID()}@erp-mail`, summary: compose.meeting.summary, start: compose.meeting.start, end: compose.meeting.end, location: compose.meeting.location, organizer: context.account.email, attendees: compose.to }, 'REQUEST') } } : {}),
      ...(headers?.messageId ? { inReplyTo: headers.messageId, references: [...headers.references, headers.messageId].slice(-20) } : {}),
      attachments: all,
    });
    const transport = this.smtpTransport(await context.smtp());
    try {
      await sendRaw(transport, context.account.email, built);
    } catch (error) {
      const failure = this.explain(error, 'SMTP');
      if (failure.code === 'MAIL_AUTH_FAILED') await this.store.markStatus(principal.tenantId, accountId, 'auth_failed', failure.message);
      throw failure;
    } finally {
      transport.close();
    }
    this.recordSend(principal);
    // Sau khi gửi xong: lưu bản Đã gửi, đánh dấu đã trả lời/chuyển tiếp, xoá bản nháp cũ. Lỗi ở đây không làm hỏng việc đã gửi.
    let savedToSent = false;
    try {
      await this.imap(principal, accountId, async (client) => {
        if (context.settings.saveSentCopy) {
          const sent = await findFolder(client, 'sent');
          if (sent) {
            await appendMessage(client, sent, built.stored, ['\\Seen']);
            savedToSent = true;
          }
        }
        if (compose.replyTo) await addKeyword(client, this.folder(compose.replyTo.folder), this.uid(compose.replyTo.uid), '\\Answered');
        if (compose.forwardOf) await addKeyword(client, this.folder(compose.forwardOf.folder), this.uid(compose.forwardOf.uid), '$Forwarded');
        if (compose.replaceDraft) await deleteDraft(client, this.folder(compose.replaceDraft.folder), this.uid(compose.replaceDraft.uid));
      });
    } catch {
      /* thư đã đi; bỏ qua lỗi dọn dẹp */
    }
    return { accountId, messageId: built.messageId, savedToSent };
  }

  async saveDraft(principal: TenantUserPrincipal, input: unknown, files: readonly UploadedFile[]): Promise<MailDraftResult> {
    const compose = this.normalizeCompose(input, true);
    const context = await this.context(principal, compose.accountId);
    const all = this.attachments(files, context.settings.maxAttachmentMb);
    const built = await buildMessage({
      from: { name: context.account.displayName, address: context.account.email },
      to: compose.to,
      cc: compose.cc,
      bcc: compose.bcc,
      subject: compose.subject,
      html: compose.html,
      attachments: all,
    });
    return this.imap(principal, context.account.id, async (client) => {
      const folder = await findFolder(client, 'drafts');
      if (!folder) throw mailInvalid('Hộp thư không có thư mục Nháp để lưu.');
      const uid = await appendMessage(client, folder, built.stored, ['\\Draft', '\\Seen']);
      if (compose.replaceDraft) await deleteDraft(client, this.folder(compose.replaceDraft.folder), this.uid(compose.replaceDraft.uid)).catch(() => undefined);
      return { accountId: context.account.id, folder, uid };
    });
  }

  private normalizeCompose(input: unknown, draft: boolean): NormalizedCompose {
    if (!input || typeof input !== 'object') throw mailInvalid('Nội dung thư không hợp lệ.');
    const value = input as Record<string, unknown>;
    const list = (raw: unknown): string[] => {
      const items: string[] = Array.isArray(raw)
        ? (raw as unknown[]).flatMap((item) => (typeof item === 'string' ? splitMailAddresses(item) : []))
        : typeof raw === 'string'
          ? splitMailAddresses(raw)
          : [];
      return [...new Set(items.map((item) => item.trim()))];
    };
    const to = list(value.to);
    const cc = list(value.cc);
    const bcc = list(value.bcc);
    const total = to.length + cc.length + bcc.length;
    if (!draft && total === 0) throw mailInvalid('Nhập ít nhất một người nhận.');
    if (total > MAIL_MAX_RECIPIENTS) throw mailInvalid(`Mỗi thư tối đa ${MAIL_MAX_RECIPIENTS} người nhận.`);
    const bad = [...to, ...cc, ...bcc].find((address) => !isMailAddress(address));
    if (bad) throw mailInvalid(`Địa chỉ không hợp lệ: ${bad.slice(0, 80)}`);
    const subject = typeof value.subject === 'string' ? singleLine(value.subject) : '';
    if (subject.length > MAIL_MAX_SUBJECT) throw mailInvalid(`Chủ đề tối đa ${MAIL_MAX_SUBJECT} ký tự.`);
    const html = typeof value.html === 'string' ? value.html : '';
    if (html.length > 2_000_000) throw mailInvalid('Nội dung thư quá dài.');
    const ref = (raw: unknown) => {
      const item = raw as { folder?: unknown; uid?: unknown; all?: unknown; includeAttachments?: unknown } | undefined;
      return item && isFolderPath(item.folder) && Number.isInteger(item.uid) ? { folder: item.folder, uid: Number(item.uid), ...(item.all === true ? { all: true } : {}), ...(item.includeAttachments === true ? { includeAttachments: true } : {}) } : undefined;
    };
    const replyTo = ref(value.replyTo);
    const forwardOf = ref(value.forwardOf);
    const replaceDraft = ref(value.replaceDraft);
    const accountId = typeof value.accountId === 'string' && value.accountId ? value.accountId : undefined;
    const rawMeeting = value.meeting as { summary?: unknown; start?: unknown; end?: unknown; location?: unknown } | undefined;
    let meeting: { summary: string; start: string; end: string; location: string } | undefined;
    if (rawMeeting && typeof rawMeeting === 'object') {
      const start = typeof rawMeeting.start === 'string' ? new Date(rawMeeting.start) : new Date(NaN);
      const end = typeof rawMeeting.end === 'string' ? new Date(rawMeeting.end) : new Date(NaN);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) throw mailInvalid('Giờ họp không hợp lệ (kết thúc phải sau bắt đầu).');
      meeting = { summary: (typeof rawMeeting.summary === 'string' && rawMeeting.summary.trim() ? singleLine(rawMeeting.summary) : subject || 'Cuộc họp').slice(0, 300), start: start.toISOString(), end: end.toISOString(), location: typeof rawMeeting.location === 'string' ? singleLine(rawMeeting.location).slice(0, 300) : '' };
    }
    return {
      ...(accountId ? { accountId } : {}),
      to,
      cc,
      bcc,
      subject,
      html,
      ...(value.priority === 'high' || value.priority === 'low' ? { priority: value.priority } : {}),
      ...(value.readReceipt === true ? { readReceipt: true } : {}),
      ...(meeting ? { meeting } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(forwardOf ? { forwardOf } : {}),
      ...(replaceDraft ? { replaceDraft: { folder: replaceDraft.folder, uid: replaceDraft.uid } } : {}),
    };
  }

  private attachments(files: readonly UploadedFile[], maxMb: number): OutgoingAttachment[] {
    if (files.length > MAIL_MAX_ATTACHMENT_FILES) throw mailInvalid(`Mỗi thư tối đa ${MAIL_MAX_ATTACHMENT_FILES} tệp đính kèm.`);
    const list = files.map((file) => ({ filename: file.originalname, content: file.buffer, contentType: file.mimetype }));
    this.checkTotalSize(list, maxMb);
    return list;
  }

  private checkTotalSize(list: readonly OutgoingAttachment[], maxMb: number): void {
    const total = list.reduce((sum, item) => sum + item.content.length, 0);
    const limit = Math.min(maxMb, MAIL_ABSOLUTE_MAX_ATTACHMENT_MB) * 1024 * 1024;
    if (total > limit) throw mailInvalid(`Tệp đính kèm vượt giới hạn ${Math.min(maxMb, MAIL_ABSOLUTE_MAX_ATTACHMENT_MB)} MB mỗi thư.`);
  }

  private async forwardAttachments(source: Buffer): Promise<OutgoingAttachment[]> {
    const parsed = await simpleParser(source);
    return (parsed.attachments ?? [])
      .filter((attachment) => attachment.contentDisposition !== 'inline' || !attachment.cid)
      .map((attachment) => ({ filename: attachment.filename ?? 'tep-dinh-kem', content: attachment.content, contentType: attachment.contentType }));
  }

  private checkSendRate(principal: TenantUserPrincipal, recipients: number): void {
    const key = `${principal.tenantId}:${principal.userId}`;
    const since = this.now() - 3_600_000;
    const log = (this.sendLog.get(key) ?? []).filter((time) => time > since);
    this.sendLog.set(key, log);
    if (log.length >= this.sendPerHour) throw new MailFailure('MAIL_TOO_MANY', `Bạn đã gửi ${log.length} thư trong một giờ qua, vượt giới hạn ${this.sendPerHour}. Thử lại sau.`, 429);
    if (recipients > MAIL_MAX_RECIPIENTS) throw mailInvalid(`Mỗi thư tối đa ${MAIL_MAX_RECIPIENTS} người nhận.`);
  }

  private recordSend(principal: TenantUserPrincipal): void {
    const key = `${principal.tenantId}:${principal.userId}`;
    const log = this.sendLog.get(key) ?? [];
    log.push(this.now());
    this.sendLog.set(key, log);
  }

  private folder(value: unknown): string {
    if (value === undefined || value === null || value === '') return 'INBOX';
    if (!isFolderPath(value)) throw mailInvalid('Thư mục không hợp lệ.');
    return value;
  }

  private uid(value: unknown): number {
    const uid = Number(value);
    if (!Number.isInteger(uid) || uid < 1) throw mailInvalid('Mã thư không hợp lệ.');
    return uid;
  }

  private uids(value: unknown): number[] {
    if (!Array.isArray(value)) throw mailInvalid('Chọn thư cần thao tác.');
    return value.map((item) => this.uid(item));
  }
}

