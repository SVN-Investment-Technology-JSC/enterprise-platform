import type { HrmCareerEvent } from '@enterprise-platform/contracts-hrm';
import { DECISION_TYPE_LABELS } from './personnel-decision-rules';

export interface CareerPathStep {
  readonly positionName: string;
  /** "Thăng chức · 01/12/2026". */
  readonly label: string;
  readonly date: string;
}

/** Các loại quyết định làm đổi chức danh chính (kiêm nhiệm, bãi nhiệm có nhánh riêng nên không vào chặng đường chính). */
const MAIN_KINDS = new Set(['APPOINT', 'PROMOTE', 'TRANSFER']);

function dmy(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : value;
}

/**
 * Chặng đường chức danh theo thời gian từ các quyết định bổ nhiệm, thăng chức, điều chuyển đã ghi nhận hoặc đã áp dụng (cũ trước,
 * mới sau). Bỏ sự kiện hợp đồng, mốc lương, kiêm nhiệm, bãi nhiệm và quyết định chờ hiệu lực; hai chặng liên tiếp cùng chức danh gộp một.
 */
export function careerPathSteps(events: readonly HrmCareerEvent[]): CareerPathStep[] {
  const steps: CareerPathStep[] = [];
  const ordered = events
    // Quyết định chờ hiệu lực chưa là chặng đã đi qua.
    .filter((e) => e.source === 'DECISION' && !e.laneId && !e.pending && MAIN_KINDS.has(e.kind) && e.positionName)
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  for (const e of ordered) {
    const positionName = e.positionName as string;
    if (steps[steps.length - 1]?.positionName === positionName) continue;
    const kind = DECISION_TYPE_LABELS[e.kind as keyof typeof DECISION_TYPE_LABELS] ?? e.kind;
    steps.push({ positionName, label: `${kind} · ${dmy(e.effectiveDate)}`, date: e.effectiveDate });
  }
  return steps;
}
