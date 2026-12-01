'use client';

import type { CalendarTool } from '@enterprise-platform/contracts-calendar';
import { Popconfirm, VnNumberInput } from '@enterprise-platform/shared-ui';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { DataGrid, type GridColumn } from './data-grid';
import { Dialog } from './dialog';
import { Field, Notice } from './fields';
import { EditorFooter, useSettingsAction, type SettingsTabProps } from './settings-common';
import styles from './settings.module.css';
import ui from './calendar-ui.module.css';

interface Draft {
  readonly id?: string;
  readonly name: string;
  readonly active: boolean;
  readonly sortOrder: string;
}

function ToolEditor({ draft, busy, onSave, onClose }: { readonly draft: Draft; readonly busy: boolean; readonly onSave: (draft: Draft) => void; readonly onClose: () => void }) {
  const [value, setValue] = useState(draft);
  const dirty = JSON.stringify(value) !== JSON.stringify(draft);
  return (
    <Dialog title={draft.id ? 'Sửa công cụ hỗ trợ' : 'Thêm công cụ hỗ trợ'} size="sm" dirty={dirty} busy={busy} onClose={onClose} footer={<EditorFooter busy={busy} canSave={Boolean(value.name.trim())} onSave={() => onSave(value)} />}>
      <div className={styles.editor}>
        <Field label="Tên công cụ" required>
          {(id) => <input id={id} className={ui.input} value={value.name} maxLength={80} autoFocus placeholder="Máy chiếu, micro, bảng trắng..." onChange={(event) => setValue({ ...value, name: event.target.value })} />}
        </Field>
        <Field label="Thứ tự hiển thị">{(id) => <VnNumberInput id={id} className={ui.input} value={value.sortOrder} maxDecimals={0} onChange={(sortOrder) => setValue({ ...value, sortOrder })} />}</Field>
        <label className={ui.checkRow}>
          <input type="checkbox" checked={value.active} onChange={(event) => setValue({ ...value, active: event.target.checked })} />
          <span>Hiển thị khi tạo lịch</span>
        </label>
      </div>
    </Dialog>
  );
}

/** Cài đặt > Công cụ hỗ trợ (micro, máy chiếu...). */
export function SettingsTools({ api, settings, reload }: SettingsTabProps) {
  const { busy, error, run } = useSettingsAction(reload);
  const [editing, setEditing] = useState<Draft | null>(null);
  const save = async (draft: Draft) => {
    const ok = await run(() => api.saveTool({ id: draft.id, name: draft.name.trim(), active: draft.active, sortOrder: Number(draft.sortOrder) || 0 }));
    if (ok) setEditing(null);
  };
  const columns: GridColumn<CalendarTool>[] = [
    { key: 'name', header: 'Tên', width: 260, sortValue: (row) => row.name, render: (row) => row.name },
    {
      key: 'active',
      header: 'Hiển thị',
      width: 100,
      sortValue: (row) => row.active,
      render: (row) => (
        <input type="checkbox" aria-label={`Hiển thị ${row.name}`} checked={row.active} disabled={busy} onChange={() => run(() => api.saveTool({ id: row.id, name: row.name, active: !row.active, sortOrder: row.sortOrder }))} />
      ),
    },
    { key: 'sortOrder', header: 'Thứ tự', width: 90, sortValue: (row) => row.sortOrder, render: (row) => row.sortOrder },
    {
      key: 'actions',
      header: 'Thao tác',
      width: 150,
      render: (row) => (
        <span className={styles.rowActions}>
          <button type="button" className={ui.btnGhostSm} onClick={() => setEditing({ id: row.id, name: row.name, active: row.active, sortOrder: String(row.sortOrder) })}>
            Sửa
          </button>
          <Popconfirm title="Xoá công cụ này?" okText="Xoá" cancelText="Huỷ" onConfirm={async () => void (await run(() => api.deleteTool(row.id)))}>
            <button type="button" className={ui.btnDangerSm}>
              Xoá
            </button>
          </Popconfirm>
        </span>
      ),
    },
  ];
  return (
    <div className={styles.tab}>
      <div className={styles.tabHead}>
        <p className={ui.mutedText}>Công cụ hỗ trợ người tạo lịch chọn kèm theo cuộc họp.</p>
        <button type="button" className={ui.btnPrimary} onClick={() => setEditing({ name: '', active: true, sortOrder: String((Math.max(0, ...settings.tools.map((tool) => tool.sortOrder)) || 0) + 1) })}>
          <Plus size={16} aria-hidden /> Thêm công cụ
        </button>
      </div>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <DataGrid label="Công cụ hỗ trợ" columns={columns} rows={settings.tools} rowKey={(row) => row.id} empty="Chưa có công cụ nào." />
      {editing ? <ToolEditor draft={editing} busy={busy} onSave={save} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}
