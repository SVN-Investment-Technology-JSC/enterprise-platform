import {
  belowMinimum,
  compareMobileBuilds,
  compareMobileVersions,
  defaultMobilePlatformRelease,
  deviceNeedsUpdate,
  maskServiceAccountEmail,
  mobileAppPushBody,
  mobileAppUpdatePush,
  parseMobileVersion,
  parsePlayServiceAccount,
  publicMobileAppVersion,
  readStoredMobileAppVersionConfig,
  sanitizeMobileAppVersionConfig,
} from '@enterprise-platform/contracts-identity';

describe('so phiên bản app di động', () => {
  it('đọc số chấm, bỏ v và +build; sai dạng → null', () => {
    expect(parseMobileVersion('1.4.0')).toEqual([1, 4, 0]);
    expect(parseMobileVersion('v1.4.0+31')).toEqual([1, 4, 0]);
    expect(parseMobileVersion('1.4.0-beta')).toBeNull();
    expect(parseMobileVersion('')).toBeNull();
    expect(parseMobileVersion(null)).toBeNull();
  });

  it('so theo từng số: 1.2 == 1.2.0, 1.2.10 > 1.2.9', () => {
    expect(compareMobileVersions('1.2', '1.2.0')).toBe(0);
    expect(compareMobileVersions('1.2.10', '1.2.9')).toBe(1);
    expect(compareMobileVersions('1.3.2', '1.4.0')).toBe(-1);
  });

  it('so version rồi build; một bên chưa biết build thì chỉ so version', () => {
    expect(compareMobileBuilds({ version: '1.4.0', build: 31 }, { version: '1.4.0', build: 32 })).toBe(-1);
    expect(compareMobileBuilds({ version: '1.4.0', build: 33 }, { version: '1.4.0', build: 32 })).toBe(1);
    expect(compareMobileBuilds({ version: '1.4.0', build: 31 }, { version: '1.4.0', build: null })).toBe(0);
    expect(compareMobileBuilds({ version: '1.4.1', build: 1 }, { version: '1.4.0', build: 99 })).toBe(1);
  });

  it('thiết bị chưa báo phiên bản coi như bản cũ (vẫn gửi); đã ở bản mới thì không', () => {
    const target = { version: '1.4.1', build: 32 };
    expect(deviceNeedsUpdate({ appVersion: null, appBuild: null }, target)).toBe(true);
    expect(deviceNeedsUpdate({ appVersion: '1.4.0', appBuild: 31 }, target)).toBe(true);
    expect(deviceNeedsUpdate({ appVersion: '1.4.1', appBuild: 32 }, target)).toBe(false);
    expect(deviceNeedsUpdate({ appVersion: '1.5.0', appBuild: 40 }, target)).toBe(false);
    expect(deviceNeedsUpdate({ appVersion: '1.4.1', appBuild: 31 }, target)).toBe(true);
  });

  it('dưới tối thiểu bắt buộc', () => {
    const release = { ...defaultMobilePlatformRelease('android'), latestVersion: '1.4.1', latestBuild: 32, minVersion: '1.4.0', minBuild: 31 };
    expect(belowMinimum(release, { version: '1.3.2', build: 30 })).toBe(true);
    expect(belowMinimum(release, { version: '1.4.0', build: 31 })).toBe(false);
    expect(belowMinimum({ ...release, minVersion: null }, { version: '1.0.0', build: 1 })).toBe(false);
  });
});

