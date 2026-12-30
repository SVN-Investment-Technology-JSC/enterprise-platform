import {
  createPostgresPool,
  PostgresPoolRegistry,
  TenantDatabaseRegistry,
  withActiveTenant,
} from '@enterprise-platform/adapter-database';
import { TenantDeletionService } from '@enterprise-platform/platform-tenancy';
import {
  IdempotentInbox,
  outboxHealth,
  outboxHealthWarning,
  outboxRetentionDaysFromEnv,
  purgeDeliveredOutbox,
  RabbitMqConsumer,
  RabbitMqPublisher,
  TransactionalOutboxRelay,
  TransientConsumerError,
} from '@enterprise-platform/adapter-events';
import {
  CRM_CUSTOMER_EVENTS,
  INVENTORY_ASSET_STATUS_CHANGED,
  FLEET_BOOKING_RESULT_EVENTS,
  HRM_FLEET_BOOKING_CONFIRMED,
  isCrmCustomerEvent,
  type IntegrationEventEnvelope,
} from '@enterprise-platform/contracts-integration';
import type { TenantDatabaseReference } from '@enterprise-platform/contracts-tenancy';
import {
  TENANT_CORE_MIGRATIONS,
  tenantModuleMigrations,
  TenantProvisioningProcessor,
} from '@enterprise-platform/platform-entitlement';
import {
  applyDueDecisions,
  defaultOrgAppointmentPort,
  defaultSecondmentDeps,
  handleSecondmentProcedureEvent,
  SECONDMENT_SOURCE_TYPE,
  runAutoAttendance,
  runHrmAutomation,
  runHrmReminders,
  processHrmProcedureSync,
  receiveHrmProcedureResult,
  receiveHrmProcedureStep,
  receiveHrmProcedureReversal,
  receiveWorkspaceReversalRequest,
  HRM_WORKSPACE_REVERSAL_BINDING,
  HRM_WORKSPACE_EVENT_BINDINGS,
  HRM_FLEET_EVENT_BINDINGS,
  isFleetBookingInboundEvent,
  receiveFleetBookingEvent,
  receiveWorkspaceProjectRequestEvent,
} from '@enterprise-platform/module-hrm';
import {
  FINANCE_INTEGRATION_QUEUE,
  FINANCE_PROCEDURE_EVENT_TYPES,
  financeProcedureReady,
  financeVoucherSourcesReady,
  isFinanceProcedureEvent,
  isFinanceSourcedInstanceEvent,
  processFinanceProcedureSync,
  receiveFinanceProcedureEvent,
} from '@enterprise-platform/module-finance';
import {
  createProcedureWorkspaceEvents,
  PROCEDURE_FINANCE_EVENT_TYPES,
  PROCEDURE_INVENTORY_EVENT_TYPES,
  PROCEDURE_WORKSPACE_EVENT_TYPES,
} from '@enterprise-platform/module-procedure-engine';
import {
  createWorkspaceCrmCustomerEvents,
  createWorkspaceProcedureEvents,
  WORKSPACE_PROCEDURE_EVENT_TYPES,
  isProjectRequestEvent,
  projectRequestsReady,
  receiveWorkspaceIntegrationEvent,
  sweepWorkspaceChatReminders,
  WORKSPACE_INTEGRATION_BINDINGS,
  WORKSPACE_INTEGRATION_QUEUE,
  workspaceChatReminderReady,
  WORKSPACE_MESSAGE_ENCRYPTION_TARGETS,
} from '@enterprise-platform/module-workspace';
import {
  createSocialActivityEvents,
  createSocialJobs,
  SOCIAL_INTEGRATION_BINDINGS,
  SOCIAL_INTEGRATION_QUEUE,
} from '@enterprise-platform/module-social';
import {
  createCrmIntegrationEvents,
  createCrmJobs,
  CRM_INTEGRATION_BINDINGS,
  CRM_INTEGRATION_QUEUE,
} from '@enterprise-platform/module-crm';
import { createInventoryJobs } from '@enterprise-platform/module-inventory';
import {
  applyAssetStatusEvent as applyMaintenanceAssetEvent,
  assetEventAffectsSchedules as maintenanceAssetEventAffectsSchedules,
  applyProcedureEvent as applyMaintenanceProcedureEvent,
  createMaintenanceJobs,
  isMaintenanceAssetEvent,
  isMaintenanceProcedureEvent,
} from '@enterprise-platform/module-maintenance';
import {
  ChatPushDispatcher,
  createPushPrivacy,
  withHiddenPreview,
  CORE_CHAT_MESSAGE_EVENT,
  CORE_CHAT_CONVERSATION_READ_EVENT,
  CORE_CHAT_MESSAGE_RECALLED_EVENT,
  WORKSPACE_CHAT_MESSAGE_DELETED,
  WORKSPACE_PUSH_EVENTS,
  CORE_CALL_ENDED_EVENT,
  CORE_CALL_PUSH_CANCELLED_EVENT,
  CORE_CALL_PUSH_INCOMING_EVENT,
  parseCallEndedPayload,
  recordCallMessage,
  FcmPushDispatcher,
  apnsVoipSenderFromEnv,
  chatUnreadTotals,
  firebaseAdminSender,
  resolveVapid,
  webPushSender,
} from '@enterprise-platform/platform-chat/push';
import {
  CONNECT_CALL_ENDED_EVENT,
  CONNECT_CALL_PUSH_CANCELLED_EVENT,
  CONNECT_CALL_PUSH_INCOMING_EVENT,
  CONNECT_MEETING_ROOM_ENDED_EVENT,
  ConnectCallPushDispatcher,
  connectMeetingsReady,
  parseConnectMeetingRoomEnded,
  recordConnectMeetingSession,
  sweepConnectMeetingReminders,
  ConnectPushDispatcher,
  ConnectStaffPushDispatcher,
  createZaloCustomerNotifier,
  parseConnectCallEnded,
  partnerNoticeEvents,
  partnerPushRecipients,
  recordConnectCallMessage,
  sendPartnerWebPush,
  CONNECT_PARTNER_NOTICE_EVENT,
  connectStaffUnreadTotals,
} from '@enterprise-platform/platform-connect/push';
import { applyMaintenanceIncidentChange, CONNECT_WORK_MAINTENANCE_EVENT, parseIncidentChange } from '@enterprise-platform/platform-connect/worker';
import { calendarReminderReady, sweepCalendarReminders } from '@enterprise-platform/platform-calendar/reminders';
import { mailScheduledReady, mailWatchReady, sweepMail, sweepScheduled, type WatcherPool } from '@enterprise-platform/platform-mail/watcher';
import { chatReminderReady, sweepChatReminders } from '@enterprise-platform/platform-chat/reminders';
import {
  MESSAGE_ENCRYPTION_TARGETS,
  NOTIFICATION_MESSAGE_ENCRYPTION_TARGETS,
  messageEncryptionJobFromEnv,
  runMessageEncryptionJob,
  type MessageEncryptionTarget,
} from '@enterprise-platform/platform-chat/message-crypto';
import { connectGroupEventsReady, connectRemindersReady, sweepConnectGroupEventReminders, sweepConnectReminders } from '@enterprise-platform/platform-connect/events-sweep';
import { AppReleaseJob, AppReleaseSecrets, PgAppReleaseStore } from '@enterprise-platform/platform-chat/app-release';
import type { Pool } from 'pg';
import { createIntervalGate } from './job-interval';
import { isStalePush, pushMaxAgeMs } from './push-age';
import {
  archiveAndPurgeAudit,
  auditReady,
  detectAuditAnomalies,
  ensureAuditPartitionsAhead,
  loadAuditSettings,
  purgePlatformAuditLogs,
  verifyAuditDaily,
} from './audit-jobs';
import { S3ObjectStorage, tenantStorageOptions } from '@enterprise-platform/adapter-storage';

try {
  process.loadEnvFile?.('.env');
} catch {
  /* environment can be injected by the runtime */
}

const publisher = new RabbitMqPublisher(
  process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672',
);
const platformPool = createPostgresPool(
  process.env.PLATFORM_DATABASE_URL ??
    'postgresql://platform:platform@localhost:55432/platform',
);
// Mỗi sự kiện của consumer dùng HAI kết nối cùng lúc (IdempotentInbox giữ một kết nối trong giao dịch, handler cần thêm kết nối
// khác), nên số kết nối phải lớn hơn 2 × (số sự kiện xử lý song song); 4 kết nối với prefetch 8 làm cả pool kẹt (4 kết nối
// "idle in transaction" chờ nhau tới hết hạn) và làm đói luôn relay outbox. Nhiều consumer dùng chung một pool của công ty nên 8 vẫn kẹt khi
// có hàng trăm sự kiện dồn lại (sự cố 14/12: tin chat và thông báo đẩy chậm cả giờ): mặc định 32 (DB tối đa 300 kết nối).
const tenantPools = new PostgresPoolRegistry(undefined, {
  maxPools: Number(process.env.WORKER_MAX_TENANT_POOLS ?? 100),
  maxConnectionsPerPool: Number(
    process.env.WORKER_MAX_CONNECTIONS_PER_TENANT ?? 32,
  ),
});
// Relay outbox dùng pool RIÊNG (nhỏ): consumer có kẹt kết nối thì tín hiệu realtime của chat vẫn được phát đi.
const relayPools = new PostgresPoolRegistry(undefined, {
  maxPools: Number(process.env.WORKER_MAX_TENANT_POOLS ?? 100),
  maxConnectionsPerPool: Number(process.env.WORKER_RELAY_CONNECTIONS_PER_TENANT ?? 2),
});
const OUTBOX_BATCH_SIZE = Number(process.env.WORKER_OUTBOX_BATCH_SIZE ?? 200);
const OUTBOX_DRAIN_BUDGET_MS = Number(process.env.WORKER_OUTBOX_DRAIN_BUDGET_MS ?? 800);
const platformRelay = new TransactionalOutboxRelay(
  platformPool,
  publisher,
  50,
  async (event) => Boolean(await activeTenantDatabase(event.tenantId)),
);
const deletion = new TenantDeletionService(platformPool);
const consumer = new RabbitMqConsumer(
  process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672',
  {
    queue: 'maintenance.integrations.v1',
    bindings: [
      'procedure.definition.published',
      'procedure.definition.archived',
      'procedure.instance.started',
      // Bản chiếu hồ sơ Quy trình trên phiếu: đổi bước, hồ sơ kết thúc (hoàn thành/từ chối/huỷ), huỷ hiệu lực.
      'procedure.instance.step_changed',
      'procedure.instance.completed',
      'procedure.instance.reversed',
      'platform.entitlement.changed',
      // Kho thanh lý hoặc khôi phục thiết bị: lịch bảo trì của thiết bị thanh lý phải tạm dừng.
      INVENTORY_ASSET_STATUS_CHANGED,
      // HRM trả lời yêu cầu đặt xe của phiếu sự cố.
      ...FLEET_BOOKING_RESULT_EVENTS,
    ],
  },
);
const hrmConsumer = new RabbitMqConsumer(
  process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672',
  {
    queue: 'hrm.integrations.v1',
    bindings: [
      'procedure.instance.completed',
      'procedure.instance.step_changed',
      // Procedure huỷ hiệu lực hồ sơ → HRM huỷ hiệu lực đơn đứng sau.
      'procedure.instance.reversed',
      // Hồ sơ duyệt lệnh điều động được mở lại → lệnh quay về chờ duyệt.
      'procedure.instance.reopened',
      // Workspace nhờ huỷ hiệu lực đơn từ không chạy qua Quy trình.
      HRM_WORKSPACE_REVERSAL_BINDING,
      // Workspace trả lời đơn gắn dự án: mã DTxxx hoặc lý do từ chối.
      ...HRM_WORKSPACE_EVENT_BINDINGS,
      // Workspace và Maintenance đặt hoặc huỷ xe công ty; HRM giữ lịch xe.
      ...HRM_FLEET_EVENT_BINDINGS,
    ],
  },
);
// Tài chính nhận kết quả duyệt phiếu từ Quy trình bằng hàng đợi riêng; việc ghi sổ do chính module Tài chính làm.
const financeConsumer = new RabbitMqConsumer(
  process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672',
  { queue: FINANCE_INTEGRATION_QUEUE, bindings: [...FINANCE_PROCEDURE_EVENT_TYPES] },
);
// Liên kết Quy trình ↔ Workspace đi bằng sự kiện: mỗi module có một hàng đợi
// riêng nhận sự kiện của module kia, và tự ghi dữ liệu của chính nó.
const workspaceConsumer = new RabbitMqConsumer(
  process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672',
  {
    queue: WORKSPACE_INTEGRATION_QUEUE,
    // Một hàng đợi, một consumer: liên kết công việc ↔ quy trình và đơn từ do
    // module khác gửi. Hai consumer trên cùng hàng đợi sẽ chia sự kiện cho nhau.
    // `crm.customer.*`: bản sao khách hàng Bán hàng (D1).
    bindings: [...WORKSPACE_PROCEDURE_EVENT_TYPES, ...WORKSPACE_INTEGRATION_BINDINGS, ...CRM_CUSTOMER_EVENTS],
  },
);
// Bài tự sinh của Mạng nội bộ (chúc mừng sinh nhật, kỷ niệm...) nghe sự kiện của phân hệ khác.
const socialConsumer = new RabbitMqConsumer(
  process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672',
  { queue: SOCIAL_INTEGRATION_QUEUE, bindings: [...SOCIAL_INTEGRATION_BINDINGS] },
);
// Bán hàng nhận sự kiện của Kho, Tài chính, Quy trình qua hàng đợi riêng. Hiện bind `procedure.instance.completed`
// (kết quả duyệt báo giá `crm_quote`); module tự lọc theo sourceType. Thêm loại sự kiện ở CRM_INTEGRATION_BINDINGS.
const crmConsumer = new RabbitMqConsumer(
  process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672',
  { queue: CRM_INTEGRATION_QUEUE, bindings: [...CRM_INTEGRATION_BINDINGS] },
);
// Thông báo đẩy (Web Push trình duyệt + FCM di động) của chat nội bộ core và các thông báo nghiệp vụ ERP.
const CHAT_PUSH_QUEUE = 'core.chat.push.v1';
const FCM_PUSH_QUEUE = 'core.fcm.push.v1';
/** Tin chat cũ hơn mức này (worker vừa chạy lại, relay phát bù) thì không gửi thông báo đẩy nữa. */
const PUSH_MAX_AGE_MS = pushMaxAgeMs(process.env.WORKER_PUSH_MAX_AGE_MS);
const chatPush = new ChatPushDispatcher(webPushSender());
// APNs VoIP (iPhone tắt hẳn app): khoá .p8 ở biến môi trường APNS_AUTH_KEY; chưa đặt thì chỉ dùng FCM như trước.
const connectPush = new ConnectPushDispatcher(webPushSender(), firebaseAdminSender(), createZaloCustomerNotifier(platformPool));
/**
 * Số trên biểu tượng app của nhân viên: tổng chưa đọc thật của chat nội bộ cộng tin khách (ERP Connect) trong danh sách "Của tôi", cùng luật với chấm đỏ của web.
 * Phần khách lỗi (tenant chưa bật Connect...) thì chỉ tính nội bộ.
 */
