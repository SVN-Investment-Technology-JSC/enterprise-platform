import { ForbiddenException } from '@nestjs/common';
import {
  expandTenantActions,
  HRM_ROLE_TEMPLATES,
  tenantModulesForActions,
  type HrmAction,
} from '@enterprise-platform/contracts-identity';
import type { PlatformIdentityService } from '@enterprise-platform/platform-identity';
import type { PostgresPoolRegistry } from '@enterprise-platform/adapter-database';
import type { Request } from 'express';
import { jwtVerify } from 'jose';
import { HrmContextService } from './hrm-context.service';
import { assignedKindsWithoutPermission, assignedRequestIds, decidedKindsOfUser } from './hrm-approval-policy';
import { branchEmployeeIds } from './hrm-data-scope';

jest.mock('jose', () => ({
  createRemoteJWKSet: jest.fn(),
  jwtVerify: jest.fn(),
}));
jest.mock('./hrm-procedure-api', () => ({ isProcedureReachable: jest.fn() }));
jest.mock('./hrm-approval-policy', () => ({
  assignedKindsWithoutPermission: jest.fn(),
  assignedRequestIds: jest.fn(),
  decidedKindsOfUser: jest.fn(),
}));
jest.mock('./hrm-data-scope', () => ({ branchEmployeeIds: jest.fn() }));

/** Hàm kiểm quyền thật của Core (`decide` dùng đúng `authorization.allowsModule` này); dựng service thật, không truy vấn DB. */
const { PlatformIdentityService: RealIdentity } = jest.requireActual<typeof import('@enterprise-platform/platform-identity')>(
  '@enterprise-platform/platform-identity',
);
const realIdentity = new RealIdentity();
const realAuthorization = realIdentity.authorization;
afterAll(() => realIdentity.onModuleDestroy());

/**
 * Gom kiểm quyền HRM về 1 lần `identity.decide` mỗi request: chứng minh mọi nhánh cho phép / từ chối của `getContext`,
 * `getRequestContext`, `getProxyRequestContext`, `scoped`, `approverContext` cho ra đúng kết quả như khi mỗi lần kiểm đều hỏi
 * `decide` (cách cũ), với các bộ quyền vai trò mẫu HRM và các bộ quyền lẻ.
 */
const OWN = 'emp-own';
const OTHER = 'emp-other';
const IN_BRANCH = 'emp-branch';
const principal = { kind: 'tenant-user', tenantId: 'tenant-a', userId: 'user-a', sessionId: 'session-a' };

const template = (key: string) => HRM_ROLE_TEMPLATES.find((t) => t.key === key)?.actions ?? [];
const ROLE_SETS: Record<string, readonly string[]> = {
  none: [],
  readOnly: ['hrm.read'],
  selfReadOnly: ['hrm.self.read'],
  selfRequestOnly: ['hrm.self.request'],
  readSelfRead: ['hrm.read', 'hrm.self.read'],
  readSelfRequest: ['hrm.read', 'hrm.self.request'],
  readSelfProfileWrite: ['hrm.read', 'hrm.self.profile.write'],
  readManage: ['hrm.read', 'hrm.request.manage'],
  manageNoRead: ['hrm.request.manage', 'hrm.self.request'],
  approverNoRead: ['hrm.request.approve'],
  readApprover: ['hrm.read', 'hrm.self.read', 'hrm.request.approve'],
  readRequestRead: ['hrm.read', 'hrm.request.read'],
  hrmManage: ['hrm.manage'],
  employee: template('employee'),
  departmentHead: template('department-head'),
  hrProfile: template('hr-profile'),
  compBen: template('comp-ben'),
  hrmAdmin: template('hrm-admin'),
};

type Outcome = { ok: Record<string, unknown> } | { error: string; code?: unknown; message?: string };

