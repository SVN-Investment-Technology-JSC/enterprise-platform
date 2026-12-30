import {
  PostgresPoolRegistry,
  createPostgresPool,
  withActiveTenant,
} from '@enterprise-platform/adapter-database';
import { ConnectStaffAudience } from '@enterprise-platform/platform-connect/staff-audience';
import { connectStaffPushRecipients, parseConnectMessage } from '@enterprise-platform/platform-connect/staff-notify';
import { Module } from '@nestjs/common';
import { createClient } from 'redis';
import { HttpTypingRecipientsClient, RealtimeChatTyping } from './realtime-chat-typing';
import { RedisCallStore } from './realtime-call-store';
import { RabbitMqPublisher } from '@enterprise-platform/adapter-events';
import { HttpCallDirectoryClient } from './realtime-call-directory';
import { HttpMeetingDirectoryClient } from './realtime-meeting-directory';
import { callPushEnabled, RabbitCallPush } from './realtime-call-push';
import { callEnabled, callMaxParticipants, liveKitConfig, LiveKitMediaAdmin, NoopMediaAdmin } from './realtime-livekit';
import { callJoinTimeoutMs, RealtimeCalls } from './realtime-calls';
import { RealtimeLiveKitWebhookController } from './realtime-livekit-webhook.controller';
import { PlatformCallTenantLimits } from './realtime-tenant-limits';
import { RealtimeCallsController } from './realtime-calls.controller';
import { RealtimeMeetingGuestController } from './realtime-meeting-guest.controller';
import { HttpMeetingGuestDirectory, MeetingGuestTokens, meetingGuestSecret } from './realtime-meeting-guests';
import { CustomerTokens } from '@enterprise-platform/platform-connect/tokens';
import { HttpConnectDirectory, memoConnectRecipients, RealtimeConnect } from './realtime-connect';
import { RealtimeConnectCallsController } from './realtime-connect-calls.controller';
import { RealtimeConnectPartnerCallsController } from './realtime-connect-partner-calls.controller';
import { HttpCoreChatTypingClient, RealtimeCoreChatTyping } from './realtime-core-chat-typing';
import { PostgresPresenceHidden, RealtimePresence, RedisPresenceStore } from './realtime-presence';
import { RealtimePresenceController } from './realtime-presence.controller';
import { HttpProcedureAccessClient, RealtimeProcedureRooms } from './realtime-procedure-rooms';
import { HttpSocialGroupAccessClient, RealtimeSocialRooms } from './realtime-social-rooms';
import { PROJECT_ADMINS_SQL, PostgresAssistantInbox, RealtimeAssistantDelivery } from './realtime-assistant';
import { WORKSPACE_PROJECT_ADMIN_PERMISSION } from '@enterprise-platform/contracts-chat';
import { RealtimeAssistantController } from './realtime-assistant.controller';
import { RealtimeDeliveryConsumer, RealtimeDeliveryHandler } from './realtime-delivery';
import { RealtimeGateway, RealtimeOriginPolicy, RealtimeSessionRevalidator } from './realtime.gateway';
import { RealtimeHealthController } from './realtime-health.controller';
import { RealtimeHealthService, RealtimeMetrics } from './realtime-health';
import { featureFlag, RealtimeMutationPolicy } from './realtime-operational';
import { RealtimeNotificationsController } from './realtime-notifications.controller';
import {
  DefaultRealtimeRequestContextResolver,
  HttpRealtimeAuthClient,
  PostgresRealtimeStoreRegistry,
  type RealtimeAuthClient,
  type RealtimeStoreRegistry,
} from './realtime-runtime';
import {
  REALTIME_AUTH_CLIENT,
  REALTIME_LIFECYCLE_POOL,
  REALTIME_PLATFORM_POOL,
  REALTIME_REDIS_CLIENT,
  REALTIME_REQUEST_CONTEXTS,
  REALTIME_STORE_REGISTRY,
  REALTIME_TENANT_POOLS,
} from './realtime-tokens';

