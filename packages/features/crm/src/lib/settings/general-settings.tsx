'use client';

import type { CustomerGroup, CustomerKindOption } from '@enterprise-platform/contracts-crm';
import { toast, VnNumberInput } from '@enterprise-platform/shared-ui';
import { FileSignature, Hash, Pencil, Plus, Tags, Trash2, Users } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import {
  createGroup,
  createKind,
  deleteGroup,
  deleteKind,
  errorMessage,
  loadSalesSettings,
  loadSettings,
  saveSalesSettings,
  saveSettings,
  updateGroup,
  updateKind,
} from '../crm-api';
import { useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import {
  actionsColumn,
  Card,
  CodeCell,
  DataTable,
  ErrorState,
  FilterBar,
  FormSection,
  IconAction,
  LoadingState,
  NUMERIC_COLUMN,
  NumberCell,
  PrimaryCell,
  SearchInput,
  TextCell,
  useFormState,
  type DataColumn,
} from '../ui';
import { SettingsFormCard, SettingsHeader } from './settings-kit';
import local from './settings.module.scss';
import { filterBySearch, numberText } from './settings.model';

/** Thẻ "Thiết lập chung": mã khách hàng và nhắc việc, hợp đồng và đơn bán, nhóm và phân loại khách hàng. */
export function GeneralSettingsPage() {
  return (
    <>
      <SettingsHeader tab="general" />
      <div className={local.columns}>
        <CustomerCodeSettings />
        <SalesSettingsPanel />
      </div>
      <CustomerGroups />
      <CustomerKinds />
    </>
  );
}

/** Mã khách hàng kế tiếp theo tiền tố và số chữ số (chỉ để xem trước). */
export function customerCodeSample(prefix: string, length: string): string {
  const digits = Number(length);
  return `${prefix.trim().toUpperCase()}${'1'.padStart(Number.isInteger(digits) && digits > 0 && digits <= 12 ? digits : 1, '0')}`;
}

type CodeErrors = Partial<Record<'length' | 'reminder', string>>;

/** Lỗi tại ô của thẻ mã khách hàng; server vẫn kiểm lại. */
export function customerCodeErrors(values: { length: string; reminder: string }): CodeErrors {
  const errors: CodeErrors = {};
  const length = Number(values.length);
  if (!values.length.trim() || !Number.isInteger(length) || length < 3 || length > 12) errors.length = 'Số chữ số từ 3 đến 12.';
  if (!values.reminder.trim()) errors.reminder = 'Vui lòng nhập số phút nhắc trước.';
  return errors;
}

function CustomerCodeSettings() {
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const form = useFormState({ prefix: '', length: '', reminder: '' });
  const [errors, setErrors] = useState<CodeErrors>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const { reset } = form;

  useEffect(() => {
    setLoadError(undefined);
    loadSettings()
      .then((value) => {
        reset({ prefix: value.customerCode.prefix, length: String(value.customerCode.length), reminder: String(value.activityReminderMinutes) });
        setLoaded(true);
      })
      .catch((cause) => setLoadError(errorMessage(cause, 'Không tải được cấu hình.')));
  }, [attempt, reset]);

  async function save() {
    const invalid = customerCodeErrors(form.values);
    setErrors(invalid);
    if (Object.keys(invalid).length) return;
    setSaving(true);
    setError(undefined);
    try {
      const value = await saveSettings({
        customerCode: { prefix: form.values.prefix.trim(), length: Number(form.values.length) },
        activityReminderMinutes: Number(form.values.reminder),
      });
      reset({ prefix: value.customerCode.prefix, length: String(value.customerCode.length), reminder: String(value.activityReminderMinutes) });
      toast.success('Đã lưu cấu hình.');
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được cấu hình.'));
    } finally {
      setSaving(false);
    }
  }

  const title = 'Mã khách hàng và nhắc việc';
  if (!loaded) {
    return (
      <Card title={title} icon={<Hash size={16} aria-hidden />}>
        {loadError ? <ErrorState compact message={loadError} onRetry={() => setAttempt((value) => value + 1)} /> : <LoadingState lines={3} />}
      </Card>
    );
  }
  return (
    <SettingsFormCard
      title={title}
      subtitle="Áp cho khách hàng tạo mới; mã đã cấp không đổi."
      icon={<Hash size={16} aria-hidden />}
      dirty={form.dirty}
      saving={saving}
      error={error}
      onSubmit={() => void save()}
      onReset={() => {
        form.reset();
        setErrors({});
        setError(undefined);
      }}
    >
      <FormSection title="Mã khách hàng">
        <Field label="Tiền tố mã" hint="Tối đa 10 ký tự, tự viết hoa">
          <input className={styles.input} value={form.values.prefix} maxLength={10} onChange={(event) => form.set('prefix', event.target.value)} />
        </Field>
        <Field label="Số chữ số của mã" hint="Từ 3 đến 12" error={errors.length}>
          <VnNumberInput
            className={styles.input}
            maxDecimals={0}
            maxLength={2}
            value={form.values.length}
            aria-invalid={errors.length ? true : undefined}
            onChange={(value) => form.set('length', value)}
          />
        </Field>
        <div className={local.previewRow}>
          Mã kế tiếp có dạng <span className={local.codePreview}>{customerCodeSample(form.values.prefix, form.values.length)}</span>
        </div>
      </FormSection>
      <FormSection title="Nhắc hoạt động" hint="Người được giao nhận thông báo trước hạn hoạt động.">
        <Field label="Nhắc trước hạn (phút)" error={errors.reminder}>
          <VnNumberInput
            className={styles.input}
            maxDecimals={0}
            maxLength={6}
            value={form.values.reminder}
            aria-invalid={errors.reminder ? true : undefined}
            onChange={(value) => form.set('reminder', value)}
          />
        </Field>
      </FormSection>
    </SettingsFormCard>
  );
}

/** Hạn giữ hàng mặc định (Q12) và số ngày báo hợp đồng sắp hết hạn (CON-06). */
function SalesSettingsPanel() {
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const form = useFormState({ holdDays: '', expiringDays: '' });
  const [errors, setErrors] = useState<Partial<Record<'holdDays' | 'expiringDays', string>>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const { reset } = form;

  useEffect(() => {
    setLoadError(undefined);
    loadSalesSettings()
      .then((value) => {
        reset({ holdDays: String(value.reservationHoldDays), expiringDays: String(value.contractExpiringDays) });
        setLoaded(true);
      })
      .catch((cause) => setLoadError(errorMessage(cause, 'Không tải được cấu hình hợp đồng, đơn bán.')));
  }, [attempt, reset]);

  async function save() {
    const invalid = {
      ...(form.values.holdDays.trim() ? {} : { holdDays: 'Vui lòng nhập số ngày giữ hàng.' }),
      ...(form.values.expiringDays.trim() ? {} : { expiringDays: 'Vui lòng nhập số ngày báo trước.' }),
    };
    setErrors(invalid);
    if (Object.keys(invalid).length) return;
    setSaving(true);
    setError(undefined);
    try {
      const value = await saveSalesSettings({ reservationHoldDays: Number(form.values.holdDays), contractExpiringDays: Number(form.values.expiringDays) });
      reset({ holdDays: String(value.reservationHoldDays), expiringDays: String(value.contractExpiringDays) });
      toast.success('Đã lưu cấu hình hợp đồng, đơn bán.');
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được cấu hình.'));
    } finally {
      setSaving(false);
    }
  }

  const title = 'Hợp đồng và đơn bán';
  if (!loaded) {
    return (
      <Card title={title} icon={<FileSignature size={16} aria-hidden />}>
        {loadError ? <ErrorState compact message={loadError} onRetry={() => setAttempt((value) => value + 1)} /> : <LoadingState lines={3} />}
      </Card>
    );
  }
  return (
    <SettingsFormCard
      title={title}
      subtitle="Hạn giữ hàng khi chốt đơn và cảnh báo hợp đồng sắp hết hạn."
      icon={<FileSignature size={16} aria-hidden />}
      dirty={form.dirty}
      saving={saving}
      error={error}
      onSubmit={() => void save()}
      onReset={() => {
        form.reset();
        setErrors({});
        setError(undefined);
      }}
    >
      <FormSection title="Giữ hàng">
        <Field label="Giữ hàng mặc định (ngày)" hint="Đơn có ngày giao dự kiến: giữ tới ngày đó + 2 ngày" error={errors.holdDays} wide>
          <VnNumberInput className={styles.input} maxDecimals={0} maxLength={3} value={form.values.holdDays} onChange={(value) => form.set('holdDays', value)} />
        </Field>
      </FormSection>
      <FormSection title="Cảnh báo hợp đồng" hint="Hợp đồng còn ít ngày hơn số này thì hiện ở mục sắp hết hạn.">
        <Field label="Báo sắp hết hạn trước (ngày)" error={errors.expiringDays} wide>
          <VnNumberInput className={styles.input} maxDecimals={0} maxLength={3} value={form.values.expiringDays} onChange={(value) => form.set('expiringDays', value)} />
        </Field>
      </FormSection>
    </SettingsFormCard>
  );
}

// --- Nhóm khách hàng ----------------------------------------------------------------------------

function CustomerGroups() {
  const { groups, reloadGroups } = useCrm();
  const [editing, setEditing] = useState<CustomerGroup | 'new' | null>(null);
  const [search, setSearch] = useState('');
  const rows = useMemo(() => filterBySearch(groups, search, (row) => [row.code, row.name, row.description]), [groups, search]);

  const columns = useMemo<DataColumn<CustomerGroup>[]>(
    () => [
      { title: 'Mã', dataIndex: 'code', width: 140, render: (value: string) => <CodeCell value={value} /> },
      { title: 'Tên nhóm', dataIndex: 'name', width: 240, render: (value: string) => <PrimaryCell title={value} /> },
      { title: 'Mô tả', dataIndex: 'description', width: 320, render: (value: string | null) => <TextCell value={value} /> },
      { title: 'Số khách', dataIndex: 'customerCount', width: 110, ...NUMERIC_COLUMN, render: (value: number) => <NumberCell value={value} /> },
      actionsColumn<CustomerGroup>(
        (row) => (
          <>
            <IconAction label={`Sửa nhóm ${row.name}`} icon={<Pencil size={15} />} onClick={() => setEditing(row)} />
            <IconAction
              label={`Xoá nhóm ${row.name}`}
              icon={<Trash2 size={15} />}
              danger
              confirm={{
                title: 'Xoá nhóm khách hàng?',
                description: row.customerCount ? 'Nhóm đang có khách hàng nên sẽ không xoá được.' : 'Không hoàn tác được.',
                okText: 'Xoá',
                onConfirm: async () => {
                  try {
                    await deleteGroup(row.id);
                    toast.success('Đã xoá nhóm.');
                    reloadGroups();
                  } catch (cause) {
                    toast.error(errorMessage(cause, 'Không xoá được nhóm.'));
                  }
                },
              }}
            />
          </>
        ),
        84,
      ),
    ],
    [reloadGroups],
  );

  return (
    <Card
      flush
      title="Nhóm khách hàng"
      subtitle="Dùng để lọc khách hàng và áp chính sách chiết khấu theo nhóm."
      icon={<Users size={16} aria-hidden />}
      extra={
        <button type="button" className={styles.buttonGhost} onClick={() => setEditing('new')}>
          <Plus size={14} /> Thêm nhóm
        </button>
      }
    >
      <FilterBar active={Boolean(search)} onReset={() => setSearch('')}>
        <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo mã, tên nhóm…" aria-label="Tìm nhóm khách hàng" />
      </FilterBar>
      <DataTable<CustomerGroup>
        tableId="crm.settings.customer-groups"
        aria-label="Bảng nhóm khách hàng"
        rowKey="id"
        columns={columns}
        rows={rows}
        clientSort
        noun="nhóm"
        onRowClick={(row) => setEditing(row)}
        empty={
          search
            ? { title: 'Không có nhóm phù hợp', description: 'Thử tìm bằng từ khác.' }
            : { title: 'Chưa có nhóm khách hàng nào', description: 'Thêm nhóm để phân loại khách và áp chiết khấu theo nhóm.', icon: <Users size={22} /> }
        }
      />
      {editing ? (
        <GroupDialog
          group={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reloadGroups();
          }}
        />
      ) : null}
    </Card>
  );
}

