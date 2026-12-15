import { CALENDAR_SOURCES, type CalendarSource } from '@enterprise-platform/contracts-calendar';
import type { CalendarViewKind } from './calendar-layout';

/** Lựa chọn xem lịch ghi nhớ ở trình duyệt (chỉ tiện lợi; chặn lưu trữ thì dùng mặc định). */

export type CalendarTab = 'calendar' | 'rooms' | 'fleet';
/** Cách xem tab Điều xe: lưới tháng (mặc định), lưới tuần theo xe, hoặc danh sách chuyến trong tháng. */
export type FleetViewMode = 'month' | 'week' | 'list';
/** Cách xem tab Phòng họp: lưới tháng (mặc định) hoặc lưới tuần theo phòng. */
export type RoomsViewMode = 'month' | 'week';

export interface CalendarPrefs {
  readonly tab: CalendarTab;
  readonly view: CalendarViewKind;
  /** Người đang xem; rỗng = chỉ mình. */
  readonly userIds: readonly string[];
  /** Nguồn đang hiện. */
  readonly sources: readonly CalendarSource[];
  /** Loại lịch đang lọc; rỗng = tất cả. */
  readonly typeIds: readonly string[];
  /** Phòng đang lọc ở tab Phòng họp; rỗng = tất cả. */
  readonly roomIds: readonly string[];
  /** Xe đang lọc ở tab Điều xe; rỗng = tất cả. */
  readonly vehicleIds: readonly string[];
  /** Tài xế đang lọc ở tab Điều xe; rỗng = tất cả. */
  readonly driverIds: readonly string[];
  readonly fleetView: FleetViewMode;
  readonly roomsView: RoomsViewMode;
  /** Hiện cột "Chờ duyệt" cạnh lịch (đơn nghỉ, công tác chưa duyệt). Mặc định bật; cột tự ẩn khi không có gì để hiện. */
  readonly showPending: boolean;
}

export const PREFS_KEY = 'ep.calendar.prefs.v1';
/** 2: có nguồn "Điều xe". 3: tab Điều xe và Phòng họp mặc định xem theo tháng (lựa chọn tuần lưu từ trước bị bỏ, vì chưa phân biệt được ai tự chọn). */
const PREFS_VERSION = 3;
export const DEFAULT_PREFS: CalendarPrefs = { tab: 'calendar', view: 'month', userIds: [], sources: CALENDAR_SOURCES, typeIds: [], roomIds: [], vehicleIds: [], driverIds: [], fleetView: 'month', roomsView: 'month', showPending: true };

const VIEWS: readonly CalendarViewKind[] = ['month', 'week', 'day', 'agenda'];
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);

export function parsePrefs(raw: unknown): CalendarPrefs {
  if (!raw || typeof raw !== 'object') return DEFAULT_PREFS;
  const data = raw as Record<string, unknown>;
  const stored = strings(data.sources).filter((entry): entry is CalendarSource => (CALENDAR_SOURCES as readonly string[]).includes(entry));
  // Lựa chọn lưu từ bản chưa có nguồn "Điều xe" (không có `v`): thêm vào để người dùng cũ vẫn thấy lịch điều xe.
  const sources = stored.length > 0 && (typeof data.v !== 'number' || data.v < 2) && !stored.includes('DISPATCH') ? [...stored, 'DISPATCH' as CalendarSource] : stored;
  // Lựa chọn lưu từ bản trước v3 không nói được là người dùng tự chọn hay mặc định cũ: cho về tháng.
  const keepViews = typeof data.v === 'number' && data.v >= 3;
  return {
    tab: data.tab === 'rooms' ? 'rooms' : data.tab === 'fleet' ? 'fleet' : 'calendar',
    view: VIEWS.includes(data.view as CalendarViewKind) ? (data.view as CalendarViewKind) : DEFAULT_PREFS.view,
    userIds: strings(data.userIds),
    sources: sources.length > 0 ? sources : DEFAULT_PREFS.sources,
    typeIds: strings(data.typeIds),
    roomIds: strings(data.roomIds),
    vehicleIds: strings(data.vehicleIds),
    driverIds: strings(data.driverIds),
    fleetView: keepViews && (data.fleetView === 'week' || data.fleetView === 'list') ? data.fleetView : 'month',
    roomsView: keepViews && data.roomsView === 'week' ? 'week' : 'month',
    showPending: data.showPending !== false,
  };
}

export function loadPrefs(): CalendarPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    return raw ? parsePrefs(JSON.parse(raw)) : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: CalendarPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs, v: PREFS_VERSION }));
  } catch {
    // Trình duyệt chặn lưu trữ: lựa chọn chỉ giữ đến khi tải lại trang.
  }
}
