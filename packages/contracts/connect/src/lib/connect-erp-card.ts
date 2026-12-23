/**
 * THẺ NGHIỆP VỤ ERP trong chat Connect (mẫu màn 4, 15–17, 26): tin `kind = 'erp_card'`, nội dung ở `ConnectMessageView.erpCard` (cột `messages.erp_card`, 0071).
 * Một khuôn thẻ chung cho mọi nguồn (đơn hàng, đợt thanh toán/"hoá đơn", hợp đồng, phiếu bảo hành/hỗ trợ, sự cố bảo trì, công việc, dự án) để web, app và
 * hai phía (khách, nhân viên) vẽ giống nhau. Máy chủ dựng thẻ từ dữ liệu ERP thật, CHỈ trường được phép cho khách (không giá vốn, lãi, ghi chú nội bộ).
 *
 * Bấm nút trên thẻ: POST `chat/conversations/:id/messages/:messageId/card-action` `{ actionId, note? }` (hai phía, cùng đường dẫn như các route chat khác)
 * → máy chủ chuyển tới bộ xử lý theo `source` (đăng ký ở `connect-erp-cards` của platform-connect), kiểm quyền (`audience`, `requiresPermission`),
 * cập nhật ERP, ghi `resolved` vào thẻ và phát `connect.conversation.changed`. Bấm lại thẻ đã chốt: 409.
 * Trạng thái bản ghi ERP đổi → máy chủ CẬP NHẬT thẻ cũ (cùng message id) và có thể gửi tin hệ thống ("bot báo vào chat").
 */
import type { ConnectPortalPermission } from './connect-portal.js';

export const CONNECT_ERP_CARD_SOURCES = [
  'crm.order',
  'crm.payment_term',
  'crm.contract',
  'crm.warranty',
  'crm.receivable_statement',
  'crm.promotion',
  'maintenance.incident',
  'workspace.task',
  'workspace.project',
] as const;
export type ConnectErpCardSource = (typeof CONNECT_ERP_CARD_SOURCES)[number];

export type ConnectErpCardTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface ConnectErpCardStage {
  readonly label: string;
  readonly state: 'done' | 'current' | 'todo';
}

export interface ConnectErpCardAction {
  /** Mã nút, duy nhất trong thẻ (vd. 'confirm', 'request_change', 'accept', 'reject'). */
  readonly id: string;
  readonly label: string;
  readonly style: 'primary' | 'secondary' | 'danger';
  /** Ai thấy và bấm được nút. */
  readonly audience: 'customer' | 'staff' | 'both';
  /** Khách cần quyền cổng này mới bấm được (vd. 'documents.approve'). */
  readonly requiresPermission?: ConnectPortalPermission;
  /** Bấm thì hỏi thêm ghi chú (vd. "Yêu cầu chỉnh sửa", "Chưa đạt"). */
  readonly needsNote?: boolean;
}

