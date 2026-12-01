import {
  CORE_CALENDAR_INVITED_EVENT,
  CORE_CALENDAR_REMINDER_EVENT,
  type CoreCalendarEventPayload,
} from '@enterprise-platform/contracts-calendar';
import { writeCalendarEvent } from './calendar-events.js';

const payload = (overrides: Partial<CoreCalendarEventPayload> = {}): CoreCalendarEventPayload => ({
  eventId: 'e1',
  title: 'Họp',
  startAt: '2026-12-01T02:00:00.000Z',
  endAt: '2026-12-01T03:00:00.000Z',
  roomName: null,
  mode: 'OFFLINE',
  actorUserId: 'ACTOR',
  actorName: 'Người tạo',
  recipientUserIds: ['actor', 'u1', 'U1', 'u2'],
  summary: 'Tóm tắt',
  deepLink: '/calendar?event=e1',
  ...overrides,
});

function fakeDb() {
  const calls: { sql: string; params: unknown[] }[] = [];
  return { calls, db: { query: async (sql: string, params: unknown[]) => { calls.push({ sql, params }); return { rows: [], rowCount: 1 }; } } as never };
}

describe('writeCalendarEvent', () => {
  it('loại người thao tác (không phân biệt hoa thường) và người trùng, ghi một dòng outbox đủ envelope', async () => {
    const { calls, db } = fakeDb();
    const wrote = await writeCalendarEvent(db, 'tenant-1', CORE_CALENDAR_INVITED_EVENT, payload(), {}, () => 'event-id-1');
    expect(wrote).toBe(true);
    expect(calls).toHaveLength(1);
    const [id, aggregateId, type, json] = calls[0]?.params as [string, string, string, string];
    expect([id, aggregateId, type]).toEqual(['event-id-1', 'e1', 'core.calendar-event.invited']);
    const envelope = JSON.parse(json);
    expect(envelope).toMatchObject({ id: 'event-id-1', type, version: 1, tenantId: 'tenant-1', source: 'platform-calendar', correlationId: 'e1' });
    expect(envelope.payload.recipientUserIds).toEqual(['u1', 'u2']);
    expect(envelope.payload).toMatchObject({ eventId: 'e1', actorUserId: 'ACTOR', deepLink: '/calendar?event=e1', summary: 'Tóm tắt' });
    expect(typeof envelope.occurredAt).toBe('string');
    expect(calls[0]?.sql).toContain('integration_schema.outbox_events');
  });

  it('không còn người nhận thì không ghi gì', async () => {
    const { calls, db } = fakeDb();
    expect(await writeCalendarEvent(db, 't', CORE_CALENDAR_INVITED_EVENT, payload({ recipientUserIds: ['actor', 'ACTOR'] }))).toBe(false);
    expect(await writeCalendarEvent(db, 't', CORE_CALENDAR_INVITED_EVENT, payload({ recipientUserIds: [] }))).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('nhắc trước giờ: người tạo cũng được nhận', async () => {
    const { calls, db } = fakeDb();
    await writeCalendarEvent(db, 't', CORE_CALENDAR_REMINDER_EVENT, payload({ recipientUserIds: ['actor', 'u1'] }), { includeActor: true });
    expect(JSON.parse((calls[0]?.params as string[])[3] as string).payload.recipientUserIds).toEqual(['actor', 'u1']);
  });
});
