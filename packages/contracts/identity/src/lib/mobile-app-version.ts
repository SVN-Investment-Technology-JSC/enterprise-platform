/**
 * Phiên bản ứng dụng di động SVN ERP (Android, iOS) do quản trị nền tảng cấu hình ở `/platform/mobile-app-version`
 * (docs/mobile-app-version.md). App đọc công khai `MOBILE_APP_VERSION_ENDPOINT` ở mọi lần mở / quay lại để biết:
 * - bản mới nhất (version + build) → nhắc không chặn "Có bản x.y.z";
 * - bản tối thiểu bắt buộc → dưới mức này app chặn toàn màn "Cần cập nhật";
 * - link store, ghi chú phát hành, bật/tắt nhắc, số giờ "Để sau".
 * Khi có bản mới, máy chủ còn đẩy FCM "Đã có SVN ERP x.y.z" (`mobileAppUpdatePush`) tới thiết bị còn bản cũ.
 *
 * Mọi logic thuần (kiểm đầu vào, so phiên bản, chọn thiết bị, dựng gói push) nằm ở đây để web, API, worker và test dùng chung.
 */

export const MOBILE_APP_VERSION_ENDPOINT = '/api/platform/v1/public/mobile-app-version';
export const MOBILE_APP_VERSION_ADMIN_ENDPOINT = '/api/platform/v1/brand/mobile-app-version';

export const MOBILE_PLATFORMS = ['android', 'ios'] as const;
export type MobilePlatform = (typeof MOBILE_PLATFORMS)[number];

export function isMobilePlatform(value: unknown): value is MobilePlatform {
  return value === 'android' || value === 'ios';
}

export const MOBILE_PLATFORM_LABELS: Readonly<Record<MobilePlatform, string>> = { android: 'Android', ios: 'iOS' };

/** Gói/bundle của app (trùng giữa Android và iOS). */
export const MOBILE_APP_BUNDLE_ID = 'com.savina.enterprise.platform';
export const DEFAULT_MOBILE_STORE_URLS: Readonly<Record<MobilePlatform, string>> = {
  android: `https://play.google.com/store/apps/details?id=${MOBILE_APP_BUNDLE_ID}`,
  ios: 'https://apps.apple.com/vn/app/svn-erp/id6833822060',
};

/** Cấu hình một nền tảng, cũng là đúng thứ endpoint công khai trả về cho app. */
export interface MobilePlatformRelease {
  readonly latestVersion: string | null;
  /** Số build (Android = versionCode, iOS = CFBundleVersion); `null` = chưa biết, chỉ so theo version. */
  readonly latestBuild: number | null;
  readonly minVersion: string | null;
  readonly minBuild: number | null;
  readonly storeUrl: string;
  readonly releaseNotes: string | null;
  /** Tắt thì app không nhắc bản mới (bản tối thiểu bắt buộc vẫn chặn). */
  readonly promptEnabled: boolean;
  /** "Để sau" hoãn nhắc cùng phiên bản trong ngần này giờ. */
  readonly snoozeHours: number;
}

/** Cài đặt chung (chỉ trang quản trị thấy, không trả công khai). */
export interface MobileAppVersionSettings {
  /** Lưu "phiên bản mới nhất" mới thì tự tạo lượt đẩy thông báo. */
  readonly autoPushOnSave: boolean;
  /** Worker tự hỏi App Store (và Google Play nếu có service account) để biết bản mới. */
  readonly autoDetectEnabled: boolean;
  readonly autoDetectIntervalMinutes: number;
  readonly iosBundleId: string;
  readonly iosCountry: string;
  readonly androidPackage: string;
  readonly playTrack: string;
}

export interface MobileAppVersionConfig {
  readonly android: MobilePlatformRelease;
  readonly ios: MobilePlatformRelease;
  readonly settings: MobileAppVersionSettings;
}

/** Endpoint công khai: chỉ phần an toàn để lộ (không có cài đặt, không có bí mật). */
export interface MobileAppVersionPublic {
  readonly android: MobilePlatformRelease;
  readonly ios: MobilePlatformRelease;
  readonly updatedAt: string | null;
}

export interface MobileAppDetectStatus {
  readonly checkedAt: string;
  readonly ok: boolean;
  readonly version?: string | null;
  readonly build?: number | null;
  readonly message?: string;
}

