'use client';

import { fleetRequestPriorityRank, type CalendarFleet, type CalendarFleetRequest, type CalendarFleetRequestView } from '@enterprise-platform/contracts-calendar';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Loader2, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CalendarApi } from './calendar-api';
import { DataGrid, type GridColumn } from './data-grid';
import { Dialog } from './dialog';
import { Notice, Tabs } from './fields';
import { FleetRequestDialog } from './fleet-request-dialog';
import { buildBatch, busyOf, conflictCount, displayStatus, isEditableRequest, projectCodes, whenLabel, type BatchPick, type RequestDefaults } from './fleet-request-model';
import { PriorityBadge, StatusBadge } from './fleet-request-parts';
import { FleetRequestReview } from './fleet-request-review';
import { vehicleLabel } from './fleet-model';
import { useIsNarrow } from './use-narrow';
import ui from './calendar-ui.module.css';
import parts from './fleet-requests.module.css';

export type RequestsTab = 'queue' | 'mine' | 'all';

const STATUS_OPTIONS = [
  { value: '', label: 'Mọi trạng thái' },
  { value: 'PENDING', label: 'Chờ duyệt' },
  { value: 'APPROVED', label: 'Đã duyệt' },
  { value: 'REJECTED', label: 'Từ chối' },
  { value: 'RETURNED', label: 'Cần chỉnh sửa' },
  { value: 'CANCELLED', label: 'Đã huỷ' },
];

const VIEW_OF: Readonly<Record<RequestsTab, CalendarFleetRequestView>> = { queue: 'queue', mine: 'mine', all: 'all' };

