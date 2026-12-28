import {
  compareMobileBuilds,
  deviceNeedsUpdate,
  MOBILE_APP_UPDATE_PREFERENCE,
  mobileAppUpdatePush,
  type MobilePlatform,
  type MobileStoreLookupResult,
} from '@enterprise-platform/contracts-identity';
import type { ChatDb } from '../chat.store.js';
import type { FcmMessagePayload, FcmMulticastSender } from '../fcm-dispatcher.js';
import { fcmAppVersionReady, fcmTableReady, markFcmFailed, markFcmSent, removeFcmTokens } from '../fcm.store.js';
import { lookupAppStore, lookupGooglePlay, type FetchLike } from './app-release-lookup.js';
import { decryptPlayAccount, pushRunFor } from './app-release-runs.js';
import type { AppReleaseSecrets } from './app-release-secrets.js';
import type { AppReleaseStore, PendingPushRun, TenantPushOutcome } from './app-release.store.js';

/** Các tenant đang hoạt động và cách mượn pool DB của từng tenant (worker cấp, dưới khoá SHARED của vòng đời tenant). */
export interface AppReleaseTenants {
  list(): Promise<readonly { readonly tenantId: string }[]>;
  /** Chạy `work` với pool của tenant; tenant bận/không còn hoạt động thì trả `{ executed: false }`. */
  withPool<T>(tenantId: string, work: (db: ChatDb) => Promise<T>): Promise<{ readonly executed: boolean; readonly value?: T }>;
}

/** Mã lỗi Firebase cho biết token đã gỡ cài đặt: xoá khỏi DB (cùng danh sách với dispatcher). */
const UNREGISTERED_ERROR_CODES = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);
/** Lượt gửi tồn quá lâu (tenant lỗi mãi) thì đóng lại kèm lỗi, không thử mãi. */
const RUN_GIVE_UP_MS = 24 * 60 * 60 * 1000;
const SEND_BATCH = 500;

export interface AppReleaseJobOptions {
  readonly secrets?: AppReleaseSecrets;
  readonly fetch?: FetchLike;
  readonly now?: () => number;
  readonly logger?: Pick<Console, 'info' | 'warn'>;
}

interface DeviceRow {
  readonly id: string;
  readonly token: string;
  readonly app_version: string | null;
  readonly app_build: number | null;
}

/**
 * Việc nền "báo có bản app mới" (docs/mobile-app-version.md), worker gọi `runOnce` theo nhịp riêng (không chặn tick 1 giây):
 * 1. Tự phát hiện (nếu bật ở Super admin, theo chu kỳ phút): App Store qua iTunes lookup; Google Play qua Developer API khi đã có service
 *    account. Bản trên store mới hơn bản đã lưu → cập nhật "phiên bản mới nhất" và (nếu bật tự gửi) tạo lượt gửi.
 * 2. Xử lý lượt gửi đang chờ: duyệt mọi tenant, gửi FCM tới thiết bị đúng nền tảng còn bản cũ (thiết bị chưa báo phiên bản coi là cũ),
 *    bỏ người đã tắt nhóm "Cập nhật ứng dụng"; ghi tiến độ theo tenant nên chạy lại không gửi trùng tenant đã xong.
 * Không ném lỗi ra ngoài; lỗi ghi vào trạng thái để trang quản trị hiện.
 */
export class AppReleaseJob {
  private lastDetectAt = 0;
  private senderWarned = false;
  private notReadyWarned = false;

  constructor(
    private readonly store: AppReleaseStore,
    private readonly sender: FcmMulticastSender | null,
    private readonly tenants: AppReleaseTenants,
    private readonly options: AppReleaseJobOptions = {},
  ) {}

  private get now(): number {
    return (this.options.now ?? Date.now)();
  }

  private get logger(): Pick<Console, 'info' | 'warn'> {
    return this.options.logger ?? console;
  }

  async runOnce(): Promise<void> {
    try {
      if (!(await this.store.ready())) {
        if (!this.notReadyWarned) this.logger.warn('[app-release] DB platform chưa chạy migration 0032: tạm bỏ qua báo bản mới.');
        this.notReadyWarned = true;
        return;
      }
    } catch (error) {
      this.logger.warn(`[app-release] Không đọc được DB platform: ${message(error)}`);
      return;
    }
    try {
      await this.detectIfDue();
    } catch (error) {
      this.logger.warn(`[app-release] Tự phát hiện bản mới lỗi: ${message(error)}`);
    }
    try {
      await this.processPending();
    } catch (error) {
      this.logger.warn(`[app-release] Gửi thông báo bản mới lỗi: ${message(error)}`);
    }
  }

