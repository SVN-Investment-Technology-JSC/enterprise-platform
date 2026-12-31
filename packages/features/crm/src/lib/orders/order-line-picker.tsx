'use client';

import type { CrmCatalogMaterial } from '@enterprise-platform/contracts-crm';
import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { CatalogPager, CatalogSearchBar, catalogKindLabel, useCatalogSearch } from '../components/catalog-search';
import { CrmDialog } from '../components/crm-ui';
import { formatQuantity } from '../fulfillment.model';
import styles from '../sales.module.scss';
import { CodeCell, DataTable, Dash, MoneyCell, NUMERIC_COLUMN, PrimaryCell, TextCell, type DataColumn } from '../ui';
import {
  buildOrderLines,
  describeOrderPickErrors,
  pickOrderMaterials,
  setOrderPickField,
  type OrderLineInput,
  type OrderPickError,
  type OrderPickField,
  type OrderPickMap,
} from './order-line-picker.model';
import local from './order-line-picker.module.scss';

/** Chiều cao cố định của vùng "đã chọn" để form không giật khi chọn thêm hoặc bỏ bớt mặt hàng. */
const SELECTED_SCROLL_Y = 200;

/**
 * "Thêm dòng đơn": chọn nhiều mặt hàng bằng ô tích, mỗi mặt hàng nhập số lượng, đơn giá, thuế suất ngay trên bảng.
 * Đơn giá điền sẵn từ giá bán đề xuất của Kho (sửa được); mặt hàng chưa có giá thì để trống và bắt buộc nhập.
 * Dòng thiếu dữ liệu được liệt kê ngay trên form và tô đỏ ô còn trống, không chỉ báo bằng thông báo thoáng qua.
 */
