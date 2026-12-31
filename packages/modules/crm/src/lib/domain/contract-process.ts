import { randomUUID } from 'node:crypto';
import {
  CONTRACT_PROCESS_LIMITS,
  CONTRACT_SIGNER_MODES,
  CONTRACT_STEP_GATES,
  CONTRACT_TYPES,
  DEFAULT_CONTRACT_PROCESS_SETTINGS,
  type ContractProcessSettings,
  type ContractProcessStep,
  type ContractSigner,
  type ContractSignerMode,
  type ContractStatus,
  type ContractStepAssignee,
  type ContractStepGate,
  type ContractStepProgress,
  type ContractType,
} from '@enterprise-platform/contracts-crm';
import { CrmValidationError } from './crm.error.js';
import { isUuid, optionalText, requiredText } from './fields.js';

/** Các bước chuẩn bị hợp đồng và người ký theo cấu hình của công ty. Hàm thuần, không đọc DB. */

const STEP_ID = /^[A-Za-z0-9_-]{1,40}$/;
const ASSIGNEE_TYPES = ['user', 'position', 'unit'] as const;

function invalid(message: string): CrmValidationError {
  return new CrmValidationError('INVALID_CONTRACT_PROCESS', message);
}

/** Kiểm và chuẩn hoá cấu hình gửi lên. Mã bước trống hoặc trùng được cấp mã mới. */
export function normalizeContractProcessSettings(input: unknown, newId: () => string = randomUUID): ContractProcessSettings {
  const raw = (input ?? {}) as Record<string, unknown>;
  const signerMode = CONTRACT_SIGNER_MODES.find((mode) => mode === raw['signerMode']);
  if (!signerMode) throw invalid('Vui lòng chọn cách ghi người ký.');
  const steps = raw['steps'];
  if (!Array.isArray(steps)) throw invalid('Danh sách bước không hợp lệ.');
  if (steps.length > CONTRACT_PROCESS_LIMITS.steps) throw invalid(`Tối đa ${CONTRACT_PROCESS_LIMITS.steps} bước.`);
  const ids = new Set<string>();
  return { signerMode, steps: steps.map((step, index) => normalizeStep(step, index + 1, ids, newId)) };
}

function normalizeStep(input: unknown, position: number, ids: Set<string>, newId: () => string): ContractProcessStep {
  const raw = (input ?? {}) as Record<string, unknown>;
  const fail = (message: string) => invalid(`Bước ${position}: ${message}`);
  let id = typeof raw['id'] === 'string' ? raw['id'].trim() : '';
  if (id && !STEP_ID.test(id)) throw fail('mã bước không hợp lệ.');
  if (!id || ids.has(id)) id = newId();
  ids.add(id);
  const gate = CONTRACT_STEP_GATES.find((value) => value === raw['gate']);
  if (!gate) throw fail('vui lòng chọn thời điểm bắt buộc.');
  const types = raw['contractTypes'] ?? [];
  if (!Array.isArray(types) || types.some((type) => !CONTRACT_TYPES.includes(type as ContractType))) {
    throw fail('loại hợp đồng không hợp lệ.');
  }
  const requireDocument = raw['requireDocument'] === true;
  const documentTypeId = requireDocument ? raw['documentTypeId'] || null : null;
  if (documentTypeId !== null && !isUuid(documentTypeId)) throw fail('loại tài liệu không hợp lệ.');
  const assignees = raw['assignees'] ?? [];
  if (!Array.isArray(assignees)) throw fail('người thực hiện không hợp lệ.');
  if (assignees.length > CONTRACT_PROCESS_LIMITS.assignees) {
    throw fail(`tối đa ${CONTRACT_PROCESS_LIMITS.assignees} người thực hiện.`);
  }
  const seen = new Set<string>();
  return {
    id,
    name: requiredText(raw['name'], CONTRACT_PROCESS_LIMITS.name, `tên bước ${position}`),
    description: optionalText(raw['description'], CONTRACT_PROCESS_LIMITS.description, `mô tả bước ${position}`),
    gate,
    requireDocument,
    documentTypeId: documentTypeId === null ? null : (documentTypeId as string).toLowerCase(),
    requireNote: raw['requireNote'] === true,
    resetOnEdit: raw['resetOnEdit'] === true,
    contractTypes: [...new Set(types as ContractType[])],
    assignees: assignees.map((item): ContractStepAssignee => {
      const assignee = (item ?? {}) as Record<string, unknown>;
      const type = ASSIGNEE_TYPES.find((value) => value === assignee['type']);
      const target = assignee['id'];
      if (!type || !isUuid(target)) throw fail('người thực hiện không hợp lệ.');
      const key = `${type}:${target.toLowerCase()}`;
      if (seen.has(key)) throw fail('người thực hiện bị chọn trùng.');
      seen.add(key);
      return { type, id: target.toLowerCase(), label: optionalText(assignee['label'], 200, 'tên người thực hiện') ?? '' };
    }),
    active: raw['active'] !== false,
  };
}

/** Đọc cấu hình đã lưu; dữ liệu hỏng thì dùng mặc định, không làm hỏng màn hợp đồng. */
export function readContractProcessSettings(value: unknown): ContractProcessSettings {
  try {
    return normalizeContractProcessSettings(value);
  } catch {
    return DEFAULT_CONTRACT_PROCESS_SETTINGS;
  }
}

