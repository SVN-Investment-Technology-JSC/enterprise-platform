import { GoogleDriveAppService } from './google-drive-app.service.js';
import { GoogleDriveAppSecrets } from './google-drive-secrets.js';

const SECRET = 'một-khoá-gốc-giả-đủ-dài-cho-bài-kiểm-tra-0123456789';

type Row = Record<string, unknown>;

/** DB giả: một dòng cấu hình, ghi nhận mọi câu lệnh (để kiểm bí mật không lọt vào nhật ký). */
function fakePool() {
  let row: Row | undefined;
  const statements: { sql: string; values: unknown[] }[] = [];
  const query = async (sql: string, values: unknown[] = []) => {
    statements.push({ sql, values });
    if (sql.includes('INSERT INTO subscription_schema.platform_google_drive_app')) {
      row = {
        client_id: values[0], client_secret_enc: values[1], picker_api_key: values[2], picker_app_id: values[3], mode: values[4],
        mobile_return_url: values[5], redirect_uri: values[6], updated_at: new Date('2026-12-16T00:00:00Z'),
      };
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('FROM subscription_schema.platform_google_drive_app')) return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    return { rows: [], rowCount: 0 };
  };
  const client = { query, release: () => undefined };
  return { pool: { query, connect: async () => client } as never, statements };
}

describe('GoogleDriveAppService (ứng dụng Google dùng chung, Super admin)', () => {
  it('chưa cấu hình: mọi trường rỗng, chế độ chọn tệp, không có mã bí mật', async () => {
    const { pool } = fakePool();
    const service = new GoogleDriveAppService(pool, GoogleDriveAppSecrets.fromSecret(SECRET));
    expect(await service.settings()).toMatchObject({ clientId: null, clientSecretSet: false, mode: 'picker', configured: false, encryptionAvailable: true });
    expect(await service.internalConfig()).toBeNull();
  });

  it('mã bí mật chỉ ghi: lưu dạng mã hoá, không bao giờ có trong phản hồi hay nhật ký; cấp đã giải mã cho dịch vụ nội bộ', async () => {
    const { pool, statements } = fakePool();
    const service = new GoogleDriveAppService(pool, GoogleDriveAppSecrets.fromSecret(SECRET));
    const saved = await service.save(
      { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'GOCSPX-bi-mat-that', redirectUri: 'https://erp.example/api/shared/v1/google-drive/callback', mode: 'browse', pickerApiKey: 'AIza-key', pickerAppId: '123' },
      'admin-1',
    );
    expect(saved).toMatchObject({ clientId: 'cid.apps.googleusercontent.com', clientSecretSet: true, configured: true, mode: 'browse' });
    expect(JSON.stringify(saved)).not.toContain('GOCSPX');
    const insert = statements.find((statement) => statement.sql.includes('INSERT INTO subscription_schema.platform_google_drive_app'));
    expect(String(insert?.values[1])).toMatch(/^v1\./);
    expect(String(insert?.values[1])).not.toContain('GOCSPX');
    for (const statement of statements) expect(JSON.stringify(statement.values)).not.toContain('bi-mat-that');
    const audit = statements.find((statement) => statement.sql.includes('audit_schema.audit_logs'));
    expect(audit?.values.join(' ')).toContain('changed');
    expect(audit?.values.join(' ')).not.toContain('GOCSPX');
    expect(await service.internalConfig()).toMatchObject({ configured: true, clientId: 'cid.apps.googleusercontent.com', clientSecret: 'GOCSPX-bi-mat-that', mode: 'browse' });
  });

  it('lưu các trường khác không đụng tới mã bí mật đang có; chuỗi rỗng thì xoá', async () => {
    const { pool } = fakePool();
    const service = new GoogleDriveAppService(pool, GoogleDriveAppSecrets.fromSecret(SECRET));
    await service.save({ clientId: 'c', clientSecret: 'secret-1', redirectUri: 'https://erp.example/cb' }, 'admin-1');
    await service.save({ mode: 'browse', pickerAppId: '999' }, 'admin-1');
    expect((await service.internalConfig())?.clientSecret).toBe('secret-1');
    expect((await service.settings()).pickerAppId).toBe('999');
    expect(await service.save({ clientSecret: '' }, 'admin-1')).toMatchObject({ clientSecretSet: false, configured: false });
    expect(await service.internalConfig()).toBeNull();
  });

  it('thiếu khoá mã hoá trên máy chủ: không lưu được mã bí mật, báo rõ biến cần đặt', async () => {
    const { pool } = fakePool();
    const service = new GoogleDriveAppService(pool, undefined);
    expect((await service.settings()).encryptionAvailable).toBe(false);
    await expect(service.save({ clientSecret: 'x' }, 'admin-1')).rejects.toMatchObject({ response: { code: 'SECRET_KEY_MISSING', message: expect.stringContaining('GOOGLE_DRIVE_SECRET_KEY') } });
    // Vẫn lưu được phần không bí mật.
    await expect(service.save({ clientId: 'c' }, 'admin-1')).resolves.toMatchObject({ clientId: 'c' });
  });

  it('kiểm tra đầu vào: địa chỉ chuyển hướng phải https (hoặc localhost), deep link không được chạy mã, chế độ hợp lệ', async () => {
    const { pool } = fakePool();
    const service = new GoogleDriveAppService(pool, GoogleDriveAppSecrets.fromSecret(SECRET));
    await expect(service.save({ redirectUri: 'http://erp.example/cb' }, 'a')).rejects.toBeDefined();
    await expect(service.save({ redirectUri: 'javascript:alert(1)' }, 'a')).rejects.toBeDefined();
    await expect(service.save({ mobileReturnUrl: 'javascript:alert(1)' }, 'a')).rejects.toBeDefined();
    await expect(service.save({ mobileReturnUrl: 'data:text/html,x' }, 'a')).rejects.toBeDefined();
    await expect(service.save({ mode: 'khác' as never }, 'a')).rejects.toBeDefined();
    await expect(service.save({ clientId: 'a b' }, 'a')).rejects.toBeDefined();
    await expect(service.save({ redirectUri: 'http://localhost:3000/cb', mobileReturnUrl: 'svnerp://google-drive' }, 'a')).resolves.toMatchObject({ mobileReturnUrl: 'svnerp://google-drive' });
  });

  it('bản mã gắn với khoá gốc: đổi khoá gốc thì không giải mã được, trả "chưa cấu hình" thay vì lộ lỗi', async () => {
    const { pool } = fakePool();
    await new GoogleDriveAppService(pool, GoogleDriveAppSecrets.fromSecret(SECRET)).save({ clientId: 'c', clientSecret: 'secret-1', redirectUri: 'https://erp.example/cb' }, 'a');
    const other = new GoogleDriveAppService(pool, GoogleDriveAppSecrets.fromSecret(`${SECRET}-khac`));
    expect(await other.internalConfig()).toBeNull();
  });

  it('khoá gốc ngắn hơn 32 ký tự coi như chưa đặt', () => {
    expect(GoogleDriveAppSecrets.fromEnv({ GOOGLE_DRIVE_SECRET_KEY: 'ngan' } as never)).toBeUndefined();
    expect(GoogleDriveAppSecrets.fromEnv({} as never)).toBeUndefined();
    expect(GoogleDriveAppSecrets.fromEnv({ GOOGLE_DRIVE_SECRET_KEY: SECRET } as never)).toBeDefined();
  });
});
