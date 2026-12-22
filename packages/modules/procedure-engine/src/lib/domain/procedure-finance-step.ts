/**
 * Bước Tài chính: cấu hình, luật công bố, giá trị gửi sang Tài chính và sự kiện yêu cầu.
 *
 * Quy trình không biết gì về kế toán. Nó chỉ (1) bảo đảm cấu hình bước hợp lệ,
 * (2) khi hồ sơ tới bước thì phát `procedure.step.finance_voucher_requested` kèm giá
 * trị thuộc tính, (3) giữ bước ở trạng thái chờ cho tới khi Tài chính báo kết quả.
 * Quyền "ai được ghi sổ" nằm ở `procedure-authorization.ts` (can-act).
 */
import {
  FINANCE_VOUCHER_FORMULA_FIELDS,
  FINANCE_VOUCHER_SOURCE_ATTRIBUTE_CODES,
  FINANCE_VOUCHER_SOURCE_FIELDS,
  FINANCE_VOUCHER_SOURCE_FIELD_LABELS,
  FINANCE_VOUCHER_SOURCE_FIELD_TYPES,
  PROCEDURE_ATTRIBUTE_TYPE_LABELS,
  PROCEDURE_FINANCE_VOUCHER_KINDS,
  PROCEDURE_LINKED_SOURCE_TYPE,
  PROCEDURE_FINANCE_VOUCHER_KIND_LABELS,
  PROCEDURE_FORMULA_MAX_LENGTH,
  PROCEDURE_STAGE_ORDER,
  PROCEDURE_STEP_FINANCE_VOUCHER_REQUESTED,
  buildFlowIndex,
  dominatorStepIds,
  evaluateFormula,
  formatFormulaVariable,
  isNumericAttributeType,
  parseFormula,
  possibleNextStepIds,
  type CreateProcedureStepInput,
  type FinanceVoucherFormulaField,
  type FinanceVoucherSourceField,
  type ProcedureAttributeDefinition,
  type ProcedureAttributeValue,
  type ProcedureDefinition,
  type ProcedureFinanceStepAssigneeSubject,
  type ProcedureFinanceVoucherRequestedPayload,
  type ProcedureFinanceVoucherRequestedValues,
  type ProcedureFormulaVariable,
  type ProcedureInstance,
  type ProcedureInstanceStep,
  type ProcedureStepDefinition,
  type ProcedureStepIntegration,
  type ProcedureValidationIssue,
  type ProcedureValidationReport,
} from '@enterprise-platform/contracts-procedure-engine';
import { ProcedureEngineError } from './procedure-engine.error.js';
import { amountAttributeFor, buildFinanceAllocations, isSplitFinanceStep } from './procedure-project-allocations.js';
import { livePath, type ProcedureWithdrawPlan } from './procedure-runtime-flow.js';

/** Tiền tố mọi lỗi công bố của bước Tài chính; `inspectDefinitionForPublish` dựa vào nó. */
export const FINANCE_STEP_ISSUE_PREFIX = 'Bước Tài chính';

/** Vai được phép ở bước Tài chính: R là người ghi sổ, I chỉ theo dõi. */
const FINANCE_STEP_ROLES: readonly string[] = ['R', 'I'];

export function isFinanceStep(step: { readonly integration?: ProcedureStepIntegration } | undefined): boolean {
  return step?.integration?.module === 'finance' && step.integration.action === 'voucher';
}

/** Bước Tài chính đang chờ Tài chính ghi sổ: không ai hoàn thành/duyệt được bằng tay. */
export function isFinanceStepWaiting(step: ProcedureInstanceStep | undefined): boolean {
  return (
    !!step &&
    isFinanceStep(step) &&
    (step.status === 'active' || step.status === 'ready') &&
    step.financeVoucher?.state !== 'posted'
  );
}

/**
 * Hồ sơ đã có phiếu bên Tài chính (ở bất kỳ bước Tài chính nào): huỷ hiệu lực phải hỏi Tài chính trước,
 * bất kể hồ sơ mở từ nguồn nào. Dựa vào `voucherId`, hoặc trạng thái linked/posted khi id chưa kịp ghi.
 */
export function hasFinanceVoucher(instance: Pick<ProcedureInstance, 'steps'>): boolean {
  return instance.steps.some(
    (step) =>
      !!step.financeVoucher &&
      (!!step.financeVoucher.voucherId || step.financeVoucher.state === 'linked' || step.financeVoucher.state === 'posted'),
  );
}

/* ------------------------------ Khoá thuộc tính ------------------------------ */

type ParsedKey = { scope: 'process'; code: string } | { scope: 'step'; stepRef: string; code: string };

/** `process:<code>` hoặc `step:<id hoặc mã bước>:<code>`. */
export function parseAttributeKey(key: string): ParsedKey | null {
  const parts = key.split(':');
  if (parts[0] === 'process' && parts.length === 2 && parts[1]) return { scope: 'process', code: parts[1] };
  if (parts[0] === 'step' && parts.length === 3 && parts[1] && parts[2]) {
    return { scope: 'step', stepRef: parts[1], code: parts[2] };
  }
  return null;
}

/* --------------------------------- Lưu nháp --------------------------------- */