/**
 * Nhân viên được báo một tin ERP Connect (cùng luật với thông báo đẩy điện thoại): một bộ nhớ tạm cho cả tiến trình, dùng chung giữa trợ lý máy tính và tín hiệu
 * `alert` của web (mỗi tin chỉ truy vấn một lần).
 */
let connectRecipientsMemo: ((tenantId: string, payload: unknown) => Promise<readonly string[]>) | undefined;
function connectRecipientsFor(stores: Pick<PostgresRealtimeStoreRegistry, 'poolFor'>): (tenantId: string, payload: unknown) => Promise<readonly string[]> {
  connectRecipientsMemo ??= memoConnectRecipients(async (tenantId, payload) => {
    const message = parseConnectMessage(payload);
    if (!message) return [];
    const pool = await stores.poolFor(tenantId);
    // Tenant chưa bật Connect (chưa có bảng) thì không ai.
    const ready = await pool.query<{ relation: string | null }>(`SELECT to_regclass('connect_schema.conversation_prefs')::text AS relation`);
    if (!ready.rows[0]?.relation) return [];
    return connectStaffPushRecipients(pool, message);
  });
  return connectRecipientsMemo;
}

/** Bộ phát sự kiện cuộc gọi lên RabbitMQ dùng chung cho push (có thể tắt) và thẻ cuộc gọi. */
function callEvents(env: NodeJS.ProcessEnv): { push: RabbitCallPush; ended: RabbitCallPush; connectEvents: RabbitCallPush['connect'] } {
  const events = new RabbitCallPush(new RabbitMqPublisher(env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672'), {
    pushEnabled: callPushEnabled(env),
  });
  return { push: events, ended: events, connectEvents: events.connect };
}

/** ERP Connect: hỏi api ai gọi được ai trong hội thoại với khách. Cần khoá phiên khách và mã dịch vụ (như socket khách); thiếu thì cuộc gọi với khách tắt. */
function connectCallDirectory(env: NodeJS.ProcessEnv): { connectDirectory?: HttpConnectDirectory } {
  const service = env.INTERNAL_SERVICE_TOKEN?.trim();
  if (!service || !CustomerTokens.fromEnv(env)) return {};
  return { connectDirectory: new HttpConnectDirectory(env.PLATFORM_INTERNAL_URL ?? 'http://localhost:3333', service) };
}

function allowedOrigins(): readonly string[] {
  const configured = process.env.REALTIME_ALLOWED_ORIGINS;
  if (configured) {
    return configured
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
  }
  return ['http://localhost:4200', 'http://localhost:3000'];
}

/** Cổng khách ERP Connect (CONNECT_PORTAL_ORIGIN) cũng được nối socket, cộng vào danh sách cho phép. */
function withConnectPortal(origins: readonly string[]): readonly string[] {
  const portal = process.env.CONNECT_PORTAL_ORIGIN?.trim();
  return portal ? [...origins, portal] : origins;
}

