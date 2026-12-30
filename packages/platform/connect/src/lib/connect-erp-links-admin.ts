import type { ConnectErpLinkAdminItem, ConnectErpLinkAdminList, ConnectErpLinkCompany, ConnectErpLinkRevokeResponse } from '@enterprise-platform/contracts-connect';
import { isTenantAdmin, type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Controller, ForbiddenException, Get, Header, HttpCode, Inject, NotFoundException, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { Pool } from 'pg';
import type { ConnectDatabases } from './connect-deps.js';
import { bridgeUserAgent, ConnectPartnerBridge } from './connect-partner.service.js';

const NO_STORE = 'no-store';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Một trang quản trị: tối đa chừng này liên kết đang hiệu lực (mới nhất trước). */
const MAX_LINKS = 500;

type AdminPrincipal = Pick<TenantUserPrincipal, 'tenantId' | 'tenantSlug' | 'userId' | 'roles' | 'permissions'>;

const missingTable = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: string }).code === '42P01';

interface LinkRow {
  user_id: string;
  identity_id: string;
  created_at: Date;
  tenant_id: string | null;
  slug: string | null;
  name: string | null;
  customer_account_id: string | null;
  joined_at: Date | null;
}

/**
 * Màn quản trị của công ty A: nhân viên nào đang là khách của doanh nghiệp nào bằng tài khoản ERP (liên kết platform 0043) và thu hồi liên kết. Chỉ quản trị công ty
 * (`tenant.manage` hoặc vai trò quản trị). Chỉ đọc chỉ mục nền tảng, tên nhân viên ở DB của A, và "lần cuối dùng" của phiên cầu nối ở DB doanh nghiệp kia (không đọc
 * hội thoại hay hồ sơ khách ở đó).
 */
export class ConnectErpLinksAdmin {
  constructor(
    private readonly platform: Pick<Pool, 'query'>,
    private readonly databases: ConnectDatabases,
    private readonly bridge: Pick<ConnectPartnerBridge, 'revokeLink'>,
    private readonly audit: (identityId: string | null, action: string, detail: Record<string, unknown>) => Promise<void>,
  ) {}

  requireAdmin(p: Pick<TenantUserPrincipal, 'roles' | 'permissions'>): void {
    if (!(isTenantAdmin(p.roles) || p.permissions.includes('tenant.manage'))) throw new ForbiddenException('Chỉ quản trị công ty mới xem được mục này.');
  }

  async list(p: AdminPrincipal): Promise<ConnectErpLinkAdminList> {
    this.requireAdmin(p);
    let rows: LinkRow[];
    try {
      rows = (await this.platform.query<LinkRow>(
        `SELECT l.user_id, l.identity_id, l.created_at, it.tenant_id, t.slug, t.name, it.customer_account_id, it.joined_at
           FROM (SELECT user_id, identity_id, created_at FROM connect_platform_schema.connect_identity_erp_links
                  WHERE tenant_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT ${MAX_LINKS}) l
           LEFT JOIN connect_platform_schema.connect_identity_tenants it ON it.identity_id = l.identity_id AND it.status = 'active' AND it.tenant_id <> $1
           LEFT JOIN tenancy_schema.tenants t ON t.id = it.tenant_id AND t.status = 'active'
          ORDER BY l.created_at DESC, t.name`,
        [p.tenantId],
      )).rows;
    } catch (error) {
      // DB nền tảng chưa chạy 0043: chưa có liên kết nào.
      if (missingTable(error)) return { links: [] };
      throw error;
    }
    if (rows.length === 0) return { links: [] };
    const userIds = [...new Set(rows.map((row) => row.user_id))];
    const users = new Map(
      (await (await this.databases.pool(p.tenantId)).query<{ id: string; name: string | null; email: string | null; active: boolean }>(
        `SELECT u.id, NULLIF(btrim(u.full_name), '') AS name, u.email, (u.status = 'active' AND u.is_active) AS active FROM core_schema.users u WHERE u.id = ANY($1::uuid[])`,
        [userIds],
      )).rows.map((row) => [row.id, row]),
    );
    const lastUsed = await this.lastUsed(rows.filter((row) => row.tenant_id && row.slug && row.customer_account_id), bridgeUserAgent(p.tenantSlug));
    const byUser = new Map<string, { item: Omit<ConnectErpLinkAdminItem, 'companies'>; companies: ConnectErpLinkCompany[] }>();
    for (const row of rows) {
      let entry = byUser.get(row.user_id);
      if (!entry) {
        const user = users.get(row.user_id);
        entry = {
          item: { userId: row.user_id, userName: user?.name ?? user?.email ?? 'Người dùng', userEmail: user?.email ?? null, userActive: Boolean(user?.active), linkedAt: row.created_at.toISOString() },
          companies: [],
        };
        byUser.set(row.user_id, entry);
      }
      if (row.tenant_id && row.slug && row.name && row.customer_account_id) {
        entry.companies.push({
          tenantCode: row.slug,
          tenantName: row.name,
          joinedAt: (row.joined_at ?? row.created_at).toISOString(),
          lastUsedAt: lastUsed.get(`${row.tenant_id}:${row.customer_account_id}`) ?? null,
        });
      }
    }
    return { links: [...byUser.values()].map(({ item, companies }) => ({ ...item, companies })) };
  }

