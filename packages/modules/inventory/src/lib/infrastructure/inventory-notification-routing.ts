import {
  INVENTORY_NOTIFICATION_EVENT_TYPE,
  INVENTORY_NOTIFICATION_KEYS,
  type InventoryNotificationKey,
} from '@enterprise-platform/contracts-inventory';

/** Khoá cài đặt lưu người nhận thông báo (`inventory_schema.module_settings`). */
export const NOTIFICATION_RECIPIENTS_SETTING = 'notifications.recipients';

const KEY_BY_EVENT_TYPE = new Map<string, InventoryNotificationKey>(
  INVENTORY_NOTIFICATION_KEYS.map((key) => [INVENTORY_NOTIFICATION_EVENT_TYPE[key], key]),
);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface NotificationRouting {
  /** Nhân viên được chọn đích danh. */
  readonly recipientUserIds: string[];
  /** Chức danh được chọn; notification-worker giải ra người đang giữ chức danh bằng sơ đồ tổ chức. */
  readonly assignments: { readonly subjectType: 'position'; readonly subjectId: string; readonly role: 'S' }[];
}

export interface RoutingQueryable {
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

/** Loại thông báo của một sự kiện Kho (không có nghĩa là sự kiện này không cấu hình người nhận). */
export function notificationKeyOf(eventType: string): InventoryNotificationKey | undefined {
  return KEY_BY_EVENT_TYPE.get(eventType);
}

/** Lọc id hợp lệ, bỏ trùng; dữ liệu hỏng/thiếu cho kết quả rỗng (không gửi tới ai), không bao giờ rơi về "mọi người". */
export function routingFromSetting(value: unknown, key: InventoryNotificationKey): NotificationRouting {
  const route = (value as { routes?: Record<string, { positionIds?: unknown; userIds?: unknown }> } | null)?.routes?.[key];
  const ids = (list: unknown): string[] => [
    ...new Set(
      (Array.isArray(list) ? list : [])
        .filter((id): id is string => typeof id === 'string' && UUID.test(id))
        .map((id) => id.toLowerCase()),
    ),
  ];
  return {
    recipientUserIds: ids(route?.userIds),
    assignments: ids(route?.positionIds).map((subjectId) => ({ subjectType: 'position' as const, subjectId, role: 'S' as const })),
  };
}

/**
 * Người nhận đã cấu hình cho một sự kiện Kho, đọc trong cùng transaction với việc ghi outbox. Không tra sơ đồ tổ chức ở
 * đây (gọi HTTP trong transaction): chức danh đi theo payload `assignments` để notification-worker giải ra người.
 */
export async function loadNotificationRouting(
  client: RoutingQueryable,
  key: InventoryNotificationKey,
): Promise<NotificationRouting> {
  const result = await client.query('SELECT value FROM inventory_schema.module_settings WHERE key = $1', [
    NOTIFICATION_RECIPIENTS_SETTING,
  ]);
  return routingFromSetting(result.rows[0]?.['value'], key);
}
