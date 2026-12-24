import {
  formatDate,
  formatDayMonth,
  formatVnd,
  type ConnectErpCard,
  type ConnectErpCardAction,
  type ConnectErpCardSource,
  type ConnectErpCardStage,
  type ConnectPortalPermission,
} from '@enterprise-platform/contracts-connect';
import type { CrmPortalCardData, CrmPortalOrderSummary, CrmPortalPromotion } from '@enterprise-platform/contracts-integration';
import type { Viewer } from './connect-chat.service.js';
import type { StoredErpCard } from './connect-crm-store.js';

/**
 * BỘ DỰNG THẺ ERP (thuần, test không cần DB) và SỔ ĐĂNG KÝ NÚT THẺ.
 * - Thẻ dựng từ dữ liệu danh sách trắng của Bán hàng (`CrmPortalCardData`); đường dẫn mở chi tiết khác nhau cho khách và nhân viên.
 * - Nút trên thẻ: `ErpCardActionRegistry.register(source, actionId, handler)`. Phần CRM (W4) đăng ký "Xác nhận" / "Yêu cầu chỉnh sửa" của đợt thanh toán;
 *   phần bảo trì (W5) đăng ký nút của `maintenance.incident` theo cùng cách (lấy registry qua token `CONNECT_ERP_CARD_ACTIONS`).
 */

export interface CardLinkContext {
  /** Mã doanh nghiệp (slug) cho đường dẫn trong cổng khách. */
  readonly tenantCode: string | null;
  readonly crmCustomerId: string | null;
  readonly now: string;
}

const STATUS_TONE = { neutral: 'neutral', info: 'info', success: 'success', warning: 'warning', danger: 'danger' } as const;

export const PAYMENT_TERM_ACTIONS: readonly ConnectErpCardAction[] = [
  { id: 'confirm', label: 'Xác nhận', style: 'primary', audience: 'customer', requiresPermission: 'documents.approve' },
  { id: 'request_change', label: 'Yêu cầu chỉnh sửa', style: 'secondary', audience: 'customer', requiresPermission: 'documents.approve', needsNote: true },
];

function orderPath(ctx: CardLinkContext, orderId: string) {
  return {
    customerPath: ctx.tenantCode ? `/${ctx.tenantCode}/don-hang/${orderId}` : null,
    staffPath: ctx.crmCustomerId ? `/customers?crm=${ctx.crmCustomerId}&order=${orderId}` : null,
  };
}

/** Bước của thẻ đơn (gọn hơn tab Tiến độ): Đặt hàng ─ Ký HĐ ─ Thực hiện ─ Giao hàng ─ Hoàn tất. */
export function orderCardStages(order: Pick<CrmPortalOrderSummary, 'stage' | 'contract'>): ConnectErpCardStage[] {
  const order5 = ['ordered', 'contract', 'work', 'delivery', 'done'] as const;
  const current: (typeof order5)[number] =
    order.stage === 'done' ? 'done'
      : order.stage === 'delivered' ? 'done'
        : order.stage === 'delivering' ? 'delivery'
          : order.stage === 'in_progress' ? 'work'
            : order.stage === 'awaiting_contract' || order.stage === 'awaiting_deposit' ? 'contract'
              : 'ordered';
  const labels: Record<(typeof order5)[number], string> = { ordered: 'Đặt hàng', contract: 'Ký HĐ', work: 'Thực hiện', delivery: 'Giao hàng', done: 'Hoàn tất' };
  const at = order5.indexOf(current);
  const steps = order5.filter((key) => key !== 'contract' || order.contract);
  return steps.map((key) => {
    const index = order5.indexOf(key);
    const done = order.stage === 'done' || order.stage === 'delivered' ? index <= at : index < at;
    return { label: labels[key], state: done ? 'done' : index === at ? 'current' : 'todo' };
  });
}

export function buildOrderCard(data: Extract<CrmPortalCardData, { source: 'crm.order' }>, ctx: CardLinkContext): ConnectErpCard {
  const order = data.order;
  const late = order.late && !order.closed ? ` · TRỄ ${order.lateDays} ngày` : '';
  return {
    source: 'crm.order',
    recordId: order.id,
    code: order.code,
    title: order.title,
    icon: 'package',
    lines: [
      `${data.itemCount} mặt hàng · ${formatVnd(order.totalAmount)}`,
      ...(order.contract ? [`${order.contract.code} ${order.contract.signed ? 'Đã ký' : 'Chờ ký'}`] : []),
      ...(order.ownerName ? [`Phụ trách: ${order.ownerName}`] : []),
    ],
    status: { label: `Trạng thái: ${order.stageLabel}${late}`, tone: STATUS_TONE[order.tone] },
    progressPercent: order.stage === 'cancelled' ? null : order.progressPercent,
    stages: order.stage === 'cancelled' ? [] : orderCardStages(order),
    actions: [],
    links: orderPath(ctx, order.id),
    resolved: null,
    accent: 'default',
    updatedAt: ctx.now,
  };
}