export function OrderLinePickerDialog({
  withPrice,
  onClose,
  onAdd,
}: {
  /** Có cột đơn giá, thuế suất; đơn lập từ báo giá dùng đúng giá đã báo nên chỉ nhập số lượng. */
  withPrice: boolean;
  onClose: () => void;
  /** Trả về câu lỗi của server (nếu có) để ghi trên form; rỗng là đã thêm xong. */
  onAdd: (lines: OrderLineInput[]) => Promise<string | undefined>;
}) {
  const catalog = useCatalogSearch(undefined, '');
  const [picked, setPicked] = useState<OrderPickMap>(new Map());
  const [errors, setErrors] = useState<readonly OrderPickError[]>([]);
  const [serverError, setServerError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const change = (next: OrderPickMap) => {
    setPicked(next);
    setServerError(undefined);
  };
  // Sửa một ô chỉ gỡ đánh dấu lỗi của đúng ô đó; các ô lỗi khác vẫn đỏ cho tới khi được nhập.
  const edit = (id: string, field: OrderPickField, value: string) => {
    const remaining = errors.filter((error) => !(error.materialId === id && error.field === field));
    setPicked(setOrderPickField(picked, id, field, value));
    setErrors(remaining);
    setServerError(undefined);
  };

  const inputCell = (row: CrmCatalogMaterial, field: OrderPickField, render: (invalid: boolean) => ReactNode) => {
    const message = errors.find((error) => error.materialId === row.id && error.field === field)?.message;
    return (
      <span className={local.cell}>
        {render(Boolean(message))}
        {message ? (
          <span className={local.cellError} role="alert">
            {message}
          </span>
        ) : null}
      </span>
    );
  };
  const invalidClass = (invalid: boolean) => `${styles.input}${invalid ? ` ${local.invalidInput}` : ''}`;

  // Vùng trên: danh mục Kho để duyệt và chọn (giá khai ở Kho, phân loại, tồn).
  const catalogColumns: DataColumn<CrmCatalogMaterial>[] = [
    { title: 'Mã', dataIndex: 'code', width: 110, render: (value: string) => <CodeCell value={value} /> },
    { title: 'Tên mặt hàng', dataIndex: 'name', width: 220, render: (value: string) => <PrimaryCell title={value} /> },
    { title: 'ĐVT', dataIndex: 'unit', width: 80, render: (value: string | null) => <TextCell value={value} /> },
    { title: 'Nhóm', dataIndex: 'kind', width: 100, render: (value: string | null) => catalogKindLabel(value) },
    {
      title: 'Phân loại',
      dataIndex: 'tradeCategory',
      width: 140,
      render: (value: string | null | undefined) => value || <Dash />,
    },
    {
      title: 'Tồn khả dụng',
      dataIndex: 'totalAvailable',
      width: 110,
      ...NUMERIC_COLUMN,
      sortValue: (row) => (row.kind === 'SERVICE' ? null : (row.totalAvailable ?? 0)),
      render: (value: number | null, row) => (row.kind === 'SERVICE' ? <span className={styles.muted}>Dịch vụ</span> : formatQuantity(value ?? 0)),
    },
    { title: 'Giá vốn bình quân', dataIndex: 'avgCost', width: 140, ...NUMERIC_COLUMN, render: (value: number | null) => <MoneyCell value={value} /> },
    {
      title: 'Giá bán đề xuất (Kho)',
      dataIndex: 'salePrice',
      width: 160,
      ...NUMERIC_COLUMN,
      render: (value: number | null | undefined) => <MoneyCell value={value} />,
    },
  ];

  // Vùng dưới: các mặt hàng đã chọn, nhập số lượng, đơn giá (điền sẵn giá Kho), thuế suất.
  const pickedColumns: DataColumn<CrmCatalogMaterial>[] = [
    { title: 'Mã', dataIndex: 'code', width: 110, render: (value: string) => <CodeCell value={value} /> },
    { title: 'Tên mặt hàng', dataIndex: 'name', width: 200, render: (value: string) => <PrimaryCell title={value} /> },
    { title: 'ĐVT', dataIndex: 'unit', width: 70, render: (value: string | null) => <TextCell value={value} /> },
    {
      title: 'Số lượng',
      key: 'quantity',
      width: 120,
      render: (_: unknown, row) =>
        inputCell(row, 'quantity', (invalid) => (
          <VnNumberInput
            className={invalidClass(invalid)}
            maxDecimals={3}
            aria-label={`Số lượng ${row.code}`}
            aria-invalid={invalid || undefined}
            value={picked.get(row.id)?.quantity ?? ''}
            onChange={(value) => edit(row.id, 'quantity', value)}
          />
        )),
    },
    ...(withPrice
      ? ([
          {
            title: 'Đơn giá (VND)',
            key: 'price',
            width: 170,
            render: (_: unknown, row) =>
              inputCell(row, 'price', (invalid) => (
                <VnNumberInput
                  className={invalidClass(invalid)}
                  maxDecimals={2}
                  aria-label={`Đơn giá ${row.code}`}
                  aria-invalid={invalid || undefined}
                  placeholder="Nhập đơn giá"
                  value={picked.get(row.id)?.price ?? ''}
                  onChange={(value) => edit(row.id, 'price', value)}
                />
              )),
          },
          {
            title: 'Thuế suất (%)',
            key: 'vat',
            width: 130,
            render: (_: unknown, row) =>
              inputCell(row, 'vat', (invalid) => (
                <VnNumberInput
                  className={invalidClass(invalid)}
                  maxDecimals={2}
                  aria-label={`Thuế suất ${row.code}`}
                  aria-invalid={invalid || undefined}
                  placeholder="Theo bảng giá"
                  value={picked.get(row.id)?.vat ?? ''}
                  onChange={(value) => edit(row.id, 'vat', value)}
                />
              )),
          },
        ] as DataColumn<CrmCatalogMaterial>[])
      : []),
    {
      title: '',
      key: 'remove',
      width: 56,
      render: (_: unknown, row) => (
        <button type="button" className={styles.linkButton} aria-label={`Bỏ ${row.code}`} onClick={() => change(pickOrderMaterials(picked, [row], false))}>
          <Trash2 size={15} />
        </button>
      ),
    },
  ];

  async function save() {
    const built = buildOrderLines(picked, withPrice);
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    if (built.lines.length === 0) {
      setServerError('Vui lòng chọn ít nhất một mặt hàng.');
      return;
    }
    setErrors([]);
    setSaving(true);
    try {
      setServerError(await onAdd(built.lines));
    } finally {
      setSaving(false);
    }
  }

  const invalidIds = new Set(errors.map((error) => error.materialId));
  const messages = describeOrderPickErrors(errors, picked);
  const count = picked.size;

  return (
    <CrmDialog
      open
      extraWide
      title="Thêm dòng đơn"
      submitLabel={count > 0 ? `Thêm ${count} dòng` : 'Thêm dòng'}
      submitting={saving}
      dirty={count > 0}
      error={serverError ?? catalog.error}
      footerStart={<span className={styles.muted}>Đã chọn {count} mặt hàng</span>}
      notice={
        messages.length ? (
          <div className={styles.warning}>
            <ul className={local.errorList} role="alert" aria-label="Dòng chưa hợp lệ">
              {messages.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          </div>
        ) : undefined
      }
      onClose={onClose}
      onSubmit={() => void save()}
    >
      <CatalogSearchBar catalog={catalog} />
      <DataTable<CrmCatalogMaterial>
        tableId="crm.order.line-picker.catalog"
        aria-label="Danh mục mặt hàng"
        rowKey="id"
        columns={catalogColumns}
        rows={catalog.items}
        loading={catalog.loading}
        clientSort
        scrollY={220}
        noun="mặt hàng"
        rowClassName={(row) => (picked.has(row.id) ? local.rowPicked : '')}
        rowSelection={{
          type: 'checkbox',
          selectedRowKeys: [...picked.keys()],
          onSelect: (row, on) => change(pickOrderMaterials(picked, [row], on)),
          onSelectAll: (on, _selected, changed) => change(pickOrderMaterials(picked, changed, on)),
        }}
        onRowClick={(row) => change(pickOrderMaterials(picked, [row], !picked.has(row.id)))}
        empty={{ title: 'Không có mặt hàng phù hợp' }}
      />
      <CatalogPager catalog={catalog} />
      <h3 className={local.sectionTitle}>Hàng hoá đã chọn ({count})</h3>
      <div className={local.selectedArea}>
        <DataTable<CrmCatalogMaterial>
          tableId="crm.order.line-picker.selected"
          aria-label="Hàng hoá đã chọn"
          rowKey="id"
          columns={pickedColumns}
          rows={[...picked.values()].map((entry) => entry.material)}
          scrollY={SELECTED_SCROLL_Y}
          noun="mặt hàng"
          rowClassName={(row) => (invalidIds.has(row.id) ? local.rowInvalid : '')}
          empty={{ title: 'Chưa chọn mặt hàng', description: 'Tích chọn mặt hàng ở danh mục phía trên để nhập số lượng và đơn giá.' }}
        />
      </div>
      {withPrice ? (
        <p className={styles.muted}>
          Đơn giá điền sẵn theo giá bán đề xuất của Kho. Để nguyên thì đơn vẫn tính theo bảng giá hoặc hợp đồng; sửa giá thì dòng dùng đúng giá bạn nhập. Mặt hàng
          Kho chưa có giá phải nhập đơn giá.
        </p>
      ) : null}
    </CrmDialog>
  );
}
