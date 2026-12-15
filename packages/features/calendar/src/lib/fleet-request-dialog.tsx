'use client';

import type { CalendarDispatchProject, CalendarFleet, CalendarFleetRequest, CalendarPeopleTree } from '@enterprise-platform/contracts-calendar';
import { FLEET_REQUEST_PRIORITIES } from '@enterprise-platform/contracts-calendar';
import { Popconfirm, SearchableSelect, TimeComboInput, VnNumberInput } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { CalendarApi } from './calendar-api';
import { Dialog, useDialogClose } from './dialog';
import { Chip, Field, Notice } from './fields';
import {
  buildRequest,
  DAY_PART_LABEL,
  dayPartTimes,
  displayStatus,
  initialRequestForm,
  isEditableRequest,
  priorityLabel,
  type DayPart,
  type RequestDefaults,
  type RequestForm,
} from './fleet-request-model';
import { DispatchHistoryList, useDispatchHistory } from './fleet-history';
import { PeoplePick, StatusBadge } from './fleet-request-parts';
import { vehicleLabel } from './fleet-model';
import { loadAllProjects, projectLabel } from './projects-api';
import ui from './calendar-ui.module.css';
import styles from './event-form.module.css';
import parts from './fleet-requests.module.css';

function Footer({ busy, editable, existing, onSave, onCancelRequest }: { readonly busy: boolean; readonly editable: boolean; readonly existing: boolean; readonly onSave: () => void; readonly onCancelRequest: () => void }) {
  const requestClose = useDialogClose();
  return (
    <>
      {existing && editable ? (
        <Popconfirm title="Huỷ đăng ký xe này?" description="Người duyệt sẽ không còn thấy đăng ký này." okText="Huỷ đăng ký" cancelText="Giữ lại" onConfirm={onCancelRequest}>
          <button type="button" className={ui.btnDanger} disabled={busy}>
            Huỷ đăng ký
          </button>
        </Popconfirm>
      ) : null}
      <button type="button" className={ui.btnGhost} onClick={requestClose} disabled={busy}>
        Đóng
      </button>
      {editable ? (
        <button type="button" className={ui.btnPrimary} onClick={onSave} disabled={busy}>
          {busy ? <Loader2 size={16} className={ui.spin} aria-hidden /> : null}
          {existing ? 'Gửi lại' : 'Gửi đăng ký'}
        </button>
      ) : null}
    </>
  );
}

/**
 * Biểu mẫu "Đăng ký xe": người có nhu cầu điền giờ đi - về, điểm đi, điểm đến, mục đích, dự án, số người, mức ưu tiên, xe mong muốn
 * (không chọn tài xế), và có cần báo lãnh đạo không. Đăng ký còn chờ duyệt hoặc được trả lại thì sửa, huỷ được; đã xử lý thì chỉ xem
 * (kèm lý do, chuyến đã xếp). Tài xế và xe cụ thể do người duyệt chọn.
 */
