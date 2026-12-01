'use client';

import type { CalendarEventType } from '@enterprise-platform/contracts-calendar';
import { Popconfirm, VnNumberInput } from '@enterprise-platform/shared-ui';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { DataGrid, type GridColumn } from './data-grid';
import { Dialog } from './dialog';
import { Field, Notice } from './fields';
import { ColorInput, EditorFooter, Swatch, useSettingsAction, type SettingsTabProps } from './settings-common';
import styles from './settings.module.css';
import ui from './calendar-ui.module.css';

interface Draft {
  readonly id?: string;
  readonly name: string;
  readonly color: string;
  readonly active: boolean;
  readonly sortOrder: string;
}

const emptyDraft = (settings: SettingsTabProps['settings']): Draft => ({
  name: '',
  color: '#2563eb',
  active: true,
  sortOrder: String((Math.max(0, ...settings.eventTypes.map((type) => type.sortOrder)) || 0) + 1),
});

function TypeEditor({ draft, builtin, busy, onSave, onClose }: { readonly draft: Draft; readonly builtin: boolean; readonly busy: boolean; readonly onSave: (draft: Draft) => void; readonly onClose: () => void }) {
  const [value, setValue] = useState(draft);
  const dirty = JSON.stringify(value) !== JSON.stringify(draft);
  return (
    <Dialog title={draft.id ? 'Sửa loại lịch' : 'Thêm loại lịch'} size="sm" dirty={dirty} busy={busy} onClose={onClose} footer={<EditorFooter busy={busy} canSave={Boolean(value.name.trim())} onSave={() => onSave(value)} />}>
      <div className={styles.editor}>
        <Field label="Tên loại lịch" required>
          {(id) => <input id={id} className={ui.input} value={value.name} maxLength={80} autoFocus onChange={(event) => setValue({ ...value, name: event.target.value })} />}
        </Field>
        <Field label="Màu">{() => <ColorInput label="Màu loại lịch" value={value.color} onChange={(color) => setValue({ ...value, color })} />}</Field>
        <Field label="Thứ tự hiển thị">{(id) => <VnNumberInput id={id} className={ui.input} value={value.sortOrder} maxDecimals={0} onChange={(sortOrder) => setValue({ ...value, sortOrder })} />}</Field>
        <label className={ui.checkRow}>
          <input type="checkbox" checked={value.active} disabled={builtin} onChange={(event) => setValue({ ...value, active: event.target.checked })} />
          <span>Hiển thị khi tạo lịch</span>
        </label>
      </div>
    </Dialog>
  );
}

/** Cài đặt > Loại lịch: tên, màu, bật/ẩn, thứ tự. Loại có sẵn chỉ đổi tên và màu, không xoá. */
export function SettingsEventTypes({ api, settings, reload }: SettingsTabProps) {
  const { busy, error, run } = useSettingsAction(reload);
  const [editing, setEditing] = useState<Draft | null>(null);
  const save = async (draft: Draft) => {
    const ok = await run(() => api.saveEventType({ id: draft.id, name: draft.name.trim(), color: draft.color, active: draft.active, sortOrder: Number(draft.sortOrder) || 0 }));
    if (ok) setEditing(null);
  };
  const toggle = (type: CalendarEventType) => run(() => api.saveEventType({ id: type.id, name: type.name, color: type.color, active: !type.active, sortOrder: type.sortOrder }));
  const columns: GridColumn<CalendarEventType>[] = [
    { key: 'name', header: 'Tên', width: 220, sortValue: (row) => row.name, render: (row) => <span>{row.name}{row.builtin ? <span className={styles.tag}>Có sẵn</span> : null}</span> },
    { key: 'color', header: 'Màu', width: 130, sortValue: (row) => row.color, render: (row) => <Swatch color={row.color}>{row.color}</Swatch> },
    { key: 'active', header: 'Hiển thị', width: 100, sortValue: (row) => row.active, render: (row) => <input type="checkbox" aria-label={`Hiển thị ${row.name}`} checked={row.active} disabled={busy || row.builtin} onChange={() => toggle(row)} /> },
    { key: 'sortOrder', header: 'Thứ tự', width: 90, sortValue: (row) => row.sortOrder, render: (row) => row.sortOrder },
    {
      key: 'actions',
      header: 'Thao tác',
      width: 150,
      render: (row) => (
        <span className={styles.rowActions}>
          <button type="button" className={ui.btnGhostSm} onClick={() => setEditing({ id: row.id, name: row.name, color: row.color, active: row.active, sortOrder: String(row.sortOrder) })}>
            Sửa
          </button>
          {row.builtin ? null : (
            <Popconfirm title="Xoá loại lịch này?" description="Các lịch đã tạo với loại này giữ nguyên nhưng không còn loại." okText="Xoá" cancelText="Huỷ" onConfirm={async () => void (await run(() => api.deleteEventType(row.id)))}>
              <button type="button" className={ui.btnDangerSm}>
                Xoá
              </button>
            </Popconfirm>
          )}
        </span>
      ),
    },
  ];
  return (
    <div className={styles.tab}>
      <div className={styles.tabHead}>
        <p className={ui.mutedText}>Loại lịch hiện trong ô "Loại lịch" khi tạo lịch và dùng để tô màu.</p>
        <button type="button" className={ui.btnPrimary} onClick={() => setEditing(emptyDraft(settings))}>
          <Plus size={16} aria-hidden /> Thêm loại lịch
        </button>
      </div>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <DataGrid label="Loại lịch" columns={columns} rows={settings.eventTypes} rowKey={(row) => row.id} empty="Chưa có loại lịch nào." />
      {editing ? <TypeEditor draft={editing} builtin={Boolean(editing.id && settings.eventTypes.find((type) => type.id === editing.id)?.builtin)} busy={busy} onSave={save} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}