async function staffBadgeCounts(db: Pick<Pool, 'query'>, userIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
  const [internal, customers] = await Promise.all([
    chatUnreadTotals(db as never, userIds),
    connectStaffUnreadTotals(db as never, userIds).catch(() => new Map<string, number>()),
  ]);
  const out = new Map(internal);
  for (const [userId, count] of customers) out.set(userId, (out.get(userId) ?? 0) + count);
  return out;
}
const fcmPush = new FcmPushDispatcher(firebaseAdminSender(), { voip: apnsVoipSenderFromEnv(), badgeOf: (db, userIds) => staffBadgeCounts(db as never, userIds) });
// Tin khách nhắn ở ERP Connect (không tạo chuông, như chat nội bộ): báo nhân viên bằng chính FCM + Web Push của chat nội bộ.
const connectStaffPush = new ConnectStaffPushDispatcher({ fcm: fcmPush, web: chatPush });
// "Ẩn nội dung trong thông báo đẩy" theo doanh nghiệp (Super admin, tính năng `feature.push_hide_preview`, mặc định tắt).
const pushPrivacy = createPushPrivacy(platformPool);
const pushPayloadOf = async (tenantId: string, payload: unknown): Promise<unknown> =>
  (await pushPrivacy.hidePreview(tenantId)) ? withHiddenPreview(payload) : payload;
/** Tin mới của ERP Connect: hàng đợi đẩy của chat nội bộ báo NHÂN VIÊN khi khách nhắn (hàng đợi `connect.push.v1` báo khách). */
const CONNECT_MESSAGE_SENT = 'connect.message.sent';
// Gọi thoại/video giữa khách và nhân viên (ERP Connect): đổ chuông/tắt chuông thiết bị KHÁCH (Web Push, FCM, VoIP) và thẻ cuộc gọi trong hội thoại Connect.
const connectCallPush = new ConnectCallPushDispatcher(webPushSender(), firebaseAdminSender(), apnsVoipSenderFromEnv(), (db) => resolveVapid(db as never));
const CONNECT_CALL_PUSH_QUEUE = 'connect.call.push.v1';
const connectCallPushConsumer = new RabbitMqConsumer(process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672', {
  queue: CONNECT_CALL_PUSH_QUEUE,
  bindings: [CONNECT_CALL_PUSH_INCOMING_EVENT, CONNECT_CALL_PUSH_CANCELLED_EVENT],
  prefetch: Number(process.env.WORKER_CALL_PUSH_PREFETCH ?? 8),
});
// ERP Connect "Biến thành…" (W5): phiếu sự cố tạo từ chat đổi ở Bảo trì (`maintenance.incident.changed`) → làm mới thẻ phiếu, dòng "bot báo vào chat",
// thẻ "Báo cáo xử lý". Hàng đợi riêng; chống trùng bằng IdempotentInbox; lỗi DB ném ra để thử lại (thẻ là dữ liệu bền).
const CONNECT_WORK_QUEUE = 'connect.work.v1';
const connectWorkConsumer = new RabbitMqConsumer(process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672', {
  queue: CONNECT_WORK_QUEUE,
  bindings: [CONNECT_WORK_MAINTENANCE_EVENT],
  prefetch: Number(process.env.WORKER_CONNECT_WORK_PREFETCH ?? 2),
});
const CONNECT_CALL_ENDED_QUEUE = 'connect.call.ended.v1';
const connectCallEndedConsumer = new RabbitMqConsumer(process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672', {
  queue: CONNECT_CALL_ENDED_QUEUE,
  // Cùng hàng đợi: phòng họp gắn hội thoại Connect đóng → biên bản họp (W6).
  bindings: [CONNECT_CALL_ENDED_EVENT, CONNECT_MEETING_ROOM_ENDED_EVENT],
  prefetch: Number(process.env.WORKER_CALL_ENDED_PREFETCH ?? 8),
});
// Cuộc gọi đến khi app mobile tắt: realtime-api phát `core.call.push.*`, worker gửi FCM data-only. Hàng đợi riêng (không chờ sau thông báo khác),
// không qua IdempotentInbox (gói trùng vô hại vì app chống trùng theo callId; không giữ giao dịch DB trong lúc gọi FCM).
const CALL_PUSH_QUEUE = 'core.call.push.v1';
const callPushConsumer = new RabbitMqConsumer(process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672', {
  queue: CALL_PUSH_QUEUE,
  bindings: [CORE_CALL_PUSH_INCOMING_EVENT, CORE_CALL_PUSH_CANCELLED_EVENT],
  prefetch: Number(process.env.WORKER_CALL_PUSH_PREFETCH ?? 8),
});
// Cuộc gọi kết thúc: tạo thẻ cuộc gọi trong hội thoại (tin `call`, idempotent theo callId) rồi báo "Cuộc gọi nhỡ". Hàng đợi riêng; lỗi DB thì thử lại
// theo lịch retry của RabbitMqConsumer (khác với chuông: thẻ cuộc gọi là dữ liệu bền nên không bỏ).
const CALL_ENDED_QUEUE = 'core.call.ended.v1';
const callEndedConsumer = new RabbitMqConsumer(process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672', {
  queue: CALL_ENDED_QUEUE,
  bindings: [CORE_CALL_ENDED_EVENT],
  prefetch: Number(process.env.WORKER_CALL_ENDED_PREFETCH ?? 8),
});
const chatPushConsumer = new RabbitMqConsumer(process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672', {
  queue: CHAT_PUSH_QUEUE,
  // Tin mới và tin bị thu hồi chung hàng đợi: thu hồi gửi thông báo thay thế cùng thẻ lên máy đã nhận tin gốc.
  // Chat công việc / trao đổi chung dự án (Workspace) dùng lại cùng đường đẩy: tin mới, nhắc tên và tin bị xoá.
  // Tin khách nhắn ở ERP Connect (`connect.message.sent`) cũng đi đường này để báo nhân viên (khách được báo ở hàng đợi `connect.push.v1`).
  // Cầu nối tài khoản ERP (`connect.partner.notice`, tenant = công ty của người dùng ERP): tin/thông báo ở hội thoại mình là khách của doanh nghiệp khác → Web Push trình duyệt.
  bindings: [CORE_CHAT_MESSAGE_EVENT, CORE_CHAT_MESSAGE_RECALLED_EVENT, CORE_CHAT_CONVERSATION_READ_EVENT, ...WORKSPACE_PUSH_EVENTS, CONNECT_MESSAGE_SENT, CONNECT_PARTNER_NOTICE_EVENT],
  // Mỗi sự kiện giữ 2 kết nối DB (inbox + handler): xử lý song song ít thôi để không làm kẹt pool (mặc định 8 là quá nhiều).
  prefetch: Number(process.env.WORKER_CHAT_PUSH_PREFETCH ?? 2),
});
// Thông báo tin mới cho KHÁCH của ERP Connect (Web Push + FCM; Zalo sau): hàng đợi riêng, không đụng đường đẩy của chat nội bộ.
const CONNECT_PUSH_QUEUE = 'connect.push.v1';
const connectPushConsumer = new RabbitMqConsumer(process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672', {
  queue: CONNECT_PUSH_QUEUE,
  // Tin mới, thông báo (thêm vào nhóm, bình chọn) và "đã đọc" (gỡ thông báo ở các thiết bị ứng dụng khác của khách).
  bindings: ['connect.message.sent', 'connect.notice', 'connect.conversation.changed'],
  prefetch: Number(process.env.WORKER_CONNECT_PUSH_PREFETCH ?? 2),
});
const fcmPushConsumer = new RabbitMqConsumer(process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672', {
  queue: FCM_PUSH_QUEUE,
  bindings: ['notification.delivery.v1', 'identity.session.revoked'],
});
const procedureConsumer = new RabbitMqConsumer(
  process.env.RABBITMQ_URL ?? 'amqp://platform:platform@localhost:5672',
  // Sự kiện của Workspace, kết quả bước Tài chính (finance.voucher.*) và chứng từ xuất của Kho
  // (báo đã cấp vật tư vào hồ sơ) chung một hàng đợi, một consumer.
  {
    queue: 'procedure.integrations.v1',
    bindings: [...PROCEDURE_WORKSPACE_EVENT_TYPES, ...PROCEDURE_FINANCE_EVENT_TYPES, ...PROCEDURE_INVENTORY_EVENT_TYPES],
  },
);
const moduleDatabases = new TenantDatabaseRegistry();
const workspaceProcedureEvents = createWorkspaceProcedureEvents(moduleDatabases, tenantPools);
const workspaceCrmCustomerEvents = createWorkspaceCrmCustomerEvents(moduleDatabases, tenantPools);
const procedureWorkspaceEvents = createProcedureWorkspaceEvents(moduleDatabases, tenantPools);
const socialActivityEvents = createSocialActivityEvents(moduleDatabases, tenantPools);
const socialJobs = createSocialJobs(moduleDatabases, tenantPools);
const crmIntegrationEvents = createCrmIntegrationEvents(moduleDatabases, tenantPools);
const crmJobs = createCrmJobs(moduleDatabases, tenantPools);
const inventoryJobs = createInventoryJobs(moduleDatabases, tenantPools);
const maintenanceJobs = createMaintenanceJobs(moduleDatabases, tenantPools);

async function moduleEnabled(tenantId: string, moduleKey: string) {
  return Boolean(
    (
      await platformPool.query(
        `SELECT 1 FROM subscription_schema.tenant_entitlements e JOIN module_registry_schema.modules m ON m.id=e.module_id WHERE e.tenant_id=$1 AND e.status='active' AND m.key=$2 AND m.status='active'`,
        [tenantId, moduleKey],
      )
    ).rowCount,
  );
}

/**
 * Chạy một sự kiện liên kết cho module nhận. Module chưa bật hoặc chưa có
 * bảng thì bỏ qua (ack) — không có ai để nhận; lỗi khác ném ra để xử lý lại.
 */
