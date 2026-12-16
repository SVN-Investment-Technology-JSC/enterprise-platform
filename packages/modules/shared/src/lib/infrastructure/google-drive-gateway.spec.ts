import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { GoogleApiError } from '../application/google-drive.port.js';
import { HttpGoogleDriveGateway, type GoogleEndpoints } from './google-drive-gateway.js';

const CONFIG = {
  configured: true as const,
  clientId: 'cid',
  clientSecret: 'csecret',
  pickerApiKey: null,
  pickerAppId: null,
  mode: 'browse' as const,
  mobileReturnUrl: null,
  redirectUri: 'https://erp.example/cb',
};

interface Recorded {
  method: string;
  url: URL;
  headers: IncomingMessage['headers'];
  body: Buffer;
}

/** Máy chủ Google giả qua HTTP thật: kiểm gateway gửi đúng yêu cầu và xử lý đúng phản hồi, kể cả đứt giữa chừng khi tải lên. */
class FakeGoogleServer {
  readonly requests: Recorded[] = [];
  server!: Server;
  origin = '';
  uploaded = Buffer.alloc(0);
  /** Lần PUT đoạn thứ n (từ 1) trả 503 sau khi đã nhận `keep` byte đầu của đoạn. */
  failChunk?: { at: number; keep: number };
  /** Mọi đoạn tải lên đều trả 503 (Google hỏng kéo dài). */
  alwaysFail = false;
  private puts = 0;
  sessionLocation?: string;

