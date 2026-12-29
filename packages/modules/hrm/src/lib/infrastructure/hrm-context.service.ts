import { PostgresPoolRegistry } from '@enterprise-platform/adapter-database';
import type {
  AuthenticatedPrincipal,
  DataScopeArea,
  HrmAction,
  TenantAuthorization,
  TenantUserPrincipal,
} from '@enterprise-platform/contracts-identity';
import { branchEmployeeIds } from './hrm-data-scope.js';
import { PlatformIdentityService } from '@enterprise-platform/platform-identity';
import type { HrmRequestKind } from '@enterprise-platform/contracts-hrm';
import { assignedKindsWithoutPermission, assignedRequestIds, decidedKindsOfUser } from './hrm-approval-policy.js';
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { Pool } from 'pg';
import { isProcedureReachable } from './hrm-procedure-api.js';
import { HrmRequestProxyService, requireProxyReason, type ProxyKind } from './hrm-request-proxy.js';

/** Thời gian giữ kết quả "được giao duyệt riêng" của một người (ngắn: đơn mới tạo phải hiện nhanh). */
const ASSIGNED_KINDS_TTL_MS = 10_000;

export { employeeScopeParam } from './hrm-employee-scope.js';

type HrmRequiredPermission = HrmAction | 'module.access';

/** Ngữ cảnh đã được `identity.decide` cho phép trong một request (xem `HrmContextService.getContext`). */
interface GrantedRequestAccess {
  /** Principal Core vừa trả (quyền mới đọc từ DB tenant, không phải quyền trong JWT); giữ bản sao riêng để không bị sửa. */
  readonly access: TenantUserPrincipal;
  readonly tenantId: string;
  readonly pool: Pool;
}

@Injectable()
export class HrmContextService {
  private readonly jwks = createRemoteJWKSet(
    new URL(
      process.env.PLATFORM_JWKS_URL ?? 'http://localhost:3333/api/auth/v1/jwks',
    ),
  );

  private proxyService?: HrmRequestProxyService;

  /** Kết quả "được giao duyệt riêng" của từng người, giữ ngắn hạn và dùng chung giữa năng lực, danh sách duyệt và Bàn làm việc. */
  private readonly assignedKindsCache = new Map<string, { at: number; kinds: HrmRequestKind[]; running?: Promise<HrmRequestKind[]> }>();
  /** Lần tính "loại đơn đã xử lý cho người khác" đang chạy của từng người (không giữ kết quả sau khi xong). */
  private readonly decidedKindsRunning = new Map<string, Promise<HrmRequestKind[]>>();
  /**
   * Kết quả `identity.decide` đã cho phép của từng request (khoá là chính đối tượng request, mất cùng request). Một request
   * HRM thường hỏi quyền 2–3 lần (`hrm.read` rồi quyền tự phục vụ/quản lý); lần sau kiểm quyền trên principal vừa lấy thay vì
   * hỏi lại DB platform + DB tenant. Chỉ nhớ lần được phép: lần bị từ chối không có principal nên lần sau vẫn hỏi `decide`.
   */
  private readonly grantedByRequest = new WeakMap<object, { token: string; granted: Promise<GrantedRequestAccess | undefined> }>();

  constructor(
    private readonly identity: PlatformIdentityService,
    private readonly pools: PostgresPoolRegistry,
    @Optional() proxy?: HrmRequestProxyService,
  ) {
    this.proxyService = proxy;
  }

  /** Dịch vụ phạm vi tạo hộ; dựng khi cần đến lần đầu (chỉ các route tạo hộ dùng). */
  private get proxy(): HrmRequestProxyService {
    return (this.proxyService ??= new HrmRequestProxyService());
  }

  async resolveEmployee(pool: Pool, tenantId: string, userId: string) {
    const result = await pool.query(
      `SELECT e.id, e.full_name FROM core_schema.employees e
      JOIN hrm_schema.employee_profiles ep ON ep.employee_id = e.id AND ep.tenant_id = e.tenant_id
      WHERE e.tenant_id = $1 AND e.user_id = $2 AND e.deleted_at IS NULL AND ep.deleted_at IS NULL`,
      [tenantId, userId],
    );
    if (result.rows[0]) {
      return {
        employeeId: result.rows[0].id as string,
        fullName: result.rows[0].full_name as string,
      };
    }
    const coreEmp = await pool.query(
      `SELECT id, full_name FROM core_schema.employees
       WHERE tenant_id = $1 AND user_id = $2 AND deleted_at IS NULL LIMIT 1`,
      [tenantId, userId],
    );
    if (!coreEmp.rows[0])
      throw new NotFoundException({
        code: 'HRM_EMPLOYEE_NOT_FOUND',
        message: 'Tài khoản chưa được liên kết hồ sơ nhân viên',
      });
    // Nhân sự đã có ở Core nhưng HRM chưa khởi tạo hồ sơ: không tự bịa mã/ngày vào làm, để bộ phận Nhân sự khởi tạo.
    throw new NotFoundException({
      code: 'HRM_PROFILE_NOT_INITIALIZED',
      message: 'Hồ sơ nhân sự HRM của bạn chưa được khởi tạo. Vui lòng liên hệ bộ phận Nhân sự.',
    });
  }

