import { at, makeEvent, SETTINGS } from '../test-support/fixtures';
import {
  assignRole,
  DEFAULT_RECURRENCE,
  emptyForm,
  formFromEvent,
  hasErrors,
  isFormDirty,
  lockedForRole,
  recurrenceOf,
  shiftEndWithStart,
  suggestStart,
  toSaveRequest,
  validateForm,
  type EventForm,
} from './event-form-model';

const base = (): EventForm => ({ ...emptyForm('u-me', SETTINGS, { startDate: '2026-12-01', startTime: '09:00', endTime: '10:00' }), title: 'Họp giao ban' });

describe('khởi tạo form', () => {
  it('mặc định: loại đầu tiên đang bật, chủ trì là mình, nhắc theo cấu hình, 07:30-17:00', () => {
    const form = emptyForm('u-me', SETTINGS, { startDate: '2026-12-01' });
    expect(form).toMatchObject({ typeId: 't-meet', hostIds: ['u-me'], reminders: [15], startTime: '07:30', endTime: '17:00', endDate: '2026-12-01', mode: 'OFFLINE', notify: true });
  });

  it('nhận phòng và giờ từ ô đã bấm', () => {
    const form = emptyForm('u-me', SETTINGS, { startDate: '2026-12-02', startTime: '14:30', endTime: '15:30', roomId: 'r-2' });
    expect(form).toMatchObject({ roomId: 'r-2', startTime: '14:30', endTime: '15:30' });
  });

  it('suggestStart: luôn 07:30 đến 17:00, không phụ thuộc hôm nay hay giờ hiện tại', () => {
    expect(suggestStart()).toEqual({ startTime: '07:30', endTime: '17:00' });
  });

  it('có giờ bắt đầu gợi ý mà không có giờ kết thúc thì kéo dài 1 giờ; có cả hai thì giữ nguyên', () => {
    expect(emptyForm('u-me', SETTINGS, { startDate: '2026-12-01', startTime: '14:30' })).toMatchObject({ startTime: '14:30', endTime: '15:30' });
    expect(emptyForm('u-me', SETTINGS, { startDate: '2026-12-01', startTime: '14:30', endTime: '16:00' })).toMatchObject({ startTime: '14:30', endTime: '16:00' });
  });
});

describe('kiểm tra form', () => {
  it('form hợp lệ thì không có lỗi', () => {
    expect(hasErrors(validateForm(base()))).toBe(false);
  });

  it('tiêu đề bắt buộc', () => {
    expect(validateForm({ ...base(), title: '   ' }).title).toMatch(/tiêu đề/i);
  });

  it('giờ kết thúc phải sau giờ bắt đầu; cả ngày thì không xét giờ', () => {
    expect(validateForm({ ...base(), endTime: '08:00' }).endTime).toBeDefined();
    expect(validateForm({ ...base(), endTime: '09:00' }).endTime).toBeDefined();
    expect(validateForm({ ...base(), allDay: true, endTime: '08:00' }).endTime).toBeUndefined();
  });

  it('ngày kết thúc không được trước ngày bắt đầu', () => {
    expect(validateForm({ ...base(), endDate: '2026-11-30' }).endDate).toBeDefined();
    expect(validateForm({ ...base(), startDate: '' }).startDate).toBeDefined();
  });

  it('đường dẫn họp trực tuyến phải là http(s); trực tiếp thì bỏ qua', () => {
    expect(validateForm({ ...base(), mode: 'ONLINE', onlineUrl: `${'java'}script:alert(1)` }).onlineUrl).toBeDefined();
    expect(validateForm({ ...base(), mode: 'ONLINE', onlineUrl: 'https://meet.example.com/x' }).onlineUrl).toBeUndefined();
    expect(validateForm({ ...base(), mode: 'OFFLINE', onlineUrl: 'rác' }).onlineUrl).toBeUndefined();
  });

  it('số người dự kiến là số nguyên dương', () => {
    expect(validateForm({ ...base(), expected: '0' }).expected).toBeDefined();
    expect(validateForm({ ...base(), expected: '12' }).expected).toBeUndefined();
  });

  it('lịch lặp: khoảng cách, thứ trong tuần, kết thúc theo ngày/số lần', () => {
    const weekly = { ...DEFAULT_RECURRENCE, frequency: 'WEEKLY' as const };
    expect(validateForm({ ...base(), recurrence: weekly }).byWeekday).toBeDefined();
    expect(validateForm({ ...base(), recurrence: { ...weekly, byWeekday: [1], interval: '0' } }).interval).toBeDefined();
    expect(validateForm({ ...base(), recurrence: { ...weekly, byWeekday: [1], endKind: 'UNTIL', until: '2026-11-01' } }).until).toBeDefined();
    expect(validateForm({ ...base(), recurrence: { ...weekly, byWeekday: [1], endKind: 'COUNT', count: '' } }).count).toBeDefined();
    expect(hasErrors(validateForm({ ...base(), recurrence: { ...weekly, byWeekday: [1, 3], endKind: 'COUNT', count: '10' } }))).toBe(false);
  });
});

