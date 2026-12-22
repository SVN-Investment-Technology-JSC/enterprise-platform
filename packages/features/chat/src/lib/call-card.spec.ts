import { callCardText, callDurationText, callOutcome, callPreviewText, parseCallCard, readCallCard, type CallCard } from './call-card';

const ME = 'user-me';
const PEER = 'user-peer';
const THIRD = 'user-third';

const card = (over: Partial<CallCard> = {}): CallCard => ({
  callId: 'c1',
  media: 'video',
  mode: 'pair',
  initiatorId: ME,
  startedAt: '2026-12-05T03:00:00.000Z',
  answeredAt: null,
  endedAt: '2026-12-05T03:00:45.000Z',
  durationSeconds: 0,
  endReason: 'timeout',
  participants: [
    { userId: ME, status: 'left' },
    { userId: PEER, status: 'missed' },
  ],
  ...over,
});
const answered = (over: Partial<CallCard> = {}) =>
  card({
    answeredAt: '2026-12-05T03:00:10.000Z',
    endedAt: '2026-12-05T03:03:15.000Z',
    durationSeconds: 185,
    endReason: 'hangup',
    participants: [
      { userId: ME, status: 'left' },
      { userId: PEER, status: 'left' },
    ],
    ...over,
  });

describe('thời lượng', () => {
  it('"X phút Y giây": dưới một phút chỉ giây, tròn phút bỏ giây, từ một giờ "H giờ M phút"', () => {
    expect(callDurationText(0)).toBe('0 giây');
    expect(callDurationText(45)).toBe('45 giây');
    expect(callDurationText(185)).toBe('3 phút 5 giây');
    expect(callDurationText(120)).toBe('2 phút');
    expect(callDurationText(3725)).toBe('1 giờ 2 phút');
    expect(callDurationText(3600)).toBe('1 giờ');
    expect(callDurationText(-3)).toBe('0 giây');
    expect(callDurationText(Number.NaN)).toBe('0 giây');
  });
});

describe('thẻ cuộc gọi theo góc nhìn người gọi', () => {
  it('có người nhận: "Cuộc gọi video đi" / "thoại đi" kèm thời lượng', () => {
    expect(callCardText(answered(), ME)).toMatchObject({ title: 'Cuộc gọi video đi', subtitle: '3 phút 5 giây', outcome: 'answered', missed: false, icon: 'video' });
    expect(callCardText(answered({ media: 'audio' }), ME)).toMatchObject({ title: 'Cuộc gọi thoại đi', icon: 'audio' });
  });

  it('người nhận đã vào rồi rời cũng tính là có nhận (kể cả khi thiếu answeredAt)', () => {
    expect(callOutcome(answered({ answeredAt: null }), ME)).toBe('answered');
  });

  it('tự huỷ khi chưa ai nhận: "Bạn đã hủy" + "Cuộc gọi video"', () => {
    const c = card({ endReason: 'cancelled', participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'missed' }] });
    expect(callCardText(c, ME)).toMatchObject({ title: 'Bạn đã hủy', subtitle: 'Cuộc gọi video', outcome: 'cancelled' });
  });

  it('hết chuông không ai nghe: "Không trả lời" (không đỏ vì là cuộc của mình)', () => {
    expect(callCardText(card(), ME)).toMatchObject({ title: 'Không trả lời', subtitle: 'Cuộc gọi video', missed: false, icon: 'missed' });
  });

  it('mọi người từ chối: "Người nhận đã từ chối"; bận: "Người nhận đang bận"', () => {
    const declined = card({ endReason: 'declined', participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'declined' }] });
    expect(callCardText(declined, ME)).toMatchObject({ title: 'Người nhận đã từ chối', subtitle: 'Cuộc gọi video' });
    const busy = card({ endReason: 'busy', participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'busy' }] });
    expect(callCardText(busy, ME)).toMatchObject({ title: 'Người nhận đang bận' });
    // Nhóm: một người từ chối, người kia nhỡ => không phải "mọi người từ chối".
    const mixed = card({ mode: 'room', participants: [{ userId: ME, status: 'left' }, { userId: PEER, status: 'declined' }, { userId: THIRD, status: 'missed' }] });
    expect(callOutcome(mixed, ME)).toBe('missed');
  });

  it('thiếu danh sách người tham gia: dựa vào endReason', () => {
    expect(callOutcome(card({ participants: [], endReason: 'declined' }), ME)).toBe('declined');
    expect(callOutcome(card({ participants: [], endReason: 'busy' }), ME)).toBe('busy');
    expect(callOutcome(card({ participants: [], endReason: 'cancelled' }), ME)).toBe('cancelled');
    expect(callOutcome(card({ participants: [], endReason: null }), ME)).toBe('missed');
  });
});

