import { UnauthorizedException } from '@nestjs/common';
import type { Socket } from 'socket.io';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import {
  ASSISTANT_SOURCE_EVENTS,
  RealtimeAssistantDelivery,
  assistantDeviceRoom,
  assistantRoom,
  draftsFromBell,
  draftsFromChat,
  draftsFromConnect,
  draftsFromPartnerNotice,
  draftsFromWorkChat,
  removalsFromBell,
  safeLink,
  stableUuid,
  type AssistantNotice,
  type AssistantNoticeRemoval,
  type DraftNotice,
} from './realtime-assistant';
import { RealtimeGateway, RealtimeOriginPolicy, sessionRoom, tenantRoom, userRoom } from './realtime.gateway';

const TENANT = 'tenant-a';
const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const ACTOR = '99999999-9999-4999-8999-999999999999';

function event(type: string, payload: unknown): IntegrationEventEnvelope {
  return {
    id: 'e1',
    type,
    version: 1,
    tenantId: TENANT,
    source: 'test',
    occurredAt: '2026-12-03T10:00:00.000Z',
    payload,
  } as unknown as IntegrationEventEnvelope;
}

const bell = (over: Record<string, unknown> = {}, record: Record<string, unknown> = {}) =>
  event('notification.delivery.v1', {
    id: 'env',
    event: 'notification.created',
    version: 1,
    tenantId: TENANT,
    userId: U1,
    sequence: 5,
    occurredAt: '2026-12-03T10:00:01.000Z',
    data: { id: 'rec-1', module: 'procedure', title: 'Hồ sơ chờ bạn duyệt', body: 'PR-1 · Kế toán trưởng duyệt', deepLink: '/procedures/instances/abc', ...record },
    ...over,
  });

const chatPayload = {
  conversationId: 'conv-1',
  conversationKind: 'group',
  conversationTitle: 'Nhóm kế toán',
  messageId: 'msg-1',
  actorUserId: ACTOR,
  actorName: 'Nguyễn Văn A',
  excerpt: 'Anh xem giúp hồ sơ này',
  attachmentCount: 0,
  hasImage: false,
  mentionedUserIds: [U2],
  recipientUserIds: [U1, U2, ACTOR],
};

