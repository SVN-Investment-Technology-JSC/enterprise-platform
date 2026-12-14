import { PermanentMessageError } from '@enterprise-platform/adapter-events';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { findNotificationPreference, type NotificationPreference } from '@enterprise-platform/contracts-realtime';
import {
  DEFAULT_NOTIFICATION_RESOLUTIONS,
  DEFAULT_NOTIFICATION_WITHDRAWALS,
  effectiveDelivery,
  NotificationResolutionRegistry,
  NotificationWithdrawalRegistry,
  type NotificationPolicyRegistry,
  type NotificationResolutionRule,
  type NotificationWithdrawalRule,
  type PostgresNotificationStore,
  type RecipientDirectory,
  type ResolvedNotificationPolicy,
} from '@enterprise-platform/module-notifications';

export interface NotificationStorePort {
  preferences(userId: string): Promise<readonly NotificationPreference[]>;
  process: PostgresNotificationStore['process'];
  withdrawByMessage: PostgresNotificationStore['withdrawByMessage'];
  resolveByEntity: PostgresNotificationStore['resolveByEntity'];
}

export interface NotificationTenantRuntime {
  readonly directory: RecipientDirectory;
  readonly store: NotificationStorePort;
  readonly relay: { flush(): Promise<number> };
}

export interface NotificationTenantRuntimeRegistry {
  resolve(tenantId: string): Promise<NotificationTenantRuntime | undefined>;
}

export interface NotificationProcessingOutcome {
  readonly status: 'processed' | 'ignored' | 'tenant-inactive';
  readonly recipients: number;
  readonly mutations: number;
}

export class NotificationProcessor {
  constructor(
    private readonly tenants: NotificationTenantRuntimeRegistry,
    private readonly policies: NotificationPolicyRegistry,
    private readonly withdrawals: NotificationWithdrawalRegistry = new NotificationWithdrawalRegistry(
      DEFAULT_NOTIFICATION_WITHDRAWALS,
    ),
    private readonly resolutions: NotificationResolutionRegistry = new NotificationResolutionRegistry(
      DEFAULT_NOTIFICATION_RESOLUTIONS,
    ),
  ) {}

  async handle(event: IntegrationEventEnvelope): Promise<NotificationProcessingOutcome> {
    validateEnvelope(event);
    const withdrawal = this.withdrawals.find(event.type, event.version);
    let withdrawn = 0;
    // Việc đã xong: xoá thông báo "cần xử lý" của bản ghi trước, rồi sự kiện vẫn đi tiếp (vd. tạo thông báo kết quả cho người nộp).
    const resolution = this.resolutions.find(event.type, event.version);
    if (resolution && (resolution.when?.(event.payload as Readonly<Record<string, unknown>>) ?? true)) {
      const outcome = await this.resolve(event, resolution);
      if (outcome.status === 'tenant-inactive') return outcome;
      withdrawn = outcome.mutations;
    }
    if (withdrawal && (withdrawal.when?.(event.payload as Readonly<Record<string, unknown>>) ?? true)) {
      const outcome = await this.withdraw(event, withdrawal);
      // Sự kiện vừa gỡ nội dung cũ vừa tạo thông báo mới (vd. lịch bị huỷ): gỡ xong mới đi tiếp qua chính sách.
      if (!withdrawal.alsoNotify || outcome.status !== 'processed') return outcome;
      withdrawn += outcome.mutations;
    }
    const policy = this.policies.find(event.type, event.version);
    if (!policy) {
      return withdrawn > 0
        ? { status: 'processed', recipients: 0, mutations: withdrawn }
        : { status: 'ignored', recipients: 0, mutations: 0 };
    }

    const tenant = await this.tenants.resolve(event.tenantId);
    if (!tenant) {
      return { status: 'tenant-inactive', recipients: 0, mutations: 0 };
    }

    let resolved;
    try {
      resolved = await this.policies.resolve(event, tenant.directory);
    } catch (error) {
      if (error instanceof TypeError) {
        throw new PermanentMessageError(error.message);
      }
      throw error;
    }
    if (!resolved) {
      return withdrawn > 0
        ? { status: 'processed', recipients: 0, mutations: withdrawn }
        : { status: 'ignored', recipients: 0, mutations: 0 };
    }

    let mutations = withdrawn;
    for (const userId of resolved.recipients) {
      const preferences = await tenant.store.preferences(userId);
      // Dòng riêng của loại thông báo; không có thì dòng "cả phân hệ" (người dùng tắt cả phân hệ).
      const selected = findNotificationPreference(preferences, policy.module, policy.category);
      const delivery = effectiveDelivery(
        policy.priority,
        selected
          ? {
              feedEnabled: selected.feedEnabled,
              toastEnabled: selected.toastEnabled,
            }
          : undefined,
      );
      const processPolicy: ResolvedNotificationPolicy = {
        module: policy.module,
        category: policy.category,
        priority: policy.priority,
        ...delivery,
        ...(resolved.aggregationKey
          ? { aggregationKey: resolved.aggregationKey }
          : {}),
        ...(resolved.aggregationWindowMinutes
          ? { aggregationWindowMinutes: resolved.aggregationWindowMinutes }
          : {}),
      };
      const result = await tenant.store.process(
        {
          id: event.id,
          tenantId: event.tenantId,
          userId,
          type: event.type,
          version: event.version,
          occurredAt: event.occurredAt,
          sourceType: resolved.template.sourceType,
          sourceId: resolved.template.sourceId,
          title: resolved.template.title,
          body: resolved.template.body,
          ...(resolved.template.deepLink
            ? { deepLink: resolved.template.deepLink }
            : {}),
          data: {
            eventType: event.type,
            correlationId: event.correlationId,
            ...(resolved.template.data ?? {}),
          },
        },
        processPolicy,
      );
      if (result.status === 'created' || result.status === 'updated') mutations += 1;
    }

    // A previous attempt may have committed the notification but failed while
    // publishing its delivery event. Flush even when every recipient is a
    // duplicate so redelivery can drain that durable outbox row.
    if (resolved.recipients.length > 0) await tenant.relay.flush();
    return {
      status: 'processed',
      recipients: resolved.recipients.length,
      mutations,
    };
  }

