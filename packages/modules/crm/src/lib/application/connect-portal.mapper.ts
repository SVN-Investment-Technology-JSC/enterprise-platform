import {
  CONTRACT_STATUS_LABELS,
  CONTRACT_TYPE_LABELS,
  DELIVERY_STATUS_LABELS,
  PAYMENT_TERM_CONDITION_LABELS,
  PAYMENT_TERM_STATUS_LABELS,
  salesOrderStatusLabel,
  WARRANTY_CAUSE_LABELS,
  WARRANTY_STATUS_LABELS,
  type ContractDetail,
  type CrmDocument,
  type CrmHistoryEntry,
  type CustomerLedger,
  type PaymentTerm,
  type SalesOrderDetail,
  type WarrantyCaseSummary,
} from '@enterprise-platform/contracts-crm';
import {
  CRM_PORTAL_STAGE_LABELS,
  crmLateDays,
  crmOrderProgress,
  crmOrderStage,
  crmStageTone,
  type CrmPortalContract,
  type CrmPortalContractRef,
  type CrmPortalCustomerAction,
  type CrmPortalDelayNotice,
  type CrmPortalDelivery,
  type CrmPortalDocument,
  type CrmPortalOrderDetail,
  type CrmPortalOrderLine,
  type CrmPortalOrderSummary,
  type CrmPortalPayment,
  type CrmPortalPaymentTerm,
  type CrmPortalPromotion,
  type CrmPortalReceivableStatement,
  type CrmPortalStepState,
  type CrmPortalTimelineStep,
  type CrmPortalWarranty,
} from '@enterprise-platform/contracts-integration';
import type { PromotionCatalogRow } from '../domain/promotion.js';
import { isPromotionEffective } from '../domain/promotion.js';

/**
 * Ánh xạ THUẦN dữ liệu Bán hàng → DTO danh sách trắng cho SVN Connect (`crm-connect-portal.ts`). Mọi trường đi ra đều được chọn tường minh ở đây:
 * không bao giờ trải (`...`) bản ghi gốc, nên giá vốn, chiết khấu nội bộ, ghi chú nội bộ, hạn mức, id người dùng ERP không thể lọt ra (có test).
 */

/** Thông báo trễ hạn / dự án gắn với đơn (crm 0045). */
export interface OrderNoticeRow {
  readonly orderId: string;
  readonly reason: string | null;
  readonly revisedDate: string | null;
  readonly projectId: string | null;
}

export interface PortalOrderInput {
  readonly order: SalesOrderDetail;
  readonly contract: ContractDetail | null;
  readonly notice: OrderNoticeRow | null;
  readonly ownerName: string | null;
  /** Tiến độ dự án Workspace gắn với đơn (Connect truyền vào khi có); Bán hàng không đọc Workspace nên mặc định rỗng. */
  readonly projectPercent?: number | null;
  readonly today: string;
}

const CLOSED = new Set(['DONE', 'CANCELLED']);
const TERM_OPEN = new Set(['DUE', 'INVOICED']);