describe('dựng thông báo cho trợ lý', () => {
  it('chuông: đọc đúng dạng THẬT của production (bản ghi nằm trong data.notification)', () => {
    // Lấy nguyên dạng notification_events.payload của module Thông báo trên production (2026-12-03).
    const real = event('notification.delivery.v1', {
      id: 'env-real',
      event: 'notification.created',
      version: 1,
      tenantId: TENANT,
      userId: U1,
      sequence: 9,
      occurredAt: '2026-12-03T16:38:03.035Z',
      data: {
        notification: {
          id: '99ba8193-eb1a-4854-9b9d-306ef6e41e0a',
          body: '2026-PTPM-0001-CV007-demo: admin đã xong “Chuẩn bị hồ sơ thanh toán”, chuyển sang “Kế toán kiểm tra”.',
          title: 'Hồ sơ đã qua bước',
          module: 'procedure',
          category: 'result',
          deepLink: '/modules/procedure#workspace/6bd33bc2-7076-47d5-8f02-e39d91c9561b',
        },
      },
    });
    const [draft] = draftsFromBell(real);
    expect(draft).toMatchObject({
      userId: U1,
      notice: {
        id: 'n:99ba8193-eb1a-4854-9b9d-306ef6e41e0a',
        category: 'notification',
        title: 'Hồ sơ đã qua bước',
        link: '/modules/procedure#workspace/6bd33bc2-7076-47d5-8f02-e39d91c9561b',
      },
    });
    expect(draft.notice.body).toContain('Kế toán kiểm tra');
  });

  it('mời họp trực tuyến: trợ lý nhận thông báo (toast) với link /meet/<mã> (bấm là mở cửa sổ họp)', () => {
    const [draft] = draftsFromBell(bell({}, { module: 'chat', category: 'meeting', title: 'An mời bạn họp trực tuyến', body: 'Họp kế hoạch · 20/12/2026 09:00', deepLink: '/meet/k3m9x2tq7d4h' }));
    expect(draft).toMatchObject({ userId: U1, notice: { category: 'notification', title: 'An mời bạn họp trực tuyến', link: '/meet/k3m9x2tq7d4h' } });
  });

  it('chuông: chỉ thông báo MỚI; đường dẫn đi qua danh sách cho phép của web', () => {
    const [draft] = draftsFromBell(bell());
    expect(draft).toMatchObject({
      userId: U1,
      notice: { id: 'n:rec-1', category: 'notification', title: 'Hồ sơ chờ bạn duyệt', link: '/modules/procedure#workspace/abc' },
    });
    expect(draftsFromBell(bell({ event: 'notification.updated' }))).toEqual([]);
    expect(draftsFromBell(bell({ event: 'notification.read' }))).toEqual([]);
    expect(draftsFromBell(bell({}, { title: '   ' }))).toEqual([]);
    // Đường dẫn lạ không được vượt qua: rơi về trang chủ thay vì mở nơi khác.
    expect(draftsFromBell(bell({}, { deepLink: 'https://evil.test/x' }))[0].notice.link).toBe('/dashboard');
    expect(draftsFromBell(bell({}, { deepLink: '//evil.test' }))[0].notice.link).toBe('/dashboard');
  });

  it('chuông: thông báo điều xe, đăng ký xe, báo cáo, Kho NAS giữ nguyên đích để trợ lý mở đúng trang (loại `notification`, báo toast theo `alert`)', () => {
    const at = '2026-12-01T01:00:00.000Z';
    const cases: Array<[string, string, string]> = [
      ['Nguyễn Văn A vừa xếp lịch điều xe', `/calendar?dispatch=d1&at=${encodeURIComponent(at)}`, `/calendar?dispatch=d1&at=${encodeURIComponent(at)}`],
      ['Có đăng ký xe chờ duyệt', '/calendar?fleetRequest=r1', '/calendar?fleetRequest=r1'],
      ['Báo cáo được chia sẻ', '/reports?r=rp1', '/reports?r=rp1'],
      ['Có tệp mới trên NAS', '/modules/shared/nas?share=SAVINA&path=H%C4%90%2001.pdf', '/modules/shared/nas?share=SAVINA&path=H%C4%90%2001.pdf'],
      ['Báo giá chờ duyệt', '/modules/crm#quotes/q1', '/modules/crm#quotes/q1'],
      ['Phụ lục hợp đồng', '/modules/crm#contracts/c1', '/modules/crm#contracts/c1'],
      ['Điều động mới', '/modules/hrm/secondments?order=o1', '/modules/hrm/secondments?order=o1'],
    ];
    for (const [title, deepLink, expected] of cases) {
      const [draft] = draftsFromBell(bell({}, { module: 'calendar', title, deepLink }));
      expect(draft.notice).toMatchObject({ category: 'notification', title, link: expected });
    }
  });

  it('chat nội bộ: mỗi người nhận một thông báo (trừ người gửi), người được nhắc tên thấy "nhắc đến bạn"', () => {
    const drafts = draftsFromChat(event('core.chat.message', chatPayload));
    expect(drafts.map((d) => d.userId).sort()).toEqual([U1, U2].sort());
    const plain = drafts.find((d) => d.userId === U1)!.notice;
    const mentioned = drafts.find((d) => d.userId === U2)!.notice;
    expect(plain).toMatchObject({ id: 'c:msg-1', category: 'chat', title: 'Nguyễn Văn A · Nhóm kế toán', body: 'Anh xem giúp hồ sơ này', link: '/dashboard#chat/conv-1' });
    expect(mentioned.title).toContain('nhắc đến bạn');
    expect(draftsFromChat(event('core.chat.message', { ...chatPayload, conversationId: '' }))).toEqual([]);
  });

  it('chat công việc: tên người gửi tra lúc giao, link mở đúng luồng', async () => {
    const payload = {
      messageId: 'wm-1',
      threadId: 'thread-1',
      entityId: 'item-9',
      entityType: 'work_item',
      entityLabel: 'CV-9 Kiểm tra',
      actorUserId: ACTOR,
      excerpt: 'Đã cập nhật số liệu',
      hasAttachment: false,
      recipientUserIds: [U1, ACTOR],
      mention: false,
    };
    const drafts = await draftsFromWorkChat(event('workspace.chat.message.created', payload), async () => 'Trần B');
    expect(drafts.map((d) => d.userId)).toEqual([U1]);
    expect(drafts[0].notice).toMatchObject({ id: 'w:wm-1', category: 'work_chat' });
    expect(drafts[0].notice.title).toContain('Trần B');
    expect(drafts[0].notice.link.startsWith('/')).toBe(true);
    expect(await draftsFromWorkChat(event('workspace.chat.message.created', { ...payload, recipientUserIds: [ACTOR] }), async () => 'x')).toEqual([]);
  });

  it('nhóm: MỌI người nhận (người gửi đã bị loại sẵn) có toast, không cần được @nhắc; mỗi người một thông báo cùng id', () => {
    const drafts = draftsFromChat(event('core.chat.message', { ...chatPayload, mentionedUserIds: [], recipientUserIds: [U1, U2, ACTOR] }));
    expect(drafts.map((d) => d.userId).sort()).toEqual([U1, U2].sort());
    for (const draft of drafts) {
      expect(draft.notice).toMatchObject({ id: 'c:msg-1', category: 'chat', title: 'Nguyễn Văn A · Nhóm kế toán' });
      expect(draft.notice.title).not.toContain('nhắc đến bạn');
    }
  });

  it('chat công việc: nhắc tên chỉ báo đúng người được nhắc, cùng id với tin thường để không báo hai lần', async () => {
    const base = { messageId: 'wm-2', threadId: 'thread-2', entityId: 'item-9', entityType: 'work_item', entityLabel: 'CV-9', actorUserId: ACTOR, excerpt: 'Anh xem giúp' };
    const normal = await draftsFromWorkChat(event('workspace.chat.message.created', { ...base, recipientUserIds: [U1] }), async () => 'Trần B');
    const mention = await draftsFromWorkChat(event('workspace.mention.created', { ...base, mentionedUserIds: [U2, ACTOR] }), async () => 'Trần B');
    expect(normal.map((d) => d.userId)).toEqual([U1]);
    expect(mention.map((d) => d.userId)).toEqual([U2]);
    expect(mention[0].notice.title).toContain('nhắc đến bạn');
    expect(mention[0].notice.id).toBe(normal[0].notice.id);
  });

  it('thông báo chuông sinh từ tin chat Workspace (trao đổi chung của dự án) không toast lần hai: bản `work_chat` đã báo', () => {
    expect(draftsFromBell(bell({}, { module: 'workspace', sourceType: 'workspace_chat_message', title: 'Trao đổi chung của dự án X' }))).toEqual([]);
    // Thông báo chuông khác của Workspace vẫn tới trợ lý như thường.
    expect(draftsFromBell(bell({}, { module: 'workspace', sourceType: 'workspace_work_item', title: 'Bạn được giao việc' }))).toHaveLength(1);
  });

  describe('người thấy mọi dự án (quản trị) nhận chat công việc', () => {
    const ADMIN = '44444444-4444-4444-8444-444444444444';
    const base = { messageId: 'wm-9', threadId: 'thread-9', entityId: 'item-9', entityType: 'work_item', entityLabel: 'CV-9', actorUserId: ACTOR, excerpt: 'Số liệu mới' };
    const created = (over: Record<string, unknown> = {}) => event('workspace.chat.message.created', { ...base, recipientUserIds: [U1], ...over });

    it('admin không là thành viên nhận cùng thành viên; admin là thành viên không nhận đôi; admin đã tắt kênh và người gửi không nhận', async () => {
      const drafts = await draftsFromWorkChat(created(), async () => 'Trần B', [ADMIN, U1, ACTOR]);
      expect(drafts.map((d) => d.userId).sort()).toEqual([U1, ADMIN].sort());
      const muted = await draftsFromWorkChat(created({ mutedUserIds: [ADMIN] }), async () => 'Trần B', [ADMIN]);
      expect(muted.map((d) => d.userId)).toEqual([U1]);
      // Tin thường chỉ có admin (không còn thành viên nào nhận, ví dụ @all): admin vẫn nhận.
      expect((await draftsFromWorkChat(created({ recipientUserIds: [] }), async () => 'x', [ADMIN])).map((d) => d.userId)).toEqual([ADMIN]);
    });

    it('nhắc tên giữ nguyên chỉ người được nhắc, không cộng admin', async () => {
      const mention = event('workspace.mention.created', { ...base, mentionedUserIds: [U2] });
      expect((await draftsFromWorkChat(mention, async () => 'x', [ADMIN])).map((d) => d.userId)).toEqual([U2]);
    });

    function build(admins: () => Promise<readonly string[]>, devices = [U1, ADMIN, U2]) {
      const emitted: string[] = [];
      let clock = 1_000;
      const delivery = new RealtimeAssistantDelivery(
        {
          deviceUsers: async () => new Set(devices),
          inbox: { add: async () => true },
          webLooking: async () => false,
          emit: async (_t, userId) => void emitted.push(userId),
          actorName: async () => 'Trần B',
          projectAdmins: admins,
          log: jest.fn(),
        },
        () => clock,
      );
      return { delivery, emitted, tick: (ms: number) => (clock += ms) };
    }

    it('giao qua trợ lý: admin có máy nhận; người thường ngoài dự án không; danh sách quản trị đệm 60 giây theo công ty', async () => {
      const admins = jest.fn().mockResolvedValue([ADMIN.toUpperCase()]);
      const { delivery, emitted, tick } = build(admins);
      await delivery.handle(created());
      expect(emitted.sort()).toEqual([U1, ADMIN].sort());
      await delivery.handle(created({ messageId: 'wm-10' }));
      expect(admins).toHaveBeenCalledTimes(1);
      tick(61_000);
      await delivery.handle(created({ messageId: 'wm-11' }));
      expect(admins).toHaveBeenCalledTimes(2);
    });

    it('nhắc tên không tra quản trị; tra lỗi thì vẫn báo thành viên và không đệm lỗi', async () => {
      const admins = jest.fn().mockRejectedValueOnce(new Error('DB chậm')).mockResolvedValue([ADMIN]);
      const { delivery, emitted } = build(admins);
      await delivery.handle(event('workspace.mention.created', { ...base, mentionedUserIds: [U2] }));
      expect(emitted).toEqual([U2]);
      expect(admins).not.toHaveBeenCalled();
      emitted.length = 0;
      await delivery.handle(created());
      expect(emitted).toEqual([U1]);
      emitted.length = 0;
      await delivery.handle(created({ messageId: 'wm-12' }));
      expect(emitted.sort()).toEqual([U1, ADMIN].sort());
    });
  });

  it('safeLink và stableUuid', () => {
    expect(safeLink('/dashboard#chat/x')).toBe('/dashboard#chat/x');
    for (const bad of ['//x', '/\\x', 'https://x', 'javascript:1', '', '/a\nb', undefined, 5]) expect(safeLink(bad)).toBeUndefined();
    expect(stableUuid('c:msg-1')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(stableUuid('c:msg-1')).toBe(stableUuid('c:msg-1'));
    expect(stableUuid('c:msg-1')).not.toBe(stableUuid('c:msg-2'));
  });
});

const CONV = '33333333-3333-4333-8333-333333333333';
const connectPayload = (over: Record<string, unknown> = {}) => ({
  conversationId: CONV,
  messageId: '44444444-4444-4444-8444-444444444444',
  conversationKind: 'direct',
  senderType: 'customer',
  senderId: '55555555-5555-4555-8555-555555555555',
  senderName: 'Chị Lan',
  excerpt: 'Báo giá giúp em',
  hasAttachments: false,
  customerRecipientIds: [],
  mentionedIds: [],
  staffRecipientIds: [U1],
  recipientPermissions: [],
  deepLink: `/connect/${CONV}`,
  ...over,
});

describe('tin khách (ERP Connect) → trợ lý', () => {
  it('tin khách: loại chat, tiêu đề như thông báo điện thoại, bấm mở đúng hội thoại khách trong khung chat', () => {
    const drafts = draftsFromConnect(event('connect.message.sent', connectPayload()), [U1, U1.toUpperCase()]);
    expect(drafts).toEqual([
      { userId: U1, notice: { id: 'x:44444444-4444-4444-8444-444444444444', category: 'chat', title: 'Chị Lan · Khách hàng', body: 'Báo giá giúp em', link: `/dashboard#chat/khach/${CONV}`, occurredAt: '2026-12-03T10:00:00.000Z' } },
    ]);
  });

  it('khách gọi nhỡ: "Cuộc gọi nhỡ từ <khách>"; tin nhân viên trong 1-1 / hệ thống: không báo; tin đồng nghiệp trong NHÓM khách: báo thành viên (như nhóm nội bộ), không báo chính người gửi', () => {
    expect(draftsFromConnect(event('connect.message.sent', connectPayload({ messageKind: 'call', excerpt: '' })), [U1])[0]?.notice.title).toBe('Cuộc gọi nhỡ từ Chị Lan');
    expect(draftsFromConnect(event('connect.message.sent', connectPayload({ senderType: 'staff' })), [U1])).toEqual([]);
    expect(draftsFromConnect(event('connect.message.sent', connectPayload({ senderType: 'system' })), [U1])).toEqual([]);
    const group = draftsFromConnect(event('connect.message.sent', connectPayload({ senderType: 'staff', senderId: U2, senderName: 'Anh Minh', conversationKind: 'group', conversationTitle: 'Nhóm Dự án A' })), [U1, U2]);
    expect(group.map((d) => d.userId)).toEqual([U1]);
    expect(group[0].notice).toMatchObject({ title: 'Anh Minh · Nhóm Dự án A', body: 'Báo giá giúp em', link: `/dashboard#chat/khach/${CONV}` });
  });

  it('giao: chỉ hỏi người nhận khi là tin khách; người có máy được báo, không lặp khi sự kiện giao lại; thiếu cổng người nhận thì im', async () => {
    const emitted: Array<{ userId: string; notice: AssistantNotice }> = [];
    const stored = new Set<string>();
    const connectRecipients = jest.fn().mockResolvedValue([U1, U2]);
    const deps = {
      deviceUsers: async () => new Set([U1]),
      inbox: { add: async (_t: string, userId: string, notice: DraftNotice) => (stored.has(`${userId}:${notice.id}`) ? false : (stored.add(`${userId}:${notice.id}`), true)) },
      webLooking: async () => false,
      emit: async (_t: string, userId: string, notice: AssistantNotice) => void emitted.push({ userId, notice }),
      actorName: async () => 'x',
      connectRecipients,
    };
    const delivery = new RealtimeAssistantDelivery(deps);
    await delivery.handle(event('connect.message.sent', connectPayload()));
    await delivery.handle(event('connect.message.sent', connectPayload()));
    await delivery.handle(event('connect.message.sent', connectPayload({ senderType: 'staff' })));
    expect(connectRecipients).toHaveBeenCalledTimes(2);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ userId: U1, notice: { category: 'chat', title: 'Chị Lan · Khách hàng', alert: true } });

    const silent = new RealtimeAssistantDelivery({ ...deps, connectRecipients: undefined });
    await silent.handle(event('connect.message.sent', connectPayload({ messageId: '66666666-6666-4666-8666-666666666666' })));
    expect(emitted).toHaveLength(1);
  });
});

