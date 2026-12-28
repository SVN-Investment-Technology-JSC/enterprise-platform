import { CopyObjectCommand, DeleteObjectsCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';
import { S3ObjectStorage } from './adapter-storage.js';
import { TenantStorageCleaner } from './tenant-storage-cleaner.js';
import { tenantIdOfKey, tenantStoresFromEnv } from './tenant-stores.js';

const COMPANY = 'cc545c9d-c176-41db-af5b-217f56c5dd05';
const OTHER = '11111111-2222-3333-4444-555555555555';
const STORE = {
  internalEndpoint: 'http://nas-company:9000',
  publicEndpoint: 'https://files-company.example.com',
  bucket: 'company-files',
  accessKeyId: 'company-key',
  secretAccessKey: 'company-secret-value',
};
const SHARED = { bucket: 'shared-files', endpoint: 'http://minio.local:9000', accessKeyId: 'key', secretAccessKey: 'secret' };
const mine = `tenants/${COMPANY}/crm/documents/a.pdf`;
const theirs = `tenants/${OTHER}/crm/documents/b.pdf`;

describe('kho tệp riêng theo công ty', () => {
  const previous = process.env['S3_TENANT_STORES'];
  const sent: unknown[] = [];
  let respond: (command: unknown) => unknown;

  beforeEach(() => {
    process.env['S3_TENANT_STORES'] = JSON.stringify({ [COMPANY]: STORE });
    sent.length = 0;
    respond = () => ({});
    jest.spyOn(S3Client.prototype, 'send').mockImplementation((async (command: unknown) => {
      sent.push(command);
      return respond(command);
    }) as never);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (previous === undefined) delete process.env['S3_TENANT_STORES'];
    else process.env['S3_TENANT_STORES'] = previous;
  });

  it('nhận ra tenant từ khoá', () => {
    expect(tenantIdOfKey(mine)).toBe(COMPANY);
    expect(tenantIdOfKey('_erp-probe/x.txt')).toBeUndefined();
    expect(tenantIdOfKey(`connect/${COMPANY}/x`)).toBeUndefined();
  });

  it('link tải và tải lên của công ty có kho riêng trỏ về kho đó, công ty khác giữ kho chung', async () => {
    const storage = new S3ObjectStorage(SHARED);
    const download = new URL(await storage.createDownloadUrl(mine));
    expect(download.host).toBe('files-company.example.com');
    expect(download.pathname.startsWith('/company-files/')).toBe(true);
    const upload = new URL(await storage.createUploadUrl({ key: mine, contentType: 'application/pdf' }));
    expect(upload.host).toBe('files-company.example.com');
    expect(new URL(await storage.createDownloadUrl(theirs)).host).toBe('minio.local:9000');
  });

  it('kho ngoài do công ty tự cấu hình (routeByTenant: false) không bị chuyển', async () => {
    const storage = new S3ObjectStorage({ ...SHARED, routeByTenant: false });
    expect(new URL(await storage.createDownloadUrl(mine)).host).toBe('minio.local:9000');
  });

  it('ghi và xoá đúng bucket của từng kho', async () => {
    const storage = new S3ObjectStorage(SHARED);
    await storage.putObject({ key: mine, contentType: 'text/plain', body: new Uint8Array([1]) });
    await storage.deleteObjects([mine, theirs]);
    expect((sent[0] as PutObjectCommand).input.Bucket).toBe('company-files');
    const deletes = sent.slice(1).map((command) => (command as DeleteObjectsCommand).input);
    expect(deletes.map((input) => [input.Bucket, input.Delete?.Objects?.map((object) => object.Key)])).toEqual([
      ['company-files', [mine]],
      ['shared-files', [theirs]],
    ]);
  });

  it('chép giữa hai kho thì đọc rồi ghi, không dùng CopyObject', async () => {
    respond = (command) =>
      command instanceof GetObjectCommand ? { Body: Readable.from([Buffer.from('abc')]), ContentType: 'text/plain' } : {};
    await new S3ObjectStorage(SHARED).copyObject({ from: theirs, to: mine });
    expect(sent.some((command) => command instanceof CopyObjectCommand)).toBe(false);
    expect((sent[0] as GetObjectCommand).input.Bucket).toBe('shared-files');
    expect((sent[1] as PutObjectCommand).input).toMatchObject({ Bucket: 'company-files', Key: mine, ContentType: 'text/plain' });
  });

  it('nhận cả JSON mã base64', () => {
    const encoded = Buffer.from(JSON.stringify({ [COMPANY]: STORE })).toString('base64');
    expect(tenantStoresFromEnv(encoded).get(COMPANY)).toEqual(STORE);
  });

  it('xoá công ty thì dọn cả kho chung lẫn kho riêng', async () => {
    const cleaner = new TenantStorageCleaner(SHARED);
    await cleaner.purge(COMPANY, async () => undefined);
    const buckets = new Set(sent.map((command) => (command as { input: { Bucket: string } }).input.Bucket));
    expect([...buckets]).toEqual(['shared-files', 'company-files']);
    cleaner.close();
  });

  it('cấu hình sai báo lỗi mà không lộ khoá kho', () => {
    const broken = `{"${COMPANY}": {"secretAccessKey": "company-secret-value"`;
    expect(() => tenantStoresFromEnv(broken)).toThrow('không phải JSON hợp lệ');
    expect(() => tenantStoresFromEnv(broken)).not.toThrow(/company-secret-value/);
    const missing = JSON.stringify({ [COMPANY]: { ...STORE, bucket: '' } });
    expect(() => tenantStoresFromEnv(missing)).toThrow('thiếu bucket');
    expect(() => tenantStoresFromEnv('{"posotec": {}}')).toThrow('không phải tenantId');
    expect(tenantStoresFromEnv('').size).toBe(0);
  });
});