function ddmm(value: string | null | undefined): string {
  if (!value) return '';
  const date = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date.slice(8, 10)}/${date.slice(5, 7)}` : '';
}

function vnd(amount: number): string {
  return `${Math.round(amount).toLocaleString('vi-VN').replace(/,/g, '.')}đ`;
}

function shortVnd(amount: number): string {
  if (Math.abs(amount) >= 1_000_000) return `${String(Math.round((amount / 1_000_000) * 10) / 10).replace('.', ',')}tr`;
  return vnd(amount);
}

/** Nội dung ngắn của đơn: một dòng "Máy ép nhựa × 2", nhiều dòng "Linh kiện thay thế (12 mục)". */
export function orderTitle(order: Pick<SalesOrderDetail, 'lines' | 'code'>): string {
  const lines = order.lines;
  if (lines.length === 0) return order.code;
  const first = lines[0];
  if (lines.length === 1) {
    const quantity = Number.isInteger(first.quantity) ? String(first.quantity) : String(Math.round(first.quantity * 1000) / 1000).replace('.', ',');
    return `${first.materialName} × ${quantity}`;
  }
  return `${first.materialName} (${lines.length} mục)`;
}

export function deliveredRatio(order: Pick<SalesOrderDetail, 'lines'>): number {
  const ordered = order.lines.reduce((sum, line) => sum + Math.max(0, line.quantity), 0);
  if (ordered <= 0) return 0;
  const delivered = order.lines.reduce((sum, line) => sum + Math.min(Math.max(0, line.deliveredQuantity), Math.max(0, line.quantity)), 0);
  return Math.min(1, delivered / ordered);
}

export function contractRef(contract: Pick<ContractDetail, 'id' | 'code' | 'status' | 'signedDate'>): CrmPortalContractRef {
  const signed = contract.status !== 'DRAFT' && contract.status !== 'CANCELLED';
  return {
    id: contract.id,
    code: contract.code,
    status: contract.status,
    statusLabel: signed ? 'Đã ký' : contract.status === 'CANCELLED' ? CONTRACT_STATUS_LABELS.CANCELLED : 'Chờ ký',
    signed,
    signedDate: signed ? contract.signedDate : null,
  };
}

export function portalPaymentTerm(term: PaymentTerm, contract: Pick<ContractDetail, 'id' | 'code'>): CrmPortalPaymentTerm {
  return {
    id: term.id,
    contractId: contract.id,
    contractCode: contract.code,
    seq: term.seq,
    name: term.name,
    percent: term.percent,
    amount: term.amount,
    condition: term.condition,
    conditionLabel: PAYMENT_TERM_CONDITION_LABELS[term.condition] ?? term.condition,
    dueDate: term.dueDate,
    status: term.status,
    statusLabel: PAYMENT_TERM_STATUS_LABELS[term.status] ?? term.status,
    paid: term.status === 'PAID',
  };
}

function isDeposit(term: Pick<PaymentTerm, 'condition'>): boolean {
  return term.condition === 'SIGN';
}

export function depositPending(contract: Pick<ContractDetail, 'paymentTerms'> | null): boolean {
  return Boolean(contract?.paymentTerms.some((term) => isDeposit(term) && term.status !== 'PAID' && term.status !== 'CANCELLED'));
}

export function customerActions(order: Pick<SalesOrderDetail, 'status'>, contract: Pick<ContractDetail, 'status' | 'paymentTerms'> | null): CrmPortalCustomerAction[] {
  if (CLOSED.has(order.status)) return [];
  const actions: CrmPortalCustomerAction[] = [];
  if (contract?.status === 'DRAFT') actions.push('sign_contract');
  const terms = contract?.paymentTerms ?? [];
  if (terms.some((term) => isDeposit(term) && TERM_OPEN.has(term.status))) actions.push('pay_deposit');
  if (terms.some((term) => !isDeposit(term) && TERM_OPEN.has(term.status))) actions.push('pay_term');
  return actions;
}

function delayNotice(order: SalesOrderDetail, notice: OrderNoticeRow | null, today: string): CrmPortalDelayNotice | null {
  if (CLOSED.has(order.status)) return null;
  const lateDelivery = order.deliveries.filter((delivery) => delivery.late).map((delivery) => delivery.plannedDate).sort()[0] ?? null;
  const planned = lateDelivery ?? (order.status !== 'DELIVERED' && order.expectedDeliveryDate && order.expectedDeliveryDate < today ? order.expectedDeliveryDate : null);
  const lateDays = crmLateDays(planned, today);
  if (lateDays <= 0 && !notice?.revisedDate) return null;
  return { lateDays, revisedDate: notice?.revisedDate ?? null, reason: notice?.reason?.trim() || null };
}

function payment(order: SalesOrderDetail, contract: ContractDetail | null): CrmPortalPayment {
  const terms = contract ? contract.paymentTerms.filter((term) => term.status !== 'CANCELLED').map((term) => portalPaymentTerm(term, contract)) : [];
  if (contract && terms.length > 0) {
    const total = contract.value > 0 ? contract.value : terms.reduce((sum, term) => sum + term.amount, 0);
    const paid = terms.filter((term) => term.paid).reduce((sum, term) => sum + term.amount, 0);
    return { total, paid, outstanding: Math.max(0, total - paid), paidPercent: total > 0 ? Math.min(100, Math.round((paid / total) * 100)) : 0, terms };
  }
  const total = order.totalAmount;
  const collected = Math.max(0, order.receivable?.collected ?? 0);
  const outstanding = order.receivable ? Math.max(0, order.receivable.outstanding) : Math.max(0, total - collected);
  const paid = Math.max(0, total - outstanding);
  return { total, paid, outstanding, paidPercent: total > 0 ? Math.min(100, Math.round((paid / total) * 100)) : 0, terms };
}

function summaryLine(order: SalesOrderDetail, stage: CrmPortalOrderSummary['stage'], progress: number, delay: CrmPortalDelayNotice | null, contract: ContractDetail | null, pay: CrmPortalPayment, deliveredAt: string | null, nextDelivery: string | null): string {
  const parts = [`${progress}%`];
  switch (stage) {
    case 'cancelled':
      return 'Đã huỷ';
    case 'done':
    case 'delivered':
      if (deliveredAt) parts.push(`Đã giao ${ddmm(deliveredAt)}`);
      parts.push(pay.outstanding <= 0 ? 'Đã thanh toán' : `Còn phải trả ${vnd(pay.outstanding)}`);
      break;
    case 'awaiting_contract':
      parts.push(contract ? `Hợp đồng gửi ${ddmm(contract.createdAt)}, chờ khách ký` : 'Chờ ký hợp đồng');
      break;
    case 'awaiting_deposit': {
      const deposit = contract?.paymentTerms.find((term) => isDeposit(term) && term.status !== 'PAID' && term.status !== 'CANCELLED');
      parts.push(deposit ? `Chờ đặt cọc${deposit.percent ? ` ${String(deposit.percent).replace('.', ',')}%` : ''} = ${shortVnd(deposit.amount)}` : 'Chờ đặt cọc');
      break;
    }
    case 'draft':
    case 'credit':
      parts.push(CRM_PORTAL_STAGE_LABELS[stage]);
      break;
    default:
      if (delay && delay.lateDays > 0) parts.push(`Trễ ${delay.lateDays} ngày`);
      if (delay?.revisedDate) parts.push(`Giao mới dự kiến ${ddmm(delay.revisedDate)}`);
      else if (nextDelivery ?? order.expectedDeliveryDate) parts.push(`Dự kiến giao ${ddmm(nextDelivery ?? order.expectedDeliveryDate)}`);
  }
  return parts.join(' · ');
}

/** Một đơn → dòng danh sách của khách (màn 25) và của bảng điều khiển (màn 28). */
export function toPortalOrderSummary(input: PortalOrderInput): CrmPortalOrderSummary {
  const { order, contract, notice, today } = input;
  const stage = crmOrderStage({ status: order.status, contractStatus: contract?.status ?? null, depositPending: depositPending(contract) });
  const delay = delayNotice(order, notice, today);
  const late = Boolean(delay && delay.lateDays > 0) || order.late;
  const progress = crmOrderProgress({ stage, deliveredRatio: deliveredRatio(order), projectPercent: input.projectPercent ?? null });
  const issued = order.deliveries.filter((delivery) => delivery.status === 'ISSUED' && delivery.issuedAt);
  const deliveredAt = stage === 'delivered' || stage === 'done' ? (issued.map((delivery) => delivery.issuedAt as string).sort().pop() ?? null) : null;
  const nextDelivery = order.deliveries.filter((delivery) => delivery.status === 'PLANNED' || delivery.status === 'REQUESTED').map((delivery) => delivery.plannedDate).sort()[0] ?? null;
  const pay = payment(order, contract);
  return {
    id: order.id,
    code: order.code,
    title: orderTitle(order),
    status: order.status,
    statusLabel: salesOrderStatusLabel(order.status, order.anyDelivered),
    stage,
    stageLabel: CRM_PORTAL_STAGE_LABELS[stage],
    tone: crmStageTone(stage, late),
    progressPercent: progress,
    late,
    lateDays: delay?.lateDays ?? 0,
    orderDate: order.orderDate,
    expectedDeliveryDate: order.expectedDeliveryDate,
    nextDeliveryDate: nextDelivery,
    deliveredAt,
    totalAmount: order.totalAmount,
    outstanding: order.receivable ? Math.max(0, order.receivable.outstanding) : (order.outstanding ?? null),
    paidPercent: pay.paidPercent,
    contract: contract ? contractRef(contract) : null,
    ownerName: input.ownerName,
    delay,
    customerActions: customerActions(order, contract),
    summaryLine: summaryLine(order, stage, progress, delay, contract, pay, deliveredAt, nextDelivery),
    closed: CLOSED.has(order.status),
    deliveredRatio: Math.round(deliveredRatio(order) * 1000) / 1000,
    projectId: notice?.projectId ?? null,
    updatedAt: order.updatedAt,
  };
}

/** Nhãn thao tác trong nhật ký đơn (bước con của "Thực hiện đơn hàng"; KHÔNG phải công đoạn sản xuất, Bán hàng không lưu công đoạn). */
const HISTORY_LABELS: Readonly<Record<string, string>> = {
  create: 'Lập đơn',
  'credit-check': 'Duyệt hạn mức',
  confirm: 'Xác nhận đơn',
  reserve: 'Giữ hàng',
  'plan-issue-all': 'Yêu cầu xuất kho',
  'deliver-service': 'Hoàn thành dịch vụ',
  close: 'Đóng đơn',
};

export function historySubsteps(history: readonly CrmHistoryEntry[]): { label: string; state: CrmPortalStepState }[] {
  const seen = new Set<string>();
  const out: { label: string; state: CrmPortalStepState }[] = [];
  for (const entry of [...history].sort((a, b) => a.at.localeCompare(b.at))) {
    const label = HISTORY_LABELS[entry.action];
    if (!label || seen.has(label)) continue;
    seen.add(label);
    out.push({ label, state: 'done' });
  }
  return out;
}

function termStep(term: CrmPortalPaymentTerm): CrmPortalTimelineStep {
  const percent = term.percent ? ` ${String(term.percent).replace('.', ',')}%` : '';
  const named = term.name || `Đợt ${term.seq}`;
  return {
    key: `term:${term.id}`,
    label: /\d+(?:[.,]\d+)?\s*%/.test(named) ? named : `${named}${percent}`,
    date: term.dueDate,
    planned: !term.paid,
    state: term.paid ? 'done' : TERM_OPEN.has(term.status) ? 'current' : 'todo',
    note: `${shortVnd(term.amount)}${term.dueDate ? '' : ` · ${term.conditionLabel.toLowerCase()}`}`,
  };
}

/** Tab "Tiến độ" (màn 26): đặt hàng → ký hợp đồng → cọc → thực hiện (bước con từ nhật ký) → các đợt giao → các đợt thanh toán còn lại → hoàn tất. */
export function orderTimeline(order: SalesOrderDetail, contract: ContractDetail | null, summary: CrmPortalOrderSummary): CrmPortalTimelineStep[] {
  const steps: CrmPortalTimelineStep[] = [];
  const cancelled = order.status === 'CANCELLED';
  steps.push({
    key: 'ordered',
    label: 'Đặt hàng',
    date: order.orderDate,
    planned: false,
    state: 'done',
    note: order.source === 'QUOTE' ? `Khách xác nhận báo giá${order.quoteCode ? ` ${order.quoteCode}` : ''}` : null,
  });
  const terms = contract ? contract.paymentTerms.filter((term) => term.status !== 'CANCELLED').map((term) => portalPaymentTerm(term, contract)) : [];
  if (contract) {
    const ref = contractRef(contract);
    steps.push({
      key: 'contract',
      label: 'Ký hợp đồng',
      date: ref.signedDate,
      planned: false,
      state: ref.signed ? 'done' : cancelled ? 'cancelled' : 'current',
      note: ref.signed ? contract.code : `${contract.code} · chờ khách ký`,
    });
    for (const term of terms.filter((t) => t.condition === 'SIGN')) steps.push(termStep(term));
  }
  const fulfilled = ['DELIVERED', 'DONE'].includes(order.status);
  steps.push({
    key: 'fulfil',
    label: 'Thực hiện đơn hàng',
    date: null,
    planned: false,
    state: cancelled ? 'cancelled' : fulfilled || summary.stage === 'delivering' ? 'done' : summary.stage === 'in_progress' ? 'current' : 'todo',
    note: summary.stage === 'in_progress' && summary.late ? `Trễ ${summary.lateDays} ngày` : null,
    progressPercent: summary.stage === 'in_progress' ? summary.progressPercent : null,
    substeps: historySubsteps(order.history),
  });
  const deliveries = order.deliveries.filter((delivery) => delivery.status !== 'CANCELLED');
  if (deliveries.length === 0) {
    steps.push({ key: 'delivery', label: 'Giao hàng', date: summary.delay?.revisedDate ?? order.expectedDeliveryDate, planned: true, state: cancelled ? 'cancelled' : fulfilled ? 'done' : 'todo', note: null });
  } else {
    deliveries.forEach((delivery, index) => {
      const done = delivery.status === 'ISSUED' || delivery.status === 'REVERSED';
      steps.push({
        key: `delivery:${delivery.id}`,
        label: deliveries.length > 1 ? `Giao hàng đợt ${index + 1}` : 'Giao hàng',
        date: done ? (delivery.issuedAt ?? delivery.plannedDate) : (summary.delay?.revisedDate && delivery.late ? summary.delay.revisedDate : delivery.plannedDate),
        planned: !done,
        state: cancelled ? 'cancelled' : done ? 'done' : delivery.status === 'REQUESTED' ? 'current' : 'todo',
        note: delivery.late && !done ? 'Trễ so với kế hoạch' : null,
      });
    });
  }
  for (const term of terms.filter((t) => t.condition !== 'SIGN')) steps.push(termStep(term));
  steps.push({ key: 'done', label: 'Hoàn tất', date: null, planned: false, state: order.status === 'DONE' ? 'done' : cancelled ? 'cancelled' : 'todo', note: null });
  return steps;
}

export function portalContract(contract: ContractDetail, order: Pick<SalesOrderDetail, 'expectedDeliveryDate'> | null, documents: readonly CrmDocument[]): CrmPortalContract {
  const ref = contractRef(contract);
  const mainTerms: string[] = [];
  if (order?.expectedDeliveryDate) mainTerms.push(`Giao hàng: ${ddmm(order.expectedDeliveryDate)}`);
  if (contract.warrantyMonths) mainTerms.push(`Bảo hành ${contract.warrantyMonths} tháng`);
  const contractDocs = documents.filter((document) => document.entityType === 'contract' && document.entityId === contract.id && document.audience === 'customer');
  const pdf = contractDocs.find((document) => (document.contentType ?? '').includes('pdf')) ?? contractDocs[0] ?? null;
  return {
    ...ref,
    title: contract.title,
    typeLabel: CONTRACT_TYPE_LABELS[contract.type] ?? contract.type,
    validFrom: contract.validFrom,
    validTo: contract.validTo,
    value: contract.value,
    warrantyMonths: contract.warrantyMonths,
    mainTerms,
    paymentTerms: contract.paymentTerms.filter((term) => term.status !== 'CANCELLED').map((term) => portalPaymentTerm(term, contract)),
    documentId: pdf?.id ?? null,
    appendixCount: Math.max(0, contractDocs.length - (pdf ? 1 : 0)),
  };
}

/** Chỉ chứng từ hướng ra khách (`audience = 'customer'`); chứng từ nội bộ không bao giờ đi qua hàm này. */
export function portalDocuments(documents: readonly CrmDocument[]): CrmPortalDocument[] {
  return documents
    .filter((document) => document.audience === 'customer' && document.currentVersionNo !== null)
    .map((document) => ({
      id: document.id,
      name: document.name,
      fileName: document.fileName,
      contentType: document.contentType,
      sizeBytes: document.sizeBytes,
      typeName: document.documentType?.name ?? null,
      entityType: document.entityType,
      updatedAt: document.updatedAt,
    }));
}

function portalDeliveries(order: SalesOrderDetail): CrmPortalDelivery[] {
  return order.deliveries
    .filter((delivery) => delivery.status !== 'CANCELLED')
    .map((delivery) => ({
      id: delivery.id,
      code: delivery.code,
      plannedDate: delivery.plannedDate,
      statusLabel: DELIVERY_STATUS_LABELS[delivery.status] ?? delivery.status,
      issued: delivery.status === 'ISSUED',
      issuedAt: delivery.issuedAt,
      late: delivery.late,
      itemCount: delivery.lines.length,
    }));
}

function portalLines(order: SalesOrderDetail): CrmPortalOrderLine[] {
  return order.lines.map((line) => ({ name: line.materialName, quantity: line.quantity, unit: line.unit, deliveredQuantity: line.deliveredQuantity, lineTotal: line.lineTotal }));
}

export function toPortalOrderDetail(input: PortalOrderInput & { readonly documents: readonly CrmDocument[] }): CrmPortalOrderDetail {
  const summary = toPortalOrderSummary(input);
  return {
    ...summary,
    timeline: orderTimeline(input.order, input.contract, summary),
    contractDetail: input.contract ? portalContract(input.contract, input.order, input.documents) : null,
    documents: portalDocuments(input.documents),
    payment: payment(input.order, input.contract),
    deliveries: portalDeliveries(input.order),
    lines: portalLines(input.order),
  };
}

export function portalWarranty(item: WarrantyCaseSummary): CrmPortalWarranty {
  return {
    id: item.id,
    code: item.code,
    status: item.status,
    statusLabel: WARRANTY_STATUS_LABELS[item.status] ?? item.status,
    orderCode: item.orderCode,
    causeLabel: WARRANTY_CAUSE_LABELS[item.cause] ?? item.cause,
    closed: item.status === 'CLOSED' || item.status === 'REJECTED',
    createdAt: item.createdAt,
  };
}

export function portalPromotion(row: PromotionCatalogRow, today: string): CrmPortalPromotion {
  return { id: row.id, code: row.code, name: row.name, description: row.description, validFrom: row.validFrom, validTo: row.validTo, effective: isPromotionEffective(row, today) };
}

/** Ngày cuối tháng `yyyy-mm`. */
function monthEnd(month: string): string {
  const [year, mon] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, '0')}`;
}

