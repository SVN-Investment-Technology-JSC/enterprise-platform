import {
  isLinkedCopyableType,
  planLinkedAttributeCopy,
  PROCEDURE_ATTRIBUTE_TYPE_LABELS,
  PROCEDURE_LINKED_SKIP_REASON_LABELS,
  type ProcedureAttributeDefinition,
  type ProcedureLinkedInitiator,
  type ProcedureLinkedOptions,
  type ProcedureStepDefinition,
} from '@enterprise-platform/contracts-procedure-engine';

/** Một dòng "Ánh xạ thêm" đang soạn (chưa chọn đủ thì để chuỗi rỗng). */
export interface LinkedMapDraftRow {
  readonly from: string;
  readonly to: string;
}

/** Trạng thái phần "Hồ sơ nối tiếp" trong hộp Cấu hình bước. */
export interface LinkedOptionsDraft {
  readonly initiator: ProcedureLinkedInitiator;
  readonly copyMatching: boolean;
  /** Mã tự khớp đã chọn "Không chép". */
  readonly excluded: readonly string[];
  readonly rows: readonly LinkedMapDraftRow[];
}

/**
 * Trạng thái ban đầu. Bước đã nối tiếp từ trước mà chưa có cấu hình giữ "Hệ thống" (không đổi hành vi ngầm); cấu hình
 * MỚI (bước chưa nối tiếp) chọn sẵn "Người khởi tạo hồ sơ hiện tại" kèm chép thuộc tính trùng mã.
 */
export function initialLinkedOptionsDraft(
  step: Pick<ProcedureStepDefinition, 'linkedDefinitionId' | 'linkedOptions'>,
): LinkedOptionsDraft {
  const options = step.linkedOptions;
  const initiator: ProcedureLinkedInitiator =
    options?.initiator ?? (step.linkedDefinitionId ? 'system' : 'parent_initiator');
  return {
    initiator,
    copyMatching: options?.copyMatchingAttributes ?? initiator === 'parent_initiator',
    excluded: (options?.attributeMap ?? []).filter((entry) => entry.to === null).map((entry) => entry.from),
    rows: (options?.attributeMap ?? [])
      .filter((entry): entry is { from: string; to: string } => entry.to !== null)
      .map((entry) => ({ from: entry.from, to: entry.to })),
  };
}

/** Cấu hình gửi lên server. Trùng mặc định ("Hệ thống", không chép, không ánh xạ) thì bỏ trống để bước cũ không đổi. */
export function buildLinkedOptions(
  draft: LinkedOptionsDraft,
  /** Mã thuộc tính hiện có của quy trình này; có thì bỏ "Không chép" / dòng ánh xạ trỏ vào mã đã bị xoá. */
  sourceCodes?: ReadonlySet<string>,
): ProcedureLinkedOptions | undefined {
  const known = (code: string) => !sourceCodes || sourceCodes.has(code);
  const rows = draft.rows.filter((row) => row.from && row.to && known(row.from));
  const attributeMap = [
    ...(draft.copyMatching ? [...new Set(draft.excluded)].filter(known).map((from) => ({ from, to: null })) : []),
    ...rows.map((row) => ({ from: row.from, to: row.to })),
  ];
  if (draft.initiator === 'system' && !draft.copyMatching && attributeMap.length === 0) return undefined;
  return {
    initiator: draft.initiator,
    copyMatchingAttributes: draft.copyMatching,
    ...(attributeMap.length ? { attributeMap } : {}),
  };
}

/** Lỗi chặn lưu: dòng ánh xạ chọn thiếu một bên, hoặc một mã đích nhận hai nguồn. */
export function linkedOptionsDraftError(draft: LinkedOptionsDraft): string | undefined {
  if (draft.rows.some((row) => !row.from !== !row.to)) {
    return 'Dòng ánh xạ thuộc tính phải chọn đủ thuộc tính nguồn và thuộc tính đích (hoặc xoá dòng đó).';
  }
  const targets = draft.rows.map((row) => row.to).filter(Boolean);
  const duplicate = targets.find((code, index) => targets.indexOf(code) !== index);
  return duplicate ? `Thuộc tính đích “${duplicate}” được ánh xạ hai lần.` : undefined;
}

