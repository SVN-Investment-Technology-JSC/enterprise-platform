import {
  type FeatureCheckResponse,
  type LimitCheckResponse,
  featureDisabledMessage,
  limitFeature,
  limitResource,
} from '@enterprise-platform/contracts-tenancy';
import { BadRequestException } from '@nestjs/common';
import { evaluateLimitCheck, withCustomMessage } from './tenant-limit-check.js';
import { resolveEffectiveFeatures, resolveEffectiveLimits, type TenantLimitsService } from './tenant-limits.js';
import type { TenantUsageService } from './tenant-usage.js';

const MAX_ADDING = 1_000_000_000;

/** Kiểm tra trước khi tạo mới: kết hợp hạn mức hiệu lực với mức dùng thật. */
export class TenantLimitGate {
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
