import type { GoogleDriveAppConfig } from '@enterprise-platform/contracts-shared';
import { GOOGLE_DRIVE_FEATURE_KEY } from '@enterprise-platform/contracts-shared';
import type { GoogleDriveAppConfigReader, GoogleDriveFeatureReader } from '../application/google-drive.port.js';

const CACHE_MS = 30_000;

/** Gốc API nội bộ của Platform; `PLATFORM_TENANT_LIMITS_URL` của compose trỏ tới `.../internal/v1/tenant-limits` nên cắt đuôi đó. */
function internalRoot(): string {
  return (process.env.PLATFORM_TENANT_LIMITS_URL ?? 'http://localhost:3333/api/platform/internal/v1')
    .replace(/\/+$/, '')
    .replace(/\/tenant-limits$/, '');
}

/** Cấu hình ứng dụng Google do Super admin đặt, hỏi Platform qua route nội bộ (service token); nhớ 30 giây. */
export class HttpGoogleDriveAppConfig implements GoogleDriveAppConfigReader {
  private cache?: { at: number; value: GoogleDriveAppConfig | undefined };

  constructor(private readonly fetcher: typeof fetch = (input, init) => fetch(input, init)) {}

  async config(): Promise<GoogleDriveAppConfig | undefined> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.value;
    try {
      const response = await this.fetcher(`${internalRoot()}/google-drive/app`, {
        headers: { 'x-service-token': process.env.INTERNAL_SERVICE_TOKEN ?? '' },
        signal: AbortSignal.timeout(5_000),
      });
      if (response.status === 404) {
        this.cache = { at: Date.now(), value: undefined };
        return undefined;
      }
      if (!response.ok) throw new Error(`Platform trả ${response.status}`);
      const value = (await response.json()) as GoogleDriveAppConfig;
      this.cache = { at: Date.now(), value: value.configured ? value : undefined };
      return this.cache.value;
    } catch {
      // Platform không trả lời: dùng bản gần nhất; chưa có thì coi như chưa cấu hình (tính năng ẩn).
      return this.cache?.value;
    }
  }
}

/** `feature.google_drive` của tenant. Khác các tính năng khác: Platform lỗi thì coi là TẮT (tính năng tích hợp bên ngoài, mặc định tắt). */
export class HttpGoogleDriveFeature implements GoogleDriveFeatureReader {
  private readonly cache = new Map<string, { at: number; enabled: boolean }>();

  constructor(private readonly fetcher: typeof fetch = (input, init) => fetch(input, init)) {}

  async enabled(tenantId: string): Promise<boolean> {
    const cached = this.cache.get(tenantId);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.enabled;
    try {
      const response = await this.fetcher(`${internalRoot()}/tenant-limits/${encodeURIComponent(tenantId)}`, {
        headers: { 'x-service-token': process.env.INTERNAL_SERVICE_TOKEN ?? '' },
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new Error(`Platform trả ${response.status}`);
      const body = (await response.json()) as { features?: { featureKey: string; enabled: boolean }[] };
      const enabled = body.features?.find((feature) => feature.featureKey === GOOGLE_DRIVE_FEATURE_KEY)?.enabled === true;
      this.cache.set(tenantId, { at: Date.now(), enabled });
      return enabled;
    } catch {
      return cached?.enabled ?? false;
    }
  }
}