describe('thẻ cuộc gọi theo góc nhìn người nhận', () => {
  const incoming = (over: Partial<CallCard> = {}) => card({ initiatorId: PEER, participants: [{ userId: PEER, status: 'left' }, { userId: ME, status: 'missed' }], ...over });

  it('đã nhận: "Cuộc gọi video đến" kèm thời lượng', () => {
    const c = answered({ initiatorId: PEER, participants: [{ userId: PEER, status: 'left' }, { userId: ME, status: 'left' }] });
    expect(callCardText(c, ME)).toMatchObject({ title: 'Cuộc gọi video đến', subtitle: '3 phút 5 giây', outcome: 'answered' });
  });

  it('nhỡ (hết chuông hoặc người gọi huỷ): "Cuộc gọi nhỡ", nhấn đỏ', () => {
    expect(callCardText(incoming(), ME)).toMatchObject({ title: 'Cuộc gọi nhỡ', subtitle: 'Cuộc gọi video', missed: true, icon: 'missed' });
    expect(callCardText(incoming({ endReason: 'cancelled' }), ME).missed).toBe(true);
  });

  it('tự từ chối: "Bạn đã từ chối", không đỏ', () => {
    const c = incoming({ endReason: 'declined', participants: [{ userId: PEER, status: 'left' }, { userId: ME, status: 'declined' }] });
    expect(callCardText(c, ME)).toMatchObject({ title: 'Bạn đã từ chối', subtitle: 'Cuộc gọi video', missed: false });
  });

  it('nhóm: thêm chữ "nhóm"; người khác trong nhóm nhận còn mình nhỡ thì vẫn là nhỡ', () => {
    const c = incoming({ mode: 'room', participants: [{ userId: PEER, status: 'left' }, { userId: THIRD, status: 'left' }, { userId: ME, status: 'missed' }], answeredAt: 'x' });
    expect(callCardText(c, ME)).toMatchObject({ title: 'Cuộc gọi nhỡ', subtitle: 'Cuộc gọi video nhóm' });
    const g = answered({ initiatorId: PEER, participants: [{ userId: PEER, status: 'left' }, { userId: ME, status: 'left' }] });
    expect(callCardText(g, ME, true).title).toBe('Cuộc gọi video nhóm đến');
    expect(callCardText(answered({ media: 'audio' }), ME, true).title).toBe('Cuộc gọi thoại nhóm đi');
  });

  it('người xem không có trong danh sách: có answeredAt thì đã nhận, không thì nhỡ; so sánh id không phân biệt hoa thường', () => {
    expect(callOutcome(answered({ initiatorId: PEER, participants: [] }), ME)).toBe('answered');
    expect(callOutcome(incoming({ participants: [] }), ME)).toBe('missed');
    expect(callOutcome(card({ initiatorId: 'USER-ME', participants: [{ userId: 'USER-ME', status: 'left' }, { userId: PEER, status: 'declined' }] }), 'user-me')).toBe('declined');
  });
});

describe('xem trước dòng cuối danh sách hội thoại', () => {
  it('"Cuộc gọi video" / "Cuộc gọi thoại"; nhỡ của người nhận là "Cuộc gọi nhỡ"', () => {
    expect(callPreviewText(answered(), ME)).toBe('Cuộc gọi video');
    expect(callPreviewText(answered({ media: 'audio' }), ME)).toBe('Cuộc gọi thoại');
    expect(callPreviewText(card(), ME)).toBe('Cuộc gọi video');
    expect(callPreviewText(card({ initiatorId: PEER, participants: [{ userId: ME, status: 'missed' }] }), ME)).toBe('Cuộc gọi nhỡ');
  });
});

describe('nhận máy mà không kết nối được (endReason failed)', () => {
  const failed = answered({ endReason: 'join_timeout', durationSeconds: 0 });

  it('người gọi và người đã nghe máy đều thấy "Không kết nối được" (không phải "đã gọi 0 giây"); xem trước nói rõ', () => {
    expect(callOutcome(failed, ME)).toBe('failed');
    expect(callOutcome(failed, PEER)).toBe('failed');
    expect(callCardText(failed, ME)).toMatchObject({ title: 'Không kết nối được', subtitle: 'Cuộc gọi video', icon: 'missed', missed: false });
    expect(callCardText(failed, PEER).title).toBe('Không kết nối được');
    expect(callPreviewText(failed, PEER)).toBe('Cuộc gọi không kết nối được');
  });

  it('cuộc nhóm: người chưa bấm nghe (nhỡ) vẫn thấy "Cuộc gọi nhỡ"', () => {
    const group = answered({ endReason: 'join_timeout', mode: 'room', participants: [...failed.participants, { userId: THIRD, status: 'missed' }] });
    expect(callOutcome(group, THIRD)).toBe('missed');
  });
});

describe('đọc dữ liệu dung sai', () => {
  it('đủ trường thì đọc đúng; thiếu trường tuỳ chọn thì suy ra (thời lượng từ mốc nhận và kết thúc, người gọi từ người gửi tin)', () => {
    const parsed = parseCallCard({ media: 'audio', answeredAt: '2026-12-05T03:00:00.000Z', endedAt: '2026-12-05T03:01:30.000Z' }, PEER);
    expect(parsed).toMatchObject({ media: 'audio', initiatorId: PEER, durationSeconds: 90, mode: 'pair', participants: [], endReason: null, callId: null });
  });

  it('bỏ người tham gia sai dạng; trạng thái vắng là invited', () => {
    const parsed = parseCallCard({ media: 'video', initiatorId: ME, participants: [null, { userId: 5 }, { userId: PEER }, { userId: THIRD, status: 'joined' }] });
    expect(parsed?.participants).toEqual([{ userId: PEER, status: 'invited' }, { userId: THIRD, status: 'joined' }]);
  });

  it('thiếu hẳn media / người gọi hoặc không phải đối tượng: không dựng được thẻ', () => {
    expect(parseCallCard(null)).toBeNull();
    expect(parseCallCard('x')).toBeNull();
    expect(parseCallCard([])).toBeNull();
    expect(parseCallCard({ media: 'hologram', initiatorId: ME })).toBeNull();
    expect(parseCallCard({ media: 'video' })).toBeNull();
  });

  it('chỉ tin kind "call" có dữ liệu hợp lệ mới là thẻ; còn lại hiện như tin chữ', () => {
    expect(readCallCard({ kind: 'text', senderId: ME, call: { media: 'video', initiatorId: ME } })).toBeNull();
    expect(readCallCard({ kind: 'call', senderId: ME })).toBeNull();
    expect(readCallCard({ kind: 'call', senderId: ME, call: { media: 'video' } })?.initiatorId).toBe(ME);
  });
});
