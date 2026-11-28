'use client';

import {
  PROMOTION_DISCOUNT_TYPES,
  PROMOTION_KIND_LABELS,
  PROMOTION_KINDS,
  type PromotionCatalogItem,
  type PromotionDiscountType,
  type PromotionKind,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast, VnNumberInput } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Gift, Pencil, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { createPromotionCatalog, errorMessage, listPromotionCatalog, updatePromotionCatalog } from '../crm-api';
import {
  EMPTY_PROMOTION_FORM,
  PROMOTION_DISCOUNT_LABELS,
  PROMOTION_NOT_DEDUCTED_NOTE,
  promotionFormError,
  promotionFormToRequest,
  promotionStateLabel,
  promotionToForm,
  promotionValueLabel,
  todayIso,
  type PromotionFormValues,
} from '../promotions.model';
import styles from '../sales.module.scss';
import {
  actionsColumn,
  Card,
  ChipGroup,
  CodeCell,
  DataTable,
  FieldGroup,
  FilterBar,
  FilterItem,
  FormSection,
  IconAction,
  NUMERIC_COLUMN,
  PrimaryCell,
  SearchInput,
  useFormState,
  type DataColumn,
} from '../ui';
import { ActiveSwitch, SettingsHeader } from './settings-kit';
import { filterBySearch, validityText } from './settings.model';

const kindOptions = PROMOTION_KINDS.map((kind) => ({ value: kind, label: PROMOTION_KIND_LABELS[kind] }));
const discountOptions = PROMOTION_DISCOUNT_TYPES.map((type) => ({ value: type, label: PROMOTION_DISCOUNT_LABELS[type] }));

type StateFilter = 'all' | 'effective' | 'off';

function stateTone(row: PromotionCatalogItem): 'success' | 'warning' | 'neutral' {
  return row.effective ? 'success' : row.active ? 'warning' : 'neutral';
}