/** Nạp danh sách đăng ký của một tab; đổi tab hoặc bộ lọc thì nạp lại, kết quả muộn của lần cũ bị bỏ. */
function useRequests(api: CalendarApi, tab: RequestsTab, status: string, tick: number) {
  const [rows, setRows] = useState<readonly CalendarFleetRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    api
      .fleetRequests(VIEW_OF[tab], tab === 'all' && status ? { status: [status] } : undefined)
      .then((result) => alive && setRows(result.requests))
      .catch((cause: unknown) => alive && setError(cause instanceof Error ? cause.message : 'Không tải được danh sách đăng ký xe.'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [api, tab, status, tick]);
  return { rows, loading, error };
}

/**
 * Hộp "Đăng ký xe": ba tab. "Chờ duyệt" (người duyệt): danh sách ưu tiên cao trước, mỗi dòng chọn xe và tài xế rồi tick để duyệt nhiều đăng ký một lượt,
 * hoặc "Xử lý" để xem trùng giờ cạnh nhau, từ chối, trả lại. "Đăng ký của tôi": trạng thái, sửa, huỷ khi còn chờ. "Lịch sử" (người duyệt): mọi đăng ký.
 * Màn hẹp: mỗi đăng ký là một thẻ xếp dọc.
 */
export function FleetRequestsDialog({
  api,
  fleet,
  canRequest,
  canApprove,
  canAdjust = false,
  enabled,
  selfUserId,
  defaults,
  initialTab,
  focusRequestId,
  onChanged,
  onClose,
}: {
  readonly api: CalendarApi;
  readonly fleet: CalendarFleet;
  readonly canRequest: boolean;
  readonly canApprove: boolean;
  /** Điều chỉnh lịch điều xe được (khôi phục chuyến đã huỷ). */
  readonly canAdjust?: boolean;
  /** Luồng đang bật: tắt thì không đăng ký mới được (đăng ký đang chờ vẫn xử lý được). */
  readonly enabled: boolean;
  readonly selfUserId: string;
  readonly defaults: RequestDefaults;
  readonly initialTab: RequestsTab;
  /** Mở thẳng đăng ký này (liên kết thông báo). */
  readonly focusRequestId?: string | null;
  /** Có thay đổi (đăng ký, duyệt...): màn Điều xe tải lại chuyến và số chờ duyệt. */
  readonly onChanged: (message: string) => void;
  readonly onClose: () => void;
}) {
  const narrow = useIsNarrow(700);
  const tabs = useMemo(
    () => [
      ...(canApprove ? [{ id: 'queue' as const, label: 'Chờ duyệt' }] : []),
      ...(canRequest ? [{ id: 'mine' as const, label: 'Đăng ký của tôi' }] : []),
      ...(canApprove ? [{ id: 'all' as const, label: 'Lịch sử' }] : []),
    ],
    [canApprove, canRequest],
  );
  const [tab, setTab] = useState<RequestsTab>(tabs.some((entry) => entry.id === initialTab) ? initialTab : ((tabs[0]?.id ?? 'mine') as RequestsTab));
  const [status, setStatus] = useState('');
  const [tick, setTick] = useState(0);
  const { rows, loading, error } = useRequests(api, tab, status, tick);
  const [picks, setPicks] = useState<Readonly<Record<string, BatchPick | undefined>>>({});
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState('');
  const [reviewing, setReviewing] = useState<CalendarFleetRequest | null>(null);
  const [viewing, setViewing] = useState<CalendarFleetRequest | null>(null);
  const [creating, setCreating] = useState(false);
  const [focusError, setFocusError] = useState('');
  const focused = useRef<string | null>(null);

  const reload = useCallback(() => setTick((value) => value + 1), []);
  const finished = (message: string) => {
    setReviewing(null);
    setViewing(null);
    setCreating(false);
    setSelected([]);
    reload();
    onChanged(message);
  };

  // Mở thẳng đăng ký từ liên kết thông báo, một lần cho mỗi mã.
  useEffect(() => {
    if (!focusRequestId || focused.current === focusRequestId) return;
    focused.current = focusRequestId;
    api
      .fleetRequest(focusRequestId)
      .then((request) => {
        if (canApprove && request.status === 'PENDING') setReviewing(request);
        else setViewing(request);
      })
      .catch((cause: unknown) => setFocusError(cause instanceof Error ? cause.message : 'Không mở được đăng ký xe.'));
  }, [api, canApprove, focusRequestId]);

  const queue = tab === 'queue';
  const pickOf = (row: CalendarFleetRequest): BatchPick => {
    const own = picks[row.id];
    if (own) return own;
    const preferred = row.preferredVehicleId && !busyOf(row).vehicleIds.has(row.preferredVehicleId) ? row.preferredVehicleId : '';
    return { vehicleId: preferred, driverId: '' };
  };
  const setPick = (row: CalendarFleetRequest, patch: Partial<BatchPick>) => {
    setBatchError('');
    setPicks((current) => ({ ...current, [row.id]: { ...pickOf(row), ...patch } }));
  };
  const toggle = (id: string) => setSelected((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  const vehicles = fleet.vehicles.filter((vehicle) => vehicle.active);
  const drivers = fleet.drivers.filter((driver) => driver.active);

  const approveSelected = async () => {
    const chosen = rows.filter((row) => selected.includes(row.id));
    const resolved: Record<string, BatchPick> = {};
    for (const row of chosen) resolved[row.id] = pickOf(row);
    const built = buildBatch(chosen, resolved);
    if ('error' in built) {
      setBatchError(built.error);
      return;
    }
    setBatchBusy(true);
    setBatchError('');
    try {
      await api.approveFleetRequests(built.request);
      setPicks({});
      finished(`Đã duyệt ${chosen.length} đăng ký, chuyến đã lên lịch.`);
    } catch (cause) {
      setBatchError(cause instanceof Error ? cause.message : 'Không duyệt được. Vui lòng thử lại.');
    } finally {
      setBatchBusy(false);
    }
  };

  const open = (row: CalendarFleetRequest) => {
    if (canApprove && row.status === 'PENDING') setReviewing(row);
    else setViewing(row);
  };

  const sortedRows = rows;
  const vehiclePick = (row: CalendarFleetRequest) => {
    const busy = busyOf(row);
    return (
      <SearchableSelect
        options={vehicles.map((vehicle) => ({ value: vehicle.id, label: `${vehicleLabel(vehicle)}${busy.vehicleIds.has(vehicle.id) ? ' - đang bận' : ''}` }))}
        value={pickOf(row).vehicleId}
        height={34}
        placeholder="Chọn xe"
        searchPlaceholder="Tìm biển số hoặc tên xe"
        emptyText="Chưa có xe nào"
        onChange={(value) => setPick(row, { vehicleId: value })}
      />
    );
  };
  const driverPick = (row: CalendarFleetRequest) => {
    const busy = busyOf(row);
    return (
      <SearchableSelect
        options={drivers.map((driver) => ({ value: driver.id, label: `${driver.name}${busy.driverIds.has(driver.id) ? ' - đang bận' : ''}` }))}
        value={pickOf(row).driverId}
        height={34}
        placeholder="Không tài xế"
        searchPlaceholder="Tìm tài xế"
        emptyText="Chưa có tài xế nào"
        clearable
        onChange={(value) => setPick(row, { driverId: value })}
      />
    );
  };

  const columns: GridColumn<CalendarFleetRequest>[] = [
    ...(queue
      ? [
          {
            key: 'pick',
            header: 'Chọn',
            width: 56,
            render: (row: CalendarFleetRequest) => <input type="checkbox" aria-label={`Chọn đăng ký của ${row.requesterName}`} checked={selected.includes(row.id)} onChange={() => toggle(row.id)} />,
          },
        ]
      : []),
    ...(tab !== 'mine'
      ? [{ key: 'who', header: 'Người đăng ký', width: 150, sortValue: (row: CalendarFleetRequest) => row.requesterName, render: (row: CalendarFleetRequest) => <strong>{row.requesterName}</strong> }]
      : []),
    { key: 'when', header: 'Thời gian', width: 170, sortValue: (row) => row.startAt, render: (row) => whenLabel(row) },
    {
      key: 'where',
      header: 'Điểm đến, mục đích',
      width: 230,
      sortValue: (row) => row.destination,
      render: (row) => (
        <span className={parts.cellStack}>
          <span>{row.destination}</span>
          <span className={parts.muted}>{row.purpose}</span>
        </span>
      ),
    },
    { key: 'priority', header: 'Ưu tiên', width: 100, sortValue: (row) => fleetRequestPriorityRank(row.priority), render: (row) => <PriorityBadge priority={row.priority} /> },
    { key: 'project', header: 'Dự án', width: 120, sortValue: (row) => projectCodes(row.projects), render: (row) => projectCodes(row.projects) || '-' },
    ...(queue
      ? [
          {
            key: 'conflict',
            header: 'Trùng',
            width: 80,
            sortValue: (row: CalendarFleetRequest) => conflictCount(row),
            render: (row: CalendarFleetRequest) => (conflictCount(row) > 0 ? <span className={parts.warnText}>{conflictCount(row)} trùng</span> : '-'),
          },
          { key: 'vehicle', header: 'Xe', width: 200, render: (row: CalendarFleetRequest) => <span className={parts.pickCell}>{vehiclePick(row)}</span> },
          { key: 'driver', header: 'Tài xế', width: 160, render: (row: CalendarFleetRequest) => <span className={parts.pickCell}>{driverPick(row)}</span> },
        ]
      : [
          { key: 'status', header: 'Trạng thái', width: 130, sortValue: (row: CalendarFleetRequest) => displayStatus(row), render: (row: CalendarFleetRequest) => <StatusBadge request={row} /> },
          {
            key: 'trip',
            header: 'Xe đã xếp, ghi chú',
            width: 200,
            render: (row: CalendarFleetRequest) =>
              row.dispatch ? (
                <span className={parts.cellStack}>
                  <span>
                    {row.dispatch.plateNo}
                    {row.dispatch.driverName ? ` · ${row.dispatch.driverName}` : ''}
                  </span>
                </span>
              ) : row.decisionNote ? (
                <span className={parts.muted}>{row.decisionNote}</span>
              ) : (
                '-'
              ),
          },
        ]),
    {
      key: 'open',
      header: 'Thao tác',
      width: 100,
      render: (row) => (
        <button type="button" className={ui.btnGhost} onClick={() => open(row)}>
          {queue ? 'Xử lý' : tab === 'mine' && isEditableRequest(row) ? 'Sửa' : 'Xem'}
        </button>
      ),
    },
  ];

  const cards = (
    <ul className={parts.cardList}>
      {sortedRows.map((row) => (
        <li key={row.id} className={parts.card}>
          <div className={parts.cardHead}>
            {queue ? <input type="checkbox" aria-label={`Chọn đăng ký của ${row.requesterName}`} checked={selected.includes(row.id)} onChange={() => toggle(row.id)} /> : null}
            <strong>{tab === 'mine' ? row.destination : row.requesterName}</strong>
            <PriorityBadge priority={row.priority} />
            {queue ? null : <StatusBadge request={row} />}
            {queue && conflictCount(row) > 0 ? <span className={parts.warnText}>{conflictCount(row)} trùng</span> : null}
          </div>
          <span className={parts.cardMeta}>{whenLabel(row)}</span>
          <span className={parts.cardMeta}>{[tab === 'mine' ? '' : row.destination, row.purpose, projectCodes(row.projects)].filter(Boolean).join(' · ')}</span>
          {row.dispatch ? <span className={parts.cardMeta}>Xe {row.dispatch.plateNo}{row.dispatch.driverName ? `, ${row.dispatch.driverName}` : ''}</span> : null}
          {!queue && row.decisionNote ? <span className={parts.cardMeta}>Lý do: {row.decisionNote}</span> : null}
          {queue ? (
            <div className={parts.cardPicks}>
              {vehiclePick(row)}
              {driverPick(row)}
            </div>
          ) : null}
          <div className={parts.cardActions}>
            <button type="button" className={ui.btnGhost} onClick={() => open(row)}>
              {queue ? 'Xử lý' : tab === 'mine' && isEditableRequest(row) ? 'Sửa' : 'Xem'}
            </button>
          </div>
        </li>
      ))}
    </ul>
  );

  const emptyText = queue ? 'Không có đăng ký nào đang chờ duyệt.' : tab === 'mine' ? 'Bạn chưa có đăng ký xe nào.' : 'Chưa có đăng ký xe nào.';

  return (
    <>
      <Dialog
        title="Đăng ký xe"
        subtitle={queue ? 'Đăng ký chờ duyệt: ưu tiên cao xếp trước' : undefined}
        size="xl"
        onClose={onClose}
        footer={
          <>
            {canRequest && enabled ? (
              <button type="button" className={ui.btnPrimary} onClick={() => setCreating(true)}>
                <Plus size={16} aria-hidden /> Đăng ký xe
              </button>
            ) : null}
            <button type="button" className={ui.btnGhost} onClick={onClose}>
              Đóng
            </button>
          </>
        }
      >
        <div className={parts.hub}>
          {tabs.length > 1 ? <Tabs label="Danh sách đăng ký xe" value={tab} onChange={(next) => { setTab(next); setSelected([]); setBatchError(''); }} tabs={tabs} /> : null}
          {!enabled ? <Notice kind="warning">Luồng đăng ký xe đang tắt: không nhận đăng ký mới. Đăng ký đang chờ vẫn duyệt được.</Notice> : null}
          {error ? <Notice kind="error">{error}</Notice> : null}
          {focusError ? <Notice kind="error">{focusError}</Notice> : null}
          {batchError ? <Notice kind="error">{batchError}</Notice> : null}
          {tab === 'all' ? (
            <div className={parts.toolRow}>
              <div className={parts.statusFilter}>
                <SearchableSelect options={STATUS_OPTIONS} value={status} height={36} searchInDropdown hideDropdownSearch dropdownMinWidth={200} onChange={setStatus} />
              </div>
            </div>
          ) : null}
          {queue && rows.length > 0 ? (
            <div className={parts.batchBar}>
              <label className={ui.checkRow}>
                <input type="checkbox" checked={selected.length === rows.length} onChange={() => setSelected(selected.length === rows.length ? [] : rows.map((row) => row.id))} />
                <span>Chọn tất cả</span>
              </label>
              <span className={parts.spacer} />
              <button type="button" className={ui.btnPrimary} disabled={selected.length === 0 || batchBusy} onClick={() => void approveSelected()}>
                {batchBusy ? <Loader2 size={16} className={ui.spin} aria-hidden /> : null}
                Duyệt đã chọn{selected.length > 0 ? ` (${selected.length})` : ''}
              </button>
            </div>
          ) : null}
          {loading && rows.length === 0 ? (
            <p className={parts.empty}>
              <Loader2 size={16} className={ui.spin} aria-hidden /> Đang tải...
            </p>
          ) : rows.length === 0 ? (
            <p className={parts.empty}>{emptyText}</p>
          ) : narrow ? (
            cards
          ) : (
            <DataGrid label="Đăng ký xe" columns={columns} rows={sortedRows} rowKey={(row) => row.id} empty={emptyText} />
          )}
        </div>
      </Dialog>
      {reviewing ? <FleetRequestReview api={api} fleet={fleet} request={reviewing} onDone={finished} onClose={() => setReviewing(null)} /> : null}
      {viewing ? <FleetRequestDialog api={api} fleet={fleet} request={viewing} defaults={defaults} selfUserId={selfUserId} canAdjust={canAdjust} onSaved={finished} onClose={() => setViewing(null)} /> : null}
      {creating ? <FleetRequestDialog api={api} fleet={fleet} request={null} defaults={defaults} selfUserId={selfUserId} onSaved={finished} onClose={() => setCreating(false)} /> : null}
    </>
  );
}
