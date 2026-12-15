import { CALENDAR_SOURCES, type CalendarSource } from '@enterprise-platform/contracts-calendar';
import type { CalendarViewKind } from './calendar-layout';

/** Lựa chọn xem lịch ghi nhớ ở trình duyệt (chỉ tiện lợi; chặn lưu trữ thì dùng mặc định). */

export type CalendarTab = 'calendar' | 'rooms' | 'fleet';
export type FleetViewMode = 'month' | 'week';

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
  /** Cách xem tab Điều xe: lưới tháng (mặc định) hoặc lưới tuần theo xe. */
  readonly fleetView: FleetViewMode;
  /** Hiện cột "Chờ duyệt" tổng hợp cạnh lịch. Mặc định TẮT (đơn chờ duyệt xem trong hộp của từng ngày); cột tự ẩn khi không có gì để hiện. */
  readonly showPending: boolean;
}

export const PREFS_KEY = 'ep.calendar.prefs.v1';
/** 2: có nguồn "Điều xe". 3: cột "Chờ duyệt" mặc định tắt (lựa chọn lưu từ bản 2 trở về trước bị đặt lại về tắt). */
const PREFS_VERSION = 3;
export const DEFAULT_PREFS: CalendarPrefs = { tab: 'calendar', view: 'month', userIds: [], sources: CALENDAR_SOURCES, typeIds: [], roomIds: [], vehicleIds: [], fleetView: 'month', showPending: false };

const VIEWS: readonly CalendarViewKind[] = ['month', 'week', 'day', 'agenda'];
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);

export function parsePrefs(raw: unknown): CalendarPrefs {
  if (!raw || typeof raw !== 'object') return DEFAULT_PREFS;
  const data = raw as Record<string, unknown>;
  const stored = strings(data.sources).filter((entry): entry is CalendarSource => (CALENDAR_SOURCES as readonly string[]).includes(entry));
  // Lựa chọn lưu từ bản chưa có nguồn "Điều xe" (không có `v`): thêm vào để người dùng cũ vẫn thấy lịch điều xe.
  const sources = stored.length > 0 && (typeof data.v !== 'number' || data.v < 2) && !stored.includes('DISPATCH') ? [...stored, 'DISPATCH' as CalendarSource] : stored;
  return {
    tab: data.tab === 'rooms' ? 'rooms' : data.tab === 'fleet' ? 'fleet' : 'calendar',
    view: VIEWS.includes(data.view as CalendarViewKind) ? (data.view as CalendarViewKind) : DEFAULT_PREFS.view,
    userIds: strings(data.userIds),
    sources: sources.length > 0 ? sources : DEFAULT_PREFS.sources,
    typeIds: strings(data.typeIds),
    roomIds: strings(data.roomIds),
    vehicleIds: strings(data.vehicleIds),
    fleetView: data.fleetView === 'week' ? 'week' : 'month',
    // Chỉ nhận lựa chọn đã lưu từ bản 3 trở đi; bản trước mặc định bật nên bỏ qua.
    showPending: typeof data.v === 'number' && data.v >= 3 && data.showPending === true,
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
