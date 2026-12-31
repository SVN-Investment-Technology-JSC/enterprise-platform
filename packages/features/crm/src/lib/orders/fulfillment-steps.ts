import {
  CONTRACT_STATUS_LABELS,
  CREDIT_REQUEST_STATUS_LABELS,
  DELIVERY_ISSUE_CANCELLED_LABEL,
  DELIVERY_PARTLY_RETURNED_LABEL,
  DELIVERY_RETURN_STATUS_LABELS,
  DELIVERY_STATUS_LABELS,
  SALES_ORDER_STATUS_LABELS,
  type ContractDetail,
  type ContractStatus,
  type CrmHistoryEntry,
  type DeliveryPlan,
  type OrderCreditRequest,
  type SalesOrderDetail,
  type SalesOrderLine,
} from '@enterprise-platform/contracts-crm';
import type { FlowEntry, FlowTone, StepItem } from '../ui';

/**
 * Logic thuần (không React) cho thanh các bước và dòng thời gian của hợp đồng, đơn bán, đợt giao. Bước nào xong, bước
 * nào đang ở, nhánh huỷ ra sao đọc từ trạng thái hiện tại và nhật ký chuyển trạng thái.
 */

interface Stage {
  readonly id: string;
  readonly label: string;
  /** Các trạng thái thuộc bước này (bước "Đang giao" gồm cả "Đã giao một phần"). */
  readonly statuses: readonly string[];
}

