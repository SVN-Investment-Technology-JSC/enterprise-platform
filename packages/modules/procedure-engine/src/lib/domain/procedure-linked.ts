import {
  buildFlowIndex,
  effectiveLinkedOptions,
  firstFlowStepId,
  isBlankAttributeValue,
  isProcedureLinkedInitiator,
  planLinkedAttributeCopy,
  PROCEDURE_LINKED_SKIP_REASON_LABELS,
  PROCEDURE_LINKED_SOURCE_TYPE,
  type CreateProcedureStepInput,
  type ProcedureAttributeDefinition,
  type ProcedureAttributeValueRecord,
  type ProcedureDefinition,
  type ProcedureInstance,
  type ProcedureLinkedAttributeMapEntry,
  type ProcedureLinkedAttributeSkip,
  type ProcedureLinkedInstanceRef,
  type ProcedureLinkedOptions,
  type ProcedureValidationIssue,
} from '@enterprise-platform/contracts-procedure-engine';
import { canViewProcedureInstance, type ProcedureActor } from './procedure-authorization.js';
import { ProcedureEngineError } from './procedure-engine.error.js';
import { needsManagerChain } from './procedure-runtime-flow.js';

const MAX_MAP_ENTRIES = 50;

/* ------------------------------------------------------------------ Cấu hình */

/**
 * Chuẩn hoá cấu hình hồ sơ nối tiếp của một bước khi lưu nháp.
 *
 * - Bước không có quy trình nối tiếp thì bỏ cấu hình (không báo lỗi): bỏ chọn quy trình nối tiếp hay xoá quy trình đích
 *   không được làm hỏng lần lưu ma trận kế tiếp.
 * - Cấu hình trùng mặc định ("Hệ thống", không chép, không ánh xạ) cũng bỏ, để bước cũ không đổi dữ liệu.
 */
export function normalizeLinkedOptions(
  raw: ProcedureLinkedOptions | null | undefined,
  linkedDefinitionId: string | undefined,
): ProcedureLinkedOptions | undefined {
  if (!raw || !linkedDefinitionId) return undefined;
  const attributeMap: ProcedureLinkedAttributeMapEntry[] = [];
  const seen = new Set<string>();
  for (const entry of raw.attributeMap ?? []) {
    const from = entry.from.trim();
    const to = typeof entry.to === 'string' ? entry.to.trim() || null : null;
    const key = `${from}>${to ?? ''}`;
    if (!from || seen.has(key)) continue;
    seen.add(key);
    attributeMap.push({ from, to });
  }
  const initiator = raw.initiator === 'parent_initiator' ? 'parent_initiator' : 'system';
  if (initiator === 'system' && raw.copyMatchingAttributes !== true && attributeMap.length === 0) return undefined;
  return {
    initiator,
    ...(typeof raw.copyMatchingAttributes === 'boolean' ? { copyMatchingAttributes: raw.copyMatchingAttributes } : {}),
    ...(attributeMap.length ? { attributeMap } : {}),
  };
}

/** Kiểm hình dạng cấu hình hồ sơ nối tiếp của một bước (lúc lưu nháp). Không kiểm quy trình đích: nó có thể đổi. */
export function validateLinkedOptionsDraft(step: Pick<CreateProcedureStepInput, 'name' | 'linkedOptions'>): void {
  const options = step.linkedOptions as unknown;
  if (options === undefined || options === null) return;
  const fail = (reason: string): never => {
    throw new ProcedureEngineError('validation', `Cấu hình hồ sơ nối tiếp của bước “${step.name}”: ${reason}.`);
  };
  if (typeof options !== 'object' || Array.isArray(options)) return fail('không hợp lệ');
  const value = options as Record<string, unknown>;
  if (!isProcedureLinkedInitiator(value['initiator'])) return fail('người khởi tạo không hợp lệ');
  if (value['copyMatchingAttributes'] !== undefined && typeof value['copyMatchingAttributes'] !== 'boolean') {
    return fail('tuỳ chọn chép thuộc tính trùng mã không hợp lệ');
  }
  const map = value['attributeMap'];
  if (map === undefined || map === null) return;
  if (!Array.isArray(map)) return fail('bảng ánh xạ thuộc tính không hợp lệ');
  if (map.length > MAX_MAP_ENTRIES) return fail(`bảng ánh xạ có tối đa ${MAX_MAP_ENTRIES} dòng`);
  const targets = new Set<string>();
  for (const entry of map as unknown[]) {
    if (!entry || typeof entry !== 'object') return fail('dòng ánh xạ không hợp lệ');
    const { from, to } = entry as { from?: unknown; to?: unknown };
    if (typeof from !== 'string' || !from.trim()) return fail('dòng ánh xạ thiếu thuộc tính nguồn');
    if (to !== null && to !== undefined && typeof to !== 'string') return fail('dòng ánh xạ có thuộc tính đích không hợp lệ');
    const target = typeof to === 'string' ? to.trim() : '';
    if (!target) continue;
    if (targets.has(target)) return fail(`thuộc tính đích “${target}” được ánh xạ hai lần`);
    targets.add(target);
  }
}

