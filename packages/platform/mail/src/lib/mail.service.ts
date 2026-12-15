import { isTenantAdmin, tenantActionHeld, type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import {
  MAIL_ABSOLUTE_MAX_ATTACHMENT_MB,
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
  type MailDraftResult,
  type MailFlagRequest,
  type MailFolder,
  type MailListFilter,
  type MailListResult,
  type MailMessageDetail,
  type MailMoveRequest,
  type MailNotReady,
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
  mailNotReady,
} from './mail-errors.js';
import { MailHostBlocked, MailHostPolicy } from './mail-host-policy.js';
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
  replyHeaders,
  setFlags,
  type DownloadedAttachment,
} from './mail-imap.js';
import { ImapSessions, createImapClient, type ImapConnection } from './mail-imap-sessions.js';
import { probeImap, probeSmtp } from './mail-probe.js';
import { MailSecrets } from './mail-secrets.js';
import { buildMessage, createSmtpTransport, sendRaw, singleLine, type OutgoingAttachment, type SmtpConnection } from './mail-smtp.js';
import { MailStore, type MailAccountRow, type MailDatabases, type MailStorePort } from './mail-store.js';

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
  readonly settings: MailServerSettings;
  readonly account: MailAccountRow;
  readonly imap: ImapConnection;
  readonly smtp: () => Promise<SmtpConnection>;
}

interface NormalizedCompose {
  readonly to: string[];
  readonly cc: string[];
  readonly bcc: string[];
  readonly subject: string;
  readonly html: string;
  readonly replyTo?: ComposeMailRequest['replyTo'];
  readonly forwardOf?: ComposeMailRequest['forwardOf'];
  readonly replaceDraft?: ComposeMailRequest['replaceDraft'];
}

const NO_ACCOUNT = 'Bạn chưa nối hộp thư. Nhập mật khẩu hộp thư của bạn ở phần Tài khoản.';

function held(principal: Pick<TenantUserPrincipal, 'permissions' | 'roles'>, action: string): boolean {
  const permissions = principal.permissions ?? [];
  return isTenantAdmin(principal.roles) || permissions.includes('tenant.manage') || tenantActionHeld(permissions, action);
}

