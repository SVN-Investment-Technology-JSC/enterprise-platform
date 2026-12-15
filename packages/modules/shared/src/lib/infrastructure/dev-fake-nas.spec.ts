import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NasAccountRecord, NasRuleRecord } from '../application/nas-rules.js';
import { NasService, type NasTicketSigner } from '../application/nas.service.js';
import type { SharedActor } from '../application/shared-actor.js';
import type { NasConnectionRow, SharedStore } from '../application/shared-store.port.js';
import { SharedStorageUnavailableError } from '../domain/shared.error.js';
import {
  createDevFakeNasGateway,
  DEV_FAKE_NAS_PASSWORD,
  devFakeGuardedStore,
  devFakeNasEnabled,
  devFakeNasSecrets,
  devFakeNasSecretsAdmin,
  ensureDevFakeNasDirectory,
  lazyDevFakeNasGateway,
  loadDevFakeNasDirectory,
} from './dev-fake-nas.js';
import { DevFakeNasGateway } from './dev-fake-nas-gateway.js';
import { devFakeNasFixture } from './dev-fake-nas-fixture.js';

describe('Công tắc NAS giả (dev-only)', () => {
  it('tắt khi không đặt hay đặt 0/false', () => {
    expect(devFakeNasEnabled({})).toBe(false);
    expect(devFakeNasEnabled({ SHARED_NAS_DEV_FAKE: '0' })).toBe(false);
    expect(devFakeNasEnabled({ SHARED_NAS_DEV_FAKE: 'false', NODE_ENV: 'production' })).toBe(false);
  });

  it('bật khi SHARED_NAS_DEV_FAKE=1 và NODE_ENV khác production', () => {
    expect(devFakeNasEnabled({ SHARED_NAS_DEV_FAKE: '1' })).toBe(true);
    expect(devFakeNasEnabled({ SHARED_NAS_DEV_FAKE: '1', NODE_ENV: 'development' })).toBe(true);
    expect(devFakeNasEnabled({ SHARED_NAS_DEV_FAKE: 'true', NODE_ENV: 'test' })).toBe(true);
  });

  it('CHỐT CHẶN: bật cùng NODE_ENV=production thì từ chối (máy chủ không khởi động)', () => {
    expect(() => devFakeNasEnabled({ SHARED_NAS_DEV_FAKE: '1', NODE_ENV: 'production' })).toThrow(/bị cấm khi NODE_ENV=production/);
    expect(() => devFakeNasEnabled({ SHARED_NAS_DEV_FAKE: 'true', NODE_ENV: 'production' })).toThrow(/SHARED_NAS_DEV_FAKE/);
    expect(() => devFakeNasEnabled({ SHARED_NAS_DEV_FAKE: ' yes ', NODE_ENV: 'production' })).toThrow();
  });

  it('khoá ký phiếu: dùng khoá của môi trường nếu có, không thì khoá tạm; giải mã mật khẩu NAS trả chuỗi giả', () => {
    const real = devFakeNasSecrets({ SHARED_STORAGE_SECRET_KEY: 'k'.repeat(40) });
    const ticket = real.signTicket({ t: 'a', k: '/SAVINA/x', o: 'get', e: Math.floor(Date.now() / 1000) + 60, p: 'nas' });
    expect(devFakeNasSecrets({ SHARED_STORAGE_SECRET_KEY: 'k'.repeat(40) }).verifyTicket(ticket, 'get')?.k).toBe('/SAVINA/x');
    const temp = devFakeNasSecrets({});
    expect(temp.verifyTicket(ticket, 'get')).toBeUndefined();
    expect(temp.verifyTicket(temp.signTicket({ t: 'a', k: 'k', o: 'get', e: Math.floor(Date.now() / 1000) + 60 }), 'get')?.k).toBe('k');

    const admin = devFakeNasSecretsAdmin({ checkEndpoint: async () => undefined });
    expect(admin.available).toBe(true);
    expect(admin.decryptSecret('bản mã mã bằng khoá production, giải không ra')).toBe(DEV_FAKE_NAS_PASSWORD);
    expect(() => admin.encryptSecret('mat-khau')).toThrow(SharedStorageUnavailableError);
  });
});

