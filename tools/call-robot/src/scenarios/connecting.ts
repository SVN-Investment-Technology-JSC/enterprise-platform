/**
 * Kết nối chậm / không kết nối được (nhánh fix/goi-hoan-thien-2212): "Đang kết nối…", đồng hồ chỉ chạy khi có tiếng bên kia, thẻ cuộc gọi tính giờ từ lúc có
 * tiếng, "Không kết nối được" + "Gọi lại", và đo đạc của máy khách (`POST calls/:id/events` → `call.client`) tới được máy chủ.
 */
import type { LifecycleEntry } from '../server';
import type { Scenario, ScenarioContext } from '../framework';
import { noteCard, sleep } from './helpers';

/** Các mốc đo đạc máy khách của một người trong một cuộc gọi (đã quy về đồng hồ máy chủ). */
function clientStages(ctx: ScenarioContext, callId: string, userId: string): string[] {
  return ctx.server.lifecycle.filter((entry) => entry.event === 'call.client' && entry.callId === callId && entry.userId === userId).map((entry) => String(entry['stage']));
}

function lifecycleOf(ctx: ScenarioContext, callId: string, event: string): LifecycleEntry[] {
  return ctx.server.lifecycle.filter((entry) => entry.event === event && entry.callId === callId);
}

function missingStages(seen: readonly string[], expected: readonly string[]): string[] {
  return expected.filter((stage) => !seen.includes(stage));
}

