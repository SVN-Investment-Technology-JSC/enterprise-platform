import {
  MAINTENANCE_REPORT_ACTIONS,
  maintenanceReportCard,
  type ConnectErpCard,
  type ConnectErpCardSource,
} from '@enterprise-platform/contracts-connect';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { ActionLimiter } from './connect-action-limiter.js';
import type { Viewer } from './connect-chat.service.js';
import type { ConnectDatabases } from './connect-deps.js';
import type { ConnectModuleClient } from './connect-work-modules.js';
import { workLinkByRecord, workLinksReady } from './connect-work-store.js';
import * as store from './connect-store.js';

/**
 * CHỖ NỐI với bộ điều phối nút thẻ của W4 (`POST chat/conversations/:id/messages/:messageId/card-action`, xem `connect-erp-card.ts`).
 * W4 sở hữu route, kiểm người bấm thuộc hội thoại, `audience`, `requiresPermission`, thẻ chưa chốt (409), rồi gọi bộ xử lý theo `source`.
 * W5 viết bộ xử lý cho thẻ "📎 Báo cáo xử lý" của sự cố (`maintenanceCardActionHandler`) và đăng ký qua `registerConnectWorkCardHandlers`.
 * Hình dạng dưới đây là đề xuất của W5; khi tích hợp, khớp lại tên kiểu với registry thật của W4 (chỉ cần một hàm bọc).
 */
export interface ConnectCardActionContext {
  readonly tenantId: string;
  readonly conversationId: string;
  readonly messageId: string;
  readonly card: ConnectErpCard;
  readonly actionId: string;
  readonly note: string | null;
  readonly actor: { readonly type: 'customer' | 'staff'; readonly id: string; readonly name: string };
}

export interface ConnectCardActionOutcome {
  /** Thẻ sau khi bấm (đã có `resolved`, không còn nút); bộ điều phối ghi vào tin và phát `connect.conversation.changed`. */
  readonly card: ConnectErpCard;
  /** Dòng hệ thống thêm vào hội thoại (null: không thêm; sự cố để worker báo theo sự kiện của Bảo trì, tránh hai dòng trùng). */
  readonly systemText: string | null;
}

export interface ConnectCardActionHandler {
  readonly source: ConnectErpCardSource;
  /** Thẻ cùng nguồn có thể có nhiều vai (`variant`); trả false để bộ điều phối từ chối (404). */
  handles(card: ConnectErpCard): boolean;
  handle(context: ConnectCardActionContext): Promise<ConnectCardActionOutcome>;
}

export type ConnectCardActionRegistrar = (handler: ConnectCardActionHandler) => void;

/** Phiếu sau khi nghiệm thu (phần dùng để dựng lại thẻ), đúng hình dạng `MaintenanceOccurrence` mà Bảo trì trả. */
interface AcceptedOccurrence {
  readonly id: string;
  readonly code?: string;
  readonly title?: string;
  readonly assetCode?: string;
  readonly priority?: string;
  readonly status?: string;
  readonly assigneeName?: string;
  readonly slaResolveDueAt?: string;
  readonly checkedInAt?: string;
  readonly completedAt?: string;
  readonly completionNote?: string;
  readonly acceptance?: { readonly decision: 'accepted' | 'rejected'; readonly note?: string; readonly byName?: string; readonly at: string };
}

/**
 * Bộ xử lý thẻ "Báo cáo xử lý" (source `maintenance.incident`, variant `report`): KHÁCH bấm "Nghiệm thu" / "Chưa đạt" (kèm ghi chú).
 * Kiểm: người bấm là khách; thẻ thuộc đúng chat phiếu đã ghi ở liên kết (`work_links.ticket_conversation_id`), khách là thành viên chat đó;
 * giới hạn tốc độ như gửi tin. Sau đó gọi Bảo trì bằng route nội bộ (khách không có phiên ERP), ghi audit. Bảo trì phát
 * `maintenance.incident.changed` → worker làm mới thẻ phiếu và báo dòng hệ thống.
 */
