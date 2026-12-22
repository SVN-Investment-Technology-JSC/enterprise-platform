/** Nhiều thiết bị cùng tài khoản, đua huỷ/nghe, bấm nghe hai lần, hai người gọi cùng lúc, nhận máy mà không vào phòng. */
import type { Device } from '../browser';
import type { Scenario } from '../framework';
import { after, connectPair, countEvents, dismiss, noteCard, ringStoppedAt, sleep, timeline } from './helpers';

export const S08: Scenario = {
  id: '08-hai-thiet-bi-nghe',
  title: 'Hai thiết bị cùng tài khoản: cả hai đổ chuông, nghe ở máy 1 → máy 2 tắt chuông, máy 2 không vào được cuộc',
  timeoutMs: 60_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB1 = await ctx.open('B-may1', b);
    const dB2 = await ctx.open('B-may2', b);
    const ring = await ctx.ring({ caller: dA, callees: [dB1, dB2], conversationId: conversation.id });
    const callId = ring.callId!;
    for (const device of [dB1, dB2]) {
      const at = ring.ringAt.get(device) ?? null;
      ctx.metric(`Đổ chuông ở ${device.label.split(':')[1]}`, at === null ? null : at - ring.startAt, 1_500);
    }
    const acceptAt = await dB1.accept();
    const stopped = await ringStoppedAt(dB2, callId, acceptAt, 5_000);
    ctx.metric('Máy 1 nghe → máy 2 tắt chuông', stopped === null ? null : stopped - acceptAt, 1_000);
    const s2 = await dB2.state();
    ctx.check('Máy 2 báo "Bạn đã nhận cuộc gọi này ở một thiết bị khác."', Boolean(s2.notice?.includes('thiết bị khác')), JSON.stringify(s2.notice));
    ctx.check('Máy 2 nhận call.state "đã nhận" qua socket', (await countEvents(dB2, 'rt:call.state', acceptAt)) > 0);
    if (stopped === null) ctx.evidence(await timeline(dB2, ring.startAt));
    const audio = await ctx.hearEachOther([dA, dB1], acceptAt, 10_000);
    ctx.metric('Máy 1 nghe → nghe được hai chiều với A', audio.at === null ? null : audio.at - acceptAt, 2_000);

    // Máy 2 bấm "Nhận" muộn (hộp còn treo / bấm từ thông báo cũ): không được chen vào cuộc của máy 1.
    const late = await dB2.restAccept(callId);
    ctx.check('Máy 2 bấm Nhận muộn bị máy chủ từ chối (không cấp thẻ vào phòng)', Boolean(late && !late.ok && !late.token), JSON.stringify(late));
    await sleep(1_000);
    const record = await ctx.record(callId);
    ctx.check('Cuộc gọi vẫn của máy 1 (A và B đang nghe)', record?.status === 'active', record?.status);
    await dA.hangup();
    await ctx.verifyClean(callId, [a, b]);
  },
};

export const S08b: Scenario = {
  id: '08b-hai-thiet-bi-cung-bam-nghe',
  title: 'Hai thiết bị cùng tài khoản bấm Nhận gần như cùng lúc',
  timeoutMs: 75_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB1 = await ctx.open('B-may1', b);
    const dB2 = await ctx.open('B-may2', b);
    const ring = await ctx.ring({ caller: dA, callees: [dB1, dB2], conversationId: conversation.id });
    const callId = ring.callId!;
    const acceptAt = Date.now();
    await Promise.all([dB1.accept(), after(80, () => dB2.accept())]);
    await sleep(12_000);
    const until = Date.now();
    const s1 = await dB1.state();
    const s2 = await dB2.state();
    const inCall = [s1, s2].filter((s) => s.phase === 'in-call').length;
    const drops1 = await countEvents(dB1, 'lk:disconnected', acceptAt);
    const drops2 = await countEvents(dB2, 'lk:disconnected', acceptAt);
    const rooms1 = await countEvents(dB1, 'lk:create', acceptAt);
    const rooms2 = await countEvents(dB2, 'lk:create', acceptAt);
    ctx.note(`Sau 12 giây: máy 1 ${s1.phase}${s1.ended ? ` (${s1.ended.text})` : ''}, máy 2 ${s2.phase}${s2.ended ? ` (${s2.ended.text})` : ''}; phòng LiveKit tạo: máy 1 ${rooms1}, máy 2 ${rooms2}; bị đá khỏi phòng: máy 1 ${drops1}, máy 2 ${drops2}`);
    ctx.check('Đúng MỘT thiết bị ở trong cuộc gọi', inCall === 1, `${inCall} thiết bị in-call`);
    ctx.check('Không thiết bị nào bị đá qua lại (LiveKit DUPLICATE_IDENTITY)', drops1 + drops2 === 0, `máy 1 bị ngắt ${drops1} lần, máy 2 ${drops2} lần`);
    const gapFrom = acceptAt + 3_000;
    const gap = await dA.longestGap(b.id, gapFrom, until);
    ctx.metric('A nghe B: khoảng mất tiếng dài nhất (từ giây thứ 3 sau khi bấm nghe)', gap, 1_500);
    ctx.evidence(await timeline(dB1, acceptAt, ['act:', 'snap:phase', 'snap:ended', 'snap:error', 'lk:']));
    ctx.evidence(await timeline(dB2, acceptAt, ['act:', 'snap:phase', 'snap:ended', 'snap:error', 'lk:']));
    await dA.hangup();
    await ctx.verifyClean(callId, [a, b]);
  },
};

