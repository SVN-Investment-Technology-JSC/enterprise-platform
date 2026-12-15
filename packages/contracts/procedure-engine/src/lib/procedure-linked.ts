/**
 * Quy trình nối tiếp: bước có `linkedDefinitionId` khi xong sẽ mở hồ sơ của quy trình khác. Tệp này giữ cấu hình của
 * phần mở rộng (ai là người khởi tạo hồ sơ nối tiếp, chép thuộc tính nào) và phép khớp thuộc tính dùng chung cho máy
 * chạy quy trình lẫn phần xem trước ở màn cấu hình bước, để hai bên không bao giờ khớp khác nhau.
 */
import type { ProcedureAttributeDefinition, ProcedureAttributeType } from './procedure-flow.types.js';

/** Nguồn của hồ sơ mở ra từ "Quy trình nối tiếp"; `sourceId` là id hồ sơ cha. */
export const PROCEDURE_LINKED_SOURCE_TYPE = 'linked_procedure' as const;

export const PROCEDURE_LINKED_INITIATORS = ['system', 'parent_initiator'] as const;

/**
 * Ai là người khởi tạo hồ sơ nối tiếp:
 * - `system`: "Hệ thống" (hành vi trước khi có tuỳ chọn này; dữ liệu cũ không có cấu hình được hiểu là giá trị này);
 * - `parent_initiator`: người khởi tạo hồ sơ cha, kèm chức danh khởi tạo và chuỗi quản lý trực tiếp của người đó.
 */
export type ProcedureLinkedInitiator = (typeof PROCEDURE_LINKED_INITIATORS)[number];

export const PROCEDURE_LINKED_INITIATOR_LABELS: Readonly<Record<ProcedureLinkedInitiator, string>> = {
  system: 'Hệ thống (mặc định)',
  parent_initiator: 'Người khởi tạo hồ sơ hiện tại',
};

/** Một dòng ánh xạ thuộc tính: mã ở hồ sơ cha → mã ở quy trình nối tiếp; `to = null` = không chép mã `from` khi tự khớp. */
export interface ProcedureLinkedAttributeMapEntry {
  readonly from: string;
  readonly to: string | null;
}

/** Cấu hình hồ sơ nối tiếp của một bước; lưu cùng bước (cột `config` jsonb và bản chụp phiên bản), không cần migration. */
export interface ProcedureLinkedOptions {
  /** Mặc định `system` = hành vi cũ. */
  readonly initiator: ProcedureLinkedInitiator;
  /** Chép thuộc tính trùng mã và cùng kiểu từ hồ sơ cha. Bỏ trống = bật khi `initiator = 'parent_initiator'`. */
  readonly copyMatchingAttributes?: boolean;
  /** Áp sau phần tự khớp và đè lên nó. Mỗi mã đích chỉ nhận một nguồn. */
  readonly attributeMap?: readonly ProcedureLinkedAttributeMapEntry[];
}

/** Cấu hình đã điền mặc định. Bước cũ (không có cấu hình) = "Hệ thống", không chép gì. */
export interface EffectiveProcedureLinkedOptions {
  readonly initiator: ProcedureLinkedInitiator;
  readonly copyMatchingAttributes: boolean;
  readonly attributeMap: readonly ProcedureLinkedAttributeMapEntry[];
}

export function isProcedureLinkedInitiator(value: unknown): value is ProcedureLinkedInitiator {
  return typeof value === 'string' && (PROCEDURE_LINKED_INITIATORS as readonly string[]).includes(value);
}

export function effectiveLinkedOptions(options: ProcedureLinkedOptions | null | undefined): EffectiveProcedureLinkedOptions {
  const initiator: ProcedureLinkedInitiator = options?.initiator === 'parent_initiator' ? 'parent_initiator' : 'system';
  return {
    initiator,
    copyMatchingAttributes: options?.copyMatchingAttributes ?? initiator === 'parent_initiator',
    attributeMap: options?.attributeMap ?? [],
  };
}

/** Lý do một cặp thuộc tính không được chép. */
export type ProcedureLinkedAttributeSkipReason =
  /** Hai bên khác kiểu dữ liệu. */
  | 'type_mismatch'
  /** Tệp đính kèm thuộc về hồ sơ cha, không chép sang hồ sơ khác. */
  | 'file'
  /** Mã nguồn không có ở quy trình hiện tại. */
  | 'missing_source'
  /** Mã đích không có ở quy trình nối tiếp. */
  | 'missing_target'
  /** Lúc chạy: giá trị "Danh sách chọn" của hồ sơ cha không có trong danh sách của quy trình nối tiếp. */
  | 'option_missing';

export const PROCEDURE_LINKED_SKIP_REASON_LABELS: Readonly<Record<ProcedureLinkedAttributeSkipReason, string>> = {
  type_mismatch: 'khác kiểu',
  file: 'tệp đính kèm không chép',
  missing_source: 'không còn ở quy trình này',
  missing_target: 'không có ở quy trình nối tiếp',
  option_missing: 'lựa chọn không có ở quy trình nối tiếp',
};

