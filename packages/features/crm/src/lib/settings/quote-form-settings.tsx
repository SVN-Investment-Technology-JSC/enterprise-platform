'use client';

import {
  CUSTOM_FIELD_TYPE_LABELS,
  CUSTOM_FIELD_TYPES,
  QUOTE_ADJUSTMENT_MODE_LABELS,
  QUOTE_CODE_PATTERN_HELP,
  QUOTE_LINE_PICKER_COLUMN_LABELS,
  QUOTE_LINE_PICKER_COLUMNS,
  type CustomFieldDefinition,
  type CustomFieldType,
  type QuoteAdjustmentMode,
  type QuoteCodeSettings,
  type QuoteLinePickerColumn,
  type QuoteTemplate,
  type QuoteType,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast, VnNumberInput } from '@enterprise-platform/shared-ui';
import { Columns3, FileStack, Hash, LayoutTemplate, ListPlus, Pencil, Plus, Star } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import {
  createCustomField,
  createQuoteTemplate,
  createQuoteType,
  errorMessage,
  listQuoteCustomFields,
  listQuoteTemplates,
  listQuoteTypes,
  loadQuoteCodeSettings,
  loadQuoteLinePickerSettings,
  saveQuoteCodeSettings,
  saveQuoteLinePickerSettings,
  updateCustomField,
  updateQuoteTemplate,
  updateQuoteType,
} from '../crm-api';
import { useCrm } from '../crm-context';
import { LayoutDesigner } from '../quote-layout/layout-designer';
import styles from '../sales.module.scss';
import {
  actionsColumn,
  Card,
  ChipGroup,
  DataTable,
  ErrorState,
  FieldGroup,
  FormSection,
  IconAction,
  LoadingState,
  NUMERIC_COLUMN,
  NumberCell,
  PrimaryCell,
  TabBar,
  useFormState,
  type DataColumn,
} from '../ui';
import {
  ADJUSTMENT_MODE_HELP,
  QUOTE_CODE_TOKENS,
  adjustmentModeOptions,
  customFieldError,
  parseFieldOptions,
  previewQuoteCode,
  quoteCodePatternError,
  quoteFormNameError,
  sortQuoteForms,
} from './quote-form.model';
import { ActiveSwitch, SettingsFormCard, SettingsHeader, SwitchField, useSettingsGuard } from './settings-kit';
import local from './settings.module.scss';

type Section = 'templates' | 'types' | 'code' | 'columns' | 'fields';

const SECTIONS: readonly { id: Section; label: string }[] = [
  { id: 'templates', label: 'Mẫu báo giá' },
  { id: 'types', label: 'Loại báo giá' },
  { id: 'code', label: 'Mã báo giá' },
  { id: 'columns', label: 'Cột khi thêm dòng' },
  { id: 'fields', label: 'Trường tuỳ biến' },
];

/** Mẫu báo giá, loại báo giá, mã báo giá, cột chọn hàng, trường tuỳ biến. Chỉ nằm trong Cấu hình (`crm.manage`); server kiểm quyền lại. */
export function QuoteFormSettings() {
  const [section, setSection] = useState<Section>('templates');
  const guard = useSettingsGuard();
  return (
    <>
      <SettingsHeader tab="quote-forms" />
      <TabBar<Section> aria-label="Phần cấu hình báo giá" tabs={SECTIONS} value={section} onChange={(next) => next !== section && guard(() => setSection(next))} />
      <div role="tabpanel" aria-label={SECTIONS.find((item) => item.id === section)?.label} className={local.content}>
        {section === 'templates' ? (
          <QuoteTemplates />
        ) : section === 'types' ? (
          <QuoteTypes />
        ) : section === 'code' ? (
          <QuoteCodePanel />
        ) : section === 'columns' ? (
          <QuoteLinePickerPanel />
        ) : (
          <QuoteCustomFields />
        )}
      </div>
    </>
  );
}

const defaultPill = (isDefault: boolean) => (isDefault ? <StatusPill tone="success">Mặc định</StatusPill> : null);