  async getRequestContext(
    request: Request,
    requestedEmployeeId?: string,
    otherPermission: HrmAction = 'hrm.request.manage',
    selfPermission: HrmAction = 'hrm.self.request',
  ) {
    const context = await this.getContext(request, 'hrm.read');
    if (requestedEmployeeId && this.has(context, otherPermission))
      return { ...context, employeeId: requestedEmployeeId };
    const effectiveSelfPermission: HrmAction =
      selfPermission === 'hrm.self.profile.write' &&
      !this.has(context, 'hrm.self.profile.write') &&
      (this.has(context, 'hrm.self.request') ||
        this.has(context, 'hrm.self.read'))
        ? 'hrm.self.read'
        : selfPermission;
    if (!requestedEmployeeId) {
      await this.getContext(request, effectiveSelfPermission);
      return {
        ...context,
        ...(await this.resolveEmployee(
          context.pool,
          context.tenantId,
          context.principal.userId,
        )),
      };
    }
    const own = await context.pool.query(
      `SELECT id FROM core_schema.employees WHERE tenant_id=$1 AND user_id=$2 AND id=$3 AND deleted_at IS NULL`,
      [context.tenantId, context.principal.userId, requestedEmployeeId],
    );
    await this.getContext(
      request,
      own.rowCount ? effectiveSelfPermission : otherPermission,
    );
    return { ...context, employeeId: requestedEmployeeId };
  }

  /**
   * Ngữ cảnh tạo nghỉ phép, tăng ca, công tác: tự tạo cho mình như `getRequestContext`; tạo cho nhân viên khác (tạo hộ)
   * thì cần quyền tạo hộ, nhân viên phải nằm trong phạm vi cấu hình và bắt buộc có lý do. `onBehalf` khác undefined
   * nghĩa là đơn này là đơn tạo hộ và bên gọi phải ghi dấu bằng `recordOnBehalfCreation`.
   */
  async getProxyRequestContext(
    request: Request,
    requestedEmployeeId: string | undefined,
    kind: ProxyKind,
    onBehalfReason?: unknown,
    options: { reasonRequired?: boolean } = {},
  ) {
    if (!requestedEmployeeId) return { ...(await this.getRequestContext(request)), onBehalf: undefined };
    const context = await this.getContext(request, 'hrm.read');
    const own = await context.pool.query(
      `SELECT id FROM core_schema.employees WHERE tenant_id=$1 AND user_id=$2 AND id=$3 AND deleted_at IS NULL`,
      [context.tenantId, context.principal.userId, requestedEmployeeId],
    );
    if (own.rowCount) return { ...(await this.getRequestContext(request, requestedEmployeeId)), onBehalf: undefined };
    await this.proxy.assertCanCreateFor(context, kind, requestedEmployeeId);
    const reason =
      options.reasonRequired === false && !onBehalfReason ? '' : requireProxyReason(onBehalfReason);
    return { ...context, employeeId: requestedEmployeeId, onBehalf: { reason } };
  }

  /**
   * Như `getRequestContext`, nhưng người không có quyền quản lý đơn vẫn xem/tải tệp cho nhân viên nằm trong phạm vi tạo hộ
   * của mình (soạn đơn hộ cần xem trước thời gian và tải chứng từ). Không đòi lý do vì chưa tạo đơn.
   */
  async getRequestContextOrProxy(
    request: Request,
    requestedEmployeeId: string | undefined,
    kind: ProxyKind,
    otherPermission?: HrmAction,
    selfPermission?: HrmAction,
  ) {
    try {
      return await this.getRequestContext(request, requestedEmployeeId, otherPermission, selfPermission);
    } catch (error) {
      if (!(error instanceof ForbiddenException) || !requestedEmployeeId) throw error;
      const { onBehalf: _onBehalf, ...context } = await this.getProxyRequestContext(
        request,
        requestedEmployeeId,
        kind,
        undefined,
        { reasonRequired: false },
      );
      return context;
    }
  }

