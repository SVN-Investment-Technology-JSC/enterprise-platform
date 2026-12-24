import { generateKeyPairSync } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { FcmMessagePayload, FcmMulticastSender, FcmSendItemResult } from '../fcm-dispatcher.js';
import { parseItunesLookupResult, parsePlayTrack, type FetchLike } from './app-release-lookup.js';
import { AppReleaseSecrets } from './app-release-secrets.js';
import { AppReleaseJob, type AppReleaseTenants } from './app-release.job.js';
import { AppReleaseService } from './app-release.service.js';
import { MemoryAppReleaseStore } from './app-release.testing.js';

const ADMIN = '11111111-1111-4111-8111-111111111111';
const SECRET = 'khoa-goc-thu-nghiem-dai-hon-ba-muoi-hai-ky-tu';

interface FakeDevice {
  readonly id: string;
  readonly token: string;
  readonly platform: 'android' | 'ios';
  readonly appVersion: string | null;
  readonly appBuild: number | null;
  /** Người này đã tắt nhóm "Cập nhật ứng dụng". */
  readonly optedOut?: boolean;
}

/** DB tenant giả: trả thiết bị theo nền tảng, lọc người đã tắt nhóm như câu SQL thật; ghi lại câu lệnh để kiểm. */
function tenantDb(devices: readonly FakeDevice[], options: { guests?: readonly FakeDevice[]; versionColumns?: boolean } = {}) {
  const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
  const db = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      const flat = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: flat, params });
      if (flat.includes("to_regclass('core_schema.fcm_device_tokens')")) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
      if (flat.includes("column_name = 'app_build'") && flat.includes("table_name = 'fcm_device_tokens'")) {
        return { rows: [{ ready: options.versionColumns !== false }] };
      }
      if (flat.includes('FROM core_schema.fcm_device_tokens t')) {
        expect(params?.slice(1)).toEqual(['app', 'update']);
        expect(flat).toContain('notification_schema.preferences');
        const rows = devices
          .filter((device) => device.platform === params?.[0] && !device.optedOut)
          .map((device) => ({
            id: device.id,
            token: device.token,
            app_version: options.versionColumns === false ? null : device.appVersion,
            app_build: options.versionColumns === false ? null : device.appBuild,
          }));
        return { rows };
      }
      if (flat.includes("to_regclass('connect_schema.customer_devices')")) {
        return { rows: [{ relation: options.guests ? 'connect_schema.customer_devices' : null, versioned: false }] };
      }
      if (flat.includes('FROM connect_schema.customer_devices d')) {
        return {
          rows: (options.guests ?? [])
            .filter((device) => device.platform === params?.[0])
            .map((device) => ({ id: device.id, token: device.token, app_version: null, app_build: null })),
        };
      }
      return { rows: [], rowCount: 1 };
    }),
  };
  return { db, queries };
}

function fakeSender() {
  const calls: Array<{ tokens: readonly string[]; message: FcmMessagePayload }> = [];
  const sender: FcmMulticastSender = {
    async sendEachForMulticast(tokens, message): Promise<readonly FcmSendItemResult[]> {
      calls.push({ tokens, message });
      return tokens.map((token) =>
        token.includes('dead') ? { success: false, errorCode: 'messaging/registration-token-not-registered' } : { success: true },
      );
    },
  };
  return { sender, calls };
}

function tenantsOf(dbs: Record<string, ReturnType<typeof tenantDb>['db']>, busy: Set<string> = new Set()): AppReleaseTenants {
  return {
    list: async () => Object.keys(dbs).map((tenantId) => ({ tenantId })),
    withPool: async (tenantId, work) => {
      if (busy.has(tenantId)) return { executed: false };
      return { executed: true, value: await work(dbs[tenantId] as never) };
    },
  };
}

const quiet = { info: jest.fn(), warn: jest.fn() };

