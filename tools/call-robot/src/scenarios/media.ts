/** Video 1-1, gọi nhóm (thêm người, rời rồi vào lại), tải 5 cuộc đồng thời, nhận qua cửa sổ cuộc gọi riêng, cuộc gọi đến khi còn màn "đã kết thúc". */
import type { Device } from '../browser';
import type { Scenario } from '../framework';
import { connectPair, dismiss, noteCard, ringStoppedAt, sleep, timeline } from './helpers';

export const S16: Scenario = {
  id: '16-video-1-1',
  title: 'Gọi video 1-1: hình + tiếng hai chiều',
  timeoutMs: 60_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b);
    const call = await connectPair(ctx, dA, dB, conversation.id, { media: 'video' });
    ctx.metric('B nghe (xem trước, bật camera) → tiếng hai chiều', call.audioAt === null ? null : call.audioAt - call.acceptAt, 2_000);
    const seen = await ctx.waitFor(async () => (await dA.seenAfter(b.id, call.acceptAt)) !== null && (await dB.seenAfter(a.id, call.acceptAt)) !== null, 8_000);
    const aSees = await dA.seenAfter(b.id, call.acceptAt);
    const bSees = await dB.seenAfter(a.id, call.acceptAt);
    const both = aSees !== null && bSees !== null ? Math.max(aSees, bSees) : null;
    ctx.metric('B nghe → thấy hình hai chiều', both === null ? null : both - call.acceptAt, 3_000);
    ctx.check('A thấy hình B và B thấy hình A', seen, JSON.stringify({ aSees, bSees }));
    await sleep(4_000);
    const [seenA, seenB] = await Promise.all([dA.seen(), dB.seen()]);
    const vA = seenA[b.id];
    const vB = seenB[a.id];
    ctx.check('Hình có kích thước thật (> 0) và khung hình vẫn chạy', Boolean(vA && vB && vA.width > 0 && vB.width > 0 && (vA.last ?? 0) > Date.now() - 1_500 && (vB.last ?? 0) > Date.now() - 1_500), JSON.stringify({ A: vA, B: vB }));
    const gap = await ctx.worstGap([dA, dB], Date.now() - 4_000, Date.now());
    ctx.metric('Mất tiếng dài nhất trong cuộc video (4 s)', gap.gap, 1_500);
    await dB.hangup();
    const aEnded = await ctx.endedAt(dA, Date.now() - 100, 5_000);
    ctx.check('A biết B cúp', aEnded !== null);
    await ctx.verifyClean(call.callId, [a, b]);
    noteCard(ctx, call.callId, [a, b]);
  },
};