export const S08c: Scenario = {
  id: '08c-may-2-bam-nghe-khi-may-1-dang-noi',
  title: 'Máy 1 đang nói; máy 2 (cùng tài khoản) còn hộp cuộc gọi đến và người dùng bấm Nhận ở máy 2',
  timeoutMs: 60_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB1 = await ctx.open('B-may1', b);
    const dB2 = await ctx.open('B-may2', b);
    const ring = await ctx.ring({ caller: dA, callees: [dB1, dB2], conversationId: conversation.id });
    const callId = ring.callId!;
    const acceptAt = await dB1.accept();
    const audio = await ctx.hearEachOther([dA, dB1], acceptAt, 10_000);
    ctx.check('A và máy 1 nghe được nhau', audio.at !== null, audio.missing.join(', '));
    await sleep(3_000);
    const s2 = await dB2.state();
    if (!s2.incoming) {
      ctx.note('Máy 2 đã tắt chuông (đúng): người dùng không còn nút Nhận ở máy 2.');
    } else {
      ctx.note('Máy 2 VẪN còn hộp cuộc gọi đến 4 giây sau khi máy 1 nghe; người dùng bấm Nhận ở máy 2.');
    }
    const tapAt = Date.now();
    if (s2.incoming) await dB2.accept();
    await sleep(10_000);
    const until = Date.now();
    const [s1, s2after, record] = await Promise.all([dB1.state(), dB2.state(), ctx.record(callId)]);
    const gap = await dA.longestGap(b.id, tapAt, until);
    ctx.metric('Sau khi bấm Nhận ở máy 2: A mất tiếng B dài nhất (10 s)', gap, 1_500);
    const gap1 = await dB1.longestGap(a.id, tapAt, until);
    ctx.metric('Sau khi bấm Nhận ở máy 2: máy 1 mất tiếng A dài nhất (10 s)', gap1, 1_500);
    ctx.check('Cuộc gọi vẫn còn (máy chủ active)', record?.status === 'active', record?.status ?? 'đã xoá');
    ctx.check('Máy 1 vẫn trong cuộc gọi', s1.phase === 'in-call', `${s1.phase}${s1.ended ? ` (${s1.ended.text})` : ''}`);
    const kicked1 = await countEvents(dB1, 'lk:disconnected', tapAt);
    const kicked2 = await countEvents(dB2, 'lk:disconnected', tapAt);
    ctx.check('Máy 1 không bị đẩy khỏi phòng LiveKit', kicked1 === 0, `máy 1 bị ngắt ${kicked1} lần, máy 2 ${kicked2} lần trong 10 giây (hai máy cùng danh tính LiveKit đá nhau)`);
    ctx.check('Máy 2 không vào được cuộc của máy 1', s2after.phase !== 'in-call', `máy 2: ${s2after.phase}${s2after.ended ? ` (${s2after.ended.text})` : ''}${s2after.error ? `, lỗi: ${s2after.error}` : ''}`);
    ctx.evidence(await timeline(dB1, tapAt, ['act:', 'snap:phase', 'snap:ended', 'snap:error', 'lk:', 'rt:']));
    ctx.evidence(await timeline(dB2, tapAt, ['act:', 'snap:phase', 'snap:ended', 'snap:error', 'lk:', 'rt:']));
    await dA.hangup();
    await ctx.verifyClean(callId, [a, b]);
  },
};

