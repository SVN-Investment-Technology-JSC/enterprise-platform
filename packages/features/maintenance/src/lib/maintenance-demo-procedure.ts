/**
 * Quy trình mô phỏng của chế độ dữ liệu mẫu: một hồ sơ Quy trình giả có các bước (làm việc rồi duyệt), checklist đầu
 * việc của thiết bị, bị từ chối và gửi lại. Mỗi thao tác đổi hồ sơ ĐÚNG như Quy trình thật sẽ làm theo sự kiện và trả
 * về các dòng lịch sử cần ghi. Thuần dữ liệu (không đọc đồng hồ, không gọi mạng) nên kiểm bằng test được.
 */
import type {
  OccurrenceChecklistItem,
  OccurrenceEventType,
  OccurrenceProcedureProgress,
  OccurrenceProcedureStep,
  OccurrenceProcedureSummary,
} from '@enterprise-platform/contracts-maintenance';

export type StepKind = 'work' | 'approve';
export type TemplateKey = 'field' | 'approval';

interface StepTemplate {
  readonly name: string;
  readonly roleTitle: string;
  readonly kind: StepKind;
  readonly slaHours: number;
}

/** Đầu việc mẫu của thiết bị. `crew` là chỉ số trong `CREW_NAMES` (-1 là người thực hiện chính, người phân rã và giao việc). */
interface TaskTemplate {
  readonly title: string;
  /** Tỷ trọng khối lượng (%); tổng các việc chưa huỷ là 100. */
  readonly weight: number;
  readonly crew: number;
  /** Hạn: số giờ kể từ lúc mở hồ sơ. */
  readonly dueHours: number;
  /** Số tệp minh chứng có khi làm xong. */
  readonly evidence: number;
}

interface CaseTemplate {
  readonly steps: readonly StepTemplate[];
  readonly checklist: readonly TaskTemplate[];
}

/** Những người được giao đầu việc (ngoài người thực hiện chính). */
export const CREW_NAMES = ['Nguyễn Văn An', 'Trần Thị Bình', 'Lê Hoàng Cường'] as const;

/** Hai kiểu hồ sơ mẫu: 3 bước có đầu việc tại hiện trường, và 2 bước chỉ duyệt (không có đầu việc cho thiết bị). */
export const TEMPLATES: Readonly<Record<TemplateKey, CaseTemplate>> = {
  field: {
    steps: [
      { name: 'Thực hiện bảo trì tại hiện trường', roleTitle: 'Người thực hiện (E)', kind: 'work', slaHours: 48 },
      { name: 'Quản lý xác nhận', roleTitle: 'Quản lý', kind: 'approve', slaHours: 24 },
      { name: 'Giám đốc duyệt', roleTitle: 'Giám đốc', kind: 'approve', slaHours: 48 },
    ],
    checklist: [
      { title: 'Vệ sinh và kiểm tra tổng quát thiết bị', weight: 20, crew: -1, dueHours: 24, evidence: 0 },
      { title: 'Siết lại đầu cốt, kiểm tra kết nối', weight: 25, crew: 0, dueHours: 28, evidence: 1 },
      { title: 'Đo cách điện và các thông số vận hành', weight: 35, crew: 1, dueHours: 40, evidence: 2 },
      { title: 'Chạy thử, ghi nhận kết quả vào biên bản', weight: 20, crew: 2, dueHours: 54, evidence: 1 },
    ],
  },
  approval: {
    steps: [
      { name: 'Quản lý xác nhận', roleTitle: 'Quản lý', kind: 'approve', slaHours: 24 },
      { name: 'Giám đốc duyệt', roleTitle: 'Giám đốc', kind: 'approve', slaHours: 48 },
    ],
    checklist: [],
  },
};

export const MANAGER_NAME = 'Quản lý mẫu';
export const DIRECTOR_NAME = 'Giám đốc mẫu';