export function maintenanceCardActionHandler(deps: { readonly databases: ConnectDatabases; readonly modules: ConnectModuleClient; readonly limiter?: ActionLimiter | null }): ConnectCardActionHandler {
  return {
    source: 'maintenance.incident',
    handles: (card) => card.source === 'maintenance.incident' && card.variant === 'report',
    async handle(ctx) {
      if (ctx.actor.type !== 'customer') throw new ForbiddenException('Chỉ khách hàng nghiệm thu phiếu này.');
      const decision = ctx.actionId === MAINTENANCE_REPORT_ACTIONS.accept ? 'accepted' : ctx.actionId === MAINTENANCE_REPORT_ACTIONS.reject ? 'rejected' : null;
      if (!decision) throw new BadRequestException('Nút không hợp lệ.');
      const note = ctx.note?.replace(/\s+/g, ' ').trim().slice(0, 1000) || null;
      if (decision === 'rejected' && !note) throw new BadRequestException('Vui lòng ghi rõ điểm chưa đạt.');
      await deps.limiter?.check('message', ctx.tenantId, ctx.actor.id);
      const db = await deps.databases.pool(ctx.tenantId);
      if (!(await workLinksReady(db))) throw new NotFoundException('Không tìm thấy phiếu.');
      const link = await workLinkByRecord(db, 'maintenance', ctx.card.recordId);
      if (!link || (link.ticket_conversation_id ?? link.conversation_id) !== ctx.conversationId) throw new NotFoundException('Không tìm thấy phiếu.');
      if (!(await store.isParticipant(db, ctx.conversationId, 'customer', ctx.actor.id))) throw new NotFoundException('Không tìm thấy phiếu.');
      const saved = await deps.modules.serviceCall<AcceptedOccurrence>(ctx.tenantId, 'maintenance', `/v1/internal/occurrences/${encodeURIComponent(link.record_id)}/acceptance`, {
        method: 'POST',
        body: { decision, note, byName: ctx.actor.name },
      });
      await store.audit(db, { actorType: 'customer', actorId: ctx.actor.id, action: `work.maintenance.${decision}`, targetType: 'work_link', targetId: link.id, detail: { recordId: link.record_id, note } });
      const card = maintenanceReportCard({
        occurrenceId: link.record_id,
        code: saved?.code ?? link.record_code ?? ctx.card.code,
        title: saved?.title ?? link.title,
        assetCode: saved?.assetCode ?? '',
        priority: saved?.priority ?? 'Normal',
        status: saved?.status ?? (decision === 'accepted' ? 'completed' : 'in_progress'),
        assigneeName: saved?.assigneeName ?? null,
        slaResolveDueAt: saved?.slaResolveDueAt ?? null,
        checkedInAt: saved?.checkedInAt ?? null,
        completedAt: saved?.completedAt ?? null,
        // Thẻ báo cáo giữ đúng nội dung báo cáo đã gửi (lần mở lại sau "Chưa đạt" thì Bảo trì đã xoá mốc hoàn thành).
        completionNote: ctx.card.title.replace(/^Báo cáo xử lý – /, ''),
        acceptance: { decision, note, byName: ctx.actor.name, at: saved?.acceptance?.at ?? new Date().toISOString() },
      });
      return { card, systemText: null };
    },
  };
}

/** Đăng ký mọi bộ xử lý thẻ của W5 vào registry của W4 (gọi một lần khi khởi động module). */
export function registerConnectWorkCardHandlers(register: ConnectCardActionRegistrar, deps: Parameters<typeof maintenanceCardActionHandler>[0]): void {
  register(maintenanceCardActionHandler(deps));
}

/**
 * CHỖ NỐI gửi thẻ HOÁ ĐƠN (đợt thanh toán) của W4: "Invoice" ở W5 chỉ tạo liên kết rồi gọi bộ gửi thẻ đợt thanh toán của W4 (thẻ có nút
 * [Xác nhận] [Yêu cầu chỉnh sửa]). Chưa có (nhánh W5 đứng riêng) thì liên kết vẫn tạo, `cardMessageId: null`, giao diện báo "chưa gửi thẻ".
 * Provider Nest: token `CONNECT_PAYMENT_TERM_CARDS`.
 */
export interface ConnectPaymentTermCardPort {
  send(input: {
    readonly tenantId: string;
    readonly conversationId: string;
    readonly contractId: string;
    readonly paymentTermId: string;
    readonly replyToMessageId: string | null;
    readonly actor: { readonly id: string; readonly name: string };
    /** Người xem của khung chat (phạm vi khách của nhân viên) để bộ gửi kiểm lại quyền vào hội thoại; vắng = nhân viên không quyền đặc biệt. */
    readonly viewer?: Viewer;
    /** Phiên của CHÍNH nhân viên để đọc đợt thanh toán ở Bán hàng (Bearer + CSRF), như mọi thao tác "Biến thành…". */
    readonly forward?: { readonly token: string; readonly csrf: string | null };
  }): Promise<{ readonly messageId: string }>;
}

export const CONNECT_PAYMENT_TERM_CARDS = 'CONNECT_PAYMENT_TERM_CARDS';
