import { randomUUID } from 'node:crypto';
import type { PostgresClient } from '@enterprise-platform/adapter-database';
import type { PlatformSupportContact } from '@enterprise-platform/contracts-tenancy';
import { BadRequestException } from '@nestjs/common';
import { toIso } from './tenant-limits.js';

/** Ghi nhật ký trong cùng transaction với thay đổi: ghi nhật ký lỗi thì thay đổi cũng bị huỷ. */
export async function audit(
  client: PostgresClient,
  actorId: string,
  tenantId: string | null,
  action: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_schema.audit_logs (id, actor_id, tenant_id, action, metadata) VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [randomUUID(), actorId, tenantId, action, JSON.stringify(metadata)],
  );
}

/** Gắn gói (hoặc bỏ gói khi `planKey = null`) cho một tenant trong transaction của nơi gọi, kèm nhật ký. */
export async function applySubscription(
  client: PostgresClient,
  tenantId: string,
  input: { readonly planKey: string | null; readonly trialEndsAt: string | null },
  actorId: string,
): Promise<void> {
  let planId: string | null = null;
  if (input.planKey !== null) {
    const plan = await client.query(`SELECT id FROM subscription_schema.plans WHERE key = $1 AND status = 'active'`, [input.planKey]);
    if (!plan.rowCount) throw new BadRequestException({ code: 'PLAN_NOT_FOUND', message: 'Gói không tồn tại hoặc đã lưu trữ.' });
    planId = (plan.rows[0] as { id: string }).id;
  }
  const before = await client.query(
    `SELECT p.key AS plan_key, s.status, s.trial_ends_at FROM subscription_schema.subscriptions s
       LEFT JOIN subscription_schema.plans p ON p.id = s.plan_id WHERE s.tenant_id = $1 FOR UPDATE OF s`,
    [tenantId],
  );
  const status = input.trialEndsAt ? 'trial' : 'active';
  await client.query(
    `INSERT INTO subscription_schema.subscriptions (id, tenant_id, plan_id, status, starts_at, trial_ends_at)
     VALUES ($1, $2, $3, $4, now(), $5)
     ON CONFLICT (tenant_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = EXCLUDED.status, trial_ends_at = EXCLUDED.trial_ends_at`,
    [randomUUID(), tenantId, planId, status, input.trialEndsAt],
  );
  const prior = before.rows[0] as { plan_key: string | null; status: string; trial_ends_at: Date | string | null } | undefined;
  await audit(client, actorId, tenantId, 'tenant.subscription.set', {
    before: prior ? { planKey: prior.plan_key, status: prior.status, trialEndsAt: toIso(prior.trial_ends_at) } : null,
    after: { planKey: input.planKey, status, trialEndsAt: input.trialEndsAt },
  });
}

export const CONTACT_FIELDS = ['display_name', 'phone', 'email', 'zalo', 'website', 'working_hours', 'message'] as const;

type ContactFields = Omit<PlatformSupportContact, 'updatedAt'>;

export function toContactFields(row: unknown): ContactFields {
  const value = (row ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof value[key] === 'string' ? (value[key] as string) : null);
  return {
    displayName: text('display_name'),
    phone: text('phone'),
    email: text('email'),
    zalo: text('zalo'),
    website: text('website'),
    workingHours: text('working_hours'),
    message: text('message'),
  };
}

export function toContact(row: unknown): PlatformSupportContact {
  const value = (row ?? {}) as { updated_at?: Date | string | null };
  return { ...toContactFields(row), updatedAt: toIso(value.updated_at) };
}

/** Trường của tenant thắng; trường `null` lấy của hệ thống. `updatedAt` là mốc muộn hơn của hai bên. */
export function mergeContact(system: PlatformSupportContact, override: (ContactFields & { updatedAt?: string | null }) | null): PlatformSupportContact {
  if (!override) return system;
  const pick = (key: keyof ContactFields) => override[key] ?? system[key];
  const stamps = [system.updatedAt, override.updatedAt ?? null].filter((item): item is string => !!item).sort();
  return {
    displayName: pick('displayName'),
    phone: pick('phone'),
    email: pick('email'),
    zalo: pick('zalo'),
    website: pick('website'),
    workingHours: pick('workingHours'),
    message: pick('message'),
    updatedAt: stamps.length ? stamps[stamps.length - 1] : null,
  };
}
