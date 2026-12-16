import {
  defaultMobileAppVersionConfig,
  maskServiceAccountEmail,
  parsePlayServiceAccount,
  publicMobileAppVersion,
  sanitizeMobileAppVersionConfig,
  type MobileAppPushRun,
  type MobileAppVersionAdminResponse,
  type MobileAppVersionPublic,
  type MobileStoreLookupResult,
} from '@enterprise-platform/contracts-identity';
import { BadRequestException } from '@nestjs/common';
import { lookupAppStore, lookupGooglePlay, type FetchLike } from './app-release-lookup.js';
import { decryptPlayAccount, latestRaised, pushRunFor } from './app-release-runs.js';
import type { AppReleaseSecrets } from './app-release-secrets.js';
import type { AppReleaseState, AppReleaseStore } from './app-release.store.js';

export interface AppReleaseServiceOptions {
  readonly secrets?: AppReleaseSecrets;
  readonly fetch?: FetchLike;
  /** Thời gian giữ bản đọc công khai trong bộ nhớ (ms); lưu xong thì xoá ngay. */
  readonly cacheMs?: number;
  /** Số lần đọc công khai tối đa mỗi IP trong một phút. */
  readonly perMinute?: number;
  readonly now?: () => number;
}

/**
 * Phiên bản ứng dụng di động (docs/mobile-app-version.md). Đọc công khai chỉ trả `MobileAppVersionPublic` (phiên bản, link store, ghi
 * chú, cờ nhắc); lỗi DB hay chưa cấu hình thì trả mặc định để app không bao giờ hỏng. Phần quản trị: lưu cấu hình, gửi thông báo ngay,
 * lấy từ store, service account Google Play (chỉ ghi, mã hoá).
 */
export class AppReleaseService {
  private cached: { readonly value: MobileAppVersionPublic; readonly expiresAt: number } | undefined;
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private readonly cacheMs: number;
  private readonly perMinute: number;
  private readonly now: () => number;

  constructor(private readonly store: AppReleaseStore, private readonly options: AppReleaseServiceOptions = {}) {
    this.cacheMs = options.cacheMs ?? 30_000;
    this.perMinute = options.perMinute ?? 120;
    this.now = options.now ?? Date.now;
  }

  /** Giới hạn tốc độ đọc công khai theo IP (cửa sổ cố định 1 phút, trong bộ nhớ). `false` là vượt giới hạn. */
  allow(ip: string): boolean {
    const now = this.now();
    if (this.hits.size > 5000) for (const [key, entry] of this.hits) if (entry.resetAt <= now) this.hits.delete(key);
    const entry = this.hits.get(ip);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(ip, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.perMinute;
  }

  async publicVersion(): Promise<MobileAppVersionPublic> {
    const now = this.now();
    if (this.cached && this.cached.expiresAt > now) return this.cached.value;
    let value: MobileAppVersionPublic;
    try {
      const state = await this.store.load();
      value = publicMobileAppVersion(state.config, state.updatedAt);
    } catch {
      value = publicMobileAppVersion(defaultMobileAppVersionConfig(), null);
    }
    this.cached = { value, expiresAt: now + this.cacheMs };
    return value;
  }

  async get(): Promise<MobileAppVersionAdminResponse> {
    return this.adminResponse(await this.store.load());
  }

  /** Thay toàn bộ cấu hình. Giá trị sai thì từ chối cả lượt. Bản mới nhất tăng + bật tự gửi → tạo lượt gửi thông báo. */
  async save(userId: string, input: unknown): Promise<MobileAppVersionAdminResponse> {
    const { value, errors } = sanitizeMobileAppVersionConfig(input);
    if (errors.length > 0) throw new BadRequestException({ code: 'INVALID_MOBILE_APP_VERSION', message: errors[0], errors });
    const before = await this.store.load();
    const saved = await this.store.saveConfig(value, userId);
    this.cached = undefined;
    if (value.settings.autoPushOnSave) {
      for (const platform of ['android', 'ios'] as const) {
        if (!latestRaised(before.config[platform], value[platform])) continue;
        const run = pushRunFor(platform, value[platform], 'save', userId);
        if (run) await this.store.createPushRun(run);
      }
    }
    return this.adminResponse(saved);
  }

  /** "Gửi thông báo ngay": một lần cho mỗi (nền tảng, phiên bản, build); đã gửi thì trả lượt cũ. */
  async pushNow(userId: string, platform: unknown): Promise<{ readonly created: boolean; readonly run: MobileAppPushRun }> {
    if (platform !== 'android' && platform !== 'ios') throw new BadRequestException('Nền tảng phải là android hoặc ios.');
    const state = await this.store.load();
    const run = pushRunFor(platform, state.config[platform], 'manual', userId);
    if (!run) throw new BadRequestException('Chưa có phiên bản mới nhất để báo. Nhập và lưu phiên bản trước.');
    return this.store.createPushRun(run);
  }

  async setPlayCredentials(userId: string, raw: unknown): Promise<MobileAppVersionAdminResponse> {
    const secrets = this.options.secrets;
    if (!secrets) {
      throw new BadRequestException('Máy chủ chưa đặt khoá MOBILE_APP_SECRET_KEY (tối thiểu 32 ký tự) nên chưa lưu được service account.');
    }
    const parsed = parsePlayServiceAccount(raw);
    if (!parsed.ok) throw new BadRequestException(parsed.error);
    await this.store.savePlayCredentials(secrets.encrypt(parsed.json), parsed.clientEmail, userId);
    return this.get();
  }

  async clearPlayCredentials(userId: string): Promise<MobileAppVersionAdminResponse> {
    await this.store.savePlayCredentials(null, null, userId);
    return this.get();
  }

  /** "Lấy từ store": đọc bản hiện hành trên App Store / Google Play để điền form (không tự lưu). */
  async storeLookup(platform: unknown): Promise<MobileStoreLookupResult> {
    if (platform !== 'android' && platform !== 'ios') throw new BadRequestException('Nền tảng phải là android hoặc ios.');
    const state = await this.store.load();
    const settings = state.config.settings;
    try {
      const result =
        platform === 'ios'
          ? await lookupAppStore({ bundleId: settings.iosBundleId, country: settings.iosCountry, fetch: this.options.fetch, now: this.now })
          : await this.lookupPlay(state);
      if (!result) throw new BadRequestException(`Không tìm thấy app trên ${platform === 'ios' ? 'App Store' : 'Google Play'}.`);
      return result;
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException(error instanceof Error ? error.message : 'Không hỏi được store.');
    }
  }

  private async lookupPlay(state: AppReleaseState): Promise<MobileStoreLookupResult | null> {
    if (!state.playCredentials) {
      throw new BadRequestException(
        'Google Play không có API công khai: dán JSON service account (Google Play Developer API) ở mục bên dưới, hoặc nhập tay phiên bản Android.',
      );
    }
    const account = decryptPlayAccount(this.options.secrets, state.playCredentials);
    return lookupGooglePlay({
      account,
      packageName: state.config.settings.androidPackage,
      track: state.config.settings.playTrack,
      fetch: this.options.fetch,
      now: this.now,
    });
  }

  private async adminResponse(state: AppReleaseState): Promise<MobileAppVersionAdminResponse> {
    return {
      ...state.config,
      updatedAt: state.updatedAt,
      playCredentials: {
        configured: Boolean(state.playCredentials),
        clientEmail: maskServiceAccountEmail(state.playClientEmail),
        encryptionReady: Boolean(this.options.secrets),
      },
      detectStatus: state.detectStatus,
      pushRuns: await this.store.listPushRuns(10),
    };
  }
}
