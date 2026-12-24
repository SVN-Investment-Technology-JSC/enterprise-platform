/**
 * Bán hàng (crm) ↔ ERP Connect (đợt "Connect theo mẫu khách hàng" 23/12, phần W4): dữ liệu đơn hàng, hợp đồng, thanh toán, chứng từ, bảo hành,
 * công nợ, khuyến mãi mà Connect đọc từ Bán hàng để cho KHÁCH theo dõi đơn (màn 25–27 của mẫu), dựng thẻ nghiệp vụ trong chat và cho NHÂN VIÊN xem
 * "Hồ sơ ERP", bảng điều khiển đa đơn (màn 28).
 *
 * Hai lối đọc, cùng hình dạng dữ liệu:
 *  - NỘI BỘ `GET /api/crm/v1/internal/connect/...` (service token + `x-tenant-id`): Connect gọi thay mặt KHÁCH, LUÔN kèm mã khách hàng CRM đã gắn với
 *    tài khoản khách; Bán hàng lọc chặt theo mã khách đó (đơn, hợp đồng, chứng từ của khách khác trả 404).
 *  - NHÂN VIÊN `GET /api/crm/v1/connect-panel/...` (thẻ đăng nhập của chính nhân viên, Connect chuyển tiếp): áp quyền và phạm vi dữ liệu Bán hàng của người đó.
 *
 * DTO ở đây là danh sách TRẮNG: không giá vốn, không lãi, không chiết khấu nội bộ, không ghi chú nội bộ, không hạn mức tín dụng, không id người dùng ERP
 * (khách chỉ thấy TÊN người phụ trách); chứng từ chỉ loại `audience = 'customer'`. Khai ở contracts-integration (không ở contracts của Bán hàng) vì
 * Platform không được phụ thuộc package của phân hệ.
 */

/** Giai đoạn đơn theo cách khách hiểu (cột "Giai đoạn", Kanban màn 28). KHÔNG có công đoạn sản xuất (Bán hàng không lưu): xem `crmOrderStage`. */
export const CRM_PORTAL_ORDER_STAGES = [
  'draft',
  'credit',
  'awaiting_contract',
  'awaiting_deposit',
  'in_progress',
  'delivering',
  'delivered',
  'done',
  'cancelled',
] as const;
export type CrmPortalOrderStage = (typeof CRM_PORTAL_ORDER_STAGES)[number];

export const CRM_PORTAL_STAGE_LABELS: Readonly<Record<CrmPortalOrderStage, string>> = {
  draft: 'Đang lập đơn',
  credit: 'Chờ duyệt',
  awaiting_contract: 'Chờ ký hợp đồng',
  awaiting_deposit: 'Chờ đặt cọc',
  in_progress: 'Đang thực hiện',
  delivering: 'Đang giao',
  delivered: 'Đã giao đủ',
  done: 'Hoàn tất',
  cancelled: 'Đã huỷ',
};

/** Nhãn ngắn cho bảng của nhân viên (màn 28: "Chờ ký HĐ", "Sản xuất · TRỄ"...). */
export const CRM_PORTAL_STAGE_SHORT_LABELS: Readonly<Record<CrmPortalOrderStage, string>> = {
  draft: 'Nháp',
  credit: 'Chờ duyệt',
  awaiting_contract: 'Chờ ký HĐ',
  awaiting_deposit: 'Chờ đặt cọc',
  in_progress: 'Đang thực hiện',
  delivering: 'Đang giao',
  delivered: 'Đã giao đủ',
  done: 'Hoàn tất',
  cancelled: 'Đã huỷ',
};

/** Màu nhãn giai đoạn (đúng bảng màu mẫu: xanh lá hoàn tất, xanh dương đang giao, đỏ trễ, vàng chờ ký, xám chờ cọc). */
export type CrmPortalTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export function crmStageTone(stage: CrmPortalOrderStage, late: boolean): CrmPortalTone {
  if (stage === 'cancelled') return 'neutral';
  if (stage === 'done' || stage === 'delivered') return 'success';
  if (late) return 'danger';
  if (stage === 'awaiting_contract' || stage === 'credit') return 'warning';
  if (stage === 'awaiting_deposit' || stage === 'draft') return 'neutral';
  return 'info';
}