/** Bước đang áp cho hợp đồng loại `type`. */
export function applicableSteps(settings: ContractProcessSettings, type: ContractType): ContractProcessStep[] {
  return settings.steps.filter((step) => step.active && (!step.contractTypes.length || step.contractTypes.includes(type)));
}

/** Bước không chặn gì thì làm được cả khi hợp đồng đã Hiệu lực. */
export function stepStatuses(gate: ContractStepGate): ContractStatus[] {
  return gate === 'NONE' ? ['DRAFT', 'ACTIVE'] : ['DRAFT'];
}

/** `memberNodes`: các chức danh đang giữ, đơn vị và đơn vị cha của người dùng. */
export function matchesAssignee(
  assignees: readonly ContractStepAssignee[],
  userId: string,
  memberNodes: readonly string[] = [],
): boolean {
  const nodes = new Set(memberNodes.map((node) => node.toLowerCase()));
  return assignees.some((assignee) =>
    assignee.type === 'user' ? assignee.id === userId.toLowerCase() : nodes.has(assignee.id),
  );
}

export interface ContractStepCompletion {
  readonly stepId: string;
  readonly stepName: string;
  readonly note: string | null;
  readonly doneBy: string;
  readonly doneAt: string;
}

export interface StepProgressInput {
  readonly settings: ContractProcessSettings;
  readonly contract: { readonly type: ContractType; readonly status: ContractStatus };
  readonly completions: readonly ContractStepCompletion[];
  readonly documentTypeNames: ReadonlyMap<string, string>;
  /** Loại của các tài liệu đã tải lên xong của hợp đồng (`null`: tài liệu không phân loại). */
  readonly uploadedDocumentTypes: readonly (string | null)[];
  readonly approvalPending: boolean;
  /** Người xem có quyền ghi hợp đồng này. */
  readonly canWrite: boolean;
  /** Người xem được làm bước (theo người thực hiện đã cấu hình). */
  readonly canAct: (step: ContractProcessStep) => boolean;
}

export function buildStepProgress(input: StepProgressInput): ContractStepProgress[] {
  const done = new Map(input.completions.map((completion) => [completion.stepId, completion]));
  const steps = applicableSteps(input.settings, input.contract.type);
  const shown = steps.map((step): ContractStepProgress => {
    const completion = done.get(step.id);
    const open = stepStatuses(step.gate).includes(input.contract.status);
    const canAct = input.canAct(step);
    return {
      stepId: step.id,
      name: step.name,
      description: step.description,
      gate: step.gate,
      requireDocument: step.requireDocument,
      documentTypeName: step.documentTypeId ? (input.documentTypeNames.get(step.documentTypeId) ?? null) : null,
      requireNote: step.requireNote,
      assignees: step.assignees,
      done: !!completion,
      doneBy: completion?.doneBy ?? null,
      doneAt: completion?.doneAt ?? null,
      note: completion?.note ?? null,
      blocker: completion ? null : documentBlocker(step, input),
      canComplete: !completion && open && canAct,
      canReopen: !!completion && open && (canAct || input.canWrite) && !(step.gate !== 'NONE' && input.approvalPending),
    };
  });
  // Bước đã xong mà công ty đã bỏ, tắt hoặc không còn áp cho loại này: vẫn hiện, không chặn, không thao tác.
  const current = new Set(steps.map((step) => step.id));
  const retired = input.completions
    .filter((completion) => !current.has(completion.stepId))
    .map(
      (completion): ContractStepProgress => ({
        stepId: completion.stepId,
        name: completion.stepName,
        description: null,
        gate: 'NONE',
        requireDocument: false,
        documentTypeName: null,
        requireNote: false,
        assignees: [],
        done: true,
        doneBy: completion.doneBy,
        doneAt: completion.doneAt,
        note: completion.note,
        blocker: null,
        canComplete: false,
        canReopen: false,
      }),
    );
  return [...shown, ...retired];
}

function documentBlocker(step: ContractProcessStep, input: StepProgressInput): string | null {
  if (!step.requireDocument) return null;
  const uploaded = input.uploadedDocumentTypes;
  if (step.documentTypeId ? uploaded.includes(step.documentTypeId) : uploaded.length > 0) return null;
  const name = step.documentTypeId ? input.documentTypeNames.get(step.documentTypeId) : undefined;
  return name
    ? `Cần tải tài liệu loại "${name}" lên tab Tài liệu của hợp đồng.`
    : 'Cần tải tài liệu lên tab Tài liệu của hợp đồng.';
}

/** Người ký ghi lúc xác nhận; `null` là không ghi. */
export function parseContractSigner(mode: ContractSignerMode, input: unknown): ContractSigner | null {
  if (mode === 'OFF') return null;
  const raw = (input ?? {}) as Record<string, unknown>;
  const name = optionalText(raw['name'], 200, 'họ tên người ký');
  if (!name) {
    if (mode === 'REQUIRED') {
      throw new CrmValidationError('SIGNER_REQUIRED', 'Vui lòng nhập họ tên người ký phía công ty trước khi xác nhận hợp đồng.');
    }
    return null;
  }
  return {
    name,
    title: optionalText(raw['title'], 200, 'chức vụ người ký'),
    authorization: optionalText(raw['authorization'], 500, 'căn cứ uỷ quyền'),
  };
}
