'use client';

import type { CalendarDispatch, CalendarEvent, CalendarScope, CalendarSettings, CalendarSource } from '@enterprise-platform/contracts-calendar';
import { AppIcon } from '@enterprise-platform/shared-ui';
import { CalendarDays, Car, DoorOpen, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgendaView } from './agenda-view';
import { calendarApi, type CalendarApi } from './calendar-api';
import { loadPrefs, savePrefs, type CalendarPrefs, type CalendarTab } from './calendar-prefs';
import { mergeItems, viewDays, viewRange, type CalendarViewKind, type DisplayItem } from './calendar-layout';
import { DayListDialog } from './day-list-dialog';
import { addDays, addMonths, startOfDay, toYmd } from './date-utils';
import { EventDetailPanel } from './event-detail-panel';
import { EventFormDialog } from './event-form-dialog';
import { suggestStart, type FormDefaults } from './event-form-model';
import { Notice } from './fields';
import { effectiveUserIds } from './filter-model';
import { groupByDay } from './calendar-layout';
import { itemTarget } from './item-view';
import { PendingPanel } from './pending-panel';
import { pendingCountByDay, pendingEligible, pendingOnDay, PENDING_SIDE_MIN_WIDTH } from './pending-model';
import { MonthView } from './month-view';
import { DispatchDialog, type DispatchDefaults } from './dispatch-dialog';
import { FleetView } from './fleet-view';
import { FleetDayDialog } from './fleet-trips';
import { FleetRequestDialog } from './fleet-request-dialog';
import { FleetRequestsDialog, type RequestsTab } from './fleet-requests-dialog';
import { RoomDayDialog } from './room-day-dialog';
import { RoomsView } from './rooms-view';
import { firstFreeSlot } from './room-model';
import { SettingsDialog } from './settings-dialog';
import { TimeGridView } from './time-grid-view';
import { CalendarToolbar } from './toolbar';
import { useCalendarItems, useCalendarPending, useDispatches, useFleet, useRoomBookings } from './use-calendar-data';
import { useElementWidth } from './use-container-width';
import { useIsNarrow } from './use-narrow';
import styles from './calendar-shell.module.css';
import ui from './calendar-ui.module.css';
import pendingStyles from './pending-panel.module.css';

interface DetailTarget {
  readonly eventId: string;
  readonly occurrenceStart: string | null;
}

interface FormTarget {
  readonly event: CalendarEvent | null;
  readonly defaults: FormDefaults;
}

export interface CalendarScreenProps {
  /** Mở ngay chi tiết lịch này (liên kết thông báo `/calendar?event=<id>`). */
  readonly initialEventId?: string | null;
  /** Lần lặp (ISO) của lịch lặp, từ `&at=`; với `dispatch` là giờ bắt đầu của lịch điều xe. */
  readonly initialOccurrence?: string | null;
  /** Mở ngay lịch điều xe này (liên kết thông báo điều xe `/calendar?dispatch=<id>&at=<giờ bắt đầu>`). */
  readonly initialDispatchId?: string | null;
  /** Mở ngay đăng ký xe này (liên kết thông báo `/calendar?fleetRequest=<id>`): người duyệt vào hộp duyệt, người đăng ký xem chi tiết. */
  readonly initialFleetRequestId?: string | null;
  /** Dùng cho test; mặc định gọi API thật của core. */
  readonly api?: CalendarApi;
  /** Bỏ tab "Phòng họp" (khu Lịch của trợ lý máy tính: phòng họp đã có ở khu Họp). Lựa chọn tab "Phòng họp" đã lưu cũng về tab Lịch. */
  readonly hideRooms?: boolean;
  /** Nhúng trong khung riêng (trợ lý): chiều cao theo khung thay vì trừ phần đầu trang của web. */
  readonly embedded?: boolean;
  /** Mở một đường dẫn nội bộ (đơn nghỉ/công tác ở cột Chờ duyệt). Mặc định chuyển trang; test truyền hàm giả. */
  readonly navigate?: (href: string) => void;
}

