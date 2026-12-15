import {
  APPROVAL_FLOW_KIND_LABELS,
  approvalFlowField,
  type ApprovalFlowApprover,
  type ApprovalFlowBranch,
  type ApprovalFlowCondition,
  type ApprovalFlowFieldDef,
  type ApprovalFlowKind,
  type ApprovalFlowSpec,
  type ApprovalFlowStepNode,
} from '@enterprise-platform/contracts-crm';

/**
 * Biên dịch sơ đồ luồng duyệt của Kinh doanh thành định nghĩa của module Quy trình (bước, điểm rẽ nhánh, thuộc tính).
 * Hàm thuần, không gọi mạng. Kiểu khai báo lại tại chỗ theo hình dạng của `CreateProcedureDefinitionRequest` (Bán hàng
 * không phụ thuộc package hợp đồng của Quy trình); Quy trình kiểm lại mọi luật khi công bố.
 *
 * Bố cục sinh ra:
 * - Bước `S` "Người lập gửi duyệt": ai cũng khởi tạo được, Quy trình tự hoàn tất khi Bán hàng gửi.
 * - Mỗi bước duyệt của trục chính là một bước vai `A` (phê duyệt); nhiều người duyệt thì `approvalMode` là `any` hoặc `all`.
 * - Mỗi khối điều kiện là một điểm rẽ nhánh đứng ngay sau bước trục chính liền trước: các nhánh có điều kiện xét lần
 *   lượt, nhánh mặc định "Còn lại" cuối cùng; mọi nhánh hợp về bước trục chính kế tiếp (hoặc kết thúc).
 */

export interface CompiledAssignment {
  role: 'S' | 'A';
  subjectType: 'everyone' | 'user' | 'position' | 'organization_unit' | 'initiator_manager';
  subjectId: string;
  subjectLabel?: string;
  managerFallback?: { subjectType: 'user' | 'position' | 'organization_unit'; subjectId: string; subjectLabel?: string };
}

export interface CompiledStep {
  key: string;
  order: number;
  name: string;
  approvalMode?: 'any' | 'all';
  assignments: CompiledAssignment[];
}

export interface CompiledAttribute {
  id: string;
  code: string;
  name: string;
  type: 'money' | 'number' | 'boolean' | 'select';
  required: false;
  options?: { code: string; label: string }[];
}

export interface CompiledRule {
  id: string;
  attribute: { scope: 'process'; code: string };
  operator: string;
  value?: number | string | boolean | string[];
  valueTo?: number;
}

export interface CompiledBranch {
  id: string;
  key: string;
  label: string;
  isDefault: boolean;
  condition?: { combinator: 'and' | 'or'; rules: CompiledRule[] };
  stepIds: string[];
}

export interface CompiledGateway {
  id: string;
  key: string;
  name: string;
  type: 'exclusive';
  afterStepId: string;
  branches: CompiledBranch[];
}

export interface CompiledDefinition {
  code: string;
  name: string;
  description: string;
  kind: 'process';
  steps: CompiledStep[];
  attributes: CompiledAttribute[];
  gateways: CompiledGateway[];
}

export interface CompileInput {
  readonly flowId: string;
  readonly kind: ApprovalFlowKind;
  readonly name: string;
  readonly version: number;
  readonly spec: ApprovalFlowSpec;
}

export interface CompileContext {
  /** Đơn vị và mọi đơn vị con của nó (gồm chính nó); không có thì chỉ dùng đúng đơn vị đã chọn. */
  readonly unitWithDescendants?: (unitId: string) => readonly string[];
}

/** Mã thuộc tính của trường "Đơn vị của người phụ trách": giá trị lúc chạy là đơn vị TRỰC TIẾP của người phụ trách. */
export const UNIT_FIELD_CODE = 'don_vi_nguoi_phu_trach';

const START_KEY = 'S';

const ENGINE_TYPE: Readonly<Record<ApprovalFlowFieldDef['type'], CompiledAttribute['type']>> = {
  money: 'money',
  number: 'number',
  boolean: 'boolean',
  select: 'select',
};

function assignmentOf(approver: ApprovalFlowApprover): CompiledAssignment {
  if (approver.type === 'manager') {
    const fallback = approver.fallback;
    return {
      role: 'A',
      subjectType: 'initiator_manager',
      subjectId: '',
      subjectLabel: approver.label,
      ...(fallback
        ? {
            managerFallback: {
              subjectType: fallback.type === 'unit' ? 'organization_unit' : fallback.type,
              subjectId: fallback.id,
              subjectLabel: fallback.label,
            },
          }
        : {}),
    };
  }
  return {
    role: 'A',
    subjectType: approver.type === 'unit' ? 'organization_unit' : approver.type,
    subjectId: approver.id ?? '',
    subjectLabel: approver.label,
  };
}

/** Mã lựa chọn của một điều kiện kiểu danh sách (đã mở rộng đơn vị con cho trường đơn vị). */
function selectCodes(condition: ApprovalFlowCondition, context: CompileContext): string[] {
  const raw = condition.value;
  const picked = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' && raw ? [raw] : [];
  if (condition.field !== UNIT_FIELD_CODE || !context.unitWithDescendants) return picked;
  return [...new Set(picked.flatMap((unitId) => [unitId, ...context.unitWithDescendants!(unitId)]))];
}

