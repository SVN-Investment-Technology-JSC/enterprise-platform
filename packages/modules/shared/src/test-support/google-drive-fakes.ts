import {
  GOOGLE_DRIVE_SCOPES,
  GOOGLE_FOLDER_MIME,
  isGoogleAppMime,
  type GoogleDriveAppConfig,
  type GoogleDriveFile,
  type GoogleDriveListing,
} from '@enterprise-platform/contracts-shared';
import { Readable } from 'node:stream';
import {
  GoogleApiError,
  type GoogleBrowseQuery,
  type GoogleDriveAppConfigReader,
  type GoogleDriveFeatureReader,
  type GoogleDriveGateway,
  type GoogleOpenedContent,
  type GoogleTokenSet,
  type GoogleUploadInput,
} from '../lib/application/google-drive.port.js';
import type {
  GoogleConnectionRow,
  GoogleDriveStore,
  GoogleOAuthStateRow,
  GoogleShortcutInsert,
  GoogleShortcutMetaPatch,
  GoogleShortcutQuery,
  GoogleShortcutRecord,
  GoogleTransferInsert,
  GoogleTransferJob,
  GoogleTransferResult,
} from '../lib/application/google-drive-store.port.js';
import type { GoogleDriveTransfer } from '@enterprise-platform/contracts-shared';

export const APP_CONFIG: GoogleDriveAppConfig = {
  configured: true,
  clientId: 'client-id.apps.googleusercontent.com',
  clientSecret: 'client-secret-giả',
  pickerApiKey: 'api-key-giả',
  pickerAppId: '1234567890',
  mode: 'browse',
  mobileReturnUrl: 'svnerp://google-drive',
  redirectUri: 'https://erp.example/api/shared/v1/google-drive/callback',
};

export const config = (patch: Partial<GoogleDriveAppConfig> = {}): GoogleDriveAppReader => new GoogleDriveAppReader({ ...APP_CONFIG, ...patch });

export class GoogleDriveAppReader implements GoogleDriveAppConfigReader {
  constructor(public value: GoogleDriveAppConfig | undefined) {}
  async config() {
    return this.value;
  }
}

export class FeatureFlag implements GoogleDriveFeatureReader {
  constructor(public on = true) {}
  async enabled() {
    return this.on;
  }
}

interface FakeFile {
  file: GoogleDriveFile;
  content: Buffer;
  /** Email có quyền trên tệp (theo Google). */
  readers: Set<string>;
  /** Email đã chọn tệp này qua Picker cho ứng dụng (quyền hẹp). */
  granted: Set<string>;
}

interface FakeAccount {
  sub: string;
  email: string;
  name: string;
  /** Quyền Google cấp cho ứng dụng ở lần đồng ý. */
  scopes: string[];
}

/**
 * Google giả trong bộ nhớ, đủ trung thực để kiểm cô lập: mã truy cập gắn với một tài khoản; tệp chỉ mở được khi tài khoản đó là
 * người được chia sẻ, và với quyền hẹp (`drive.file`) còn phải đã chọn tệp qua Picker. Ghi lại mọi lời gọi.
 */
export class FakeGoogle implements GoogleDriveGateway {
  readonly files = new Map<string, FakeFile>();
  readonly accounts = new Map<string, FakeAccount>();
  /** Mã xác thực chờ đổi: code → tài khoản. */
  readonly codes = new Map<string, { account: FakeAccount; verifier?: string; challenge: string }>();
  readonly accessTokens = new Map<string, { email: string; scopes: string[]; expiresAt: number }>();
  readonly refreshTokens = new Map<string, { email: string; scopes: string[] }>();
  readonly revoked: string[] = [];
  readonly calls: string[] = [];
  now = () => Date.now();
  /** Số lần tới sẽ trả lỗi tạm (mạng) cho `open`/`upload`. */
  failNextOpen = 0;
  failUploadChunks = 0;
  uploads: { name: string; parentId?: string; content: Buffer; mimeType: string }[] = [];
  folders = new Map<string, string>();
  private seq = 0;

  account(email: string, scopes: string[] = [GOOGLE_DRIVE_SCOPES.file, GOOGLE_DRIVE_SCOPES.readonly]): FakeAccount {
    const account: FakeAccount = { sub: `sub-${email}`, email, name: email.split('@')[0], scopes };
    this.accounts.set(email, account);
    return account;
  }

  addFile(input: { id: string; name: string; mimeType?: string; content?: string; readers: string[]; owner?: string }): void {
    const mimeType = input.mimeType ?? 'application/pdf';
    const content = Buffer.from(input.content ?? `nội dung của ${input.name}`);
    this.files.set(input.id, {
      file: {
        id: input.id,
        name: input.name,
        mimeType,
        isFolder: mimeType === GOOGLE_FOLDER_MIME,
        sizeBytes: isGoogleAppMime(mimeType) ? undefined : content.length,
        modifiedAt: '2026-12-01T10:00:00.000Z',
        webViewLink: `https://drive.google.com/file/d/${input.id}/view`,
        owner: input.owner ?? 'Chủ tệp',
        isGoogleApp: isGoogleAppMime(mimeType),
      },
      content,
      readers: new Set(input.readers),
      granted: new Set(),
    });
  }

