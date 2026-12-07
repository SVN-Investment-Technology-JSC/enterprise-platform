import {
  type FeatureCheckResponse,
  type LimitCheckResponse,
  type TenantFeatureErrorBody,
  type TenantLimitErrorBody,
  featureDisabledMessage,
  limitFeature,
  limitResource,
} from '@enterprise-platform/contracts-tenancy';
import { BadRequestException, ForbiddenException, HttpException, Logger } from '@nestjs/common';
import { evaluateLimitCheck, withCustomMessage } from './tenant-limit-check.js';
import { resolveEffectiveFeatures, resolveEffectiveLimits, type TenantLimitsService } from './tenant-limits.js';
import type { TenantUsageService } from './tenant-usage.js';

const MAX_ADDING = 1_000_000_000;

/** Kiểm tra trước khi tạo mới: kết hợp hạn mức hiệu lực với mức dùng thật. */
export class TenantLimitGate {
  private readonly logger = new Logger(TenantLimitGate.name);

  constructor(
    private readonly limits: TenantLimitsService,
    private readonly usage: TenantUsageService,
  ) {}

  /** `null` khi tenant không tồn tại. */
  async check(tenantId: string, request: { resourceKey?: unknown; adding?: unknown }): Promise<LimitCheckResponse | null> {
    if (typeof request?.resourceKey !== 'string' || !limitResource(request.resourceKey)) {
      throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Tài nguyên không có trong danh mục hạn mức.' });
    }
    const adding = request.adding === undefined || request.adding === null ? 1 : request.adding;
    if (typeof adding !== 'number' || !Number.isInteger(adding) || adding < 0 || adding > MAX_ADDING) {
      throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Số lượng định thêm phải là số nguyên từ 0 trở lên.' });
    }
    const snapshot = await this.limits.snapshot(tenantId);
    if (!snapshot) return null;
    const limit = resolveEffectiveLimits(snapshot).find((item) => item.resourceKey === request.resourceKey);
    if (!limit) return null;
    // Không giới hạn thì khỏi đếm: tạo hàng loạt không tốn thêm truy vấn.
    const used = limit.mode === 'unlimited' ? 0 : (await this.usage.usage(tenantId, limit.resourceKey)).used;
    return evaluateLimitCheck(limit, used, adding, {
      trialBlocked: snapshot.policy.trialBlocked,
      customMessage: snapshot.policy.customLimitMessage,
    });
  }

  /**
   * Dùng trong chính Platform (không qua HTTP): ném HTTP 402 `TenantLimitErrorBody` khi không được thêm `adding` đơn vị.
   * Mã `TENANT_TRIAL_EXPIRED` và thông báo của `check` được giữ nguyên. Lỗi đếm/đọc cấu hình thì cho qua và ghi cảnh báo
   * (cùng quy ước fail open với `TenantLimitsClient`).
   */
  async assertWithin(tenantId: string, resourceKey: string, adding = 1): Promise<void> {
    let result: LimitCheckResponse | null;
    try {
      result = await this.check(tenantId, { resourceKey, adding });
    } catch (error) {
      this.logger.warn(`Không kiểm được hạn mức ${resourceKey} của tenant ${tenantId}, cho qua: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!result || result.allowed) return;
    const body: TenantLimitErrorBody = {
      statusCode: 402,
      code: result.code ?? 'TENANT_LIMIT_EXCEEDED',
      resourceKey,
      limitValue: result.limit.limitValue,
      used: result.used,
      message: result.message ?? 'Đã vượt hạn mức của gói hiện tại.',
    };
    throw new HttpException(body, 402);
  }

  /**
   * Dùng trong chính Platform: ném HTTP 403 `TenantFeatureErrorBody` (`TENANT_FEATURE_DISABLED`) khi tính năng bị tắt cho tenant.
   * Lỗi đọc cấu hình thì cho qua và ghi cảnh báo (fail open, như `assertWithin`).
   */
  async assertFeature(tenantId: string, featureKey: string): Promise<void> {
    let result: FeatureCheckResponse | null;
    try {
      result = await this.feature(tenantId, featureKey);
    } catch (error) {
      this.logger.warn(`Không kiểm được tính năng ${featureKey} của tenant ${tenantId}, cho qua: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!result || result.enabled) return;
    const body: TenantFeatureErrorBody = {
      statusCode: 403,
      code: 'TENANT_FEATURE_DISABLED',
      featureKey,
      message: result.message ?? 'Tính năng này chưa được bật cho gói của bạn.',
    };
    throw new ForbiddenException(body);
  }

  /** `null` khi tenant không tồn tại. */
  async feature(tenantId: string, featureKey: string): Promise<FeatureCheckResponse | null> {
    const definition = limitFeature(featureKey);
    if (!definition) throw new BadRequestException({ code: 'INVALID_INPUT', message: 'Tính năng không có trong danh mục.' });
    const snapshot = await this.limits.snapshot(tenantId);
    if (!snapshot) return null;
    const effective = resolveEffectiveFeatures(snapshot).find((item) => item.featureKey === featureKey);
    if (!effective) return null;
    return {
      featureKey,
      enabled: effective.enabled,
      source: effective.source,
      expiresAt: effective.expiresAt,
      ...(effective.enabled ? {} : { code: 'TENANT_FEATURE_DISABLED' as const, message: withCustomMessage(featureDisabledMessage(definition), snapshot.policy.customLimitMessage) }),
    };
  }
}