export const S17: Scenario = {
  id: '17-goi-nhom',
  title: 'Gọi nhóm 3 người, thêm người thứ 4 giữa cuộc, một người rời rồi được mời vào lại, chủ phòng kết thúc cho tất cả',
  timeoutMs: 120_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const c = ctx.user('C');
    const d = ctx.user('D');
    const group = ctx.conversation([a, b, c], 'group');
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b);
    const dC = await ctx.open('C', c);
    const dD = await ctx.open('D', d);
    const ring = await ctx.ring({ caller: dA, callees: [dB, dC], conversationId: group.id });
    const callId = ring.callId!;
    for (const device of [dB, dC]) {
      const at = ring.ringAt.get(device) ?? null;
      ctx.metric(`Nhóm: đổ chuông ở ${device.label.split(':')[1]}`, at === null ? null : at - ring.startAt, 1_500);
    }
    const acceptB = await dB.accept();
    await sleep(400);
    const acceptC = await dC.accept();
    const three = await ctx.hearEachOther([dA, dB, dC], acceptC, 10_000);
    ctx.metric('3 người: người cuối bấm nghe → mọi cặp nghe được nhau (6 cặp)', three.at === null ? null : three.at - acceptC, 3_000);
    if (three.missing.length) ctx.evidence(`chưa nghe: ${three.missing.join(', ')}`);
    void acceptB;

    // Thêm người giữa cuộc.
    const addAt = Date.now();
    const added = await dA.addPeople([d.id]);
    ctx.check('Chủ phòng mời thêm D được', added);
    const dRang = await dD.waitState('(s, id) => s.incoming && s.incoming.callId === id', 6_000, callId);
    const dRingAt = dRang ? await dD.eventAt('snap:incoming', addAt, { callId }) : null;
    ctx.metric('Mời thêm → D đổ chuông', dRingAt === null ? null : dRingAt - addAt, 1_500);
    const acceptD = await dD.accept();
    const four = await ctx.hearEachOther([dA, dB, dC, dD], acceptD, 10_000);
    ctx.metric('4 người: D bấm nghe → mọi cặp nghe được nhau (12 cặp)', four.at === null ? null : four.at - acceptD, 3_000);
    if (four.missing.length) ctx.evidence(`chưa nghe: ${four.missing.join(', ')}`);

    // C rời; cuộc vẫn tiếp tục với A, B, D.
    const leaveAt = await dC.hangup();
    const seenLeft = await ctx.waitFor(async () => !(await dA.liveKit())?.remotes.includes(c.id), 5_000);
    ctx.check('A thấy C rời phòng', seenLeft);
    await sleep(3_000);
    const rest = await ctx.worstGap([dA, dB, dD], leaveAt + 500, Date.now());
    ctx.metric('Sau khi C rời: A, B, D mất tiếng dài nhất', rest.gap, 1_500);
    const record = await ctx.record(callId);
    ctx.check('Cuộc gọi vẫn diễn ra sau khi C rời', record?.status === 'active', record?.status);
    await dismiss(dC);

    // C được mời vào lại.
    const readdAt = Date.now();
    const readded = await dA.addPeople([c.id]);
    ctx.check('Chủ phòng mời C vào lại được', readded);
    const cRang = await dC.waitState('(s, id) => s.incoming && s.incoming.callId === id', 6_000, callId);
    ctx.check('C đổ chuông lần hai', cRang);
    const acceptC2 = await dC.accept();
    const again = await ctx.hearEachOther([dA, dB, dC, dD], acceptC2, 10_000);
    ctx.metric('C vào lại → mọi cặp nghe được nhau', again.at === null ? null : again.at - acceptC2, 3_000);
    void readdAt;

    const endAt = await dA.endForAll();
    for (const device of [dB, dC, dD]) {
      const ended = await ctx.endedAt(device, endAt, 5_000);
      ctx.metric(`Chủ phòng kết thúc → ${device.label.split(':')[1]} biết`, ended === null ? null : ended - endAt, 1_000);
    }
    const reasons = await Promise.all([dB, dC, dD].map(async (device) => (await device.state()).ended?.reason));
    ctx.check('Mọi người thấy "Chủ phòng đã kết thúc"', reasons.every((reason) => reason === 'host_ended'), JSON.stringify(reasons));
    await ctx.verifyClean(callId, [a, b, c, d]);
    noteCard(ctx, callId, [a, b, c, d]);
  },
};