  /** Tự phát hiện bản mới nếu đã bật và đã đến chu kỳ. Trả các nền tảng vừa nâng phiên bản. */
  async detectIfDue(): Promise<readonly MobilePlatform[]> {
    const state = await this.store.load();
    const settings = state.config.settings;
    if (!settings.autoDetectEnabled) return [];
    const now = this.now;
    if (this.lastDetectAt > 0 && now - this.lastDetectAt < settings.autoDetectIntervalMinutes * 60_000) return [];
    this.lastDetectAt = now;
    const raised: MobilePlatform[] = [];
    const checkedAt = new Date(now).toISOString();

    const lookups: Array<{ platform: MobilePlatform; run: () => Promise<MobileStoreLookupResult | null> } | null> = [
      {
        platform: 'ios',
        run: () => lookupAppStore({ bundleId: settings.iosBundleId, country: settings.iosCountry, fetch: this.options.fetch, now: () => now }),
      },
      state.playCredentials
        ? {
            platform: 'android',
            run: () =>
              lookupGooglePlay({
                account: decryptPlayAccount(this.options.secrets, state.playCredentials!),
                packageName: settings.androidPackage,
                track: settings.playTrack,
                fetch: this.options.fetch,
                now: () => now,
              }),
          }
        : null,
    ];

    let config = state.config;
    let changed = false;
    for (const lookup of lookups) {
      if (!lookup) continue;
      const { platform } = lookup;
      let found: MobileStoreLookupResult | null;
      try {
        found = await lookup.run();
      } catch (error) {
        await this.store.saveDetectStatus(platform, { checkedAt, ok: false, message: message(error).slice(0, 300) });
        continue;
      }
      if (!found || !found.version) {
        await this.store.saveDetectStatus(platform, {
          checkedAt,
          ok: false,
          message: found ? 'Không đọc được tên phiên bản (versionName) từ store.' : 'Không tìm thấy app trên store.',
        });
        continue;
      }
      await this.store.saveDetectStatus(platform, { checkedAt, ok: true, version: found.version, build: found.build });
      const current = config[platform];
      // Chưa có phiên bản nào: lấy bản trên store làm mốc, không tự gửi (xem `latestRaised`).
      const baseline = !current.latestVersion;
      const newer =
        !current.latestVersion ||
        compareMobileBuilds({ version: found.version, build: found.build }, { version: current.latestVersion, build: current.latestBuild }) > 0;
      if (!newer) continue;
      // iOS: lookup không có số build → để trống, app so theo version. Ghi chú của store mô tả đúng bản mới; trống thì giữ ghi chú cũ.
      // Link store giữ theo cấu hình (quản trị có thể đặt link riêng).
      config = {
        ...config,
        [platform]: {
          ...current,
          latestVersion: found.version,
          latestBuild: found.build,
          releaseNotes: found.releaseNotes ?? current.releaseNotes,
        },
      };
      if (!baseline) raised.push(platform);
      changed = true;
      this.logger.info(`[app-release] ${platform}: store có ${found.version}${found.build === null ? '' : ` (${found.build})`}, cập nhật phiên bản mới nhất.`);
    }

    if (changed) await this.store.saveConfig(config, null);
    if (raised.length > 0) {
      if (config.settings.autoPushOnSave) {
        for (const platform of raised) {
          const run = pushRunFor(platform, config[platform], 'detect', null);
          if (run) await this.store.createPushRun(run);
        }
      }
    }
    return raised;
  }

  /** Gửi mọi lượt đang chờ. */
  async processPending(): Promise<void> {
    const runs = await this.store.pendingPushRuns();
    if (runs.length === 0) return;
    if (!this.sender) {
      if (!this.senderWarned) this.logger.warn('[app-release] Chưa cấu hình FIREBASE_SERVICE_ACCOUNT: lượt báo bản mới chờ tới khi có.');
      this.senderWarned = true;
      return;
    }
    const tenants = await this.tenants.list();
    for (const run of runs) await this.processRun(run, tenants);
  }

  private async processRun(run: PendingPushRun, tenants: readonly { readonly tenantId: string }[]): Promise<void> {
    await this.store.markStarted(run.id);
    const done = await this.store.tenantsDone(run.id);
    const errors: string[] = [];
    for (const { tenantId } of tenants) {
      if (done.has(tenantId)) continue;
      try {
        const outcome = await this.tenants.withPool(tenantId, (db) => this.sendToTenant(db, run));
        if (!outcome.executed || !outcome.value) {
          errors.push(`tenant ${tenantId} đang bận`);
          continue;
        }
        await this.store.recordTenant(run.id, tenantId, outcome.value);
      } catch (error) {
        errors.push(`tenant ${tenantId}: ${message(error)}`);
      }
    }
    if (errors.length === 0) {
      await this.store.completeRun(run.id, null);
      return;
    }
    const summary = errors.slice(0, 3).join('; ').slice(0, 500);
    if (this.now - Date.parse(run.createdAt) > RUN_GIVE_UP_MS) await this.store.completeRun(run.id, summary);
    else await this.store.setRunError(run.id, summary);
  }