export function buildPaymentTermCard(data: Extract<CrmPortalCardData, { source: 'crm.payment_term' }>, ctx: CardLinkContext): ConnectErpCard {
  const term = data.term;
  const waiting = !term.paid && (term.status === 'DUE' || term.status === 'INVOICED');
  return {
    source: 'crm.payment_term',
    recordId: term.id,
    code: `${term.contractCode} · Đợt ${term.seq}`,
    title: term.name,
    icon: 'receipt',
    lines: [
      formatVnd(term.amount),
      `${term.conditionLabel}${term.dueDate ? ` · hạn ${formatDayMonth(term.dueDate)}` : ''}`,
      ...(data.orderCode ? [`Đơn ${data.orderCode}`] : []),
    ],
    status: term.paid ? { label: 'Đã thanh toán', tone: 'success' } : waiting ? { label: 'Chờ xác nhận', tone: 'warning' } : { label: term.statusLabel, tone: 'neutral' },
    actions: term.paid || term.status === 'CANCELLED' ? [] : PAYMENT_TERM_ACTIONS,
    links: { customerPath: null, staffPath: ctx.crmCustomerId ? `/customers?crm=${ctx.crmCustomerId}` : null },
    resolved: null,
    accent: 'default',
    updatedAt: ctx.now,
  };
}

export function buildContractCard(data: Extract<CrmPortalCardData, { source: 'crm.contract' }>, ctx: CardLinkContext): ConnectErpCard {
  const contract = data.contract;
  return {
    source: 'crm.contract',
    recordId: contract.id,
    code: contract.code,
    title: contract.title,
    icon: 'file-text',
    lines: [
      `Giá trị: ${formatVnd(contract.value)} (đã gồm VAT)`,
      `Hiệu lực: ${formatDate(contract.validFrom)}${contract.validTo ? ` → ${formatDate(contract.validTo)}` : ''}`,
      ...contract.mainTerms.slice(0, 2),
    ],
    status: contract.signed ? { label: `Đã ký${contract.signedDate ? ` ${formatDayMonth(contract.signedDate)}` : ''}`, tone: 'success' } : { label: 'Chờ ký', tone: 'warning' },
    actions: [],
    links: { customerPath: null, staffPath: ctx.crmCustomerId ? `/customers?crm=${ctx.crmCustomerId}` : null },
    resolved: null,
    accent: contract.signed ? 'success' : 'default',
    updatedAt: ctx.now,
  };
}

const WARRANTY_STEPS = [
  { label: 'Tiếp nhận', statuses: ['RECEIVED', 'AWAITING_GOODS'] },
  { label: 'Kiểm định', statuses: ['INSPECTING'] },
  { label: 'Đang xử lý', statuses: ['RESOLVING'] },
  { label: 'Đã xử lý', statuses: ['RESOLVED', 'CLOSED'] },
] as const;

export function buildWarrantyCard(data: Extract<CrmPortalCardData, { source: 'crm.warranty' }>, ctx: CardLinkContext): ConnectErpCard {
  const w = data.warranty;
  const at = WARRANTY_STEPS.findIndex((step) => (step.statuses as readonly string[]).includes(w.status));
  return {
    source: 'crm.warranty',
    recordId: w.id,
    code: w.code,
    title: w.causeLabel,
    icon: 'headphones',
    lines: [...(w.orderCode ? [`Đơn ${w.orderCode}`] : []), `Tiếp nhận ${formatDayMonth(w.createdAt)}`],
    status: { label: w.statusLabel, tone: w.status === 'REJECTED' ? 'danger' : w.closed || w.status === 'RESOLVED' ? 'success' : 'info' },
    stages: w.status === 'REJECTED' ? [] : WARRANTY_STEPS.map((step, index) => ({ label: step.label, state: index < at || (index === at && (w.status === 'RESOLVED' || w.status === 'CLOSED')) ? 'done' : index === at ? 'current' : 'todo' })),
    actions: [],
    links: { customerPath: null, staffPath: ctx.crmCustomerId ? `/customers?crm=${ctx.crmCustomerId}` : null },
    resolved: null,
    accent: 'default',
    updatedAt: ctx.now,
  };
}

