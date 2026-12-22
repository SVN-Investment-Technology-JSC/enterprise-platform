import type {
  CalendarEvent,
  CalendarItem,
  CalendarPeopleTree,
  CalendarScope,
  CalendarSettings,
} from '@enterprise-platform/contracts-calendar';
import type { CalendarApi } from '../lib/calendar-api';

/** Dữ liệu giả cho test (không gọi máy chủ). Thời điểm dựng theo giờ địa phương để khớp logic hiển thị. */

export const ME = 'u-me';
export const AN = 'u-an';
export const BINH = 'u-binh';

export const at = (y: number, m: number, d: number, h = 0, min = 0): string => new Date(y, m - 1, d, h, min).toISOString();

export function makeItem(overrides: Partial<CalendarItem> & { readonly key: string }): CalendarItem {
  return {
    source: 'EVENT',
    refId: overrides.key,
    occurrenceStart: null,
    title: overrides.key,
    startAt: at(2026, 12, 1, 9),
    endAt: at(2026, 12, 1, 10),
    allDay: false,
    color: '#2563eb',
    subjectUserId: ME,
    subjectName: 'Tôi',
    masked: false,
    roomName: null,
    typeName: null,
    link: null,
    ...overrides,
  };
}

export const SETTINGS: CalendarSettings = {
  eventTypes: [
    { id: 't-meet', name: 'Họp', color: '#2563eb', builtin: true, active: true, sortOrder: 1 },
    { id: 't-work', name: 'Công việc', color: '#16a34a', builtin: false, active: true, sortOrder: 2 },
  ],
  feeds: [
    { source: 'LEAVE', enabled: true, color: '#f59e0b' },
    { source: 'TRIP', enabled: true, color: '#8b5cf6' },
    { source: 'BIRTHDAY', enabled: false, color: '#ec4899' },
    { source: 'HOLIDAY', enabled: true, color: '#dc2626' },
    { source: 'DISPATCH', enabled: true, color: '#14b8a6' },
  ],
  rooms: [
    { id: 'r-1', name: 'Phòng họp A', location: 'Tầng 2', capacity: 10, equipment: ['Máy chiếu'], color: '#0ea5e9', active: true, sortOrder: 1, note: null },
    { id: 'r-2', name: 'Phòng họp B', location: null, capacity: null, equipment: [], color: '#14b8a6', active: true, sortOrder: 2, note: null },
  ],
  tools: [{ id: 'tool-1', name: 'Micro', active: true, sortOrder: 1 }],
  defaultReminderMinutes: [15],
  everyoneCanBookRooms: true,
  dayStart: '08:00',
  dayEnd: '18:00',
};

export const SCOPE_STAFF: CalendarScope = {
  selfUserId: ME,
  canViewAll: false,
  canManage: false,
  canBookRooms: true,
  people: [{ userId: ME, name: 'Hồ Thọ', positionName: 'Nhân viên', unitId: 'unit-a', unitName: 'Phòng A', relation: 'SELF' }],
};

export const SCOPE_MANAGER: CalendarScope = {
  selfUserId: ME,
  canViewAll: false,
  canManage: true,
  canBookRooms: true,
  people: [
    { userId: ME, name: 'Hồ Thọ', positionName: 'Trưởng phòng', unitId: 'unit-a', unitName: 'Phòng A', relation: 'SELF' },
    { userId: AN, name: 'Nguyễn Văn An', positionName: 'Nhân viên', unitId: 'unit-a', unitName: 'Phòng A', relation: 'SUBORDINATE' },
    { userId: BINH, name: 'Trần Thị Bình', positionName: 'Kế toán', unitId: 'unit-b', unitName: 'Phòng B', relation: 'SUBORDINATE' },
  ],
};

export const PEOPLE_TREE: CalendarPeopleTree = {
  units: [
    { id: 'unit-root', name: 'Công ty', parentId: null, sortOrder: 1 },
    { id: 'unit-a', name: 'Phòng A', parentId: 'unit-root', sortOrder: 1 },
    { id: 'unit-a1', name: 'Tổ A1', parentId: 'unit-a', sortOrder: 1 },
    { id: 'unit-b', name: 'Phòng B', parentId: 'unit-root', sortOrder: 2 },
  ],
  people: [
    { userId: ME, name: 'Hồ Thọ', positionName: 'Trưởng phòng', unitId: 'unit-a' },
    { userId: AN, name: 'Nguyễn Văn An', positionName: 'Nhân viên', unitId: 'unit-a1' },
    { userId: BINH, name: 'Trần Thị Bình', positionName: 'Kế toán', unitId: 'unit-b' },
    { userId: 'u-cuong', name: 'Lê Cường', positionName: null, unitId: null },
  ],
};