/**
 * Mã nguồn của bảng ánh xạ phải là thuộc tính cấp quy trình của chính quy trình này. Chạy sau khi đã chốt danh sách
 * thuộc tính (client cũ không gửi `attributes` thì server giữ danh sách đang có).
 */
export function assertLinkedAttributeSources(
  steps: readonly { readonly name: string; readonly linkedOptions?: ProcedureLinkedOptions }[],
  processAttributes: readonly ProcedureAttributeDefinition[] | undefined,
): void {
  const codes = new Set((processAttributes ?? []).map((attribute) => attribute.code));
  for (const step of steps) {
    const missing = [
      ...new Set((step.linkedOptions?.attributeMap ?? []).map((entry) => entry.from).filter((code) => !codes.has(code))),
    ];
    if (missing.length) {
      throw new ProcedureEngineError(
        'validation',
        `Cấu hình hồ sơ nối tiếp của bước “${step.name}” ánh xạ thuộc tính không có trong quy trình: ${missing.join(', ')}. Hãy sửa ánh xạ trong “Cấu hình bước”.`,
      );
    }
  }
}

/* ------------------------------------------------------------------ Chuỗi quản lý */

type LinkedStep = { readonly linkedDefinitionId?: string; readonly linkedOptions?: ProcedureLinkedOptions };

/** Có bước nào mở hồ sơ nối tiếp với người khởi tạo cha mà quy trình nối tiếp có phân công "quản lý trực tiếp" không. */
export function linkedStepsNeedManagerChain(
  steps: readonly LinkedStep[],
  definitions: readonly ProcedureDefinition[],
): boolean {
  return steps.some((step) => {
    if (!step.linkedDefinitionId || effectiveLinkedOptions(step.linkedOptions).initiator !== 'parent_initiator') {
      return false;
    }
    const linked = definitions.find((candidate) => candidate.id === step.linkedDefinitionId);
    return !!linked?.steps.some((item) =>
      item.assignments.some((assignment) => assignment.subjectType === 'initiator_manager'),
    );
  });
}

/**
 * Cần hỏi Core chuỗi quản lý trước transaction không: hồ sơ tự cần, hoặc hồ sơ sẽ mở hồ sơ nối tiếp kế thừa người
 * khởi tạo mà quy trình nối tiếp cần quản lý trực tiếp. Người khởi tạo con trùng người khởi tạo cha nên dùng lại đúng
 * chuỗi đã nạp.
 */
export function needsManagerChainIncludingLinked(
  instance: ProcedureInstance,
  definitions: readonly ProcedureDefinition[],
): boolean {
  return needsManagerChain(instance) || linkedStepsNeedManagerChain(instance.steps, definitions);
}

/* ------------------------------------------------------------------ Chép thuộc tính */

export interface LinkedAttributeValuesResult {
  /** Khoá `process:<mã>` của quy trình nối tiếp. */
  readonly values: Record<string, ProcedureAttributeValueRecord>;
  /** Tên các thuộc tính đã chép (tên ở quy trình nối tiếp). */
  readonly copied: readonly string[];
  /** Cặp bị bỏ qua (khác kiểu, tệp, lựa chọn không có...). */
  readonly skipped: readonly ProcedureLinkedAttributeSkip[];
}

/**
 * Giá trị thuộc tính cấp quy trình chép từ hồ sơ cha sang hồ sơ nối tiếp. Hàm thuần.
 *
 * Nguồn là thuộc tính đã chụp trong hồ sơ cha (`flow.attributes`; hồ sơ cũ không có thì suy từ giá trị đã nhập), đích
 * là thuộc tính của quy trình nối tiếp. Giữ nguyên người nhập và lúc nhập gốc; không chép giá trị rỗng.
 */
