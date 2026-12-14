import { createHash, randomUUID } from 'node:crypto';
import {
  inTransaction,
  type PostgresClient,
  type createPostgresPool,
} from '@enterprise-platform/adapter-database';
import {
  HRM_ROLE_TEMPLATES,
  TENANT_ADMIN_ROLE,
  TENANT_PERMISSION_ACTIONS,
  TENANT_SCOPABLE_ACTIONS,
  buildPermissionScopes,
  expandTenantActions,
  isHighRiskTenantAction,
  parseDataScopeSpec,
  tenantModulePermissions,
  tenantModulesForActions,
  type DataScopeSpec,
  type TenantAuthorization,
  type TenantAuthorizationAuditEntry,
  type TenantPermission,
  type TenantRole,
  type TenantUserPermissionGrants,
} from '@enterprise-platform/contracts-identity';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

/**
 * Các action cần có để sửa người dùng, theo trường được gửi: tên và email cần `core.users.update`; mật khẩu cần
 * `core.users.password.reset`; trạng thái (khoá, mở khoá) cần `core.users.status.manage`. Người giữ `core.users.update`
 * đã có sẵn hai quyền sau qua bảng bao hàm nên hành vi cũ không đổi. Gửi rỗng thì vẫn đòi `core.users.update`.
 */
export function requiredActionsForUserUpdate(input: {
  fullName?: unknown;
  email?: unknown;
  password?: unknown;
  status?: unknown;
  systemRole?: unknown;
}): string[] {
  const needed = new Set<string>();
  if (input.fullName !== undefined || input.email !== undefined || input.systemRole !== undefined)
    needed.add('core.users.update');
  if (input.password !== undefined) needed.add('core.users.password.reset');
  if (input.status !== undefined) needed.add('core.users.status.manage');
  if (!needed.size) needed.add('core.users.update');
  return [...needed];
}

/** Hồ sơ người dùng đang hoạt động, đọc cùng lượt kiểm tra revision. */
export interface TenantAccessUser {
  id: string;
  email: string;
  fullName: string;
  systemRole: string;
}
type Pool = ReturnType<typeof createPostgresPool>;
type Database = <T>(
  tenantId: string,
  operation: (pool: Pool) => Promise<T>,
) => Promise<T>;
const actionKeys = new Set<string>(TENANT_PERMISSION_ACTIONS.map((a) => a.key));
/**
 * Phân hệ mở cho mọi thành viên: tenant đã bật là ai cũng dùng, không cần vai trò có phân hệ đó.
 * Trợ lý chỉ đọc dữ liệu qua API của từng phân hệ bằng chính token người hỏi, nên quyền thật vẫn
 * do từng phân hệ quyết định. Mạng nội bộ (social) mở cho mọi thành viên; chỉ kiểm duyệt và quản lý
 * chuyên mục còn đòi quyền (hoặc quản trị tenant).
 */
export const OPEN_MEMBER_MODULES: readonly string[] = ['assistant', 'social'];
/** UUID xác định (dạng v5) từ khóa mẫu: cùng khóa cho cùng ID. */
export function hrmTemplateId(kind: 'role' | 'permission', key: string) {
  const h = createHash('sha1')
    .update(`enterprise-platform:hrm-template:${kind}:${key}`)
    .digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

export function uuid(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    throw new BadRequestException('ID không hợp lệ.');
  return value;
}
function strings(value: unknown, ids = false): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 500 ||
    value.some((v) => typeof v !== 'string' || !v || v.length > 100)
  )
    throw new BadRequestException('Danh sách quyền không hợp lệ.');
  return [...new Set(value as string[])].map((v) => (ids ? uuid(v) : v));
}
function metadata(input: Record<string, unknown>) {
  if (
    typeof input.name !== 'string' ||
    !input.name.trim() ||
    input.name.trim().length > 180 ||
    (input.description !== undefined &&
      (typeof input.description !== 'string' ||
        input.description.length > 2000))
  )
    throw new BadRequestException('Tên hoặc mô tả không hợp lệ.');
  return [input.name.trim(), input.description ?? ''];
}

/** Bounded cache; every hit is fenced by a fresh DB revision and active-user check.
 * This works across API replicas without relying on best-effort pub/sub delivery.
 * Sessions and entitlements are always checked by the caller before decisions. */
export class TenantAuthorizationService {
  private readonly cache = new Map<
    string,
    {
      expires: number;
      value: TenantAuthorization;
    }
  >();
  constructor(
    private readonly database: Database,
    private readonly now = Date.now,
  ) {}

  async resolve(
    tenantId: string,
    userId: string,
  ): Promise<TenantAuthorization> {
    return (await this.resolveWithUser(tenantId, userId)).access;
  }