describe('tài khoản ERP là khách của doanh nghiệp khác (connect.partner.notice) → trợ lý', () => {
  const PCONV = '55555555-5555-4555-8555-555555555555';
  const SRC = '77777777-7777-4777-8777-777777777777';
  const partnerPayload = (over: Record<string, unknown> = {}) => ({ userId: U1, tenantCode: 'cty-b', tenantName: 'Công ty B', conversationId: PCONV, sourceEventId: SRC, kind: 'message', title: 'Công ty B', body: 'Lan: Gửi anh báo giá', ...over });

  it('loại chat, chữ do doanh nghiệp kia dựng, bấm mở đúng mục p~<mã>~<id> ở tab Khách hàng (trợ lý mở trong trang chat của nó)', () => {
    expect(draftsFromPartnerNotice(event('connect.partner.notice', partnerPayload()))).toEqual([
      { userId: U1, notice: { id: `xp:${SRC}`, category: 'chat', title: 'Công ty B', body: 'Lan: Gửi anh báo giá', link: `/dashboard#chat/khach/p~cty-b~${PCONV}`, occurredAt: '2026-12-03T10:00:00.000Z' } },
    ]);
    expect(draftsFromPartnerNotice(event('connect.partner.notice', partnerPayload({ userId: 'khong-phai-uuid' })))).toEqual([]);
    expect(ASSISTANT_SOURCE_EVENTS).toContain('connect.partner.notice');
    expect(RealtimeAssistantDelivery.handles('connect.partner.notice')).toBe(true);
  });

  it('giao: chỉ người có máy liên kết, không lặp khi sự kiện giao lại', async () => {
    const emitted: Array<{ userId: string; notice: AssistantNotice }> = [];
    const stored = new Set<string>();
    const delivery = new RealtimeAssistantDelivery({
      deviceUsers: async () => new Set([U1]),
      inbox: { add: async (_t: string, userId: string, notice: DraftNotice) => (stored.has(`${userId}:${notice.id}`) ? false : (stored.add(`${userId}:${notice.id}`), true)) },
      webLooking: async () => false,
      emit: async (_t: string, userId: string, notice: AssistantNotice) => void emitted.push({ userId, notice }),
      actorName: async () => 'x',
    });
    await delivery.handle(event('connect.partner.notice', partnerPayload()));
    await delivery.handle(event('connect.partner.notice', partnerPayload()));
    await delivery.handle(event('connect.partner.notice', partnerPayload({ userId: U2, sourceEventId: '88888888-8888-4888-8888-888888888888' })));
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ userId: U1, notice: { category: 'chat', title: 'Công ty B', alert: true } });
  });
});