export function buildReceivableCard(data: Extract<CrmPortalCardData, { source: 'crm.receivable_statement' }>, ctx: CardLinkContext): ConnectErpCard {
  const s = data.statement;
  return {
    source: 'crm.receivable_statement',
    recordId: `${ctx.crmCustomerId ?? ''}:${s.month}`,
    code: s.label,
    title: s.label,
    icon: 'bar-chart-3',
    // Mẫu màn 7: "📊 Công nợ T11 · 128.400.000đ" / "Tạo từ ERP · 1 click".
    lines: [formatVnd(s.closing), `Đầu kỳ ${formatVnd(s.opening)} · Phát sinh ${formatVnd(s.debit)} · Đã thu ${formatVnd(s.credit)}`, 'Tạo từ ERP · 1 click'],
    status: null,
    actions: [],
    links: { customerPath: null, staffPath: ctx.crmCustomerId ? `/customers?crm=${ctx.crmCustomerId}` : null },
    resolved: null,
    accent: 'default',
    updatedAt: ctx.now,
  };
}

/** Thẻ thông báo chương trình khuyến mãi (Connect tự dựng từ đợt khuyến mãi; có thể kèm chương trình ở danh mục CRM). */
export function buildPromotionCard(input: { id: string; title: string; content: string; imageUrl: string | null; validFrom: string | null; validTo: string | null; crmPromotion: CrmPortalPromotion | null }, now: string): ConnectErpCard {
  const validity = input.validFrom || input.validTo ? `Áp dụng: ${input.validFrom ? formatDate(input.validFrom) : '…'} → ${input.validTo ? formatDate(input.validTo) : '…'}` : null;
  return {
    source: 'crm.promotion',
    recordId: input.id,
    code: input.crmPromotion?.code ?? 'Khuyến mãi',
    title: input.title,
    icon: 'gift',
    lines: [input.content.replace(/\s+/g, ' ').slice(0, 280), ...(validity ? [validity] : []), ...(input.crmPromotion ? [`Chương trình: ${input.crmPromotion.name}`] : [])],
    status: null,
    actions: [],
    links: { customerPath: null, staffPath: null },
    imageUrl: input.imageUrl,
    resolved: null,
    accent: 'pink',
    updatedAt: now,
  };
}

export function buildCrmCard(data: CrmPortalCardData, ctx: CardLinkContext): ConnectErpCard {
  switch (data.source) {
    case 'crm.order':
      return buildOrderCard(data, ctx);
    case 'crm.payment_term':
      return buildPaymentTermCard(data, ctx);
    case 'crm.contract':
      return buildContractCard(data, ctx);
    case 'crm.warranty':
      return buildWarrantyCard(data, ctx);
    case 'crm.receivable_statement':
      return buildReceivableCard(data, ctx);
    case 'crm.promotion':
      return buildPromotionCard({ id: data.promotion.id, title: data.promotion.name, content: data.promotion.description ?? '', imageUrl: null, validFrom: data.promotion.validFrom, validTo: data.promotion.validTo, crmPromotion: data.promotion }, ctx.now);
    default:
      throw new Error('Loại thẻ không hỗ trợ.');
  }
}

/** Đơn đã đóng (Hoàn tất / Huỷ): thẻ không cần quét làm mới nữa. */
export function cardClosed(data: CrmPortalCardData): boolean {
  if (data.source === 'crm.order') return data.order.closed;
  if (data.source === 'crm.payment_term') return data.term.paid || data.term.status === 'CANCELLED';
  if (data.source === 'crm.warranty') return data.warranty.closed;
  return false;
}

/**
 * Thẻ mới sau khi làm mới: giữ phần đã chốt (`resolved`) và ẩn nút khi đã chốt. `changed`: nội dung hiển thị đổi; `statusChanged`: trạng thái đổi
 * (bot báo vào chat).
 */
export function mergeRefreshedCard(previous: StoredErpCard, next: ConnectErpCard, context: StoredErpCard['_ctx']): { card: StoredErpCard; changed: boolean; statusChanged: boolean } {
  const resolved = previous.resolved ?? null;
  const card: StoredErpCard = { ...next, resolved, actions: resolved ? [] : next.actions, _ctx: { ...(previous._ctx ?? {}), ...(context ?? {}) } };
  const view = (c: ConnectErpCard) => JSON.stringify([c.title, c.lines, c.status, c.progressPercent ?? null, c.stages ?? [], c.actions.map((a) => a.id), c.accent ?? null]);
  const changed = view(previous) !== view(card) || JSON.stringify(previous._ctx ?? {}) !== JSON.stringify(card._ctx ?? {});
  const statusChanged = (previous.status?.label ?? null) !== (card.status?.label ?? null);
  return { card, changed, statusChanged };
}

/** Câu bot báo vào chat khi trạng thái bản ghi ERP đổi ("trạng thái ERP đổi → bot báo vào chat", màn 18). */
export function statusChangeText(card: ConnectErpCard): string | null {
  const label = card.status?.label?.replace(/^Trạng thái:\s*/, '') ?? null;
  if (!label) return null;
  switch (card.source) {
    case 'crm.order':
      return `Đơn ${card.code} chuyển sang: ${label}`;
    case 'crm.payment_term':
      return `${card.title} (${card.code}): ${label}`;
    case 'crm.contract':
      return `Hợp đồng ${card.code}: ${label.replace(/^[✔⏳]\s*/u, '')}`;
    case 'crm.warranty':
      return `Phiếu ${card.code}: ${label}`;
    default:
      return null;
  }
}

