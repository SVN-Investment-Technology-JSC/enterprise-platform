import {
  CONNECT_MEETING_SYSTEM_EVENT,
  connectMeetingCardOf,
  DEFAULT_CONNECT_CALL_SETTINGS,
  formatConnectMeetingTime,
  normalizeConnectCallSettings,
  normalizeConnectCustomerCallPrefs,
} from '@enterprise-platform/contracts-connect';
import { callActivitySubject, callLogItem, callLogOutcome, recordConnectCallLog } from './connect-call-log.js';
import { connectCallFallbackBody, connectCallMetaOf, customerMissed, parseConnectCallEnded } from './connect-call-message.js';
import { ConnectCallService, parseIdList } from './connect-call.service.js';
import { absoluteMeetingTime, httpsUrl, meetingCardBody, meetingCardMeta, meetingSystemEvent } from './connect-meeting-cards.js';
import { parseConnectMeetingRoomEnded } from './connect-meeting-worker.js';
import { generateConnectMeetingCode, meetingStatus, normalizeMeetingInput } from './connect-meetings.js';

/**
 * Gọi nhóm, lịch sử gọi và họp online với khách (W6), phần thuần logic: luật lên lịch họp, cài đặt kẹp giới hạn, thẻ họp, lịch sử gọi, đọc sự kiện của realtime-api, và
 * KHÔNG LỘ dữ liệu nội bộ cho khách ("Thêm người" của khách chỉ có người của chính hội thoại, không chức danh nhân viên).
 */

const NOW = Date.parse('2026-12-24T03:00:00.000Z'); // 10:00 giờ Việt Nam
const KH_A = 'cccccccc-0000-4000-8000-00000000000a';
const KH_B = 'cccccccc-0000-4000-8000-00000000000b';
const LAN = 'aaaaaaaa-0000-4000-8000-000000000001';
const TUAN = 'aaaaaaaa-0000-4000-8000-000000000003';
const CALL = 'dddddddd-0000-4000-8000-000000000001';
const CONV = '11111111-1111-4111-8111-111111111111';

describe('luật lên lịch họp', () => {
  const rules = { maxScheduleDays: 30, defaultMinutes: 60, fallbackTitle: 'Họp với ABC Logistics' };

  it('"Họp ngay" khi không có giờ: bắt đầu bây giờ, thời lượng mặc định của công ty, tên gợi ý', () => {
    const input = normalizeMeetingInput({}, rules, NOW);
    expect(input).toMatchObject({ title: 'Họp với ABC Logistics', immediate: true, description: null });
    expect(input.scheduledAt.getTime()).toBe(NOW);
    expect(input.endAt.getTime() - NOW).toBe(60 * 60_000);
  });

  it('lên lịch: giờ đã qua, quá xa, thời lượng ngoài 15–480 phút, tên quá dài đều bị từ chối (400)', () => {
    const status = (fn: () => unknown) => {
      try {
        fn();
        return null;
      } catch (error) {
        return (error as { getStatus?: () => number }).getStatus?.() ?? -1;
      }
    };
    expect(status(() => normalizeMeetingInput({ scheduledAt: new Date(NOW - 10 * 60_000).toISOString() }, rules, NOW))).toBe(400);
    expect(status(() => normalizeMeetingInput({ scheduledAt: new Date(NOW + 31 * 86_400_000).toISOString() }, rules, NOW))).toBe(400);
    expect(status(() => normalizeMeetingInput({ scheduledAt: 'không phải giờ' }, rules, NOW))).toBe(400);
    expect(status(() => normalizeMeetingInput({ durationMinutes: 10 }, rules, NOW))).toBe(400);
    expect(status(() => normalizeMeetingInput({ durationMinutes: 481 }, rules, NOW))).toBe(400);
    expect(status(() => normalizeMeetingInput({ title: 'x'.repeat(121) }, rules, NOW))).toBe(400);
    // Lệch đồng hồ vài phút vẫn nhận; công ty giới hạn 7 ngày thì ngày thứ 8 bị từ chối.
    expect(normalizeMeetingInput({ scheduledAt: new Date(NOW - 2 * 60_000).toISOString(), durationMinutes: 30, title: '  Review   tiến độ dự án kho ' }, rules, NOW)).toMatchObject({ title: 'Review tiến độ dự án kho', immediate: false });
    expect(status(() => normalizeMeetingInput({ scheduledAt: new Date(NOW + 8 * 86_400_000).toISOString() }, { ...rules, maxScheduleDays: 7 }, NOW))).toBe(400);
  });

  it('trạng thái theo lịch: sắp diễn ra → đang diễn ra → đã kết thúc; huỷ luôn là huỷ', () => {
    const row = { cancelled_at: null, scheduled_at: new Date(NOW + 60_000), end_at: new Date(NOW + 3_600_000) };
    expect(meetingStatus(row, NOW)).toBe('scheduled');
    expect(meetingStatus(row, NOW + 120_000)).toBe('live');
    expect(meetingStatus(row, NOW + 4_000_000)).toBe('ended');
    expect(meetingStatus({ ...row, cancelled_at: new Date(NOW) }, NOW + 120_000)).toBe('cancelled');
  });

  it('mã phòng họp đúng bảng chữ của link họp (12 ký tự, bỏ i l o u)', () => {
    const code = generateConnectMeetingCode();
    expect(code).toMatch(/^[0-9a-hjkmnp-tv-z]{12}$/);
  });
});