export const S23: Scenario = {
  id: '23-vao-phong-cham',
  title: 'Người nhận vào phòng chậm 6 giây: "Đang kết nối…", đồng hồ chỉ chạy khi có tiếng, thẻ tính giờ từ lúc có tiếng, máy khách gửi đo đạc',
  timeoutMs: 75_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const ab = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b);
    const ring = await ctx.ring({ caller: dA, callees: [dB], conversationId: ab.id });
    const callId = ring.callId;
    if (!callId || ring.ringAt.get(dB) === null) throw new Error(`Không đổ chuông được: ${JSON.stringify(ring.callerState)}`);

    // Mạng của B chậm: phòng LiveKit đầu tiên của B chờ 6 giây rồi mới nối (vẫn trong lần thử thứ nhất, hạn 10 giây).
    await dB.delayJoin(6_000, 1);
    const acceptAt = await dB.accept();
    await ctx.waitFor(async () => (await ctx.record(callId))?.status === 'active', 5_000);
    await sleep(3_000);
    const waitA = await dA.state();
    const waitB = await dB.state();
    const waitRecord = await ctx.record(callId);
    ctx.check(
      'A: B đã nhận nhưng chưa vào phòng → A "Đang kết nối…" (đồng hồ chưa chạy)',
      waitA.call?.status === 'active' && waitA.talkStartedAt === null,
      `A ${waitA.phase}, status=${waitA.call?.status ?? '-'}, talkStartedAt=${waitA.talkStartedAt ?? 'null'}`,
    );
    ctx.check(
      'B: đang vào phòng (joining, lần thử 1), đồng hồ chưa chạy',
      waitB.phase === 'joining' && waitB.joinAttempt === 1 && waitB.talkStartedAt === null,
      `B ${waitB.phase}, lần ${waitB.joinAttempt}, talkStartedAt=${waitB.talkStartedAt ?? 'null'}`,
    );
    ctx.check('Máy chủ chưa ghi "đã kết nối" (connectedAt) khi B chưa vào phòng', Boolean(waitRecord) && !waitRecord?.connectedAt, `connectedAt=${waitRecord?.connectedAt ?? 'chưa'}`);

    const heard = await ctx.hearEachOther([dA, dB], acceptAt, 15_000);
    ctx.check('Hai bên nghe được nhau sau khi B vào phòng (không bị cúp lúc chờ)', heard.at !== null, heard.missing.join(', ') || undefined);
    ctx.metric('B bấm nghe → nghe được hai chiều (B vào phòng chậm 6 giây)', heard.at === null ? null : heard.at - acceptAt);
    await dA.waitState('(s) => s.talkStartedAt !== null', 5_000);
    await dB.waitState('(s) => s.talkStartedAt !== null', 5_000);
    const talkA = (await dA.state()).talkStartedAt;
    const talkB = (await dB.state()).talkStartedAt;
    ctx.check(
      'A: đồng hồ bắt đầu khi có tiếng B (không tính 6 giây chờ)',
      talkA !== null && talkA - acceptAt >= 5_000,
      talkA === null ? 'đồng hồ chưa chạy' : `bấm nghe → đồng hồ A chạy: ${talkA - acceptAt} ms`,
    );
    ctx.check('B: đồng hồ chạy sau khi vào phòng', talkB !== null && talkB - acceptAt >= 5_000, talkB === null ? 'đồng hồ chưa chạy' : `bấm nghe → đồng hồ B chạy: ${talkB - acceptAt} ms`);

    const connected = await ctx.waitFor(async () => Boolean((await ctx.record(callId))?.connectedAt), 5_000);
    const record = await ctx.record(callId);
    const answerToConnect = record?.connectedAt && record.answeredAt ? Date.parse(record.connectedAt) - Date.parse(record.answeredAt) : null;
    ctx.check(
      'Máy chủ ghi mốc "hai bên có tiếng" (connectedAt) sau khi B vào phòng',
      connected && answerToConnect !== null && answerToConnect >= 5_000,
      answerToConnect === null ? 'chưa có connectedAt' : `nhận máy → có tiếng: ${answerToConnect} ms`,
    );
    const connectedLog = lifecycleOf(ctx, callId, 'call.connected')[0];
    ctx.check('Nhật ký máy chủ: call.connected', Boolean(connectedLog), connectedLog ? `via ${String(connectedLog['via'])}, answerToConnectMs=${String(connectedLog['answerToConnectMs'])}` : 'không có');
    if (ctx.env.webhook) {
      const joinedVia = lifecycleOf(ctx, callId, 'call.media').filter((entry) => entry['kind'] === 'participant_joined').map((entry) => entry['userId']);
      ctx.check('Webhook LiveKit: participant_joined của cả A và B tới máy chủ', joinedVia.includes(a.id) && joinedVia.includes(b.id), `${joinedVia.length} sự kiện`);
      const sawConnected = (await dA.events(acceptAt)).some((event) => event.type === 'rt:call.state' && event['status'] === 'active');
      ctx.note(`A nhận call.state sau khi có tiếng (webhook/đo đạc phát lại trạng thái): ${sawConnected ? 'có' : 'không'}`);
    }

    // Nói 3 giây rồi A cúp: thẻ cuộc gọi tính từ lúc có tiếng (~3 s), không cộng 6 giây chờ.
    await sleep(3_000);
    const hangupAt = await dA.hangup();
    await ctx.endedAt(dB, hangupAt, 5_000);
    await ctx.verifyClean(callId, [a, b]);
    const card = noteCard(ctx, callId, [a, b]);
    const sinceTalk = talkA === null ? null : (hangupAt - talkA) / 1000;
    ctx.check(
      'Thẻ cuộc gọi: thời lượng tính từ lúc có tiếng (≈ 3 giây, không cộng 6 giây chờ)',
      Boolean(card && sinceTalk !== null && Math.abs(card.meta.durationSeconds - sinceTalk) <= 2 && card.meta.durationSeconds < (hangupAt - acceptAt) / 1000 - 3),
      card ? `thẻ ${card.meta.durationSeconds} s; có tiếng → cúp ${sinceTalk?.toFixed(1) ?? '?'} s; bấm nghe → cúp ${((hangupAt - acceptAt) / 1000).toFixed(1)} s` : 'không có thẻ',
    );
    const endedA = (await dA.state()).ended;
    ctx.check('A: màn kết thúc ghi thời lượng nói thật (00:02–00:05)', Boolean(endedA && /00:0[2-5]/.test(endedA.text)), JSON.stringify(endedA));

    // Đo đạc máy khách (giống CallProvider của web) phải tới máy chủ.
    await ctx.waitFor(async () => clientStages(ctx, callId, a.id).includes('ended_local'), 4_000);
    const stagesA = clientStages(ctx, callId, a.id);
    const stagesB = clientStages(ctx, callId, b.id);
    const lackA = missingStages(stagesA, ['token_ok', 'room_connecting', 'room_connected', 'remote_audio', 'ended_local']);
    const lackB = missingStages(stagesB, ['incoming_shown', 'answer_tapped', 'accept_ok', 'token_ok', 'room_connecting', 'room_connected', 'remote_audio']);
    ctx.check('Đo đạc của A tới máy chủ (call.client)', lackA.length === 0, lackA.length ? `thiếu ${lackA.join(', ')}; có ${stagesA.join(',')}` : stagesA.join(','));
    ctx.check('Đo đạc của B tới máy chủ (call.client)', lackB.length === 0, lackB.length ? `thiếu ${lackB.join(', ')}; có ${stagesB.join(',')}` : stagesB.join(','));
    const dropped = lifecycleOf(ctx, callId, 'call.client_dropped');
    ctx.check('Máy chủ không bỏ gói đo đạc nào', dropped.length === 0, dropped.map((entry) => String(entry['reason'])).join(', ') || undefined);
  },
};

