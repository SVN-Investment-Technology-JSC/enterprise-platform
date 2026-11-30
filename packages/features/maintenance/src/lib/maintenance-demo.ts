/**
 * Dữ liệu mẫu để thử giao diện Bảo trì với số lượng lớn mà KHÔNG ghi gì vào hệ thống.
 *
 * Bật: mở trang Bảo trì kèm `?demo=maintenance` (tắt: `?demo=off`). Chỉ chạy ở bản phát triển (không chạy khi
 * `NODE_ENV === 'production'`). Mọi lời gọi `/api/maintenance/v1/...` được trả từ bộ nhớ trình duyệt; riêng
 * `/workspace` vẫn đọc thật một lần để lấy đúng người đang đăng nhập và quyền, rồi thay lịch và phiếu bằng dữ liệu mẫu.
 *
 * Dữ liệu mẫu sinh theo ĐÚNG quy tắc của module (đọc từ postgres-maintenance-store):
 *  - phiếu định kỳ chỉ sinh khi lịch đã đến hạn (`next_due_at <= now`), nên hạn của phiếu không nằm ở tương lai;
 *    việc sắp đến hạn nằm ở lịch (`nextDueAt`);
 *  - phiếu có quy trình đi `dispatch_pending` rồi `generated` (kèm hồ sơ Quy trình) hoặc `failed` sau tối đa 5 lần
 *    thử (lý do ghi `Đang thử lại (n/5): …`); không có quy trình thì `planned`;
 *  - sự cố: mã `INC-<năm>-<4 ký tự>`, hạn là lúc ghi nhận, ưu tiên mặc định Cao, không có lịch cha;
 *  - phiếu hoàn thành có thời điểm, người đóng và nội dung; đóng rồi không mở lại;
 *  - phiếu gắn quy trình có hồ sơ (các bước, đầu việc) và lịch sử thao tác; chỉ hoàn thành khi hồ sơ hoàn thành (xem
 *    `maintenance-demo-procedure.ts`). Tìm "Mẫu" trong ô tìm để thấy các kịch bản thử sẵn (A đến H).
 * Số lượng cố định, dữ liệu ổn định giữa các lần nạp (cùng một hạt giống).
 */
import type {
  AssignMaintenanceOccurrenceRequest,
  CreateMaintenanceIncidentRequest,
  MaintenanceHistoryPage,
  MaintenanceMatrix,
  MaintenanceMatrixAsset,
  MaintenanceMatrixRow,
  MaintenanceOccurrence,
  MaintenanceSchedule,
  OccurrenceEvent,
  MaintenanceSettingsSnapshot,
  MaintenanceWorkspace,
} from '@enterprise-platform/contracts-maintenance';
import { DEMO_FLAG_KEY } from './demo-flag';
import {
  DemoRuleError,
  asUnbrokenDown,
  lastAttempt,
  newCase,
  progressOf,
  resubmitCase,
  simulateApprove,
  simulateChecklist,
  simulateReject,
  summaryOf,
  withCancelledTask,
  type DemoCase,
  type DemoEventDraft,
  type TemplateKey,
} from './maintenance-demo-procedure';
import { DEFAULT_FREQUENCY_OPTIONS, type IntervalUnit } from './schedule-rules';

const FLAG_KEY = DEMO_FLAG_KEY;
const DAY_MS = 86_400_000;

