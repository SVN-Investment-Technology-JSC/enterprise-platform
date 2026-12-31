import {
  BUSINESS_PLAN_COST_KINDS_MAX,
  BUSINESS_PLAN_COST_KIND_CODE,
  type BusinessPlanCostTreatment,
  type BusinessPlanMode,
  type BusinessPlanProcessSettings,
} from '@enterprise-platform/contracts-crm';
import { parseInputNumber } from '../pricing/pricing.model';
import { foldSearch, numberText } from './settings.model';

/** Logic thuần của thẻ "Phương án kinh doanh" ở Cấu hình → Quy trình bán hàng. Server kiểm lại. */

export const BUSINESS_PLAN_MODE_HINTS: Readonly<Record<BusinessPlanMode, string>> = {
  OFF: 'Báo giá đi thẳng trình duyệt; không lập được phương án mới, phương án đã có chỉ xem.',
  OPTIONAL: 'Lập phương án khi cần; phương án đang soạn được duyệt cùng báo giá.',
  REQUIRED: 'Báo giá thuộc phạm vi dưới đây chỉ trình duyệt được sau khi phương án đã được duyệt.',
};

export interface CostKindRow {
  readonly key: string;
  readonly code: string;
  readonly label: string;
  readonly treatment: BusinessPlanCostTreatment;
  readonly active: boolean;
  /** Đã lưu: khoá mã, cách tính, không xoá được. */
  readonly saved: boolean;
  /** Người dùng đã tự sửa mã: thôi gợi ý theo tên. */
  readonly codeTouched: boolean;
}

export interface BusinessPlanProcessForm {
  readonly mode: BusinessPlanMode;
  readonly quoteTypeIds: readonly string[];
  readonly minAmount: string;
  readonly minMargin: string;
  readonly kinds: readonly CostKindRow[];
}

export function processForm(value: BusinessPlanProcessSettings): BusinessPlanProcessForm {
  return {
    mode: value.mode,
    quoteTypeIds: [...value.requiredQuoteTypeIds],
    minAmount: numberText(value.requiredMinAmount),
    minMargin: numberText(value.minMarginPercent),
    kinds: value.costKinds.map((kind) => ({ ...kind, key: kind.code, saved: true, codeTouched: true })),
  };
}

/** Mã gợi ý từ tên: không dấu, chữ hoa, gạch dưới, tối đa 20 ký tự; trùng thì thêm số. */
export function suggestCostKindCode(label: string, taken: readonly string[]): string {
  let base = foldSearch(label)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!base) return '';
  if (!/^[A-Z]/.test(base)) base = `CP_${base}`;
  if (base.length < 2) base = `${base}_1`;
  base = base.slice(0, 20).replace(/_+$/, '');
  let code = base;
  for (let index = 2; taken.includes(code); index += 1) {
    const suffix = `_${index}`;
    code = `${base.slice(0, 20 - suffix.length)}${suffix}`;
  }
  return code;
}

export type ProcessBody =
  | { readonly ok: true; readonly body: BusinessPlanProcessSettings }
  | { readonly ok: false; readonly message: string };

export function processBody(form: BusinessPlanProcessForm): ProcessBody {
  const fail = (message: string): ProcessBody => ({ ok: false, message });
  const amount = form.minAmount.trim() ? parseInputNumber(form.minAmount) : null;
  if (amount === undefined || (amount !== null && amount < 0)) return fail('Giá trị chưa VAT phải là số không âm, hoặc để trống.');
  const margin = form.minMargin.trim() ? parseInputNumber(form.minMargin) : null;
  if (margin === undefined || (margin !== null && (margin < 0 || margin > 100))) {
    return fail('Tỷ suất lợi nhuận tối thiểu phải từ 0 đến 100, hoặc để trống.');
  }
  if (form.kinds.length > BUSINESS_PLAN_COST_KINDS_MAX) return fail(`Tối đa ${BUSINESS_PLAN_COST_KINDS_MAX} loại chi phí.`);
  const codes = new Set<string>();
  for (const [index, kind] of form.kinds.entries()) {
    const at = `Loại chi phí dòng ${index + 1}`;
    if (!kind.label.trim()) return fail(`${at}: nhập tên.`);
    if (!BUSINESS_PLAN_COST_KIND_CODE.test(kind.code)) return fail(`${at}: mã gồm 2 đến 20 chữ hoa, số, gạch dưới và bắt đầu bằng chữ.`);
    if (codes.has(kind.code)) return fail(`${at}: mã ${kind.code} bị trùng.`);
    codes.add(kind.code);
  }
  return {
    ok: true,
    body: {
      mode: form.mode,
      requiredQuoteTypeIds: [...form.quoteTypeIds],
      requiredMinAmount: amount,
      minMarginPercent: margin,
      costKinds: form.kinds.map((kind) => ({ code: kind.code, label: kind.label.trim(), treatment: kind.treatment, active: kind.active })),
    },
  };
}
