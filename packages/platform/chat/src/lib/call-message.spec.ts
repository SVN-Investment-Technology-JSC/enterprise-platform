import type { CallEndedPayload } from '@enterprise-platform/contracts-realtime';
import { callMissedMessage, MISSED_CALL_PUSH_MAX_AGE_MS } from './call-push-payload.js';
import {
  callDurationSeconds,
  callFallbackBody,
  callMetaOf,
  callPreviewExcerpt,
  callResultFor,
  formatCallDuration,
  missedCallRecipients,
  parseCallEndedPayload,
} from './call-message.js';
import { FcmPushDispatcher, type FcmMulticastSender } from './fcm-dispatcher.js';

const AN = '22222222-2222-4222-8222-222222222222';
const BINH = '11111111-1111-4111-8111-111111111111';
const CHI = '33333333-3333-4333-8333-333333333333';
const DUNG = '44444444-4444-4444-8444-444444444444';
const CALL = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CONV = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const START = '2026-12-05T10:00:00.000Z';
const END = '2026-12-05T10:05:12.000Z';

const ended = (overrides: Partial<CallEndedPayload> = {}): CallEndedPayload => ({
  callId: CALL,
  conversationId: CONV,
  initiatorId: AN,
  media: 'video',
  mode: 'pair',
  startedAt: START,
  endedAt: END,
  endReason: 'timeout',
  participants: [
    { userId: AN, status: 'left', joinedAt: START },
    { userId: BINH, status: 'missed' },
  ],
  ...overrides,
});

const answered = ended({
  answeredAt: '2026-12-05T10:00:00.000Z',
  endReason: 'hangup',
  participants: [
    { userId: AN, status: 'left', joinedAt: START, leftAt: END },
    { userId: BINH, status: 'left', joinedAt: START, leftAt: END },
  ],
});

describe('parseCallEndedPayload', () => {
  it('chuẩn hoá id, gộp người trùng, thêm người gọi nếu thiếu, bỏ mục sai', () => {
    const parsed = parseCallEndedPayload({
      ...ended(),
      callId: CALL.toUpperCase(),
      participants: [
        { userId: BINH.toUpperCase(), status: 'missed' },
        { userId: BINH, status: 'declined' },
        { userId: 'khong-phai-uuid', status: 'missed' },
        { userId: CHI, status: 'sai' },
        null,
      ],
    });
    expect(parsed?.callId).toBe(CALL);
    expect(parsed?.participants).toEqual([
      { userId: BINH, status: 'missed' },
      { userId: AN, status: 'left', joinedAt: START },
    ]);
  });

  it('thiếu trường bắt buộc, lý do lạ, danh sách rỗng hoặc quá lớn thì bỏ (null)', () => {
    expect(parseCallEndedPayload(null)).toBeNull();
    expect(parseCallEndedPayload([])).toBeNull();
    expect(parseCallEndedPayload({ ...ended(), callId: 'x' })).toBeNull();
    expect(parseCallEndedPayload({ ...ended(), endReason: 'la' })).toBeNull();
    expect(parseCallEndedPayload({ ...ended(), media: 'screen' })).toBeNull();
    expect(parseCallEndedPayload({ ...ended(), endedAt: 'hôm qua' })).toBeNull();
    expect(parseCallEndedPayload({ ...ended(), participants: [] })).toBeNull();
    expect(parseCallEndedPayload({ ...ended(), participants: Array.from({ length: 501 }, () => ({ userId: BINH, status: 'missed' })) })).toBeNull();
  });

  it('đồng hồ lệch: kết thúc trước lúc bắt đầu thì lấy lúc bắt đầu (thời lượng không âm)', () => {
    const parsed = parseCallEndedPayload({ ...ended(), endedAt: '2026-12-05T09:59:00.000Z' });
    expect(parsed?.endedAt).toBe(START);
  });
});

