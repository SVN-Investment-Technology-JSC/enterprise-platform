/**
 * Logic thuần cho giao diện dự án bán hàng (danh sách, kanban, trang chi tiết): thanh các bước giai đoạn, tách điều
 * kiện chuyển giai đoạn, số liệu kanban. Không phụ thuộc React để kiểm thử riêng.
 */
import type {
  OpportunityBoard,
  OpportunityStageHistoryEntry,
  OpportunityStagePlanItem,
  OpportunitySummary,
  PipelineStage,
  StageRef,
  StageRequirementCheck,
} from '@enterprise-platform/contracts-crm';
import { isDueOverdue, stageLabelByCode } from '../sales.model';

export type ViewStepState = 'done' | 'current' | 'pending' | 'rejected' | 'skipped';

export interface ViewStep {
  readonly id: string;
  readonly label: string;
  readonly sub?: string;
  readonly state: ViewStepState;
}

/** `2026-11-05` thành `05/11`; chuỗi khác giữ nguyên. */
export function shortDate(value: string | null | undefined): string {
  if (!value) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[3]}/${match[2]}` : value;
}

const PLAN_STATE: Readonly<Record<OpportunityStagePlanItem['status'], ViewStepState>> = {
  DONE: 'done',
  ACTIVE: 'current',
  PENDING: 'pending',
  SKIPPED: 'skipped',
};

function closingStep(current: StageRef): ViewStep {
  return { id: current.id, label: current.name, state: current.semantic === 'WON' ? 'done' : 'rejected', sub: current.semantic === 'WON' ? 'Đã thắng' : 'Đã thua' };
}

/**
 * Các bước của thanh giai đoạn trên trang chi tiết: các giai đoạn đang chạy (nghĩa OPEN) của kế hoạch, kèm người đảm
 * nhận và hạn; bước cuối là kết quả (Thắng, Thua) khi dự án đã đóng, hoặc giai đoạn Thắng (chưa tới) khi còn mở.
 * Chưa có kế hoạch thì dựng từ giai đoạn của luồng theo thứ tự.
 */
export function buildStageSteps(input: {
  readonly items: readonly OpportunityStagePlanItem[] | undefined;
  readonly pipelineStages: readonly PipelineStage[] | undefined;
  readonly current: StageRef;
  readonly nameOf: (userId: string) => string;
}): ViewStep[] {
  const { items, pipelineStages, current, nameOf } = input;
  const closed = current.semantic !== 'OPEN';
  let steps: ViewStep[];
  if (items?.length) {
    steps = items
      .filter((item) => item.stage.semantic === 'OPEN')
      .map((item) => {
        const state: ViewStepState = !closed && item.stage.code === current.code ? 'current' : PLAN_STATE[item.status];
        const subs: string[] = [];
        if (item.status === 'SKIPPED') subs.push('Đã bỏ qua');
        else subs.push(item.assigneeUserId ? nameOf(item.assigneeUserId) : 'Chưa giao');
        if (item.dueDate && (item.status === 'PENDING' || item.status === 'ACTIVE')) subs.push(`hạn ${shortDate(item.dueDate)}`);
        return { id: item.stage.id, label: item.stage.name, sub: subs.join(' · '), state };
      });
  } else if (pipelineStages?.length) {
    const open = [...pipelineStages]
      .filter((stage) => stage.semantic === 'OPEN' && (stage.active || stage.code === current.code))
      .sort((left, right) => left.sortOrder - right.sortOrder);
    const index = open.findIndex((stage) => stage.code === current.code);
    steps = open.map((stage, position) => ({
      id: stage.id,
      label: stage.name,
      state: closed ? (current.semantic === 'WON' ? 'done' : 'pending') : position < index ? 'done' : position === index ? 'current' : 'pending',
    }));
  } else {
    steps = closed ? [] : [{ id: current.id, label: current.name, state: 'current' }];
  }
  if (closed) return [...steps, closingStep(current)];
  const won =
    items?.find((item) => item.stage.semantic === 'WON')?.stage ??
    pipelineStages?.filter((stage) => stage.semantic === 'WON' && stage.active).sort((left, right) => left.sortOrder - right.sortOrder)[0];
  return won ? [...steps, { id: won.id, label: won.name, state: 'pending' }] : steps;
}

export interface RequirementSplit {
  /** Điều kiện bắt buộc chưa đạt (trừ lý do, nhập ngay trong hộp chuyển): chưa chuyển được. */
  readonly blocking: readonly StageRequirementCheck[];
  /** Điều kiện nên có, chưa đạt: chỉ nhắc. */
  readonly hints: readonly StageRequirementCheck[];
  /** Chuyển sang giai đoạn này phải ghi lý do (Thua hoặc có điều kiện lý do bắt buộc). */
  readonly needsReason: boolean;
}

/**
 * Tách kết quả kiểm điều kiện của giai đoạn đích. Điều kiện REASON luôn "chưa đạt" lúc kiểm vì lý do chưa gửi; nó
 * thành ô nhập lý do bắt buộc thay vì chặn nút chuyển.
 */
export function splitRequirementChecks(semantic: StageRef['semantic'] | undefined, checks: readonly StageRequirementCheck[]): RequirementSplit {
  const pending = checks.filter((check) => check.met === false && check.kind !== 'REASON');
  return {
    blocking: pending.filter((check) => check.required),
    hints: pending.filter((check) => !check.required),
    needsReason: semantic === 'LOST' || checks.some((check) => check.kind === 'REASON' && check.required),
  };
}

/** Dự án còn mở mà ngày chốt dự kiến đã qua. */
export function isCloseDateOverdue(row: Pick<OpportunitySummary, 'expectedCloseDate' | 'stageInfo'>, now = new Date()): boolean {
  return row.stageInfo.semantic === 'OPEN' && isDueOverdue(row.expectedCloseDate, now);
}

/** Tổng số dự án và tổng giá trị dự kiến của cả bảng kanban (theo số của từng cột, không chỉ thẻ đang hiện). */
export function boardTotals(board: Pick<OpportunityBoard, 'columns'> | undefined): { count: number; value: number } {
  if (!board) return { count: 0, value: 0 };
  return board.columns.reduce((sum, column) => ({ count: sum.count + column.total, value: sum.value + column.totalValue }), { count: 0, value: 0 });
}

/** Giá trị trống của ô số trong form thành `null`, còn lại thành số. */
export function amountOrNull(text: string): number | null {
  return text.trim() ? Number(text) : null;
}

export interface HistoryView {
  readonly id: string;
  readonly title: string;
  readonly meta: string;
  readonly note?: string;
  readonly tone: 'done' | 'rejected' | 'warning';
}

/**
 * Một dòng lịch sử giai đoạn cho dòng thời gian: "A → B", "Tạo ở B" hoặc "Bỏ qua giai đoạn B"; người và thời điểm; lý
 * do. Chấm đỏ khi chuyển sang giai đoạn Thua, vàng khi bỏ qua. `formatAt` định dạng thời điểm (truyền từ shared-ui).
 */
export function historyEntry(
  entry: OpportunityStageHistoryEntry,
  stages: readonly Pick<PipelineStage, 'id' | 'code' | 'semantic'>[] | undefined,
  nameOf: (userId: string | null) => string,
  formatAt: (iso: string) => string,
): HistoryView {
  const to = entry.toStageName ?? stageLabelByCode(entry.toStage);
  const semantic = stages?.find((stage) => (entry.toStageId ? stage.id === entry.toStageId : stage.code === entry.toStage))?.semantic;
  const title =
    entry.kind === 'SKIP'
      ? `Bỏ qua giai đoạn ${to}`
      : entry.fromStage
        ? `${entry.fromStageName ?? stageLabelByCode(entry.fromStage)} → ${to}`
        : `Tạo ở ${to}`;
  return {
    id: entry.id,
    title,
    meta: [formatAt(entry.at), nameOf(entry.actorId)].filter(Boolean).join(' · '),
    note: entry.reason ? `Lý do: ${entry.reason}` : undefined,
    tone: entry.kind === 'SKIP' ? 'warning' : semantic === 'LOST' ? 'rejected' : 'done',
  };
}

/**
 * Giai đoạn sẽ được "Giao nhanh" cho một người: giai đoạn chưa xong (không Đã xong, không Bỏ qua); mặc định chỉ giai
 * đoạn chưa có người, `overwrite` thì cả giai đoạn đã có người khác. Giai đoạn đã là người đó thì bỏ qua.
 */
export function bulkAssignTargets<T extends { status: string; assigneeUserId: string | null }>(
  items: readonly T[],
  userId: string,
  overwrite: boolean,
): T[] {
  if (!userId) return [];
  return items.filter(
    (item) => item.status !== 'DONE' && item.status !== 'SKIPPED' && item.assigneeUserId !== userId && (overwrite || !item.assigneeUserId),
  );
}