export interface MobileAppPushRun {
  readonly id: string;
  readonly platform: MobilePlatform;
  readonly version: string;
  readonly build: number | null;
  readonly source: 'manual' | 'save' | 'detect';
  readonly status: 'pending' | 'done';
  readonly createdAt: string;
  readonly completedAt: string | null;
  readonly tenantsDone: number;
  readonly devicesSent: number;
  readonly devicesFailed: number;
  readonly devicesRemoved: number;
  readonly lastError: string | null;
}

/** Trang quản trị đọc: cấu hình + trạng thái (không bao giờ có JSON service account). */
export interface MobileAppVersionAdminResponse extends MobileAppVersionConfig {
  readonly updatedAt: string | null;
  readonly playCredentials: { readonly configured: boolean; readonly clientEmail: string | null; readonly encryptionReady: boolean };
  readonly detectStatus: Partial<Record<MobilePlatform, MobileAppDetectStatus>>;
  readonly pushRuns: readonly MobileAppPushRun[];
}

/** Kết quả "Lấy từ store" để điền form (không tự lưu). */
export interface MobileStoreLookupResult {
  readonly platform: MobilePlatform;
  readonly version: string | null;
  readonly build: number | null;
  readonly storeUrl: string | null;
  readonly releaseNotes: string | null;
  readonly releasedAt: string | null;
}

export const MOBILE_VERSION_PATTERN = /^\d{1,6}(\.\d{1,6}){0,3}$/;
export const MAX_MOBILE_BUILD = 2_147_483_647;
export const MAX_RELEASE_NOTES_LENGTH = 2000;
export const MOBILE_SNOOZE_HOURS = { min: 1, max: 720, default: 24 } as const;
export const MOBILE_DETECT_INTERVAL_MINUTES = { min: 5, max: 1440, default: 15 } as const;

export function defaultMobilePlatformRelease(platform: MobilePlatform): MobilePlatformRelease {
  return {
    latestVersion: null,
    latestBuild: null,
    minVersion: null,
    minBuild: null,
    storeUrl: DEFAULT_MOBILE_STORE_URLS[platform],
    releaseNotes: null,
    promptEnabled: true,
    snoozeHours: MOBILE_SNOOZE_HOURS.default,
  };
}

export function defaultMobileAppVersionSettings(): MobileAppVersionSettings {
  return {
    autoPushOnSave: true,
    autoDetectEnabled: false,
    autoDetectIntervalMinutes: MOBILE_DETECT_INTERVAL_MINUTES.default,
    iosBundleId: MOBILE_APP_BUNDLE_ID,
    iosCountry: 'vn',
    androidPackage: MOBILE_APP_BUNDLE_ID,
    playTrack: 'production',
  };
}