describe('thời lượng và chữ dự phòng', () => {
  it('thời lượng tính từ lúc có người nhận; không ai nhận thì 0; làm tròn giây', () => {
    expect(callDurationSeconds(ended())).toBe(0);
    expect(callDurationSeconds({ answeredAt: '2026-12-05T10:00:00.000Z', endedAt: '2026-12-05T10:05:12.400Z' })).toBe(312);
    expect(callDurationSeconds({ answeredAt: END, endedAt: START })).toBe(0);
  });

  it('định dạng mm:ss, từ 1 giờ thì h:mm:ss', () => {
    expect(formatCallDuration(312)).toBe('05:12');
    expect(formatCallDuration(0)).toBe('00:00');
    expect(formatCallDuration(3_725)).toBe('1:02:05');
  });

  it('body dự phòng cho bản cũ: nhận máy kèm thời lượng, nhỡ, từ chối, bận', () => {
    expect(callFallbackBody(callMetaOf(answered))).toBe('Cuộc gọi video · 05:12');
    expect(callFallbackBody(callMetaOf(ended({ media: 'audio' })))).toBe('Cuộc gọi thoại nhỡ');
    expect(callFallbackBody(callMetaOf(ended({ endReason: 'cancelled' })))).toBe('Cuộc gọi video nhỡ');
    expect(callFallbackBody(callMetaOf(ended({ endReason: 'declined', media: 'audio' })))).toBe('Cuộc gọi thoại bị từ chối');
    expect(callFallbackBody(callMetaOf(ended({ endReason: 'busy', media: 'audio' })))).toBe('Cuộc gọi thoại · máy bận');
  });

  it('có connectedAt (hai bên có tiếng, realtime-api mới): thời lượng tính từ đó, không từ lúc bấm nhận', () => {
    const talked = { ...answered, connectedAt: '2026-12-05T10:00:27.000Z' };
    expect(callDurationSeconds(talked)).toBe(285);
    expect(callMetaOf(talked).durationSeconds).toBe(285);
    expect(callFallbackBody(callMetaOf(talked))).toBe('Cuộc gọi video · 04:45');
    // Đọc sự kiện: giữ connectedAt khi đã có người nhận; không ai nhận thì bỏ (vô nghĩa).
    expect(parseCallEndedPayload(talked)?.connectedAt).toBe('2026-12-05T10:00:27.000Z');
    expect(parseCallEndedPayload({ ...ended(), connectedAt: '2026-12-05T10:00:27.000Z' })?.connectedAt).toBeUndefined();
  });

  it('nhận máy mà không nối được (failed): thời lượng 0, chữ "không kết nối được", cả hai bên thấy "Không kết nối được", không tính nhỡ', () => {
    const failed = { ...answered, endReason: 'join_timeout' as const, endedAt: '2026-12-05T10:00:17.000Z' };
    const parsed = parseCallEndedPayload(failed);
    expect(parsed?.endReason).toBe('join_timeout');
    const meta = callMetaOf(parsed as CallEndedPayload);
    expect(meta.durationSeconds).toBe(0);
    expect(callFallbackBody(meta)).toBe('Cuộc gọi video · không kết nối được');
    expect(callResultFor(meta, AN)).toEqual({ outgoing: true, result: 'failed' });
    expect(callResultFor(meta, BINH)).toEqual({ outgoing: false, result: 'failed' });
    expect(callPreviewExcerpt(meta, AN)).toBe('Cuộc gọi không kết nối được');
    expect(callPreviewExcerpt(meta, BINH)).toBe('Cuộc gọi không kết nối được');
    expect(missedCallRecipients(parsed as CallEndedPayload)).toEqual([]);
    // Nhóm: người được mời chưa nghe máy (nhỡ) vẫn là nhỡ.
    const group = callMetaOf({ ...failed, participants: [...failed.participants, { userId: CHI, status: 'missed' }] });
    expect(callResultFor(group, CHI)).toEqual({ outgoing: false, result: 'missed' });
  });
});

