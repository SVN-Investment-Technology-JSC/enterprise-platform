'use client';

import type { CalendarRoom } from '@enterprise-platform/contracts-calendar';
import { Popconfirm, VnNumberInput } from '@enterprise-platform/shared-ui';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { DataGrid, type GridColumn } from './data-grid';
import { Dialog } from './dialog';
import { Chip, Field, Notice } from './fields';
import { ColorInput, EditorFooter, Swatch, useSettingsAction, type SettingsTabProps } from './settings-common';
import styles from './settings.module.css';
import ui from './calendar-ui.module.css';

interface Draft {
  readonly id?: string;
  readonly name: string;
  readonly location: string;
  readonly capacity: string;
  readonly equipment: readonly string[];
  readonly color: string;
  readonly active: boolean;
  readonly sortOrder: string;
  readonly note: string;
}

const draftOf = (room: CalendarRoom): Draft => ({
  id: room.id,
  name: room.name,
  location: room.location ?? '',
  capacity: room.capacity === null ? '' : String(room.capacity),
  equipment: room.equipment,
  color: room.color,
  active: room.active,
  sortOrder: String(room.sortOrder),
  note: room.note ?? '',
});

function RoomEditor({ draft, busy, onSave, onClose }: { readonly draft: Draft; readonly busy: boolean; readonly onSave: (draft: Draft) => void; readonly onClose: () => void }) {
  const [value, setValue] = useState(draft);
  const [gear, setGear] = useState('');
  const dirty = JSON.stringify(value) !== JSON.stringify(draft) || gear.trim() !== '';
  const addGear = () => {
    const text = gear.trim();
    if (text && !value.equipment.includes(text)) setValue({ ...value, equipment: [...value.equipment, text] });
    setGear('');
  };
  return (
    <Dialog title={draft.id ? 'Sửa phòng họp' : 'Thêm phòng họp'} dirty={dirty} busy={busy} onClose={onClose} footer={<EditorFooter busy={busy} canSave={Boolean(value.name.trim())} onSave={() => onSave(gear.trim() ? { ...value, equipment: [...value.equipment, gear.trim()] } : value)} />}>
      <div className={styles.editor}>
        <Field label="Tên phòng họp" required>
          {(id) => <input id={id} className={ui.input} value={value.name} maxLength={80} autoFocus onChange={(event) => setValue({ ...value, name: event.target.value })} />}
        </Field>
        <div className={styles.grid2}>
          <Field label="Vị trí">{(id) => <input id={id} className={ui.input} value={value.location} maxLength={120} placeholder="Tầng 3, toà A" onChange={(event) => setValue({ ...value, location: event.target.value })} />}</Field>
          <Field label="Sức chứa (người)">{(id) => <VnNumberInput id={id} className={ui.input} value={value.capacity} maxDecimals={0} onChange={(capacity) => setValue({ ...value, capacity })} />}</Field>
        </div>
        <Field label="Thiết bị có sẵn" hint="Gõ tên thiết bị rồi nhấn Enter.">
          {(id) => (
            <div className={styles.gearBox}>
              <input
                id={id}
                className={ui.input}
                value={gear}
                placeholder="Máy chiếu, TV, hội nghị truyền hình..."
                onChange={(event) => setGear(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    addGear();
                  }
                }}
              />
              <div className={styles.chipRow}>
                {value.equipment.map((item) => (
                  <Chip key={item} label={item} onRemove={() => setValue({ ...value, equipment: value.equipment.filter((entry) => entry !== item) })} />
                ))}
              </div>
            </div>
          )}
        </Field>
        <div className={styles.grid2}>
          <Field label="Màu">{() => <ColorInput label="Màu phòng họp" value={value.color} onChange={(color) => setValue({ ...value, color })} />}</Field>
          <Field label="Thứ tự hiển thị">{(id) => <VnNumberInput id={id} className={ui.input} value={value.sortOrder} maxDecimals={0} onChange={(sortOrder) => setValue({ ...value, sortOrder })} />}</Field>
        </div>
        <Field label="Ghi chú">{(id) => <textarea id={id} className={ui.textarea} rows={3} maxLength={500} value={value.note} onChange={(event) => setValue({ ...value, note: event.target.value })} />}</Field>
        <label className={ui.checkRow}>
          <input type="checkbox" checked={!value.active} onChange={(event) => setValue({ ...value, active: !event.target.checked })} />
          <span>Ẩn phòng này (không cho đặt mới)</span>
        </label>
      </div>
    </Dialog>
  );
}

