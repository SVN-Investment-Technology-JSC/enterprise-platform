import type { Request, Response } from 'express';
import { RealtimeMeetingGuestController } from './realtime-meeting-guest.controller';
import { MEETING_GUEST_COOKIE, MeetingGuestTokens } from './realtime-meeting-guests';
import { RealtimeOriginPolicy } from './realtime.gateway';

const ORG = 'cccccccc-0000-4000-8000-000000000001';
const MEETING = 'bbbbbbbb-0000-4000-8000-000000000001';
const CODE = 'k3m9x2tq7d4h';
const ORIGIN = 'https://erp.test';

function setup(options: { readonly guestsEnabled?: boolean; readonly lookup?: unknown } = {}) {
  const tokens = new MeetingGuestTokens('s'.repeat(40));
  const calls = {
    guestsEnabled: options.guestsEnabled ?? true,
    guestMeeting: jest.fn().mockResolvedValue(
      options.lookup ?? { ok: true, meeting: { id: MEETING, code: CODE, title: 'Họp với đối tác', createdBy: 'aaaaaaaa-0000-4000-8000-000000000001', tenantId: ORG } },
    ),
  };
  const controller = new RealtimeMeetingGuestController(calls as never, new RealtimeOriginPolicy([ORIGIN]), tokens);
  const cookies: { name: string; value: string; options: Record<string, unknown> }[] = [];
  const response = {
    cookie: (name: string, value: string, opts: Record<string, unknown>) => void cookies.push({ name, value, options: opts }),
    clearCookie: (name: string) => void cookies.push({ name, value: '', options: {} }),
  } as unknown as Response;
  const request = (headers: Record<string, string> = { origin: ORIGIN }) => ({ headers, socket: { remoteAddress: '1.2.3.4' } }) as unknown as Request;
  return { controller, calls, tokens, cookies, response, request };
}

describe('Đường HTTP của khách vào họp', () => {
  it('xin phiên: đặt cookie HttpOnly SameSite=Lax gắn đúng cuộc họp, trả tên cuộc họp và phiên', async () => {
    const s = setup();
    const result = await s.controller.join(s.request(), s.response, { org: ORG, code: CODE.toUpperCase(), name: '  Chị   Lan  ' });
    expect(result.meeting).toEqual({ title: 'Họp với đối tác', code: CODE });
    expect(result.session).toMatchObject({ name: 'Chị Lan', code: CODE, org: ORG });
    expect(s.cookies).toHaveLength(1);
    expect(s.cookies[0]).toMatchObject({ name: MEETING_GUEST_COOKIE, options: { httpOnly: true, sameSite: 'lax', path: '/' } });
    expect(s.tokens.verify(s.cookies[0]!.value)).toMatchObject({ tenantId: ORG, meetingId: MEETING, name: 'Chị Lan' });
  });

  it('đổi tên trong cùng cuộc họp giữ nguyên mã khách', async () => {
    const s = setup();
    const first = await s.controller.join(s.request(), s.response, { org: ORG, code: CODE, name: 'Tên cũ' });
    const cookie = `${MEETING_GUEST_COOKIE}=${s.cookies[0]!.value}`;
    const second = await s.controller.join(s.request({ origin: ORIGIN, cookie }), s.response, { org: ORG, code: CODE, name: 'Tên mới' });
    expect(second.session.guestId).toBe(first.session.guestId);
    expect(second.session.name).toBe('Tên mới');
    expect(s.controller.session(s.request({ cookie: `${MEETING_GUEST_COOKIE}=${s.cookies[1]!.value}` })).session?.name).toBe('Tên mới');
  });

  it('chặn: Origin lạ, tên trống/quá dài, công ty hay mã sai dạng, cuộc họp không cho khách (404 chung)', async () => {
    const s = setup();
    await expect(s.controller.join(s.request({ origin: 'https://evil.test' }), s.response, { org: ORG, code: CODE, name: 'A' })).rejects.toMatchObject({ status: 403 });
    await expect(s.controller.join(s.request(), s.response, { org: ORG, code: CODE, name: '   ' })).rejects.toMatchObject({ status: 400 });
    await expect(s.controller.join(s.request(), s.response, { org: ORG, code: CODE, name: 'x'.repeat(61) })).rejects.toMatchObject({ status: 400 });
    await expect(s.controller.join(s.request(), s.response, { org: 'abc', code: CODE, name: 'A' })).rejects.toMatchObject({ status: 404 });
    await expect(s.controller.join(s.request(), s.response, { org: ORG, code: 'sai', name: 'A' })).rejects.toMatchObject({ status: 404 });
    const closed = setup({ lookup: { ok: false, reason: 'not_found' } });
    await expect(closed.controller.join(closed.request(), closed.response, { org: ORG, code: CODE, name: 'A' })).rejects.toMatchObject({ status: 404 });
    await expect(closed.controller.preview(closed.request(), ORG, CODE)).rejects.toMatchObject({ status: 404 });
    expect(s.cookies).toHaveLength(0);
    expect(closed.cookies).toHaveLength(0);
  });

  it('chưa cấu hình khách thì 503; quá 10 lần xin phiên mỗi phút một IP thì 429', async () => {
    const off = setup({ guestsEnabled: false });
    await expect(off.controller.preview(off.request(), ORG, CODE)).rejects.toMatchObject({ status: 503 });
    const s = setup();
    for (let index = 0; index < 10; index += 1) await s.controller.join(s.request(), s.response, { org: ORG, code: CODE, name: `K${index}` });
    await expect(s.controller.join(s.request(), s.response, { org: ORG, code: CODE, name: 'K' })).rejects.toMatchObject({ status: 429 });
  });

  it('không có / sai cookie thì phiên rỗng; rời phiên xoá cookie (cần đúng Origin)', () => {
    const s = setup();
    expect(s.controller.session(s.request({})).session).toBeNull();
    expect(s.controller.session(s.request({ cookie: `${MEETING_GUEST_COOKIE}=giả.mạo` })).session).toBeNull();
    expect(() => s.controller.leave(s.request({ origin: 'https://evil.test' }), s.response)).toThrow();
    expect(s.controller.leave(s.request(), s.response)).toEqual({ ok: true });
    expect(s.cookies.at(-1)?.name).toBe(MEETING_GUEST_COOKIE);
  });
});