async function handleLinkEvent(
  event: IntegrationEventEnvelope,
  target: { moduleKey: string; queue: string },
  handler: {
    ready(tenantId: string): Promise<boolean>;
    /** Có thì: sự kiện liên quan mà module chưa sẵn sàng sẽ thử lại thay vì bị ack mất. */
    relevant?(type: string, payload: unknown): boolean;
    handle(tenantId: string, type: string, payload: unknown): Promise<void>;
  },
) {
  const database = await activeTenantDatabase(event.tenantId);
  if (!database) return;
  if (!(await moduleEnabled(event.tenantId, target.moduleKey))) return;
  const outcome = await withActiveTenant(
    platformPool,
    event.tenantId,
    async () => {
      const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
      moduleDatabases.register(database);
      // Module tự trả lời bảng của nó đã sẵn sàng chưa; worker không đọc schema của module.
      if (!(await handler.ready(event.tenantId))) {
        // Sự kiện thuộc loại module đã biết mà bảng chưa sẵn sàng (worker chạy trước migration): KHÔNG ack, thử lại
        // (hết lượt thì vào DLQ để phát lại). Loại không liên quan thì bỏ qua như cũ.
        if (handler.relevant?.(event.type, event.payload)) {
          console.warn(`[${target.queue}] Chưa sẵn sàng nhận ${event.type} (tenant ${event.tenantId}); thử lại.`);
          throw new TransientConsumerError(`Module ${target.moduleKey} chưa sẵn sàng nhận ${event.type} (tenant ${event.tenantId})`);
        }
        return;
      }
      try {
        await new IdempotentInbox(pool, target.queue).process(event, () =>
          handler.handle(event.tenantId, event.type, event.payload),
        );
      } catch (error) {
        // Handler báo "biết loại này nhưng chưa xử lý được" (thiếu migration con): lỗi tạm, không ghi inbox "xong".
        if (error instanceof Error && error.name === 'ModuleNotReadyError')
          throw new TransientConsumerError(error.message);
        throw error;
      }
    },
    { mode: 'shared' },
  );
  if (!outcome.executed && outcome.reason === 'busy')
    throw new TransientConsumerError(`Tenant ${event.tenantId} đang bận (khóa exclusive)`);
}

void workspaceConsumer
  .start((event) =>
    isProjectRequestEvent(event.type)
      ? handleProjectRequestEvent(event)
      : handleLinkEvent(
          event,
          { moduleKey: 'workspace', queue: WORKSPACE_INTEGRATION_QUEUE },
          isCrmCustomerEvent(event.type) ? workspaceCrmCustomerEvents : workspaceProcedureEvents,
        ),
  )
  .catch((error) =>
    console.error(
      'Workspace consumer requires restart:',
      error instanceof Error ? error.message : 'Connection failed',
    ),
  );
void socialConsumer
  .start((event) =>
    handleLinkEvent(event, { moduleKey: 'social', queue: SOCIAL_INTEGRATION_QUEUE }, socialActivityEvents),
  )
  .catch((error) =>
    console.error(
      'Social consumer requires restart:',
      error instanceof Error ? error.message : 'Connection failed',
    ),
  );
void crmConsumer
  .start((event) =>
    handleLinkEvent(event, { moduleKey: 'crm', queue: CRM_INTEGRATION_QUEUE }, crmIntegrationEvents),
  )
  .catch((error) =>
    console.error(
      'CRM consumer requires restart:',
      error instanceof Error ? error.message : 'Connection failed',
    ),
  );
void chatPushConsumer
  .start(async (event) => {
    const database = await activeTenantDatabase(event.tenantId);
    if (!database) return;
    const outcome = await withActiveTenant(
      platformPool,
      event.tenantId,
      async () => {
        const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
        // Chat là của core nên không kiểm phân hệ; nhận trùng (giao lại) thì bỏ qua để không báo hai lần.
        // Chạy tuần tự trên cùng pool (mặc định 4 kết nối/tenant) để không tranh chấp kết nối với IdempotentInbox.
        await new IdempotentInbox(pool, CHAT_PUSH_QUEUE).process(event, async () => {
          if (event.type === WORKSPACE_CHAT_MESSAGE_DELETED) {
            await chatPush.handleWorkspaceDeleted(pool, event.payload);
            await fcmPush.handleWorkspaceDeleted(pool, event.payload);
            return;
          }
          if ((WORKSPACE_PUSH_EVENTS as readonly string[]).includes(event.type)) {
            if (isStalePush(event.occurredAt, PUSH_MAX_AGE_MS)) return;
            const payload = await pushPayloadOf(event.tenantId, event.payload);
            await chatPush.handleWorkspace(pool, event.type, payload);
            await fcmPush.handleWorkspaceChat(pool, event.type, payload);
            return;
          }
          if (event.type === CONNECT_PARTNER_NOTICE_EVENT) {
            if (isStalePush(event.occurredAt, PUSH_MAX_AGE_MS)) return;
            // Chỉ Web Push (app điện thoại đã nhận FCM của doanh nghiệp kia qua thiết bị đăng ký bằng cầu nối). Cố gắng tốt nhất.
            const sent = await sendPartnerWebPush(chatPush, pool, event.payload).catch(() => 0);
            if (sent > 0) console.info(`connect.partner.push tenant=${event.tenantId} webpush=${sent}`);
            return;
          }
          if (event.type === CONNECT_MESSAGE_SENT) {
            if (isStalePush(event.occurredAt, PUSH_MAX_AGE_MS)) return;
            const outcome = await connectStaffPush.handle(pool, await pushPayloadOf(event.tenantId, event.payload));
            // Chỉ số: số người nhận và số thiết bị theo kênh, không kèm nội dung.
            if (outcome.recipients > 0) console.info(`connect.staff.push tenant=${event.tenantId} recipients=${outcome.recipients} fcm=${outcome.fcm} webpush=${outcome.webpush}`);
            return;
          }
          if (event.type === CORE_CHAT_CONVERSATION_READ_EVENT) {
            // Đã đọc ở một thiết bị: gỡ thông báo đẩy trên điện thoại của chính người đó (chỉ FCM; Web Push tự đóng thông báo khi mở trang).
            await fcmPush.handleChatRead(pool, event.payload);
            return;
          }
          if (event.type === CORE_CHAT_MESSAGE_RECALLED_EVENT) {
            await chatPush.handleRecall(pool, event.payload);
            await fcmPush.handleChatRecall(pool, event.payload);
            return;
          }
          if (isStalePush(event.occurredAt, PUSH_MAX_AGE_MS)) return;
          const payload = await pushPayloadOf(event.tenantId, event.payload);
          await chatPush.handle(pool, payload);
          await fcmPush.handleChatMessage(pool, payload);
        });
      },
      { mode: 'shared' },
    );
    if (!outcome.executed && outcome.reason === 'busy')
      throw new TransientConsumerError(`Tenant ${event.tenantId} đang bận (khóa exclusive)`);
  })
  .catch((error) =>
    console.error(
      'Chat push consumer requires restart:',
      error instanceof Error ? error.message : 'Connection failed',
    ),
  );
void connectPushConsumer
  .start(async (event) => {
    if (isStalePush(event.occurredAt, PUSH_MAX_AGE_MS)) return;
    const database = await activeTenantDatabase(event.tenantId);
    if (!database) return;
    const tenant = (await platformPool.query<{ slug: string; name: string }>(`SELECT slug, name FROM tenancy_schema.tenants WHERE id = $1`, [event.tenantId])).rows[0];
    if (!tenant) return;
    const outcome = await withActiveTenant(
      platformPool,
      event.tenantId,
      async () => {
        const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
        // Tenant chưa bật Connect (chưa có bảng) thì không có khách để báo.
        const ready = await pool.query<{ relation: string | null }>(`SELECT to_regclass('connect_schema.customer_devices')::text AS relation`);
        if (!ready.rows[0]?.relation) return;
        await new IdempotentInbox(pool, CONNECT_PUSH_QUEUE).process(event, async () => {
          const ref = { id: event.tenantId, code: tenant.slug, name: tenant.name };
          if (event.type === 'connect.conversation.changed') {
            // Đã đọc ở một thiết bị: gỡ thông báo trên điện thoại của chính người đọc (khách: gói của app khách; nhân viên: gói `chat.read` như chat nội bộ).
            await connectPush.handleRead(pool, ref, event.payload);
            await connectStaffPush.handleRead(pool, event.payload);
            return;
          }
          // Lỗi tạm thời (ConnectPushTransientError) được ném ra để hàng đợi thử lại; kênh đã gửi xong không gửi lại (nhật ký push_deliveries).
          const outcome = await connectPush.handle(pool, ref, { id: event.id, type: event.type, payload: await pushPayloadOf(event.tenantId, event.payload) });
          // Chỉ số: số lượng theo kênh, không kèm token, số điện thoại hay nội dung.
          console.info(`connect.push event=${event.type} tenant=${event.tenantId} webpush=${outcome.webpush} fcm=${outcome.fcm} zalo=${outcome.zalo} skipped=${outcome.skipped}`);
          // Cầu nối tài khoản ERP: khách được báo mà đứng sau là người dùng ERP của công ty khác → báo thêm ở công ty đó (Web Push trình duyệt ERP, trợ lý máy tính).
          // Mã sự kiện ổn định theo (sự kiện gốc, người nhận): thử lại không báo hai lần. Lỗi phát thì ném để hàng đợi thử lại (kênh của khách đã gửi không gửi lại).
          if (outcome.notified?.length && outcome.conversationId) {
            const recipients = await partnerPushRecipients(platformPool, event.tenantId, outcome.notified.map((n) => n.accountId));
            const partnerEvents = partnerNoticeEvents({ source: { id: event.id, type: event.type, tenantId: event.tenantId }, tenant: ref, conversationId: outcome.conversationId, notified: outcome.notified, recipients });
            for (const partnerEvent of partnerEvents) await publisher.publish(partnerEvent);
            if (partnerEvents.length > 0) console.info(`connect.partner.notice tenant=${event.tenantId} recipients=${partnerEvents.length}`);
          }
        });
      },
      { mode: 'shared' },
    );
    if (!outcome.executed && outcome.reason === 'busy')
      throw new TransientConsumerError(`Tenant ${event.tenantId} đang bận (khóa exclusive)`);
  })
  .catch((error) =>
    console.error(
      'Connect push consumer requires restart:',
      error instanceof Error ? error.message : 'Connection failed',
    ),
  );
void fcmPushConsumer
  .start(async (event) => {
    const database = await activeTenantDatabase(event.tenantId);
    if (!database) return;
    const outcome = await withActiveTenant(
      platformPool,
      event.tenantId,
      async () => {
        const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
        await new IdempotentInbox(pool, FCM_PUSH_QUEUE).process(event, async () => {
          if (event.type === 'identity.session.revoked') {
            await fcmPush.handleSessionRevoked(pool, event.payload);
            return;
          }
          await fcmPush.handleNotificationDelivery(pool, event.payload);
        });
      },
      { mode: 'shared' },
    );
    if (!outcome.executed && outcome.reason === 'busy')
      throw new TransientConsumerError(`Tenant ${event.tenantId} đang bận (khóa exclusive)`);
  })
  .catch((error) =>
    console.error(
      'FCM push consumer requires restart:',
      error instanceof Error ? error.message : 'Connection failed',
    ),
  );
void callPushConsumer
  .start(async (event) => {
    const database = await activeTenantDatabase(event.tenantId);
    if (!database) return;
    // Tenant đang bận (khoá exclusive) thì bỏ: chuông chỉ có ý nghĩa trong vài chục giây, thử lại muộn là vô ích.
    await withActiveTenant(
      platformPool,
      event.tenantId,
      async () => {
        const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
        if (event.type === CORE_CALL_PUSH_CANCELLED_EVENT) await fcmPush.handleCallCancelled(pool, event.payload);
        else await fcmPush.handleCallIncoming(pool, event.payload);
      },
      { mode: 'shared' },
    );
  })
  .catch((error) =>
    console.error(
      'Call push consumer requires restart:',
      error instanceof Error ? error.message : 'Connection failed',
    ),
  );
