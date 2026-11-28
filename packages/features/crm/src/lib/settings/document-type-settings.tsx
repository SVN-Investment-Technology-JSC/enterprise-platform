'use client';

import type { CrmDocumentType } from '@enterprise-platform/contracts-crm';
import { toast, VnNumberInput } from '@enterprise-platform/shared-ui';
import { FolderCog, Pencil, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CrmDialog, Field } from '../components/crm-ui';
import { createDocumentType, errorMessage, listDocumentTypes, updateDocumentType } from '../crm-api';
import styles from '../sales.module.scss';
import {
  actionsColumn,
  Card,
  ChipGroup,
  CodeCell,
  DataTable,
  FilterBar,
  FormSection,
  IconAction,
  NUMERIC_COLUMN,
  NumberCell,
  PrimaryCell,
  SearchInput,
  TextCell,
  useFormState,
  type DataColumn,
} from '../ui';
import { documentTypeFormError, normalizeDocumentTypeCode, sortDocumentTypes } from './document-type.model';
import { ActiveSwitch, SettingsHeader } from './settings-kit';
import { filterBySearch } from './settings.model';

type StatusFilter = 'all' | 'active' | 'inactive';

/** Loại tài liệu của kho tài liệu CRM. Thẻ này chỉ nằm trong Cấu hình (`crm.manage`); server kiểm quyền lại. */
export function DocumentTypeSettings() {
  const [items, setItems] = useState<CrmDocumentType[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<CrmDocumentType | 'new' | null>(null);
  const [busyId, setBusyId] = useState<string>();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');

  const reload = useCallback(() => {
    setLoading(true);
    listDocumentTypes(true)
      .then((rows) => {
        setItems(sortDocumentTypes(rows));
        setError(undefined);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được loại tài liệu.')))
      .finally(() => setLoading(false));
  }, []);
  useEffect(reload, [reload]);

  const toggle = useCallback(
    async (row: CrmDocumentType) => {
      setBusyId(row.id);
      try {
        await updateDocumentType(row.id, { active: !row.active });
        toast.success(row.active ? 'Đã tắt loại tài liệu.' : 'Đã bật lại loại tài liệu.');
        reload();
      } catch (cause) {
        toast.error(errorMessage(cause, 'Không cập nhật được loại tài liệu.'));
      } finally {
        setBusyId(undefined);
      }
    },
    [reload],
  );

  const rows = useMemo(
    () =>
      filterBySearch(items, search, (row) => [row.code, row.name, row.description]).filter(
        (row) => status === 'all' || (status === 'active' ? row.active : !row.active),
      ),
    [items, search, status],
  );
  const activeCount = items.filter((row) => row.active).length;

  const columns = useMemo<DataColumn<CrmDocumentType>[]>(
    () => [
      { title: 'Mã', dataIndex: 'code', width: 180, render: (value: string) => <CodeCell value={value} /> },
      { title: 'Tên loại', dataIndex: 'name', width: 240, render: (value: string) => <PrimaryCell title={value} /> },
      { title: 'Mô tả', dataIndex: 'description', width: 320, render: (value: string | null) => <TextCell value={value} /> },
      { title: 'Thứ tự', dataIndex: 'sortOrder', width: 100, ...NUMERIC_COLUMN, render: (value: number) => <NumberCell value={value} /> },
      {
        title: 'Trạng thái',
        dataIndex: 'active',
        width: 150,
        render: (active: boolean, row) => (
          <ActiveSwitch checked={active} label={`Dùng loại ${row.name}`} busy={busyId === row.id} onChange={() => void toggle(row)} />
        ),
      },
      actionsColumn<CrmDocumentType>((row) => <IconAction label={`Sửa loại ${row.name}`} icon={<Pencil size={15} />} onClick={() => setEditing(row)} />, 56),
    ],
    [busyId, toggle],
  );

  const filtered = Boolean(search) || status !== 'all';
  const add = (
    <button type="button" className={styles.buttonPrimary} onClick={() => setEditing('new')}>
      <Plus size={15} /> Thêm loại tài liệu
    </button>
  );

  return (
    <>
      <SettingsHeader tab="document-types" count={loading && !items.length ? undefined : items.length} actions={add} />
      <Card flush aria-label="Loại tài liệu">
        <FilterBar
          active={filtered}
          onReset={() => {
            setSearch('');
            setStatus('all');
          }}
        >
          <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo mã, tên loại…" aria-label="Tìm loại tài liệu" />
          <ChipGroup<StatusFilter>
            aria-label="Lọc theo trạng thái"
            value={status}
            onChange={setStatus}
            options={[
              { value: 'all', label: 'Tất cả', count: items.length },
              { value: 'active', label: 'Đang dùng', count: activeCount },
              { value: 'inactive', label: 'Đã tắt', count: items.length - activeCount },
            ]}
          />
        </FilterBar>
        <DataTable<CrmDocumentType>
          tableId="crm.settings.document-types"
          aria-label="Bảng loại tài liệu"
          rowKey="id"
          columns={columns}
          rows={rows}
          loading={loading}
          error={error}
          onRetry={reload}
          clientSort
          noun="loại tài liệu"
          onRowClick={(row) => setEditing(row)}
          empty={
            filtered
              ? { title: 'Không có loại tài liệu phù hợp bộ lọc', description: 'Thử bỏ bớt điều kiện lọc.' }
              : { title: 'Chưa có loại tài liệu nào', description: 'Thêm loại để phân loại tài liệu khi tải lên.', icon: <FolderCog size={22} />, action: add }
          }
        />
      </Card>
      {editing ? (
        <DocumentTypeDialog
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

function DocumentTypeDialog({ row, onClose, onSaved }: { row?: CrmDocumentType; onClose: () => void; onSaved: () => void }) {
  const form = useFormState({
    code: row?.code ?? '',
    name: row?.name ?? '',
    description: row?.description ?? '',
    sortOrder: row ? String(row.sortOrder) : '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const { values } = form;

  async function submit() {
    const invalid = documentTypeFormError({ code: row ? undefined : values.code, name: values.name, sortOrder: values.sortOrder });
    if (invalid) return setError(invalid);
    setSubmitting(true);
    setError(undefined);
    const order = values.sortOrder.trim() === '' ? undefined : Number(values.sortOrder);
    try {
      if (row) await updateDocumentType(row.id, { name: values.name.trim(), description: values.description.trim() || null, sortOrder: order });
      else
        await createDocumentType({
          code: normalizeDocumentTypeCode(values.code),
          name: values.name.trim(),
          description: values.description.trim() || null,
          sortOrder: order,
        });
      toast.success('Đã lưu loại tài liệu.');
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được loại tài liệu.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title={row ? 'Sửa loại tài liệu' : 'Thêm loại tài liệu'}
      subtitle={row ? `Mã ${row.code}` : undefined}
      dirty={form.dirty}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection>
        <Field label="Mã loại" required hint={row ? 'Không đổi sau khi tạo' : 'Chữ hoa, số, gạch dưới, 2 đến 32 ký tự'}>
          <input
            className={styles.input}
            value={values.code}
            maxLength={32}
            disabled={Boolean(row)}
            onChange={(event) => form.set('code', event.target.value.toUpperCase())}
          />
        </Field>
        <Field label="Tên loại" required>
          <input className={styles.input} value={values.name} maxLength={200} onChange={(event) => form.set('name', event.target.value)} />
        </Field>
        <Field label="Thứ tự hiển thị" hint="Số nhỏ đứng trước">
          <VnNumberInput className={styles.input} maxDecimals={0} maxLength={7} value={values.sortOrder} onChange={(value) => form.set('sortOrder', value)} />
        </Field>
        <Field label="Mô tả" wide>
          <textarea className={styles.textarea} rows={3} value={values.description} maxLength={1000} onChange={(event) => form.set('description', event.target.value)} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}
