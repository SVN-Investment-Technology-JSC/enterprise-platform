import type { PostgresClient } from '@enterprise-platform/adapter-database';
import type { Pool } from 'pg';

/** Cổng vào DB của một tenant (hiện thực thật: `TenantCoreAccess` của identity). */
export interface ConnectDatabases {
  pool(tenantId: string): Promise<Pick<Pool, 'query'>>;
  transaction<T>(tenantId: string, work: (client: PostgresClient) => Promise<T>): Promise<T>;
}

/** Hạn mức và tính năng theo tenant (hiện thực thật: `TenantLimitGate` của identity). */
export interface ConnectLimits {
  assertWithin(tenantId: string, resourceKey: string, adding?: number): Promise<void>;
  assertFeature(tenantId: string, featureKey: string): Promise<void>;
}

export interface Actor {
  readonly type: 'staff' | 'customer';
  readonly id: string;
  readonly name: string;
}

export interface CustomerPrincipal {
  readonly kind: 'customer';
  readonly tenantId: string;
  readonly accountId: string;
  readonly sessionId: string;
  readonly displayName: string;
}
