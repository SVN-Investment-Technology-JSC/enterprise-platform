import type { MailInvite } from '@enterprise-platform/contracts-mail';

/** Gỡ gấp dòng iCalendar (dòng tiếp theo bắt đầu bằng khoảng trắng hoặc tab) và đổi ký tự thoát. */
function unfold(text: string): string[] {
  return text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
}

const unescapeText = (value: string): string => value.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');

/** DTSTART/DTEND dạng `20261216T093000Z`, `20261216T093000` (giờ trôi, coi là giờ Việt Nam) hoặc ngày `20261216` → ISO UTC. */
export function icsDate(value: string, params = ''): string | null {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value.trim());
  if (!match) return null;
  const [, y, mo, d, h = '00', mi = '00', se = '00', z] = match;
  const base = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(se));
  if (z || /VALUE=DATE/i.test(params)) return new Date(base).toISOString();
  // Không có múi giờ: dùng múi giờ Việt Nam (UTC+7), múi giờ của công ty.
  return new Date(base - 7 * 3_600_000).toISOString();
}

/** Đọc VEVENT đầu tiên của một tệp .ics (lời mời họp). Không đủ UID/tóm tắt thì trả `undefined`. */
export function parseIcs(text: string): MailInvite | undefined {
  const lines = unfold(text);
  let method = '';
  let inEvent = false;
  const event: Record<string, { value: string; params: string }> = {};
  for (const line of lines) {
    if (/^METHOD:/i.test(line)) method = line.slice(7).trim().toUpperCase();
    if (/^BEGIN:VEVENT/i.test(line)) {
      if (Object.keys(event).length) break;
      inEvent = true;
      continue;
    }
    if (/^END:VEVENT/i.test(line)) break;
    if (!inEvent) continue;
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const head = line.slice(0, colon);
    const [name = '', ...params] = head.split(';');
    event[name.toUpperCase()] = { value: line.slice(colon + 1), params: params.join(';') };
  }
  const uid = event.UID?.value.trim();
  if (!uid) return undefined;
  const organizer = (event.ORGANIZER?.value ?? '').replace(/^mailto:/i, '').trim();
  return {
    uid,
    method: method || 'PUBLISH',
    summary: unescapeText(event.SUMMARY?.value ?? '').slice(0, 300),
    start: event.DTSTART ? icsDate(event.DTSTART.value, event.DTSTART.params) : null,
    end: event.DTEND ? icsDate(event.DTEND.value, event.DTEND.params) : null,
    location: unescapeText(event.LOCATION?.value ?? '').slice(0, 300),
    organizer,
  };
}

const escapeText = (value: string): string => value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

const stamp = (iso: string): string => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** Gấp dòng iCalendar ở 75 byte (theo RFC 5545). */
function fold(line: string): string {
  const parts: string[] = [];
  let rest = line;
  while (Buffer.byteLength(rest) > 75) {
    let cut = 74;
    while (Buffer.byteLength(rest.slice(0, cut)) > 74) cut -= 1;
    parts.push(rest.slice(0, cut));
    rest = ` ${rest.slice(cut)}`;
  }
  parts.push(rest);
  return parts.join('\r\n');
}

export interface IcsEvent {
  readonly uid: string;
  readonly summary: string;
  readonly start: string;
  readonly end: string;
  readonly location?: string;
  readonly organizer: string;
  readonly attendees?: readonly string[];
}

/** Lời mời (METHOD:REQUEST) hoặc phản hồi (METHOD:REPLY, `partstat` ACCEPTED/DECLINED/TENTATIVE của `attendee`). */
export function buildIcs(event: IcsEvent, method: 'REQUEST' | 'REPLY' | 'CANCEL', reply?: { attendee: string; partstat: 'ACCEPTED' | 'DECLINED' | 'TENTATIVE' }): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'PRODID:-//ERP Mail//VI',
    'VERSION:2.0',
    'CALSCALE:GREGORIAN',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:${event.uid}`,
    `DTSTAMP:${stamp(new Date().toISOString())}`,
    `DTSTART:${stamp(event.start)}`,
    `DTEND:${stamp(event.end)}`,
    `SUMMARY:${escapeText(event.summary)}`,
    ...(event.location ? [`LOCATION:${escapeText(event.location)}`] : []),
    `ORGANIZER:mailto:${event.organizer}`,
  ];
  if (method === 'REPLY' && reply) lines.push(`ATTENDEE;PARTSTAT=${reply.partstat}:mailto:${reply.attendee}`);
  else for (const attendee of event.attendees ?? []) lines.push(`ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${attendee}`);
  lines.push('SEQUENCE:0', 'END:VEVENT', 'END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
