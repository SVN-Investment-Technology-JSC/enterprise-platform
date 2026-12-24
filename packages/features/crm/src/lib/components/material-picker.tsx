'use client';

import type { CrmCatalogMaterial } from '@enterprise-platform/contracts-crm';
import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { useState } from 'react';
import { grossUnitPrice, parseDiscountPercent, priceAfterDiscount } from '../contracts/contract.model';
import { formatQuantity } from '../fulfillment.model';
import { formatPercent, parseInputNumber, parseVatRate } from '../pricing/pricing.model';
import { formatMoney } from '../sales.model';
import styles from '../sales.module.scss';
import { CodeCell, DataTable, FormSection, MoneyCell, PrimaryCell, TextCell, type DataColumn } from '../ui';
import { CatalogPager, CatalogSearchBar, useCatalogSearch } from './catalog-search';
import { CrmDialog, Field } from './crm-ui';

export interface PickedMaterial {
  readonly material: CrmCatalogMaterial;
  /** Rỗng khi cho phép bỏ trống (giá khung không số lượng). */
  readonly quantity: number | null;
  /** Có khi hộp thoại hỏi giá: giá khung (dòng hợp đồng) hoặc đơn giá ghi đè (dòng đơn bán). */
  readonly unitPrice: number | null;
  /** Thuế suất của giá khung (chỉ dòng hợp đồng, `withPrice`). */
  readonly vatRate: number | null;
  /** Chiết khấu đã trừ vào `unitPrice` (chỉ khi `withDiscount`). */
  readonly discountPercent?: number;
  /** Thuế suất sửa tay (chỉ dòng đơn bán, `withOverridePrice`); rỗng là theo bảng giá hoặc hợp đồng. */
  readonly overrideVatRate: number | null;
}

/**
 * Chọn một mặt hàng từ danh mục Kho (`GET /catalog/materials`) kèm tồn khả
 * dụng, giá vốn bình quân và giá bán (cột Giá của danh mục hàng hoá); nhập số lượng và (với dòng hợp đồng) giá khung, thuế.
 */
