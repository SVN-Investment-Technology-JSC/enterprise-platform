/**
 * Quy tắc thuần của phụ lục hợp đồng (không đọc DB): chuẩn hoá nội dung thay đổi gửi lên, kiểm lỗi nghiệp vụ, dựng nội dung
 * phụ lục từ quyết định nhân sự. Service nạp dữ liệu rồi gọi các hàm này nên kiểm thử được không cần Postgres.
 */
import {
  HRM_AMENDMENT_CHANGE_KINDS,
  HRM_CONTRACT_TYPES,
  type HrmAmendmentChangeKind,
  type HrmAmendmentPositionChange,
} from '@enterprise-platform/contracts-hrm';

export const MAX_AMENDMENT_ALLOWANCES = 30;
const MAX_MONEY = 1e12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Phần thay đổi đã chuẩn hoá (chưa có số liệu "trước" — service ghi kèm khi lưu). */
export interface AmendmentDraft {
  readonly kinds: HrmAmendmentChangeKind[];
  readonly salary: { baseSalary: number | null; allowances: { payItemId: string; amount: number | null }[] } | null;
  readonly position: HrmAmendmentPositionChange | null;
  readonly term: { effectiveTo: string | null; contractType: string | null } | null;
  readonly otherTerms: string | null;
}

const POSITION_FIELDS: readonly (keyof HrmAmendmentPositionChange)[] = [
  'positionName',
  'unitName',
  'workplace',
  'workForm',
  'workingHours',
];
const POSITION_LABELS: Record<keyof HrmAmendmentPositionChange, string> = {
  positionName: 'Chức danh',
  unitName: 'Đơn vị',
  workplace: 'Nơi làm việc',
  workForm: 'Hình thức làm việc',
  workingHours: 'Thời giờ làm việc',
};

const isValidDate = (value: string) =>
  DATE.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

function money(value: unknown): number | null | 'invalid' {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > MAX_MONEY) return 'invalid';
  return Math.round(n);
}

/**
 * Chuẩn hoá nội dung thay đổi của phụ lục từ thân request. Phần không nằm trong `kinds` bị bỏ. Trả `errors` theo thứ tự hiển
 * thị; rỗng là hợp lệ.
 */
