import { GOOGLE_DRIVE_SCOPES, GOOGLE_FOLDER_MIME } from '@enterprise-platform/contracts-shared';
import { GoogleDriveSecrets } from '../infrastructure/google-drive-secrets.js';
import { APP_CONFIG, FakeGoogle, FeatureFlag, GoogleDriveAppReader, MemoryGoogleDriveStore } from '../../test-support/google-drive-fakes.js';
import { GoogleDriveService } from './google-drive.service.js';
import type { SharedActor } from './shared-actor.js';

const TENANT = 'tenant-1';
const SECRET = 'một-khoá-gốc-giả-đủ-dài-cho-bài-kiểm-tra-0123456789';
const FOLDER = 'folder-1';

const actorOf = (userId: string, patch: Partial<SharedActor> = {}): SharedActor => ({
  tenantId: TENANT,
  userId,
  displayName: userId,
  isTenantAdmin: false,
  canManage: false,
  canWriteDocuments: true,
  canDeleteDocuments: false,
  canDownloadDocuments: false,
  ...patch,
});

function build(options: { mode?: 'picker' | 'browse'; roles?: Record<string, Record<string, string>>; secrets?: boolean } = {}) {
  const store = new MemoryGoogleDriveStore();
  const google = new FakeGoogle();
  const feature = new FeatureFlag(true);
  const appConfig = new GoogleDriveAppReader({ ...APP_CONFIG, mode: options.mode ?? 'browse' });
  const log: { action: string; details?: Record<string, unknown>; actor: string }[] = [];
  const roles = options.roles ?? {};
  const service = new GoogleDriveService({
    store,
    google,
    gateway: google,
    shared: { adminLog: { record: async (_t: string, user: string, entry: { action: string; details?: Record<string, unknown> }) => void log.push({ ...entry, actor: user }) } } as never,
    appConfig,
    feature,
    secrets: options.secrets === false ? undefined : GoogleDriveSecrets.fromSecret(SECRET),
    access: {
      forActor: async (actor: SharedActor) => ({ everything: false, folders: [], roleOf: (id: string | undefined) => (id ? roles[actor.userId]?.[id] : undefined) }),
    } as never,
  } as never);
  return { service, store, google, feature, appConfig, log };
}

type Built = ReturnType<typeof build>;

async function connect(built: Built, actor: SharedActor, email: string, level?: 'file' | 'readonly') {
  const { authUrl } = await built.service.connect(actor, { level });
  const state = new URL(authUrl).searchParams.get('state') as string;
  const code = built.google.consent(email, authUrl);
  return { state, code, result: await built.service.completeConnection(TENANT, { code, state }) };
}