export const S18: Scenario = {
  id: '18-tai-5-cuoc',
  title: 'Tải: 5 cuộc gọi 1-1 đồng thời (10 thiết bị)',
  slow: true,
  timeoutMs: 180_000,
  async run(ctx) {
    const pairs: { caller: Device; callee: Device; conversation: string; users: [ReturnType<typeof ctx.user>, ReturnType<typeof ctx.user>] }[] = [];
    for (let index = 1; index <= 5; index += 1) {
      const caller = ctx.user(`G${index}`);
      const callee = ctx.user(`N${index}`);
      const conversation = ctx.conversation([caller, callee]);
      pairs.push({ caller: await ctx.open(`G${index}`, caller), callee: await ctx.open(`N${index}`, callee), conversation: conversation.id, users: [caller, callee] });
    }
    const startAt = Date.now();
    await Promise.all(pairs.map((pair) => pair.caller.start(pair.conversation)));
    const rings = await Promise.all(
      pairs.map(async (pair) => {
        await pair.caller.waitState('(s) => Boolean(s.call && s.call.callId)', 8_000);
        const callId = (await pair.caller.state()).call?.callId ?? null;
        const ok = callId ? await pair.callee.waitState('(s, id) => s.incoming && s.incoming.callId === id', 8_000, callId) : false;
        const at = ok && callId ? await pair.callee.eventAt('snap:incoming', startAt, { callId }) : null;
        return { callId, ringMs: at === null ? null : at - startAt };
      }),
    );
    const ringWorst = rings.every((ring) => ring.ringMs !== null) ? Math.max(...rings.map((ring) => ring.ringMs as number)) : null;
    ctx.metric('5 cuộc: đổ chuông chậm nhất', ringWorst, 2_000);
    const acceptAt = Date.now();
    await Promise.all(pairs.map((pair) => pair.callee.accept()));
    const audio = await Promise.all(pairs.map((pair) => ctx.hearEachOther([pair.caller, pair.callee], acceptAt, 12_000)));
    const audioWorst = audio.every((item) => item.at !== null) ? Math.max(...audio.map((item) => (item.at as number) - acceptAt)) : null;
    ctx.metric('5 cuộc: bấm nghe → hai chiều, chậm nhất', audioWorst, 3_000);
    ctx.check('Cả 5 cuộc đều nghe được hai chiều', audio.every((item) => item.at !== null), audio.map((item, index) => `${index + 1}: ${item.missing.join(',') || 'ok'}`).join('; '));
    const holdFrom = Date.now();
    await sleep(10_000);
    const gaps = await Promise.all(pairs.map((pair) => ctx.worstGap([pair.caller, pair.callee], holdFrom, Date.now())));
    ctx.metric('5 cuộc trong 10 giây: mất tiếng dài nhất', Math.max(...gaps.map((gap) => gap.gap)), 1_500);
    const hangupAt = Date.now();
    await Promise.all(pairs.map((pair) => pair.caller.hangup()));
    const ended = await Promise.all(pairs.map((pair) => ctx.endedAt(pair.callee, hangupAt, 6_000)));
    const endWorst = ended.every((at) => at !== null) ? Math.max(...ended.map((at) => (at as number) - hangupAt)) : null;
    ctx.metric('5 cuộc: cúp → bên kia biết, chậm nhất', endWorst, 1_000);
    for (const [index, pair] of pairs.entries()) {
      const callId = rings[index]?.callId;
      if (callId) await ctx.verifyClean(callId, pair.users, `cuộc ${index + 1}`);
    }
  },
};

export const S19: Scenario = {
  id: '19-nhan-qua-cua-so-rieng',
  title: 'Web: nhận ở tab chính → mở cửa sổ cuộc gọi riêng (/call?accept=) → nghe được',
  timeoutMs: 60_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const tab = await ctx.open('B-tab', b);
    const ring = await ctx.ring({ caller: dA, callees: [tab], conversationId: conversation.id });
    const callId = ring.callId!;
    // Tab chính: người dùng bấm Nhận → tab mở cửa sổ cuộc gọi riêng (trang mới `?mode=window`, cùng phiên đăng nhập) và tắt chuông ở tab
    // (`launcher.requestWindow({kind:'accept'})` → `dismissIncoming`). Cửa sổ chạy `beginAcceptRemote(callId, false)`.
    const clickAt = Date.now();
    const win = await ctx.openWindow(tab, 'B-cua-so');
    await tab.eval('(robot, id) => robot.controller.dismissIncoming(id)', callId);
    await win.acceptRemote(callId);
    const audio = await ctx.hearEachOther([dA, win], clickAt, 12_000);
    ctx.metric('Bấm Nhận ở tab → nghe được hai chiều ở cửa sổ cuộc gọi', audio.at === null ? null : audio.at - clickAt, 3_000);
    ctx.note('Trang cửa sổ của robot nhẹ hơn trang /call thật (Next.js): số đo không gồm thời gian tải ứng dụng web.');
    const tabState = await tab.state();
    ctx.check('Tab chính hết chuông', !tabState.incoming);
    const hangupAt = await dA.hangup();
    const ended = await ctx.endedAt(win, hangupAt, 5_000);
    ctx.metric('A cúp → cửa sổ cuộc gọi biết', ended === null ? null : ended - hangupAt, 1_000);
    await ctx.verifyClean(callId, [a, b]);
  },
};