export const S09: Scenario = {
  id: '09-hai-thiet-bi-tu-choi',
  title: 'Hai thiết bị cùng tài khoản: từ chối ở máy 1 → cả hai tắt chuông',
  timeoutMs: 60_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB1 = await ctx.open('B-may1', b);
    const dB2 = await ctx.open('B-may2', b);
    const ring = await ctx.ring({ caller: dA, callees: [dB1, dB2], conversationId: conversation.id });
    const callId = ring.callId!;
    await sleep(1_000);
    const declineAt = await dB1.decline();
    const stopped = await ringStoppedAt(dB2, callId, declineAt, ctx.env.ringTimeoutMs + 5_000);
    ctx.metric('Máy 1 từ chối → máy 2 tắt chuông', stopped === null ? null : stopped - declineAt, 1_000);
    const aEnded = await ctx.endedAt(dA, declineAt, 8_000);
    ctx.metric('Máy 1 từ chối → A biết', aEnded === null ? null : aEnded - declineAt, 1_000);
    ctx.evidence(await timeline(dB2, declineAt, ['rt:', 'snap:']));
    ctx.evidence(await timeline(dA, declineAt, ['rt:', 'snap:', 'lk:']));
    await ctx.verifyClean(callId, [a, b]);
  },
};

/** Một vòng đua: người gọi huỷ đúng lúc người nhận bấm nghe. */
async function raceRound(ctx: Parameters<Scenario['run']>[0], caller: Device, callee: Device, conversationId: string, offsetMs: number) {
  const ring = await ctx.ring({ caller, callees: [callee], conversationId });
  const callId = ring.callId;
  if (!callId || ring.ringAt.get(callee) === null) return { callId, problems: ['không đổ chuông'], outcome: 'lỗi', settleMs: null as number | null };
  const t0 = Date.now();
  await Promise.all([after(Math.max(0, offsetMs), () => caller.hangup()), after(Math.max(0, -offsetMs), () => callee.accept())]);
  // Chờ cả hai ổn định: không ai còn đang vào/đang trong cuộc.
  const settled = await ctx.waitFor(async () => {
    const [s1, s2] = await Promise.all([caller.state(), callee.state()]);
    return s1.phase !== 'joining' && s1.phase !== 'in-call' && s2.phase !== 'joining' && s2.phase !== 'in-call' && !s2.incoming;
  }, 10_000, 100);
  const settleMs = settled ? Date.now() - t0 : null;
  await sleep(1_500);
  const problems: string[] = [];
  const record = await ctx.record(callId);
  if (record && record.status !== 'ended') problems.push(`bản ghi còn ${record.status}`);
  const [sCaller, sCallee] = await Promise.all([caller.state(), callee.state()]);
  if (sCallee.phase === 'in-call' || sCallee.phase === 'joining') problems.push(`người nhận kẹt ${sCallee.phase}`);
  if (sCaller.phase === 'in-call' || sCaller.phase === 'joining') problems.push(`người gọi kẹt ${sCaller.phase}`);
  if (sCallee.incoming) problems.push('người nhận vẫn đổ chuông');
  const lk = await callee.liveKit();
  if (lk && lk.state !== 'disconnected') problems.push(`người nhận còn nối LiveKit (${lk.state}, phòng ${lk.name})`);
  let inRoom: string[] | null = null;
  await ctx.waitFor(async () => {
    inRoom = await ctx.liveKitParticipants(callId);
    return !inRoom || inRoom.length === 0;
  }, 5_000, 250);
  if (inRoom && (inRoom as string[]).length > 0) problems.push(`phòng LiveKit còn ${(inRoom as string[]).length} người`);
  for (const device of [caller, callee]) {
    if ((await ctx.busyCall(device.userId)) === callId) problems.push(`dấu bận của ${device.label} chưa nhả`);
  }
  const ended = ctx.published(callId, 'core.call.ended');
  if (ended.length !== 1) problems.push(`${ended.length} sự kiện kết thúc`);
  const reason = record?.endReason ?? ended[0]?.payload.endReason ?? '?';
  const answered = Boolean(record?.answeredAt ?? ended[0]?.payload.answeredAt);
  if (reason === 'cancelled' && answered) problems.push('huỷ nhưng thẻ ghi đã nghe');
  if (reason === 'hangup' && !answered) problems.push('kết thúc "hangup" mà không có answeredAt');
  const outcome = `${reason}${answered ? '/đã nghe' : ''}`;
  if (problems.length > 0) {
    ctx.evidence(`vòng lệch ${offsetMs} ms, cuộc ${callId}: ${problems.join('; ')}`);
    ctx.evidence(await timeline(callee, t0 - 200, ['act:', 'snap:', 'lk:', 'rt:']));
  }
  await dismiss(caller, callee);
  return { callId, problems, outcome, settleMs };
}