export function defaultMobileAppVersionConfig(): MobileAppVersionConfig {
  return {
    android: defaultMobilePlatformRelease('android'),
    ios: defaultMobilePlatformRelease('ios'),
    settings: defaultMobileAppVersionSettings(),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// So sánh phiên bản

/** "1.4.0" → [1, 4, 0]; chuỗi sai dạng → `null`. Bỏ tiền tố `v` và phần `+build`. */
export function parseMobileVersion(raw: string | null | undefined): number[] | null {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (value.startsWith('v') || value.startsWith('V')) value = value.slice(1);
  value = value.split('+')[0]!.trim();
  if (!MOBILE_VERSION_PATTERN.test(value)) return null;
  return value.split('.').map((part) => Number(part));
}

/** So "1.2" với "1.2.0" là bằng; "1.2.10" > "1.2.9". Chuỗi sai dạng coi như 0. */
export function compareMobileVersions(a: string, b: string): number {
  const pa = parseMobileVersion(a) ?? [0];
  const pb = parseMobileVersion(b) ?? [0];
  const length = Math.max(pa.length, pb.length);
  for (let index = 0; index < length; index += 1) {
    const x = pa[index] ?? 0;
    const y = pb[index] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export interface MobileBuildRef {
  readonly version: string;
  readonly build?: number | null;
}

/**
 * So hai bản theo version rồi build. Build chỉ được so khi CẢ HAI bên đều biết build (iOS tự phát hiện không có build): thiếu một bên
 * thì chỉ so version.
 */
export function compareMobileBuilds(a: MobileBuildRef, b: MobileBuildRef): number {
  const byVersion = compareMobileVersions(a.version, b.version);
  if (byVersion !== 0) return byVersion;
  if (a.build === null || a.build === undefined || b.build === null || b.build === undefined) return 0;
  return a.build === b.build ? 0 : a.build < b.build ? -1 : 1;
}

/**
 * Thiết bị đang chạy `device` có cần báo bản `target` không. Thiết bị chưa báo phiên bản (app cũ trước 0065) coi là bản cũ: vẫn gửi,
 * vì chính những máy đó mới cần biết có bản mới.
 */
export function deviceNeedsUpdate(device: { readonly appVersion: string | null; readonly appBuild: number | null }, target: MobileBuildRef): boolean {
  if (!device.appVersion || !parseMobileVersion(device.appVersion)) return true;
  return compareMobileBuilds({ version: device.appVersion, build: device.appBuild }, target) < 0;
}

/** Bản đang chạy dưới mức tối thiểu bắt buộc của nền tảng? (Dùng chung với logic app để test cùng kỳ vọng.) */
export function belowMinimum(release: MobilePlatformRelease, current: MobileBuildRef): boolean {
  if (!release.minVersion) return false;
  return compareMobileBuilds(current, { version: release.minVersion, build: release.minBuild }) < 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// Kiểm đầu vào

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeVersion(value: unknown, label: string, errors: string[]): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !parseMobileVersion(value)) {
    errors.push(`${label} phải có dạng số chấm, ví dụ 1.4.0.`);
    return null;
  }
  return parseMobileVersion(value)!.join('.');
}

function normalizeBuild(value: unknown, label: string, errors: string[]): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = typeof value === 'string' && /^\d{1,10}$/.test(value.trim()) ? Number(value.trim()) : value;
  if (typeof parsed !== 'number' || !Number.isInteger(parsed) || parsed < 0 || parsed > MAX_MOBILE_BUILD) {
    errors.push(`${label} phải là số nguyên không âm.`);
    return null;
  }
  return parsed;
}

function normalizeHttpsUrl(value: unknown, fallback: string, label: string, errors: string[]): string {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string' || value.length > 500) {
    errors.push(`${label} không hợp lệ.`);
    return fallback;
  }
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:') throw new Error('not https');
    return url.toString();
  } catch {
    errors.push(`${label} phải là đường dẫn https.`);
    return fallback;
  }
}

function normalizeInt(value: unknown, range: { min: number; max: number; default: number }, label: string, errors: string[]): number {
  if (value === undefined || value === null || value === '') return range.default;
  const parsed = typeof value === 'string' && /^\d{1,6}$/.test(value.trim()) ? Number(value.trim()) : value;
  if (typeof parsed !== 'number' || !Number.isInteger(parsed) || parsed < range.min || parsed > range.max) {
    errors.push(`${label} phải từ ${range.min} đến ${range.max}.`);
    return range.default;
  }
  return parsed;
}

function normalizeBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function normalizeIdentifier(value: unknown, fallback: string, pattern: RegExp, label: string, errors: string[]): string {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string' || !pattern.test(value.trim())) {
    errors.push(`${label} không hợp lệ.`);
    return fallback;
  }
  return value.trim();
}

/** Ghi chú: bỏ ký tự điều khiển (giữ xuống dòng), cắt khoảng trắng; dài quá thì báo lỗi. */
function normalizeNotes(value: unknown, label: string, errors: string[]): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    errors.push(`${label} không hợp lệ.`);
    return null;
  }
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').trim();
  if (cleaned.length > MAX_RELEASE_NOTES_LENGTH) {
    errors.push(`${label} tối đa ${MAX_RELEASE_NOTES_LENGTH} ký tự.`);
    return cleaned.slice(0, MAX_RELEASE_NOTES_LENGTH);
  }
  return cleaned || null;
}