/** Đầu vào thuần để tính giai đoạn (Bán hàng có đủ dữ liệu; test được không cần DB). */
export interface CrmOrderStageInput {
  /** Trạng thái đơn bán (`SalesOrderStatus`). */
  readonly status: string;
  /** Đơn gắn hợp đồng: hợp đồng còn Nháp (chưa ký/xác nhận) là "Chờ ký hợp đồng". */
  readonly contractStatus: string | null;
  /** Đợt thanh toán "Khi ký hợp đồng" (cọc) chưa thu. */
  readonly depositPending: boolean;
}

export function crmOrderStage(input: CrmOrderStageInput): CrmPortalOrderStage {
  switch (input.status) {
    case 'CANCELLED':
      return 'cancelled';
    case 'DONE':
      return 'done';
    case 'DELIVERED':
      return 'delivered';
    case 'DELIVERING':
    case 'PARTIAL':
      return 'delivering';
    default:
      break;
  }
  if (input.contractStatus === 'DRAFT') return 'awaiting_contract';
  if (input.depositPending) return 'awaiting_deposit';
  if (input.status === 'DRAFT') return 'draft';
  if (input.status === 'CREDIT_PENDING') return 'credit';
  return 'in_progress';
}

/** Đầu vào thuần để tính % tiến độ. */
export interface CrmOrderProgressInput {
  readonly stage: CrmPortalOrderStage;
  /** Tỉ lệ đã giao theo số lượng hàng (0..1), tính trên mọi dòng của đơn. */
  readonly deliveredRatio: number;
  /** % tiến độ của dự án Workspace gắn với đơn (nếu có), 0..100. */
  readonly projectPercent?: number | null;
}

/**
 * % tiến độ đơn (mẫu màn 25, 28): suy từ trạng thái đơn + kế hoạch giao (+ tiến độ dự án Workspace gắn với đơn khi có). Bán hàng không có công đoạn sản
 * xuất nên phần "thực hiện" lấy theo số lượng đã giao hoặc tiến độ dự án, cái nào lớn hơn. Mốc: lập đơn 5, chờ duyệt 10, chờ ký HĐ 15, chờ cọc 25,
 * đang thực hiện 30→85, đang giao 40→89, đã giao đủ 95, hoàn tất 100, huỷ 0.
 */