function fakeIdentity(roleActions: readonly string[], withAuthorization: boolean) {
  const permissions = expandTenantActions(roleActions);
  const access = {
    roles: ['tenant-user'],
    permissions,
    moduleKeys: tenantModulesForActions(permissions),
    authorizationRevision: '7',
  };
  const decide = jest.fn(async (input: { moduleKey: string; permission: string }) => {
    // Như `decideTenantCoreSession`: vào module, rồi quyền (cùng hàm thuần `allowsModule`).
    if (!access.moduleKeys.includes('*') && !access.moduleKeys.includes(input.moduleKey))
      return { allowed: false, code: 'MODULE_ROLE_FORBIDDEN' };
    if (!realAuthorization.allowsModule('tenant-a', 'user-a', access, input.moduleKey, input.permission))
      return { allowed: false, code: 'PERMISSION_DENIED' };
    return {
      allowed: true,
      principal: { ...principal, tenantSlug: 'a', membershipId: 'user-a', ...structuredClone(access) },
      database: { tenantId: 'tenant-a', databaseName: 'tenant_a' },
    };
  });
  return {
    identity: (withAuthorization ? { decide, authorization: realAuthorization } : { decide }) as unknown as PlatformIdentityService,
    decide,
  };
}

const pool = {
  query: jest.fn(async (sql: string, values?: unknown[]) => {
    if (sql.includes('AND id=$3')) return { rows: values?.[2] === OWN ? [{ id: OWN }] : [], rowCount: values?.[2] === OWN ? 1 : 0 };
    if (sql.includes('core_schema.employees')) return { rows: [{ id: OWN, full_name: 'Nhân viên A' }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  }),
};

function services(roleActions: readonly string[]) {
  const pools = { forTenant: jest.fn(async () => pool) } as unknown as PostgresPoolRegistry;
  const once = fakeIdentity(roleActions, true);
  const everyTime = fakeIdentity(roleActions, false);
  return {
    once: new HrmContextService(once.identity, pools),
    everyTime: new HrmContextService(everyTime.identity, pools),
    onceDecide: once.decide,
    everyTimeDecide: everyTime.decide,
  };
}

const request = (method = 'GET') =>
  ({ method, headers: { authorization: 'Bearer token-a' }, cookies: {} }) as unknown as Request;

async function outcome(run: () => Promise<Record<string, unknown>>): Promise<Outcome> {
  try {
    const result = await run();
    return {
      ok: {
        tenantId: result.tenantId,
        employeeId: result.employeeId,
        employeeIds: result.employeeIds,
        fullName: result.fullName,
        onBehalf: result.onBehalf,
        permissions: (result.principal as { permissions?: string[] } | undefined)?.permissions,
      },
    };
  } catch (error) {
    const response = (error as { getResponse?: () => unknown }).getResponse?.();
    return {
      error: (error as Error).constructor.name,
      code: typeof response === 'object' && response ? (response as { code?: unknown }).code : undefined,
      message: (error as Error).message,
    };
  }
}

type Scenario = [name: string, run: (service: HrmContextService, req: Request) => Promise<Record<string, unknown>>];
const PERMISSIONS: readonly (HrmAction | 'module.access')[] = [
  'module.access',
  'hrm.read',
  'hrm.self.read',
  'hrm.self.request',
  'hrm.self.profile.write',
  'hrm.request.manage',
  'hrm.request.read',
  'hrm.request.approve',
  'hrm.manage',
];
const SCENARIOS: Scenario[] = [
  ...PERMISSIONS.map(
    (permission): Scenario => [`getContext ${permission}`, (s, req) => s.getContext(req, permission) as never],
  ),
  ...PERMISSIONS.map(
    (permission): Scenario => [
      `getContext hrm.read rồi ${permission}`,
      async (s, req) => {
        await s.getContext(req, 'hrm.read');
        return s.getContext(req, permission) as never;
      },
    ],
  ),
  ['getRequestContext của mình', (s, req) => s.getRequestContext(req)],
  ['getRequestContext của mình, sửa hồ sơ', (s, req) => s.getRequestContext(req, undefined, 'hrm.request.manage', 'hrm.self.profile.write')],
  ['getRequestContext chỉ định chính mình', (s, req) => s.getRequestContext(req, OWN)],
  ['getRequestContext chỉ định chính mình, sửa hồ sơ', (s, req) => s.getRequestContext(req, OWN, 'hrm.manage', 'hrm.self.profile.write')],
  ['getRequestContext người khác', (s, req) => s.getRequestContext(req, OTHER)],
  ['getRequestContext người khác, quyền khác', (s, req) => s.getRequestContext(req, OTHER, 'hrm.manage', 'hrm.self.read')],
  ['getProxyRequestContext của mình', (s, req) => s.getProxyRequestContext(req, undefined, 'leave')],
  ['getProxyRequestContext chỉ định chính mình', (s, req) => s.getProxyRequestContext(req, OWN, 'leave')],
  ['scoped của mình', (s, req) => s.scoped(req, 'hrm.request.read')],
  ['scoped chỉ định chính mình', (s, req) => s.scoped(req, 'hrm.request.read', OWN)],
  ['scoped người khác', (s, req) => s.scoped(req, 'hrm.request.read', OTHER)],
  ['scoped chờ duyệt', (s, req) => s.scoped(req, 'hrm.request.read', undefined, ['hrm.request.approve', 'hrm.request.approve.all'])],
  ['scoped theo nhánh', (s, req) => s.scoped(req, 'hrm.manage', undefined, [], 'attendance')],
  ['scoped theo nhánh, người trong nhánh', (s, req) => s.scoped(req, 'hrm.manage', IN_BRANCH, [], 'attendance')],
  ['scoped theo nhánh, người ngoài nhánh', (s, req) => s.scoped(req, 'hrm.manage', OTHER, [], 'attendance')],
  ['approverContext được giao', (s, req) => s.approverContext(req, 'hrm.request.approve', 'leave', 'req-assigned')],
  ['approverContext không được giao', (s, req) => s.approverContext(req, 'hrm.request.approve', 'leave', 'req-other')],
  [
    'nhiều lần trong một request (màn duyệt)',
    async (s, req) => {
      await s.getContext(req, 'hrm.read');
      await s.scoped(req, 'hrm.request.read', undefined, ['hrm.request.approve']).catch(() => undefined);
      return s.getRequestContext(req);
    },
  ],
];

describe('HRM: một lần identity.decide mỗi request, phân quyền không đổi', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (jwtVerify as jest.Mock).mockResolvedValue({ payload: { principal } });
    (assignedKindsWithoutPermission as jest.Mock).mockResolvedValue([]);
    (decidedKindsOfUser as jest.Mock).mockResolvedValue([]);
    (assignedRequestIds as jest.Mock).mockResolvedValue(['req-assigned']);
    (branchEmployeeIds as jest.Mock).mockResolvedValue(null);
  });

  for (const [role, actions] of Object.entries(ROLE_SETS)) {
    for (const branch of [false, true]) {
      it(`${role}${branch ? ' (có phạm vi nhánh)' : ''}: mọi nhánh cho/không cho như hỏi decide mỗi lần`, async () => {
        (branchEmployeeIds as jest.Mock).mockResolvedValue(branch ? [OWN, IN_BRANCH] : null);
        const { once, everyTime, onceDecide, everyTimeDecide } = services(actions);
        for (const [name, run] of SCENARIOS) {
          for (const method of ['GET', 'POST']) {
            onceDecide.mockClear();
            everyTimeDecide.mockClear();
            const expected = await outcome(() => run(everyTime, request(method)));
            const actual = await outcome(() => run(once, request(method)));
            expect({ name, method, outcome: actual }).toEqual({ name, method, outcome: expected });
            // Không bao giờ hỏi nhiều hơn cách cũ; lần đầu được phép thì cả request chỉ hỏi đúng một lần.
            expect(onceDecide.mock.calls.length).toBeLessThanOrEqual(everyTimeDecide.mock.calls.length);
            const firstAllowed = (await everyTimeDecide.mock.results[0]?.value)?.allowed === true;
            if (firstAllowed) expect({ name, method, calls: onceDecide.mock.calls.length }).toEqual({ name, method, calls: 1 });
          }
        }
      });
    }
  }

  it('getRequestContext của mình: trước 2 lần decide, nay 1 lần; thiếu quyền tự phục vụ vẫn bị chặn', async () => {
    const allowed = services(['hrm.read', 'hrm.self.request']);
    await expect(allowed.once.getRequestContext(request())).resolves.toMatchObject({ employeeId: OWN });
    expect(allowed.onceDecide).toHaveBeenCalledTimes(1);
    await allowed.everyTime.getRequestContext(request());
    expect(allowed.everyTimeDecide).toHaveBeenCalledTimes(2);

    const denied = services(['hrm.read']);
    await expect(denied.once.getRequestContext(request())).rejects.toMatchObject({
      response: { code: 'PERMISSION_DENIED' },
    });
    expect(denied.onceDecide).toHaveBeenCalledTimes(1);
  });

  it('request khác (đối tượng khác) hoặc token khác thì hỏi lại decide', async () => {
    const { once, onceDecide } = services(['hrm.read', 'hrm.self.read']);
    await once.getContext(request(), 'hrm.read');
    await once.getContext(request(), 'hrm.read');
    expect(onceDecide).toHaveBeenCalledTimes(2);
    const req = request();
    await once.getContext(req, 'hrm.read');
    (req.headers as Record<string, string>).authorization = 'Bearer token-b';
    await once.getContext(req, 'hrm.self.read');
    expect(onceDecide).toHaveBeenCalledTimes(4);
  });

  it('sửa principal đã trả không mở thêm quyền cho lần kiểm sau trong cùng request', async () => {
    const { once, onceDecide } = services(['hrm.read']);
    const req = request();
    const first = await once.getContext(req, 'hrm.read');
    (first.principal.permissions as string[]).push('hrm.manage', 'hrm.request.manage');
    await expect(once.getContext(req, 'hrm.request.manage')).rejects.toBeInstanceOf(ForbiddenException);
    expect(onceDecide).toHaveBeenCalledTimes(1);
  });

  it('Core không trả principal: không dùng quyền trong JWT, lần sau vẫn hỏi decide', async () => {
    (jwtVerify as jest.Mock).mockResolvedValue({
      payload: { principal: { ...principal, permissions: ['hrm.manage'], moduleKeys: ['*'] } },
    });
    const decide = jest.fn(async (input: { permission: string }) =>
      input.permission === 'hrm.read'
        ? { allowed: true, database: { tenantId: 'tenant-a' } }
        : { allowed: false, code: 'PERMISSION_DENIED' },
    );
    const service = new HrmContextService(
      { decide, authorization: realAuthorization } as unknown as PlatformIdentityService,
      { forTenant: async () => pool } as unknown as PostgresPoolRegistry,
    );
    const req = request();
    await service.getContext(req, 'hrm.read');
    await expect(service.getContext(req, 'hrm.manage')).rejects.toBeInstanceOf(ForbiddenException);
    expect(decide).toHaveBeenCalledTimes(2);
  });

  it('lần đầu bị từ chối thì lần sau hỏi decide (approverContext của người dự phòng)', async () => {
    const { once, onceDecide } = services(['hrm.read']);
    await expect(once.approverContext(request(), 'hrm.request.approve', 'leave', 'req-assigned')).resolves.toMatchObject({
      tenantId: 'tenant-a',
    });
    expect(onceDecide).toHaveBeenCalledTimes(2);
  });

  it('phiên hết hạn / tắt gói: lỗi của Core giữ nguyên mã, không nhớ', async () => {
    const decide = jest.fn(async () => ({ allowed: false, code: 'SESSION_INACTIVE' }));
    const service = new HrmContextService(
      { decide, authorization: realAuthorization } as unknown as PlatformIdentityService,
      { forTenant: async () => pool } as unknown as PostgresPoolRegistry,
    );
    const req = request();
    for (let i = 0; i < 2; i++)
      await expect(service.getContext(req, 'hrm.read')).rejects.toMatchObject({ response: { code: 'SESSION_INACTIVE' } });
    expect(decide).toHaveBeenCalledTimes(2);
  });

  it('các lời gọi đồng thời trong một request dùng chung một lần decide', async () => {
    const { once, onceDecide } = services(['hrm.read', 'hrm.self.read', 'hrm.request.read']);
    const req = request();
    await Promise.all([
      once.getContext(req, 'hrm.read'),
      once.scoped(req, 'hrm.request.read'),
      once.getContext(req, 'hrm.self.read'),
    ]);
    expect(onceDecide).toHaveBeenCalledTimes(1);
  });
});
