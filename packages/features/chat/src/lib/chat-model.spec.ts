import { CHAT_MENTION_ALL_ID, type ChatMemberView, type ChatMessageView, type ChatPerson } from '@enterprise-platform/contracts-chat';
import {
  composerSegments,
  applyMention,
  canEdit,
  dateTimeLabel,
  dayLabel,
  deliveryStatus,
  findMentionQuery,
  fold,
  isSafeLink,
  keptMentions,
  linkHost,
  matchesMentionAll,
  mentionIdsOf,
  mergeMessages,
  namePastedFile,
  previewText,
  shortTime,
  splitBody,
  suggestPeople,
  systemText,
  threadItems,
} from './chat-model';
import { applyPresenceSignal, lastSeenLabel } from './presence';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const BINH = 'aaaaaaaa-0000-4000-8000-000000000003';

function message(over: Partial<ChatMessageView>): ChatMessageView {
  return {
    id: 'm1',
    conversationId: 'c1',
    senderId: AN,
    kind: 'text',
    body: 'Xin chào',
    mentions: [],
    replyTo: null,
    attachments: [],
    reactions: [],
    systemEvent: null,
    clientId: null,
    isEdited: false,
    isDeleted: false,
    createdAt: '2026-10-23T08:00:00.000Z',
    updatedAt: '2026-10-23T08:00:00.000Z',
    ...over,
  };
}

const people: ChatPerson[] = [
  { id: ME, fullName: 'Hồ Thọ', email: 'tho@test.local', avatarVersion: null },
  { id: AN, fullName: 'Nguyễn Văn An', email: 'an@test.local', avatarVersion: 2 },
  { id: BINH, fullName: 'Trần Thị Bình', email: 'binh@test.local', avatarVersion: null },
];

