/** Kịch bản cơ bản 1-1: nghe/cúp, từ chối, không ai nghe, người gọi huỷ, máy bận, người nhận offline rồi lên mạng. */
import type { Scenario } from '../framework';
import { answeredSeenAt, cancelPushes, connectPair, dismiss, noteCard, ringStoppedAt, sleep, timeline } from './helpers';

export const S00: Scenario = {
  id: '00-tiem-phu-thuoc',
  title: 'Máy chủ: controller REST cuộc gọi nhận đủ gateway + chính sách Origin (DI như bản build thật)',
  timeoutMs: 10_000,
  async run(ctx) {
    const { callsController, connectController, webhookController } = ctx.server.injection;
    ctx.evidence(`design:paramtypes RealtimeCallsController = [${callsController.paramTypes.join(', ')}]`);
    ctx.evidence(`design:paramtypes RealtimeConnectCallsController = [${connectController.paramTypes.join(', ')}]`);
    ctx.evidence(`design:paramtypes RealtimeLiveKitWebhookController = [${webhookController.paramTypes.join(', ')}]`);
    ctx.check(
      'RealtimeCallsController có gateway (REST accept/decline/end/heartbeat phát call.state tới các bên)',
      callsController.gateway,
      callsController.gateway ? undefined : 'gateway = undefined: REST chỉ đổi kho, KHÔNG báo người gọi/thiết bị khác qua socket',
    );
    ctx.check(
      'RealtimeCallsController có chính sách Origin (chặn trang lạ bấm nhận/từ chối hộ)',
      callsController.origins,
      callsController.origins ? undefined : 'origins = undefined: REST không kiểm Origin',
    );
    ctx.check('RealtimeConnectCallsController có gateway', connectController.gateway, connectController.gateway ? undefined : 'gateway = undefined');
    ctx.check('RealtimeConnectCallsController có chính sách Origin', connectController.origins, connectController.origins ? undefined : 'origins = undefined');
    ctx.check(
      'RealtimeLiveKitWebhookController có gateway + RealtimeCalls (webhook phát call.state "đã kết nối")',
      webhookController.gateway && webhookController.calls,
      webhookController.gateway ? undefined : 'gateway = undefined',
    );
    if (!callsController.gateway || !callsController.origins) {
      ctx.note(
        'Nguyên nhân: tham số `@Optional() gateway?: RealtimeGateway | null` và `origins?: RealtimeOriginPolicy | null`. TypeScript (strictNullChecks, đúng cấu hình build của realtime-api) ghi kiểu `X | null` vào `design:paramtypes` là `Object`; Nest tìm nhà cung cấp `Object`, không có, và vì @Optional nên tiêm `undefined`. Kiểm thử đơn vị tự `new` controller nên không lộ. Sửa: thêm `@Inject(RealtimeGateway)` / `@Inject(RealtimeOriginPolicy)` (hoặc bỏ `| null`).',
      );
    }
  },
};