export const S19b: Scenario = {
  id: '19b-dong-cua-so-cuoc-goi',
  title: 'Web: đóng cửa sổ cuộc gọi khi đang nói (sendBeacon REST end) → bên kia biết cuộc gọi kết thúc',
  timeoutMs: 60_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const tab = await ctx.open('B-tab', b);
    const ring = await ctx.ring({ caller: dA, callees: [tab], conversationId: conversation.id });
    const callId = ring.callId!;
    const win = await ctx.openWindow(tab, 'B-cua-so');
    await tab.eval('(robot, id) => robot.controller.dismissIncoming(id)', callId);
    const acceptAt = await win.acceptRemote(callId);
    const audio = await ctx.hearEachOther([dA, win], acceptAt, 12_000);
    ctx.check('A và cửa sổ cuộc gọi của B nghe được nhau', audio.at !== null, audio.missing.join(', '));
    await sleep(2_000);
    // Cửa sổ đóng (`pagehide`): `controller.leaveOnUnload()` gửi `POST calls/:id/end` bằng sendBeacon rồi trang đóng.
    const closeAt = Date.now();
    await win.eval('(robot) => robot.controller.leaveOnUnload()');
    await win.page.close();
    const ended = await ctx.endedAt(dA, closeAt, 8_000);
    ctx.metric('B đóng cửa sổ → A biết cuộc gọi kết thúc', ended === null ? null : ended - closeAt, 1_000);
    const sA = await dA.state();
    ctx.check('A: màn "Cuộc gọi đã kết thúc · mm:ss" (lý do hangup)', sA.phase === 'ended' && sA.ended?.reason === 'hangup', JSON.stringify(sA.ended));
    const viaSocket = (await dA.events(closeAt)).some((event) => event.type === 'rt:call.state' && event['callId'] === callId);
    ctx.check('A nhận call.state "đã kết thúc" qua socket', viaSocket);
    ctx.evidence(await timeline(dA, closeAt, ['rt:', 'snap:', 'lk:']));
    await ctx.verifyClean(callId, [a, b]);
  },
};

export const S20: Scenario = {
  id: '20-goi-den-khi-con-man-ket-thuc',
  title: 'Trợ lý/khung nhúng: cuộc gọi đến ngay sau cuộc trước khi màn "đã kết thúc" chưa đóng',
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
    const first = await connectPair(ctx, dA, dB, ab.id);
    await sleep(1_000);
    await dA.hangup();
    await dB.waitState('(s) => s.phase === "ended"', 5_000);
    // B CHƯA bấm "Đóng" ở màn kết thúc (khung chat của trợ lý giữ màn này tới khi người dùng đóng).
    const ring = await ctx.ring({ caller: dC, callees: [], conversationId: cb.id });
    const callId = ring.callId!;
    const rang = await dB.waitState('(s, id) => s.incoming && s.incoming.callId === id', 5_000, callId);
    ctx.check('B đổ chuông cuộc của C dù màn "đã kết thúc" cuộc trước còn mở', rang, rang ? undefined : `B ${(await dB.state()).phase}: cuộc gọi đến bị bỏ qua`);
    if (!rang) {
      ctx.evidence(await timeline(dB, ring.startAt, ['rt:', 'snap:', 'pickup']));
      // Người dùng đóng màn kết thúc: chuông có hiện lại không (nhặt khi trạng thái realtime đổi / tab hiện lại)?
      await dismiss(dB);
      const later = await dB.waitState('(s, id) => s.incoming && s.incoming.callId === id', 4_000, callId);
      ctx.note(`Sau khi B bấm "Đóng": ${later ? 'chuông hiện lại' : 'chuông KHÔNG hiện lại (chỉ nhặt khi socket nối lại/tab hiện lại)'}`);
    }
    await dC.hangup();
    await ringStoppedAt(dB, callId, Date.now(), 3_000);
    await ctx.verifyClean(first.callId, [a, b], 'cuộc 1');
    await ctx.verifyClean(callId, [c, b], 'cuộc 2');
  },
};

export const MEDIA: readonly Scenario[] = [S16, S17, S18, S19, S19b, S20];