describe('Thư mục dữ liệu mẫu trên đĩa', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'nas-fake-'));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('lần đầu tạo dữ liệu mẫu; lần sau giữ nguyên và nạp cả tệp người dùng tự thêm', async () => {
    const target = join(dir, 'nas-fake');
    expect(await ensureDevFakeNasDirectory(target)).toBe(true);
    expect((await stat(join(target, 'SAVINA', '01. HỢP ĐỒNG 2025', '2. HỢP ĐỒNG', 'Scan hợp đồng #3.jpg'))).size).toBeGreaterThan(1000);
    expect((await stat(join(target, 'SAVINA', '@eaDir'))).isDirectory()).toBe(true);
    // ngày sửa đổi theo dữ liệu mẫu
    expect((await stat(join(target, 'HC NS', 'Nội quy công ty.pdf'))).mtime.toISOString()).toBe('2024-01-05T01:00:00.000Z');

    await writeFile(join(target, 'KINH DOANH', 'tự thêm.txt'), 'nội dung');
    await writeFile(join(target, 'tệp-ở-gốc.txt'), 'bỏ qua');
    expect(await ensureDevFakeNasDirectory(target)).toBe(false);
    const entries = await loadDevFakeNasDirectory(target);
    expect(entries.map((entry) => entry.path)).toContain('KINH DOANH/tự thêm.txt');
    expect(entries.map((entry) => entry.path)).not.toContain('tệp-ở-gốc.txt');
    expect(entries.length).toBeGreaterThanOrEqual(devFakeNasFixture().length);
    expect((await readFile(join(target, 'KINH DOANH', 'tự thêm.txt'))).toString()).toBe('nội dung');

    const gateway = await createDevFakeNasGateway({ SHARED_NAS_DEV_FAKE_DIR: target });
    const credentials = { provider: 'synology' as const, baseUrl: '', username: '', password: '' };
    expect(await gateway.info(credentials, '/KINH DOANH/tự thêm.txt')).toMatchObject({ sizeBytes: Buffer.byteLength('nội dung') });
  });

  it('gateway dựng chậm nạp dữ liệu ở lần gọi đầu', async () => {
    const target = join(dir, 'lazy');
    const gateway = lazyDevFakeNasGateway({ SHARED_NAS_DEV_FAKE_DIR: target });
    await expect(stat(target)).rejects.toThrow();
    const shares = await gateway.shares({ provider: 'synology', baseUrl: '', username: '', password: '' });
    expect(shares.map((share) => share.name)).toContain('SAVINA');
    expect((await stat(target)).isDirectory()).toBe(true);
  });
});

/* ------------------------------------------------ NasService + gateway giả */

const TENANT = 'tenant-1';
const actor = (userId: string): SharedActor => ({
  tenantId: TENANT,
  userId,
  displayName: userId,
  isTenantAdmin: false,
  canManage: false,
  canWriteDocuments: true,
  canDeleteDocuments: false,
  canDownloadDocuments: true,
});

function setup() {
  const writes: string[] = [];
  const connection: NasConnectionRow = {
    enabled: true,
    label: 'NAS văn phòng',
    provider: 'synology',
    baseUrl: 'http://100.79.184.77:5000',
    username: 'erp-connector',
    secretCiphertext: 'v1.bản-mã-của-production',
    shares: [{ name: 'SAVINA' }, { name: 'KINH DOANH', label: 'Kinh doanh' }],
    syncMinutes: 15,
    lastSyncAt: '2020-01-01T00:00:00.000Z',
    version: 3,
    updatedBy: 'u-admin',
    updatedAt: '2026-11-22T00:00:00.000Z',
  };
  const accounts: NasAccountRecord[] = [
    { name: 'thuyptd', description: '', disabled: false, groups: ['users'], erpUserId: 'u-thuy', linkSource: 'manual' },
    { name: 'baodt', description: '', disabled: false, groups: ['users'], erpUserId: 'u-bao', linkSource: 'manual' },
  ];
  const rules: NasRuleRecord[] = [
    { share: 'SAVINA', principalType: 'group', principalName: 'users', rule: 'write' },
    { share: 'KINH DOANH', principalType: 'group', principalName: 'users', rule: 'read' },
    { share: 'KINH DOANH', principalType: 'user', principalName: 'thuyptd', rule: 'deny' },
  ];
  const base = {
    people: { list: async () => [] },
    nas: {
      connection: async () => connection,
      accounts: async () => accounts,
      accountForUser: async (_t: string, userId: string) => accounts.find((account) => account.erpUserId === userId),
      rules: async () => rules,
      groups: async () => [],
      saveConnection: async () => void writes.push('saveConnection'),
      recordSync: async () => void writes.push('recordSync'),
      replaceDirectory: async () => void writes.push('replaceDirectory'),
      linkAccount: async () => void writes.push('linkAccount'),
      log: async () => void writes.push('log'),
    },
    storageSettings: {
      get: async () => undefined,
      save: async () => void writes.push('storageSettings.save'),
    },
  } as unknown as SharedStore;
  const gateway = new DevFakeNasGateway(devFakeNasFixture());
  const directory = jest.spyOn(gateway, 'directory');
  const tickets: NasTicketSigner = {
    nasDownloadUrl: (input) => `/files/get:${input.fullPath}`,
    nasUploadUrl: (input) => `/files/put:${input.folderFullPath}:${input.fileName}`,
  };
  const service = new NasService(
    devFakeGuardedStore(base),
    gateway,
    devFakeNasSecretsAdmin({ checkEndpoint: async () => undefined }),
    tickets,
  );
  return { service, writes, directory };
}