function GroupDialog({ group, onClose, onSaved }: { group?: CustomerGroup; onClose: () => void; onSaved: () => void }) {
  const form = useFormState({ code: group?.code ?? '', name: group?.name ?? '', description: group?.description ?? '' });
  const [errors, setErrors] = useState<Partial<Record<'code' | 'name', string>>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const { values } = form;

  async function submit() {
    const invalid = {
      ...(values.code.trim() ? {} : { code: 'Vui lòng nhập mã nhóm.' }),
      ...(values.name.trim() ? {} : { name: 'Vui lòng nhập tên nhóm.' }),
    };
    setErrors(invalid);
    if (Object.keys(invalid).length) return setError('Vui lòng nhập mã và tên nhóm.');
    setSubmitting(true);
    setError(undefined);
    const body = { code: values.code.trim(), name: values.name.trim(), description: values.description.trim() || null };
    try {
      if (group) await updateGroup(group.id, body);
      else await createGroup(body);
      toast.success('Đã lưu nhóm khách hàng.');
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được nhóm.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title={group ? 'Sửa nhóm khách hàng' : 'Thêm nhóm khách hàng'}
      subtitle={group ? `${group.customerCount.toLocaleString('vi-VN')} khách hàng thuộc nhóm này` : undefined}
      dirty={form.dirty}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection>
        <Field label="Mã nhóm" required error={errors.code}>
          <input className={styles.input} value={values.code} maxLength={50} onChange={(event) => form.set('code', event.target.value)} />
        </Field>
        <Field label="Tên nhóm" required error={errors.name}>
          <input className={styles.input} value={values.name} maxLength={200} onChange={(event) => form.set('name', event.target.value)} />
        </Field>
        <Field label="Mô tả" wide>
          <textarea className={styles.textarea} rows={3} value={values.description} maxLength={1000} onChange={(event) => form.set('description', event.target.value)} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}

// --- Phân loại khách hàng ------------------------------------------------------------------------

/** Phân loại khách hàng: cùng cách quản lý với nhóm; phân loại hệ thống chỉ đổi tên, mô tả, thứ tự. */
function CustomerKinds() {
  const { kinds, reloadKinds } = useCrm();
  const [editing, setEditing] = useState<CustomerKindOption | 'new' | null>(null);
  const [search, setSearch] = useState('');
  const rows = useMemo(() => filterBySearch(kinds, search, (row) => [row.code, row.name, row.description]), [kinds, search]);

  const columns = useMemo<DataColumn<CustomerKindOption>[]>(
    () => [
      { title: 'Mã', dataIndex: 'code', width: 170, render: (value: string) => <CodeCell value={value} /> },
      {
        title: 'Tên phân loại',
        dataIndex: 'name',
        width: 260,
        render: (value: string, row) => (
          <span className={local.cellStack}>
            <strong>{value}</strong>
            {row.isSystem ? <StatusPill tone="info">Hệ thống</StatusPill> : null}
          </span>
        ),
      },
      { title: 'Mô tả', dataIndex: 'description', width: 300, render: (value: string | null) => <TextCell value={value} /> },
      { title: 'Thứ tự', dataIndex: 'sortOrder', width: 100, ...NUMERIC_COLUMN, render: (value: number) => <NumberCell value={value} /> },
      { title: 'Số khách', dataIndex: 'customerCount', width: 110, ...NUMERIC_COLUMN, render: (value: number) => <NumberCell value={value} /> },
      actionsColumn<CustomerKindOption>(
        (row) => (
          <>
            <IconAction label={`Sửa phân loại ${row.name}`} icon={<Pencil size={15} />} onClick={() => setEditing(row)} />
            {row.isSystem ? null : (
              <IconAction
                label={`Xoá phân loại ${row.name}`}
                icon={<Trash2 size={15} />}
                danger
                confirm={{
                  title: 'Xoá phân loại khách hàng?',
                  description: row.customerCount ? 'Phân loại đang có khách hàng nên sẽ không xoá được.' : 'Không hoàn tác được.',
                  okText: 'Xoá',
                  onConfirm: async () => {
                    try {
                      await deleteKind(row.code);
                      toast.success('Đã xoá phân loại.');
                      reloadKinds();
                    } catch (cause) {
                      toast.error(errorMessage(cause, 'Không xoá được phân loại.'));
                    }
                  },
                }}
              />
            )}
          </>
        ),
        84,
      ),
    ],
    [reloadKinds],
  );

  return (
    <Card
      flush
      title="Phân loại khách hàng"
      subtitle="Ba phân loại hệ thống luôn có; thêm phân loại riêng của công ty khi cần."
      icon={<Tags size={16} aria-hidden />}
      extra={
        <button type="button" className={styles.buttonGhost} onClick={() => setEditing('new')}>
          <Plus size={14} /> Thêm phân loại
        </button>
      }
    >
      <FilterBar active={Boolean(search)} onReset={() => setSearch('')}>
        <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo mã, tên phân loại…" aria-label="Tìm phân loại khách hàng" />
      </FilterBar>
      <DataTable<CustomerKindOption>
        tableId="crm.settings.customer-kinds"
        aria-label="Bảng phân loại khách hàng"
        rowKey="code"
        columns={columns}
        rows={rows}
        clientSort
        noun="phân loại"
        onRowClick={(row) => setEditing(row)}
        empty={search ? { title: 'Không có phân loại phù hợp', description: 'Thử tìm bằng từ khác.' } : { title: 'Chưa có phân loại nào', icon: <Tags size={22} /> }}
      />
      {editing ? (
        <KindDialog
          kind={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reloadKinds();
          }}
        />
      ) : null}
    </Card>
  );
}

function KindDialog({ kind, onClose, onSaved }: { kind?: CustomerKindOption; onClose: () => void; onSaved: () => void }) {
  const form = useFormState({
    code: kind?.code ?? '',
    name: kind?.name ?? '',
    description: kind?.description ?? '',
    sortOrder: numberText(kind?.sortOrder ?? 100),
  });
  const [errors, setErrors] = useState<Partial<Record<'code' | 'name', string>>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const { values } = form;

  async function submit() {
    const invalid = {
      ...(values.code.trim() ? {} : { code: 'Vui lòng nhập mã phân loại.' }),
      ...(values.name.trim() ? {} : { name: 'Vui lòng nhập tên phân loại.' }),
    };
    setErrors(invalid);
    if (Object.keys(invalid).length) return setError('Vui lòng nhập mã và tên phân loại.');
    setSubmitting(true);
    setError(undefined);
    const body = {
      code: values.code.trim(),
      name: values.name.trim(),
      description: values.description.trim() || null,
      sortOrder: values.sortOrder === '' ? null : Number(values.sortOrder),
    };
    try {
      if (kind) await updateKind(kind.code, body);
      else await createKind(body);
      toast.success('Đã lưu phân loại khách hàng.');
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được phân loại.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title={kind ? 'Sửa phân loại khách hàng' : 'Thêm phân loại khách hàng'}
      subtitle={kind?.isSystem ? 'Phân loại hệ thống: chỉ đổi tên, mô tả và thứ tự.' : undefined}
      dirty={form.dirty}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection>
        <Field label="Mã phân loại" required error={errors.code} hint={kind?.isSystem ? 'Phân loại hệ thống không đổi được mã' : undefined}>
          <input className={styles.input} value={values.code} maxLength={50} disabled={kind?.isSystem} onChange={(event) => form.set('code', event.target.value)} />
        </Field>
        <Field label="Tên phân loại" required error={errors.name}>
          <input className={styles.input} value={values.name} maxLength={200} onChange={(event) => form.set('name', event.target.value)} />
        </Field>
        <Field label="Thứ tự hiển thị" hint="Số nhỏ đứng trước">
          <VnNumberInput className={styles.input} maxDecimals={0} maxLength={6} value={values.sortOrder} onChange={(value) => form.set('sortOrder', value)} />
        </Field>
        <Field label="Mô tả" wide>
          <textarea className={styles.textarea} rows={3} value={values.description} maxLength={1000} onChange={(event) => form.set('description', event.target.value)} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}
