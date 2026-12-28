import { AmisAppService } from './amis-app.service.js';
import { AmisAppSecrets } from './amis-app-secrets.js';

const SECRET = 'một-khoá-gốc-amis-giả-đủ-dài-cho-bài-kiểm-tra-0123456789';
const CLIENT_ID = '0a1b2c3d-1111-2222-3333-444455556666';

type Row = Record<string, unknown>;

function fakePool() {
  let row: Row | undefined;
  const statements: { sql: string; values: unknown[] }[] = [];
  const query = async (sql: string, values: unknown[] = []) => {
    statements.push({ sql, values });
    if (sql.includes('INSERT INTO subscription_schema.platform_amis_app')) {
      row = { client_id_enc: values[0], base_url: values[1], updated_at: new Date('2026-12-28T00:00:00Z') };
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('FROM subscription_schema.platform_amis_app')) return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    return { rows: [], rowCount: 0 };
  };
  const client = { query, release: () => undefined };
  return { pool: { query, connect: async () => client } as never, statements };
}

describe('AmisAppService (ứng dụng đối tác MISA dùng chung, Super admin)', () => {
  it('chưa cấu hình: chưa có Client ID, địa chỉ API mặc định của MISA, không cấp gì cho dịch vụ nội bộ', async () => {
    const { pool } = fakePool();
    const service = new AmisAppService(pool, AmisAppSecrets.fromSecret(SECRET));
    expect(await service.settings()).toMatchObject({ clientIdSet: false, baseUrl: 'https://developer.misa.vn/apis', configured: false, encryptionAvailable: true });
    expect(await service.internalConfig()).toBeNull();
  });

  it('Client ID chỉ ghi: lưu mã hoá, phản hồi chỉ có 4 ký tự cuối, nhật ký không chứa; dịch vụ nội bộ nhận bản đã giải mã', async () => {
    const { pool, statements } = fakePool();
    const service = new AmisAppService(pool, AmisAppSecrets.fromSecret(SECRET));
    const saved = await service.save({ clientId: CLIENT_ID }, 'admin-1');
    expect(saved).toMatchObject({ clientIdSet: true, clientIdHint: '6666', configured: true });
    expect(JSON.stringify(saved)).not.toContain(CLIENT_ID);
    const insert = statements.find((statement) => statement.sql.includes('INSERT INTO subscription_schema.platform_amis_app'));
    expect(String(insert?.values[0])).toMatch(/^v1\./);
    for (const statement of statements) expect(JSON.stringify(statement.values)).not.toContain(CLIENT_ID);
    const audit = statements.find((statement) => statement.sql.includes('audit_schema.audit_logs'));
    expect(audit?.values.join(' ')).toContain('changed');
    expect(await service.internalConfig()).toEqual({ configured: true, clientId: CLIENT_ID, baseUrl: 'https://developer.misa.vn/apis' });
  });

  it('đổi địa chỉ API không đụng Client ID; chuỗi rỗng thì xoá Client ID', async () => {
    const { pool } = fakePool();
    const service = new AmisAppService(pool, AmisAppSecrets.fromSecret(SECRET));
    await service.save({ clientId: CLIENT_ID }, 'admin-1');
    await service.save({ baseUrl: 'https://sandbox.misa.example/apis/' }, 'admin-1');
    expect(await service.internalConfig()).toMatchObject({ clientId: CLIENT_ID, baseUrl: 'https://sandbox.misa.example/apis' });
    expect(await service.save({ clientId: '' }, 'admin-1')).toMatchObject({ clientIdSet: false, configured: false });
    expect(await service.internalConfig()).toBeNull();
  });

  it('thiếu AMIS_SECRET_KEY: không lưu được Client ID, báo rõ biến cần đặt', async () => {
    const { pool } = fakePool();
    const service = new AmisAppService(pool, undefined);
    expect((await service.settings()).encryptionAvailable).toBe(false);
    await expect(service.save({ clientId: CLIENT_ID }, 'admin-1')).rejects.toMatchObject({
      response: { code: 'SECRET_KEY_MISSING', message: expect.stringContaining('AMIS_SECRET_KEY') },
    });
  });

  it('địa chỉ API phải https (localhost được http), không chứa tài khoản hay tham số', async () => {
    const { pool } = fakePool();
    const service = new AmisAppService(pool, AmisAppSecrets.fromSecret(SECRET));
    await expect(service.save({ baseUrl: 'http://developer.misa.vn/apis' }, 'a')).rejects.toBeDefined();
    await expect(service.save({ baseUrl: 'https://u:p@developer.misa.vn/apis' }, 'a')).rejects.toBeDefined();
    await expect(service.save({ baseUrl: 'javascript:alert(1)' }, 'a')).rejects.toBeDefined();
    await expect(service.save({ baseUrl: 'http://localhost:4010' }, 'a')).resolves.toMatchObject({ baseUrl: 'http://localhost:4010' });
    await expect(service.save({ clientId: 'có khoảng trắng' }, 'a')).rejects.toBeDefined();
  });
});