export const S10: Scenario = {
  id: '10-dua-huy-nghe',
  title: 'Đua: người gọi huỷ đúng lúc người nhận bấm nghe (20 lần)',
  slow: true,
  timeoutMs: 420_000,
  async run(ctx) {
    const b = ctx.user('B');
    const dB = await ctx.open('B', b);
    // Giới hạn 6 lần gọi/phút/người: 4 người gọi luân phiên.
    const callers = await Promise.all(
      [1, 2, 3, 4].map(async (index) => {
        const user = ctx.user(`R${index}`);
        return { user, device: await ctx.open(`R${index}`, user), conversation: ctx.conversation([user, b]) };
      }),
    );
    const offsets = [-120, -60, -30, 0, 0, 30, 60, 120];
    const outcomes = new Map<string, number>();
    let bad = 0;
    let worstSettle = 0;
    for (let round = 0; round < 20; round += 1) {
      const caller = callers[round % callers.length]!;
      const offset = offsets[round % offsets.length]!;
      const result = await raceRound(ctx, caller.device, dB, caller.conversation.id, offset);
      outcomes.set(result.outcome, (outcomes.get(result.outcome) ?? 0) + 1);
      if (result.settleMs !== null) worstSettle = Math.max(worstSettle, result.settleMs);
      if (result.problems.length > 0) bad += 1;
      ctx.env.log(`    vòng ${round + 1}: lệch ${offset} ms → ${result.outcome}${result.problems.length ? ` | LỖI: ${result.problems.join('; ')}` : ''}`);
    }
    ctx.note(`Kết cục 20 vòng: ${[...outcomes.entries()].map(([key, value]) => `${key} ×${value}`).join(', ')}`);
    ctx.count('Số vòng có trạng thái cuối không nhất quán', bad);
    ctx.metric('Thời gian ổn định chậm nhất sau khi đua', worstSettle);
    ctx.check('20/20 vòng có trạng thái cuối nhất quán, không cuộc "ma", không kẹt', bad === 0, `${bad} vòng lỗi`);
  },
};

export const S11: Scenario = {
  id: '11-bam-nghe-hai-lan',
  title: 'Bấm Nhận hai lần (giao diện) và gửi nhận hai lần cùng lúc (giao thức)',
  timeoutMs: 60_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b);
    const ring = await ctx.ring({ caller: dA, callees: [dB], conversationId: conversation.id });
    const callId = ring.callId!;
    const acceptAt = await dB.accept();
    await dB.accept();
    const audio = await ctx.hearEachOther([dA, dB], acceptAt, 10_000);
    ctx.metric('Bấm nghe (2 lần) → nghe được hai chiều', audio.at === null ? null : audio.at - acceptAt, 2_000);
    ctx.check('Chỉ một phòng LiveKit được mở ở máy B', (await countEvents(dB, 'lk:create', acceptAt)) === 1);
    const participants = await ctx.liveKitParticipants(callId);
    ctx.check('Phòng LiveKit có đúng 2 người', participants?.length === 2, JSON.stringify(participants));
    await dA.hangup();
    await ctx.verifyClean(callId, [a, b]);
    await dismiss(dA, dB);

    // Giao thức: hai yêu cầu nhận REST cùng lúc (mạng chậm, app gửi lại) phải cùng một kết quả, không nhân đôi người.
    const ring2 = await ctx.ring({ caller: dA, callees: [dB], conversationId: conversation.id });
    const callId2 = ring2.callId!;
    const [first, second] = await Promise.all([dB.restAccept(callId2), dB.restAccept(callId2)]);
    ctx.check('Hai lần nhận cùng lúc đều trả "đã nhận" (idempotent)', Boolean(first?.ok && second?.ok), JSON.stringify({ first, second }));
    const record = await ctx.record(callId2);
    const bEntries = record?.participants.filter((p) => p.userId === b.id).length ?? 0;
    ctx.check('Bản ghi có đúng một B (joined)', bEntries === 1 && record?.participants.find((p) => p.userId === b.id)?.status === 'joined', JSON.stringify(record?.participants));
    await dA.hangup();
    await ctx.verifyClean(callId2, [a, b]);
  },
};