/** Danh mục "Khuyến mãi và chiết khấu" của Cài đặt (`crm.manage`); server kiểm quyền lại. */
export function PromotionSettings() {
  const [items, setItems] = useState<PromotionCatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<PromotionCatalogItem | 'new' | null>(null);
  const [busyId, setBusyId] = useState<string>();
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('');
  const [state, setState] = useState<StateFilter>('all');

  const reload = useCallback(() => {
    setLoading(true);
    listPromotionCatalog({ includeInactive: true })
      .then((rows) => {
        setItems(rows);
        setError(undefined);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được danh mục khuyến mãi.')))
      .finally(() => setLoading(false));
  }, []);
  useEffect(reload, [reload]);

  const toggle = useCallback(
    async (row: PromotionCatalogItem) => {
      setBusyId(row.id);
      try {
        await updatePromotionCatalog(row.id, { active: !row.active });
        toast.success(row.active ? 'Đã tắt khuyến mãi.' : 'Đã bật lại khuyến mãi.');
        reload();
      } catch (cause) {
        toast.error(errorMessage(cause, 'Không cập nhật được khuyến mãi.'));
      } finally {
        setBusyId(undefined);
      }
    },
    [reload],
  );

  const today = todayIso();
  const columns = useMemo<DataColumn<PromotionCatalogItem>[]>(
    () => [
      { title: 'Mã', dataIndex: 'code', width: 150, render: (value: string) => <CodeCell value={value} /> },
      { title: 'Tên', dataIndex: 'name', width: 280, render: (value: string, row) => <PrimaryCell title={value} sub={row.description ?? undefined} /> },
      {
        title: 'Loại',
        dataIndex: 'kind',
        width: 190,
        sortValue: (row) => PROMOTION_KIND_LABELS[row.kind],
        render: (value: PromotionKind) => PROMOTION_KIND_LABELS[value],
      },
      {
        title: 'Mức giảm',
        key: 'value',
        width: 140,
        ...NUMERIC_COLUMN,
        sortValue: (row) => (row.discountType === 'NONE' ? -1 : row.value),
        render: (_: unknown, row) => promotionValueLabel(row),
      },
      {
        title: 'Hiệu lực',
        key: 'validity',
        width: 200,
        sortValue: (row) => row.validFrom ?? '',
        render: (_: unknown, row) => validityText(row.validFrom, row.validTo),
      },
      {
        title: 'Trạng thái',
        key: 'state',
        width: 150,
        sortValue: (row) => promotionStateLabel(row, today),
        render: (_: unknown, row) => <StatusPill tone={stateTone(row)}>{promotionStateLabel(row, today)}</StatusPill>,
      },
      {
        title: 'Sử dụng',
        dataIndex: 'active',
        width: 120,
        render: (active: boolean, row) => (
          <ActiveSwitch checked={active} label={`Dùng khuyến mãi ${row.code}`} onText="Bật" offText="Tắt" busy={busyId === row.id} onChange={() => void toggle(row)} />
        ),
      },
      actionsColumn<PromotionCatalogItem>((row) => <IconAction label={`Sửa khuyến mãi ${row.code}`} icon={<Pencil size={15} />} onClick={() => setEditing(row)} />, 56),
    ],
    [busyId, today, toggle],
  );

  const rows = useMemo(
    () =>
      filterBySearch(items, search, (row) => [row.code, row.name, row.description])
        .filter((row) => !kind || row.kind === kind)
        .filter((row) => state === 'all' || (state === 'effective' ? row.effective : !row.effective)),
    [items, search, kind, state],
  );
  const effectiveCount = items.filter((row) => row.effective).length;
  const filtered = Boolean(search || kind) || state !== 'all';
  const add = (
    <button type="button" className={styles.buttonPrimary} onClick={() => setEditing('new')}>
      <Plus size={15} /> Thêm khuyến mãi
    </button>
  );

  return (
    <>
      <SettingsHeader tab="promotions" count={loading && !items.length ? undefined : items.length} actions={add} />
      <Card flush aria-label="Khuyến mãi và chiết khấu">
        <FilterBar
          active={filtered}
          onReset={() => {
            setSearch('');
            setKind('');
            setState('all');
          }}
        >
          <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo mã, tên…" aria-label="Tìm khuyến mãi" />
          <FilterItem wide>
            <SearchableSelect options={kindOptions} value={kind} placeholder="Mọi loại" clearable onChange={setKind} />
          </FilterItem>
          <ChipGroup<StateFilter>
            aria-label="Lọc theo hiệu lực"
            value={state}
            onChange={setState}
            options={[
              { value: 'all', label: 'Tất cả', count: items.length },
              { value: 'effective', label: 'Đang hiệu lực', count: effectiveCount },
              { value: 'off', label: 'Ngừng hoặc hết hạn', count: items.length - effectiveCount },
            ]}
          />
        </FilterBar>
        <DataTable<PromotionCatalogItem>
          tableId="crm.settings.promotions"
          aria-label="Bảng khuyến mãi"
          rowKey="id"
          columns={columns}
          rows={rows}
          loading={loading}
          error={error}
          onRetry={reload}
          clientSort
          noun="khuyến mãi"
          onRowClick={(row) => setEditing(row)}
          empty={
            filtered
              ? { title: 'Không có khuyến mãi phù hợp bộ lọc', description: 'Thử bỏ bớt điều kiện lọc.' }
              : { title: 'Chưa có khuyến mãi nào trong danh mục', description: PROMOTION_NOT_DEDUCTED_NOTE, icon: <Gift size={22} />, action: add }
          }
        />
      </Card>
      {editing ? (
        <PromotionDialog
          row={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      ) : null}
    </>
  );
}

function PromotionDialog({ row, onClose, onSaved }: { row?: PromotionCatalogItem; onClose: () => void; onSaved: () => void }) {
  // Lập mới: hiệu lực từ hôm nay (sửa lại nếu cần); sửa thì giữ ngày đã lưu.
  const form = useFormState<PromotionFormValues>(row ? promotionToForm(row) : { ...EMPTY_PROMOTION_FORM, validFrom: todayIso() });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const { values } = form;

  async function submit() {
    const invalid = promotionFormError(values);
    if (invalid) return setError(invalid);
    setSubmitting(true);
    setError(undefined);
    try {
      const body = promotionFormToRequest(values);
      if (row) await updatePromotionCatalog(row.id, body);
      else await createPromotionCatalog(body);
      toast.success('Đã lưu khuyến mãi.');
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được khuyến mãi.'));
      setSubmitting(false);
    }
  }

  const percent = values.discountType === 'PERCENT';
  return (
    <CrmDialog
      open
      wide
      title={row ? 'Sửa khuyến mãi' : 'Thêm khuyến mãi'}
      subtitle={PROMOTION_NOT_DEDUCTED_NOTE}
      dirty={form.dirty}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection title="Thông tin">
        <FieldGroup label="Loại" required wide>
          <ChipGroup<PromotionKind> aria-label="Loại khuyến mãi" options={kindOptions} value={values.kind} onChange={(next) => form.set('kind', next)} />
        </FieldGroup>
        <Field label="Mã" required hint="Tự viết hoa khi lưu">
          <input aria-label="Mã" className={styles.input} value={values.code} maxLength={40} onChange={(event) => form.set('code', event.target.value)} />
        </Field>
        <Field label="Tên" required>
          <input aria-label="Tên" className={styles.input} value={values.name} maxLength={200} onChange={(event) => form.set('name', event.target.value)} />
        </Field>
        <Field label="Mô tả" wide>
          <textarea className={styles.textarea} rows={2} value={values.description} maxLength={1000} onChange={(event) => form.set('description', event.target.value)} />
        </Field>
      </FormSection>
      <FormSection title="Mức giảm">
        <FieldGroup label="Cách giảm" required wide>
          <ChipGroup<PromotionDiscountType>
            aria-label="Cách giảm"
            options={discountOptions}
            value={values.discountType}
            onChange={(next) => form.set('discountType', next)}
          />
        </FieldGroup>
        <Field label={percent ? 'Giá trị (%)' : 'Giá trị (đồng)'} hint={values.discountType === 'NONE' ? 'Không áp dụng' : percent ? 'Từ 0 đến 100' : undefined}>
          <VnNumberInput
            aria-label="Giá trị"
            className={styles.input}
            maxDecimals={percent ? 2 : 0}
            value={values.discountType === 'NONE' ? '' : values.value}
            disabled={values.discountType === 'NONE'}
            onChange={(value) => form.set('value', value)}
          />
        </Field>
      </FormSection>
      <FormSection title="Hiệu lực" hint="Bỏ trống là không giới hạn.">
        <Field label="Hiệu lực từ ngày">
          <DatePickerInput value={values.validFrom || undefined} onChange={(value) => form.set('validFrom', value)} height={38} aria-label="Hiệu lực từ ngày" />
        </Field>
        <Field label="Hiệu lực đến ngày">
          <DatePickerInput
            value={values.validTo || undefined}
            min={values.validFrom || undefined}
            onChange={(value) => form.set('validTo', value)}
            height={38}
            aria-label="Hiệu lực đến ngày"
          />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}