  /**
   * Việc đã xong: xoá khỏi danh sách của mọi người nhận các thông báo "cần xử lý" của bản ghi (một giao dịch của tenant cho mỗi
   * nhóm). Lỗi DB thì ném ra để consumer thử lại; gọi lại an toàn vì không còn thông báo nào khớp thì không đổi gì.
   */
  private async resolve(
    event: IntegrationEventEnvelope,
    rule: NotificationResolutionRule,
  ): Promise<NotificationProcessingOutcome> {
    const groups = rule.resolutions(event.payload as Readonly<Record<string, unknown>>);
    if (groups.length === 0) return { status: 'ignored', recipients: 0, mutations: 0 };
    const tenant = await this.tenants.resolve(event.tenantId);
    if (!tenant) return { status: 'tenant-inactive', recipients: 0, mutations: 0 };
    let removed = 0;
    let users = 0;
    for (const group of groups) {
      const result = await tenant.store.resolveByEntity(event.tenantId, {
        module: rule.module,
        entity: group.entity,
        entityId: group.entityId,
        ...(group.kinds ? { kinds: group.kinds } : {}),
        ...(group.keepCurrentEvent ? { exceptEventId: event.id } : {}),
        ...(group.userIds ? { userIds: group.userIds } : {}),
        notAfter: event.occurredAt,
      });
      removed += result.removed;
      users += result.users;
    }
    // Như handle(): lần trước có thể đã xoá xong mà chưa phát được sự kiện giao, nên luôn đẩy outbox thông báo.
    await tenant.relay.flush();
    return { status: 'processed', recipients: users, mutations: removed };
  }

  /**
   * Nguồn bị thu hồi (vd. tin chat): gỡ nội dung khỏi thông báo đã tạo, trong một giao dịch của tenant. Lỗi DB thì
   * ném ra để consumer thử lại (không ack mất); gọi lại an toàn vì store bỏ qua thông báo đã gỡ.
   */
  private async withdraw(
    event: IntegrationEventEnvelope,
    rule: NotificationWithdrawalRule,
  ): Promise<NotificationProcessingOutcome> {
    const messageId = validateWithdrawal(event, rule);
    const tenant = await this.tenants.resolve(event.tenantId);
    if (!tenant) return { status: 'tenant-inactive', recipients: 0, mutations: 0 };
    const result = await tenant.store.withdrawByMessage(event.tenantId, {
      module: rule.module,
      sourceType: rule.sourceType,
      messageId,
      title: rule.title,
      body: rule.body,
      ...(rule.remove ? { remove: true } : {}),
    });
    // Như handle(): lần trước có thể đã ghi xong mà chưa phát được sự kiện giao, nên luôn đẩy outbox thông báo.
    await tenant.relay.flush();
    return { status: 'processed', recipients: result.users, mutations: result.withdrawn };
  }
}

/** Định dạng id tin (uuid); id hỏng thì sự kiện vào hàng chết thay vì thử lại mãi. */
const MESSAGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validateWithdrawal(event: IntegrationEventEnvelope, rule: NotificationWithdrawalRule): string {
  const messageId = rule.messageId(event.payload as Readonly<Record<string, unknown>>);
  if (!messageId || !MESSAGE_ID_PATTERN.test(messageId)) {
    throw new PermanentMessageError(`${event.type} payload must carry a valid messageId.`);
  }
  return messageId;
}

function validateEnvelope(event: IntegrationEventEnvelope): void {
  const fields = {
    id: event?.id,
    type: event?.type,
    tenantId: event?.tenantId,
    source: event?.source,
    correlationId: event?.correlationId,
  };
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new PermanentMessageError(`${name} must be a non-empty string.`);
    }
  }
  if (!Number.isSafeInteger(event.version) || event.version < 1) {
    throw new PermanentMessageError('version must be a positive integer.');
  }
  if (typeof event.occurredAt !== 'string' || Number.isNaN(Date.parse(event.occurredAt))) {
    throw new PermanentMessageError('occurredAt must be an ISO date.');
  }
  if (typeof event.payload !== 'object' || event.payload === null || Array.isArray(event.payload)) {
    throw new PermanentMessageError('payload must be an object.');
  }
}