void callEndedConsumer
  .start(async (event) => {
    const call = parseCallEndedPayload(event.payload);
    // Gói sai dạng thì thử lại cũng vô ích: bỏ.
    if (!call) return;
    const database = await activeTenantDatabase(event.tenantId);
    if (!database) return;
    const outcome = await withActiveTenant(
      platformPool,
      event.tenantId,
      async () => {
        const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
        const result = await recordCallMessage(pool, event.tenantId, call);
        // Chỉ báo nhỡ khi tin vừa được tạo lần đầu (giao lại không báo hai lần). `handleCallMissed` không ném lỗi.
        if (result === 'created') await fcmPush.handleCallMissed(pool, call);
      },
      { mode: 'shared' },
    );
    if (!outcome.executed && outcome.reason === 'busy')
      throw new TransientConsumerError(`Tenant ${event.tenantId} đang bận (khóa exclusive)`);
  })
  .catch((error) =>
    console.error(
      'Call ended consumer requires restart:',
      error instanceof Error ? error.message : 'Connection failed',
    ),
  );
void connectCallPushConsumer
  .start(async (event) => {
    if ((process.env.CALL_PUSH_ENABLED ?? '').trim().toLowerCase() === 'false') return;
    const database = await activeTenantDatabase(event.tenantId);
    if (!database) return;
    // Như chuông nội bộ: tenant bận thì bỏ (chuông chỉ có nghĩa trong vài chục giây), không thử lại; lỗi gửi chỉ ghi log ở bộ gửi.
    await withActiveTenant(
      platformPool,
      event.tenantId,
      async () => {
        const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
        const outcome =
          event.type === CONNECT_CALL_PUSH_CANCELLED_EVENT ? await connectCallPush.handleCancelled(pool, event.payload) : await connectCallPush.handleIncoming(pool, event.payload);
        console.info(`connect.call.push event=${event.type} tenant=${event.tenantId} webpush=${outcome.webpush} fcm=${outcome.fcm} voip=${outcome.voip}`);
      },
      { mode: 'shared' },
    );
  })
  .catch((error) =>
    console.error(
      'Connect call push consumer requires restart:',
      error instanceof Error ? error.message : 'Connection failed',
    ),
  );
void connectCallEndedConsumer
  .start(async (event) => {
    const meetingRoom = event.type === CONNECT_MEETING_ROOM_ENDED_EVENT ? parseConnectMeetingRoomEnded(event.payload) : null;
    const call = meetingRoom ? null : parseConnectCallEnded(event.payload);
    if (!call && !meetingRoom) return;
    const database = await activeTenantDatabase(event.tenantId);
    if (!database) return;
    const outcome = await withActiveTenant(
      platformPool,
      event.tenantId,
      async () => {
        const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
        // Idempotent theo callId (giao lại không tạo thẻ thứ hai); lỗi DB ném ra để hàng đợi thử lại (thẻ là dữ liệu bền).
        if (call) await recordConnectCallMessage(pool, event.tenantId, call);
        // Phiên họp: idempotent theo (cuộc họp, callId); cuộc họp không gắn hội thoại Connect thì bỏ qua.
        if (meetingRoom) await recordConnectMeetingSession(pool, event.tenantId, meetingRoom);
      },
      { mode: 'shared' },
    );
    if (!outcome.executed && outcome.reason === 'busy')
      throw new TransientConsumerError(`Tenant ${event.tenantId} đang bận (khóa exclusive)`);
  })
  .catch((error) =>
    console.error(
      'Connect call ended consumer requires restart:',
      error instanceof Error ? error.message : 'Connection failed',
    ),
  );
void connectWorkConsumer
  .start(async (event) => {
    const change = parseIncidentChange(event.payload);
    if (!change) return;
    const database = await activeTenantDatabase(event.tenantId);
    if (!database) return;
    const tenant = (await platformPool.query<{ name: string }>(`SELECT name FROM tenancy_schema.tenants WHERE id = $1`, [event.tenantId])).rows[0];
    const outcome = await withActiveTenant(
      platformPool,
      event.tenantId,
      async () => {
        const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
        await new IdempotentInbox(pool, CONNECT_WORK_QUEUE).process(event, async () => {
          const result = await applyMaintenanceIncidentChange(pool, event.tenantId, change, tenant?.name ?? 'Doanh nghiệp');
          console.info(`connect.work event=${event.type} change=${change.change} tenant=${event.tenantId} result=${result}`);
        });
      },
      { mode: 'shared' },
    );
    if (!outcome.executed && outcome.reason === 'busy')
      throw new TransientConsumerError(`Tenant ${event.tenantId} đang bận (khóa exclusive)`);
  })
  .catch((error) =>
    console.error(
      'Connect work consumer requires restart:',
      error instanceof Error ? error.message : 'Connection failed',
    ),
  );
void procedureConsumer
  .start((event) =>
    handleLinkEvent(
      event,
      { moduleKey: 'procedure-engine', queue: 'procedure.integrations.v1' },
      procedureWorkspaceEvents,
    ),
  )
  .catch((error) =>
    console.error(
      'Procedure consumer requires restart:',
      error instanceof Error ? error.message : 'Connection failed',
    ),
  );

async function hrmEnabled(tenantId: string) {
  return Boolean(
    (
      await platformPool.query(
        `SELECT 1 FROM subscription_schema.tenant_entitlements e JOIN module_registry_schema.modules m ON m.id=e.module_id WHERE e.tenant_id=$1 AND e.status='active' AND m.key='hrm' AND m.status='active'`,
        [tenantId],
      )
    ).rowCount,
  );
}
async function hrmReady(pool: Pool) {
  return Boolean(
    (
      await pool.query(
        `SELECT to_regclass('hrm_schema.automation_settings') AS relation`,
      )
    ).rows[0]?.relation,
  );
}
// Việc nền HRM không cần phản hồi trong 1 giây (cộng phép theo ngày, chấm công tự động theo ca, quyết định nhân sự tới
// ngày hiệu lực, nhắc buổi sáng) chạy mỗi 30 giây thay vì mỗi tick: trước đây riêng chấm công tự động đã tra lại chính sách
// và ca (đệ quy theo cây tổ chức) cho từng nhân viên-ngày mỗi giây, chiếm phần lớn CPU của DB tenant. Đồng bộ Quy trình (người
// dùng đang chờ hồ sơ khởi động / kết quả) vẫn chạy mỗi tick. Đặt HRM_SLOW_JOBS_INTERVAL_MS=0 để chạy lại mỗi tick.
const HRM_SLOW_JOBS_INTERVAL_MS = Number(process.env.HRM_SLOW_JOBS_INTERVAL_MS ?? 30_000);
const hrmSlowJobsDue = createIntervalGate(HRM_SLOW_JOBS_INTERVAL_MS);
// Chạy bên trong withActiveTenant (khóa SHARED) của tick; không tự khóa lại.
async function processHrmJobs(database: TenantDatabaseReference) {
  if (!(await hrmEnabled(database.tenantId))) return;
  const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
  if (!(await hrmReady(pool))) return;
  const slowJobsDue = hrmSlowJobsDue(database.tenantId);
  // A failed accrual must not prevent workflow result delivery.
  const outcomes = await Promise.allSettled([
    slowJobsDue ? runHrmAutomation(pool, database.tenantId) : undefined,
    // Lịch bật "tự động chấm công": ca đã kết thúc thì sinh vào/ra đúng giờ ca cho người chưa chấm.
    slowJobsDue ? runAutoAttendance(pool, database.tenantId) : undefined,
    processHrmProcedureSync(pool, database.tenantId),
    // Quyết định nhân sự đã duyệt đến ngày hiệu lực, hoặc đang chờ thử lại.
    slowJobsDue
      ? applyDueDecisions(pool, database.tenantId, {
          org: defaultOrgAppointmentPort(),
        })
      : undefined,
    slowJobsDue ? runHrmReminders(pool, database.tenantId) : undefined,
  ]);
  for (const outcome of outcomes)
    if (outcome.status === 'rejected')
      console.error(
        'HRM worker will retry:',
        outcome.reason instanceof Error ? outcome.reason.message : 'Job failed',
      );
}
/**
 * Kết quả quy trình cho phiếu tài chính. Chỉ nhận sự kiện của nguồn `finance_voucher`; module chưa bật hoặc chưa migrate
 * thì thử lại sau (tránh mất kết quả duyệt), còn lỗi nghiệp vụ khi ghi sổ đã được module ghi vào phiếu nên không ném ra ngoài.
 */
void financeConsumer
  .start(async (event) => {
    if (!isFinanceProcedureEvent(event)) return;
    // Hồ sơ không do phiếu mở kết thúc / huỷ hiệu lực: phát cho mọi hồ sơ. Tenant chưa bật hoặc chưa migrate Tài chính thì
    // không thể có phiếu của bước Tài chính, bỏ qua thay vì thử lại mãi.
    const sourcedInstance = isFinanceSourcedInstanceEvent(event);
    const database = await activeTenantDatabase(event.tenantId);
    if (!database) return;
    if (!(await moduleEnabled(event.tenantId, 'finance'))) {
      if (sourcedInstance) return;
      throw new TransientConsumerError('Tài chính entitlement chưa hoạt động');
    }
    const outcome = await withActiveTenant(
      platformPool,
      event.tenantId,
      async () => {
        const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
        if (sourcedInstance) {
          await receiveFinanceProcedureEvent(pool, event.tenantId, event);
          return;
        }
        if (!(await financeProcedureReady(pool)))
          throw new TransientConsumerError('Tài chính cần migration trước khi nhận kết quả quy trình');
        // Bước Tài chính của quy trình: cần bảng nguồn phiếu (migration 0006) trước khi tạo phiếu.
        if (event.type === 'procedure.step.finance_voucher_requested' && !(await financeVoucherSourcesReady(pool)))
          throw new TransientConsumerError('Tài chính cần migration trước khi nhận yêu cầu tạo phiếu từ quy trình');
        await receiveFinanceProcedureEvent(pool, event.tenantId, event);
      },
      { mode: 'shared' },
    );
    if (!outcome.executed && outcome.reason === 'busy')
      throw new TransientConsumerError(`Tenant ${event.tenantId} đang bận (khóa exclusive)`);
  })
  .catch((error) =>
    console.error(
      'Finance consumer requires restart:',
      error instanceof Error ? error.message : 'Connection failed',
    ),
  );
void hrmConsumer
  .start(async (event) => {
    const fromWorkspace =
      (HRM_WORKSPACE_EVENT_BINDINGS as readonly string[]).includes(event.type) ||
      event.type === HRM_WORKSPACE_REVERSAL_BINDING;
    const fleetBooking = isFleetBookingInboundEvent(event.type);
    const sourceType = (event.payload as { sourceType?: string })?.sourceType;
    const secondment = sourceType === SECONDMENT_SOURCE_TYPE;
    if (!fromWorkspace && !fleetBooking && !secondment && sourceType !== 'hrm_request') return;
    // Sự kiện mở lại chỉ dùng cho lệnh điều động.
    if (event.type === 'procedure.instance.reopened' && !secondment) return;
    const database = await activeTenantDatabase(event.tenantId);
    if (!database) return;
    if (!(await hrmEnabled(event.tenantId)))
      throw new TransientConsumerError('HRM entitlement chưa hoạt động');
    const outcome = await withActiveTenant(
      platformPool,
      event.tenantId,
      async () => {
        const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
        if (!(await hrmReady(pool)))
          throw new TransientConsumerError(
            'HRM cần migration trước khi nhận callback',
          );
        if (secondment) await handleSecondmentProcedureEvent(pool, event.tenantId, event, defaultSecondmentDeps());
        else if (fleetBooking) await receiveFleetBookingEvent(pool, event.tenantId, event);
        else if (event.type === HRM_WORKSPACE_REVERSAL_BINDING)
          await receiveWorkspaceReversalRequest(pool, event.tenantId, event);
        else if (fromWorkspace)
          await receiveWorkspaceProjectRequestEvent(pool, event.tenantId, event);
        else if (event.type === 'procedure.instance.step_changed')
          await receiveHrmProcedureStep(pool, event.tenantId, event);
        else if (event.type === 'procedure.instance.reversed')
          await receiveHrmProcedureReversal(pool, event.tenantId, event);
        else await receiveHrmProcedureResult(pool, event.tenantId, event);
      },
      { mode: 'shared' },
    );
    if (!outcome.executed && outcome.reason === 'busy')
      throw new TransientConsumerError(
        `Tenant ${event.tenantId} đang bận (khóa exclusive)`,
      );
  })
  .catch((error) =>
    console.error(
      'HRM consumer requires restart:',
      error instanceof Error ? error.message : 'Connection failed',
    ),
  );