  async start() {
    this.server = createServer((request, response) => void this.handle(request, response));
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop() {
    return new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  get endpoints(): GoogleEndpoints {
    return {
      authorize: `${this.origin}/auth`,
      token: `${this.origin}/token`,
      revoke: `${this.origin}/revoke`,
      userInfo: `${this.origin}/userinfo`,
      drive: `${this.origin}/drive/v3`,
      upload: `${this.origin}/upload/drive/v3`,
    };
  }

  private json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(JSON.stringify(body));
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
    const body = Buffer.concat(chunks);
    const url = new URL(request.url ?? '/', this.origin);
    this.requests.push({ method: request.method ?? 'GET', url, headers: request.headers, body });
    const path = url.pathname;
    if (path === '/token') {
      const form = new URLSearchParams(body.toString());
      if (form.get('refresh_token') === 'bad') return this.json(response, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
      if (form.get('grant_type') === 'authorization_code' && !form.get('code_verifier')) return this.json(response, 400, { error: 'invalid_request' });
      return this.json(response, 200, {
        access_token: 'at-1',
        expires_in: 3599,
        refresh_token: form.get('grant_type') === 'authorization_code' ? 'rt-1' : undefined,
        scope: 'https://www.googleapis.com/auth/drive.file',
      });
    }
    if (path === '/revoke') return this.json(response, 200, {});
    if (path === '/userinfo') return this.json(response, 200, { sub: '123', email: 'a@gmail.test', name: 'A' });
    if (path === '/drive/v3/files' && request.method === 'GET') {
      if (url.searchParams.get('q')?.includes("name = 'SVN ERP'")) return this.json(response, 200, { files: [] });
      return this.json(response, 200, { files: [{ id: 'x1', name: 'Tệp.pdf', mimeType: 'application/pdf', size: '12', owners: [{ displayName: 'Chủ' }] }], nextPageToken: 'next' });
    }
    if (path === '/drive/v3/files' && request.method === 'POST') return this.json(response, 200, { id: 'created-folder' });
    const fileMatch = /^\/drive\/v3\/files\/([^/]+)(\/export)?$/.exec(path);
    if (fileMatch) {
      const id = fileMatch[1];
      if (id === 'missing') return this.json(response, 404, { error: { code: 404, message: 'File not found: missing.', errors: [{ reason: 'notFound' }] } });
      if (id === 'denied') return this.json(response, 403, { error: { code: 403, message: 'Forbidden', errors: [{ reason: 'forbidden' }] } });
      if (url.searchParams.get('alt') === 'media' || fileMatch[2]) {
        const content = Buffer.from('0123456789');
        const range = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? '');
        if (range && !fileMatch[2]) {
          const end = range[2] ? Number(range[2]) : content.length - 1;
          response.writeHead(206, { 'content-type': 'application/pdf', 'content-range': `bytes ${range[1]}-${end}/10`, 'content-length': String(end - Number(range[1]) + 1) });
          return void response.end(content.subarray(Number(range[1]), end + 1));
        }
        response.writeHead(200, { 'content-type': fileMatch[2] ? String(url.searchParams.get('mimeType')) : 'application/pdf', 'content-length': String(content.length) });
        return void response.end(content);
      }
      return this.json(response, 200, { id, name: 'Tệp', mimeType: 'application/pdf', size: '10' });
    }
    if (path === '/upload/drive/v3/files' && request.method === 'POST') {
      this.puts = 0;
      this.uploaded = Buffer.alloc(0);
      return void (response.writeHead(200, { location: this.sessionLocation ?? `${this.origin}/upload/session/1` }), response.end());
    }
    if (path === '/upload/session/1' && request.method === 'PUT') return this.chunk(request, body, response);
    this.json(response, 404, { error: 'unknown' });
  }

  private chunk(request: IncomingMessage, body: Buffer, response: ServerResponse) {
    const range = String(request.headers['content-range'] ?? '');
    if (range.startsWith('bytes */')) {
      // Hỏi vị trí: đã nhận bao nhiêu.
      if (this.uploaded.length === 0) return void (response.writeHead(308), response.end());
      return void (response.writeHead(308, { range: `bytes=0-${this.uploaded.length - 1}` }), response.end());
    }
    const match = /bytes (\d+)-(\d+)\/(\d+)/.exec(range);
    if (!match) {
      // Tệp rỗng.
      return this.json(response, 200, { id: 'empty-1' });
    }
    this.puts += 1;
    if (this.alwaysFail) return void (response.writeHead(503), response.end());
    const start = Number(match[1]);
    if (this.failChunk?.at === this.puts) {
      const keep = this.failChunk.keep;
      this.failChunk = undefined;
      this.uploaded = Buffer.concat([this.uploaded.subarray(0, start), body.subarray(0, keep)]);
      return void (response.writeHead(503), response.end());
    }
    this.uploaded = Buffer.concat([this.uploaded.subarray(0, start), body]);
    const total = Number(match[3]);
    if (this.uploaded.length >= total) return this.json(response, 200, { id: 'up-1', webViewLink: 'https://drive.google.com/file/d/up-1/view' });
    response.writeHead(308, { range: `bytes=0-${this.uploaded.length - 1}` });
    response.end();
  }
}

describe('HttpGoogleDriveGateway (Google giả qua HTTP)', () => {
  const google = new FakeGoogleServer();
  beforeAll(() => google.start());
  afterAll(() => google.stop());
  beforeEach(() => {
    google.requests.length = 0;
    google.failChunk = undefined;
    google.alwaysFail = false;
    google.sessionLocation = undefined;
  });
  const gateway = () => new HttpGoogleDriveGateway({ endpoints: google.endpoints, uploadChunkBytes: 256 * 1024, retryDelayMs: 1 });

  it('địa chỉ đồng ý: PKCE S256, offline, chọn tài khoản, đúng phạm vi và state', () => {
    const url = new URL(gateway().authorizationUrl(CONFIG, { state: 's1', codeChallenge: 'ch', scopes: ['a', 'b'] }));
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'cid',
      redirect_uri: 'https://erp.example/cb',
      response_type: 'code',
      scope: 'a b',
      state: 's1',
      code_challenge: 'ch',
      code_challenge_method: 'S256',
      access_type: 'offline',
      prompt: 'consent select_account',
    });
  });

  it('đổi mã: gửi code_verifier và client secret theo form; làm mới; thu hồi', async () => {
    const tokens = await gateway().exchangeCode(CONFIG, { code: 'c', codeVerifier: 'v' });
    expect(tokens).toMatchObject({ accessToken: 'at-1', refreshToken: 'rt-1', expiresInSeconds: 3599 });
    const form = new URLSearchParams(google.requests[0].body.toString());
    expect(Object.fromEntries(form)).toMatchObject({ code: 'c', code_verifier: 'v', client_id: 'cid', client_secret: 'csecret', grant_type: 'authorization_code' });
    expect((await gateway().refresh(CONFIG, 'rt-1')).accessToken).toBe('at-1');
    await gateway().revoke('rt-1');
    expect(google.requests.at(-1)?.url.pathname).toBe('/revoke');
  });