export const S01: Scenario = {
  id: '01-goi-thoai-1-1',
  title: 'Gọi thoại 1-1: đổ chuông, nghe, nói 6 giây, người gọi cúp, thẻ cuộc gọi',
  timeoutMs: 60_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b);

    const call = await connectPair(ctx, dA, dB, conversation.id);
    ctx.metric('Đổ chuông: A bấm gọi → máy B hiện cuộc gọi đến', call.ringAt === null ? null : call.ringAt - call.startAt, 1_500);
    const incomingPush = ctx.published(call.callId, 'core.call.push.incoming');
    ctx.check('push "đổ chuông" (FCM) được phát cho B', incomingPush.some((event) => event.payload.recipientUserIds?.includes(b.id)), `${incomingPush.length} gói`);
    const joinedAt = await dB.eventAt('snap:phase', call.acceptAt, { phase: 'in-call' });
    ctx.metric('B bấm nghe → B vào phòng', joinedAt === null ? null : joinedAt - call.acceptAt);
    const answeredAt = await answeredSeenAt(dA, call.acceptAt);
    ctx.metric('B bấm nghe → A thấy "đã nhận"', answeredAt === null ? null : answeredAt - call.acceptAt, 1_000);
    ctx.metric('B bấm nghe → nghe được hai chiều', call.audioAt === null ? null : call.audioAt - call.acceptAt, 2_000);
    const viaSocket = (await dA.events(call.acceptAt)).some((event) => event.type === 'rt:call.state' && event['status'] === 'active');
    ctx.note(`A biết "đã nhận" qua: ${viaSocket ? 'socket call.state' : 'KHÔNG có call.state qua socket — A tự suy từ việc B có mặt trong phòng LiveKit / nhịp tim'}`);
    if (call.missing.length > 0) ctx.evidence(`chưa nghe: ${call.missing.join(', ')}; A ${JSON.stringify(await dA.heard())} | B ${JSON.stringify(await dB.heard())}`);

    // Nói chuyện 6 giây: tiếng phải liên tục hai chiều.
    const talkFrom = Date.now();
    await sleep(6_000);
    const talkTo = Date.now();
    const gap = await ctx.worstGap([dA, dB], talkFrom, talkTo);
    ctx.metric('Khoảng mất tiếng dài nhất khi đang nói (6 s)', gap.gap, 1_500);
    ctx.evidence(`mức tiếng A nghe B: ${JSON.stringify((await dA.heard())[b.id])}; B nghe A: ${JSON.stringify((await dB.heard())[a.id])}`);

    // Tự kiểm bộ đo: B tắt micro 2,5 giây thì A KHÔNG được "nghe thấy" B (bộ đo không báo nhầm).
    await dB.toggleMic();
    const muteFrom = Date.now() + 700;
    await sleep(2_500);
    const muteTo = Date.now();
    const heardWhileMuted = await dA.audibleCount(b.id, muteFrom, muteTo);
    ctx.check('Tự kiểm bộ đo: B tắt micro thì A không nghe thấy B', heardWhileMuted === 0, `${heardWhileMuted} mẫu "nghe được" khi B tắt micro`);
    await dB.toggleMic();
    const unmuteAt = Date.now();
    const back = await ctx.waitFor(async () => (await dA.heardAfter(b.id, unmuteAt)) !== null, 4_000);
    ctx.check('B bật lại micro thì A nghe lại B', back);

    const hangupAt = await dA.hangup();
    const bEnded = await ctx.endedAt(dB, hangupAt, 5_000);
    ctx.metric('A cúp → B biết cuộc gọi kết thúc', bEnded === null ? null : bEnded - hangupAt, 1_000);
    const sA = await dA.state();
    const sB = await dB.state();
    ctx.check('A: màn kết thúc "hangup"', sA.phase === 'ended' && sA.ended?.reason === 'hangup', JSON.stringify(sA.ended));
    ctx.check('B: màn kết thúc "hangup"', sB.phase === 'ended' && sB.ended?.reason === 'hangup', JSON.stringify(sB.ended));
    await ctx.verifyClean(call.callId, [a, b]);
    const card = noteCard(ctx, call.callId, [a, b]);
    ctx.check('thẻ cuộc gọi: đã nghe (có answeredAt)', Boolean(card?.meta.answeredAt), card ? `answeredAt=${card.meta.answeredAt}` : 'không có thẻ');
    const talked = (hangupAt - call.acceptAt) / 1000;
    ctx.check(
      'thẻ cuộc gọi: thời lượng ≈ thời gian nói thật (±2 giây)',
      Boolean(card && Math.abs(card.meta.durationSeconds - talked) <= 2),
      card ? `thẻ ${card.meta.durationSeconds} s, thực tế ${talked.toFixed(1)} s` : 'không có thẻ',
    );
    ctx.check(
      'thẻ cuộc gọi: lý do hangup, A và B đều "left"',
      Boolean(card && card.meta.endReason === 'hangup' && card.meta.participants.every((p) => p.status === 'left')),
      card ? JSON.stringify(card.meta.participants.map((p) => p.status)) : '',
    );
    ctx.check('không có thông báo "cuộc gọi nhỡ"', !ctx.server.missed.some((entry) => entry.callId === call.callId));
  },
};