export function buildLinkedAttributeValues(
  parent: Pick<ProcedureInstance, 'attributeValues' | 'flow'>,
  childDefinition: Pick<ProcedureDefinition, 'attributes'>,
  options: ProcedureLinkedOptions | undefined,
): LinkedAttributeValuesResult {
  const sources = parent.flow?.attributes ?? inferProcessAttributes(parent.attributeValues);
  const plan = planLinkedAttributeCopy(sources, childDefinition.attributes, options);
  const values: Record<string, ProcedureAttributeValueRecord> = {};
  const copied: string[] = [];
  const skipped: ProcedureLinkedAttributeSkip[] = plan.skipped.filter((item) => item.reason !== 'missing_target');
  for (const pair of plan.pairs) {
    const record = parent.attributeValues?.[`process:${pair.from.code}`];
    if (!record || isBlankAttributeValue(record.value)) continue;
    const base = { from: pair.from.code, to: pair.to.code, fromName: pair.from.name, toName: pair.to.name };
    if (record.value.type !== pair.to.type) {
      skipped.push({ ...base, reason: 'type_mismatch' });
      continue;
    }
    if (record.value.type === 'select' && !pair.to.options?.some((option) => option.code === record.value.value)) {
      skipped.push({ ...base, reason: 'option_missing' });
      continue;
    }
    values[`process:${pair.to.code}`] = structuredClone(record);
    copied.push(pair.to.name);
  }
  return { values, copied, skipped };
}

function inferProcessAttributes(
  values: ProcedureInstance['attributeValues'],
): ProcedureAttributeDefinition[] {
  return Object.entries(values ?? {})
    .filter(([key]) => key.startsWith('process:'))
    .map(([key, record]) => {
      const code = key.slice('process:'.length);
      return { id: code, code, name: code, type: record.value.type, required: false };
    });
}

/** "Số tiền (khác kiểu), Tệp (tệp đính kèm không chép)" cho nhật ký. */
export function describeLinkedSkips(skipped: readonly ProcedureLinkedAttributeSkip[]): string {
  return skipped
    .map((item) => `${item.fromName ?? item.from} → ${item.toName ?? item.to} (${PROCEDURE_LINKED_SKIP_REASON_LABELS[item.reason]})`)
    .join(', ');
}

/* ------------------------------------------------------------------ Cảnh báo lúc công bố */

/**
 * Cảnh báo (không chặn công bố) cho các bước có quy trình nối tiếp:
 * - người khởi tạo "Hệ thống" mà bước đầu của quy trình nối tiếp có vai S: hồ sơ con sẽ kẹt vì vai S chỉ dành cho người
 *   khởi tạo;
 * - người khởi tạo hồ sơ hiện tại mà vai S ở bước đầu chỉ gán cho chức danh/đơn vị cụ thể: người đó có thể không khớp;
 * - ánh xạ thuộc tính tới mã không có, hoặc khác kiểu, ở quy trình nối tiếp.
 */