/** Cài đặt > Phòng họp: tên, vị trí, sức chứa, thiết bị, màu, ẩn. */
export function SettingsRooms({ api, settings, reload }: SettingsTabProps) {
  const { busy, error, run } = useSettingsAction(reload);
  const [editing, setEditing] = useState<Draft | null>(null);
  const save = async (draft: Draft) => {
    const ok = await run(() =>
      api.saveRoom({
        id: draft.id,
        name: draft.name.trim(),
        location: draft.location.trim() || null,
        capacity: draft.capacity ? Number(draft.capacity) : null,
        equipment: draft.equipment,
        color: draft.color,
        active: draft.active,
        sortOrder: Number(draft.sortOrder) || 0,
        note: draft.note.trim() || null,
      }),
    );
    if (ok) setEditing(null);
  };
  const columns: GridColumn<CalendarRoom>[] = [
    { key: 'name', header: 'Tên phòng', width: 190, sortValue: (row) => row.name, render: (row) => <Swatch color={row.color}>{row.name}</Swatch> },
    { key: 'location', header: 'Vị trí', width: 150, sortValue: (row) => row.location, render: (row) => row.location ?? '' },
    { key: 'capacity', header: 'Sức chứa', width: 100, sortValue: (row) => row.capacity, render: (row) => row.capacity ?? '' },
    { key: 'equipment', header: 'Thiết bị', width: 220, sortValue: (row) => row.equipment.join(', '), render: (row) => row.equipment.join(', ') },
    {
      key: 'active',
      header: 'Hiển thị',
      width: 100,
      sortValue: (row) => row.active,
      render: (row) => (
        <input type="checkbox" aria-label={`Hiển thị ${row.name}`} checked={row.active} disabled={busy} onChange={() => run(() => api.saveRoom({ ...draftToRequest(row), active: !row.active }))} />
      ),
    },
    { key: 'sortOrder', header: 'Thứ tự', width: 90, sortValue: (row) => row.sortOrder, render: (row) => row.sortOrder },
    {
      key: 'actions',
      header: 'Thao tác',
      width: 150,
      render: (row) => (
        <span className={styles.rowActions}>
          <button type="button" className={ui.btnGhostSm} onClick={() => setEditing(draftOf(row))}>
            Sửa
          </button>
          <Popconfirm title="Xoá phòng họp này?" description="Phòng đã có lịch đặt nên ẩn thay vì xoá." okText="Xoá" cancelText="Huỷ" onConfirm={async () => void (await run(() => api.deleteRoom(row.id)))}>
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
        <p className={ui.mutedText}>Phòng họp hiện ở tab "Phòng họp" và trong ô chọn phòng khi tạo lịch.</p>
        <button type="button" className={ui.btnPrimary} onClick={() => setEditing({ name: '', location: '', capacity: '', equipment: [], color: '#0ea5e9', active: true, sortOrder: String((Math.max(0, ...settings.rooms.map((room) => room.sortOrder)) || 0) + 1), note: '' })}>
          <Plus size={16} aria-hidden /> Thêm phòng họp
        </button>
      </div>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <DataGrid label="Phòng họp" columns={columns} rows={settings.rooms} rowKey={(row) => row.id} empty="Chưa có phòng họp nào." />
      {editing ? <RoomEditor draft={editing} busy={busy} onSave={save} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function draftToRequest(room: CalendarRoom) {
  return { id: room.id, name: room.name, location: room.location, capacity: room.capacity, equipment: room.equipment, color: room.color, sortOrder: room.sortOrder, note: room.note };
}