export interface DemoAttempt {
  readonly attempt: number;
  readonly instanceId: string;
  readonly instanceCode: string;
  status: OccurrenceProcedureSummary['status'];
  steps: OccurrenceProcedureStep[];
  checklist: OccurrenceChecklistItem[];
  /** Thiết bị có đầu việc mẫu nhưng người phụ trách bước thực hiện chưa "Lưu phân rã": chưa có đầu việc nào. */
  plannedTasks?: { stepName: string; count: number };
  rejection?: NonNullable<OccurrenceProcedureProgress['rejection']>;
  updatedAt: string;
}

export interface DemoCase {
  readonly template: TemplateKey;
  /** Người thực hiện đầu việc (người dùng đang xem ở chế độ mẫu). */
  readonly performer: string;
  readonly attempts: DemoAttempt[];
  /** Mô phỏng Quy trình không trả lời: chỉ có bản đã lưu lần cuối. */
  projectionOnly?: boolean;
  stepsEstimated?: boolean;
}

/** Dòng lịch sử một thao tác sinh ra (chưa có mã phiếu và mã dòng; nơi gọi gán). */
export interface DemoEventDraft {
  readonly at: string;
  readonly type: OccurrenceEventType;
  readonly summary: string;
  readonly actorName?: string;
  readonly detail?: Readonly<Record<string, unknown>>;
}

/** Lỗi nghiệp vụ của mô phỏng; nơi gọi đổi thành lỗi HTTP. */
export class DemoRuleError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

const HOUR = 3_600_000;
const plus = (at: string, hours: number) => new Date(Date.parse(at) + hours * HOUR).toISOString();

export function lastAttempt(demo: DemoCase): DemoAttempt {
  return demo.attempts[demo.attempts.length - 1];
}

function labelOf(demo: DemoCase, index: number): string {
  const template = TEMPLATES[demo.template].steps[index];
  if (template.kind === 'work') return demo.performer;
  return template.roleTitle === 'Giám đốc' ? DIRECTOR_NAME : MANAGER_NAME;
}

/** Bước đang chờ: bước đầu tiên chưa xong. `-1` khi mọi bước đã xong. */
export function currentStepIndex(attempt: DemoAttempt): number {
  return attempt.steps.findIndex((step) => step.status !== 'completed' && step.status !== 'skipped');
}

/** Một lần gửi mới: bước đầu đang chờ, đầu việc chưa ai làm. */
export function newAttempt(demo: Pick<DemoCase, 'template' | 'performer'>, attempt: number, ids: { instanceId: string; instanceCode: string }, at: string): DemoAttempt {
  const template = TEMPLATES[demo.template];
  const steps: OccurrenceProcedureStep[] = template.steps.map((step, index) => ({
    id: `${ids.instanceId}-step-${index + 1}`,
    name: step.name,
    order: index + 1,
    status: index === 0 ? 'ready' : 'pending',
    roleTitle: step.roleTitle,
    assigneeLabel: step.kind === 'work' ? demo.performer : step.roleTitle === 'Giám đốc' ? DIRECTOR_NAME : MANAGER_NAME,
    ...(index === 0 && { slaDueAt: plus(at, step.slaHours) }),
  }));
  const workStep = template.steps.find((step) => step.kind === 'work')?.name;
  const checklist: OccurrenceChecklistItem[] = template.checklist.map((task, index) => ({
    id: `${ids.instanceId}-cl-${index + 1}`,
    title: task.title,
    done: false,
    // Chưa ai bắt đầu; việc kế tiếp chuyển "đang làm" khi việc trước xong.
    status: 'open',
    assigneeName: task.crew < 0 ? demo.performer : CREW_NAMES[task.crew],
    weight: task.weight,
    dueAt: plus(at, task.dueHours),
    ...(workStep && { stepName: workStep }),
    assignedByName: demo.performer,
  }));
  return { attempt, ...ids, status: 'running', steps, checklist, updatedAt: at };
}

export function newCase(template: TemplateKey, performer: string, ids: { instanceId: string; instanceCode: string }, at: string): DemoCase {
  const base = { template, performer };
  return { ...base, attempts: [newAttempt(base, 1, ids, at)] };
}

const isActive = (item: OccurrenceChecklistItem) => item.status !== 'cancelled';

