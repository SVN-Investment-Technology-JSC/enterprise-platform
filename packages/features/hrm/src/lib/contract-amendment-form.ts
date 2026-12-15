/**
 * Form lập / sửa phụ lục hợp đồng (thuần, không React): người dùng chọn "Thay đổi gì" rồi chỉ nhập phần đó. Dựng thân request
 * gửi máy chủ, kiểm lỗi trước khi gửi, và tóm tắt nội dung phụ lục thành các dòng ngắn cho dòng thời gian trong tab Hợp đồng.
 */
import {
  HRM_AMENDMENT_CHANGE_KINDS,
  HRM_CONTRACT_TYPE_LABELS,
  type CreateContractAmendmentRequest,
  type HrmAmendmentChangeKind,
  type HrmContractAmendmentChanges,
  type HrmEmploymentContract,
} from '@enterprise-platform/contracts-hrm';

export interface AmendmentFormState {
  contractCode: string;
  signDate: string;
  effectiveFrom: string;
  kinds: HrmAmendmentChangeKind[];
  baseSalary: string;
  /** Phụ cấp sửa theo khoản: `amount` mức mới (trống = giữ nguyên), `remove` bỏ khoản. */
  allowanceEdits: Record<string, { amount: string; remove: boolean }>;
  positionName: string;
  unitName: string;
  workplace: string;
  workForm: string;
  workingHours: string;
  /** '' = giữ loại hợp đồng hiện tại. */
  contractType: string;
  effectiveTo: string;
  otherTerms: string;
  reason: string;
  fileUrl: string;
}

export function emptyAmendmentForm(today: string): AmendmentFormState {
  return {
    contractCode: '',
    signDate: today,
    effectiveFrom: today,
    kinds: [],
    baseSalary: '',
    allowanceEdits: {},
    positionName: '',
    unitName: '',
    workplace: '',
    workForm: '',
    workingHours: '',
    contractType: '',
    effectiveTo: '',
    otherTerms: '',
    reason: '',
    fileUrl: '',
  };
}

/** Phụ lục nháp → form (để sửa). */
export function amendmentToForm(row: HrmEmploymentContract): AmendmentFormState {
  const c = row.amendmentChanges;
  return {
    contractCode: row.contractCode,
    signDate: row.signDate?.slice(0, 10) ?? '',
    effectiveFrom: row.effectiveFrom.slice(0, 10),
    kinds: [...(c?.kinds ?? ['OTHER'])],
    baseSalary: c?.salary?.baseSalary != null ? String(c.salary.baseSalary) : '',
    allowanceEdits: Object.fromEntries(
      (c?.salary?.allowances ?? []).map((a) => [
        a.payItemId,
        { amount: a.toAmount != null ? String(a.toAmount) : '', remove: a.toAmount == null },
      ]),
    ),
    positionName: c?.position?.positionName ?? '',
    unitName: c?.position?.unitName ?? '',
    workplace: c?.position?.workplace ?? '',
    workForm: c?.position?.workForm ?? '',
    workingHours: c?.position?.workingHours ?? '',
    contractType: c?.term?.contractType ?? '',
    effectiveTo: c?.term?.effectiveTo ?? '',
    otherTerms: c?.otherTerms ?? (c ? '' : (row.note ?? '')),
    reason: c ? (row.note ?? '') : '',
    fileUrl: row.fileUrl ?? '',
  };
}

export function toggleKind(form: AmendmentFormState, kind: HrmAmendmentChangeKind): AmendmentFormState {
  const on = form.kinds.includes(kind);
  const kinds = HRM_AMENDMENT_CHANGE_KINDS.filter((k) => (k === kind ? !on : form.kinds.includes(k)));
  return { ...form, kinds };
}

/** Khoản phụ cấp gửi lên: chỉ khoản bị bỏ hoặc có mức mới khác mức hiện tại. */
export function amendmentAllowances(
  form: Pick<AmendmentFormState, 'allowanceEdits'>,
  current: readonly { payItemId: string; amount: number | null }[],
): { payItemId: string; amount: number | null }[] {
  const out: { payItemId: string; amount: number | null }[] = [];
  for (const [payItemId, edit] of Object.entries(form.allowanceEdits)) {
    const now = current.find((a) => a.payItemId === payItemId);
    if (edit.remove) {
      if (now) out.push({ payItemId, amount: null });
      continue;
    }
    if (!edit.amount.trim()) continue;
    const amount = Number(edit.amount);
    if (now && now.amount === amount) continue;
    out.push({ payItemId, amount });
  }
  return out;
}

export function validateAmendmentForm(
  form: AmendmentFormState,
  ctx: { currentAllowances: readonly { payItemId: string; amount: number | null }[]; parentEffectiveTo: string | null; parentType: string },
): string[] {
  const errors: string[] = [];
  if (!form.effectiveFrom) errors.push('Nhập ngày hiệu lực của phụ lục.');
  if (!form.kinds.length) errors.push('Chọn ít nhất một nội dung thay đổi.');
  if (form.kinds.includes('SALARY')) {
    const base = form.baseSalary.trim();
    if (base && !(Number(base) >= 0)) errors.push('Mức lương mới không hợp lệ.');
    if (!base && !amendmentAllowances(form, ctx.currentAllowances).length) errors.push('Nhập mức lương mới hoặc phụ cấp thay đổi.');
  }
  if (form.kinds.includes('POSITION') && ![form.positionName, form.unitName, form.workplace, form.workForm, form.workingHours].some((v) => v.trim()))
    errors.push('Nhập ít nhất một thông tin vị trí thay đổi.');
  if (form.kinds.includes('TERM')) {
    const type = form.contractType || ctx.parentType;
    if (type === 'INDEFINITE' && form.effectiveTo && form.contractType === 'INDEFINITE')
      errors.push('Hợp đồng không xác định thời hạn không có ngày hết hạn.');
    if (type !== 'INDEFINITE' && !form.effectiveTo) errors.push('Nhập ngày hết hạn mới.');
    if (form.effectiveTo && form.effectiveFrom && form.effectiveTo < form.effectiveFrom)
      errors.push('Ngày hết hạn mới không được trước ngày hiệu lực.');
    if (!form.contractType && form.effectiveTo === (ctx.parentEffectiveTo ?? ''))
      errors.push('Thời hạn chưa đổi so với hợp đồng hiện tại.');
  }
  if (form.kinds.includes('OTHER') && !form.otherTerms.trim()) errors.push('Nhập nội dung điều khoản thay đổi.');
  return errors;
}