/** Kiểm hình dạng cấu hình lúc lưu nháp. Luật về luồng chờ tới lúc công bố. */
export function validateStepIntegrationDraft(step: CreateProcedureStepInput): void {
  const integration = step.integration as unknown;
  if (integration === undefined || integration === null) return;
  const where = `Bước “${step.name}”`;
  if (typeof integration !== 'object') {
    throw new ProcedureEngineError('validation', `${where}: cấu hình tích hợp không hợp lệ.`);
  }
  const value = integration as Partial<ProcedureStepIntegration>;
  if (value.module !== 'finance' || value.action !== 'voucher') {
    throw new ProcedureEngineError('validation', `${where}: chỉ hỗ trợ tích hợp Tài chính (tạo phiếu).`);
  }
  if (!PROCEDURE_FINANCE_VOUCHER_KINDS.includes(value.voucherKind as never)) {
    throw new ProcedureEngineError('validation', `${where}: loại phiếu phải là phiếu chi hoặc phiếu thu.`);
  }
  if (value.mapping !== undefined) {
    if (!value.mapping || typeof value.mapping !== 'object' || Array.isArray(value.mapping)) {
      throw new ProcedureEngineError('validation', `${where}: bảng ánh xạ không hợp lệ.`);
    }
    for (const [field, key] of Object.entries(value.mapping)) {
      if (!FINANCE_VOUCHER_SOURCE_FIELDS.includes(field as FinanceVoucherSourceField)) {
        throw new ProcedureEngineError('validation', `${where}: trường phiếu “${field}” không hỗ trợ.`);
      }
      if (key === undefined || key === '') continue;
      if (typeof key !== 'string' || !parseAttributeKey(key)) {
        throw new ProcedureEngineError(
          'validation',
          `${where}: ánh xạ “${FINANCE_VOUCHER_SOURCE_FIELD_LABELS[field as FinanceVoucherSourceField]}” phải trỏ tới một thuộc tính.`,
        );
      }
    }
  }
  if (value.formulas !== undefined) {
    if (!value.formulas || typeof value.formulas !== 'object' || Array.isArray(value.formulas)) {
      throw new ProcedureEngineError('validation', `${where}: bảng công thức không hợp lệ.`);
    }
    for (const [field, source] of Object.entries(value.formulas)) {
      if (!FINANCE_VOUCHER_FORMULA_FIELDS.includes(field as FinanceVoucherFormulaField)) {
        throw new ProcedureEngineError('validation', `${where}: trường phiếu “${field}” không tính được bằng công thức.`);
      }
      if (source === undefined) continue;
      if (typeof source !== 'string' || source.length > PROCEDURE_FORMULA_MAX_LENGTH) {
        throw new ProcedureEngineError(
          'validation',
          `${where}: công thức “${FINANCE_VOUCHER_SOURCE_FIELD_LABELS[field as FinanceVoucherSourceField]}” phải là chuỗi tối đa ${PROCEDURE_FORMULA_MAX_LENGTH} ký tự.`,
        );
      }
    }
  }
  if (value.returnToStepId !== undefined && typeof value.returnToStepId !== 'string') {
    throw new ProcedureEngineError('validation', `${where}: bước nhận hồ sơ khi trả về không hợp lệ.`);
  }
  if (value.splitByProject !== undefined && typeof value.splitByProject !== 'boolean') {
    throw new ProcedureEngineError('validation', `${where}: công tắc “Tách phiếu theo dự án” không hợp lệ.`);
  }
  if (
    value.maxProjects !== undefined &&
    value.maxProjects !== null &&
    (!Number.isInteger(value.maxProjects) || (value.maxProjects as number) < 1)
  ) {
    throw new ProcedureEngineError('validation', `${where}: số dự án tối đa phải là số nguyên dương (bỏ trống = không giới hạn).`);
  }
}

/**
 * Chuẩn hoá cấu hình sau khi các bước đã có id: đổi mã bước sang id ở `returnToStepId`
 * và ở khoá `step:<mã>:<code>` trong ánh xạ (bước vừa thêm chưa có id lúc client gửi).
 */
export function normalizeStepIntegrations(steps: ProcedureStepDefinition[]): void {
  const idByRef = new Map<string, string>();
  for (const step of steps) {
    idByRef.set(step.id, step.id);
    idByRef.set(step.key.toUpperCase(), step.id);
  }
  const resolve = (ref: string) => idByRef.get(ref) ?? idByRef.get(ref.trim().toUpperCase()) ?? ref;
  for (const step of steps) {
    const integration = step.integration;
    if (!integration) continue;
    const mapping: Partial<Record<FinanceVoucherSourceField, string>> = {};
    for (const field of FINANCE_VOUCHER_SOURCE_FIELDS) {
      const key = integration.mapping?.[field]?.trim();
      if (!key) continue;
      const parsed = parseAttributeKey(key);
      mapping[field] = parsed?.scope === 'step' ? `step:${resolve(parsed.stepRef)}:${parsed.code}` : key;
    }
    const formulas: Partial<Record<FinanceVoucherFormulaField, string>> = {};
    for (const field of FINANCE_VOUCHER_FORMULA_FIELDS) {
      const source = integration.formulas?.[field];
      // Giữ cả công thức đang soạn dở (khác rỗng) để lưu nháp được; kiểm cú pháp ở lúc công bố.
      if (typeof source === 'string' && source.trim()) formulas[field] = source.trim();
    }
    const returnTo = integration.returnToStepId?.trim();
    const split = integration.splitByProject === true;
    step.integration = {
      module: 'finance',
      action: 'voucher',
      voucherKind: integration.voucherKind,
      ...(Object.keys(mapping).length ? { mapping } : {}),
      ...(Object.keys(formulas).length ? { formulas } : {}),
      ...(returnTo ? { returnToStepId: resolve(returnTo) } : {}),
      ...(split ? { splitByProject: true } : {}),
      ...(split && Number.isInteger(integration.maxProjects) && (integration.maxProjects as number) > 0
        ? { maxProjects: integration.maxProjects }
        : {}),
    };
  }
}

