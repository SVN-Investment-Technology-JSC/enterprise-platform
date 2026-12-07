import { TenantLimitsClient } from '@enterprise-platform/platform-module-access';
import { HttpException } from '@nestjs/common';

export const CALL_PARTICIPANTS_RESOURCE = 'call_participants_max';
/** Ít nhất 2: một cuộc gọi 1-1 luôn cần hai người, trần của gói không làm cuộc gọi vô nghĩa. */
export const CALL_MIN_CEILING = 2;

/**
 * Hạn mức theo gói của tenant cho tín hiệu cuộc gọi. realtime-api không chạm DB tenant nên hỏi Platform qua `TenantLimitsClient`
 * (cache 30 giây). Platform lỗi hoặc không trả lời thì KHÔNG chặn gì và không hạ trần: hạn mức là chính sách thương mại, không phải
 * biên bảo mật.
 */
export interface CallTenantLimits {
  /**
   * Trần số người trong một phòng theo gói của tenant; `undefined` khi không giới hạn / Platform lỗi (dùng trần của hệ thống).
   * Chỉ có tác dụng thu hẹp: người gọi lấy `min(trần hệ thống, trần này)`, không bao giờ nới trần cứng.
   */
  participantCeiling(tenantId: string): Promise<number | undefined>;
  /** Thông báo tiếng Việt khi tính năng bị tắt cho tenant; `null` khi cho phép (kể cả Platform lỗi). */
  featureDisabledMessage(tenantId: string, featureKey: string): Promise<string | null>;
}

export class PlatformCallTenantLimits implements CallTenantLimits {
  constructor(private readonly client: Pick<TenantLimitsClient, 'limits' | 'assertFeature'> = new TenantLimitsClient()) {}

  async participantCeiling(tenantId: string): Promise<number | undefined> {
    const response = await this.client.limits(tenantId);
    const limit = response?.limits.find((item) => item.resourceKey === CALL_PARTICIPANTS_RESOURCE);
    if (!limit || limit.mode === 'unlimited') return undefined;
    // Bị chặn: trần thấp nhất có nghĩa (chỉ gọi 1-1); bật/tắt cuộc gọi là việc của `feature.video_call`.
    if (limit.mode === 'blocked') return CALL_MIN_CEILING;
    return typeof limit.limitValue === 'number' ? Math.max(CALL_MIN_CEILING, Math.floor(limit.limitValue)) : undefined;
  }

  async featureDisabledMessage(tenantId: string, featureKey: string): Promise<string | null> {
    try {
      await this.client.assertFeature(tenantId, featureKey);
      return null;
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 403) {
        const body = error.getResponse() as { message?: unknown };
        return typeof body?.message === 'string' ? body.message : 'Tính năng này chưa được bật cho gói của bạn.';
      }
      return null;
    }
  }
}