export interface ConnectErpCard {
  readonly source: ConnectErpCardSource;
  /** Id bản ghi ERP (đơn, đợt thanh toán, sự cố…). */
  readonly recordId: string;
  /** Mã hiển thị (DH2600042, HD2600015, INC-2026-0381…). */
  readonly code: string;
  readonly title: string;
  /** Biểu tượng emoji như mẫu (📦 🧾 📄 🛠 🎧 ✅ 📁 📊 🎁). */
  readonly icon: string;
  /** Các dòng phụ đã định dạng (vd. "12 mặt hàng · 45.600.000đ", "Phụ trách: KS. Dũng · SLA còn 3h12"). */
  readonly lines: readonly string[];
  readonly status: { readonly label: string; readonly tone: ConnectErpCardTone } | null;
  readonly progressPercent?: number | null;
  readonly stages?: readonly ConnectErpCardStage[];
  readonly actions: readonly ConnectErpCardAction[];
  /** Mở chi tiết: khách (đường dẫn trong cổng, vd. `/<mã-dn>/don-hang/<id>`) và nhân viên (đường dẫn ERP). */
  readonly links: { readonly customerPath?: string | null; readonly staffPath?: string | null };
  /** Đã chốt bằng một nút: ai, lúc nào, ghi chú. Thẻ đã chốt không còn nút. */
  readonly resolved?: {
    readonly actionId: string;
    readonly label: string;
    readonly byName: string;
    readonly at: string;
    readonly note?: string | null;
  } | null;
  /** Màu nền thẻ: mặc định xanh nhạt; 'warning' cho sự cố/bảo trì như mẫu màn 17; 'success' cho hợp đồng đã ký (màn 27). */
  readonly accent?: 'default' | 'warning' | 'success' | 'pink';
  /** Ảnh minh hoạ (thẻ thông báo khuyến mãi): URL https do nhân viên nhập; vắng = không ảnh. */
  readonly imageUrl?: string | null;
  /**
   * Một bản ghi có thể có nhiều thẻ khác vai (W5: thẻ phiếu sự cố `ticket` và thẻ "Báo cáo xử lý" `report` cùng `recordId`). Làm mới thẻ theo
   * (source, recordId, variant). Vắng = thẻ chính.
   */
  readonly variant?: string;
  /** Hạn (ISO) để giao diện tự đếm ngược ("SLA còn 3h12") giữa hai lần thẻ được làm mới; vắng = không có hạn. */
  readonly dueAt?: string | null;
  readonly updatedAt: string;
}

/** POST `chat/conversations/:id/messages/:messageId/card-action` */
export interface ConnectErpCardActionBody {
  readonly actionId: string;
  readonly note?: string;
}

/** Gõ `#` trong ô soạn để gắn bản ghi ERP (màn 4 "gõ # để gắn đơn", màn 7 "# để gắn chứng từ"). GET `chat/erp-refs?q=&conversationId=` → danh sách gợi ý. */
export interface ConnectErpRefSuggestion {
  readonly source: ConnectErpCardSource;
  readonly recordId: string;
  readonly code: string;
  readonly title: string;
  readonly statusLabel: string | null;
}

/** POST `chat/conversations/:id/erp-cards` `{ source, recordId }` — gửi thẻ vào hội thoại (nhân viên: mọi nguồn được phép; khách: đơn/hợp đồng của chính mình). */
export interface SendConnectErpCardBody {
  readonly source: ConnectErpCardSource;
  readonly recordId: string;
  readonly replyToMessageId?: string;
}

/**
 * Tin thẻ ERP: `kind` trên dây là `'erp_card'` (kiểu `ChatMessageView.kind` của chat nội bộ chưa có giá trị này nên DTO giữ kiểu chung; giao diện và mobile
 * nhận ra thẻ bằng hàm này, không so `kind` trực tiếp).
 */
export function isErpCardMessage(message: { readonly kind: string; readonly erpCard?: ConnectErpCard | null }): message is { readonly kind: string; readonly erpCard: ConnectErpCard } {
  return (message.kind === 'erp_card' || Boolean(message.erpCard)) && Boolean(message.erpCard);
}

/** Nhãn loại thẻ ở dòng xem trước danh sách hội thoại: "[Đơn hàng] DH2600042". */
export const CONNECT_ERP_CARD_SOURCE_LABELS: Readonly<Record<ConnectErpCardSource, string>> = {
  'crm.order': 'Đơn hàng',
  'crm.payment_term': 'Hoá đơn',
  'crm.contract': 'Hợp đồng',
  'crm.warranty': 'Bảo hành',
  'crm.receivable_statement': 'Công nợ',
  'crm.promotion': 'Khuyến mãi',
  'maintenance.incident': 'Sự cố',
  'workspace.task': 'Công việc',
  'workspace.project': 'Dự án',
};

/** Chữ dự phòng (`messages.body`) và xem trước của thẻ: "[Đơn hàng] DH2600042 · Linh kiện thay thế". */
export function erpCardPreviewText(card: Pick<ConnectErpCard, 'source' | 'code' | 'title'>): string {
  const label = CONNECT_ERP_CARD_SOURCE_LABELS[card.source] ?? 'ERP';
  const title = card.title && card.title !== card.code ? ` · ${card.title}` : '';
  return `[${label}] ${card.code}${title}`.slice(0, 200);
}