export function makeEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'e-1',
    title: 'Họp giao ban',
    typeId: 't-meet',
    typeName: 'Họp',
    color: '#2563eb',
    allDay: false,
    startAt: at(2026, 12, 1, 9),
    endAt: at(2026, 12, 1, 10),
    mode: 'ONLINE',
    onlineUrl: 'https://meet.example.com/abc',
    location: null,
    description: 'Nội dung giao ban tuần',
    isPrivate: false,
    isAnonymous: false,
    roomId: null,
    roomName: null,
    toolIds: [],
    expectedAttendees: null,
    attendees: [
      { userId: ME, name: 'Hồ Thọ', role: 'HOST', response: 'ACCEPTED' },
      { userId: AN, name: 'Nguyễn Văn An', role: 'ATTENDEE', response: 'PENDING' },
    ],
    recurrence: { frequency: 'NONE', interval: 1 },
    reminderMinutes: [15],
    createdBy: ME,
    createdByName: 'Hồ Thọ',
    createdAt: at(2026, 11, 20),
    updatedAt: at(2026, 11, 20),
    canEdit: true,
    ...overrides,
  };
}

/** API giả: mỗi hàm là `jest.fn` để test kiểm tra lời gọi. Truyền `overrides` để đổi kết quả. */
export function fakeApi(overrides: Partial<Record<keyof CalendarApi, unknown>> = {}): { readonly [K in keyof CalendarApi]: jest.Mock } {
  const base: Record<keyof CalendarApi, jest.Mock> = {
    scope: jest.fn(async () => SCOPE_STAFF),
    createMeetingRoom: jest.fn(async () => ({ url: 'https://erp.test/meet/k3m9x2tq7d4h' })),
    peopleTree: jest.fn(async () => PEOPLE_TREE),
    items: jest.fn(async () => ({ items: [] })),
    pending: jest.fn(async () => ({ items: [] })),
    event: jest.fn(async () => makeEvent()),
    createEvent: jest.fn(async () => makeEvent()),
    updateEvent: jest.fn(async () => makeEvent()),
    deleteEvent: jest.fn(async () => undefined),
    respond: jest.fn(async () => undefined),
    roomBookings: jest.fn(async () => ({ bookings: [] })),
    settings: jest.fn(async () => SETTINGS),
    updateSettings: jest.fn(async () => undefined),
    saveEventType: jest.fn(async () => ({})),
    deleteEventType: jest.fn(async () => undefined),
    saveRoom: jest.fn(async () => ({})),
    deleteRoom: jest.fn(async () => undefined),
    saveTool: jest.fn(async () => ({})),
    deleteTool: jest.fn(async () => undefined),
    fleet: jest.fn(async () => ({ vehicles: [], drivers: [] })),
    saveVehicle: jest.fn(async () => ({})),
    deleteVehicle: jest.fn(async () => undefined),
    saveDriver: jest.fn(async () => ({})),
    deleteDriver: jest.fn(async () => undefined),
    dispatches: jest.fn(async () => ({ dispatches: [] })),
    createDispatch: jest.fn(async () => ({})),
    createDispatches: jest.fn(async () => ({ dispatches: [] })),
    updateDispatch: jest.fn(async () => ({})),
    cancelDispatch: jest.fn(async () => undefined),
    restoreDispatch: jest.fn(async () => ({})),
    dispatchHistory: jest.fn(async () => ({ available: true, level: 'full', requestId: null, entries: [] })),
    fleetRequests: jest.fn(async () => ({ requests: [] })),
    fleetRequest: jest.fn(async () => ({})),
    createFleetRequest: jest.fn(async () => ({})),
    updateFleetRequest: jest.fn(async () => ({})),
    cancelFleetRequest: jest.fn(async () => ({})),
    approveFleetRequest: jest.fn(async () => ({})),
    approveFleetRequests: jest.fn(async () => ({ requests: [] })),
    rejectFleetRequest: jest.fn(async () => ({})),
    returnFleetRequest: jest.fn(async () => ({})),
    fleetRequestSettings: jest.fn(async () => ({ available: true, enabled: true, approvers: [], adjustersAvailable: true, adjusters: [], notifyUsers: [] })),
    updateFleetRequestSettings: jest.fn(async () => ({ available: true, enabled: true, approvers: [], adjustersAvailable: true, adjusters: [], notifyUsers: [] })),
    attendeeGroups: jest.fn(async () => []),
    saveAttendeeGroup: jest.fn(async (body: { id?: string; name: string; userIds: string[] }) => ({ id: body.id ?? 'g-new', name: body.name, userIds: body.userIds })),
    deleteAttendeeGroup: jest.fn(async () => undefined),
  };
  for (const [key, value] of Object.entries(overrides)) base[key as keyof CalendarApi] = value as jest.Mock;
  return base;
}