export function sanitizeMobilePlatformRelease(
  platform: MobilePlatform,
  input: unknown,
): { readonly value: MobilePlatformRelease; readonly errors: readonly string[] } {
  const errors: string[] = [];
  const base = defaultMobilePlatformRelease(platform);
  const raw = isRecord(input) ? input : {};
  const label = MOBILE_PLATFORM_LABELS[platform];
  const latestVersion = normalizeVersion(raw.latestVersion, `${label}: phiên bản mới nhất`, errors);
  const latestBuild = normalizeBuild(raw.latestBuild, `${label}: build mới nhất`, errors);
  const minVersion = normalizeVersion(raw.minVersion, `${label}: phiên bản tối thiểu`, errors);
  const minBuild = normalizeBuild(raw.minBuild, `${label}: build tối thiểu`, errors);
  if (latestBuild !== null && !latestVersion) errors.push(`${label}: nhập phiên bản mới nhất trước khi nhập build.`);
  if (minBuild !== null && !minVersion) errors.push(`${label}: nhập phiên bản tối thiểu trước khi nhập build.`);
  if (minVersion && !latestVersion) errors.push(`${label}: đặt phiên bản tối thiểu thì phải có phiên bản mới nhất.`);
  if (
    minVersion &&
    latestVersion &&
    compareMobileBuilds({ version: minVersion, build: minBuild }, { version: latestVersion, build: latestBuild }) > 0
  ) {
    errors.push(`${label}: phiên bản tối thiểu không được cao hơn phiên bản mới nhất.`);
  }
  const value: MobilePlatformRelease = {
    latestVersion,
    latestBuild: latestVersion ? latestBuild : null,
    minVersion: latestVersion ? minVersion : null,
    minBuild: minVersion ? minBuild : null,
    storeUrl: normalizeHttpsUrl(raw.storeUrl, base.storeUrl, `${label}: đường dẫn store`, errors),
    releaseNotes: normalizeNotes(raw.releaseNotes, `${label}: ghi chú phát hành`, errors),
    promptEnabled: normalizeBool(raw.promptEnabled, base.promptEnabled),
    snoozeHours: normalizeInt(raw.snoozeHours, MOBILE_SNOOZE_HOURS, `${label}: số giờ "Để sau"`, errors),
  };
  return { value, errors };
}

const BUNDLE_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;

export function sanitizeMobileAppVersionSettings(input: unknown): { readonly value: MobileAppVersionSettings; readonly errors: readonly string[] } {
  const errors: string[] = [];
  const base = defaultMobileAppVersionSettings();
  const raw = isRecord(input) ? input : {};
  const value: MobileAppVersionSettings = {
    autoPushOnSave: normalizeBool(raw.autoPushOnSave, base.autoPushOnSave),
    autoDetectEnabled: normalizeBool(raw.autoDetectEnabled, base.autoDetectEnabled),
    autoDetectIntervalMinutes: normalizeInt(raw.autoDetectIntervalMinutes, MOBILE_DETECT_INTERVAL_MINUTES, 'Chu kỳ tự phát hiện (phút)', errors),
    iosBundleId: normalizeIdentifier(raw.iosBundleId, base.iosBundleId, BUNDLE_PATTERN, 'Bundle ID iOS', errors),
    iosCountry: normalizeIdentifier(raw.iosCountry, base.iosCountry, /^[a-z]{2}$/i, 'Mã quốc gia App Store', errors).toLowerCase(),
    androidPackage: normalizeIdentifier(raw.androidPackage, base.androidPackage, BUNDLE_PATTERN, 'Gói Android', errors),
    playTrack: normalizeIdentifier(raw.playTrack, base.playTrack, /^[a-z][a-z0-9:_-]{0,49}$/i, 'Kênh Google Play', errors),
  };
  return { value, errors };
}

export function sanitizeMobileAppVersionConfig(input: unknown): { readonly value: MobileAppVersionConfig; readonly errors: readonly string[] } {
  const raw = isRecord(input) ? input : {};
  const android = sanitizeMobilePlatformRelease('android', raw.android);
  const ios = sanitizeMobilePlatformRelease('ios', raw.ios);
  const settings = sanitizeMobileAppVersionSettings(raw.settings);
  return {
    value: { android: android.value, ios: ios.value, settings: settings.value },
    errors: [...android.errors, ...ios.errors, ...settings.errors],
  };
}

/** Đọc dữ liệu đã lưu (có thể cũ/hỏng): phần sai lặng lẽ về mặc định. */
export function readStoredMobileAppVersionConfig(input: unknown): MobileAppVersionConfig {
  const raw = isRecord(input) ? input : {};
  const platform = (key: MobilePlatform): MobilePlatformRelease => {
    const result = sanitizeMobilePlatformRelease(key, raw[key]);
    if (result.errors.length === 0) return result.value;
    // Dữ liệu cũ hỏng: giữ từng trường đọc được, bỏ ràng buộc chéo.
    return { ...result.value, minVersion: null, minBuild: null };
  };
  return { android: platform('android'), ios: platform('ios'), settings: sanitizeMobileAppVersionSettings(raw.settings).value };
}