/** Thêm một đầu việc đã huỷ vào giữa danh sách (việc bị bỏ vì thiết bị không có bộ phận đó). */
export function withCancelledTask(attempt: DemoAttempt, performer: string, at: string): void {
  const cancelled: OccurrenceChecklistItem = {
    id: `${attempt.instanceId}-cl-huy`,
    title: 'Kiểm tra quạt làm mát (thiết bị không có bộ phận này)',
    done: false,
    status: 'cancelled',
    assigneeName: CREW_NAMES[2],
    weight: 0,
    dueAt: plus(at, 40),
    stepName: attempt.steps[0]?.name,
    assignedByName: performer,
  };
  attempt.checklist.splice(2, 0, cancelled);
}

/** Thiết bị có đầu việc mẫu nhưng chưa phân rã: bỏ đầu việc, chỉ còn số đầu việc mẫu. */
export function asUnbrokenDown(attempt: DemoAttempt): void {
  attempt.plannedTasks = { stepName: attempt.steps[0]?.name ?? 'Thực hiện', count: attempt.checklist.length };
  attempt.checklist = [];
}

/** Bản tóm tắt (phần phiếu giữ để hiện trên danh sách) của lần gửi hiện tại. */
export function summaryOf(demo: DemoCase): OccurrenceProcedureSummary {
  const attempt = lastAttempt(demo);
  const index = currentStepIndex(attempt);
  const current = attempt.status === 'running' && index >= 0 ? attempt.steps[index] : undefined;
  const active = attempt.checklist.filter(isActive);
  const checklistTotal = active.length;
  return {
    attempt: attempt.attempt,
    instanceId: attempt.instanceId,
    instanceCode: attempt.instanceCode,
    status: attempt.status,
    ...(current && { currentStepName: current.name, currentAssigneeLabel: current.assigneeLabel }),
    stepsDone: attempt.steps.filter((step) => step.status === 'completed').length,
    stepsTotal: attempt.steps.length,
    ...(checklistTotal > 0 && { checklistDone: active.filter((item) => item.done).length, checklistTotal }),
    ...(attempt.rejection && { rejectionReason: attempt.rejection.reason }),
    updatedAt: attempt.updatedAt,
  };
}

/** Phản hồi của `GET occurrences/:id/procedure`. */
export function progressOf(demo: DemoCase, now: string): OccurrenceProcedureProgress {
  const attempt = lastAttempt(demo);
  const projection = demo.projectionOnly === true;
  return {
    summary: summaryOf(demo),
    // Quy trình không trả lời thì Bảo trì chỉ còn bản chiếu đã lưu: số đếm, không có từng bước và từng đầu việc.
    steps: projection ? [] : attempt.steps.map((step) => ({ ...step })),
    ...(demo.stepsEstimated && { stepsEstimated: true }),
    checklist: projection ? [] : attempt.checklist.map((item) => ({ ...item })),
    ...(!projection && attempt.plannedTasks && { plannedTasks: { ...attempt.plannedTasks } }),
    ...(attempt.rejection && { rejection: { ...attempt.rejection } }),
    source: projection ? 'projection' : 'live',
    fetchedAt: projection ? attempt.updatedAt : now,
  };
}

function requireRunning(demo: DemoCase): DemoAttempt {
  const attempt = lastAttempt(demo);
  if (attempt.status !== 'running') {
    throw new DemoRuleError(
      attempt.status === 'completed' ? 'Hồ sơ Quy trình đã hoàn thành.' : 'Hồ sơ Quy trình đã dừng (bị từ chối hoặc huỷ): hãy gửi lại quy trình để mở hồ sơ mới.',
      409,
    );
  }
  return attempt;
}

