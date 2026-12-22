/** Gián đoạn mạng: LiveKit tự nối lại (signal/resume/full), ép TCP, rớt socket realtime ngắn/dài, mất mạng tín hiệu. */
import type { Scenario } from '../framework';
import { connectPair, countEvents, timeline, sleep } from './helpers';

export const S14: Scenario = {
  id: '14-livekit-noi-lai',
  title: 'Gián đoạn mạng LiveKit (signal/resume/full reconnect) và ép đi TCP: tiếng trở lại, cuộc không bị cúp',
  timeoutMs: 120_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b);
    const call = await connectPair(ctx, dA, dB, conversation.id);
    ctx.check('Nghe được hai chiều trước khi thử', call.audioAt !== null, call.missing.join(', '));
    // Ngưỡng: tiếng phải trở lại trong vài giây (LiveKit tự nối lại); số đo thật ghi trong báo cáo.
    const limits: Record<string, number> = { 'signal-reconnect': 3_000, 'resume-reconnect': 3_000, 'full-reconnect': 5_000, 'force-tcp': 5_000 };
    for (const scenario of ['signal-reconnect', 'resume-reconnect', 'full-reconnect', 'force-tcp'] as const) {
      const at = Date.now();
      const result = await dB.simulate(scenario);
      if (result !== 'ok') {
        ctx.check(`${scenario}: giả lập chạy được`, false, result);
        continue;
      }
      await sleep(scenario === 'force-tcp' || scenario === 'full-reconnect' ? 8_000 : 5_000);
      const to = Date.now();
      const gap = await ctx.worstGap([dA, dB], at, to);
      ctx.metric(`${scenario}: mất tiếng dài nhất (${gap.pair || 'hai chiều'})`, gap.gap, limits[scenario]);
      const back = await ctx.hearEachOther([dA, dB], to - 1_500, 5_000);
      ctx.check(`${scenario}: tiếng trở lại hai chiều`, back.at !== null, back.missing.join(', '));
      const [sA, sB, record] = await Promise.all([dA.state(), dB.state(), ctx.record(call.callId)]);
      ctx.check(`${scenario}: cuộc gọi không bị cúp (A, B in-call; máy chủ active)`, sA.phase === 'in-call' && sB.phase === 'in-call' && record?.status === 'active', `A ${sA.phase}, B ${sB.phase}, máy chủ ${record?.status}`);
      const reconnects = await countEvents(dB, 'lk:connection', at);
      ctx.note(`${scenario}: B đổi trạng thái kết nối LiveKit ${reconnects} lần; ${await timeline(dB, at, ['lk:', 'snap:connection'])}`);
      if (scenario === 'force-tcp') {
        const transport = await dB.transport();
        ctx.check('force-tcp: B nhận tiếng qua TCP', transport?.protocol === 'tcp', JSON.stringify(transport));
      }
    }
    await dA.hangup();
    await ctx.verifyClean(call.callId, [a, b]);
  },
};

export const S14b: Scenario = {
  id: '14b-livekit-force-tls',
  title: 'Ép đi TURN/TLS 443 (force-tls)',
  timeoutMs: 10_000,
  async run(ctx) {
    ctx.skip(
      'cấu hình thử không có TURN/TLS: cần tên miền + chứng chỉ (LIVEKIT_TURN_TLS_DOMAIN, proxy 443 giải TLS); trên VPS mục này cũng đang TẮT theo docs/internal-calls.md ("TURN/TLS qua 443... chưa làm"). Mạng chỉ mở 443 hiện sẽ không gọi được.',
    );
  },
};