describe('nhắc tên', () => {
  it('nhận ra "@" đang gõ ở đầu dòng hoặc sau khoảng trắng, cho phép tên nhiều tiếng', () => {
    expect(findMentionQuery('Chào @Ngu', 9)).toEqual({ start: 5, query: 'Ngu' });
    expect(findMentionQuery('@Nguyễn Văn', 11)).toEqual({ start: 0, query: 'Nguyễn Văn' });
    expect(findMentionQuery('email@test', 10)).toBeNull();
    expect(findMentionQuery('xong\n@', 6)).toEqual({ start: 5, query: '' });
    expect(findMentionQuery('@an\nkhác', 8)).toBeNull();
  });

  it('gợi ý không dấu, bỏ chính mình; chèn "@Họ Tên " và chỉ giữ người còn trong nội dung', () => {
    expect(suggestPeople(people, 'binh', { excludeId: ME }).map((p) => p.id)).toEqual([BINH]);
    expect(suggestPeople(people, '', { excludeId: ME }).map((p) => p.id)).toEqual([AN, BINH]);
    const next = applyMention('Chào @an', { start: 5, query: 'an' }, 8, 'Nguyễn Văn An');
    expect(next).toEqual({ text: 'Chào @Nguyễn Văn An ', caret: 20 });
    const picked = new Map([
      [AN, 'Nguyễn Văn An'],
      [BINH, 'Trần Thị Bình'],
    ]);
    expect(keptMentions('Chào @Nguyễn Văn An', picked)).toEqual([AN]);
  });

  it('tách nội dung thành chữ, lời nhắc (tên dài trước) và liên kết', () => {
    const segments = splitBody('@Nguyễn Văn An xem https://erp.test/a, nhé @Nguyễn', [{ id: AN, name: 'Nguyễn Văn An' }]);
    expect(segments).toEqual([
      { kind: 'mention', text: '@Nguyễn Văn An', userId: AN },
      { kind: 'text', text: ' xem ' },
      { kind: 'link', text: 'https://erp.test/a', href: 'https://erp.test/a' },
      { kind: 'text', text: ', nhé @Nguyễn' },
    ]);
    expect(fold('Đặng Thị Ánh')).toBe('dang thi anh');
  });

  it('thẻ @all: gợi ý khi gõ trống/"al"/"tat ca", không gợi ý khi gõ tên khác', () => {
    expect(['', 'a', 'al', 'ALL', 'tat ca', 'moi ng', 'tất'].map(matchesMentionAll)).toEqual([true, true, true, true, true, true, true]);
    expect(['binh', 'x', 'alo', 'ngu', 't', 'ca'].map(matchesMentionAll)).toEqual([false, false, false, false, false, false]);
  });

  it('mentionIdsOf: thêm id đặc biệt khi còn chữ @all đứng riêng và cuộc cho phép', () => {
    const picked = new Map([[AN, 'Nguyễn Văn An']]);
    expect(mentionIdsOf('@all và @Nguyễn Văn An', picked, true)).toEqual([AN, CHAT_MENTION_ALL_ID]);
    expect(mentionIdsOf('Chào @ALL.', new Map(), true)).toEqual([CHAT_MENTION_ALL_ID]);
    expect(mentionIdsOf('@all', new Map(), false)).toEqual([]);
    expect(mentionIdsOf('gửi email@allhands.vn', new Map(), true)).toEqual([]);
    expect(mentionIdsOf('đã xoá chữ', new Map(), true)).toEqual([]);
  });

  it('splitBody tô thẻ @all (id đặc biệt) khi đứng riêng; "email@allhands" và client cũ (không có id) thì là chữ thường', () => {
    const mentioned = [{ id: AN, name: 'Nguyễn Văn An' }, { id: CHAT_MENTION_ALL_ID, name: 'Người dùng' }];
    expect(splitBody('@all họp, cc @Nguyễn Văn An và email@allhands.vn', mentioned)).toEqual([
      { kind: 'mention', text: '@all', userId: CHAT_MENTION_ALL_ID },
      { kind: 'text', text: ' họp, cc ' },
      { kind: 'mention', text: '@Nguyễn Văn An', userId: AN },
      { kind: 'text', text: ' và email@allhands.vn' },
    ]);
    expect(splitBody('Chào @ALL!', mentioned)).toEqual([
      { kind: 'text', text: 'Chào ' },
      { kind: 'mention', text: '@ALL', userId: CHAT_MENTION_ALL_ID },
      { kind: 'text', text: '!' },
    ]);
    expect(splitBody('@all họp', [])).toEqual([{ kind: 'text', text: '@all họp' }]);
  });
});

describe('dải tin', () => {
  it('gộp tin theo id (bản mới thắng) và sắp theo thời gian', () => {
    const a = message({ id: 'a', createdAt: '2026-10-23T08:00:00.000Z' });
    const b = message({ id: 'b', createdAt: '2026-10-23T08:01:00.000Z' });
    const edited = { ...a, body: 'Đã sửa', isEdited: true };
    expect(mergeMessages([b, a], [edited]).map((m) => [m.id, m.body])).toEqual([
      ['a', 'Đã sửa'],
      ['b', 'Xin chào'],
    ]);
  });

  it('tải lại cả trang: tin không đổi giữ nguyên đối tượng cũ, tin đổi (nội dung, cảm xúc, tệp) lấy bản mới', () => {
    const a = message({ id: 'a', createdAt: '2026-10-23T08:00:00.000Z' });
    const b = message({ id: 'b', createdAt: '2026-10-23T08:01:00.000Z' });
    const current = [a, b];
    // Máy chủ trả lại bản sao có cùng nội dung (đối tượng khác).
    const sameA = JSON.parse(JSON.stringify(a)) as ChatMessageView;
    const reacted = { ...JSON.parse(JSON.stringify(b)), reactions: [{ reaction: 'like', userIds: [ME] }] } as ChatMessageView;
    const merged = mergeMessages(current, [sameA, reacted]);
    expect(merged[0]).toBe(a);
    expect(merged[1]).toBe(reacted);
    expect(merged[1]).not.toBe(b);
  });

  it('chia mốc ngày, gom tin liền nhau của cùng người, tin hệ thống đứng riêng', () => {
    const now = new Date('2026-10-23T12:00:00');
    const items = threadItems(
      [
        message({ id: '1', createdAt: new Date('2026-10-22T09:00:00').toISOString() }),
        message({ id: '2', createdAt: new Date('2026-10-23T09:00:00').toISOString() }),
        message({ id: '3', createdAt: new Date('2026-10-23T09:02:00').toISOString() }),
        message({ id: '4', senderId: ME, createdAt: new Date('2026-10-23T09:03:00').toISOString() }),
        message({ id: '5', kind: 'system', systemEvent: { type: 'member.left' }, createdAt: new Date('2026-10-23T09:04:00').toISOString() }),
      ],
      now,
    );
    expect(items.map((item) => (item.kind === 'message' ? `${item.message.id}:${item.first ? 'F' : ''}${item.last ? 'L' : ''}` : item.kind === 'date' ? item.label : 'system'))).toEqual([
      'Hôm qua',
      '1:FL',
      'Hôm nay',
      '2:F',
      '3:L',
      '4:FL',
      'system',
    ]);
    expect(dayLabel(new Date('2026-10-01T09:00:00').toISOString(), now)).toBe('01/10/2026');
  });
});

