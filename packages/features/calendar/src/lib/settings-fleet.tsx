'use client';

import type { CalendarDriver, CalendarFleet, CalendarVehicle } from '@enterprise-platform/contracts-calendar';
import { Popconfirm, SearchableSelect, VnNumberInput } from '@enterprise-platform/shared-ui';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { CalendarApi } from './calendar-api';
import type { CalendarPerson } from '@enterprise-platform/contracts-calendar';
import { DataGrid, type GridColumn } from './data-grid';
import { Dialog } from './dialog';
import { Field, Notice } from './fields';
import { ColorInput, EditorFooter, Swatch, useSettingsAction } from './settings-common';
import styles from './settings.module.css';
import ui from './calendar-ui.module.css';

interface VehicleDraft {
  readonly id?: string;
  readonly plateNo: string;
  readonly name: string;
  readonly seats: string;
  readonly color: string;
  readonly active: boolean;
  readonly sortOrder: string;
  readonly note: string;
}

interface DriverDraft {
  readonly id?: string;
  readonly userId: string;
  readonly name: string;
  readonly phone: string;
  readonly licenseNo: string;
  readonly active: boolean;
  readonly sortOrder: string;
  readonly note: string;
}

const vehicleDraft = (vehicle: CalendarVehicle): VehicleDraft => ({
  id: vehicle.id,
  plateNo: vehicle.plateNo,
  name: vehicle.name,
  seats: String(vehicle.seats),
  color: vehicle.color,
  active: vehicle.active,
  sortOrder: String(vehicle.sortOrder),
  note: vehicle.note ?? '',
});

const driverDraft = (driver: CalendarDriver): DriverDraft => ({
  id: driver.id,
  userId: driver.userId ?? '',
  name: driver.name,
  phone: driver.phone ?? '',
  licenseNo: driver.licenseNo ?? '',
  active: driver.active,
  sortOrder: String(driver.sortOrder),
  note: driver.note ?? '',
});

function VehicleEditor({ draft, busy, onSave, onClose }: { readonly draft: VehicleDraft; readonly busy: boolean; readonly onSave: (draft: VehicleDraft) => void; readonly onClose: () => void }) {
  const [value, setValue] = useState(draft);
  const dirty = JSON.stringify(value) !== JSON.stringify(draft);
  return (
    <Dialog title={draft.id ? 'Sửa xe' : 'Thêm xe'} dirty={dirty} busy={busy} onClose={onClose} footer={<EditorFooter busy={busy} canSave={Boolean(value.plateNo.trim() && value.name.trim())} onSave={() => onSave(value)} />}>
      <div className={styles.editor}>
        <div className={styles.grid2}>
          <Field label="Biển số" required>
            {(id) => <input id={id} className={ui.input} value={value.plateNo} maxLength={30} autoFocus onChange={(event) => setValue({ ...value, plateNo: event.target.value })} />}
          </Field>
          <Field label="Số chỗ">{(id) => <VnNumberInput id={id} className={ui.input} value={value.seats} maxDecimals={0} onChange={(seats) => setValue({ ...value, seats })} />}</Field>
        </div>
        <Field label="Tên xe" required>
          {(id) => <input id={id} className={ui.input} value={value.name} maxLength={120} placeholder="Toyota Innova" onChange={(event) => setValue({ ...value, name: event.target.value })} />}
        </Field>
        <div className={styles.grid2}>
          <Field label="Màu">{() => <ColorInput label="Màu xe" value={value.color} onChange={(color) => setValue({ ...value, color })} />}</Field>
          <Field label="Thứ tự hiển thị">{(id) => <VnNumberInput id={id} className={ui.input} value={value.sortOrder} maxDecimals={0} onChange={(sortOrder) => setValue({ ...value, sortOrder })} />}</Field>
        </div>
        <Field label="Ghi chú">{(id) => <textarea id={id} className={ui.textarea} rows={3} maxLength={500} value={value.note} onChange={(event) => setValue({ ...value, note: event.target.value })} />}</Field>
        <label className={ui.checkRow}>
          <input type="checkbox" checked={!value.active} onChange={(event) => setValue({ ...value, active: !event.target.checked })} />
          <span>Ngừng sử dụng xe này (không cho điều mới)</span>
        </label>
      </div>
    </Dialog>
  );
}