  /** Người dùng chọn tệp bằng Google Picker: cấp quyền hẹp cho ứng dụng. */
  pick(email: string, fileId: string): void {
    const entry = this.files.get(fileId);
    if (entry?.readers.has(email)) entry.granted.add(email);
  }

  /** Dựng mã `code` như Google trả về sau khi người dùng đồng ý. */
  consent(email: string, authUrl: string): string {
    const url = new URL(authUrl);
    const account = this.accounts.get(email) ?? this.account(email);
    const code = `code-${++this.seq}`;
    this.codes.set(code, { account, challenge: url.searchParams.get('code_challenge') ?? '', verifier: undefined });
    return code;
  }

  authorizationUrl(
    config: Pick<GoogleDriveAppConfig, 'clientId' | 'redirectUri'>,
    params: { state: string; codeChallenge: string; scopes: readonly string[] },
  ): string {
    const url = new URL('https://accounts.google.test/auth');
    url.searchParams.set('client_id', config.clientId);
    url.searchParams.set('state', params.state);
    url.searchParams.set('code_challenge', params.codeChallenge);
    url.searchParams.set('scope', params.scopes.join(' '));
    return url.toString();
  }

  async exchangeCode(_config: GoogleDriveAppConfig, input: { code: string; codeVerifier: string }): Promise<GoogleTokenSet> {
    this.calls.push('exchangeCode');
    const entry = this.codes.get(input.code);
    if (!entry) throw new GoogleApiError(400, 'invalid_grant', 'Mã không hợp lệ.');
    const { createHash } = await import('node:crypto');
    if (createHash('sha256').update(input.codeVerifier).digest('base64url') !== entry.challenge) {
      throw new GoogleApiError(400, 'invalid_grant', 'PKCE sai.');
    }
    this.codes.delete(input.code);
    const refresh = `refresh-${entry.account.email}-${++this.seq}`;
    this.refreshTokens.set(refresh, { email: entry.account.email, scopes: entry.account.scopes });
    const access = this.issue(entry.account.email, entry.account.scopes);
    return { accessToken: access, expiresInSeconds: 3600, refreshToken: refresh, scope: entry.account.scopes.join(' ') };
  }

  async refresh(_config: GoogleDriveAppConfig, refreshToken: string) {
    this.calls.push('refresh');
    const entry = this.refreshTokens.get(refreshToken);
    if (!entry || this.revoked.includes(refreshToken)) throw new GoogleApiError(400, 'invalid_grant', 'Token has been expired or revoked.');
    return { accessToken: this.issue(entry.email, entry.scopes), expiresInSeconds: 3600, scope: entry.scopes.join(' ') };
  }

  async revoke(token: string): Promise<void> {
    this.calls.push('revoke');
    this.revoked.push(token);
  }

  /** Người dùng thu hồi quyền ở trang tài khoản Google. */
  revokeAllOf(email: string): void {
    for (const [token, entry] of this.refreshTokens) if (entry.email === email) this.revoked.push(token);
  }

  /** Mã truy cập hết hạn ở Google (khác hạn ghi nhận ở ERP). */
  expireAccessTokens(): void {
    this.accessTokens.clear();
  }

  private issue(email: string, scopes: string[]): string {
    const token = `access-${email}-${++this.seq}`;
    this.accessTokens.set(token, { email, scopes, expiresAt: this.now() + 3600_000 });
    return token;
  }

  private who(token: string) {
    const entry = this.accessTokens.get(token);
    if (!entry) throw new GoogleApiError(401, 'authError', 'Invalid Credentials');
    return entry;
  }

  async userInfo(accessToken: string) {
    const { email } = this.who(accessToken);
    const account = this.accounts.get(email);
    return { sub: account?.sub ?? email, email, name: account?.name };
  }

  private visible(token: string, fileId: string): FakeFile {
    const who = this.who(token);
    const entry = this.files.get(fileId);
    if (!entry || !entry.readers.has(who.email)) throw new GoogleApiError(404, 'notFound', 'File not found');
    // Quyền hẹp: chỉ tệp đã chọn qua Picker (hoặc do ứng dụng tạo).
    if (!who.scopes.includes(GOOGLE_DRIVE_SCOPES.readonly) && !entry.granted.has(who.email)) {
      throw new GoogleApiError(404, 'notFound', 'File not found');
    }
    return entry;
  }