describe('trạng thái tin của mình', () => {
  const sent = message({ senderId: ME, createdAt: '2026-10-23T08:00:00.000Z' });
  const member = (userId: string, read: string | null, delivered: string | null): ChatMemberView => ({ userId, role: 'member', lastReadAt: read, lastDeliveredAt: delivered });

  it('đã gửi, đã nhận, đã xem theo mốc của người khác (bỏ qua mốc của chính mình)', () => {
    expect(deliveryStatus(sent, [member(ME, '2026-10-23T08:00:00.000Z', '2026-10-23T08:00:00.000Z'), member(AN, null, null)], ME)).toEqual({ kind: 'sent' });
    expect(deliveryStatus(sent, [member(AN, null, '2026-10-23T08:00:00.000Z')], ME)).toEqual({ kind: 'delivered' });
    expect(deliveryStatus(sent, [member(AN, '2026-10-23T08:05:00.000Z', '2026-10-23T08:05:00.000Z'), member(BINH, '2026-10-23T07:00:00.000Z', null)], ME)).toEqual({
      kind: 'seen',
      readers: [AN],
    });
  });

  it('chỉ sửa được trong khung thời gian cho phép', () => {
    expect(canEdit(sent, 15, new Date('2026-10-23T08:14:00.000Z'))).toBe(true);
    expect(canEdit(sent, 15, new Date('2026-10-23T08:16:00.000Z'))).toBe(false);
  });
});