  /** Dịch vụ phạm vi tạo hộ, dùng cho API danh sách nhân viên được chọn. */
  get proxyScope() {
    return this.proxy;
  }

  /**
   * Lời gọi nội bộ từ module khác (chỉ đọc): xác thực `x-service-token`, lấy
   * tenant từ `x-tenant-id` và DB HRM của tenant qua entitlement. Fail closed
   * khi chưa cấu hình `INTERNAL_SERVICE_TOKEN`.
   */
  async serviceContext(request: Request): Promise<{ tenantId: string; pool: Pool }> {
    const expected = process.env.INTERNAL_SERVICE_TOKEN;
    const header = request.headers['x-service-token'];
    const presented = Array.isArray(header) ? header[0] : header;
    if (
      !expected ||
      !presented ||
      presented.length !== expected.length ||
      !timingSafeEqual(Buffer.from(presented), Buffer.from(expected))
    )
      throw new UnauthorizedException({
        code: 'SERVICE_IDENTITY_INVALID',
        message: 'Service identity không hợp lệ.',
      });
    const tenantHeader = request.headers['x-tenant-id'];
    const tenantId = (Array.isArray(tenantHeader) ? tenantHeader[0] : tenantHeader)?.trim();
    if (!tenantId)
      throw new ForbiddenException({
        code: 'MISSING_TENANT',
        message: 'X-Tenant-ID là bắt buộc cho lời gọi nội bộ.',
      });
    const database = await this.identity.serviceDatabase(tenantId, 'hrm');
    if (!database)
      throw new ForbiddenException({
        code: 'MODULE_NOT_ENTITLED',
        message: 'Tenant chưa bật HRM.',
      });
    return { tenantId, pool: (await this.pools.forTenant(database)) as unknown as Pool };
  }

  private readonly procedureAvailability = new Map<
    string,
    { value: boolean; expiresAt: number }
  >();

  /**
   * Procedure dùng được cho tenant: entitlement `procedure-engine` còn hiệu lực (dịch vụ
   * entitlement của Platform) và API Procedure trả lời. Không đọc DB của Procedure.
   * Cache ngắn để màn hình không gọi mạng ở mọi lần tải.
   */
  async procedureAvailable(tenantId: string): Promise<boolean> {
    const cached = this.procedureAvailability.get(tenantId);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    let value = false;
    try {
      const entitled = await this.identity.serviceDatabase(
        tenantId,
        'procedure-engine',
      );
      value = entitled !== null && (await isProcedureReachable(tenantId));
    } catch {
      value = false;
    }
    this.procedureAvailability.set(tenantId, {
      value,
      expiresAt: Date.now() + 10_000,
    });
    return value;
  }

  has(context: { principal: AuthenticatedPrincipal }, permission: HrmAction) {
    return (
      context.principal.permissions?.includes(permission) ||
      context.principal.permissions?.includes('tenant.manage') ||
      context.principal.permissions?.includes('hrm.manage')
    );
  }

  /**
   * Các loại đơn người dùng CHƯA có quyền duyệt HRM nhưng đang được giao xử lý (quản lý trực tiếp hoặc QLTT theo ngày của đơn,
   * chức danh chỉ định/dự phòng, người được Procedure giao). Một lần tính dùng chung cho nhiều lời gọi đồng thời (mở màn duyệt
   * gọi 6 danh sách + năng lực cùng lúc) và giữ vài giây; `fresh` bỏ qua phần đã giữ. Phần đọc từ Procedure có thời gian chờ
   * riêng nên Procedure chậm không làm mất phần đơn do quản lý trực tiếp / QLTT được giao.
   */
  async assignedKinds(
    context: { pool: Pool; tenantId: string; principal: { userId: string; permissions?: readonly string[] } },
    options: { fresh?: boolean } = {},
  ): Promise<HrmRequestKind[]> {
    const key = `${context.tenantId}:${context.principal.userId}`;
    const cached = this.assignedKindsCache.get(key);
    if (cached?.running) return cached.running;
    if (cached && !options.fresh && Date.now() - cached.at < ASSIGNED_KINDS_TTL_MS) return cached.kinds;
    const running = assignedKindsWithoutPermission(context.pool, context.tenantId, {
      userId: context.principal.userId,
      permissions: context.principal.permissions,
    })
      .catch(() => cached?.kinds ?? [])
      .then((kinds) => {
        if (this.assignedKindsCache.size > 2000) this.assignedKindsCache.clear();
        this.assignedKindsCache.set(key, { at: Date.now(), kinds });
        return kinds;
      });
    this.assignedKindsCache.set(key, { at: cached?.at ?? 0, kinds: cached?.kinds ?? [], running });
    return running;
  }

