import { AMIS_FEATURE_KEY } from '@enterprise-platform/contracts-inventory';
import type { AmisAppConfig, AmisPlatformPort } from '../application/amis.port.js';

const CACHE_MS = 30_000;

/** Gốc API nội bộ của Platform; `PLATFORM_TENANT_LIMITS_URL` trỏ tới `.../internal/v1/tenant-limits` nên cắt đuôi đó. */
function internalRoot(): string {
  return (process.env.PLATFORM_TENANT_LIMITS_URL ?? 'http://localhost:3333/api/platform/internal/v1')
    .replace(/\/+$/, '')
    .replace(/\/tenant-limits$/, '');
}

/**
 * Hỏi Platform (service token): ứng dụng MISA do Super admin đặt (`/amis/app`) và tính năng `feature.amis_accounting` của tenant.
 * Nhớ 30 giây. Platform không trả lời: dùng bản gần nhất, chưa có thì coi như TẮT (tích hợp bên ngoài, mặc định tắt).
 */
export class HttpAmisPlatform implements AmisPlatformPort {
  private app?: { at: number; value: AmisAppConfig | undefined };
  private readonly features = new Map<string, { at: number; enabled: boolean }>();

  constructor(private readonly fetcher: typeof fetch = (input, init) => fetch(input, init)) {}

  private headers(): Record<string, string> {
    return { 'x-service-token': process.env.INTERNAL_SERVICE_TOKEN ?? '' };
  }

  async appConfig(): Promise<AmisAppConfig | undefined> {
    if (this.app && Date.now() - this.app.at < CACHE_MS) return this.app.value;
    try {
      const response = await this.fetcher(`${internalRoot()}/amis/app`, { headers: this.headers(), signal: AbortSignal.timeout(5_000) });
      if (response.status === 404) {
        this.app = { at: Date.now(), value: undefined };
        return undefined;
      }
      if (!response.ok) throw new Error(`Platform trả ${response.status}`);
      const body = (await response.json()) as { configured?: boolean; clientId?: unknown; baseUrl?: unknown };
      const value =
        body.configured && typeof body.clientId === 'string' && body.clientId && typeof body.baseUrl === 'string' && body.baseUrl
          ? { clientId: body.clientId, baseUrl: body.baseUrl }
          : undefined;
      this.app = { at: Date.now(), value };
      return value;
    } catch {
      return this.app?.value;
    }
  }

  async featureEnabled(tenantId: string): Promise<boolean> {
    const cached = this.features.get(tenantId);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.enabled;
    try {
      const response = await this.fetcher(`${internalRoot()}/tenant-limits/${encodeURIComponent(tenantId)}`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new Error(`Platform trả ${response.status}`);
      const body = (await response.json()) as { features?: { featureKey: string; enabled: boolean }[] };
      const enabled = body.features?.find((feature) => feature.featureKey === AMIS_FEATURE_KEY)?.enabled === true;
      this.features.set(tenantId, { at: Date.now(), enabled });
      return enabled;
    } catch {
      return cached?.enabled ?? false;
    }
  }
}
