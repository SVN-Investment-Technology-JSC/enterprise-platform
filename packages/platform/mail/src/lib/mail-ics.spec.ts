import { buildIcs, icsDate, parseIcs } from './mail-ics.js';

const ICS = [
  'BEGIN:VCALENDAR',
  'METHOD:REQUEST',
  'BEGIN:VEVENT',
  'UID:abc-123@khach.vn',
  'DTSTART:20261216T020000Z',
  'DTEND;TZID=Asia/Ho_Chi_Minh:20261216T100000',
  'SUMMARY:Họp báo giá\\, vòng 2',
  'LOCATION:Phòng họp 3',
  'ORGANIZER;CN=Bình:mailto:binh@khach.vn',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

describe('iCalendar', () => {
  it('đọc lời mời họp', () => {
    expect(parseIcs(ICS)).toEqual({
      uid: 'abc-123@khach.vn',
      method: 'REQUEST',
      summary: 'Họp báo giá, vòng 2',
      start: '2026-12-16T02:00:00.000Z',
      end: '2026-12-16T03:00:00.000Z',
      location: 'Phòng họp 3',
      organizer: 'binh@khach.vn',
    });
  });

  it('thiếu UID hoặc rác thì bỏ qua', () => {
    expect(parseIcs('BEGIN:VEVENT\r\nSUMMARY:x\r\nEND:VEVENT')).toBeUndefined();
    expect(parseIcs('khong phai ics')).toBeUndefined();
  });

  it('đổi ngày: UTC, giờ trôi là giờ Việt Nam, cả ngày', () => {
    expect(icsDate('20261216T093000Z')).toBe('2026-12-16T09:30:00.000Z');
    expect(icsDate('20261216T093000')).toBe('2026-12-16T02:30:00.000Z');
    expect(icsDate('20261216', 'VALUE=DATE')).toBe('2026-12-16T00:00:00.000Z');
    expect(icsDate('rac')).toBeNull();
  });

  it('dựng lời mời và phản hồi, đọc lại được', () => {
    const event = { uid: 'u1@erp', summary: 'Họp; giao ban', start: '2026-12-16T02:00:00.000Z', end: '2026-12-16T03:00:00.000Z', organizer: 'an@congty.vn', attendees: ['binh@kh.vn'] };
    const request = buildIcs(event, 'REQUEST');
    expect(request).toContain('METHOD:REQUEST');
    expect(request).toContain('SUMMARY:Họp\\; giao ban');
    expect(request.replace(/\r\n /g, '')).toContain('ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:binh@kh.vn');
    expect(parseIcs(request)).toMatchObject({ uid: 'u1@erp', summary: 'Họp; giao ban', start: event.start, end: event.end, organizer: 'an@congty.vn' });
    const reply = buildIcs(event, 'REPLY', { attendee: 'binh@kh.vn', partstat: 'ACCEPTED' });
    expect(reply).toContain('METHOD:REPLY');
    expect(reply).toContain('ATTENDEE;PARTSTAT=ACCEPTED:mailto:binh@kh.vn');
    for (const line of request.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  });
});