describe('cài đặt cuộc gọi & họp của công ty, thiết bị mặc định của khách', () => {
  it('kẹp số vào giới hạn, bỏ trường lạ, giữ giá trị cũ khi trường vắng', () => {
    const next = normalizeConnectCallSettings({ groupCallMax: 999, meetingReminderMinutes: -5, customerAddPeople: false, ['khongCo' as never]: true }, DEFAULT_CONNECT_CALL_SETTINGS);
    expect(next.groupCallMax).toBe(50);
    expect(next.meetingReminderMinutes).toBe(0);
    expect(next.customerAddPeople).toBe(false);
    expect(next.customerMeetingsEnabled).toBe(true);
    expect(Object.keys(next)).not.toContain('khongCo');
    expect(normalizeConnectCallSettings({ groupCallMax: '6' as never }).groupCallMax).toBe(6);
    expect(normalizeConnectCustomerCallPrefs({ micOn: false, cameraOn: 'có' as never })).toMatchObject({ micOn: false, cameraOn: false, speakerOn: true });
  });
});

describe('thẻ cuộc họp trong hội thoại (mẫu màn 14)', () => {
  const meeting = { id: 'eeeeeeee-0000-4000-8000-000000000001', title: 'Review tiến độ dự án kho', scheduled_at: '2026-12-24T07:00:00.000Z', end_at: '2026-12-24T08:00:00.000Z', created_by_name: 'Lan', crm_order_id: null };

  it('giờ như mẫu: "Hôm nay 14:00–15:00"; thẻ cũ dùng giờ tuyệt đối (không "Hôm nay")', () => {
    expect(formatConnectMeetingTime(meeting.scheduled_at, meeting.end_at, NOW)).toBe('Hôm nay 14:00–15:00');
    expect(formatConnectMeetingTime(meeting.scheduled_at, meeting.end_at, NOW - 86_400_000)).toBe('Ngày mai 14:00–15:00');
    expect(absoluteMeetingTime(meeting.scheduled_at, meeting.end_at)).toBe('14:00–15:00 24/12/2026');
    const meta = meetingCardMeta('invited', meeting, { participantCount: 5 });
    expect(meetingCardBody(meta)).toBe('📹 Mời họp online: Review tiến độ dự án kho · 14:00–15:00 24/12/2026 · 5 người tham gia');
  });

  it('thẻ là tin hệ thống `connect.meeting` đọc lại được; biên bản có người tham gia và đơn hàng', () => {
    const session = { startedAt: '2026-12-24T07:02:00.000Z', endedAt: '2026-12-24T07:47:00.000Z', durationMinutes: 45, attendees: [{ type: 'staff' as const, id: LAN, name: 'Lan' }, { type: 'customer' as const, id: KH_A, name: 'Chị Lan' }], minutes: null, recordingUrl: null };
    const meta = meetingCardMeta('summary', { ...meeting, crm_order_id: 'ffffffff-0000-4000-8000-000000000001' }, { participantCount: 5, orderCode: 'DH2600042', session });
    const event = meetingSystemEvent(meta);
    expect(event.type).toBe(CONNECT_MEETING_SYSTEM_EVENT);
    expect(connectMeetingCardOf(event)).toEqual(meta);
    expect(connectMeetingCardOf({ type: 'group.dissolved' })).toBeNull();
    expect(meetingCardBody(meta)).toBe('📝 Biên bản họp: Review tiến độ dự án kho · 14:02–14:47 24/12/2026 (45 phút) · 2 người tham gia: Lan, Chị Lan · Đơn DH2600042');
    expect(meetingCardBody(meetingCardMeta('reminder', meeting, { participantCount: 3 }))).toMatch(/^⏰ Sắp đến giờ họp: /);
    expect(meetingCardBody(meetingCardMeta('cancelled', meeting, { participantCount: 3 }))).toMatch(/^Đã huỷ cuộc họp: /);
  });

  it('link ghi hình chỉ nhận https', () => {
    expect(httpsUrl('https://drive.example.com/file/1')).toBe('https://drive.example.com/file/1');
    expect(httpsUrl('http://drive.example.com/file/1')).toBeNull();
    expect(httpsUrl('javascript:alert(1)')).toBeNull();
    expect(httpsUrl('x'.repeat(1001))).toBeNull();
  });

  it('đọc sự kiện phòng họp đóng của realtime-api (sai dạng bị bỏ)', () => {
    const parsed = parseConnectMeetingRoomEnded({
      meetingId: 'EEEEEEEE-0000-4000-8000-000000000002', callId: CALL, title: 'Họp', startedAt: '2026-12-24T07:00:00Z', endedAt: '2026-12-24T07:30:00Z',
      participants: [{ type: 'staff', id: LAN }, { type: 'customer', id: KH_A, name: 'Chị Lan' }, { type: 'lạ', id: KH_B }, { type: 'guest', id: 'sai' }],
    });
    expect(parsed?.meetingId).toBe('eeeeeeee-0000-4000-8000-000000000002');
    expect(parsed?.participants).toEqual([{ type: 'staff', id: LAN }, { type: 'customer', id: KH_A, name: 'Chị Lan' }]);
    expect(parseConnectMeetingRoomEnded({ meetingId: 'x' })).toBeNull();
  });
});

