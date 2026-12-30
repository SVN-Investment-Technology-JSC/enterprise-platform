import {
  APPROVAL_FLOW_FIELDS,
  APPROVAL_FLOW_KIND_LABELS,
  APPROVAL_FLOW_LIMITS,
  APPROVAL_FLOW_OPERATORS_BY_TYPE,
  APPROVAL_FLOW_OPERATOR_LABELS,
  APPROVER_TYPE_LABELS,
  approvalFlowField,
  type ApprovalFlowApprover,
  type ApprovalFlowBranch,
  type ApprovalFlowCondition,
  type ApprovalFlowConditionGroup,
  APPROVAL_FLOW_STATIC_OPTIONS,
  type ApprovalFlowDecisionNode,
  type ApprovalFlowFieldDef,
  type ApprovalFlowKind,
  type ApprovalFlowNode,
  type ApprovalFlowOperator,
  type ApprovalFlowOptions,
  type ApprovalFlowSpec,
  type ApprovalFlowStepNode,
  type ApprovalProgress,
  type ApprovalProgressState,
  type ApprovalBinding,
} from '@enterprise-platform/contracts-crm';
import type { StepItem } from '../ui';

/**
 * Hàm thuần của màn Quy trình duyệt (Cấu hình): sửa sơ đồ không đổi chỗ (mọi hàm trả sơ đồ mới), mô tả điều kiện và người
 * duyệt bằng chữ, tiến trình duyệt cho thanh trong chi tiết báo giá. Luật hợp lệ nằm ở `validateApprovalFlowSpec`
 * (contracts); server kiểm lại.
 */