  /**
   * Các loại đơn mà người dùng đã duyệt / từ chối đơn của người khác (xem `decidedKindsOfUser`). Luôn tính lại (đơn vừa xử lý
   * phải hiện ngay ở "Đã xử lý"); các danh sách mở đồng thời dùng chung MỘT lần tính đang chạy. Lỗi thì coi như không có.
   */
  async decidedKinds(
    context: { pool: Pool; tenantId: string; principal: { userId: string } },
  ): Promise<HrmRequestKind[]> {
    const key = `${context.tenantId}:${context.principal.userId}`;
    const running = this.decidedKindsRunning.get(key);
    if (running) return running;
    const next = Promise.resolve()
      .then(() => decidedKindsOfUser(context.pool, context.tenantId, context.principal.userId))
      .catch(() => [] as HrmRequestKind[])
      .finally(() => this.decidedKindsRunning.delete(key));
    this.decidedKindsRunning.set(key, next);
    return next;
  }

  /**
   * Phạm vi đọc: có `permission` (đọc toàn tenant) thì xem mọi nhân viên; ngược lại chỉ xem dữ liệu của chính mình.
   * `approverPermissions` chỉ truyền khi người dùng đang mở danh sách CHỜ DUYỆT (forApproval): người có một trong
   * các quyền duyệt được đọc, và danh sách khi đó bị giới hạn theo phạm vi cấp dưới bởi bộ lọc duyệt của handler.
   * Quyền duyệt tự nó KHÔNG cho đọc toàn tenant.
   */
  async scoped(
    request: Request,
    permission: HrmAction,
    requestedEmployeeId?: string,
    approverPermissions: readonly HrmAction[] = [],
    /**
     * Loại dữ liệu để xét phạm vi xem theo nhánh. Chỉ truyền ở route đã lọc theo `employeeIds` (xem `employeeScopeParam`):
     * người có phạm vi nhánh nhận `employeeIds` (mình và mọi nhân sự trong nhánh) thay vì chỉ `employeeId` của mình.
     */
    area?: DataScopeArea,
  ): Promise<{
    principal: AuthenticatedPrincipal;
    tenantId: string;
    pool: Pool;
    employeeId?: string;
    employeeIds?: string[];
  }> {
    const context = await this.getContext(request, 'hrm.read');
    if (
      this.has(context, permission) ||
      approverPermissions.some((p) => this.has(context, p))
    )
      return { ...context, employeeId: requestedEmployeeId };
    // Danh sách chờ duyệt của người không có quyền duyệt HRM nhưng được giao xử lý (người dự phòng của PE hoặc chức
    // danh duyệt dự phòng): được đọc. Mọi loại đơn dùng chung một quyền duyệt nên không suy ra được loại đơn từ bộ
    // quyền; bộ lọc duyệt của handler vẫn giới hạn danh sách đúng các đơn được giao của loại đang mở.
    if (
      approverPermissions.length > 0 &&
      // Danh sách duyệt luôn tính lại (đơn mới giao phải hiện ngay); các danh sách mở đồng thời dùng chung MỘT lần tính.
      ((await this.assignedKinds(context, { fresh: true })).length > 0 ||
        // Đã duyệt / từ chối đơn của người khác: tab "Đã xử lý" phải thấy các đơn đó dù hiện không được giao đơn nào. Bộ lọc
        // duyệt của handler (phạm vi xem) chỉ thêm đúng các đơn người này đã xử lý.
        (await this.decidedKinds(context)).length > 0)
    )
      return { ...context, employeeId: requestedEmployeeId };
    if (area) {
      const branch = await this.branchScope(context, area);
      if (branch) {
        if (requestedEmployeeId) {
          if (!branch.includes(requestedEmployeeId))
            throw new ForbiddenException('Nhân viên này nằm ngoài phạm vi bạn được xem');
          return { ...context, employeeId: requestedEmployeeId };
        }
        return { ...context, employeeId: undefined, employeeIds: branch };
      }
    }
    await this.getContext(request, 'hrm.self.read');
    const own = await this.resolveEmployee(
      context.pool,
      context.tenantId,
      context.principal.userId,
    );
    if (requestedEmployeeId && requestedEmployeeId !== own.employeeId)
      throw new ForbiddenException('Chỉ được xem dữ liệu của bản thân');
    return { ...context, employeeId: own.employeeId };
  }