  /**
   * Như `resolve`, kèm hồ sơ người dùng đọc cùng truy vấn kiểm tra revision và trạng thái hoạt động,
   * để nơi ra quyết định truy cập không phải truy vấn bảng users thêm một lần nữa.
   */
  async resolveWithUser(
    tenantId: string,
    userId: string,
  ): Promise<{ access: TenantAuthorization; user: TenantAccessUser }> {
    return this.database(tenantId, async (pool) => {
      const state = (
        await pool.query<{
          revision: string;
          id: string;
          email: string;
          fullName: string;
          systemRole: string;
        }>(
          `SELECT s.revision::text, u.id, u.email, u.full_name AS "fullName", u.system_role AS "systemRole"
         FROM core_schema.authorization_state s
         JOIN core_schema.users u ON u.id=$1 AND u.status='active' AND u.is_active=true WHERE s.id=true`,
          [userId],
        )
      ).rows[0];
      if (!state)
        throw new UnauthorizedException('Người dùng không còn hoạt động.');
      const user: TenantAccessUser = {
        id: state.id,
        email: state.email,
        fullName: state.fullName,
        systemRole: state.systemRole,
      };
      const key = `${tenantId}:${userId}`;
      const cached = this.cache.get(key);
      if (
        cached &&
        cached.expires > this.now() &&
        cached.value.authorizationRevision === state.revision
      )
        return { access: structuredClone(cached.value), user };
      const roleRows = (
        await pool.query<{ key: string; name: string }>(
          `SELECT r.key, r.name FROM core_schema.roles r JOIN core_schema.user_roles ur ON ur.role_id=r.id WHERE ur.user_id=$1`,
          [userId],
        )
      ).rows;
      const roles = roleRows.map((r) => r.key);
      const roleNames = Object.fromEntries(roleRows.map((r) => [r.key, r.name]));
      const admin = roles.includes(TENANT_ADMIN_ROLE);
      const permissions = admin
        ? ['tenant.manage', ...actionKeys]
        : (
            await pool.query<{ key: string }>(
              `SELECT pa.action_key AS key FROM core_schema.user_roles ur
         JOIN core_schema.role_permissions rp ON rp.role_id=ur.role_id
         JOIN core_schema.permission_actions pa ON pa.permission_id=rp.permission_id WHERE ur.user_id=$1
         UNION
         SELECT g.action_key AS key FROM core_schema.user_permission_grants g WHERE g.user_id=$1`,
              [userId],
            )
          ).rows
            .map((r) => r.key)
            .filter((k) => actionKeys.has(k));
      const effective = expandTenantActions(permissions);
      const permissionScopes = admin ? undefined : await this.loadPermissionScopes(pool, userId, effective);
      const value: TenantAuthorization = {
        ...(permissionScopes ? { permissionScopes } : {}),
        roles: ['tenant-user', ...roles.filter((r) => r !== 'tenant-user')],
        roleNames,
        permissions: effective,
        // Quyền vào module suy từ action; quản trị tenant vào mọi module trong gói.
        moduleKeys: admin
          ? ['*', ...OPEN_MEMBER_MODULES]
          : [...new Set([...tenantModulesForActions(effective), ...OPEN_MEMBER_MODULES])],
        authorizationRevision: state.revision,
      };
      if (this.cache.size >= 2000)
        this.cache.delete(this.cache.keys().next().value as string);
      this.cache.set(key, {
        expires: this.now() + 30_000,
        value,
      });
      return { access: structuredClone(value), user };
    });
  }

  /**
   * Hàm thuần trên quyền đã resolve: không truy vấn nên không cần cache kết quả.
   * `_tenantId`/`_userId` còn lại chỉ để giữ chữ ký cũ cho nơi gọi hiện có.
   */
  allowsModule(
    _tenantId: string,
    _userId: string,
    access: TenantAuthorization,
    module: string,
    permission: string,
  ): boolean {
    return (
      (access.moduleKeys.includes('*') || access.moduleKeys.includes(module)) &&
      tenantModulePermissions(module).includes(permission) &&
      (permission === 'module.access' ||
        access.permissions.includes(permission))
    );
  }

  async listRoles(tenantId: string): Promise<TenantRole[]> {
    return this.database(tenantId, async (pool) =>
      (
        await pool.query<
          Omit<TenantRole, 'permissionScopes'> & { actionKeys: string[]; permissionScopes: unknown }
        >(`SELECT r.id,r.key,r.name,r.description,r.is_system AS "isSystem",
      ARRAY(SELECT permission_id::text FROM core_schema.role_permissions WHERE role_id=r.id ORDER BY permission_id) AS "permissionIds",
      ARRAY(SELECT DISTINCT pa.action_key FROM core_schema.role_permissions rp JOIN core_schema.permission_actions pa ON pa.permission_id=rp.permission_id WHERE rp.role_id=r.id) AS "actionKeys",
      ARRAY(SELECT user_id::text FROM core_schema.user_roles WHERE role_id=r.id ORDER BY user_id) AS "userIds",
      COALESCE((SELECT jsonb_object_agg(rp.permission_id::text, rp.scope) FROM core_schema.role_permissions rp WHERE rp.role_id=r.id AND rp.scope IS NOT NULL), '{}'::jsonb) AS "permissionScopes"
      FROM core_schema.roles r ORDER BY r.is_system DESC,r.name`)
      ).rows.map(({ actionKeys, permissionScopes, ...role }) => ({
        ...role,
        permissionScopes: cleanScopeMap(permissionScopes),
        // Chỉ để hiển thị: module được vào là hệ quả của action, không lưu riêng.
        moduleKeys:
          role.key === TENANT_ADMIN_ROLE
            ? ['*']
            : tenantModulesForActions(expandTenantActions(actionKeys)),
      })),
    );
  }