describe('chữ hiển thị', () => {
  const nameOf = (id: string) => people.find((p) => p.id === id)?.fullName ?? '?';

  it('dòng xem trước ở danh sách', () => {
    const base = { id: 'm', senderId: AN, kind: 'text' as const, excerpt: 'Họp lúc 9h', attachmentCount: 0, hasImage: false, isDeleted: false, systemEvent: null, createdAt: '' };
    expect(previewText(base, { me: ME, kind: 'direct', nameOf })).toBe('Họp lúc 9h');
    expect(previewText(base, { me: ME, kind: 'group', nameOf })).toBe('Nguyễn Văn An: Họp lúc 9h');
    expect(previewText({ ...base, senderId: ME }, { me: ME, kind: 'direct', nameOf })).toBe('Bạn: Họp lúc 9h');
    expect(previewText({ ...base, excerpt: '', hasImage: true, attachmentCount: 2 }, { me: ME, kind: 'direct', nameOf })).toBe('2 ảnh');
    expect(previewText({ ...base, isDeleted: true }, { me: ME, kind: 'group', nameOf })).toBe('Nguyễn Văn An đã thu hồi một tin nhắn');
    expect(previewText(null, { me: ME, kind: 'group', nameOf })).toBe('Chưa có tin nhắn');
  });

  it('tin hệ thống của nhóm', () => {
    expect(systemText({ type: 'members.added', userIds: [AN, BINH] }, 'Bạn', nameOf)).toBe('Bạn đã thêm Nguyễn Văn An, Trần Thị Bình vào nhóm');
    expect(systemText({ type: 'title.changed', title: 'Kế toán' }, 'An', nameOf)).toBe('An đã đổi tên nhóm thành "Kế toán"');
    expect(systemText({ type: 'avatar.changed' }, 'An', nameOf)).toBe('An đã đổi ảnh nhóm');
    expect(systemText({ type: 'avatar.changed', removed: true }, 'Bạn', nameOf)).toBe('Bạn đã gỡ ảnh nhóm');
    // Cuộc chung toàn công ty không gọi là "nhóm".
    expect(systemText({ type: 'title.changed', title: 'Công ty SVN' }, 'An', nameOf, 'company')).toBe('An đã đổi tên cuộc trò chuyện thành "Công ty SVN"');
    expect(systemText({ type: 'avatar.changed' }, 'An', nameOf, 'company')).toBe('An đã đổi ảnh đại diện');
    expect(systemText({ type: 'avatar.changed', removed: true }, 'An', nameOf, 'company')).toBe('An đã gỡ ảnh đại diện');
  });

  it('tin hệ thống của quản lý nhóm: phó nhóm, nhường quyền, vào nhóm, ghi chú, bình chọn', () => {
    expect(systemText({ type: 'role.changed', userId: AN, role: 'deputy' }, 'Bạn', nameOf)).toBe('Bạn đã bổ nhiệm Nguyễn Văn An làm phó nhóm');
    expect(systemText({ type: 'role.changed', userId: AN, role: 'member' }, 'Bạn', nameOf)).toBe('Bạn đã gỡ vai trò phó nhóm của Nguyễn Văn An');
    expect(systemText({ type: 'owner.transferred', userId: BINH }, 'Bạn', nameOf)).toBe('Bạn đã nhường quyền trưởng nhóm cho Trần Thị Bình');
    expect(systemText({ type: 'member.joined', viaLink: true }, 'An', nameOf)).toBe('An đã tham gia nhóm bằng liên kết');
    expect(systemText({ type: 'member.joined' }, 'An', nameOf)).toBe('An đã tham gia nhóm');
    expect(systemText({ type: 'note.created', title: 'Lịch họp' }, 'An', nameOf)).toBe('An đã tạo ghi chú "Lịch họp"');
    expect(systemText({ type: 'poll.created', question: 'Ăn gì?' }, 'An', nameOf)).toBe('An đã tạo bình chọn "Ăn gì?"');
  });

  it('xem trước tin "đổi ảnh nhóm" ở danh sách', () => {
    const preview = {
      id: 'm9',
      senderId: AN,
      kind: 'system' as const,
      excerpt: '',
      attachmentCount: 0,
      hasImage: false,
      isDeleted: false,
      systemEvent: { type: 'avatar.changed' as const },
      createdAt: '2026-10-23T08:00:00.000Z',
    };
    expect(previewText(preview, { me: ME, kind: 'group', nameOf })).toBe('Nguyễn Văn An đã đổi ảnh nhóm');
  });

  it('ngày giờ dd/MM/yyyy HH:mm, tên miền và liên kết an toàn của mục chia sẻ', () => {
    expect(dateTimeLabel(new Date(2026, 10, 5, 8, 7).toISOString())).toBe('05/11/2026 08:07');
    expect(dateTimeLabel(null)).toBe('');
    expect(linkHost('https://www.example.com/a?b=1')).toBe('example.com');
    expect(linkHost('khong-phai-url')).toBe('khong-phai-url');
    expect(isSafeLink('https://example.com')).toBe(true);
    expect(isSafeLink('data:text/html,abc')).toBe(false);
    expect(isSafeLink('ftp://example.com/tep')).toBe(false);
  });

  it('ảnh dán từ khay nhớ tạm được đặt tên riêng', () => {
    const pasted = namePastedFile(new File(['x'], 'image.png', { type: 'image/png' }), 0, new Date(2026, 9, 23, 8, 5, 9));
    expect(pasted.name).toBe('anh-dan-20261023-080509.png');
    const named = new File(['x'], 'bao-cao.pdf', { type: 'application/pdf' });
    expect(namePastedFile(named, 0)).toBe(named);
  });
});