export function MaterialPickerDialog({
  title,
  withPrice = false,
  withDiscount = false,
  withOverridePrice = false,
  quantityOptional = false,
  submitLabel = 'Thêm dòng',
  subtitle,
  initial,
  onClose,
  onPick,
}: {
  title: string;
  withPrice?: boolean;
  /** Cùng `withPrice`: ô giá là giá trước chiết khấu, thêm ô chiết khấu; `unitPrice` trả ra là giá sau chiết khấu. */
  withDiscount?: boolean;
  /**
   * Ô "Đơn giá ghi đè" và "Thuế suất (%)" tuỳ chọn (dòng đơn bán): bỏ trống là theo giá, thuế suất của hợp đồng hoặc
   * bảng giá.
   */
  withOverridePrice?: boolean;
  /** Số lượng không bắt buộc (dòng hợp đồng: mặt hàng + giá khung, số lượng nếu có). */
  quantityOptional?: boolean;
  /** Nhãn nút xác nhận; mặc định "Thêm dòng" (đổi vật tư của dòng thì "Đổi vật tư"). */
  submitLabel?: string;
  subtitle?: string;
  /**
   * Giá trị điền sẵn khi đổi vật tư của một dòng có sẵn (giữ số lượng, giá của dòng cũ; người dùng sửa hoặc xoá được):
   * từ khoá tìm đầu tiên, số lượng, giá khung, thuế suất của giá khung, đơn giá và thuế suất ghi đè.
   */
  initial?: {
    readonly search?: string;
    readonly quantity?: number | null;
    /** Giá khung (sau chiết khấu nếu có `discount`). */
    readonly price?: number | null;
    readonly discount?: number | null;
    readonly vat?: number | null;
    readonly overridePrice?: number | null;
    readonly overrideVat?: number | null;
  };
  onClose: () => void;
  onPick: (picked: PickedMaterial) => Promise<void>;
}) {
  const catalog = useCatalogSearch(undefined, initial?.search ?? '');
  const text = (value: number | null | undefined, fallback = '') => (value === null || value === undefined ? fallback : String(value));
  const initialQuantity = initial?.quantity !== undefined ? text(initial.quantity) : quantityOptional ? '' : '1';
  const initialDiscount = text(initial?.discount || null);
  const initialPrice = text(initial?.price == null ? null : grossUnitPrice(initial.price, initial.discount ?? 0));
  const initialVat = text(initial?.vat, '10');
  const initialOverridePrice = text(initial?.overridePrice);
  const initialOverrideVat = text(initial?.overrideVat);
  const [selected, setSelected] = useState<CrmCatalogMaterial>();
  const [quantity, setQuantity] = useState(initialQuantity);
  const [price, setPrice] = useState(initialPrice);
  const [discount, setDiscount] = useState(initialDiscount);
  const [overridePrice, setOverridePrice] = useState(initialOverridePrice);
  const [vat, setVat] = useState(initialVat);
  const [overrideVat, setOverrideVat] = useState(initialOverrideVat);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const dirty =
    Boolean(selected) ||
    quantity !== initialQuantity ||
    price !== initialPrice ||
    discount !== initialDiscount ||
    overridePrice !== initialOverridePrice ||
    overrideVat !== initialOverrideVat ||
    vat !== initialVat;

  const typedPrice = parseInputNumber(price);
  const typedDiscount = parseDiscountPercent(discount);
  const discountHint = typedPrice !== undefined && typedDiscount ? `Giá khung sau chiết khấu: ${formatMoney(priceAfterDiscount(typedPrice, typedDiscount))}` : undefined;

  const columns: DataColumn<CrmCatalogMaterial>[] = [
    { title: 'Mã', dataIndex: 'code', width: 120, render: (value: string) => <CodeCell value={value} /> },
    { title: 'Tên mặt hàng', dataIndex: 'name', width: 260, render: (value: string) => <PrimaryCell title={value} /> },
    { title: 'ĐVT', dataIndex: 'unit', width: 80, render: (value: string | null) => <TextCell value={value} /> },
    {
      title: 'Tồn khả dụng',
      dataIndex: 'totalAvailable',
      width: 120,
      align: 'right',
      sortValue: (row) => (row.kind === 'SERVICE' ? null : (row.totalAvailable ?? 0)),
      render: (value: number | null, row) => (row.kind === 'SERVICE' ? <span className={styles.muted}>Dịch vụ</span> : formatQuantity(value ?? 0)),
    },
    { title: 'Giá vốn bình quân', dataIndex: 'avgCost', width: 150, align: 'right', render: (value: number | null) => <MoneyCell value={value} /> },
    { title: 'Giá bán đề xuất (Kho)', dataIndex: 'salePrice', width: 160, align: 'right', render: (value: number | null | undefined) => <MoneyCell value={value} /> },
  ];

  async function save() {
    if (!selected) return setError('Vui lòng chọn một mặt hàng trong bảng.');
    const amount = quantity.trim() ? parseInputNumber(quantity) : undefined;
    if (!quantityOptional || quantity.trim()) {
      if (amount === undefined || amount <= 0) return setError('Số lượng phải lớn hơn 0.');
    }
    const unitPrice = withPrice ? parseInputNumber(price) : undefined;
    if (withPrice && (unitPrice === undefined || unitPrice < 0)) return setError('Vui lòng nhập giá khung không âm.');
    const discountPercent = withDiscount ? parseDiscountPercent(discount) : 0;
    if (discountPercent === undefined) return setError('Chiết khấu phải từ 0 đến dưới 100%.');
    // Giá, chiết khấu điền sẵn không bị sửa thì giữ đúng giá khung cũ (tính ngược rồi xuôi có thể lệch 0,01 đồng).
    const keptPrice = initial?.price != null && price === initialPrice && discount === initialDiscount ? initial.price : undefined;
    const netPrice = keptPrice ?? (unitPrice === undefined ? undefined : priceAfterDiscount(unitPrice, discountPercent));
    const override = withOverridePrice && overridePrice.trim() ? parseInputNumber(overridePrice) : undefined;
    if (withOverridePrice && overridePrice.trim() && (override === undefined || override < 0)) {
      return setError('Đơn giá ghi đè phải là số không âm.');
    }
    const parsedVat = withOverridePrice && overrideVat.trim() ? parseVatRate(overrideVat) : undefined;
    if (parsedVat && !parsedVat.ok) return setError(parsedVat.error);
    setError(undefined);
    setSaving(true);
    try {
      await onPick({
        material: selected,
        quantity: amount ?? null,
        unitPrice: netPrice ?? override ?? null,
        ...(withDiscount ? { discountPercent } : {}),
        vatRate: withPrice ? (parseInputNumber(vat) ?? null) : null,
        overrideVatRate: parsedVat?.ok ? parsedVat.value : null,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmDialog
      open
      extraWide
      title={title}
      subtitle={subtitle}
      submitLabel={submitLabel}
      submitting={saving}
      dirty={dirty}
      error={error ?? catalog.error}
      footerStart={selected ? <span>Đã chọn: <strong>{selected.code}</strong> · {selected.name}</span> : 'Chưa chọn mặt hàng'}
      onClose={onClose}
      onSubmit={() => void save()}
    >
      <CatalogSearchBar catalog={catalog} />
      <DataTable<CrmCatalogMaterial>
        tableId="crm.material-picker"
        aria-label="Danh mục mặt hàng"
        rowKey="id"
        columns={columns}
        rows={catalog.items}
        loading={catalog.loading}
        clientSort
        scrollY={280}
        activeRowKey={selected?.id}
        rowSelection={{ type: 'radio', selectedRowKeys: selected ? [selected.id] : [], onChange: (_keys, rows) => setSelected(rows[0]) }}
        onRowClick={setSelected}
        empty={{ title: 'Không có mặt hàng phù hợp' }}
      />
      <CatalogPager catalog={catalog} />
      <FormSection title="Số lượng và giá" columns={withDiscount ? 2 : withPrice || withOverridePrice ? 3 : 1}>
        <Field
          label="Số lượng"
          required={!quantityOptional}
          hint={
            quantityOptional
              ? `Bỏ trống: chỉ chốt giá${selected?.unit ? ` (đơn vị: ${selected.unit})` : ''}`
              : selected?.unit
                ? `Đơn vị: ${selected.unit}`
                : undefined
          }
        >
          <VnNumberInput className={styles.input} aria-label="Số lượng" maxDecimals={3} value={quantity} onChange={setQuantity} />
        </Field>
        {withPrice ? (
          <>
            <Field label={withDiscount ? 'Giá trước chiết khấu, trước VAT (VND)' : 'Giá khung trước VAT (VND)'} required>
              <VnNumberInput className={styles.input} maxDecimals={2} value={price} onChange={setPrice} />
            </Field>
            {withDiscount ? (
              <Field label="Chiết khấu (%)" hint={discountHint}>
                <VnNumberInput className={styles.input} aria-label="Chiết khấu" maxDecimals={4} value={discount} onChange={setDiscount} />
              </Field>
            ) : null}
            <Field label="Thuế suất (%)">
              <VnNumberInput className={styles.input} maxDecimals={2} value={vat} onChange={setVat} />
            </Field>
          </>
        ) : null}
        {withOverridePrice ? (
          <Field label="Đơn giá ghi đè (VND)" help="Bỏ trống: theo giá hợp đồng hoặc bảng giá">
            <VnNumberInput className={styles.input} maxDecimals={2} aria-label="Đơn giá ghi đè" value={overridePrice} onChange={setOverridePrice} />
          </Field>
        ) : null}
        {withOverridePrice ? (
          <Field label="Thuế suất (%)" help="Bỏ trống: theo bảng giá hoặc hợp đồng">
            <VnNumberInput
              className={styles.input}
              maxDecimals={2}
              aria-label="Thuế suất"
              placeholder={selected && selected.vatRate !== undefined ? `Kho: ${formatPercent(selected.vatRate ?? 10)}` : 'Theo bảng giá'}
              value={overrideVat}
              onChange={setOverrideVat}
            />
          </Field>
        ) : null}
      </FormSection>
    </CrmDialog>
  );
}
