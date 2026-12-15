import {
  APPROVAL_FLOW_KIND_LABELS,
  ORG_ATTRIBUTE_PREFIX,
  approvalFlowField,
  type ApprovalFlowApprover,
  type ApprovalFlowBranch,
  type ApprovalFlowConditionGroup,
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

export interface CompiledSimpleRule {
  id: string;
  attribute: { scope: 'process'; code: string };
  operator: string;
  value?: number | string | boolean | string[];
  valueTo?: number;
}

/** Luật công thức (so sánh hai vế bằng biểu thức số): dùng cho "thuộc đơn vị/chức danh" (1 nếu thuộc, 0 nếu không). */
export interface CompiledFormulaRule {
  id: string;
  kind: 'formula';
  operator: string;
  left: string;
  right: string;
}

export type CompiledRule = CompiledSimpleRule | CompiledFormulaRule;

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

/** Sơ đồ biên dịch ra quá nhiều nhánh của máy chạy (giới hạn 20 nhánh mỗi điểm rẽ); báo cho người cấu hình rút gọn. */
export class ApprovalFlowCompileError extends Error {}

/** Số nhánh tối đa của một điểm rẽ ở máy chạy quy trình (gồm nhánh "Còn lại"). */
export const ENGINE_MAX_BRANCHES = 20;

/** Mã thuộc tính "thuộc nút tổ chức" cho một nút (đơn vị hoặc chức danh) của một trường (người tạo / người phụ trách). */
export function orgAttributeCode(fieldCode: string, nodeId: string): string {
  return `${ORG_ATTRIBUTE_PREFIX[fieldCode] ?? 'org_'}${nodeId.replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}`;
}

const START_KEY = 'S';

/** Giá trị gửi cho trường danh sách khi đối tượng chưa có giá trị (khách chưa có nhóm...). */
export const NO_VALUE_CODE = '__none__';

const ENGINE_TYPE: Readonly<Record<ApprovalFlowFieldDef['type'], CompiledAttribute['type']>> = {
  money: 'money',
  number: 'number',
  boolean: 'boolean',
  org: 'number',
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

/** Mã lựa chọn của một điều kiện kiểu danh sách. */
function selectCodes(condition: ApprovalFlowCondition): string[] {
  const raw = condition.value;
  return Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' && raw ? [raw] : [];
}

/** Một dòng điều kiện thành các luật của máy chạy (mọi luật của một dòng đều phải đúng — VÀ). */
function rulesOf(condition: ApprovalFlowCondition, def: ApprovalFlowFieldDef, id: string): CompiledRule[] {
  const attribute = { scope: 'process' as const, code: condition.field };
  if (def.type === 'org') {
    const vars = selectCodes(condition).map((node) => `[${orgAttributeCode(condition.field, node)}]`);
    const left = vars.length === 1 ? vars[0] : `max(${vars.join(', ')})`;
    // Người thuộc nút nào đó thì thuộc tính của nút đó là 1; "thuộc" khi có ít nhất một nút bằng 1, "không thuộc" khi không nút nào.
    return [{ id, kind: 'formula', operator: condition.op === 'not_in' ? 'lt' : 'gte', left, right: '1' }];
  }
  if (def.type === 'select') {
    const codes = selectCodes(condition);
    if (condition.op === 'in') return [{ id, attribute, operator: 'in', value: codes }];
    // "Không thuộc": không bằng từng giá trị đã chọn (VÀ).
    if (condition.op === 'not_in') return codes.map((code) => ({ id, attribute, operator: 'is_not', value: code }));
    return [{ id, attribute, operator: condition.op, value: codes[0] ?? '' }];
  }
  if (def.type === 'boolean') return [{ id, attribute, operator: 'is', value: condition.value === true }];
  return [
    {
      id,
      attribute,
      operator: condition.op,
      value: Number(condition.value),
      ...(condition.op === 'between' ? { valueTo: Number(condition.valueTo) } : {}),
    },
  ];
}

export function compileApprovalFlow(input: CompileInput): CompiledDefinition {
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
    if (def.type === 'org') {
      for (const node of selectCodes(condition)) {
        const code = orgAttributeCode(def.code, node);
        if (!attributes.has(code)) {
          attributes.set(code, { id: '', code, name: `${def.label}: ${condition.valueLabels?.[node] ?? node}`.slice(0, 170), type: 'number', required: false });
        }
      }
      return def;
    }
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
      // Nhiều nhóm (HOẶC): mỗi nhóm thành một nhánh của máy chạy với bản sao các bước của nhánh (máy chạy chỉ cho một nhánh
      // giữ một bước); hồ sơ đi đúng một nhánh nên chỉ chạy một bản.
      const groups = branch.groups.filter((group: ApprovalFlowConditionGroup) => group.conditions.length);
      groups.forEach((group, groupIndex) => {
        const rules = group.conditions.flatMap((condition) => {
          const def = useField(input.kind, condition);
          if (def.type === 'select') {
            const labels = optionLabels.get(def.code) ?? new Map<string, string>();
            for (const code of selectCodes(condition)) labels.set(code, condition.valueLabels?.[code] ?? labels.get(code) ?? code);
            optionLabels.set(def.code, labels);
          }
          return rulesOf(condition, def, '');
        });
        const base = (branch.name?.trim() || `Điều kiện ${branchIndex + 1}`).slice(0, 170);
        branches.push({
          id: '',
          key: `G${gatewayNo}_N${branchIndex + 1}_${groupIndex + 1}`,
          label: groups.length > 1 ? `${base} (nhóm ${groupIndex + 1})` : base,
          isDefault: false,
          condition: { combinator: 'and', rules },
          stepIds: branch.steps.map(addStep),
        });
      });
    });
    if (branches.length + 1 > ENGINE_MAX_BRANCHES) {
      throw new ApprovalFlowCompileError(
        `Điều kiện quá phức tạp: sau khi tách các nhóm HOẶC còn ${branches.length + 1} nhánh (tối đa ${ENGINE_MAX_BRANCHES}). Hãy bớt nhóm điều kiện.`,
      );
    }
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
    // Luôn có lựa chọn "chưa có": khách chưa có nhóm, báo giá chưa có loại vẫn thuộc "không thuộc ..." thay vì bị coi là thiếu dữ liệu.
    attribute.options = [
      ...[...(optionLabels.get(attribute.code) ?? new Map<string, string>()).entries()].map(([code, label]) => ({ code, label: label.slice(0, 180) || code })),
      { code: NO_VALUE_CODE, label: '(Chưa có)' },
    ];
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
