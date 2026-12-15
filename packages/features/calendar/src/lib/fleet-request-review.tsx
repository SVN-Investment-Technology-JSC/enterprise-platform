'use client';

import type { CalendarFleet, CalendarFleetRequest } from '@enterprise-platform/contracts-calendar';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Loader2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { CalendarApi } from './calendar-api';
import { Dialog, useDialogClose } from './dialog';
import { Field, Notice, Tabs } from './fields';
import { vehicleLabel } from './fleet-model';
import { busyOf, projectCodes, whenLabel } from './fleet-request-model';
import { PriorityBadge, StatusBadge } from './fleet-request-parts';
import ui from './calendar-ui.module.css';
import parts from './fleet-requests.module.css';

type Mode = 'idle' | 'reject' | 'return';

function Footer({ busy, mode, reason, canApprove, onApprove, onMode, onDecide }: { readonly busy: boolean; readonly mode: Mode; readonly reason: string; readonly canApprove: boolean; readonly onApprove: () => void; readonly onMode: (next: Mode) => void; readonly onDecide: () => void }) {
  const requestClose = useDialogClose();
  return (
    <>
      <button type="button" className={ui.btnGhost} onClick={requestClose} disabled={busy}>
        Đóng
      </button>
      {mode === 'idle' ? (
        <>
          <button type="button" className={ui.btnDanger} onClick={() => onMode('reject')} disabled={busy}>
            Từ chối
          </button>
          <button type="button" className={ui.btnGhost} onClick={() => onMode('return')} disabled={busy}>
            Trả lại
          </button>
          <button type="button" className={ui.btnPrimary} onClick={onApprove} disabled={busy || !canApprove}>
            {busy ? <Loader2 size={16} className={ui.spin} aria-hidden /> : null}
            Duyệt và xếp xe
          </button>
        </>
      ) : (
        <>
          <button type="button" className={ui.btnGhost} onClick={() => onMode('idle')} disabled={busy}>
            Quay lại
          </button>
          <button type="button" className={mode === 'reject' ? ui.btnDanger : ui.btnPrimary} onClick={onDecide} disabled={busy || !reason.trim()}>
            {busy ? <Loader2 size={16} className={ui.spin} aria-hidden /> : null}
            {mode === 'reject' ? 'Xác nhận từ chối' : 'Xác nhận trả lại'}
          </button>
        </>
      )}
    </>
  );
}

/**
 * Hộp duyệt một đăng ký xe. Bên trái là đăng ký; ngay dưới là các đăng ký khác chờ duyệt giao giờ và các chuyến đã xếp giao giờ, đặt CẠNH NHAU
 * kèm mức ưu tiên và dự án để người duyệt chọn. Bên phải chọn xe (mặc định là xe mong muốn nếu rảnh) và tài xế rồi "Duyệt và xếp xe"
 * (máy chủ tạo chuyến điều xe, báo tài xế và người đăng ký); hoặc "Từ chối", "Trả lại" kèm lý do bắt buộc. Màn hẹp chia hai tab.
 */