describe('thẻ cuộc gọi nhóm và lịch sử gọi', () => {
  const group = {
    callId: CALL, conversationId: CONV, customerId: KH_A, callerType: 'staff', initiatorId: LAN, staffId: LAN, staffName: 'Lan', customerName: 'Chị Lan', media: 'audio',
    startedAt: '2026-12-24T03:00:00Z', answeredAt: '2026-12-24T03:00:10Z', endedAt: '2026-12-24T03:05:10Z', endReason: 'hangup',
    participants: [
      { type: 'staff', id: LAN, status: 'left' }, { type: 'customer', id: KH_A, status: 'left' }, { type: 'customer', id: KH_B, status: 'missed' }, { type: 'staff', id: TUAN, status: 'left' },
    ],
    missedStaffIds: [], group: true, mode: 'room', customerIds: [KH_A, KH_B], missedCustomerIds: [KH_B], names: { [LAN]: 'Lan', [KH_A]: 'Chị Lan', [KH_B]: 'Anh Bình', [TUAN]: 'Tuấn' },
  };

  it('đọc cuộc nhóm đủ người (không cắt còn hai), thẻ "nhóm", khách nhỡ được báo', () => {
    const call = parseConnectCallEnded(group)!;
    expect(call.participants).toHaveLength(4);
    expect(call.missedCustomerIds).toEqual([KH_B]);
    const meta = connectCallMetaOf(call);
    expect(meta).toMatchObject({ mode: 'room', group: true, joinedCount: 3, durationSeconds: 300 });
    expect(meta.names?.[TUAN]).toBe('Tuấn');
    expect(connectCallFallbackBody(call)).toBe('Cuộc gọi nhóm thoại · 05:00');
    expect(customerMissed(call)).toBe(true);
    // Bản 1-1 cũ: vẫn cắt còn hai người, không có khối nhóm.
    const pair = parseConnectCallEnded({ ...group, group: undefined, mode: undefined })!;
    expect(pair.participants).toHaveLength(2);
    expect(pair.group).toBeUndefined();
    expect(connectCallMetaOf(pair).mode).toBe('pair');
  });

  it('kết quả và tiêu đề hoạt động CRM', () => {
    expect(callLogOutcome({ answeredAt: 'x', endReason: 'hangup', callerType: 'staff' })).toBe('answered');
    expect(callLogOutcome({ answeredAt: 'x', endReason: 'join_timeout', callerType: 'staff' })).toBe('failed');
    expect(callLogOutcome({ endReason: 'timeout', callerType: 'customer' })).toBe('missed');
    expect(callLogOutcome({ endReason: 'cancelled', callerType: 'customer' })).toBe('cancelled');
    expect(callLogOutcome({ endReason: 'cancelled', callerType: 'staff' })).toBe('missed');
    expect(callLogOutcome({ endReason: 'declined', callerType: 'staff' })).toBe('declined');
    expect(callActivitySubject({ media: 'video', callerType: 'customer', group: false }, 'answered', 312)).toBe('Gọi video SVN Connect (khách gọi đến) · 05:12');
    expect(callActivitySubject({ media: 'audio', callerType: 'customer' }, 'missed', 0)).toBe('Gọi thoại SVN Connect · khách gọi nhỡ');
  });

  it('ghi lịch sử MỘT lần theo callId, kèm yêu cầu CRM khi khách gắn CRM; dòng lịch sử thành DTO có tên', async () => {
    const queries: { text: string; values?: unknown[] }[] = [];
    let inserted = false;
    const db = {
      query: async <R,>(text: string, values?: unknown[]) => {
        queries.push({ text, ...(values ? { values } : {}) });
        if (text.includes('to_regclass')) return { rows: [{ ready: true }] as R[] };
        if (text.includes('INSERT INTO connect_schema.call_logs')) {
          if (inserted) return { rows: [] as R[] };
          inserted = true;
          return { rows: [{ id: 'log-1' }] as R[] };
        }
        if (text.includes('crm_activity_enabled')) return { rows: [{ enabled: true }] as R[] };
        if (text.includes('crm_customer_id')) return { rows: [{ crm_customer_id: 'ffffffff-0000-4000-8000-0000000000c1' }] as R[] };
        return { rows: [] as R[] };
      },
    };
    const call = parseConnectCallEnded(group)!;
    expect(await recordConnectCallLog(db, 'tenant', call, { messageId: 'm1', durationSeconds: 300, assignedUserId: null })).toBe(true);
    expect(await recordConnectCallLog(db, 'tenant', call, { messageId: 'm1', durationSeconds: 300, assignedUserId: null })).toBe(false);
    const logInsert = queries.find((q) => q.text.includes('INSERT INTO connect_schema.call_logs'))!;
    expect(logInsert.values?.[2]).toBe('outbound');
    expect(logInsert.values?.[5]).toBe('answered');
    expect(logInsert.values?.[8]).toEqual([KH_A, KH_B]);
    expect(logInsert.values?.[9]).toEqual(expect.arrayContaining([LAN, TUAN]));
    const crm = queries.filter((q) => q.text.includes('outbox_events'));
    expect(crm).toHaveLength(1);
    expect(JSON.parse(String(crm[0]!.values?.[3])).payload).toMatchObject({ kind: 'call', sourceId: CALL, assigneeUserId: LAN, crmCustomerIds: ['ffffffff-0000-4000-8000-0000000000c1'] });

    const item = callLogItem({
      id: 'log-1', call_id: CALL, conversation_id: CONV, conversation_title: null, direction: 'outbound', media: 'audio', is_group: true, outcome: 'answered', initiator_type: 'staff', initiator_id: LAN,
      participants: [{ type: 'staff', id: LAN, name: 'Lan', status: 'left' }, { type: 'customer', id: KH_A, name: 'Chị Lan', status: 'left' }, { type: 'staff', id: TUAN, name: 'Tuấn', status: 'missed' }],
      staff_ids: [LAN], started_at: new Date('2026-12-24T03:00:00Z'), answered_at: new Date('2026-12-24T03:00:10Z'), ended_at: new Date('2026-12-24T03:05:10Z'), duration_seconds: 300,
    });
    expect(item.initiator).toEqual({ type: 'staff', id: LAN, name: 'Lan' });
    expect(item.staff).toEqual([{ id: LAN, name: 'Lan' }]);
    expect(item.customers).toEqual([{ id: KH_A, name: 'Chị Lan' }]);
  });

  it('danh sách id ở query: chỉ UUID, chữ thường, bỏ trùng, tối đa 20', () => {
    expect(parseIdList(`${LAN.toUpperCase()},${LAN},rác, ${TUAN}`)).toEqual([LAN, TUAN]);
    expect(parseIdList(undefined)).toEqual([]);
    expect(parseIdList(Array.from({ length: 30 }, (_, i) => `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`))).toHaveLength(20);
  });
});