export function linkedProcedureWarnings(
  definition: ProcedureDefinition,
  definitions: readonly ProcedureDefinition[],
): ProcedureValidationIssue[] {
  const warnings: ProcedureValidationIssue[] = [];
  for (const step of definition.steps) {
    if (!step.linkedDefinitionId) continue;
    const linked = definitions.find((candidate) => candidate.id === step.linkedDefinitionId && !candidate.deletedAt);
    if (!linked) continue;
    const options = effectiveLinkedOptions(step.linkedOptions);
    const firstId = firstFlowStepId(buildFlowIndex(linked.steps, linked.gateways));
    const first = linked.steps.find((candidate) => candidate.id === firstId);
    const starters = (first?.assignments ?? []).filter((assignment) => assignment.role === 'S');
    if (starters.length && options.initiator === 'system') {
      warnings.push({
        level: 'warning',
        stepId: step.id,
        message: `Bước “${step.name}” mở quy trình nối tiếp “${linked.name}” với người khởi tạo là Hệ thống, nhưng bước đầu của quy trình đó là vai S nên sẽ không ai thao tác được. Hãy chọn “Người khởi tạo hồ sơ hiện tại”.`,
      });
    }
    if (
      starters.length &&
      options.initiator === 'parent_initiator' &&
      !starters.some((assignment) => assignment.subjectType === 'everyone')
    ) {
      warnings.push({
        level: 'warning',
        stepId: step.id,
        message: `Bước “${step.name}” mở quy trình nối tiếp “${linked.name}” với người khởi tạo hồ sơ hiện tại, nhưng vai S ở bước đầu của quy trình đó gán cho chức danh hoặc đơn vị cụ thể; người khởi tạo hồ sơ hiện tại có thể không thuộc đó nên sẽ không thao tác được. Nên gán vai S cho “Toàn bộ nhân viên”.`,
      });
    }
    const targets = new Map((linked.attributes ?? []).map((attribute) => [attribute.code, attribute]));
    const sources = new Map((definition.attributes ?? []).map((attribute) => [attribute.code, attribute]));
    const missing: string[] = [];
    const mismatched: string[] = [];
    for (const entry of options.attributeMap) {
      if (entry.to === null) continue;
      const target = targets.get(entry.to);
      if (!target) missing.push(entry.to);
      else if (sources.get(entry.from) && sources.get(entry.from)?.type !== target.type) {
        mismatched.push(`${entry.from} → ${entry.to}`);
      }
    }
    if (missing.length) {
      warnings.push({
        level: 'warning',
        stepId: step.id,
        message: `Bước “${step.name}” ánh xạ thuộc tính sang mã không có ở quy trình nối tiếp “${linked.name}”: ${missing.join(', ')}. Các dòng này sẽ không được chép.`,
      });
    }
    if (mismatched.length) {
      warnings.push({
        level: 'warning',
        stepId: step.id,
        message: `Bước “${step.name}” ánh xạ thuộc tính khác kiểu sang quy trình nối tiếp “${linked.name}”: ${mismatched.join(', ')}. Các dòng này sẽ không được chép.`,
      });
    }
  }
  return warnings;
}

/* ------------------------------------------------------------------ Liên kết cha/con */

/** Hồ sơ nối tiếp (`linked_procedure`) của hồ sơ cha còn đang chạy hoặc đã hoàn thành: chặn xoá / huỷ hiệu lực cha. */
export function liveLinkedChildren(
  instances: readonly ProcedureInstance[],
  parentId: string,
): ProcedureInstance[] {
  return instances.filter(
    (candidate) =>
      candidate.sourceType === PROCEDURE_LINKED_SOURCE_TYPE &&
      candidate.sourceId === parentId &&
      !candidate.deletion &&
      (candidate.status === 'running' || candidate.status === 'completed'),
  );
}

/**
 * Điền trạng thái và quyền xem cho các liên kết cha/con của hồ sơ theo người xem. Hồ sơ kia đã xoá thì: hồ sơ con bị
 * bỏ khỏi danh sách; hồ sơ cha vẫn hiện mã nhưng không mở được.
 */
export function withLinkedInstanceAccess<T extends Pick<ProcedureInstance, 'linkedFrom' | 'linkedChildren'>>(
  view: T,
  /** Mọi hồ sơ của tenant; danh sách dài thì truyền sẵn Map theo id để không dựng lại cho từng hồ sơ. */
  instances: readonly ProcedureInstance[] | ReadonlyMap<string, ProcedureInstance>,
  actor: ProcedureActor,
): T {
  if (!view.linkedFrom && !view.linkedChildren?.length) return view;
  const byId = Array.isArray(instances)
    ? new Map((instances as readonly ProcedureInstance[]).map((instance) => [instance.id, instance]))
    : (instances as ReadonlyMap<string, ProcedureInstance>);
  const decorate = (ref: ProcedureLinkedInstanceRef): ProcedureLinkedInstanceRef => {
    const other = byId.get(ref.instanceId);
    if (!other || other.deletion) return { ...ref, canView: false };
    return { ...ref, status: other.status, canView: canViewProcedureInstance(other, actor) };
  };
  return {
    ...view,
    ...(view.linkedFrom ? { linkedFrom: decorate(view.linkedFrom) } : {}),
    ...(view.linkedChildren
      ? {
          linkedChildren: view.linkedChildren
            .filter((ref) => {
              const other = byId.get(ref.instanceId);
              return !!other && !other.deletion;
            })
            .map(decorate),
        }
      : {}),
  };
}