export function crmOrderProgress(input: CrmOrderProgressInput): number {
  const ratio = clamp01(input.deliveredRatio);
  const project = input.projectPercent === null || input.projectPercent === undefined ? 0 : clamp01(input.projectPercent / 100);
  switch (input.stage) {
    case 'cancelled':
      return 0;
    case 'done':
      return 100;
    case 'delivered':
      return 95;
    case 'draft':
      return 5;
    case 'credit':
      return 10;
    case 'awaiting_contract':
      return 15;
    case 'awaiting_deposit':
      return 25;
    case 'in_progress':
      return Math.round(30 + 55 * Math.max(ratio, project));
    case 'delivering':
      return Math.min(89, Math.round(40 + 49 * Math.max(ratio, project)));
    default:
      return 0;
  }
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Tính lại % tiến độ và con số đầu dòng phụ khi biết tiến độ dự án Workspace gắn với đơn. */
export function applyProjectProgress<T extends Pick<CrmPortalOrderSummary, 'stage' | 'deliveredRatio' | 'progressPercent' | 'summaryLine'>>(summary: T, projectPercent: number | null | undefined): T {
  if (projectPercent === null || projectPercent === undefined) return summary;
  const progressPercent = crmOrderProgress({ stage: summary.stage, deliveredRatio: summary.deliveredRatio, projectPercent });
  const summaryLine = summary.summaryLine.replace(/^\d+%/, `${progressPercent}%`);
  return { ...summary, progressPercent, summaryLine };
}

/** Số ngày trễ (>= 0) giữa ngày dự kiến `planned` (yyyy-mm-dd) và `today` (yyyy-mm-dd). */
export function crmLateDays(planned: string | null | undefined, today: string): number {
  if (!planned) return 0;
  const a = Date.parse(`${planned.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${today.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return 0;
  return Math.round((b - a) / 86_400_000);
}

/* ---------------------------------------------------------------------------------------------------------------------------------- */
/* Khách hàng                                                                                                                          */
/* ---------------------------------------------------------------------------------------------------------------------------------- */

export interface CrmPortalContact {
  readonly id: string;
  readonly fullName: string;
  readonly title: string | null;
  /** Chỉ Connect (máy chủ, giao diện nhân viên) dùng để gợi ý gắn theo số; DTO của khách không bao giờ mang trường này. */
  readonly phone: string | null;
}

/** `GET v1/internal/connect/customers/:id` và `GET v1/connect-panel/customers/:id/profile` (phần `customer`). */
export interface CrmPortalCustomer {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly contacts: readonly CrmPortalContact[];
}

/** Gợi ý gắn theo số điện thoại: `GET v1/internal/connect/customers/by-phone?phone=`. */
export interface CrmPortalPhoneMatch {
  readonly customerId: string;
  readonly customerCode: string;
  readonly customerName: string;
  readonly contactId: string | null;
  readonly contactName: string | null;
  /** Khớp số của chính khách hàng (công ty) hay của một người liên hệ. */
  readonly matchedBy: 'customer_phone' | 'contact_phone';
}

/** "KH0123 – Cty Minh Phát" (mẫu màn 1). */
export function crmCustomerLabel(customer: Pick<CrmPortalCustomer, 'code' | 'name'>): string {
  return `${customer.code} – ${customer.name}`;
}

/* ---------------------------------------------------------------------------------------------------------------------------------- */
/* Đơn hàng                                                                                                                            */
/* ---------------------------------------------------------------------------------------------------------------------------------- */

export interface CrmPortalContractRef {
  readonly id: string;
  readonly code: string;
  readonly status: string;
  readonly statusLabel: string;
  /** Đã ký: hợp đồng đã xác nhận (Hiệu lực trở đi) và có ngày ký. */
  readonly signed: boolean;
  readonly signedDate: string | null;
}

/** Thông báo trễ hạn nhân viên ghi cho khách (crm migration 0045, `order_customer_notices`). */
export interface CrmPortalDelayNotice {
  readonly lateDays: number;
  /** Ngày giao mới dự kiến (yyyy-mm-dd); rỗng khi chưa báo. */
  readonly revisedDate: string | null;
  readonly reason: string | null;
}

/** Việc khách cần làm với đơn ("Cần bạn xử lý"). */
export type CrmPortalCustomerAction = 'sign_contract' | 'pay_deposit' | 'pay_term' | 'confirm_term';

export const CRM_PORTAL_CUSTOMER_ACTION_LABELS: Readonly<Record<CrmPortalCustomerAction, string>> = {
  sign_contract: 'Ký hợp đồng',
  pay_deposit: 'Đặt cọc',
  pay_term: 'Thanh toán đợt đến hạn',
  confirm_term: 'Xác nhận đợt thanh toán',
};

export interface CrmPortalOrderSummary {
  readonly id: string;
  readonly code: string;
  /** Nội dung ngắn: "Máy ép nhựa × 2", "Linh kiện thay thế (12 mục)". */
  readonly title: string;
  readonly status: string;
  readonly statusLabel: string;
  readonly stage: CrmPortalOrderStage;
  readonly stageLabel: string;
  readonly tone: CrmPortalTone;
  readonly progressPercent: number;
  readonly late: boolean;
  readonly lateDays: number;
  readonly orderDate: string;
  readonly expectedDeliveryDate: string | null;
  /** Đợt giao kế tiếp chưa xuất kho (ngày dự kiến). */
  readonly nextDeliveryDate: string | null;
  /** Ngày giao đủ (đợt cuối đã xuất kho) khi đã giao. */
  readonly deliveredAt: string | null;
  readonly totalAmount: number;
  /** Còn phải trả của đơn (sổ công nợ); rỗng khi chưa có sổ. */
  readonly outstanding: number | null;
  readonly paidPercent: number;
  readonly contract: CrmPortalContractRef | null;
  /** TÊN người phụ trách (không id). */
  readonly ownerName: string | null;
  readonly delay: CrmPortalDelayNotice | null;
  readonly customerActions: readonly CrmPortalCustomerAction[];
  /** Dòng phụ đã định dạng như mẫu: "80% · Dự kiến giao 25/12", "15% · Hợp đồng gửi 21/12, chờ khách ký". */
  readonly summaryLine: string;
  /** Đơn đã đóng (Hoàn tất / Huỷ). */
  readonly closed: boolean;
  /** Tỉ lệ đã giao theo số lượng (0..1): Connect tính lại % khi có tiến độ dự án Workspace (`applyProjectProgress`). */
  readonly deliveredRatio: number;
  /** Dự án Workspace gắn với đơn (nhân viên gắn ở bảng điều khiển). Connect đọc tiến độ rồi XOÁ trường này trước khi trả cho khách. */
  readonly projectId: string | null;
  readonly updatedAt: string;
}

export type CrmPortalStepState = 'done' | 'current' | 'todo' | 'cancelled';

/** Một bước của tab "Tiến độ" (màn 26). */
export interface CrmPortalTimelineStep {
  readonly key: string;
  readonly label: string;
  readonly date: string | null;
  /** Ngày là dự kiến (chưa xảy ra). */
  readonly planned: boolean;
  readonly state: CrmPortalStepState;
  readonly note: string | null;
  readonly progressPercent?: number | null;
  /** Bước con lấy từ nhật ký trạng thái của đơn (không phải công đoạn sản xuất). */
  readonly substeps?: readonly { readonly label: string; readonly state: CrmPortalStepState }[];
}

export interface CrmPortalPaymentTerm {
  readonly id: string;
  readonly contractId: string;
  readonly contractCode: string;
  readonly seq: number;
  readonly name: string;
  readonly percent: number | null;
  readonly amount: number;
  readonly condition: string;
  readonly conditionLabel: string;
  readonly dueDate: string | null;
  readonly status: string;
  readonly statusLabel: string;
  readonly paid: boolean;
}

export interface CrmPortalContract extends CrmPortalContractRef {
  readonly title: string;
  readonly typeLabel: string;
  readonly validFrom: string;
  readonly validTo: string | null;
  /** Giá trị (đã gồm VAT). */
  readonly value: number;
  readonly warrantyMonths: number | null;
  /** Điều khoản chính đã định dạng ("Giao hàng: 20/12", "Bảo hành 12 tháng"). */
  readonly mainTerms: readonly string[];
  readonly paymentTerms: readonly CrmPortalPaymentTerm[];
  /** Tệp PDF hợp đồng hướng ra khách (chứng từ `audience = customer` gắn hợp đồng), nếu có. */
  readonly documentId: string | null;
  readonly appendixCount: number;
}

export interface CrmPortalDocument {
  readonly id: string;
  readonly name: string;
  readonly fileName: string | null;
  readonly contentType: string | null;
  readonly sizeBytes: number | null;
  readonly typeName: string | null;
  /** Gắn với: khách, hợp đồng, đơn, phiếu bảo hành. */
  readonly entityType: string;
  readonly updatedAt: string;
}

export interface CrmPortalPayment {
  readonly total: number;
  readonly paid: number;
  readonly outstanding: number;
  readonly paidPercent: number;
  readonly terms: readonly CrmPortalPaymentTerm[];
}

export interface CrmPortalDelivery {
  readonly id: string;
  readonly code: string;
  readonly plannedDate: string;
  readonly statusLabel: string;
  readonly issued: boolean;
  readonly issuedAt: string | null;
  readonly late: boolean;
  readonly itemCount: number;
}

export interface CrmPortalOrderLine {
  readonly name: string;
  readonly quantity: number;
  readonly unit: string;
  readonly deliveredQuantity: number;
  /** Thành tiền gồm VAT (giá bán cho khách, KHÔNG giá vốn). */
  readonly lineTotal: number;
}

/** `GET v1/internal/connect/customers/:id/orders/:orderId`. */
export interface CrmPortalOrderDetail extends CrmPortalOrderSummary {
  readonly timeline: readonly CrmPortalTimelineStep[];
  readonly contractDetail: CrmPortalContract | null;
  readonly documents: readonly CrmPortalDocument[];
  readonly payment: CrmPortalPayment;
  readonly deliveries: readonly CrmPortalDelivery[];
  readonly lines: readonly CrmPortalOrderLine[];
}

export interface CrmPortalOrderPage {
  readonly items: readonly CrmPortalOrderSummary[];
}

/* ---------------------------------------------------------------------------------------------------------------------------------- */
/* Bảo hành, công nợ, khuyến mãi, gắn bản ghi (#), dữ liệu thẻ                                                                       */
/* ---------------------------------------------------------------------------------------------------------------------------------- */

export interface CrmPortalWarranty {
  readonly id: string;
  readonly code: string;
  readonly status: string;
  readonly statusLabel: string;
  readonly orderCode: string | null;
  readonly causeLabel: string;
  readonly closed: boolean;
  readonly createdAt: string;
}

/** "📊 Công nợ T11 · 128.400.000đ" (màn 7): đối chiếu công nợ một tháng của khách. */
export interface CrmPortalReceivableStatement {
  /** yyyy-mm */
  readonly month: string;
  /** "Công nợ T11" */
  readonly label: string;
  readonly opening: number;
  readonly debit: number;
  readonly credit: number;
  readonly closing: number;
  readonly entryCount: number;
}

export interface CrmPortalPromotion {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  readonly validFrom: string | null;
  readonly validTo: string | null;
  readonly effective: boolean;
}

export const CRM_PORTAL_REF_SOURCES = ['crm.order', 'crm.payment_term', 'crm.contract', 'crm.warranty', 'crm.receivable_statement', 'crm.promotion'] as const;
export type CrmPortalRefSource = (typeof CRM_PORTAL_REF_SOURCES)[number];

/** Gợi ý khi gõ `#` (đơn, hợp đồng, đợt thanh toán, phiếu bảo hành, đối chiếu công nợ). */
export interface CrmPortalRef {
  readonly source: CrmPortalRefSource;
  readonly recordId: string;
  readonly code: string;
  readonly title: string;
  readonly statusLabel: string | null;
}

/** Dữ liệu để Connect dựng một thẻ (bộ dựng thẻ ở platform-connect). */
export type CrmPortalCardData =
  | { readonly source: 'crm.order'; readonly order: CrmPortalOrderSummary; readonly itemCount: number }
  | { readonly source: 'crm.payment_term'; readonly term: CrmPortalPaymentTerm; readonly orderCode: string | null }
  | { readonly source: 'crm.contract'; readonly contract: CrmPortalContract }
  | { readonly source: 'crm.warranty'; readonly warranty: CrmPortalWarranty }
  | { readonly source: 'crm.receivable_statement'; readonly statement: CrmPortalReceivableStatement }
  | { readonly source: 'crm.promotion'; readonly promotion: CrmPortalPromotion };

/** Mã bản ghi của thẻ đối chiếu công nợ: `<mã khách CRM>:<yyyy-mm>`. */
export function receivableStatementRecordId(customerId: string, month: string): string {
  return `${customerId}:${month}`;
}

export function parseReceivableStatementRecordId(recordId: string): { customerId: string; month: string } | null {
  const match = /^([0-9a-f-]{36}):(\d{4}-(0[1-9]|1[0-2]))$/i.exec(recordId);
  return match ? { customerId: match[1].toLowerCase(), month: match[2] } : null;
}

/* ---------------------------------------------------------------------------------------------------------------------------------- */
/* Nhân viên: Hồ sơ ERP, bảng điều khiển đa đơn (màn 7, 28)                                                                           */
/* ---------------------------------------------------------------------------------------------------------------------------------- */

/** `GET v1/connect-panel/customers/:id/profile`: khối "Hồ sơ ERP" ở cột thông tin. */
export interface CrmConnectProfile {
  readonly customer: { readonly id: string; readonly code: string; readonly name: string; readonly ownerUserId: string; readonly ownerName: string | null };
  /** Công nợ hiện tại; rỗng khi người xem không có quyền xem công nợ (`crm.receivable.read`). */
  readonly receivable: { readonly balance: number; readonly overdue: number } | null;
  readonly openOrders: number;
  readonly openWarranty: number;
  readonly contacts: readonly CrmPortalContact[];
}

export interface CrmConnectDashboardOrder extends CrmPortalOrderSummary {
  readonly ownerUserId: string;
}

export interface CrmConnectDashboardAlert {
  readonly orderId: string | null;
  readonly code: string | null;
  readonly text: string;
  readonly tone: 'danger' | 'warning';
}

export interface CrmConnectDashboardItem {
  readonly orderId: string | null;
  readonly text: string;
  /** Hoạt động: thời điểm (ISO). Việc cần làm: rỗng. */
  readonly at: string | null;
}

/** `GET v1/connect-panel/customers/:id/dashboard`. */
export interface CrmConnectDashboard {
  readonly customer: { readonly id: string; readonly code: string; readonly name: string };
  readonly orderCount: number;
  readonly totalValue: number;
  /** Rỗng khi người xem không có quyền xem công nợ. */
  readonly receivableBalance: number | null;
  readonly orders: readonly CrmConnectDashboardOrder[];
  readonly alerts: readonly CrmConnectDashboardAlert[];
  readonly todos: readonly CrmConnectDashboardItem[];
  readonly activity: readonly CrmConnectDashboardItem[];
  readonly people: readonly { readonly userId: string; readonly name: string }[];
}

/** `PUT v1/connect-panel/orders/:id/customer-notice`: báo khách trễ hạn (lý do, ngày giao mới) và gắn dự án Workspace. */
export interface SaveCrmOrderNoticeRequest {
  readonly reason?: string | null;
  readonly revisedDate?: string | null;
  readonly projectId?: string | null;
}

export const CRM_ORDER_NOTICE_REASON_MAX = 500;