describe('callMetaOf (hợp đồng tin call)', () => {
  it('đủ trường client đọc; answeredAt null khi không ai nhận; chỉ userId + status', () => {
    expect(callMetaOf(answered)).toEqual({
      callId: CALL,
      media: 'video',
      mode: 'pair',
      initiatorId: AN,
      startedAt: START,
      answeredAt: START,
      endedAt: END,
      durationSeconds: 312,
      endReason: 'hangup',
      participants: [
        { userId: AN, status: 'left' },
        { userId: BINH, status: 'left' },
      ],
    });
    expect(callMetaOf(ended()).answeredAt).toBeNull();
  });

  it('người được mời bấm kết thúc khi còn đang đổ chuông (left mà chưa vào cuộc) được chuẩn hoá thành declined', () => {
    const meta = callMetaOf(
      ended({ participants: [{ userId: AN, status: 'left', joinedAt: START }, { userId: BINH, status: 'left' }, { userId: CHI, status: 'busy' }] }),
    );
    expect(meta.participants).toEqual([
      { userId: AN, status: 'left' },
      { userId: BINH, status: 'declined' },
      { userId: CHI, status: 'busy' },
    ]);
  });
});

describe('callResultFor và callPreviewExcerpt: mọi tổ hợp theo góc nhìn từng người', () => {
  const cases: Array<{
    name: string;
    call: CallEndedPayload;
    viewer: string;
    outgoing: boolean;
    result: string;
    excerpt: string;
  }> = [
    { name: 'đã gọi và có người nhận', call: answered, viewer: AN, outgoing: true, result: 'answered', excerpt: 'Cuộc gọi video' },
    { name: 'được gọi và đã nhận', call: answered, viewer: BINH, outgoing: false, result: 'answered', excerpt: 'Cuộc gọi video' },
    { name: 'người gọi huỷ khi chưa ai nhận (phía người gọi)', call: ended({ endReason: 'cancelled' }), viewer: AN, outgoing: true, result: 'cancelled', excerpt: 'Cuộc gọi đã huỷ' },
    { name: 'người gọi huỷ (phía người nhận)', call: ended({ endReason: 'cancelled' }), viewer: BINH, outgoing: false, result: 'missed', excerpt: 'Cuộc gọi nhỡ' },
    { name: 'hết chuông (phía người gọi)', call: ended(), viewer: AN, outgoing: true, result: 'missed', excerpt: 'Cuộc gọi không trả lời' },
    { name: 'hết chuông (phía người nhận)', call: ended(), viewer: BINH, outgoing: false, result: 'missed', excerpt: 'Cuộc gọi nhỡ' },
    {
      name: 'người nhận từ chối (phía người gọi)',
      call: ended({ endReason: 'declined', participants: [{ userId: AN, status: 'left', joinedAt: START }, { userId: BINH, status: 'declined' }] }),
      viewer: AN,
      outgoing: true,
      result: 'declined',
      excerpt: 'Cuộc gọi bị từ chối',
    },
    {
      name: 'người nhận từ chối (phía người nhận)',
      call: ended({ endReason: 'declined', participants: [{ userId: AN, status: 'left', joinedAt: START }, { userId: BINH, status: 'declined' }] }),
      viewer: BINH,
      outgoing: false,
      result: 'declined',
      excerpt: 'Đã từ chối cuộc gọi',
    },
    {
      name: 'mọi người bận (phía người gọi)',
      call: ended({ endReason: 'busy', participants: [{ userId: AN, status: 'left', joinedAt: START }, { userId: BINH, status: 'busy' }] }),
      viewer: AN,
      outgoing: true,
      result: 'busy',
      excerpt: 'Người nhận đang bận',
    },
    {
      name: 'người nhận đang bận ở cuộc khác: với họ là nhỡ',
      call: ended({ endReason: 'busy', participants: [{ userId: AN, status: 'left', joinedAt: START }, { userId: BINH, status: 'busy' }] }),
      viewer: BINH,
      outgoing: false,
      result: 'missed',
      excerpt: 'Cuộc gọi nhỡ',
    },
    {
      name: 'nhóm: Bình nhận, Chi nhỡ, Dũng từ chối (góc nhìn Chi)',
      call: ended({
        answeredAt: START,
        endReason: 'hangup',
        participants: [
          { userId: AN, status: 'left', joinedAt: START },
          { userId: BINH, status: 'left', joinedAt: START },
          { userId: CHI, status: 'missed' },
          { userId: DUNG, status: 'left' },
        ],
      }),
      viewer: CHI,
      outgoing: false,
      result: 'missed',
      excerpt: 'Cuộc gọi nhỡ',
    },
    {
      name: 'nhóm: Dũng bấm kết thúc khi còn chuông = từ chối',
      call: ended({
        answeredAt: START,
        endReason: 'hangup',
        participants: [
          { userId: AN, status: 'left', joinedAt: START },
          { userId: BINH, status: 'left', joinedAt: START },
          { userId: DUNG, status: 'left' },
        ],
      }),
      viewer: DUNG,
      outgoing: false,
      result: 'declined',
      excerpt: 'Đã từ chối cuộc gọi',
    },
    { name: 'thoại, có người nhận', call: { ...answered, media: 'audio' }, viewer: AN, outgoing: true, result: 'answered', excerpt: 'Cuộc gọi thoại' },
  ];

  it.each(cases)('$name', ({ call, viewer, outgoing, result, excerpt }) => {
    const meta = callMetaOf(call);
    expect(callResultFor(meta, viewer)).toEqual({ outgoing, result });
    expect(callPreviewExcerpt(meta, viewer.toUpperCase())).toBe(excerpt);
  });
});

