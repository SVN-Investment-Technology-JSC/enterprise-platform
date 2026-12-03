'use client';

import type { CalendarDispatch, CalendarDispatchProject, CalendarFleet, CalendarPerson, SaveCalendarDispatchRequest } from '@enterprise-platform/contracts-calendar';
import { Popconfirm, SearchableSelect, VnNumberInput } from '@enterprise-platform/shared-ui';
import { DatePickerInput, TimePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { CalendarApi } from './calendar-api';
import { Dialog, useDialogClose } from './dialog';
import { toIso, hhmmOfIso, ymdOfIso } from './date-utils';
import { Chip, Field, Notice } from './fields';
import { loadAllProjects, projectLabel } from './projects-api';
import { vehicleLabel } from './fleet-model';
import ui from './calendar-ui.module.css';
import styles from './event-form.module.css';

export interface DispatchDefaults {
  readonly startDate: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly vehicleId?: string;
}

interface Form {
  readonly vehicleId: string;
  readonly driverId: string;
  readonly startDate: string;
  readonly startTime: string;
  readonly endDate: string;
  readonly endTime: string;
  readonly destination: string;
  readonly purpose: string;
  readonly passengers: string;
  readonly requesterUserId: string;
  readonly projects: readonly CalendarDispatchProject[];
  readonly note: string;
}

function initialForm(dispatch: CalendarDispatch | null, defaults: DispatchDefaults): Form {
  if (dispatch) {
    return {
      vehicleId: dispatch.vehicleId,
      driverId: dispatch.driverId ?? '',
      startDate: ymdOfIso(dispatch.startAt),
      startTime: hhmmOfIso(dispatch.startAt),
      endDate: ymdOfIso(dispatch.endAt),
      endTime: hhmmOfIso(dispatch.endAt),
      destination: dispatch.destination ?? '',
      purpose: dispatch.purpose ?? '',
      passengers: dispatch.passengers === null ? '' : String(dispatch.passengers),
      requesterUserId: dispatch.requesterUserId ?? '',
      projects: dispatch.projects,
      note: dispatch.note ?? '',
    };
  }
  return {
    vehicleId: defaults.vehicleId ?? '',
    driverId: '',
    startDate: defaults.startDate,
    startTime: defaults.startTime,
    endDate: defaults.startDate,
    endTime: defaults.endTime,
    destination: '',
    purpose: '',
    passengers: '',
    requesterUserId: '',
    projects: [],
    note: '',
  };
}

/** Form → request, hoặc lỗi tiếng Việt đầu tiên. */
export function dispatchRequest(form: Form): { readonly request: SaveCalendarDispatchRequest } | { readonly error: string } {
  if (!form.vehicleId) return { error: 'Chọn xe.' };
  const startAt = toIso(form.startDate, form.startTime);
  const endAt = toIso(form.endDate, form.endTime);
  if (!startAt) return { error: 'Chọn ngày và giờ đi.' };
  if (!endAt) return { error: 'Chọn ngày và giờ về.' };
  if (new Date(endAt).getTime() <= new Date(startAt).getTime()) return { error: 'Giờ về phải sau giờ đi.' };
  return {
    request: {
      vehicleId: form.vehicleId,
      driverId: form.driverId || null,
      startAt,
      endAt,
      destination: form.destination.trim() || null,
      purpose: form.purpose.trim() || null,
      passengers: form.passengers === '' ? null : Number(form.passengers),
      requesterUserId: form.requesterUserId || null,
      projects: form.projects.map((project) => ({ id: project.id, code: project.code, name: project.name })),
      note: form.note.trim() || null,
    },
  };
}

function Footer({ busy, canSave, existing, onSave, onCancelDispatch }: { readonly busy: boolean; readonly canSave: boolean; readonly existing: boolean; readonly onSave: () => void; readonly onCancelDispatch: () => void }) {
  const requestClose = useDialogClose();
  return (
    <>
      {existing ? (
        <Popconfirm title="Huỷ lịch điều xe này?" description="Xe và tài xế được giải phóng cho giờ này." okText="Huỷ lịch" cancelText="Giữ lại" onConfirm={onCancelDispatch}>
          <button type="button" className={ui.btnDanger} disabled={busy}>
            Huỷ lịch điều xe
          </button>
        </Popconfirm>
      ) : null}
      <button type="button" className={ui.btnGhost} onClick={requestClose} disabled={busy}>
        Đóng
      </button>
      <button type="button" className={ui.btnPrimary} onClick={onSave} disabled={busy || !canSave}>
        {busy ? <Loader2 size={16} className={ui.spin} aria-hidden /> : null}
        Lưu
      </button>
    </>
  );
}

/**
 * Xếp, sửa hoặc huỷ một lịch điều xe. Xe và tài xế trùng giờ thì máy chủ trả lỗi (hiện nguyên văn trong hộp thoại); người
 * không có quyền điều xe chỉ xem được.
 */
export function DispatchDialog({
  api,
  fleet,
  people,
  dispatch,
  defaults,
  canDispatch,
  onSaved,
  onClose,
}: {
  readonly api: CalendarApi;
  readonly fleet: CalendarFleet;
  readonly people: readonly CalendarPerson[];
  readonly dispatch: CalendarDispatch | null;
  readonly defaults: DispatchDefaults;
  readonly canDispatch: boolean;
  readonly onSaved: (message: string) => void;
  readonly onClose: () => void;
}) {
  const initial = useMemo(() => initialForm(dispatch, defaults), [dispatch, defaults]);
  const [form, setForm] = useState<Form>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setError('');
    setForm((current) => ({ ...current, [key]: value }));
  };
  const readOnly = !canDispatch;
  // Toàn bộ dự án để chọn (nạp một lần khi mở form có quyền sửa); lỗi hoặc không có Workspace thì rỗng.
  const [allProjects, setAllProjects] = useState<readonly CalendarDispatchProject[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(!readOnly);
  useEffect(() => {
    if (readOnly) return undefined;
    let alive = true;
    void loadAllProjects().then((rows) => {
      if (!alive) return;
      setAllProjects(rows);
      setProjectsLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [readOnly]);
  const pickable = allProjects.filter((project) => !form.projects.some((chosen) => chosen.id === project.id));
  // Xe và tài xế đã ngừng dùng vẫn hiện nếu lịch cũ đang giữ chúng.
  const vehicles = fleet.vehicles.filter((vehicle) => vehicle.active || vehicle.id === form.vehicleId);
  const drivers = fleet.drivers.filter((driver) => driver.active || driver.id === form.driverId);

  const run = async (work: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError('');
    try {
      await work();
      onSaved(message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được. Vui lòng thử lại.');
      setBusy(false);
    }
  };

  const save = () => {
    const built = dispatchRequest(form);
    if ('error' in built) {
      setError(built.error);
      return;
    }
    void run(() => (dispatch ? api.updateDispatch(dispatch.id, built.request) : api.createDispatch(built.request)), dispatch ? 'Đã lưu lịch điều xe.' : 'Đã điều xe.');
  };

  return (
    <Dialog
      title={dispatch ? (readOnly ? 'Lịch điều xe' : 'Sửa lịch điều xe') : 'Điều xe'}
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      footer={
        readOnly ? undefined : (
          <Footer busy={busy} canSave existing={Boolean(dispatch)} onSave={save} onCancelDispatch={() => void run(() => api.cancelDispatch((dispatch as CalendarDispatch).id), 'Đã huỷ lịch điều xe.')} />
        )
      }
    >
      <div className={styles.tabPanel}>
        {error ? <Notice kind="error">{error}</Notice> : null}
        {readOnly ? <Notice>Bạn chỉ xem được lịch điều xe. Cần quyền "Điều xe" để xếp hoặc sửa.</Notice> : null}
        <Field label="Xe" required>
          {() => (
            <SearchableSelect
              options={vehicles.map((vehicle) => ({ value: vehicle.id, label: vehicleLabel(vehicle) }))}
              value={form.vehicleId}
              placeholder="Chọn xe"
              searchPlaceholder="Tìm biển số hoặc tên xe"
              emptyText="Chưa có xe nào"
              disabled={readOnly}
              onChange={(value) => set('vehicleId', value)}
            />
          )}
        </Field>
        <Field label="Tài xế" hint="Để trống nếu người đi tự lái.">
          {() => (
            <SearchableSelect
              options={drivers.map((driver) => ({ value: driver.id, label: driver.phone ? `${driver.name} (${driver.phone})` : driver.name }))}
              value={form.driverId}
              placeholder="Không có tài xế"
              searchPlaceholder="Tìm tài xế"
              emptyText="Chưa có tài xế nào"
              clearable
              disabled={readOnly}
              onChange={(value) => set('driverId', value)}
            />
          )}
        </Field>
        <div className={styles.timeGrid}>
          <Field label="Ngày đi" required>
            {(id) => <DatePickerInput id={id} height={38} allowClear={false} value={form.startDate} disabled={readOnly} onChange={(value) => set('startDate', value)} />}
          </Field>
          <Field label="Giờ đi" required>
            {() => <TimePickerInput height={38} allowTyping aria-label="Giờ đi" value={form.startTime} disabled={readOnly} onChange={(value) => set('startTime', value)} />}
          </Field>
          <Field label="Ngày về" required>
            {(id) => <DatePickerInput id={id} height={38} allowClear={false} value={form.endDate} min={form.startDate} disabled={readOnly} onChange={(value) => set('endDate', value)} />}
          </Field>
          <Field label="Giờ về" required>
            {() => <TimePickerInput height={38} allowTyping aria-label="Giờ về" value={form.endTime} disabled={readOnly} onChange={(value) => set('endTime', value)} />}
          </Field>
        </div>
        <Field label="Nơi đến">{(id) => <input id={id} className={ui.input} value={form.destination} maxLength={255} disabled={readOnly} onChange={(event) => set('destination', event.target.value)} />}</Field>
        <div className={styles.grid2}>
          <Field label="Người dùng xe">
            {() => (
              <SearchableSelect
                options={people.map((person) => ({ value: person.userId, label: person.name }))}
                value={form.requesterUserId}
                placeholder="Chọn người dùng xe"
                searchPlaceholder="Tìm người"
                emptyText="Không có ai"
                clearable
                disabled={readOnly}
                onChange={(value) => set('requesterUserId', value)}
              />
            )}
          </Field>
          <Field label="Số người đi">
            {(id) => <VnNumberInput id={id} className={ui.input} value={form.passengers} maxDecimals={0} disabled={readOnly} onChange={(value) => set('passengers', value)} />}
          </Field>
        </div>
        <Field label="Dự án" hint="Chọn một hoặc nhiều dự án (hiện toàn bộ dự án của công ty). Chỉ để ghi chú chuyến đi, không ràng buộc gì với dự án.">
          {() => (
            <div>
              {readOnly ? null : (
                <SearchableSelect
                  options={pickable.map((project) => ({ value: project.id, label: projectLabel(project) }))}
                  value=""
                  placeholder={projectsLoading ? 'Đang tải dự án...' : allProjects.length === 0 ? 'Không có dự án để chọn' : 'Thêm dự án'}
                  searchPlaceholder="Tìm mã hoặc tên dự án"
                  emptyText="Không còn dự án nào"
                  onChange={(value) => {
                    const project = allProjects.find((entry) => entry.id === value);
                    if (project) set('projects', [...form.projects, project]);
                  }}
                />
              )}
              <div className={styles.chipRow}>
                {form.projects.map((project) => (
                  <Chip key={project.id} label={projectLabel(project)} onRemove={readOnly ? undefined : () => set('projects', form.projects.filter((entry) => entry.id !== project.id))} />
                ))}
                {readOnly && form.projects.length === 0 ? <span className={ui.mutedText}>Không gắn dự án.</span> : null}
              </div>
            </div>
          )}
        </Field>
        <Field label="Mục đích">{(id) => <textarea id={id} className={ui.textarea} rows={2} maxLength={2000} value={form.purpose} disabled={readOnly} onChange={(event) => set('purpose', event.target.value)} />}</Field>
        <Field label="Ghi chú">{(id) => <textarea id={id} className={ui.textarea} rows={2} maxLength={2000} value={form.note} disabled={readOnly} onChange={(event) => set('note', event.target.value)} />}</Field>
        {dispatch ? <p className={ui.mutedText}>Xếp bởi {dispatch.createdByName || 'không rõ'}.</p> : null}
      </div>
    </Dialog>
  );
}