export const S15: Scenario = {
  id: '15-socket-realtime-rot',
  title: 'Rớt socket realtime (tiếng LiveKit vẫn tốt): 5 giây và 40 giây (quá thời gian chờ 30 giây) → cuộc gọi không bị cúp',
  slow: true,
  timeoutMs: 150_000,
  async run(ctx) {
    const a = ctx.user('A');
    const b = ctx.user('B');
    const conversation = ctx.conversation([a, b]);
    const dA = await ctx.open('A', a);
    const dB = await ctx.open('B', b);
    const call = await connectPair(ctx, dA, dB, conversation.id);
    ctx.check('Nghe được hai chiều trước khi thử', call.audioAt !== null, call.missing.join(', '));

    for (const [label, downMs] of [['5 giây', 5_000], ['40 giây', 40_000]] as const) {
      const at = Date.now();
      await dB.socketDown();
      await sleep(downMs);
      const record = await ctx.record(call.callId);
      ctx.check(`Mất socket ${label}: máy chủ vẫn giữ B trong cuộc`, record?.status === 'active' && record.participants.find((p) => p.userId === b.id)?.status === 'joined', `${record?.status} / B ${record?.participants.find((p) => p.userId === b.id)?.status}`);
      await dB.socketUp();
      const upAt = Date.now();
      const reconnected = await ctx.waitFor(() => dB.realtimeConnected(), 10_000);
      ctx.metric(`Mất socket ${label}: socket nối lại sau khi có mạng`, reconnected ? Date.now() - upAt : null, 3_000);
      await sleep(2_000);
      const gap = await ctx.worstGap([dA, dB], at, Date.now());
      ctx.metric(`Mất socket ${label}: mất tiếng dài nhất`, gap.gap, 1_500);
      const [sA, sB, after] = await Promise.all([dA.state(), dB.state(), ctx.record(call.callId)]);
      ctx.check(`Mất socket ${label}: cuộc gọi tiếp tục (A, B in-call; máy chủ active)`, sA.phase === 'in-call' && sB.phase === 'in-call' && after?.status === 'active', `A ${sA.phase}, B ${sB.phase}, máy chủ ${after?.status}`);
      const lifecycle = ctx.server.lifecycle.filter((entry) => entry['callId'] === call.callId && entry.at >= at && (entry.event === 'call.socket_lost' || entry.event === 'call.reattach' || entry.event === 'call.leave'));
      ctx.note(`Mất socket ${label}: nhật ký máy chủ ${lifecycle.map((entry) => `${entry.event}${entry['via'] ? `(${String(entry['via'])})` : ''}${entry['cause'] ? `(${String(entry['cause'])})` : ''}`).join(', ') || 'không có'}`);
    }

    // Mất mạng hoàn toàn phần tín hiệu (trình duyệt offline 8 giây: socket realtime + tín hiệu LiveKit + HTTP), rồi có mạng lại.
    const offAt = Date.now();
    await dB.context.setOffline(true);
    await sleep(8_000);
    await dB.context.setOffline(false);
    const onAt = Date.now();
    const back = await ctx.waitFor(() => dB.realtimeConnected(), 15_000);
    ctx.metric('Offline 8 giây: socket realtime nối lại sau khi có mạng', back ? Date.now() - onAt : null, 3_000);
    await sleep(4_000);
    const [sA, sB, record] = await Promise.all([dA.state(), dB.state(), ctx.record(call.callId)]);
    ctx.check('Offline 8 giây: cuộc gọi tiếp tục', sA.phase === 'in-call' && sB.phase === 'in-call' && record?.status === 'active', `A ${sA.phase}, B ${sB.phase}, máy chủ ${record?.status}`);
    const heard = await ctx.hearEachOther([dA, dB], Date.now() - 2_000, 5_000);
    ctx.check('Offline 8 giây: tiếng hai chiều sau khi có mạng', heard.at !== null, heard.missing.join(', '));
    const gap = await ctx.worstGap([dA, dB], offAt, Date.now());
    ctx.note(`Offline 8 giây: mất tiếng dài nhất ${gap.gap} ms (${gap.pair}); ${await timeline(dB, offAt, ['rt:', 'lk:', 'snap:connection', 'snap:phase'])}`);
    await dA.hangup();
    await ctx.verifyClean(call.callId, [a, b]);
  },
};

export const NETWORK: readonly Scenario[] = [S14, S14b, S15];