describe('kiểm cấu hình phiên bản', () => {
  it('cấu hình rỗng → mặc định (link store đúng, nhắc bật, hoãn 24 giờ, chu kỳ 15 phút)', () => {
    const { value, errors } = sanitizeMobileAppVersionConfig({});
    expect(errors).toEqual([]);
    expect(value.android.storeUrl).toBe('https://play.google.com/store/apps/details?id=com.savina.enterprise.platform');
    expect(value.ios.storeUrl).toBe('https://apps.apple.com/vn/app/svn-erp/id6833822060');
    expect(value.ios).toMatchObject({ latestVersion: null, promptEnabled: true, snoozeHours: 24 });
    expect(value.settings).toMatchObject({ autoDetectIntervalMinutes: 15, iosCountry: 'vn', playTrack: 'production', autoPushOnSave: true });
  });

  it('nhận build dạng chuỗi số, chuẩn hoá version', () => {
    const { value, errors } = sanitizeMobileAppVersionConfig({ android: { latestVersion: 'v1.4.1', latestBuild: '32', minVersion: '1.4', minBuild: 31 } });
    expect(errors).toEqual([]);
    expect(value.android).toMatchObject({ latestVersion: '1.4.1', latestBuild: 32, minVersion: '1.4', minBuild: 31 });
  });

  it('từ chối: version sai, build âm, link không https, tối thiểu cao hơn mới nhất, hoãn ngoài khoảng, ghi chú quá dài', () => {
    const { errors } = sanitizeMobileAppVersionConfig({
      android: { latestVersion: '1.4.x', latestBuild: -1 },
      ios: { latestVersion: '1.4.0', minVersion: '1.5.0', storeUrl: 'http://apps.apple.com', snoozeHours: 0, releaseNotes: 'a'.repeat(2001) },
      settings: { autoDetectIntervalMinutes: 1 },
    });
    expect(errors.join('\n')).toMatch(/Android: phiên bản mới nhất/);
    expect(errors.join('\n')).toMatch(/Android: build mới nhất/);
    expect(errors.join('\n')).toMatch(/iOS: phiên bản tối thiểu không được cao hơn/);
    expect(errors.join('\n')).toMatch(/https/);
    expect(errors.join('\n')).toMatch(/Để sau/);
    expect(errors.join('\n')).toMatch(/2000/);
    expect(errors.join('\n')).toMatch(/Chu kỳ/);
  });

  it('đọc dữ liệu cũ hỏng: không ném lỗi, giữ phần đọc được', () => {
    const config = readStoredMobileAppVersionConfig({ ios: { latestVersion: '1.4.0', minVersion: '9.9.9' }, settings: 'x' });
    expect(config.ios.latestVersion).toBe('1.4.0');
    expect(config.ios.minVersion).toBeNull();
    expect(config.settings.iosBundleId).toBe('com.savina.enterprise.platform');
  });

  it('endpoint công khai không lộ cài đặt chung', () => {
    const { value } = sanitizeMobileAppVersionConfig({});
    const body = publicMobileAppVersion(value, null);
    expect(Object.keys(body).sort()).toEqual(['android', 'ios', 'updatedAt']);
    expect(JSON.stringify(body)).not.toContain('playTrack');
  });

  it('service account: kiểm dạng, che email', () => {
    expect(parsePlayServiceAccount('{').ok).toBe(false);
    expect(parsePlayServiceAccount(JSON.stringify({ type: 'user' })).ok).toBe(false);
    const ok = parsePlayServiceAccount(
      JSON.stringify({ type: 'service_account', client_email: 'play@du-an.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\nx' }),
    );
    expect(ok.ok).toBe(true);
    expect(maskServiceAccountEmail('play@du-an.iam.gserviceaccount.com')).toBe('pl…@du-an.iam.gserviceaccount.com');
  });
});

describe('gói push "có bản mới"', () => {
  it('tiêu đề, nội dung một dòng ≤ 200 ký tự, data đúng hợp đồng với app', () => {
    const push = mobileAppUpdatePush({
      platform: 'android',
      version: '1.4.1',
      build: 32,
      storeUrl: 'https://play.google.com/store/apps/details?id=com.savina.enterprise.platform',
      required: false,
      releaseNotes: '• Sửa lỗi chat\n• Thêm họp trực tuyến',
    });
    expect(push.title).toBe('Đã có SVN ERP 1.4.1');
    expect(push.body).toBe('Sửa lỗi chat · Thêm họp trực tuyến');
    expect(push.tag).toBe('app-update:android');
    expect(push.data).toEqual({
      type: 'app.update',
      platform: 'android',
      version: '1.4.1',
      build: '32',
      storeUrl: 'https://play.google.com/store/apps/details?id=com.savina.enterprise.platform',
      required: 'false',
      deepLink: '',
    });
  });

  it('không có ghi chú → câu mặc định; ghi chú dài bị cắt', () => {
    expect(mobileAppPushBody(null)).toBe('Bấm để cập nhật lên phiên bản mới.');
    expect(mobileAppPushBody('x'.repeat(300))).toHaveLength(200);
    expect(mobileAppUpdatePush({ platform: 'ios', version: '1.4.1', build: null, storeUrl: 'https://a', required: true }).data).toMatchObject({
      build: '',
      required: 'true',
    });
  });
});
