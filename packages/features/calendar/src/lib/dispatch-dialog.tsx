'use client';

import type { CalendarDispatch, CalendarDispatchProject, CalendarFleet, CalendarPerson, SaveCalendarDispatchRequest } from '@enterprise-platform/contracts-calendar';
import { Popconfirm, SearchableSelect, TimeComboInput, VnNumberInput } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Loader2, Plus, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { CalendarApi } from './calendar-api';
import { Dialog, useDialogClose } from './dialog';
import { hhmmOfIso, ymdOfIso } from './date-utils';
import { nextPeriod, overlappingPair, overlaps, periodIso, splitAroundBusy, type Period, type PeriodIso } from './dispatch-periods';
import { Chip, Field, Notice, Tabs } from './fields';
import { DispatchHistoryList, useDispatchHistory } from './fleet-history';
import { loadAllProjects, projectLabel } from './projects-api';
import { conflictLabel, dispatchConflicts, vehicleLabel } from './fleet-model';
import ui from './calendar-ui.module.css';
import styles from './event-form.module.css';

export interface DispatchDefaults {
  readonly startDate: string;
  /** Ngày về mặc định; vắng là cùng ngày đi. */
  readonly endDate?: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly vehicleId?: string;
}

interface Form {
  readonly vehicleId: string;
  readonly driverId: string;
  /** Một hoặc nhiều khoảng thời gian (chỉ khi tạo mới mới thêm được nhiều khoảng). */
  readonly periods: readonly Period[];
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
      periods: [{ startDate: ymdOfIso(dispatch.startAt), startTime: hhmmOfIso(dispatch.startAt), endDate: ymdOfIso(dispatch.endAt), endTime: hhmmOfIso(dispatch.endAt) }],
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
    periods: [{ startDate: defaults.startDate, startTime: defaults.startTime, endDate: defaults.endDate ?? defaults.startDate, endTime: defaults.endTime }],
    destination: '',
    purpose: '',
    passengers: '',
    requesterUserId: '',
    projects: [],
    note: '',
  };
}

/**
 * Form → request, hoặc lỗi tiếng Việt đầu tiên. `request` mang khoảng thời gian đầu tiên (đủ để lưu một lịch), `periods` là tất
 * cả các khoảng (điều nhiều khoảng một lượt dùng `periods`).
 */
export function dispatchRequest(form: Form): { readonly request: SaveCalendarDispatchRequest; readonly periods: readonly PeriodIso[] } | { readonly error: string } {
  if (!form.vehicleId) return { error: 'Chọn xe.' };
  const periods: PeriodIso[] = [];
  for (const [index, period] of form.periods.entries()) {
    const label = form.periods.length > 1 ? `Khoảng ${index + 1}: ` : '';
    const iso = periodIso(period);
    if (iso) {
      periods.push(iso);
      continue;
    }
    if (!period.startDate || !period.startTime) return { error: `${label}Chọn ngày và giờ đi.` };
    if (!period.endDate || !period.endTime) return { error: `${label}Chọn ngày và giờ về.` };
    return { error: `${label}Giờ về phải sau giờ đi.` };
  }
  const pair = overlappingPair(form.periods);
  if (pair) return { error: `Khoảng ${pair[0] + 1} và khoảng ${pair[1] + 1} chồng nhau về thời gian.` };
  const first = periods[0] as PeriodIso;
  return {
    periods,
    request: {
      vehicleId: form.vehicleId,
      driverId: form.driverId || null,
      startAt: first.startAt,
      endAt: first.endAt,
      destination: form.destination.trim() || null,
      purpose: form.purpose.trim() || null,
      passengers: form.passengers === '' ? null : Number(form.passengers),
      requesterUserId: form.requesterUserId || null,
      projects: form.projects.map((project) => ({ id: project.id, code: project.code, name: project.name })),
      note: form.note.trim() || null,
    },
  };
}

