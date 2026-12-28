import { MAINTENANCE_REPORT_ACTIONS } from '@enterprise-platform/contracts-connect';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { ConnectCrmService } from './connect-crm.service.js';
import type { ErpCardActionRegistry } from './connect-erp-cards.js';
import { registerConnectWorkCardHandlers, type ConnectPaymentTermCardPort } from './connect-work-cards.js';

/**
 * Nối phần "Biến thành…" (W5) với thẻ ERP của phần CRM (W4) — chỉ là lớp bọc, nghiệp vụ nằm ở hai phần:
 * - nút "Nghiệm thu" / "Chưa đạt" trên thẻ "📎 Báo cáo xử lý" của sự cố đi qua bộ điều phối nút thẻ của W4 (`POST …/card-action`: kiểm hội thoại, phía bấm,
 *   ghi một lần, chốt thẻ) rồi tới bộ xử lý của W5 (gọi Bảo trì, dựng lại thẻ; không ghi dòng hệ thống vì worker báo theo sự kiện của Bảo trì);
 * - "🧾 Invoice" của W5 gửi thẻ đợt thanh toán bằng bộ gửi thẻ của W4 (thẻ có [Xác nhận] [Yêu cầu chỉnh sửa]).
 */
export function registerWorkCardActions(registry: ErpCardActionRegistry, deps: Parameters<typeof registerConnectWorkCardHandlers>[1]): void {
  registerConnectWorkCardHandlers((handler) => {
    for (const actionId of Object.values(MAINTENANCE_REPORT_ACTIONS)) {
      registry.register(handler.source, actionId, async (ctx) => {
        if (!handler.handles(ctx.card)) throw new NotFoundException('Không tìm thấy phiếu.');
        const outcome = await handler.handle({
          tenantId: ctx.tenantId,
          conversationId: ctx.conversationId,
          messageId: ctx.messageId,
          card: ctx.card,
          actionId: ctx.action.id,
          note: ctx.note,
          actor: { type: ctx.viewer.type, id: ctx.viewer.id, name: ctx.viewer.name },
        });
        return { card: outcome.card, systemText: outcome.systemText, status: outcome.card.status };
      });
    }
  }, deps);
}

/** Cổng `CONNECT_PAYMENT_TERM_CARDS` của W5 dựng trên bộ gửi thẻ của W4 (đọc đợt thanh toán ở Bán hàng bằng phiên của chính nhân viên). */
export function paymentTermCardPort(crm: Pick<ConnectCrmService, 'sendCard'>): ConnectPaymentTermCardPort {
  return {
    async send(input) {
      if (!input.forward) throw new ForbiddenException('Vui lòng đăng nhập lại.');
      const viewer = input.viewer ?? { type: 'staff' as const, id: input.actor.id, name: input.actor.name };
      const { message } = await crm.sendCard(
        input.tenantId,
        viewer,
        input.conversationId,
        { source: 'crm.payment_term', recordId: input.paymentTermId, ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}) },
        input.forward,
      );
      return { messageId: message.id };
    },
  };
}