export const S02: Scenario = {
  id: '02-nguoi-nhan-cup',
  title: 'Người nhận cúp máy giữa cuộc',
  timeoutMs: 45_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b);
    const call = await connectPair(ctx, dA, dB, conversation.id);
    ctx.metric('B bấm nghe → nghe được hai chiều', call.audioAt === null ? null : call.audioAt - call.acceptAt, 2_000);
    await sleep(3_000);
    const hangupAt = await dB.hangup();
    const aEnded = await ctx.endedAt(dA, hangupAt, 5_000);
    ctx.metric('B cúp → A biết cuộc gọi kết thúc', aEnded === null ? null : aEnded - hangupAt, 1_000);
    const sA = await dA.state();
    ctx.check('A: màn kết thúc "hangup" ("Cuộc gọi đã kết thúc · mm:ss")', sA.phase === 'ended' && sA.ended?.reason === 'hangup', JSON.stringify(sA.ended));
    await ctx.verifyClean(call.callId, [a, b]);
    const card = noteCard(ctx, call.callId, [a, b]);
    ctx.check('thẻ cuộc gọi: đã nghe, lý do hangup', Boolean(card?.meta.answeredAt && card.meta.endReason === 'hangup'), card ? `${card.meta.endReason}` : 'không có thẻ');
  },
};

export const S03: Scenario = {
  id: '03-tu-choi',
  title: 'Người nhận bấm Từ chối',
  timeoutMs: 45_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b);
    const ring = await ctx.ring({ caller: dA, callees: [dB], conversationId: conversation.id });
    const callId = ring.callId!;
    await sleep(1_000);
    const declineAt = await dB.decline();
    const aEnded = await ctx.endedAt(dA, declineAt, 8_000);
    ctx.metric('B từ chối → A biết', aEnded === null ? null : aEnded - declineAt, 1_000);
    const sA = await dA.state();
    ctx.check('A: màn "Người nhận đã từ chối cuộc gọi."', sA.phase === 'ended' && sA.ended?.reason === 'declined', JSON.stringify(sA.ended));
    const viaSocket = (await dA.events(declineAt)).some((event) => event.type === 'rt:call.state' && event['callId'] === callId);
    ctx.check('A nhận call.state "đã từ chối" qua socket', viaSocket, viaSocket ? undefined : 'không có call.state nào tới A sau khi B từ chối');
    ctx.evidence(await timeline(dA, declineAt, ['rt:', 'snap:', 'lk:']));
    const sB = await dB.state();
    ctx.check('B: hết chuông, về rảnh', sB.phase === 'idle' && !sB.incoming, JSON.stringify({ phase: sB.phase, incoming: sB.incoming }));
    await ctx.verifyClean(callId, [a, b]);
    const card = noteCard(ctx, callId, [a, b]);
    ctx.check('thẻ cuộc gọi: lý do declined, B "declined"', Boolean(card && card.meta.endReason === 'declined' && card.meta.participants.find((p) => p.userId === b.id)?.status === 'declined'));
    const cancels = cancelPushes(ctx, callId, b.id);
    ctx.check('push huỷ chuông cho các máy khác của B: lý do declined, handledBy self', cancels.some((c) => c.reason === 'declined' && c.handledBy === 'self'), JSON.stringify(cancels));
    ctx.check('không có thông báo "cuộc gọi nhỡ" (B tự từ chối)', !ctx.server.missed.some((entry) => entry.callId === callId));
  },
};

export const S04: Scenario = {
  id: '04-khong-ai-nghe',
  title: 'Không ai nghe máy: hết giờ chuông',
  timeoutMs: 90_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b);
    const ring = await ctx.ring({ caller: dA, callees: [dB], conversationId: conversation.id });
    const callId = ring.callId!;
    const ringMs = ctx.env.ringTimeoutMs;
    const aEnded = await ctx.endedAt(dA, ring.startAt, ringMs + 10_000);
    ctx.metric(`A bấm gọi → hết chuông (máy chủ đặt ${ringMs / 1000} s)`, aEnded === null ? null : aEnded - ring.startAt, ringMs + 1_500);
    const bStopped = await ringStoppedAt(dB, callId, ring.startAt, 5_000);
    ctx.metric('A bấm gọi → máy B tắt chuông', bStopped === null ? null : bStopped - ring.startAt, ringMs + 1_500);
    const sA = await dA.state();
    const sB = await dB.state();
    ctx.check('A: màn "Không ai bắt máy."', sA.phase === 'ended' && sA.ended?.reason === 'timeout', JSON.stringify(sA.ended));
    ctx.check('B: thông báo cuộc gọi nhỡ', Boolean(sB.notice && sB.notice.includes('nhỡ')), JSON.stringify(sB.notice));
    await ctx.verifyClean(callId, [a, b]);
    const card = noteCard(ctx, callId, [a, b]);
    ctx.check('thẻ cuộc gọi: lý do timeout, B "missed"', Boolean(card && card.meta.endReason === 'timeout' && card.meta.participants.find((p) => p.userId === b.id)?.status === 'missed'));
    ctx.check('push huỷ chuông cho B: lý do timeout', cancelPushes(ctx, callId, b.id).some((c) => c.reason === 'timeout'), JSON.stringify(cancelPushes(ctx, callId, b.id)));
    ctx.check('báo "cuộc gọi nhỡ" cho B', ctx.server.missed.some((entry) => entry.callId === callId && entry.missedUserIds.includes(b.id)));
  },
};

