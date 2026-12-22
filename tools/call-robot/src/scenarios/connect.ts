/** SVN Connect: nhân viên gọi khách và khách gọi doanh nghiệp (mã gọi thật của web nhân viên và của cổng khách). */
import { randomUUID } from 'node:crypto';
import type { Device } from '../browser';
import type { FakeUser } from '../core-fake';
import type { Scenario, ScenarioContext } from '../framework';
import { ringStoppedAt, sleep, timeline } from './helpers';

function customer(ctx: ScenarioContext, label: string): { user: FakeUser; token: string } {
  const user: FakeUser = { id: randomUUID(), name: `Khách ${label}`, email: '' };
  const { token } = ctx.server.customerTokens.issue({ tenantId: ctx.tenantId, accountId: user.id, sessionId: randomUUID() });
  return { user, token };
}

/** Mốc trang khách vào giai đoạn `phase` kể từ `since`. */
async function customerPhaseAt(device: Device, phase: string, since: number, timeoutMs: number): Promise<number | null> {
  const ok = await device.waitState('(s, phase) => s.phase === phase', timeoutMs, phase);
  return ok ? await device.eventAt('snap:phase', since, { phase }) : null;
}

export const S21: Scenario = {
  id: '21-connect-nhan-vien-goi-khach',
  title: 'SVN Connect: nhân viên gọi khách → khách nghe → nhân viên cúp',
  timeoutMs: 60_000,
  async run(ctx) {
    const staff = ctx.user('NV');
    const guest = customer(ctx, 'K');
    const conversation = ctx.core.connectConversation({ customerId: guest.user.id, customerName: 'Khách thử', staffIds: [staff.id], allowedStaff: [staff.id] });
    const dS = await ctx.open('NV', staff);
    const dK = await ctx.openCustomer('K', guest.user, guest.token);
    const startAt = await dS.start(conversation.id, 'audio', { connect: true });
    const ringAt = await customerPhaseAt(dK, 'incoming', startAt, 8_000);
    ctx.metric('Nhân viên bấm gọi → máy khách đổ chuông', ringAt === null ? null : ringAt - startAt, 1_500);
    const callId = (await dS.state()).call?.callId;
    if (!callId || ringAt === null) {
      ctx.check('Khách đổ chuông', false, `nhân viên: ${JSON.stringify(await dS.state())}`);
      ctx.evidence(await timeline(dK, startAt));
      return;
    }
    ctx.check('push đổ chuông tới thiết bị của khách được phát', ctx.published(callId, 'connect.call.push.incoming').length > 0);
    const acceptAt = Date.now();
    await dK.eval('(robot) => robot.accept()');
    const audio = await ctx.hearEachOther([dS, dK], acceptAt, 10_000);
    ctx.metric('Khách bấm nghe → nghe được hai chiều', audio.at === null ? null : audio.at - acceptAt, 2_000);
    if (audio.missing.length) ctx.evidence(`chưa nghe: ${audio.missing.join(', ')}`);
    const answered = await dS.waitState('(s) => s.call && s.call.status === "active"', 5_000);
    ctx.check('Nhân viên thấy khách đã nhận', answered);
    await sleep(3_000);
    const hangupAt = await dS.hangup();
    const ended = await customerPhaseAt(dK, 'ended', hangupAt, 5_000);
    ctx.metric('Nhân viên cúp → khách biết', ended === null ? null : ended - hangupAt, 1_000);
    const sK = await dK.state();
    ctx.note(`Màn khách khi kết thúc: ${JSON.stringify(sK)}`);
    await ctx.verifyClean(callId, [staff, guest.user], '', 'connect.call.ended');
    const card = ctx.published(callId, 'connect.call.ended')[0]?.payload;
    ctx.check('thẻ cuộc gọi Connect: đã nghe, lý do hangup', Boolean(card?.answeredAt && card.endReason === 'hangup'), card ? `${card.endReason}, answeredAt=${card.answeredAt ?? 'không'}` : 'không có');
  },
};