/* ------------------------------------------------------- Sổ đăng ký nút thẻ ------------------------------------------------------- */

export interface ErpCardActionContext {
  readonly tenantId: string;
  readonly viewer: Viewer;
  readonly conversationId: string;
  readonly messageId: string;
  readonly card: ConnectErpCard;
  readonly action: ConnectErpCardAction;
  readonly note: string | null;
  /** Khách: quyền cổng của chính khách; nhân viên: rỗng. */
  readonly portalPermissions: readonly ConnectPortalPermission[];
  /** Khách hàng CRM của thẻ (khách: liên kết của tài khoản; nhân viên: khách của hội thoại). */
  readonly crmCustomerId: string | null;
}

export interface ErpCardActionResult {
  /** Câu tin hệ thống ghi vào hội thoại (vd. "Anh Hùng đã xác nhận …"). Vắng thì dùng câu chung; null = không ghi dòng hệ thống (phân hệ tự báo theo sự kiện). */
  readonly systemText?: string | null;
  /**
   * Thẻ mới do bộ xử lý dựng lại (vd. thẻ "Báo cáo xử lý" của sự cố sau nghiệm thu, W5). Vắng = giữ thẻ cũ, chỉ chốt (`resolved`) và đổi `status`.
   * Ngữ cảnh nội bộ `_ctx` của thẻ cũ luôn được giữ.
   */
  readonly card?: ConnectErpCard;
  /** Nhân viên cần báo thêm (ngoài người phụ trách hội thoại). */
  readonly notifyStaffIds?: readonly string[];
  /** Thay dòng/trạng thái của thẻ sau khi chốt (vd. trạng thái "Khách đã xác nhận"). */
  readonly status?: ConnectErpCard['status'];
}

export type ErpCardActionHandler = (context: ErpCardActionContext) => Promise<ErpCardActionResult | void>;

/** Token NestJS của sổ đăng ký (phần khác đăng ký nút cho nguồn của mình khi khởi động module). */
export const CONNECT_ERP_CARD_ACTIONS = 'CONNECT_ERP_CARD_ACTIONS';

export class ErpCardActionRegistry {
  private readonly handlers = new Map<string, ErpCardActionHandler>();

  register(source: ConnectErpCardSource, actionId: string, handler: ErpCardActionHandler): void {
    this.handlers.set(`${source}:${actionId}`, handler);
  }

  get(source: ConnectErpCardSource, actionId: string): ErpCardActionHandler | undefined {
    return this.handlers.get(`${source}:${actionId}`);
  }

  has(source: ConnectErpCardSource, actionId: string): boolean {
    return this.handlers.has(`${source}:${actionId}`);
  }
}

/** Nút "Xác nhận" / "Yêu cầu chỉnh sửa" của đợt thanh toán ("hoá đơn", màn 4): CHỈ ghi nhận trong Connect, không đổi trạng thái kế toán ở CRM. */
export function registerPaymentTermActions(registry: ErpCardActionRegistry): void {
  registry.register('crm.payment_term', 'confirm', async ({ viewer, card }) => ({
    systemText: `${viewer.name} đã xác nhận ${card.title} (${card.code}) · ${card.lines[0] ?? ''}`.trim(),
    status: { label: 'Khách đã xác nhận', tone: 'success' },
  }));
  registry.register('crm.payment_term', 'request_change', async ({ viewer, card, note }) => ({
    systemText: `${viewer.name} yêu cầu chỉnh sửa ${card.title} (${card.code})${note ? `: “${note}”` : ''}`,
    status: { label: 'Khách yêu cầu chỉnh sửa', tone: 'warning' },
  }));
}

/** Nút được phép với người xem: đúng phía (khách/nhân viên/cả hai) và có quyền cổng yêu cầu. */
export function actionAllowed(action: ConnectErpCardAction, viewer: Pick<Viewer, 'type'>, permissions: readonly ConnectPortalPermission[]): { ok: true } | { ok: false; reason: string } {
  if (action.audience !== 'both' && action.audience !== viewer.type) return { ok: false, reason: viewer.type === 'customer' ? 'Nút này dành cho nhân viên.' : 'Nút này dành cho khách hàng.' };
  if (viewer.type === 'customer' && action.requiresPermission && !permissions.includes(action.requiresPermission)) return { ok: false, reason: 'Bạn chưa được cấp quyền phê duyệt chứng từ. Vui lòng liên hệ doanh nghiệp.' };
  return { ok: true };
}