  async listPermissions(tenantId: string): Promise<TenantPermission[]> {
    return this.database(
      tenantId,
      async (pool) =>
        (
          await pool.query<TenantPermission>(`SELECT p.id,p.name,p.description,
      ARRAY(SELECT action_key FROM core_schema.permission_actions WHERE permission_id=p.id ORDER BY action_key) AS "actionKeys",
      ARRAY(SELECT role_id::text FROM core_schema.role_permissions WHERE permission_id=p.id ORDER BY role_id) AS "roleIds"
      FROM core_schema.permissions p ORDER BY p.name`)
        ).rows,
    );
  }

  async userRoles(tenantId: string, userId: string) {
    uuid(userId);
    return this.database(tenantId, async (pool) => {
      if (
        !(
          await pool.query('SELECT 1 FROM core_schema.users WHERE id=$1', [
            userId,
          ])
        ).rowCount
      )
        throw new NotFoundException();
      return {
        roleIds: (
          await pool.query<{ role_id: string }>(
            'SELECT role_id FROM core_schema.user_roles WHERE user_id=$1',
            [userId],
          )
        ).rows.map((r) => r.role_id),
      };
    });
  }

  async userPermissionGrants(
    tenantId: string,
    userId: string,
  ): Promise<TenantUserPermissionGrants> {
    uuid(userId);
    return this.database(tenantId, async (pool) => {
      if (
        !(
          await pool.query('SELECT 1 FROM core_schema.users WHERE id=$1', [
            userId,
          ])
        ).rowCount
      )
        throw new NotFoundException();
      return this.readGrants(pool, userId);
    });
  }

  /** Lịch sử đổi vai trò và quyền bổ sung của một người dùng: tối đa 100 dòng, mới nhất trước. */
  async userAuthorizationHistory(
    tenantId: string,
    userId: string,
  ): Promise<TenantAuthorizationAuditEntry[]> {
    uuid(userId);
    return this.database(tenantId, async (pool) => {
      if (
        !(
          await pool.query('SELECT 1 FROM core_schema.users WHERE id=$1', [
            userId,
          ])
        ).rowCount
      )
        throw new NotFoundException('Không tìm thấy người dùng.');
      const rows = (
        await pool.query<{
          id: string;
          operation: string;
          actorId: string;
          actorName: string | null;
          createdAt: Date | string;
          before: unknown;
          after: unknown;
        }>(
          `SELECT a.id, a.operation, a.actor_id::text AS "actorId", u.full_name AS "actorName",
                  a.created_at AS "createdAt", a.before_data AS before, a.after_data AS after
           FROM core_schema.authorization_audit a
           LEFT JOIN core_schema.users u ON u.id=a.actor_id
           WHERE a.subject_id=$1 AND a.operation IN ('user.roles.replace','user.permissions.replace')
           ORDER BY a.created_at DESC, a.id DESC
           LIMIT 100`,
          [userId],
        )
      ).rows;
      return rows.map((r) => ({
        ...r,
        createdAt:
          r.createdAt instanceof Date ? r.createdAt.toISOString() : r.createdAt,
      }));
    });
  }

  private async readGrants(
    db: Pick<PostgresClient, 'query'>,
    userId: string,
  ): Promise<TenantUserPermissionGrants> {
    const grants = (
      await db.query<{
        actionKey: string;
        grantedBy: string | null;
        grantedAt: Date | string;
        scope: unknown;
      }>(
        `SELECT action_key AS "actionKey", granted_by::text AS "grantedBy", granted_at AS "grantedAt", scope
         FROM core_schema.user_permission_grants WHERE user_id=$1 ORDER BY action_key`,
        [userId],
      )
    ).rows.map((r) => ({
      ...(parseDataScopeSpec(r.scope) ? { scope: parseDataScopeSpec(r.scope) as DataScopeSpec } : {}),
      actionKey: r.actionKey,
      grantedBy: r.grantedBy,
      grantedAt:
        r.grantedAt instanceof Date ? r.grantedAt.toISOString() : r.grantedAt,
    }));
    return { actionKeys: grants.map((g) => g.actionKey), grants };
  }