function NameCell({ name, isDefault, sub }: { name: string; isDefault: boolean; sub?: string | null }) {
  return (
    <span className={local.cellStack}>
      <PrimaryCell title={name} sub={sub ?? undefined} />
      {defaultPill(isDefault)}
    </span>
  );
}

// --- Mẫu báo giá ---------------------------------------------------------------------------

function QuoteTemplates() {
  const [items, setItems] = useState<QuoteTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<QuoteTemplate | 'new' | null>(null);
  const [designing, setDesigning] = useState<QuoteTemplate | null>(null);
  const [busyId, setBusyId] = useState<string>();
  const { capabilities } = useCrm();
  // Trình thiết kế bố cục chỉ cho `crm.manage`; server kiểm quyền lại khi lưu.
  const canDesign = capabilities.isTenantAdmin || capabilities.canManage;

  const reload = useCallback(() => {
    setLoading(true);
    listQuoteTemplates(true)
      .then((rows) => {
        setItems(sortQuoteForms(rows));
        setError(undefined);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được mẫu báo giá.')))
      .finally(() => setLoading(false));
  }, []);
  useEffect(reload, [reload]);

  const patch = useCallback(
    async (row: QuoteTemplate, change: { active?: boolean; isDefault?: boolean }, done: string) => {
      setBusyId(row.id);
      try {
        await updateQuoteTemplate(row.id, {
          name: row.name,
          discountMode: row.discountMode,
          taxMode: row.taxMode,
          description: row.description,
          sortOrder: row.sortOrder,
          active: row.active,
          isDefault: row.isDefault,
          ...change,
        });
        toast.success(done);
        reload();
      } catch (cause) {
        toast.error(errorMessage(cause, 'Không cập nhật được mẫu báo giá.'));
      } finally {
        setBusyId(undefined);
      }
    },
    [reload],
  );

  const columns = useMemo<DataColumn<QuoteTemplate>[]>(
    () => [
      { title: 'Tên mẫu', dataIndex: 'name', width: 280, render: (value: string, row) => <NameCell name={value} isDefault={row.isDefault} sub={row.description} /> },
      {
        title: 'Chiết khấu',
        dataIndex: 'discountMode',
        width: 140,
        sortValue: (row) => QUOTE_ADJUSTMENT_MODE_LABELS[row.discountMode],
        render: (mode: QuoteAdjustmentMode) => QUOTE_ADJUSTMENT_MODE_LABELS[mode],
      },
      {
        title: 'Thuế',
        dataIndex: 'taxMode',
        width: 140,
        sortValue: (row) => QUOTE_ADJUSTMENT_MODE_LABELS[row.taxMode],
        render: (mode: QuoteAdjustmentMode) => QUOTE_ADJUSTMENT_MODE_LABELS[mode],
      },
      {
        title: 'Bố cục',
        dataIndex: 'hasLayout',
        width: 130,
        render: (hasLayout: boolean) => <StatusPill tone={hasLayout ? 'info' : 'neutral'}>{hasLayout ? 'Đã thiết kế' : 'Mặc định'}</StatusPill>,
      },
      { title: 'Thứ tự', dataIndex: 'sortOrder', width: 90, ...NUMERIC_COLUMN, render: (value: number) => <NumberCell value={value} /> },
      {
        title: 'Trạng thái',
        dataIndex: 'active',
        width: 150,
        render: (active: boolean, row) => (
          <ActiveSwitch
            checked={active}
            label={`Dùng mẫu ${row.name}`}
            busy={busyId === row.id}
            onChange={() => void patch(row, { active: !row.active }, row.active ? 'Đã tắt mẫu báo giá.' : 'Đã bật lại mẫu báo giá.')}
          />
        ),
      },
      actionsColumn<QuoteTemplate>(
        (row) => (
          <>
            <IconAction label="Sửa" icon={<Pencil size={15} />} onClick={() => setEditing(row)} />
            {canDesign ? <IconAction label="Thiết kế bố cục" icon={<LayoutTemplate size={15} />} onClick={() => setDesigning(row)} /> : null}
            {!row.isDefault && row.active ? (
              <IconAction label="Đặt mặc định" icon={<Star size={15} />} disabled={busyId === row.id} onClick={() => void patch(row, { isDefault: true }, 'Đã đặt mẫu mặc định.')} />
            ) : null}
          </>
        ),
        canDesign ? 112 : 84,
      ),
    ],
    [busyId, canDesign, patch],
  );

  return (
    <Card
      flush
      title="Mẫu báo giá"
      subtitle="Mẫu quyết định cách tính chiết khấu, thuế và bố cục khi in báo giá."
      icon={<FileStack size={16} aria-hidden />}
      aria-label="Mẫu báo giá"
      extra={
        <button type="button" className={styles.buttonPrimary} onClick={() => setEditing('new')}>
          <Plus size={14} /> Thêm mẫu
        </button>
      }
    >
      <DataTable<QuoteTemplate>
        tableId="crm.settings.quote-templates"
        aria-label="Bảng mẫu báo giá"
        rowKey="id"
        columns={columns}
        rows={items}
        loading={loading}
        error={error}
        onRetry={reload}
        clientSort
        noun="mẫu"
        onRowClick={(row) => setEditing(row)}
        empty={{ title: 'Chưa có mẫu báo giá nào', description: 'Thêm mẫu đầu tiên để lập báo giá.', icon: <FileStack size={22} /> }}
      />
      {editing ? (
        <TemplateDialog
          row={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      ) : null}
      {designing && canDesign ? <LayoutDesigner template={designing} onClose={() => setDesigning(null)} onSaved={reload} /> : null}
    </Card>
  );
}

function AdjustmentChoice({ label, value, onChange }: { label: string; value: QuoteAdjustmentMode; onChange: (value: QuoteAdjustmentMode) => void }) {
  return (
    <FieldGroup label={label} hint={ADJUSTMENT_MODE_HELP[value]}>
      <ChipGroup<QuoteAdjustmentMode> aria-label={label} options={adjustmentModeOptions} value={value} onChange={onChange} />
    </FieldGroup>
  );
}

function TemplateDialog({ row, onClose, onSaved }: { row?: QuoteTemplate; onClose: () => void; onSaved: () => void }) {
  const form = useFormState({
    name: row?.name ?? '',
    discountMode: (row?.discountMode ?? 'LINE') as QuoteAdjustmentMode,
    taxMode: (row?.taxMode ?? 'LINE') as QuoteAdjustmentMode,
    description: row?.description ?? '',
    sortOrder: row ? String(row.sortOrder) : '',
    isDefault: row?.isDefault ?? false,
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const { values } = form;

  async function submit() {
    const invalid = quoteFormNameError(values.name, values.sortOrder, 'mẫu');
    if (invalid) return setError(invalid);
    setSubmitting(true);
    setError(undefined);
    const body = {
      name: values.name.trim(),
      discountMode: values.discountMode,
      taxMode: values.taxMode,
      description: values.description.trim() || null,
      sortOrder: values.sortOrder.trim() === '' ? undefined : Number(values.sortOrder),
      active: row?.active ?? true,
      isDefault: values.isDefault,
    };
    try {
      if (row) await updateQuoteTemplate(row.id, body);
      else await createQuoteTemplate(body);
      toast.success('Đã lưu mẫu báo giá.');
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được mẫu báo giá.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      wide
      title={row ? 'Sửa mẫu báo giá' : 'Thêm mẫu báo giá'}
      subtitle="Bố cục in sửa ở nút Thiết kế bố cục trong bảng."
      dirty={form.dirty}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection title="Thông tin">
        <Field label="Tên mẫu" required wide>
          <input className={styles.input} value={values.name} maxLength={200} onChange={(event) => form.set('name', event.target.value)} />
        </Field>
        <Field label="Thứ tự hiển thị" hint="Số nhỏ đứng trước">
          <VnNumberInput className={styles.input} maxDecimals={0} maxLength={7} value={values.sortOrder} onChange={(value) => form.set('sortOrder', value)} />
        </Field>
        <Field label="Mô tả" wide>
          <textarea className={styles.textarea} rows={2} value={values.description} maxLength={1000} onChange={(event) => form.set('description', event.target.value)} />
        </Field>
      </FormSection>
      <FormSection title="Cách tính">
        <AdjustmentChoice label="Chế độ chiết khấu" value={values.discountMode} onChange={(value) => form.set('discountMode', value)} />
        <AdjustmentChoice label="Chế độ thuế" value={values.taxMode} onChange={(value) => form.set('taxMode', value)} />
        <SwitchField
          checked={values.isDefault}
          label="Mẫu mặc định"
          hint="Chọn sẵn khi lập báo giá mới."
          onChange={(value) => form.set('isDefault', value)}
        />
      </FormSection>
    </CrmDialog>
  );
}

// --- Loại báo giá --------------------------------------------------------------------------

function QuoteTypes() {
  const [items, setItems] = useState<QuoteType[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<QuoteType | 'new' | null>(null);
  const [busyId, setBusyId] = useState<string>();

  const reload = useCallback(() => {
    setLoading(true);
    listQuoteTypes(true)
      .then((rows) => {
        setItems(sortQuoteForms(rows));
        setError(undefined);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được loại báo giá.')))
      .finally(() => setLoading(false));
  }, []);
  useEffect(reload, [reload]);

  const patch = useCallback(
    async (row: QuoteType, change: { active?: boolean; isDefault?: boolean }, done: string) => {
      setBusyId(row.id);
      try {
        await updateQuoteType(row.id, {
          name: row.name,
          description: row.description,
          sortOrder: row.sortOrder,
          active: row.active,
          isDefault: row.isDefault,
          ...change,
        });
        toast.success(done);
        reload();
      } catch (cause) {
        toast.error(errorMessage(cause, 'Không cập nhật được loại báo giá.'));
      } finally {
        setBusyId(undefined);
      }
    },
    [reload],
  );

  const columns = useMemo<DataColumn<QuoteType>[]>(
    () => [
      { title: 'Tên loại', dataIndex: 'name', width: 300, render: (value: string, row) => <NameCell name={value} isDefault={row.isDefault} sub={row.description} /> },
      { title: 'Thứ tự', dataIndex: 'sortOrder', width: 90, ...NUMERIC_COLUMN, render: (value: number) => <NumberCell value={value} /> },
      {
        title: 'Trạng thái',
        dataIndex: 'active',
        width: 150,
        render: (active: boolean, row) => (
          <ActiveSwitch
            checked={active}
            label={`Dùng loại ${row.name}`}
            busy={busyId === row.id}
            onChange={() => void patch(row, { active: !row.active }, row.active ? 'Đã tắt loại báo giá.' : 'Đã bật lại loại báo giá.')}
          />
        ),
      },
      actionsColumn<QuoteType>(
        (row) => (
          <>
            <IconAction label="Sửa" icon={<Pencil size={15} />} onClick={() => setEditing(row)} />
            {!row.isDefault && row.active ? (
              <IconAction label="Đặt mặc định" icon={<Star size={15} />} disabled={busyId === row.id} onClick={() => void patch(row, { isDefault: true }, 'Đã đặt loại mặc định.')} />
            ) : null}
          </>
        ),
        84,
      ),
    ],
    [busyId, patch],
  );

  return (
    <Card
      flush
      title="Loại báo giá"
      subtitle="Phân loại báo giá để lọc, báo cáo (ví dụ: thiết bị, dịch vụ, bảo trì)."
      icon={<ListPlus size={16} aria-hidden />}
      aria-label="Loại báo giá"
      extra={
        <button type="button" className={styles.buttonPrimary} onClick={() => setEditing('new')}>
          <Plus size={14} /> Thêm loại
        </button>
      }
    >
      <DataTable<QuoteType>
        tableId="crm.settings.quote-types"
        aria-label="Bảng loại báo giá"
        rowKey="id"
        columns={columns}
        rows={items}
        loading={loading}
        error={error}
        onRetry={reload}
        clientSort
        noun="loại"
        onRowClick={(row) => setEditing(row)}
        empty={{ title: 'Chưa có loại báo giá nào', icon: <ListPlus size={22} /> }}
      />
      {editing ? (
        <TypeDialog
          row={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      ) : null}
    </Card>
  );
}

function TypeDialog({ row, onClose, onSaved }: { row?: QuoteType; onClose: () => void; onSaved: () => void }) {
  const form = useFormState({
    name: row?.name ?? '',
    description: row?.description ?? '',
    sortOrder: row ? String(row.sortOrder) : '',
    isDefault: row?.isDefault ?? false,
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const { values } = form;

  async function submit() {
    const invalid = quoteFormNameError(values.name, values.sortOrder, 'loại');
    if (invalid) return setError(invalid);
    setSubmitting(true);
    setError(undefined);
    const body = {
      name: values.name.trim(),
      description: values.description.trim() || null,
      sortOrder: values.sortOrder.trim() === '' ? undefined : Number(values.sortOrder),
      active: row?.active ?? true,
      isDefault: values.isDefault,
    };
    try {
      if (row) await updateQuoteType(row.id, body);
      else await createQuoteType(body);
      toast.success('Đã lưu loại báo giá.');
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được loại báo giá.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title={row ? 'Sửa loại báo giá' : 'Thêm loại báo giá'}
      dirty={form.dirty}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection>
        <Field label="Tên loại" required>
          <input className={styles.input} value={values.name} maxLength={200} onChange={(event) => form.set('name', event.target.value)} />
        </Field>
        <Field label="Thứ tự hiển thị" hint="Số nhỏ đứng trước">
          <VnNumberInput className={styles.input} maxDecimals={0} maxLength={7} value={values.sortOrder} onChange={(value) => form.set('sortOrder', value)} />
        </Field>
        <Field label="Mô tả" wide>
          <textarea className={styles.textarea} rows={2} value={values.description} maxLength={1000} onChange={(event) => form.set('description', event.target.value)} />
        </Field>
        <SwitchField checked={values.isDefault} label="Loại mặc định" hint="Chọn sẵn khi lập báo giá mới." onChange={(value) => form.set('isDefault', value)} />
      </FormSection>
    </CrmDialog>
  );
}

// --- Mã báo giá ------------------------------------------------------------------------------

function QuoteCodePanel() {
  const [settings, setSettings] = useState<QuoteCodeSettings>();
  const [loadError, setLoadError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [pattern, setPattern] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    setLoadError(undefined);
    loadQuoteCodeSettings()
      .then((value) => {
        setSettings(value);
        setPattern(value.pattern ?? '');
      })
      .catch((cause) => setLoadError(errorMessage(cause, 'Không tải được cấu hình mã báo giá.')));
  }, [attempt]);

  const invalid = quoteCodePatternError(pattern);
  const preview = previewQuoteCode(pattern);
  const dirty = Boolean(settings) && pattern.trim() !== (settings?.pattern ?? '');

  async function save() {
    if (invalid) return setError(invalid);
    setSaving(true);
    setError(undefined);
    try {
      const value = await saveQuoteCodeSettings({ pattern: pattern.trim() || null });
      setSettings(value);
      setPattern(value.pattern ?? '');
      toast.success('Đã lưu mẫu mã báo giá.');
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được mẫu mã báo giá.'));
    } finally {
      setSaving(false);
    }
  }

  if (!settings) {
    return (
      <Card title="Mã báo giá" icon={<Hash size={16} aria-hidden />}>
        {loadError ? <ErrorState compact message={loadError} onRetry={() => setAttempt((value) => value + 1)} /> : <LoadingState lines={3} />}
      </Card>
    );
  }
  return (
    <SettingsFormCard
      title="Mã báo giá"
      subtitle="Mã cấp cho báo giá mới; báo giá đã có giữ mã cũ."
      icon={<Hash size={16} aria-hidden />}
      dirty={dirty}
      saving={saving}
      submitDisabled={Boolean(invalid)}
      error={error}
      submitLabel="Lưu mẫu mã"
      onSubmit={() => void save()}
      onReset={() => {
        setPattern(settings.pattern ?? '');
        setError(undefined);
      }}
    >
      <FormSection title="Mẫu mã" hint={QUOTE_CODE_PATTERN_HELP}>
        <Field label="Mẫu mã" wide hint="Để trống: dùng mã mặc định" error={invalid}>
          <input
            className={`${styles.input} ${styles.mono}`}
            value={pattern}
            maxLength={60}
            placeholder="Ví dụ: BG{yy}{mm}-{seq:4}"
            aria-invalid={invalid ? true : undefined}
            onChange={(event) => setPattern(event.target.value)}
          />
        </Field>
        <div className={local.tokens} aria-label="Chèn token vào mẫu mã">
          {QUOTE_CODE_TOKENS.map((item) => (
            <button key={item.token} type="button" className={local.token} title={`Chèn ${item.token}`} onClick={() => setPattern((current) => `${current}${item.token}`)}>
              <span className={local.tokenCode}>{item.token}</span>
              <span className={local.tokenMeaning}>{item.meaning}</span>
            </button>
          ))}
        </div>
        <div className={local.previewRow}>
          Xem trước (số thứ tự minh hoạ):
          <span className={invalid ? `${local.codePreview} ${local.codePreviewInvalid}` : local.codePreview}>{invalid ? 'Mẫu mã chưa hợp lệ' : (preview ?? settings.example)}</span>
        </div>
        <div className={local.previewRow}>
          Mã sinh ra nếu tạo ngay (chỉ xem, chưa chiếm số): <span className={local.codePreview}>{settings.next}</span>
        </div>
      </FormSection>
    </SettingsFormCard>
  );
}

// --- Cột khi thêm dòng báo giá ------------------------------------------------------------

/** Cột của hộp thoại "Thêm dòng báo giá": quản trị chọn cột thông tin hiện; cột Mã và Số lượng luôn hiện. */
function QuoteLinePickerPanel() {
  const [saved, setSaved] = useState<readonly QuoteLinePickerColumn[]>();
  const [columns, setColumns] = useState<readonly QuoteLinePickerColumn[]>();
  const [loadError, setLoadError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    setLoadError(undefined);
    loadQuoteLinePickerSettings()
      .then((value) => {
        setSaved(value.columns);
        setColumns(value.columns);
      })
      .catch((cause) => setLoadError(errorMessage(cause, 'Không tải được cấu hình cột.')));
  }, [attempt]);

  const toggle = (column: QuoteLinePickerColumn, on: boolean) =>
    setColumns((current) => QUOTE_LINE_PICKER_COLUMNS.filter((key) => (key === column ? on : (current ?? []).includes(key))));
  const dirty = Boolean(columns && saved) && JSON.stringify(columns) !== JSON.stringify(saved);

  async function save() {
    if (!columns) return;
    setSaving(true);
    setError(undefined);
    try {
      const next = (await saveQuoteLinePickerSettings({ columns })).columns;
      setSaved(next);
      setColumns(next);
      toast.success('Đã lưu cột hộp thoại thêm dòng báo giá.');
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được cấu hình cột.'));
    } finally {
      setSaving(false);
    }
  }

  const title = 'Cột khi thêm dòng báo giá';
  if (!columns) {
    return (
      <Card title={title} icon={<Columns3 size={16} aria-hidden />}>
        {loadError ? <ErrorState compact message={loadError} onRetry={() => setAttempt((value) => value + 1)} /> : <LoadingState lines={3} />}
      </Card>
    );
  }
  return (
    <SettingsFormCard
      title={title}
      subtitle="Chọn cột thông tin hiện trong hộp thoại chọn hàng của báo giá."
      icon={<Columns3 size={16} aria-hidden />}
      dirty={dirty}
      saving={saving}
      error={error}
      submitLabel="Lưu cột"
      onSubmit={() => void save()}
      onReset={() => setColumns(saved)}
    >
      <FormSection hint={`Đang hiện ${columns.length + 2} cột. Cột Mã và Số lượng luôn hiện. Muốn thêm cột riêng cho bảng dòng hàng của một báo giá, bấm "Cột" ngay trong báo giá đó, không cần cấu hình ở đây.`}>
        <div className={local.optionGrid}>
          <span className={`${local.optionTileOn} ${local.optionTileLocked}`}>
            <input type="checkbox" checked disabled aria-label="Mã (luôn hiện)" /> Mã (luôn hiện)
          </span>
          <span className={`${local.optionTileOn} ${local.optionTileLocked}`}>
            <input type="checkbox" checked disabled aria-label="Số lượng (luôn hiện)" /> Số lượng (luôn hiện)
          </span>
          {QUOTE_LINE_PICKER_COLUMNS.map((column) => {
            const on = columns.includes(column);
            return (
              <label key={column} className={on ? local.optionTileOn : local.optionTile}>
                <input type="checkbox" checked={on} onChange={(event) => toggle(column, event.target.checked)} />
                {QUOTE_LINE_PICKER_COLUMN_LABELS[column]}
              </label>
            );
          })}
        </div>
      </FormSection>
    </SettingsFormCard>
  );
}

// --- Trường tuỳ biến -------------------------------------------------------------------------

const fieldTypeOptions = CUSTOM_FIELD_TYPES.map((type) => ({ value: type, label: CUSTOM_FIELD_TYPE_LABELS[type] }));

/** Trường tuỳ biến của báo giá: thêm, sửa, tắt; kiểu, lựa chọn, bắt buộc, thứ tự (P2I-06). */
function QuoteCustomFields() {
  const [items, setItems] = useState<CustomFieldDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<CustomFieldDefinition | 'new' | null>(null);
  const [busyId, setBusyId] = useState<string>();

  const reload = useCallback(() => {
    setLoading(true);
    listQuoteCustomFields()
      .then((rows) => {
        setItems(sortQuoteForms(rows.map((row) => ({ ...row, isDefault: false }))));
        setError(undefined);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được trường tuỳ biến.')))
      .finally(() => setLoading(false));
  }, []);
  useEffect(reload, [reload]);

  const toggle = useCallback(
    async (row: CustomFieldDefinition) => {
      setBusyId(row.id);
      try {
        await updateCustomField(row.id, {
          name: row.name,
          fieldType: row.fieldType,
          options: row.options,
          required: row.required,
          sortOrder: row.sortOrder,
          active: !row.active,
        });
        toast.success(row.active ? 'Đã tắt trường.' : 'Đã bật trường.');
        reload();
      } catch (cause) {
        toast.error(errorMessage(cause, 'Không cập nhật được trường tuỳ biến.'));
      } finally {
        setBusyId(undefined);
      }
    },
    [reload],
  );

  const columns = useMemo<DataColumn<CustomFieldDefinition>[]>(
    () => [
      { title: 'Tên trường', dataIndex: 'name', width: 240, render: (value: string) => <PrimaryCell title={value} /> },
      {
        title: 'Kiểu',
        dataIndex: 'fieldType',
        width: 140,
        sortValue: (row) => CUSTOM_FIELD_TYPE_LABELS[row.fieldType],
        render: (value: CustomFieldType) => CUSTOM_FIELD_TYPE_LABELS[value],
      },
      {
        title: 'Lựa chọn',
        dataIndex: 'options',
        width: 280,
        sortValue: (row) => row.options.join(', '),
        render: (value: readonly string[]) =>
          value.length ? (
            <span className={local.cellStack}>
              {value.slice(0, 6).map((option) => (
                <StatusPill key={option} tone="neutral">
                  {option}
                </StatusPill>
              ))}
              {value.length > 6 ? <span className={styles.muted}>+{value.length - 6}</span> : null}
            </span>
          ) : (
            <span className={styles.muted}>—</span>
          ),
      },
      {
        title: 'Bắt buộc',
        dataIndex: 'required',
        width: 110,
        render: (value: boolean) => (value ? <StatusPill tone="warning">Bắt buộc</StatusPill> : <span className={styles.muted}>Không</span>),
      },
      { title: 'Thứ tự', dataIndex: 'sortOrder', width: 90, ...NUMERIC_COLUMN, render: (value: number) => <NumberCell value={value} /> },
      {
        title: 'Trạng thái',
        dataIndex: 'active',
        width: 150,
        render: (active: boolean, row) => <ActiveSwitch checked={active} label={`Dùng trường ${row.name}`} busy={busyId === row.id} onChange={() => void toggle(row)} />,
      },
      actionsColumn<CustomFieldDefinition>((row) => <IconAction label={`Sửa trường ${row.name}`} icon={<Pencil size={15} />} onClick={() => setEditing(row)} />, 56),
    ],
    [busyId, toggle],
  );

  return (
    <Card
      flush
      title="Trường tuỳ biến của báo giá"
      subtitle={
        'Trường cấu hình sẵn, hiện trên mọi báo giá. Cần trường riêng cho một báo giá thì bấm "Thêm trường" ngay trong báo giá, không phải cấu hình trước.'
      }
      icon={<ListPlus size={16} aria-hidden />}
      aria-label="Trường tuỳ biến của báo giá"
      extra={
        <button type="button" className={styles.buttonPrimary} onClick={() => setEditing('new')}>
          <Plus size={14} /> Thêm trường
        </button>
      }
    >
      <DataTable<CustomFieldDefinition>
        tableId="crm.settings.quote-custom-fields"
        aria-label="Bảng trường tuỳ biến"
        rowKey="id"
        columns={columns}
        rows={items}
        loading={loading}
        error={error}
        onRetry={reload}
        clientSort
        noun="trường"
        onRowClick={(row) => setEditing(row)}
        empty={{ title: 'Chưa có trường tuỳ biến nào', description: 'Thêm trường khi báo giá cần ghi thêm thông tin riêng.', icon: <ListPlus size={22} /> }}
      />
      {editing ? (
        <CustomFieldDialog
          row={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      ) : null}
    </Card>
  );
}

function CustomFieldDialog({ row, onClose, onSaved }: { row?: CustomFieldDefinition; onClose: () => void; onSaved: () => void }) {
  const form = useFormState({
    name: row?.name ?? '',
    fieldType: (row?.fieldType ?? 'TEXT') as CustomFieldType,
    optionsText: row?.options.join('\n') ?? '',
    required: row?.required ?? false,
    sortOrder: row ? String(row.sortOrder) : '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const { values } = form;
  const options = parseFieldOptions(values.optionsText);

  async function submit() {
    const invalid = customFieldError(values);
    if (invalid) return setError(invalid);
    setSubmitting(true);
    setError(undefined);
    const body = {
      name: values.name.trim(),
      fieldType: values.fieldType,
      options: values.fieldType === 'SELECT' ? parseFieldOptions(values.optionsText) : [],
      required: values.required,
      sortOrder: values.sortOrder.trim() === '' ? undefined : Number(values.sortOrder),
      active: row?.active ?? true,
    };
    try {
      if (row) await updateCustomField(row.id, body);
      else await createCustomField(body);
      toast.success('Đã lưu trường tuỳ biến.');
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được trường tuỳ biến.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title={row ? 'Sửa trường tuỳ biến' : 'Thêm trường tuỳ biến'}
      dirty={form.dirty}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection>
        <Field label="Tên trường" required>
          <input className={styles.input} value={values.name} maxLength={200} onChange={(event) => form.set('name', event.target.value)} />
        </Field>
        <Field label="Kiểu dữ liệu" required>
          <SearchableSelect options={fieldTypeOptions} value={values.fieldType} clearable={false} onChange={(next) => next && form.set('fieldType', next as CustomFieldType)} />
        </Field>
        {values.fieldType === 'SELECT' ? (
          <Field label="Các lựa chọn" required wide hint={`Mỗi dòng một lựa chọn; đang có ${options.length}.`}>
            <textarea className={styles.textarea} rows={5} value={values.optionsText} onChange={(event) => form.set('optionsText', event.target.value)} />
          </Field>
        ) : null}
        <Field label="Thứ tự hiển thị" hint="Số nhỏ đứng trước">
          <VnNumberInput className={styles.input} maxDecimals={0} maxLength={7} value={values.sortOrder} onChange={(value) => form.set('sortOrder', value)} />
        </Field>
        <SwitchField
          checked={values.required}
          label="Bắt buộc nhập"
          hint="Phải điền trường này khi cập nhật báo giá."
          onChange={(value) => form.set('required', value)}
        />
      </FormSection>
    </CrmDialog>
  );
}