  /** Gửi gói "có bản mới" tới thiết bị của một tenant. */
  async sendToTenant(db: ChatDb, run: PendingPushRun): Promise<TenantPushOutcome> {
    const none: TenantPushOutcome = { sent: 0, failed: 0, removed: 0 };
    if (!this.sender || !(await fcmTableReady(db))) return none;
    const target = { version: run.version, build: run.build };
    const withVersion = await fcmAppVersionReady(db);
    const staff = await db.query<DeviceRow>(
      `SELECT t.id, t.token, ${withVersion ? 't.app_version, t.app_build' : 'NULL::text AS app_version, NULL::int AS app_build'}
         FROM core_schema.fcm_device_tokens t
         JOIN core_schema.users u ON u.id = t.user_id AND u.status = 'active' AND u.is_active
        WHERE t.platform = $1
          AND NOT EXISTS (
            SELECT 1 FROM notification_schema.preferences p
             WHERE p.user_id = t.user_id AND p.module = $2 AND p.category = $3 AND p.toast_enabled = false
          )`,
      [run.platform, MOBILE_APP_UPDATE_PREFERENCE.module, MOBILE_APP_UPDATE_PREFERENCE.category],
    );
    const devices = staff.rows.filter((row) => deviceNeedsUpdate({ appVersion: row.app_version, appBuild: row.app_build }, target));
    const message = this.payload(run);
    const sent: string[] = [];
    const removed: string[] = [];
    const failed: string[] = [];
    await this.sendBatches(devices, message, sent, removed, failed);
    await markFcmSent(db, sent);
    await removeFcmTokens(db, removed);
    await markFcmFailed(db, failed);

    // Khách ERP Connect (bảng của phân hệ Connect, có thể chưa có ở tenant này). Chưa có cột phiên bản thì gửi mọi thiết bị khách
    // đúng nền tảng; không sửa bảng của Connect (token hỏng do Connect tự dọn khi gửi tin).
    const guests = await this.guestDevices(db, run.platform);
    const guestSent: string[] = [];
    const guestRemoved: string[] = [];
    const guestFailed: string[] = [];
    await this.sendBatches(
      guests.filter((row) => deviceNeedsUpdate({ appVersion: row.app_version, appBuild: row.app_build }, target)),
      message,
      guestSent,
      guestRemoved,
      guestFailed,
    );
    return {
      sent: sent.length + guestSent.length,
      failed: failed.length + guestFailed.length,
      removed: removed.length + guestRemoved.length,
    };
  }

  private async guestDevices(db: ChatDb, platform: MobilePlatform): Promise<readonly DeviceRow[]> {
    const table = await db.query<{ relation: string | null; versioned: boolean }>(
      `SELECT to_regclass('connect_schema.customer_devices')::text AS relation,
              EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_schema = 'connect_schema' AND table_name = 'customer_devices' AND column_name = 'app_version') AS versioned`,
    );
    const info = table.rows[0];
    if (!info?.relation) return [];
    const result = await db.query<DeviceRow>(
      `SELECT d.id, d.token, ${info.versioned ? 'd.app_version, d.app_build' : 'NULL::text AS app_version, NULL::int AS app_build'}
         FROM connect_schema.customer_devices d
        WHERE d.kind = 'fcm' AND d.platform = $1 AND d.disabled_at IS NULL`,
      [platform],
    );
    return result.rows;
  }

  private payload(run: PendingPushRun): FcmMessagePayload {
    const push = mobileAppUpdatePush({
      platform: run.platform,
      version: run.version,
      build: run.build,
      storeUrl: run.storeUrl,
      required: run.required,
      title: run.title,
      body: run.body,
    });
    return { notification: { title: push.title, body: push.body }, data: push.data, tag: push.tag };
  }

  private async sendBatches(
    devices: readonly DeviceRow[],
    message: FcmMessagePayload,
    sent: string[],
    removed: string[],
    failed: string[],
  ): Promise<void> {
    if (!this.sender) return;
    for (let offset = 0; offset < devices.length; offset += SEND_BATCH) {
      const chunk = devices.slice(offset, offset + SEND_BATCH);
      try {
        const results = await this.sender.sendEachForMulticast(
          chunk.map((device) => device.token),
          message,
        );
        chunk.forEach((device, index) => {
          const outcome = results[index];
          if (outcome?.success) sent.push(device.id);
          else if (outcome?.errorCode && UNREGISTERED_ERROR_CODES.has(outcome.errorCode)) removed.push(device.id);
          else failed.push(device.id);
        });
      } catch {
        for (const device of chunk) failed.push(device.id);
      }
    }
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