@Module({
  imports: [],
  controllers: [
    RealtimeNotificationsController,
    RealtimeHealthController,
    RealtimePresenceController,
    RealtimeAssistantController,
    RealtimeCallsController,
    RealtimeMeetingGuestController,
    RealtimeConnectCallsController,
    RealtimeConnectPartnerCallsController,
    // Webhook phòng LiveKit (đường nội bộ, kiểm chữ ký): biết chính xác lúc hai bên có tiếng.
    RealtimeLiveKitWebhookController,
  ],
  providers: [
    {
      provide: REALTIME_PLATFORM_POOL,
      useFactory: () =>
        createPostgresPool(
          process.env.PLATFORM_DATABASE_URL ??
            'postgresql://platform:platform@localhost:55432/platform',
          { max: 6, application_name: 'enterprise-platform:realtime-api' },
        ),
    },
    {
      // Khoá vòng đời công ty của realtime-delivery: pool riêng để thao tác bên trong khoá luôn mượn được kết nối của REALTIME_PLATFORM_POOL.
      provide: REALTIME_LIFECYCLE_POOL,
      useFactory: () =>
        createPostgresPool(
          process.env.PLATFORM_DATABASE_URL ??
            'postgresql://platform:platform@localhost:55432/platform',
          { max: Number(process.env.REALTIME_LIFECYCLE_POOL_SIZE ?? 8), application_name: 'enterprise-platform:realtime-api:lifecycle' },
        ),
    },
    {
      provide: REALTIME_TENANT_POOLS,
      useFactory: () =>
        new PostgresPoolRegistry(undefined, {
          maxPools: Number(process.env.REALTIME_MAX_TENANT_POOLS ?? 24),
          maxConnectionsPerPool: Number(process.env.REALTIME_TENANT_POOL_SIZE ?? 4),
        }),
    },
    {
      provide: REALTIME_REDIS_CLIENT,
      useFactory: () =>
        createClient({
          url: process.env.VALKEY_URL ?? 'redis://localhost:6379',
        }),
    },
    {
      provide: REALTIME_AUTH_CLIENT,
      useFactory: () =>
        new HttpRealtimeAuthClient(
          process.env.PLATFORM_INTERNAL_URL ?? 'http://localhost:3333',
        ),
    },
    {
      provide: REALTIME_STORE_REGISTRY,
      inject: [REALTIME_PLATFORM_POOL, REALTIME_TENANT_POOLS],
      useFactory: (platform: ReturnType<typeof createPostgresPool>, pools: PostgresPoolRegistry) =>
        new PostgresRealtimeStoreRegistry(platform, pools),
    },
    {
      provide: REALTIME_REQUEST_CONTEXTS,
      inject: [REALTIME_AUTH_CLIENT, REALTIME_STORE_REGISTRY],
      useFactory: (auth: RealtimeAuthClient, stores: RealtimeStoreRegistry) =>
        new DefaultRealtimeRequestContextResolver(auth, stores),
    },
    {
      // Thẻ phiên khách vào họp (ký HMAC). Không có khoá (thiếu INTERNAL_SERVICE_TOKEN / MEETING_GUEST_SECRET) thì null: tắt khách.
      provide: MeetingGuestTokens,
      useFactory: () => {
        const secret = meetingGuestSecret(process.env);
        return secret ? new MeetingGuestTokens(secret) : null;
      },
    },
    {
      // Socket của KHÁCH ERP Connect (thẻ cx1, khoá riêng). Không có khoá hoặc INTERNAL_SERVICE_TOKEN thì null: tắt.
      provide: RealtimeConnect,
      inject: [REALTIME_REDIS_CLIENT],
      useFactory: (redis: ReturnType<typeof createClient>) => {
        const tokens = CustomerTokens.fromEnv(process.env);
        const service = process.env.INTERNAL_SERVICE_TOKEN?.trim();
        if (!tokens || !service) return null;
        // Trạng thái trực tuyến của KHÁCH: cùng Valkey, không gian riêng `connect:<tenant>` (api đọc để trả cho nhân viên theo cài đặt riêng tư của khách).
        const presence = new RealtimePresence(new RedisPresenceStore(redis), featureFlag(process.env.REALTIME_PRESENCE_ENABLED, true));
        return new RealtimeConnect(tokens, new HttpConnectDirectory(process.env.PLATFORM_INTERNAL_URL ?? 'http://localhost:3333', service), Date.now, presence);
      },
    },
    {
      provide: RealtimeOriginPolicy,
      useFactory: () => new RealtimeOriginPolicy(withConnectPortal(allowedOrigins())),
    },
    {
      provide: RealtimeSessionRevalidator,
      inject: [REALTIME_AUTH_CLIENT],
      useFactory: (auth: RealtimeAuthClient) => new RealtimeSessionRevalidator(auth),
    },
    RealtimeMetrics,
    {
      // "Đang nhập": hỏi workspace-api ai là người nhận bằng cookie của người gõ.
      provide: RealtimeChatTyping,
      useFactory: () =>
        new RealtimeChatTyping(
          new HttpTypingRecipientsClient(
            process.env.WORKSPACE_INTERNAL_URL ?? 'http://localhost:3337',
          ),
          featureFlag(process.env.REALTIME_TYPING_ENABLED, true),
        ),
    },
    {
      // "Đang nhập" của chat core: hỏi core API (cùng địa chỉ với xác thực) ai là người nhận bằng cookie của người gõ.
      provide: RealtimeCoreChatTyping,
      useFactory: () =>
        new RealtimeCoreChatTyping(
          new HttpCoreChatTypingClient(process.env.PLATFORM_INTERNAL_URL ?? 'http://localhost:3333'),
          featureFlag(process.env.REALTIME_TYPING_ENABLED, true),
        ),
    },
    {
      // Cuộc gọi thoại/video: tín hiệu WebRTC; thành viên cuộc trò chuyện do core API quyết định, trạng thái giữ trong Valkey (không ghi DB).
      provide: RealtimeCalls,
      inject: [REALTIME_REDIS_CLIENT, RealtimePresence],
      useFactory: (redis: ReturnType<typeof createClient>, presence: RealtimePresence) =>
        new RealtimeCalls(
          new RedisCallStore(redis),
          new HttpCoreChatTypingClient(process.env.PLATFORM_INTERNAL_URL ?? 'http://localhost:3333'),
          // Quản trị phòng (tắt mic, mời ra, đóng phòng) qua API của LiveKit; chưa cấu hình thì tính năng gọi tắt.
          (() => {
            const config = liveKitConfig(process.env);
            return config ? new LiveKitMediaAdmin(config) : new NoopMediaAdmin();
          })(),
          new HttpCallDirectoryClient(process.env.PLATFORM_INTERNAL_URL ?? 'http://localhost:3333'),
          {
            enabled: callEnabled(process.env),
            maxParticipants: callMaxParticipants(process.env),
            // Người nhận đang có trợ lý máy tính mở trang chat thì chỉ trợ lý đổ chuông (trạng thái trực tuyến trong Valkey).
            ringDevices: { desktopOnline: (tenantId, userId) => presence.hasDesktopCalls(tenantId, userId) },
            // Họp bằng link: cuộc họp bền nằm ở core API (DB công ty); mỗi lần vào đều hỏi lại bằng cookie của người vào.
            meetings: new HttpMeetingDirectoryClient(process.env.PLATFORM_INTERNAL_URL ?? 'http://localhost:3333'),
            // Khách vào họp (người ngoài, không tài khoản): tra cuộc họp ở đường nội bộ của core bằng mã dịch vụ. Thiếu mã dịch vụ thì tắt khách.
            ...(process.env.INTERNAL_SERVICE_TOKEN && meetingGuestSecret(process.env)
              ? { guestMeetings: new HttpMeetingGuestDirectory(process.env.PLATFORM_INTERNAL_URL ?? 'http://localhost:3333', process.env.INTERNAL_SERVICE_TOKEN) }
              : {}),
            // Hạn mức theo gói: trần số người trong phòng (chỉ thu hẹp), bật/tắt gọi, họp bằng link, ghi âm. Hỏi Platform (cache 30 giây), lỗi thì cho qua.
            limits: new PlatformCallTenantLimits(),
            // Một bộ phát RabbitMQ cho `core.call.push.*` (điện thoại đổ chuông cả khi app tắt; tắt bằng CALL_PUSH_ENABLED=false) và `core.call.ended`
            // (worker tạo thẻ cuộc gọi trong hội thoại + báo cuộc gọi nhỡ; luôn bật). Bất đồng bộ, lỗi không ảnh hưởng cuộc gọi.
            ...callEvents(process.env),
            // Gọi giữa khách và nhân viên (ERP Connect): api quyết ai gọi được ai; đẩy chuông/thẻ cuộc gọi qua cùng bộ phát RabbitMQ.
            ...connectCallDirectory(process.env),
            // Nhận máy mà quá hạn này hai bên chưa có tiếng (theo webhook LiveKit + hỏi thẳng LiveKit) thì kết thúc "Không kết nối được"; 0 = tắt.
            joinTimeoutMs: callJoinTimeoutMs(process.env),
          },
        ),
    },
    {
      // Trạng thái trực tuyến dùng chung giữa các replica, giữ trong Valkey.
      provide: RealtimePresence,
      inject: [REALTIME_REDIS_CLIENT, REALTIME_STORE_REGISTRY],
      useFactory: (redis: ReturnType<typeof createClient>, stores: PostgresRealtimeStoreRegistry) =>
        new RealtimePresence(
          new RedisPresenceStore(redis),
          featureFlag(process.env.REALTIME_PRESENCE_ENABLED, true),
          Date.now,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          // "Ẩn trạng thái hoạt động" (core 0094): đọc thẳng DB công ty, nhớ tạm 60 giây; đổi cài đặt thì sự kiện `core.presence.privacy-changed` xoá bản nhớ.
          new PostgresPresenceHidden((tenantId) => stores.poolFor(tenantId)),
        ),
    },
    {
      // Phòng theo hồ sơ cho trao đổi quy trình: kiểm quyền vào phòng bằng cookie của người dùng.
      provide: RealtimeProcedureRooms,
      useFactory: () =>
        new RealtimeProcedureRooms(
          new HttpProcedureAccessClient(
            process.env.PROCEDURE_INTERNAL_URL ?? 'http://localhost:3334',
          ),
          featureFlag(process.env.REALTIME_PROCEDURE_ROOMS_ENABLED, true),
        ),
    },
    {
      // Phòng theo nhóm Mạng nội bộ: kiểm tư cách thành viên bằng cookie của người dùng.
      provide: RealtimeSocialRooms,
      useFactory: () =>
        new RealtimeSocialRooms(
          new HttpSocialGroupAccessClient(
            process.env.SOCIAL_INTERNAL_URL ?? 'http://localhost:3343',
          ),
          featureFlag(process.env.REALTIME_SOCIAL_ROOMS_ENABLED, true),
        ),
    },
    {
      provide: RealtimeMutationPolicy,
      useFactory: () =>
        new RealtimeMutationPolicy(
          featureFlag(process.env.REALTIME_MUTATIONS_ENABLED, true),
        ),
    },
    RealtimeGateway,
    {
      provide: RealtimeHealthService,
      inject: [REALTIME_PLATFORM_POOL, REALTIME_REDIS_CLIENT, RealtimeDeliveryConsumer],
      useFactory: (
        platform: ReturnType<typeof createPostgresPool>,
        redis: ReturnType<typeof createClient>,
        delivery: RealtimeDeliveryConsumer,
      ) => new RealtimeHealthService(platform, redis, delivery),
    },
    {
      // Hộp thông báo của trợ lý máy tính (DB công ty); chỉ đọc/ghi bảng `core_schema.desktop_notices` của riêng nó.
      provide: PostgresAssistantInbox,
      inject: [REALTIME_STORE_REGISTRY],
      useFactory: (stores: PostgresRealtimeStoreRegistry) => new PostgresAssistantInbox((tenantId) => stores.poolFor(tenantId)),
    },
    {
      // Giao thông báo cho trợ lý máy tính. Tắt bằng REALTIME_ASSISTANT_ENABLED=false (vẫn nhận và bỏ qua sự kiện, không lỗi).
      provide: RealtimeAssistantDelivery,
      inject: [REALTIME_PLATFORM_POOL, REALTIME_STORE_REGISTRY, RealtimePresence, RealtimeGateway, PostgresAssistantInbox, RealtimeCalls],
      useFactory: (
        platform: ReturnType<typeof createPostgresPool>,
        stores: PostgresRealtimeStoreRegistry,
        presence: RealtimePresence,
        gateway: RealtimeGateway,
        inbox: PostgresAssistantInbox,
        calls: RealtimeCalls,
      ) => {
        const delivery = new RealtimeAssistantDelivery(
          {
            deviceUsers: async (tenantId) => {
              try {
                const result = await platform.query<{ user_id: string }>(
                  `SELECT DISTINCT core_user_id::text AS user_id FROM identity_schema.desktop_devices WHERE tenant_id = $1 AND revoked_at IS NULL`,
                  [tenantId],
                );
                return new Set(result.rows.map((row) => row.user_id.toLowerCase()));
              } catch (error) {
                // 42P01: nền tảng chưa chạy migration 0015: chưa ai liên kết máy.
                if ((error as { code?: string } | null)?.code === '42P01') return new Set<string>();
                throw error;
              }
            },
            inbox,
            webLooking: (tenantId, userId) => presence.isLookingAtWeb(tenantId, userId),
            emit: (tenantId, userId, notice) => gateway.emitAssistantNotice(tenantId, userId, notice),
            emitRemoved: (tenantId, userId, removal) => gateway.emitAssistantNoticeRemoved(tenantId, userId, removal),
            actorName: async (tenantId, userId) => {
              try {
                const pool = await stores.poolFor(tenantId);
                const result = await pool.query<{ full_name: string | null }>(`SELECT full_name FROM core_schema.users WHERE id = $1::uuid`, [userId]);
                return result.rows[0]?.full_name?.trim() || 'Đồng nghiệp';
              } catch {
                return 'Đồng nghiệp';
              }
            },
            connectRecipients: connectRecipientsFor(stores),
            projectAdmins: async (tenantId) => {
              const pool = await stores.poolFor(tenantId);
              const result = await pool.query<{ id: string }>(PROJECT_ADMINS_SQL, [WORKSPACE_PROJECT_ADMIN_PERMISSION]);
              return result.rows.map((row) => String(row.id).toLowerCase());
            },
            log: (message, error) => console.warn(`[assistant] ${message}: ${error instanceof Error ? error.message : String(error)}`),
          },
          Date.now,
          featureFlag(process.env.REALTIME_ASSISTANT_ENABLED, true),
        );
        // "Cuộc gọi nhỡ" hiện ngay ở trợ lý máy tính (loại chat, mở đúng hội thoại), không đợi worker.
        calls.onMissed((tenantId, call, missedUserIds) => {
          if (!call.conversationId) return;
          void delivery.missedCall(tenantId, {
            callId: call.callId,
            conversationId: call.conversationId,
            initiatorId: call.initiatorId,
            media: call.media,
            missedUserIds,
            occurredAt: call.endedAt ?? new Date().toISOString(),
          });
        });
        return delivery;
      },
    },
    {
      provide: RealtimeDeliveryHandler,
      inject: [RealtimeGateway, REALTIME_LIFECYCLE_POOL, RealtimeAssistantDelivery, REALTIME_STORE_REGISTRY, RealtimePresence],
      useFactory: (
        gateway: RealtimeGateway,
        lifecycle: ReturnType<typeof createPostgresPool>,
        assistant: RealtimeAssistantDelivery,
        stores: PostgresRealtimeStoreRegistry,
        presence: RealtimePresence,
      ) => {
        // ERP Connect: tín hiệu tới nhân viên chỉ đi tới người thấy được hội thoại (đọc thẳng DB của công ty, nhớ tạm danh sách người có quyền).
        const audience = new ConnectStaffAudience((tenantId) => stores.poolFor(tenantId));
        return new RealtimeDeliveryHandler(
          gateway,
          async (tenantId, operation) => {
            // Khoá lấy kết nối từ pool RIÊNG: thao tác bên trong (ConnectStaffAudience, ẩn trạng thái hoạt động) tra DB qua pool nền tảng,
            // nên nhiều sự kiện cùng lúc không thể giữ hết kết nối rồi chờ nhau (treo realtime-api).
            const outcome = await withActiveTenant(lifecycle, tenantId, operation, { mode: 'shared' });
            if (!outcome.executed && outcome.reason === 'busy') {
              throw new Error('Tenant lifecycle is busy; delivery must retry.');
            }
          },
          assistant,
          (tenantId, conversationId) => audience.forConversation(tenantId, conversationId),
          // Người được báo tin (cùng luật thông báo đẩy): tín hiệu tới họ mang `alert`; cùng bộ nhớ tạm với trợ lý nên mỗi tin chỉ tính một lần.
          connectRecipientsFor(stores),
          undefined,
          presence,
        );
      },
    },
    {
      provide: RealtimeDeliveryConsumer,
      inject: [RealtimeDeliveryHandler],
      useFactory: (handler: RealtimeDeliveryHandler) =>
        new RealtimeDeliveryConsumer(
          process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672',
          handler,
          undefined,
          featureFlag(process.env.REALTIME_DELIVERY_ENABLED, true),
        ),
    },
  ],
})
export class AppModule {}
