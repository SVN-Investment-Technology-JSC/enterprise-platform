import { ObjectNotFoundError } from '@enterprise-platform/adapter-storage';
import { TenantStorageRouter } from './tenant-storage-router.js';

const TENANT = 'cc545c9d-c176-41db-af5b-217f56c5dd05';
const key = `tenants/${TENANT}/shared/doc/v1.pdf`;
const from = { key, location: 'platform' as const };
const to = { key, location: 'external' as const };

/** Kho giả trên một `Map`: hai cấu hình dùng chung `Map` nghĩa là cùng một kho thật. */
function fakeStore(objects: Map<string, string>) {
  return {
    putObject: jest.fn(async (input: { key: string }) => void objects.set(input.key, 'x')),
    openStream: jest.fn(async (name: string) => {
      if (!objects.has(name)) throw new ObjectNotFoundError(name);
      return { body: { destroy: () => undefined }, contentType: 'text/plain' };
    }),
    uploadStream: jest.fn(async (name: string) => {
      objects.set(name, 'x');
      return { sizeBytes: 1 };
    }),
    deleteObjects: jest.fn(async (names: readonly string[]) => {
      names.forEach((name) => objects.delete(name));
      return { failed: [] };
    }),
  };
}

function router(platform: ReturnType<typeof fakeStore>, external: ReturnType<typeof fakeStore>) {
  const row = {
    enabled: true, accessMode: 'proxy', endpoint: 'http://nas:9000', publicEndpoint: null, region: 'us-east-1',
    bucket: 'erp-documents', pathStyle: true, accessKeyId: 'a', secretCiphertext: 'c',
  };
  return new TenantStorageRouter(
    { storageSettings: { get: async () => row } } as never,
    { platform: platform as never, createStorage: () => external as never, secrets: { decrypt: () => 's' } as never },
  );
}

describe('TenantStorageRouter.copy giữa kho chung và kho ngoài', () => {
  it('hai cấu hình trỏ cùng một kho: không chép đè, báo sameObject, không để lại tệp dò', async () => {
    const objects = new Map([[key, 'x']]);
    const platform = fakeStore(objects);
    const external = fakeStore(objects);
    await expect(router(platform, external).copy(TENANT, from, to, 'application/pdf')).resolves.toEqual({ sameObject: true });
    expect(external.uploadStream).not.toHaveBeenCalled();
    expect([...objects.keys()]).toEqual([key]);
  });

  it('hai kho khác nhau: vẫn chép và báo số byte', async () => {
    const here = new Map([[key, 'x']]);
    const there = new Map<string, string>();
    await expect(router(fakeStore(here), fakeStore(there)).copy(TENANT, from, to, 'application/pdf')).resolves.toEqual({ sizeBytes: 1 });
    expect([...there.keys()]).toEqual([key]);
  });
});