  it('refresh token bị thu hồi: lỗi nhận ra được (isRevoked), không phải lỗi chung', async () => {
    const error = await gateway().refresh(CONFIG, 'bad').catch((cause) => cause as GoogleApiError);
    expect(error).toBeInstanceOf(GoogleApiError);
    expect(error).toMatchObject({ status: 400, reason: 'invalid_grant', isRevoked: true, isTransient: false });
  });

  it('liệt kê: Của tôi, Được chia sẻ, Gần đây, tìm theo tên; thoát ký tự trong truy vấn', async () => {
    const g = gateway();
    await g.list('at', { view: 'mine' });
    expect(google.requests.at(-1)?.url.searchParams.get('q')).toBe("trashed = false and 'root' in parents");
    await g.list('at', { view: 'shared' });
    expect(google.requests.at(-1)?.url.searchParams.get('q')).toBe('trashed = false and sharedWithMe = true');
    await g.list('at', { view: 'recent' });
    expect(google.requests.at(-1)?.url.searchParams.get('orderBy')).toBe('viewedByMeTime desc');
    await g.list('at', { view: 'mine', search: "o'neil\\x" });
    expect(google.requests.at(-1)?.url.searchParams.get('q')).toContain("name contains 'o\\'neil\\\\x'");
    const listing = await g.list('at', { view: 'mine', parentId: 'folderId123' });
    expect(google.requests.at(-1)?.url.searchParams.get('q')).toContain("'folderId123' in parents");
    expect(listing.items[0]).toMatchObject({ id: 'x1', name: 'Tệp.pdf', sizeBytes: 12, owner: 'Chủ', isFolder: false });
    expect(listing.nextPageToken).toBe('next');
    expect(google.requests.at(-1)?.headers.authorization).toBe('Bearer at');
    // Không cho chèn truy vấn qua mã thư mục.
    await expect(g.list('at', { view: 'mine', parentId: "x' or 'a' in parents" })).rejects.toMatchObject({ reason: 'invalidFileId' });
  });

  it('lấy tệp: 404 và 403 thành lỗi nhận ra được', async () => {
    await expect(gateway().getFile('at', 'missing')).rejects.toMatchObject({ isNotFound: true });
    await expect(gateway().getFile('at', 'denied')).rejects.toMatchObject({ isForbidden: true });
    await expect(gateway().getFile('at', '../../x')).rejects.toMatchObject({ reason: 'invalidFileId' });
  });

  it('mở nội dung: chuyển Range cho Google và trả luồng; xuất Google Docs không gửi Range', async () => {
    const g = gateway();
    const partial = await g.open('at', 'abc12', { range: 'bytes=2-4' });
    expect(google.requests.at(-1)?.headers.range).toBe('bytes=2-4');
    expect(partial).toMatchObject({ status: 206, contentRange: 'bytes 2-4/10', contentLength: 3 });
    expect(await read(partial.body)).toBe('234');
    const exported = await g.open('at', 'abc12', { exportMimeType: 'application/pdf', range: 'bytes=2-4' });
    expect(google.requests.at(-1)?.url.pathname).toBe('/drive/v3/files/abc12/export');
    expect(google.requests.at(-1)?.url.searchParams.get('mimeType')).toBe('application/pdf');
    expect(google.requests.at(-1)?.headers.range).toBeUndefined();
    expect(exported.status).toBe(200);
    expect(await read(exported.body)).toBe('0123456789');
  });

  it('tìm hoặc tạo thư mục "SVN ERP" ở gốc Drive', async () => {
    expect(await gateway().ensureFolder('at', 'SVN ERP')).toEqual({ id: 'created-folder' });
  });