function ruleOf(condition: ApprovalFlowCondition, def: ApprovalFlowFieldDef, id: string, context: CompileContext): CompiledRule {
  const attribute = { scope: 'process' as const, code: condition.field };
  if (def.type === 'select') {
    const codes = selectCodes(condition, context);
    if (condition.op === 'in') return { id, attribute, operator: 'in', value: codes };
    return { id, attribute, operator: condition.op, value: codes.length === 1 ? codes[0] : (condition.value as string) };
  }
  if (def.type === 'boolean') return { id, attribute, operator: 'is', value: condition.value === true };
  return {
    id,
    attribute,
    operator: condition.op,
    value: Number(condition.value),
    ...(condition.op === 'between' ? { valueTo: Number(condition.valueTo) } : {}),
  };
}

export function compileApprovalFlow(input: CompileInput, context: CompileContext = {}): CompiledDefinition {
  const steps: CompiledStep[] = [
    {
      key: START_KEY,
      order: 1,
      name: 'Người lập gửi duyệt',
      assignments: [{ role: 'S', subjectType: 'everyone', subjectId: 'everyone' }],
    },
  ];
  const gateways: CompiledGateway[] = [];
  const attributes = new Map<string, CompiledAttribute>();
  const optionLabels = new Map<string, Map<string, string>>();
  let order = 1;
  let stepNo = 0;
  let anchor = START_KEY;

  const addStep = (node: ApprovalFlowStepNode): string => {
    stepNo += 1;
    order += 1;
    const key = `B${stepNo}`;
    steps.push({
      key,
      order,
      name: node.name.trim().slice(0, 180),
      ...(node.approvers.length > 1 ? { approvalMode: node.mode === 'all' ? 'all' : 'any' } : {}),
      assignments: node.approvers.map(assignmentOf),
    });
    return key;
  };

  const useField = (kind: ApprovalFlowKind, condition: ApprovalFlowCondition): ApprovalFlowFieldDef => {
    const def = approvalFlowField(kind, condition.field);
    if (!def) throw new Error(`Trường điều kiện “${condition.field}” không hợp lệ.`);
    if (!attributes.has(def.code)) {
      attributes.set(def.code, {
        id: '',
        code: def.code,
        name: def.label,
        type: ENGINE_TYPE[def.type],
        required: false,
      });
    }
    return def;
  };

  let gatewayNo = 0;
  for (const node of input.spec.nodes) {
    if (node.type === 'step') {
      anchor = addStep(node);
      continue;
    }
    gatewayNo += 1;
    const branches: CompiledBranch[] = [];
    node.branches.forEach((branch: ApprovalFlowBranch, branchIndex) => {
      const rules = branch.conditions.map((condition, ruleIndex) => {
        const def = useField(input.kind, condition);
        const rule = ruleOf(condition, def, '', context);
        if (def.type === 'select') {
          const labels = optionLabels.get(def.code) ?? new Map<string, string>();
          for (const code of selectCodes(condition, context)) {
            labels.set(code, condition.valueLabels?.[code] ?? labels.get(code) ?? code);
          }
          optionLabels.set(def.code, labels);
        }
        void ruleIndex;
        return rule;
      });
      branches.push({
        id: '',
        key: `G${gatewayNo}_N${branchIndex + 1}`,
        label: (branch.name?.trim() || `Điều kiện ${branchIndex + 1}`).slice(0, 180),
        isDefault: false,
        condition: { combinator: branch.match === 'any' ? 'or' : 'and', rules },
        stepIds: branch.steps.map(addStep),
      });
    });
    branches.push({
      id: '',
      key: `G${gatewayNo}_CON_LAI`,
      label: 'Còn lại',
      isDefault: true,
      stepIds: node.otherwise.map(addStep),
    });
    gateways.push({
      id: '',
      key: `G${gatewayNo}`,
      name: `Điều kiện ${gatewayNo}`,
      type: 'exclusive',
      afterStepId: anchor,
      branches,
    });
  }

  for (const attribute of attributes.values()) {
    if (attribute.type !== 'select') continue;
    attribute.options = [...(optionLabels.get(attribute.code) ?? new Map<string, string>()).entries()].map(([code, label]) => ({
      code,
      label: label.slice(0, 180) || code,
    }));
  }

  return {
    code: `CRM-${input.kind}-${input.flowId.replaceAll('-', '').slice(0, 8)}-V${input.version}`.toUpperCase(),
    name: input.name.trim().slice(0, 180) || `Duyệt ${APPROVAL_FLOW_KIND_LABELS[input.kind].toLowerCase()}`,
    description: `Luồng duyệt do Kinh doanh quản lý (${APPROVAL_FLOW_KIND_LABELS[input.kind]}), phiên bản ${input.version}.`,
    kind: 'process',
    steps,
    attributes: [...attributes.values()],
    gateways,
  };
}

/** Mã lựa chọn được phép của từng trường kiểu danh sách (để chỉ gửi giá trị nằm trong danh sách lúc chạy). */
export function selectCodesByField(input: CompileInput, context: CompileContext = {}): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  for (const node of input.spec.nodes) {
    if (node.type !== 'decision') continue;
    for (const branch of node.branches) {
      for (const condition of branch.conditions) {
        if (approvalFlowField(input.kind, condition.field)?.type !== 'select') continue;
        const set = result.get(condition.field) ?? new Set<string>();
        for (const code of selectCodes(condition, context)) set.add(code);
        result.set(condition.field, set);
      }
    }
  }
  return result;
}
