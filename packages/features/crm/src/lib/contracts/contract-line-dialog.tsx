'use client';

import type { ContractLine } from '@enterprise-platform/contracts-crm';
import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { useState } from 'react';
import { CrmDialog, Field } from '../components/crm-ui';
import { parseInputNumber } from '../pricing/pricing.model';
import { formatMoney } from '../sales.model';
import styles from '../sales.module.scss';
import { FormSection } from '../ui';
import { contractLineAmountOf, grossUnitPrice, parseDiscountPercent, priceAfterDiscount } from './contract.model';

export type ContractLineEdit = Pick<ContractLine, 'quantity' | 'unitPrice' | 'vatRate' | 'discountPercent' | 'note'>;

const text = (value: number | null) => (value === null ? '' : String(value));

/**
 * Sửa một dòng của hợp đồng Nháp lập riêng: số lượng, giá, chiết khấu, thuế suất, ghi chú. Người dùng nhập giá trước
 * chiết khấu; giá khung (sau chiết khấu) là số được lưu và lấy sang đơn bán.
 */
export function ContractLineDialog({
  line,
  submitting,
  onClose,
  onSave,
}: {
  line: ContractLine;
  submitting: boolean;
  onClose: () => void;
  onSave: (next: ContractLineEdit) => void;
}) {
  const [initial] = useState(() => ({
    quantity: text(line.quantity),
    price: text(grossUnitPrice(line.unitPrice, line.discountPercent)),
    discount: text(line.discountPercent),
    vat: text(line.vatRate),
    note: line.note ?? '',
  }));
  const [form, setForm] = useState(initial);
  const [error, setError] = useState<string>();
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));

  const quantity = form.quantity.trim() ? parseInputNumber(form.quantity) : null;
  const price = parseInputNumber(form.price);
  const discount = parseDiscountPercent(form.discount);
  // Không đụng giá, chiết khấu thì giữ đúng giá đã lưu: tính ngược rồi tính xuôi có thể lệch 0,01 đồng.
  const untouchedPrice = form.price === initial.price && form.discount === initial.discount;
  const unitPrice = untouchedPrice ? line.unitPrice : price !== undefined && discount !== undefined ? priceAfterDiscount(price, discount) : undefined;

  function save() {
    const vat = parseInputNumber(form.vat);
    if (quantity === undefined || (quantity !== null && quantity <= 0)) return setError('Số lượng phải lớn hơn 0, hoặc bỏ trống.');
    if (price === undefined || price < 0) return setError('Vui lòng nhập giá không âm.');
    if (discount === undefined) return setError('Chiết khấu phải từ 0 đến dưới 100%.');
    if (vat === undefined || vat < 0 || vat > 100) return setError('Thuế suất phải từ 0 đến 100%.');
    if (unitPrice === undefined) return;
    setError(undefined);
    onSave({ quantity, unitPrice, vatRate: vat, discountPercent: discount, note: form.note.trim() || null });
  }

  return (
    <CrmDialog
      open
      wide
      title={`Sửa dòng ${line.lineNo}`}
      subtitle={`${line.materialName} (${line.materialCode})`}
      submitLabel="Lưu dòng"
      submitting={submitting}
      dirty={JSON.stringify(form) !== JSON.stringify(initial)}
      error={error}
      onClose={onClose}
      onSubmit={save}
    >
      <FormSection title="Số lượng và giá" columns={2}>
        <Field label="Số lượng" hint={`Bỏ trống: chỉ chốt giá (đơn vị: ${line.unit})`}>
          <VnNumberInput className={styles.input} aria-label="Số lượng" maxDecimals={3} value={form.quantity} onChange={(value) => set({ quantity: value })} />
        </Field>
        <Field label="Giá trước chiết khấu (VND)" required>
          <VnNumberInput className={styles.input} aria-label="Giá trước chiết khấu" maxDecimals={2} value={form.price} onChange={(value) => set({ price: value })} />
        </Field>
        <Field label="Chiết khấu (%)">
          <VnNumberInput className={styles.input} aria-label="Chiết khấu" maxDecimals={4} value={form.discount} onChange={(value) => set({ discount: value })} />
        </Field>
        <Field label="Thuế suất (%)" required>
          <VnNumberInput className={styles.input} aria-label="Thuế suất" maxDecimals={2} value={form.vat} onChange={(value) => set({ vat: value })} />
        </Field>
      </FormSection>
      <p role="status">
        Giá khung sau chiết khấu: <strong>{unitPrice === undefined ? '—' : formatMoney(unitPrice)}</strong>
        {unitPrice !== undefined && quantity ? (
          <>
            {' '}
            · Thành tiền trước VAT: <strong>{formatMoney(contractLineAmountOf(quantity, unitPrice) ?? 0)}</strong>
          </>
        ) : null}
      </p>
      <Field label="Ghi chú" wide>
        <textarea className={styles.textarea} rows={2} maxLength={1000} value={form.note} onChange={(event) => set({ note: event.target.value })} />
      </Field>
    </CrmDialog>
  );
}