/**
 * Trang Lịch biểu: tab "Lịch" (tháng, tuần, ngày, danh sách) và tab "Phòng họp" (lưới tuần theo phòng); tạo, sửa, xem chi
 * tiết lịch; Cài đặt cho người có quyền quản trị lịch. Quyền xem và che thông tin do máy chủ quyết định.
 */
export function CalendarScreen({ initialEventId = null, initialOccurrence = null, initialDispatchId = null, initialFleetRequestId = null, api = calendarApi, hideRooms = false, embedded = false, navigate = (href) => window.location.assign(href) }: CalendarScreenProps) {
  const [scope, setScope] = useState<CalendarScope | null>(null);
  const [settings, setSettings] = useState<CalendarSettings | null>(null);
  const [bootError, setBootError] = useState('');
  const [prefs, setPrefs] = useState<CalendarPrefs>(() => ({ tab: 'calendar', view: 'month', userIds: [], sources: ['EVENT', 'LEAVE', 'TRIP', 'BIRTHDAY', 'HOLIDAY', 'DISPATCH'], typeIds: [], roomIds: [], vehicleIds: [], driverIds: [], fleetView: 'month', roomsView: 'month', showPending: false }));
  const [prefsReady, setPrefsReady] = useState(false);
  const [today] = useState(() => startOfDay(new Date()));
  const [anchor, setAnchor] = useState<Date>(today);
  const [detail, setDetail] = useState<DetailTarget | null>(null);
  const [detailReload, setDetailReload] = useState(0);
  const [form, setForm] = useState<FormTarget | null>(null);
  const [dayList, setDayList] = useState<Date | null>(null);
  const [fleetDay, setFleetDay] = useState<Date | null>(null);
  const [roomsDay, setRoomsDay] = useState<Date | null>(null);
  const [dispatchForm, setDispatchForm] = useState<{ readonly dispatch: CalendarDispatch | null; readonly defaults: DispatchDefaults } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [requestForm, setRequestForm] = useState(false);
  const [requestsHub, setRequestsHub] = useState<{ readonly tab: RequestsTab; readonly focusId: string | null } | null>(null);
  const [queueCount, setQueueCount] = useState(0);
  const [queueTick, setQueueTick] = useState(0);
  const [notice, setNotice] = useState('');
  const [pendingOpen, setPendingOpen] = useState(false);
  const { ref: bodyRef, width: bodyWidth } = useElementWidth<HTMLDivElement>();
  const narrow = useIsNarrow();
  const handledLink = useRef<string | null>(null);
  const handledDispatch = useRef<string | null>(null);
  const handledRequest = useRef<string | null>(null);

  useEffect(() => {
    const saved = loadPrefs();
    setPrefs(hideRooms && saved.tab === 'rooms' ? { ...saved, tab: 'calendar' } : saved);
    setPrefsReady(true);
  }, [hideRooms]);
  useEffect(() => {
    if (prefsReady) savePrefs(prefs);
  }, [prefs, prefsReady]);

  const boot = useCallback(async () => {
    setBootError('');
    try {
      const [loadedScope, loadedSettings] = await Promise.all([api.scope(), api.settings()]);
      setScope(loadedScope);
      setSettings(loadedSettings);
    } catch (cause) {
      setBootError(cause instanceof Error ? cause.message : 'Không tải được Lịch biểu.');
    }
  }, [api]);
  useEffect(() => {
    void boot();
  }, [boot]);

  const reloadSettings = useCallback(async () => {
    setSettings(await api.settings());
  }, [api]);

  // Mở chi tiết từ liên kết thông báo; đổi `?event=` khi đang ở trang thì mở lịch mới.
  useEffect(() => {
    if (initialEventId) setDetail({ eventId: initialEventId, occurrenceStart: initialOccurrence });
  }, [initialEventId, initialOccurrence]);

  // Mở lịch điều xe từ liên kết thông báo, một lần cho mỗi liên kết: sang tab Điều xe ở tuần/tháng của lịch, tìm lịch
  // trong khoảng tháng quanh `at` (API điều xe chỉ đọc theo khoảng; lịch đã đổi giờ trong tháng vẫn tìm thấy) rồi mở
  // hộp thoại của nó. Không thấy (đã huỷ, đã dời xa) thì báo một dòng, trang vẫn dùng được.
  useEffect(() => {
    if (!initialDispatchId || !scope || !settings || !prefsReady) return;
    const key = `${initialDispatchId}@${initialOccurrence ?? ''}`;
    if (handledDispatch.current === key) return;
    handledDispatch.current = key;
    const at = initialOccurrence ? new Date(initialOccurrence) : new Date();
    const day = startOfDay(Number.isNaN(at.getTime()) ? new Date() : at);
    setAnchor(day);
    setPrefs((current) => ({ ...current, tab: 'fleet' }));
    const span = viewRange('month', day);
    api
      .dispatches(span.from, span.to)
      .then(({ dispatches: found }) => {
        const dispatch = found.find((entry) => entry.id === initialDispatchId);
        if (!dispatch) {
          setNotice('Lịch điều xe này không còn (đã huỷ hoặc đã đổi).');
          return;
        }
        setAnchor(startOfDay(new Date(dispatch.startAt)));
        setDispatchForm({ dispatch, defaults: { startDate: toYmd(new Date(dispatch.startAt)), startTime: settings.dayStart, endTime: settings.dayEnd } });
      })
      .catch((cause: unknown) => setNotice(cause instanceof Error ? cause.message : 'Không mở được lịch điều xe.'));
  }, [api, initialDispatchId, initialOccurrence, prefsReady, scope, settings]);

  // Mở đăng ký xe từ liên kết thông báo, một lần cho mỗi mã: sang tab Điều xe và mở hộp đăng ký (người duyệt vào "Chờ duyệt").
  useEffect(() => {
    if (!initialFleetRequestId || !scope || !settings || !prefsReady) return;
    if (handledRequest.current === initialFleetRequestId) return;
    handledRequest.current = initialFleetRequestId;
    setPrefs((current) => ({ ...current, tab: 'fleet' }));
    setRequestsHub({ tab: scope.canApproveFleet === true ? 'queue' : 'mine', focusId: initialFleetRequestId });
  }, [initialFleetRequestId, prefsReady, scope, settings]);

  // Số đăng ký xe chờ duyệt (hiện trên nút của người duyệt); chỉ người có quyền duyệt gọi, lỗi thì bỏ qua (không có số).
  const approveCount = scope?.canApproveFleet === true && scope.fleetRequestsAvailable === true && prefs.tab === 'fleet';
  useEffect(() => {
    if (!approveCount) return undefined;
    let alive = true;
    api
      .fleetRequests('queue')
      .then((result) => alive && setQueueCount(result.requests.length))
      .catch(() => alive && setQueueCount(0));
    return () => {
      alive = false;
    };
  }, [api, approveCount, queueTick]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const view = prefs.view;
  const selfId = scope?.selfUserId ?? '';
  const userIds = useMemo(() => (scope ? effectiveUserIds(prefs.userIds, scope.people, selfId) : []), [scope, prefs.userIds, selfId]);
  const showSubject = userIds.length > 1;
  const range = useMemo(() => viewRange(view, anchor), [view, anchor]);
  const allSources = settings ? (['EVENT', ...settings.feeds.filter((feed) => feed.enabled).map((feed) => feed.source)] as CalendarSource[]) : prefs.sources;
  const sources = prefs.sources.filter((source) => allSources.includes(source));

  const itemsQuery = useMemo(
    () => ({
      from: range.from,
      to: range.to,
      userIds: userIds.length === 1 && userIds[0] === selfId ? undefined : userIds,
      sources: sources.length === allSources.length ? undefined : sources,
      typeIds: prefs.typeIds.length > 0 ? prefs.typeIds : undefined,
    }),
    [range.from, range.to, userIds, selfId, sources, allSources.length, prefs.typeIds],
  );
  const calendarOn = Boolean(scope && settings && prefsReady && prefs.tab === 'calendar');
  const loadedItems = useCalendarItems(api, calendarOn, itemsQuery);
  const items = useMemo<DisplayItem[]>(() => mergeItems(loadedItems.data).filter((item) => sources.includes(item.source)), [loadedItems.data, sources]);

  // Cột "Chờ duyệt": cùng kỳ, người xem và nguồn với lưới; không phụ thuộc bộ lọc loại lịch (loại lịch chỉ áp cho lịch EVENT).
  const pendingQuery = useMemo(() => ({ from: itemsQuery.from, to: itemsQuery.to, userIds: itemsQuery.userIds, sources: itemsQuery.sources }), [itemsQuery.from, itemsQuery.to, itemsQuery.userIds, itemsQuery.sources]);
  const loadedPending = useCalendarPending(api, calendarOn, pendingQuery);

  const pendingCounts = useMemo(() => pendingCountByDay(loadedPending.data), [loadedPending.data]);

  const weekRange = useMemo(() => viewRange('week', anchor), [anchor]);
  const roomsOn = Boolean(scope && settings && prefsReady && prefs.tab === 'rooms');
  const roomsRange = prefs.roomsView === 'week' ? weekRange : viewRange('month', anchor);
  const bookings = useRoomBookings(api, roomsOn, roomsRange.from, roomsRange.to, prefs.roomIds);
  const fleetOn = Boolean(scope && settings && prefsReady && prefs.tab === 'fleet');
  const fleetRange = prefs.fleetView === 'week' ? weekRange : viewRange('month', anchor);
  const dispatches = useDispatches(api, fleetOn, fleetRange.from, fleetRange.to, prefs.vehicleIds);
  // Danh mục xe và tài xế nhỏ nên luôn nạp: bấm một lịch điều xe trên tab Lịch mở ngay hộp thoại của nó.
  const fleetCatalog = useFleet(api, Boolean(scope && settings && prefsReady));

  const patchPrefs = (patch: Partial<CalendarPrefs>) => setPrefs((current) => ({ ...current, ...patch }));

  const step = (direction: -1 | 1) => {
    // Điều xe và Phòng họp mặc định xem theo tháng: mũi tên nhảy theo tháng; chỉ khi người dùng chọn lưới tuần mới nhảy theo tuần.
    if (prefs.tab === 'fleet') setAnchor(prefs.fleetView === 'week' ? addDays(anchor, 7 * direction) : addMonths(anchor, direction));
    else if (prefs.tab === 'rooms') setAnchor(prefs.roomsView === 'week' ? addDays(anchor, 7 * direction) : addMonths(anchor, direction));
    else if (view === 'week') setAnchor(addDays(anchor, 7 * direction));
    else if (view === 'day') setAnchor(addDays(anchor, direction));
    else setAnchor(addMonths(anchor, direction));
  };

  /** Mở lịch điều xe từ một mục trên tab Lịch: lấy bản đầy đủ theo khoảng giờ của mục rồi mở hộp thoại. */
  const openDispatchById = async (item: DisplayItem) => {
    try {
      const { dispatches: found } = await api.dispatches(item.startAt, item.endAt);
      const dispatch = found.find((entry) => entry.id === item.refId);
      if (dispatch) {
        setDayList(null);
        setDispatchForm({ dispatch, defaults: { startDate: toYmd(new Date(dispatch.startAt)), startTime: settings?.dayStart ?? '07:00', endTime: settings?.dayEnd ?? '19:00' } });
      } else setNotice('Lịch điều xe này không còn (đã huỷ hoặc đã đổi).');
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : 'Không mở được lịch điều xe.');
    }
  };

  const refresh = () => {
    loadedItems.reload();
    loadedPending.reload();
    bookings.reload();
    dispatches.reload();
  };

  const openItem = (item: DisplayItem) => {
    if (item.source === 'DISPATCH' && item.refId) {
      void openDispatchById(item);
      return;
    }
    const target = itemTarget(item);
    if (target?.kind === 'event') setDetail({ eventId: target.eventId, occurrenceStart: item.occurrenceStart });
    else if (target?.kind === 'link') navigate(target.href);
  };

  const openCreate = (defaults?: Partial<FormDefaults>) => {
    const startDate = defaults?.startDate ?? toYmd(view === 'day' || prefs.tab === 'rooms' ? anchor : today);
    const suggested = suggestStart(startDate, new Date());
    setDayList(null);
    setForm({ event: null, defaults: { startDate, startTime: suggested.startTime, endTime: suggested.endTime, ...defaults } });
  };

  const createOnDay = (day: Date) => openCreate({ startDate: toYmd(day) });
  const createAt = (day: Date, startMinutes: number) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    const end = Math.min(startMinutes + 60, 24 * 60 - 1);
    openCreate({ startDate: toYmd(day), startTime: `${pad(Math.floor(startMinutes / 60))}:${pad(startMinutes % 60)}`, endTime: `${pad(Math.floor(end / 60))}:${pad(end % 60)}` });
  };

  const saved = () => {
    const editing = Boolean(form?.event);
    setForm(null);
    setNotice(editing ? 'Đã lưu thay đổi.' : 'Đã tạo lịch.');
    refresh();
    if (editing) setDetailReload((value) => value + 1);
    else setDetail(null);
  };

  if (bootError) {
    return (
      <div className={`${styles.screen} ${embedded ? styles.screenEmbedded : ''}`}>
        <div className={styles.fullNotice}>
          <Notice kind="error">{bootError}</Notice>
          <button type="button" className={ui.btnPrimary} onClick={() => void boot()}>
            Thử lại
          </button>
        </div>
      </div>
    );
  }
  if (!scope || !settings) {
    return (
      <div className={`${styles.screen} ${embedded ? styles.screenEmbedded : ''}`}>
        <p className={styles.loadingFull}>
          <Loader2 size={18} className={ui.spin} aria-hidden /> Đang tải Lịch biểu...
        </p>
      </div>
    );
  }

  const pendingEligibleNow = pendingEligible(scope.people.length, loadedPending.data.length);
  const pendingShown = prefs.showPending && pendingEligibleNow;
  // Vùng lịch hẹp: cột "Chờ duyệt" xuống dưới lưới và thu gọn (bề rộng chưa đo được thì coi là đủ rộng).
  const pendingStacked = bodyWidth !== null && bodyWidth < PENDING_SIDE_MIN_WIDTH;
  const dayItems = dayList ? (groupByDay(items, viewDays('month', dayList)).get(toYmd(dayList)) ?? []) : [];
  const tabs: readonly { readonly id: CalendarTab; readonly label: string; readonly icon: typeof CalendarDays }[] = [
    { id: 'calendar', label: 'Lịch', icon: CalendarDays },
    ...(hideRooms ? [] : [{ id: 'rooms' as const, label: 'Phòng họp', icon: DoorOpen }]),
    { id: 'fleet', label: 'Điều xe', icon: Car },
  ];
  // Điều chỉnh, điều xe trực tiếp: theo cấu hình "Người điều chỉnh lịch điều xe" của Lịch biểu (máy chủ tính sẵn), không tự có theo quyền cấu hình.
  const canDispatch = scope.canDispatch === true;
  // Bản máy chủ cũ không trả `canCreate`: giữ nguyên (hiện nút), máy chủ vẫn từ chối khi người không có quyền lưu.
  const canCreate = scope.canCreate !== false;
  const canRequestFleet = scope.canRequestFleet === true && scope.fleetRequestsEnabled === true;
  const canApproveFleet = scope.canApproveFleet === true && scope.fleetRequestsAvailable === true;
  const requestsLabel = canApproveFleet ? (queueCount > 0 ? `Chờ duyệt (${queueCount})` : 'Chờ duyệt') : scope.canRequestFleet === true && scope.fleetRequestsAvailable === true ? 'Đăng ký của tôi' : null;
  const requestDefaults = { startDate: toYmd(anchor), dayStart: settings.dayStart, dayEnd: settings.dayEnd };
  const openDispatch = (dispatch: CalendarDispatch | null, defaults: Partial<DispatchDefaults> = {}) => {
    const startDate = defaults.startDate ?? toYmd(anchor);
    setDispatchForm({ dispatch, defaults: { startDate, startTime: defaults.startTime ?? settings.dayStart, endTime: defaults.endTime ?? settings.dayEnd, vehicleId: defaults.vehicleId } });
  };

  return (
    <div className={`${styles.screen} ${embedded ? styles.screenEmbedded : ''}`}>
      <nav className={styles.sideTabs} aria-label="Lịch biểu">
        {tabs.map((tab) => (
          <button key={tab.id} type="button" className={`${styles.sideTab} ${prefs.tab === tab.id ? styles.sideTabActive : ''}`} aria-current={prefs.tab === tab.id ? 'page' : undefined} onClick={() => patchPrefs({ tab: tab.id })}>
            <AppIcon slot={`sidebar.calendar.${tab.id}`} fallback={tab.icon} size={17} /> {tab.label}
          </button>
        ))}
      </nav>
      <section className={styles.main} aria-label={prefs.tab === 'calendar' ? 'Lịch' : prefs.tab === 'fleet' ? 'Điều xe' : 'Phòng họp'}>
        {notice ? (
          <div className={styles.toast} role="status">
            {notice}
          </div>
        ) : null}
        {prefs.tab === 'calendar' ? (
          <>
            <CalendarToolbar
              view={view}
              anchor={anchor}
              people={scope.people}
              selfUserId={selfId}
              selectedUserIds={userIds}
              settings={settings}
              sources={sources}
              typeIds={prefs.typeIds}
              canManage={scope.canManage}
              canCreate={canCreate}
              pendingToggle={pendingEligibleNow ? { on: prefs.showPending, count: loadedPending.data.length, onToggle: () => patchPrefs({ showPending: !prefs.showPending }) } : null}
              onViewChange={(next: CalendarViewKind) => patchPrefs({ view: next })}
              onToday={() => setAnchor(today)}
              onStep={step}
              onJump={setAnchor}
              onUsersChange={(ids) => patchPrefs({ userIds: ids })}
              onSourcesChange={(next) => patchPrefs({ sources: next })}
              onTypeIdsChange={(next) => patchPrefs({ typeIds: next })}
              onOpenSettings={() => setSettingsOpen(true)}
              onCreate={() => openCreate()}
            />
            {loadedItems.error ? (
              <Notice kind="error">
                {loadedItems.error}{' '}
                <button type="button" className={ui.linkBtn} onClick={loadedItems.reload}>
                  Thử lại
                </button>
              </Notice>
            ) : null}
            <div ref={bodyRef} className={pendingStyles.host}>
              <div className={pendingStyles.layout}>
                <div className={pendingStyles.grid}>
                <div className={styles.viewArea} aria-busy={loadedItems.loading}>
                  {loadedItems.loading ? <span className={styles.busy}><Loader2 size={14} className={ui.spin} aria-hidden /> Đang tải...</span> : null}
                  {view === 'month' ? (
                    <MonthView items={items} anchor={anchor} today={today} showSubject={showSubject} narrow={narrow} canCreate={canCreate} pendingCounts={pendingCounts} onOpenItem={openItem} onCreateOnDay={createOnDay} onOpenDay={setDayList} />
                  ) : view === 'agenda' ? (
                    <AgendaView items={items} anchor={anchor} today={today} showSubject={showSubject} onOpenItem={openItem} />
                  ) : (
                    <TimeGridView
                      items={items}
                      days={viewDays(view, anchor)}
                      today={today}
                      dayStart={settings.dayStart}
                      dayEnd={settings.dayEnd}
                      showSubject={showSubject}
                      canCreate={canCreate}
                      onOpenItem={openItem}
                      onCreateAt={createAt}
                    />
                  )}
                </div>
                </div>
                {pendingShown ? (
                  <div className={pendingStyles.side}>
                    <PendingPanel
                      items={loadedPending.data}
                      loading={loadedPending.loading}
                      error={loadedPending.error}
                      collapsible={pendingStacked}
                      open={pendingOpen}
                      onToggle={() => setPendingOpen((value) => !value)}
                      onOpen={navigate}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          </>
        ) : prefs.tab === 'fleet' ? (
          <>
            {dispatches.error ? <Notice kind="error">{dispatches.error}</Notice> : null}
            {fleetCatalog.error ? <Notice kind="error">{fleetCatalog.error}</Notice> : null}
            <FleetView
              vehicles={fleetCatalog.fleet.vehicles}
              drivers={fleetCatalog.fleet.drivers}
              dispatches={dispatches.data}
              anchor={anchor}
              today={today}
              vehicleIds={prefs.vehicleIds}
              driverIds={prefs.driverIds}
              myDriverId={fleetCatalog.fleet.drivers.find((driver) => driver.active && driver.userId !== null && driver.userId === selfId)?.id ?? null}
              mode={prefs.fleetView}
              narrow={narrow}
              canDispatch={canDispatch}
              canRequest={canRequestFleet}
              requestsLabel={requestsLabel}
              onRequest={() => setRequestForm(true)}
              onOpenRequests={() => setRequestsHub({ tab: canApproveFleet ? 'queue' : 'mine', focusId: null })}
              loading={dispatches.loading}
              onModeChange={(next) => patchPrefs({ fleetView: next })}
              onOpenDay={setFleetDay}
              onVehicleIdsChange={(next) => patchPrefs({ vehicleIds: next })}
              onDriverIdsChange={(next) => patchPrefs({ driverIds: next })}
              onToday={() => setAnchor(today)}
              onStep={step}
              onCreate={() => openDispatch(null)}
              onCreateInCell={(vehicle, day) => openDispatch(null, { startDate: toYmd(day), vehicleId: vehicle?.id })}
              onOpenDispatch={(item) => openDispatch(item)}
            />
          </>
        ) : (
          <>
            {bookings.error ? <Notice kind="error">{bookings.error}</Notice> : null}
            <RoomsView
              rooms={settings.rooms}
              bookings={bookings.data}
              anchor={anchor}
              today={today}
              roomIds={prefs.roomIds}
              mode={prefs.roomsView}
              narrow={narrow}
              canBook={scope.canBookRooms}
              loading={bookings.loading}
              onModeChange={(next) => patchPrefs({ roomsView: next })}
              onOpenDay={setRoomsDay}
              onCreateOnDay={(day) => openCreate({ startDate: toYmd(day) })}
              onRoomIdsChange={(next) => patchPrefs({ roomIds: next })}
              onToday={() => setAnchor(today)}
              onStep={step}
              onCreate={() => openCreate()}
              onCreateInCell={(room, day) => {
                const slot = firstFreeSlot(bookings.data, room.id, day, settings.dayStart, settings.dayEnd);
                openCreate({ startDate: toYmd(day), startTime: slot.startTime, endTime: slot.endTime, roomId: room.id });
              }}
              onOpenBooking={(booking) => setDetail({ eventId: booking.eventId, occurrenceStart: booking.occurrenceStart })}
            />
          </>
        )}
      </section>

      {dayList ? (
        <DayListDialog
          day={dayList}
          items={dayItems}
          pending={pendingOnDay(loadedPending.data, toYmd(dayList))}
          showSubject={showSubject}
          canCreate={canCreate}
          onOpenItem={(item) => {
            setDayList(null);
            openItem(item);
          }}
          onOpenPending={navigate}
          onCreate={() => openCreate({ startDate: toYmd(dayList) })}
          onClose={() => setDayList(null)}
        />
      ) : null}
      {fleetDay ? (
        <FleetDayDialog
          day={fleetDay}
          dispatches={dispatches.data}
          vehicles={fleetCatalog.fleet.vehicles}
          now={new Date()}
          canDispatch={canDispatch}
          onOpen={(item) => {
            setFleetDay(null);
            openDispatch(item);
          }}
          onCreate={(day) => {
            setFleetDay(null);
            openDispatch(null, { startDate: toYmd(day) });
          }}
          onClose={() => setFleetDay(null)}
        />
      ) : null}
      {roomsDay ? (
        <RoomDayDialog
          day={roomsDay}
          bookings={bookings.data}
          rooms={settings.rooms}
          canBook={scope.canBookRooms}
          onOpen={(booking) => {
            setRoomsDay(null);
            setDetail({ eventId: booking.eventId, occurrenceStart: booking.occurrenceStart });
          }}
          onCreate={(day) => {
            setRoomsDay(null);
            openCreate({ startDate: toYmd(day) });
          }}
          onClose={() => setRoomsDay(null)}
        />
      ) : null}
      {detail ? (
        <EventDetailPanel
          api={api}
          scope={scope}
          settings={settings}
          eventId={detail.eventId}
          occurrenceStart={detail.occurrenceStart}
          reloadKey={detailReload}
          onClose={() => setDetail(null)}
          onLoaded={(event) => {
            // Mở từ liên kết thông báo: đưa lịch tới tháng/tuần của lịch đó, một lần cho mỗi liên kết.
            const linkKey = `${event.id}@${initialOccurrence ?? ''}`;
            if (initialEventId === event.id && handledLink.current !== linkKey) {
              handledLink.current = linkKey;
              setAnchor(startOfDay(new Date(detail.occurrenceStart ?? event.startAt)));
            }
          }}
          onEdit={(event) => setForm({ event, defaults: { startDate: toYmd(new Date(event.startAt)) } })}
          onChanged={(deleted) => {
            refresh();
            if (deleted) {
              setDetail(null);
              setNotice('Đã xoá lịch.');
            }
          }}
        />
      ) : null}
      {form ? <EventFormDialog api={api} scope={scope} settings={settings} event={form.event} defaults={form.defaults} onSaved={saved} onClose={() => setForm(null)} /> : null}
      {dispatchForm ? (
        <DispatchDialog
          api={api}
          fleet={fleetCatalog.fleet}
          people={scope.people}
          dispatch={dispatchForm.dispatch}
          defaults={dispatchForm.defaults}
          canDispatch={canDispatch}
          onSaved={(message) => {
            setDispatchForm(null);
            setNotice(message);
            dispatches.reload();
            loadedItems.reload();
          }}
          onClose={() => setDispatchForm(null)}
        />
      ) : null}
      {requestForm ? (
        <FleetRequestDialog
          api={api}
          fleet={fleetCatalog.fleet}
          request={null}
          defaults={requestDefaults}
          selfUserId={selfId}
          onSaved={(message) => {
            setRequestForm(false);
            setNotice(message);
            setQueueTick((value) => value + 1);
          }}
          onClose={() => setRequestForm(false)}
        />
      ) : null}
      {requestsHub ? (
        <FleetRequestsDialog
          api={api}
          fleet={fleetCatalog.fleet}
          canRequest={scope.canRequestFleet === true}
          canApprove={canApproveFleet}
          canAdjust={canDispatch}
          enabled={scope.fleetRequestsEnabled === true}
          selfUserId={selfId}
          defaults={requestDefaults}
          initialTab={requestsHub.tab}
          focusRequestId={requestsHub.focusId}
          onChanged={(message) => {
            setNotice(message);
            setQueueTick((value) => value + 1);
            dispatches.reload();
            loadedItems.reload();
          }}
          onClose={() => setRequestsHub(null)}
        />
      ) : null}
      {settingsOpen && scope.canManage ? (
        <SettingsDialog
          api={api}
          settings={settings}
          people={scope.people}
          reload={reloadSettings}
          onFleetChanged={() => {
            fleetCatalog.reload();
            void boot();
          }}
          onClose={() => {
            setSettingsOpen(false);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}