describe('missedCallRecipients', () => {
  it('người được mời có trạng thái cuối missed và người đang bận (máy bận); không người gọi, không người đã nhận/từ chối', () => {
    const call = ended({
      participants: [
        { userId: AN, status: 'left', joinedAt: START },
        { userId: BINH, status: 'missed' },
        { userId: CHI, status: 'declined' },
        { userId: DUNG, status: 'busy' },
        { userId: '55555555-5555-4555-8555-555555555555', status: 'left', joinedAt: START },
      ],
    });
    expect(missedCallRecipients(call)).toEqual([BINH, DUNG]);
    expect(missedCallRecipients(answered)).toEqual([]);
  });
});

describe('callMissedMessage', () => {
  it('thông báo hiển thị "Cuộc gọi nhỡ", nội dung theo loại cuộc gọi và nhóm, data đủ trường, tag theo cuộc gọi', () => {
    const direct = callMissedMessage(ended({ media: 'audio' }), { fromName: 'Nguyễn An', groupName: '' });
    expect(direct.notification).toEqual({ title: 'Cuộc gọi nhỡ', body: 'Nguyễn An · Thoại' });
    expect(direct.tag).toBe(`call:${CALL}:missed`);
    expect(direct.data).toMatchObject({
      type: 'call.missed',
      callId: CALL,
      conversationId: CONV,
      fromUserId: AN,
      fromName: 'Nguyễn An',
      media: 'audio',
      deepLink: `/chat/${CONV}`,
      webLink: `/dashboard#chat/${CONV}`,
    });
    expect(Object.values(direct.data).every((value) => typeof value === 'string')).toBe(true);
    expect(callMissedMessage(ended(), { fromName: 'Nguyễn An', groupName: 'Ban dự án' }).notification.body).toBe('Nguyễn An · Video · Ban dự án');
    expect(callMissedMessage(ended(), { fromName: '   ', groupName: '' }).notification.body).toBe('Đồng nghiệp · Video');
  });
});