describe('RealtimeAssistantDelivery', () => {
  function build(options: { devices?: string[]; online?: string[]; stored?: Set<string> } = {}) {
    const stored = options.stored ?? new Set<string>();
    const emitted: Array<{ userId: string; notice: AssistantNotice }> = [];
    const deviceUsers = jest.fn().mockResolvedValue(new Set(options.devices ?? [U1]));
    let clock = 1_000;
    const delivery = new RealtimeAssistantDelivery(
      {
        deviceUsers,
        inbox: {
          add: async (_tenant: string, userId: string, notice: DraftNotice) => {
            const key = `${userId}:${notice.id}`;
            if (stored.has(key)) return false;
            stored.add(key);
            return true;
          },
        },
        webLooking: async (_tenant, userId) => (options.online ?? []).includes(userId),
        emit: async (_tenant, userId, notice) => void emitted.push({ userId, notice }),
        actorName: async () => 'Người gửi',
        log: jest.fn(),
      },
      () => clock,
    );
    return { delivery, emitted, deviceUsers, stored, tick: (ms: number) => (clock += ms) };
  }

  it('cuộc gọi nhỡ: thông báo loại chat mở đúng hội thoại, chỉ người có máy, không gửi người gọi, không lặp khi báo lại', async () => {
    const { delivery, emitted } = build({ devices: [U1] });
    const missed = { callId: 'call-9', conversationId: 'conv-9', initiatorId: ACTOR, media: 'video' as const, missedUserIds: [U1, U2, ACTOR], occurredAt: '2026-12-17T01:00:00.000Z' };
    await delivery.missedCall('t1', missed);
    await delivery.missedCall('t1', missed);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      userId: U1,
      notice: { category: 'chat', title: 'Cuộc gọi nhỡ', body: 'Người gửi · Video', link: '/dashboard#chat/conv-9', alert: true },
    });
  });

  it('chỉ giao cho người có máy liên kết', async () => {
    const { delivery, emitted } = build({ devices: [U1] });
    await delivery.handle(event('core.chat.message', chatPayload));
    expect(emitted.map((e) => e.userId)).toEqual([U1]);
  });

  it('alert = người đó không mở web; mở web thì vẫn ghi danh sách nhưng không báo', async () => {
    const closed = build({ devices: [U1], online: [] });
    await closed.delivery.handle(event('core.chat.message', chatPayload));
    expect(closed.emitted[0].notice.alert).toBe(true);
    const open = build({ devices: [U1], online: [U1] });
    await open.delivery.handle(event('core.chat.message', chatPayload));
    expect(open.emitted[0].notice).toMatchObject({ alert: false, category: 'chat' });
    expect(open.stored.size).toBe(1);
  });

  it('nhóm có nhiều người nhận: mọi người có máy đều được giao, người mở web chỉ ghi danh sách (alert=false), người khác báo ngay', async () => {
    const { delivery, emitted } = build({ devices: [U1, U2], online: [U2] });
    await delivery.handle(event('core.chat.message', { ...chatPayload, mentionedUserIds: [] }));
    expect(emitted.map((e) => [e.userId, e.notice.alert, e.notice.category])).toEqual([
      [U1, true, 'chat'],
      [U2, false, 'chat'],
    ]);
  });

  it('sự kiện giao lại không báo lần hai (hộp khử trùng theo người và mã)', async () => {
    const { delivery, emitted } = build();
    await delivery.handle(event('core.chat.message', chatPayload));
    await delivery.handle(event('core.chat.message', chatPayload));
    expect(emitted).toHaveLength(1);
  });

  it('thông báo chuông cũng tới trợ lý; id phát ra là uuid ổn định', async () => {
    const { delivery, emitted } = build();
    await delivery.handle(bell());
    expect(emitted[0].notice).toMatchObject({ category: 'notification', id: stableUuid('n:rec-1'), alert: true });
  });

  it('danh sách máy được đệm 30 giây rồi hỏi lại', async () => {
    const { delivery, deviceUsers, tick } = build();
    await delivery.handle(bell());
    await delivery.handle(bell({}, { id: 'rec-2' }));
    expect(deviceUsers).toHaveBeenCalledTimes(1);
    tick(31_000);
    await delivery.handle(bell({}, { id: 'rec-3' }));
    expect(deviceUsers).toHaveBeenCalledTimes(2);
  });

  it('lỗi ở bất kỳ khâu nào cũng bị nuốt (không làm hỏng việc giao cho web) và không chặn người khác', async () => {
    const failing = new RealtimeAssistantDelivery({
      deviceUsers: async () => {
        throw new Error('DB sập');
      },
      inbox: { add: async () => true },
      webLooking: async () => false,
      emit: async () => undefined,
      actorName: async () => 'x',
      log: jest.fn(),
    });
    await expect(failing.handle(bell())).resolves.toBeUndefined();

    const emitted: string[] = [];
    let first = true;
    const partial = new RealtimeAssistantDelivery({
      deviceUsers: async () => new Set([U1, U2]),
      inbox: { add: async () => true },
      webLooking: async () => false,
      emit: async (_t, userId) => {
        if (first) {
          first = false;
          throw new Error('Redis chậm');
        }
        emitted.push(userId);
      },
      actorName: async () => 'x',
      log: jest.fn(),
    });
    await partial.handle(event('core.chat.message', chatPayload));
    expect(emitted).toHaveLength(1);
  });

  it('tắt bằng cờ thì bỏ qua êm, và nhận biết đúng loại sự kiện', async () => {
    const off = new RealtimeAssistantDelivery({ deviceUsers: jest.fn(), inbox: { add: jest.fn() }, webLooking: jest.fn(), emit: jest.fn(), actorName: jest.fn() } as never, Date.now, false);
    await expect(off.handle(bell())).resolves.toBeUndefined();
    for (const type of ASSISTANT_SOURCE_EVENTS) expect(RealtimeAssistantDelivery.handles(type)).toBe(true);
    expect(RealtimeAssistantDelivery.handles('core.chat.changed')).toBe(false);
  });
});