export const S22: Scenario = {
  id: '22-connect-khach-goi',
  title: 'SVN Connect: khách gọi doanh nghiệp → 2 nhân viên đổ chuông → NV1 nghe → NV2 tắt chuông → khách cúp',
  timeoutMs: 60_000,
  async run(ctx) {
    const nv1 = ctx.user('NV1');
    const nv2 = ctx.user('NV2');
    const guest = customer(ctx, 'K');
    const conversation = ctx.core.connectConversation({ customerId: guest.user.id, customerName: 'Khách thử', staffIds: [nv1.id, nv2.id], allowedStaff: [nv1.id, nv2.id] });
    const d1 = await ctx.open('NV1', nv1);
    const d2 = await ctx.open('NV2', nv2);
    const dK = await ctx.openCustomer('K', guest.user, guest.token);
    const startAt = Date.now();
    await dK.eval('(robot, id) => robot.start(id, "audio")', conversation.id);
    await dK.waitState('(s) => Boolean(s.callId) || s.phase === "ended" || Boolean(s.error)', 8_000);
    const callId = (await dK.state()).callId;
    if (!callId) {
      ctx.check('Khách gọi được', false, JSON.stringify(await dK.state()));
      ctx.evidence(await timeline(dK, startAt));
      return;
    }
    let rangBySocket = true;
    for (const device of [d1, d2]) {
      const ok = await device.waitState('(s, id) => s.incoming && s.incoming.callId === id', 4_000, callId);
      const at = ok ? await device.eventAt('snap:incoming', startAt, { callId }) : null;
      ctx.metric(`Khách bấm gọi → ${device.label.split(':')[1]} đổ chuông (socket)`, at === null ? null : at - startAt, 1_500);
      if (!ok) rangBySocket = false;
    }
    ctx.check('push đổ chuông (FCM) cho nhân viên được phát', ctx.published(callId, 'core.call.push.incoming').some((event) => event.payload.recipientUserIds?.includes(nv1.id)));
    if (!rangBySocket) {
      ctx.evidence(await timeline(d1, startAt));
      // Không đổ chuông qua socket: nhân viên chỉ thấy khi tab hiện lại / socket nối lại (nhặt GET /calls/ringing). Giả lập tab hiện lại để đi tiếp luồng.
      const pickAt = Date.now();
      for (const device of [d1, d2]) await device.eval('(robot) => robot.controller.pickupRinging()');
      const picked = await Promise.all([d1, d2].map((device) => device.waitState('(s, id) => s.incoming && s.incoming.callId === id', 4_000, callId)));
      ctx.note(`Nhân viên KHÔNG đổ chuông qua socket; chỉ khi tab hiện lại (nhặt /calls/ringing) mới thấy: ${picked.every(Boolean) ? `có, sau ${Date.now() - pickAt} ms` : 'vẫn không'}`);
      if (!picked.every(Boolean)) return;
    }
    const acceptAt = await d1.accept();
    const stopped = await ringStoppedAt(d2, callId, acceptAt, 6_000);
    ctx.metric('NV1 nghe → NV2 tắt chuông', stopped === null ? null : stopped - acceptAt, 1_000);
    if (stopped === null) ctx.evidence(await timeline(d2, acceptAt, ['rt:', 'snap:']));
    const audio = await ctx.hearEachOther([d1, dK], acceptAt, 10_000);
    ctx.metric('NV1 bấm nghe → nghe được hai chiều với khách', audio.at === null ? null : audio.at - acceptAt, 2_000);
    const customerActive = await customerPhaseAt(dK, 'active', acceptAt, 5_000);
    ctx.metric('NV1 bấm nghe → khách thấy "đã nhận" (đồng hồ chạy)', customerActive === null ? null : customerActive - acceptAt, 1_000);
    await sleep(3_000);
    const hangupAt = Date.now();
    await dK.eval('(robot) => robot.hangup()');
    const ended = await ctx.endedAt(d1, hangupAt, 6_000);
    ctx.metric('Khách cúp → NV1 biết', ended === null ? null : ended - hangupAt, 1_000);
    const s1 = await d1.state();
    ctx.check('NV1: màn "Cuộc gọi đã kết thúc" (lý do hangup)', s1.phase === 'ended' && s1.ended?.reason === 'hangup', JSON.stringify(s1.ended));
    if (s1.ended?.reason !== 'hangup') ctx.evidence(await timeline(d1, hangupAt, ['rt:', 'snap:', 'lk:']));
    await ctx.verifyClean(callId, [nv1, nv2, guest.user], '', 'connect.call.ended');
  },
};

export const CONNECT: readonly Scenario[] = [S21, S22];