  it('tải lên theo phiên nối lại, từng đoạn, tệp lớn không đọc cả vào bộ nhớ', async () => {
    const content = Buffer.alloc(600 * 1024, 7);
    const result = await gateway().upload('at', { name: 'lon.bin', mimeType: 'application/octet-stream', parentId: 'parent1', sizeBytes: content.length, body: sourceOf(content, 100 * 1024) });
    expect(result).toEqual({ id: 'up-1', webViewLink: 'https://drive.google.com/file/d/up-1/view' });
    expect(google.uploaded.equals(content)).toBe(true);
    const start = google.requests.find((request) => request.method === 'POST' && request.url.pathname.endsWith('/files'));
    expect(JSON.parse(start?.body.toString() ?? '{}')).toEqual({ name: 'lon.bin', parents: ['parent1'] });
    expect(start?.headers['x-upload-content-length']).toBe(String(content.length));
    const ranges = google.requests.filter((request) => request.method === 'PUT').map((request) => request.headers['content-range']);
    expect(ranges).toEqual([`bytes 0-${256 * 1024 - 1}/${content.length}`, `bytes ${256 * 1024}-${512 * 1024 - 1}/${content.length}`, `bytes ${512 * 1024}-${content.length - 1}/${content.length}`]);
  });

  it('đứt mạng giữa chừng (503 sau khi nhận một phần đoạn): hỏi vị trí, gửi tiếp phần còn thiếu, tệp cuối đủ byte', async () => {
    const content = Buffer.from(Array.from({ length: 600 * 1024 }, (_, index) => index % 251));
    google.failChunk = { at: 2, keep: 100 * 1024 };
    const result = await gateway().upload('at', { name: 'lon.bin', mimeType: 'application/octet-stream', sizeBytes: content.length, body: sourceOf(content, 50 * 1024) });
    expect(result.id).toBe('up-1');
    expect(google.uploaded.equals(content)).toBe(true);
    const puts = google.requests.filter((request) => request.method === 'PUT');
    // Có lần hỏi vị trí (`bytes */total`) giữa các đoạn.
    expect(puts.some((request) => String(request.headers['content-range']).startsWith('bytes */'))).toBe(true);
  });

  it('tải lên hỏng kéo dài: thử vài lần rồi ném lỗi tạm để người dùng bấm "Thử lại"', async () => {
    const dead = new HttpGoogleDriveGateway({ endpoints: google.endpoints, uploadChunkBytes: 256 * 1024, retryDelayMs: 1, uploadAttempts: 3 });
    google.alwaysFail = true;
    await expect(dead.upload('at', { name: 'x', mimeType: 'text/plain', sizeBytes: 3, body: sourceOf(Buffer.from('abc'), 3) })).rejects.toMatchObject({ status: 503, isTransient: true });
    expect(google.requests.filter((request) => request.method === 'PUT' && !String(request.headers['content-range']).startsWith('bytes */'))).toHaveLength(3);
  });

  it('không đi theo phiên tải lên trỏ ra ngoài máy chủ Google', async () => {
    google.sessionLocation = 'https://ke-xau.example/upload/session';
    await expect(gateway().upload('at', { name: 'x', mimeType: 'text/plain', sizeBytes: 3, body: sourceOf(Buffer.from('abc'), 3) })).rejects.toMatchObject({ reason: 'uploadSession' });
  });

  it('tệp rỗng: một lượt PUT không có Content-Range', async () => {
    const result = await gateway().upload('at', { name: 'rong', mimeType: 'text/plain', sizeBytes: 0, body: sourceOf(Buffer.alloc(0), 1) });
    expect(result.id).toBe('empty-1');
  });

  it('máy chủ Google không kết nối được: lỗi mạng nhận ra là lỗi tạm', async () => {
    const offline = new HttpGoogleDriveGateway({ endpoints: { ...google.endpoints, drive: 'http://127.0.0.1:9/drive/v3' } });
    await expect(offline.getFile('at', 'abc12')).rejects.toMatchObject({ status: 0, isTransient: true });
  });
});

async function* sourceOf(content: Buffer, size: number): AsyncGenerator<Buffer> {
  for (let offset = 0; offset < content.length; offset += size) yield content.subarray(offset, offset + size);
}

async function read(stream: AsyncIterable<unknown>): Promise<string> {
  const parts: Buffer[] = [];
  for await (const chunk of stream) parts.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(parts).toString();
}