  async list(accessToken: string, query: GoogleBrowseQuery): Promise<GoogleDriveListing> {
    this.calls.push(`list:${query.view}`);
    const who = this.who(accessToken);
    if (!who.scopes.includes(GOOGLE_DRIVE_SCOPES.readonly)) throw new GoogleApiError(403, 'insufficientPermissions', 'Insufficient Permission');
    const items = [...this.files.values()]
      .filter((entry) => entry.readers.has(who.email))
      .map((entry) => entry.file)
      .filter((file) => !query.search || file.name.toLowerCase().includes(query.search.toLowerCase()));
    return { items };
  }

  async getFile(accessToken: string, fileId: string): Promise<GoogleDriveFile> {
    this.calls.push(`getFile:${fileId}`);
    return this.visible(accessToken, fileId).file;
  }

  async open(
    accessToken: string,
    fileId: string,
    options: { exportMimeType?: string; range?: string; signal?: AbortSignal },
  ): Promise<GoogleOpenedContent> {
    this.calls.push(`open:${fileId}:${options.exportMimeType ?? 'media'}`);
    if (this.failNextOpen > 0) {
      this.failNextOpen -= 1;
      throw new GoogleApiError(0, 'network', 'Mất kết nối');
    }
    const entry = this.visible(accessToken, fileId);
    let body = entry.content;
    let status = 200;
    let contentRange: string | undefined;
    if (options.range && !options.exportMimeType) {
      const match = /bytes=(\d+)-(\d*)/.exec(options.range);
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1;
        contentRange = `bytes ${start}-${end}/${body.length}`;
        body = body.subarray(start, end + 1);
        status = 206;
      }
    }
    return {
      status,
      body: Readable.from([body]),
      contentType: options.exportMimeType ?? entry.file.mimeType,
      contentLength: options.exportMimeType ? undefined : body.length,
      contentRange,
    };
  }

  async ensureFolder(accessToken: string, name: string) {
    this.who(accessToken);
    const id = this.folders.get(name) ?? `folder-${++this.seq}`;
    this.folders.set(name, id);
    return { id };
  }

  async upload(accessToken: string, input: GoogleUploadInput) {
    this.calls.push('upload');
    const who = this.who(accessToken);
    const chunks: Buffer[] = [];
    for await (const chunk of input.body) {
      chunks.push(Buffer.from(chunk as Uint8Array));
      if (this.failUploadChunks > 0) {
        this.failUploadChunks -= 1;
        throw new GoogleApiError(0, 'network', 'Mất kết nối');
      }
    }
    const content = Buffer.concat(chunks);
    const id = `uploaded-${++this.seq}`;
    this.uploads.push({ name: input.name, parentId: input.parentId, content, mimeType: input.mimeType });
    // Tệp do ứng dụng tạo: người tải lên có quyền và đã "cấp" cho ứng dụng.
    this.addFile({ id, name: input.name, mimeType: input.mimeType, content: content.toString(), readers: [who.email] });
    this.files.get(id)?.granted.add(who.email);
    return { id, webViewLink: `https://drive.google.com/file/d/${id}/view` };
  }
}

/** Kho lưu trữ giả trong bộ nhớ. */
export class MemoryGoogleDriveStore implements GoogleDriveStore {
  readonly conn = new Map<string, GoogleConnectionRow>();
  readonly states = new Map<string, GoogleOAuthStateRow & { expiresAt: number }>();
  readonly shortcutRows = new Map<string, GoogleShortcutRecord>();
  readonly transferRows = new Map<string, GoogleTransferJob>();
  private seq = 0;

  readonly connections = {
    find: async (_t: string, userId: string) => this.conn.get(userId),
    upsert: async (_t: string, row: Omit<GoogleConnectionRow, 'connectedAt' | 'updatedAt' | 'state' | 'lastError'>) => {
      this.conn.set(row.userId, { ...row, state: 'active', lastError: null, connectedAt: 'now', updatedAt: 'now' });
    },
    setState: async (_t: string, userId: string, state: GoogleConnectionRow['state'], lastError?: string) => {
      const row = this.conn.get(userId);
      if (row) this.conn.set(userId, { ...row, state, lastError: lastError ?? null });
    },
    remove: async (_t: string, userId: string) => void this.conn.delete(userId),
  };

  readonly oauthStates = {
    create: async (_t: string, row: GoogleOAuthStateRow & { stateHash: string; ttlSeconds: number }) => {
      this.states.set(row.stateHash, { ...row, expiresAt: Date.now() + row.ttlSeconds * 1000 });
    },
    consume: async (_t: string, hash: string) => {
      const row = this.states.get(hash);
      this.states.delete(hash);
      return row && row.expiresAt >= Date.now() ? row : undefined;
    },
  };

