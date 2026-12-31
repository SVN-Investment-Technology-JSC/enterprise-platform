import {
  BUSINESS_PLAN_AMOUNT_MAX,
  BUSINESS_PLAN_COST_KIND_CODE,
  BUSINESS_PLAN_COST_KINDS_MAX,
  BUSINESS_PLAN_COST_TREATMENTS,
  BUSINESS_PLAN_MODES,
  DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS,
  type BusinessPlanCostKindDef,
  type BusinessPlanProcessSettings,
  type BusinessPlanStatus,
} from '@enterprise-platform/contracts-crm';
import { CrmValidationError } from './crm.error.js';
import { isUuid } from './fields.js';
import { roundVnd } from './pricing-engine.js';

/**
 * Quy định của công ty về PAKD (Cấu hình → Quy trình bán hàng): kiểm cấu hình người quản trị nhập, đọc cấu hình đã lưu và
 * quyết định một phiên bản báo giá có gửi duyệt được không. Hàm thuần.
 */

const LABEL_MAX = 100;

type Source = Partial<Record<keyof BusinessPlanProcessSettings, unknown>>;

const invalid = (code: string, message: string) => new CrmValidationError(code, message);

const numberOf = (value: unknown): unknown => (typeof value === 'string' && value.trim() !== '' ? Number(value) : value);
const blank = (value: unknown) => value === undefined || value === null || value === '';

function modeOf(value: unknown): BusinessPlanProcessSettings['mode'] {
  const mode = BUSINESS_PLAN_MODES.find((candidate) => candidate === value);
  if (!mode) throw invalid('INVALID_MODE', 'Vui lòng chọn cách dùng phương án kinh doanh.');
  return mode;
}

function quoteTypeIdsOf(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every(isUuid)) throw invalid('INVALID_QUOTE_TYPES', 'Danh sách loại báo giá không hợp lệ.');
  const ids = value.map((id) => id.toLowerCase());
  if (new Set(ids).size !== ids.length) throw invalid('INVALID_QUOTE_TYPES', 'Có loại báo giá bị chọn hai lần.');
  return ids;
}

function minAmountOf(value: unknown): number | null {
  if (blank(value)) return null;
  const amount = numberOf(value);
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > BUSINESS_PLAN_AMOUNT_MAX) {
    throw invalid('INVALID_NUMBER', 'Giá trị báo giá tối thiểu phải là số không âm hoặc để trống.');
  }
  return roundVnd(amount);
}

function minMarginOf(value: unknown): number | null {
  if (blank(value)) return null;
  const percent = numberOf(value);
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < -100 || percent > 100) {
    throw invalid('INVALID_NUMBER', 'Tỷ suất lợi nhuận tối thiểu phải từ -100 đến 100 hoặc để trống.');
  }
  if (Math.abs(Number(percent.toFixed(2)) - percent) > 1e-9) {
    throw invalid('INVALID_NUMBER', 'Tỷ suất lợi nhuận tối thiểu tối đa 2 chữ số thập phân.');
  }
  return percent;
}

function costKindOf(value: unknown): BusinessPlanCostKindDef {
  const raw = (value ?? {}) as Partial<Record<keyof BusinessPlanCostKindDef, unknown>>;
  const code = typeof raw.code === 'string' ? raw.code : '';
  if (!BUSINESS_PLAN_COST_KIND_CODE.test(code)) {
    throw invalid('INVALID_COST_KIND', 'Mã loại chi phí gồm 2 đến 20 ký tự chữ hoa, số, gạch dưới và bắt đầu bằng chữ.');
  }
  const label = typeof raw.label === 'string' ? raw.label.trim() : '';
  if (!label || label.length > LABEL_MAX) throw invalid('INVALID_COST_KIND', `Loại chi phí ${code}: tên từ 1 đến ${LABEL_MAX} ký tự.`);
  const treatment = BUSINESS_PLAN_COST_TREATMENTS.find((candidate) => candidate === raw.treatment);
  if (!treatment) throw invalid('INVALID_COST_KIND', `Loại chi phí “${label}”: vui lòng chọn cách tính.`);
  return { code, label, treatment, active: raw.active !== false };
}

