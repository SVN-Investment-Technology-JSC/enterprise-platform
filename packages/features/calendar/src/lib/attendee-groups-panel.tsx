'use client';

import type { CalendarAttendeeGroup } from '@enterprise-platform/contracts-calendar';
import { Popconfirm } from '@enterprise-platform/shared-ui';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { CalendarApi } from './calendar-api';
import styles from './people-picker.module.css';

/**
 * Tab "Nhóm người dùng": nhóm người lưu sẵn của cá nhân. Chọn nhóm là thêm mọi thành viên vào lựa chọn; lưu nhóm mới từ lựa
 * chọn hiện tại; sửa tên (và tuỳ chọn cập nhật thành viên theo lựa chọn hiện tại); xoá.
 */
export function AttendeeGroupsPanel({
  api,
  groups,
  selected,
  onGroupsChange,
  onPick,
}: {
  readonly api: CalendarApi;
  readonly groups: readonly CalendarAttendeeGroup[];
  readonly selected: readonly string[];
  readonly onGroupsChange: (next: CalendarAttendeeGroup[]) => void;
  readonly onPick: (userIds: readonly string[]) => void;
}) {
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ readonly id: string; readonly name: string; readonly replaceMembers: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được nhóm.');
    } finally {
      setBusy(false);
    }
  };

  const create = () =>
    run(async () => {
      const saved = await api.saveAttendeeGroup({ name: name.trim(), userIds: [...selected] });
      onGroupsChange([...groups, saved]);
      setName('');
    });

  const saveEdit = () =>
    run(async () => {
      if (!editing) return;
      const current = groups.find((group) => group.id === editing.id);
      if (!current) return;
      const saved = await api.saveAttendeeGroup({ id: current.id, name: editing.name.trim(), userIds: editing.replaceMembers ? [...selected] : [...current.userIds] });
      onGroupsChange(groups.map((group) => (group.id === saved.id ? saved : group)));
      setEditing(null);
    });

  const remove = (group: CalendarAttendeeGroup) =>
    run(async () => {
      await api.deleteAttendeeGroup(group.id);
      onGroupsChange(groups.filter((entry) => entry.id !== group.id));
    });

  return (
    <div className={styles.groupsWrap}>
      <div className={styles.treeScroll}>
        {groups.length === 0 ? <p className={styles.empty}>Chưa có nhóm nào. Chọn người rồi lưu thành nhóm ở bên dưới.</p> : null}
        {groups.map((group) =>
          editing?.id === group.id ? (
            <div key={group.id} className={styles.groupEdit}>
              <input value={editing.name} onChange={(event) => setEditing({ ...editing, name: event.target.value })} aria-label="Tên nhóm" maxLength={80} />
              <label className={styles.inlineCheck}>
                <input type="checkbox" checked={editing.replaceMembers} onChange={(event) => setEditing({ ...editing, replaceMembers: event.target.checked })} />
                Cập nhật thành viên theo lựa chọn hiện tại ({selected.length} người)
              </label>
              <div className={styles.groupActions}>
                <button type="button" className={styles.smallGhost} onClick={() => setEditing(null)}>
                  Huỷ
                </button>
                <button type="button" className={styles.smallPrimary} disabled={busy || !editing.name.trim() || (editing.replaceMembers && selected.length === 0)} onClick={saveEdit}>
                  Lưu
                </button>
              </div>
            </div>
          ) : (
            <div key={group.id} className={styles.groupRow}>
              <button type="button" className={styles.groupPick} onClick={() => onPick(group.userIds)} title="Thêm cả nhóm vào lựa chọn">
                <strong>{group.name}</strong>
                <span className={styles.count}>{group.userIds.length} người</span>
              </button>
              <button type="button" className={styles.iconBtn} aria-label={`Sửa nhóm ${group.name}`} onClick={() => setEditing({ id: group.id, name: group.name, replaceMembers: false })}>
                <Pencil size={14} aria-hidden />
              </button>
              <Popconfirm title="Xoá nhóm này?" description="Chỉ xoá nhóm lưu sẵn, không ảnh hưởng các lịch đã tạo." okText="Xoá" cancelText="Huỷ" onConfirm={() => remove(group)}>
                <button type="button" className={styles.iconBtn} aria-label={`Xoá nhóm ${group.name}`}>
                  <Trash2 size={14} aria-hidden />
                </button>
              </Popconfirm>
            </div>
          ),
        )}
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <div className={styles.groupCreate}>
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder={`Tên nhóm mới (${selected.length} người đang chọn)`} aria-label="Tên nhóm mới" maxLength={80} />
        <button type="button" className={styles.smallPrimary} disabled={busy || !name.trim() || selected.length === 0} onClick={create}>
          <Plus size={14} aria-hidden /> Lưu nhóm
        </button>
      </div>
    </div>
  );
}