describe('RealtimeGateway: máy của trợ lý', () => {
  const TOKEN = 't'.repeat(43);
  const identity = { deviceId: 'dev-1', tenantId: TENANT, userId: U1 };

  function deviceSocket(auth: Record<string, unknown> = { kind: 'assistant', deviceToken: TOKEN }) {
    return {
      id: 'socket-d',
      connected: true,
      handshake: { headers: {}, auth },
      data: {},
      join: jest.fn().mockResolvedValue(undefined),
      emit: jest.fn(),
      disconnect: jest.fn(),
    } as unknown as Socket & { join: jest.Mock; emit: jest.Mock; disconnect: jest.Mock };
  }

  function build(authenticateDevice: jest.Mock) {
    const auth = { authenticate: jest.fn().mockRejectedValue(new Error('không dùng cookie')), authenticateDevice };
    const presence = { connected: jest.fn().mockResolvedValue(undefined), disconnected: jest.fn().mockResolvedValue(undefined), attach: jest.fn() };
    const revalidator = { watch: jest.fn(), unwatch: jest.fn() };
    const gateway = new RealtimeGateway(
      auth,
      new RealtimeOriginPolicy(['https://erp.example.test']),
      revalidator as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      presence as never,
    );
    const local = { emit: jest.fn() };
    gateway.server = { local: { to: jest.fn().mockReturnValue(local) } } as never;
    return { gateway, auth, presence, revalidator, local };
  }

  it('xác thực bằng khoá thiết bị, KHÔNG cần Origin, chỉ vào hai phòng của trợ lý, không tính trực tuyến', async () => {
    const authenticateDevice = jest.fn().mockResolvedValue(identity);
    const { gateway, auth, presence, revalidator, local } = build(authenticateDevice);
    const client = deviceSocket();
    await gateway.handleConnection(client);
    expect(authenticateDevice).toHaveBeenCalledWith(TOKEN);
    expect(auth.authenticate).not.toHaveBeenCalled();
    const rooms = client.join.mock.calls.map(([room]) => room);
    expect(rooms).toEqual([assistantRoom(TENANT, U1), assistantDeviceRoom(TENANT, 'dev-1')]);
    for (const web of [userRoom(TENANT, U1), tenantRoom(TENANT), sessionRoom('device:dev-1')]) expect(rooms).not.toContain(web);
    expect(presence.connected).not.toHaveBeenCalled();
    expect(revalidator.watch).not.toHaveBeenCalled();
    expect(client.data).not.toHaveProperty('principal');
    expect(local.emit).toHaveBeenCalledWith('session.ready', { sessionId: 'device:dev-1', tenantId: TENANT, userId: U1 });
    gateway.handleDisconnect(client);
  });

  it('khoá bị từ chối: báo assistant.revoked rồi ngắt; lỗi tạm của dịch vụ xác thực: chỉ ngắt', async () => {
    const rejected = build(jest.fn().mockRejectedValue(new UnauthorizedException()));
    const client = deviceSocket();
    await rejected.gateway.handleConnection(client);
    expect(client.emit).toHaveBeenCalledWith('assistant.revoked', { reason: 'invalid' });
    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(client.join).not.toHaveBeenCalled();

    const flaky = build(jest.fn().mockRejectedValue(new Error('503')));
    const other = deviceSocket();
    await flaky.gateway.handleConnection(other);
    expect(other.emit).not.toHaveBeenCalledWith('assistant.revoked', expect.anything());
    expect(other.disconnect).toHaveBeenCalledWith(true);
  });

  it('kết nối web (không có auth.kind=assistant) vẫn đi đường cũ; khoá ngắn/kiểu lạ không được coi là trợ lý', async () => {
    const authenticateDevice = jest.fn();
    const { gateway, auth } = build(authenticateDevice);
    for (const auth2 of [{}, { deviceToken: TOKEN }, { kind: 'assistant', deviceToken: 'ngan' }, { kind: 'web', deviceToken: TOKEN }]) {
      const client = deviceSocket(auth2);
      (client.handshake.headers as Record<string, string>).origin = 'https://evil.test';
      await gateway.handleConnection(client);
      expect(client.disconnect).toHaveBeenCalledWith(true);
    }
    expect(authenticateDevice).not.toHaveBeenCalled();
    expect(auth.authenticate).not.toHaveBeenCalled();
  });

  it('giao thông báo vào đúng phòng trợ lý của người dùng', async () => {
    const { gateway } = build(jest.fn());
    const emit = jest.fn();
    const to = jest.fn().mockReturnValue({ emit });
    gateway.server = { local: { to }, of: () => ({ name: '/', adapter: { uid: 'u', doPublish: jest.fn().mockResolvedValue('offset-1') } }) } as never;
    const notice: AssistantNotice = { id: stableUuid('x'), category: 'chat', title: 't', body: '', link: '/dashboard', occurredAt: '2026-12-03T10:00:00.000Z', alert: true };
    await gateway.emitAssistantNotice(TENANT, U1, notice);
    expect(to).toHaveBeenCalledWith(assistantRoom(TENANT, U1));
    expect(emit).toHaveBeenCalledWith('assistant.notice', notice, 'offset-1');
  });

  it('báo gỡ thông báo đã bị xoá vào đúng phòng trợ lý của người dùng', async () => {
    const { gateway } = build(jest.fn());
    const emit = jest.fn();
    const to = jest.fn().mockReturnValue({ emit });
    gateway.server = { local: { to }, of: () => ({ name: '/', adapter: { uid: 'u', doPublish: jest.fn().mockResolvedValue('offset-2') } }) } as never;
    const removal: AssistantNoticeRemoval = { ids: [stableUuid('n:rec-1')], occurredAt: '2026-12-03T10:00:00.000Z' };
    await gateway.emitAssistantNoticeRemoved(TENANT, U1, removal);
    expect(to).toHaveBeenCalledWith(assistantRoom(TENANT, U1));
    expect(emit).toHaveBeenCalledWith('assistant.notice.removed', removal, 'offset-2');
  });
});

