import { PlatformIdentityService } from './platform-identity.service';

jest.mock('jose', () => ({
  exportJWK: jest.fn().mockResolvedValue({}),
  generateKeyPair: jest.fn().mockResolvedValue({ privateKey: {}, publicKey: {} }),
  importPKCS8: jest.fn().mockResolvedValue({}),
  importSPKI: jest.fn().mockResolvedValue({}),
  jwtVerify: jest.fn(),
  SignJWT: jest.fn(),
}));

type Testable = {
  withTenantCoreDatabase: (tenantId: string, op: (pool: { query: jest.Mock }) => Promise<unknown>) => Promise<unknown>;
};

describe('tenantUserNames (E-05)', () => {
  it('trả id và tên của mọi người dùng; người đã nghỉ có cờ inactive; bỏ dòng không có tên', async () => {
    const service = new PlatformIdentityService();
    const pool = {
      query: jest.fn().mockResolvedValue({
        rows: [
          { userId: 'u1', displayName: 'Nguyễn A', active: true },
          { userId: 'u2', displayName: 'admin@posotec.vn', active: true },
          { userId: 'u3', displayName: 'Trần Cũ', active: false },
          { userId: 'u4', displayName: null, active: true },
        ],
      }),
    };
    jest
      .spyOn(service as unknown as Testable, 'withTenantCoreDatabase')
      .mockImplementation(async (_tenantId, operation) => operation(pool));
    expect(await service.tenantUserNames('t1')).toEqual({
      people: [
        { userId: 'u1', displayName: 'Nguyễn A' },
        { userId: 'u2', displayName: 'admin@posotec.vn' },
        { userId: 'u3', displayName: 'Trần Cũ', inactive: true },
      ],
    });
    // Không lộ email riêng, vai trò hay quyền: câu truy vấn chỉ lấy id, tên và cờ hoạt động.
    expect(String(pool.query.mock.calls[0][0])).not.toMatch(/role|permission/i);
  });
});