function costKindsOf(value: unknown): BusinessPlanCostKindDef[] {
  if (!Array.isArray(value) || !value.length || value.length > BUSINESS_PLAN_COST_KINDS_MAX) {
    throw invalid('INVALID_COST_KINDS', `Cần từ 1 đến ${BUSINESS_PLAN_COST_KINDS_MAX} loại chi phí.`);
  }
  const kinds = value.map(costKindOf);
  if (new Set(kinds.map((kind) => kind.code)).size !== kinds.length) throw invalid('INVALID_COST_KINDS', 'Có mã loại chi phí bị trùng.');
  if (!kinds.some((kind) => kind.active)) throw invalid('INVALID_COST_KINDS', 'Cần ít nhất một loại chi phí đang dùng.');
  return kinds;
}

/**
 * Kiểm cấu hình người quản trị gửi lên. `current` là bản đang lưu: loại chi phí đã có không bỏ được (chỉ tắt) và không đổi
 * cách tính, để PAKD đã lập giữ đúng số.
 */
export function normalizeBusinessPlanProcessSettings(value: unknown, current: BusinessPlanProcessSettings): BusinessPlanProcessSettings {
  const source = (value ?? {}) as Source;
  const settings: BusinessPlanProcessSettings = {
    mode: modeOf(source.mode),
    requiredQuoteTypeIds: quoteTypeIdsOf(source.requiredQuoteTypeIds),
    requiredMinAmount: minAmountOf(source.requiredMinAmount),
    minMarginPercent: minMarginOf(source.minMarginPercent),
    costKinds: costKindsOf(source.costKinds),
  };
  const next = new Map(settings.costKinds.map((kind) => [kind.code, kind]));
  for (const previous of current.costKinds) {
    const kind = next.get(previous.code);
    if (!kind) {
      throw invalid('COST_KIND_REMOVED', `Không xoá được loại chi phí “${previous.label}” đã có; hãy tắt loại này.`);
    }
    if (kind.treatment !== previous.treatment) {
      throw invalid('COST_KIND_TREATMENT', `Không đổi được cách tính của “${previous.label}”; hãy tắt loại này và thêm loại mới.`);
    }
  }
  return settings;
}

/**
 * Đọc cấu hình đã lưu. Phần nào hỏng (sửa tay trong DB) thì phần đó về mặc định, không ném, để một giá trị sai không chặn
 * mọi báo giá và cũng không tự tắt quy định bắt buộc đã đặt.
 */
export function parseStoredBusinessPlanProcessSettings(value: unknown): BusinessPlanProcessSettings {
  const source = (value ?? {}) as Source;
  const fallback = DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS;
  const read = <T>(parse: () => T, otherwise: T): T => {
    try {
      return parse();
    } catch {
      return otherwise;
    }
  };
  const seen = new Set<string>();
  const kinds = (Array.isArray(source.costKinds) ? source.costKinds : []).flatMap((entry) => {
    const kind = read<BusinessPlanCostKindDef | null>(() => costKindOf(entry), null);
    if (!kind || seen.has(kind.code)) return [];
    seen.add(kind.code);
    return [kind];
  });
  return {
    mode: read(() => modeOf(source.mode), fallback.mode),
    requiredQuoteTypeIds: read(() => quoteTypeIdsOf(source.requiredQuoteTypeIds), [...fallback.requiredQuoteTypeIds]),
    requiredMinAmount: read(() => minAmountOf(source.requiredMinAmount), fallback.requiredMinAmount),
    minMarginPercent: read(() => minMarginOf(source.minMarginPercent), fallback.minMarginPercent),
    costKinds: kinds.some((kind) => kind.active) ? kinds : fallback.costKinds,
  };
}