export const S12: Scenario = {
  id: '12-hai-nguoi-goi-mot-nguoi',
  title: 'Hai người gọi cùng lúc cho một người',
  timeoutMs: 60_000,
  async run(ctx) {
    const a = ctx.user('A');
    const c = ctx.user('C');
    const b = ctx.user('B');
    const ab = ctx.conversation([a, b]);
    const cb = ctx.conversation([c, b]);
    const dA = await ctx.open('A', a);
    const dC = await ctx.open('C', c);
    const dB = await ctx.open('B', b);
    const from = Date.now();
    await Promise.all([dA.start(ab.id), dC.start(cb.id)]);
    await Promise.all([dA, dC].map((device) => device.waitState('(s) => Boolean(s.call && s.call.callId) || s.phase === "ended"', 8_000)));
    const [sA, sC] = await Promise.all([dA.state(), dC.state()]);
    const ringing = [sA, sC].filter((s) => s.call && s.call.status === 'ringing' && s.phase !== 'ended');
    const busy = [sA, sC].filter((s) => s.phase === 'ended' && s.ended?.reason === 'busy');
    ctx.check('Đúng một cuộc đổ chuông, cuộc kia "máy bận"', ringing.length === 1 && busy.length === 1, `đổ chuông ${ringing.length}, bận ${busy.length}`);
    const winner = sA.call?.status === 'ringing' ? { device: dA, user: a, state: sA } : { device: dC, user: c, state: sC };
    const loser = winner.device === dA ? { device: dC, user: c } : { device: dA, user: a };
    const callId = winner.state.call?.callId;
    if (!callId) throw new Error('không có cuộc nào đổ chuông');
    const rang = await dB.waitState('(s, id) => s.incoming && s.incoming.callId === id', 5_000, callId);
    ctx.check('B đổ chuông đúng cuộc thắng', rang);
    const noticed = await dB.waitState('(s) => Boolean(s.notice && s.notice.includes("đang bận"))', 3_000);
    ctx.check('B được báo người kia vừa gọi lúc bận', noticed, JSON.stringify((await dB.state()).notice));
    const acceptAt = await dB.accept();
    const audio = await ctx.hearEachOther([winner.device, dB], acceptAt, 10_000);
    ctx.metric('B nghe → nghe được hai chiều với người thắng', audio.at === null ? null : audio.at - acceptAt, 2_000);
    const busyEnded = ctx.server.published.find((event) => event.type === 'core.call.ended' && event.payload.initiatorId === loser.user.id && event.at >= from);
    ctx.check('Cuộc thua có thẻ "máy bận"', busyEnded?.payload.endReason === 'busy', busyEnded?.payload.endReason ?? 'không có');
    if (busyEnded) ctx.check('Dấu bận của người thua đã nhả', (await ctx.busyCall(loser.user.id)) === null);
    await winner.device.hangup();
    await ctx.verifyClean(callId, [winner.user, b]);
  },
};

