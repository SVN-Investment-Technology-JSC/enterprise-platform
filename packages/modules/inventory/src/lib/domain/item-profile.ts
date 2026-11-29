import {
  MAX_LOOKUP_CODE_LENGTH,
  stockLevelStatus,
  type InventoryItemKind,
  type InventoryItemProfile,
  type InventoryLookupCandidate,
  type LookupMatchField,
} from '@enterprise-platform/contracts-inventory';
import { InventoryError } from './inventory.error.js';

/** Một mặt hàng khớp với mã đã quét. */
export interface LookupMatch {
  readonly materialId: string;
  readonly code: string;
  readonly name: string;
  readonly kind: InventoryItemKind;
  readonly unit?: string;
  readonly matchedBy: LookupMatchField;
  readonly matchedValue: string;
}

/** Hồ sơ trước khi gắn trạng thái tồn, che giá và thông tin khớp mã (xem `finishItemProfile`). */
export type InventoryItemProfileCore = Omit<
  InventoryItemProfile,
  'matchedBy' | 'matchedValue' | 'stockStatus' | 'costVisible'
>;

/** Mã quét rỗng hoặc dài bất thường thì báo lỗi sớm, không chạy truy vấn. */
export function assertLookupCode(code: string): void {
  if (!code) throw new InventoryError('VALIDATION', 'Mã cần tra cứu không được để trống.');
  if (code.length > MAX_LOOKUP_CODE_LENGTH) {
    throw new InventoryError('VALIDATION', `Mã cần tra cứu dài quá ${MAX_LOOKUP_CODE_LENGTH} ký tự.`);
  }
}

export function lookupNotFound(code: string): InventoryError {
  return new InventoryError(
    'LOOKUP_NOT_FOUND',
    `Không tìm thấy sản phẩm nào có mã, mã vạch hay số serial là "${code}".`,
    404,
  );
}

export function toCandidate(match: LookupMatch): InventoryLookupCandidate {
  return {
    code: match.code,
    name: match.name,
    kind: match.kind,
    unit: match.unit,
    matchedBy: match.matchedBy,
    matchedValue: match.matchedValue,
  };
}

/**
 * Hoàn thiện hồ sơ: gắn trạng thái tồn theo định mức, cách khớp mã, và che giá vốn khi người xem không có quyền
 * xem giá (`avgCost` thành null, `costVisible` false) để số không lọt ra qua API.
 */
export function finishItemProfile(
  core: InventoryItemProfileCore,
  matchedBy: LookupMatchField,
  matchedValue: string,
  costVisible: boolean,
): InventoryItemProfile {
  return {
    ...core,
    avgCost: costVisible ? core.avgCost : null,
    costVisible,
    stockStatus: core.kind === 'SERVICE' ? 'NO_NORM' : stockLevelStatus(core.totals.available, core.minStock),
    matchedBy,
    matchedValue,
  };
}