export function normalizeAmendmentDraft(body: unknown): { draft: AmendmentDraft; errors: string[] } {
  const raw = asRecord(body);
  const errors: string[] = [];
  const rawKinds = Array.isArray(raw['kinds']) ? (raw['kinds'] as unknown[]) : [];
  const kinds = HRM_AMENDMENT_CHANGE_KINDS.filter((k) => rawKinds.includes(k));
  if (rawKinds.some((k) => !HRM_AMENDMENT_CHANGE_KINDS.includes(k as HrmAmendmentChangeKind)))
    errors.push('Loại thay đổi không hợp lệ.');
  if (!kinds.length) errors.push('Chọn ít nhất một nội dung thay đổi của phụ lục.');

  let salary: AmendmentDraft['salary'] = null;
  if (kinds.includes('SALARY')) {
    const s = asRecord(raw['salary']);
    const base = money(s['baseSalary']);
    if (base === 'invalid') errors.push('Mức lương mới không hợp lệ.');
    const list = Array.isArray(s['allowances']) ? (s['allowances'] as unknown[]) : [];
    const allowances: { payItemId: string; amount: number | null }[] = [];
    for (const item of list) {
      const a = asRecord(item);
      const id = a['payItemId'];
      const amount = money(a['amount']);
      if (typeof id !== 'string' || !UUID.test(id)) errors.push('Khoản phụ cấp không hợp lệ.');
      else if (amount === 'invalid') errors.push('Mức phụ cấp mới không hợp lệ.');
      else allowances.push({ payItemId: id, amount });
    }
    if (allowances.length > MAX_AMENDMENT_ALLOWANCES)
      errors.push(`Một phụ lục đổi tối đa ${MAX_AMENDMENT_ALLOWANCES} khoản phụ cấp.`);
    if (new Set(allowances.map((a) => a.payItemId)).size !== allowances.length)
      errors.push('Mỗi khoản phụ cấp chỉ một dòng.');
    const baseSalary = base === 'invalid' ? null : base;
    if (base !== 'invalid' && baseSalary === null && !allowances.length && list.length === 0)
      errors.push('Nhập mức lương mới hoặc phụ cấp thay đổi.');
    salary = { baseSalary, allowances };
  }

  let position: HrmAmendmentPositionChange | null = null;
  if (kinds.includes('POSITION')) {
    const p = asRecord(raw['position']);
    const out: Record<string, string | null> = {};
    for (const key of POSITION_FIELDS) {
      const value = text(p[key]);
      if (value && value.length > 255) errors.push(`${POSITION_LABELS[key]}: tối đa 255 ký tự.`);
      out[key] = value;
    }
    if (!POSITION_FIELDS.some((k) => out[k])) errors.push('Nhập ít nhất một thông tin vị trí thay đổi.');
    position = out as HrmAmendmentPositionChange;
  }

  let term: AmendmentDraft['term'] = null;
  if (kinds.includes('TERM')) {
    const t = asRecord(raw['term']);
    const to = text(t['effectiveTo']);
    const type = text(t['contractType']);
    if (to && !isValidDate(to)) errors.push('Ngày hết hạn mới không hợp lệ.');
    if (type && !(HRM_CONTRACT_TYPES as readonly string[]).includes(type)) errors.push('Loại hợp đồng mới không hợp lệ.');
    if (type === 'INDEFINITE' && to) errors.push('Hợp đồng không xác định thời hạn không có ngày hết hạn.');
    if (type && type !== 'INDEFINITE' && !to) errors.push('Nhập ngày hết hạn của hợp đồng mới.');
    term = { effectiveTo: to, contractType: type };
  }

  let otherTerms: string | null = null;
  if (kinds.includes('OTHER')) {
    otherTerms = text(raw['otherTerms']);
    if (!otherTerms) errors.push('Nhập nội dung điều khoản thay đổi.');
    else if (otherTerms.length > 4000) errors.push('Điều khoản thay đổi tối đa 4000 ký tự.');
  }
  return { draft: { kinds, salary, position, term, otherTerms }, errors };
}

/**
 * Kiểm phụ lục theo hợp đồng gốc. `parentTo`: ngày hết hạn hiện tại của hợp đồng gốc; `parentType`: loại hiện tại.
 */
export function amendmentContextErrors(
  draft: AmendmentDraft,
  input: { effectiveFrom: string; parentFrom: string; parentTo: string | null; parentType: string },
): string[] {
  const errors: string[] = [];
  if (input.effectiveFrom < input.parentFrom) errors.push('Phụ lục không được có hiệu lực trước hợp đồng gốc.');
  const term = draft.term;
  if (input.parentTo && input.effectiveFrom > input.parentTo && !term)
    errors.push('Phụ lục phải có hiệu lực trong thời hạn hợp đồng; gia hạn thì chọn thêm "Thời hạn, loại hợp đồng".');
  if (term) {
    const type = term.contractType ?? input.parentType;
    if (!term.effectiveTo && type !== 'INDEFINITE') errors.push('Nhập ngày hết hạn mới của hợp đồng.');
    if (term.effectiveTo && term.effectiveTo < input.effectiveFrom)
      errors.push('Ngày hết hạn mới không được trước ngày hiệu lực của phụ lục.');
    if (term.effectiveTo === input.parentTo && (!term.contractType || term.contractType === input.parentType))
      errors.push('Thời hạn và loại hợp đồng không đổi so với hiện tại.');
  }
  return errors;
}

/** Ngày hết hạn của chính dòng phụ lục: theo thời hạn mới nếu có, không thì theo hợp đồng gốc. */
export function amendmentRowEffectiveTo(draft: AmendmentDraft, parentTo: string | null): string | null {
  return draft.term ? draft.term.effectiveTo : parentTo;
}

