import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { SharedError } from '../domain/shared.error.js';
import type { SharedActor } from '../application/shared-actor.js';
import { GoogleDriveController } from './google-drive.controller.js';

const ACTOR: SharedActor = { tenantId: 't1', userId: 'u1', displayName: 'U', isTenantAdmin: false, canManage: false, canWriteDocuments: true, canDeleteDocuments: false };

describe('GoogleDriveController', () => {
  const calls: { method: string; args: unknown[] }[] = [];
  const drive = {
    completeConnection: jest.fn(),
    openContent: jest.fn(),
    status: jest.fn(async () => ({ enabled: true })),
  };
  const transfers = {};
  const controller = new GoogleDriveController(drive as never, transfers as never);
  let origin = '';
  let server: ReturnType<typeof createServer>;
  let handler: (request: IncomingMessage & { sharedActor?: SharedActor }, response: ServerResponse) => Promise<void>;

  beforeAll(async () => {
    server = createServer((request, response) => {
      (request as { sharedActor?: SharedActor }).sharedActor = ACTOR;
      handler(request as never, response).catch((error) => {
        response.statusCode = error?.status ?? 500;
        response.end(JSON.stringify(error?.response ?? { message: String(error) }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
  beforeEach(() => {
    calls.length = 0;
    drive.openContent.mockReset();
    drive.completeConnection.mockReset();
  });

  it('nội dung: chuyển tiếp luồng, tiêu đề đúng, không cho trình duyệt đoán loại, không lưu đệm; Range trả 206', async () => {
    drive.openContent.mockResolvedValue({
      status: 206,
      body: Readable.from([Buffer.from('234')]),
      contentType: 'application/pdf',
      contentLength: 3,
      contentRange: 'bytes 2-4/10',
      fileName: 'Hợp đồng.pdf',
      inline: true,
    });
    handler = (request, response) => controller.content(request as never, response, 'sc-1', 'preview', undefined);
    const response = await fetch(`${origin}/x`, { headers: { range: 'bytes=2-4' } });
    expect(response.status).toBe(206);
    expect(await response.text()).toBe('234');
    expect(response.headers.get('content-range')).toBe('bytes 2-4/10');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-disposition')).toMatch(/^inline;/);
    expect(response.headers.get('content-security-policy')).toContain('sandbox');
    expect(drive.openContent).toHaveBeenCalledWith(ACTOR, 'sc-1', expect.objectContaining({ mode: 'preview', range: 'bytes=2-4' }));
  });

  it('tải về luôn là attachment; tệp Google xuất ra không hứa hỗ trợ Range', async () => {
    drive.openContent.mockResolvedValue({ status: 200, body: Readable.from([Buffer.from('docx')]), contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', fileName: 'Biên bản.docx', inline: false });
    handler = (request, response) => controller.content(request as never, response, 'sc-1', 'download', 'office');
    const response = await fetch(`${origin}/x`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(response.headers.get('accept-ranges')).toBe('none');
    expect(response.headers.has('content-length')).toBe(false);
    expect(drive.openContent).toHaveBeenCalledWith(ACTOR, 'sc-1', expect.objectContaining({ mode: 'download', format: 'office' }));
  });

  it('không có quyền trên Drive: trả JSON lỗi tiếng Việt (403), không rò nội dung', async () => {
    drive.openContent.mockRejectedValue(new SharedError('GOOGLE_DRIVE_NO_ACCESS', 'Tài khoản Google của bạn (b@gmail.test) chưa có quyền xem tệp này.', 403));
    handler = (request, response) => controller.content(request as never, response, 'sc-1', 'preview', undefined);
    const response = await fetch(`${origin}/x`);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ statusCode: 403, code: 'GOOGLE_DRIVE_NO_ACCESS', message: 'Tài khoản Google của bạn (b@gmail.test) chưa có quyền xem tệp này.' });
  });

  it('người xem đóng giữa chừng: huỷ luồng nguồn, không treo kết nối tới Google', async () => {
    const body = new Readable({ read() { /* không bao giờ hết */ } });
    body.push(Buffer.alloc(1024));
    drive.openContent.mockImplementation(async (_actor, _id, options: { signal: AbortSignal }) => {
      options.signal.addEventListener('abort', () => body.destroy());
      return { status: 200, body, contentType: 'video/mp4', fileName: 'v.mp4', inline: false };
    });
    handler = (request, response) => controller.content(request as never, response, 'sc-1', 'download', undefined);
    const abort = new AbortController();
    const pending = fetch(`${origin}/x`, { signal: abort.signal }).then((response) => response.arrayBuffer());
    await new Promise((resolve) => setTimeout(resolve, 100));
    abort.abort();
    await expect(pending).rejects.toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(body.destroyed).toBe(true);
  });

  it('callback: về trang Tài liệu kèm kết quả; lỗi mang thông báo; di động về deep link khi đã cấu hình', async () => {
    handler = (request, response) => {
      // Guard gắn tenant từ tiền tố của state (route callback không có phiên đăng nhập).
      (request as { googleCallbackTenant?: string }).googleCallbackTenant = 't1';
      return controller.callback(request as never, response, 'code', 'state');
    };
    drive.completeConnection.mockResolvedValue({ ok: true, returnTo: 'web' });
    const ok = await fetch(`${origin}/x`, { redirect: 'manual' });
    expect(ok.status).toBe(302);
    expect(ok.headers.get('location')).toBe('/modules/shared?gdrive=ok#google-drive');
    expect(drive.completeConnection).toHaveBeenCalledWith('t1', { code: 'code', state: 'state', error: undefined });

    drive.completeConnection.mockResolvedValue({ ok: false, returnTo: 'web', message: 'Bạn đã từ chối cấp quyền Google Drive.' });
    const denied = await fetch(`${origin}/x`, { redirect: 'manual' });
    const location = new URL(denied.headers.get('location') as string, 'http://x');
    expect(location.searchParams.get('gdrive')).toBe('error');
    expect(location.searchParams.get('message')).toContain('từ chối');
    expect(location.hash).toBe('#google-drive');

    drive.completeConnection.mockResolvedValue({ ok: true, returnTo: 'mobile', mobileReturnUrl: 'svnerp://google-drive' });
    expect((await fetch(`${origin}/x`, { redirect: 'manual' })).headers.get('location')).toBe('svnerp://google-drive?gdrive=ok');
    // Chọn mobile nhưng chưa cấu hình deep link: quay về web.
    drive.completeConnection.mockResolvedValue({ ok: true, returnTo: 'mobile', mobileReturnUrl: null });
    expect((await fetch(`${origin}/x`, { redirect: 'manual' })).headers.get('location')).toBe('/modules/shared?gdrive=ok#google-drive');
    // Tính năng tắt (ném lỗi): vẫn về trang Tài liệu với thông báo, không lộ lỗi hệ thống.
    drive.completeConnection.mockRejectedValue(new SharedError('GOOGLE_DRIVE_DISABLED', 'Google Drive chưa được bật cho công ty của bạn.', 404));
    const off = await fetch(`${origin}/x`, { redirect: 'manual' });
    expect(new URL(off.headers.get('location') as string, 'http://x').searchParams.get('message')).toContain('chưa được bật');
  });

  it('callback không gắn được tenant (state sai dạng, tenant lạ): về trang Tài liệu kèm lỗi, không gọi dịch vụ', async () => {
    handler = (request, response) => controller.callback(request as never, response, 'code', 'bay-bo');
    const response = await fetch(`${origin}/x`, { redirect: 'manual' });
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location') as string, 'http://x');
    expect(location.searchParams.get('gdrive')).toBe('error');
    expect(drive.completeConnection).not.toHaveBeenCalled();
  });

  it('thiếu danh tính (guard chưa gắn actor) thì 401, không gọi dịch vụ', async () => {
    await expect(controller.status({} as never)).rejects.toMatchObject({ status: 401 });
    expect(drive.status).not.toHaveBeenCalled();
  });
});