export interface ProcedureLinkedAttributePair {
  readonly from: ProcedureAttributeDefinition;
  readonly to: ProcedureAttributeDefinition;
  /** true = do tự khớp trùng mã; false = do dòng ánh xạ thêm. */
  readonly auto: boolean;
}

export interface ProcedureLinkedAttributeSkip {
  readonly from: string;
  readonly to: string;
  readonly fromName?: string;
  readonly toName?: string;
  readonly reason: ProcedureLinkedAttributeSkipReason;
}

export interface ProcedureLinkedAttributePlan {
  /** Cặp sẽ chép (đã đúng kiểu), theo thứ tự thuộc tính của quy trình nối tiếp. */
  readonly pairs: readonly ProcedureLinkedAttributePair[];
  /** Cặp bị bỏ qua và lý do. */
  readonly skipped: readonly ProcedureLinkedAttributeSkip[];
  /** Mã trùng giữa hai quy trình mà người cấu hình đã chọn "Không chép". */
  readonly excluded: readonly string[];
}

/**
 * Cặp thuộc tính sẽ chép từ hồ sơ cha sang hồ sơ nối tiếp (chỉ thuộc tính cấp quy trình).
 *
 * 1. Bật `copyMatchingAttributes`: mỗi thuộc tính của quy trình nối tiếp có mã trùng ở quy trình hiện tại được khớp,
 *    trừ mã có dòng `{ from: mã, to: null }` ("Không chép").
 * 2. Dòng ánh xạ `{ from, to }` áp sau và đè lên phần tự khớp ở cùng mã đích.
 * 3. Cặp khác kiểu, hay kiểu Tệp, bị bỏ qua (kèm lý do) chứ không ép kiểu.
 */
export function planLinkedAttributeCopy(
  sourceAttributes: readonly ProcedureAttributeDefinition[] | undefined,
  targetAttributes: readonly ProcedureAttributeDefinition[] | undefined,
  options: ProcedureLinkedOptions | EffectiveProcedureLinkedOptions | null | undefined,
): ProcedureLinkedAttributePlan {
  const effective = effectiveLinkedOptions(options);
  const sources = new Map((sourceAttributes ?? []).map((attribute) => [attribute.code, attribute]));
  const targets = new Map((targetAttributes ?? []).map((attribute) => [attribute.code, attribute]));
  const excluded = new Set(effective.attributeMap.filter((entry) => entry.to === null).map((entry) => entry.from));

  /** mã đích → { mã nguồn, tự khớp? } */
  const chosen = new Map<string, { from: string; auto: boolean }>();
  if (effective.copyMatchingAttributes) {
    for (const code of targets.keys()) {
      if (sources.has(code) && !excluded.has(code)) chosen.set(code, { from: code, auto: true });
    }
  }
  const skipped: ProcedureLinkedAttributeSkip[] = [];
  for (const entry of effective.attributeMap) {
    if (entry.to === null) continue;
    if (!targets.has(entry.to)) {
      skipped.push({ from: entry.from, to: entry.to, fromName: sources.get(entry.from)?.name, reason: 'missing_target' });
      continue;
    }
    chosen.set(entry.to, { from: entry.from, auto: false });
  }

  const pairs: ProcedureLinkedAttributePair[] = [];
  for (const target of targetAttributes ?? []) {
    const choice = chosen.get(target.code);
    if (!choice) continue;
    const source = sources.get(choice.from);
    const base = { from: choice.from, to: target.code, fromName: source?.name, toName: target.name };
    if (!source) skipped.push({ ...base, reason: 'missing_source' });
    else if (source.type !== target.type) skipped.push({ ...base, reason: 'type_mismatch' });
    else if (target.type === 'file') skipped.push({ ...base, reason: 'file' });
    else pairs.push({ from: source, to: target, auto: choice.auto });
  }
  return {
    pairs,
    skipped,
    excluded: [...excluded].filter((code) => sources.has(code) && targets.has(code)),
  };
}

/** Kiểu dữ liệu chép được giữa hai quy trình (Tệp thuộc về hồ sơ cha nên không chép). */
export function isLinkedCopyableType(type: ProcedureAttributeType): boolean {
  return type !== 'file';
}

/**
 * Hồ sơ ở đầu kia của liên kết nối tiếp. `instanceId`, `code`, `definitionName`, `stepName` được ghi vào hồ sơ lúc
 * mở (không đổi về sau). `status` và `canView` do server điền theo người xem khi đọc hồ sơ: không có quyền xem hồ sơ
 * kia thì `canView = false` và giao diện chỉ hiện mã.
 */
export interface ProcedureLinkedInstanceRef {
  readonly instanceId: string;
  readonly code: string;
  readonly definitionName?: string;
  /** Bước của hồ sơ cha đã mở hồ sơ nối tiếp. */
  readonly stepName?: string;
  readonly status?: 'running' | 'completed' | 'rejected' | 'cancelled' | 'reversed';
  readonly canView?: boolean;
}