export function isDemoMode(): boolean {
  if (typeof window === 'undefined' || process.env.NODE_ENV === 'production') return false;
  try {
    const param = new URLSearchParams(window.location.search).get('demo');
    if (param === 'maintenance') window.sessionStorage.setItem(FLAG_KEY, '1');
    if (param === 'off') window.sessionStorage.removeItem(FLAG_KEY);
    return window.sessionStorage.getItem(FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

export function leaveDemoMode(): void {
  try {
    window.sessionStorage.removeItem(FLAG_KEY);
  } catch {
    // Không có sessionStorage: vẫn tải lại trang để bỏ tham số.
  }
  const url = new URL(window.location.href);
  url.searchParams.set('demo', 'off');
  window.location.assign(url.toString());
}

// ---------------------------------------------------------------- Hạt giống ngẫu nhiên cố định

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- Danh mục mẫu

const MEMBERS = [
  ['Bùi Long Quốc Huy', 'u01'],
  ['Nguyễn Văn An', 'u02'],
  ['Trần Thị Bình', 'u03'],
  ['Lê Hoàng Cường', 'u04'],
  ['Phạm Minh Đức', 'u05'],
  ['Võ Thị Hạnh', 'u06'],
  ['Đặng Quốc Khánh', 'u07'],
  ['Hoàng Thu Lan', 'u08'],
  ['Ngô Văn Minh', 'u09'],
] as const;
const memberId = (key: string) => `00000000-0000-4000-8000-0000000000${key.slice(1)}`;

const ASSET_KINDS: readonly { prefix: string; name: string; type: string }[] = [
  { prefix: 'MBA', name: 'Máy biến áp', type: 'Máy biến áp' },
  { prefix: 'TMT', name: 'Tủ trung thế', type: 'Tủ điện' },
  { prefix: 'INV', name: 'Biến tần', type: 'Biến tần' },
  { prefix: 'MPD', name: 'Máy phát điện', type: 'Máy phát' },
  { prefix: 'PCC', name: 'Hệ thống báo cháy', type: 'PCCC' },
  { prefix: 'DHK', name: 'Điều hoà trung tâm', type: 'Điều hoà' },
  { prefix: 'BOM', name: 'Bơm nước', type: 'Bơm' },
  { prefix: 'UPS', name: 'Bộ lưu điện UPS', type: 'UPS' },
];
const UNITS = [
  ['unit-ky-thuat', 'Phòng Kỹ thuật'],
  ['unit-van-hanh', 'Phòng Vận hành'],
  ['unit-nha-may', 'Nhà máy 1'],
];
const PROCEDURES = [
  { definitionId: 'def-bt-dien', code: 'QT-BT-DIEN', name: 'Quy trình bảo trì thiết bị điện', versionNumber: 3, status: 'published' as const },
  { definitionId: 'def-bt-co', code: 'QT-BT-CO', name: 'Quy trình bảo trì thiết bị cơ khí', versionNumber: 2, status: 'published' as const },
  { definitionId: 'def-kt-an-toan', code: 'QT-KT-AT', name: 'Quy trình kiểm tra an toàn định kỳ', versionNumber: 1, status: 'published' as const },
  { definitionId: 'def-cu', code: 'QT-BT-CU', name: 'Quy trình bảo trì (bản cũ)', versionNumber: 1, status: 'archived' as const },
];
const INCIDENT_TITLES = [
  'Phát tiếng ồn bất thường khi vận hành',
  'Báo lỗi quá nhiệt, tự ngắt tải',
  'Rò dầu tại mặt bích đầu vào',
  'Mất kết nối giám sát SCADA',
  'Không khởi động được, đèn báo lỗi nhấp nháy',
  'Rung lắc mạnh ở tốc độ cao',
  'Điện áp ra dao động ngoài ngưỡng',
  'Cảnh báo áp suất thấp liên tục',
  'Nhiệt độ phòng tăng cao, thiết bị tự giảm tải',
  'Phát hiện vết nứt ở giá đỡ',
];
const NOTES = [
  'Đã vệ sinh, siết lại đầu cốt, đo cách điện đạt yêu cầu.',
  'Thay lọc, bôi trơn ổ trục, chạy thử 30 phút ổn định.',
  'Kiểm tra theo biên bản, các thông số trong ngưỡng cho phép.',
  'Đã thay thế linh kiện hỏng, vận hành lại bình thường.',
];
const FAIL_REASONS = [
  'Procedure API trả về 404: Không tìm thấy quy trình.',
  'Procedure API trả về 409: Quy trình chưa được công bố.',
  'Procedure API trả về 403: Không có quyền.',
];

// ---------------------------------------------------------------- Bộ nhớ dữ liệu mẫu

interface DemoSnapshot {
  readonly occurrence: MaintenanceOccurrence;
  readonly demoCase?: DemoCase;
  readonly events: readonly OccurrenceEvent[];
}

interface DemoStore {
  schedules: MaintenanceSchedule[];
  occurrences: MaintenanceOccurrence[];
  assets: MaintenanceMatrixAsset[];
  actor: { id: string; name: string };
  /** Hồ sơ Quy trình mô phỏng theo mã phiếu. */
  cases: Map<string, DemoCase>;
  /** Lịch sử thao tác theo mã phiếu (cũ trước). */
  events: Map<string, OccurrenceEvent[]>;
  /** Ảnh chụp trước mỗi thao tác của phiếu, để "Hoàn tác thao tác trước". */
  undo: Map<string, DemoSnapshot[]>;
  eventSeq: number;
  /** Người xem là quản trị (được đóng tay phiếu khi hồ sơ chưa xong). */
  canOverride: boolean;
}

let store: DemoStore | undefined;

// ---------------------------------------------------------------- Hồ sơ Quy trình mô phỏng và lịch sử thao tác

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

const REJECT_REASONS = [
  'Thiếu biên bản đo cách điện, bổ sung số liệu rồi gửi lại.',
  'Ảnh hiện trường không rõ nhãn thiết bị, chụp lại có thấy số seri.',
  'Chưa ghi thông số chạy thử sau khi siết đầu cốt.',
];

type ScriptOp = { readonly kind: 'checklist' } | { readonly kind: 'approve' } | { readonly kind: 'reject'; readonly reason: string };

/** Thêm các dòng lịch sử (gán mã dòng và mã phiếu). */
function addEvents(data: DemoStore, occurrenceId: string, drafts: readonly DemoEventDraft[]): void {
  const list = data.events.get(occurrenceId) ?? [];
  for (const draft of drafts) {
    data.eventSeq += 1;
    list.push({
      id: `evt-${data.eventSeq}`,
      occurrenceId,
      at: draft.at,
      type: draft.type,
      ...(draft.actorName && { actorName: draft.actorName }),
      summary: draft.summary,
      ...(draft.detail && { detail: draft.detail }),
    });
  }
  data.events.set(occurrenceId, list);
}

/** Các dòng đầu đời của phiếu: tạo, giao người, lỗi gửi Quy trình. */
function baselineDrafts(item: MaintenanceOccurrence): DemoEventDraft[] {
  const created = Date.parse(item.createdAt);
  const drafts: DemoEventDraft[] = [
    {
      at: item.createdAt,
      type: 'created',
      ...(item.createdByName && { actorName: item.createdByName }),
      summary: item.kind === 'incident' ? `${item.createdByName ?? 'Người dùng'} ghi nhận sự cố${item.code ? ` ${item.code}` : ''}` : 'Hệ thống tự sinh phiếu theo lịch bảo trì',
    },
  ];
  if (item.assigneeName) drafts.push({ at: iso(created + MINUTE_MS), type: 'assigned', summary: `Giao phiếu cho ${item.assigneeName}`, detail: { assigneeName: item.assigneeName } });
  if (item.status === 'failed') drafts.push({ at: iso(created + 2 * MINUTE_MS), type: 'dispatch_failed', summary: 'Chưa tạo được phiếu bên Quy trình', detail: { reason: item.failureReason ?? '' } });
  return drafts;
}

/** Đồng bộ phiếu theo hồ sơ sau một thao tác: tóm tắt, tự hoàn thành, mở lại khi bị từ chối. Trả thêm các dòng lịch sử của phiếu. */
function settle(item: MaintenanceOccurrence, demo: DemoCase, at: string): { item: MaintenanceOccurrence; drafts: DemoEventDraft[] } {
  const summary = summaryOf(demo);
  const before = item.procedure?.status;
  let next: MaintenanceOccurrence = { ...item, procedure: summary, procedureInstanceId: summary.instanceId, procedureInstanceCode: summary.instanceCode };
  const drafts: DemoEventDraft[] = [];
  if (summary.status === 'completed' && item.status !== 'completed') {
    next = {
      ...next,
      status: 'completed',
      completedAt: at,
      completedBy: undefined,
      completedByName: 'Hệ thống',
      completionMode: 'procedure',
      completionNote: `Hồ sơ Quy trình ${summary.instanceCode} đã hoàn thành nên phiếu tự hoàn thành.`,
    };
    drafts.push({ at, type: 'completed', summary: `Phiếu tự hoàn thành vì hồ sơ ${summary.instanceCode} đã hoàn thành`, detail: { mode: 'procedure', instanceCode: summary.instanceCode } });
  } else if ((summary.status === 'rejected' || summary.status === 'cancelled') && item.status !== 'completed') {
    next = { ...next, status: 'in_progress' };
    if (before === 'running') {
      drafts.push({ at, type: 'reopened', summary: `Phiếu mở lại: hồ sơ ${summary.instanceCode} bị từ chối, chờ người bảo trì sửa và gửi lại`, detail: { instanceCode: summary.instanceCode, attempt: summary.attempt } });
    }
  } else if (summary.status === 'running' && item.status === 'in_progress' && before && before !== 'running') {
    next = { ...next, status: 'generated' };
  }
  return { item: next, drafts };
}

function runOp(demo: DemoCase, op: ScriptOp, at: string): DemoEventDraft[] {
  if (op.kind === 'checklist') return simulateChecklist(demo, at);
  if (op.kind === 'approve') return simulateApprove(demo, at).events;
  return simulateReject(demo, at, op.reason);
}

/** Gắn hồ sơ mẫu vào phiếu và chạy kịch bản `script` (thao tác kèm thời điểm), ghi lịch sử. Trả phiếu đã đồng bộ. */
function seedCase(
  data: DemoStore,
  item: MaintenanceOccurrence,
  template: TemplateKey,
  script: readonly { readonly op: ScriptOp; readonly at: number }[],
  flags?: { projectionOnly?: boolean; stepsEstimated?: boolean; cancelledTask?: boolean; unbrokenDown?: boolean },
): MaintenanceOccurrence {
  const created = Date.parse(item.createdAt);
  const ids = { instanceId: item.procedureInstanceId as string, instanceCode: item.procedureInstanceCode as string };
  const demo = newCase(template, item.assigneeName ?? data.actor.name, ids, iso(created + 2 * MINUTE_MS));
  if (flags?.cancelledTask) withCancelledTask(lastAttempt(demo), demo.performer, iso(created + 2 * MINUTE_MS));
  if (flags?.unbrokenDown) asUnbrokenDown(lastAttempt(demo));
  data.cases.set(item.id, demo);
  addEvents(data, item.id, [
    ...baselineDrafts(item),
    { at: iso(created + 2 * MINUTE_MS), type: 'dispatched', summary: `Đã gửi sang Quy trình, mở hồ sơ ${ids.instanceCode} (lần gửi thứ 1)`, detail: { instanceCode: ids.instanceCode, attempt: 1 } },
  ]);
  let current: MaintenanceOccurrence = { ...item, procedure: summaryOf(demo) };
  for (const step of script) {
    const at = iso(step.at);
    addEvents(data, item.id, runOp(demo, step.op, at));
    const settled = settle(current, demo, at);
    addEvents(data, item.id, settled.drafts);
    current = settled.item;
  }
  if (flags?.projectionOnly) demo.projectionOnly = true;
  if (flags?.stepsEstimated) demo.stepsEstimated = true;
  return current;
}

/** `count` thời điểm rải đều từ `start` đến `end` (gồm cả hai đầu khi count > 1). */
function spread(start: number, end: number, count: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [end];
  return Array.from({ length: count }, (_, index) => Math.round(start + ((end - start) * index) / (count - 1)));
}

/** Phiếu ngẫu nhiên có hồ sơ: đã hoàn thành thì đủ bước; còn mở thì ở một điểm bất kỳ (một ít bị từ chối). */
function seedRandom(data: DemoStore, item: MaintenanceOccurrence, rand: () => number, now: Date): MaintenanceOccurrence {
  const template: TemplateKey = rand() < 0.8 ? 'field' : 'approval';
  const created = Date.parse(item.createdAt);
  const checklist = template === 'field' ? 4 : 0;
  const stepCount = template === 'field' ? 3 : 2;
  if (item.status === 'completed') {
    const completedAt = Math.max(Date.parse(item.completedAt ?? item.createdAt), created + 3 * HOUR_MS);
    const ops: ScriptOp[] = [...Array.from({ length: checklist }, (): ScriptOp => ({ kind: 'checklist' })), ...Array.from({ length: template === 'field' ? stepCount - 1 : stepCount }, (): ScriptOp => ({ kind: 'approve' }))];
    const times = spread(created + 30 * MINUTE_MS, completedAt, ops.length);
    // Chạy lại từ phiếu còn mở để hồ sơ hoàn thành thì phiếu TỰ hoàn thành (đúng như máy chủ).
    const reopened: MaintenanceOccurrence = { ...item, status: 'generated', completedAt: undefined, completedBy: undefined, completedByName: undefined, completionNote: undefined };
    return seedCase(data, reopened, template, ops.map((op, index) => ({ op, at: times[index] })));
  }
  const roll = rand();
  const ops: ScriptOp[] = [];
  if (template === 'field') {
    const done = Math.floor(rand() * 5);
    for (let index = 0; index < done; index += 1) ops.push({ kind: 'checklist' });
    if (done === 4 && roll < 0.4) ops.push({ kind: 'approve' });
    else if (done === 4 && roll < 0.5) ops.push({ kind: 'reject', reason: REJECT_REASONS[Math.floor(rand() * REJECT_REASONS.length)] });
  } else if (roll < 0.35) ops.push({ kind: 'approve' });
  else if (roll < 0.45) ops.push({ kind: 'reject', reason: REJECT_REASONS[Math.floor(rand() * REJECT_REASONS.length)] });
  const end = Math.min(now.getTime(), created + ops.length * 6 * HOUR_MS + HOUR_MS);
  const times = spread(created + 30 * MINUTE_MS, Math.max(end, created + 30 * MINUTE_MS), ops.length);
  return seedCase(data, item, template, ops.map((op, index) => ({ op, at: times[index] })));
}

/**
 * Các kịch bản thử sẵn (tên bắt đầu bằng "Mẫu A" đến "Mẫu H", tìm "Mẫu" trong ô tìm): đủ các tình huống của luồng
 * phiếu gắn quy trình để thử bằng mắt từ đầu đến cuối.
 */
function seedScenarios(data: DemoStore, now: Date): void {
  const nowMs = now.getTime();
  const schedules = data.schedules.filter((schedule) => schedule.status === 'active');
  const hours = (count: number) => count * HOUR_MS;
  let nextSchedule = 0;
  const base = (letter: string, code: string, patch: Pick<MaintenanceOccurrence, 'title' | 'dueAt' | 'priority'> & Partial<MaintenanceOccurrence>): MaintenanceOccurrence => {
    const schedule = schedules[nextSchedule];
    nextSchedule += 1;
    const asset = data.assets.find((entry) => entry.code === schedule.assetCode);
    return {
      id: `demo-mau-${letter}`,
      kind: 'preventive',
      scheduleId: schedule.id,
      scheduleTitle: schedule.title,
      assetCode: schedule.assetCode,
      assetName: asset?.name,
      status: 'generated',
      assigneeId: data.actor.id,
      assigneeName: data.actor.name,
      createdAt: patch.dueAt,
      procedureInstanceId: `demo-mau-${letter}-pr`,
      procedureInstanceCode: code,
      ...patch,
    };
  };
  const cl: ScriptOp = { kind: 'checklist' };
  const approve: ScriptOp = { kind: 'approve' };
  const push = (item: MaintenanceOccurrence) => data.occurrences.push(item);

  // A: hồ sơ 3 bước, đang ở bước thực hiện; 1/4 đầu việc xong, nhiều người, có một việc đã huỷ. Thử: bấm Hoàn thành (bị chặn), mô phỏng làm tiếp.
  const dueA = nowMs - hours(30);
  push(
    seedCase(data, base('a', 'PR-2026-0101', { title: 'Mẫu A: Hồ sơ 3 bước, đang làm đầu việc (1/4)', dueAt: iso(dueA), priority: 'High' }), 'field', [{ op: cl, at: nowMs - hours(3) }], {
      cancelledTask: true,
    }),
  );

  // B: xong đầu việc, đang chờ quản lý xác nhận.
  const dueB = nowMs - hours(26);
  push(seedCase(data, base('b', 'PR-2026-0102', { title: 'Mẫu B: Xong đầu việc, chờ quản lý xác nhận', dueAt: iso(dueB), priority: 'Normal' }), 'field', [cl, cl, cl, cl].map((op, index) => ({ op, at: nowMs - hours(9 - index) }))));

  // C: hồ sơ bị giám đốc từ chối ở bước 3 (lần gửi 1), sẵn sàng bấm Gửi lại.
  const dueC = nowMs - hours(96);
  push(
    seedCase(data, base('c', 'PR-2026-0103', { title: 'Mẫu C: Hồ sơ bị từ chối, sẵn sàng gửi lại', dueAt: iso(dueC), priority: 'High' }), 'field', [
      ...[cl, cl, cl, cl].map((op, index) => ({ op, at: nowMs - hours(84 - index * 2) })),
      { op: approve, at: nowMs - hours(50) },
      { op: { kind: 'reject', reason: 'Biên bản đo cách điện thiếu số liệu pha C và chưa đính kèm ảnh nhiệt. Bổ sung rồi gửi lại để duyệt.' } as ScriptOp, at: nowMs - hours(27) },
    ]),
  );

  // D: đã hoàn thành do hồ sơ (completionMode 'procedure'), lịch sử đủ từng bước.
  const dueD = nowMs - hours(150);
  push(
    seedCase(data, base('d', 'PR-2026-0104', { title: 'Mẫu D: Đã hoàn thành do hồ sơ Quy trình xong', dueAt: iso(dueD), priority: 'Normal' }), 'field', [
      ...[cl, cl, cl, cl].map((op, index) => ({ op, at: nowMs - hours(140 - index * 3) })),
      { op: approve, at: nowMs - hours(110) },
      { op: approve, at: nowMs - hours(86) },
    ]),
  );

  // E: quy trình chỉ có bước duyệt, không có đầu việc cho thiết bị.
  push(seedCase(data, base('e', 'PR-2026-0105', { title: 'Mẫu E: Quy trình chỉ có bước duyệt, không đầu việc', dueAt: iso(nowMs - hours(5)), priority: 'Normal' }), 'approval', []));

  // F: sự cố không gắn quy trình: đóng tay được như trước.
  const createdF = nowMs - hours(6);
  const incident: MaintenanceOccurrence = {
    id: 'demo-mau-f',
    kind: 'incident',
    code: `INC-${now.getFullYear()}-F0F0`,
    title: 'Mẫu F: Sự cố không gắn quy trình, đóng tay được',
    description: 'Sự cố ghi nhận tại hiện trường, chưa chọn quy trình nên người bảo trì tự ghi nội dung và hoàn thành.',
    assetCode: data.assets[2].code,
    assetName: data.assets[2].name,
    dueAt: iso(createdF),
    priority: 'High',
    status: 'in_progress',
    assigneeId: data.actor.id,
    assigneeName: data.actor.name,
    createdBy: data.actor.id,
    createdByName: data.actor.name,
    createdAt: iso(createdF),
  };
  addEvents(data, incident.id, baselineDrafts(incident));
  push(incident);

  // G: Quy trình không trả lời: chỉ có bản đã lưu lần cuối, số bước ước lượng.
  push(
    seedCase(data, base('g', 'PR-2026-0107', { title: 'Mẫu G: Quy trình chưa trả lời, hiện bản lưu lần cuối', dueAt: iso(nowMs - hours(50)), priority: 'Low' }), 'field', [cl, cl].map((op, index) => ({ op, at: nowMs - hours(40 - index) })), {
      projectionOnly: true,
      stepsEstimated: true,
    }),
  );

  // H: thiết bị có 4 đầu việc mẫu nhưng người phụ trách bước thực hiện chưa "Lưu phân rã": chưa có đầu việc nào để giao.
  push(
    seedCase(data, base('h', 'PR-2026-0108', { title: 'Mẫu H: Chưa phân rã đầu việc (4 việc mẫu)', dueAt: iso(nowMs - hours(8)), priority: 'Normal' }), 'field', [], {
      unbrokenDown: true,
    }),
  );
}

/** Gắn hồ sơ mới vào phiếu vừa có mã hồ sơ (sự cố ghi nhận kèm quy trình, gửi lại phiếu bị lỗi): chưa ai làm gì. */
function attachFreshCase(data: DemoStore, item: MaintenanceOccurrence, at: Date): MaintenanceOccurrence {
  const ids = { instanceId: item.procedureInstanceId as string, instanceCode: item.procedureInstanceCode as string };
  const demo = newCase('field', item.assigneeName ?? data.actor.name, ids, at.toISOString());
  data.cases.set(item.id, demo);
  addEvents(data, item.id, [
    ...(data.events.has(item.id) ? [] : baselineDrafts(item)),
    { at: at.toISOString(), type: 'dispatched', summary: `Đã gửi sang Quy trình, mở hồ sơ ${ids.instanceCode} (lần gửi thứ 1)`, detail: { instanceCode: ids.instanceCode, attempt: 1 } },
  ]);
  return { ...item, procedure: summaryOf(demo) };
}

/** Lùi một chu kỳ (cùng cách tính UTC với máy chủ nhưng theo chiều ngược lại). */
function backOneCycle(date: Date, unit: IntervalUnit, count: number): Date {
  const previous = new Date(date);
  if (unit === 'day') previous.setUTCDate(previous.getUTCDate() - count);
  else if (unit === 'week') previous.setUTCDate(previous.getUTCDate() - count * 7);
  else if (unit === 'year') previous.setUTCFullYear(previous.getUTCFullYear() - count);
  else previous.setUTCMonth(previous.getUTCMonth() - count);
  return previous;
}

const isoAt = (base: Date, days: number, hour = 8) => new Date(base.getFullYear(), base.getMonth(), base.getDate() + days, hour, 0, 0).toISOString();

function build(actor: { id: string; name: string }, now: Date): DemoStore {
  const rand = mulberry32(20261129);
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(rand() * list.length)];
  const chance = (p: number) => rand() < p;
  let seq = 0;
  const uuid = () => {
    seq += 1;
    const hex = (seq * 2654435761 >>> 0).toString(16).padStart(8, '0');
    return `${hex}-0000-4000-8000-${String(seq).padStart(12, '0')}`;
  };
  const people = [{ id: actor.id, name: actor.name }, ...MEMBERS.map(([name, key]) => ({ id: memberId(key), name }))];

  // Thiết bị: 36 thiết bị, kèm thiết bị thật đang có trên hệ thống để so với màn thật.
  const assets: MaintenanceMatrixAsset[] = [
    { code: 'AST-FIMER-PVS100-01', name: 'Biến tần Fimer PVS-100 số 1', type: 'Biến tần', orgUnitId: 'unit-nha-may', taskCount: 6 },
  ];
  for (let index = 1; assets.length < 36; index += 1) {
    const kind = ASSET_KINDS[index % ASSET_KINDS.length];
    const unit = pick(UNITS);
    assets.push({
      code: `${kind.prefix}-${String(Math.ceil(index / ASSET_KINDS.length)).padStart(2, '0')}-${String(100 + index)}`,
      name: `${kind.name} số ${Math.ceil(index / ASSET_KINDS.length)} (${unit[1]})`,
      type: kind.type,
      orgUnitId: unit[0],
      taskCount: chance(0.9) ? 3 + Math.floor(rand() * 6) : 0,
    });
  }

  const schedules: MaintenanceSchedule[] = [];
  const occurrences: MaintenanceOccurrence[] = [];
  const freqOf = new Map(DEFAULT_FREQUENCY_OPTIONS.map((option) => [option.code, option]));
  const published = PROCEDURES.filter((procedure) => procedure.status === 'published');

  assets.forEach((asset, assetIndex) => {
    if (assetIndex % 6 === 5) return; // một phần thiết bị chưa vào kế hoạch
    const codes = (['month', 'quarter', 'year', 'week'] as const).filter((_, order) => order === 0 || chance(order === 1 ? 0.6 : order === 2 ? 0.4 : 0.15));
    const owner = pick(people);
    const procedure = chance(0.88) ? pick(published) : undefined;
    for (const code of codes) {
      const option = freqOf.get(code);
      if (!option) continue;
      const roll = rand();
      const status = roll < 0.82 ? 'active' : roll < 0.92 ? 'paused' : 'draft';
      const startDate = isoAt(now, -(120 + Math.floor(rand() * 200))).slice(0, 10);
      // Hạn kế tiếp rải trong 14 ngày quanh hôm nay (đã đến hạn thì module sinh phiếu và đẩy hạn sang kỳ sau).
      const nextDue = new Date(now.getFullYear(), now.getMonth(), now.getDate() + Math.floor(rand() * 20) + 1, 8, 0, 0);
      const scheduleId = uuid();
      const brokenProcedure = status === 'paused' && chance(0.5);
      schedules.push({
        id: scheduleId,
        code: `SCH-${String(schedules.length + 1).padStart(4, '0')}`,
        // Tên lịch do ma trận đặt giống nhau cho mọi tần suất của thiết bị: giao diện phải tự phân biệt bằng tần suất.
        title: `Bảo trì ${asset.code}`,
        assetCode: asset.code,
        ...(procedure && { procedureDefinitionId: brokenProcedure ? 'def-cu' : procedure.definitionId, procedureDefinitionCode: brokenProcedure ? 'QT-BT-CU' : procedure.code, procedureDefinitionName: brokenProcedure ? 'Quy trình bảo trì (bản cũ)' : procedure.name }),
        frequency: code,
        priority: chance(0.2) ? 'High' : chance(0.15) ? 'Low' : 'Normal',
        status,
        ...(status === 'paused' && { pausedReason: brokenProcedure ? ('PROCEDURE_DEFINITION_UNAVAILABLE' as const) : ('MANUAL' as const) }),
        startDate,
        timezone: 'Asia/Ho_Chi_Minh',
        ...(status !== 'draft' && { nextDueAt: nextDue.toISOString() }),
        ...(owner && { assigneeId: owner.id, assigneeName: owner.name }),
        createdAt: isoAt(now, -300),
        updatedAt: isoAt(now, -3),
      });

      if (status === 'draft') continue;
      // Lịch sử: lùi từng chu kỳ từ hạn kế tiếp. Chu kỳ gần nhất đã qua hạn nên module đã sinh phiếu.
      let due = nextDue;
      const count = code === 'week' ? 8 : code === 'month' ? 7 : code === 'quarter' ? 4 : 2;
      for (let step = 0; step < count; step += 1) {
        due = backOneCycle(due, option.intervalUnit, option.intervalCount);
        if (due.getTime() > now.getTime()) continue; // chưa đến hạn thì chưa có phiếu
        const dueAt = due.toISOString();
        const base = {
          id: uuid(),
          kind: 'preventive' as const,
          scheduleId,
          scheduleTitle: `Bảo trì ${asset.code}`,
          title: `Bảo trì ${asset.code}`,
          assetCode: asset.code,
          assetName: asset.name,
          dueAt,
          priority: schedules[schedules.length - 1].priority,
          ...(owner && { assigneeId: owner.id, assigneeName: owner.name }),
          createdAt: dueAt,
        };
        const instance = { procedureInstanceId: uuid(), procedureInstanceCode: `PR-2026-${String(1000 + seq)}` };
        const open = step === 0 && status === 'active' && chance(0.55);
        if (!open) {
          const lateDays = chance(0.78) ? -Math.floor(rand() * 2) : 1 + Math.floor(rand() * 6);
          const doneAt = new Date(due.getTime() + lateDays * DAY_MS + 3 * 3_600_000);
          const doer = pick(people);
          occurrences.push({ ...base, ...(procedure && instance), status: 'completed', completedAt: doneAt.toISOString(), completedBy: doer.id, completedByName: doer.name, completionNote: pick(NOTES) });
          continue;
        }
        // Phiếu còn mở: phần lớn đã có hồ sơ Quy trình, một phần lỗi hoặc đang thử lại, không quy trình thì 'planned'.
        if (!procedure) occurrences.push({ ...base, status: 'planned' });
        else {
          const kind = rand();
          if (kind < 0.7) occurrences.push({ ...base, ...instance, status: chance(0.3) ? 'in_progress' : 'generated' });
          else if (kind < 0.88) occurrences.push({ ...base, status: 'failed', failureReason: pick(FAIL_REASONS) });
          else occurrences.push({ ...base, status: 'dispatch_pending', failureReason: `Đang thử lại (${1 + Math.floor(rand() * 4)}/5): fetch failed` });
        }
      }
    }
  });

  // Sự cố: 30 sự cố rải trong 60 ngày, hạn là lúc ghi nhận.
  for (let index = 0; index < 30; index += 1) {
    const asset = pick(assets);
    const created = new Date(now.getTime() - Math.floor(rand() * 60 * DAY_MS) - Math.floor(rand() * 8) * 3_600_000);
    const owner = chance(0.85) ? pick(people) : undefined;
    const reporter = pick(people);
    const done = chance(0.55);
    const withProcedure = chance(0.75);
    const code = `INC-${now.getFullYear()}-${uuid().slice(0, 4).toUpperCase()}`;
    const base = {
      id: uuid(),
      kind: 'incident' as const,
      code,
      title: `${asset.name.split(' số')[0]}: ${pick(INCIDENT_TITLES).toLowerCase()}`.replace(/^./, (c) => c.toUpperCase()),
      description: 'Ghi nhận tại hiện trường, cần kiểm tra và xử lý sớm.',
      assetCode: asset.code,
      assetName: asset.name,
      dueAt: created.toISOString(),
      priority: chance(0.7) ? ('High' as const) : chance(0.8) ? ('Normal' as const) : ('Low' as const),
      ...(owner && { assigneeId: owner.id, assigneeName: owner.name }),
      createdBy: reporter.id,
      createdByName: reporter.name,
      createdAt: created.toISOString(),
    };
    const instance = { procedureInstanceId: uuid(), procedureInstanceCode: `PR-2026-${String(2000 + index)}` };
    if (done) {
      const doer = pick(people);
      occurrences.push({ ...base, ...(withProcedure && instance), status: 'completed', completedAt: new Date(created.getTime() + (1 + Math.floor(rand() * 48)) * 3_600_000).toISOString(), completedBy: doer.id, completedByName: doer.name, completionNote: pick(NOTES) });
    } else if (!withProcedure) occurrences.push({ ...base, status: 'in_progress' });
    else if (chance(0.7)) occurrences.push({ ...base, ...instance, status: 'generated' });
    else if (chance(0.6)) occurrences.push({ ...base, status: 'failed', failureReason: pick(FAIL_REASONS) });
    else occurrences.push({ ...base, status: 'dispatch_pending', failureReason: 'Đang thử lại (3/5): fetch failed' });
  }

  const data: DemoStore = { schedules, occurrences, assets, actor, cases: new Map(), events: new Map(), undo: new Map(), eventSeq: 0, canOverride: true };
  // Hồ sơ Quy trình cho phiếu có quy trình: dùng dòng ngẫu nhiên riêng để không đổi dữ liệu nền ở trên.
  const rand2 = mulberry32(5150);
  data.occurrences = occurrences.map((item) => {
    if (item.procedureInstanceId) return seedRandom(data, item, rand2, now);
    return item.status === 'completed' ? { ...item, completionMode: 'manual' as const } : item;
  });
  seedScenarios(data, now);
  data.occurrences.sort((left, right) => right.dueAt.localeCompare(left.dueAt) || left.id.localeCompare(right.id));
  return data;
}

// ---------------------------------------------------------------- Trả lời các lời gọi API

const fail = (message: string, status?: number, code?: string) => (status ? Object.assign(new Error(message), { status, ...(code && { code }) }) : new Error(message));

/** Chạy một thao tác của mô phỏng; lỗi nghiệp vụ đổi thành lỗi HTTP như máy chủ. */
function guard<T>(action: () => T): T {
  try {
    return action();
  } catch (cause) {
    if (cause instanceof DemoRuleError) throw fail(cause.message, cause.status, cause.code);
    throw cause;
  }
}

/** Lịch sử thao tác của phiếu; phiếu chưa có thì dựng các dòng đầu đời (tạo, giao người, hoàn thành) rồi nhớ lại. */
function eventsOf(data: DemoStore, item: MaintenanceOccurrence): OccurrenceEvent[] {
  if (!data.events.has(item.id)) {
    addEvents(data, item.id, baselineDrafts(item));
    if (item.status === 'completed' && item.completedAt) {
      addEvents(data, item.id, [
        {
          at: item.completedAt,
          type: 'completed',
          ...(item.completedByName && { actorName: item.completedByName }),
          summary: `${item.completedByName ?? 'Người dùng'} hoàn thành phiếu`,
          detail: { mode: item.completionMode ?? 'manual', ...(item.completionNote && { note: item.completionNote }) },
        },
      ]);
    }
  }
  return data.events.get(item.id) ?? [];
}

/** Ảnh chụp trước một thao tác để "Hoàn tác thao tác trước". */
function remember(data: DemoStore, item: MaintenanceOccurrence): void {
  const stack = data.undo.get(item.id) ?? [];
  const demo = data.cases.get(item.id);
  stack.push({
    occurrence: JSON.parse(JSON.stringify(item)) as MaintenanceOccurrence,
    ...(demo && { demoCase: JSON.parse(JSON.stringify(demo)) as DemoCase }),
    events: JSON.parse(JSON.stringify(eventsOf(data, item))) as OccurrenceEvent[],
  });
  if (stack.length > 30) stack.shift();
  data.undo.set(item.id, stack);
}

function replaceOccurrence(data: DemoStore, next: MaintenanceOccurrence): MaintenanceOccurrence {
  const index = data.occurrences.findIndex((entry) => entry.id === next.id);
  if (index >= 0) data.occurrences[index] = next;
  return next;
}

function findOccurrence(data: DemoStore, id: string): MaintenanceOccurrence {
  const found = data.occurrences.find((entry) => entry.id === id);
  if (!found) throw fail('Không tìm thấy phiếu bảo trì.', 404);
  return found;
}

/** `POST /__demo/occurrences/:id/simulate`: Quy trình mô phỏng làm việc trên phiếu (đầu việc, duyệt, từ chối, hoàn tác). */
function simulate(data: DemoStore, id: string, body: { action?: string; reason?: string }): MaintenanceOccurrence {
  const item = findOccurrence(data, id);
  const now = new Date().toISOString();
  if (body.action === 'undo') {
    const snapshot = data.undo.get(id)?.pop();
    if (!snapshot) throw fail('Không còn thao tác nào để hoàn tác.', 409);
    if (snapshot.demoCase) data.cases.set(id, snapshot.demoCase);
    data.events.set(id, [...snapshot.events]);
    return replaceOccurrence(data, snapshot.occurrence);
  }
  const demo = data.cases.get(id);
  if (!demo) throw fail('Phiếu này không gắn quy trình nên không có gì để mô phỏng.', 409);
  if (item.status === 'completed') throw fail('Phiếu đã hoàn thành, không mô phỏng thêm được.', 409);
  remember(data, item);
  try {
    let drafts: DemoEventDraft[];
    if (body.action === 'checklist') drafts = guard(() => simulateChecklist(demo, now));
    else if (body.action === 'approve') drafts = guard(() => simulateApprove(demo, now).events);
    else if (body.action === 'reject') drafts = guard(() => simulateReject(demo, now, body.reason ?? ''));
    else throw fail('Thao tác mô phỏng không hợp lệ.', 400);
    eventsOf(data, item);
    addEvents(data, id, drafts);
    const settled = settle(item, demo, now);
    addEvents(data, id, settled.drafts);
    return replaceOccurrence(data, settled.item);
  } catch (cause) {
    // Thao tác không xảy ra thì bỏ ảnh chụp vừa lưu.
    data.undo.get(id)?.pop();
    throw cause;
  }
}

/** `POST occurrences/:id/resubmit`: gửi lại quy trình cho phiếu bị từ chối: hồ sơ lần mới, đầu việc làm lại. */
function resubmit(data: DemoStore, id: string, body: { note?: string }): MaintenanceOccurrence {
  const item = findOccurrence(data, id);
  const demo = data.cases.get(id);
  if (!demo) throw fail('Phiếu này không gắn quy trình nên không gửi lại được.', 409);
  if (item.status === 'completed') throw fail('Phiếu đã hoàn thành, không gửi lại được.', 409);
  const now = new Date();
  const attempt = lastAttempt(demo).attempt + 1;
  const ids = { instanceId: `${id}-pr-${attempt}`, instanceCode: `PR-2026-${String(5000 + data.eventSeq)}` };
  remember(data, item);
  try {
    const drafts = guard(() => resubmitCase(demo, now.toISOString(), body.note ?? '', data.actor.name, ids));
    eventsOf(data, item);
    addEvents(data, id, drafts);
    return replaceOccurrence(data, settle(item, demo, now.toISOString()).item);
  } catch (cause) {
    data.undo.get(id)?.pop();
    throw cause;
  }
}

/** `POST occurrences/:id/complete`: phiếu gắn quy trình chỉ hoàn thành khi hồ sơ xong; quản trị đóng tay phải ghi lý do. */
function completeOccurrence(data: DemoStore, id: string, body: { note?: string; override?: boolean }): MaintenanceOccurrence {
  const item = findOccurrence(data, id);
  if (item.status === 'completed') return item;
  const now = new Date().toISOString();
  const note = body.note?.trim() ?? '';
  const blocked = item.procedure !== undefined && item.procedure.status !== 'completed';
  if (blocked && !body.override) {
    eventsOf(data, item);
    addEvents(data, id, [
      {
        at: now,
        type: 'completion_blocked',
        actorName: data.actor.name,
        summary: `${data.actor.name} thử hoàn thành tay nhưng hồ sơ ${item.procedure?.instanceCode} chưa xong${item.procedure?.currentStepName ? ` (đang ở bước “${item.procedure.currentStepName}”)` : ''}`,
        detail: { instanceCode: item.procedure?.instanceCode ?? '', ...(item.procedure?.currentStepName && { stepName: item.procedure.currentStepName }) },
      },
    ]);
    throw fail('Phiếu gắn quy trình chỉ hoàn thành khi hồ sơ Quy trình hoàn thành.', 409, 'PROCEDURE_NOT_COMPLETED');
  }
  if (blocked) {
    if (!data.canOverride) throw fail('Chỉ quản trị mới đóng tay được phiếu khi hồ sơ Quy trình chưa hoàn thành.', 403);
    if (!note) throw fail('Đóng tay phiếu phải ghi lý do.', 400);
  } else if (!note) {
    throw fail('Vui lòng ghi nội dung thực hiện.', 400);
  }
  remember(data, item);
  eventsOf(data, item);
  const mode = blocked ? 'override' : item.procedure?.status === 'completed' ? 'procedure' : 'manual';
  addEvents(data, id, [
    {
      at: now,
      type: 'completed',
      actorName: data.actor.name,
      summary: blocked ? `${data.actor.name} đóng tay phiếu khi hồ sơ ${item.procedure?.instanceCode} chưa xong: ${note}` : `${data.actor.name} hoàn thành phiếu`,
      detail: { mode, [blocked ? 'reason' : 'note']: note },
    },
  ]);
  return replaceOccurrence(data, { ...item, status: 'completed', completedAt: now, completedBy: data.actor.id, completedByName: data.actor.name, completionNote: note, completionMode: mode });
}

/** Giống máy chủ: thời điểm xảy ra sự cố không ở tương lai (cho lệch đồng hồ 1 phút) và không quá 90 ngày. */
const MAX_BACKDATE_MS = 90 * DAY_MS;

let incidentSeq = 0;

function createIncident(data: DemoStore, input: CreateMaintenanceIncidentRequest, now = new Date()): MaintenanceOccurrence {
  const asset = data.assets.find((item) => item.code === input.assetCode);
  if (!asset) throw fail(`Không tìm thấy thiết bị “${input.assetCode}” trong Kho.`, 404);
  if (!input.title?.trim()) throw fail('Vui lòng nhập tiêu đề sự cố.', 400);
  let occurred = now;
  if (input.occurredAt) {
    occurred = new Date(input.occurredAt);
    if (Number.isNaN(occurred.getTime())) throw fail('Thời điểm xảy ra sự cố không hợp lệ.', 400);
    if (occurred.getTime() > now.getTime() + 60_000) throw fail('Thời điểm xảy ra sự cố không được ở tương lai.', 400);
    if (occurred.getTime() < now.getTime() - MAX_BACKDATE_MS) throw fail('Chỉ ghi nhận sự cố xảy ra trong 90 ngày gần đây.', 400);
  }
  incidentSeq += 1;
  const withProcedure = Boolean(input.procedureDefinitionId);
  const member = input.assigneeId ? { assigneeId: input.assigneeId, assigneeName: input.assigneeName } : {};
  const created: MaintenanceOccurrence = {
    id: `demo-incident-${now.getTime()}-${incidentSeq}`,
    kind: 'incident',
    code: `INC-${now.getFullYear()}-${(incidentSeq * 2654435761 >>> 0).toString(16).slice(0, 4).toUpperCase().padStart(4, '0')}`,
    title: input.title.trim(),
    ...(input.description && { description: input.description }),
    assetCode: asset.code,
    assetName: asset.name,
    dueAt: occurred.toISOString(),
    priority: input.priority ?? 'High',
    ...member,
    status: withProcedure ? 'generated' : 'in_progress',
    ...(withProcedure && { procedureInstanceId: `demo-qt-${incidentSeq}`, procedureInstanceCode: `PR-2026-${String(3000 + incidentSeq)}` }),
    createdBy: data.actor.id,
    createdByName: data.actor.name,
    createdAt: now.toISOString(),
  };
  data.occurrences.push(withProcedure ? attachFreshCase(data, created, now) : created);
  if (!withProcedure) addEvents(data, created.id, baselineDrafts(created));
  data.occurrences.sort((left, right) => right.dueAt.localeCompare(left.dueAt) || left.id.localeCompare(right.id));
  return data.occurrences.find((item) => item.id === created.id) ?? created;
}
const READ_ONLY = 'Đang xem dữ liệu mẫu: thao tác này không được lưu.';

function metrics(data: DemoStore): MaintenanceWorkspace['metrics'] {
  const open = data.occurrences.filter((item) => item.status !== 'completed');
  return {
    activeSchedules: data.schedules.filter((item) => item.status === 'active').length,
    upcomingOccurrences: data.schedules.filter((item) => item.status === 'active' && item.nextDueAt).length,
    generatedOccurrences: open.filter((item) => item.status === 'generated').length,
    completedOccurrences: data.occurrences.length - open.length,
    openIncidents: open.filter((item) => item.kind === 'incident').length,
  };
}

function matrixOf(data: DemoStore): MaintenanceMatrix {
  const rows: MaintenanceMatrixRow[] = [];
  const available: MaintenanceMatrixAsset[] = [];
  for (const asset of data.assets) {
    const own = data.schedules.filter((schedule) => schedule.assetCode === asset.code);
    if (own.length === 0) {
      available.push(asset);
      continue;
    }
    const cells: Record<string, { scheduleId: string; status: MaintenanceSchedule['status']; nextDueAt?: string }> = {};
    for (const schedule of own) if (schedule.status !== 'draft') cells[schedule.frequency] = { scheduleId: schedule.id, status: schedule.status, nextDueAt: schedule.nextDueAt };
    const broken = own.find((schedule) => schedule.pausedReason === 'PROCEDURE_DEFINITION_UNAVAILABLE');
    rows.push({
      asset,
      assigneeId: own[0].assigneeId,
      assigneeName: own[0].assigneeName,
      ...(broken && { pausedReason: 'PROCEDURE_DEFINITION_UNAVAILABLE' as const }),
      cells,
      procedureDefinitionId: own[0].procedureDefinitionId,
      priority: own[0].priority,
    });
  }
  return { availableAssets: available, rows, procedureCatalog: PROCEDURES.map((procedure) => ({ ...procedure, synchronizedAt: isoAt(new Date(), -2) })), assetDirectoryAvailable: true };
}

function historyOf(data: DemoStore, query: URLSearchParams): MaintenanceHistoryPage {
  const limit = Math.min(Number(query.get('limit')) || 50, 200);
  const from = query.get('from');
  const to = query.get('to');
  // Tìm ở "máy chủ": tiêu đề, mã sự cố, mã thiết bị, mã hồ sơ Quy trình, người phụ trách; không phân biệt hoa thường.
  const q = (query.get('q') ?? '').trim().toLowerCase();
  const matchesText = (item: MaintenanceOccurrence) =>
    !q || [item.title, item.code, item.assetCode, item.procedureInstanceCode, item.assigneeName].some((field) => field?.toLowerCase().includes(q));
  const filtered = data.occurrences.filter(
    (item) =>
      matchesText(item) &&
      (!query.get('assetCode') || item.assetCode === query.get('assetCode')) &&
      (!query.get('kind') || item.kind === query.get('kind')) &&
      (!query.get('status') || item.status === query.get('status')) &&
      (!from || item.dueAt.slice(0, 10) >= from) &&
      (!to || item.dueAt.slice(0, 10) <= to),
  );
  const cursor = query.get('cursor');
  const start = cursor ? filtered.findIndex((item) => `${item.dueAt}|${item.id}` === cursor) + 1 : 0;
  const items = filtered.slice(start, start + limit);
  const completed = filtered.filter((item) => item.status === 'completed');
  const onTime = completed.filter((item) => item.completedAt && Date.parse(item.completedAt) <= Date.parse(item.dueAt) + DAY_MS).length;
  return {
    items,
    ...(start + limit < filtered.length && { nextCursor: `${items[items.length - 1].dueAt}|${items[items.length - 1].id}` }),
    stats: { total: filtered.length, completed: completed.length, onTimeRate: completed.length ? Math.round((onTime / completed.length) * 100) : 0 },
  };
}

function patch(data: DemoStore, id: string, change: (item: MaintenanceOccurrence) => MaintenanceOccurrence): MaintenanceOccurrence {
  const index = data.occurrences.findIndex((item) => item.id === id);
  if (index < 0) throw fail('Không tìm thấy phiếu bảo trì.');
  data.occurrences[index] = change(data.occurrences[index]);
  return data.occurrences[index];
}

/** Trả lời một lời gọi API bảo trì từ dữ liệu mẫu. `realWorkspace` là kết quả đọc thật của `/workspace` (để lấy người dùng và quyền). */
export async function demoRequest<T>(path: string, init: RequestInit | undefined, realWorkspace: () => Promise<MaintenanceWorkspace | undefined>): Promise<T> {
  const url = new URL(path, 'http://demo.local');
  const route = url.pathname;
  const method = (init?.method ?? 'GET').toUpperCase();

  if (route === '/workspace') {
    const real = await realWorkspace().catch(() => undefined);
    const actor = real?.actor ?? { id: memberId('u01'), name: 'Người dùng mẫu' };
    if (!store || store.actor.id !== actor.id) store = build(actor, new Date());
    store.canOverride = real ? real.permissions.canOverrideOccurrences === true : true;
    const workspace: MaintenanceWorkspace = {
      tenantId: real?.tenantId ?? 'demo',
      actor,
      permissions: real?.permissions ?? {
        canManageSchedules: true,
        canManageOccurrences: true,
        canDeleteSchedules: true,
        canOverrideOccurrences: true,
        canDeleteAttachments: true,
      },
      // Bản sao: màn hình dùng tham chiếu mảng để biết dữ liệu đã đổi sau khi giao người, xoá lịch, ghi sự cố.
      schedules: [...store.schedules],
      occurrences: [...store.occurrences],
      procedureCatalog: matrixOf(store).procedureCatalog,
      metrics: metrics(store),
    };
    return workspace as T;
  }
  const data = (store ??= build({ id: memberId('u01'), name: 'Người dùng mẫu' }, new Date()));

  if (method === 'GET') {
    if (route === '/matrix') return matrixOf(data) as T;
    if (route === '/occurrences/history') return historyOf(data, url.searchParams) as T;
    if (route === '/me/dashboard-cards') return { cardIds: null } as T;
    if (route === '/organization-context') {
      // Cố ý trả một người hai lần (kiêm nhiệm hai đơn vị) như sơ đồ tổ chức thật để thử loại trùng.
      const members = [{ userId: data.actor.id, displayName: data.actor.name }, ...MEMBERS.map(([name, key]) => ({ userId: memberId(key), displayName: name })), { userId: memberId('u03'), displayName: 'Trần Thị Bình' }];
      return { version: 1, source: 'demo', tenantId: 'demo', members, units: UNITS.map(([id, name]) => ({ id, name })) } as T;
    }
    if (route === '/settings') {
      const entry = (key: string, value: unknown) => ({ key, value, version: 1, updatedAt: new Date().toISOString() });
      return { 'dashboard.cards': entry('dashboard.cards', { cardIds: [] }), 'catalog.frequency': entry('catalog.frequency', { options: DEFAULT_FREQUENCY_OPTIONS }) } as unknown as MaintenanceSettingsSnapshot as T;
    }
    const occurrence = /^\/occurrences\/([^/]+)$/.exec(route);
    if (occurrence) {
      const found = data.occurrences.find((item) => item.id === occurrence[1]);
      if (!found) throw fail('Không tìm thấy phiếu bảo trì.');
      return found as T;
    }
    if (/^\/occurrences\/[^/]+\/attachments$/.test(route)) return [] as T;
    const procedureRoute = /^\/occurrences\/([^/]+)\/procedure$/.exec(route);
    if (procedureRoute) {
      const id = decodeURIComponent(procedureRoute[1]);
      findOccurrence(data, id);
      const demo = data.cases.get(id);
      if (!demo) throw fail('Phiếu này không gắn quy trình.', 404);
      return progressOf(demo, new Date().toISOString()) as T;
    }
    const eventsRoute = /^\/occurrences\/([^/]+)\/events$/.exec(route);
    if (eventsRoute) return eventsOf(data, findOccurrence(data, decodeURIComponent(eventsRoute[1]))).map((event) => ({ ...event })) as T;
    const tasks = /^\/assets\/([^/]+)\/tasks$/.exec(route);
    if (tasks) {
      const code = decodeURIComponent(tasks[1]);
      const asset = data.assets.find((item) => item.code === code);
      return { assetCode: code, assetName: asset?.name, tasks: Array.from({ length: asset?.taskCount ?? 0 }, (_, index) => ({ id: `${code}-${index}`, name: `Hạng mục ${index + 1}: kiểm tra, vệ sinh, siết đầu cốt`, estimatedMinutes: 15 + index * 5 })) } as T;
    }
    throw fail(READ_ONLY);
  }

  // Ghi: chỉ mô phỏng các việc dùng nhiều nhất để thử luồng; còn lại không cho ghi.
  if (method === 'POST' && route === '/occurrences/incidents') {
    return createIncident(data, JSON.parse(String(init?.body ?? '{}')) as CreateMaintenanceIncidentRequest) as T;
  }
  const assign = /^\/occurrences\/([^/]+)\/assignee$/.exec(route);
  if (method === 'PATCH' && assign) {
    const body = JSON.parse(String(init?.body ?? '{}')) as AssignMaintenanceOccurrenceRequest;
    return patch(data, decodeURIComponent(assign[1]), (item) => {
      if (item.status === 'completed') throw fail('Phiếu đã hoàn thành, không đổi được người phụ trách.', 409);
      if (!body.assigneeId) return { ...item, assigneeId: undefined, assigneeName: undefined };
      return { ...item, assigneeId: body.assigneeId, assigneeName: body.assigneeName ?? undefined };
    }) as T;
  }
  const removeSchedule = /^\/schedules\/([^/]+)$/.exec(route);
  if (method === 'DELETE' && removeSchedule) {
    const id = decodeURIComponent(removeSchedule[1]);
    const index = data.schedules.findIndex((item) => item.id === id);
    if (index < 0) throw fail('Không tìm thấy lịch bảo trì.', 404);
    if (data.occurrences.some((item) => item.scheduleId === id)) {
      throw fail('Lịch đã sinh phiếu nên không xoá được. Hãy tạm dừng lịch để giữ lại lịch sử.', 409);
    }
    data.schedules.splice(index, 1);
    return undefined as T;
  }
  const complete = /^\/occurrences\/([^/]+)\/complete$/.exec(route);
  if (method === 'POST' && complete) {
    return completeOccurrence(data, decodeURIComponent(complete[1]), JSON.parse(String(init?.body ?? '{}')) as { note?: string; override?: boolean }) as T;
  }
  const resubmitRoute = /^\/occurrences\/([^/]+)\/resubmit$/.exec(route);
  if (method === 'POST' && resubmitRoute) {
    return resubmit(data, decodeURIComponent(resubmitRoute[1]), JSON.parse(String(init?.body ?? '{}')) as { note?: string }) as T;
  }
  const simulateRoute = /^\/__demo\/occurrences\/([^/]+)\/simulate$/.exec(route);
  if (method === 'POST' && simulateRoute) {
    return simulate(data, decodeURIComponent(simulateRoute[1]), JSON.parse(String(init?.body ?? '{}')) as { action?: string; reason?: string }) as T;
  }
  const redispatch = /^\/occurrences\/([^/]+)\/redispatch$/.exec(route);
  if (method === 'POST' && redispatch) {
    const item = findOccurrence(data, redispatch[1]);
    if (item.status !== 'failed') return item as T;
    eventsOf(data, item);
    const fixed: MaintenanceOccurrence = { ...item, status: 'generated', failureReason: undefined, procedureInstanceId: `demo-${item.id}`, procedureInstanceCode: `PR-2026-${item.id.replace(/[^0-9a-f]/gi, '').slice(0, 4).padEnd(4, '0')}` };
    return replaceOccurrence(data, attachFreshCase(data, fixed, new Date())) as T;
  }
  throw fail(READ_ONLY);
}
