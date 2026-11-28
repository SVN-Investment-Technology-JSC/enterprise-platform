import { Logger } from '@nestjs/common';
import type { FinanceAccessReader } from '../application/finance-access.port.js';

const TIMEOUT_MS = 5_000;

/**
 * Quyền Tài chính cho phép mở phiếu thu nguồn CRM, đúng luật `canViewVoucher` của Tài chính: đọc toàn bộ phiếu
 * (`finance.read`, `finance.manage` bao hàm) hoặc duyệt phiếu thu. Người chỉ lập phiếu không xem được phiếu nguồn CRM.
 * Quản trị tenant giữ mọi action nên qua ngay ở quyền đầu.
 */
export const FINANCE_VOUCHER_VIEW_PERMISSIONS = ['finance.read', 'finance.receipt.approve'] as const;

/**
 * Đọc quyền xem phiếu Tài chính từ access-decision của Platform (cùng endpoint và `x-service-token` mà guard của các
 * phân hệ dùng), với `moduleKey: 'finance'`. Platform tự mở rộng quyền bao hàm và quyền quản trị tenant. Hỏi lần lượt
 * từng quyền trong `FINANCE_VOUCHER_VIEW_PERMISSIONS`; chỉ hỏi quyền sau khi quyền trước bị từ chối vì thiếu quyền
 * (`PERMISSION_DENIED`). Chưa mua Tài chính, không vào được Tài chính, phiên hỏng, Platform lỗi, thiếu token: `false`.
 * Không cache: đổi quyền có hiệu lực ngay.
 */
export class HttpFinanceAccess implements FinanceAccessReader {
  private readonly logger = new Logger(HttpFinanceAccess.name);

  constructor(
    private readonly decisionUrl: string = process.env['PLATFORM_ACCESS_DECISION_URL'] ??
      'http://localhost:3333/api/platform/internal/v1/access-decisions',
    private readonly serviceToken: string = process.env['INTERNAL_SERVICE_TOKEN'] ?? '',
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  async canViewVouchers(input: { tenantId: string; userId: string; sessionId?: string }): Promise<boolean> {
    if (!input.sessionId || !this.serviceToken) return false;
    try {
      for (const permission of FINANCE_VOUCHER_VIEW_PERMISSIONS) {
        const answer = await this.ask({ ...input, sessionId: input.sessionId }, permission);
        if (answer === 'allowed') return true;
        if (answer === 'stop') return false;
      }
      return false;
    } catch (error) {
      this.logger.warn(`Không đọc được quyền Tài chính: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  private async ask(
    input: { tenantId: string; userId: string; sessionId: string },
    permission: string,
  ): Promise<FinanceDecisionAnswer> {
    const response = await this.fetcher(this.decisionUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-service-token': this.serviceToken },
      body: JSON.stringify({
        sessionId: input.sessionId,
        userId: input.userId,
        tenantId: input.tenantId,
        moduleKey: 'finance',
        permission,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return 'stop';
    return interpretFinanceDecision(await response.json());
  }
}

/** `allowed`: có quyền; `denied`: vào được Tài chính nhưng thiếu quyền này (hỏi quyền kế tiếp); `stop`: dừng, coi như không có. */
export type FinanceDecisionAnswer = 'allowed' | 'denied' | 'stop';

/** Đổi câu trả lời access-decision thành bước kế tiếp; payload lạ thì dừng (không có quyền). */
export function interpretFinanceDecision(payload: unknown): FinanceDecisionAnswer {
  const body = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  if (body['allowed'] === true) return 'allowed';
  return body['code'] === 'PERMISSION_DENIED' ? 'denied' : 'stop';
}