/** Một thuộc tính trùng mã ở hai quy trình, cho danh sách tự khớp có ô "chép / không chép". */
export interface LinkedMatchRow {
  readonly code: string;
  readonly name: string;
  readonly typeLabel: string;
  /** Khác kiểu hoặc kiểu Tệp: không chép được, chỉ hiện lý do. */
  readonly blockedReason?: string;
  readonly excluded: boolean;
}

export interface LinkedPreview {
  readonly matches: readonly LinkedMatchRow[];
  /** "Sẽ chép: …" — tên thuộc tính ở quy trình nối tiếp, kèm nguồn khi là ánh xạ thêm. */
  readonly copied: readonly string[];
  /** "bỏ qua: …" kèm lý do. */
  readonly skipped: readonly string[];
}

export function linkedPreview(
  sourceAttributes: readonly ProcedureAttributeDefinition[] | undefined,
  targetAttributes: readonly ProcedureAttributeDefinition[] | undefined,
  draft: LinkedOptionsDraft,
): LinkedPreview {
  const plan = planLinkedAttributeCopy(sourceAttributes, targetAttributes, buildLinkedOptions(draft) ?? { initiator: 'system' });
  const sources = new Map((sourceAttributes ?? []).map((attribute) => [attribute.code, attribute]));
  const excluded = new Set(draft.excluded);
  const matches = (targetAttributes ?? [])
    .filter((target) => sources.has(target.code))
    .map((target): LinkedMatchRow => {
      const source = sources.get(target.code) as ProcedureAttributeDefinition;
      const blockedReason =
        source.type !== target.type
          ? `${PROCEDURE_LINKED_SKIP_REASON_LABELS.type_mismatch}: ${PROCEDURE_ATTRIBUTE_TYPE_LABELS[source.type]} → ${PROCEDURE_ATTRIBUTE_TYPE_LABELS[target.type]}`
          : !isLinkedCopyableType(target.type)
            ? PROCEDURE_LINKED_SKIP_REASON_LABELS.file
            : undefined;
      return {
        code: target.code,
        name: target.name,
        typeLabel: PROCEDURE_ATTRIBUTE_TYPE_LABELS[target.type],
        ...(blockedReason ? { blockedReason } : {}),
        excluded: excluded.has(target.code),
      };
    });
  return {
    matches,
    copied: plan.pairs.map((pair) => (pair.auto ? pair.to.name : `${pair.to.name} (từ ${pair.from.name})`)),
    skipped: plan.skipped.map(
      (item) => `${item.toName ?? item.to}${item.from !== item.to ? ` (từ ${item.fromName ?? item.from})` : ''}: ${PROCEDURE_LINKED_SKIP_REASON_LABELS[item.reason]}`,
    ),
  };
}

/** Thuộc tính nguồn chọn được cho dòng ánh xạ: thuộc tính quy trình này, trừ kiểu Tệp. */
export function linkedSourceChoices(sourceAttributes: readonly ProcedureAttributeDefinition[] | undefined) {
  return (sourceAttributes ?? [])
    .filter((attribute) => isLinkedCopyableType(attribute.type))
    .map((attribute) => ({
      value: attribute.code,
      label: attribute.name,
      description: `${attribute.code} · ${PROCEDURE_ATTRIBUTE_TYPE_LABELS[attribute.type]}`,
    }));
}

/** Thuộc tính đích cho một nguồn: cùng kiểu với nguồn; chưa chọn nguồn thì mọi thuộc tính chép được. */
export function linkedTargetChoices(
  sourceAttributes: readonly ProcedureAttributeDefinition[] | undefined,
  targetAttributes: readonly ProcedureAttributeDefinition[] | undefined,
  from: string,
) {
  const sourceType = (sourceAttributes ?? []).find((attribute) => attribute.code === from)?.type;
  return (targetAttributes ?? [])
    .filter((attribute) => isLinkedCopyableType(attribute.type) && (!sourceType || attribute.type === sourceType))
    .map((attribute) => ({
      value: attribute.code,
      label: attribute.name,
      description: `${attribute.code} · ${PROCEDURE_ATTRIBUTE_TYPE_LABELS[attribute.type]}`,
    }));
}