/** Đơn từ gắn dự án (HRM gửi): Workspace tự kiểm và cấp mã DT trong một transaction. */
async function handleProjectRequestEvent(event: IntegrationEventEnvelope) {
  const database = await activeTenantDatabase(event.tenantId);
  if (!database) return;
  if (!(await moduleEnabled(event.tenantId, 'workspace')))
    throw new TransientConsumerError('Workspace entitlement chưa hoạt động');
  const outcome = await withActiveTenant(
    platformPool,
    event.tenantId,
    async () => {
      const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
      if (!(await projectRequestsReady(pool)))
        throw new TransientConsumerError('Workspace cần migration trước khi nhận đơn từ');
      await receiveWorkspaceIntegrationEvent(pool, event.tenantId, event);
    },
    { mode: 'shared' },
  );
  if (!outcome.executed && outcome.reason === 'busy')
    throw new TransientConsumerError(`Tenant ${event.tenantId} đang bận (khóa exclusive)`);
}

const provisioning = new TenantProvisioningProcessor(
  process.env.PLATFORM_DATABASE_URL ??
    'postgresql://platform:platform@localhost:55432/platform',
  tenantModuleMigrations,
  TENANT_CORE_MIGRATIONS,
);
let running = false;

interface TenantDatabaseRow {
  readonly tenant_id: string;
  readonly database_name: string;
  readonly host: string;
  readonly port: number;
  readonly secret_ref: string;
  readonly ssl: boolean;
  readonly config_version: number;
}

function toTenantDatabaseReference(
  row: TenantDatabaseRow,
): TenantDatabaseReference {
  return {
    tenantId: row.tenant_id,
    databaseName: row.database_name,
    host: row.host,
    port: row.port,
    secretRef: row.secret_ref,
    ssl: row.ssl,
    configVersion: row.config_version,
  };
}

async function activeTenantDatabase(
  tenantId: string,
): Promise<TenantDatabaseReference | null> {
  const result = await platformPool.query<TenantDatabaseRow>(
    `SELECT d.tenant_id, d.database_name, d.host, d.port, d.secret_ref, d.ssl, d.config_version
       FROM tenancy_schema.tenant_db_configs d
       JOIN tenancy_schema.tenants t ON t.id = d.tenant_id
      WHERE d.tenant_id = $1 AND d.status = 'active' AND t.status = 'active'`,
    [tenantId],
  );
  return result.rows[0] ? toTenantDatabaseReference(result.rows[0]) : null;
}

async function activeTenantDatabases(): Promise<
  readonly TenantDatabaseReference[]
> {
  const result = await platformPool.query<TenantDatabaseRow>(
    `SELECT d.tenant_id, d.database_name, d.host, d.port, d.secret_ref, d.ssl, d.config_version
       FROM tenancy_schema.tenant_db_configs d
       JOIN tenancy_schema.tenants t ON t.id = d.tenant_id
      WHERE d.status = 'active' AND t.status = 'active'`,
  );
  return result.rows.map(toTenantDatabaseReference);
}

async function processPendingDeletions(): Promise<void> {
  const table = await platformPool.query<{ relation: string | null }>(
    `SELECT to_regclass('integration_schema.tenant_deletion_jobs')::text AS relation`,
  );
  if (!table.rows[0]?.relation) {
    console.warn(
      'Tenant deletion migration is not installed; skipping deletion jobs until migrator completes.',
    );
    return;
  }
  await deletion.processPending();
}

// Tenant đã có bảng outbox (chỉ hỏi một lần; vòng relay nhanh gọi hàm này nhiều lần mỗi giây).
const outboxTableReady = new Set<string>();

async function flushTenantOutbox(
  database: TenantDatabaseReference,
): Promise<void> {
  const pool = await relayPools.forTenant(database);
  if (!outboxTableReady.has(database.tenantId)) {
    const exists = await pool.query<{ exists: string | null }>(
      `SELECT to_regclass('integration_schema.outbox_events')::text AS exists`,
    );
    if (!exists.rows[0]?.exists) return;
    outboxTableReady.add(database.tenantId);
  }
  try {
    // Lô 200 và phát liên tục tới khi hết sự kiện chờ (tối đa ~0,8 giây mỗi tick): một lô 50 mỗi giây là trần 50 sự kiện/giây.
    await new TransactionalOutboxRelay(pool, publisher, OUTBOX_BATCH_SIZE, undefined, database.tenantId).flushUntilDrained(OUTBOX_DRAIN_BUDGET_MS);
  } finally {
    await reportOutboxHealth(database.tenantId, pool);
  }
}

// Chỉ log khi thông điệp cảnh báo thay đổi (không spam mỗi tick), và log khi hồi phục.
const lastOutboxWarning = new Map<string, string>();
const OUTBOX_HEALTH_INTERVAL_MS = 30_000;
const lastOutboxCheck = new Map<string, number>();
async function reportOutboxHealth(tenantId: string, pool: any): Promise<void> {
  const now = Date.now();
  if (now - (lastOutboxCheck.get(tenantId) ?? 0) < OUTBOX_HEALTH_INTERVAL_MS) return;
  lastOutboxCheck.set(tenantId, now);
  try {
    const warning = outboxHealthWarning(await outboxHealth(pool)) ?? '';
    if (warning === (lastOutboxWarning.get(tenantId) ?? '')) return;
    if (warning) {
      lastOutboxWarning.set(tenantId, warning);
      console.warn(`[outbox] Tenant ${tenantId}: ${warning}`);
    } else {
      lastOutboxWarning.delete(tenantId);
      console.info(`[outbox] Tenant ${tenantId}: outbox đã bình thường.`);
    }
  } catch (error) {
    console.error('[outbox] Không đọc được sức khỏe outbox:', error instanceof Error ? error.message : error);
  }
}

// Chạy bên trong withActiveTenant (khóa SHARED) của tick. Tạo hồ sơ quy trình còn thiếu, đối soát hồ sơ đang chạy và áp lại kết quả kẹt.
async function processFinanceJobs(database: TenantDatabaseReference) {
  if (!(await moduleEnabled(database.tenantId, 'finance'))) return;
  const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
  if (!(await financeProcedureReady(pool))) return;
  await processFinanceProcedureSync(pool, database.tenantId);
}

const SOCIAL_SCHEDULE_INTERVAL_MS = 60_000;
const SOCIAL_CLEANUP_INTERVAL_MS = 15 * 60_000;
const SOCIAL_VIDEO_SWEEP_INTERVAL_MS = 5 * 60_000;
const socialLastRun = new Map<string, { schedule: number; cleanup: number; videoSweep: number }>();

/**
 * Việc định kỳ của Mạng nội bộ, chạy trong withActiveTenant (khóa SHARED) của tick: đăng bài hẹn giờ
 * đến hạn mỗi 60 giây, dọn tệp mồ côi mỗi 15 phút và quét video kẹt (báo lỗi video quá hạn chờ, xếp lại hàng)
 * mỗi 5 phút, cho từng tenant đã bật phân hệ social.
 * Mốc chạy giữ trong bộ nhớ: khởi động lại worker thì chạy lại ngay (an toàn vì cả ba việc đều idempotent).
 */
async function processSocialJobs(database: TenantDatabaseReference) {
  const tenantId = database.tenantId;
  const now = Date.now();
  const last = socialLastRun.get(tenantId) ?? { schedule: 0, cleanup: 0, videoSweep: 0 };
  const dueSchedule = now - last.schedule >= SOCIAL_SCHEDULE_INTERVAL_MS;
  const dueCleanup = now - last.cleanup >= SOCIAL_CLEANUP_INTERVAL_MS;
  const dueVideoSweep = now - last.videoSweep >= SOCIAL_VIDEO_SWEEP_INTERVAL_MS;
  if (!dueSchedule && !dueCleanup && !dueVideoSweep) return;
  if (!(await moduleEnabled(tenantId, 'social'))) return;
  moduleDatabases.register(database);
  if (!(await socialJobs.ready(tenantId))) return;
  // Đặt mốc trước khi chạy để một lần lỗi không làm tick 1 giây gọi lại liên tục.
  socialLastRun.set(tenantId, {
    schedule: dueSchedule ? now : last.schedule,
    cleanup: dueCleanup ? now : last.cleanup,
    videoSweep: dueVideoSweep ? now : last.videoSweep,
  });
  if (dueSchedule) {
    const result = await socialJobs.publishDueScheduled(tenantId);
    for (const failure of result.failures)
      console.error(`[social] Tenant ${tenantId}: không đăng được bài hẹn giờ ${failure.postId}: ${failure.message}`);
  }
  if (dueCleanup) await socialJobs.cleanupOrphans(tenantId);
  if (dueVideoSweep) await socialJobs.sweepVideos(tenantId);
}

/**
 * Việc định kỳ của Bán hàng, chạy trong withActiveTenant (khóa SHARED) của tick, chỉ cho tenant đã bật phân hệ crm
 * và đã chạy migration nền: hết hạn báo giá, tạo phiên Quy trình cho báo giá chờ duyệt. Module tự giãn nhịp.
 */
async function processCrmJobs(database: TenantDatabaseReference) {
  if (!(await moduleEnabled(database.tenantId, 'crm'))) return;
  moduleDatabases.register(database);
  if (!(await crmJobs.ready(database.tenantId))) return;
  await crmJobs.run(database.tenantId);
}

const INVENTORY_RESERVATION_EXPIRY_INTERVAL_MS = 60_000;
const inventoryLastRun = new Map<string, number>();

/**
 * Việc định kỳ của Kho, chạy trong withActiveTenant (khóa SHARED) của tick: nhả giữ hàng hết hạn mỗi 60 giây cho
 * từng tenant đã bật phân hệ inventory và đã chạy migration 0012. Mốc chạy giữ trong bộ nhớ như Mạng nội bộ; chạy
 * lại an toàn vì giữ hàng đã EXPIRED không còn khớp điều kiện nhả.
 */
async function processInventoryJobs(database: TenantDatabaseReference) {
  const tenantId = database.tenantId;
  const now = Date.now();
  if (now - (inventoryLastRun.get(tenantId) ?? 0) < INVENTORY_RESERVATION_EXPIRY_INTERVAL_MS) return;
  if (!(await moduleEnabled(tenantId, 'inventory'))) return;
  moduleDatabases.register(database);
  if (!(await inventoryJobs.ready(tenantId))) return;
  // Đặt mốc trước khi chạy để một lần lỗi không làm tick 1 giây gọi lại liên tục.
  inventoryLastRun.set(tenantId, now);
  const expired = await inventoryJobs.expireReservations(tenantId);
  if (expired.length) console.info(`[inventory] Tenant ${tenantId}: nhả ${expired.length} giữ hàng hết hạn.`);
}

const AMIS_TICK_INTERVAL_MS = 5 * 60_000;
const amisLastTick = new Map<string, number>();

/**
 * Kết nối AMIS Kế toán (docs/amis-ke-toan.md): mỗi 5 phút gõ cửa `inventory-api` cho từng tenant đã bật phân hệ Kho. Worker không gọi
 * MISA, không giữ khoá hay mã bí mật: inventory-api tự xét tính năng `feature.amis_accounting`, chu kỳ của công ty, rồi chạy nền và
 * trả ngay. Công ty không bật thì inventory-api trả `skipped` mà không đọc gì.
 */
async function processAmisTick(database: TenantDatabaseReference) {
  const tenantId = database.tenantId;
  const root = process.env.INVENTORY_API_URL;
  const token = process.env.INTERNAL_SERVICE_TOKEN;
  if (!root || !token) return;
  const now = Date.now();
  if (now - (amisLastTick.get(tenantId) ?? 0) < AMIS_TICK_INTERVAL_MS) return;
  amisLastTick.set(tenantId, now);
  if (!(await moduleEnabled(tenantId, 'inventory'))) return;
  try {
    const response = await fetch(`${root.replace(/\/+$/, '')}/v1/internal/amis/tick`, {
      method: 'POST',
      headers: { 'x-service-token': token, 'x-tenant-id': tenantId },
      signal: AbortSignal.timeout(5_000),
    });
    // 404: inventory-api bản cũ chưa có route; bỏ qua êm.
    if (!response.ok && response.status !== 404) console.warn(`[amis] Tenant ${tenantId}: tick trả ${response.status}.`);
  } catch {
    // inventory-api chưa sẵn sàng: lần sau thử lại.
  }
}

const MAINTENANCE_SCHEDULER_INTERVAL_MS = 60_000;
const maintenanceLastRun = new Map<string, number>();