let counter = 0;
/** Mã nút mới, duy nhất trong phiên soạn. */
export function newNodeId(prefix: string): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`;
}

export const EMPTY_SPEC: ApprovalFlowSpec = { nodes: [] };

export function blankStep(name = ''): ApprovalFlowStepNode {
  return { type: 'step', id: newNodeId('s'), name, approvers: [], mode: 'any' };
}

export function blankCondition(kind: ApprovalFlowKind): ApprovalFlowCondition {
  const field = APPROVAL_FLOW_FIELDS[kind][0];
  return { id: newNodeId('c'), field: field.code, op: APPROVAL_FLOW_OPERATORS_BY_TYPE[field.type][0] };
}

export function blankGroup(kind: ApprovalFlowKind): ApprovalFlowConditionGroup {
  return { id: newNodeId('g'), conditions: [blankCondition(kind)] };
}

export function blankBranch(kind: ApprovalFlowKind, index: number): ApprovalFlowBranch {
  return { id: newNodeId('b'), name: `Điều kiện ${index}`, groups: [blankGroup(kind)], steps: [] };
}

export function blankDecision(kind: ApprovalFlowKind): ApprovalFlowDecisionNode {
  return { type: 'decision', id: newNodeId('d'), branches: [blankBranch(kind, 1)], otherwise: [] };
}

// ---------------------------------------------------------------------------
// Sửa sơ đồ
// ---------------------------------------------------------------------------

/** Có thêm được khối điều kiện tại vị trí `index` (trước nút thứ `index`) không: không đứng sát khối điều kiện khác. */
export function canInsertDecision(spec: ApprovalFlowSpec, index: number): boolean {
  if (spec.nodes.filter((node) => node.type === 'decision').length >= Math.floor(APPROVAL_FLOW_LIMITS.nodes / 2)) return false;
  if (spec.nodes.length >= APPROVAL_FLOW_LIMITS.nodes) return false;
  return spec.nodes[index - 1]?.type !== 'decision' && spec.nodes[index]?.type !== 'decision';
}

export function canInsertStep(spec: ApprovalFlowSpec): boolean {
  return spec.nodes.length < APPROVAL_FLOW_LIMITS.nodes;
}

export function insertNode(spec: ApprovalFlowSpec, index: number, node: ApprovalFlowNode): ApprovalFlowSpec {
  const nodes = [...spec.nodes];
  nodes.splice(Math.max(0, Math.min(index, nodes.length)), 0, node);
  return { nodes };
}

export function removeNode(spec: ApprovalFlowSpec, nodeId: string): ApprovalFlowSpec {
  return { nodes: spec.nodes.filter((node) => node.id !== nodeId) };
}

/** Đổi chỗ nút với nút kế (hướng -1 lên, +1 xuống); không đổi nếu làm hai khối điều kiện sát nhau. */
export function moveNode(spec: ApprovalFlowSpec, nodeId: string, direction: -1 | 1): ApprovalFlowSpec {
  const index = spec.nodes.findIndex((node) => node.id === nodeId);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= spec.nodes.length) return spec;
  const nodes = [...spec.nodes];
  [nodes[index], nodes[target]] = [nodes[target], nodes[index]];
  const adjacent = nodes.some((node, position) => node.type === 'decision' && nodes[position + 1]?.type === 'decision');
  return adjacent ? spec : { nodes };
}

/** Thay một bước (ở trục chính hoặc trong nhánh) bằng bước đã sửa. */
export function replaceStep(spec: ApprovalFlowSpec, step: ApprovalFlowStepNode): ApprovalFlowSpec {
  const swap = (list: readonly ApprovalFlowStepNode[]) => list.map((item) => (item.id === step.id ? step : item));
  return {
    nodes: spec.nodes.map((node) =>
      node.type === 'step'
        ? node.id === step.id
          ? step
          : node
        : { ...node, branches: node.branches.map((branch) => ({ ...branch, steps: swap(branch.steps) })), otherwise: swap(node.otherwise) },
    ),
  };
}

/** Xoá một bước ở bất kỳ chỗ nào. */
export function removeStep(spec: ApprovalFlowSpec, stepId: string): ApprovalFlowSpec {
  const drop = (list: readonly ApprovalFlowStepNode[]) => list.filter((item) => item.id !== stepId);
  return {
    nodes: spec.nodes
      .filter((node) => !(node.type === 'step' && node.id === stepId))
      .map((node) =>
        node.type === 'step' ? node : { ...node, branches: node.branches.map((branch) => ({ ...branch, steps: drop(branch.steps) })), otherwise: drop(node.otherwise) },
      ),
  };
}

export type StepSlot = { readonly decisionId: string; readonly branchId: string | 'otherwise' };

/** Thêm bước vào nhánh (hoặc nhánh "Còn lại") của một khối điều kiện. */
export function addStepToSlot(spec: ApprovalFlowSpec, slot: StepSlot, step: ApprovalFlowStepNode): ApprovalFlowSpec {
  return {
    nodes: spec.nodes.map((node) => {
      if (node.type !== 'decision' || node.id !== slot.decisionId) return node;
      if (slot.branchId === 'otherwise') return { ...node, otherwise: [...node.otherwise, step] };
      return { ...node, branches: node.branches.map((branch) => (branch.id === slot.branchId ? { ...branch, steps: [...branch.steps, step] } : branch)) };
    }),
  };
}

/** Đổi chỗ bước với bước kế trong cùng danh sách (trục chính hoặc nhánh). */
export function moveStepInList(spec: ApprovalFlowSpec, stepId: string, direction: -1 | 1): ApprovalFlowSpec {
  const shift = (list: readonly ApprovalFlowStepNode[]) => {
    const index = list.findIndex((item) => item.id === stepId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= list.length) return list;
    const next = [...list];
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  };
  if (spec.nodes.some((node) => node.type === 'step' && node.id === stepId)) {
    return moveNode(spec, stepId, direction);
  }
  return {
    nodes: spec.nodes.map((node) =>
      node.type === 'step' ? node : { ...node, branches: node.branches.map((branch) => ({ ...branch, steps: shift(branch.steps) })), otherwise: shift(node.otherwise) },
    ),
  };
}

export function replaceBranch(spec: ApprovalFlowSpec, decisionId: string, branch: ApprovalFlowBranch): ApprovalFlowSpec {
  return {
    nodes: spec.nodes.map((node) =>
      node.type === 'decision' && node.id === decisionId ? { ...node, branches: node.branches.map((item) => (item.id === branch.id ? branch : item)) } : node,
    ),
  };
}

export function addBranch(spec: ApprovalFlowSpec, decisionId: string, kind: ApprovalFlowKind): ApprovalFlowSpec {
  return {
    nodes: spec.nodes.map((node) =>
      node.type === 'decision' && node.id === decisionId && node.branches.length < APPROVAL_FLOW_LIMITS.branches
        ? { ...node, branches: [...node.branches, blankBranch(kind, node.branches.length + 1)] }
        : node,
    ),
  };
}

/** Xoá một điều kiện; khối chỉ còn một điều kiện thì xoá cả khối (không để khối rỗng). */
export function removeBranch(spec: ApprovalFlowSpec, decisionId: string, branchId: string): ApprovalFlowSpec {
  return {
    nodes: spec.nodes.flatMap((node) => {
      if (node.type !== 'decision' || node.id !== decisionId) return [node];
      const branches = node.branches.filter((branch) => branch.id !== branchId);
      return branches.length ? [{ ...node, branches }] : [];
    }),
  };
}

export function moveBranch(spec: ApprovalFlowSpec, decisionId: string, branchId: string, direction: -1 | 1): ApprovalFlowSpec {
  return {
    nodes: spec.nodes.map((node) => {
      if (node.type !== 'decision' || node.id !== decisionId) return node;
      const index = node.branches.findIndex((branch) => branch.id === branchId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= node.branches.length) return node;
      const branches = [...node.branches];
      [branches[index], branches[target]] = [branches[target], branches[index]];
      return { ...node, branches };
    }),
  };
}

// ---------------------------------------------------------------------------
// Mô tả bằng chữ
// ---------------------------------------------------------------------------

const money = (value: number) => `${Math.round(value).toLocaleString('vi-VN')} đ`;
const plain = (value: number) => Number(value.toFixed(4)).toLocaleString('vi-VN', { maximumFractionDigits: 4 });

/** "Giá trị báo giá ≥ 1.000.000.000 đ", "Nhóm khách hàng thuộc Khách VIP, Khách lẻ", "Người tạo thuộc Phòng thí nghiệm". */
export function describeCondition(kind: ApprovalFlowKind, condition: ApprovalFlowCondition): string {
  const field = approvalFlowField(kind, condition.field);
  if (!field) return 'Trường không còn dùng được';
  const op = APPROVAL_FLOW_OPERATOR_LABELS[condition.op] ?? condition.op;
  const unit = field.unit === '%' ? '%' : '';
  const format = (value: unknown) => (typeof value === 'number' ? (field.type === 'money' || field.unit === 'đ' ? money(value) : `${plain(value)}${unit}`) : '…');
  if (field.type === 'boolean') return `${field.label}: ${condition.value === true ? 'Có' : condition.value === false ? 'Không' : '…'}`;
  if (field.type === 'select' || field.type === 'org') {
    const codes = Array.isArray(condition.value) ? condition.value : typeof condition.value === 'string' && condition.value ? [condition.value] : [];
    const names = codes.map((code) => condition.valueLabels?.[code] ?? code);
    return `${field.label} ${op} ${names.length ? names.join(', ') : '…'}`;
  }
  if (condition.op === 'between') return `${field.label} từ ${format(condition.value)} đến dưới ${format(condition.valueTo)}`;
  return `${field.label} ${op} ${format(condition.value)}`;
}

/** Nhóm: các dòng nối "và"; nhánh: các nhóm nối "hoặc". */
export function describeGroup(kind: ApprovalFlowKind, group: ApprovalFlowConditionGroup): string {
  return group.conditions.map((condition) => describeCondition(kind, condition)).join(' và ');
}

export function describeBranch(kind: ApprovalFlowKind, branch: ApprovalFlowBranch): string {
  const groups = branch.groups.filter((group) => group.conditions.length);
  if (!groups.length) return 'Chưa có điều kiện';
  const parts = groups.map((group) => describeGroup(kind, group));
  return parts.length > 1 ? parts.map((part) => `(${part})`).join(' hoặc ') : parts[0];
}

export function describeApprover(approver: ApprovalFlowApprover): string {
  if (approver.type === 'manager') return approver.label || APPROVER_TYPE_LABELS.manager;
  if (approver.type === 'unit') return `Trưởng ${approver.label}`;
  return approver.label || APPROVER_TYPE_LABELS[approver.type];
}

export function describeApprovers(step: ApprovalFlowStepNode): string {
  if (!step.approvers.length) return 'Chưa chọn người duyệt';
  const names = step.approvers.map(describeApprover).join(step.mode === 'all' ? ' + ' : ' / ');
  return step.approvers.length > 1 ? `${names} (${step.mode === 'all' ? 'tất cả' : 'một trong'})` : names;
}

/** Đánh số các bước duyệt theo thứ tự xuất hiện (cả trong nhánh) để hiện "#2 Tên bước". */
export function numberSteps(spec: ApprovalFlowSpec): Map<string, number> {
  const numbers = new Map<string, number>();
  let next = 1;
  for (const node of spec.nodes) {
    if (node.type === 'step') numbers.set(node.id, next++);
    else {
      for (const branch of node.branches) for (const step of branch.steps) numbers.set(step.id, next++);
      for (const step of node.otherwise) numbers.set(step.id, next++);
    }
  }
  return numbers;
}

export function fieldsOf(kind: ApprovalFlowKind): readonly ApprovalFlowFieldDef[] {
  return APPROVAL_FLOW_FIELDS[kind];
}

export function operatorsOf(field: ApprovalFlowFieldDef): readonly { value: ApprovalFlowOperator; label: string }[] {
  return APPROVAL_FLOW_OPERATORS_BY_TYPE[field.type].map((value) => ({ value, label: APPROVAL_FLOW_OPERATOR_LABELS[value] }));
}

/** Đổi trường của điều kiện: phép so sánh và giá trị về mặc định của kiểu mới. */
export function changeConditionField(kind: ApprovalFlowKind, condition: ApprovalFlowCondition, code: string): ApprovalFlowCondition {
  const field = approvalFlowField(kind, code);
  if (!field) return condition;
  const op = APPROVAL_FLOW_OPERATORS_BY_TYPE[field.type][0];
  return { id: condition.id, field: code, op, ...(field.type === 'boolean' ? { value: true } : field.type === 'org' || op === 'in' ? { value: [] as string[] } : {}) };
}

/** Đổi phép so sánh: `between` cần cận trên, 'in' cần danh sách, còn lại một giá trị. */
export function changeConditionOperator(condition: ApprovalFlowCondition, op: ApprovalFlowOperator): ApprovalFlowCondition {
  const base = { ...condition, op };
  const multi = (value: ApprovalFlowOperator) => value === 'in' || value === 'not_in';
  if (multi(op)) {
    const value = Array.isArray(condition.value) ? condition.value : typeof condition.value === 'string' && condition.value ? [condition.value] : [];
    return { ...base, value };
  }
  if (multi(condition.op)) {
    const first = Array.isArray(condition.value) ? condition.value[0] : undefined;
    const { valueTo: _valueTo, ...rest } = base;
    return first ? { ...rest, value: first } : (({ value: _value, ...others }) => others)(rest);
  }
  if (op !== 'between') {
    const { valueTo: _valueTo, ...rest } = base;
    return rest;
  }
  return base;
}

/** Tên hiển thị của một lựa chọn trong danh mục (người, nhóm khách, loại báo giá, đơn vị). */
export function optionsOfField(field: ApprovalFlowFieldDef, catalog: ApprovalFlowOptions | undefined): readonly { value: string; label: string }[] {
  if (!field.options) return [];
  if (field.options === 'contractType' || field.options === 'orderSource') {
    return APPROVAL_FLOW_STATIC_OPTIONS[field.options].map((option) => ({ value: option.id, label: option.name }));
  }
  if (!catalog) return [];
  switch (field.options) {
    case 'person':
      return catalog.people.map((person) => ({ value: person.id, label: person.name }));
    case 'customerGroup':
      return catalog.customerGroups.map((group) => ({ value: group.id, label: group.name }));
    case 'quoteType':
      return catalog.quoteTypes.map((type) => ({ value: type.id, label: type.name }));
  }
}

export { APPROVAL_FLOW_KIND_LABELS };

/** Tên mặc định của luồng mới ("Quy trình duyệt báo giá"). */
export function defaultFlowName(kind: ApprovalFlowKind): string {
  return `Quy trình duyệt ${APPROVAL_FLOW_KIND_LABELS[kind].toLowerCase()}`;
}

// ---------------------------------------------------------------------------
// Tiến trình duyệt (chi tiết báo giá)
// ---------------------------------------------------------------------------

const PROGRESS_STATE: Readonly<Record<ApprovalProgressState, StepItem['state']>> = {
  done: 'done',
  current: 'current',
  waiting: 'pending',
  rejected: 'rejected',
  skipped: 'skipped',
};

/**
 * Các bước của thanh tiến trình: "Gửi duyệt" (đã xong) → từng bước duyệt (xong / đang chờ ai / chưa tới) → kết quả. Hồ sơ
 * đã hoàn thành thì kết quả "Đã duyệt"; bị từ chối hay huỷ thì "Bị từ chối" (đỏ).
 */
export function approvalProgressSteps(progress: ApprovalProgress): StepItem[] {
  const items: StepItem[] = [{ id: 'start', label: 'Gửi duyệt', state: 'done' }];
  progress.steps.forEach((step, index) => {
    items.push({ id: `step-${index}`, label: step.name, sub: step.assignee || undefined, state: PROGRESS_STATE[step.state] });
  });
  const finished = progress.status === 'completed';
  const failed = progress.status === 'rejected' || progress.status === 'cancelled' || progress.status === 'reversed';
  items.push({
    id: 'result',
    label: finished ? 'Đã duyệt' : failed ? (progress.status === 'rejected' ? 'Bị từ chối' : 'Đã huỷ') : 'Duyệt xong',
    state: finished ? 'done' : failed ? 'rejected' : 'pending',
  });
  return items;
}

/** Thay người của bước đang chờ bằng tên đã tra (chức danh đổi ra người giữ), để sơ đồ khớp khối duyệt. */
export function withCurrentAssignee(progress: ApprovalProgress, assignee: string | undefined): ApprovalProgress {
  if (!assignee || progress.status !== 'running') return progress;
  return { ...progress, steps: progress.steps.map((step) => (step.state === 'current' ? { ...step, assignee } : step)) };
}

/** Câu ngắn "Đang chờ …" cho dòng chữ cạnh thanh tiến trình; rỗng khi không còn chờ ai. */
export function approvalWaitingText(progress: ApprovalProgress): string {
  if (progress.status !== 'running') return '';
  const current = progress.steps.find((step) => step.state === 'current');
  if (!current) return progress.status === 'running' && !progress.steps.length ? 'Hồ sơ duyệt đang được tạo.' : '';
  return `Đang chờ ${current.assignee || 'người duyệt'} (${current.name})`;
}

/** Quy trình gắn sẵn từ trước (`approval_bindings`, không do luồng nào): báo giá vượt ngưỡng đi theo quy trình đó. */
function attachedProcedureName(binding: ApprovalBinding): string | undefined {
  if (binding.flowId || binding.mode !== 'PROCEDURE' || !binding.procedureDefinitionId) return undefined;
  return binding.procedureDefinitionName ? `quy trình “${binding.procedureDefinitionName}”` : 'một quy trình';
}

/**
 * Báo giá trình từ giờ duyệt theo gì, đúng thứ tự `QuoteService.submit` ở server: luồng Hoạt động thắng; không có thì
 * ngưỡng duyệt. `binding` là dòng QUOTE của `GET /approval-bindings`; `undefined` là đang tải, `null` là không đọc được.
 */
export function quoteApprovalRouteText(binding: ApprovalBinding | null | undefined): string {
  if (binding === undefined) return 'Đang kiểm tra cách duyệt báo giá…';
  if (binding === null) return 'Chưa xác định được cách duyệt báo giá hiện tại.';
  if (binding.flowId) return `Báo giá đang duyệt theo: quy trình “${binding.flowName}”`;
  const attached = attachedProcedureName(binding);
  if (attached) return `Báo giá đang duyệt theo: Ngưỡng duyệt; báo giá vượt ngưỡng đi theo ${attached} đã gắn từ trước`;
  return 'Báo giá đang duyệt theo: Ngưỡng duyệt (không dùng quy trình)';
}

/** Thông báo sau khi tạm dừng luồng Báo giá, theo cách duyệt server trả về sau đó. */
export function quotePausedText(binding: ApprovalBinding | null): string {
  if (!binding || binding.flowId) return 'Đã tạm dừng luồng.';
  const attached = attachedProcedureName(binding);
  if (attached) return `Đã tạm dừng. Báo giá vượt ngưỡng trình từ giờ đi theo ${attached} đã gắn từ trước; hồ sơ đang duyệt vẫn chạy tiếp.`;
  return 'Đã tạm dừng. Báo giá trình từ giờ duyệt theo Ngưỡng duyệt; hồ sơ đang duyệt vẫn chạy tiếp.';
}