/* --------------------------------- Công bố --------------------------------- */

interface AttributeCandidate {
  readonly key: string;
  readonly attribute: ProcedureAttributeDefinition;
}

/** Thuộc tính đọc được khi hồ sơ tới bước: của quy trình, hoặc của bước chắc chắn đã đi qua. */
function attributesBefore(definition: ProcedureDefinition, before: ReadonlySet<string>): AttributeCandidate[] {
  const candidates: AttributeCandidate[] = (definition.attributes ?? []).map((attribute) => ({
    key: `process:${attribute.code}`,
    attribute,
  }));
  for (const step of definition.steps) {
    if (!before.has(step.id)) continue;
    for (const attribute of step.attributes ?? []) {
      candidates.push({ key: `step:${step.id}:${attribute.code}`, attribute });
    }
  }
  return candidates;
}

function autoMatch(field: FinanceVoucherSourceField, candidates: readonly AttributeCandidate[]): AttributeCandidate | undefined {
  for (const code of FINANCE_VOUCHER_SOURCE_ATTRIBUTE_CODES[field]) {
    const match = candidates.find(
      (candidate) =>
        candidate.attribute.code.toLowerCase() === code &&
        FINANCE_VOUCHER_SOURCE_FIELD_TYPES[field].includes(candidate.attribute.type),
    );
    if (match) return match;
  }
  return undefined;
}