/**
 * Việc định kỳ của Bảo trì: sinh phiếu đến hạn và gửi lại phiếu kẹt sang Quy trình, mỗi 60 giây cho từng tenant đã bật
 * phân hệ. Trước đây chỉ bộ hẹn giờ trong maintenance-api làm việc này và chỉ cho tenant đã có người gọi API từ lúc
 * khởi động, nên tenant vắng người dùng không bao giờ sinh phiếu. Chạy song song với bộ hẹn giờ cũ vẫn an toàn:
 * sinh phiếu có khoá advisory, gửi Quy trình có idempotencyKey.
 */
async function processMaintenanceJobs(database: TenantDatabaseReference) {
  const tenantId = database.tenantId;
  const now = Date.now();
  if (now - (maintenanceLastRun.get(tenantId) ?? 0) < MAINTENANCE_SCHEDULER_INTERVAL_MS) return;
  if (!(await moduleEnabled(tenantId, 'maintenance'))) return;
  moduleDatabases.register(database);
  if (!(await maintenanceJobs.ready(tenantId))) return;
  // Đặt mốc trước khi chạy để một lần lỗi không làm tick 1 giây gọi lại liên tục.
  maintenanceLastRun.set(tenantId, now);
  const { generated, recovered } = await maintenanceJobs.run(tenantId);
  if (generated || recovered) {
    console.info(`[maintenance] Tenant ${tenantId}: sinh ${generated} phiếu, gửi lại ${recovered} phiếu kẹt.`);
  }
}

const CALENDAR_REMINDER_INTERVAL_MS = 60_000;
const calendarLastRun = new Map<string, number>();

/**
 * Nhắc trước giờ họp của Lịch biểu (tính năng core, mọi tenant, không cần bật phân hệ): mỗi 60 giây quét lịch sắp diễn ra
 * và ghi `core.calendar-event.reminder` vào outbox; `flushTenantOutbox` ở tick sau phát lên RabbitMQ. Chống nhắc trùng nằm
 * trong `sweepCalendarReminders` (đánh dấu theo lịch, lần lặp, người, số phút) nên chạy lại hay chạy nhiều worker đều an toàn.
 * Tenant chưa chạy migration core 0020 thì bỏ qua.
 */
async function processCalendarJobs(database: TenantDatabaseReference) {
  const tenantId = database.tenantId;
  const now = Date.now();
  if (now - (calendarLastRun.get(tenantId) ?? 0) < CALENDAR_REMINDER_INTERVAL_MS) return;
  // Đặt mốc trước khi chạy để một lần lỗi không làm tick 1 giây gọi lại liên tục.
  calendarLastRun.set(tenantId, now);
  const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
  if (!(await calendarReminderReady(pool))) return;
  const result = await sweepCalendarReminders(pool, tenantId, new Date(now));
  if (result.reminders) console.info(`[calendar] Tenant ${tenantId}: phát ${result.reminders} nhắc lịch.`);
}

const MAIL_WATCH_INTERVAL_MS = Number(process.env.MAIL_WATCH_INTERVAL_SECONDS ?? 120) * 1000;
const mailLastRun = new Map<string, number>();
const mailInFlight = new Set<string>();

/**
 * Báo thư mới của Mail (core): mỗi 2 phút (MAIL_WATCH_INTERVAL_SECONDS, 0 là tắt) quét hộp thư của người dùng Mail gần đây mà không đang mở
 * Mail, ghi `core.mail.received` vào outbox. Chạy NỀN (không chặn tick của tenant vì mỗi hộp thư phải nối IMAP): mỗi tenant tối đa một lượt
 * cùng lúc. Cần MAIL_SECRET_KEY như API (không có thì bỏ qua); tenant chưa chạy migration core 0057 hoặc chưa cấu hình máy chủ thì bỏ qua.
 */
async function processMailJobs(database: TenantDatabaseReference) {
  const tenantId = database.tenantId;
  if (!(MAIL_WATCH_INTERVAL_MS > 0) || !process.env.MAIL_SECRET_KEY) return;
  const now = Date.now();
  if (mailInFlight.has(tenantId) || now - (mailLastRun.get(tenantId) ?? 0) < MAIL_WATCH_INTERVAL_MS) return;
  mailLastRun.set(tenantId, now);
  const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
  if (!(await mailWatchReady(pool))) return;
  mailInFlight.add(tenantId);
  void sweepMail(pool as unknown as WatcherPool, tenantId)
    .then((result) => {
      if (result.notified) console.info(`[mail] Tenant ${tenantId}: báo ${result.notified} hộp thư có thư mới.`);
    })
    .catch((error: unknown) => console.warn(`[mail] Tenant ${tenantId}: quét thư mới lỗi.`, error instanceof Error ? error.message : error))
    .finally(() => mailInFlight.delete(tenantId));
}

const mailScheduledLastRun = new Map<string, number>();
const mailScheduledInFlight = new Set<string>();

/** Gửi thư hẹn giờ của Mail đúng giờ (mỗi 30 giây, chạy nền, mỗi tenant một lượt cùng lúc). Cần MAIL_SECRET_KEY; tenant chưa chạy migration core 0057 thì bỏ qua. */
async function processMailScheduledJobs(database: TenantDatabaseReference) {
  const tenantId = database.tenantId;
  if (!process.env.MAIL_SECRET_KEY) return;
  const now = Date.now();
  if (mailScheduledInFlight.has(tenantId) || now - (mailScheduledLastRun.get(tenantId) ?? 0) < 30_000) return;
  mailScheduledLastRun.set(tenantId, now);
  const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
  if (!(await mailScheduledReady(pool as unknown as WatcherPool))) return;
  mailScheduledInFlight.add(tenantId);
  void sweepScheduled(pool as unknown as WatcherPool)
    .then((result) => {
      if (result.sent || result.failed) console.info(`[mail] Tenant ${tenantId}: gửi ${result.sent} thư hẹn giờ, lỗi ${result.failed}.`);
    })
    .catch((error: unknown) => console.warn(`[mail] Tenant ${tenantId}: gửi thư hẹn giờ lỗi.`, error instanceof Error ? error.message : error))
    .finally(() => mailScheduledInFlight.delete(tenantId));
}

const CHAT_REMINDER_INTERVAL_MS = 30_000;
const chatReminderLastRun = new Map<string, number>();

/**
 * Nhắc hẹn trong chat nội bộ (core, mọi tenant): mỗi 30 giây quét các nhắc đã đến giờ và ghi `core.chat.reminder.due`
 * vào outbox; `flushTenantOutbox` ở tick sau phát lên RabbitMQ. Chống gửi trùng nằm trong `sweepChatReminders`
 * (khoá dòng và đánh dấu `fired_at` cùng giao dịch) nên chạy lại hay chạy nhiều worker đều an toàn. Tenant chưa chạy
 * migration core 0025 thì bỏ qua.
 */
async function processChatReminderJobs(database: TenantDatabaseReference) {
  const tenantId = database.tenantId;
  const now = Date.now();
  if (now - (chatReminderLastRun.get(tenantId) ?? 0) < CHAT_REMINDER_INTERVAL_MS) return;
  // Đặt mốc trước khi chạy để một lần lỗi không làm tick 1 giây gọi lại liên tục.
  chatReminderLastRun.set(tenantId, now);
  const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
  if (!(await chatReminderReady(pool))) return;
  const result = await sweepChatReminders(pool, tenantId, new Date(now));
  if (result.reminders) console.info(`[chat] Tenant ${tenantId}: phát ${result.reminders} nhắc hẹn chat.`);
}

const connectMeetingReminderLastRun = new Map<string, number>();

/**
 * Nhắc trước giờ họp online với khách (ERP Connect, W6): cùng nhịp 30 giây với nhắc hẹn chat. Chống gửi trùng nằm trong `sweepConnectMeetingReminders` (khoá dòng,
 * `reminded_at` cùng giao dịch). Tenant chưa chạy migration core 0078 thì bỏ qua.
 */
async function processConnectMeetingJobs(database: TenantDatabaseReference) {
  const tenantId = database.tenantId;
  const now = Date.now();
  if (now - (connectMeetingReminderLastRun.get(tenantId) ?? 0) < CHAT_REMINDER_INTERVAL_MS) return;
  connectMeetingReminderLastRun.set(tenantId, now);
  const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
  if (!(await connectMeetingsReady(pool))) return;
  const result = await sweepConnectMeetingReminders(pool, tenantId, new Date(now));
  if (result.reminders) console.info(`[connect] Tenant ${tenantId}: nhắc ${result.reminders} cuộc họp online với khách.`);
}

const connectReminderLastRun = new Map<string, number>();

/**
 * Nhắc hẹn trong CHAT VỚI KHÁCH (ERP Connect, core 0087): cùng nhịp 30 giây với nhắc hẹn chat nội bộ. Nhân viên nhận `connect.staff.notice` (chuông,
 * đẩy, trợ lý), khách nhận `connect.notice` (hàng đợi `connect.push.v1`). Chống gửi trùng nằm trong `sweepConnectReminders` (khoá dòng, `fired_at` cùng
 * giao dịch). Tenant chưa chạy migration core 0087 thì bỏ qua.
 */
async function processConnectReminderJobs(database: TenantDatabaseReference) {
  const tenantId = database.tenantId;
  const now = Date.now();
  if (now - (connectReminderLastRun.get(tenantId) ?? 0) < CHAT_REMINDER_INTERVAL_MS) return;
  connectReminderLastRun.set(tenantId, now);
  const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
  if (!(await connectRemindersReady(pool))) return;
  const result = await sweepConnectReminders(pool, tenantId, new Date(now));
  if (result.reminders) console.info(`[connect] Tenant ${tenantId}: phát ${result.reminders} nhắc hẹn chat với khách.`);
}

const workspaceChatReminderLastRun = new Map<string, number>();

/**
 * Nhắc hẹn trong trao đổi của công việc và trao đổi chung của dự án (Workspace): cùng nhịp 30 giây với nhắc hẹn chat nội bộ, ghi
 * `workspace.chat.reminder.due` vào outbox. Chống gửi trùng nằm trong `sweepWorkspaceChatReminders`. Tenant chưa chạy migration
 * workspace 0047 (hoặc chưa bật Workspace) thì bỏ qua.
 */
async function processWorkspaceChatReminderJobs(database: TenantDatabaseReference) {
  const tenantId = database.tenantId;
  const now = Date.now();
  if (now - (workspaceChatReminderLastRun.get(tenantId) ?? 0) < CHAT_REMINDER_INTERVAL_MS) return;
  // Đặt mốc trước khi chạy để một lần lỗi không làm tick 1 giây gọi lại liên tục.
  workspaceChatReminderLastRun.set(tenantId, now);
  const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
  if (!(await workspaceChatReminderReady(pool))) return;
  const result = await sweepWorkspaceChatReminders(pool, tenantId, new Date(now));
  if (result.reminders) console.info(`[workspace] Tenant ${tenantId}: phát ${result.reminders} nhắc hẹn trao đổi.`);
}

const CONNECT_EVENT_REMINDER_INTERVAL_MS = 60_000;
const connectEventReminderLastRun = new Map<string, number>();

/**
 * Nhắc SỰ KIỆN NHÓM của ERP Connect (core, mọi tenant; phần W3): mỗi phút quét các mốc nhắc đã đến giờ, ghi `connect.notice` (khách: hàng đợi
 * `connect.push.v1` đẩy app/web) và `connect.staff.notice` (nhân viên: chuông). Chống gửi trùng nằm trong `sweepConnectGroupEventReminders`
 * (khoá dòng + `group_event_reminders_sent` cùng giao dịch). Tenant chưa chạy migration core 0075 thì bỏ qua.
 */
async function processConnectEventReminderJobs(database: TenantDatabaseReference) {
  const tenantId = database.tenantId;
  const now = Date.now();
  if (now - (connectEventReminderLastRun.get(tenantId) ?? 0) < CONNECT_EVENT_REMINDER_INTERVAL_MS) return;
  connectEventReminderLastRun.set(tenantId, now);
  const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
  if (!(await connectGroupEventsReady(pool))) return;
  const result = await sweepConnectGroupEventReminders(pool, tenantId, new Date(now));
  if (result.reminders) console.info(`[connect] Tenant ${tenantId}: phát ${result.reminders} nhắc sự kiện nhóm.`);
}