describe('trạng thái trực tuyến', () => {
  it('áp tín hiệu vào và ra mạng', () => {
    let state = { online: new Set<string>(), lastSeen: new Map<string, string>() } as ReturnType<typeof applyPresenceSignal>;
    state = applyPresenceSignal(state, { userId: AN, online: true, lastSeenAt: null });
    expect([...state.online]).toEqual([AN]);
    state = applyPresenceSignal(state, { userId: AN, online: false, lastSeenAt: '2026-10-23T08:00:00.000Z' });
    expect(state.online.size).toBe(0);
    expect(state.lastSeen.get(AN)).toBe('2026-10-23T08:00:00.000Z');
  });

  it('nhãn "hoạt động ... trước"', () => {
    const now = new Date('2026-10-23T10:00:00.000Z');
    expect(lastSeenLabel(undefined, now)).toBe('Ngoại tuyến');
    expect(lastSeenLabel('2026-10-23T09:59:40.000Z', now)).toBe('Vừa mới hoạt động');
    expect(lastSeenLabel('2026-10-23T09:55:00.000Z', now)).toBe('Hoạt động 5 phút trước');
    expect(lastSeenLabel('2026-10-23T07:00:00.000Z', now)).toBe('Hoạt động 3 giờ trước');
    expect(lastSeenLabel('2026-10-22T09:00:00.000Z', now)).toBe('Hoạt động hôm qua');
  });
});

describe('thẻ cuộc gọi trong dải tin', () => {
  const callData = { callId: 'k1', media: 'video', mode: 'pair', initiatorId: AN, answeredAt: null, endedAt: '2026-10-23T08:01:00.000Z', durationSeconds: 0, endReason: 'timeout', participants: [{ userId: AN, status: 'left' }, { userId: ME, status: 'missed' }] };
  const callMessage = (over: Record<string, unknown> = {}) => message({ id: 'k', kind: 'call', body: 'Cuộc gọi nhỡ', ...over } as unknown as Partial<ChatMessageView>);

  it('tin kind "call" có dữ liệu thành mục "call", cắt chuỗi tin liền nhau của cùng người', () => {
    const items = threadItems([
      message({ id: 'a', createdAt: '2026-10-23T08:00:00.000Z' }),
      callMessage({ call: callData, createdAt: '2026-10-23T08:00:30.000Z' }),
      message({ id: 'b', createdAt: '2026-10-23T08:01:00.000Z' }),
    ]);
    expect(items.map((item) => item.kind)).toEqual(['date', 'message', 'call', 'message']);
    const [, first, , last] = items;
    expect(first).toMatchObject({ first: true, last: true });
    expect(last).toMatchObject({ first: true, last: true });
  });

  it('thiếu dữ liệu call: hiện như tin chữ bằng body', () => {
    const items = threadItems([callMessage({ call: undefined })]);
    expect(items.map((item) => item.kind)).toEqual(['date', 'message']);
  });

  it('dòng xem trước: "Cuộc gọi video", nhỡ là "Cuộc gọi nhỡ" (không kèm tên người gửi); thiếu dữ liệu thì dùng excerpt', () => {
    const nameOf = () => 'An';
    const base = { id: 'm', senderId: AN, kind: 'call', excerpt: 'Cuộc gọi dự phòng', attachmentCount: 0, hasImage: false, isDeleted: false, systemEvent: null, createdAt: '' };
    const preview = (over: Record<string, unknown>) => previewText({ ...base, ...over } as never, { me: ME, kind: 'group', nameOf });
    expect(preview({ call: callData })).toBe('Cuộc gọi nhỡ');
    expect(preview({ call: { ...callData, answeredAt: '2026-10-23T08:00:10.000Z', participants: [{ userId: AN, status: 'left' }, { userId: ME, status: 'left' }] } })).toBe('Cuộc gọi video');
    expect(preview({ senderId: ME, call: { ...callData, initiatorId: ME } })).toBe('Cuộc gọi video');
    expect(preview({})).toBe('Cuộc gọi dự phòng');
    expect(preview({ excerpt: '' })).toBe('Cuộc gọi');
  });

  it('tải lại trang: dữ liệu call đổi thì lấy bản mới', () => {
    const a = callMessage({ call: callData });
    const same = JSON.parse(JSON.stringify(a)) as ChatMessageView;
    expect(mergeMessages([a], [same])[0]).toBe(a);
    const changed = callMessage({ call: { ...callData, durationSeconds: 9, answeredAt: 'x' } });
    expect(mergeMessages([a], [changed])[0]).toBe(changed);
  });
});