export interface BusinessPlanGateInput {
  readonly settings: Pick<BusinessPlanProcessSettings, 'mode' | 'requiredQuoteTypeIds' | 'requiredMinAmount'>;
  readonly quoteTypeId: string | null;
  /** Thành tiền sau chiết khấu cộng phí vận chuyển, chưa VAT. */
  readonly amountBeforeVat: number;
  /** PAKD của chính phiên bản; `null` khi chưa lập. */
  readonly planStatus: BusinessPlanStatus | null;
  /** Có PAKD đã duyệt để đối chiếu (của phiên bản này hoặc phiên bản trước). */
  readonly hasApprovedBaseline: boolean;
  /** Số liệu hiện tại lệch quá ngưỡng so với PAKD đã duyệt đó. */
  readonly deviationExceeded: boolean;
  /** Công ty có luồng duyệt riêng Hoạt động cho PAKD. */
  readonly hasOwnFlow: boolean;
}

export interface BusinessPlanGate {
  readonly required: boolean;
  /** PAKD đang soạn được đi kèm báo giá để duyệt chung. */
  readonly draftAttachable: boolean;
  /** Vì sao chưa gửi duyệt báo giá được; câu không kèm số giá vốn, lợi nhuận. */
  readonly blocker: { readonly code: string; readonly message: string } | null;
}

export function resolveBusinessPlanGate(input: BusinessPlanGateInput): BusinessPlanGate {
  const { mode, requiredQuoteTypeIds, requiredMinAmount } = input.settings;
  if (mode === 'OFF') return { required: false, draftAttachable: false, blocker: null };
  const required =
    mode === 'REQUIRED' &&
    (!requiredQuoteTypeIds.length || (!!input.quoteTypeId && requiredQuoteTypeIds.includes(input.quoteTypeId.toLowerCase()))) &&
    (requiredMinAmount === null || input.amountBeforeVat >= requiredMinAmount);
  const draftAttachable = mode === 'OPTIONAL' && !input.hasOwnFlow;
  const gate = (code?: string, message?: string): BusinessPlanGate => ({
    required,
    draftAttachable,
    blocker: code && message ? { code, message } : null,
  });
  if (input.planStatus === 'PENDING') {
    return gate('PLAN_PENDING', 'Phương án kinh doanh đang chờ duyệt riêng; vui lòng đợi kết quả duyệt rồi gửi duyệt báo giá.');
  }
  if (input.planStatus === 'REJECTED') {
    return gate('PLAN_REJECTED', 'Phương án kinh doanh bị từ chối, vui lòng sửa lại trước khi gửi duyệt báo giá.');
  }
  if (input.planStatus === 'DRAFT') {
    if (required) return gate('PLAN_REQUIRED', 'Hãy trình duyệt phương án kinh doanh và được duyệt trước khi gửi duyệt báo giá.');
    if (input.hasOwnFlow) return gate('PLAN_OWN_FLOW', 'Phương án kinh doanh duyệt theo quy trình riêng, hãy trình duyệt phương án trước.');
    return gate();
  }
  if (!required) return gate();
  if (input.planStatus === null && !input.hasApprovedBaseline) {
    return gate('PLAN_REQUIRED', 'Báo giá này phải có phương án kinh doanh đã duyệt. Hãy lập và trình duyệt phương án trước.');
  }
  if (input.deviationExceeded) {
    return gate(
      'PLAN_OUTDATED',
      input.planStatus === 'APPROVED'
        ? 'Báo giá đã đổi so với phương án kinh doanh đã duyệt. Hãy lập lại phương án và trình duyệt lại.'
        : 'Báo giá đã đổi so với phương án kinh doanh đã duyệt. Hãy lập phương án cho phiên bản này và trình duyệt.',
    );
  }
  return gate();
}