describe('NasService + NAS giả (dev-only)', () => {
  it('link-preview: ok (tệp, thư mục, gốc), missing (tìm thư mục cha còn lại), no_access, giải mã mật khẩu không cần khoá thật', async () => {
    const { service, writes } = setup();
    await expect(service.linkPreview(actor('u-thuy'), 'SAVINA', '01. HỢP ĐỒNG 2025/2. HỢP ĐỒNG/Scan hợp đồng #3.jpg')).resolves.toMatchObject({
      status: 'ok',
      name: 'Scan hợp đồng #3.jpg',
      isDir: false,
      folderPath: '01. HỢP ĐỒNG 2025/2. HỢP ĐỒNG',
    });
    await expect(service.linkPreview(actor('u-thuy'), 'SAVINA', '01. HỢP ĐỒNG 2025/2. HỢP ĐỒNG')).resolves.toMatchObject({ status: 'ok', isDir: true });
    await expect(service.linkPreview(actor('u-bao'), 'KINH DOANH', '')).resolves.toMatchObject({ status: 'ok', shareLabel: 'Kinh doanh', isDir: true });

    const missing = await service.linkPreview(actor('u-thuy'), 'SAVINA', '01. HỢP ĐỒNG 2025/2. HỢP ĐỒNG/đã bị xoá.pdf');
    expect(missing).toMatchObject({ status: 'missing' });
    expect(JSON.stringify(missing)).toContain('2. HỢP ĐỒNG');

    // thuyptd bị chặn đích danh ở KINH DOANH; u-la chưa ghép tài khoản NAS: cùng một kết quả.
    const denied = { status: 'no_access', message: 'Bạn không có quyền xem mục này.' };
    await expect(service.linkPreview(actor('u-thuy'), 'KINH DOANH', 'Báo cáo doanh số T11.xlsx')).resolves.toEqual(denied);
    await expect(service.linkPreview(actor('u-la'), 'SAVINA', '01. HỢP ĐỒNG 2025')).resolves.toEqual(denied);
    await expect(service.linkPreview(actor('u-bao'), 'KHÔNG ÁNH XẠ', '')).resolves.toEqual(denied);
    // mục hệ thống không có liên kết tới
    await expect(service.linkPreview(actor('u-thuy'), 'SAVINA', '@eaDir/SYNO@.fileindexdb')).resolves.toMatchObject({ status: 'missing' });
    expect(writes).toEqual([]);
  });

  it('liệt kê ẩn @eaDir; tìm; tải lên đi qua gateway giả và không ghi gì vào DB', async () => {
    const { service, writes, directory } = setup();
    const listing = await service.list(actor('u-thuy'), 'SAVINA', '');
    const names = listing.entries.map((entry) => entry.name);
    expect(names).not.toContain('@eaDir');
    expect(names).toContain('01. HỢP ĐỒNG 2025');
    expect(names).toContain('02. BÁO GIÁ & ĐẤU THẦU (2025)');
    const found = await service.search(actor('u-thuy'), 'SAVINA', '', 'fileindexdb');
    expect(found.entries).toEqual([]);
    await expect(service.list(actor('u-thuy'), 'KINH DOANH', '')).rejects.toThrow(/không có quyền vào/);

    // overview có lastSyncAt cũ nhưng không kích hoạt đồng bộ (sẽ ghi đè quyền thật)
    await service.overview(actor('u-thuy'));
    await service.createFolder(actor('u-thuy'), 'SAVINA', { path: '', name: 'Mới (test) & #1' });
    await service.rename(actor('u-thuy'), 'SAVINA', { path: 'Mới (test) & #1', name: 'Đã đổi' });
    expect((await service.list(actor('u-thuy'), 'SAVINA', '')).entries.map((entry) => entry.name)).toContain('Đã đổi');
    expect(directory).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it('chặn ghi cấu hình NAS, đồng bộ, ghép tài khoản, lưu kho ngoài vào DB', async () => {
    const { writes } = setup();
    const guarded = devFakeGuardedStore({
      nas: { connection: async () => undefined, saveConnection: async () => void writes.push('x') },
      storageSettings: { get: async () => undefined, save: async () => void writes.push('y') },
    } as unknown as SharedStore);
    await expect(guarded.nas.saveConnection(TENANT, 'u', {} as never)).rejects.toBeInstanceOf(SharedStorageUnavailableError);
    await expect(guarded.nas.replaceDirectory(TENANT, { accounts: [], groups: [], rules: [] })).rejects.toThrow(/NAS giả lập/);
    await expect(guarded.nas.linkAccount(TENANT, 'a', 'u')).rejects.toThrow(/NAS giả lập/);
    await expect(guarded.storageSettings.save(TENANT, 'u', {} as never)).rejects.toThrow(/NAS giả lập/);
    await expect(guarded.nas.recordSync(TENANT, { ok: true, message: '' })).resolves.toBeUndefined();
    expect(writes).toEqual([]);
  });

  it('đồng bộ bằng tay báo rõ NAS giả không có tài khoản, quyền; không ghi DB', async () => {
    const { service, writes } = setup();
    await expect(service.sync({ ...actor('u-admin'), isTenantAdmin: true, canManage: true })).rejects.toThrow(/NAS giả lập/);
    expect(writes).toEqual([]);
  });
});