const orNull = (v: string) => (v.trim() ? v.trim() : null);

/** Thân request (bỏ `expectedUpdatedAt`, `status`: bên gọi thêm). Phần không chọn không gửi. */
export function buildAmendmentPayload(
  form: AmendmentFormState,
  currentAllowances: readonly { payItemId: string; amount: number | null }[],
): Omit<CreateContractAmendmentRequest, 'expectedUpdatedAt'> {
  const has = (k: HrmAmendmentChangeKind) => form.kinds.includes(k);
  return {
    contractCode: orNull(form.contractCode),
    signDate: orNull(form.signDate),
    effectiveFrom: form.effectiveFrom,
    kinds: form.kinds,
    salary: has('SALARY')
      ? {
          baseSalary: form.baseSalary.trim() ? Number(form.baseSalary) : null,
          allowances: amendmentAllowances(form, currentAllowances),
        }
      : null,
    position: has('POSITION')
      ? {
          positionName: orNull(form.positionName),
          unitName: orNull(form.unitName),
          workplace: orNull(form.workplace),
          workForm: orNull(form.workForm),
          workingHours: orNull(form.workingHours),
        }
      : null,
    term: has('TERM')
      ? {
          contractType: form.contractType || null,
          effectiveTo: form.contractType === 'INDEFINITE' ? null : orNull(form.effectiveTo),
        }
      : null,
    otherTerms: has('OTHER') ? orNull(form.otherTerms) : null,
    reason: orNull(form.reason),
    fileUrl: orNull(form.fileUrl),
  };
}

const money = (v: number | null | undefined) => (v == null ? '----' : Number(v).toLocaleString('vi-VN'));
const day = (v: string | null | undefined) => (v ? v.slice(0, 10).split('-').reverse().join('/') : 'Không thời hạn');

/** Tóm tắt phụ lục thành các dòng ngắn "Cái gì: trước → sau". Số tiền đã bị che (null) thì ghi "đã ẩn". */
export function amendmentSummary(changes: HrmContractAmendmentChanges | null | undefined, note?: string | null): string[] {
  if (!changes) return note ? [note] : [];
  const lines: string[] = [];
  const s = changes.salary;
  if (s) {
    const hidden = s.baseSalary === null && s.fromBaseSalary === null && s.allowances.every((a) => a.toAmount === null && a.fromAmount === null);
    if (hidden && changes.kinds.includes('SALARY')) lines.push('Lương, phụ cấp: có thay đổi (bạn không được xem số tiền)');
    else {
      if (s.baseSalary !== null) lines.push(`Lương: ${money(s.fromBaseSalary)} → ${money(s.baseSalary)}`);
      for (const a of s.allowances)
        lines.push(`${a.payItemName ?? 'Phụ cấp'}: ${a.fromAmount == null ? 'chưa có' : money(a.fromAmount)} → ${a.toAmount == null ? 'bỏ' : money(a.toAmount)}`);
    }
    if (changes.salaryAppliedByDecision) lines.push('Lương / phụ cấp do quyết định áp dụng');
  }
  const p = changes.position;
  if (p) {
    const parts = [
      p.positionName && `Chức danh ${p.positionName}`,
      p.unitName && `Đơn vị ${p.unitName}`,
      p.workplace && `Nơi làm việc ${p.workplace}`,
      p.workForm && `Hình thức ${p.workForm}`,
      p.workingHours && `Giờ làm ${p.workingHours}`,
    ].filter(Boolean);
    if (parts.length) lines.push(parts.join(' · '));
  }
  const t = changes.term;
  if (t) {
    if (t.contractType && t.contractType !== t.fromContractType)
      lines.push(
        `Loại HĐ: ${HRM_CONTRACT_TYPE_LABELS[t.fromContractType ?? ''] ?? t.fromContractType ?? '----'} → ${HRM_CONTRACT_TYPE_LABELS[t.contractType] ?? t.contractType}`,
      );
    if (t.effectiveTo !== t.fromEffectiveTo) lines.push(`Hết hạn: ${day(t.fromEffectiveTo)} → ${day(t.effectiveTo)}`);
  }
  if (changes.otherTerms) lines.push(`Điều khoản: ${changes.otherTerms}`);
  return lines;
}

/** Nhóm hợp đồng: hợp đồng gốc kèm phụ lục (theo hiệu lực tăng dần). Phụ lục mất gốc vẫn hiện như hợp đồng. */
export function groupContracts(rows: readonly HrmEmploymentContract[]): {
  contract: HrmEmploymentContract;
  amendments: HrmEmploymentContract[];
}[] {
  const ids = new Set(rows.map((r) => r.id));
  const tops = rows.filter((r) => !r.parentContractId || !ids.has(r.parentContractId));
  return tops.map((contract) => ({
    contract,
    amendments: rows
      .filter((r) => r.parentContractId === contract.id)
      .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.contractCode.localeCompare(b.contractCode)),
  }));
}
