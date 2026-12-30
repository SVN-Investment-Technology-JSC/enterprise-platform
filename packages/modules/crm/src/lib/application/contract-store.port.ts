import type {
  ContractDetail,
  ContractLine,
  ContractQuotePreview,
  ContractSigner,
  ContractStatus,
  ContractSummary,
  ContractType,
  CrmFieldChange,
  CrmPage,
} from '@enterprise-platform/contracts-crm';
import type { KeysetCursor } from '../domain/pagination.js';
import type { PaymentTermDraft } from '../domain/payment-terms.js';
import type { CrmDataScope } from './data-scope.js';
import type { ReservedStock } from './fulfillment.port.js';

/**
 * Port lưu trữ hợp đồng (GĐ4). Hàm đọc nhận `scope` và lọc theo người phụ trách
 * hợp đồng; ngoài phạm vi đọc ra `undefined`. Hàm ghi khoá dòng hợp đồng rồi so
 * lại `revision` và trạng thái service đã đọc: lệch thì 409, không ghi đè.
 */

export const CRM_CONTRACT_STORE = Symbol('CRM_CONTRACT_STORE');
export const CRM_SALES_SETTINGS_STORE = Symbol('CRM_SALES_SETTINGS_STORE');

export interface ContractFilter {
  readonly q?: string;
  readonly status?: ContractStatus;
  readonly type?: ContractType;
  readonly customerId?: string;
  readonly ownerUserId?: string;
  /** Chỉ hợp đồng Hiệu lực có ngày kết thúc trong `[today, expiringBefore]`. */
  readonly expiring?: { readonly today: string; readonly until: string };
  readonly cursor?: KeysetCursor;
  /** Phân trang theo số trang (bỏ qua `cursor`). */
  readonly page?: number;
  /** `key` hoặc `-key`, chỉ dùng khi có `page`; store tra khoá trong cột được phép. */
  readonly sort?: string;
  readonly limit: number;
}

export interface ContractRecord {
  readonly type: ContractType;
  readonly customerId: string;
  readonly title: string;
  readonly signedDate: string | null;
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly value: number;
  readonly warrantyMonths: number | null;
  readonly warehouseCode: string | null;
  readonly ownerUserId: string;
  readonly note: string | null;
}

export type ContractLineRecord = ContractLine;

/** Phần thêm ghi cùng transaction xác nhận. */
export interface ContractConfirmExtra {
  readonly signer: ContractSigner | null;
  /** Bước bắt buộc: kiểm lại là vẫn còn đánh dấu xong. */
  readonly requiredSteps: readonly { readonly stepId: string; readonly name: string }[];
}

/** Phần đầu hợp đồng lập từ báo giá; `value` rỗng là lấy tổng phiên bản khách chấp nhận. */
export type ContractQuoteRecord = Omit<ContractRecord, 'value'> & { readonly value: number | null };

export interface ContractTransition {
  readonly from: ContractStatus;
  readonly to: Exclude<ContractStatus, 'DRAFT' | 'ACTIVE'>;
  /** Tên thao tác ghi nhật ký: `cancel`, `complete`, `liquidate`. */
  readonly action: string;
  readonly reason: string | null;
}

export interface ContractStore {
  listContracts(tenantId: string, scope: CrmDataScope, filter: ContractFilter): Promise<CrmPage<ContractSummary>>;
  getContract(tenantId: string, scope: CrmDataScope, id: string): Promise<ContractDetail | undefined>;
  /** Tạo hợp đồng Nháp cùng dòng và nhật ký. Trả id. */
  createContract(tenantId: string, record: ContractRecord, lines: readonly ContractLineRecord[], actorId: string): Promise<string>;
  /**
   * Tạo hợp đồng Nháp gắn báo giá trong một transaction: khoá báo giá, kiểm lại (khách chấp nhận, chưa chuyển hay
   * gắn, cùng khách), dòng lấy từ phiên bản khách chấp nhận như khi chuyển báo giá, `value` rỗng thì lấy tổng phiên
   * bản; đánh dấu báo giá đã chuyển và ghi nhật ký báo giá. Không sinh đơn bán. Trả id.
   */
  createContractFromQuote(tenantId: string, quoteId: string, record: ContractQuoteRecord, actorId: string): Promise<string>;
  /** Dòng, giá trị hợp đồng sẽ lấy từ báo giá (không khoá, không ghi); báo giá không gắn được thì 409. */
  quoteContractPreview(tenantId: string, quoteId: string): Promise<ContractQuotePreview>;
  /**
   * Sửa hợp đồng Nháp. `lines` rỗng (`undefined`) giữ dòng đang có; `terms`
   * có khi giá trị đổi (số tiền đợt phần trăm tính lại). `changes` ghi vào nhật ký `update`; rỗng thì không ghi.
   */
  updateContract(
    tenantId: string,
    id: string,
    revision: number,
    record: ContractRecord,
    lines: readonly ContractLineRecord[] | undefined,
    terms: readonly PaymentTermDraft[] | undefined,
    actorId: string,
    changes: readonly CrmFieldChange[],
    /** Bước chuẩn bị phải làm lại vì lần sửa này. */
    resetStepIds?: readonly string[],
  ): Promise<void>;
  /** Thay toàn bộ đợt thanh toán của hợp đồng Nháp. */
  savePaymentTerms(
    tenantId: string,
    id: string,
    revision: number,
    terms: readonly PaymentTermDraft[],
    actorId: string,
    changes: readonly CrmFieldChange[],
    resetStepIds?: readonly string[],
  ): Promise<void>;
  /** Nháp → Hiệu lực, ghi phần giữ hàng (rỗng khi không có dòng cần giữ). */
  confirm(
    tenantId: string,
    id: string,
    revision: number,
    reservation: ReservedStock | null,
    actorId: string,
    signedDate?: string | null,
    extra?: ContractConfirmExtra,
  ): Promise<void>;
  /** Huỷ, hoàn thành, thanh lý. Huỷ thì xếp lệnh nhả phần đang giữ (cả phần đơn đang dùng). */
  transition(tenantId: string, id: string, revision: number, transition: ContractTransition, actorId: string): Promise<void>;
  /** Số lần giữ hàng hiện tại (cho khoá chống lặp). */
  reserveAttempt(tenantId: string, id: string): Promise<number>;
  /** Lần giữ trước đã nhả: lần sau dùng khoá mới. */
  bumpReserveAttempt(tenantId: string, id: string): Promise<void>;
  /** Có đơn chưa huỷ nào của hợp đồng đã giao hàng. */
  hasDeliveredOrders(tenantId: string, id: string): Promise<boolean>;
  /** Job: hợp đồng Hiệu lực quá ngày kết thúc chuyển Hết hạn; tối đa `limit`. Trả số đã chuyển. */
  expireDue(tenantId: string, today: string, limit: number): Promise<number>;
}

export interface SalesSettingsStore {
  reservationHoldDays(tenantId: string): Promise<number>;
  contractExpiringDays(tenantId: string): Promise<number>;
  save(tenantId: string, settings: { reservationHoldDays: number; contractExpiringDays: number }, actorId: string): Promise<void>;
}