export const S05: Scenario = {
  id: '05-nguoi-goi-huy',
  title: 'Người gọi huỷ khi đang đổ chuông',
  timeoutMs: 45_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b);
    const ring = await ctx.ring({ caller: dA, callees: [dB], conversationId: conversation.id });
    const callId = ring.callId!;
    await sleep(1_500);
    const cancelAt = await dA.hangup();
    const bStopped = await ringStoppedAt(dB, callId, cancelAt, 5_000);
    ctx.metric('A huỷ → máy B tắt chuông', bStopped === null ? null : bStopped - cancelAt, 1_000);
    const aEnded = await ctx.endedAt(dA, cancelAt, 5_000);
    ctx.metric('A huỷ → màn A kết thúc', aEnded === null ? null : aEnded - cancelAt, 1_000);
    const sA = await dA.state();
    const sB = await dB.state();
    ctx.check('A: màn "Cuộc gọi đã huỷ."', sA.phase === 'ended' && sA.ended?.reason === 'cancelled', JSON.stringify(sA.ended));
    ctx.check('B: thông báo cuộc gọi nhỡ', Boolean(sB.notice && sB.notice.includes('nhỡ')), JSON.stringify(sB.notice));
    await ctx.verifyClean(callId, [a, b]);
    const card = noteCard(ctx, callId, [a, b]);
    ctx.check('thẻ cuộc gọi: lý do cancelled, B "missed"', Boolean(card && card.meta.endReason === 'cancelled' && card.meta.participants.find((p) => p.userId === b.id)?.status === 'missed'));
    ctx.check('push huỷ chuông cho B: lý do cancelled', cancelPushes(ctx, callId, b.id).some((c) => c.reason === 'cancelled'), JSON.stringify(cancelPushes(ctx, callId, b.id)));
    ctx.check('báo "cuộc gọi nhỡ" cho B', ctx.server.missed.some((entry) => entry.callId === callId && entry.missedUserIds.includes(b.id)));
  },
};

export const S06: Scenario = {
  id: '06-may-ban',
  title: 'Gọi người đang trong cuộc khác (máy bận)',
  timeoutMs: 60_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const c = ctx.user('C');
    const ab = ctx.conversation([a, b]);
    const cb = ctx.conversation([c, b]);
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b);
    const dC = await ctx.open('C', c);
    const call = await connectPair(ctx, dA, dB, ab.id);
    ctx.check('A–B nghe được nhau', call.audioAt !== null, call.missing.join(', '));
    const from = Date.now();
    const startAt = await dC.start(cb.id);
    const busyShown = await dC.waitState('(s) => s.phase === "ended"', 8_000);
    const cEnded = busyShown ? await dC.eventAt('snap:phase', startAt, { phase: 'ended' }) : null;
    ctx.metric('C gọi → C thấy "máy bận"', cEnded === null ? null : cEnded - startAt, 1_500);
    const sC = await dC.state();
    ctx.check('C: màn "Người nhận đang bận"', sC.phase === 'ended' && sC.ended?.reason === 'busy', JSON.stringify(sC.ended));
    const noticed = await dB.waitState('(s) => Boolean(s.notice && s.notice.includes("đang bận"))', 3_000);
    ctx.check('B đang nói chuyện vẫn được báo "C vừa gọi lúc bạn đang bận"', noticed, JSON.stringify((await dB.state()).notice));
    const busyCall = ctx.server.published.find((event) => event.type === 'core.call.ended' && event.payload.initiatorId === c.id && event.at >= from);
    ctx.check('thẻ cuộc gọi "máy bận" được ghi', Boolean(busyCall && busyCall.payload.endReason === 'busy'), busyCall ? busyCall.payload.endReason : 'không có');
    if (busyCall) {
      noteCard(ctx, busyCall.callId, [c, b]);
      ctx.check('không push "đổ chuông" cho B khi B bận', ctx.published(busyCall.callId, 'core.call.push.incoming').length === 0);
    }
    await sleep(2_000);
    const gap = await ctx.worstGap([dA, dB], from, Date.now());
    ctx.metric('A–B: khoảng mất tiếng dài nhất trong lúc C gọi', gap.gap, 1_500);
    const sB = await dB.state();
    ctx.check('A–B vẫn trong cuộc gọi', sB.phase === 'in-call' && sB.call?.callId === call.callId, `B ${sB.phase}`);
    await dA.hangup();
    await ctx.verifyClean(call.callId, [a, b]);
  },
};