describe('GoogleDriveService: kết nối và cô lập từng người', () => {
  it('tắt hoàn toàn khi tính năng tắt, thiếu cấu hình ứng dụng Google hoặc thiếu khoá mã hoá', async () => {
    for (const mutate of [
      (b: Built) => void (b.feature.on = false),
      (b: Built) => void (b.appConfig.value = undefined),
    ]) {
      const built = build();
      mutate(built);
      expect((await built.service.status(actorOf('a'))).enabled).toBe(false);
      await expect(built.service.connect(actorOf('a'), {})).rejects.toMatchObject({ code: 'GOOGLE_DRIVE_DISABLED', statusCode: 404 });
      await expect(built.service.listShortcuts(actorOf('a'), {})).rejects.toMatchObject({ code: 'GOOGLE_DRIVE_DISABLED' });
    }
    const noKey = build({ secrets: false });
    expect((await noKey.service.status(actorOf('a'))).enabled).toBe(false);
  });

  it('kết nối: lưu refresh token MÃ HOÁ, gắn (tenant, người dùng); trạng thái và phản hồi không có token', async () => {
    const built = build();
    const a = actorOf('user-a');
    const { result } = await connect(built, a, 'a@gmail.test', 'readonly');
    expect(result).toMatchObject({ ok: true, returnTo: 'web' });
    const row = built.store.conn.get('user-a');
    expect(row?.email).toBe('a@gmail.test');
    expect(row?.scopeLevel).toBe('readonly');
    const plain = [...built.google.refreshTokens.keys()][0];
    expect(row?.refreshTokenEnc).not.toContain(plain);
    const secrets = GoogleDriveSecrets.fromSecret(SECRET);
    expect(secrets.decrypt(row?.refreshTokenEnc as string, `${TENANT}:user-a`)).toBe(plain);
    // Chép bản mã sang người khác thì không giải mã được (gắn với tenant, người dùng).
    expect(() => secrets.decrypt(row?.refreshTokenEnc as string, `${TENANT}:user-b`)).toThrow();

    const status = await built.service.status(a);
    expect(status).toMatchObject({ enabled: true, connected: true, email: 'a@gmail.test', canBrowse: true, needsMorePermission: false });
    const everything = JSON.stringify([status, await built.service.pickerSession(a)]);
    expect(everything).not.toContain(plain);
    expect(everything).not.toContain('refreshToken');
    expect(everything).not.toContain(APP_CONFIG.clientSecret);
  });

  it('chế độ browse mà kết nối chỉ có quyền hẹp: không duyệt được, hiện "cấp thêm quyền"', async () => {
    const built = build({ mode: 'browse' });
    built.google.account('narrow@gmail.test', [GOOGLE_DRIVE_SCOPES.file]);
    const a = actorOf('user-a');
    await connect(built, a, 'narrow@gmail.test', 'file');
    expect(await built.service.status(a)).toMatchObject({ connected: true, scopeLevel: 'file', canBrowse: false, needsMorePermission: true });
    await expect(built.service.browse(a, { view: 'mine' })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('chế độ picker: mặc định xin quyền hẹp, không duyệt toàn Drive', async () => {
    const built = build({ mode: 'picker' });
    const a = actorOf('user-a');
    const { authUrl } = await built.service.connect(a, {});
    expect(new URL(authUrl).searchParams.get('scope')).toContain(GOOGLE_DRIVE_SCOPES.file);
    expect(new URL(authUrl).searchParams.get('scope')).not.toContain(GOOGLE_DRIVE_SCOPES.readonly);
    await expect(built.service.connect(a, { level: 'readonly' })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('state dùng một lần, có tiền tố tenant, gắn đúng người bắt đầu; state giả hoặc của tenant khác bị từ chối', async () => {
    const built = build();
    const a = actorOf('user-a');
    const { authUrl } = await built.service.connect(a, {});
    const state = new URL(authUrl).searchParams.get('state') as string;
    expect(state.startsWith(`${TENANT}.`)).toBe(true);
    expect(built.store.states.size).toBe(1);
    // Chỉ băm của state nằm trong DB, không có state gốc.
    expect([...built.store.states.keys()][0]).not.toContain(state);
    const code = built.google.consent('a@gmail.test', authUrl);
    // Ai chuyển `state` về callback (cookie của người khác, không cookie) thì kết nối vẫn chỉ thuộc người bắt đầu (A), không thuộc người gọi.
    expect((await built.service.completeConnection(TENANT, { code, state })).ok).toBe(true);
    expect([...built.store.conn.keys()]).toEqual(['user-a']);
    // state đã bị tiêu thụ nên không dùng lại được.
    expect((await built.service.completeConnection(TENANT, { code, state })).ok).toBe(false);
    expect((await built.service.completeConnection(TENANT, { code: 'x', state: `${TENANT}.khong-co` })).ok).toBe(false);
    expect((await built.service.completeConnection(TENANT, { code: 'x' })).ok).toBe(false);
  });

  it('kẻ xấu cầm state của người khác nhưng không có code Google của phiên đó thì không nối được gì (PKCE)', async () => {
    const built = build();
    const a = actorOf('user-a');
    const { authUrl } = await built.service.connect(a, {});
    const state = new URL(authUrl).searchParams.get('state') as string;
    // Mã Google xin cho một phiên khác (PKCE khác) không khớp mã xác minh của phiên của A.
    const other = await built.service.connect(actorOf('user-m'), {});
    const foreignCode = built.google.consent('ke-xau@gmail.test', other.authUrl);
    const result = await built.service.completeConnection(TENANT, { code: foreignCode, state });
    expect(result.ok).toBe(false);
    expect(built.store.conn.size).toBe(0);
  });

  it('người dùng từ chối ở Google: báo rõ, không lưu gì', async () => {
    const built = build();
    const a = actorOf('user-a');
    const { authUrl } = await built.service.connect(a, {});
    const state = new URL(authUrl).searchParams.get('state') as string;
    const result = await built.service.completeConnection(TENANT, { state, error: 'access_denied' });
    expect(result).toMatchObject({ ok: false });
    expect(result.message).toContain('từ chối');
    expect(built.store.conn.size).toBe(0);
  });

  it('trả deep link di động chỉ khi chọn mobile và đã cấu hình', async () => {
    const built = build();
    const a = actorOf('user-a');
    const { authUrl } = await built.service.connect(a, { returnTo: 'mobile' });
    const state = new URL(authUrl).searchParams.get('state') as string;
    const code = built.google.consent('a@gmail.test', authUrl);
    expect(await built.service.completeConnection(TENANT, { code, state })).toMatchObject({ ok: true, returnTo: 'mobile', mobileReturnUrl: 'svnerp://google-drive' });
  });

  it('ngắt kết nối: thu hồi mã ở Google, xoá khỏi DB, mã truy cập đã nhớ không dùng lại được', async () => {
    const built = build();
    const a = actorOf('user-a');
    await connect(built, a, 'a@gmail.test');
    const plain = [...built.google.refreshTokens.keys()][0];
    await built.service.disconnect(a);
    expect(built.google.revoked).toContain(plain);
    expect(built.store.conn.has('user-a')).toBe(false);
    expect((await built.service.status(a)).connected).toBe(false);
    await expect(built.service.pickerSession(a)).rejects.toMatchObject({ code: 'GOOGLE_DRIVE_NOT_CONNECTED' });
    expect(built.log.map((entry) => entry.action)).toEqual(expect.arrayContaining(['google_drive.connect', 'google_drive.disconnect']));
  });

  it('đổi sang tài khoản Google khác thì thu hồi mã của tài khoản cũ', async () => {
    const built = build();
    const a = actorOf('user-a');
    await connect(built, a, 'a@gmail.test');
    const first = [...built.google.refreshTokens.keys()][0];
    await connect(built, a, 'a2@gmail.test');
    expect(built.google.revoked).toContain(first);
    expect(built.store.conn.get('user-a')?.email).toBe('a2@gmail.test');
  });

  it('mã truy cập hết hạn thì làm mới bằng refresh token rồi gọi lại; quyền bị thu hồi ở Google thì đánh dấu và mời kết nối lại', async () => {
    const built = build();
    const a = actorOf('user-a', { userId: 'user-a' });
    await connect(built, a, 'a@gmail.test');
    built.google.addFile({ id: 'file-1', name: 'a.pdf', readers: ['a@gmail.test'] });
    built.google.expireAccessTokens();
    const added = await built.service.addShortcuts(a, { fileIds: ['file-1'] });
    expect(added.added).toHaveLength(1);
    expect(built.google.calls.filter((call) => call === 'refresh').length).toBeGreaterThanOrEqual(1);

    built.google.revokeAllOf('a@gmail.test');
    built.google.expireAccessTokens();
    // Bộ nhớ đệm mã truy cập còn nhưng Google đã từ chối: làm mới lỗi invalid_grant.
    const access = await built.service.viewAccess(a, added.added[0].id);
    expect(access.state).toBe('not_connected');
    expect(built.store.conn.get('user-a')?.state).toBe('revoked');
    expect(access.message).toContain('thu hồi');
  });
});

describe('GoogleDriveService: lối tắt và xem bằng tài khoản Google của chính người xem', () => {
  async function scenario(mode: 'picker' | 'browse' = 'browse') {
    const built = build({
      mode,
      roles: {
        'user-a': { [FOLDER]: 'manager' },
        'user-b': { [FOLDER]: 'viewer' },
        'user-c': { [FOLDER]: 'viewer' },
        'user-d': { [FOLDER]: 'viewer' },
        'user-x': {},
      },
    });
    built.google.account('a@gmail.test');
    built.google.account('b@gmail.test');
    built.google.account('d@gmail.test', [GOOGLE_DRIVE_SCOPES.file]);
    // A và B có quyền trên tệp; D (quyền hẹp) có quyền Drive nhưng chưa chọn qua Picker; C chưa kết nối; X không thấy thư mục.
    built.google.addFile({ id: 'file-1', name: 'Hợp đồng.pdf', readers: ['a@gmail.test', 'b@gmail.test', 'd@gmail.test'], content: '0123456789' });
    built.google.addFile({ id: 'file-secret', name: 'Riêng của A.pdf', readers: ['a@gmail.test'] });
    built.google.addFile({ id: 'doc-1', name: 'Biên bản', mimeType: 'application/vnd.google-apps.document', readers: ['a@gmail.test', 'b@gmail.test'] });
    const a = actorOf('user-a');
    const b = actorOf('user-b');
    const c = actorOf('user-c');
    const d = actorOf('user-d');
    await connect(built, a, 'a@gmail.test');
    await connect(built, b, 'b@gmail.test');
    await connect(built, d, 'd@gmail.test', 'file');
    return { built, a, b, c, d, x: actorOf('user-x') };
  }

  it('A tạo lối tắt đặt vào thư mục dùng chung; người thấy thư mục thấy lối tắt, người không thấy thư mục thì không', async () => {
    const { built, a, b, x } = await scenario();
    const added = await built.service.addShortcuts(a, { fileIds: ['file-1'], folderId: FOLDER });
    expect(added.added[0]).toMatchObject({ name: 'Hợp đồng.pdf', folderId: FOLDER, mine: true, ownerName: 'user-a' });
    const seenByB = await built.service.listShortcuts(b, { folderId: FOLDER });
    expect(seenByB).toHaveLength(1);
    expect(seenByB[0].mine).toBe(false);
    expect(await built.service.listShortcuts(x, { folderId: FOLDER })).toEqual([]);
    await expect(built.service.viewAccess(x, added.added[0].id)).rejects.toMatchObject({ code: 'SHORTCUT_NOT_FOUND' });
    // Lối tắt "chỉ của tôi" của A không lộ cho B.
    const own = await built.service.addShortcuts(a, { fileIds: ['file-secret'] });
    expect(await built.service.listShortcuts(b, {})).toEqual([]);
    await expect(built.service.viewAccess(b, own.added[0].id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('đặt lối tắt vào thư mục cần quyền ghi như tải tài liệu lên', async () => {
    const { built, b } = await scenario();
    built.google.addFile({ id: 'file-b', name: 'b.pdf', readers: ['b@gmail.test'] });
    await expect(built.service.addShortcuts(b, { fileIds: ['file-b'], folderId: FOLDER })).rejects.toMatchObject({ statusCode: 403 });
    const noWrite = actorOf('user-b', { canWriteDocuments: false });
    await expect(built.service.addShortcuts(noWrite, { fileIds: ['file-b'], folderId: FOLDER })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('người xem có quyền Drive thì xem được (A, B); tài khoản Google không có quyền thì bị chặn kèm email của CHÍNH họ, không lộ email người tạo', async () => {
    const { built, a, b } = await scenario();
    const { added } = await built.service.addShortcuts(a, { fileIds: ['file-secret', 'file-1'], folderId: FOLDER });
    const secret = added.find((item) => item.name === 'Riêng của A.pdf');
    const shared = added.find((item) => item.name === 'Hợp đồng.pdf');
    // Đặt "Riêng của A" vào thư mục để B thấy lối tắt nhưng Google không cho B mở.
    expect(secret).toBeDefined();
    const ok = await built.service.viewAccess(b, shared?.id as string);
    expect(ok).toMatchObject({ state: 'ok', email: 'b@gmail.test', preview: { fileName: 'Hợp đồng.pdf', contentType: 'application/pdf', isFolder: false } });
    const denied = await built.service.viewAccess(b, secret?.id as string);
    expect(denied.state).toBe('no_access');
    expect(denied.message).toContain('b@gmail.test');
    expect(denied.message).toContain('nhờ chủ tệp chia sẻ');
    expect(JSON.stringify([ok, denied])).not.toContain('a@gmail.test');
    expect(denied.preview).toBeUndefined();
  });

  it('người chưa kết nối Google được mời kết nối, không bị lộ gì về tệp', async () => {
    const { built, a, c } = await scenario();
    const { added } = await built.service.addShortcuts(a, { fileIds: ['file-1'], folderId: FOLDER });
    const access = await built.service.viewAccess(c, added[0].id);
    expect(access.state).toBe('not_connected');
    expect(access.message).toContain('Kết nối Google Drive');
    expect(access.preview).toBeUndefined();
    await expect(built.service.openContent(c, added[0].id, { mode: 'preview' })).rejects.toMatchObject({ code: 'GOOGLE_DRIVE_NOT_CONNECTED' });
  });

  it('quyền hẹp (drive.file): người xem chưa chọn tệp qua Picker thì "needs_grant"; chọn xong thì xem được ngay', async () => {
    const { built, a, d } = await scenario();
    const { added } = await built.service.addShortcuts(a, { fileIds: ['file-1'], folderId: FOLDER });
    const first = await built.service.viewAccess(d, added[0].id);
    expect(first).toMatchObject({ state: 'needs_grant', email: 'd@gmail.test', scopeLevel: 'file', pickerAvailable: true });
    built.google.pick('d@gmail.test', 'file-1');
    expect((await built.service.viewAccess(d, added[0].id)).state).toBe('ok');
  });

  it('tệp không còn truy cập được: chủ lối tắt thấy trạng thái báo, mục không bị xoá; làm mới đọc lại thông tin', async () => {
    const { built, a } = await scenario();
    const { added } = await built.service.addShortcuts(a, { fileIds: ['file-1'] });
    built.google.files.delete('file-1');
    const access = await built.service.viewAccess(a, added[0].id);
    expect(access.state).toBe('no_access');
    const [row] = await built.service.listShortcuts(a, {});
    expect(row.status).toBe('missing');
    expect(await built.service.refreshShortcuts(a, [added[0].id])).toHaveLength(1);
    built.google.addFile({ id: 'file-1', name: 'Hợp đồng v2.pdf', readers: ['a@gmail.test'] });
    const refreshed = await built.service.refreshShortcuts(a);
    expect(refreshed[0]).toMatchObject({ name: 'Hợp đồng v2.pdf', status: 'ok' });
  });

  it('nội dung được chuyển tiếp bằng token của người xem, hỗ trợ Range, không lưu bản sao; ghi nhật ký chỉ có thông tin lối tắt', async () => {
    const { built, a, b } = await scenario();
    const { added } = await built.service.addShortcuts(a, { fileIds: ['file-1'], folderId: FOLDER });
    const id = added[0].id;
    const full = await built.service.openContent(b, id, { mode: 'preview' });
    expect(full).toMatchObject({ status: 200, contentType: 'application/pdf', fileName: 'Hợp đồng.pdf', inline: true });
    expect(await text(full.body)).toBe('0123456789');
    const part = await built.service.openContent(b, id, { mode: 'preview', range: 'bytes=2-4' });
    expect(part).toMatchObject({ status: 206, contentRange: 'bytes 2-4/10' });
    expect(await text(part.body)).toBe('234');
    // Chỉ nhật ký lần mở từ đầu; mỗi lần Range tiếp theo không ghi thêm.
    const views = built.log.filter((entry) => entry.action === 'google_drive.shortcut.view');
    expect(views).toHaveLength(1);
    expect(views[0].actor).toBe('user-b');
    expect(JSON.stringify(views[0])).not.toMatch(/access-|refresh-|b@gmail|a@gmail/);
    // Mọi lời gọi tải nội dung dùng token của B (không phải của A).
    expect(built.google.calls.filter((call) => call.startsWith('open:file-1'))).toHaveLength(2);
  });

  it('người không có quyền Drive không đọc được nội dung dù thấy lối tắt (bị chặn đúng thông báo)', async () => {
    const { built, a, b } = await scenario();
    const { added } = await built.service.addShortcuts(a, { fileIds: ['file-secret'], folderId: FOLDER });
    await expect(built.service.openContent(b, added[0].id, { mode: 'preview' })).rejects.toMatchObject({
      code: 'GOOGLE_DRIVE_NO_ACCESS',
      statusCode: 403,
      message: expect.stringContaining('b@gmail.test'),
    });
  });

  it('Google Docs: xem bằng bản PDF, tải theo định dạng chọn; tải xuống cần quyền tải (chủ lối tắt luôn được)', async () => {
    const { built, a, b } = await scenario();
    const { added } = await built.service.addShortcuts(a, { fileIds: ['doc-1'], folderId: FOLDER });
    const id = added[0].id;
    const preview = await built.service.openContent(b, id, { mode: 'preview' });
    expect(preview).toMatchObject({ contentType: 'application/pdf', fileName: 'Biên bản.pdf' });
    expect(built.google.calls).toContain('open:doc-1:application/pdf');
    await expect(built.service.openContent(b, id, { mode: 'download' })).rejects.toMatchObject({ statusCode: 403 });
    const docx = await built.service.openContent(a, id, { mode: 'download', format: 'office' });
    expect(docx.fileName).toBe('Biên bản.docx');
    expect(docx.inline).toBe(false);
    const withPermission = actorOf('user-b', { canDownloadDocuments: true });
    expect((await built.service.openContent(withPermission, id, { mode: 'download', format: 'pdf' })).fileName).toBe('Biên bản.pdf');
  });

  it('thư mục Drive không "xem nội dung"; lỗi mạng giữa chừng trả thông báo tạm, không phải lỗi chung', async () => {
    const { built, a } = await scenario();
    built.google.addFile({ id: 'dir-1', name: 'Thư mục', mimeType: GOOGLE_FOLDER_MIME, readers: ['a@gmail.test'] });
    const { added } = await built.service.addShortcuts(a, { fileIds: ['dir-1', 'file-1'] });
    const dir = added.find((item) => item.isFolder);
    await expect(built.service.openContent(a, dir?.id as string, { mode: 'preview' })).rejects.toMatchObject({ code: 'VALIDATION' });
    built.google.failNextOpen = 1;
    const file = added.find((item) => !item.isFolder);
    await expect(built.service.openContent(a, file?.id as string, { mode: 'preview' })).rejects.toMatchObject({ code: 'GOOGLE_DRIVE_UNAVAILABLE', statusCode: 503 });
  });

  it('gỡ lối tắt: chủ, quản trị kho hoặc người quản lý thư mục; người xem thường không gỡ được; tệp Drive không bị động tới', async () => {
    const { built, a, b } = await scenario();
    const { added } = await built.service.addShortcuts(a, { fileIds: ['file-1'], folderId: FOLDER });
    await expect(built.service.removeShortcut(b, added[0].id)).rejects.toMatchObject({ statusCode: 403 });
    await built.service.removeShortcut(a, added[0].id);
    expect(built.google.files.has('file-1')).toBe(true);
    expect(await built.service.listShortcuts(a, {})).toEqual([]);
  });

  it('picker: thêm lối tắt cho tệp chưa chọn qua Picker báo lỗi từng tệp, hướng dẫn chọn lại', async () => {
    const { built, d } = await scenario('picker');
    const result = await built.service.addShortcuts(d, { fileIds: ['file-1'] });
    expect(result.added).toEqual([]);
    expect(result.failed[0].message).toContain('Google Picker');
    built.google.pick('d@gmail.test', 'file-1');
    expect((await built.service.addShortcuts(d, { fileIds: ['file-1'] })).added).toHaveLength(1);
  });

  it('duyệt Drive (chế độ browse): Của tôi, Được chia sẻ, Gần đây theo tài khoản của chính người gọi', async () => {
    const { built, a, b } = await scenario();
    const mine = await built.service.browse(a, { view: 'mine' });
    expect(mine.items.map((item) => item.id)).toEqual(expect.arrayContaining(['file-1', 'file-secret']));
    const shared = await built.service.browse(b, { view: 'shared' });
    expect(shared.items.map((item) => item.id)).not.toContain('file-secret');
    expect(built.google.calls).toEqual(expect.arrayContaining(['list:mine', 'list:shared']));
    expect((await built.service.browse(b, { view: 'khác' })).items.length).toBeGreaterThan(0);
  });
});

async function text(stream: AsyncIterable<unknown>): Promise<string> {
  const parts: Buffer[] = [];
  for await (const chunk of stream) parts.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(parts).toString();
}
