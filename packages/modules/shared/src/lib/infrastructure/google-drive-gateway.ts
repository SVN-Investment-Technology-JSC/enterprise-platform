import {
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
  type GoogleDriveGateway,
  type GoogleOpenedContent,
  type GoogleTokenSet,
  type GoogleUploadInput,
} from '../application/google-drive.port.js';

/** Các địa chỉ của Google; test thay bằng máy chủ giả. */
export interface GoogleEndpoints {
  readonly authorize: string;
  readonly token: string;
  readonly revoke: string;
  readonly userInfo: string;
  readonly drive: string;
  readonly upload: string;
}

export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  userInfo: 'https://openidconnect.googleapis.com/v1/userinfo',
  drive: 'https://www.googleapis.com/drive/v3',
  upload: 'https://www.googleapis.com/upload/drive/v3',
};

export interface GoogleGatewayOptions {
  readonly endpoints?: GoogleEndpoints;
  readonly fetcher?: typeof fetch;
  /** Mỗi đoạn tải lên: bội của 256 KiB. Mặc định 8 MiB. */
  readonly uploadChunkBytes?: number;
  /** Thử lại mỗi đoạn khi mạng đứt hoặc Google 5xx. Mặc định 4 lần. */
  readonly uploadAttempts?: number;
  /** Chờ giữa các lần thử (ms), nhân đôi mỗi lần. Mặc định 500. */
  readonly retryDelayMs?: number;
  readonly requestTimeoutMs?: number;
}

const FILE_FIELDS = 'id,name,mimeType,size,modifiedTime,webViewLink,iconLink,thumbnailLink,owners(displayName)';
const FILE_ID = /^[A-Za-z0-9_-]{2,200}$/;

/** Chuỗi trong truy vấn `q` của Drive: bọc nháy đơn, thoát `\` và `'`. */
function quote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** Id tệp đưa vào URL và truy vấn: chỉ nhận ký tự của id Google, để không chèn được truy vấn. */
export function assertFileId(fileId: string): string {
  if (!FILE_ID.test(fileId) && fileId !== 'root') {
    throw new GoogleApiError(400, 'invalidFileId', 'Mã tệp Google Drive không hợp lệ.');
  }
  return fileId;
}

interface RawFile {
  id: string;
  name?: string;
  mimeType?: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  iconLink?: string;
  thumbnailLink?: string;
  owners?: { displayName?: string }[];
}

function toFile(raw: RawFile): GoogleDriveFile {
  const mimeType = raw.mimeType ?? 'application/octet-stream';
  return {
    id: raw.id,
    name: raw.name ?? '(không tên)',
    mimeType,
    isFolder: mimeType === GOOGLE_FOLDER_MIME,
    sizeBytes: raw.size !== undefined && Number.isFinite(Number(raw.size)) ? Number(raw.size) : undefined,
    modifiedAt: raw.modifiedTime,
    webViewLink: raw.webViewLink,
    iconLink: raw.iconLink,
    thumbnailLink: raw.thumbnailLink,
    owner: raw.owners?.[0]?.displayName,
    isGoogleApp: isGoogleAppMime(mimeType),
  };
}

/** Đọc đúng `size` byte từ một luồng bất đồng bộ; phần dư giữ lại cho lần đọc sau. */
class ChunkReader {
  private readonly iterator: AsyncIterator<Uint8Array | string>;
  private rest: Buffer = Buffer.alloc(0);
  private ended = false;

  constructor(source: AsyncIterable<Uint8Array | string>) {
    this.iterator = source[Symbol.asyncIterator]();
  }