  /**
   * Nhân sự người gọi được XEM theo phạm vi nhánh (cấp ở màn Phân quyền) cho loại dữ liệu `area`, gồm cả chính họ.
   * `null` khi người gọi không có phạm vi nhánh nào cho loại dữ liệu này. Phạm vi chỉ mở quyền đọc.
   */
  async branchScope(
    context: { pool: Pool; tenantId: string; principal: { userId: string; authorizationRevision?: string } },
    area: DataScopeArea,
  ): Promise<string[] | null> {
    return branchEmployeeIds(context.pool, context.tenantId, context.principal.userId, area, context.principal.authorizationRevision);
  }

  /**
   * Ngữ cảnh cho thao tác xử lý một đơn cụ thể (duyệt, từ chối, huỷ). Người có quyền duyệt loại đơn vào như thường;
   * người không có quyền nhưng đang được giao đúng đơn này (người giữ chức danh dự phòng của đơn duyệt trực tiếp,
   * hoặc người được Procedure giao) vẫn vào được, khớp với danh sách chờ duyệt của họ. Phạm vi và quy tắc tự duyệt do
   * `assertCanDecide` kiểm tra tiếp.
   */
  async approverContext(
    request: Request,
    permission: HrmAction,
    kind: HrmRequestKind,
    requestId: string,
  ) {
    try {
      return await this.getContext(request, permission);
    } catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
      const context = await this.getContext(request, 'hrm.read');
      const assigned = await assignedRequestIds(
        context.pool,
        context.tenantId,
        kind,
        context.principal.userId,
      );
      if (assigned.includes(requestId)) return context;
      throw error;
    }
  }

  async getContext(
    request: Request,
    requiredPermission: HrmRequiredPermission = 'hrm.read',
  ): Promise<{
    principal: AuthenticatedPrincipal;
    tenantId: string;
    pool: Pool;
  }> {
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
      !request.headers.authorization?.startsWith('Bearer ')
    ) {
      const header = request.headers['x-csrf-token'];
      const supplied = Array.isArray(header) ? header[0] : header;
      if (!supplied || supplied !== request.cookies?.ep_csrf) {
        throw new ForbiddenException({
          code: 'CSRF_INVALID',
          message: 'CSRF token không hợp lệ.',
        });
      }
    }
    const bearer = request.headers.authorization;
    let token = bearer?.startsWith('Bearer ')
      ? bearer.slice(7)
      : (request.cookies?.ep_access as string | undefined);

    // Fallback: parse raw cookie header if request.cookies is not populated by middleware
    if (!token && request.headers.cookie) {
      const match = request.headers.cookie.match(/(?:^|;\s*)ep_access=([^;]+)/);
      if (match) {
        token = decodeURIComponent(match[1]);
      }
    }

    if (!token) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Missing authentication token',
      });
    }

    // Cùng request, cùng token và đã được phép một lần: chỉ còn khác nhau ở quyền cần có, kiểm trên principal Core vừa trả
    // bằng đúng hàm `decide` dùng (phiên, gói, quyền vào module không phụ thuộc quyền nên đã đúng từ lần trước).
    const known = this.grantedByRequest.get(request);
    if (known?.token === token) {
      const granted = await known.granted;
      const allowed = granted ? this.allowsWithin(granted.access, requiredPermission) : undefined;
      if (allowed === true && granted)
        return { principal: structuredClone(granted.access), tenantId: granted.tenantId, pool: granted.pool };
      if (allowed === false) throw this.permissionDenied('PERMISSION_DENIED');
    }

    const decided = this.decideForToken(token, requiredPermission);
    const settled = decided.then(
      (value) => value.granted,
      () => undefined,
    );
    if (known?.token !== token || !(await known.granted)) this.grantedByRequest.set(request, { token, granted: settled });
    return (await decided).context;
  }

  /** Xác thực token rồi hỏi Core (`identity.decide`): phiên còn hiệu lực, gói còn bật, có quyền `requiredPermission`. */
  private async decideForToken(
    token: string,
    requiredPermission: HrmRequiredPermission,
  ): Promise<{
    context: { principal: AuthenticatedPrincipal; tenantId: string; pool: Pool };
    granted?: GrantedRequestAccess;
  }> {
    let principal: AuthenticatedPrincipal;
    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        algorithms: ['RS256'],
        issuer: 'enterprise-platform',
        audience: 'enterprise-platform-apps',
      });
      principal = payload.principal as unknown as AuthenticatedPrincipal;
    } catch {
      throw new UnauthorizedException({
        code: 'INVALID_TOKEN',
        message: 'Token is invalid or expired',
      });
    }

    if (principal.kind !== 'tenant-user') {
      throw new ForbiddenException({
        code: 'PLATFORM_ADMIN_NOT_ALLOWED',
        message: 'Only tenant users can access HRM',
      });
    }

    const decision = await this.identity.decide({
      sessionId: principal.sessionId,
      userId: principal.userId,
      tenantId: principal.tenantId,
      moduleKey: 'hrm',
      permission: requiredPermission,
    });

    if (!decision.allowed || !decision.database) {
      throw this.permissionDenied(decision.code ?? 'PERMISSION_DENIED');
    }

    const pool = (await this.pools.forTenant(
      decision.database,
    )) as unknown as Pool;
    const context = {
      principal: decision.principal ?? principal,
      tenantId: principal.tenantId,
      pool,
    };
    // Chỉ nhớ khi Core trả principal có đủ quyền đã giải; không có thì lần sau hỏi lại `decide` như cũ (không bao giờ dùng
    // quyền trong JWT để cho phép).
    const access = decision.principal;
    const granted =
      access && Array.isArray(access.permissions) && Array.isArray(access.moduleKeys)
        ? { access: structuredClone(access), tenantId: principal.tenantId, pool }
        : undefined;
    return { context, granted };
  }

  /**
   * Kiểm thêm một quyền HRM trên principal Core đã giải trong request này, bằng chính hàm `decide` dùng
   * (`TenantAuthorizationService.allowsModule`, hàm thuần). `undefined` khi không kiểm được tại chỗ (khi đó hỏi lại `decide`).
   */
  private allowsWithin(access: TenantUserPrincipal, permission: HrmRequiredPermission): boolean | undefined {
    const authorization = (this.identity as Partial<PlatformIdentityService>).authorization;
    if (typeof authorization?.allowsModule !== 'function') return undefined;
    return authorization.allowsModule(
      access.tenantId,
      access.userId,
      access as unknown as TenantAuthorization,
      'hrm',
      permission,
    );
  }

  private permissionDenied(code: string): ForbiddenException {
    return new ForbiddenException({
      code,
      message: 'You do not have required permissions or entitlement for HRM',
    });
  }

  async getPoolForTenant(tenantId: string): Promise<Pool> {
    const database = await this.identity.serviceDatabase(tenantId, 'hrm');
    if (!database) {
      throw new ForbiddenException({
        code: 'MODULE_NOT_ENTITLED',
        message: 'Tenant chưa bật HRM.',
      });
    }
    return (await this.pools.forTenant(database)) as unknown as Pool;
  }

  async loadActorPrincipal(
    tenantId: string,
    userId: string,
  ): Promise<{
    tenantId: string;
    userId: string;
    displayName?: string;
    email?: string;
    permissions?: readonly string[];
  }> {
    const pool = await this.getPoolForTenant(tenantId);
    const userRes = await pool.query<{
      id: string;
      email: string;
      full_name: string;
      system_role: string;
    }>(
      `SELECT id, email, full_name, system_role FROM core_schema.users WHERE id = $1 AND status = 'active' AND is_active = true`,
      [userId],
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new NotFoundException('Người dùng không tồn tại hoặc đã bị vô hiệu hoá');
    }
    const permRes = await pool.query<{ key: string }>(
      `SELECT pa.action_key AS key FROM core_schema.user_roles ur
       JOIN core_schema.role_permissions rp ON rp.role_id = ur.role_id
       JOIN core_schema.permission_actions pa ON pa.permission_id = rp.permission_id
       WHERE ur.user_id = $1
       UNION
       SELECT g.action_key AS key FROM core_schema.user_permission_grants g WHERE g.user_id = $1`,
      [userId],
    );
    const permissions = permRes.rows.map((r) => r.key);
    if (user.system_role === 'owner' || user.system_role === 'admin') {
      permissions.push(
        'tenant.manage',
        'hrm.manage',
        'hrm.request.approve',
        'hrm.request.approve.all',
      );
    }
    return {
      tenantId,
      userId: user.id,
      displayName: user.full_name,
      email: user.email,
      permissions,
    };
  }
}