/** Xong bước `index`, bước kế tiếp thành bước đang chờ. Trả mô tả chuyển bước (rỗng nếu là bước cuối). */
function finishStep(demo: DemoCase, attempt: DemoAttempt, index: number, at: string, by: string): string {
  attempt.steps[index] = { ...attempt.steps[index], status: 'completed', completedAt: at, completedByName: by };
  const next = attempt.steps[index + 1];
  if (!next) return '';
  attempt.steps[index + 1] = { ...next, status: 'ready', slaDueAt: plus(at, TEMPLATES[demo.template].steps[index + 1].slaHours) };
  return `chuyển sang bước ${index + 2} “${next.name}”, chờ ${next.assigneeLabel ?? next.roleTitle ?? 'người phụ trách'}`;
}

/** Người được giao làm xong đầu việc kế tiếp; xong hết đầu việc thì bước thực hiện xong và bước duyệt đầu tiên mở. */
export function simulateChecklist(demo: DemoCase, at: string): DemoEventDraft[] {
  const attempt = requireRunning(demo);
  if (attempt.plannedTasks && attempt.checklist.length === 0) {
    throw new DemoRuleError(
      `Thiết bị có ${attempt.plannedTasks.count} đầu việc mẫu nhưng người phụ trách bước “${attempt.plannedTasks.stepName}” chưa phân rã và giao việc: chưa có đầu việc nào để làm.`,
      409,
    );
  }
  const index = attempt.checklist.findIndex((item) => isActive(item) && !item.done);
  if (index < 0) throw new DemoRuleError('Mọi đầu việc đã xong. Bước tiếp theo là duyệt: dùng “Quản lý duyệt bước hiện tại”.', 409);
  const item = attempt.checklist[index];
  const who = item.assigneeName ?? demo.performer;
  const evidence = TEMPLATES[demo.template].checklist.find((task) => task.title === item.title)?.evidence ?? 0;
  attempt.checklist[index] = { ...item, done: true, status: 'completed', doneAt: at, doneByName: who, ...(evidence > 0 && { evidenceCount: evidence }) };
  // Việc kế tiếp bắt đầu.
  const next = attempt.checklist.findIndex((entry) => isActive(entry) && !entry.done);
  if (next >= 0 && attempt.checklist[next].status === 'open') attempt.checklist[next] = { ...attempt.checklist[next], status: 'in_progress' };
  const stepIndex = currentStepIndex(attempt);
  if (stepIndex >= 0 && attempt.steps[stepIndex].status === 'ready') attempt.steps[stepIndex] = { ...attempt.steps[stepIndex], status: 'in_progress' };
  attempt.updatedAt = at;
  const active = attempt.checklist.filter(isActive);
  const total = active.length;
  const doneCount = active.filter((entry) => entry.done).length;
  const events: DemoEventDraft[] = [
    {
      at,
      type: 'procedure_step_changed',
      actorName: who,
      summary: `${who} làm xong đầu việc ${doneCount}/${total}: ${item.title}`,
      detail: { stepName: attempt.steps[stepIndex]?.name ?? '', instanceCode: attempt.instanceCode, attempt: attempt.attempt },
    },
  ];
  if (active.every((entry) => entry.done) && stepIndex >= 0 && TEMPLATES[demo.template].steps[stepIndex].kind === 'work') {
    const name = attempt.steps[stepIndex].name;
    const moved = finishStep(demo, attempt, stepIndex, at, demo.performer);
    events.push({
      at,
      type: 'procedure_step_changed',
      summary: `Bước ${stepIndex + 1} “${name}” hoàn thành (${total}/${total} đầu việc)${moved ? `; ${moved}` : ''}`,
      detail: { stepName: name, instanceCode: attempt.instanceCode, attempt: attempt.attempt },
    });
  }
  return events;
}

function requireDecisionStep(demo: DemoCase, attempt: DemoAttempt): number {
  const index = currentStepIndex(attempt);
  const template = TEMPLATES[demo.template].steps[index];
  if (index < 0 || !template) throw new DemoRuleError('Hồ sơ không còn bước nào chờ duyệt.', 409);
  if (template.kind === 'work' || attempt.checklist.some((item) => isActive(item) && !item.done)) {
    throw new DemoRuleError('Bước hiện tại là bước thực hiện: cần làm xong các đầu việc trước khi có gì để duyệt hoặc từ chối.', 409);
  }
  return index;
}