export const S07: Scenario = {
  id: '07-offline-roi-online',
  title: 'Người nhận offline lúc gọi (push được ghi) → lên mạng khi còn chuông → nhặt /calls/ringing → nghe',
  timeoutMs: 60_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b, { autoConnect: false });
    const startAt = await dA.start(conversation.id);
    await dA.waitState('(s) => Boolean(s.call && s.call.callId)', 8_000);
    const callId = (await dA.state()).call?.callId;
    if (!callId) throw new Error('A không tạo được cuộc gọi');
    await ctx.waitFor(async () => ctx.published(callId, 'core.call.push.incoming').length > 0, 3_000);
    const push = ctx.published(callId, 'core.call.push.incoming')[0];
    ctx.check('push "đổ chuông" (FCM) được phát cho B dù B không có socket', Boolean(push?.payload.recipientUserIds?.includes(b.id)), push ? JSON.stringify(push.payload.recipientUserIds) : 'không có');
    if (push) {
      const p = push.payload;
      const fieldsOk = p.conversationId === conversation.id && p.media === 'audio' && p.fromUserId === a.id && p.ringTimeoutMs > 0 && Date.parse(p.expiresAt) > startAt;
      ctx.check('gói push có đủ callId, hội thoại, loại, người gọi, hạn chuông', fieldsOk, JSON.stringify({ media: p.media, ringTimeoutMs: p.ringTimeoutMs, expiresAt: p.expiresAt }));
      ctx.metric('A bấm gọi → push được phát', push.at - startAt, 1_000);
    }
    await sleep(2_500);
    const onlineAt = Date.now();
    await dB.connectRealtime();
    const shown = await dB.waitState('(s, id) => s.incoming && s.incoming.callId === id', 6_000, callId);
    const shownAt = shown ? await dB.eventAt('snap:incoming', onlineAt, { callId }) : null;
    ctx.metric('B lên mạng → hiện cuộc gọi đến (nhặt GET /calls/ringing)', shownAt === null ? null : shownAt - onlineAt, 2_000);
    const viaSocket = (await dB.events(onlineAt)).some((event) => event.type === 'rt:call.incoming' && event['callId'] === callId);
    ctx.note(`B thấy cuộc gọi qua: ${viaSocket ? 'socket (call.incoming gửi lại)' : 'nhặt GET /calls/ringing'}`);
    if (!shown) {
      ctx.check('B thấy cuộc gọi đang đổ chuông sau khi lên mạng', false);
      ctx.evidence(await timeline(dB, onlineAt));
      return;
    }
    const acceptAt = await dB.accept();
    const audio = await ctx.hearEachOther([dA, dB], acceptAt, 10_000);
    ctx.metric('B bấm nghe → nghe được hai chiều', audio.at === null ? null : audio.at - acceptAt, 2_000);
    const hangupAt = await dA.hangup();
    const bEnded = await ctx.endedAt(dB, hangupAt, 5_000);
    ctx.metric('A cúp → B biết', bEnded === null ? null : bEnded - hangupAt, 1_000);
    await ctx.verifyClean(callId, [a, b]);
    await dismiss(dA, dB);
  },
};

export const BASIC: readonly Scenario[] = [S00, S01, S02, S03, S04, S05, S06, S07];