describe('FcmPushDispatcher.handleCallMissed', () => {
  const NOW = Date.parse(END) + 2_000;
  const tokens = [
    { id: 'tok-b', user_id: BINH, token: 'android_token_binh_0000001', platform: 'android' as const },
    { id: 'tok-c', user_id: CHI, token: 'android_token_chi_0000000002', platform: 'android' as const },
    { id: 'tok-a', user_id: AN, token: 'android_token_an_00000000003', platform: 'android' as const },
  ];
  function makeDb(kind: 'group' | 'direct' = 'direct', failTokens = false) {
    const db = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('to_regclass')) return { rows: [{ relation: 'core_schema.fcm_device_tokens' }] };
        if (failTokens && sql.includes('FROM core_schema.fcm_device_tokens t')) throw new Error('db down');
        if (sql.includes('FROM core_schema.fcm_device_tokens t')) {
          const wanted = new Set((params?.[0] as string[]) ?? []);
          return { rows: tokens.filter((t) => wanted.has(t.user_id)) };
        }
        if (sql.includes('SELECT full_name FROM core_schema.users')) return { rows: [{ full_name: 'Nguyễn An' }] };
        if (sql.includes('FROM chat_schema.conversations')) return { rows: [{ kind, title: kind === 'group' ? 'Ban dự án' : null }] };
        return { rows: [], rowCount: 1 };
      }),
    };
    return db;
  }
  const sender = () =>
    ({
      sendEachForMulticast: jest.fn(async (list: readonly string[]) => list.map(() => ({ success: true }))),
      sendCallEachForMulticast: jest.fn(async (list: readonly string[]) => list.map(() => ({ success: true }))),
    }) satisfies FcmMulticastSender;
  const dispatcher = (s: FcmMulticastSender | null, enabled = true) => new FcmPushDispatcher(s, { callPushEnabled: enabled, now: () => NOW });

  it('gửi thông báo HIỂN THỊ (kênh thường, không data-only, không gói đổ chuông) đúng cho người nhỡ, không gửi người gọi', async () => {
    const s = sender();
    const call = ended({
      participants: [
        { userId: AN, status: 'left', joinedAt: START },
        { userId: BINH, status: 'missed' },
        { userId: CHI, status: 'declined' },
      ],
    });
    const outcome = await dispatcher(s).handleCallMissed(makeDb('group') as never, call);
    expect(outcome).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(s.sendCallEachForMulticast).not.toHaveBeenCalled();
    const [list, message] = (s.sendEachForMulticast as jest.Mock).mock.calls[0]!;
    expect(list).toEqual(['android_token_binh_0000001']);
    expect(message.notification).toEqual({ title: 'Cuộc gọi nhỡ', body: 'Nguyễn An · Video · Ban dự án' });
    expect(message.data.type).toBe('call.missed');
    expect(message.tag).toBe(`call:${CALL}:missed`);
  });

  it('người đã nhận hoặc đã từ chối không bị báo nhỡ; không ai nhỡ thì không chạm DB', async () => {
    const s = sender();
    const db = makeDb();
    expect(await dispatcher(s).handleCallMissed(db as never, answered)).toEqual({ sent: 0, removed: 0, failed: 0 });
    const declined = ended({ endReason: 'declined', participants: [{ userId: AN, status: 'left', joinedAt: START }, { userId: BINH, status: 'declined' }] });
    expect(await dispatcher(s).handleCallMissed(db as never, declined)).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(s.sendEachForMulticast).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });

  it('nhóm: chỉ người nhỡ nhận, người đã nhận (left) trong cùng cuộc thì không', async () => {
    const s = sender();
    const call = ended({
      answeredAt: START,
      endReason: 'hangup',
      participants: [
        { userId: AN, status: 'left', joinedAt: START },
        { userId: BINH, status: 'left', joinedAt: START },
        { userId: CHI, status: 'missed' },
      ],
    });
    await dispatcher(s).handleCallMissed(makeDb('group') as never, call);
    expect((s.sendEachForMulticast as jest.Mock).mock.calls[0]![0]).toEqual(['android_token_chi_0000000002']);
  });

  it('cờ CALL_PUSH_ENABLED tắt, chưa có FCM, payload sai dạng, sự kiện quá cũ: không gửi', async () => {
    const s = sender();
    expect(await dispatcher(s, false).handleCallMissed(makeDb() as never, ended())).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(await dispatcher(null).handleCallMissed(makeDb() as never, ended())).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(await dispatcher(s).handleCallMissed(makeDb() as never, { callId: 'x' })).toEqual({ sent: 0, removed: 0, failed: 0 });
    const old = new FcmPushDispatcher(s, { callPushEnabled: true, now: () => Date.parse(END) + MISSED_CALL_PUSH_MAX_AGE_MS + 1 });
    expect(await old.handleCallMissed(makeDb() as never, ended())).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(s.sendEachForMulticast).not.toHaveBeenCalled();
  });

  it('lỗi không ném ra: DB lỗi, FCM ném lỗi', async () => {
    const s = sender();
    await expect(dispatcher(s).handleCallMissed(makeDb('direct', true) as never, ended())).resolves.toMatchObject({ failed: 1 });
    const boom: FcmMulticastSender = { sendEachForMulticast: jest.fn(async () => Promise.reject(new Error('fcm down'))) };
    await expect(dispatcher(boom).handleCallMissed(makeDb() as never, ended())).resolves.toBeDefined();
  });
});
