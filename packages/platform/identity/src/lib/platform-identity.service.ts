import {
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createPostgresPool,
  inTransaction,
  type PostgresClient,
  resolveTenantDatabaseUrl,
} from '@enterprise-platform/adapter-database';
import type { TenantLimitGate } from './tenant-limit-gate.js';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import type {
  AccessDecisionRequest,
  AccessDecisionResponse,
  AuthenticatedPrincipal,
  LoginRequest,
  TenantUserPrincipal,
} from '@enterprise-platform/contracts-identity';
import type {
  CreateTenantRequest,
  CreateTenantResponse,
  ModuleActivationRequestResponse,
  SetTenantEntitlementResponse,
  TenantDatabaseReference,
  TenantEntitlementOverview,
  TenantModuleCatalogItem,
  TenantModuleEntitlement,
  TenantSummary,
  UpdateTenantRequest,
} from '@enterprise-platform/contracts-tenancy';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  UnauthorizedException,
} from '@nestjs/common';
import {
  exportJWK,
  generateKeyPair,
  importPKCS8,
  importSPKI,
  jwtVerify,
  SignJWT,
  type JWK,
} from 'jose';
import { actingManagerOn, listActingManagers, parseActingManagerCommand, upsertActingManager, vietnamToday } from './acting-managers.js';
import { retryOnConnectionError } from './retry-on-connection-error.js';
import { tenantSlugFromEmail } from './tenant-login.js';
import { TenantAuthorizationService, requiredActionsForUserUpdate, uuid } from './tenant-authorization.js';
import { DataScopeGrantService } from './data-scope-grants.js';
import { hashPassword as hashPasswordValue, verifyPassword as verifyPasswordHash } from './password-hash.js';
import { tenantActionAcceptors } from '@enterprise-platform/contracts-identity';
import {
  appendSessionRevokedEvent,
  revokeTenantUserSessions,
} from './identity-session-revocation.js';

interface LoginRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  kind: 'platform-admin' | 'tenant-user';
  membership_id: string | null;
  tenant_id: string | null;
  tenant_slug: string | null;
}

interface DatabaseRow {
  tenant_id: string;
  tenant_slug: string;
  membership_id: string;
  email: string;
  display_name: string;
  database_name: string;
  host: string;
  port: number;
  secret_ref: string;
  ssl: boolean;
  config_version: number;
  entitled: boolean;
  session_active: boolean;
  membership_active: boolean;
}

interface TenantResetRow {
  token_id: string;
  tenant_id: string;
  core_user_id: string;
  tenant_slug: string;
  secret_ref: string;
  database_name: string;
}

const KEY_ID = 'platform-core-rs256-v1';
/** Thời gian giữ ảnh sơ đồ tổ chức cho lời gọi nội bộ giữa dịch vụ (xem `tenantOrganizationSnapshotForService`). */
const SERVICE_ORGANIZATION_SNAPSHOT_TTL_MS = 10_000;

type PlatformIdentityKeys = {
  privateKey: Awaited<ReturnType<typeof importPKCS8>>;
  publicKey: Awaited<ReturnType<typeof importSPKI>>;
  jwk: JWK;
};

@Injectable()
export class PlatformIdentityService implements OnModuleDestroy {
  private readonly pool = createPostgresPool(
    process.env.PLATFORM_DATABASE_URL ??
      'postgresql://platform:platform@localhost:55432/platform',
    { max: 10, application_name: 'enterprise-platform:platform-api' },
  );
  private keys: Promise<PlatformIdentityKeys> | undefined;
  /** Cổng hạn mức; gắn sau khi dựng (xem `useLimitGate`) vì cổng cần `TenantCoreAccess`, mà nó lại cần service này. */
  private limitGate: Pick<TenantLimitGate, 'assertWithin'> | undefined;
  /**
   * Đường kiểm quyền dùng pool giữ lâu theo tenant, không dùng `withTenantCoreDatabase` (mở rồi đóng một pool
   * ở mỗi lần gọi). Mọi request tới mọi phân hệ đều qua `decide`; mỗi lần mở một kết nối TCP mới tới DB tenant
   * thì một lượt nạp màn hình gồm hàng chục request tạo ra hàng chục kết nối cùng lúc, và chỉ cần một kết nối bị
   * reset (ECONNRESET) là request bị từ chối với 503.
   */
  readonly authorization = new TenantAuthorizationService((tenantId, operation) => this.withTenantAuthorizationDatabase(tenantId, operation));
  /** Phạm vi xem theo nhánh sơ đồ tổ chức (bảng core_schema.data_scope_grants). */
  readonly dataScopes = new DataScopeGrantService(this.authorization, (tenantId, operation) => this.withTenantAuthorizationDatabase(tenantId, operation));

  async login(input: LoginRequest): Promise<{
    principal: AuthenticatedPrincipal;
    accessToken: string;
    refreshToken: string;
    csrfToken: string;
  }> {
    const email = input?.email?.trim();
    if (
      !email ||
      !input.password ||
      !['platform', 'tenant'].includes(input.portal)
    ) {
      throw new BadRequestException('Thông tin đăng nhập không hợp lệ.');
    }
    if (input.portal === 'tenant') return this.loginTenantCore(input, email);
    const result = await this.pool.query<LoginRow>(
      `SELECT u.id, u.email, u.display_name, u.password_hash, u.kind,
              m.id AS membership_id, t.id AS tenant_id, t.slug AS tenant_slug
         FROM identity_schema.users u
         LEFT JOIN tenancy_schema.tenant_memberships m
           ON m.user_id = u.id AND m.status = 'active'
         LEFT JOIN tenancy_schema.tenants t
           ON t.id = m.tenant_id AND t.status = 'active'
        WHERE lower(u.email) = lower($1) AND u.status = 'active'
        ORDER BY m.created_at ASC
        LIMIT 1`,
      [email],
    );
    const row = result.rows[0];
    if (
      !row ||
      !(await this.verifyPassword(row.password_hash, input.password))
    ) {
      throw new UnauthorizedException('Email hoặc mật khẩu không đúng.');
    }
    const expectedKind = 'platform-admin';
    if (row.kind !== expectedKind) {
      throw new UnauthorizedException('Email hoặc mật khẩu không đúng.');
    }
    const sessionId = randomUUID();
    const refreshToken = randomBytes(48).toString('base64url');
    const csrfToken = randomBytes(24).toString('base64url');
    await this.pool.query(
      `INSERT INTO identity_schema.auth_sessions
         (id, user_id, refresh_token_hash, csrf_token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '30 days')`,
      [sessionId, row.id, this.hash(refreshToken), this.hash(csrfToken)],
    );
    const principal = await this.createPrincipal(row, sessionId);
    return {
      principal,
      accessToken: await this.sign(principal),
      refreshToken,
      csrfToken,
    };
  }

  private async loginTenantCore(
    input: Pick<LoginRequest, 'password'>,
    email: string,
  ): Promise<{
    principal: AuthenticatedPrincipal;
    accessToken: string;
    refreshToken: string;
    csrfToken: string;
  }> {
    const slug = tenantSlugFromEmail(email);
    if (!slug)
      throw new UnauthorizedException('Email hoặc mật khẩu không đúng.');
    const tenant = await this.pool.query<{
      tenant_id: string;
      tenant_slug: string;
      secret_ref: string;
      database_name: string;
    }>(
      `SELECT t.id AS tenant_id, t.slug AS tenant_slug, db.secret_ref, db.database_name
         FROM tenancy_schema.tenants t
         JOIN tenancy_schema.tenant_db_configs db ON db.tenant_id = t.id AND db.status = 'active'
        WHERE t.slug = $1 AND t.status = 'active'`,
      [slug],
    );
    const target = tenant.rows[0];
    const connectionString =
      target &&
      this.tenantConnectionString(target.secret_ref, target.database_name);
    if (!target || !connectionString)
      throw new UnauthorizedException('Email hoặc mật khẩu không đúng.');
    const tenantPool = createPostgresPool(connectionString, {
      max: 1,
      application_name: 'enterprise-platform:tenant-login',
    });
    try {
      const user = await tenantPool.query<{
        id: string;
        email: string;
        full_name: string;
        password_hash: string;
        system_role: string;
      }>(
        `SELECT id, email, full_name, password_hash, system_role FROM core_schema.users
          WHERE lower(email) = lower($1) AND status = 'active' AND is_active = true`,
        [email],
      );
      const coreUser = user.rows[0];
      if (
        !coreUser ||
        !(await this.verifyPassword(coreUser.password_hash, input.password))
      ) {
        throw new UnauthorizedException('Email hoặc mật khẩu không đúng.');
      }
      const sessionId = randomUUID();
      const refreshToken = randomBytes(48).toString('base64url');
      const csrfToken = randomBytes(24).toString('base64url');
      await this.pool.query(
        `INSERT INTO identity_schema.tenant_auth_sessions
           (id, tenant_id, core_user_id, refresh_token_hash, csrf_token_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + interval '30 days')`,
        [
          sessionId,
          target.tenant_id,
          coreUser.id,
          this.hash(refreshToken),
          this.hash(csrfToken),
        ],
      );
      const principal: TenantUserPrincipal = {
        kind: 'tenant-user',
        userId: coreUser.id,
        sessionId,
        email: coreUser.email,
        displayName: coreUser.full_name,
        tenantId: target.tenant_id,
        tenantSlug: target.tenant_slug,
        membershipId: coreUser.id,
        ...await this.authorization.resolve(target.tenant_id, coreUser.id),
      };
      return {
        principal,
        accessToken: await this.sign(principal),
        refreshToken,
        csrfToken,
      };
    } finally {
      await tenantPool.end();
    }
  }

  /** Tên hiển thị của một người dùng công ty (cho hộp xác nhận chuyển tài khoản của trợ lý). Không tìm được thì `undefined`. */
  async tenantUserDisplayName(tenantId: string, coreUserId: string): Promise<string | undefined> {
    const tenant = await this.pool.query<{ secret_ref: string; database_name: string }>(
      `SELECT db.secret_ref, db.database_name FROM tenancy_schema.tenants t
         JOIN tenancy_schema.tenant_db_configs db ON db.tenant_id = t.id AND db.status = 'active'
        WHERE t.id = $1 AND t.status = 'active'`,
      [tenantId],
    );
    const target = tenant.rows[0];
    const connectionString = target && this.tenantConnectionString(target.secret_ref, target.database_name);
    if (!target || !connectionString) return undefined;
    const tenantPool = createPostgresPool(connectionString, { max: 1, application_name: 'enterprise-platform:desktop-describe' });
    try {
      const user = await tenantPool.query<{ full_name: string }>(`SELECT full_name FROM core_schema.users WHERE id = $1`, [coreUserId]);
      return user.rows[0]?.full_name;
    } finally {
      await tenantPool.end();
    }
  }

  /**
   * Phiên web cho cửa sổ chat của trợ lý máy tính (docs/desktop-assistant.md mục 5b): người đã liên kết máy, không cần mật khẩu
   * (khoá thiết bị đã được kiểm trước khi tới đây). Phiên gắn `desktop_device_id`: gỡ máy là phiên bị thu hồi (trigger 0016).
   */
  async createDesktopWebSession(
    tenantId: string,
    coreUserId: string,
    deviceId: string,
  ): Promise<{ principal: AuthenticatedPrincipal; accessToken: string; refreshToken: string; csrfToken: string }> {
    const tenant = await this.pool.query<{ tenant_slug: string; secret_ref: string; database_name: string }>(
      `SELECT t.slug AS tenant_slug, db.secret_ref, db.database_name
         FROM tenancy_schema.tenants t
         JOIN tenancy_schema.tenant_db_configs db ON db.tenant_id = t.id AND db.status = 'active'
        WHERE t.id = $1 AND t.status = 'active'`,
      [tenantId],
    );
    const target = tenant.rows[0];
    const connectionString = target && this.tenantConnectionString(target.secret_ref, target.database_name);
    if (!target || !connectionString) throw new UnauthorizedException('Công ty không còn hoạt động.');
    const tenantPool = createPostgresPool(connectionString, { max: 1, application_name: 'enterprise-platform:desktop-web-session' });
    let coreUser: { id: string; email: string; full_name: string } | undefined;
    try {
      const user = await tenantPool.query<{ id: string; email: string; full_name: string }>(
        `SELECT id, email, full_name FROM core_schema.users WHERE id = $1 AND status = 'active' AND is_active = true`,
        [coreUserId],
      );
      coreUser = user.rows[0];
    } finally {
      await tenantPool.end();
    }
    if (!coreUser) throw new UnauthorizedException('Tài khoản không còn hoạt động.');
    const sessionId = randomUUID();
    const refreshToken = randomBytes(48).toString('base64url');
    const csrfToken = randomBytes(24).toString('base64url');
    await this.pool.query(
      `INSERT INTO identity_schema.tenant_auth_sessions
         (id, tenant_id, core_user_id, refresh_token_hash, csrf_token_hash, expires_at, desktop_device_id)
       VALUES ($1, $2, $3, $4, $5, now() + interval '30 days', $6)`,
      [sessionId, tenantId, coreUser.id, this.hash(refreshToken), this.hash(csrfToken), deviceId],
    );
    const principal: TenantUserPrincipal = {
      kind: 'tenant-user',
      userId: coreUser.id,
      sessionId,
      email: coreUser.email,
      displayName: coreUser.full_name,
      tenantId,
      tenantSlug: target.tenant_slug,
      membershipId: coreUser.id,
      ...await this.authorization.resolve(tenantId, coreUser.id),
    };
    return { principal, accessToken: await this.sign(principal), refreshToken, csrfToken };
  }