function DriverEditor({
  draft,
  people,
  busy,
  onSave,
  onClose,
}: {
  readonly draft: DriverDraft;
  readonly people: readonly CalendarPerson[];
  readonly busy: boolean;
  readonly onSave: (draft: DriverDraft) => void;
  readonly onClose: () => void;
}) {
  const [value, setValue] = useState(draft);
  const dirty = JSON.stringify(value) !== JSON.stringify(draft);
  return (
    <Dialog title={draft.id ? 'Sửa tài xế' : 'Thêm tài xế'} dirty={dirty} busy={busy} onClose={onClose} footer={<EditorFooter busy={busy} canSave={Boolean(value.userId || value.name.trim())} onSave={() => onSave(value)} />}>
      <div className={styles.editor}>
        <Field label="Nhân viên" hint="Chọn nếu tài xế là nhân viên của công ty (tên lấy theo hồ sơ). Để trống nếu là người ngoài.">
          {() => (
            <SearchableSelect
              options={people.map((person) => ({ value: person.userId, label: person.name }))}
              value={value.userId}
              placeholder="Không phải nhân viên"
              searchPlaceholder="Tìm nhân viên"
              emptyText="Không có ai"
              clearable
              onChange={(userId) => setValue({ ...value, userId })}
            />
          )}
        </Field>
        {value.userId ? null : (
          <Field label="Tên tài xế" required>
            {(id) => <input id={id} className={ui.input} value={value.name} maxLength={120} onChange={(event) => setValue({ ...value, name: event.target.value })} />}
          </Field>
        )}
        <div className={styles.grid2}>
          <Field label="Số điện thoại">{(id) => <input id={id} className={ui.input} value={value.phone} maxLength={30} inputMode="tel" onChange={(event) => setValue({ ...value, phone: event.target.value })} />}</Field>
          <Field label="Số bằng lái">{(id) => <input id={id} className={ui.input} value={value.licenseNo} maxLength={50} onChange={(event) => setValue({ ...value, licenseNo: event.target.value })} />}</Field>
        </div>
        <Field label="Thứ tự hiển thị">{(id) => <VnNumberInput id={id} className={ui.input} value={value.sortOrder} maxDecimals={0} onChange={(sortOrder) => setValue({ ...value, sortOrder })} />}</Field>
        <Field label="Ghi chú">{(id) => <textarea id={id} className={ui.textarea} rows={3} maxLength={500} value={value.note} onChange={(event) => setValue({ ...value, note: event.target.value })} />}</Field>
        <label className={ui.checkRow}>
          <input type="checkbox" checked={!value.active} onChange={(event) => setValue({ ...value, active: !event.target.checked })} />
          <span>Ngừng làm việc (không cho điều mới)</span>
        </label>
      </div>
    </Dialog>
  );
}