  readonly shortcuts = {
    insert: async (_t: string, input: GoogleShortcutInsert) => {
      const existing = [...this.shortcutRows.values()].find(
        (row) => row.ownerUserId === input.ownerUserId && row.driveFileId === input.driveFileId && row.folderId === input.folderId,
      );
      const record: GoogleShortcutRecord = {
        id: existing?.id ?? `sc-${++this.seq}`,
        driveFileId: input.driveFileId,
        name: input.name,
        mimeType: input.mimeType,
        isFolder: input.isFolder,
        sizeBytes: input.sizeBytes,
        webViewLink: input.webViewLink,
        iconLink: input.iconLink,
        thumbnailLink: input.thumbnailLink,
        driveOwner: input.driveOwner,
        driveModifiedAt: input.driveModifiedAt,
        status: 'ok',
        checkedAt: 'now',
        folderId: input.folderId,
        ownerUserId: input.ownerUserId,
        ownerName: input.ownerName,
        createdAt: existing?.createdAt ?? 'now',
      };
      this.shortcutRows.set(record.id, record);
      return record;
    },
    find: async (_t: string, id: string) => this.shortcutRows.get(id),
    list: async (_t: string, query: GoogleShortcutQuery) =>
      [...this.shortcutRows.values()]
        .filter((row) => !query.ownerUserId || row.ownerUserId === query.ownerUserId)
        .filter((row) => !query.folderId || row.folderId === query.folderId)
        .filter((row) => !query.search || row.name.toLowerCase().includes(query.search.toLowerCase()))
        .slice(0, query.limit),
    move: async (_t: string, id: string, folderId: string | null) => {
      const row = this.shortcutRows.get(id);
      if (!row) return undefined;
      const moved = { ...row, folderId };
      this.shortcutRows.set(id, moved);
      return moved;
    },
    remove: async (_t: string, id: string) => void this.shortcutRows.delete(id),
    updateMeta: async (_t: string, id: string, patch: GoogleShortcutMetaPatch) => {
      const row = this.shortcutRows.get(id);
      if (row) this.shortcutRows.set(id, { ...row, ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) } as GoogleShortcutRecord);
    },
    removeAllOf: async (_t: string, userId: string) => {
      for (const [id, row] of this.shortcutRows) if (row.ownerUserId === userId) this.shortcutRows.delete(id);
    },
  };

  readonly transfers = {
    enqueue: async (_t: string, rows: readonly GoogleTransferInsert[]) =>
      rows.map((row): GoogleDriveTransfer => {
        const job: GoogleTransferJob = {
          id: `tr-${++this.seq}`,
          batchId: row.batchId,
          direction: row.direction,
          status: row.status ?? 'queued',
          name: row.name,
          sizeBytes: row.sizeBytes ?? null,
          error: row.error ?? null,
          documentId: row.documentId ?? null,
          driveFileId: row.driveFileId ?? null,
          webViewLink: null,
          attempts: 0,
          createdAt: 'now',
          updatedAt: 'now',
          userId: row.userId,
          actor: row.actor,
          driveMimeType: row.driveMimeType ?? null,
          exportFormat: row.exportFormat ?? null,
          erpFolderId: row.erpFolderId ?? null,
          driveFolderId: row.driveFolderId ?? null,
        };
        this.transferRows.set(job.id, job);
        return job;
      }),
    claim: async (_t: string, limit: number) => {
      const picked = [...this.transferRows.values()].filter((row) => row.status === 'queued').slice(0, limit);
      for (const row of picked) this.transferRows.set(row.id, { ...row, status: 'running', attempts: row.attempts + 1 });
      return picked.map((row) => this.transferRows.get(row.id) as GoogleTransferJob);
    },
    extendLease: async () => undefined,
    finish: async (_t: string, id: string, result: GoogleTransferResult) => {
      const row = this.transferRows.get(id);
      if (!row) return;
      this.transferRows.set(id, {
        ...row,
        status: result.status,
        error: result.error ?? null,
        documentId: result.documentId ?? row.documentId,
        driveFileId: result.driveFileId ?? row.driveFileId,
        webViewLink: result.webViewLink ?? row.webViewLink,
        sizeBytes: result.sizeBytes ?? row.sizeBytes,
      });
    },
    listForUser: async (_t: string, userId: string, batchId?: string) =>
      [...this.transferRows.values()].filter((row) => row.userId === userId && (!batchId || row.batchId === batchId)),
    find: async (_t: string, id: string) => this.transferRows.get(id),
    requeue: async (_t: string, id: string) => {
      const row = this.transferRows.get(id);
      if (row?.status === 'failed') this.transferRows.set(id, { ...row, status: 'queued', error: null, attempts: 0 });
    },
    remove: async (_t: string, id: string) => void this.transferRows.delete(id),
    hasPending: async (_t: string, userId: string) => [...this.transferRows.values()].some((row) => row.userId === userId && row.status === 'queued'),
  };
}