/** Loại quyết định tự sinh được phụ lục, và loại đổi được loại hợp đồng. */
const AMENDMENT_DECISION_TYPES = ['SALARY_ADJUST', 'APPOINT', 'PROMOTE', 'TRANSFER'];
const CONTRACT_TYPE_DECISION_TYPES = ['APPOINT', 'PROMOTE'];
export function decisionCreatesAmendment(type: string): boolean {
  return AMENDMENT_DECISION_TYPES.includes(type);
}
export function decisionChangesContractType(type: string): boolean {
  return CONTRACT_TYPE_DECISION_TYPES.includes(type);
}

/** Kiểm tuỳ chọn "tạo phụ lục hợp đồng" của quyết định. */
export function decisionAmendmentErrors(input: {
  decisionType: string;
  record: boolean;
  contractAmendment: string | null;
  amendmentContractType: string | null;
  amendmentEffectiveTo: string | null;
  effectiveDate: string;
}): string[] {
  const errors: string[] = [];
  if (!input.contractAmendment) {
    if (input.amendmentContractType || input.amendmentEffectiveTo)
      errors.push('Chọn "Tạo phụ lục hợp đồng" để đổi loại hợp đồng.');
    return errors;
  }
  if (!['DRAFT', 'SIGNED'].includes(input.contractAmendment)) errors.push('Cách tạo phụ lục không hợp lệ.');
  if (!decisionCreatesAmendment(input.decisionType))
    errors.push('Chỉ quyết định điều chỉnh lương, bổ nhiệm, thăng chức, điều chuyển mới tạo phụ lục hợp đồng.');
  if (input.record) errors.push('Quyết định chỉ ghi nhận lịch sử không tạo phụ lục hợp đồng; chọn lập để duyệt và áp dụng.');
  const type = input.amendmentContractType;
  if (type) {
    if (!decisionChangesContractType(input.decisionType))
      errors.push('Chỉ quyết định bổ nhiệm, thăng chức mới đổi loại hợp đồng.');
    if (!(HRM_CONTRACT_TYPES as readonly string[]).includes(type)) errors.push('Loại hợp đồng mới không hợp lệ.');
    if (type === 'INDEFINITE' && input.amendmentEffectiveTo)
      errors.push('Hợp đồng không xác định thời hạn không có ngày hết hạn.');
    if (type !== 'INDEFINITE' && !input.amendmentEffectiveTo) errors.push('Nhập ngày hết hạn của hợp đồng mới.');
    if (input.amendmentEffectiveTo && input.amendmentEffectiveTo < input.effectiveDate)
      errors.push('Ngày hết hạn hợp đồng mới không được trước ngày hiệu lực.');
  } else if (input.amendmentEffectiveTo) errors.push('Chọn loại hợp đồng mới khi nhập ngày hết hạn.');
  return errors;
}

/** Nội dung phụ lục dựng từ quyết định đã duyệt (thân request như khi HR tự lập). */
export function amendmentFromDecision(d: {
  decisionType: string;
  salaryChanged: boolean;
  toBaseSalary: number | null;
  allowanceChanges: readonly { payItemId: string; toAmount: number | null }[];
  toPositionName: string | null;
  toUnitName: string | null;
  amendmentContractType: string | null;
  amendmentEffectiveTo: string | null;
}): Record<string, unknown> {
  const kinds: HrmAmendmentChangeKind[] = [];
  const body: Record<string, unknown> = {};
  if (d.salaryChanged || d.allowanceChanges.length) {
    kinds.push('SALARY');
    body['salary'] = {
      baseSalary: d.salaryChanged ? d.toBaseSalary : null,
      allowances: d.allowanceChanges.map((a) => ({ payItemId: a.payItemId, amount: a.toAmount })),
    };
  }
  if (d.toPositionName || d.toUnitName) {
    kinds.push('POSITION');
    body['position'] = { positionName: d.toPositionName, unitName: d.toUnitName };
  }
  if (d.amendmentContractType) {
    kinds.push('TERM');
    body['term'] = { contractType: d.amendmentContractType, effectiveTo: d.amendmentEffectiveTo };
  }
  return { ...body, kinds };
}
