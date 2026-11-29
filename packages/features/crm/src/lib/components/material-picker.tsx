'use client';

import type { CrmCatalogMaterial } from '@enterprise-platform/contracts-crm';
import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { useState } from 'react';
import { formatQuantity } from '../fulfillment.model';
import { formatPercent, parseInputNumber, parseVatRate } from '../pricing/pricing.model';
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
    readonly price?: number | null;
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
  const initialPrice = text(initial?.price);
  const initialVat = text(initial?.vat, '10');
  const initialOverridePrice = text(initial?.overridePrice);
  const initialOverrideVat = text(initial?.overrideVat);
  const [selected, setSelected] = useState<CrmCatalogMaterial>();
  const [quantity, setQuantity] = useState(initialQuantity);
  const [price, setPrice] = useState(initialPrice);
  const [overridePrice, setOverridePrice] = useState(initialOverridePrice);
  const [vat, setVat] = useState(initialVat);
  const [overrideVat, setOverrideVat] = useState(initialOverrideVat);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const dirty =
    Boolean(selected) ||
    quantity !== initialQuantity ||
    price !== initialPrice ||
    overridePrice !== initialOverridePrice ||
    overrideVat !== initialOverrideVat ||
    vat !== initialVat;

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
        unitPrice: unitPrice ?? override ?? null,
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
      subtitle={
        subtitle ??
        (quantityOptional ? 'Tìm theo mã hoặc tên, bấm một dòng để chọn rồi nhập giá.' : 'Tìm theo mã hoặc tên, bấm một dòng để chọn rồi nhập số lượng.')
      }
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
        empty={{ title: 'Không có mặt hàng phù hợp', description: 'Thử tìm bằng mã hoặc tên khác.' }}
      />
      <CatalogPager catalog={catalog} />
      <FormSection title="Số lượng và giá" columns={withPrice || withOverridePrice ? 3 : 1}>
        <Field
          label="Số lượng"
          required={!quantityOptional}
          hint={
            quantityOptional
              ? `Không bắt buộc: bỏ trống là chỉ chốt giá${selected?.unit ? ` (đơn vị: ${selected.unit})` : ''}`
              : selected?.unit
                ? `Đơn vị: ${selected.unit}`
                : undefined
          }
        >
          <VnNumberInput className={styles.input} aria-label="Số lượng" maxDecimals={3} value={quantity} onChange={setQuantity} />
        </Field>
        {withPrice ? (
          <>
            <Field label="Giá khung trước VAT (VND)" required>
              <VnNumberInput className={styles.input} maxDecimals={2} value={price} onChange={setPrice} />
            </Field>
            <Field label="Thuế suất (%)">
              <VnNumberInput className={styles.input} maxDecimals={2} value={vat} onChange={setVat} />
            </Field>
          </>
        ) : null}
        {withOverridePrice ? (
          <Field label="Đơn giá ghi đè (VND)" hint="Bỏ trống: theo giá hợp đồng hoặc bảng giá">
            <VnNumberInput className={styles.input} maxDecimals={2} aria-label="Đơn giá ghi đè" value={overridePrice} onChange={setOverridePrice} />
          </Field>
        ) : null}
        {withOverridePrice ? (
          <Field label="Thuế suất (%)" hint="Bỏ trống: theo bảng giá hoặc hợp đồng">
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