function Footer({ busy, canSave, existing, reasonRequired, onSave, onCancelDispatch }: { readonly busy: boolean; readonly canSave: boolean; readonly existing: boolean; readonly reasonRequired: boolean; readonly onSave: () => void; readonly onCancelDispatch: (reason: string) => void }) {
  const requestClose = useDialogClose();
  return (
    <>
      {existing ? (
        <Popconfirm
          title="Huỷ lịch điều xe này?"
          description="Xe và tài xế được giải phóng cho giờ này. Việc huỷ được ghi vào lịch sử."
          okText="Huỷ lịch"
          cancelText="Giữ lại"
          reasonRequired={reasonRequired}
          reasonLabel="Lý do huỷ"
          reasonPlaceholder="Lý do huỷ chuyến (3 đến 500 ký tự)"
          onConfirm={(reason) => onCancelDispatch((reason ?? '').trim())}
        >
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
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dirty = JSON.stringify(form) !== JSON.stringify(initial) || reason !== '';
  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setError('');
    setForm((current) => ({ ...current, [key]: value }));
  };
  const readOnly = !canDispatch;
  const [tab, setTab] = useState<'detail' | 'history'>('detail');
  // Lịch sử điều chỉnh của chuyến đang xem (chuyến mới thì chưa có).
  const trail = useDispatchHistory(api, dispatch?.id ?? null);
  const reasonOn = Boolean(dispatch) && !readOnly && trail.history?.available === true;
  const reasonRequired = reasonOn && Boolean(trail.history?.requestId);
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
  // Lịch điều xe trong các khoảng giờ đang chọn: báo ngay xe hoặc tài xế bận, không đợi tới lúc lưu.
  const isoPeriods = useMemo(() => form.periods.map(periodIso), [form.periods]);
  const valid = useMemo(() => isoPeriods.filter((range): range is PeriodIso => range !== null), [isoPeriods]);
  const windowStart = valid.length > 0 ? valid.reduce((min, range) => (range.startAt < min ? range.startAt : min), (valid[0] as PeriodIso).startAt) : '';
  const windowEnd = valid.length > 0 ? valid.reduce((max, range) => (range.endAt > max ? range.endAt : max), (valid[0] as PeriodIso).endAt) : '';
  const [inWindow, setInWindow] = useState<readonly CalendarDispatch[]>([]);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (readOnly || !windowStart || !windowEnd) {
      setInWindow([]);
      return undefined;
    }
    let alive = true;
    setChecking(true);
    const timer = setTimeout(() => {
      api
        .dispatches(windowStart, windowEnd)
        .then((result) => alive && setInWindow(result.dispatches))
        // Không kiểm được thì thôi: máy chủ vẫn chặn trùng lịch khi lưu.
        .catch(() => alive && setInWindow([]))
        .finally(() => alive && setChecking(false));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [api, readOnly, windowStart, windowEnd]);
  const exceptId = dispatch?.id ?? null;
  // Trùng theo từng khoảng (chỉ tính lịch giao với đúng khoảng đó).
  const perPeriod = useMemo(
    () => isoPeriods.map((range) => dispatchConflicts(range ? inWindow.filter((item) => overlaps(item, range)) : [], form.vehicleId, form.driverId, exceptId)),
    [isoPeriods, inWindow, form.vehicleId, form.driverId, exceptId],
  );
  const anyConflict = perPeriod.some((entry) => entry.vehicle.length > 0 || entry.driver.length > 0);
  const busyVehicleIds = useMemo(() => new Set(perPeriod.flatMap((entry) => [...entry.busyVehicleIds])), [perPeriod]);
  const busyDriverIds = useMemo(() => new Set(perPeriod.flatMap((entry) => [...entry.busyDriverIds])), [perPeriod]);
  const plateOf = (id: string) => fleet.vehicles.find((vehicle) => vehicle.id === id)?.plateNo ?? 'Xe';
  const driverNameOf = (id: string) => fleet.drivers.find((entry) => entry.id === id)?.name ?? 'Tài xế';
  const editing = Boolean(dispatch);

  const setPeriod = (index: number, patch: Partial<Period>) => {
    setError('');
    setForm((current) => ({ ...current, periods: current.periods.map((period, at) => (at === index ? { ...period, ...patch } : period)) }));
  };
  const addPeriod = () => {
    setError('');
    setForm((current) => ({ ...current, periods: [...current.periods, nextPeriod(current.periods[current.periods.length - 1] as Period)] }));
  };
  const removePeriod = (index: number) => {
    setError('');
    setForm((current) => ({ ...current, periods: current.periods.filter((_, at) => at !== index) }));
  };
  /** Chia khoảng nhiều ngày thành các khoảng nhỏ bỏ ngày bận (xe và tài xế đang chọn). */
  const splitPeriod = (index: number) => {
    const entry = perPeriod[index];
    const period = form.periods[index];
    if (!entry || !period) return;
    const pieces = splitAroundBusy(period, [...entry.vehicle, ...entry.driver]);
    setError('');
    setForm((current) => ({ ...current, periods: [...current.periods.slice(0, index), ...pieces, ...current.periods.slice(index + 1)] }));
  };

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
    if (dispatch) {
      if (reasonRequired && reason.trim().length < 3) {
        setError('Nhập lý do điều chỉnh (3 đến 500 ký tự): chuyến này đã được duyệt từ đăng ký xe.');
        setTab('detail');
        return;
      }
      void run(() => api.updateDispatch(dispatch.id, { ...built.request, reason: reason.trim() || null }), 'Đã lưu lịch điều xe.');
    } else if (built.periods.length === 1) {
      void run(() => api.createDispatch(built.request), 'Đã điều xe.');
    } else {
      const { startAt: _start, endAt: _end, ...common } = built.request;
      void run(() => api.createDispatches({ ...common, periods: built.periods }), `Đã điều xe cho ${built.periods.length} khoảng thời gian.`);
    }
  };

  return (
    <Dialog
      title={dispatch ? (readOnly ? 'Lịch điều xe' : 'Sửa lịch điều xe') : 'Điều xe'}
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      footer={
        readOnly ? undefined : (
          <Footer busy={busy} canSave={!anyConflict && !checking} existing={editing} reasonRequired={reasonRequired} onSave={save} onCancelDispatch={(why) => void run(() => api.cancelDispatch((dispatch as CalendarDispatch).id, why || undefined), 'Đã huỷ lịch điều xe.')} />
        )
      }
    >
      {editing ? (
        <Tabs label="Phần của chuyến" value={tab} onChange={setTab} tabs={[{ id: 'detail', label: 'Chi tiết' }, { id: 'history', label: `Lịch sử${trail.history?.available && trail.history.entries.length > 0 ? ` (${trail.history.entries.length})` : ''}` }]} />
      ) : null}
      {editing && tab === 'history' ? (
        <div className={styles.tabPanel}>
          <DispatchHistoryList history={trail.history} loading={trail.loading} error={trail.error} />
        </div>
      ) : (
      <div className={styles.tabPanel}>
        {error ? <Notice kind="error">{error}</Notice> : null}
        {perPeriod.map((entry, index) =>
          entry.vehicle.length > 0 || entry.driver.length > 0 ? (
            <Notice key={`busy-${index}`} kind="warning">
              {form.periods.length > 1 ? <strong>Khoảng {index + 1}: </strong> : null}
              {entry.vehicle.length > 0 ? (
                <>
                  <strong>Xe {plateOf(form.vehicleId)} đã có lịch trùng giờ:</strong>
                  {entry.vehicle.map((item) => (
                    <div key={item.id}>{conflictLabel(item)}</div>
                  ))}
                </>
              ) : null}
              {entry.driver.length > 0 ? (
                <>
                  <strong>Tài xế {driverNameOf(form.driverId)} đã có lịch trùng giờ:</strong>
                  {entry.driver.map((item) => (
                    <div key={item.id}>
                      {item.plateNo} · {conflictLabel(item)}
                    </div>
                  ))}
                </>
              ) : null}
              <div>
                Đổi xe, tài xế hoặc giờ để lưu.
                {!editing && (form.periods[index]?.startDate ?? '') !== (form.periods[index]?.endDate ?? '') ? (
                  <>
                    {' '}
                    <button type="button" className={ui.linkBtn} onClick={() => splitPeriod(index)}>
                      Chia lại, bỏ các ngày bận
                    </button>
                  </>
                ) : null}
              </div>
            </Notice>
          ) : null,
        )}
        {readOnly ? <Notice>Bạn chỉ xem được lịch điều xe. Cần quyền "Điều xe" để xếp hoặc sửa.</Notice> : null}
        <Field label="Xe" required>
          {() => (
            <SearchableSelect
              options={vehicles.map((vehicle) => ({ value: vehicle.id, label: `${vehicleLabel(vehicle)}${busyVehicleIds.has(vehicle.id) ? ' - đang bận giờ này' : ''}` }))}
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
              options={drivers.map((driver) => ({ value: driver.id, label: `${driver.phone ? `${driver.name} (${driver.phone})` : driver.name}${busyDriverIds.has(driver.id) ? ' - đang bận giờ này' : ''}` }))}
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
        {form.periods.map((period, index) => (
          <div key={index} role="group" aria-label={form.periods.length > 1 ? `Khoảng thời gian ${index + 1}` : 'Thời gian'}>
            {form.periods.length > 1 || !editing ? (
              <div className={ui.mutedText} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                <strong>{form.periods.length > 1 ? `Khoảng thời gian ${index + 1}` : 'Thời gian'}</strong>
                {form.periods.length > 1 && !readOnly ? (
                  <button type="button" className={ui.btnIcon} aria-label={`Bỏ khoảng thời gian ${index + 1}`} onClick={() => removePeriod(index)}>
                    <X size={16} aria-hidden />
                  </button>
                ) : null}
              </div>
            ) : null}
            <div className={styles.timeGrid}>
              <Field label="Ngày đi" required>
                {(id) => <DatePickerInput id={id} height={38} allowClear={false} value={period.startDate} disabled={readOnly} onChange={(value) => setPeriod(index, { startDate: value, ...(period.endDate < value ? { endDate: value } : {}) })} />}
              </Field>
              <Field label="Giờ đi" required>
                {() => <TimeComboInput height={38} aria-label={`Giờ đi${form.periods.length > 1 ? ` ${index + 1}` : ''}`} value={period.startTime} disabled={readOnly} onChange={(value) => setPeriod(index, { startTime: value })} />}
              </Field>
              <Field label="Ngày về" required>
                {(id) => <DatePickerInput id={id} height={38} allowClear={false} value={period.endDate} min={period.startDate} disabled={readOnly} onChange={(value) => setPeriod(index, { endDate: value })} />}
              </Field>
              <Field label="Giờ về" required>
                {() => <TimeComboInput height={38} aria-label={`Giờ về${form.periods.length > 1 ? ` ${index + 1}` : ''}`} value={period.endTime} disabled={readOnly} onChange={(value) => setPeriod(index, { endTime: value })} />}
              </Field>
            </div>
          </div>
        ))}
        {!editing && !readOnly ? (
          <div>
            <button type="button" className={ui.btnGhost} onClick={addPeriod} disabled={form.periods.length >= 20}>
              <Plus size={16} aria-hidden /> Thêm khoảng thời gian
            </button>
          </div>
        ) : null}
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
        {reasonOn ? (
          <Field label="Lý do điều chỉnh" required={reasonRequired} hint={reasonRequired ? 'Bắt buộc: chuyến này đã được duyệt từ đăng ký xe. Lý do được ghi vào lịch sử.' : 'Ghi vào lịch sử của chuyến (không bắt buộc với chuyến xếp trực tiếp).'}>
            {(id) => <textarea id={id} className={ui.textarea} rows={2} maxLength={500} value={reason} onChange={(event) => { setError(''); setReason(event.target.value); }} />}
          </Field>
        ) : null}
        {dispatch ? <p className={ui.mutedText}>Xếp bởi {dispatch.createdByName || 'không rõ'}.</p> : null}
      </div>
      )}
    </Dialog>
  );
}