  /** Serializes all authorization and user-account writes in this tenant. */
  async mutate<T>(
    tenantId: string,
    actorId: string,
    operation: (client: PostgresClient) => Promise<T>,
    /** Một khoá hoặc danh sách khoá: giữ MỘT trong số đó là đủ (kiểm trên bảng gán thô, chưa bung bao hàm). */
    requiredAction?: string | readonly string[],
  ): Promise<T> {
    try {
      return await this.database(tenantId, (pool) =>
        inTransaction(pool, async (client) => {
          await client.query(
            'SELECT revision FROM core_schema.authorization_state WHERE id=true FOR UPDATE',
          );
          const admin = await this.isAdmin(client, actorId);
          if (!admin) {
            if (
              !requiredAction ||
              !(
                await client.query(
                  `SELECT 1 FROM core_schema.users u
            WHERE u.id=$1 AND u.status='active' AND u.is_active=true AND (
              EXISTS (SELECT 1 FROM core_schema.user_roles ur
                JOIN core_schema.role_permissions rp ON rp.role_id=ur.role_id
                JOIN core_schema.permission_actions pa ON pa.permission_id=rp.permission_id
                WHERE ur.user_id=u.id AND pa.action_key=ANY($2::text[]))
              OR EXISTS (SELECT 1 FROM core_schema.user_permission_grants g
                WHERE g.user_id=u.id AND g.action_key=ANY($2::text[])))`,
                  [actorId, typeof requiredAction === 'string' ? [requiredAction] : [...requiredAction]],
                )
              ).rowCount
            )
              throw new ForbiddenException(
                'Không có quyền thực hiện thao tác.',
              );
          }
          return operation(client);
        }),
      );
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '23505')
        throw new ConflictException('Tên hoặc dữ liệu đã tồn tại.');
      if (code === '23503')
        throw new ConflictException(
          'Dữ liệu còn liên kết sử dụng hoặc liên kết không tồn tại.',
        );
      throw error;
    }
  }

  async isAdmin(client: PostgresClient, userId: string) {
    return !!(
      await client.query(
        `SELECT 1 FROM core_schema.user_roles ur JOIN core_schema.roles r ON r.id=ur.role_id
      JOIN core_schema.users u ON u.id=ur.user_id AND u.status='active' AND u.is_active=true
      WHERE ur.user_id=$1 AND r.key='tenant-admin'`,
        [userId],
      )
    ).rowCount;
  }
  async protectAdmin(client: PostgresClient, userId: string, actorId: string) {
    // Assigned admin roles remain privileged even while the target is disabled.
    const targetAdmin = (
      await client.query(
        `SELECT 1 FROM core_schema.user_roles ur
      JOIN core_schema.roles r ON r.id=ur.role_id WHERE ur.user_id=$1 AND r.key='tenant-admin'`,
        [userId],
      )
    ).rowCount;
    if (targetAdmin && !(await this.isAdmin(client, actorId)))
      throw new ForbiddenException(
        'Chỉ quản trị tenant được sửa tài khoản quản trị.',
      );
  }
  /**
   * Phạm vi dữ liệu theo action của một người (vai trò cộng quyền bổ sung). Chỉ đọc khi người đó giữ action nhận phạm vi;
   * không giữ thì không có trường này và phân hệ theo quy tắc mặc định của nó.
   */
  private async loadPermissionScopes(
    db: Pick<PostgresClient, 'query'>,
    userId: string,
    effective: readonly string[],
  ) {
    const scopable = [...TENANT_SCOPABLE_ACTIONS].filter((key) => effective.includes(key));
    if (!scopable.length) return undefined;
    const rows = (
      await db.query<{ actionKey: string; scope: unknown }>(
        `SELECT pa.action_key AS "actionKey", rp.scope FROM core_schema.user_roles ur
           JOIN core_schema.role_permissions rp ON rp.role_id=ur.role_id
           JOIN core_schema.permission_actions pa ON pa.permission_id=rp.permission_id
          WHERE ur.user_id=$1 AND pa.action_key = ANY($2::text[])
         UNION ALL
         SELECT g.action_key AS "actionKey", g.scope FROM core_schema.user_permission_grants g
          WHERE g.user_id=$1 AND g.action_key = ANY($2::text[])`,
        [userId, scopable],
      )
    ).rows;
    return buildPermissionScopes(rows, TENANT_SCOPABLE_ACTIONS);
  }

  /** Quyền hiệu lực (đã bung bao hàm) của một người dùng, đọc trong cùng giao dịch. Quản trị tenant mang `tenant.manage`. */
  async effectiveActionsFor(client: PostgresClient, userId: string): Promise<string[]> {
    if (await this.isAdmin(client, userId)) return ['tenant.manage', ...actionKeys];
    const rows = (
      await client.query<{ key: string }>(
        `SELECT pa.action_key AS key FROM core_schema.user_roles ur
           JOIN core_schema.role_permissions rp ON rp.role_id=ur.role_id
           JOIN core_schema.permission_actions pa ON pa.permission_id=rp.permission_id WHERE ur.user_id=$1
         UNION
         SELECT g.action_key AS key FROM core_schema.user_permission_grants g WHERE g.user_id=$1`,
        [userId],
      )
    ).rows
      .map((r) => r.key)
      .filter((k) => actionKeys.has(k));
    return expandTenantActions(rows);
  }

  /**
   * Chặn leo thang: người không phải quản trị tenant không được đổi mật khẩu, email hay trạng thái của người khác đang
   * giữ quyền RỦI RO CAO (`isHighRiskTenantAction`) mà mình không có (đặt mật khẩu cho kế toán trưởng rồi đăng nhập là
   * chiếm quyền). Quyền thường (xem, tạo, sửa) không tính để nhân sự vẫn hỗ trợ được nhân viên.
   * Đổi chính mình thì bỏ qua; quản trị tenant bỏ qua; đích là quản trị tenant đã do `protectAdmin` chặn.
   */
  async assertNotHigherPrivilege(client: PostgresClient, userId: string, actorId: string) {
    if (userId === actorId || (await this.isAdmin(client, actorId))) return;
    const [actor, target] = await Promise.all([
      this.effectiveActionsFor(client, actorId),
      this.effectiveActionsFor(client, userId),
    ]);
    const held = new Set(actor);
    if (target.some((action) => isHighRiskTenantAction(action) && !held.has(action)))
      throw new ForbiddenException(
        'Bạn không được đổi mật khẩu, email hay khoá tài khoản của người có quyền cao hơn mình.',
      );
  }
  async assertAdminRemains(client: PostgresClient) {
    if (
      !(
        await client.query(`SELECT 1 FROM core_schema.user_roles ur JOIN core_schema.roles r ON r.id=ur.role_id
      JOIN core_schema.users u ON u.id=ur.user_id WHERE r.key='tenant-admin' AND u.status='active' AND u.is_active=true LIMIT 1`)
      ).rowCount
    )
      throw new ConflictException(
        'Tenant phải có ít nhất một quản trị viên đang hoạt động.',
      );
  }
  async audit(
    client: PostgresClient,
    actor: string,
    operation: string,
    subject: string,
    before: unknown,
    after: unknown,
  ) {
    await client.query(
      `INSERT INTO core_schema.authorization_audit(id,actor_id,operation,subject_id,before_data,after_data)
      VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb)`,
      [
        randomUUID(),
        actor,
        operation,
        subject,
        JSON.stringify(before),
        JSON.stringify(after),
      ],
    );
  }

  async savePermission(
    tenantId: string,
    actor: string,
    input: Record<string, unknown>,
    id?: string,
  ) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new BadRequestException('Dữ liệu permission không hợp lệ.');
    if (id) uuid(id);
    return this.mutate(tenantId, actor, async (client) => {
      const before = id
        ? (
            await client.query(
              'SELECT id,name,description FROM core_schema.permissions WHERE id=$1',
              [id],
            )
          ).rows[0]
        : null;
      if (id && !before) throw new NotFoundException();
      const oldActions = id
        ? (
            await client.query<{ action_key: string }>(
              'SELECT action_key FROM core_schema.permission_actions WHERE permission_id=$1',
              [id],
            )
          ).rows.map((r) => r.action_key)
        : [];
      const actions = strings(input.actionKeys ?? oldActions);
      if (!actions.length || actions.some((k) => !actionKeys.has(k)))
        throw new BadRequestException('Chọn ít nhất một hành động hợp lệ.');
      const [name, description] = metadata({ ...before, ...input });
      const target = id ?? randomUUID();
      await client.query(
        `INSERT INTO core_schema.permissions(id,name,description) VALUES ($1,$2,$3)
        ON CONFLICT(id) DO UPDATE SET name=$2,description=$3,updated_at=now()`,
        [target, name, description],
      );
      await client.query(
        'DELETE FROM core_schema.permission_actions WHERE permission_id=$1',
        [target],
      );
      for (const key of actions)
        await client.query(
          'INSERT INTO core_schema.permission_actions VALUES ($1,$2)',
          [target, key],
        );
      await this.audit(
        client,
        actor,
        id ? 'permission.update' : 'permission.create',
        target,
        before ? { ...before, actionKeys: oldActions } : null,
        { name, description, actionKeys: actions },
      );
      return { id: target };
    });
  }

  async saveRole(
    tenantId: string,
    actor: string,
    input: Record<string, unknown>,
    id?: string,
  ) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new BadRequestException('Dữ liệu role không hợp lệ.');
    if (id) uuid(id);
    return this.mutate(tenantId, actor, async (client) => {
      const before = id
        ? (
            await client.query('SELECT * FROM core_schema.roles WHERE id=$1', [
              id,
            ])
          ).rows[0]
        : null;
      if (id && !before) throw new NotFoundException();
      if (before?.is_system)
        throw new ConflictException('Không thể chỉnh sửa role hệ thống.');
      const oldPermissions = id
        ? (
            await client.query<{ permission_id: string }>(
              'SELECT permission_id FROM core_schema.role_permissions WHERE role_id=$1',
              [id],
            )
          ).rows.map((r) => r.permission_id)
        : [];
      const permissions = strings(input.permissionIds ?? oldPermissions, true);
      // `moduleKeys` từ client cũ được bỏ qua: quyền vào module suy từ action của role.
      if (
        (
          await client.query(
            'SELECT id FROM core_schema.permissions WHERE id=ANY($1::uuid[])',
            [permissions],
          )
        ).rowCount !== permissions.length
      )
        throw new BadRequestException('Permission không tồn tại trong tenant.');
      const [name, description] = metadata({ ...before, ...input });
      const target = id ?? randomUUID();
      await client.query(
        `INSERT INTO core_schema.roles(id,key,name,description) VALUES ($1,$2,$3,$4)
        ON CONFLICT(id) DO UPDATE SET name=$3,description=$4,updated_at=now()`,
        [target, `custom-${target}`, name, description],
      );
      // Lưu lại phạm vi của từng Permission trước khi xoá để không mất khi chỉ đổi danh sách Permission.
      const keptScopes = new Map(
        (
          await client.query<{ permission_id: string; scope: unknown }>(
            'SELECT permission_id::text AS permission_id, scope FROM core_schema.role_permissions WHERE role_id=$1',
            [target],
          )
        ).rows.map((r) => [r.permission_id, parseDataScopeSpec(r.scope)] as const),
      );
      const sentScopes = parseScopeInput(input.permissionScopes, permissions);
      await client.query(
        'DELETE FROM core_schema.role_permissions WHERE role_id=$1',
        [target],
      );
      const savedScopes: Record<string, DataScopeSpec> = {};
      for (const pid of permissions) {
        const scope = sentScopes ? (sentScopes.get(pid) ?? null) : (keptScopes.get(pid) ?? null);
        if (scope) savedScopes[pid] = scope;
        await client.query(
          'INSERT INTO core_schema.role_permissions(role_id,permission_id,scope) VALUES ($1,$2,$3::jsonb)',
          [target, pid, scope ? JSON.stringify(scope) : null],
        );
      }
      await this.audit(
        client,
        actor,
        id ? 'role.update' : 'role.create',
        target,
        before
          ? {
              ...before,
              permissionIds: oldPermissions,
              permissionScopes: Object.fromEntries([...keptScopes].filter(([, v]) => v)),
            }
          : null,
        { name, description, permissionIds: permissions, permissionScopes: savedScopes },
      );
      return { id: target };
    });
  }

  async remove(
    tenantId: string,
    actor: string,
    kind: 'roles' | 'permissions',
    id: string,
  ) {
    uuid(id);
    return this.mutate(tenantId, actor, async (client) => {
      const before = (
        await client.query(`SELECT * FROM core_schema.${kind} WHERE id=$1`, [
          id,
        ])
      ).rows[0];
      if (!before) throw new NotFoundException();
      if (before.is_system)
        throw new ConflictException('Không thể xóa role hệ thống.');
      const used =
        kind === 'roles'
          ? await client.query(
              'SELECT user_id AS id FROM core_schema.user_roles WHERE role_id=$1',
              [id],
            )
          : await client.query(
              'SELECT role_id AS id FROM core_schema.role_permissions WHERE permission_id=$1',
              [id],
            );
      if (used.rowCount)
        throw new ConflictException({
          code: 'AUTHORIZATION_IN_USE',
          message: 'Gỡ liên kết sử dụng trước khi xóa.',
          linkedIds: used.rows.map((r) => r.id),
        });
      const links =
        kind === 'roles'
          ? {
              permissionIds: (
                await client.query(
                  'SELECT permission_id AS id FROM core_schema.role_permissions WHERE role_id=$1',
                  [id],
                )
              ).rows.map((r) => r.id),
            }
          : {
              actionKeys: (
                await client.query(
                  'SELECT action_key AS key FROM core_schema.permission_actions WHERE permission_id=$1',
                  [id],
                )
              ).rows.map((r) => r.key),
            };
      await client.query(`DELETE FROM core_schema.${kind} WHERE id=$1`, [id]);
      await this.audit(
        client,
        actor,
        `${kind}.delete`,
        id,
        { ...before, ...links },
        null,
      );
      return { status: 'deleted' };
    });
  }

  async assignRoles(
    tenantId: string,
    actor: string,
    userId: string,
    roleIds: unknown,
  ) {
    uuid(userId);
    const ids = strings(roleIds, true);
    return this.mutate(tenantId, actor, async (client) => {
      if (
        !(
          await client.query('SELECT id FROM core_schema.users WHERE id=$1', [
            userId,
          ])
        ).rowCount
      )
        throw new NotFoundException();
      const before = (
        await client.query<{ role_id: string }>(
          'SELECT role_id FROM core_schema.user_roles WHERE user_id=$1',
          [userId],
        )
      ).rows.map((r) => r.role_id);
      const roles = (
        await client.query<{ id: string; key: string }>(
          'SELECT id,key FROM core_schema.roles WHERE id=ANY($1::uuid[])',
          [ids],
        )
      ).rows;
      if (roles.length !== ids.length)
        throw new BadRequestException('Role không hợp lệ.');
      await client.query(
        'DELETE FROM core_schema.user_roles WHERE user_id=$1',
        [userId],
      );
      for (const role of ids)
        await client.query(
          'INSERT INTO core_schema.user_roles VALUES ($1,$2)',
          [userId, role],
        );
      await client.query(
        `UPDATE core_schema.users SET system_role=$2,updated_at=now() WHERE id=$1`,
        [
          userId,
          roles.some((r) => r.key === 'tenant-admin')
            ? 'tenant-admin'
            : 'tenant-user',
        ],
      );
      await this.assertAdminRemains(client);
      await this.audit(
        client,
        actor,
        'user.roles.replace',
        userId,
        { roleIds: before },
        { roleIds: ids },
      );
      return { roleIds: ids };
    });
  }
  /**
   * Thay toàn bộ quyền bổ sung gán thẳng cho người dùng (ngoài vai trò). Chỉ quản trị tenant
   * (mutate không truyền requiredAction). Khoá không đổi giữ nguyên granted_by/granted_at.
   */
  async setUserPermissionGrants(
    tenantId: string,
    actor: string,
    userId: string,
    keys: unknown,
    scopes?: unknown,
  ): Promise<TenantUserPermissionGrants> {
    uuid(userId);
    const wanted = strings(keys);
    if (wanted.some((k) => !actionKeys.has(k)))
      throw new BadRequestException(
        'Danh sách quyền chứa hành động không hợp lệ.',
      );
    // Phạm vi chỉ có nghĩa với action nhận phạm vi; gửi phạm vi cho action khác là lỗi của người gọi.
    const sentScopes = parseScopeInput(scopes, wanted);
    for (const key of sentScopes?.keys() ?? [])
      if (!TENANT_SCOPABLE_ACTIONS.has(key))
        throw new BadRequestException('Hành động này không có phạm vi dữ liệu.');
    return this.mutate(tenantId, actor, async (client) => {
      if (
        !(
          await client.query('SELECT id FROM core_schema.users WHERE id=$1', [
            userId,
          ])
        ).rowCount
      )
        throw new NotFoundException();
      if (
        (
          await client.query(
            `SELECT 1 FROM core_schema.user_roles ur JOIN core_schema.roles r ON r.id=ur.role_id
             WHERE ur.user_id=$1 AND r.key='tenant-admin'`,
            [userId],
          )
        ).rowCount
      )
        throw new ConflictException(
          'Quản trị tenant đã có toàn quyền, không cần cấp quyền bổ sung.',
        );
      const before = (
        await client.query<{ action_key: string }>(
          'SELECT action_key FROM core_schema.user_permission_grants WHERE user_id=$1 ORDER BY action_key',
          [userId],
        )
      ).rows.map((r) => r.action_key);
      const next = [...wanted].sort();
      const removed = before.filter((k) => !wanted.includes(k));
      const added = next.filter((k) => !before.includes(k));
      if (removed.length)
        await client.query(
          'DELETE FROM core_schema.user_permission_grants WHERE user_id=$1 AND action_key = ANY($2::text[])',
          [userId, removed],
        );
      for (const key of added)
        await client.query(
          'INSERT INTO core_schema.user_permission_grants(user_id,action_key,granted_by) VALUES ($1,$2,$3)',
          [userId, key, actor],
        );
      // Khoá nào có gửi phạm vi thì ghi (null là theo quy tắc phân hệ); không gửi thì giữ nguyên.
      for (const [key, scope] of sentScopes ?? [])
        await client.query(
          'UPDATE core_schema.user_permission_grants SET scope=$3::jsonb WHERE user_id=$1 AND action_key=$2',
          [userId, key, scope ? JSON.stringify(scope) : null],
        );
      await this.audit(
        client,
        actor,
        'user.permissions.replace',
        userId,
        { actionKeys: before },
        { actionKeys: next, ...(sentScopes ? { scopes: Object.fromEntries(sentScopes) } : {}) },
      );
      return this.readGrants(client, userId);
    });
  }
  /**
   * Tạo bộ Permission + Role mẫu HRM. Idempotent: ID xác định theo khóa mẫu,
   * đã tồn tại (kể cả đã đổi tên) thì bỏ qua, không ghi đè. Chỉ tenant admin
   * (mutate không truyền requiredAction).
   */
  /**
   * Tạo bộ vai trò mẫu HRM. `sync = true` (do quản trị tenant chủ động) còn cập nhật vai trò mẫu ĐÃ TỒN TẠI cho khớp
   * bản mẫu hiện hành: thêm quyền còn thiếu, gỡ quyền không còn trong mẫu (ví dụ quyền đọc toàn công ty của
   * Trưởng bộ phận). Chỉ đụng tới vai trò mẫu (ID xác định theo khóa mẫu), không đụng vai trò tùy chỉnh.
   */
  async seedHrmRoleTemplates(tenantId: string, actor: string, sync = false) {
    return this.mutate(tenantId, actor, async (client) => {
      const created: string[] = [];
      const skipped: string[] = [];
      const updated: { name: string; added: string[]; removed: string[] }[] = [];
      for (const template of HRM_ROLE_TEMPLATES) {
        const roleId = hrmTemplateId('role', template.key);
        const permissionId = hrmTemplateId('permission', template.key);
        const role = await client.query(
          `INSERT INTO core_schema.roles(id,key,name,description) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
          [roleId, `custom-${roleId}`, template.name, template.description],
        );
        if (!role.rowCount) {
          if (!sync) {
            skipped.push(template.name);
            continue;
          }
          const current = await client.query<{ action_key: string }>(
            'SELECT action_key FROM core_schema.permission_actions WHERE permission_id=$1',
            [permissionId],
          );
          const have = new Set(current.rows.map((r) => r.action_key));
          const want = new Set<string>(template.actions);
          const added = [...want].filter((key) => !have.has(key));
          const removed = [...have].filter((key) => !want.has(key));
          if (!added.length && !removed.length) {
            skipped.push(template.name);
            continue;
          }
          for (const key of added)
            await client.query(
              'INSERT INTO core_schema.permission_actions VALUES ($1,$2) ON CONFLICT DO NOTHING',
              [permissionId, key],
            );
          if (removed.length)
            await client.query(
              'DELETE FROM core_schema.permission_actions WHERE permission_id=$1 AND action_key = ANY($2::text[])',
              [permissionId, removed],
            );
          await client.query(
            'UPDATE core_schema.roles SET description=$2, updated_at=now() WHERE id=$1',
            [roleId, template.description],
          ).catch(() => undefined);
          await this.audit(client, actor, 'role.template.hrm.sync', roleId, null, {
            name: template.name,
            added,
            removed,
          });
          updated.push({ name: template.name, added, removed });
          continue;
        }
        await client.query(
          `INSERT INTO core_schema.permissions(id,name,description) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
          [permissionId, template.name, template.description],
        );
        const permission = await client.query(
          'SELECT id FROM core_schema.permissions WHERE id=$1',
          [permissionId],
        );
        if (!permission.rowCount)
          throw new ConflictException(
            `Đã có quyền trùng tên '${template.name}' không phải bản mẫu; hãy đổi tên rồi thử lại.`,
          );
        for (const key of template.actions)
          await client.query(
            'INSERT INTO core_schema.permission_actions VALUES ($1,$2) ON CONFLICT DO NOTHING',
            [permissionId, key],
          );
        await client.query(
          'INSERT INTO core_schema.role_permissions VALUES ($1,$2) ON CONFLICT DO NOTHING',
          [roleId, permissionId],
        );
        await this.audit(client, actor, 'role.template.hrm.create', roleId, null, {
          name: template.name,
          actionKeys: template.actions,
        });
        created.push(template.name);
      }
      return { created, updated, skipped };
    });
  }
}

