import type { Db } from './finance.database.js';

export type FinanceConfigScope = 'settings' | 'approval_binding' | 'account';

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Ghi một dòng nhật ký thay đổi cấu hình tiền (`finance_schema.config_log`) nếu `before` và `after` thật sự khác nhau, cùng giao dịch với thay
 * đổi. Chỉ truyền các trường quan trọng; không bao giờ truyền bí mật.
 */
export async function logConfigChange(
  db: Db,
  tenantId: string,
  actorId: string,
  scope: FinanceConfigScope,
  subject: string,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): Promise<boolean> {
  // Chỉ giữ các khoá thật sự đổi để dòng nhật ký ngắn và dễ đọc.
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const changed = [...keys].filter((key) => !same(before?.[key], after?.[key]));
  if (changed.length === 0) return false;
  const pick = (source: Record<string, unknown> | null) =>
    source === null ? null : Object.fromEntries(changed.map((key) => [key, source[key] ?? null]));
  await db.query(
    `INSERT INTO finance_schema.config_log (tenant_id, scope, subject, before_data, after_data, actor_id)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)`,
    [tenantId, scope, subject.slice(0, 120), JSON.stringify(pick(before)), JSON.stringify(pick(after)), actorId],
  );
  return true;
}