export function FleetRequestDialog({
  api,
  fleet,
  request,
  defaults,
  selfUserId,
  canAdjust = false,
  onSaved,
  onClose,
}: {
  readonly api: CalendarApi;
  readonly fleet: CalendarFleet;
  readonly request: CalendarFleetRequest | null;
  readonly defaults: RequestDefaults;
  /** Người đang xem: chỉ chính người đăng ký mới sửa, huỷ được; người khác (được báo, người duyệt) chỉ xem. */
  readonly selfUserId: string;
  /** Điều chỉnh lịch điều xe được: hiện nút khôi phục chuyến đã bị huỷ. */
  readonly canAdjust?: boolean;
  readonly onSaved: (message: string) => void;
  readonly onClose: () => void;
}) {
  const initial = useMemo(() => initialRequestForm(request, defaults), [request, defaults]);
  const [form, setForm] = useState<RequestForm>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editable = request === null || (isEditableRequest(request) && request.requesterUserId === selfUserId);
  const dirty = editable && JSON.stringify(form) !== JSON.stringify(initial);
  const set = <K extends keyof RequestForm>(key: K, value: RequestForm[K]) => {
    setError('');
    setForm((current) => ({ ...current, [key]: value }));
  };

  const [people, setPeople] = useState<CalendarPeopleTree['people']>([]);
  const [allProjects, setAllProjects] = useState<readonly CalendarDispatchProject[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(editable);
  useEffect(() => {
    if (!editable) return undefined;
    let alive = true;
    void api
      .peopleTree()
      .then((tree) => alive && setPeople(tree.people))
      .catch(() => undefined);
    void loadAllProjects().then((rows) => {
      if (!alive) return;
      setAllProjects(rows);
      setProjectsLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [api, editable]);

  const pickPart = (part: DayPart) => {
    setError('');
    const times = dayPartTimes(part, defaults.dayStart, defaults.dayEnd);
    setForm((current) => (times ? { ...current, part, endDate: current.startDate, ...times } : { ...current, part }));
  };
  const setStartDate = (value: string) => {
    setError('');
    setForm((current) => ({ ...current, startDate: value, endDate: current.part !== 'custom' || current.endDate < value ? value : current.endDate }));
  };
  const setTime = (key: 'startTime' | 'endTime', value: string) => {
    setError('');
    setForm((current) => ({ ...current, [key]: value, part: 'custom' }));
  };

  const vehicles = fleet.vehicles.filter((vehicle) => vehicle.active || vehicle.id === form.preferredVehicleId);
  const pickableProjects = allProjects.filter((project) => !form.projects.some((chosen) => chosen.id === project.id));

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
    const built = buildRequest(form);
    if ('error' in built) {
      setError(built.error);
      return;
    }
    void run(() => (request ? api.updateFleetRequest(request.id, built.request) : api.createFleetRequest(built.request)), request ? 'Đã gửi lại đăng ký xe.' : 'Đã gửi đăng ký xe. Chờ người phụ trách duyệt.');
  };

  const decision = request && request.status !== 'PENDING' ? request : null;
  // Đã duyệt thành chuyến: hiện lịch sử điều chỉnh của chuyến (người không có quyền xem thì chỉ báo một dòng, không chặn hộp thoại).
  const tripId = request?.status === 'APPROVED' ? (request.dispatch?.id ?? null) : null;
  const trail = useDispatchHistory(api, tripId);
  const [restoreReason, setRestoreReason] = useState('');

  return (
    <Dialog
      title={request && editable ? 'Sửa đăng ký xe' : 'Đăng ký xe'}
      subtitle={request ? <StatusBadge request={request} /> : undefined}
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      footer={<Footer busy={busy} editable={editable} existing={Boolean(request)} onSave={save} onCancelRequest={() => void run(() => api.cancelFleetRequest((request as CalendarFleetRequest).id), 'Đã huỷ đăng ký xe.')} />}
    >
      <div className={styles.tabPanel}>
        {error ? <Notice kind="error">{error}</Notice> : null}
        {decision?.status === 'RETURNED' ? (
          <Notice kind="warning">
            <strong>{decision.decisionByName ?? 'Người duyệt'} trả lại để chỉnh sửa:</strong> {decision.decisionNote}. Sửa rồi bấm "Gửi lại".
          </Notice>
        ) : null}
        {decision?.status === 'REJECTED' ? (
          <Notice kind="error">
            <strong>Bị từ chối bởi {decision.decisionByName ?? 'người duyệt'}:</strong> {decision.decisionNote}
          </Notice>
        ) : null}
        {decision?.status === 'APPROVED' && decision.dispatch ? (
          <Notice>
            <strong>{displayStatus(decision)}:</strong> xe {decision.dispatch.plateNo}
            {decision.dispatch.vehicleName ? ` (${decision.dispatch.vehicleName})` : ''}
            {decision.dispatch.driverName ? `, tài xế ${decision.dispatch.driverName}` : ', không có tài xế'}.
          </Notice>
        ) : null}
        {request && request.requesterUserId !== selfUserId ? <p className={ui.mutedText}>Người đăng ký: {request.requesterName}</p> : null}
        {tripId && request?.dispatch?.status === 'CANCELLED' && canAdjust ? (
          <div className={parts.reasonBox}>
            <Field label="Lý do khôi phục chuyến" required hint="Chuyến này đã bị huỷ. Khôi phục sẽ kiểm lại xe và tài xế còn rảnh, báo tài xế, và ghi vào lịch sử.">
              {(id) => <textarea id={id} className={ui.textarea} rows={2} maxLength={500} value={restoreReason} onChange={(event) => setRestoreReason(event.target.value)} />}
            </Field>
            <div>
              <button type="button" className={ui.btnPrimary} disabled={busy || restoreReason.trim().length < 3} onClick={() => void run(() => api.restoreDispatch(tripId, restoreReason.trim()), 'Đã khôi phục chuyến.')}>
                Khôi phục chuyến
              </button>
            </div>
          </div>
        ) : null}

        {tripId && (trail.history || trail.error) ? (
          <details className={parts.historyBox}>
            <summary>Lịch sử điều chỉnh chuyến{trail.history?.available && trail.history.entries.length > 0 ? ` (${trail.history.entries.length})` : ''}</summary>
            <DispatchHistoryList history={trail.history} loading={trail.loading} error={trail.error} />
          </details>
        ) : null}
        <div className={parts.partRow} role="group" aria-label="Thời gian đi">
          {(Object.keys(DAY_PART_LABEL) as DayPart[]).map((part) => (
            <button key={part} type="button" className={`${ui.btnGhost} ${form.part === part ? ui.btnToggleOn : ''}`} aria-pressed={form.part === part} disabled={!editable} onClick={() => pickPart(part)}>
              {DAY_PART_LABEL[part]}
            </button>
          ))}
        </div>
        <div className={styles.timeGrid}>
          <Field label="Ngày đi" required>
            {(id) => <DatePickerInput id={id} height={38} allowClear={false} value={form.startDate} disabled={!editable} onChange={setStartDate} />}
          </Field>
          <Field label="Giờ đi" required>
            {() => <TimeComboInput height={38} aria-label="Giờ đi" value={form.startTime} disabled={!editable} onChange={(value) => setTime('startTime', value)} />}
          </Field>
          <Field label="Ngày về" required>
            {(id) => <DatePickerInput id={id} height={38} allowClear={false} value={form.endDate} min={form.startDate} disabled={!editable} onChange={(value) => set('endDate', value)} />}
          </Field>
          <Field label="Giờ về" required>
            {() => <TimeComboInput height={38} aria-label="Giờ về" value={form.endTime} disabled={!editable} onChange={(value) => setTime('endTime', value)} />}
          </Field>
        </div>
        <div className={styles.grid2}>
          <Field label="Điểm đi">{(id) => <input id={id} className={ui.input} value={form.origin} maxLength={255} disabled={!editable} onChange={(event) => set('origin', event.target.value)} />}</Field>
          <Field label="Điểm đến" required>
            {(id) => <input id={id} className={ui.input} value={form.destination} maxLength={255} disabled={!editable} onChange={(event) => set('destination', event.target.value)} />}
          </Field>
        </div>
        <Field label="Mục đích, nội dung chuyến đi" required>
          {(id) => <textarea id={id} className={ui.textarea} rows={2} maxLength={2000} value={form.purpose} disabled={!editable} onChange={(event) => set('purpose', event.target.value)} />}
        </Field>
        <Field label="Dự án" hint="Chọn dự án liên quan để người duyệt cân nhắc khi nhiều người cùng đăng ký.">
          {() => (
            <div>
              {editable ? (
                <SearchableSelect
                  options={pickableProjects.map((project) => ({ value: project.id, label: projectLabel(project) }))}
                  value=""
                  placeholder={projectsLoading ? 'Đang tải dự án...' : allProjects.length === 0 ? 'Không có dự án để chọn' : 'Thêm dự án'}
                  searchPlaceholder="Tìm mã hoặc tên dự án"
                  emptyText="Không còn dự án nào"
                  onChange={(value) => {
                    const project = allProjects.find((entry) => entry.id === value);
                    if (project) set('projects', [...form.projects, project]);
                  }}
                />
              ) : null}
              <div className={styles.chipRow}>
                {form.projects.map((project) => (
                  <Chip key={project.id} label={projectLabel(project)} onRemove={editable ? () => set('projects', form.projects.filter((entry) => entry.id !== project.id)) : undefined} />
                ))}
                {!editable && form.projects.length === 0 ? <span className={ui.mutedText}>Không gắn dự án.</span> : null}
              </div>
            </div>
          )}
        </Field>
        <div className={styles.grid2}>
          <Field label="Mức ưu tiên" hint="Để người duyệt cân nhắc khi nhiều người cùng đăng ký một ngày.">
            {() => (
              <SearchableSelect
                options={FLEET_REQUEST_PRIORITIES.map((priority) => ({ value: priority, label: priorityLabel(priority) }))}
                value={form.priority}
                height={38}
                searchInDropdown
                hideDropdownSearch
                disabled={!editable}
                onChange={(value) => value && set('priority', value as RequestForm['priority'])}
              />
            )}
          </Field>
          <Field label="Số người đi">
            {(id) => <VnNumberInput id={id} className={ui.input} value={form.passengers} maxDecimals={0} disabled={!editable} onChange={(value) => set('passengers', value)} />}
          </Field>
        </div>
        <Field label="Người đi cùng (không bắt buộc)">{() => <PeoplePick people={people} value={form.passengerUserIds} placeholder="Thêm người đi cùng" disabled={!editable} onChange={(next) => set('passengerUserIds', next)} />}</Field>
        <Field label="Xe mong muốn (không bắt buộc)" hint="Người duyệt quyết định xe và tài xế.">
          {() => (
            <SearchableSelect
              options={vehicles.map((vehicle) => ({ value: vehicle.id, label: vehicleLabel(vehicle) }))}
              value={form.preferredVehicleId}
              placeholder="Không chọn"
              searchPlaceholder="Tìm biển số hoặc tên xe"
              emptyText="Chưa có xe nào"
              clearable
              disabled={!editable}
              onChange={(value) => set('preferredVehicleId', value)}
            />
          )}
        </Field>
        <Field label="Báo thêm cho người khác (không bắt buộc)" hint="Lãnh đạo đi cùng hoặc cần biết chuyến này: được báo khi gửi đăng ký và khi duyệt. Chỉ thông báo, không phải bước duyệt.">{() => <PeoplePick people={people} value={form.notifyUserIds} placeholder="Chọn người cần được báo" disabled={!editable} onChange={(next) => set('notifyUserIds', next)} />}</Field>
        <Field label="Ghi chú">{(id) => <textarea id={id} className={ui.textarea} rows={2} maxLength={2000} value={form.note} disabled={!editable} onChange={(event) => set('note', event.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}
