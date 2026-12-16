import {
  compareMobileBuilds,
  mobileAppUpdatePush,
  parsePlayServiceAccount,
  type MobilePlatform,
  type MobilePlatformRelease,
} from '@enterprise-platform/contracts-identity';
import type { AppReleaseSecrets } from './app-release-secrets.js';
import type { NewPushRun } from './app-release.store.js';

/** Bản mới nhất này có bắt buộc không: tối thiểu bắt buộc bằng đúng bản mới nhất. */
export function releaseRequired(release: MobilePlatformRelease): boolean {
  if (!release.latestVersion || !release.minVersion) return false;
  return compareMobileBuilds({ version: release.minVersion, build: release.minBuild }, { version: release.latestVersion, build: release.latestBuild }) >= 0;
}

/** Dựng lượt gửi "có bản mới" cho bản mới nhất của nền tảng; chưa có bản mới nhất thì `null`. */
export function pushRunFor(
  platform: MobilePlatform,
  release: MobilePlatformRelease,
  source: NewPushRun['source'],
  requestedBy: string | null,
): NewPushRun | null {
  if (!release.latestVersion) return null;
  const required = releaseRequired(release);
  const push = mobileAppUpdatePush({
    platform,
    version: release.latestVersion,
    build: release.latestBuild,
    storeUrl: release.storeUrl,
    required,
    releaseNotes: release.releaseNotes,
  });
  return {
    platform,
    version: release.latestVersion,
    build: release.latestBuild,
    required,
    title: push.title,
    body: push.body,
    storeUrl: release.storeUrl,
    source,
    requestedBy,
  };
}

/** Bản mới nhất có đổi lên không (để tự gửi thông báo khi lưu). */
export function latestRaised(before: MobilePlatformRelease, after: MobilePlatformRelease): boolean {
  if (!after.latestVersion) return false;
  // Lần đầu điền phiên bản (chưa có gì) là đặt mốc, KHÔNG tự gửi: app hiện hành chưa báo phiên bản khi đăng ký thiết bị nên mọi máy
  // đều bị coi là bản cũ; muốn báo thì bấm "Gửi thông báo ngay".
  if (!before.latestVersion) return false;
  return (
    compareMobileBuilds(
      { version: after.latestVersion, build: after.latestBuild },
      { version: before.latestVersion, build: before.latestBuild },
    ) > 0
  );
}

/** Giải mã JSON service account đã lưu. Khoá gốc đổi/thiếu thì báo rõ để quản trị dán lại. */
export function decryptPlayAccount(secrets: AppReleaseSecrets | undefined, cipher: string): { clientEmail: string; privateKey: string } {
  if (!secrets) throw new Error('Máy chủ chưa đặt khoá MOBILE_APP_SECRET_KEY nên không đọc được service account đã lưu.');
  let json: string;
  try {
    json = secrets.decrypt(cipher);
  } catch {
    throw new Error('Không giải mã được service account đã lưu (khoá MOBILE_APP_SECRET_KEY đã đổi?). Dán lại JSON.');
  }
  const parsed = parsePlayServiceAccount(json);
  if (!parsed.ok) throw new Error(parsed.error);
  return { clientEmail: parsed.clientEmail, privateKey: parsed.privateKey };
}