export const S24: Scenario = {
  id: '24-khong-ket-noi-duoc-goi-lai',
  title: 'Người nhận không vào được phòng (mạng hỏng): hai bên "Không kết nối được" + "Gọi lại" sau ~20 giây; bấm Gọi lại thì gọi được',
  slow: true,
  timeoutMs: 120_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const ab = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b);
    const ring = await ctx.ring({ caller: dA, callees: [dB], conversationId: ab.id });
    const callId = ring.callId;
    if (!callId || ring.ringAt.get(dB) === null) throw new Error(`Không đổ chuông được: ${JSON.stringify(ring.callerState)}`);

    // Mọi lần vào phòng của B treo 60 giây (LiveKit không tới được): B thử lại với thẻ mới; máy chủ tự kết thúc sau hạn vào phòng.
    await dB.delayJoin(60_000, 10);
    const acceptAt = await dB.accept();
    const retried = await dB.waitState('(s) => s.joinAttempt >= 2 || s.phase === "ended"', 20_000);
    ctx.check('B: hết hạn lần thử 1 thì tự thử lại (lần 2, thẻ mới)', retried && (await dB.events(acceptAt)).some((event) => event.type === 'snap:join-attempt' && Number(event['attempt']) >= 2));
    const ended = await ctx.waitFor(async () => (await ctx.record(callId))?.status === 'ended', 35_000, 250);
    const record = await ctx.record(callId);
    const endedMs = record?.endedAt ? Date.parse(record.endedAt) - acceptAt : null;
    ctx.check('Máy chủ kết thúc cuộc "join_timeout" (không kết nối được) trong ≤ 32 giây', ended && record?.endReason === 'join_timeout' && endedMs !== null && endedMs <= 32_000, `${record?.endReason ?? '-'} sau ${endedMs ?? '?'} ms`);
    const timeout = lifecycleOf(ctx, callId, 'call.join_timeout')[0];
    ctx.check('Nhật ký máy chủ: call.join_timeout (B vắng mặt)', Boolean(timeout), timeout ? JSON.stringify(timeout['absent']) : 'không có');

    for (const [label, device] of [['A', dA], ['B', dB]] as const) {
      const ok = await device.waitState('(s) => s.phase === "ended"', 5_000);
      const state = await device.state();
      ctx.check(
        `${label}: "Không kết nối được…" + nút "Gọi lại"`,
        ok && state.ended?.reason === 'join_timeout' && /Không kết nối được/.test(state.ended.text) && state.ended.canRedial === true,
        ok ? JSON.stringify(state.ended) : `chưa kết thúc (${state.phase})`,
      );
    }
    await ctx.verifyClean(callId, [a, b]);
    const card = noteCard(ctx, callId, [a, b]);
    ctx.check('Thẻ cuộc gọi: "Không kết nối được", 0 giây', card?.meta.endReason === 'join_timeout' && card.meta.durationSeconds === 0, card ? `${card.meta.endReason}, ${card.meta.durationSeconds} s` : 'không có thẻ');
    const failedB = clientStages(ctx, callId, b.id);
    ctx.note(`Đo đạc của B: ${failedB.join(',')}`);
    ctx.check('Đo đạc của B ghi được các lần thử lại (connect_retry)', failedB.includes('connect_retry'), failedB.join(',') || 'không có');

    // Mạng B tốt lại; A bấm "Gọi lại" ngay trên màn kết thúc.
    await dB.delayJoin(0, 0);
    const redialAt = await dA.redial();
    const ringing = await dB.waitState('(s, id) => s.incoming && s.incoming.callId !== id', 8_000, callId);
    const second = (await dA.state()).call?.callId ?? null;
    ctx.check('Gọi lại: B đổ chuông cuộc mới', ringing && second !== null && second !== callId, `cuộc mới ${second ?? '-'}`);
    if (!ringing || !second) return;
    const rangAt = await dB.eventAt('snap:incoming', redialAt, { callId: second });
    ctx.metric('A bấm "Gọi lại" → B đổ chuông', rangAt === null ? null : rangAt - redialAt, 1_500);
    const acceptAgain = await dB.accept();
    const heard = await ctx.hearEachOther([dA, dB], acceptAgain, 10_000);
    ctx.metric('Gọi lại: B bấm nghe → nghe được hai chiều', heard.at === null ? null : heard.at - acceptAgain, 2_000);
    await sleep(1_000);
    await dA.hangup();
    await ctx.verifyClean(second, [a, b], 'cuộc gọi lại');
  },
};

export const CONNECTING: readonly Scenario[] = [S23, S24];