export const S13: Scenario = {
  id: '13-nhan-may-khong-vao-phong',
  title: 'Người nhận bấm nghe nhưng không vào phòng (app treo): hệ thống xử lý thế nào',
  slow: true,
  timeoutMs: 150_000,
  async run(ctx) {
    // Biến thể 1 (web/app mới): nhận bằng REST rồi im lặng (không vào LiveKit, không nhịp tim). Biến thể 2 (app cũ): nhận bằng socket, socket vẫn sống.
    const a = ctx.user('A');
    const b = ctx.user('B');
    const c = ctx.user('C');
    const d = ctx.user('D');
    const ab = ctx.conversation([a, b]);
    const cd = ctx.conversation([c, d]);
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b);
    const dC = await ctx.open('C', c);
    const dD = await ctx.open('D', d);
    const ring1 = await ctx.ring({ caller: dA, callees: [dB], conversationId: ab.id });
    const ring2 = await ctx.ring({ caller: dC, callees: [dD], conversationId: cd.id });
    const call1 = ring1.callId!;
    const call2 = ring2.callId!;
    const acceptRest = Date.now();
    const rest = await dB.restAccept(call1);
    const acceptSocket = Date.now();
    const socket = await dD.socketCall('call.accept', { callId: call2 });
    ctx.check('Nhận bằng REST được chấp nhận', Boolean(rest?.ok), JSON.stringify(rest));
    ctx.check('Nhận bằng socket được chấp nhận', Boolean(socket?.ok), JSON.stringify(socket?.ok ?? socket));
    const aAnswered = await dA.waitState('(s) => s.call && s.call.status === "active"', 8_000);
    const waiting = await dA.state();
    // Máy chủ báo "B đã nhận" nhưng B chưa vào phòng: A phải thấy "Đang kết nối…", KHÔNG chạy đồng hồ (trước đây chạy từ lúc B bấm nghe).
    ctx.check(
      'A: B đã nhận nhưng chưa vào phòng → A "Đang kết nối…" (đồng hồ chưa chạy)',
      aAnswered && waiting.talkStartedAt === null,
      `status=${waiting.call?.status ?? '-'}, talkStartedAt=${waiting.talkStartedAt ?? 'null'}`,
    );
    const limit = 100_000;
    const end1 = ctx.waitFor(async () => (await ctx.record(call1))?.status === 'ended' || (await ctx.record(call1)) === null, limit, 500).then((ok) => (ok ? Date.now() - acceptRest : null));
    const end2 = ctx.waitFor(async () => (await ctx.record(call2))?.status === 'ended' || (await ctx.record(call2)) === null, 45_000, 500).then((ok) => (ok ? Date.now() - acceptSocket : null));
    const [ended1, ended2] = await Promise.all([end1, end2]);
    ctx.metric('Biến thể REST: bấm nghe → máy chủ tự kết thúc cuộc gọi', ended1);
    ctx.metric('Biến thể socket: bấm nghe → máy chủ tự kết thúc cuộc gọi (theo dõi 45 s)', ended2);
    ctx.check('Biến thể REST: cuộc gọi tự kết thúc trong ≤ 30 s (join_timeout)', ended1 !== null && ended1 <= 30_000, ended1 === null ? 'chưa kết thúc' : `${Math.round(ended1 / 1000)} s`);
    ctx.check('Biến thể socket: cuộc gọi tự kết thúc trong ≤ 30 s (join_timeout)', ended2 !== null && ended2 <= 30_000, ended2 === null ? 'sau 45 s vẫn chưa kết thúc' : `${Math.round(ended2 / 1000)} s`);
    const heardB = await dA.heardAfter(b.id, acceptRest);
    ctx.check('A không nghe được gì từ B (đúng: B không vào phòng)', heardB === null);
    const talkEvents = (await dA.events(acceptRest)).filter((event) => event.type === 'snap:talk' && event['talkStartedAt'] !== null);
    ctx.check('A: đồng hồ không chạy suốt lúc chờ (không có tiếng B)', talkEvents.length === 0, talkEvents.length ? `đồng hồ chạy lúc +${talkEvents[0]!.t - acceptRest} ms` : undefined);
    const timeouts = ctx.server.lifecycle.filter((entry) => entry.event === 'call.join_timeout');
    ctx.check(
      'Máy chủ ghi call.join_timeout cho cả hai biến thể (người vắng mặt)',
      [call1, call2].every((id) => timeouts.some((entry) => entry.callId === id)),
      timeouts.filter((entry) => entry.callId === call1 || entry.callId === call2).map((entry) => JSON.stringify(entry.absent)).join(' | ') || 'không có',
    );
    const aEnded = await dA.waitState('(s) => s.phase === "ended"', 5_000);
    const sA = await dA.state();
    ctx.check(
      'A: màn kết thúc "Không kết nối được…" kèm nút "Gọi lại"',
      aEnded && sA.ended?.reason === 'join_timeout' && /Không kết nối được/.test(sA.ended.text) && sA.ended.canRedial === true,
      aEnded ? JSON.stringify(sA.ended) : `chưa kết thúc (${sA.phase})`,
    );
    const card = noteCard(ctx, call1, [a, b]);
    ctx.check(
      'Thẻ cuộc gọi (REST): "Không kết nối được", 0 giây (không ghi "đã nghe")',
      card?.meta.endReason === 'join_timeout' && card.meta.durationSeconds === 0 && Object.values(card.texts).every((text) => text.startsWith('Không kết nối được')),
      card ? `${card.meta.endReason}, ${card.meta.durationSeconds} s, ${Object.values(card.texts).join(' / ')}` : 'không có thẻ',
    );
    const card2 = ctx.card(call2, [c, d]);
    ctx.check('Thẻ cuộc gọi (socket): "Không kết nối được"', card2?.meta.endReason === 'join_timeout', card2 ? `${card2.meta.endReason}, ${card2.meta.durationSeconds} s` : 'không có thẻ');
    for (const device of [dC, dD]) await device.hangup().catch(() => undefined);
    await dA.hangup().catch(() => undefined);
  },
};

export const DEVICES: readonly Scenario[] = [S08, S08b, S08c, S09, S10, S11, S12, S13];
