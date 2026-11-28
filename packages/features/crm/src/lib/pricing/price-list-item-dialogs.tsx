'use client';

import type { CrmCatalogMaterial, PriceListDetail, PriceListItem } from '@enterprise-platform/contracts-crm';
import { toast, VnNumberInput } from '@enterprise-platform/shared-ui';
import { PackageSearch, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { CrmDialog, Field } from '../components/crm-ui';
import { CatalogPager, CatalogSearchBar, catalogKindLabel, useCatalogSearch } from '../components/catalog-search';
import { errorMessage, setManualPrice, setPriceListVatRate, updatePriceListItem, upsertPriceListItems } from '../crm-api';
import styles from '../sales.module.scss';
import { CodeCell, DataTable, FormSection, IconAction, InfoItem, InfoList, MoneyCell, NUMERIC_COLUMN, TextCell, type DataColumn } from '../ui';
import local from './pricing.module.scss';
import { buildPriceListItems, formatPercent, newPriceRow, parseInputNumber, parseUnitPrice, parseVatRate, priceText, type PriceRowDraft } from './pricing.model';

type DraftRow = PriceRowDraft & { readonly id: string };

/**
 * Thêm dòng giá: chọn một hoặc nhiều mặt hàng từ danh mục Kho (id, mã, tên, đơn vị lấy theo Kho,
 * không gõ tay), mỗi mặt hàng một hàng; chỉ đơn giá và thuế suất nhập tay (cho phép số thập phân).
 * Mặt hàng và đơn vị đã có trong bảng giá thì được cập nhật giá.
 */
export function AddPriceItemsDialog({
  priceListId,
  onClose,
  onSaved,
}: {
  priceListId: string;
  onClose: () => void;
  onSaved: (detail: PriceListDetail) => void;
}) {
  const catalog = useCatalogSearch();
  const [rows, setRows] = useState<readonly PriceRowDraft[]>([]);
  const [invalidIds, setInvalidIds] = useState<readonly string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  const touch = (next: readonly PriceRowDraft[]) => {
    setRows(next);
    setInvalidIds([]);
    setError(undefined);
  };
  const add = (materials: readonly CrmCatalogMaterial[]) => {
    const have = new Set(rows.map((row) => row.material.id));
    const fresh = materials.filter((material) => !have.has(material.id)).map((material) => newPriceRow(material));
    if (fresh.length) touch([...rows, ...fresh]);
  };
  const remove = (ids: readonly string[]) => touch(rows.filter((row) => !ids.includes(row.material.id)));
  const patch = (id: string, change: Partial<Pick<PriceRowDraft, 'unit' | 'price' | 'vat'>>) =>
    touch(rows.map((row) => (row.material.id === id ? { ...row, ...change } : row)));

  const catalogColumns: DataColumn<CrmCatalogMaterial>[] = [
    { title: 'Mã', dataIndex: 'code', width: 140, render: (value: string) => <CodeCell value={value} /> },
    { title: 'Tên', dataIndex: 'name', width: 260 },
    { title: 'Nhóm', dataIndex: 'kind', width: 100, sortValue: (row) => catalogKindLabel(row.kind), render: (value: string | null) => catalogKindLabel(value) },
    { title: 'Phân loại', dataIndex: 'tradeCategory', width: 140, render: (value: string | null | undefined) => <TextCell value={value} /> },
    { title: 'ĐVT', dataIndex: 'unit', width: 90, render: (value: string | null) => <TextCell value={value} /> },
    { title: 'Giá vốn bình quân', dataIndex: 'avgCost', width: 150, ...NUMERIC_COLUMN, render: (value: number | null) => <MoneyCell value={value} /> },
    { title: 'Giá bán đề xuất (Kho)', dataIndex: 'salePrice', width: 160, ...NUMERIC_COLUMN, render: (value: number | null | undefined) => <MoneyCell value={value} /> },
  ];

  const draftRows = useMemo<DraftRow[]>(() => rows.map((row) => ({ ...row, id: row.material.id })), [rows]);
  const rowColumns: DataColumn<DraftRow>[] = [
    { title: 'Mã', key: 'code', width: 130, sortValue: (row) => row.material.code, render: (_: unknown, row) => <CodeCell value={row.material.code} /> },
    { title: 'Tên mặt hàng', key: 'name', width: 220, sortValue: (row) => row.material.name, render: (_: unknown, row) => row.material.name },
    { title: 'Nhóm', key: 'kind', width: 100, sortValue: (row) => catalogKindLabel(row.material.kind), render: (_: unknown, row) => catalogKindLabel(row.material.kind) },
    {
      title: 'Giá vốn bình quân',
      key: 'avgCost',
      width: 140,
      ...NUMERIC_COLUMN,
      sortValue: (row) => row.material.avgCost ?? null,
      render: (_: unknown, row) => <MoneyCell value={row.material.avgCost} />,
    },
    {
      title: 'Giá bán đề xuất (Kho)',
      key: 'salePrice',
      width: 150,
      ...NUMERIC_COLUMN,
      sortValue: (row) => row.material.salePrice ?? null,
      render: (_: unknown, row) => <MoneyCell value={row.material.salePrice} />,
    },
    {
      title: 'ĐVT',
      dataIndex: 'unit',
      width: 100,
      render: (_: unknown, row) =>
        row.material.unit?.trim() ? (
          row.material.unit
        ) : (
          <input
            className={styles.input}
            aria-label={`Đơn vị tính ${row.material.code}`}
            aria-invalid={invalidIds.includes(row.material.id) || undefined}
            maxLength={50}
            value={row.unit}
            onChange={(event) => patch(row.material.id, { unit: event.target.value })}
          />
        ),
    },
    {
      title: 'Đơn giá (VND)',
      dataIndex: 'price',
      width: 150,
      sortValue: (row) => parseInputNumber(row.price) ?? null,
      render: (_: unknown, row) => (
        <VnNumberInput
          className={styles.input}
          maxDecimals={2}
          aria-label={`Đơn giá ${row.material.code}`}
          aria-invalid={invalidIds.includes(row.material.id) || undefined}
          value={row.price}
          onChange={(value) => patch(row.material.id, { price: value })}
        />
      ),
    },
    {
      title: 'Thuế suất (%)',
      dataIndex: 'vat',
      width: 120,
      sortValue: (row) => parseInputNumber(row.vat) ?? null,
      render: (_: unknown, row) => (
        <VnNumberInput
          className={styles.input}
          maxDecimals={2}
          aria-label={`Thuế suất ${row.material.code}`}
          aria-invalid={invalidIds.includes(row.material.id) || undefined}
          value={row.vat}
          placeholder="Bắt buộc"
          onChange={(value) => patch(row.material.id, { vat: value })}
        />
      ),
    },
    {
      key: '__actions',
      title: '',
      width: 52,
      align: 'right',
      sortKey: false,
      render: (_: unknown, row) => <IconAction label={`Bỏ ${row.material.code}`} icon={<X size={15} />} onClick={() => remove([row.material.id])} />,
    },
  ];

  async function submit() {
    const built = buildPriceListItems(rows, parseInputNumber);
    if (!built.ok) {
      setInvalidIds(built.invalidIds);
      return setError(built.error);
    }
    setSaving(true);
    setError(undefined);
    try {
      const detail = await upsertPriceListItems(priceListId, { items: built.items });
      toast.success(`Đã lưu ${built.items.length} dòng giá.`);
      onSaved(detail);
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được dòng giá.'));
      setSaving(false);
    }
  }

  return (
    <CrmDialog
      open
      extraWide
      title="Thêm dòng giá"
      subtitle="Chọn mặt hàng từ danh mục Kho, rồi nhập đơn giá và thuế suất cho từng dòng."
      submitLabel={rows.length ? `Lưu ${rows.length} dòng giá` : 'Lưu'}
      dirty={rows.length > 0}
      submitDisabled={!rows.length}
      submitting={saving}
      error={error ?? catalog.error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection title="1. Chọn mặt hàng" hint="Bấm một dòng hoặc ô tích để chọn, bấm lại để bỏ." columns={1}>
        <CatalogSearchBar catalog={catalog} />
        <div className={local.pickerTable}>
          <DataTable<CrmCatalogMaterial>
            tableId="crm.settings.price-item-catalog"
            aria-label="Danh mục mặt hàng Kho"
            rowKey="id"
            columns={catalogColumns}
            rows={catalog.items}
            loading={catalog.loading}
            clientSort
            scrollY={240}
            noun="mặt hàng"
            empty={{ title: 'Không có mặt hàng nào', description: 'Thử tìm bằng mã hoặc tên khác.', icon: <PackageSearch size={22} /> }}
            rowSelection={{
              type: 'checkbox',
              selectedRowKeys: rows.map((row) => row.material.id),
              onSelect: (record, selected) => (selected ? add([record]) : remove([record.id])),
              onSelectAll: (selected, _selectedRows, changed) => (selected ? add(changed) : remove(changed.map((material) => material.id))),
            }}
            onRowClick={(row) => (rows.some((entry) => entry.material.id === row.id) ? remove([row.id]) : add([row]))}
          />
        </div>
        <CatalogPager catalog={catalog} />
      </FormSection>
      <FormSection title={`2. Nhập giá (${rows.length} mặt hàng)`} hint="Đơn giá điền sẵn giá bán đề xuất của Kho nếu có. Thuế suất bắt buộc." columns={1}>
        {rows.length ? (
          <div className={local.pickerTable}>
            <DataTable<DraftRow> tableId="crm.settings.price-item-drafts" aria-label="Mặt hàng đã chọn" rowKey="id" columns={rowColumns} rows={draftRows} clientSort scrollY={280} noun="mặt hàng" />
          </div>
        ) : (
          <p className={styles.muted}>Chưa chọn mặt hàng nào.</p>
        )}
      </FormSection>
    </CrmDialog>
  );
}

function ItemSummary({ item }: { item: PriceListItem }) {
  return (
    <InfoList columns={2}>
      <InfoItem label="Mặt hàng">
        <span className={styles.mono}>{item.materialCode}</span> {item.materialName}
      </InfoItem>
      <InfoItem label="Đơn vị tính">{item.unit}</InfoItem>
      <InfoItem label="Đơn giá hiện tại">{priceText(item.price)}</InfoItem>
      <InfoItem label="Thuế suất hiện tại">{formatPercent(item.vatRate)}</InfoItem>
    </InfoList>
  );
}

/** Sửa một dòng giá: mặt hàng và đơn vị cố định, chỉ đổi đơn giá và thuế suất. */
export function EditPriceItemDialog({
  priceListId,
  item,
  onClose,
  onSaved,
}: {
  priceListId: string;
  item: PriceListItem;
  onClose: () => void;
  onSaved: (detail: PriceListDetail) => void;
}) {
  const initialPrice = item.price === null ? '' : String(item.price);
  const initialVat = String(item.vatRate);
  const [price, setPrice] = useState(initialPrice);
  const [vat, setVat] = useState(initialVat);
  const [errors, setErrors] = useState<{ price?: string; vat?: string }>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  async function submit() {
    const parsedPrice = parseInputNumber(price);
    const parsedVat = parseInputNumber(vat);
    if (parsedPrice === undefined || parsedPrice < 0) return setErrors({ price: 'Đơn giá phải là số không âm.' });
    if (parsedVat === undefined || parsedVat < 0 || parsedVat > 100) return setErrors({ vat: 'Thuế suất phải là số từ 0 đến 100.' });
    setErrors({});
    setSubmitting(true);
    setError(undefined);
    try {
      const detail = await updatePriceListItem(priceListId, item.id, {
        materialId: item.materialId,
        materialCode: item.materialCode,
        materialName: item.materialName,
        unit: item.unit,
        price: parsedPrice,
        vatRate: parsedVat,
      });
      toast.success('Đã lưu dòng giá.');
      onSaved(detail);
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được dòng giá.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title="Sửa dòng giá"
      subtitle={`${item.materialCode} · ${item.materialName} (${item.unit})`}
      dirty={price !== initialPrice || vat !== initialVat}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <ItemSummary item={item} />
      <FormSection>
        <Field label="Đơn giá (VND)" required error={errors.price}>
          <VnNumberInput className={styles.input} maxDecimals={2} value={price} aria-invalid={errors.price ? true : undefined} onChange={setPrice} />
        </Field>
        <Field label="Thuế suất (%)" required hint="Từ 0 đến 100" error={errors.vat}>
          <VnNumberInput className={styles.input} maxDecimals={2} value={vat} aria-invalid={errors.vat ? true : undefined} onChange={setVat} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}

/** Bảng theo tỷ lệ: nhập giá tay cho một dòng; dòng thành "Giá tay", đồng bộ và đổi tỷ lệ không ghi đè. */
export function ManualPriceDialog({
  priceListId,
  item,
  onClose,
  onSaved,
}: {
  priceListId: string;
  item: PriceListItem;
  onClose: () => void;
  onSaved: (detail: PriceListDetail) => void;
}) {
  const initial = item.price === null ? '' : String(item.price);
  const [price, setPrice] = useState(initial);
  const [fieldError, setFieldError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  async function submit() {
    const parsed = parseUnitPrice(price, parseInputNumber);
    if (!parsed.ok) return setFieldError(parsed.error);
    setFieldError(undefined);
    setSubmitting(true);
    setError(undefined);
    try {
      const detail = await setManualPrice(priceListId, item.id, parsed.value);
      toast.success('Đã nhập giá tay.');
      onSaved(detail);
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được giá tay.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title="Nhập giá tay"
      subtitle={`${item.materialCode} · ${item.materialName} (${item.unit}). Giá hiện tại: ${priceText(item.price)}.`}
      dirty={price !== initial}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection columns={1}>
        <Field label="Đơn giá (VND)" required error={fieldError} hint="Giá tay giữ nguyên khi đồng bộ Kho hoặc đổi tỷ lệ">
          <VnNumberInput className={styles.input} maxDecimals={2} value={price} aria-invalid={fieldError ? true : undefined} onChange={setPrice} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}

/** Bảng theo tỷ lệ: nhập thuế suất tay một dòng; dòng giữ thuế suất này khi đồng bộ Kho. */
export function VatRateDialog({
  priceListId,
  item,
  onClose,
  onSaved,
}: {
  priceListId: string;
  item: PriceListItem;
  onClose: () => void;
  onSaved: (detail: PriceListDetail) => void;
}) {
  const initial = String(item.vatRate);
  const [vat, setVat] = useState(initial);
  const [fieldError, setFieldError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  async function submit() {
    const parsed = parseVatRate(vat, parseInputNumber);
    if (!parsed.ok) return setFieldError(parsed.error);
    setFieldError(undefined);
    setSubmitting(true);
    setError(undefined);
    try {
      const detail = await setPriceListVatRate(priceListId, item.id, parsed.value);
      toast.success('Đã nhập thuế suất tay.');
      onSaved(detail);
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được thuế suất.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title="Nhập thuế suất tay"
      subtitle={`${item.materialCode} · ${item.materialName} (${item.unit}). Thuế suất hiện tại: ${formatPercent(item.vatRate)}.`}
      dirty={vat !== initial}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection columns={1}>
        <Field label="Thuế suất (%)" required error={fieldError} hint="Từ 0 đến 100, tối đa 2 chữ số thập phân; giữ nguyên khi đồng bộ Kho">
          <VnNumberInput className={styles.input} maxDecimals={2} value={vat} aria-invalid={fieldError ? true : undefined} onChange={setVat} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}