/** Lọc bản đồ phạm vi đọc từ DB: bỏ giá trị hỏng (phân hệ sẽ theo quy tắc mặc định thay vì nới ra). */
function cleanScopeMap(value: unknown): Record<string, DataScopeSpec> {
  const result: Record<string, DataScopeSpec> = {};
  if (!value || typeof value !== 'object') return result;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const spec = parseDataScopeSpec(raw);
    if (spec && spec.mode !== 'module_default') result[key] = spec;
  }
  return result;
}

/**
 * Đọc phạm vi do client gửi: bản đồ khoá (id Permission hoặc khoá action) sang phạm vi. Vắng (`undefined`) trả `undefined`
 * để bên gọi giữ nguyên giá trị cũ. `null` hoặc `module_default` ghi thành null. Khoá ngoài `allowed` bị bỏ qua; giá trị
 * sai dạng là lỗi 400.
 */
function parseScopeInput(
  input: unknown,
  allowed: readonly string[],
): Map<string, DataScopeSpec | null> | undefined {
  if (input === undefined) return undefined;
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new BadRequestException('Phạm vi dữ liệu không hợp lệ.');
  const result = new Map<string, DataScopeSpec | null>();
  for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
    if (!allowed.includes(key)) continue;
    if (raw === null) {
      result.set(key, null);
      continue;
    }
    const spec = parseDataScopeSpec(raw);
    if (!spec) throw new BadRequestException('Phạm vi dữ liệu không hợp lệ.');
    result.set(key, spec.mode === 'module_default' ? null : spec);
  }
  return result;
}