/** Các bước có thể đi tới SAU một bước (không gồm chính nó). */
function stepsAfter(definition: ProcedureDefinition, stepId: string): Set<string> {
  const index = buildFlowIndex(definition.steps, definition.gateways);
  const seen = new Set<string>();
  const queue = [stepId];
  while (queue.length) {
    const current = queue.shift() as string;
    for (const next of possibleNextStepIds(index, current)) {
      if (!next || seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  seen.delete(stepId);
  return seen;
}

/** Khoá thuộc tính hồ sơ của một biến công thức (`process:<code>` hoặc `step:<id bước>:<code>`); undefined nếu bước lạ. */
function formulaVariableKey(variable: ProcedureFormulaVariable, stepIdOfKey: (stepKey: string) => string | undefined): string | undefined {
  if (!variable.stepKey) return `process:${variable.code}`;
  const stepId = stepIdOfKey(variable.stepKey);
  return stepId ? `step:${stepId}:${variable.code}` : undefined;
}

/** Lỗi của một công thức trường phiếu: cú pháp, biến không tồn tại, sai kiểu, hoặc chưa chắc đã nhập trước bước. */
function formulaIssues(
  source: string,
  definition: ProcedureDefinition,
  candidates: readonly AttributeCandidate[],
  before: ReadonlySet<string>,
): string[] {
  const parsed = parseFormula(source);
  if (!parsed.ok) return [`sai cú pháp. ${parsed.error.message}`];
  const stepByKey = new Map(definition.steps.map((step) => [step.key.trim().toUpperCase(), step]));
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const variable of parsed.variables) {
    const shown = formatFormulaVariable(variable);
    if (seen.has(shown)) continue;
    seen.add(shown);
    const owning = variable.stepKey ? stepByKey.get(variable.stepKey.trim().toUpperCase()) : undefined;
    if (variable.stepKey && !owning) {
      issues.push(`biến ${shown} trỏ tới bước “${variable.stepKey}” không tồn tại.`);
      continue;
    }
    if (owning && !before.has(owning.id)) {
      issues.push(`biến ${shown} thuộc bước “${owning.name}” không chắc chắn đã đi qua trước bước Tài chính.`);
      continue;
    }
    const key = formulaVariableKey(variable, () => owning?.id);
    const target = candidates.find((candidate) => candidate.key === key);
    if (!target) {
      issues.push(`biến ${shown} không tồn tại hoặc không chắc chắn đã nhập trước bước này.`);
      continue;
    }
    if (!isNumericAttributeType(target.attribute.type)) {
      issues.push(
        `biến ${shown} (“${target.attribute.name}”) kiểu ${PROCEDURE_ATTRIBUTE_TYPE_LABELS[target.attribute.type]} không dùng được; chỉ nhận Số, Số tiền, Phần trăm.`,
      );
    }
  }
  return issues;
}

/**
 * Luật công bố của bước Tài chính. Trả lỗi và cảnh báo thay vì ném, cùng khuôn với
 * `collectFlowIssues`. Mọi thông điệp mở đầu bằng `FINANCE_STEP_ISSUE_PREFIX`.
 */
export function collectFinanceStepIssues(definition: ProcedureDefinition): ProcedureValidationReport {
  const errors: ProcedureValidationIssue[] = [];
  const warnings: ProcedureValidationIssue[] = [];
  const financeSteps = definition.steps.filter((step) => isFinanceStep(step));
  if (!financeSteps.length) return { errors, warnings };
  const financeIds = new Set(financeSteps.map((step) => step.id));
  const index = buildFlowIndex(definition.steps, definition.gateways);

  for (const step of financeSteps) {
    const integration = step.integration as ProcedureStepIntegration;
    const at = { stepId: step.id };
    const prefix = `${FINANCE_STEP_ISSUE_PREFIX} “${step.name}”`;

    // Vai: phải có R (người ghi sổ); chỉ R và I. Vai khác (S/E/C/A) sẽ là pha người
    // phải bấm hoàn thành/duyệt — ở bước chờ Tài chính thì không ai bấm được.
    if (!step.assignments.some((assignment) => assignment.role === 'R')) {
      errors.push({ level: 'error', message: `${prefix}: cần gán vai R (người ghi sổ).`, ...at });
    }
    const extraRoles = [...new Set(step.assignments.map((assignment) => assignment.role))].filter(
      (role) => !FINANCE_STEP_ROLES.includes(role),
    );
    if (extraRoles.length) {
      errors.push({
        level: 'error',
        message: `${prefix}: chỉ được gán vai R và I (đang có ${extraRoles.join(', ')}).`,
        ...at,
      });
    }

    // Một hồ sơ một phiếu, và bước Tài chính là bước có hành động cuối cùng.
    const after = stepsAfter(definition, step.id);
    const laterFinance = [...after].filter((id) => financeIds.has(id));
    if (laterFinance.length) {
      const names = laterFinance.map((id) => definition.steps.find((item) => item.id === id)?.name ?? '?');
      errors.push({
        level: 'error',
        message: `${prefix}: một đường đi chỉ được có một bước Tài chính (sau bước này còn “${names.join('”, “')}”).`,
        ...at,
      });
    } else if (after.size) {
      errors.push({
        level: 'error',
        message: `${prefix}: phải là bước có hành động cuối cùng của quy trình; sau bước này không được còn bước nào.`,
        ...at,
      });
    }

    // Thuộc tính: chỉ đọc được của quy trình hoặc của bước chắc chắn đã đi qua.
    const before = dominatorStepIds(index, step.id);
    const candidates = attributesBefore(definition, before);
    for (const field of FINANCE_VOUCHER_SOURCE_FIELDS) {
      const mapped = integration.mapping?.[field];
      const label = FINANCE_VOUCHER_SOURCE_FIELD_LABELS[field];
      const formula = FINANCE_VOUCHER_FORMULA_FIELDS.includes(field as FinanceVoucherFormulaField)
        ? integration.formulas?.[field as FinanceVoucherFormulaField]
        : undefined;
      if (formula) {
        // Công thức thay cho ánh xạ: kiểm cú pháp và mọi biến phải là thuộc tính số chắc chắn đã nhập trước bước này.
        for (const message of formulaIssues(formula, definition, candidates, before)) {
          errors.push({ level: 'error', message: `${prefix}: công thức “${label}”: ${message}`, ...at });
        }
        continue;
      }
      if (mapped) {
        const parsed = parseAttributeKey(mapped);
        const target = candidates.find((candidate) => candidate.key === mapped);
        if (!target) {
          const ownStep = parsed?.scope === 'step' && parsed.stepRef === step.id;
          errors.push({
            level: 'error',
            message: ownStep
              ? `${prefix}: “${label}” không lấy được từ thuộc tính của chính bước Tài chính; hãy nhập ở bước trước.`
              : `${prefix}: “${label}” trỏ tới thuộc tính không tồn tại hoặc không chắc chắn đã nhập trước bước này.`,
            ...at,
          });
          continue;
        }
        if (!FINANCE_VOUCHER_SOURCE_FIELD_TYPES[field].includes(target.attribute.type)) {
          errors.push({
            level: 'error',
            message: `${prefix}: “${label}” không nhận thuộc tính kiểu này (“${target.attribute.name}”).`,
            ...at,
          });
        }
        continue;
      }
      if (field === 'amount' && !autoMatch(field, candidates)) {
        errors.push({
          level: 'error',
          message: `${prefix}: cần thuộc tính số tiền (kiểu Số tiền hoặc Số) nhập trước bước này — ánh xạ “Số tiền” hoặc đặt mã so_tien.`,
          ...at,
        });
      }
    }

    if (integration.splitByProject) {
      // Tách phiếu theo dự án: số tiền mỗi phiếu là số tiền của dòng, số tiền hồ sơ là tổng các dòng (server tự ghi vào thuộc tính
      // số tiền cấp quy trình). Nên số tiền phải đọc từ một thuộc tính cấp quy trình và không tính bằng công thức.
      if (integration.formulas?.amount) {
        errors.push({
          level: 'error',
          message: `${prefix}: đã bật “Tách phiếu theo dự án” thì số tiền lấy theo từng dự án, không dùng công thức số tiền.`,
          ...at,
        });
      }
      const amountTarget = amountAttributeFor(integration, definition.attributes ?? []);
      if (!amountTarget) {
        errors.push({
          level: 'error',
          message: `${prefix}: “Tách phiếu theo dự án” cần thuộc tính số tiền CẤP QUY TRÌNH (kiểu Số tiền hoặc Số, mã so_tien hoặc ánh xạ “Số tiền”); số tiền này tự bằng tổng các dự án.`,
          ...at,
        });
      }
    }

    if (integration.returnToStepId && !before.has(integration.returnToStepId)) {
      errors.push({
        level: 'error',
        message: `${prefix}: bước nhận hồ sơ khi trả về phải là bước chắc chắn đã đi qua trước bước này.`,
        ...at,
      });
    }

    // Quy trình không đọc được quyền của Tài chính (thuộc Platform/Core, không có đường
    // đọc nội bộ cho Quy trình) — nhắc người thiết kế thay vì kiểm.
    warnings.push({
      level: 'warning',
      message: `${prefix}: người giữ vai R phải có quyền ${
        integration.voucherKind === 'PAYMENT' ? 'finance.payment.approve' : 'finance.receipt.approve'
      } bên Tài chính mới ghi sổ được ${PROCEDURE_FINANCE_VOUCHER_KIND_LABELS[integration.voucherKind].toLowerCase()}.`,
      ...at,
    });
  }
  return { errors, warnings };
}

/* ------------------------------- Lúc chạy ------------------------------- */

function textOf(value: ProcedureAttributeValue | undefined, attribute?: ProcedureAttributeDefinition): string | null {
  if (!value) return null;
  switch (value.type) {
    case 'text':
    case 'date':
      return value.value.trim() || null;
    case 'select':
      return attribute?.options?.find((option) => option.code === value.value)?.label ?? (value.value || null);
    case 'user':
      return value.label?.trim() || value.value || null;
    case 'number':
    case 'money':
    case 'percent':
      return String(value.value);
    default:
      return null;
  }
}

function amountOf(value: ProcedureAttributeValue | undefined): number | null {
  if (!value) return null;
  if ((value.type === 'money' || value.type === 'number') && Number.isFinite(value.value)) return value.value;
  return null;
}

interface InstanceSlot {
  readonly key: string;
  readonly attribute: ProcedureAttributeDefinition;
}

/** Thuộc tính của hồ sơ đọc được ở bước: của quy trình, và của các bước đã đi qua trước nó. */
function instanceSlotsBefore(instance: ProcedureInstance, step: ProcedureInstanceStep): InstanceSlot[] {
  const slots: InstanceSlot[] = (instance.flow?.attributes ?? []).map((attribute) => ({
    key: `process:${attribute.code}`,
    attribute,
  }));
  const path = livePath(instance).map((entry) => entry.stepInstanceId);
  const position = path.lastIndexOf(step.id);
  const passed = new Set(position < 0 ? path : path.slice(0, position));
  // Bước đi qua gần nhất đứng trước: khi trùng mã, giá trị mới nhất thắng.
  const ordered = [...instance.steps]
    .filter((candidate) => passed.has(candidate.id) && candidate.id !== step.id)
    .sort((left, right) => right.order - left.order);
  for (const candidate of ordered) {
    for (const attribute of candidate.attributes ?? []) {
      slots.push({ key: `step:${candidate.definitionStepId}:${attribute.code}`, attribute });
    }
  }
  return slots;
}

/** Tính công thức của trường phiếu trên giá trị thuộc tính của hồ sơ; null khi không tính ra (biến trống, chia 0...). */
function evaluateVoucherFormula(source: string, instance: ProcedureInstance, slots: readonly InstanceSlot[]): number | null {
  const resolve = (variable: ProcedureFormulaVariable): number | undefined => {
    let key: string;
    if (variable.stepKey) {
      const owning = instance.steps.find((candidate) => candidate.key.trim().toUpperCase() === variable.stepKey?.trim().toUpperCase());
      if (!owning) return undefined;
      key = `step:${owning.definitionStepId}:${variable.code}`;
    } else {
      key = `process:${variable.code}`;
    }
    // Chỉ đọc thuộc tính bước tới được: của quy trình hoặc của bước đã đi qua.
    if (!slots.some((slot) => slot.key === key)) return undefined;
    const value = instance.attributeValues?.[key]?.value;
    if (!value) return undefined;
    return (value.type === 'number' || value.type === 'money' || value.type === 'percent') && Number.isFinite(value.value)
      ? value.value
      : undefined;
  };
  return evaluateFormula(source, resolve) ?? null;
}

/** Giá trị gửi sang Tài chính: theo ánh xạ của bước, thiếu thì tự khớp theo mã chuẩn. */
export function resolveFinanceVoucherValues(
  instance: ProcedureInstance,
  step: ProcedureInstanceStep,
): ProcedureFinanceVoucherRequestedValues {
  const slots = instanceSlotsBefore(instance, step);
  const valueAt = (key: string) => instance.attributeValues?.[key]?.value;
  const pick = (field: FinanceVoucherSourceField): { value?: ProcedureAttributeValue; attribute?: ProcedureAttributeDefinition } => {
    const mapped = step.integration?.mapping?.[field];
    if (mapped) {
      return { value: valueAt(mapped), attribute: slots.find((slot) => slot.key === mapped)?.attribute };
    }
    for (const code of FINANCE_VOUCHER_SOURCE_ATTRIBUTE_CODES[field]) {
      for (const slot of slots) {
        if (slot.attribute.code.toLowerCase() !== code) continue;
        if (!FINANCE_VOUCHER_SOURCE_FIELD_TYPES[field].includes(slot.attribute.type)) continue;
        const value = valueAt(slot.key);
        if (value !== undefined) return { value, attribute: slot.attribute };
      }
    }
    return {};
  };
  const text = (field: FinanceVoucherSourceField) => {
    const { value, attribute } = pick(field);
    return textOf(value, attribute);
  };
  const date = pick('voucherDate').value;
  const formulaAmount = step.integration?.formulas?.amount;
  return {
    amount: formulaAmount ? evaluateVoucherFormula(formulaAmount, instance, slots) : amountOf(pick('amount').value),
    content: text('content'),
    counterpartyName: text('counterpartyName'),
    counterpartyAccountNo: text('counterpartyAccountNo'),
    counterpartyBank: text('counterpartyBank'),
    voucherDate: date?.type === 'date' && /^\d{4}-\d{2}-\d{2}/.test(date.value) ? date.value.slice(0, 10) : null,
  };
}

function rAssignees(step: ProcedureInstanceStep): {
  ids: string[];
  subjects: ProcedureFinanceStepAssigneeSubject[];
  label?: string;
} {
  const assignments = step.assignments.filter((assignment) => assignment.role === 'R');
  const ids = [...new Set(assignments.filter((item) => item.subjectType === 'user').map((item) => item.subjectId))];
  const subjects = assignments
    .filter((item) => item.subjectType !== 'user' && item.subjectType !== 'everyone' && item.subjectId)
    .map((item) => ({ subjectType: item.subjectType, subjectId: item.subjectId, subjectLabel: item.subjectLabel }));
  const labels = [...new Set(assignments.map((item) => item.subjectLabel?.trim()).filter((label): label is string => !!label))];
  return { ids, subjects, label: labels.length ? labels.join(', ') : undefined };
}

export function buildFinanceVoucherRequestedPayload(
  instance: ProcedureInstance,
  step: ProcedureInstanceStep,
): ProcedureFinanceVoucherRequestedPayload {
  const integration = step.integration as ProcedureStepIntegration;
  const voucher = step.financeVoucher;
  const assignees = rAssignees(step);
  const start = [...instance.activity].reverse().find((entry) => entry.action === 'start');
  // Hồ sơ sinh từ một công việc Workspace thì phiếu hạch toán cho công việc đó. Hồ sơ mở thủ công kèm dự án thì Workspace tự
  // tạo công việc rồi báo về: khi đã liên kết xong, phiếu cũng hạch toán cho công việc ấy (chi phí thực tế của công việc), không
  // chỉ dừng ở dự án. Chưa liên kết xong thì chỉ có dự án. Liên kết đã xong đứng trước công việc nguồn: hồ sơ mở từ công
  // việc rồi được đổi dự án / công việc thì công việc nguồn đã bị xoá.
  const link = instance.workspaceLink;
  const workItemId =
    link?.status === 'linked' && link.workItemId
      ? link.workItemId
      : instance.sourceType === 'workspace_work_item'
        ? instance.sourceId
        : undefined;
  const values = resolveFinanceVoucherValues(instance, step);
  // Tách phiếu theo dự án: mỗi dòng phân bổ một phiếu; số tiền hồ sơ là tổng các dòng.
  const allocations = isSplitFinanceStep(instance, step) ? buildFinanceAllocations(instance, values) : undefined;
  return {
    instanceId: instance.id,
    instanceCode: instance.code,
    instanceTitle: instance.title,
    definitionId: instance.definitionId,
    definitionName: instance.definitionName,
    stepInstanceId: step.id,
    stepName: step.name,
    activation: voucher?.activation ?? 1,
    voucherKind: integration.voucherKind,
    values: allocations ? { ...values, amount: allocations.reduce((sum, item) => sum + item.amount, 0) } : values,
    ...(instance.workspaceLink?.projectId ? { projectId: instance.workspaceLink.projectId } : {}),
    ...(workItemId ? { workItemId } : {}),
    initiatedBy: instance.initiatedBy,
    ...(start?.actorName ? { initiatedByName: start.actorName } : {}),
    assigneeIds: assignees.ids,
    assigneeSubjects: assignees.subjects,
    ...(assignees.label ? { assigneeLabel: assignees.label } : {}),
    requestedAt: voucher?.requestedAt ?? step.startedAt ?? instance.startedAt,
    ...(allocations?.length ? { allocations } : {}),
  };
}

export interface FinanceStepOutboxEvent {
  readonly type: typeof PROCEDURE_STEP_FINANCE_VOUCHER_REQUESTED;
  readonly aggregateId: string;
  readonly payload: ProcedureFinanceVoucherRequestedPayload;
}

/**
 * Sự kiện yêu cầu tạo phiếu, suy từ hai bản chụp trước/sau của một transaction:
 * phát đúng một lần cho mỗi lần bước Tài chính được kích hoạt (`activation` tăng).
 */
export function financeStepEvents(
  before: readonly ProcedureInstance[],
  after: readonly ProcedureInstance[],
): FinanceStepOutboxEvent[] {
  const previous = new Map(before.map((instance) => [instance.id, instance]));
  const events: FinanceStepOutboxEvent[] = [];
  for (const instance of after) {
    if (instance.status !== 'running') continue;
    const step = instance.steps.find((candidate) => candidate.id === instance.currentStepId);
    if (!step || !isFinanceStep(step) || step.financeVoucher?.state !== 'requested') continue;
    const prior = previous.get(instance.id)?.steps.find((candidate) => candidate.id === step.id);
    if (prior?.financeVoucher?.activation === step.financeVoucher.activation) continue;
    events.push({
      type: PROCEDURE_STEP_FINANCE_VOUCHER_REQUESTED,
      aggregateId: instance.id,
      payload: buildFinanceVoucherRequestedPayload(instance, step),
    });
  }
  return events;
}

/* --------------------------- Huỷ ghi sổ (mở lại hồ sơ) --------------------------- */

/** Nhãn nguồn hồ sơ chưa hỗ trợ mở lại, để nói rõ lý do với kế toán. */
const UNPOST_UNSUPPORTED_SOURCES: Readonly<Record<string, string>> = {
  hrm_request: 'đơn từ Nhân sự',
  finance_voucher: 'phiếu Tài chính',
  maintenance_occurrence: 'Bảo trì',
  auto_from_parent: 'xin vật tư (Kho)',
  workspace_standalone_task: 'việc ngoài dự án',
  crm_quote: 'Bán hàng',
  crm_order_credit: 'Bán hàng',
  crm_tender_plan: 'Bán hàng',
  crm_business_plan: 'Bán hàng',
  crm_contract_approval: 'Bán hàng',
  crm_order_approval: 'Bán hàng',
  oneoffice_history: 'lịch sử 1Office',
};

/** Kết quả đánh giá huỷ ghi sổ: có kế hoạch mở lại, hoặc lý do không mở lại được. */
export type FinanceUnpostEvaluation =
  | { readonly allowed: true; readonly plan: ProcedureWithdrawPlan; readonly step: ProcedureInstanceStep }
  /** Bước tách phiếu theo dự án còn đang chờ (chưa đủ phiếu ghi sổ): huỷ ghi sổ một phiếu không phải mở lại hồ sơ. */
  | { readonly allowed: true; readonly plan?: undefined; readonly step: ProcedureInstanceStep }
  | { readonly allowed: false; readonly reason: string };

/** Bước kế tiếp còn nguyên chưa ai đụng tới: đúng tinh thần điều kiện của `findWithdrawPlan` (kind `step`). */
function untouchedNextStep(step: ProcedureInstanceStep, instance: ProcedureInstance): boolean {
  if (step.integration || step.linkedDefinitionId || step.financeVoucher) return false;
  if (step.status !== 'active' && step.status !== 'ready') return false;
  const stages = PROCEDURE_STAGE_ORDER.filter((role) => step.assignments.some((assignment) => assignment.role === role));
  if ((step.currentRoleStage ?? null) !== (stages[0] ?? null)) return false;
  return !(instance.subtasks ?? []).some((subtask) => subtask.stepInstanceId === step.id);
}

/**
 * Hồ sơ có mở lại được về bước Tài chính (vì phiếu của bước vừa được huỷ ghi sổ) không, và nếu được thì mở lại chỗ nào.
 *
 * Điều kiện, tất cả cùng đúng:
 * - Hồ sơ còn, chưa xoá, đang chạy hoặc đã hoàn thành (đã từ chối / huỷ / huỷ hiệu lực thì không).
 * - Bước là bước Tài chính đã đóng với phiếu `posted` ĐÚNG lần kích hoạt `activation` (lần cũ thì phiếu đã sang xử lý khác).
 * - Các bước sau bước Tài chính trên đường đã đi chưa ai đụng tới: hồ sơ đã hoàn thành thì không còn bước nào sau nó; hồ sơ đang
 *   chạy thì chỉ có một bước kế tiếp, là bước hiện tại và còn nguyên (pha đầu, không đầu việc, không liên kết ra nơi khác).
 * - Không có hồ sơ xin vật tư đã sinh từ hồ sơ này (vật tư có thể đã xuất kho), hay hồ sơ nối tiếp còn chạy hoặc đã hoàn thành.
 * - Hồ sơ ĐÃ HOÀN THÀNH mà có module khác đã nhận kết quả thì chỉ mở lại được khi module đó biết mở lại: hiện là công việc
 *   Workspace trong dự án (và hồ sơ mở tay). Nguồn khác (Nhân sự, Bảo trì, Bán hàng, Kho...) phải huỷ hiệu lực hồ sơ.
 */
export function evaluateFinanceUnpost(
  instances: readonly ProcedureInstance[],
  instance: ProcedureInstance | undefined,
  stepInstanceId: string,
  activation: number,
): FinanceUnpostEvaluation {
  const refuse = (reason: string): FinanceUnpostEvaluation => ({ allowed: false, reason });
  if (!instance || instance.deletion) return refuse('Không tìm thấy hồ sơ quy trình.');
  if (instance.status !== 'completed' && instance.status !== 'running') {
    return refuse(`Hồ sơ ${instance.code} đã ${instance.status === 'reversed' ? 'huỷ hiệu lực' : 'kết thúc không hoàn thành'}; không mở lại được.`);
  }
  const step = instance.steps.find((candidate) => candidate.id === stepInstanceId);
  if (!step || !isFinanceStep(step)) return refuse(`Bước ${stepInstanceId} không phải bước Tài chính của hồ sơ ${instance.code}.`);
  const voucher = step.financeVoucher;
  // Hồ sơ nhiều dự án đang ở bước Tài chính (còn phiếu chưa ghi sổ): phiếu đã ghi sổ huỷ ghi sổ được ngay, hồ sơ vẫn ở bước này.
  if (
    voucher?.vouchers?.length &&
    instance.status === 'running' &&
    instance.currentStepId === step.id &&
    isFinanceStepWaiting(step)
  ) {
    if (voucher.activation !== activation) return refuse(`Hồ sơ ${instance.code} đã sang lần xử lý khác ở bước “${step.name}”; tải lại phiếu.`);
    if (!voucher.vouchers.some((item) => item.state === 'posted')) {
      return refuse(`Hồ sơ ${instance.code} chưa có phiếu nào đã ghi sổ ở bước “${step.name}”.`);
    }
    return { allowed: true, step };
  }
  if (!voucher || voucher.state !== 'posted' || step.status !== 'completed') {
    return refuse(`Phiếu của bước “${step.name}” chưa ghi sổ nên hồ sơ ${instance.code} không có gì để mở lại.`);
  }
  if (voucher.activation !== activation) {
    return refuse(`Hồ sơ ${instance.code} đã sang lần xử lý khác ở bước “${step.name}”; tải lại phiếu.`);
  }
  const children = instances.filter(
    (candidate) =>
      candidate.sourceType === 'auto_from_parent' &&
      candidate.sourceId === instance.id &&
      (candidate.status === 'running' || candidate.status === 'completed'),
  );
  if (children.length > 0) {
    return refuse(
      `Không mở lại được hồ sơ ${instance.code}: còn hồ sơ xin vật tư ${children.map((child) => child.code).join(', ')} đang chạy hoặc đã xuất kho.`,
    );
  }
  const linked = instances.filter(
    (candidate) =>
      candidate.sourceType === PROCEDURE_LINKED_SOURCE_TYPE &&
      candidate.sourceId === instance.id &&
      !candidate.deletion &&
      (candidate.status === 'running' || candidate.status === 'completed'),
  );
  if (linked.length > 0) {
    return refuse(
      `Không mở lại được hồ sơ ${instance.code}: còn hồ sơ nối tiếp ${linked.map((child) => child.code).join(', ')} đang chạy hoặc đã hoàn thành.`,
    );
  }
  if (instance.status === 'completed' && instance.sourceType && UNPOST_UNSUPPORTED_SOURCES[instance.sourceType]) {
    return refuse(
      `Hồ sơ ${instance.code} thuộc nguồn ${UNPOST_UNSUPPORTED_SOURCES[instance.sourceType]} đã nhận kết quả hoàn thành và chưa hỗ trợ mở lại; muốn đảo phiếu hãy huỷ hiệu lực hồ sơ.`,
    );
  }

  const path = livePath(instance);
  let position = -1;
  path.forEach((entry, index) => {
    if (entry.stepInstanceId === step.id) position = index;
  });
  if (position < 0) return refuse(`Bước “${step.name}” không còn nằm trên đường đi của hồ sơ ${instance.code}.`);
  const later = path.slice(position + 1);
  let nextStepId: string | undefined;
  if (instance.status === 'completed') {
    if (later.length > 0) return refuse(`Hồ sơ ${instance.code} đã đi tiếp sau bước “${step.name}”; không mở lại được.`);
  } else {
    const next = later.length === 1 ? instance.steps.find((candidate) => candidate.id === later[0]?.stepInstanceId) : undefined;
    if (!next || instance.currentStepId !== next.id || !untouchedNextStep(next, instance)) {
      return refuse(`Bước sau “${step.name}” của hồ sơ ${instance.code} đã được xử lý; không mở lại được.`);
    }
    nextStepId = next.id;
  }
  const stage = PROCEDURE_STAGE_ORDER.find((role) => step.assignments.some((assignment) => assignment.role === role)) ?? null;
  return {
    allowed: true,
    step,
    plan: { kind: 'step', stepId: step.id, stepName: step.name, stage, ...(nextStepId ? { nextStepId } : {}) },
  };
}