/**
 * Đối chiếu công nợ một tháng ("📊 Công nợ T11 · 128.400.000đ", màn 7). Số cuối kỳ tính lùi từ số dư hiện tại (chính xác) trừ các bút sau cuối tháng,
 * phát sinh trong tháng cộng từ các bút có ngày trong tháng; số đầu kỳ = cuối kỳ − nợ + có.
 */
export function receivableStatement(ledger: Pick<CustomerLedger, 'balance' | 'entries'>, month: string, today: string): CrmPortalReceivableStatement {
  const start = `${month}-01`;
  const end = monthEnd(month);
  let after = 0;
  let debit = 0;
  let credit = 0;
  let count = 0;
  for (const entry of ledger.entries) {
    const date = entry.entryDate.slice(0, 10);
    if (date > end) after += entry.amount;
    else if (date >= start) {
      count += 1;
      if (entry.amount >= 0) debit += entry.amount;
      else credit += -entry.amount;
    }
  }
  const closing = ledger.balance - after;
  const sameYear = today.slice(0, 4) === month.slice(0, 4);
  return {
    month,
    label: `Công nợ T${Number(month.slice(5, 7))}${sameYear ? '' : `/${month.slice(0, 4)}`}`,
    opening: closing - debit + credit,
    debit,
    credit,
    closing,
    entryCount: count,
  };
}

/** Tháng trước của `today` (yyyy-mm), mặc định của thẻ công nợ. */
export function previousMonth(today: string): string {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}