  /** Thu hồi liên kết của một nhân viên công ty mình. Không có liên kết đang hiệu lực: 404. */
  async revoke(p: AdminPrincipal, userId: unknown): Promise<ConnectErpLinkRevokeResponse> {
    this.requireAdmin(p);
    if (typeof userId !== 'string' || !UUID.test(userId)) throw new NotFoundException('Không tìm thấy liên kết.');
    const target = userId.toLowerCase();
    let identityId: string | null = null;
    try {
      identityId = (await this.platform.query<{ identity_id: string }>(
        `SELECT identity_id FROM connect_platform_schema.connect_identity_erp_links WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [p.tenantId, target],
      )).rows[0]?.identity_id ?? null;
    } catch (error) {
      if (!missingTable(error)) throw error;
    }
    if (!identityId) throw new NotFoundException('Không tìm thấy liên kết.');
    const revokedSessions = await this.bridge.revokeLink(p.tenantId, target, p.tenantSlug);
    await this.audit(identityId, 'identity.erp-unlink.admin', { tenantId: p.tenantId, userId: target, byUserId: p.userId, revokedSessions }).catch(() => undefined);
    return { revokedSessions };
  }

  /** Lần cuối dùng phiên cầu nối ở từng doanh nghiệp (một truy vấn mỗi doanh nghiệp). Doanh nghiệp lỗi DB: bỏ qua (null). */
  private async lastUsed(rows: readonly LinkRow[], userAgent: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const byTenant = new Map<string, string[]>();
    for (const row of rows) byTenant.set(row.tenant_id as string, [...(byTenant.get(row.tenant_id as string) ?? []), row.customer_account_id as string]);
    await Promise.all(
      [...byTenant].map(async ([tenantId, accounts]) => {
        try {
          const result = await (await this.databases.pool(tenantId)).query<{ account_id: string; at: Date | null }>(
            `SELECT account_id, max(last_used_at) AS at FROM connect_schema.customer_sessions WHERE account_id = ANY($1::uuid[]) AND user_agent = $2 GROUP BY account_id`,
            [accounts, userAgent],
          );
          for (const row of result.rows) if (row.at) out.set(`${tenantId}:${row.account_id}`, row.at.toISOString());
        } catch {
          /* doanh nghiệp đó lỗi DB: không biết lần cuối dùng */
        }
      }),
    );
    return out;
  }
}

/** `/api/platform/v1/connect/erp-links` (chỉ quản trị công ty; ghi cần CSRF). Không nằm dưới `partner/` để bộ định tuyến cầu nối không bắt nhầm. */
@Controller('platform/v1/connect/erp-links')
export class ConnectErpLinksAdminController {
  constructor(
    @Inject(TenantCoreAccess) private readonly access: TenantCoreAccess,
    @Inject(ConnectErpLinksAdmin) private readonly admin: ConnectErpLinksAdmin,
  ) {}

  @Get()
  @Header('Cache-Control', NO_STORE)
  async list(@Req() request: Request): Promise<ConnectErpLinkAdminList> {
    return this.admin.list(await this.access.authorizedPrincipal(request));
  }

  @Post(':userId/revoke')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  async revoke(@Req() request: Request, @Param('userId') userId: string): Promise<ConnectErpLinkRevokeResponse> {
    const principal = await this.access.authorizedPrincipal(request);
    this.access.requireCsrf(request);
    return this.admin.revoke(principal, userId);
  }
}