describe('"👥 Thêm người" của KHÁCH chỉ có người của chính hội thoại (không lộ nhân viên khác, không chức danh)', () => {
  /** DB giả: hội thoại 1-1 của KH_A do Lan phụ trách; Tuấn từng nhắn; Minh là nhân viên khác của công ty (không liên quan). */
  function fakeDb(settings: { group: boolean; customerAdd: boolean }) {
    const MINH = 'aaaaaaaa-0000-4000-8000-000000000002';
    return {
      query: async <R,>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount: number }> => {
        const rows = (list: unknown[]) => ({ rows: list as R[], rowCount: list.length });
        if (text.includes('to_regclass')) return rows([{ ready: true }]);
        if (text.includes('FROM connect_schema.call_settings')) return rows([{ group_calls_enabled: settings.group, customer_add_people: settings.customerAdd, group_call_max: 6, customer_meetings_enabled: true, meeting_reminder_minutes: 15, meeting_max_schedule_days: 30, meeting_default_minutes: 60, meeting_summary_card: true, crm_activity_enabled: true }]);
        if (text.includes('FROM connect_schema.conversations c WHERE c.id')) return rows([{ id: CONV, kind: 'direct', title: null, customer_id: KH_A, status: 'open', assigned_user_id: LAN, last_message_at: null, last_message_preview: null, created_at: new Date(), group_settings: {}, avatar_version: null, dissolved_at: null, peer_staff_id: null }]);
        if (text.includes('SELECT 1 FROM connect_schema.participants')) return rows(values?.[2] === KH_A ? [{ '?column?': 1 }] : []);
        if (text.includes('JOIN connect_schema.customer_accounts ca ON ca.id = p.participant_id')) return rows([{ id: KH_A, display_name: 'Chị Lan' }, { id: KH_B, display_name: 'Anh Bình' }]);
        if (text.includes('p.participant_type, p.participant_id')) return rows([{ participant_type: 'customer', participant_id: KH_A, role: 'member', display_name: 'Chị Lan' }]);
        if (text.includes('DISTINCT sender_id')) return rows([{ sender_id: TUAN }]);
        if (text.includes('FROM core_schema.users WHERE id = ANY')) {
          const ids = (values?.[0] as string[]) ?? [];
          return rows([{ id: LAN, name: 'Lan' }, { id: TUAN, name: 'Tuấn' }, { id: MINH, name: 'Minh' }].filter((u) => ids.includes(u.id)));
        }
        return rows([]);
      },
    };
  }
  const service = (settings: { group: boolean; customerAdd: boolean }) =>
    new ConnectCallService(
      { pool: async () => fakeDb(settings) as never, transaction: async () => { throw new Error('không dùng'); } },
      { assertWithin: async () => undefined, assertFeature: async () => undefined },
      {} as never,
      { chatFor: async () => { throw new Error('không dùng'); } },
      { tenantById: async () => ({ slug: 'abc', name: 'ABC Logistics' }) },
    );

  it('khách thấy khách khác của hội thoại và nhân viên đã thấy (phụ trách, người đã nhắn), không ai khác, không chức danh', async () => {
    const result = await service({ group: true, customerAdd: true }).customerCandidates('tenant', KH_A, CONV);
    expect(result.enabled).toBe(true);
    expect(result.customers).toEqual([{ type: 'customer', id: KH_B, name: 'Anh Bình', subtitle: null, member: true }]);
    expect(result.staff.map((s) => s.name).sort()).toEqual(['Lan', 'Tuấn']);
    expect(result.staff.every((s) => s.subtitle === null)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/Minh|assigned|label|note/i);
  });

  it('công ty tắt "khách thêm người": danh sách rỗng, kiểm mời bị từ chối; mời người ngoài hội thoại bị lọc', async () => {
    expect(await service({ group: true, customerAdd: false }).customerCandidates('tenant', KH_A, CONV)).toEqual({ enabled: false, maxParticipants: 2, staff: [], customers: [] });
    expect(await service({ group: true, customerAdd: false }).customerAddCheck('tenant', KH_A, CONV, [LAN], [])).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(await service({ group: false, customerAdd: true }).customerAddCheck('tenant', KH_A, CONV, [LAN], [])).toMatchObject({ ok: false, reason: 'not_supported' });
    const MINH = 'aaaaaaaa-0000-4000-8000-000000000002';
    const check = await service({ group: true, customerAdd: true }).customerAddCheck('tenant', KH_A, CONV, [LAN, MINH], [KH_B, KH_A]);
    expect(check).toEqual({ ok: true, staff: [{ id: LAN, name: 'Lan' }], customers: [{ id: KH_B, name: 'Anh Bình' }], maxParticipants: 6 });
  });

  it('khách không thuộc hội thoại: 404 chung', async () => {
    await expect(service({ group: true, customerAdd: true }).customerCandidates('tenant', KH_B, CONV)).rejects.toMatchObject({ status: 404 });
  });
});