  async read(size: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    let have = 0;
    if (this.rest.length > 0) {
      parts.push(this.rest);
      have = this.rest.length;
      this.rest = Buffer.alloc(0);
    }
    while (have < size && !this.ended) {
      const next = await this.iterator.next();
      if (next.done) {
        this.ended = true;
        break;
      }
      const buffer = typeof next.value === 'string' ? Buffer.from(next.value) : Buffer.from(next.value);
      parts.push(buffer);
      have += buffer.length;
    }
    const all = Buffer.concat(parts, have);
    if (all.length > size) {
      this.rest = all.subarray(size);
      return all.subarray(0, size);
    }
    return all;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Cổng Google thật, gọi HTTP bằng `fetch`. Không giữ trạng thái; mã truy cập do bên gọi cấp mỗi lời gọi. */
export class HttpGoogleDriveGateway implements GoogleDriveGateway {
  private readonly endpoints: GoogleEndpoints;
  private readonly fetcher: typeof fetch;
  private readonly chunkBytes: number;
  private readonly attempts: number;
  private readonly retryDelayMs: number;
  private readonly timeoutMs: number;

  constructor(options: GoogleGatewayOptions = {}) {
    this.endpoints = options.endpoints ?? GOOGLE_ENDPOINTS;
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
    const chunk = options.uploadChunkBytes ?? 8 * 1024 * 1024;
    this.chunkBytes = Math.max(256 * 1024, Math.floor(chunk / (256 * 1024)) * 256 * 1024);
    this.attempts = options.uploadAttempts ?? 4;
    this.retryDelayMs = options.retryDelayMs ?? 500;
    this.timeoutMs = options.requestTimeoutMs ?? 30_000;
  }

  authorizationUrl(
    config: Pick<GoogleDriveAppConfig, 'clientId' | 'redirectUri'>,
    params: { state: string; codeChallenge: string; scopes: readonly string[]; loginHint?: string },
  ): string {
    const url = new URL(this.endpoints.authorize);
    url.searchParams.set('client_id', config.clientId);
    url.searchParams.set('redirect_uri', config.redirectUri ?? '');
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', params.scopes.join(' '));
    url.searchParams.set('state', params.state);
    url.searchParams.set('code_challenge', params.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    // offline: có mã làm mới. consent + chọn tài khoản: luôn có mã làm mới mới và cho đổi tài khoản Google.
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent select_account');
    if (params.loginHint) url.searchParams.set('login_hint', params.loginHint);
    return url.toString();
  }

  async exchangeCode(config: GoogleDriveAppConfig, input: { code: string; codeVerifier: string }): Promise<GoogleTokenSet> {
    const body = await this.form(this.endpoints.token, {
      code: input.code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri ?? '',
      grant_type: 'authorization_code',
      code_verifier: input.codeVerifier,
    });
    return this.tokenSet(body);
  }

  async refresh(config: GoogleDriveAppConfig, refreshToken: string): Promise<Omit<GoogleTokenSet, 'refreshToken'>> {
    const body = await this.form(this.endpoints.token, {
      refresh_token: refreshToken,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: 'refresh_token',
    });
    const { accessToken, expiresInSeconds, scope } = this.tokenSet(body);
    return { accessToken, expiresInSeconds, scope };
  }

  async revoke(token: string): Promise<void> {
    await this.form(this.endpoints.revoke, { token });
  }

  async userInfo(accessToken: string): Promise<{ sub: string; email: string; name?: string }> {
    const response = await this.send(this.endpoints.userInfo, { headers: this.auth(accessToken) });
    const body = (await response.json()) as { sub?: string; email?: string; name?: string };
    if (!body.sub || !body.email) throw new GoogleApiError(502, 'userinfo', 'Google không trả thông tin tài khoản.');
    return { sub: body.sub, email: body.email, name: body.name };
  }

  async list(accessToken: string, query: GoogleBrowseQuery): Promise<GoogleDriveListing> {
    const clauses = ['trashed = false'];
    let orderBy = 'folder,name_natural';
    if (query.search?.trim()) {
      clauses.push(`name contains ${quote(query.search.trim().slice(0, 200))}`);
    }
    if (query.parentId) {
      clauses.push(`${quote(assertFileId(query.parentId))} in parents`);
    } else if (!query.search?.trim()) {
      if (query.view === 'mine') clauses.push(`'root' in parents`);
      else if (query.view === 'shared') clauses.push('sharedWithMe = true');
      else {
        clauses.push('viewedByMeTime != null', `mimeType != ${quote(GOOGLE_FOLDER_MIME)}`);
        orderBy = 'viewedByMeTime desc';
      }
    }
    if (query.search?.trim() && !query.parentId) {
      if (query.view === 'mine') clauses.push(`'me' in owners`);
      else if (query.view === 'shared') clauses.push('sharedWithMe = true');
      else orderBy = 'viewedByMeTime desc';
    }
    const url = new URL(`${this.endpoints.drive}/files`);
    url.searchParams.set('q', clauses.join(' and '));
    url.searchParams.set('fields', `nextPageToken,files(${FILE_FIELDS})`);
    url.searchParams.set('orderBy', orderBy);
    url.searchParams.set('pageSize', String(Math.min(Math.max(query.pageSize ?? 50, 1), 200)));
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    url.searchParams.set('corpora', query.parentId ? 'allDrives' : 'user');
    if (query.pageToken) url.searchParams.set('pageToken', query.pageToken);
    const response = await this.send(url.toString(), { headers: this.auth(accessToken) });
    const body = (await response.json()) as { files?: RawFile[]; nextPageToken?: string };
    return { items: (body.files ?? []).map(toFile), nextPageToken: body.nextPageToken };
  }

  async getFile(accessToken: string, fileId: string): Promise<GoogleDriveFile> {
    const url = new URL(`${this.endpoints.drive}/files/${assertFileId(fileId)}`);
    url.searchParams.set('fields', FILE_FIELDS);
    url.searchParams.set('supportsAllDrives', 'true');
    const response = await this.send(url.toString(), { headers: this.auth(accessToken) });
    return toFile((await response.json()) as RawFile);
  }

  async open(
    accessToken: string,
    fileId: string,
    options: { exportMimeType?: string; range?: string; signal?: AbortSignal },
  ): Promise<GoogleOpenedContent> {
    const id = assertFileId(fileId);
    const url = new URL(
      options.exportMimeType ? `${this.endpoints.drive}/files/${id}/export` : `${this.endpoints.drive}/files/${id}`,
    );
    if (options.exportMimeType) url.searchParams.set('mimeType', options.exportMimeType);
    else url.searchParams.set('alt', 'media');
    url.searchParams.set('supportsAllDrives', 'true');
    const headers: Record<string, string> = { ...this.auth(accessToken) };
    // Xuất từ Google Docs/Sheets/Slides sinh nội dung tại chỗ, không có Range.
    if (options.range && !options.exportMimeType) headers.range = options.range;
    const response = await this.send(url.toString(), { headers, signal: options.signal }, { stream: true });
    if (!response.body) throw new GoogleApiError(502, 'emptyBody', 'Google không trả nội dung tệp.');
    const length = Number(response.headers.get('content-length'));
    return {
      status: response.status,
      body: Readable.fromWeb(response.body as never),
      contentType: response.headers.get('content-type') ?? options.exportMimeType ?? 'application/octet-stream',
      contentLength: Number.isFinite(length) && response.headers.has('content-length') ? length : undefined,
      contentRange: response.headers.get('content-range') ?? undefined,
    };
  }

  async ensureFolder(accessToken: string, name: string): Promise<{ id: string }> {
    const search = new URL(`${this.endpoints.drive}/files`);
    search.searchParams.set(
      'q',
      `name = ${quote(name)} and mimeType = ${quote(GOOGLE_FOLDER_MIME)} and 'root' in parents and trashed = false`,
    );
    search.searchParams.set('fields', 'files(id)');
    search.searchParams.set('pageSize', '1');
    const found = (await (await this.send(search.toString(), { headers: this.auth(accessToken) })).json()) as { files?: { id: string }[] };
    if (found.files?.[0]) return { id: found.files[0].id };
    const created = await this.send(`${this.endpoints.drive}/files?fields=id&supportsAllDrives=true`, {
      method: 'POST',
      headers: { ...this.auth(accessToken), 'content-type': 'application/json' },
      body: JSON.stringify({ name, mimeType: GOOGLE_FOLDER_MIME }),
    });
    return { id: ((await created.json()) as { id: string }).id };
  }

  async upload(accessToken: string, input: GoogleUploadInput): Promise<{ id: string; webViewLink?: string }> {
    const metadata = { name: input.name, ...(input.parentId ? { parents: [assertFileId(input.parentId)] } : {}) };
    const start = await this.send(
      `${this.endpoints.upload}/files?uploadType=resumable&supportsAllDrives=true&fields=id,webViewLink`,
      {
        method: 'POST',
        headers: {
          ...this.auth(accessToken),
          'content-type': 'application/json; charset=UTF-8',
          'x-upload-content-type': input.mimeType,
          'x-upload-content-length': String(input.sizeBytes),
        },
        body: JSON.stringify(metadata),
        signal: input.signal,
      },
    );
    const location = start.headers.get('location');
    // Phiên tải lên chỉ được trỏ về chính máy chủ tải lên của Google (không đi theo địa chỉ lạ).
    if (!location || new URL(location).origin !== new URL(this.endpoints.upload).origin) {
      throw new GoogleApiError(502, 'uploadSession', 'Google không mở được phiên tải lên.');
    }

    const total = input.sizeBytes;
    const reader = new ChunkReader(input.body);
    if (total === 0) {
      const done = await this.send(location, { method: 'PUT', headers: { 'content-length': '0' }, signal: input.signal });
      return this.uploaded(done);
    }
    let offset = 0;
    while (offset < total) {
      const chunk = await reader.read(Math.min(this.chunkBytes, total - offset));
      if (chunk.length === 0) throw new GoogleApiError(0, 'sourceEnded', 'Nguồn tệp kết thúc sớm hơn dung lượng đã khai.');
      const result = await this.putChunk(location, chunk, offset, total, input.signal);
      if (result.done) return result.done;
      offset = result.next;
    }
    throw new GoogleApiError(502, 'uploadIncomplete', 'Google chưa xác nhận tệp đã tải lên đủ.');
  }

  /** Gửi một đoạn, thử lại khi lỗi tạm: hỏi Google đã nhận tới đâu rồi chỉ gửi phần còn thiếu của đoạn. */
  private async putChunk(
    location: string,
    chunk: Buffer,
    offset: number,
    total: number,
    signal?: AbortSignal,
  ): Promise<{ done?: { id: string; webViewLink?: string }; next: number }> {
    const end = offset + chunk.length - 1;
    let from = offset;
    let lastError: unknown;
    for (let attempt = 0; attempt < this.attempts; attempt += 1) {
      if (attempt > 0) await sleep(this.retryDelayMs * 2 ** (attempt - 1));
      try {
        const part = chunk.subarray(from - offset);
        const response = await this.fetchRaw(location, {
          method: 'PUT',
          headers: { 'content-range': `bytes ${from}-${end}/${total}`, 'content-length': String(part.length) },
          body: part,
          signal,
        });
        if (response.status === 308) {
          const received = this.receivedBytes(response);
          if (received >= end + 1) return { next: end + 1 };
          from = Math.max(offset, received);
          lastError = new GoogleApiError(0, 'partial', 'Google mới nhận một phần đoạn.');
          continue;
        }
        if (response.ok) return { done: await this.uploaded(response), next: total };
        throw await this.toError(response);
      } catch (error) {
        if (signal?.aborted) throw error;
        if (error instanceof GoogleApiError && !error.isTransient) throw error;
        lastError = error;
        // Hỏi Google đã nhận tới đâu để không gửi lại phần đã có.
        try {
          const probe = await this.fetchRaw(location, { method: 'PUT', headers: { 'content-range': `bytes */${total}`, 'content-length': '0' }, signal });
          if (probe.status === 308) from = Math.min(Math.max(offset, this.receivedBytes(probe)), end + 1);
          else if (probe.ok) return { done: await this.uploaded(probe), next: total };
          if (from >= end + 1) return { next: end + 1 };
        } catch {
          // Vẫn chưa kết nối được: vòng sau thử tiếp.
        }
      }
    }
    if (lastError instanceof GoogleApiError) throw lastError;
    throw new GoogleApiError(0, 'network', lastError instanceof Error ? lastError.message : 'Mất kết nối tới Google.');
  }

  private receivedBytes(response: Response): number {
    const range = response.headers.get('range');
    const match = range ? /bytes=0-(\d+)/.exec(range) : null;
    return match ? Number(match[1]) + 1 : 0;
  }

  private async uploaded(response: Response): Promise<{ id: string; webViewLink?: string }> {
    const body = (await response.json()) as { id?: string; webViewLink?: string };
    if (!body.id) throw new GoogleApiError(502, 'uploadResult', 'Google không trả mã tệp sau khi tải lên.');
    return { id: body.id, webViewLink: body.webViewLink };
  }

  private auth(accessToken: string): Record<string, string> {
    return { authorization: `Bearer ${accessToken}` };
  }

  private tokenSet(body: Record<string, unknown>): GoogleTokenSet {
    const accessToken = typeof body.access_token === 'string' ? body.access_token : '';
    if (!accessToken) throw new GoogleApiError(502, 'token', 'Google không trả mã truy cập.');
    return {
      accessToken,
      expiresInSeconds: Number(body.expires_in) > 0 ? Number(body.expires_in) : 3600,
      refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : undefined,
      scope: typeof body.scope === 'string' ? body.scope : '',
    };
  }

  private async form(url: string, fields: Record<string, string>): Promise<Record<string, unknown>> {
    const response = await this.send(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    });
    const text = await response.text();
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }

  /** `fetch` có thời hạn; mạng hỏng thành `GoogleApiError(0)`. */
  private async fetchRaw(url: string, init: RequestInit, options: { stream?: boolean } = {}): Promise<Response> {
    const timeout = options.stream ? undefined : AbortSignal.timeout(this.timeoutMs);
    const signal = init.signal && timeout ? AbortSignal.any([init.signal, timeout]) : (init.signal ?? timeout);
    try {
      return await this.fetcher(url, { ...init, signal: signal ?? undefined });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw new GoogleApiError(0, 'network', error instanceof Error ? `Không kết nối được tới Google: ${error.message}` : 'Không kết nối được tới Google.');
    }
  }

  private async send(url: string, init: RequestInit, options: { stream?: boolean } = {}): Promise<Response> {
    const response = await this.fetchRaw(url, init, options);
    if (!response.ok) throw await this.toError(response);
    return response;
  }

  private async toError(response: Response): Promise<GoogleApiError> {
    let reason = `http${response.status}`;
    let message = `Google trả lỗi ${response.status}.`;
    try {
      const body = (await response.json()) as {
        error?: string | { message?: string; errors?: { reason?: string }[]; status?: string };
        error_description?: string;
      };
      if (typeof body.error === 'string') {
        reason = body.error;
        message = body.error_description ?? body.error;
      } else if (body.error) {
        reason = body.error.errors?.[0]?.reason ?? body.error.status ?? reason;
        message = body.error.message ?? message;
      }
    } catch {
      // Thân không phải JSON: giữ mã HTTP.
    }
    return new GoogleApiError(response.status, reason, message);
  }
}