describe('AppReleaseService (API)', () => {
  it('đọc công khai: chưa cấu hình → mặc định; lỗi DB → mặc định; có cache ngắn', async () => {
    const store = new MemoryAppReleaseStore();
    let now = 1_000;
    const service = new AppReleaseService(store, { now: () => now, cacheMs: 30_000 });
    const first = await service.publicVersion();
    expect(first.android.latestVersion).toBeNull();
    expect(first.ios.storeUrl).toBe('https://apps.apple.com/vn/app/svn-erp/id6833822060');
    store.config = { ...store.config, ios: { ...store.config.ios, latestVersion: '9.9.9' } };
    expect((await service.publicVersion()).ios.latestVersion).toBeNull(); // còn trong cache
    now += 31_000;
    expect((await service.publicVersion()).ios.latestVersion).toBe('9.9.9');

    const broken = new AppReleaseService({ ...store, load: async () => Promise.reject(new Error('relation does not exist')) } as never);
    expect((await broken.publicVersion()).android.promptEnabled).toBe(true);
  });

  it('giới hạn tốc độ đọc công khai theo IP', () => {
    const service = new AppReleaseService(new MemoryAppReleaseStore(), { perMinute: 2, now: () => 0 });
    expect([service.allow('1.1.1.1'), service.allow('1.1.1.1'), service.allow('1.1.1.1'), service.allow('2.2.2.2')]).toEqual([true, true, false, true]);
  });

  it('lưu bản mới nhất mới + bật tự gửi → tạo đúng một lượt gửi cho nền tảng đổi; lưu lại không tạo thêm', async () => {
    const store = new MemoryAppReleaseStore();
    const service = new AppReleaseService(store);
    await service.save(ADMIN, { android: { latestVersion: '1.4.0', latestBuild: 31 }, settings: { autoPushOnSave: true } });
    expect(store.runs).toHaveLength(0); // lần đầu điền là đặt mốc, không tự gửi
    const body = { android: { latestVersion: '1.4.1', latestBuild: 32, releaseNotes: 'Sửa lỗi' }, ios: {}, settings: { autoPushOnSave: true } };
    const saved = await service.save(ADMIN, body);
    expect(saved.android.latestVersion).toBe('1.4.1');
    expect(store.runs).toHaveLength(1);
    expect(store.runs[0]).toMatchObject({ platform: 'android', version: '1.4.1', build: 32, source: 'save', title: 'Đã có SVN ERP 1.4.1', body: 'Sửa lỗi' });
    await service.save(ADMIN, body);
    expect(store.runs).toHaveLength(1);
  });

  it('tắt tự gửi thì lưu không tạo lượt; "Gửi thông báo ngay" tạo một lần, lần sau trả lượt cũ', async () => {
    const store = new MemoryAppReleaseStore();
    const service = new AppReleaseService(store);
    await service.save(ADMIN, { ios: { latestVersion: '1.4.1', minVersion: '1.4.1' }, settings: { autoPushOnSave: false } });
    expect(store.runs).toHaveLength(0);
    const first = await service.pushNow(ADMIN, 'ios');
    expect(first.created).toBe(true);
    expect(store.runs[0]).toMatchObject({ required: true, build: null });
    const again = await service.pushNow(ADMIN, 'ios');
    expect(again).toMatchObject({ created: false, run: { id: first.run.id } });
    await expect(service.pushNow(ADMIN, 'android')).rejects.toThrow('Chưa có phiên bản mới nhất');
    await expect(service.pushNow(ADMIN, 'web')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('cấu hình sai thì từ chối cả lượt, không ghi', async () => {
    const store = new MemoryAppReleaseStore();
    const service = new AppReleaseService(store);
    await expect(service.save(ADMIN, { android: { latestVersion: 'abc' } })).rejects.toBeInstanceOf(BadRequestException);
    expect(store.updatedAt).toBeNull();
  });

  it('service account: thiếu khoá thì báo rõ; có khoá thì lưu bản mã, trả về chỉ configured + email đã che', async () => {
    const store = new MemoryAppReleaseStore();
    const json = JSON.stringify({ type: 'service_account', client_email: 'play@du-an.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\nabc' });
    await expect(new AppReleaseService(store).setPlayCredentials(ADMIN, json)).rejects.toThrow('MOBILE_APP_SECRET_KEY');
    const secrets = AppReleaseSecrets.fromSecret(SECRET);
    const response = await new AppReleaseService(store, { secrets }).setPlayCredentials(ADMIN, json);
    expect(response.playCredentials).toEqual({ configured: true, clientEmail: 'pl…@du-an.iam.gserviceaccount.com', encryptionReady: true });
    expect(store.playCredentials).not.toContain('private_key');
    expect(JSON.parse(secrets.decrypt(store.playCredentials!)).client_email).toBe('play@du-an.iam.gserviceaccount.com');
    expect(JSON.stringify(response)).not.toContain('BEGIN PRIVATE KEY');
    const cleared = await new AppReleaseService(store, { secrets }).clearPlayCredentials(ADMIN);
    expect(cleared.playCredentials.configured).toBe(false);
  });

  it('"Lấy từ store": iOS gọi iTunes lookup đúng bundleId + country; Android chưa có service account thì báo rõ', async () => {
    const store = new MemoryAppReleaseStore();
    const urls: string[] = [];
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      return { ok: true, status: 200, text: async () => JSON.stringify({ resultCount: 1, results: [{ version: '1.4.0', trackViewUrl: 'https://apps.apple.com/vn/app/svn-erp/id6833822060?uo=4', releaseNotes: 'Mới', currentVersionReleaseDate: '2026-12-15T18:53:25Z' }] }) };
    };
    const service = new AppReleaseService(store, { fetch });
    await expect(service.storeLookup('ios')).resolves.toEqual({
      platform: 'ios',
      version: '1.4.0',
      build: null,
      storeUrl: 'https://apps.apple.com/vn/app/svn-erp/id6833822060',
      releaseNotes: 'Mới',
      releasedAt: '2026-12-15T18:53:25Z',
    });
    expect(urls[0]).toContain('bundleId=com.savina.enterprise.platform');
    expect(urls[0]).toContain('country=vn');
    await expect(service.storeLookup('android')).rejects.toThrow('service account');
  });
});

describe('AppReleaseJob (worker): gửi thông báo bản mới', () => {
  const ANDROID: FakeDevice[] = [
    { id: 'a-old', token: 'token-android-old-000000000000', platform: 'android', appVersion: '1.4.0', appBuild: 31 },
    { id: 'a-unknown', token: 'token-android-legacy-0000000000', platform: 'android', appVersion: null, appBuild: null },
    { id: 'a-new', token: 'token-android-new-000000000000', platform: 'android', appVersion: '1.4.1', appBuild: 32 },
    { id: 'a-off', token: 'token-android-off-000000000000', platform: 'android', appVersion: '1.4.0', appBuild: 31, optedOut: true },
    { id: 'a-dead', token: 'token-android-dead-00000000000', platform: 'android', appVersion: '1.3.0', appBuild: 20 },
    { id: 'i-old', token: 'token-ios-old-0000000000000000', platform: 'ios', appVersion: '1.4.0', appBuild: 31 },
  ];

  async function pendingAndroidRun(store: MemoryAppReleaseStore) {
    const service = new AppReleaseService(store);
    await service.save(ADMIN, { android: { latestVersion: '1.4.1', latestBuild: 32 }, settings: { autoPushOnSave: true } });
    await service.pushNow(ADMIN, 'android');
    return store.runs[0]!;
  }

  it('gửi đúng nền tảng, chỉ máy còn bản cũ (máy chưa báo phiên bản cũng nhận), bỏ người tắt nhóm, xoá token chết', async () => {
    const store = new MemoryAppReleaseStore();
    await pendingAndroidRun(store);
    const t1 = tenantDb(ANDROID);
    const { sender, calls } = fakeSender();
    await new AppReleaseJob(store, sender, tenantsOf({ t1: t1.db }), { logger: quiet }).runOnce();
    expect(calls).toHaveLength(1);
    expect([...calls[0]!.tokens].sort()).toEqual(
      ['token-android-dead-00000000000', 'token-android-legacy-0000000000', 'token-android-old-000000000000'].sort(),
    );
    expect(calls[0]!.message).toMatchObject({
      notification: { title: 'Đã có SVN ERP 1.4.1' },
      tag: 'app-update:android',
      data: { type: 'app.update', platform: 'android', version: '1.4.1', build: '32', required: 'false' },
    });
    expect(t1.queries.some((q) => q.sql === 'DELETE FROM core_schema.fcm_device_tokens WHERE id = ANY($1::uuid[])' && (q.params?.[0] as string[]).includes('a-dead'))).toBe(true);
    expect(store.runs[0]).toMatchObject({ status: 'done', tenantsDone: 1, devicesSent: 2, devicesRemoved: 1, lastError: null });
  });

  it('chạy lại / worker khởi động lại: không gửi trùng tenant đã xong; lượt đã xong không gửi nữa', async () => {
    const store = new MemoryAppReleaseStore();
    await pendingAndroidRun(store);
    const t1 = tenantDb(ANDROID);
    const t2 = tenantDb(ANDROID);
    const { sender, calls } = fakeSender();
    const busy = new Set(['t2']);
    const job = new AppReleaseJob(store, sender, tenantsOf({ t1: t1.db, t2: t2.db }, busy), { logger: quiet });
    await job.runOnce();
    expect(calls).toHaveLength(1); // t2 bận → lượt còn chờ
    expect(store.runs[0]).toMatchObject({ status: 'pending', tenantsDone: 1 });
    expect(store.runs[0]!.lastError).toContain('t2');
    busy.clear();
    await new AppReleaseJob(store, sender, tenantsOf({ t1: t1.db, t2: t2.db }, busy), { logger: quiet }).runOnce();
    expect(calls).toHaveLength(2); // chỉ thêm t2
    expect(store.runs[0]).toMatchObject({ status: 'done', tenantsDone: 2, lastError: null });
    await job.runOnce();
    expect(calls).toHaveLength(2);
  });

  it('DB tenant chưa có cột phiên bản (chưa chạy 0065): gửi mọi máy đúng nền tảng trừ người tắt nhóm', async () => {
    const store = new MemoryAppReleaseStore();
    await pendingAndroidRun(store);
    const t1 = tenantDb(ANDROID, { versionColumns: false });
    const { sender, calls } = fakeSender();
    await new AppReleaseJob(store, sender, tenantsOf({ t1: t1.db }), { logger: quiet }).runOnce();
    expect(calls[0]!.tokens).toHaveLength(4);
  });

  it('có thiết bị khách ERP Connect: gửi thêm cho khách đúng nền tảng', async () => {
    const store = new MemoryAppReleaseStore();
    await pendingAndroidRun(store);
    const guests: FakeDevice[] = [
      { id: 'g1', token: 'guest-android-token-0000000000', platform: 'android', appVersion: null, appBuild: null },
      { id: 'g2', token: 'guest-ios-token-00000000000000', platform: 'ios', appVersion: null, appBuild: null },
    ];
    const t1 = tenantDb(ANDROID, { guests });
    const { sender, calls } = fakeSender();
    await new AppReleaseJob(store, sender, tenantsOf({ t1: t1.db }), { logger: quiet }).runOnce();
    expect(calls.flatMap((call) => call.tokens)).toContain('guest-android-token-0000000000');
    expect(calls.flatMap((call) => call.tokens)).not.toContain('guest-ios-token-00000000000000');
    expect(store.runs[0]!.devicesSent).toBe(3);
  });

  it('chưa cấu hình FCM hoặc DB platform chưa chạy 0032: không gửi, không lỗi, lượt vẫn chờ', async () => {
    const store = new MemoryAppReleaseStore();
    await pendingAndroidRun(store);
    await new AppReleaseJob(store, null, tenantsOf({ t1: tenantDb(ANDROID).db }), { logger: quiet }).runOnce();
    expect(store.runs[0]!.status).toBe('pending');
    store.isReady = false;
    const { sender, calls } = fakeSender();
    await new AppReleaseJob(store, sender, tenantsOf({ t1: tenantDb(ANDROID).db }), { logger: quiet }).runOnce();
    expect(calls).toHaveLength(0);
  });
});

describe('AppReleaseJob (worker): tự phát hiện bản mới', () => {
  function itunes(version: string, notes = 'Ghi chú store'): FetchLike {
    return async (url) => {
      expect(url.startsWith('https://itunes.apple.com/lookup?')).toBe(true);
      return { ok: true, status: 200, text: async () => JSON.stringify({ resultCount: 1, results: [{ version, trackViewUrl: 'https://apps.apple.com/vn/app/svn-erp/id6833822060', releaseNotes: notes }] }) };
    };
  }

  it('tắt tự phát hiện thì không gọi store', async () => {
    const store = new MemoryAppReleaseStore();
    const fetch = jest.fn();
    await new AppReleaseJob(store, null, tenantsOf({}), { fetch, logger: quiet }).detectIfDue();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('App Store có bản mới hơn → cập nhật phiên bản iOS (build để trống) + tạo lượt gửi; theo chu kỳ; bản không mới hơn thì thôi', async () => {
    const store = new MemoryAppReleaseStore();
    await new AppReleaseService(store).save(ADMIN, {
      ios: { latestVersion: '1.4.0', releaseNotes: 'cũ' },
      settings: { autoDetectEnabled: true, autoDetectIntervalMinutes: 15, autoPushOnSave: false },
    });
    store.config = { ...store.config, settings: { ...store.config.settings, autoPushOnSave: true } };
    let now = Date.parse('2026-12-16T00:00:00Z');
    let version = '1.4.1';
    const fetch = jest.fn(async (url: string) => itunes(version)(url));
    const job = new AppReleaseJob(store, null, tenantsOf({}), { fetch, now: () => now, logger: quiet });
    expect(await job.detectIfDue()).toEqual(['ios']);
    expect(store.config.ios).toMatchObject({ latestVersion: '1.4.1', latestBuild: null, releaseNotes: 'Ghi chú store' });
    expect(store.runs).toHaveLength(1);
    expect(store.runs[0]).toMatchObject({ platform: 'ios', version: '1.4.1', build: null, source: 'detect' });
    expect(store.detectStatus.ios).toMatchObject({ ok: true, version: '1.4.1' });
    // Chưa tới chu kỳ: không gọi lại.
    now += 5 * 60_000;
    expect(await job.detectIfDue()).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
    // Tới chu kỳ, store vẫn 1.4.1: không tạo lượt mới.
    now += 15 * 60_000;
    expect(await job.detectIfDue()).toEqual([]);
    expect(store.runs).toHaveLength(1);
    // Store lùi/cache cũ (1.4.0): không hạ phiên bản.
    version = '1.4.0';
    now += 15 * 60_000;
    expect(await job.detectIfDue()).toEqual([]);
    expect(store.config.ios.latestVersion).toBe('1.4.1');
  });

  it('store lỗi mạng: ghi trạng thái lỗi, không đổi cấu hình', async () => {
    const store = new MemoryAppReleaseStore();
    await new AppReleaseService(store).save(ADMIN, { settings: { autoDetectEnabled: true } });
    const fetch: FetchLike = async () => {
      throw new Error('ECONNRESET');
    };
    await new AppReleaseJob(store, null, tenantsOf({}), { fetch, logger: quiet }).detectIfDue();
    expect(store.detectStatus.ios).toMatchObject({ ok: false, message: 'ECONNRESET' });
    expect(store.config.ios.latestVersion).toBeNull();
  });

  it('Android qua Google Play Developer API (máy chủ giả): JWT → edits.insert → tracks.get → edits.delete', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const secrets = AppReleaseSecrets.fromSecret(SECRET);
    const store = new MemoryAppReleaseStore();
    await new AppReleaseService(store, { secrets }).setPlayCredentials(
      ADMIN,
      JSON.stringify({ type: 'service_account', client_email: 'play@du-an.iam.gserviceaccount.com', private_key: privateKey }),
    );
    await new AppReleaseService(store).save(ADMIN, {
      android: { latestVersion: '1.4.0', latestBuild: 31 },
      settings: { autoDetectEnabled: true, autoPushOnSave: true },
    });
    const calls: string[] = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push(`${init?.method ?? 'GET'} ${url.split('?')[0]}`);
      const json = (value: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) });
      if (url.startsWith('https://itunes.apple.com')) return json({ resultCount: 0, results: [] });
      if (url === 'https://oauth2.googleapis.com/token') {
        expect(init?.body).toContain('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer');
        return json({ access_token: 'ya29.test' });
      }
      expect(init?.headers?.authorization).toBe('Bearer ya29.test');
      if (init?.method === 'POST') return json({ id: 'edit-1' });
      if (init?.method === 'DELETE') return json({});
      return json({
        track: 'production',
        releases: [
          { name: '31 (1.4.0)', versionCodes: ['31'], status: 'completed' },
          { name: '32 (1.4.1)', versionCodes: ['32'], status: 'inProgress', releaseNotes: [{ language: 'en-US', text: 'Fixes' }, { language: 'vi-VN', text: 'Sửa lỗi' }] },
          { name: '33 (1.5.0)', versionCodes: ['33'], status: 'draft' },
        ],
      });
    };
    const job = new AppReleaseJob(store, null, tenantsOf({}), { fetch, secrets, logger: quiet });
    expect(await job.detectIfDue()).toEqual(['android']);
    expect(store.config.android).toMatchObject({ latestVersion: '1.4.1', latestBuild: 32, releaseNotes: 'Sửa lỗi' });
    expect(store.runs.filter((run) => run.platform === 'android').map((run) => `${run.version}/${run.build}/${run.source}`)).toEqual(['1.4.1/32/detect']);
    expect(store.detectStatus.ios).toMatchObject({ ok: false });
    expect(calls).toEqual([
      'GET https://itunes.apple.com/lookup',
      'POST https://oauth2.googleapis.com/token',
      'POST https://androidpublisher.googleapis.com/androidpublisher/v3/applications/com.savina.enterprise.platform/edits',
      'GET https://androidpublisher.googleapis.com/androidpublisher/v3/applications/com.savina.enterprise.platform/edits/edit-1/tracks/production',
      'DELETE https://androidpublisher.googleapis.com/androidpublisher/v3/applications/com.savina.enterprise.platform/edits/edit-1',
    ]);
  });
});