function toInfo(row: MailAccountRow): MailAccountInfo {
  return {
    email: row.email,
    username: row.username,
    displayName: row.displayName,
    signature: row.signature,
    status: row.status,
    lastError: row.lastError,
    lastCheckedAt: row.lastCheckedAt,
  };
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
      limits: { maxAttachmentMb: 20, maxRecipients: MAIL_MAX_RECIPIENTS, pageSize: MAIL_PAGE_SIZE },
    };
    let settings: MailServerSettings;
    let account: MailAccountRow | null = null;
    try {
      settings = await this.settings(principal.tenantId);
      account = await this.store.account(principal.tenantId, principal.userId);
    } catch (error) {
      if (error instanceof MailFailure && error.code === 'MAIL_NOT_READY') {
        return { ...base, notReady: 'schema', notReadyMessage: error.message, account: null, emailDomain: '', usernameMode: 'email' };
      }
      throw error;
    }
    const notReady = this.notReady(settings);
    return {
      ...base,
      limits: { ...base.limits, maxAttachmentMb: settings.maxAttachmentMb },
      notReady: notReady?.kind ?? null,
      notReadyMessage: notReady?.message ?? '',
      account: account ? toInfo(account) : null,
      emailDomain: settings.emailDomain,
      usernameMode: settings.usernameMode,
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

  async connectAccount(principal: TenantUserPrincipal, input: unknown): Promise<MailAccountInfo> {
    this.requireUse(principal);
    const body = (input ?? {}) as Partial<ConnectMailAccountRequest>;
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!isMailAddress(email)) throw mailInvalid('Nhập địa chỉ email của hộp thư (ví dụ ten@congty.vn).');
    const settings = await this.settings(principal.tenantId);
    const defaultUsername = settings.usernameMode === 'local' ? email.slice(0, email.lastIndexOf('@')) : email;
    const username = (typeof body.username === 'string' && body.username.trim() ? body.username.trim() : defaultUsername).slice(0, 254);
    const displayName = (typeof body.displayName === 'string' ? singleLine(body.displayName) : principal.displayName).slice(0, 200);
    const notReady = this.notReady(settings);
    if (notReady) throw mailNotReady(notReady.message);
    const existing = await this.store.account(principal.tenantId, principal.userId);
    let password = typeof body.password === 'string' ? body.password : '';
    if (!password) {
      if (!existing) throw mailInvalid('Nhập mật khẩu hộp thư.');
      password = this.decrypt(existing, principal.userId);
    }
    if (password.length > 256) throw mailInvalid('Mật khẩu hộp thư quá dài.');
    const imap = await this.imapConnection(settings, username, password);
    const smtp = await this.smtpConnection(settings, username, password, email);
    // Thử đăng nhập đúng MỘT lần mỗi bên bằng kết nối riêng; sai thì dừng và báo, không tự thử lại.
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
      userId: principal.userId,
      email,
      username,
      passwordCipher: this.encrypt(password, principal.userId),
      displayName: displayName || email,
    });
    this.sessions.invalidate(`${principal.tenantId}:${principal.userId}`);
    return toInfo(row);
  }

  async updateProfile(principal: TenantUserPrincipal, input: unknown): Promise<MailAccountInfo> {
    this.requireUse(principal);
    const body = (input ?? {}) as Partial<UpdateMailProfileRequest>;
    const signature = typeof body.signature === 'string' ? body.signature : '';
    if (signature.length > MAIL_MAX_SIGNATURE) throw mailInvalid(`Chữ ký tối đa ${MAIL_MAX_SIGNATURE} ký tự.`);
    const displayName = typeof body.displayName === 'string' ? singleLine(body.displayName).slice(0, 200) : '';
    const row = await this.store.updateProfile(principal.tenantId, principal.userId, displayName, signature);
    if (!row) throw new MailFailure('MAIL_NO_ACCOUNT', NO_ACCOUNT, 409);
    return toInfo(row);
  }

  async disconnectAccount(principal: TenantUserPrincipal): Promise<void> {
    this.requireUse(principal);
    this.sessions.invalidate(`${principal.tenantId}:${principal.userId}`);
    await this.store.deleteAccount(principal.tenantId, principal.userId);
  }

  private encrypt(password: string, userId: string): string {
    if (!this.secrets) throw mailNotReady('Máy chủ chưa có khoá mã hoá hộp thư (MAIL_SECRET_KEY). Liên hệ quản trị nền tảng.');
    return this.secrets.encrypt(password, userId);
  }

  private decrypt(account: MailAccountRow, userId: string): string {
    if (!this.secrets) throw mailNotReady('Máy chủ chưa có khoá mã hoá hộp thư (MAIL_SECRET_KEY). Liên hệ quản trị nền tảng.');
    try {
      return this.secrets.decrypt(account.passwordCipher, userId);
    } catch {
      throw new MailFailure('MAIL_AUTH_FAILED', 'Không đọc được mật khẩu hộp thư đã lưu. Nhập lại mật khẩu ở phần Tài khoản.', 422);
    }
  }

  // ---------------------------------------------------------------- kết nối

  private async imapConnection(settings: MailServerSettings, username: string, password: string): Promise<ImapConnection> {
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

  private async smtpConnection(settings: MailServerSettings, username: string, password: string, email: string): Promise<SmtpConnection> {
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

  private async context(principal: TenantUserPrincipal): Promise<MailContext> {
    this.requireUse(principal);
    const settings = await this.settings(principal.tenantId);
    const notReady = this.notReady(settings);
    if (notReady) throw mailNotReady(notReady.message);
    const account = await this.store.account(principal.tenantId, principal.userId);
    if (!account) throw new MailFailure('MAIL_NO_ACCOUNT', NO_ACCOUNT, 409);
    if (account.status === 'auth_failed') {
      throw new MailFailure('MAIL_AUTH_FAILED', 'Mật khẩu hộp thư không còn đúng. Nhập lại mật khẩu ở phần Tài khoản (hệ thống đã dừng tự thử lại để tránh bị khoá tài khoản).', 422);
    }
    const password = this.decrypt(account, principal.userId);
    const imap = await this.imapConnection(settings, account.username, password);
    this.touch(principal);
    return {
      key: `${principal.tenantId}:${principal.userId}`,
      settings,
      account,
      imap,
      smtp: () => this.smtpConnection(settings, account.username, password, account.email),
    };
  }

  private touch(principal: TenantUserPrincipal): void {
    const key = `${principal.tenantId}:${principal.userId}`;
    if ((this.touched.get(key) ?? 0) > this.now() - 30_000) return;
    this.touched.set(key, this.now());
    void this.store.touchActive(principal.tenantId, principal.userId).catch(() => undefined);
  }

  /** Chạy thao tác IMAP trên kết nối dùng chung của người này; đổi lỗi sang tiếng Việt và ghi trạng thái hộp thư khi cần. */
  private async imap<T>(principal: TenantUserPrincipal, work: (client: Parameters<Parameters<ImapSessions['withClient']>[2]>[0], context: MailContext) => Promise<T>): Promise<T> {
    const context = await this.context(principal);
    try {
      const result = await this.sessions.withClient(context.key, context.imap, (client) => work(client, context));
      if (context.account.status !== 'ok') void this.store.markStatus(principal.tenantId, principal.userId, 'ok', '').catch(() => undefined);
      return result;
    } catch (error) {
      if (error instanceof MailFailure && error.code !== 'MAIL_AUTH_FAILED') throw error;
      const failure = this.explain(error, 'IMAP');
      if (failure.code === 'MAIL_AUTH_FAILED') {
        await this.store.markStatus(principal.tenantId, principal.userId, 'auth_failed', failure.message);
      } else if (failure.code === 'MAIL_SERVER_UNREACHABLE' || failure.code === 'MAIL_CERTIFICATE' || failure.code === 'MAIL_TLS_MISMATCH') {
        if (context.account.status !== 'error') await this.store.markStatus(principal.tenantId, principal.userId, 'error', failure.message).catch(() => undefined);
      }
      throw failure;
    }
  }

  // ---------------------------------------------------------------- đọc

  folders(principal: TenantUserPrincipal): Promise<MailFolder[]> {
    return this.imap(principal, (client) => listFolders(client));
  }

  list(principal: TenantUserPrincipal, query: { folder?: string; filter?: string; q?: string; page?: string | number; pageSize?: string | number }): Promise<MailListResult> {
    const filter: MailListFilter = query.filter === 'unread' || query.filter === 'starred' || query.filter === 'attachments' ? query.filter : 'all';
    return this.imap(principal, (client) =>
      listMessages(client, {
        folder: isFolderPath(query.folder) ? query.folder : 'INBOX',
        filter,
        q: query.q,
        page: Number(query.page ?? 1) || 1,
        pageSize: Number(query.pageSize ?? MAIL_PAGE_SIZE) || MAIL_PAGE_SIZE,
      }),
    );
  }

  read(principal: TenantUserPrincipal, input: { folder?: string; uid: number; images?: boolean; peek?: boolean }): Promise<MailMessageDetail> {
    const uid = this.uid(input.uid);
    return this.imap(principal, (client) =>
      readMessage(client, { folder: this.folder(input.folder), uid, markSeen: !input.peek, allowRemoteImages: input.images === true }),
    );
  }

  attachment(principal: TenantUserPrincipal, input: { folder?: string; uid: number; part: string }): Promise<DownloadedAttachment> {
    return this.imap(principal, (client) => downloadAttachment(client, { folder: this.folder(input.folder), uid: this.uid(input.uid), part: input.part }));
  }

  async poll(principal: TenantUserPrincipal, folder?: string) {
    return this.imap(principal, (client) => folderStatus(client, this.folder(folder)));
  }

  // ---------------------------------------------------------------- thao tác

  async flag(principal: TenantUserPrincipal, input: unknown): Promise<void> {
    const body = (input ?? {}) as Partial<MailFlagRequest>;
    if (!['seen', 'unseen', 'flag', 'unflag'].includes(String(body.action))) throw mailInvalid('Thao tác không hợp lệ.');
    await this.imap(principal, (client) =>
      setFlags(client, { folder: this.folder(body.folder), uids: this.uids(body.uids), action: body.action as MailFlagRequest['action'] }),
    );
  }

  async move(principal: TenantUserPrincipal, input: unknown): Promise<{ deleted: boolean }> {
    const body = (input ?? {}) as Partial<MailMoveRequest>;
    return this.imap(principal, (client) =>
      moveMessages(client, {
        folder: this.folder(body.folder),
        uids: this.uids(body.uids),
        ...(body.target !== undefined ? { target: this.folder(body.target) } : {}),
      }),
    );
  }

  // ---------------------------------------------------------------- soạn, gửi

  async send(principal: TenantUserPrincipal, input: unknown, files: readonly UploadedFile[]): Promise<MailSendResult> {
    const context = await this.context(principal);
    const compose = this.normalizeCompose(input, false);
    this.checkSendRate(principal, compose.to.length + compose.cc.length + compose.bcc.length);
    const attachments = this.attachments(files, context.settings.maxAttachmentMb);
    const headers = compose.replyTo
      ? await this.imap(principal, (client) => replyHeaders(client, this.folder(compose.replyTo!.folder), this.uid(compose.replyTo!.uid)))
      : undefined;
    const forwarded = compose.forwardOf?.includeAttachments
      ? await this.imap(principal, async (client) => this.forwardAttachments(await fetchSource(client, this.folder(compose.forwardOf!.folder), this.uid(compose.forwardOf!.uid))))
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
      ...(headers?.messageId ? { inReplyTo: headers.messageId, references: [...headers.references, headers.messageId].slice(-20) } : {}),
      attachments: all,
    });
    const transport = this.smtpTransport(await context.smtp());
    try {
      await sendRaw(transport, context.account.email, built);
    } catch (error) {
      const failure = this.explain(error, 'SMTP');
      if (failure.code === 'MAIL_AUTH_FAILED') await this.store.markStatus(principal.tenantId, principal.userId, 'auth_failed', failure.message);
      throw failure;
    } finally {
      transport.close();
    }
    this.recordSend(principal, built.recipients.length);
    // Sau khi gửi xong: lưu bản Đã gửi, đánh dấu đã trả lời/chuyển tiếp, xoá bản nháp cũ. Lỗi ở đây không làm hỏng việc đã gửi.
    let savedToSent = false;
    try {
      await this.imap(principal, async (client) => {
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
    return { messageId: built.messageId, savedToSent };
  }

  async saveDraft(principal: TenantUserPrincipal, input: unknown, files: readonly UploadedFile[]): Promise<MailDraftResult> {
    const context = await this.context(principal);
    const compose = this.normalizeCompose(input, true);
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
    return this.imap(principal, async (client) => {
      const folder = await findFolder(client, 'drafts');
      if (!folder) throw mailInvalid('Hộp thư không có thư mục Nháp để lưu.');
      const uid = await appendMessage(client, folder, built.stored, ['\\Draft', '\\Seen']);
      if (compose.replaceDraft) await deleteDraft(client, this.folder(compose.replaceDraft.folder), this.uid(compose.replaceDraft.uid)).catch(() => undefined);
      return { folder, uid };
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
    return {
      to,
      cc,
      bcc,
      subject,
      html,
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

  private recordSend(principal: TenantUserPrincipal, _recipients: number): void {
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