/** Cài đặt > Xe và tài xế: khai báo xe (biển số, chỗ ngồi, màu) và tài xế (nhân viên hoặc người ngoài). */
export function SettingsFleet({ api, people, onChanged }: { readonly api: CalendarApi; readonly people: readonly CalendarPerson[]; readonly onChanged?: () => void }) {
  const [fleet, setFleet] = useState<CalendarFleet>({ vehicles: [], drivers: [] });
  const [loadError, setLoadError] = useState('');
  const load = useCallback(async () => {
    try {
      setFleet(await api.fleet());
      setLoadError('');
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Không tải được danh sách xe và tài xế.');
    }
  }, [api]);
  useEffect(() => {
    void load();
  }, [load]);
  const reload = useCallback(async () => {
    await load();
    onChanged?.();
  }, [load, onChanged]);
  const { busy, error, run } = useSettingsAction(reload);
  const [vehicle, setVehicle] = useState<VehicleDraft | null>(null);
  const [driver, setDriver] = useState<DriverDraft | null>(null);

  const saveVehicle = async (draft: VehicleDraft) => {
    const ok = await run(() =>
      api.saveVehicle({
        id: draft.id,
        plateNo: draft.plateNo.trim(),
        name: draft.name.trim(),
        seats: Number(draft.seats) || 4,
        color: draft.color,
        active: draft.active,
        sortOrder: Number(draft.sortOrder) || 0,
        note: draft.note.trim() || null,
      }),
    );
    if (ok) setVehicle(null);
  };
  const saveDriver = async (draft: DriverDraft) => {
    const ok = await run(() =>
      api.saveDriver({
        id: draft.id,
        userId: draft.userId || null,
        name: draft.userId ? undefined : draft.name.trim(),
        phone: draft.phone.trim() || null,
        licenseNo: draft.licenseNo.trim() || null,
        active: draft.active,
        sortOrder: Number(draft.sortOrder) || 0,
        note: draft.note.trim() || null,
      }),
    );
    if (ok) setDriver(null);
  };

  const vehicleColumns: GridColumn<CalendarVehicle>[] = [
    { key: 'plate', header: 'Biển số', width: 150, sortValue: (row) => row.plateNo, render: (row) => <Swatch color={row.color}>{row.plateNo}</Swatch> },
    { key: 'name', header: 'Tên xe', width: 200, sortValue: (row) => row.name, render: (row) => row.name },
    { key: 'seats', header: 'Số chỗ', width: 90, sortValue: (row) => row.seats, render: (row) => row.seats },
    { key: 'active', header: 'Đang dùng', width: 100, sortValue: (row) => row.active, render: (row) => (row.active ? 'Có' : 'Ngừng') },
    {
      key: 'actions',
      header: 'Thao tác',
      width: 150,
      render: (row) => (
        <span className={styles.rowActions}>
          <button type="button" className={ui.btnGhostSm} onClick={() => setVehicle(vehicleDraft(row))}>
            Sửa
          </button>
          <Popconfirm title="Xoá xe này?" description="Xe đã có lịch điều thì chỉ ngừng sử dụng để giữ lịch sử." okText="Xoá" cancelText="Huỷ" onConfirm={async () => void (await run(() => api.deleteVehicle(row.id)))}>
            <button type="button" className={ui.btnDangerSm}>
              Xoá
            </button>
          </Popconfirm>
        </span>
      ),
    },
  ];
  const driverColumns: GridColumn<CalendarDriver>[] = [
    { key: 'name', header: 'Tài xế', width: 200, sortValue: (row) => row.name, render: (row) => row.name },
    { key: 'kind', header: 'Loại', width: 120, sortValue: (row) => Boolean(row.userId), render: (row) => (row.userId ? 'Nhân viên' : 'Người ngoài') },
    { key: 'phone', header: 'Điện thoại', width: 130, sortValue: (row) => row.phone, render: (row) => row.phone ?? '' },
    { key: 'license', header: 'Bằng lái', width: 130, sortValue: (row) => row.licenseNo, render: (row) => row.licenseNo ?? '' },
    { key: 'active', header: 'Đang làm', width: 100, sortValue: (row) => row.active, render: (row) => (row.active ? 'Có' : 'Ngừng') },
    {
      key: 'actions',
      header: 'Thao tác',
      width: 150,
      render: (row) => (
        <span className={styles.rowActions}>
          <button type="button" className={ui.btnGhostSm} onClick={() => setDriver(driverDraft(row))}>
            Sửa
          </button>
          <Popconfirm title="Xoá tài xế này?" description="Tài xế đã có lịch điều thì chỉ ngừng làm việc để giữ lịch sử." okText="Xoá" cancelText="Huỷ" onConfirm={async () => void (await run(() => api.deleteDriver(row.id)))}>
            <button type="button" className={ui.btnDangerSm}>
              Xoá
            </button>
          </Popconfirm>
        </span>
      ),
    },
  ];
  const nextOrder = (rows: readonly { readonly sortOrder: number }[]) => String((Math.max(0, ...rows.map((row) => row.sortOrder)) || 0) + 1);

  return (
    <div className={styles.tab}>
      {loadError ? <Notice kind="error">{loadError}</Notice> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className={styles.tabHead}>
        <p className={ui.mutedText}>Xe hiện ở tab "Điều xe" và trong ô chọn xe khi điều xe.</p>
        <button type="button" className={ui.btnPrimary} onClick={() => setVehicle({ plateNo: '', name: '', seats: '4', color: '#0ea5e9', active: true, sortOrder: nextOrder(fleet.vehicles), note: '' })}>
          <Plus size={16} aria-hidden /> Thêm xe
        </button>
      </div>
      <DataGrid label="Xe" columns={vehicleColumns} rows={fleet.vehicles} rowKey={(row) => row.id} empty="Chưa có xe nào." />
      <div className={styles.tabHead}>
        <p className={ui.mutedText}>Tài xế là nhân viên của công ty hoặc người ngoài (thuê ngoài).</p>
        <button type="button" className={ui.btnPrimary} onClick={() => setDriver({ userId: '', name: '', phone: '', licenseNo: '', active: true, sortOrder: nextOrder(fleet.drivers), note: '' })}>
          <Plus size={16} aria-hidden /> Thêm tài xế
        </button>
      </div>
      <DataGrid label="Tài xế" columns={driverColumns} rows={fleet.drivers} rowKey={(row) => row.id} empty="Chưa có tài xế nào." />
      {vehicle ? <VehicleEditor draft={vehicle} busy={busy} onSave={saveVehicle} onClose={() => setVehicle(null)} /> : null}
      {driver ? <DriverEditor draft={driver} people={people} busy={busy} onSave={saveDriver} onClose={() => setDriver(null)} /> : null}
    </div>
  );
}
