import { clearVoipTokens, deleteFcmDeviceToken, fcmTokensOf, saveFcmDeviceToken } from './fcm.store.js';

const USER = '11111111-1111-4111-8111-111111111111';

function makeDb(rows: unknown[] = []) {
  const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
  const db = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
      if (sql.includes('FROM core_schema.fcm_device_tokens t')) return { rows };
      return { rows: [], rowCount: 1 };
    }),
  };
  return { db, queries };
}

describe('lưu token VoIP cùng dòng thiết bị', () => {
  it('có voipToken: ghi voip_token và apns_sandbox, bỏ token VoIP trùng ở dòng khác', async () => {
    const { db, queries } = makeDb();
    await saveFcmDeviceToken(db as never, {
      userId: USER,
      sessionId: null,
      token: 'fcm_token_value_00000000000001',
      platform: 'ios',
      deviceId: 'dev-1',
      userAgent: null,
      voipToken: 'ab'.repeat(32),
      apnsSandbox: true,
    });
    const insert = queries.find((q) => q.sql.startsWith('INSERT INTO core_schema.fcm_device_tokens'));
    expect(insert?.sql).toContain('voip_token, apns_sandbox');
    expect(insert?.params).toEqual([USER, null, 'fcm_token_value_00000000000001', 'ios', 'dev-1', null, 'ab'.repeat(32), true]);
    expect(queries.some((q) => q.sql.includes('SET voip_token = NULL WHERE voip_token = $1 AND token <> $2'))).toBe(true);
  });

  it('app cũ không gửi voipToken: không đụng token VoIP đã có (COALESCE giữ nguyên)', async () => {
    const { db, queries } = makeDb();
    await saveFcmDeviceToken(db as never, { userId: USER, sessionId: null, token: 'fcm_token_value_00000000000002', platform: 'ios', deviceId: null, userAgent: null });
    const insert = queries.find((q) => q.sql.startsWith('INSERT INTO core_schema.fcm_device_tokens'));
    expect(insert?.sql).toContain('COALESCE(EXCLUDED.voip_token, core_schema.fcm_device_tokens.voip_token)');
    expect(insert?.params?.[6]).toBeNull();
    expect(queries.some((q) => q.sql.includes('SET voip_token = NULL WHERE voip_token'))).toBe(false);
  });

  it('đọc danh sách: có voip_token thì trả kèm voipToken và apnsSandbox; không có thì không', async () => {
    const { db } = makeDb([
      { id: 'a', user_id: USER, token: 't1', platform: 'ios', voip_token: 'cd'.repeat(32), apns_sandbox: true },
      { id: 'b', user_id: USER, token: 't2', platform: 'android', voip_token: null, apns_sandbox: false },
    ]);
    const devices = await fcmTokensOf(db as never, [USER]);
    expect(devices[0]).toMatchObject({ voipToken: 'cd'.repeat(32), apnsSandbox: true });
    expect(devices[1]).not.toHaveProperty('voipToken');
  });

  it('đăng xuất (DELETE theo deviceId hoặc token) xoá cả dòng nên token VoIP đi theo; clearVoipTokens chỉ bỏ cột VoIP', async () => {
    const { db, queries } = makeDb();
    await deleteFcmDeviceToken(db as never, { userId: USER, sessionId: null, token: null, deviceId: 'dev-1' });
    expect(queries.some((q) => q.sql === 'DELETE FROM core_schema.fcm_device_tokens WHERE user_id = $1 AND device_id = $2')).toBe(true);
    await clearVoipTokens(db as never, ['x']);
    expect(queries.some((q) => q.sql.includes('SET voip_token = NULL, apns_sandbox = false'))).toBe(true);
  });
});
