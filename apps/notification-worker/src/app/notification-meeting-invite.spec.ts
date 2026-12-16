import { buildMeetingInvitedPayload, CORE_MEETING_INVITED_EVENT } from '@enterprise-platform/contracts-chat';
import { createIntegrationEvent, type IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import type { NotificationPreference } from '@enterprise-platform/contracts-realtime';
import { DEFAULT_NOTIFICATION_POLICIES, NotificationPolicyRegistry, notificationPreferenceCatalog } from '@enterprise-platform/module-notifications';
import { NotificationProcessor, type NotificationTenantRuntime } from './notification-processor.js';

/**
 * Chuỗi "mời họp trực tuyến": payload dựng bằng ĐÚNG hàm máy chủ dùng (`buildMeetingInvitedPayload`, meeting.service gọi khi tạo/PATCH thêm người),
 * bọc phong bì như khi ghi outbox, đi qua chính sách mặc định của notification-worker tới lệnh ghi thông báo cho từng người nhận.
 */
const TENANT = '10000000-0000-4000-8000-0000000000aa';
const ACTOR = '10000000-0000-4000-8000-000000000001';
const BINH = '10000000-0000-4000-8000-000000000002';
const CHI = '10000000-0000-4000-8000-000000000003';
const NGHI = '10000000-0000-4000-8000-000000000004';

function inviteEvent(recipients: readonly string[]): IntegrationEventEnvelope {
  const payload = buildMeetingInvitedPayload({
    meeting: { id: '20000000-0000-4000-8000-000000000001', code: 'k3m9x2tq7d4h', title: 'Họp kế hoạch', scheduledAt: '2026-12-20T02:00:00.000Z', endAt: null },
    actorUserId: ACTOR,
    actorName: 'Nguyễn Văn An',
    recipientUserIds: recipients,
  });
  if (!payload) throw new Error('không có người nhận');
  // Outbox lưu JSON: đi qua JSON như thật.
  return JSON.parse(JSON.stringify(createIntegrationEvent({ id: '30000000-0000-4000-8000-000000000001', type: CORE_MEETING_INVITED_EVENT, tenantId: TENANT, source: 'platform-chat', correlationId: payload.meetingId, payload })));
}

function runtime(preferences: readonly NotificationPreference[] = [], active: ReadonlySet<string> = new Set([BINH, CHI])): NotificationTenantRuntime {
  return {
    directory: { usersWithPermission: jest.fn(async () => []), activeUsers: jest.fn(async (ids) => ids.filter((id) => active.has(id))) },
    store: {
      preferences: jest.fn(async () => preferences),
      process: jest.fn(async () => ({ status: 'duplicate' as const })),
      withdrawByMessage: jest.fn(async () => ({ withdrawn: 0, redacted: 0, users: 0 })),
      resolveByEntity: jest.fn(async () => ({ removed: 0, users: 0 })),
    },
    relay: { flush: jest.fn(async () => 0) },
  };
}

async function run(event: IntegrationEventEnvelope, tenant: NotificationTenantRuntime) {
  const outcome = await new NotificationProcessor({ resolve: jest.fn(async () => tenant) }, new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES)).handle(event);
  return { outcome, calls: jest.mocked(tenant.store.process).mock.calls };
}

describe('Mời họp trực tuyến: payload máy chủ → thông báo cho từng người được mời', () => {
  it('payload bỏ trùng và bỏ người mời; thông báo đúng người, deepLink /meet/<mã> qua danh sách đường dẫn cho phép, module chat, category meeting, mặc định BẬT cả chuông lẫn popup/đẩy', async () => {
    const event = inviteEvent([BINH, BINH.toUpperCase(), ACTOR, CHI]);
    expect((event.payload as { recipientUserIds: string[] }).recipientUserIds).toEqual([BINH, CHI]);
    const tenant = runtime();
    const { outcome, calls } = await run(event, tenant);
    expect(outcome).toMatchObject({ status: 'processed', recipients: 2 });
    expect(calls.map(([command]) => command.userId)).toEqual([BINH, CHI]);
    const [command, delivery] = calls[0]!;
    expect(command).toMatchObject({
      type: 'core.chat.meeting.invited',
      title: 'Nguyễn Văn An mời bạn họp trực tuyến',
      // Client không gửi giờ kết thúc: thông báo chỉ ghi giờ bắt đầu.
      body: 'Họp kế hoạch · 20/12/2026 09:00',
      deepLink: '/meet/k3m9x2tq7d4h',
      sourceType: 'core_chat_meeting',
      data: expect.objectContaining({ meetingId: '20000000-0000-4000-8000-000000000001', code: 'k3m9x2tq7d4h' }),
    });
    // Không cài đặt gì: vào chuông (feed) và bật popup/đẩy (toast) — web, trợ lý, FCM mobile đều dựa vào toastEnabled.
    expect(delivery).toMatchObject({ module: 'chat', category: 'meeting', feedEnabled: true, toastEnabled: true });
    expect(tenant.relay.flush).toHaveBeenCalled();
  });

  it('người đã nghỉ (không còn hoạt động) không nhận', async () => {
    const { calls } = await run(inviteEvent([BINH, NGHI]), runtime([], new Set([BINH])));
    expect(calls.map(([command]) => command.userId)).toEqual([BINH]);
  });

  it('nhóm "Mời họp trực tuyến" có trong danh mục cài đặt thông báo; người dùng tắt CẢ phân hệ Chat thì vẫn vào chuông (cần xử lý), chỉ tắt popup; tắt riêng loại này thì theo dòng riêng', async () => {
    expect(notificationPreferenceCatalog()).toContainEqual({ module: 'chat', category: 'meeting', priority: 'actionable' });
    const chatOff: NotificationPreference = { module: 'chat', category: '*', priority: 'informational', feedEnabled: false, toastEnabled: false };
    const offAll = await run(inviteEvent([BINH]), runtime([chatOff]));
    expect(offAll.calls[0]?.[1]).toMatchObject({ feedEnabled: true, toastEnabled: false });
    // Phân hệ khác bị tắt không ảnh hưởng.
    const other = await run(inviteEvent([BINH]), runtime([{ ...chatOff, module: 'workspace' }]));
    expect(other.calls[0]?.[1]).toMatchObject({ feedEnabled: true, toastEnabled: true });
  });

  it('không còn ai nhận (chỉ có người mời) thì máy chủ không phát sự kiện', () => {
    expect(
      buildMeetingInvitedPayload({ meeting: { id: 'm', code: 'k3m9x2tq7d4h', title: 'x', scheduledAt: null, endAt: null }, actorUserId: ACTOR, actorName: 'An', recipientUserIds: [ACTOR] }),
    ).toBeNull();
  });
});
