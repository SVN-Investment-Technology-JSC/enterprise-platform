'use client';

import {
  QUOTE_ADJUSTMENT_MODE_LABELS,
  QUOTE_CODE_PATTERN_HELP,
  QUOTE_PRICE_HISTORY_VISIBILITIES,
  QUOTE_PRICE_HISTORY_VISIBILITY_LABELS,
  type QuoteAdjustmentMode,
  type QuoteCodeSettings,
  type QuotePriceHistoryVisibility,
  type QuoteTemplate,
  type QuoteType,
} from '@enterprise-platform/contracts-crm';
import { toast, VnNumberInput } from '@enterprise-platform/shared-ui';
import { FileStack, Hash, History, LayoutTemplate, ListPlus, Pencil, Plus, Star } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import {
  createQuoteTemplate,
  createQuoteType,
  errorMessage,
  listQuoteTemplates,
  listQuoteTypes,
  loadQuoteCodeSettings,
  loadQuotePriceHistorySettings,
  saveQuoteCodeSettings,
  saveQuotePriceHistorySettings,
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
  previewQuoteCode,
  quoteCodePatternError,
  quoteFormNameError,
  sortQuoteForms,
} from './quote-form.model';
import { ActiveSwitch, SettingsFormCard, SettingsHeader, SwitchField, useSettingsGuard } from './settings-kit';
import local from './settings.module.scss';

import { QuoteExcelPanel } from './quote-excel-settings';

type Section = 'templates' | 'types' | 'code' | 'prices' | 'excel';

const SECTIONS: readonly { id: Section; label: string }[] = [
  { id: 'templates', label: 'Mẫu báo giá' },
  { id: 'types', label: 'Loại báo giá' },
  { id: 'code', label: 'Mã báo giá' },
  { id: 'prices', label: 'Gợi ý giá' },
  { id: 'excel', label: 'Mẫu Excel' },
];

/** Mẫu báo giá, loại báo giá, mã báo giá, gợi ý giá. Cột của bảng dòng hàng và trường in kèm làm thẳng trong từng báo giá, không cấu hình ở đây. Chỉ nằm trong Cấu hình (`crm.manage`); server kiểm quyền lại. */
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
        ) : section === 'excel' ? (
          <QuoteExcelPanel />
        ) : section === 'code' ? (
          <QuoteCodePanel />
        ) : (
          <PriceHistorySettingsPanel />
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
        empty={{ title: 'Chưa có mẫu báo giá nào', icon: <FileStack size={22} /> }}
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
    <FieldGroup label={label} help={ADJUSTMENT_MODE_HELP[value]}>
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
        <Field label="Thứ tự hiển thị" help="Số nhỏ đứng trước">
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
        <Field label="Thứ tự hiển thị" help="Số nhỏ đứng trước">
          <VnNumberInput className={styles.input} maxDecimals={0} maxLength={7} value={values.sortOrder} onChange={(value) => form.set('sortOrder', value)} />
        </Field>
        <Field label="Mô tả" wide>
          <textarea className={styles.textarea} rows={2} value={values.description} maxLength={1000} onChange={(event) => form.set('description', event.target.value)} />
        </Field>
        <SwitchField checked={values.isDefault} label="Loại mặc định" onChange={(value) => form.set('isDefault', value)} />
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
      <FormSection title="Mẫu mã" help={QUOTE_CODE_PATTERN_HELP}>
        <Field label="Mẫu mã" wide help="Để trống: dùng mã mặc định" error={invalid}>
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

// --- Gợi ý giá -----------------------------------------------------------------------------

const PRICE_VISIBILITY_HELP: Readonly<Record<QuotePriceHistoryVisibility, string>> = {
  FULL: 'Nhân viên thấy giá đã chốt với mọi khách, kèm mã chứng từ, tên khách và người phụ trách.',
  ANONYMOUS: 'Nhân viên thấy giá, số lượng và ngày chốt, không thấy mã chứng từ, tên khách, người phụ trách.',
  OFF: 'Nhân viên chỉ thấy giá gần đây với chính khách của báo giá đang lập.',
};
const priceVisibilityOptions = QUOTE_PRICE_HISTORY_VISIBILITIES.map((value) => ({ value, label: QUOTE_PRICE_HISTORY_VISIBILITY_LABELS[value] }));

function PriceHistorySettingsPanel() {
  const [saved, setSaved] = useState<QuotePriceHistoryVisibility>();
  const [value, setValue] = useState<QuotePriceHistoryVisibility>();
  const [loadError, setLoadError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    setLoadError(undefined);
    loadQuotePriceHistorySettings()
      .then((settings) => {
        setSaved(settings.systemVisibility);
        setValue(settings.systemVisibility);
      })
      .catch((cause) => setLoadError(errorMessage(cause, 'Không tải được cấu hình gợi ý giá.')));
  }, [attempt]);

  if (!saved || !value) {
    return (
      <Card title="Gợi ý giá" icon={<History size={16} aria-hidden />}>
        {loadError ? <ErrorState compact message={loadError} onRetry={() => setAttempt((current) => current + 1)} /> : <LoadingState lines={3} />}
      </Card>
    );
  }

  async function save(systemVisibility: QuotePriceHistoryVisibility) {
    setSaving(true);
    setError(undefined);
    try {
      setSaved((await saveQuotePriceHistorySettings({ systemVisibility })).systemVisibility);
      toast.success('Đã lưu cấu hình gợi ý giá.');
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được cấu hình gợi ý giá.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsFormCard
      title="Gợi ý giá"
      icon={<History size={16} aria-hidden />}
      dirty={value !== saved}
      saving={saving}
      error={error}
      onSubmit={() => void save(value)}
      onReset={() => {
        setValue(saved);
        setError(undefined);
      }}
    >
      <FormSection title="Giá đã chốt gần nhất trên hệ thống">
        <FieldGroup label="Mức hiển thị khi lập báo giá">
          <ChipGroup<QuotePriceHistoryVisibility> aria-label="Mức hiển thị khi lập báo giá" options={priceVisibilityOptions} value={value} onChange={setValue} />
        </FieldGroup>
        <p className={styles.muted}>{PRICE_VISIBILITY_HELP[value]}</p>
      </FormSection>
    </SettingsFormCard>
  );
}