export function publicMobileAppVersion(config: MobileAppVersionConfig, updatedAt: string | null): MobileAppVersionPublic {
  return { android: config.android, ios: config.ios, updatedAt };
}

/** Kiểm JSON service account Google Play (chỉ dạng, không gọi Google). */
export function parsePlayServiceAccount(
  raw: unknown,
): { readonly ok: true; readonly clientEmail: string; readonly privateKey: string; readonly json: string } | { readonly ok: false; readonly error: string } {
  if (typeof raw !== 'string' || raw.trim().length === 0) return { ok: false, error: 'Dán nội dung tệp JSON service account.' };
  if (raw.length > 15_000) return { ok: false, error: 'Tệp JSON quá lớn.' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'Nội dung không phải JSON hợp lệ.' };
  }
  if (!isRecord(parsed)) return { ok: false, error: 'Nội dung không phải JSON service account.' };
  const { type, client_email: clientEmail, private_key: privateKey } = parsed;
  if (type !== 'service_account') return { ok: false, error: 'JSON phải có "type": "service_account".' };
  if (typeof clientEmail !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(clientEmail)) return { ok: false, error: 'Thiếu client_email.' };
  if (typeof privateKey !== 'string' || !privateKey.includes('PRIVATE KEY')) return { ok: false, error: 'Thiếu private_key.' };
  return { ok: true, clientEmail, privateKey, json: JSON.stringify(parsed) };
}

/** Che email service account khi hiển thị: `ab…@du-an.iam.gserviceaccount.com`. */
export function maskServiceAccountEmail(email: string | null): string | null {
  if (!email) return null;
  const at = email.indexOf('@');
  if (at <= 0) return '…';
  return `${email.slice(0, Math.min(2, at))}…${email.slice(at)}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Gói push "có bản mới"

export const MOBILE_APP_UPDATE_PUSH_TYPE = 'app.update';
/** Nhóm thông báo trong danh mục tuỳ chọn (người dùng tắt được). */
export const MOBILE_APP_UPDATE_PREFERENCE = { module: 'app', category: 'update' } as const;
export const MOBILE_APP_PUSH_BODY_MAX = 200;
export const MOBILE_APP_PUSH_DEFAULT_BODY = 'Bấm để cập nhật lên phiên bản mới.';

export interface MobileAppUpdatePush {
  readonly title: string;
  readonly body: string;
  readonly tag: string;
  readonly data: Readonly<Record<string, string>>;
}

/** Ghi chú phát hành rút gọn thành một dòng ≤ `MOBILE_APP_PUSH_BODY_MAX` ký tự. */
export function mobileAppPushBody(notes: string | null | undefined): string {
  const line = (notes ?? '')
    .split('\n')
    .map((part) => part.replace(/^[\s•*·-]+/, '').trim())
    .filter(Boolean)
    .join(' · ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!line) return MOBILE_APP_PUSH_DEFAULT_BODY;
  return line.length <= MOBILE_APP_PUSH_BODY_MAX ? line : `${line.slice(0, MOBILE_APP_PUSH_BODY_MAX - 1).trimEnd()}…`;
}

export function mobileAppUpdatePush(input: {
  readonly platform: MobilePlatform;
  readonly version: string;
  readonly build: number | null;
  readonly storeUrl: string;
  readonly required: boolean;
  readonly releaseNotes?: string | null;
  readonly title?: string;
  readonly body?: string;
}): MobileAppUpdatePush {
  return {
    title: input.title ?? `Đã có SVN ERP ${input.version}`,
    body: input.body ?? mobileAppPushBody(input.releaseNotes),
    tag: `app-update:${input.platform}`,
    data: {
      type: MOBILE_APP_UPDATE_PUSH_TYPE,
      platform: input.platform,
      version: input.version,
      build: input.build === null ? '' : String(input.build),
      storeUrl: input.storeUrl,
      required: input.required ? 'true' : 'false',
      deepLink: '',
    },
  };
}