/** Một lần withActiveTenant (khóa SHARED) cho mỗi tenant mỗi tick: outbox rồi HRM, Finance, Social, CRM và Inventory jobs, tuần tự. */
async function processTenantTick(
  database: TenantDatabaseReference,
): Promise<void> {
  const outcome = await withActiveTenant(
    platformPool,
    database.tenantId,
    async () => {
      const errors: unknown[] = [];
      for (const step of [flushTenantOutbox, processHrmJobs, processFinanceJobs, processSocialJobs, processCrmJobs, processInventoryJobs, processAmisTick, processMaintenanceJobs, processCalendarJobs, processMailJobs, processMailScheduledJobs, processChatReminderJobs, processWorkspaceChatReminderJobs, processConnectMeetingJobs, processConnectEventReminderJobs, processConnectReminderJobs]) {
        try {
          await step(database);
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) throw errors[0];
    },
    { mode: 'shared' },
  );
  if (!outcome.executed && outcome.reason === 'busy')
    console.warn(
      `Tenant ${database.tenantId} đang bận (provisioning/migration/xóa); bỏ qua tick này.`,
    );
}

async function handleMaintenanceEvent(event: IntegrationEventEnvelope) {
  // A deletion may own the lifecycle lock: acknowledge closed tenants directly,
  // instead of requeueing their messages while the deletion drains the broker.
  if (!(await activeTenantDatabase(event.tenantId))) return;
  const outcome = await withActiveTenant(
    platformPool,
    event.tenantId,
    async () => {
      const database = await activeTenantDatabase(event.tenantId);
      if (!database) return;
      const pool = await tenantPools.forTenant(database);
      const exists = await pool.query<{ exists: string | null }>(
        `SELECT to_regclass('maintenance_schema.schedules')::text AS exists`,
      );
      if (!exists.rows[0]?.exists) {
        // Sự kiện thanh lý/khôi phục thiết bị của tenant ĐÃ BẬT Bảo trì mà bảng lịch chưa có (worker chạy trước migration):
        // không ack mất, thử lại; hết lượt thì vào DLQ để phát lại. Tenant không dùng Bảo trì thì không có lịch nào để dừng.
        if (
          maintenanceAssetEventAffectsSchedules(event.type, event.payload) &&
          (await moduleEnabled(event.tenantId, 'maintenance'))
        ) {
          throw new TransientConsumerError(
            `Tenant ${event.tenantId} chưa có bảng lịch của Bảo trì để nhận ${event.type}`,
          );
        }
        return;
      }
      const inbox = new IdempotentInbox(pool, 'maintenance.integrations.v1');
      await inbox.process(event, async () => {
        const payload = event.payload as Record<string, unknown>;
        if (event.type === 'procedure.definition.published') {
          await pool.query(
            `INSERT INTO maintenance_schema.procedure_catalog
        (definition_id,code,name,version_number,status,synchronized_at)
        VALUES ($1,$2,$3,$4,'published',now()) ON CONFLICT (definition_id)
        DO UPDATE SET code=EXCLUDED.code,name=EXCLUDED.name,version_number=EXCLUDED.version_number,status='published',synchronized_at=now()`,
            [
              payload.definitionId,
              payload.code,
              payload.name,
              payload.versionNumber,
            ],
          );
        } else if (event.type === 'procedure.definition.archived') {
          await pool.query(
            `UPDATE maintenance_schema.procedure_catalog SET status='archived',synchronized_at=now() WHERE definition_id=$1`,
            [payload.definitionId],
          );
          await pool.query(
            `UPDATE maintenance_schema.schedules SET status='paused',paused_reason='PROCEDURE_DEFINITION_UNAVAILABLE',updated_at=now() WHERE procedure_definition_id=$1 AND status='active'`,
            [payload.definitionId],
          );
        } else if (isMaintenanceProcedureEvent(event.type)) {
          // Chỉ xử lý hồ sơ gắn với phiếu bảo trì (sourceType 'maintenance_occurrence'); còn lại bỏ qua.
          const outcome = await applyMaintenanceProcedureEvent(pool, event.tenantId, event.type, payload);
          if (outcome === 'not_ready')
            throw new TransientConsumerError(
              `Tenant ${event.tenantId} chưa chạy migration 0012 của Bảo trì`,
            );
        } else if (isMaintenanceAssetEvent(event.type)) {
          // Thanh lý thiết bị: tạm dừng lịch (lý do ASSET_DISPOSED). Khôi phục: không tự bật lại lịch, chỉ đổi lý do.
          const outcome = await applyMaintenanceAssetEvent(pool, event.type, payload);
          if (outcome !== 'ignored')
            console.info(
              `[maintenance] Tenant ${event.tenantId}: thiết bị ${String(payload.assetCode)} ${String(payload.previousStatus)} -> ${String(payload.status)} (${outcome}).`,
            );
        } else if (
          event.type === 'platform.entitlement.changed' &&
          payload.moduleKey === 'procedure-engine'
        ) {
          if (payload.enabled === false) {
            await pool.query(
              `UPDATE maintenance_schema.schedules SET status='paused',paused_reason='PROCEDURE_ENTITLEMENT_DISABLED',updated_at=now() WHERE procedure_definition_id IS NOT NULL AND status='active'`,
            );
          } else {
            await pool.query(`UPDATE maintenance_schema.schedules s SET status='active',paused_reason=NULL,updated_at=now()
          FROM maintenance_schema.procedure_catalog p WHERE s.procedure_definition_id=p.definition_id
          AND p.status='published' AND s.status='paused' AND s.paused_reason='PROCEDURE_ENTITLEMENT_DISABLED'`);
            await pool.query(`UPDATE maintenance_schema.schedules s SET paused_reason='PROCEDURE_DEFINITION_UNAVAILABLE',updated_at=now()
          WHERE s.status='paused' AND s.paused_reason='PROCEDURE_ENTITLEMENT_DISABLED'
          AND NOT EXISTS (SELECT 1 FROM maintenance_schema.procedure_catalog p WHERE p.definition_id=s.procedure_definition_id AND p.status='published')`);
          }
        } else if ((FLEET_BOOKING_RESULT_EVENTS as readonly string[]).includes(event.type)) {
          // HRM trả lời yêu cầu đặt xe của phiếu sự cố. Kết quả cho công việc, lịch họp (Workspace) bị bỏ qua.
          const sourceId = String(payload.sourceId ?? '');
          const table = await pool.query<{ relation: string | null }>(
            `SELECT to_regclass('maintenance_schema.fleet_transports')::text AS relation`,
          );
          if (payload.sourceType === 'INCIDENT' && /^[0-9a-f-]{36}$/i.test(sourceId) && table.rows[0]?.relation) {
            const confirmed = event.type === HRM_FLEET_BOOKING_CONFIRMED;
            // Chỉ cập nhật khi người dùng vẫn đang chọn xe công ty; đã đổi sang phương tiện ngoài hay bỏ thì bỏ qua.
            await pool.query(
              `UPDATE maintenance_schema.fleet_transports SET status=$2,status_reason=$3,updated_at=now()
                WHERE source_type='INCIDENT' AND source_id=$1 AND mode='COMPANY_VEHICLE'`,
              [
                sourceId,
                confirmed ? 'CONFIRMED' : 'CONFLICT',
                confirmed
                  ? null
                  : String(payload.reason ?? 'Xe đã có người đặt trước.').slice(0, 1000),
              ],
            );
          }
        }
      });
    },
    { mode: 'shared' },
  );
  if (!outcome.executed && outcome.reason === 'busy')
    throw new TransientConsumerError(
      `Tenant ${event.tenantId} đang bận (khóa exclusive)`,
    );
}

void consumer.start(handleMaintenanceEvent).catch((error) => {
  console.error(
    'Maintenance consumer will require process restart:',
    error instanceof Error ? error.message : error,
  );
});

// Báo "có bản app mới" (docs/mobile-app-version.md): tự phát hiện bản mới trên App Store / Google Play (nếu bật ở Super admin) và gửi FCM
// tới thiết bị còn bản cũ ở mọi tenant. Nhịp riêng, không chặn tick 1 giây; gửi tuần tự từng tenant dưới khoá SHARED của vòng đời tenant.
const APP_RELEASE_INTERVAL_MS = Number(process.env.WORKER_APP_RELEASE_INTERVAL_MS ?? 30_000);
const appRelease = new AppReleaseJob(new PgAppReleaseStore(platformPool), firebaseAdminSender(), {
  list: async () => activeTenantDatabases(),
  withPool: async (tenantId, work) => {
    const database = await activeTenantDatabase(tenantId);
    if (!database) return { executed: false };
    const outcome = await withActiveTenant(
      platformPool,
      tenantId,
      async () => work((await tenantPools.forTenant(database)) as unknown as Pool),
      { mode: 'shared' },
    );
    return outcome.executed ? { executed: true, value: outcome.value } : { executed: false };
  },
}, { secrets: AppReleaseSecrets.fromEnv() });
let appReleaseRunning = false;
const appReleaseTimer = APP_RELEASE_INTERVAL_MS > 0
  ? setInterval(() => {
      if (appReleaseRunning) return;
      appReleaseRunning = true;
      void appRelease.runOnce().finally(() => {
        appReleaseRunning = false;
      });
    }, APP_RELEASE_INTERVAL_MS)
  : undefined;

// Mã hoá tin nhắn khi lưu (docs/ma-hoa-tin-nhan.md): job chuyển dữ liệu cũ / xoay khoá / giải mã ngược theo `CHAT_ENCRYPTION_JOB`
// (encrypt | rotate | decrypt; không đặt = không chạy). Mỗi nhịp mỗi tenant làm một phần (giới hạn thời gian), tuần tự từng tenant dưới khoá
// SHARED của vòng đời tenant; dừng giữa chừng (đổi biến, khởi động lại) thì lần sau chạy tiếp từ con trỏ đã lưu.
const MESSAGE_ENCRYPTION_JOB = messageEncryptionJobFromEnv(process.env);
/** Mọi bảng/cột có nội dung được mã hoá, theo phân hệ (mỗi phân hệ khai báo đích của mình). */
const MESSAGE_ENCRYPTION_ALL_TARGETS: readonly MessageEncryptionTarget[] = [
  ...MESSAGE_ENCRYPTION_TARGETS,
  ...WORKSPACE_MESSAGE_ENCRYPTION_TARGETS,
  ...NOTIFICATION_MESSAGE_ENCRYPTION_TARGETS,
];
const MESSAGE_ENCRYPTION_INTERVAL_MS = Number(process.env.CHAT_ENCRYPTION_JOB_INTERVAL_MS ?? 10_000);
const messageEncryptionDone = new Set<string>();
let messageEncryptionRunning = false;
async function runMessageEncryptionTick(): Promise<void> {
  if (!MESSAGE_ENCRYPTION_JOB) return;
  for (const database of await activeTenantDatabases()) {
    if (messageEncryptionDone.has(database.tenantId)) continue;
    const outcome = await withActiveTenant(
      platformPool,
      database.tenantId,
      async () => runMessageEncryptionJob((await tenantPools.forTenant(database)) as unknown as Pool, { ...MESSAGE_ENCRYPTION_JOB, targets: MESSAGE_ENCRYPTION_ALL_TARGETS, budgetMs: 4_000 }),
      { mode: 'shared' },
    ).catch((error: unknown) => {
      console.warn(`[ma-hoa-tin] Tenant ${database.tenantId}: job lỗi, thử lại ở nhịp sau.`, error instanceof Error ? error.message : error);
      return null;
    });
    const result = outcome && outcome.executed ? outcome.value : null;
    if (!result) continue;
    if (result.createdVersion) console.info(`[ma-hoa-tin] Tenant ${database.tenantId}: tạo khoá dữ liệu phiên bản ${result.createdVersion}.`);
    if (result.rewrapped) console.info(`[ma-hoa-tin] Tenant ${database.tenantId}: bọc lại ${result.rewrapped} khoá dữ liệu bằng khoá chủ hiện hành.`);
    if (result.rowsChanged) console.info(`[ma-hoa-tin] Tenant ${database.tenantId}: ${MESSAGE_ENCRYPTION_JOB.mode} ${result.rowsChanged} dòng.`);
    if (result.state === 'skipped') {
      console.warn(`[ma-hoa-tin] Tenant ${database.tenantId}: bỏ qua (${result.reason ?? ''}).`);
      messageEncryptionDone.add(database.tenantId);
    } else if (result.state === 'done') {
      console.info(`[ma-hoa-tin] Tenant ${database.tenantId}: xong (${MESSAGE_ENCRYPTION_JOB.mode}).`);
      messageEncryptionDone.add(database.tenantId);
    }
  }
}
const messageEncryptionTimer = MESSAGE_ENCRYPTION_JOB && MESSAGE_ENCRYPTION_INTERVAL_MS > 0
  ? setInterval(() => {
      if (messageEncryptionRunning) return;
      messageEncryptionRunning = true;
      void runMessageEncryptionTick()
        .catch((error: unknown) => console.warn('[ma-hoa-tin] Nhịp job lỗi.', error instanceof Error ? error.message : error))
        .finally(() => {
          messageEncryptionRunning = false;
        });
    }, MESSAGE_ENCRYPTION_INTERVAL_MS)
  : undefined;

// Dọn outbox: xoá sự kiện ĐÃ GIAO quá `OUTBOX_RETENTION_DAYS` ngày (mặc định 7; 0 = tắt), nhịp `OUTBOX_RETENTION_INTERVAL_MS` (mặc định 6 giờ).
// Sự kiện chưa giao / bị đỗ lỗi không bị xoá. Tuần tự từng tenant dưới khoá SHARED của vòng đời tenant, mỗi tenant tối đa vài giây mỗi nhịp.
const OUTBOX_RETENTION_DAYS = outboxRetentionDaysFromEnv(process.env);
const OUTBOX_RETENTION_INTERVAL_MS = Number(process.env.OUTBOX_RETENTION_INTERVAL_MS ?? 6 * 60 * 60 * 1000);
let outboxRetentionRunning = false;
async function runOutboxRetentionTick(): Promise<void> {
  for (const database of await activeTenantDatabases()) {
    const outcome = await withActiveTenant(
      platformPool,
      database.tenantId,
      async () => {
        const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
        const ready = await pool.query<{ ok: boolean }>(`SELECT to_regclass('integration_schema.outbox_events') IS NOT NULL AS ok`);
        return ready.rows[0]?.ok ? purgeDeliveredOutbox(pool, { olderThanDays: OUTBOX_RETENTION_DAYS, budgetMs: 5_000 }) : 0;
      },
      { mode: 'shared' },
    ).catch((error: unknown) => {
      console.warn(`[outbox] Tenant ${database.tenantId}: dọn sự kiện cũ lỗi, thử lại ở nhịp sau.`, error instanceof Error ? error.message : error);
      return null;
    });
    const removed = outcome && outcome.executed ? outcome.value : 0;
    if (removed) console.info(`[outbox] Tenant ${database.tenantId}: đã xoá ${removed} sự kiện đã giao quá ${OUTBOX_RETENTION_DAYS} ngày.`);
  }
}
const outboxRetentionTimer = OUTBOX_RETENTION_DAYS > 0 && OUTBOX_RETENTION_INTERVAL_MS > 0
  ? setInterval(() => {
      if (outboxRetentionRunning) return;
      outboxRetentionRunning = true;
      void runOutboxRetentionTick()
        .catch((error: unknown) => console.warn('[outbox] Nhịp dọn lỗi.', error instanceof Error ? error.message : error))
        .finally(() => {
          outboxRetentionRunning = false;
        });
    }, OUTBOX_RETENTION_INTERVAL_MS)
  : undefined;

// Nhật ký hoạt động (docs/nhat-ky-hoat-dong.md, apps/worker/src/audit-jobs.ts):
// - nhịp cảnh báo (AUDIT_ALERT_INTERVAL_MS, mặc định 5 phút): đăng nhập sai nhiều lần, thiết bị mới, xuất dữ liệu nhiều;
// - nhịp bảo trì (AUDIT_MAINTENANCE_INTERVAL_MS, mặc định 6 giờ; chạy lần đầu sau 2 phút): tạo trước phân vùng, lưu trữ/dọn theo thời hạn,
//   kiểm chuỗi tăng dần (mỗi tenant tối đa 1 lần/20 giờ), dọn nhật ký nền tảng quá hạn. Tắt cả hai: AUDIT_JOBS=off.
const AUDIT_JOBS_ON = process.env.AUDIT_JOBS?.trim().toLowerCase() !== 'off';
const AUDIT_ALERT_INTERVAL_MS = Number(process.env.AUDIT_ALERT_INTERVAL_MS ?? 5 * 60_000);
const AUDIT_MAINTENANCE_INTERVAL_MS = Number(process.env.AUDIT_MAINTENANCE_INTERVAL_MS ?? 6 * 60 * 60_000);
const auditVerifiedAt = new Map<string, number>();
let auditArchiveStorage: S3ObjectStorage | null = null;
let auditAlertRunning = false;
let auditMaintenanceRunning = false;

async function runAuditAlertTick(): Promise<void> {
  for (const database of await activeTenantDatabases()) {
    await withActiveTenant(
      platformPool,
      database.tenantId,
      async () => {
        const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
        if (!(await auditReady(pool))) return 0;
        const raised = await detectAuditAnomalies(pool, database.tenantId, await loadAuditSettings(platformPool, database.tenantId));
        if (raised) console.info(`[nhat-ky] Tenant ${database.tenantId}: phát ${raised} cảnh báo bảo mật.`);
        return raised;
      },
      { mode: 'shared' },
    ).catch((error: unknown) => console.warn(`[nhat-ky] Tenant ${database.tenantId}: nhịp cảnh báo lỗi.`, error instanceof Error ? error.message : error));
  }
}

async function runAuditMaintenanceTick(): Promise<void> {
  if (!auditArchiveStorage) {
    try {
      auditArchiveStorage = new S3ObjectStorage(tenantStorageOptions());
    } catch (error) {
      console.warn('[nhat-ky] Không dựng được kho tệp lưu trữ; tạm chỉ dọn quá hạn.', error instanceof Error ? error.message : error);
    }
  }
  for (const database of await activeTenantDatabases()) {
    await withActiveTenant(
      platformPool,
      database.tenantId,
      async () => {
        const pool = (await tenantPools.forTenant(database)) as unknown as Pool;
        if (!(await auditReady(pool))) return;
        const created = await ensureAuditPartitionsAhead(pool);
        if (created) console.info(`[nhat-ky] Tenant ${database.tenantId}: tạo ${created} phân vùng tháng.`);
        const settings = await loadAuditSettings(platformPool, database.tenantId);
        const done = await archiveAndPurgeAudit(pool, database.tenantId, settings, auditArchiveStorage);
        if (done.archived.length || done.purged.length || done.archivesDeleted.length) {
          console.info(`[nhat-ky] Tenant ${database.tenantId}: lưu trữ ${done.archived.join(', ') || '-'}; xoá quá hạn ${done.purged.join(', ') || '-'}; xoá bản lưu trữ ${done.archivesDeleted.join(', ') || '-'}.`);
        }
        const last = auditVerifiedAt.get(database.tenantId) ?? 0;
        if (Date.now() - last > 20 * 60 * 60_000) {
          const check = await verifyAuditDaily(pool, database.tenantId);
          auditVerifiedAt.set(database.tenantId, Date.now());
          if (!check.ok) console.error(`[nhat-ky] Tenant ${database.tenantId}: KIỂM CHUỖI PHÁT HIỆN SAI LỆCH — đã báo quản trị doanh nghiệp.`);
        }
      },
      { mode: 'shared' },
    ).catch((error: unknown) => console.warn(`[nhat-ky] Tenant ${database.tenantId}: nhịp bảo trì lỗi.`, error instanceof Error ? error.message : error));
  }
  try {
    const defaults = await loadAuditSettings(platformPool, '00000000-0000-0000-0000-000000000000');
    const removed = await purgePlatformAuditLogs(platformPool, defaults.retentionMonths);
    if (removed) console.info(`[nhat-ky] Đã xoá ${removed} dòng nhật ký nền tảng quá ${defaults.retentionMonths} tháng.`);
  } catch (error) {
    console.warn('[nhat-ky] Dọn nhật ký nền tảng lỗi.', error instanceof Error ? error.message : error);
  }
}

function auditTimer(intervalMs: number, run: () => Promise<void>, flag: { get: () => boolean; set: (value: boolean) => void }, name: string) {
  return AUDIT_JOBS_ON && intervalMs > 0
    ? setInterval(() => {
        if (flag.get()) return;
        flag.set(true);
        void run()
          .catch((error: unknown) => console.warn(`[nhat-ky] Nhịp ${name} lỗi.`, error instanceof Error ? error.message : error))
          .finally(() => flag.set(false));
      }, intervalMs)
    : undefined;
}
const auditAlertTimer = auditTimer(AUDIT_ALERT_INTERVAL_MS, runAuditAlertTick, { get: () => auditAlertRunning, set: (v) => { auditAlertRunning = v; } }, 'cảnh báo');
const auditMaintenanceTimer = auditTimer(AUDIT_MAINTENANCE_INTERVAL_MS, runAuditMaintenanceTick, { get: () => auditMaintenanceRunning, set: (v) => { auditMaintenanceRunning = v; } }, 'bảo trì');
const auditMaintenanceKickoff = AUDIT_JOBS_ON
  ? setTimeout(() => {
      if (auditMaintenanceRunning) return;
      auditMaintenanceRunning = true;
      void runAuditMaintenanceTick()
        .catch((error: unknown) => console.warn('[nhat-ky] Nhịp bảo trì đầu lỗi.', error instanceof Error ? error.message : error))
        .finally(() => {
          auditMaintenanceRunning = false;
        });
    }, 2 * 60_000)
  : undefined;

let relayDatabases: readonly TenantDatabaseReference[] = [];

async function tick() {
  if (running) return;
  running = true;
  try {
    await processPendingDeletions();
    await provisioning.processPending();
    const databases = await activeTenantDatabases();
    relayDatabases = databases;
    const retained = new Set(databases.map((database) => database.tenantId));
    await tenantPools.retainTenants(retained);
    await relayPools.retainTenants(retained);
    const results = await Promise.allSettled([
      platformRelay.flush(),
      ...databases.map(processTenantTick),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        console.error(
          'Worker outbox relay will retry:',
          result.reason instanceof Error
            ? result.reason.message
            : result.reason,
        );
      }
    }
  } catch (error) {
    console.error(
      'Worker tick will retry:',
      error instanceof Error ? error.message : error,
    );
  } finally {
    running = false;
  }
}

const timer = setInterval(() => {
  void tick();
}, 1_000);
void tick();

// Vòng relay outbox NHANH, độc lập với tick 1 giây (tick còn làm nhiều việc khác nên có thể dài hơn 1 giây): tin chat không phải
// chờ tới nhịp tick kế tiếp mới được phát đi (trước đây độ trễ trung bình ~0,5 giây, tối đa trên 1 giây, chỉ vì chờ nhịp).
// Các lần relay chồng nhau vẫn an toàn nhờ FOR UPDATE SKIP LOCKED; `fastRelayRunning` chỉ để không dồn việc.
const RELAY_FAST_INTERVAL_MS = Number(process.env.WORKER_OUTBOX_FAST_INTERVAL_MS ?? 200);
let fastRelayRunning = false;
const fastRelayTimer = RELAY_FAST_INTERVAL_MS > 0
  ? setInterval(() => {
      if (fastRelayRunning || relayDatabases.length === 0) return;
      fastRelayRunning = true;
      // Cùng khoá vòng đời SHARED như tick (tenant đang xoá/migrate giữ khoá exclusive thì bỏ qua lượt này).
      void Promise.allSettled(
        relayDatabases.map((database) =>
          withActiveTenant(platformPool, database.tenantId, () => flushTenantOutbox(database), { mode: 'shared' }),
        ),
      ).finally(() => {
        fastRelayRunning = false;
      });
    }, RELAY_FAST_INTERVAL_MS)
  : undefined;

async function shutdown() {
  clearInterval(timer);
  if (fastRelayTimer) clearInterval(fastRelayTimer);
  if (appReleaseTimer) clearInterval(appReleaseTimer);
  if (messageEncryptionTimer) clearInterval(messageEncryptionTimer);
  if (outboxRetentionTimer) clearInterval(outboxRetentionTimer);
  if (auditAlertTimer) clearInterval(auditAlertTimer);
  if (auditMaintenanceTimer) clearInterval(auditMaintenanceTimer);
  if (auditMaintenanceKickoff) clearTimeout(auditMaintenanceKickoff);
  deletion.close();
  await Promise.all([
    provisioning.close(),
    publisher.close(),
    consumer.close(),
    hrmConsumer.close(),
    financeConsumer.close(),
    workspaceConsumer.close(),
    socialConsumer.close(),
    crmConsumer.close(),
    chatPushConsumer.close(),
    connectPushConsumer.close(),
    connectCallPushConsumer.close(),
    connectCallEndedConsumer.close(),
    connectWorkConsumer.close(),
    fcmPushConsumer.close(),
    procedureConsumer.close(),
    tenantPools.closeAll(),
    relayPools.closeAll(),
    platformPool.end(),
  ]);
}

process.on('SIGINT', () => {
  void shutdown().finally(() => process.exit(0));
});
process.on('SIGTERM', () => {
  void shutdown().finally(() => process.exit(0));
});
