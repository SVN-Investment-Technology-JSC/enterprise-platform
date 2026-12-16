import { HttpException, HttpStatus } from '@nestjs/common';
import type { RateStore } from './connect-rate-limiter.js';

/** Giới hạn tốc độ thao tác của KHÁCH theo (tenant, tài khoản); dùng chung Valkey nên đúng khi nhiều replica. Vượt giới hạn trả 429. */
export type LimitedAction = 'message' | 'upload' | 'react' | 'group-edit';

export const DEFAULT_ACTION_LIMITS: Readonly<Record<LimitedAction, { limit: number; windowSeconds: number }>> = {
  message: { limit: 60, windowSeconds: 60 },
  upload: { limit: 30, windowSeconds: 600 },
  react: { limit: 120, windowSeconds: 60 },
  'group-edit': { limit: 30, windowSeconds: 3600 },
};

export class ActionLimiter {
  constructor(
    private readonly rates: RateStore,
    private readonly limits: Readonly<Record<LimitedAction, { limit: number; windowSeconds: number }>> = DEFAULT_ACTION_LIMITS,
  ) {}

  async check(action: LimitedAction, tenantId: string, accountId: string): Promise<void> {
    const rule = this.limits[action];
    const { count, ttlSeconds } = await this.rates.hit(`connect:act:${action}:${tenantId}:${accountId}`, rule.windowSeconds);
    if (count > rule.limit) throw new HttpException({ statusCode: HttpStatus.TOO_MANY_REQUESTS, message: `Bạn thao tác quá nhanh. Vui lòng thử lại sau ${Math.max(ttlSeconds, 1)} giây.` }, HttpStatus.TOO_MANY_REQUESTS);
  }
}