  async refresh(
    refreshToken: string,
    csrfToken: string,
  ): Promise<{
    principal: AuthenticatedPrincipal;
    accessToken: string;
    refreshToken: string;
    csrfToken: string;
  }> {
    const tenantSession = await this.refreshTenantCoreSession(
      refreshToken,
      csrfToken,
    );
    if (tenantSession) return tenantSession;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const sessionResult = await client.query<
        LoginRow & { session_id: string }
      >(
        `SELECT s.id AS session_id,
                u.id, u.email, u.display_name, u.password_hash, u.kind,
                m.id AS membership_id, t.id AS tenant_id, t.slug AS tenant_slug
           FROM identity_schema.auth_sessions s
           JOIN identity_schema.users u ON u.id = s.user_id AND u.status = 'active'
           LEFT JOIN tenancy_schema.tenant_memberships m
             ON m.user_id = u.id AND m.status = 'active'
           LEFT JOIN tenancy_schema.tenants t
             ON t.id = m.tenant_id AND t.status = 'active'
          WHERE s.refresh_token_hash = $1 AND s.csrf_token_hash = $2
            AND s.revoked_at IS NULL AND s.expires_at > now()
          FOR UPDATE OF s`,
        [this.hash(refreshToken), this.hash(csrfToken)],
      );
      const row = sessionResult.rows[0];
      if (!row) throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
      const rotatedRefresh = randomBytes(48).toString('base64url');
      const rotatedCsrf = randomBytes(24).toString('base64url');
      await client.query(
        `UPDATE identity_schema.auth_sessions
            SET refresh_token_hash = $2, csrf_token_hash = $3, rotated_at = now()
          WHERE id = $1`,
        [row.session_id, this.hash(rotatedRefresh), this.hash(rotatedCsrf)],
      );
      const principal = await this.createPrincipal(row, row.session_id, client);
      await client.query('COMMIT');
      return {
        principal,
        accessToken: await this.sign(principal),
        refreshToken: rotatedRefresh,
        csrfToken: rotatedCsrf,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async refreshTenantCoreSession(
    refreshToken: string,
    csrfToken: string,
  ): Promise<
    | {
        principal: AuthenticatedPrincipal;
        accessToken: string;
        refreshToken: string;
        csrfToken: string;
      }
    | undefined
  > {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query<{
        session_id: string;
        tenant_id: string;
        core_user_id: string;
        tenant_slug: string;
        secret_ref: string;
        database_name: string;
      }>(
        `SELECT s.id AS session_id, s.tenant_id, s.core_user_id, t.slug AS tenant_slug, db.secret_ref, db.database_name
           FROM identity_schema.tenant_auth_sessions s
           JOIN tenancy_schema.tenants t ON t.id = s.tenant_id AND t.status = 'active'
           JOIN tenancy_schema.tenant_db_configs db ON db.tenant_id = s.tenant_id AND db.status = 'active'
          WHERE s.refresh_token_hash = $1 AND s.csrf_token_hash = $2
            AND s.revoked_at IS NULL AND s.expires_at > now()
          FOR UPDATE OF s`,
        [this.hash(refreshToken), this.hash(csrfToken)],
      );
      const row = result.rows[0];
      if (!row) {
        await client.query('ROLLBACK');
        return undefined;
      }
      const tenantPool = createPostgresPool(
        this.tenantConnectionString(row.secret_ref, row.database_name),
        {
          max: 1,
          application_name: 'enterprise-platform:tenant-session-refresh',
        },
      );
      let coreUser:
        | { email: string; full_name: string; system_role: string }
        | undefined;
      try {
        const user = await tenantPool.query<{
          email: string;
          full_name: string;
          system_role: string;
        }>(
          `SELECT email, full_name, system_role FROM core_schema.users
            WHERE id = $1 AND status = 'active' AND is_active = true`,
          [row.core_user_id],
        );
        coreUser = user.rows[0];
      } finally {
        await tenantPool.end();
      }
      if (!coreUser) {
        await client.query('ROLLBACK');
        return undefined;
      }
      const rotatedRefresh = randomBytes(48).toString('base64url');
      const rotatedCsrf = randomBytes(24).toString('base64url');
      await client.query(
        `UPDATE identity_schema.tenant_auth_sessions
            SET refresh_token_hash = $2, csrf_token_hash = $3, rotated_at = now() WHERE id = $1`,
        [row.session_id, this.hash(rotatedRefresh), this.hash(rotatedCsrf)],
      );
      const principal: TenantUserPrincipal = {
        kind: 'tenant-user',
        userId: row.core_user_id,
        sessionId: row.session_id,
        email: coreUser.email,
        displayName: coreUser.full_name,
        tenantId: row.tenant_id,
        tenantSlug: row.tenant_slug,
        membershipId: row.core_user_id,
        ...await this.authorization.resolve(row.tenant_id, row.core_user_id),
      };
      await client.query('COMMIT');
      return {
        principal,
        accessToken: await this.sign(principal),
        refreshToken: rotatedRefresh,
        csrfToken: rotatedCsrf,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async logout(sessionId: string): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      await client.query(
        `UPDATE identity_schema.auth_sessions
            SET revoked_at = now()
          WHERE id = $1 AND revoked_at IS NULL`,
        [sessionId],
      );
      const tenantSession = await client.query<{
        tenant_id: string;
        core_user_id: string;
      }>(
        `UPDATE identity_schema.tenant_auth_sessions
            SET revoked_at = now()
          WHERE id = $1 AND revoked_at IS NULL
          RETURNING tenant_id, core_user_id`,
        [sessionId],
      );
      const session = tenantSession.rows[0];
      if (!session) return;
      await appendSessionRevokedEvent(client, {
        tenantId: session.tenant_id,
        userId: session.core_user_id,
        sessionId,
        reason: 'logout',
      });
    });
  }

  async verifyAccessToken(token: string): Promise<AuthenticatedPrincipal> {
    const { publicKey } = await this.getKeys();
    const { payload } = await jwtVerify(token, publicKey, {
      algorithms: ['RS256'],
      issuer: 'enterprise-platform',
      audience: 'enterprise-platform-apps',
    });
    const principal = payload.principal as unknown as AuthenticatedPrincipal;
    if (!principal?.userId || !principal.sessionId) throw new UnauthorizedException();
    const session = principal.kind === 'platform-admin'
      ? await this.pool.query(`SELECT 1 FROM identity_schema.auth_sessions s JOIN identity_schema.users u ON u.id=s.user_id
          WHERE s.id=$1 AND u.id=$2 AND u.status='active' AND u.kind='platform-admin' AND s.revoked_at IS NULL AND s.expires_at>now()`, [principal.sessionId, principal.userId])
      : await this.pool.query(`SELECT 1 FROM identity_schema.tenant_auth_sessions s
          JOIN tenancy_schema.tenants t ON t.id=s.tenant_id AND t.status='active'
          JOIN tenancy_schema.tenant_db_configs d ON d.tenant_id=t.id AND d.status='active'
          WHERE s.id=$1 AND s.core_user_id=$2 AND s.tenant_id=$3 AND s.revoked_at IS NULL AND s.expires_at>now()
          UNION ALL SELECT 1 FROM identity_schema.auth_sessions s
          JOIN tenancy_schema.tenant_memberships m ON m.user_id=s.user_id AND m.status='active'
          JOIN tenancy_schema.tenants t ON t.id=m.tenant_id AND t.status='active'
          JOIN tenancy_schema.tenant_db_configs d ON d.tenant_id=t.id AND d.status='active'
          WHERE s.id=$1 AND s.user_id=$2 AND t.id=$3 AND s.revoked_at IS NULL AND s.expires_at>now()`,
          [principal.sessionId, principal.userId, principal.kind === 'tenant-user' ? principal.tenantId : null]);
    if (!session.rowCount) throw new UnauthorizedException('Phiên đăng nhập không còn hoạt động.');
    if (principal.kind === 'platform-admin') return { ...principal, ...await this.rolesAndPermissions(principal.userId, null) };
    const dedicated = await this.pool.query('SELECT 1 FROM identity_schema.tenant_auth_sessions WHERE id=$1 AND tenant_id=$2 AND core_user_id=$3', [principal.sessionId, principal.tenantId, principal.userId]);
    if (!dedicated.rowCount) throw new UnauthorizedException('Vui lòng đăng nhập lại Tenant Portal.');
    return { ...principal, ...await this.authorization.resolve(principal.tenantId, principal.userId) };
  }

  /**
   * Phiên người dùng doanh nghiệp còn sống hay không, KHÔNG giải lại vai trò và quyền (khác `verifyAccessToken`).
   * Dùng cho tính năng core mọi người dùng đều có (chat nội bộ, ảnh đại diện): không cần mở DB tenant ở mỗi request.
   * Phiên bị thu hồi, tenant bị khoá hoặc DB tenant ngừng hoạt động đều bị từ chối như `verifyAccessToken`.
   */
  async verifyTenantSession(token: string): Promise<TenantUserPrincipal> {
    const { publicKey } = await this.getKeys();
    const { payload } = await jwtVerify(token, publicKey, {
      algorithms: ['RS256'],
      issuer: 'enterprise-platform',
      audience: 'enterprise-platform-apps',
    });
    const principal = payload.principal as unknown as AuthenticatedPrincipal;
    if (!principal?.userId || !principal.sessionId || principal.kind !== 'tenant-user') throw new UnauthorizedException();
    const session = await this.pool.query(
      `SELECT 1 FROM identity_schema.tenant_auth_sessions s
         JOIN tenancy_schema.tenants t ON t.id=s.tenant_id AND t.status='active'
         JOIN tenancy_schema.tenant_db_configs d ON d.tenant_id=t.id AND d.status='active'
        WHERE s.id=$1 AND s.core_user_id=$2 AND s.tenant_id=$3 AND s.revoked_at IS NULL AND s.expires_at>now()`,
      [principal.sessionId, principal.userId, principal.tenantId],
    );
    if (!session.rowCount) throw new UnauthorizedException('Phiên đăng nhập không còn hoạt động.');
    return principal;
  }

  /** DB của tenant đang hoạt động, cho tính năng core (không cần quyền phân hệ nào). */
  async tenantCoreDatabase(tenantId: string): Promise<TenantDatabaseReference | null> {
    const result = await this.pool.query<DatabaseRow>(
      `SELECT t.id AS tenant_id, d.database_name, d.host, d.port, d.secret_ref, d.ssl, d.config_version
         FROM tenancy_schema.tenants t
         JOIN tenancy_schema.tenant_db_configs d ON d.tenant_id = t.id AND d.status = 'active'
        WHERE t.id = $1 AND t.status = 'active'`,
      [tenantId],
    );
    const row = result.rows[0];
    if (!row) return null;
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

  async jwks(): Promise<{ keys: JWK[] }> {
    return { keys: [(await this.getKeys()).jwk] };
  }

  async decide(input: AccessDecisionRequest): Promise<AccessDecisionResponse> {
    const tenantSessionDecision = await this.decideTenantCoreSession(input);
    if (tenantSessionDecision) return tenantSessionDecision;
    return { allowed: false, code: 'SESSION_INACTIVE' };
  }

  /** Dedicated tenant users have sessions in tenant_auth_sessions, not auth_sessions. */
  private async decideTenantCoreSession(input: AccessDecisionRequest): Promise<AccessDecisionResponse | undefined> {
    const result = await this.pool.query<DatabaseRow & { core_user_id: string }>(
      `SELECT t.id AS tenant_id, t.slug AS tenant_slug, s.core_user_id,
              d.database_name, d.host, d.port, d.secret_ref, d.ssl, d.config_version,
              EXISTS (SELECT 1 FROM subscription_schema.tenant_entitlements e JOIN module_registry_schema.modules mo ON mo.id = e.module_id WHERE e.tenant_id = t.id AND mo.key = $4 AND mo.status = 'active' AND e.status = 'active') AS entitled,
              (s.revoked_at IS NULL AND s.expires_at > now()) AS session_active,
              (t.status = 'active') AS membership_active
         FROM identity_schema.tenant_auth_sessions s
         JOIN tenancy_schema.tenants t ON t.id = s.tenant_id
         JOIN tenancy_schema.tenant_db_configs d ON d.tenant_id = t.id AND d.status = 'active'
        WHERE s.id = $3 AND s.tenant_id = $1 AND s.core_user_id = $2`,
      [input.tenantId, input.userId, input.sessionId, input.moduleKey],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    if (!row.session_active) return { allowed: false, code: 'SESSION_INACTIVE' };
    if (!row.membership_active) return { allowed: false, code: 'MEMBERSHIP_INACTIVE' };
    if (!row.entitled) return { allowed: false, code: 'MODULE_NOT_ENTITLED' };
    let access;
    let coreUser;
    // Một lượt truy vấn tenant DB cho cả revision, trạng thái hoạt động và hồ sơ người dùng.
    // Chỉ đọc nên thử lại một lần khi kết nối bị đứt giữa chừng là an toàn.
    try { ({ access, user: coreUser } = await retryOnConnectionError(() => this.authorization.resolveWithUser(row.tenant_id, row.core_user_id))); }
    catch (error) {
      if (error instanceof UnauthorizedException) return { allowed: false, code: 'SESSION_INACTIVE' };
      throw error;
    }
    if (!access.moduleKeys.includes('*') && !access.moduleKeys.includes(input.moduleKey)) return { allowed: false, code: 'MODULE_ROLE_FORBIDDEN' };
    if (!this.authorization.allowsModule(row.tenant_id, row.core_user_id, access, input.moduleKey, input.permission)) return { allowed: false, code: 'PERMISSION_DENIED' };
    return {
      allowed: true,
      principal: {
        kind: 'tenant-user', userId: coreUser.id, sessionId: input.sessionId,
        email: coreUser.email, displayName: coreUser.fullName,
        tenantId: row.tenant_id, tenantSlug: row.tenant_slug,
        // Dedicated database assignments are keyed by the core user id.
        membershipId: coreUser.id,
        ...access,
      },
      database: {
        tenantId: row.tenant_id, databaseName: row.database_name, host: row.host,
        port: row.port, secretRef: row.secret_ref, ssl: row.ssl, configVersion: row.config_version,
      },
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    };
  }

  /**
   * Resolves a tenant database for a trusted service call (no user session).
   * Still enforces tenant status and module entitlement — only the user-identity
   * checks in decide() are skipped, since the caller is a service, not a person.
   */
  async serviceDatabase(
    tenantId: string,
    moduleKey: string,
  ): Promise<TenantDatabaseReference | null> {
    const result = await this.pool.query<DatabaseRow>(
      `SELECT t.id AS tenant_id, d.database_name, d.host, d.port,
              d.secret_ref, d.ssl, d.config_version,
              EXISTS (
                SELECT 1 FROM subscription_schema.tenant_entitlements e
                JOIN module_registry_schema.modules mo ON mo.id = e.module_id
                WHERE e.tenant_id = t.id AND mo.key = $2 AND mo.status = 'active' AND e.status = 'active'
              ) AS entitled
         FROM tenancy_schema.tenants t
         JOIN tenancy_schema.tenant_db_configs d ON d.tenant_id = t.id AND d.status = 'active'
        WHERE t.id = $1 AND t.status = 'active'`,
      [tenantId, moduleKey],
    );
    const row = result.rows[0];
    if (!row || !row.entitled) return null;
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

  async tenantModules(tenantId: string): Promise<unknown[]> {
    const result = await this.pool.query(
      `SELECT mo.key, mo.name, mo.description, mo.launch_url AS "launchUrl",
              mo.icon, mo.version, e.status
         FROM subscription_schema.tenant_entitlements e
         JOIN module_registry_schema.modules mo ON mo.id = e.module_id
        WHERE e.tenant_id = $1 AND e.status IN ('active', 'disabled')
        ORDER BY mo.name`,
      [tenantId],
    );
    return result.rows;
  }

  async tenantModuleCatalog(
    tenantId: string,
  ): Promise<TenantModuleCatalogItem[]> {
    const result = await this.pool.query<TenantModuleCatalogItem>(
      `SELECT mo.key, mo.name, mo.description, mo.launch_url AS "launchUrl",
              mo.icon, mo.version,
              coalesce(e.status, 'not-entitled') AS "entitlementStatus"
         FROM module_registry_schema.modules mo
         LEFT JOIN subscription_schema.tenant_entitlements e
           ON e.module_id = mo.id AND e.tenant_id = $1
        WHERE mo.status = 'active'
        ORDER BY CASE coalesce(e.status, 'not-entitled')
                   WHEN 'active' THEN 0
                   WHEN 'provisioning' THEN 1
                   WHEN 'disabled' THEN 2
                   WHEN 'failed' THEN 3
                   ELSE 4
                 END,
                 mo.name`,
      [tenantId],
    );
    return result.rows;
  }

  async requestModuleActivation(
    tenantId: string,
    moduleKey: string,
    actorId: string,
  ): Promise<ModuleActivationRequestResponse> {
    const module = await this.pool.query<{ entitlementStatus: string }>(
      `SELECT coalesce(e.status, 'not-entitled') AS "entitlementStatus"
         FROM module_registry_schema.modules mo
         LEFT JOIN subscription_schema.tenant_entitlements e
           ON e.module_id = mo.id AND e.tenant_id = $1
        WHERE mo.key = $2 AND mo.status = 'active'`,
      [tenantId, moduleKey],
    );
    const entitlementStatus = module.rows[0]?.entitlementStatus;
    if (!entitlementStatus) {
      throw new NotFoundException('Module chưa được đăng ký trên hệ thống.');
    }
    if (
      entitlementStatus === 'active' ||
      entitlementStatus === 'provisioning'
    ) {
      throw new ConflictException(
        entitlementStatus === 'active'
          ? 'Module đã được kích hoạt.'
          : 'Module đang được kích hoạt.',
      );
    }

    const existing = await this.pool.query<{ requestedAt: string }>(
      `SELECT created_at::text AS "requestedAt"
         FROM audit_schema.audit_logs
        WHERE tenant_id = $1
          AND action = 'platform.module.activation-requested'
          AND metadata ->> 'moduleKey' = $2
          AND created_at >= now() - interval '24 hours'
        ORDER BY created_at DESC
        LIMIT 1`,
      [tenantId, moduleKey],
    );
    if (existing.rows[0]) {
      return {
        status: 'already-requested',
        moduleKey,
        requestedAt: existing.rows[0].requestedAt,
      };
    }

    const created = await this.pool.query<{ requestedAt: string }>(
      `INSERT INTO audit_schema.audit_logs
         (id, actor_id, tenant_id, action, metadata)
       VALUES ($1, $2, $3, 'platform.module.activation-requested', $4::jsonb)
       RETURNING created_at::text AS "requestedAt"`,
      [randomUUID(), actorId, tenantId, JSON.stringify({ moduleKey })],
    );
    return {
      status: 'requested',
      moduleKey,
      requestedAt: created.rows[0].requestedAt,
    };
  }

  /** Câu SELECT dùng chung cho danh sách và chi tiết người dùng; hình dạng một dòng là hợp đồng với giao diện. */
  private static readonly CORE_USER_SELECT = `SELECT id, username, full_name AS "fullName", email, system_role AS "systemRole",
                ARRAY(SELECT role_id::text FROM core_schema.user_roles WHERE user_id=core_schema.users.id) AS "roleIds",
                coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'name',r.name)) FROM core_schema.user_roles ur JOIN core_schema.roles r ON r.id=ur.role_id WHERE ur.user_id=core_schema.users.id),'[]'::jsonb) AS roles,
                ARRAY(SELECT action_key FROM core_schema.user_permission_grants WHERE user_id=core_schema.users.id ORDER BY action_key) AS "directActionKeys",
                status, is_active AS "isActive", created_at AS "createdAt", updated_at AS "updatedAt"
           FROM core_schema.users`;

  async coreUsers(tenantId: string): Promise<unknown[]> {
    return this.withTenantCoreDatabase(
      tenantId,
      async (pool) =>
        (
          await pool.query(
            `${PlatformIdentityService.CORE_USER_SELECT} ORDER BY created_at DESC`,
          )
        ).rows,
    );
  }

  /** Nhật ký "mở khoá đăng nhập bị giới hạn" (hạ tầng audit_schema.audit_logs có sẵn). Lỗi ghi nhật ký không chặn thao tác. */
  async recordLoginUnlock(
    actorId: string,
    tenantId: string | null,
    metadata: { email?: string; ip?: string; clearedKeys: number },
  ): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO audit_schema.audit_logs (id, actor_id, tenant_id, action, metadata)
         VALUES ($1, $2, $3, 'identity.login.unlocked', $4::jsonb)`,
        [randomUUID(), actorId, tenantId, JSON.stringify(metadata)],
      );
    } catch {
      // Nhật ký là phụ: mở khoá vẫn thành công.
    }
  }

  async coreUser(tenantId: string, userId: string): Promise<unknown> {
    uuid(userId);
    return this.withTenantCoreDatabase(tenantId, async (pool) => {
      const row = (
        await pool.query(
          `${PlatformIdentityService.CORE_USER_SELECT} WHERE id=$1`,
          [userId],
        )
      ).rows[0];
      if (!row) throw new NotFoundException('Không tìm thấy người dùng.');
      return row;
    });
  }

  async coreOrganizationSnapshot(tenantId: string): Promise<unknown> {
    return this.withTenantCoreDatabase(tenantId, async (pool) => {
      const [trees, nodeTypes, nodes, assignments, users] = await Promise.all([
        pool.query(
          `SELECT id, code, name, description, is_primary AS "isPrimary", status, layout, created_at AS "createdAt", updated_at AS "updatedAt" FROM core_schema.organization_trees WHERE deleted_at IS NULL ORDER BY is_primary DESC, name`,
        ),
        pool.query(
          `SELECT id, code, name, category, description, sort_order AS "sortOrder", is_system AS "isSystem", is_active AS "isActive", created_at AS "createdAt", updated_at AS "updatedAt" FROM core_schema.organization_node_types WHERE deleted_at IS NULL ORDER BY category, sort_order, name`,
        ),
        pool.query(
          `SELECT id, tree_id AS "treeId", parent_id AS "parentId", head_position_id AS "headPositionId", category, node_type_id AS "nodeTypeId", code, name, description, sort_order AS "sortOrder", status, metadata, created_at AS "createdAt", updated_at AS "updatedAt" FROM core_schema.organization_nodes WHERE deleted_at IS NULL ORDER BY sort_order, name`,
        ),
        pool.query(
          `SELECT id, node_id AS "nodeId", user_id AS "userId", is_primary AS "isPrimary", start_date AS "startDate", end_date AS "endDate", note, status, created_at AS "createdAt", updated_at AS "updatedAt" FROM core_schema.organization_node_assignments WHERE deleted_at IS NULL ORDER BY created_at DESC`,
        ),
        pool.query(
          `SELECT id, full_name AS "fullName", email FROM core_schema.users WHERE status = 'active' AND is_active = true ORDER BY full_name`,
        ),
      ]);
      return {
        trees: trees.rows,
        nodeTypes: nodeTypes.rows,
        nodes: nodes.rows,
        assignments: assignments.rows,
        users: users.rows,
      };
    });
  }

  /** Ảnh sơ đồ tổ chức đã dựng cho lời gọi nội bộ, theo tenant (xem `tenantOrganizationSnapshotForService`). */
  private readonly serviceOrganizationSnapshots = new Map<string, { at: number; value: Promise<unknown> }>();

  /**
   * Như `tenantOrganizationSnapshot`, cho lời gọi NỘI BỘ giữa dịch vụ (Procedure, HRM, Workspace, CRM, worker...): giữ
   * {@link SERVICE_ORGANIZATION_SNAPSHOT_TTL_MS} theo tenant và dùng chung một lần dựng cho các lời gọi đồng thời. Mỗi lần dựng tốn
   * 6 truy vấn trên DB tenant; các phân hệ hỏi ảnh này rất dày (Procedure hỏi ở mỗi lượt khởi tạo/định tuyến) và bản thân chúng
   * đã giữ 15–60 giây. Đổi sơ đồ tổ chức có hiệu lực với lời gọi nội bộ sau tối đa 10 giây; màn hình người dùng
   * (`v1/tenant-organization/snapshot`) vẫn đọc thẳng. Lỗi không được giữ.
   */
  async tenantOrganizationSnapshotForService(tenantId: string): Promise<unknown> {
    const now = Date.now();
    const cached = this.serviceOrganizationSnapshots.get(tenantId);
    if (cached && now - cached.at < SERVICE_ORGANIZATION_SNAPSHOT_TTL_MS) return cached.value;
    const value = this.tenantOrganizationSnapshot(tenantId);
    const entry = { at: now, value };
    if (this.serviceOrganizationSnapshots.size >= 500 && !this.serviceOrganizationSnapshots.has(tenantId))
      this.serviceOrganizationSnapshots.delete(this.serviceOrganizationSnapshots.keys().next().value as string);
    this.serviceOrganizationSnapshots.set(tenantId, entry);
    value.catch(() => {
      if (this.serviceOrganizationSnapshots.get(tenantId) === entry) this.serviceOrganizationSnapshots.delete(tenantId);
    });
    return value;
  }

  /** Compatibility view for modules using units and members over the core node model. */
  async tenantOrganizationSnapshot(tenantId: string): Promise<unknown> {
    return this.withTenantCoreDatabase(tenantId, async (pool) => {
      // Tenant không bật HRM thì không có hrm_schema: JOIN thẳng sẽ lỗi
      // "relation does not exist" và làm hỏng mọi bên đọc sơ đồ tổ chức.
      const hrmProfiles = await pool.query<{ exists: boolean }>(
        `SELECT to_regclass('hrm_schema.employee_profiles') IS NOT NULL AS "exists"`,
      );
      const hasHrmProfiles = hrmProfiles.rows[0]?.exists === true;
      const profileColumns = hasHrmProfiles
        ? `ep.employee_code AS "employeeCode", ep.employment_status AS "employmentStatus"`
        : `NULL::text AS "employeeCode", NULL::text AS "employmentStatus"`;
      const profileJoin = hasHrmProfiles
        ? `LEFT JOIN hrm_schema.employee_profiles ep ON ep.employee_id = e.id AND ep.deleted_at IS NULL`
        : '';
      const [nodeTypes, nodes, assignments, trees, formerUsers, unplacedUsers] = await Promise.all([
        pool.query(`SELECT id, code AS key, name, category, created_at AS "createdAt" FROM core_schema.organization_node_types WHERE deleted_at IS NULL AND is_active = true ORDER BY sort_order, name`),
        pool.query(`SELECT n.id, n.tree_id AS "treeId", n.code, n.name, n.category, n.node_type_id AS "typeId", n.head_position_id AS "headPositionId", n.reports_to_position_id AS "reportsToPositionId", COALESCE(nt.name, CASE WHEN n.category = 'position' THEN 'Chức danh' ELSE 'Đơn vị' END) AS "typeName", COALESCE(n.category, nt.category, 'unit') AS "typeCategory", n.parent_id AS "parentId", n.sort_order AS "sortOrder", n.created_at AS "createdAt", n.updated_at AS "updatedAt" FROM core_schema.organization_nodes n LEFT JOIN core_schema.organization_node_types nt ON nt.id = n.node_type_id WHERE n.deleted_at IS NULL ORDER BY n.sort_order, n.name`),
        pool.query(`
          SELECT a.id AS "assignmentId", a.node_id AS "unitId", a.user_id AS "userId", a.employee_id AS "employeeId",
                 a.is_primary AS "isHead", a.reports_to_position_override_id AS "reportsToPositionOverrideId",
                 u.full_name AS "displayName", u.email,
                 e.id AS "resolvedEmployeeId", ${profileColumns}
          FROM core_schema.organization_node_assignments a
          JOIN core_schema.users u ON u.id = a.user_id
          -- Hai nhánh loại trừ nhau (có employee_id hay không) tách thành hai phép nối có chỉ mục: một phép nối có OR buộc
          -- Postgres so từng phân công với mọi nhân sự (phân công × nhân sự phép so).
          LEFT JOIN core_schema.employees e_by_id ON e_by_id.id = a.employee_id
          LEFT JOIN core_schema.employees e_by_user ON a.employee_id IS NULL AND e_by_user.user_id = a.user_id AND e_by_user.deleted_at IS NULL
          CROSS JOIN LATERAL (SELECT COALESCE(e_by_id.id, e_by_user.id) AS id) e
          ${profileJoin}
          WHERE a.deleted_at IS NULL AND a.status = 'active' AND u.status = 'active' AND u.is_active = true
        `),
        pool.query(`SELECT id, code, name, description, is_primary AS "isPrimary" FROM core_schema.organization_trees WHERE deleted_at IS NULL ORDER BY is_primary DESC, name`),
        // Người đã nghỉ (tài khoản khoá, còn liên kết nhân viên): chỉ tên và mã để module hiện tên
        // trên dữ liệu cũ. Không vào `members`, nên không vào ô chọn, phạm vi hay người nhận.
        pool.query<{ userId: string; displayName: string; employeeCode: string | null }>(`
          SELECT DISTINCT ON (u.id) u.id AS "userId", COALESCE(NULLIF(btrim(u.full_name), ''), e.full_name) AS "displayName",
                 ${hasHrmProfiles ? 'ep.employee_code' : 'NULL::text'} AS "employeeCode"
          FROM core_schema.users u
          JOIN core_schema.employees e ON e.user_id = u.id AND e.deleted_at IS NULL
          ${profileJoin}
          WHERE NOT (u.status = 'active' AND u.is_active = true)
          ORDER BY u.id
        `),
        // Người đang làm nhưng chưa được xếp vào sơ đồ tổ chức (tenant chưa dựng sơ đồ, tài khoản quản trị...): không
        // có ở `members`, nên các module không tra được tên và ô chọn người trống.
        pool.query<{ userId: string; displayName: string; email: string }>(`
          SELECT u.id AS "userId", COALESCE(NULLIF(btrim(u.full_name), ''), u.email) AS "displayName", u.email
          FROM core_schema.users u
          WHERE u.status = 'active' AND u.is_active = true
            AND NOT EXISTS (
              SELECT 1 FROM core_schema.organization_node_assignments a
              WHERE a.user_id = u.id AND a.deleted_at IS NULL AND a.status = 'active')
          ORDER BY u.full_name, u.id
        `),
      ]);
      // Người được bổ nhiệm vào node CHỨC DANH, nên `unitId` ở đây là id node
      // chức danh. Giữ nguyên tên trường để không phá consumer cũ, đồng thời
      // bổ sung `positionId`/`positionName` cho bên nào cần tầng chức danh.
      const nodeById = new Map(nodes.rows.map((node) => [node.id, node]));
      const members = assignments.rows.map((assignment) => {
        const node = nodeById.get(assignment.unitId);
        const isPosition = node?.typeCategory === 'position';
        return {
          membershipId: assignment.userId,
          userId: assignment.userId,
          employeeId: assignment.employeeId ?? assignment.resolvedEmployeeId ?? undefined,
          employeeCode: assignment.employeeCode ?? undefined,
          employmentStatus: assignment.employmentStatus ?? undefined,
          displayName: assignment.displayName,
          email: assignment.email,
          unitId: assignment.unitId,
          positionId: isPosition ? assignment.unitId : undefined,
          positionName: isPosition ? node?.name : undefined,
          isHead: assignment.isHead,
          assignmentId: assignment.assignmentId,
          reportsToPositionOverrideId: assignment.reportsToPositionOverrideId ?? undefined,
        };
      });
      const byUnit = new Map<string, typeof members>();
      for (const member of members) byUnit.set(member.unitId, [...(byUnit.get(member.unitId) ?? []), member]);

      // Chức danh phụ trách của một đơn vị nằm ở node con, không nằm trên chính
      // node đơn vị. Không tra ngược như thế này thì mọi đơn vị đều hiện "Chưa
      // có người phụ trách" dù thực tế đã có trưởng.
      const headOfUnit = new Map<string, (typeof members)[number]>();
      // Ưu tiên chức danh quản lý được chọn tường minh (headPositionId)
      for (const node of nodes.rows) {
        if (node.typeCategory === 'unit' && node.headPositionId) {
          const headPosMembers = byUnit.get(node.headPositionId) ?? [];
          const primary = headPosMembers.find((m) => m.isHead) ?? headPosMembers[0];
          if (primary) headOfUnit.set(node.id, primary);
        }
      }
      for (const node of nodes.rows) {
        if (node.typeCategory !== 'position' || !node.parentId) continue;
        if (headOfUnit.has(node.parentId)) continue;
        const head = (byUnit.get(node.id) ?? []).find((member) => member.isHead);
        if (head && !headOfUnit.has(node.parentId)) headOfUnit.set(node.parentId, head);
      }

      const membershipSubjects: Record<string, { organizationUnitIds: string[]; positionIds: string[] }> = {};
      for (const member of members) {
        const subject = membershipSubjects[member.membershipId] ?? { organizationUnitIds: [], positionIds: [] };
        // `organizationUnitIds` giữ nguyên id node được bổ nhiệm: ma trận RCSI
        // đã công bố đang trỏ tới các id này với subjectType 'organization_unit'.
        // Đổi ngữ nghĩa ở đây là làm hỏng mọi quy trình đã công bố.
        if (!subject.organizationUnitIds.includes(member.unitId)) subject.organizationUnitIds.push(member.unitId);
        if (member.positionId && !subject.positionIds.includes(member.positionId)) {
          subject.positionIds.push(member.positionId);
        }
        membershipSubjects[member.membershipId] = subject;
      }

      return {
        version: 1 as const,
        source: 'tenant-core' as const,
        tenantId, generatedAt: new Date().toISOString(),
        unitTypes: nodeTypes.rows.map((type) => ({ ...type, usageCount: 0 })),
        trees: trees.rows,
        // `units` vẫn chứa MỌI node, kể cả chức danh: sơ đồ tổ chức của Tenant
        // Portal và cột "Đơn vị phụ trách" của Bảo trì đang đọc theo hình dạng
        // này. Bên nào cần tách tầng chức danh thì lọc theo `typeCategory`.
        units: nodes.rows.map((node) => {
          const unitMembers = byUnit.get(node.id) ?? [];
          const head = unitMembers.find((member) => member.isHead) ?? headOfUnit.get(node.id);
          return {
            ...node,
            treeId: node.treeId,
            parentId: node.parentId ?? undefined,
            headMembershipId: head?.membershipId,
            headName: head?.displayName,
            memberCount: unitMembers.length,
          };
        }),
        positions: nodes.rows
          .filter((node) => node.typeCategory === 'position' && node.parentId)
          .map((node) => ({
            id: node.id,
            key: node.code,
            name: node.name,
            unitId: node.parentId as string,
            treeId: node.treeId,
            sortOrder: node.sortOrder,
            reportsToPositionId: node.reportsToPositionId ?? undefined,
            createdAt: node.createdAt,
          })),
        members,
        formerMembers: formerUsers.rows.map((user) => ({
          userId: user.userId,
          displayName: user.displayName,
          employeeCode: user.employeeCode ?? undefined,
          inactive: true as const,
        })),
        // Chỉ để hiện tên và chọn người; không có phạm vi, chức danh hay quan hệ báo cáo.
        otherMembers: unplacedUsers.rows,
        membershipSubjects,
      };
    });
  }

  /**
   * Tên hiển thị tối thiểu của mọi người dùng trong tenant (đang làm lẫn đã nghỉ) để các màn hiện tên thay cho mã.
   * Chỉ id và tên: không email, vai trò hay quyền.
   */
  async tenantUserNames(tenantId: string): Promise<{ people: { userId: string; displayName: string; inactive?: true }[] }> {
    return this.withTenantCoreDatabase(tenantId, async (pool) => {
      const result = await pool.query<{ userId: string; displayName: string | null; active: boolean }>(
        `SELECT u.id AS "userId",
                COALESCE(NULLIF(btrim(u.full_name), ''), NULLIF(btrim(e.full_name), ''), u.email) AS "displayName",
                (u.status = 'active' AND u.is_active = true) AS active
           FROM core_schema.users u
           LEFT JOIN LATERAL (
             SELECT full_name FROM core_schema.employees WHERE user_id = u.id AND deleted_at IS NULL LIMIT 1
           ) e ON true
          ORDER BY u.full_name, u.id`,
      );
      return {
        people: result.rows
          .filter((row) => row.displayName)
          .map((row) => ({ userId: row.userId, displayName: row.displayName as string, ...(row.active ? {} : { inactive: true as const }) })),
      };
    });
  }

  /**
   * Chuỗi quản lý của một người, theo quan hệ "Báo cáo cho" giữa các chức danh.
   *
   * Gốc là chức danh được chỉ định (nếu người đó đang giữ), không thì chức danh
   * chính (`is_primary`), không nữa thì phân công sớm nhất. Ô ghi đè trên phân
   * công thắng giá trị của chức danh. Mỗi mắt xích kèm danh sách người đang giữ
   * — rỗng nghĩa là chức danh trống, bên gọi tự quyết leo tiếp.
   *
   * Chỉ tính phân công còn hiệu lực theo ngày: người đã hết nhiệm kỳ không được
   * phân giải thành người duyệt.
   */
  async managerChain(
    tenantId: string,
    userId: string,
    positionId?: string,
    onDate?: string,
  ): Promise<{
    initiatorPositionId: string | null;
    chain: { positionId: string; positionName: string; holderUserIds: string[]; actingUserId?: string }[];
  }> {
    return this.withTenantCoreDatabase(tenantId, async (pool) => {
      const base = await this.positionManagerChain(pool, userId, positionId);
      // Lệnh điều động đang hiệu lực vào ngày xét: quản lý trực tiếp tạm thời đứng đầu chuỗi (đúng người đó), rồi mới tới
      // chuỗi "Báo cáo cho" cũ (người duyệt dự phòng khi bên gọi cần leo tiếp).
      const acting = await actingManagerOn(pool, userId, onDate && /^\d{4}-\d{2}-\d{2}$/.test(onDate) ? onDate : vietnamToday());
      if (!acting) return base;
      const position = await pool.query<{ id: string; name: string }>(
        `SELECT n.id, n.name
           FROM core_schema.organization_node_assignments a
           JOIN core_schema.organization_nodes n ON n.id = a.node_id AND n.deleted_at IS NULL AND n.category = 'position'
          WHERE a.user_id = $1 AND a.deleted_at IS NULL AND a.status = 'active'
            AND (a.start_date IS NULL OR a.start_date <= CURRENT_DATE)
            AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)
          ORDER BY a.is_primary DESC, a.created_at LIMIT 1`,
        [acting.managerUserId],
      );
      const managerPosition = position.rows[0];
      return {
        initiatorPositionId: base.initiatorPositionId,
        chain: [
          {
            positionId: managerPosition?.id ?? `acting:${acting.id}`,
            positionName: `${acting.managerName ?? managerPosition?.name ?? 'Quản lý'} (quản lý trực tiếp tạm thời)`,
            holderUserIds: [acting.managerUserId],
            actingUserId: acting.managerUserId,
          },
          ...base.chain,
        ],
      };
    });
  }

  /** HRM ghi/sửa/gỡ một khoảng quản lý trực tiếp tạm thời (lệnh điều động). Core là nơi duy nhất ghi bảng này. */
  async applyActingManager(tenantId: string, input: Record<string, unknown> | null | undefined) {
    const command = parseActingManagerCommand(input);
    return this.withTenantCoreDatabase(tenantId, (pool) => upsertActingManager(pool, command));
  }

  /** Các khoảng quản lý trực tiếp tạm thời đang hiệu lực (lọc theo người, ngày, hoặc chưa kết thúc từ ngày). */
  async actingManagers(
    tenantId: string,
    filter: { userId?: string; onDate?: string; fromDate?: string },
  ) {
    return this.withTenantCoreDatabase(tenantId, (pool) => listActingManagers(pool, filter));
  }

  /** Chuỗi "Báo cáo cho" theo chức danh (chưa tính quản lý tạm thời). */
  private async positionManagerChain(
    pool: ReturnType<typeof createPostgresPool>,
    userId: string,
    positionId?: string,
  ): Promise<{
    initiatorPositionId: string | null;
    chain: { positionId: string; positionName: string; holderUserIds: string[]; actingUserId?: string }[];
  }> {
    {
      const active = `a.deleted_at IS NULL AND a.status = 'active'
        AND (a.start_date IS NULL OR a.start_date <= CURRENT_DATE)
        AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)`;
      const own = await pool.query<{ nodeId: string; isPrimary: boolean; overrideId: string | null }>(
        `SELECT a.node_id AS "nodeId", a.is_primary AS "isPrimary", a.reports_to_position_override_id AS "overrideId"
           FROM core_schema.organization_node_assignments a
           JOIN core_schema.organization_nodes n ON n.id = a.node_id AND n.deleted_at IS NULL AND n.category = 'position'
          WHERE a.user_id = $1 AND ${active}
          ORDER BY a.is_primary DESC, a.created_at`,
        [userId],
      );
      const origin =
        own.rows.find((row) => positionId && row.nodeId === positionId) ?? own.rows[0];
      if (!origin) return { initiatorPositionId: null, chain: [] };

      const positions = await pool.query<{ id: string; name: string; reportsTo: string | null }>(
        `SELECT id, name, reports_to_position_id AS "reportsTo"
           FROM core_schema.organization_nodes
          WHERE deleted_at IS NULL AND category = 'position'`,
      );
      const holders = await pool.query<{ nodeId: string; userId: string }>(
        `SELECT a.node_id AS "nodeId", a.user_id AS "userId"
           FROM core_schema.organization_node_assignments a
           JOIN core_schema.users u ON u.id = a.user_id AND u.status = 'active' AND u.is_active = true
          WHERE ${active}`,
      );
      const byId = new Map(positions.rows.map((row) => [row.id, row]));
      const holdersOf = new Map<string, string[]>();
      for (const row of holders.rows) {
        holdersOf.set(row.nodeId, [...(holdersOf.get(row.nodeId) ?? []), row.userId]);
      }

      const chain: { positionId: string; positionName: string; holderUserIds: string[]; actingUserId?: string }[] = [];
      const seen = new Set<string>([origin.nodeId]);
      let cursor = origin.overrideId ?? byId.get(origin.nodeId)?.reportsTo ?? null;
      // Chặn vòng lặp dù ghi đã kiểm: dữ liệu cũ hoặc sửa tay có thể vẫn lọt.
      while (cursor && !seen.has(cursor) && chain.length < 50) {
        seen.add(cursor);
        const position = byId.get(cursor);
        if (!position) break;
        chain.push({
          positionId: position.id,
          positionName: position.name,
          holderUserIds: [...new Set(holdersOf.get(position.id) ?? [])],
        });
        cursor = position.reportsTo;
      }
      return { initiatorPositionId: origin.nodeId, chain };
    }
  }

  /**
   * Đặt "Báo cáo cho" của một chức danh.
   *
   * Phải là chức danh, cùng sơ đồ tổ chức, không trỏ vào chính nó và không tạo
   * vòng — một vòng khiến chuỗi quản lý không bao giờ lên tới gốc.
   */
  /**
   * Ghi nhật ký thay đổi cây tổ chức ảnh hưởng chuỗi duyệt (gán người, đổi "báo cáo cho") vào `authorization_audit`.
   * Chạy sau khi ghi, ngoài giao dịch của thao tác; lỗi ghi nhật ký không được làm hỏng thao tác đã xong.
   */
  private async auditOrganization(
    pool: Pick<PostgresClient, 'query'>,
    actorId: string | undefined,
    operation: string,
    subjectId: string,
    before: unknown,
    after: unknown,
  ): Promise<void> {
    if (!actorId || !/^[0-9a-f-]{36}$/i.test(subjectId)) return;
    try {
      await this.authorization.audit(pool as PostgresClient, actorId, operation, subjectId, before, after);
    } catch {
      /* Nhật ký là phụ trợ. */
    }
  }

  async setPositionReportsTo(
    tenantId: string,
    positionId: string,
    reportsToPositionId: string | null,
    actorId?: string,
  ): Promise<{ id: string; reportsToPositionId: string | null }> {
    return this.withTenantCoreDatabase(tenantId, async (pool) => {
      const target = reportsToPositionId?.trim() || null;
      const nodes = await pool.query<{ id: string; treeId: string; category: string; reportsTo: string | null }>(
        `SELECT id, tree_id AS "treeId", category, reports_to_position_id AS "reportsTo"
           FROM core_schema.organization_nodes WHERE deleted_at IS NULL`,
      );
      const byId = new Map(nodes.rows.map((row) => [row.id, row]));
      const position = byId.get(positionId);
      if (!position || position.category !== 'position') {
        throw new NotFoundException('Không tìm thấy chức danh.');
      }
      if (target) {
        const manager = byId.get(target);
        if (!manager || manager.category !== 'position') {
          throw new BadRequestException('"Báo cáo cho" phải là một chức danh.');
        }
        // Chỉ cùng sơ đồ tổ chức (chờ chốt Q14).
        if (manager.treeId !== position.treeId) {
          throw new BadRequestException('"Báo cáo cho" phải là chức danh cùng sơ đồ tổ chức.');
        }
        if (target === positionId) {
          throw new BadRequestException('Chức danh không thể báo cáo cho chính nó.');
        }
        let cursor: string | null = manager.reportsTo;
        const seen = new Set<string>([target]);
        while (cursor && !seen.has(cursor)) {
          if (cursor === positionId) {
            throw new BadRequestException('Không thể tạo vòng lặp "Báo cáo cho" giữa các chức danh.');
          }
          seen.add(cursor);
          cursor = byId.get(cursor)?.reportsTo ?? null;
        }
      }
      await pool.query(
        `UPDATE core_schema.organization_nodes SET reports_to_position_id = $2, updated_at = now() WHERE id = $1`,
        [positionId, target],
      );
      await this.auditOrganization(pool, actorId, 'org.reports_to.update', positionId, { reportsToPositionId: position.reportsTo }, { reportsToPositionId: target });
      return { id: positionId, reportsToPositionId: target };
    });
  }

  /** Ô ghi đè quản lý trực tiếp trên một phân công — trỏ vào CHỨC DANH, không vào người. */
  async setAssignmentReportsToOverride(
    tenantId: string,
    assignmentId: string,
    reportsToPositionId: string | null,
  ): Promise<{ id: string; reportsToPositionOverrideId: string | null }> {
    return this.withTenantCoreDatabase(tenantId, async (pool) => {
      const target = reportsToPositionId?.trim() || null;
      const assignment = await pool.query<{ nodeId: string }>(
        `SELECT node_id AS "nodeId" FROM core_schema.organization_node_assignments WHERE id = $1 AND deleted_at IS NULL`,
        [assignmentId],
      );
      const nodeId = assignment.rows[0]?.nodeId;
      if (!nodeId) throw new NotFoundException('Không tìm thấy bổ nhiệm.');
      if (target) {
        if (target === nodeId) {
          throw new BadRequestException('Không thể báo cáo cho chính chức danh đang giữ.');
        }
        const manager = await pool.query<{ category: string }>(
          `SELECT category FROM core_schema.organization_nodes WHERE id = $1 AND deleted_at IS NULL`,
          [target],
        );
        if (manager.rows[0]?.category !== 'position') {
          throw new BadRequestException('Ô ghi đè phải chọn một chức danh.');
        }
      }
      await pool.query(
        `UPDATE core_schema.organization_node_assignments
            SET reports_to_position_override_id = $2, updated_at = now() WHERE id = $1`,
        [assignmentId, target],
      );
      return { id: assignmentId, reportsToPositionOverrideId: target };
    });
  }

  /**
   * Áp dụng một quyết định nhân sự của HRM lên phân công chức danh.
   *
   * HRM giữ quyết định (số, lý do, người quản lý, lương); Core giữ phân công và
   * là nơi duy nhất ghi `organization_node_assignments`. `decisionId` là khóa
   * idempotent: thử lại sau lỗi mạng trả lại phân công đã tạo thay vì tạo thêm.
   *
   * - ASSIGN: giao chức danh `nodeId` từ `effectiveDate`. `endCurrent` kết thúc
   *   phân công chính hiện tại (bổ nhiệm, thăng chức, điều chuyển); để false với
   *   kiêm nhiệm. `isPrimary` đặt chức danh mới làm chức danh chính.
   * - END: kết thúc phân công `nodeId` (mặc định phân công chính) từ ngày trước
   *   `effectiveDate` (miễn nhiệm).
   */
  async applyAppointment(
    tenantId: string,
    input: {
      decisionId?: string;
      action?: 'ASSIGN' | 'END';
      userId?: string;
      nodeId?: string | null;
      effectiveDate?: string;
      isPrimary?: boolean;
      endCurrent?: boolean;
      note?: string | null;
    },
  ): Promise<{
    assignmentId: string | null;
    endedAssignmentIds: string[];
    replayed: boolean;
  }> {
    const need = (value: unknown, label: string) => {
      const text = optionalString(value);
      if (!text) throw new BadRequestException(`Thiếu ${label}.`);
      return text;
    };
    const decisionId = uuid(need(input.decisionId, 'Quyết định'));
    const userId = uuid(need(input.userId, 'Người dùng'));
    const effectiveDate = need(input.effectiveDate, 'Ngày hiệu lực');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate))
      throw new BadRequestException('Ngày hiệu lực không hợp lệ.');
    const action = input.action;
    if (action !== 'ASSIGN' && action !== 'END')
      throw new BadRequestException('Hành động bổ nhiệm không hợp lệ.');
    const nodeId = input.nodeId ? uuid(input.nodeId) : null;
    if (action === 'ASSIGN' && !nodeId)
      throw new BadRequestException('Thiếu chức danh cần bổ nhiệm.');
    const note = nullableString(input.note);

    return this.withTenantCoreDatabase(tenantId, async (pool) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Khóa theo người để hai quyết định đồng thời của cùng một người xếp hàng.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          `appointment:${userId}`,
        ]);
        const replay = await client.query<{ id: string }>(
          `SELECT id FROM core_schema.organization_node_assignments
            WHERE source_decision_id = $1 AND deleted_at IS NULL`,
          [decisionId],
        );
        if (replay.rows[0]) {
          await client.query('COMMIT');
          return {
            assignmentId: replay.rows[0].id,
            endedAssignmentIds: [],
            replayed: true,
          };
        }

        const active = await client.query<{
          id: string;
          nodeId: string;
          isPrimary: boolean;
          startDate: string | null;
        }>(
          `SELECT id, node_id AS "nodeId", is_primary AS "isPrimary", start_date::text AS "startDate"
             FROM core_schema.organization_node_assignments
            WHERE user_id = $1 AND deleted_at IS NULL AND status = 'active'
              AND (end_date IS NULL OR end_date >= $2::date)
            ORDER BY is_primary DESC, created_at
            FOR UPDATE`,
          [userId, effectiveDate],
        );
        const endAssignments = async (
          rows: { id: string; startDate: string | null }[],
        ) => {
          const ids: string[] = [];
          for (const row of rows) {
            // end_date không được trước start_date; kết thúc trong tương lai vẫn
            // giữ 'active' để phân công còn hiệu lực đến hết ngày đó.
            const ended = await client.query<{ id: string }>(
              `UPDATE core_schema.organization_node_assignments
                  SET end_date = GREATEST(COALESCE(start_date, $2::date - 1), $2::date - 1),
                      status = CASE WHEN GREATEST(COALESCE(start_date, $2::date - 1), $2::date - 1) < CURRENT_DATE
                                    THEN 'ended' ELSE status END,
                      is_primary = false,
                      updated_at = now()
                WHERE id = $1 RETURNING id`,
              [row.id, effectiveDate],
            );
            if (ended.rows[0]) ids.push(ended.rows[0].id);
          }
          return ids;
        };

        if (action === 'END') {
          const targets = nodeId
            ? active.rows.filter((row) => row.nodeId === nodeId)
            : active.rows.filter((row) => row.isPrimary).slice(0, 1);
          if (!targets.length)
            throw new BadRequestException('Người dùng không có phân công đang hiệu lực để kết thúc.');
          const endedAssignmentIds = await endAssignments(targets);
          await client.query('COMMIT');
          return { assignmentId: null, endedAssignmentIds, replayed: false };
        }

        await validateAssignment(client, nodeId as string, userId, effectiveDate, null);
        if (active.rows.some((row) => row.nodeId === nodeId))
          throw new BadRequestException('Người dùng đang giữ chức danh này.');
        const endedAssignmentIds = input.endCurrent
          ? await endAssignments(active.rows.filter((row) => row.isPrimary))
          : [];
        const makePrimary = input.isPrimary === true || input.endCurrent === true;
        if (makePrimary && !input.endCurrent)
          await client.query(
            `UPDATE core_schema.organization_node_assignments
                SET is_primary = false, updated_at = now()
              WHERE user_id = $1 AND deleted_at IS NULL AND status = 'active'`,
            [userId],
          );
        const employee = await client.query<{ id: string }>(
          `SELECT id FROM core_schema.employees WHERE user_id = $1 AND deleted_at IS NULL LIMIT 1`,
          [userId],
        );
        const assignmentId = randomUUID();
        await client.query(
          `INSERT INTO core_schema.organization_node_assignments
             (id, node_id, user_id, employee_id, is_primary, start_date, note, status, source_decision_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8)`,
          [
            assignmentId,
            nodeId,
            userId,
            employee.rows[0]?.id ?? null,
            makePrimary,
            effectiveDate,
            note,
            decisionId,
          ],
        );
        await client.query('COMMIT');
        return { assignmentId, endedAssignmentIds, replayed: false };
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    });
  }

  /**
   * Returns an organization tree in a render-ready shape.
   * Node types and active user assignments are joined here so consumers do not
   * need to recreate the organization model from the administrative snapshot.
   */
  async organizationTree(tenantId: string, treeId: string): Promise<unknown> {
    return this.withTenantCoreDatabase(tenantId, async (pool) => {
      const treeResult = await pool.query<OrganizationTreeRow>(
        `SELECT id, code, name
           FROM core_schema.organization_trees
          WHERE id = $1
            AND deleted_at IS NULL
          LIMIT 1`,
        [treeId],
      );
      const tree = treeResult.rows[0];
      if (!tree)
        throw new NotFoundException('Không tìm thấy cây sơ đồ tổ chức.');

      const nodeResult = await pool.query<OrganizationTreeNodeRow>(
        `SELECT n.id,
                n.parent_id AS "parentId",
                n.code,
                n.name,
                n.category,
                t.id AS "typeId",
                t.code AS "typeCode",
                COALESCE(t.name, CASE WHEN n.category = 'position' THEN 'Chức danh' ELSE 'Đơn vị' END) AS "typeName",
                COALESCE(n.category, t.category, 'unit') AS "typeCategory",
                COALESCE(
                  json_agg(
                    json_build_object(
                      'id', u.id,
                      'name', u.full_name,
                      'email', u.email,
                      'isPrimary', a.is_primary
                    )
                    ORDER BY a.is_primary DESC, u.full_name
                  ) FILTER (WHERE u.id IS NOT NULL),
                  '[]'::json
                ) AS assignees
           FROM core_schema.organization_nodes n
           LEFT JOIN core_schema.organization_node_types t
             ON t.id = n.node_type_id
            AND t.deleted_at IS NULL
           LEFT JOIN core_schema.organization_node_assignments a
             ON a.node_id = n.id
            AND a.status = 'active'
            AND a.deleted_at IS NULL
            AND (a.start_date IS NULL OR a.start_date <= CURRENT_DATE)
            AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)
           LEFT JOIN core_schema.users u
             ON u.id = a.user_id
            AND u.status = 'active'
            AND u.is_active = true
          WHERE n.tree_id = $1
            AND n.status = 'active'
            AND n.deleted_at IS NULL
          GROUP BY n.id, n.parent_id, n.code, n.name, n.category,
                   t.id, t.code, t.name, t.category, n.sort_order
          ORDER BY n.sort_order, n.name`,
        [tree.id],
      );

      return {
        id: tree.id,
        code: tree.code,
        name: tree.name,
        nodes: toOrganizationTree(nodeResult.rows),
      };
    });
  }

  async organizationTrees(tenantId: string): Promise<unknown> {
    return this.withTenantCoreDatabase(tenantId, async (pool) => {
      const result = await pool.query<OrganizationTreeRow>(
        `SELECT id, code, name
           FROM core_schema.organization_trees
          WHERE deleted_at IS NULL
          ORDER BY name`,
      );
      return { trees: result.rows };
    });
  }

  async listCoreOrganizationResource(
    tenantId: string,
    resource: string,
  ): Promise<unknown> {
    const snapshot = (await this.coreOrganizationSnapshot(tenantId)) as Record<
      string,
      unknown
    >;
    const fields: Record<string, string> = {
      trees: 'trees',
      'node-types': 'nodeTypes',
      nodes: 'nodes',
      assignments: 'assignments',
    };
    const field = fields[resource];
    if (!field)
      throw new NotFoundException('Tài nguyên sơ đồ tổ chức không hợp lệ.');
    return { [field]: snapshot[field] };
  }

  async createCoreOrganizationResource(
    tenantId: string,
    resource: string,
    data: Record<string, unknown>,
  ): Promise<unknown> {
    const action: Record<string, string> = {
      trees: 'create-tree',
      'node-types': 'create-type',
      nodes: 'create-node',
      assignments: 'assign-user',
    };
    if (!action[resource])
      throw new NotFoundException('Tài nguyên sơ đồ tổ chức không hợp lệ.');
    return this.mutateCoreOrganization(tenantId, {
      action: action[resource],
      data,
    });
  }

  async updateCoreOrganizationResource(
    tenantId: string,
    resource: string,
    id: string,
    data: Record<string, unknown>,
  ): Promise<unknown> {
    const action: Record<string, string> = {
      trees: 'update-tree',
      'node-types': 'update-type',
      nodes: 'update-node',
      assignments: 'update-assignment',
    };
    if (!action[resource])
      throw new NotFoundException('Tài nguyên sơ đồ tổ chức không hợp lệ.');
    return this.mutateCoreOrganization(tenantId, {
      action: action[resource],
      id,
      data,
    });
  }

  async saveCoreOrganizationTreeLayout(
    tenantId: string,
    treeId: string,
    input: unknown,
  ): Promise<{ status: 'saved'; updatedAt: string }> {
    const positions = organizationTreePositions(input);
    return this.withTenantCoreDatabase(tenantId, async (pool) => {
      const nodes = await pool.query<{ id: string }>(
        `SELECT id
           FROM core_schema.organization_nodes
          WHERE tree_id = $1 AND deleted_at IS NULL`,
        [treeId],
      );
      const nodeIds = new Set(nodes.rows.map((node) => node.id));
      const unknownNode = Object.keys(positions).find((id) => !nodeIds.has(id));
      if (unknownNode) {
        throw new BadRequestException(
          'Layout chứa node không thuộc sơ đồ đang lưu.',
        );
      }
      const result = await pool.query<{ updatedAt: string }>(
        `UPDATE core_schema.organization_trees
            SET layout = $2::jsonb, updated_at = now()
          WHERE id = $1 AND deleted_at IS NULL
          RETURNING updated_at AS "updatedAt"`,
        [treeId, JSON.stringify({ version: 1, positions })],
      );
      if (!result.rows[0])
        throw new NotFoundException('Không tìm thấy sơ đồ tổ chức.');
      return { status: 'saved', updatedAt: result.rows[0].updatedAt };
    });
  }

  async softDeleteCoreOrganizationResource(
    tenantId: string,
    resource: string,
    id: string,
  ): Promise<{ status: 'deleted' }> {
    return this.withTenantCoreDatabase(tenantId, async (pool) => {
      const target = requireOrganizationResource(resource);
      if (resource === 'trees') {
        const dependent = await pool.query(
          'SELECT 1 FROM core_schema.organization_nodes WHERE tree_id=$1 AND deleted_at IS NULL LIMIT 1',
          [id],
        );
        if (dependent.rowCount)
          throw new BadRequestException(
            'Không thể xóa sơ đồ còn node đang hoạt động.',
          );
      }
      if (resource === 'node-types') {
        const dependent = await pool.query(
          'SELECT 1 FROM core_schema.organization_nodes WHERE node_type_id=$1 AND deleted_at IS NULL LIMIT 1',
          [id],
        );
        if (dependent.rowCount)
          throw new BadRequestException(
            'Không thể xóa loại node đang được sử dụng.',
          );
      }
      if (resource === 'nodes') {
        const dependent = await pool.query(
          'SELECT 1 FROM core_schema.organization_nodes WHERE parent_id=$1 AND deleted_at IS NULL LIMIT 1',
          [id],
        );
        const assigned = await pool.query(
          'SELECT 1 FROM core_schema.organization_node_assignments WHERE node_id=$1 AND deleted_at IS NULL AND status = $2 LIMIT 1',
          [id, 'active'],
        );
        if (dependent.rowCount || assigned.rowCount)
          throw new BadRequestException(
            'Không thể xóa node còn node con hoặc bổ nhiệm hiệu lực.',
          );
      }
      const status = resource === 'assignments' ? 'ended' : 'archived';
      const result = await pool.query(
        `UPDATE core_schema.${target} SET deleted_at=now(), updated_at=now(), status=$2 WHERE id=$1 AND deleted_at IS NULL`,
        [id, status],
      );
      if (!result.rowCount)
        throw new NotFoundException('Không tìm thấy bản ghi đang hoạt động.');
      return { status: 'deleted' };
    });
  }

  async mutateCoreOrganization(
    tenantId: string,
    input: { action?: string; id?: string; data?: Record<string, unknown> },
    actorId?: string,
  ): Promise<unknown> {
    const data = input.data ?? {};
    const action = input.action;
    const required = (value: unknown, label: string) => {
      if (typeof value !== 'string' || !value.trim())
        throw new BadRequestException(`${label} là bắt buộc.`);
      return value.trim();
    };
    return this.withTenantCoreDatabase(tenantId, async (pool) => {
      if (action === 'create-tree') {
        const id = randomUUID();
        const code = required(data.code, 'Mã sơ đồ');
        const name = required(data.name, 'Tên sơ đồ');
        if (data.isPrimary)
          await pool.query(
            'UPDATE core_schema.organization_trees SET is_primary = false WHERE is_primary = true',
          );
        return (
          await pool.query(
            `INSERT INTO core_schema.organization_trees (id, code, name, description, is_primary) VALUES ($1,$2,$3,$4,$5) RETURNING id,code,name,description,is_primary AS "isPrimary",status`,
            [
              id,
              code,
              name,
              typeof data.description === 'string' ? data.description : null,
              data.isPrimary === true,
            ],
          )
        ).rows[0];
      }
      if (action === 'update-tree') {
        const id = required(input.id, 'Sơ đồ');
        if (data.isPrimary === true)
          await pool.query(
            'UPDATE core_schema.organization_trees SET is_primary=false, updated_at=now() WHERE id <> $1 AND is_primary=true AND deleted_at IS NULL',
            [id],
          );
        const result = await pool.query(
          `UPDATE core_schema.organization_trees SET code=coalesce($2,code), name=coalesce($3,name), description=CASE WHEN $4 THEN $5 ELSE description END, is_primary=coalesce($6,is_primary), status=coalesce($7,status), updated_at=now() WHERE id=$1 AND deleted_at IS NULL RETURNING id,code,name,description,is_primary AS "isPrimary",status`,
          [
            id,
            optionalString(data.code),
            optionalString(data.name),
            Object.hasOwn(data, 'description'),
            nullableString(data.description),
            data.isPrimary === undefined ? null : data.isPrimary === true,
            organizationStatus(data.status),
          ],
        );
        if (!result.rows[0])
          throw new NotFoundException('Không tìm thấy sơ đồ.');
        return result.rows[0];
      }
      if (action === 'create-type') {
        const id = randomUUID();
        const category = data.category === 'position' ? 'position' : 'unit';
        return (
          await pool.query(
            `INSERT INTO core_schema.organization_node_types (id,code,name,category) VALUES ($1,$2,$3,$4) RETURNING id,code,name,category,is_system AS "isSystem",is_active AS "isActive"`,
            [
              id,
              required(data.code, 'Mã loại node').toUpperCase(),
              required(data.name, 'Tên loại node'),
              category,
            ],
          )
        ).rows[0];
      }
      if (action === 'update-type') {
        const result = await pool.query(
          `UPDATE core_schema.organization_node_types SET code=coalesce($2,code), name=coalesce($3,name), category=coalesce($4,category), description=CASE WHEN $5 THEN $6 ELSE description END, sort_order=coalesce($7,sort_order), is_active=coalesce($8,is_active), updated_at=now() WHERE id=$1 AND deleted_at IS NULL RETURNING id,code,name,category,description,sort_order AS "sortOrder",is_system AS "isSystem",is_active AS "isActive"`,
          [
            required(input.id, 'Loại node'),
            optionalString(data.code)?.toUpperCase() ?? null,
            optionalString(data.name),
            data.category === undefined ? null : category(data.category),
            Object.hasOwn(data, 'description'),
            nullableString(data.description),
            integerOrNull(data.sortOrder),
            data.isActive === undefined ? null : data.isActive === true,
          ],
        );
        if (!result.rows[0])
          throw new NotFoundException('Không tìm thấy loại node.');
        return result.rows[0];
      }
      if (action === 'create-node') {
        const id = randomUUID();
        const treeId = required(data.treeId, 'Sơ đồ');
        const categoryVal = data.category === 'position' ? 'position' : 'unit';
        const typeId = optionalString(data.nodeTypeId) ?? null;
        const parentId =
          typeof data.parentId === 'string' && data.parentId
            ? data.parentId
            : null;
        if (!parentId) {
          const existingRoot = await pool.query(
            'SELECT 1 FROM core_schema.organization_nodes WHERE tree_id = $1 AND parent_id IS NULL AND deleted_at IS NULL LIMIT 1',
            [treeId],
          );
          if (existingRoot.rowCount) {
            throw new BadRequestException(
              'Mỗi sơ đồ tổ chức chỉ được phép có 1 node gốc. Vui lòng chọn Node cha cho đơn vị này.',
            );
          }
        }
        await validateNodeParent(
          pool,
          treeId,
          parentId,
          id,
        );
        return (
          await pool.query(
            `INSERT INTO core_schema.organization_nodes (id,tree_id,parent_id,category,node_type_id,code,name,description,head_position_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,tree_id AS "treeId",parent_id AS "parentId",category,node_type_id AS "nodeTypeId",code,name,status,head_position_id AS "headPositionId"`,
            [
              id,
              treeId,
              parentId,
              categoryVal,
              typeId,
              required(data.code, 'Mã node'),
              required(data.name, 'Tên node'),
              typeof data.description === 'string' ? data.description : null,
              optionalString(data.headPositionId),
            ],
          )
        ).rows[0];
      }
      if (action === 'update-node') {
        const id = required(input.id, 'Node');
        const current = await pool.query<{
          tree_id: string;
          parent_id: string | null;
        }>(
          'SELECT tree_id,parent_id FROM core_schema.organization_nodes WHERE id=$1 AND deleted_at IS NULL',
          [id],
        );
        if (!current.rows[0])
          throw new NotFoundException('Không tìm thấy node.');
        const treeId = optionalString(data.treeId) ?? current.rows[0].tree_id;
        const parentId = Object.hasOwn(data, 'parentId')
          ? nullableString(data.parentId)
          : current.rows[0].parent_id;
        if (treeId !== current.rows[0].tree_id) {
          const children = await pool.query(
            'SELECT 1 FROM core_schema.organization_nodes WHERE parent_id=$1 AND deleted_at IS NULL LIMIT 1',
            [id],
          );
          if (children.rowCount) {
            throw new BadRequestException(
              'Không thể chuyển node sang sơ đồ khác khi vẫn còn node con.',
            );
          }
        }
        if (!parentId) {
          const existingRoot = await pool.query(
            'SELECT 1 FROM core_schema.organization_nodes WHERE tree_id = $1 AND parent_id IS NULL AND id <> $2 AND deleted_at IS NULL LIMIT 1',
            [treeId, id],
          );
          if (existingRoot.rowCount) {
            throw new BadRequestException(
              'Mỗi sơ đồ tổ chức chỉ được phép có 1 node gốc. Vui lòng chọn Node cha cho đơn vị này.',
            );
          }
        }
        await validateNodeParent(pool, treeId, parentId, id);
        const categoryVal =
          data.category === 'position'
            ? 'position'
            : data.category === 'unit'
              ? 'unit'
              : null;
        const result = await pool.query(
          `UPDATE core_schema.organization_nodes SET tree_id=$2,parent_id=$3,category=coalesce($4,category),node_type_id=coalesce($5,node_type_id),code=coalesce($6,code),name=coalesce($7,name),description=CASE WHEN $8 THEN $9 ELSE description END,sort_order=coalesce($10,sort_order),status=coalesce($11,status),head_position_id=CASE WHEN $12 THEN $13 ELSE head_position_id END,updated_at=now() WHERE id=$1 AND deleted_at IS NULL RETURNING id,tree_id AS "treeId",parent_id AS "parentId",category,node_type_id AS "nodeTypeId",code,name,description,sort_order AS "sortOrder",status,head_position_id AS "headPositionId"`,
          [
            id,
            treeId,
            parentId,
            categoryVal,
            optionalString(data.nodeTypeId),
            optionalString(data.code),
            optionalString(data.name),
            Object.hasOwn(data, 'description'),
            nullableString(data.description),
            integerOrNull(data.sortOrder),
            organizationStatus(data.status),
            Object.hasOwn(data, 'headPositionId'),
            nullableString(data.headPositionId),
          ],
        );
        return result.rows[0];
      }
      if (action === 'assign-user') {
        const id = randomUUID();
        const nodeId = required(data.nodeId, 'Node');
        const userId = required(data.userId, 'Người dùng');
        await validateAssignment(
          pool,
          nodeId,
          userId,
          nullableString(data.startDate),
          nullableString(data.endDate),
        );
        if (data.isPrimary === true)
          await pool.query(
            `UPDATE core_schema.organization_node_assignments SET is_primary=false,updated_at=now() WHERE user_id=$1 AND status='active' AND deleted_at IS NULL`,
            [userId],
          );
        // Resolve employee_id nếu có
        let employeeId = optionalString(data.employeeId);
        if (!employeeId) {
          const empRes = await pool.query<{ id: string }>(
            `SELECT id FROM core_schema.employees WHERE user_id = $1 AND deleted_at IS NULL LIMIT 1`,
            [userId],
          );
          employeeId = empRes.rows[0]?.id;
        }
        const created = (
          await pool.query(
            `INSERT INTO core_schema.organization_node_assignments (id,node_id,user_id,employee_id,is_primary,start_date,end_date,note,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,node_id AS "nodeId",user_id AS "userId",employee_id AS "employeeId",is_primary AS "isPrimary",start_date AS "startDate",end_date AS "endDate",note,status`,
            [
              id,
              nodeId,
              userId,
              employeeId ?? null,
              data.isPrimary === true,
              nullableString(data.startDate),
              nullableString(data.endDate),
              nullableString(data.note),
              organizationAssignmentStatus(data.status) ?? 'active',
            ],
          )
        ).rows[0];
        await this.auditOrganization(pool, actorId, 'org.assignment.create', id, null, created);
        return created;
      }
      if (action === 'update-assignment') {
        const id = required(input.id, 'Bổ nhiệm');
        const current = await pool.query<{ node_id: string; user_id: string }>(
          'SELECT node_id,user_id FROM core_schema.organization_node_assignments WHERE id=$1 AND deleted_at IS NULL',
          [id],
        );
        if (!current.rows[0])
          throw new NotFoundException('Không tìm thấy bổ nhiệm.');
        const nodeId = optionalString(data.nodeId) ?? current.rows[0].node_id;
        const userId = optionalString(data.userId) ?? current.rows[0].user_id;
        await validateAssignment(
          pool,
          nodeId,
          userId,
          nullableString(data.startDate),
          nullableString(data.endDate),
        );
        if (data.isPrimary === true)
          await pool.query(
            `UPDATE core_schema.organization_node_assignments SET is_primary=false,updated_at=now() WHERE user_id=$1 AND id<>$2 AND status='active' AND deleted_at IS NULL`,
            [userId, id],
          );
        const result = await pool.query(
          `UPDATE core_schema.organization_node_assignments SET node_id=$2,user_id=$3,is_primary=coalesce($4,is_primary),start_date=CASE WHEN $5 THEN $6 ELSE start_date END,end_date=CASE WHEN $7 THEN $8 ELSE end_date END,note=CASE WHEN $9 THEN $10 ELSE note END,status=coalesce($11,status),updated_at=now() WHERE id=$1 AND deleted_at IS NULL RETURNING id,node_id AS "nodeId",user_id AS "userId",is_primary AS "isPrimary",start_date AS "startDate",end_date AS "endDate",note,status`,
          [
            id,
            nodeId,
            userId,
            data.isPrimary === undefined ? null : data.isPrimary === true,
            Object.hasOwn(data, 'startDate'),
            nullableString(data.startDate),
            Object.hasOwn(data, 'endDate'),
            nullableString(data.endDate),
            Object.hasOwn(data, 'note'),
            nullableString(data.note),
            organizationAssignmentStatus(data.status),
          ],
        );
        await this.auditOrganization(pool, actorId, 'org.assignment.update', id, current.rows[0], result.rows[0]);
        return result.rows[0];
      }
      if (action === 'delete-tree') {
        await pool.query(
          'DELETE FROM core_schema.organization_trees WHERE id=$1',
          [required(input.id, 'Sơ đồ')],
        );
        return { status: 'deleted' };
      }
      if (action === 'delete-type') {
        await pool.query(
          'DELETE FROM core_schema.organization_node_types WHERE id=$1',
          [required(input.id, 'Loại node')],
        );
        return { status: 'deleted' };
      }
      if (action === 'delete-node') {
        await pool.query(
          'DELETE FROM core_schema.organization_nodes WHERE id=$1',
          [required(input.id, 'Node')],
        );
        return { status: 'deleted' };
      }
      if (action === 'delete-assignment') {
        const assignmentId = required(input.id, 'Bổ nhiệm');
        const removed = await pool.query(
          'DELETE FROM core_schema.organization_node_assignments WHERE id=$1 RETURNING node_id AS "nodeId", user_id AS "userId"',
          [assignmentId],
        );
        await this.auditOrganization(pool, actorId, 'org.assignment.delete', assignmentId, removed.rows[0] ?? null, null);
        return { status: 'deleted' };
      }
      throw new BadRequestException('Thao tác tổ chức không hợp lệ.');
    });
  }

  /** Gắn cổng hạn mức; chưa gắn thì không chặn gì (hành vi cũ). */
  useLimitGate(gate: Pick<TenantLimitGate, 'assertWithin'>): void {
    this.limitGate = gate;
  }

  /**
   * Ném HTTP 402 khi tenant không được thêm `adding` người dùng đang hoạt động (`active_users`).
   * Nhập hàng loạt gọi một lần với số người sắp thêm, trước khi ghi người nào.
   */
  async assertCanAddActiveUsers(tenantId: string, adding = 1): Promise<void> {
    await this.assertWithinLimit(tenantId, 'active_users', adding);
  }

  /** Như `assertCanAddActiveUsers` cho tài nguyên bất kỳ trong danh mục; `adding <= 0` hoặc chưa gắn cổng thì cho qua. */
  async assertWithinLimit(tenantId: string, resourceKey: string, adding = 1): Promise<void> {
    if (adding <= 0) return;
    await this.limitGate?.assertWithin(tenantId, resourceKey, adding);
  }

  async createCoreUser(
    tenantId: string,
    input: {
      fullName?: string;
      email?: string;
      password?: string;
      systemRole?: string;
    },
    actorId: string,
    platformImport = false,
  ): Promise<unknown> {
    if (!platformImport && input.systemRole !== undefined) throw new BadRequestException('Gán role qua API phân quyền.');
    if (typeof input.fullName !== 'string' || typeof input.email !== 'string' || typeof input.password !== 'string')
      throw new BadRequestException('Thông tin người dùng không hợp lệ.');
    const fullName = input.fullName?.trim();
    const email = input.email?.trim().toLowerCase();
    const password = input.password;
    const systemRole =
      input.systemRole === 'tenant-admin' ? 'tenant-admin' : 'tenant-user';
    if (
      !fullName ||
      !email ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !password ||
      password.length < 6 ||
      password.length > 128
    ) {
      throw new BadRequestException('Thông tin người dùng không hợp lệ.');
    }
    if (platformImport && !(await this.pool.query("SELECT 1 FROM identity_schema.users WHERE id=$1 AND kind='platform-admin' AND status='active'", [actorId])).rowCount)
      throw new UnauthorizedException('Platform admin không hợp lệ.');
    await this.assertTenantLoginEmail(tenantId, email);
    // Nhập hàng loạt của super admin đã kiểm một lần theo tổng số người ở `assertCanAddActiveUsers` (đếm có cache 5 giây
    // nên kiểm từng người một sẽ không thấy những người vừa thêm). Tạo lẻ thì kiểm ở đây, trước khi ghi.
    if (!platformImport) await this.assertCanAddActiveUsers(tenantId, 1);
    try {
      const insert = async (client: PostgresClient) => {
        const id = randomUUID();
        const result = await client.query(
          `INSERT INTO core_schema.users(id,username,full_name,email,password_hash,system_role)
           VALUES ($1,$2,$3,$2,$4,$5)
           RETURNING id,username,full_name AS "fullName",email,system_role AS "systemRole",status,is_active AS "isActive",created_at AS "createdAt",updated_at AS "updatedAt"`,
          [id, email, fullName, await this.hashPassword(password), systemRole]);
        if (platformImport && systemRole === 'tenant-admin')
          await client.query("INSERT INTO core_schema.user_roles(user_id,role_id) SELECT $1,id FROM core_schema.roles WHERE key='tenant-admin'", [id]);
        await this.authorization.audit(client, actorId, 'user.create', id, null, { fullName, email, systemRole });
        return result.rows[0];
      };
      return platformImport
        ? await this.withTenantCoreDatabase(tenantId, pool => inTransaction(pool, async client => {
            await client.query('SELECT revision FROM core_schema.authorization_state WHERE id=true FOR UPDATE');
            return insert(client);
          }))
        : await this.authorization.mutate(tenantId, actorId, insert, 'core.users.create');
    } catch (error) {
      if (this.isPostgresError(error, '23505'))
        throw new ConflictException('Email người dùng đã tồn tại.');
      throw error;
    }
  }

  /** Slug của tenant (kể cả đang khoá); không có thì 404. */
  private async tenantSlugOf(tenantId: string): Promise<string> {
    const row = (await this.pool.query<{ slug: string }>('SELECT slug FROM tenancy_schema.tenants WHERE id = $1', [tenantId])).rows[0];
    if (!row) throw new NotFoundException('Không tìm thấy tenant.');
    return row.slug;
  }

  /**
   * Email đăng nhập phải có nhãn ngay sau `@` đúng slug của tenant (đuôi tuỳ ý: .com, .vn, .com.vn...), vì máy chủ tìm
   * tenant theo nhãn đó khi đăng nhập. Email khác thì tài khoản tạo ra không bao giờ đăng nhập được.
   */
  private requireTenantLoginEmail(tenantSlug: string, email: string): void {
    if (tenantSlugFromEmail(email) !== tenantSlug)
      throw new BadRequestException(
        `Email phải có dạng tên@${tenantSlug}.<đuôi tên miền> (ví dụ ten@${tenantSlug}.com hoặc ten@${tenantSlug}.vn).`,
      );
  }

  private async assertTenantLoginEmail(tenantId: string, email: string): Promise<void> {
    this.requireTenantLoginEmail(await this.tenantSlugOf(tenantId), email);
  }

  async updateCoreUser(
    tenantId: string,
    userId: string,
    input: {
      fullName?: string;
      email?: string;
      systemRole?: string;
      status?: string;
      password?: string;
    },
    actorId: string,
  ): Promise<unknown> {
    uuid(userId);
    if (input.systemRole !== undefined) throw new BadRequestException('Gán role qua API phân quyền.');
    if (['fullName', 'email', 'password', 'status'].some(key => {
      const value = input[key as keyof typeof input];
      return value !== undefined && typeof value !== 'string';
    })) throw new BadRequestException('Thông tin người dùng không hợp lệ.');
    const fullName = input.fullName?.trim();
    const email = input.email?.trim().toLowerCase();
    const role = input.systemRole;
    const status = input.status;
    if (fullName !== undefined && !fullName)
      throw new BadRequestException('Tên người dùng không hợp lệ.');
    if (email !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      throw new BadRequestException('Email người dùng không hợp lệ.');
    const tenantSlug = email !== undefined ? await this.tenantSlugOf(tenantId) : undefined;
    if (role !== undefined && !['tenant-admin', 'tenant-user'].includes(role))
      throw new BadRequestException('Role người dùng không hợp lệ.');
    if (status !== undefined && !['active', 'disabled'].includes(status))
      throw new BadRequestException('Trạng thái người dùng không hợp lệ.');
    if (
      input.password !== undefined &&
      (input.password.length < 6 || input.password.length > 128)
    )
      throw new BadRequestException('Mật khẩu cần từ 6 đến 128 ký tự.');
    const directory = await this.pool.query<{ core_user_id: string }>(
      'SELECT core_user_id FROM tenancy_schema.tenant_admin_directory WHERE tenant_id = $1',
      [tenantId],
    );
    if (
      directory.rows[0]?.core_user_id === userId &&
      (status === 'disabled' || role === 'tenant-user')
    ) {
      throw new BadRequestException(
        'Không thể vô hiệu hóa hoặc hạ quyền Tenant Admin chính.',
      );
    }
    try {
      const result = await this.authorization.mutate(tenantId, actorId, async (pool) => {
        await this.authorization.protectAdmin(pool, userId, actorId);
        // Đổi mật khẩu, email, trạng thái của người đang giữ quyền rủi ro cao mà người gọi không có là leo thang đặc quyền.
        if (email !== undefined || status !== undefined || input.password)
          await this.authorization.assertNotHigherPrivilege(pool, userId, actorId);
        const before = (
          await pool.query<{ fullName: string; email: string; status: string }>(
            'SELECT full_name AS "fullName", email, status FROM core_schema.users WHERE id = $1',
            [userId],
          )
        ).rows[0];
        // Chỉ kiểm khi email thật sự đổi: sửa tên của tài khoản cũ có email lạ (vd. đã khoá, `@inactive.invalid`) vẫn được.
        if (email !== undefined && tenantSlug !== undefined && email !== before?.email?.toLowerCase())
          this.requireTenantLoginEmail(tenantSlug, email);
        if (status === 'active') {
          // Mở lại tài khoản đang khoá chiếm thêm một suất người dùng; giữ nguyên tài khoản đang hoạt động thì không tính.
          const current = await pool.query<{ status: string; is_active: boolean }>(
            'SELECT status, is_active FROM core_schema.users WHERE id = $1',
            [userId],
          );
          const row = current.rows[0];
          if (row && !(row.status === 'active' && row.is_active === true)) await this.assertCanAddActiveUsers(tenantId, 1);
        }
        const result = await pool.query(
          `UPDATE core_schema.users SET full_name = coalesce($2, full_name), email = coalesce($3, email),
           username = coalesce($3, username), system_role = coalesce($4, system_role),
           status = coalesce($5, status), is_active = CASE WHEN $5 = 'disabled' THEN false WHEN $5 = 'active' THEN true ELSE is_active END,
           password_hash = coalesce($6, password_hash), updated_at = now()
         WHERE id = $1
         RETURNING id, username, full_name AS "fullName", email, system_role AS "systemRole",
                   status, is_active AS "isActive", created_at AS "createdAt", updated_at AS "updatedAt"`,
          [
            userId,
            fullName ?? null,
            email ?? null,
            role ?? null,
            status ?? null,
            input.password ? await this.hashPassword(input.password) : null,
          ],
        );
        await this.authorization.assertAdminRemains(pool);
        if (result.rows[0] && before)
          // Không ghi mật khẩu; chỉ ghi có đổi hay không.
          await this.authorization.audit(
            pool,
            actorId,
            'user.update',
            userId,
            { fullName: before.fullName, email: before.email, status: before.status },
            {
              fullName: result.rows[0].fullName,
              email: result.rows[0].email,
              status: result.rows[0].status,
              passwordChanged: !!input.password,
            },
          );
        return result;
      }, requiredActionsForUserUpdate(input).flatMap(tenantActionAcceptors));
      if (!result.rows[0])
        throw new NotFoundException('Không tìm thấy người dùng.');
      if (status === 'disabled' || input.password) {
        await inTransaction(this.pool, (client) =>
          revokeTenantUserSessions(client, {
            tenantId,
            userId,
            reason: input.password ? 'password-reset' : 'user-disabled',
          }),
        );
      }
      return result.rows[0];
    } catch (error) {
      if (this.isPostgresError(error, '23505'))
        throw new ConflictException('Email người dùng đã tồn tại.');
      throw error;
    }
  }

  async deleteCoreUser(
    tenantId: string,
    userId: string,
    actorId: string,
  ): Promise<void> {
    if (userId === actorId)
      throw new BadRequestException('Không thể xóa tài khoản đang đăng nhập.');
    const directory = await this.pool.query<{ core_user_id: string }>(
      'SELECT core_user_id FROM tenancy_schema.tenant_admin_directory WHERE tenant_id = $1',
      [tenantId],
    );
    if (directory.rows[0]?.core_user_id === userId)
      throw new BadRequestException('Không thể xóa Tenant Admin chính.');
    uuid(userId);
    const result = await this.authorization.mutate(tenantId, actorId, async (pool) => {
      await this.authorization.protectAdmin(pool, userId, actorId);
      const before = (
        await pool.query<{ fullName: string; email: string; status: string }>(
          'SELECT full_name AS "fullName", email, status FROM core_schema.users WHERE id = $1',
          [userId],
        )
      ).rows[0];
      const result = await pool.query('DELETE FROM core_schema.users WHERE id = $1', [userId]);
      await this.authorization.assertAdminRemains(pool);
      if (result.rowCount && before) await this.authorization.audit(pool, actorId, 'user.delete', userId, before, null);
      return result;
    }, 'core.users.delete');
    if (!result.rowCount)
      throw new NotFoundException('Không tìm thấy người dùng.');
    await inTransaction(this.pool, (client) =>
      revokeTenantUserSessions(client, {
        tenantId,
        userId,
        reason: 'user-deleted',
      }),
    );
  }

  async platformOverview(): Promise<{ tenants: TenantSummary[] }> {
    return { tenants: await this.tenantSummaries() };
  }

  async listTenants(): Promise<TenantSummary[]> {
    return this.tenantSummaries();
  }

  /**
   * Audit hook for the Platform-owned Data Import coordinator.
   *
   * Only import metadata is stored here; module rows remain owned and written
   * by their respective services.
   */
  async recordDataImport(input: {
    actorId: string;
    tenantId: string;
    importId: string;
    status: 'completed' | 'failed';
    sourceFiles: readonly string[];
    rowCounts: Readonly<Record<string, number>>;
    error?: string;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO audit_schema.audit_logs
         (id, actor_id, tenant_id, action, metadata)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [
        input.importId,
        input.actorId,
        input.tenantId,
        `platform.data-import.${input.status}`,
        JSON.stringify({
          sourceFiles: input.sourceFiles,
          rowCounts: input.rowCounts,
          error: input.error,
        }),
      ],
    );
  }

  async createTenant(
    input: CreateTenantRequest,
    actorId: string,
  ): Promise<CreateTenantResponse> {
    const slug = input?.slug?.trim().toLowerCase();
    const name = input?.name?.trim();
    const adminEmail = input?.admin?.email?.trim().toLowerCase();
    const adminDisplayName = input?.admin?.displayName?.trim();
    const initialPassword = input?.admin?.initialPassword;
    const databaseName = input?.database?.databaseName?.trim().toLowerCase();
    const host = input?.database?.host?.trim();
    const port = Number(input?.database?.port);
    const secretRef = input?.database?.secretRef?.trim();

    if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      throw new BadRequestException(
        'Tenant slug chỉ gồm chữ thường, số và dấu gạch ngang.',
      );
    }
    if (!name || name.length > 180)
      throw new BadRequestException('Tên tenant không hợp lệ.');
    if (
      !adminEmail ||
      adminEmail.length > 255 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)
    ) {
      throw new BadRequestException('Email tenant admin không hợp lệ.');
    }
    if (tenantSlugFromEmail(adminEmail) !== slug) {
      throw new BadRequestException(
        `Email tenant admin phải có nhãn sau @ trùng tenant slug, đuôi tên miền tuỳ ý (ví dụ admin@${slug}.com hoặc admin@${slug}.vn).`,
      );
    }
    if (!adminDisplayName || adminDisplayName.length > 180) {
      throw new BadRequestException('Tên hiển thị tenant admin không hợp lệ.');
    }
    if (
      !initialPassword ||
      initialPassword.length < 6 ||
      initialPassword.length > 128
    ) {
      throw new BadRequestException(
        'Mật khẩu khởi tạo phải có từ 6 đến 128 ký tự.',
      );
    }
    if (!databaseName || !/^[a-z][a-z0-9_]{0,62}$/.test(databaseName)) {
      throw new BadRequestException(
        'Tên database phải là định danh PostgreSQL chữ thường hợp lệ.',
      );
    }
    if (!host || host.length > 255)
      throw new BadRequestException('Database host không hợp lệ.');
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new BadRequestException('Database port không hợp lệ.');
    }
    if (!secretRef || !/^[A-Z][A-Z0-9_]*$/.test(secretRef)) {
      throw new BadRequestException(
        'Secret reference phải là tên biến môi trường viết hoa.',
      );
    }

    const existing = await this.pool.query<{
      slug_taken: boolean;
      email_taken: boolean;
      role_id: string | null;
    }>(
      `SELECT EXISTS (SELECT 1 FROM tenancy_schema.tenants WHERE slug = $1) AS slug_taken,
              EXISTS (SELECT 1 FROM identity_schema.users WHERE lower(email) = lower($2)) AS email_taken,
              (SELECT id FROM authorization_schema.roles
                WHERE key = 'tenant-admin' AND scope = 'tenant' LIMIT 1) AS role_id`,
      [slug, adminEmail],
    );
    if (existing.rows[0]?.slug_taken)
      throw new ConflictException('Tenant slug đã tồn tại.');
    if (existing.rows[0]?.email_taken)
      throw new ConflictException('Email tenant admin đã tồn tại.');
    const tenantAdminRoleId = existing.rows[0]?.role_id;
    if (!tenantAdminRoleId)
      throw new BadRequestException('Role tenant-admin chưa được khởi tạo.');

    const tenantId = randomUUID();
    const userId = randomUUID();
    const membershipId = randomUUID();
    const passwordHash = await this.hashPassword(initialPassword);
    let databaseCreated = false;
    let coreAdminProvisioned = false;
    try {
      await this.createTenantDatabase(databaseName);
      databaseCreated = true;
      await this.provisionTenantCoreAdmin({
        secretRef,
        databaseName,
        userId,
        email: adminEmail,
        fullName: adminDisplayName,
        passwordHash,
      });
      coreAdminProvisioned = true;
      await inPlatformTransaction(this.pool, async (query) => {
        await query(
          `INSERT INTO tenancy_schema.tenants (id, slug, name) VALUES ($1, $2, $3)`,
          [tenantId, slug, name],
        );
        await query(
          `INSERT INTO identity_schema.users
             (id, email, display_name, password_hash, kind)
           VALUES ($1, $2, $3, $4, 'tenant-user')`,
          [userId, adminEmail, adminDisplayName, passwordHash],
        );
        await query(
          `INSERT INTO tenancy_schema.tenant_memberships (id, tenant_id, user_id)
           VALUES ($1, $2, $3)`,
          [membershipId, tenantId, userId],
        );
        await query(
          `INSERT INTO authorization_schema.user_roles
             (user_id, role_id, membership_id, assignment_key)
           VALUES ($1, $2, $3, $4)`,
          [userId, tenantAdminRoleId, membershipId, `${tenantId}:tenant-admin`],
        );
        await query(
          `INSERT INTO tenancy_schema.tenant_db_configs
             (id, tenant_id, database_name, host, port, secret_ref, ssl, config_version)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 1)`,
          [
            randomUUID(),
            tenantId,
            databaseName,
            host,
            port,
            secretRef,
            input.database.ssl ?? false,
          ],
        );
        await query(
          `INSERT INTO tenancy_schema.tenant_admin_directory
             (tenant_id, core_user_id, email, full_name)
           VALUES ($1, $2, $3, $4)`,
          [tenantId, userId, adminEmail, adminDisplayName],
        );
        await query(
          `INSERT INTO audit_schema.audit_logs (id, actor_id, tenant_id, action, metadata)
           VALUES ($1, $2, $3, 'platform.tenant.created', $4::jsonb)`,
          [
            randomUUID(),
            actorId,
            tenantId,
            JSON.stringify({ slug, adminEmail, databaseName, secretRef }),
          ],
        );
      });
    } catch (error) {
      if (coreAdminProvisioned)
        await this.removeProvisionedTenantCoreAdmin(
          secretRef,
          databaseName,
          userId,
        );
      if (databaseCreated) await this.dropTenantDatabase(databaseName);
      if (this.isPostgresError(error, '23505')) {
        throw new ConflictException(
          'Tenant slug, admin email hoặc database config đã tồn tại.',
        );
      }
      throw error;
    }
    return { tenant: await this.tenantSummary(tenantId) };
  }

  async createTenantPasswordResetLink(
    tenantId: string,
    actorId: string,
  ): Promise<{ url: string; expiresAt: string }> {
    const admin = await this.pool.query<{
      slug: string;
      core_user_id: string;
      status: string;
    }>(
      `SELECT t.slug, d.core_user_id, d.status
         FROM tenancy_schema.tenants t
         JOIN tenancy_schema.tenant_admin_directory d ON d.tenant_id = t.id
        WHERE t.id = $1 AND t.status = 'active'`,
      [tenantId],
    );
    const row = admin.rows[0];
    if (!row || row.status !== 'active') {
      throw new NotFoundException(
        'Không tìm thấy Tenant Admin đang hoạt động.',
      );
    }

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1_000);
    await inPlatformTransaction(this.pool, async (query) => {
      await query(
        `UPDATE identity_schema.tenant_password_reset_tokens
            SET used_at = now()
          WHERE tenant_id = $1 AND core_user_id = $2
            AND used_at IS NULL AND expires_at > now()`,
        [tenantId, row.core_user_id],
      );
      await query(
        `INSERT INTO identity_schema.tenant_password_reset_tokens
           (id, tenant_id, core_user_id, token_hash, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          randomUUID(),
          tenantId,
          row.core_user_id,
          this.hash(token),
          expiresAt,
          actorId,
        ],
      );
      await query(
        `INSERT INTO audit_schema.audit_logs (id, actor_id, tenant_id, action, metadata)
         VALUES ($1, $2, $3, 'platform.tenant-admin.password-reset-link.created', $4::jsonb)`,
        [
          randomUUID(),
          actorId,
          tenantId,
          JSON.stringify({
            coreUserId: row.core_user_id,
            expiresAt: expiresAt.toISOString(),
          }),
        ],
      );
    });
    const baseUrl = (
      process.env.WEB_APP_URL ?? 'http://localhost:3002'
    ).replace(/\/$/, '');
    return {
      url: `${baseUrl}/reset-password?token=${encodeURIComponent(token)}`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async resetTenantPassword(input: {
    token?: string;
    password?: string;
  }): Promise<void> {
    const genericError =
      'Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn.';
    const token = input?.token?.trim();
    if (
      !token ||
      !input?.password ||
      input.password.length < 6 ||
      input.password.length > 128
    ) {
      throw new BadRequestException(genericError);
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query<TenantResetRow>(
        `SELECT r.id AS token_id, r.tenant_id, r.core_user_id, t.slug AS tenant_slug, db.secret_ref, db.database_name
           FROM identity_schema.tenant_password_reset_tokens r
           JOIN tenancy_schema.tenants t ON t.id = r.tenant_id AND t.status = 'active'
           JOIN tenancy_schema.tenant_admin_directory d
             ON d.tenant_id = r.tenant_id AND d.core_user_id = r.core_user_id AND d.status = 'active'
           JOIN tenancy_schema.tenant_db_configs db ON db.tenant_id = t.id AND db.status = 'active'
          WHERE r.token_hash = $1 AND r.used_at IS NULL AND r.expires_at > now()
          FOR UPDATE OF r`,
        [this.hash(token)],
      );
      const reset = result.rows[0];
      if (!reset) throw new BadRequestException(genericError);
      const connectionString = this.tenantConnectionString(
        reset.secret_ref,
        reset.database_name,
      );
      if (!connectionString) throw new BadRequestException(genericError);
      const tenantPool = createPostgresPool(connectionString, {
        max: 1,
        application_name: 'enterprise-platform:password-reset',
      });
      try {
        const update = await tenantPool.query(
          `UPDATE core_schema.users
              SET password_hash = $2, updated_at = now()
            WHERE id = $1 AND status = 'active' AND is_active = true`,
          [reset.core_user_id, await this.hashPassword(input.password)],
        );
        if (update.rowCount !== 1) throw new BadRequestException(genericError);
      } finally {
        await tenantPool.end();
      }
      await client.query(
        `UPDATE identity_schema.tenant_password_reset_tokens
            SET used_at = now() WHERE id = $1 AND used_at IS NULL`,
        [reset.token_id],
      );
      await revokeTenantUserSessions(client, {
        tenantId: reset.tenant_id,
        userId: reset.core_user_id,
        reason: 'password-reset',
      });
      await client.query(
        `INSERT INTO audit_schema.audit_logs (id, tenant_id, action, metadata)
         VALUES ($1, $2, 'tenant.admin.password-reset.completed', $3::jsonb)`,
        [
          randomUUID(),
          reset.tenant_id,
          JSON.stringify({ coreUserId: reset.core_user_id }),
        ],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException(genericError);
    } finally {
      client.release();
    }
  }

  /**
   * Người dùng tự đổi mật khẩu của chính mình. Bắt buộc nhập đúng mật khẩu hiện tại;
   * thành công thì mọi phiên khác bị thu hồi, phiên đang thao tác được giữ lại.
   */
  async changeOwnPassword(
    principal: AuthenticatedPrincipal,
    input: { currentPassword?: unknown; newPassword?: unknown },
  ): Promise<{ revokedSessions: number }> {
    const currentPassword = input?.currentPassword;
    const newPassword = input?.newPassword;
    if (
      typeof currentPassword !== 'string' ||
      !currentPassword ||
      typeof newPassword !== 'string'
    )
      throw new BadRequestException('Thông tin đổi mật khẩu không hợp lệ.');
    if (newPassword.length < 6 || newPassword.length > 128)
      throw new BadRequestException('Mật khẩu mới cần từ 6 đến 128 ký tự.');
    if (newPassword === currentPassword)
      throw new BadRequestException('Mật khẩu mới phải khác mật khẩu hiện tại.');
    const mismatch = 'Mật khẩu hiện tại không đúng.';
    const passwordHash = await this.hashPassword(newPassword);

    if (principal.kind === 'platform-admin') {
      return inTransaction(this.pool, async (client) => {
        const user = await client.query<{ password_hash: string }>(
          `SELECT password_hash FROM identity_schema.users
            WHERE id = $1 AND status = 'active' AND kind = 'platform-admin'
            FOR UPDATE`,
          [principal.userId],
        );
        const row = user.rows[0];
        if (!row || !(await this.verifyPassword(row.password_hash, currentPassword)))
          throw new BadRequestException(mismatch);
        await client.query(
          'UPDATE identity_schema.users SET password_hash = $2 WHERE id = $1',
          [principal.userId, passwordHash],
        );
        const revoked = await client.query(
          `UPDATE identity_schema.auth_sessions
              SET revoked_at = now()
            WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`,
          [principal.userId, principal.sessionId],
        );
        await client.query(
          `INSERT INTO audit_schema.audit_logs (id, actor_id, action, metadata)
           VALUES ($1, $2, 'identity.password.changed', $3::jsonb)`,
          [randomUUID(), principal.userId, JSON.stringify({ kind: principal.kind })],
        );
        return { revokedSessions: revoked.rowCount ?? 0 };
      });
    }

    await this.withTenantCoreDatabase(principal.tenantId, (tenantPool) =>
      inTransaction(tenantPool, async (client) => {
        const user = await client.query<{ password_hash: string }>(
          `SELECT password_hash FROM core_schema.users
            WHERE id = $1 AND status = 'active' AND is_active = true
            FOR UPDATE`,
          [principal.userId],
        );
        const row = user.rows[0];
        if (!row || !(await this.verifyPassword(row.password_hash, currentPassword)))
          throw new BadRequestException(mismatch);
        await client.query(
          'UPDATE core_schema.users SET password_hash = $2, updated_at = now() WHERE id = $1',
          [principal.userId, passwordHash],
        );
      }),
    );
    return inTransaction(this.pool, async (client) => {
      const revokedSessions = await revokeTenantUserSessions(client, {
        tenantId: principal.tenantId,
        userId: principal.userId,
        reason: 'password-changed',
        exceptSessionId: principal.sessionId,
      });
      await client.query(
        `INSERT INTO audit_schema.audit_logs (id, actor_id, tenant_id, action, metadata)
         VALUES ($1, $2, $3, 'identity.password.changed', $4::jsonb)`,
        [
          randomUUID(),
          principal.userId,
          principal.tenantId,
          JSON.stringify({ kind: principal.kind, revokedSessions }),
        ],
      );
      return { revokedSessions };
    });
  }

  async updateTenant(
    tenantId: string,
    input: UpdateTenantRequest,
    actorId: string,
  ): Promise<TenantSummary> {
    await this.requireTenantNotDeleting(tenantId);
    const name = input?.name?.trim() || null;
    const status = input?.status ?? null;
    if (!name && !status)
      throw new BadRequestException('Không có thay đổi tenant hợp lệ.');
    if (name && name.length > 180)
      throw new BadRequestException('Tên tenant không hợp lệ.');
    if (status && !['active', 'disabled'].includes(status)) {
      throw new BadRequestException('Trạng thái tenant không hợp lệ.');
    }
    const result = await this.pool.query<{ id: string }>(
      `UPDATE tenancy_schema.tenants
          SET name = coalesce($2, name), status = coalesce($3, status)
        WHERE id = $1 AND status NOT IN ('deleting','deletion_failed')
        RETURNING id`,
      [tenantId, name, status],
    );
    if (!result.rows[0]) throw new NotFoundException('Không tìm thấy tenant.');
    await this.pool.query(
      `INSERT INTO audit_schema.audit_logs (id, actor_id, tenant_id, action, metadata)
       VALUES ($1, $2, $3, 'platform.tenant.updated', $4::jsonb)`,
      [randomUUID(), actorId, tenantId, JSON.stringify({ name, status })],
    );
    return this.tenantSummary(tenantId);
  }

  async tenantEntitlementOverview(
    tenantId: string,
  ): Promise<TenantEntitlementOverview> {
    const tenant = await this.tenantSummary(tenantId);
    const modules = await this.pool.query<TenantModuleEntitlement>(
      `SELECT mo.key, mo.name, mo.description, mo.launch_url AS "launchUrl",
              mo.icon, mo.version,
              coalesce(e.status, 'not-entitled') AS "entitlementStatus",
              e.provisioned_version AS "provisionedVersion",
              e.updated_at AS "updatedAt",
              CASE WHEN job.id IS NULL THEN NULL ELSE jsonb_build_object(
                'status', job.status,
                'targetVersion', job.target_version,
                'error', job.error,
                'createdAt', job.created_at,
                'completedAt', job.completed_at
              ) END AS "latestJob"
         FROM module_registry_schema.modules mo
         LEFT JOIN subscription_schema.tenant_entitlements e
           ON e.module_id = mo.id AND e.tenant_id = $1
         LEFT JOIN LATERAL (
           SELECT j.id, j.status, j.target_version, j.error, j.created_at, j.completed_at
             FROM integration_schema.provisioning_jobs j
            WHERE j.tenant_id = $1 AND j.module_key = mo.key
            ORDER BY j.created_at DESC
            LIMIT 1
         ) job ON true
         WHERE mo.status = 'active'
        ORDER BY mo.name`,
      [tenantId],
    );
    return { tenant, modules: modules.rows };
  }

  async setEntitlement(
    tenantId: string,
    moduleKey: string,
    enabled: boolean,
    actorId: string,
  ): Promise<SetTenantEntitlementResponse> {
    await this.requireTenantNotDeleting(tenantId);
    if (typeof enabled !== 'boolean') {
      throw new BadRequestException('Trường enabled phải là boolean.');
    }
    await this.tenantSummary(tenantId);
    const module = await this.pool.query<{ id: string; version: string }>(
      "SELECT id, version FROM module_registry_schema.modules WHERE key = $1 AND status = 'active'",
      [moduleKey],
    );
    const registered = module.rows[0];
    if (!registered) throw new NotFoundException('Module chưa được đăng ký.');
    if (!enabled) {
      const current = await this.pool.query<{ id: string }>(
        `SELECT id FROM subscription_schema.tenant_entitlements
          WHERE tenant_id = $1 AND module_id = $2`,
        [tenantId, registered.id],
      );
      if (!current.rows[0]) return { status: 'not-entitled' };
      await inPlatformTransaction(this.pool, async (query) => {
        await query(
          `UPDATE integration_schema.provisioning_jobs
              SET status = 'cancelled', completed_at = now(), error = 'Entitlement disabled by platform admin.'
            WHERE tenant_id = $1 AND module_key = $2 AND status IN ('pending', 'processing')`,
          [tenantId, moduleKey],
        );
        await query(
          `UPDATE subscription_schema.tenant_entitlements SET status = 'disabled', updated_at = now()
            WHERE tenant_id = $1 AND module_id = $2`,
          [tenantId, registered.id],
        );
        await query(
          `INSERT INTO audit_schema.audit_logs (id, actor_id, tenant_id, action, metadata)
           VALUES ($1, $2, $3, 'platform.entitlement.disabled', $4::jsonb)`,
          [randomUUID(), actorId, tenantId, JSON.stringify({ moduleKey })],
        );
        await this.appendEntitlementEvent(query, tenantId, moduleKey, false);
      });
      return { status: 'disabled' };
    }
    await inPlatformTransaction(this.pool, async (query) => {
      await query(
        `UPDATE integration_schema.provisioning_jobs
            SET status = 'cancelled', completed_at = now(), error = 'Superseded by a newer provisioning request.'
          WHERE tenant_id = $1 AND module_key = $2 AND status IN ('pending', 'processing')`,
        [tenantId, moduleKey],
      );
      await query(
        `INSERT INTO subscription_schema.tenant_entitlements
           (id, tenant_id, module_id, status, provisioned_version)
         VALUES ($1, $2, $3, 'provisioning', NULL)
         ON CONFLICT (tenant_id, module_id)
         DO UPDATE SET status = 'provisioning', updated_at = now()`,
        [randomUUID(), tenantId, registered.id],
      );
      await query(
        `INSERT INTO integration_schema.provisioning_jobs
           (id, tenant_id, module_key, target_version, status)
         VALUES ($1, $2, $3, $4, 'pending')`,
        [randomUUID(), tenantId, moduleKey, registered.version],
      );
      await query(
        `INSERT INTO audit_schema.audit_logs (id, actor_id, tenant_id, action, metadata)
         VALUES ($1, $2, $3, 'platform.entitlement.provisioning_requested', $4::jsonb)`,
        [
          randomUUID(),
          actorId,
          tenantId,
          JSON.stringify({ moduleKey, targetVersion: registered.version }),
        ],
      );
      await this.appendEntitlementEvent(query, tenantId, moduleKey, true);
    });
    return { status: 'provisioning' };
  }

  private async appendEntitlementEvent(
    query: (text: string, values?: unknown[]) => Promise<unknown>,
    tenantId: string,
    moduleKey: string,
    enabled: boolean,
  ): Promise<void> {
    const event = createIntegrationEvent({
      id: randomUUID(),
      type: 'platform.entitlement.changed',
      version: 1,
      tenantId,
      source: 'platform-core',
      correlationId: tenantId,
      payload: { tenantId, moduleKey, enabled },
    });
    await query(
      `INSERT INTO integration_schema.outbox_events
       (id,aggregate_type,aggregate_id,event_type,event_version,payload,occurred_at)
       VALUES ($1,'tenant-entitlement',$2,$3,$4,$5::jsonb,$6)`,
      [
        event.id,
        tenantId,
        event.type,
        event.version,
        JSON.stringify(event),
        event.occurredAt,
      ],
    );
  }

  async tenantMembers(tenantId: string): Promise<unknown[]> {
    const result = await this.pool.query(
      `SELECT m.id, u.id AS "userId", u.email, u.display_name AS "displayName", m.status,
              coalesce(array_agg(DISTINCT r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles
         FROM tenancy_schema.tenant_memberships m
         JOIN identity_schema.users u ON u.id = m.user_id
         LEFT JOIN authorization_schema.user_roles ur ON ur.membership_id = m.id
         LEFT JOIN authorization_schema.roles r ON r.id = ur.role_id
        WHERE m.tenant_id = $1 GROUP BY m.id, u.id ORDER BY u.display_name`,
      [tenantId],
    );
    return result.rows;
  }

  async assignTenantRole(
    tenantId: string,
    membershipId: string,
    roleKey: string,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO authorization_schema.user_roles (user_id, role_id, membership_id, assignment_key)
       SELECT m.user_id, r.id, m.id, concat(m.id::text, ':', r.key)
         FROM tenancy_schema.tenant_memberships m
         JOIN authorization_schema.roles r ON r.key = $3 AND r.scope = 'tenant'
        WHERE m.id = $2 AND m.tenant_id = $1
       ON CONFLICT (assignment_key) DO NOTHING`,
      [tenantId, membershipId, roleKey],
    );
  }

  async onModuleDestroy(): Promise<void> {
    const authorizationPools = [...this.tenantAuthorizationPools.values(), ...this.tenantCorePools.values()];
    this.tenantAuthorizationPools.clear();
    this.tenantCorePools.clear();
    await Promise.all(authorizationPools.map(({ pool }) => pool.end()));
    await this.pool.end();
  }

  private async tenantSummaries(tenantId?: string): Promise<TenantSummary[]> {
    const result = await this.pool.query<TenantSummary>(
      `SELECT t.id, t.slug, t.name, t.status, t.created_at AS "createdAt",
              CASE WHEN admin.core_user_id IS NULL THEN NULL ELSE jsonb_build_object(
                'userId', admin.core_user_id,
                'email', admin.email,
                'displayName', admin.display_name
              ) END AS admin,
              CASE WHEN d.id IS NULL THEN NULL ELSE jsonb_build_object(
                'databaseName', d.database_name,
                'host', d.host,
                'port', d.port,
                'secretRef', d.secret_ref,
                'ssl', d.ssl,
                'status', d.status
              ) END AS database,
              coalesce(
                jsonb_agg(
                  jsonb_build_object(
                    'key', mo.key,
                    'name', mo.name,
                    'version', mo.version,
                    'status', e.status
                  ) ORDER BY mo.name
                ) FILTER (WHERE mo.id IS NOT NULL),
                '[]'::jsonb
              ) AS modules
         FROM tenancy_schema.tenants t
         LEFT JOIN LATERAL (
           SELECT d.core_user_id, d.email, d.full_name AS display_name
             FROM tenancy_schema.tenant_admin_directory d
            WHERE d.tenant_id = t.id
            LIMIT 1
         ) admin ON true
         LEFT JOIN tenancy_schema.tenant_db_configs d ON d.tenant_id = t.id
         LEFT JOIN subscription_schema.tenant_entitlements e ON e.tenant_id = t.id
         LEFT JOIN module_registry_schema.modules mo ON mo.id = e.module_id
        WHERE ($1::uuid IS NULL OR t.id = $1::uuid)
          -- Tenant hệ thống (vùng Cá nhân của ERP Connect, platform 0037) không phải công ty: ẩn khỏi Super admin (không gói, không hạn mức, không quản trị viên).
          AND coalesce(to_jsonb(t)->>'system_kind', '') = ''
        GROUP BY t.id, admin.core_user_id, admin.email, admin.display_name,
                 d.id, d.database_name, d.host, d.port, d.secret_ref, d.ssl, d.status
        ORDER BY t.name`,
      [tenantId ?? null],
    );
    return result.rows;
  }

  private async tenantSummary(tenantId: string): Promise<TenantSummary> {
    const tenant = (await this.tenantSummaries(tenantId))[0];
    if (!tenant) throw new NotFoundException('Không tìm thấy tenant.');
    return tenant;
  }

  private async createPrincipal(
    row: LoginRow,
    sessionId: string,
    queryable: Pick<typeof this.pool, 'query'> = this.pool,
  ): Promise<AuthenticatedPrincipal> {
    const access = await this.rolesAndPermissions(
      row.id,
      row.membership_id,
      queryable,
    );
    const base = {
      userId: row.id,
      sessionId,
      email: row.email,
      displayName: row.display_name,
      ...access,
    };
    if (row.kind === 'platform-admin')
      return { kind: 'platform-admin', ...base };
    if (!row.tenant_id || !row.tenant_slug || !row.membership_id) {
      throw new UnauthorizedException(
        'Tài khoản không có tenant đang hoạt động.',
      );
    }
    return {
      kind: 'tenant-user',
      ...base,
      tenantId: row.tenant_id,
      tenantSlug: row.tenant_slug,
      membershipId: row.membership_id,
    };
  }

  private async rolesAndPermissions(
    userId: string,
    membershipId: string | null,
    queryable: Pick<typeof this.pool, 'query'> = this.pool,
  ): Promise<{ roles: string[]; permissions: string[] }> {
    const result = await queryable.query<{
      roles: string[];
      permissions: string[];
    }>(
      `SELECT coalesce(array_agg(DISTINCT r.key) FILTER (WHERE r.key IS NOT NULL), '{}') AS roles,
              coalesce(array_agg(DISTINCT p.key) FILTER (WHERE p.key IS NOT NULL), '{}') AS permissions
         FROM authorization_schema.user_roles ur
         JOIN authorization_schema.roles r ON r.id = ur.role_id
         LEFT JOIN authorization_schema.role_permissions rp ON rp.role_id = r.id
         LEFT JOIN authorization_schema.permissions p ON p.id = rp.permission_id
        WHERE ur.user_id = $1 AND ur.membership_id IS NOT DISTINCT FROM $2`,
      [userId, membershipId],
    );
    return result.rows[0] ?? { roles: [], permissions: [] };
  }

  private async sign(principal: AuthenticatedPrincipal): Promise<string> {
    const { privateKey } = await this.getKeys();
    // Không nhúng danh sách quyền: mọi nơi xác minh token đều resolve lại quyền từ DB
    // (verifyAccessToken, access-decisions). Với khóa RS256 4096-bit, quyền đầy đủ của
    // tenant-admin đẩy cookie ep_access vượt 4096 byte và trình duyệt âm thầm bỏ cookie.
    return new SignJWT({ principal: { ...principal, permissions: [] } })
      .setProtectedHeader({ alg: 'RS256', kid: KEY_ID })
      .setSubject(principal.userId)
      .setIssuer('enterprise-platform')
      .setAudience('enterprise-platform-apps')
      .setIssuedAt()
      .setExpirationTime('60m')
      .sign(privateKey);
  }

  private getKeys(): Promise<PlatformIdentityKeys> {
    this.keys ??= this.loadKeys();
    return this.keys;
  }

  private async loadKeys(): Promise<PlatformIdentityKeys> {
    const privatePem = process.env.AUTH_PRIVATE_KEY?.replaceAll('\\n', '\n');
    const publicPem = process.env.AUTH_PUBLIC_KEY?.replaceAll('\\n', '\n');
    const pair =
      privatePem && publicPem
        ? {
            privateKey: await importPKCS8(privatePem, 'RS256'),
            publicKey: await importSPKI(publicPem, 'RS256'),
          }
        : await generateKeyPair('RS256', { modulusLength: 2048 });
    const jwk = await exportJWK(pair.publicKey);
    jwk.kid = KEY_ID;
    jwk.alg = 'RS256';
    jwk.use = 'sig';
    return { ...pair, jwk };
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private async hashPassword(password: string): Promise<string> {
    return hashPasswordValue(password);
  }

  private async provisionTenantCoreAdmin(input: {
    secretRef: string;
    databaseName: string;
    userId: string;
    email: string;
    fullName: string;
    passwordHash: string;
  }): Promise<void> {
    const connectionString = this.tenantConnectionString(
      input.secretRef,
      input.databaseName,
    );
    const readSql = async (relativePath: string) => {
      const content = await readFile(
        join(process.cwd(), 'migrations', relativePath),
        'utf8',
      );
      return content.replace(/^\uFEFF/, '');
    };
    const pool = createPostgresPool(connectionString, {
      max: 1,
      application_name: 'enterprise-platform:tenant-provisioning',
    });
    try {
      for (const migration of TENANT_CORE_MIGRATIONS) {
        await pool.query(await readSql(migration.path));
      }
      await pool.query(
        `INSERT INTO core_schema.users
           (id, username, full_name, email, password_hash, system_role)
         VALUES ($1, $2, $3, $2, $4, 'tenant-admin')`,
        [input.userId, input.email, input.fullName, input.passwordHash],
      );
      await pool.query(`INSERT INTO core_schema.user_roles(user_id,role_id) SELECT $1,id FROM core_schema.roles WHERE key='tenant-admin'`, [input.userId]);
    } finally {
      await pool.end();
    }
  }

  private async removeProvisionedTenantCoreAdmin(
    secretRef: string,
    databaseName: string,
    userId: string,
  ): Promise<void> {
    const connectionString = this.tenantConnectionString(
      secretRef,
      databaseName,
    );
    const pool = createPostgresPool(connectionString, {
      max: 1,
      application_name: 'enterprise-platform:tenant-provisioning-cleanup',
    });
    try {
      await pool.query('DELETE FROM core_schema.users WHERE id = $1', [userId]);
    } catch {
      // Preserve the original Platform transaction error; cleanup can be retried operationally.
    } finally {
      await pool.end();
    }
  }

  private tenantConnectionString(
    secretRef: string,
    databaseName: string,
  ): string {
    try {
      return resolveTenantDatabaseUrl(secretRef, databaseName);
    } catch {
      throw new BadRequestException(
        'Không tìm thấy database secret dành cho tenant.',
      );
    }
  }

  private readonly migratedTenantCores = new Set<string>();

  private async ensureTenantCoreMigrations(
    pool: ReturnType<typeof createPostgresPool>,
    tenantId: string,
  ): Promise<void> {
    if (this.migratedTenantCores.has(tenantId)) return;
    try {
      await pool.query(`
        ALTER TABLE core_schema.organization_nodes
          ADD COLUMN IF NOT EXISTS category varchar(32) NOT NULL DEFAULT 'unit'
          CHECK (category IN ('unit', 'position'));
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = 'core_schema' AND table_name = 'organization_node_types'
          ) THEN
            UPDATE core_schema.organization_nodes n
            SET category = t.category
            FROM core_schema.organization_node_types t
            WHERE n.node_type_id = t.id AND (n.category IS NULL OR n.category = 'unit');
          END IF;
        END $$;
        ALTER TABLE core_schema.organization_nodes
          ALTER COLUMN node_type_id DROP NOT NULL;
        ALTER TABLE core_schema.organization_nodes
          ADD COLUMN IF NOT EXISTS head_position_id uuid
          REFERENCES core_schema.organization_nodes(id) ON DELETE SET NULL;
        CREATE INDEX IF NOT EXISTS organization_nodes_category_idx
          ON core_schema.organization_nodes (category)
          WHERE deleted_at IS NULL;
        CREATE INDEX IF NOT EXISTS organization_nodes_head_position_idx
          ON core_schema.organization_nodes (head_position_id)
          WHERE deleted_at IS NULL;
        -- 0006-position-reports-to.sql
        ALTER TABLE core_schema.organization_nodes
          ADD COLUMN IF NOT EXISTS reports_to_position_id uuid
          REFERENCES core_schema.organization_nodes(id) ON DELETE SET NULL;
        CREATE INDEX IF NOT EXISTS organization_nodes_reports_to_idx
          ON core_schema.organization_nodes (reports_to_position_id)
          WHERE deleted_at IS NULL;
        ALTER TABLE core_schema.organization_node_assignments
          ADD COLUMN IF NOT EXISTS reports_to_position_override_id uuid
          REFERENCES core_schema.organization_nodes(id) ON DELETE SET NULL;

        -- 0007-org-hrm-bridge.sql
        ALTER TABLE core_schema.organization_node_assignments
          ADD COLUMN IF NOT EXISTS employee_id uuid REFERENCES core_schema.employees(id) ON DELETE RESTRICT;

        UPDATE core_schema.organization_node_assignments a
        SET employee_id = e.id
        FROM core_schema.employees e
        WHERE e.user_id = a.user_id
          AND a.employee_id IS NULL
          AND a.deleted_at IS NULL;

        CREATE INDEX IF NOT EXISTS idx_org_assignments_emp_career
          ON core_schema.organization_node_assignments (employee_id, status, start_date DESC)
          WHERE deleted_at IS NULL;

        CREATE OR REPLACE VIEW core_schema.employee_career_history AS
        SELECT
          a.id AS assignment_id,
          a.employee_id,
          a.user_id,
          a.node_id AS position_node_id,
          pos.name  AS position_name,
          pos.code  AS position_code,
          unit.id   AS unit_node_id,
          unit.name AS unit_name,
          a.is_primary,
          a.start_date,
          a.end_date,
          a.status,
          a.note,
          a.created_at,
          a.updated_at
        FROM core_schema.organization_node_assignments a
        JOIN core_schema.organization_nodes pos ON pos.id = a.node_id AND pos.deleted_at IS NULL
        LEFT JOIN core_schema.organization_nodes unit ON unit.id = pos.parent_id AND unit.deleted_at IS NULL
        WHERE a.deleted_at IS NULL;

        -- 0009-assignment-source-decision.sql
        ALTER TABLE core_schema.organization_node_assignments
          ADD COLUMN IF NOT EXISTS source_decision_id uuid;
        CREATE UNIQUE INDEX IF NOT EXISTS uq_org_assignments_source_decision
          ON core_schema.organization_node_assignments (source_decision_id)
          WHERE source_decision_id IS NOT NULL AND deleted_at IS NULL;
      `);
      this.migratedTenantCores.add(tenantId);
    } catch {
      // Ignore if table does not exist yet (e.g. before initial migration)
    }
  }

  private readonly tenantAuthorizationPools = new Map<
    string,
    { readonly pool: ReturnType<typeof createPostgresPool>; readonly version: string }
  >();
  private readonly tenantAuthorizationTargets = new Map<
    string,
    { readonly secretRef: string; readonly databaseName: string; readonly version: string; readonly expiresAt: number }
  >();

  /**
   * Chạy `operation` trên pool giữ lâu của tenant (không đóng sau khi xong).
   *
   * Thông tin kết nối giữ 60 giây để khỏi hỏi DB platform ở mỗi request; đổi `config_version` thì tạo pool mới và
   * đóng pool cũ. Xóa tenant dùng `DROP DATABASE … WITH (FORCE)` nên không bị các kết nối này chặn.
   */
  private async withTenantAuthorizationDatabase<T>(
    tenantId: string,
    operation: (pool: ReturnType<typeof createPostgresPool>) => Promise<T>,
  ): Promise<T> {
    let target = this.tenantAuthorizationTargets.get(tenantId);
    if (!target || target.expiresAt <= Date.now()) {
      const config = await this.pool.query<{
        secret_ref: string;
        database_name: string;
        config_version: string | number;
      }>(
        `SELECT d.secret_ref, d.database_name, d.config_version FROM tenancy_schema.tenant_db_configs d
          JOIN tenancy_schema.tenants t ON t.id=d.tenant_id AND t.status='active'
          WHERE d.tenant_id = $1 AND d.status = 'active' LIMIT 1`,
        [tenantId],
      );
      const database = config.rows[0];
      if (!database) {
        this.tenantAuthorizationTargets.delete(tenantId);
        throw new NotFoundException('Tenant chưa có database đang hoạt động.');
      }
      target = {
        secretRef: database.secret_ref,
        databaseName: database.database_name,
        version: `${database.config_version}:${database.database_name}:${database.secret_ref}`,
        expiresAt: Date.now() + 60_000,
      };
      this.tenantAuthorizationTargets.set(tenantId, target);
    }

    let entry = this.tenantAuthorizationPools.get(tenantId);
    if (!entry || entry.version !== target.version) {
      const previous = entry;
      entry = {
        version: target.version,
        pool: createPostgresPool(this.tenantConnectionString(target.secretRef, target.databaseName), {
          max: 6,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 10_000,
          application_name: 'enterprise-platform:tenant-authorization',
        }),
      };
      this.tenantAuthorizationPools.set(tenantId, entry);
      if (previous) void previous.pool.end().catch(() => undefined);
    }

    await this.ensureTenantCoreMigrations(entry.pool, tenantId);
    return operation(entry.pool);
  }

  private readonly tenantCorePools = new Map<
    string,
    { readonly pool: ReturnType<typeof createPostgresPool>; readonly version: string }
  >();

  /**
   * Chạy `operation` trên pool giữ lâu của tenant cho thao tác quản trị và lời gọi nội bộ (sơ đồ tổ chức, chuỗi quản lý,
   * danh bạ tên...). Trước đây mỗi lần gọi mở rồi đóng một pool mới: mỗi request nội bộ tốn một kết nối TCP + xác thực mới
   * tới DB tenant, và tiến trình Postgres mới chưa có bộ nhớ đệm catalog nên lập kế hoạch truy vấn chậm gấp nhiều lần.
   * Vẫn hỏi DB platform ở mỗi lần gọi (tenant còn hoạt động, DB còn hoạt động) như cũ; đổi `config_version` thì dựng pool
   * mới và đóng pool cũ. Kết nối rảnh tự đóng sau 30 giây. Xóa tenant dùng `DROP DATABASE … WITH (FORCE)` nên không bị chặn.
   */
  private async withTenantCoreDatabase<T>(
    tenantId: string,
    operation: (pool: ReturnType<typeof createPostgresPool>) => Promise<T>,
  ): Promise<T> {
    const config = await this.pool.query<{
      secret_ref: string;
      database_name: string;
      config_version: string | number;
    }>(
      `SELECT d.secret_ref, d.database_name, d.config_version FROM tenancy_schema.tenant_db_configs d
        JOIN tenancy_schema.tenants t ON t.id=d.tenant_id AND t.status='active'
        WHERE d.tenant_id = $1 AND d.status = 'active' LIMIT 1`,
      [tenantId],
    );
    const database = config.rows[0];
    if (!database)
      throw new NotFoundException('Tenant chưa có database đang hoạt động.');
    const version = `${database.config_version}:${database.database_name}:${database.secret_ref}`;
    let entry = this.tenantCorePools.get(tenantId);
    if (!entry || entry.version !== version) {
      const previous = entry;
      entry = {
        version,
        pool: createPostgresPool(
          this.tenantConnectionString(database.secret_ref, database.database_name),
          {
            max: 4,
            idleTimeoutMillis: 30_000,
            connectionTimeoutMillis: 10_000,
            application_name: 'enterprise-platform:tenant-user-management',
          },
        ),
      };
      this.tenantCorePools.set(tenantId, entry);
      if (previous) void previous.pool.end().catch(() => undefined);
    }
    await this.ensureTenantCoreMigrations(entry.pool, tenantId);
    return operation(entry.pool);
  }

  private async createTenantDatabase(databaseName: string): Promise<void> {
    const reserved = await this.pool.query(`SELECT 1 FROM tenancy_schema.tenant_db_configs WHERE database_name=$1
      UNION ALL SELECT 1 FROM integration_schema.tenant_deletion_jobs WHERE status<>'completed' AND snapshot->'target'->>'databaseName'=$1`, [databaseName]);
    if (reserved.rowCount) throw new ConflictException('Database đã được dành cho tenant hiện hữu hoặc đang xóa.');
    const adminUrl = process.env.TENANT_DATABASE_ADMIN_URL;
    if (!adminUrl) {
      throw new BadRequestException(
        'TENANT_DATABASE_ADMIN_URL chưa được cấu hình.',
      );
    }
    const pool = createPostgresPool(adminUrl, {
      max: 1,
      application_name: 'enterprise-platform:database-provisioning',
    });
    try {
      await pool.query(`CREATE DATABASE "${databaseName}"`);
    } catch (error) {
      if (this.isPostgresError(error, '42P04')) {
        throw new ConflictException('Database dành cho tenant đã tồn tại.');
      }
      throw error;
    } finally {
      await pool.end();
    }
  }

  private async dropTenantDatabase(databaseName: string): Promise<void> {
    const adminUrl = process.env.TENANT_DATABASE_ADMIN_URL;
    if (!adminUrl) return;
    const pool = createPostgresPool(adminUrl, {
      max: 1,
      application_name: 'enterprise-platform:database-provisioning-cleanup',
    });
    try {
      await pool.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
    } catch {
      // Keep the provisioning error as the primary error; operational cleanup can retry this database.
    } finally {
      await pool.end();
    }
  }

  private async requireTenantNotDeleting(tenantId: string): Promise<void> {
    const result = await this.pool.query<{ status: string }>('SELECT status FROM tenancy_schema.tenants WHERE id=$1', [tenantId]);
    if (!result.rows[0]) throw new NotFoundException('Không tìm thấy tenant.');
    if (['deleting','deletion_failed'].includes(result.rows[0].status)) throw new ConflictException('Tenant đang xóa hoặc xóa chưa hoàn tất.');
  }

  private isPostgresError(error: unknown, code: string): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === code
    );
  }

  private async verifyPassword(
    stored: string,
    password: string,
  ): Promise<boolean> {
    return verifyPasswordHash(stored, password);
  }
}

async function inPlatformTransaction(
  pool: ReturnType<typeof createPostgresPool>,
  operation: (
    query: (text: string, values?: unknown[]) => Promise<unknown>,
  ) => Promise<void>,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await operation((text, values = []) => client.query(text, values));
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

type OrganizationQueryable = {
  query<T = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: T[]; rowCount: number | null }>;
};

type OrganizationTreeRow = {
  id: string;
  code: string;
  name: string;
};

type OrganizationTreeAssignee = {
  id: string;
  name: string;
  email: string;
  isPrimary: boolean;
};

type OrganizationTreeNodeRow = {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
  typeId: string;
  typeCode: string;
  typeName: string;
  typeCategory: 'unit' | 'position';
  assignees: OrganizationTreeAssignee[];
};

type OrganizationTreeNode = Omit<OrganizationTreeNodeRow, 'parentId'> & {
  children: OrganizationTreeNode[];
};

function toOrganizationTree(
  rows: OrganizationTreeNodeRow[],
): OrganizationTreeNode[] {
  const nodes = new Map<string, OrganizationTreeNode>();
  const children = new Map<string, OrganizationTreeNode[]>();
  const roots: OrganizationTreeNode[] = [];

  for (const row of rows) {
    nodes.set(row.id, {
      id: row.id,
      code: row.code,
      name: row.name,
      typeId: row.typeId,
      typeCode: row.typeCode,
      typeName: row.typeName,
      typeCategory: row.typeCategory,
      assignees: row.assignees,
      children: [],
    });
  }
  for (const row of rows) {
    const node = nodes.get(row.id);
    if (!node) continue;
    if (!row.parentId || !nodes.has(row.parentId)) {
      roots.push(node);
      continue;
    }
    const siblings = children.get(row.parentId) ?? [];
    siblings.push(node);
    children.set(row.parentId, siblings);
  }
  for (const [parentId, childNodes] of children) {
    const parent = nodes.get(parentId);
    if (parent) parent.children = childNodes;
  }
  return roots;
}

function requireOrganizationResource(
  resource: string,
):
  | 'organization_trees'
  | 'organization_node_types'
  | 'organization_nodes'
  | 'organization_node_assignments' {
  const targets = {
    trees: 'organization_trees',
    'node-types': 'organization_node_types',
    nodes: 'organization_nodes',
    assignments: 'organization_node_assignments',
  } as const;
  const target = targets[resource as keyof typeof targets];
  if (!target)
    throw new NotFoundException('Tài nguyên sơ đồ tổ chức không hợp lệ.');
  return target;
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function nullableString(value: unknown): string | null {
  return optionalString(value);
}
function integerOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}
function category(value: unknown): 'unit' | 'position' {
  if (value === 'unit' || value === 'position') return value;
  throw new BadRequestException('Nhóm node phải là UNIT hoặc POSITION.');
}
function organizationStatus(value: unknown): string | null {
  if (value === undefined) return null;
  if (['active', 'inactive', 'archived'].includes(String(value)))
    return String(value);
  throw new BadRequestException('Trạng thái tổ chức không hợp lệ.');
}
function organizationAssignmentStatus(value: unknown): string | null {
  if (value === undefined) return null;
  if (['active', 'inactive', 'ended'].includes(String(value)))
    return String(value);
  throw new BadRequestException('Trạng thái bổ nhiệm không hợp lệ.');
}

function organizationTreePositions(
  value: unknown,
): Record<string, { x: number; y: number }> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('Tọa độ sơ đồ không hợp lệ.');
  }
  const entries = Object.entries(value);
  if (entries.length > 5000) {
    throw new BadRequestException('Sơ đồ vượt quá giới hạn 5.000 node.');
  }
  const positions: Record<string, { x: number; y: number }> = {};
  for (const [id, position] of entries) {
    if (!position || typeof position !== 'object' || Array.isArray(position)) {
      throw new BadRequestException('Tọa độ node không hợp lệ.');
    }
    const { x, y } = position as { x?: unknown; y?: unknown };
    if (
      typeof x !== 'number' ||
      !Number.isFinite(x) ||
      Math.abs(x) > 1_000_000 ||
      typeof y !== 'number' ||
      !Number.isFinite(y) ||
      Math.abs(y) > 1_000_000
    ) {
      throw new BadRequestException('Tọa độ node không hợp lệ.');
    }
    positions[id] = { x, y };
  }
  return positions;
}

async function validateNodeParent(
  pool: OrganizationQueryable,
  treeId: string,
  parentId: string | null,
  nodeId: string,
): Promise<void> {
  if (!parentId) return;
  if (parentId === nodeId)
    throw new BadRequestException('Node không thể là node cha của chính nó.');
  const parent = await pool.query<{
    tree_id: string;
    parent_id: string | null;
  }>(
    'SELECT tree_id,parent_id FROM core_schema.organization_nodes WHERE id=$1 AND deleted_at IS NULL',
    [parentId],
  );
  if (!parent.rows[0] || parent.rows[0].tree_id !== treeId)
    throw new BadRequestException('Node cha phải thuộc cùng sơ đồ tổ chức.');
  let cursor = parent.rows[0];
  while (cursor.parent_id) {
    if (cursor.parent_id === nodeId)
      throw new BadRequestException(
        'Không thể tạo vòng lặp trong sơ đồ tổ chức.',
      );
    const row = await pool.query<{ tree_id: string; parent_id: string | null }>(
      'SELECT tree_id,parent_id FROM core_schema.organization_nodes WHERE id=$1 AND deleted_at IS NULL',
      [cursor.parent_id],
    );
    if (!row.rows[0]) break;
    cursor = row.rows[0];
  }
}

async function validateAssignment(
  pool: OrganizationQueryable,
  nodeId: string,
  userId: string,
  startDate: string | null,
  endDate: string | null,
): Promise<void> {
  if (startDate && endDate && startDate > endDate)
    throw new BadRequestException('Ngày bắt đầu không thể sau ngày kết thúc.');
  const [node, user] = await Promise.all([
    pool.query<{ category: string }>(
      `SELECT COALESCE(n.category, t.category) AS category FROM core_schema.organization_nodes n LEFT JOIN core_schema.organization_node_types t ON t.id=n.node_type_id WHERE n.id=$1 AND n.deleted_at IS NULL`,
      [nodeId],
    ),
    pool.query(
      `SELECT 1 FROM core_schema.users WHERE id=$1 AND status='active' AND is_active=true`,
      [userId],
    ),
  ]);
  if (node.rows[0]?.category !== 'position')
    throw new BadRequestException(
      'Chỉ có thể bổ nhiệm vào node loại POSITION.',
    );
  if (!user.rows[0])
    throw new BadRequestException(
      'Người dùng không tồn tại hoặc đã ngừng hoạt động.',
    );
}