describe('composerSegments (tô xanh tên được nhắc trong ô soạn)', () => {
  const picked = new Map([
    ['u1', 'Nguyễn Văn An'],
    ['u2', 'An'],
  ]);

  it('chỉ tô người đã chọn, dò tên dài trước', () => {
    const segments = composerSegments('Chào @Nguyễn Văn An và @An nhé', picked, false);
    expect(segments.filter((s) => s.kind === 'mention').map((s) => [s.text, s.userId])).toEqual([
      ['@Nguyễn Văn An', 'u1'],
      ['@An', 'u2'],
    ]);
    expect(segments.map((s) => s.text).join('')).toBe('Chào @Nguyễn Văn An và @An nhé');
  });

  it('chữ gõ tay chưa chọn từ danh sách thì không tô', () => {
    const segments = composerSegments('Xin @Bình xem giúp', picked, false);
    expect(segments.every((s) => s.kind === 'text')).toBe(true);
  });

  it('@all chỉ tô khi nhóm cho phép và đứng riêng', () => {
    expect(composerSegments('Cả nhà @all nhé', new Map(), true).some((s) => s.kind === 'mention' && s.text.toLowerCase() === '@all')).toBe(true);
    expect(composerSegments('Cả nhà @all nhé', new Map(), false).every((s) => s.kind === 'text')).toBe(true);
    expect(composerSegments('mail@allhands.vn', new Map(), true).every((s) => s.kind === 'text')).toBe(true);
  });

  it('ghép lại đúng nội dung gốc, kể cả xuống dòng', () => {
    const text = 'Dòng 1 @An\n\nDòng 3';
    expect(composerSegments(text, picked, false).map((s) => s.text).join('')).toBe(text);
  });
});

describe('giờ trong danh sách chat (khớp mốc ngày trong khung chat)', () => {
  // Thứ Tư 30/12/2026 15:36 giờ máy.
  const now = new Date(2026, 11, 30, 15, 36);
  const at = (d: number, h = 15, m = 20) => new Date(2026, 11, d, h, m).toISOString();

  it('hôm nay giờ:phút; hôm qua "Hôm qua" như mốc ngày trong khung chat', () => {
    expect(shortTime(at(30, 9, 5), now)).toBe('09:05');
    expect(shortTime(at(29), now)).toBe('Hôm qua');
    expect(dayLabel(at(29), now)).toBe('Hôm qua');
    // Hôm qua dù chưa đủ 24 giờ (23:59 hôm qua) hay hơn 24 giờ (00:01 hôm qua).
    expect(shortTime(at(29, 23, 59), now)).toBe('Hôm qua');
    expect(shortTime(at(29, 0, 1), now)).toBe('Hôm qua');
  });

  it('2–6 ngày trước: thứ; đúng 7 ngày lịch trở lên: ngày/tháng (không trùng thứ với hôm nay)', () => {
    expect(shortTime(at(28), now)).toBe('T2');
    expect(shortTime(at(27), now)).toBe('CN');
    expect(shortTime(at(24), now)).toBe('T5');
    expect(shortTime(at(23, 16, 0), now)).toBe('23/12');
    expect(shortTime(null, now)).toBe('');
    expect(shortTime('rác', now)).toBe('');
  });
});