describe('đặt mốc lần đầu', () => {
  it('tự phát hiện khi chưa có phiên bản nào: lấy bản store làm mốc, không tự gửi', async () => {
    const store = new MemoryAppReleaseStore();
    await new AppReleaseService(store).save(ADMIN, { settings: { autoDetectEnabled: true, autoPushOnSave: true } });
    const fetch: FetchLike = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ results: [{ version: '1.4.0', trackViewUrl: 'https://apps.apple.com/x' }] }) });
    expect(await new AppReleaseJob(store, null, tenantsOf({}), { fetch, logger: quiet }).detectIfDue()).toEqual([]);
    expect(store.config.ios.latestVersion).toBe('1.4.0');
    expect(store.runs).toHaveLength(0);
  });
});

describe('đọc dữ liệu store', () => {
  it('iTunes: không có kết quả hoặc version sai → null', () => {
    expect(parseItunesLookupResult({ resultCount: 0, results: [] })).toBeNull();
    expect(parseItunesLookupResult({ results: [{ version: 'abc', trackViewUrl: 'https://x' }] })).toBeNull();
  });

  it('Play: bỏ bản nháp/tạm dừng; tên release không có versionName thì version null', () => {
    expect(parsePlayTrack({ releases: [{ name: 'x', versionCodes: ['5'], status: 'draft' }] }, 'p.q')).toBeNull();
    expect(parsePlayTrack({ releases: [{ name: 'Bản tháng 12', versionCodes: ['40'], status: 'completed' }] }, 'p.q')).toMatchObject({ version: null, build: 40 });
  });
});

describe('khoá MOBILE_APP_SECRET_KEY', () => {
  it('thiếu hoặc ngắn hơn 32 ký tự → không bật; mã rồi giải đúng; khoá khác không giải được', () => {
    expect(AppReleaseSecrets.fromEnv({})).toBeUndefined();
    expect(AppReleaseSecrets.fromEnv({ MOBILE_APP_SECRET_KEY: 'ngan' })).toBeUndefined();
    const secrets = AppReleaseSecrets.fromEnv({ MOBILE_APP_SECRET_KEY: SECRET })!;
    const cipher = secrets.encrypt('bi-mat');
    expect(secrets.decrypt(cipher)).toBe('bi-mat');
    expect(() => AppReleaseSecrets.fromSecret(`${SECRET}-khac`).decrypt(cipher)).toThrow();
  });
});