/** Người duyệt của bước hiện tại duyệt xong. Bước cuối được duyệt thì hồ sơ hoàn thành. */
export function simulateApprove(demo: DemoCase, at: string): { events: DemoEventDraft[]; completed: boolean } {
  const attempt = requireRunning(demo);
  const index = requireDecisionStep(demo, attempt);
  const name = attempt.steps[index].name;
  const by = labelOf(demo, index);
  const moved = finishStep(demo, attempt, index, at, by);
  attempt.updatedAt = at;
  const events: DemoEventDraft[] = [
    {
      at,
      type: 'procedure_step_changed',
      actorName: by,
      summary: `${by} duyệt bước ${index + 1} “${name}”${moved ? `; ${moved}` : ''}`,
      detail: { stepName: name, instanceCode: attempt.instanceCode, attempt: attempt.attempt },
    },
  ];
  if (index === attempt.steps.length - 1) {
    attempt.status = 'completed';
    events.push({
      at,
      type: 'procedure_completed',
      summary: `Hồ sơ ${attempt.instanceCode} hoàn thành: mọi bước đã xong`,
      detail: { instanceCode: attempt.instanceCode, attempt: attempt.attempt },
    });
    return { events, completed: true };
  }
  return { events, completed: false };
}

/** Người duyệt của bước hiện tại từ chối kèm lý do: hồ sơ dừng, chờ phiếu gửi lại. */
export function simulateReject(demo: DemoCase, at: string, reason: string): DemoEventDraft[] {
  const attempt = requireRunning(demo);
  if (!reason.trim()) throw new DemoRuleError('Vui lòng nhập lý do từ chối.', 400);
  const index = requireDecisionStep(demo, attempt);
  const name = attempt.steps[index].name;
  const by = labelOf(demo, index);
  attempt.steps[index] = { ...attempt.steps[index], status: 'rejected', completedAt: at, completedByName: by };
  attempt.status = 'rejected';
  attempt.rejection = { reason: reason.trim(), byName: by, at, stepName: name };
  attempt.updatedAt = at;
  return [
    {
      at,
      type: 'procedure_rejected',
      actorName: by,
      summary: `${by} từ chối hồ sơ ${attempt.instanceCode} ở bước “${name}”: ${reason.trim()}`,
      detail: { reason: reason.trim(), stepName: name, instanceCode: attempt.instanceCode, attempt: attempt.attempt },
    },
  ];
}

/** Gửi lại sau khi bị từ chối hoặc huỷ: hồ sơ lần mới chạy từ bước đầu, đầu việc làm lại. */
export function resubmitCase(demo: DemoCase, at: string, note: string, who: string, ids: { instanceId: string; instanceCode: string }): DemoEventDraft[] {
  const previous = lastAttempt(demo);
  if (!note.trim()) throw new DemoRuleError('Vui lòng ghi nội dung đã sửa hoặc bổ sung trước khi gửi lại.', 400);
  if (previous.status !== 'rejected' && previous.status !== 'cancelled') {
    throw new DemoRuleError('Hồ sơ Quy trình chưa bị từ chối hoặc huỷ nên không gửi lại được.', 409);
  }
  const attempt = newAttempt(demo, previous.attempt + 1, ids, at);
  demo.attempts.push(attempt);
  return [
    {
      at,
      type: 'resubmitted',
      actorName: who,
      summary: `${who} gửi lại quy trình, lần gửi thứ ${attempt.attempt} (hồ sơ ${attempt.instanceCode})`,
      detail: { note: note.trim(), attempt: attempt.attempt, instanceCode: attempt.instanceCode, previousInstanceCode: previous.instanceCode },
    },
    {
      at,
      type: 'dispatched',
      summary: `Quy trình mở hồ sơ ${attempt.instanceCode}, chờ ${attempt.steps[0].assigneeLabel ?? 'người thực hiện'} ở bước “${attempt.steps[0].name}”`,
      detail: { instanceCode: attempt.instanceCode, attempt: attempt.attempt },
    },
  ];
}