export function FleetRequestReview({
  api,
  fleet,
  request,
  onDone,
  onClose,
}: {
  readonly api: CalendarApi;
  readonly fleet: CalendarFleet;
  readonly request: CalendarFleetRequest;
  readonly onDone: (message: string) => void;
  readonly onClose: () => void;
}) {
  const busyNow = useMemo(() => busyOf(request), [request]);
  const [vehicleId, setVehicleId] = useState(() => (request.preferredVehicleId && !busyNow.vehicleIds.has(request.preferredVehicleId) ? request.preferredVehicleId : ''));
  const [driverId, setDriverId] = useState('');
  const [mode, setMode] = useState<Mode>('idle');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [col, setCol] = useState<'info' | 'decide'>('info');
  const vehicles = fleet.vehicles.filter((vehicle) => vehicle.active);
  const drivers = fleet.drivers.filter((driver) => driver.active);
  const rivals = request.rivals ?? [];
  const busyTrips = request.busy ?? [];
  const seatsShort = (() => {
    const vehicle = vehicles.find((entry) => entry.id === vehicleId);
    return vehicle && request.passengers !== null && request.passengers > vehicle.seats ? `Xe ${vehicle.plateNo} chỉ có ${vehicle.seats} chỗ, đăng ký ${request.passengers} người.` : '';
  })();

  const run = async (work: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError('');
    try {
      await work();
      onDone(message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không xử lý được. Vui lòng thử lại.');
      setBusy(false);
    }
  };
  const approve = () => {
    if (!vehicleId) {
      setError('Chọn xe để duyệt.');
      setCol('decide');
      return;
    }
    void run(() => api.approveFleetRequest(request.id, { vehicleId, driverId: driverId || null }), 'Đã duyệt đăng ký, chuyến đã lên lịch.');
  };
  const decide = () => {
    const body = { reason: reason.trim() };
    void run(() => (mode === 'reject' ? api.rejectFleetRequest(request.id, body) : api.returnFleetRequest(request.id, body)), mode === 'reject' ? 'Đã từ chối đăng ký.' : 'Đã trả lại để chỉnh sửa.');
  };

  return (
    <Dialog
      title="Duyệt đăng ký xe"
      subtitle={<StatusBadge request={request} />}
      size="xl"
      busy={busy}
      dirty={reason.trim() !== ''}
      onClose={onClose}
      footer={<Footer busy={busy} mode={mode} reason={reason} canApprove={vehicleId !== ''} onApprove={approve} onMode={(next) => { setMode(next); setError(''); setCol('decide'); }} onDecide={decide} />}
    >
      <div className={parts.hub}>
        {error ? <Notice kind="error">{error}</Notice> : null}
        <div className={parts.reviewTabs}>
          <Tabs label="Phần xem" value={col} onChange={setCol} tabs={[{ id: 'info', label: `Đăng ký${rivals.length + busyTrips.length > 0 ? ` (${rivals.length + busyTrips.length} trùng)` : ''}` }, { id: 'decide', label: 'Quyết định' }]} />
        </div>
        <div className={parts.reviewCols}>
          <section className={parts.reviewCol} data-active={col === 'info' ? 'true' : 'false'} aria-label="Nội dung đăng ký">
            <dl className={parts.infoGrid}>
              <dt>Người đăng ký</dt>
              <dd>
                <strong>{request.requesterName}</strong> <PriorityBadge priority={request.priority} />
              </dd>
              <dt>Thời gian</dt>
              <dd>{whenLabel(request)}</dd>
              <dt>Đi từ</dt>
              <dd>{request.origin || 'Không ghi'}</dd>
              <dt>Đến</dt>
              <dd>{request.destination}</dd>
              <dt>Mục đích</dt>
              <dd>{request.purpose}</dd>
              <dt>Dự án</dt>
              <dd>{projectCodes(request.projects) || 'Không gắn dự án'}</dd>
              <dt>Số người đi</dt>
              <dd>{request.passengers ?? 'Không ghi'}</dd>
              {request.passengerUsers.length > 0 ? (
                <>
                  <dt>Đi cùng</dt>
                  <dd>{request.passengerUsers.map((person) => person.name).join(', ')}</dd>
                </>
              ) : null}
              <dt>Xe mong muốn</dt>
              <dd>{request.preferredVehicleName ?? 'Không chọn'}</dd>
              {request.notifyBoss || request.notifyUsers.length > 0 ? (
                <>
                  <dt>Báo lãnh đạo</dt>
                  <dd>{[request.notifyBoss ? 'Có (theo cấu hình)' : '', ...request.notifyUsers.map((person) => person.name)].filter(Boolean).join(', ')}</dd>
                </>
              ) : null}
              {request.note ? (
                <>
                  <dt>Ghi chú</dt>
                  <dd>{request.note}</dd>
                </>
              ) : null}
            </dl>
            {rivals.length + busyTrips.length > 0 ? (
              <>
                <h3 className={parts.sectionTitle}>Trùng giờ: so sánh để chọn</h3>
                <div className={parts.versus}>
                  <div className={`${parts.versusCard} ${parts.versusSelf}`}>
                    <strong>
                      {request.requesterName} <PriorityBadge priority={request.priority} />
                    </strong>
                    <span className={parts.cardMeta}>{whenLabel(request)}</span>
                    <span className={parts.cardMeta}>{[request.destination, projectCodes(request.projects)].filter(Boolean).join(' · ')}</span>
                    <span className={parts.muted}>Đăng ký đang xem</span>
                  </div>
                  {rivals.map((rival) => (
                    <div key={rival.requestId} className={parts.versusCard}>
                      <strong>
                        {rival.requesterName} <PriorityBadge priority={rival.priority} />
                      </strong>
                      <span className={parts.cardMeta}>{whenLabel(rival)}</span>
                      <span className={parts.cardMeta}>{[rival.destination, rival.projects.join(', ')].filter(Boolean).join(' · ')}</span>
                      <span className={rival.sameVehicle ? parts.warnText : parts.muted}>{rival.sameVehicle ? 'Cùng chọn một xe mong muốn' : 'Đăng ký khác đang chờ duyệt'}</span>
                    </div>
                  ))}
                  {busyTrips.map((trip) => (
                    <div key={trip.dispatchId} className={`${parts.versusCard} ${parts.versusBusy}`}>
                      <strong>
                        Xe {trip.plateNo}
                        {trip.driverName ? `, tài xế ${trip.driverName}` : ''}
                      </strong>
                      <span className={parts.cardMeta}>{whenLabel(trip)}</span>
                      <span className={parts.cardMeta}>{[trip.destination, trip.requesterName].filter(Boolean).join(' · ')}</span>
                      <span className={parts.warnText}>Chuyến đã xếp, xe này đang bận</span>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <p className={parts.muted}>Không trùng giờ với đăng ký hay chuyến nào khác.</p>
            )}
          </section>
          <section className={parts.reviewCol} data-active={col === 'decide' ? 'true' : 'false'} aria-label="Quyết định">
            {mode === 'idle' ? (
              <>
                <Field label="Xe" required hint={busyNow.vehicleIds.size > 0 ? 'Xe có chuyến khác trùng giờ được đánh dấu bận.' : undefined}>
                  {() => (
                    <SearchableSelect
                      options={vehicles.map((vehicle) => ({ value: vehicle.id, label: `${vehicleLabel(vehicle)}${busyNow.vehicleIds.has(vehicle.id) ? ' - đang bận giờ này' : ''}` }))}
                      value={vehicleId}
                      placeholder="Chọn xe"
                      searchPlaceholder="Tìm biển số hoặc tên xe"
                      emptyText="Chưa có xe nào"
                      onChange={(value) => {
                        setError('');
                        setVehicleId(value);
                      }}
                    />
                  )}
                </Field>
                <Field label="Tài xế" hint="Để trống nếu người đi tự lái. Tài xế được báo ngay khi duyệt.">
                  {() => (
                    <SearchableSelect
                      options={drivers.map((driver) => ({ value: driver.id, label: `${driver.phone ? `${driver.name} (${driver.phone})` : driver.name}${busyNow.driverIds.has(driver.id) ? ' - đang bận giờ này' : ''}` }))}
                      value={driverId}
                      placeholder="Không có tài xế"
                      searchPlaceholder="Tìm tài xế"
                      emptyText="Chưa có tài xế nào"
                      clearable
                      onChange={setDriverId}
                    />
                  )}
                </Field>
                {seatsShort ? <Notice kind="warning">{seatsShort}</Notice> : null}
                {vehicleId && busyNow.vehicleIds.has(vehicleId) ? <Notice kind="warning">Xe này đang có chuyến trùng giờ nên máy chủ sẽ từ chối. Chọn xe khác.</Notice> : null}
                {driverId && busyNow.driverIds.has(driverId) ? <Notice kind="warning">Tài xế này đang có chuyến trùng giờ nên máy chủ sẽ từ chối. Chọn tài xế khác.</Notice> : null}
                <p className={parts.muted}>Duyệt xong, chuyến hiện trên lịch Điều xe, tài xế và người đăng ký nhận thông báo.</p>
              </>
            ) : (
              <div className={parts.reasonBox}>
                <Field label={mode === 'reject' ? 'Lý do từ chối' : 'Cần chỉnh sửa gì'} required hint={mode === 'reject' ? 'Người đăng ký sẽ thấy lý do này.' : 'Đăng ký quay lại người đăng ký để sửa rồi gửi lại.'}>
                  {(id) => <textarea id={id} className={ui.textarea} rows={4} maxLength={1000} value={reason} autoFocus onChange={(event) => setReason(event.target.value)} />}
                </Field>
              </div>
            )}
          </section>
        </div>
      </div>
    </Dialog>
  );
}