describe('ghép request', () => {
  it('lịch thường: giờ ISO, trực tiếp chỉ gửi địa điểm, người theo vai trò', () => {
    const request = toSaveRequest({ ...base(), location: ' Phòng 1 ', onlineUrl: 'https://x.y', attendeeIds: ['u-an'], expected: '8', toolIds: ['tool-1'], roomId: 'r-1' });
    expect(request).toMatchObject({
      title: 'Họp giao ban',
      typeId: 't-meet',
      allDay: false,
      startAt: at(2026, 12, 1, 9),
      endAt: at(2026, 12, 1, 10),
      mode: 'OFFLINE',
      location: 'Phòng 1',
      onlineUrl: null,
      roomId: 'r-1',
      expectedAttendees: 8,
      toolIds: ['tool-1'],
      hostUserIds: ['u-me'],
      supportUserIds: [],
      attendeeUserIds: ['u-an'],
      notify: true,
      recurrence: { frequency: 'NONE', interval: 1 },
      reminderMinutes: [15],
    });
  });

  it('trực tuyến chỉ gửi đường dẫn; cả ngày dùng 00:00 đến 23:59', () => {
    const request = toSaveRequest({ ...base(), mode: 'ONLINE', onlineUrl: 'https://meet.example.com/x', location: 'bỏ', allDay: true, endDate: '2026-12-03' });
    expect(request).toMatchObject({ onlineUrl: 'https://meet.example.com/x', location: null, allDay: true, startAt: at(2026, 12, 1, 0, 0), endAt: at(2026, 12, 3, 23, 59) });
  });

  it('lịch của riêng mình: không người khác, không ẩn danh, không thông báo', () => {
    const request = toSaveRequest({ ...base(), isPrivate: true, isAnonymous: true, attendeeIds: ['u-an'] });
    expect(request.isPrivate).toBe(true);
    expect(request.isAnonymous).toBe(false);
    expect(request.notify).toBe(false);
    expect(request.hostUserIds).toBeUndefined();
    expect(request.attendeeUserIds).toBeUndefined();
  });

  it('lịch lặp hằng tuần có thứ, kết thúc theo số lần', () => {
    expect(recurrenceOf({ frequency: 'WEEKLY', interval: '2', byWeekday: [3, 1], endKind: 'COUNT', until: '', count: '6' })).toEqual({ frequency: 'WEEKLY', interval: 2, byWeekday: [1, 3], until: null, count: 6 });
    expect(recurrenceOf({ frequency: 'DAILY', interval: '1', byWeekday: [1], endKind: 'UNTIL', until: '2026-12-31', count: '' })).toEqual({ frequency: 'DAILY', interval: 1, until: '2026-12-31', count: null });
  });

  it('nhắc trước loại trùng và sắp tăng dần', () => {
    expect(toSaveRequest({ ...base(), reminders: [60, 15, 15, 0] }).reminderMinutes).toEqual([0, 15, 60]);
  });
});

describe('sửa lịch có sẵn và dirty', () => {
  it('formFromEvent rồi toSaveRequest giữ nguyên nội dung', () => {
    const event = makeEvent({ recurrence: { frequency: 'WEEKLY', interval: 1, byWeekday: [2], count: 4 }, roomId: 'r-1', toolIds: ['tool-1'], expectedAttendees: 5 });
    const form = formFromEvent(event);
    expect(form).toMatchObject({ hostIds: ['u-me'], attendeeIds: ['u-an'], roomId: 'r-1', expected: '5', startDate: '2026-12-01', startTime: '09:00' });
    expect(form.recurrence).toMatchObject({ frequency: 'WEEKLY', endKind: 'COUNT', count: '4', byWeekday: [2] });
    expect(toSaveRequest(form)).toMatchObject({ title: 'Họp giao ban', startAt: event.startAt, endAt: event.endAt, mode: 'ONLINE', roomId: 'r-1' });
  });

  it('dirty: so với giá trị ban đầu, không phụ thuộc thứ tự chip và khoảng trắng', () => {
    const initial = { ...base(), attendeeIds: ['u-an', 'u-binh'] };
    expect(isFormDirty(initial, { ...initial })).toBe(false);
    expect(isFormDirty(initial, { ...initial, attendeeIds: ['u-binh', 'u-an'], title: 'Họp giao ban  ' })).toBe(false);
    expect(isFormDirty(initial, { ...initial, title: 'Khác' })).toBe(true);
    expect(isFormDirty(initial, { ...initial, attendeeIds: ['u-an'] })).toBe(true);
    expect(isFormDirty(initial, { ...initial, recurrence: { ...initial.recurrence, frequency: 'DAILY' } })).toBe(true);
  });

  it('đổi giờ bắt đầu thì giờ kết thúc dịch theo, giữ nguyên độ dài', () => {
    const shifted = shiftEndWithStart({ ...base(), endTime: '10:30' }, '2026-12-02', '14:00');
    expect(shifted).toMatchObject({ startDate: '2026-12-02', startTime: '14:00', endDate: '2026-12-02', endTime: '15:30' });
  });
});

describe('vai trò người tham gia', () => {
  it('thêm vào vai trò cao hơn thì bỏ khỏi vai trò thấp hơn', () => {
    const form = { ...base(), hostIds: ['u-me'], attendeeIds: ['u-an'] };
    const next = assignRole(form, 'supportIds', ['u-an', 'u-an', 'u-binh']);
    expect(next.supportIds).toEqual(['u-an', 'u-binh']);
    expect(next.attendeeIds).toEqual([]);
    expect(next.hostIds).toEqual(['u-me']);
  });

  it('chọn vào vai trò thấp hơn không lấy mất người đang giữ vai trò cao hơn (chủ trì)', () => {
    const form = { ...base(), hostIds: ['u-me'] };
    const next = assignRole(form, 'attendeeIds', ['u-me', 'u-an']);
    expect(next.attendeeIds).toEqual(['u-an']);
    expect(next.hostIds).toEqual(['u-me']);
    expect([...lockedForRole(form, 'attendeeIds')]).toEqual(['u-me']);
  });
});
