import {
  PAYMENT_TERM_CONDITION_LABELS,
  type ContractDetail,
  type ContractLine,
  type CrmFieldChange,
  type PaymentTerm,
} from '@enterprise-platform/contracts-crm';

/** Phần đầu hợp đồng đem so; khách so theo id nhưng ghi tên để đọc lại được. */
export type ContractHeader = Pick<
  ContractDetail,
  | 'type'
  | 'customerId'
  | 'customerName'
  | 'title'
  | 'signedDate'
  | 'validFrom'
  | 'validTo'
  | 'value'
  | 'warrantyMonths'
  | 'warehouseCode'
  | 'ownerUserId'
  | 'note'
>;

type ComparableTerm = Pick<PaymentTerm, 'name' | 'percent' | 'amount' | 'condition' | 'dueDate' | 'dueDays' | 'note'>;

const HEADER_FIELDS = ['type', 'title', 'signedDate', 'validFrom', 'validTo', 'value', 'warrantyMonths', 'warehouseCode', 'note'] as const;

/** Những trường của phần đầu đã đổi. */
export function contractHeaderChanges(before: ContractHeader, after: ContractHeader): CrmFieldChange[] {
  const changes: CrmFieldChange[] = HEADER_FIELDS.filter((field) => before[field] !== after[field]).map((field) => ({
    field,
    from: before[field],
    to: after[field],
  }));
  if (before.customerId !== after.customerId) changes.push({ field: 'customer', from: before.customerName, to: after.customerName });
  if (before.ownerUserId !== after.ownerUserId) changes.push({ field: 'owner', from: before.ownerUserId, to: after.ownerUserId });
  return changes;
}

/** Dòng nhận diện theo mặt hàng và đơn vị (duy nhất trong hợp đồng lập riêng): id dòng đổi mỗi lần lưu. */
const lineKey = (line: ContractLine) => `${line.materialId}|${line.unit.toLowerCase()}`;
const lineSubject = (line: ContractLine) => `${line.materialName} (${line.unit})`;

const LINE_FIELDS = [
  ['lineQuantity', 'quantity'],
  ['lineUnitPrice', 'unitPrice'],
  ['lineVatRate', 'vatRate'],
  ['lineDiscountPercent', 'discountPercent'],
  ['lineNote', 'note'],
] as const;

/** Dòng thêm, bỏ và từng ô đã đổi của dòng còn lại. */
export function contractLineChanges(before: readonly ContractLine[], after: readonly ContractLine[]): CrmFieldChange[] {
  const old = new Map(before.map((line) => [lineKey(line), line]));
  const kept = new Set(after.map(lineKey));
  const changes: CrmFieldChange[] = before
    .filter((line) => !kept.has(lineKey(line)))
    .map((line) => ({ field: 'lineRemoved', subject: lineSubject(line), from: line.quantity, to: null }));
  for (const line of after) {
    const previous = old.get(lineKey(line));
    if (!previous) {
      changes.push({ field: 'lineAdded', subject: lineSubject(line), from: null, to: line.quantity });
      continue;
    }
    for (const [field, key] of LINE_FIELDS) {
      if (previous[key] !== line[key]) changes.push({ field, subject: lineSubject(line), from: previous[key], to: line[key] });
    }
  }
  return changes;
}

const day = (value: string) => value.split('-').reverse().join('/');
const decimal = (value: number) => value.toLocaleString('vi-VN', { maximumFractionDigits: 4 });

/** Một câu tả danh sách đợt; đợt phần trăm không ghi số tiền vì số tiền đi theo giá trị hợp đồng. */
function termsText(terms: readonly ComparableTerm[]): string | null {
  if (!terms.length) return null;
  return terms
    .map((term) =>
      [
        `${term.name}: ${term.percent === null ? `${decimal(term.amount)} đ` : `${decimal(term.percent)}%`}`,
        PAYMENT_TERM_CONDITION_LABELS[term.condition],
        term.dueDate ? `hạn ${day(term.dueDate)}` : '',
        term.dueDays === null ? '' : `sau ${term.dueDays} ngày`,
        term.note ?? '',
      ]
        .filter(Boolean)
        .join(', '),
    )
    .join('; ');
}

export function paymentTermChanges(before: readonly ComparableTerm[], after: readonly ComparableTerm[]): CrmFieldChange[] {
  const from = termsText(before);
  const to = termsText(after);
  return from === to ? [] : [{ field: 'paymentTerms', from, to }];
}