describe('thông báo chuông bị xoá vì việc đã xong → trợ lý', () => {
  const REC_A = '33333333-3333-4333-8333-333333333333';
  const REC_B = '44444444-4444-4444-8444-444444444444';
  const removedBell = (removedNotificationIds: unknown, userId = U1) =>
    event('notification.delivery.v1', {
      id: 'env-removed',
      event: 'notification.summary-updated',
      version: 1,
      tenantId: TENANT,
      userId,
      sequence: 8,
      occurredAt: '2026-12-03T10:00:02.000Z',
      data: { summary: { unreadCount: 1, lastSequence: 8 }, removedNotificationIds },
    });

  it('chỉ nhận sự kiện tổng hợp CÓ id thông báo bị xoá; id hỏng bị bỏ, id trùng gộp lại', () => {
    expect(removalsFromBell(removedBell([REC_A, REC_A, REC_B, 'không-phải-uuid', 7]))).toEqual({ userId: U1, sourceIds: [REC_A, REC_B] });
    expect(removalsFromBell(removedBell([]))).toBeUndefined();
    expect(removalsFromBell(removedBell('x'))).toBeUndefined();
    // Sự kiện tổng hợp thường (đọc hết, hết hạn) không có danh sách: không báo gỡ gì.
    expect(removalsFromBell(removedBell(undefined))).toBeUndefined();
    expect(removalsFromBell(bell())).toBeUndefined();
  });

  function build(devices: string[] = [U1]) {
    const removedFromInbox: Array<{ userId: string; sourceIds: readonly string[] }> = [];
    const emitted: Array<{ userId: string; removal: AssistantNoticeRemoval }> = [];
    const delivery = new RealtimeAssistantDelivery({
      deviceUsers: jest.fn().mockResolvedValue(new Set(devices)),
      inbox: {
        add: async () => true,
        removeBySource: async (_tenant: string, userId: string, sourceIds: readonly string[]) => {
          removedFromInbox.push({ userId, sourceIds });
          return sourceIds.length;
        },
      },
      webLooking: async () => false,
      emit: async () => undefined,
      emitRemoved: async (_tenant, userId, removal) => void emitted.push({ userId, removal }),
      actorName: async () => 'Người gửi',
      log: jest.fn(),
    });
    return { delivery, removedFromInbox, emitted };
  }

  it('xoá bản sao trong hộp rồi báo mọi máy gỡ đúng các mã đã giao (uuid ổn định của mã chuông)', async () => {
    const { delivery, removedFromInbox, emitted } = build();
    await delivery.handle(removedBell([REC_A, REC_B]));
    expect(removedFromInbox).toEqual([{ userId: U1, sourceIds: [REC_A, REC_B] }]);
    expect(emitted).toEqual([
      { userId: U1, removal: { ids: [stableUuid(`n:${REC_A}`), stableUuid(`n:${REC_B}`)], occurredAt: '2026-12-03T10:00:00.000Z' } },
    ]);
  });

  it('người không có máy liên kết thì bỏ qua; nhận lại sự kiện vẫn êm (lỗi bị nuốt)', async () => {
    const none = build([U2]);
    await none.delivery.handle(removedBell([REC_A]));
    expect(none.removedFromInbox).toEqual([]);
    expect(none.emitted).toEqual([]);
    const failing = build();
    const failingDeps = new RealtimeAssistantDelivery({
      deviceUsers: jest.fn().mockResolvedValue(new Set([U1])),
      inbox: { add: async () => true, removeBySource: async () => Promise.reject(new Error('db down')) },
      webLooking: async () => false,
      emit: async () => undefined,
      emitRemoved: jest.fn(),
      actorName: async () => 'x',
      log: jest.fn(),
    });
    await expect(failingDeps.handle(removedBell([REC_A]))).resolves.toBeUndefined();
    await failing.delivery.handle(removedBell([REC_A]));
    await failing.delivery.handle(removedBell([REC_A]));
    expect(failing.emitted).toHaveLength(2);
  });
});
