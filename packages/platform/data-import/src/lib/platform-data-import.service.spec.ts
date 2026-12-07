import type { PlatformIdentityService } from '@enterprise-platform/platform-identity';
import { PlatformDataImportService } from './platform-data-import.service.js';

jest.mock('@enterprise-platform/platform-identity', () => ({}));

describe('PlatformDataImportService', () => {
  let service: PlatformDataImportService;

  beforeEach(() => {
    service = new PlatformDataImportService(
      {} as unknown as PlatformIdentityService,
    );
  });

  it('rejects an import without source files before accessing tenant data', async () => {
    await expect(service.preview('tenant-1', [])).rejects.toMatchObject({
      response: expect.objectContaining({
        message: expect.stringContaining('XLSX hoặc CSV'),
      }),
    });
  });

  it('nhập người dùng: kiểm hạn mức active_users theo tổng số người trước khi tạo ai; 402 thì không tạo người nào', async () => {
    const createCoreUser = jest.fn();
    const assertCanAddActiveUsers = jest.fn().mockRejectedValue(Object.assign(new Error('Hết suất'), { status: 402 }));
    const blocked = new PlatformDataImportService({ assertCanAddActiveUsers, createCoreUser } as unknown as PlatformIdentityService);
    const dataset = { users: [{ fullName: 'A', email: 'a@x.vn', temporaryPassword: 'secret1' }, { fullName: 'B', email: 'b@x.vn', temporaryPassword: 'secret1' }] };
    await expect(
      (blocked as unknown as { importCoreData: (t: string, d: unknown, a: string) => Promise<unknown> }).importCoreData('tenant-1', dataset, 'actor'),
    ).rejects.toMatchObject({ status: 402 });
    expect(assertCanAddActiveUsers).toHaveBeenCalledWith('tenant-1', 2);
    expect(createCoreUser).not.toHaveBeenCalled();
  });
});