/** `dd/MM/yyyy` từ thời điểm ISO theo giờ máy. */
export function shortDate(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`;
}

/** Lần gần nhất tài liệu chuyển vào một trong các trạng thái. */
function reachedAt(history: readonly Pick<CrmHistoryEntry, 'at' | 'toStatus'>[], statuses: readonly string[]): string | undefined {
  let latest: string | undefined;
  for (const entry of history) {
    if (entry.toStatus && statuses.includes(entry.toStatus) && (!latest || entry.at > latest)) latest = entry.at;
  }
  return latest;
}

/** Trạng thái ngay trước khi bị huỷ (đọc từ nhật ký); không rõ thì coi như huỷ từ bước đầu. */
function statusBefore(history: readonly Pick<CrmHistoryEntry, 'at' | 'toStatus' | 'fromStatus'>[], terminal: string): string | undefined {
  let found: Pick<CrmHistoryEntry, 'at' | 'fromStatus'> | undefined;
  for (const entry of history) {
    if (entry.toStatus === terminal && (!found || entry.at > found.at)) found = entry;
  }
  return found?.fromStatus ?? undefined;
}

/**
 * Dựng các bước tuyến tính: bước trước bước hiện tại là xong, bước hiện tại là "đang ở" (hoặc xong nếu `finished`),
 * còn lại chưa tới. Bị huỷ thì các bước đã qua là xong, chèn bước huỷ màu đỏ, các bước sau bỏ qua.
 */
function linear(
  stages: readonly Stage[],
  status: string,
  history: readonly Pick<CrmHistoryEntry, 'at' | 'toStatus' | 'fromStatus'>[],
  options: { finished?: readonly string[]; cancelled?: { status: string; label: string }; subs?: Readonly<Record<string, string>> } = {},
): StepItem[] {
  const indexOf = (value: string | undefined) => (value ? stages.findIndex((stage) => stage.statuses.includes(value)) : -1);
  const sub = (stage: Stage, done: boolean) => options.subs?.[stage.id] ?? (done ? shortDate(reachedAt(history, stage.statuses)) || undefined : undefined);

  if (options.cancelled && status === options.cancelled.status) {
    const before = Math.max(0, indexOf(statusBefore(history, status)));
    return [
      ...stages.slice(0, before + 1).map((stage) => ({ id: stage.id, label: stage.label, state: 'done' as const, sub: sub(stage, true) })),
      { id: status, label: options.cancelled.label, state: 'rejected' as const, sub: shortDate(reachedAt(history, [status])) || undefined },
      ...stages.slice(before + 1).map((stage) => ({ id: stage.id, label: stage.label, state: 'skipped' as const })),
    ];
  }

  const current = Math.max(0, indexOf(status));
  const finished = options.finished?.includes(status) ?? false;
  return stages.map((stage, index) => {
    const state = index < current || (index === current && finished) ? 'done' : index === current ? 'current' : 'pending';
    return { id: stage.id, label: stage.label, state, sub: sub(stage, state === 'done') };
  });
}

// --- Đơn bán ------------------------------------------------------------------

/**
 * Các bước của đơn bán: Nháp → (Duyệt hạn mức, khi đơn có yêu cầu duyệt) → Đã xác nhận → Đang giao → Đã giao đủ →
 * Hoàn tất; đơn huỷ dừng ở bước đỏ "Đã huỷ".
 */
export function orderSteps(
  order: Pick<SalesOrderDetail, 'status' | 'history'> & {
    readonly creditRequest?: Pick<OrderCreditRequest, 'status'> | null;
    readonly anyDelivered?: boolean;
  },
): StepItem[] {
  const withCredit = order.status === 'CREDIT_PENDING' || Boolean(order.creditRequest);
  const stages: Stage[] = [
    { id: 'DRAFT', label: SALES_ORDER_STATUS_LABELS.DRAFT, statuses: ['DRAFT'] },
    ...(withCredit ? [{ id: 'CREDIT_PENDING', label: 'Duyệt hạn mức', statuses: ['CREDIT_PENDING'] }] : []),
    { id: 'CONFIRMED', label: SALES_ORDER_STATUS_LABELS.CONFIRMED, statuses: ['CONFIRMED'] },
    { id: 'DELIVERING', label: 'Đang giao', statuses: ['DELIVERING', 'PARTIAL'] },
    { id: 'DELIVERED', label: SALES_ORDER_STATUS_LABELS.DELIVERED, statuses: ['DELIVERED'] },
    { id: 'DONE', label: SALES_ORDER_STATUS_LABELS.DONE, statuses: ['DONE'] },
  ];
  const subs: Record<string, string> = {};
  if (order.status === 'PARTIAL') subs['DELIVERING'] = SALES_ORDER_STATUS_LABELS.PARTIAL;
  // Đã yêu cầu xuất mà Kho chưa ghi sổ gì: bước giao ghi "Chờ kho xuất".
  if (order.status === 'DELIVERING' && !order.anyDelivered) subs['DELIVERING'] = SALES_ORDER_STATUS_LABELS.DELIVERING;
  if (withCredit && order.creditRequest) subs['CREDIT_PENDING'] = CREDIT_REQUEST_STATUS_LABELS[order.creditRequest.status];
  return linear(stages, order.status, order.history, { finished: ['DONE'], cancelled: { status: 'CANCELLED', label: 'Đã huỷ' }, subs });
}

/**
 * Các bước nhỏ của một đợt giao: Kế hoạch → Chờ kho xuất → Đã xuất kho. Đợt về Kế hoạch vì yêu cầu xuất bị huỷ thì có
 * thêm bước đỏ "Kho đã huỷ" (hoặc "Đã rút yêu cầu") ngay sau Kế hoạch; đợt bỏ hoặc bị đảo chứng từ hiện bước đỏ.
 */
export function deliverySteps(
  delivery: Pick<DeliveryPlan, 'status' | 'plannedDate' | 'requestedAt' | 'issuedAt'> &
    Pick<Partial<DeliveryPlan>, 'lastIssueCancel' | 'issueDocumentCode' | 'returnStatus' | 'returnDocumentCode' | 'returnRequestedAt'>,
): StepItem[] {
  const returnSub = [shortDate(delivery.returnRequestedAt), delivery.returnDocumentCode].filter(Boolean).join(' · ') || undefined;
  const planned: StepItem = { id: 'PLANNED', label: DELIVERY_STATUS_LABELS.PLANNED, state: 'done', sub: formatPlainDate(delivery.plannedDate) };
  const requested = (state: StepItem['state']): StepItem => ({
    id: 'REQUESTED',
    label: DELIVERY_STATUS_LABELS.REQUESTED,
    state,
    sub: [shortDate(delivery.requestedAt), delivery.issueDocumentCode].filter(Boolean).join(' · ') || undefined,
  });
  const issued = (state: StepItem['state']): StepItem => ({ id: 'ISSUED', label: DELIVERY_STATUS_LABELS.ISSUED, state, sub: shortDate(delivery.issuedAt) || undefined });
  switch (delivery.status) {
    case 'PLANNED': {
      const cancel = delivery.lastIssueCancel;
      if (!cancel) return [{ ...planned, state: 'current' }, requested('pending'), issued('pending')];
      return [
        { ...planned, state: 'current' },
        {
          id: 'ISSUE_CANCELLED',
          label: cancel.by === 'INVENTORY' ? DELIVERY_ISSUE_CANCELLED_LABEL : 'Đã rút yêu cầu',
          state: 'rejected',
          sub: [shortDate(cancel.at), cancel.documentCode].filter(Boolean).join(' · ') || undefined,
        },
        requested('pending'),
        issued('pending'),
      ];
    }
    case 'REQUESTED':
      return [planned, requested('current'), issued('pending')];
    case 'ISSUED': {
      // Đơn huỷ sau khi xuất: thêm bước nhập trả (chờ Kho, đã trả một phần, Kho huỷ phiếu).
      const steps = [planned, requested('done'), issued('done')];
      if (delivery.returnStatus === 'REQUESTED') return [...steps, { id: 'RETURN', label: DELIVERY_RETURN_STATUS_LABELS.REQUESTED, state: 'current', sub: returnSub }];
      if (delivery.returnStatus === 'POSTED') return [...steps, { id: 'RETURN', label: DELIVERY_PARTLY_RETURNED_LABEL, state: 'current', sub: returnSub }];
      if (delivery.returnStatus === 'CANCELLED') return [...steps, { id: 'RETURN', label: DELIVERY_RETURN_STATUS_LABELS.CANCELLED, state: 'rejected', sub: returnSub }];
      return steps;
    }
    case 'REVERSED':
      if (delivery.returnStatus === 'POSTED') {
        return [planned, requested('done'), issued('done'), { id: 'RETURN', label: DELIVERY_RETURN_STATUS_LABELS.POSTED, state: 'done', sub: returnSub }];
      }
      return [planned, requested('done'), issued('done'), { id: 'REVERSED', label: DELIVERY_STATUS_LABELS.REVERSED, state: 'rejected' }];
    case 'CANCELLED':
      return [planned, { id: 'CANCELLED', label: DELIVERY_STATUS_LABELS.CANCELLED, state: 'rejected' }];
  }
}

/** `yyyy-MM-dd` thành `dd/MM/yyyy`. */
function formatPlainDate(value: string | null | undefined): string | undefined {
  return value ? value.split('-').reverse().join('/') : undefined;
}

/** Tiến độ giao của đơn theo số lượng hàng tồn kho (dịch vụ không xuất kho nên không tính). */
export function deliveryProgress(lines: readonly Pick<SalesOrderLine, 'materialKind' | 'quantity' | 'plannedQuantity' | 'deliveredQuantity'>[]): {
  ordered: number;
  planned: number;
  delivered: number;
  percent: number;
} {
  let ordered = 0;
  let planned = 0;
  let delivered = 0;
  for (const line of lines) {
    if (line.materialKind === 'SERVICE') continue;
    ordered += line.quantity;
    planned += Math.min(line.plannedQuantity, line.quantity);
    delivered += Math.min(line.deliveredQuantity, line.quantity);
  }
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return { ordered: round(ordered), planned: round(planned), delivered: round(delivered), percent: ordered > 0 ? Math.min(100, Math.round((delivered / ordered) * 100)) : 0 };
}

// --- Hợp đồng -----------------------------------------------------------------

/** Nhiều bước chuẩn bị hơn số này thì thanh bước gộp thành một mục. */
const CONTRACT_PREPARATION_SHOWN = 3;

/**
 * Mục chèn giữa Nháp và Hiệu lực khi công ty có bước chuẩn bị chặn (trình duyệt hoặc xác nhận): bước chặn trình duyệt, "Duyệt"
 * (khi hợp đồng có luồng duyệt), rồi bước chặn xác nhận. Không có bước chặn thì rỗng.
 */
function preparationSteps(contract: Pick<ContractDetail, 'status' | 'processSteps' | 'approval'>): StepItem[] {
  const gated = (contract.processSteps ?? []).filter((step) => step.gate !== 'NONE');
  if (!gated.length) return [];
  const draft = contract.status === 'DRAFT';
  const state = (done: boolean): StepItem['state'] => (done ? 'done' : draft ? 'pending' : 'skipped');
  const item = (step: (typeof gated)[number]): StepItem => ({ id: `PREP-${step.stepId}`, label: step.name, state: state(step.done), sub: shortDate(step.doneAt) || undefined });
  const approval = contract.approval;
  const approvalItem: StepItem[] = approval
    ? [{ id: 'APPROVAL', label: 'Duyệt', state: approval.status === 'REJECTED' && draft ? 'rejected' : state(approval.status === 'APPROVED') }]
    : [];
  if (gated.length > CONTRACT_PREPARATION_SHOWN) {
    const done = gated.filter((step) => step.done).length;
    return [{ id: 'PREP', label: `Chuẩn bị hợp đồng (${done}/${gated.length})`, state: state(done === gated.length) }, ...approvalItem];
  }
  return [...gated.filter((step) => step.gate === 'SUBMIT').map(item), ...approvalItem, ...gated.filter((step) => step.gate === 'CONFIRM').map(item)];
}

/** Các bước của hợp đồng: Nháp → Hiệu lực → Hoàn thành (hoặc Hết hạn) → Đã thanh lý; huỷ thì dừng ở bước đỏ. */
export function contractSteps(contract: Pick<ContractDetail, 'status' | 'history' | 'processSteps' | 'approval'>): StepItem[] {
  const ended: ContractStatus = contract.status === 'EXPIRED' || reachedAt(contract.history, ['EXPIRED']) ? 'EXPIRED' : 'COMPLETED';
  const stages: Stage[] = [
    { id: 'DRAFT', label: CONTRACT_STATUS_LABELS.DRAFT, statuses: ['DRAFT'] },
    { id: 'ACTIVE', label: CONTRACT_STATUS_LABELS.ACTIVE, statuses: ['ACTIVE'] },
    { id: 'ENDED', label: CONTRACT_STATUS_LABELS[ended], statuses: ['COMPLETED', 'EXPIRED'] },
    { id: 'LIQUIDATED', label: CONTRACT_STATUS_LABELS.LIQUIDATED, statuses: ['LIQUIDATED'] },
  ];
  const steps = linear(stages, contract.status, contract.history, { finished: ['LIQUIDATED'], cancelled: { status: 'CANCELLED', label: 'Đã huỷ' } });
  const preparation = preparationSteps(contract);
  if (!preparation.length) return steps;
  // Hợp đồng Nháp: phần soạn đã xong, mục đang ở là việc chuẩn bị đầu tiên còn thiếu.
  if (contract.status === 'DRAFT') {
    const next = preparation.findIndex((step) => step.state !== 'done');
    if (next >= 0 && preparation[next].state === 'pending') preparation[next] = { ...preparation[next], state: 'current' };
    steps[0] = { ...steps[0], state: 'done' };
  }
  return [steps[0], ...preparation, ...steps.slice(1)];
}

// --- Nhật ký ------------------------------------------------------------------

const REJECTED_ACTIONS = ['cancel', 'reject', 'credit-reject', 'reverse-delivery', 'document-reversed', 'issued-unaccounted', 'return-reversed'];
const WARNING_ACTIONS = ['expire', 'reservation-expired', 'credit-check', 'credit-unreserved', 'issue-cancelled', 'return-cancelled', 'return-settled'];

/** Màu chấm của một dòng nhật ký: huỷ, từ chối, đảo màu đỏ; hết hạn, chờ duyệt màu vàng; còn lại xanh lá. */
export function historyTone(entry: Pick<CrmHistoryEntry, 'action' | 'toStatus'>): FlowTone {
  if (REJECTED_ACTIONS.includes(entry.action) || entry.toStatus === 'CANCELLED' || entry.toStatus === 'REJECTED') return 'rejected';
  if (WARNING_ACTIONS.includes(entry.action)) return 'warning';
  return 'done';
}

/**
 * Nhật ký chuyển trạng thái thành dòng thời gian dọc (mới nhất trên cùng): thao tác kèm trạng thái mới, người làm và
 * thời điểm, lý do.
 */
export function historyFlow(
  entries: readonly CrmHistoryEntry[],
  options: {
    readonly actionLabels: Readonly<Record<string, string>>;
    readonly statusLabels: Readonly<Record<string, string>>;
    readonly personName: (userId: string) => string;
    readonly formatAt: (at: string) => string;
  },
): FlowEntry[] {
  return [...entries]
    .sort((left, right) => (left.at < right.at ? 1 : left.at > right.at ? -1 : 0))
    .map((entry) => {
      const label = options.actionLabels[entry.action] ?? entry.action;
      const status = entry.toStatus && entry.toStatus !== entry.fromStatus ? options.statusLabels[entry.toStatus] : undefined;
      return {
        id: entry.id,
        title: status ? `${label}: ${status}` : label,
        meta: `${entry.actorId ? options.personName(entry.actorId) : 'Hệ thống'} · ${options.formatAt(entry.at)}`,
        note: entry.reason ?? undefined,
        tone: historyTone(entry),
      };
    });
}

/** Các bước duyệt vượt hạn mức của đơn: gửi yêu cầu → chờ duyệt / đã duyệt / từ chối. */
export function creditFlow(
  credit: Pick<OrderCreditRequest, 'id' | 'status' | 'mode' | 'createdAt' | 'decidedBy' | 'decidedAt' | 'decisionNote' | 'procedureInstanceCode'>,
  personName: (userId: string) => string,
  formatAt: (at: string) => string,
): FlowEntry[] {
  const where = credit.mode === 'PROCEDURE' ? `Duyệt trên Quy trình${credit.procedureInstanceCode ? `, hồ sơ ${credit.procedureInstanceCode}` : ''}` : 'Duyệt trực tiếp trong Bán hàng';
  const request: FlowEntry = { id: `${credit.id}-request`, title: 'Gửi yêu cầu duyệt vượt hạn mức', meta: `Hệ thống · ${formatAt(credit.createdAt)}`, tone: 'done' };
  if (credit.status === 'PENDING') return [request, { id: `${credit.id}-pending`, title: 'Chờ quản lý duyệt', meta: where, tone: 'current' }];
  const who = credit.decidedBy ? personName(credit.decidedBy) : 'Hệ thống';
  const at = credit.decidedAt ? ` · ${formatAt(credit.decidedAt)}` : '';
  const decision: FlowEntry = {
    id: `${credit.id}-decision`,
    title: CREDIT_REQUEST_STATUS_LABELS[credit.status],
    meta: `${who}${at}`,
    note: credit.decisionNote ?? undefined,
    tone: credit.status === 'APPROVED' ? 'done' : 'rejected',
  };
  return [request, decision];
}

/** Số ngày từ hôm nay (giờ máy) tới ngày `yyyy-MM-dd`; âm là đã qua. Rỗng hoặc sai dạng trả `undefined`. */
export function daysUntil(date: string | null | undefined, now = new Date()): number | undefined {
  const match = date ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  if (!match) return undefined;
  const target = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target - today) / 86_400_000);
}
