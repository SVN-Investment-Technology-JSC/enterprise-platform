import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { hashPassword, TenantUsageService, verifyPassword } from '@enterprise-platform/platform-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { HttpException } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { ConnectAuthService } from '../lib/connect-auth.service.js';
import { ActionLimiter, DEFAULT_ACTION_LIMITS } from '../lib/connect-action-limiter.js';
import { ConnectChat } from '../lib/connect-chat.service.js';
import { ConnectCustomerService, fileRulesFrom } from '../lib/connect-customer.service.js';
import type { ConnectDatabases, ConnectLimits } from '../lib/connect-deps.js';
import { NoopFileScanner, type ConnectStorage } from '../lib/connect-files.js';
import { ConnectMessaging } from '../lib/connect-messaging.js';
import { ConnectOtpService } from '../lib/connect-otp.service.js';
import { ConnectAccountService } from '../lib/connect-account.service.js';
import { ConnectAccountStore } from '../lib/connect-account-store.js';
import { PlatformInviteShortCodes, setInviteShortCodeIssuer } from '../lib/connect-invite-codes.js';
import { ConnectPlatformStore } from '../lib/connect-platform-store.js';
import { MemoryRateStore } from '../lib/connect-rate-limiter.js';
import { ConnectSecrets } from '../lib/connect-secrets.js';
import { ConnectStaffService, type StaffPrincipal } from '../lib/connect-staff.service.js';
import { CustomerTokens, IdentityTokens } from '../lib/customer-tokens.js';
import { FakeOtpProvider } from '../lib/otp-providers.js';
import { ConnectPersonal } from '../lib/connect-personal.service.js';
import { PersonalAwareLimits, PersonalDeniedLimits, PersonalSpaceRegistry, PERSONAL_SYSTEM_KIND, setPersonalSpaceRegistry } from '../lib/connect-personal-space.js';

export const ADMIN_URL = process.env['CONNECT_TEST_ADMIN_URL'];
export const SECRET = 'connect-test-secret-key-0123456789abcdef';

export class TestDatabases implements ConnectDatabases {
  constructor(readonly pools: Map<string, Pool>) {}
  async pool(tenantId: string): Promise<Pool> {
    const pool = this.pools.get(tenantId);
    if (!pool) throw new Error(`Không có DB cho tenant ${tenantId}`);
    return pool;
  }
  async transaction<T>(tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await (await this.pool(tenantId)).connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

/** Hạn mức giả: đếm mức dùng THẬT bằng `TenantUsageService`, chỉ cấu hình trần và tính năng. */
export class FakeLimits implements ConnectLimits {
  readonly features = new Map<string, boolean>();
  readonly maxima = new Map<string, number>();
  constructor(private readonly usage: TenantUsageService) {}
  async assertFeature(tenantId: string, featureKey: string): Promise<void> {
    if (this.features.get(`${tenantId}:${featureKey}`) !== true) throw new HttpException({ code: 'TENANT_FEATURE_DISABLED' }, 403);
  }
  async assertWithin(tenantId: string, resourceKey: string, adding = 1): Promise<void> {
    const max = this.maxima.get(`${tenantId}:${resourceKey}`);
    if (max === undefined) return;
    this.usage.invalidate();
    const { used } = await this.usage.usage(tenantId, resourceKey);
    if (used + adding > max) throw new HttpException({ code: 'TENANT_LIMIT_EXCEEDED' }, 402);
  }
}

export class FakeStorage implements ConnectStorage {
  readonly objects = new Map<string, { sizeBytes: number; contentType: string }>();
  readonly deleted: string[] = [];
  readonly uploads: Array<{ key: string; sizeBytes?: number }> = [];
  async createUploadUrl(input: { key: string; sizeBytes?: number }) {
    this.uploads.push({ key: input.key, sizeBytes: input.sizeBytes });
    return `https://storage.test/upload/${input.key}`;
  }
  async createDownloadUrl(key: string, _ttl?: number, options?: { inline?: boolean; attachment?: boolean }) {
    return `https://storage.test/download/${key}?inline=${options?.inline ? 1 : 0}&attachment=${options?.attachment ? 1 : 0}`;
  }
  async objectMetadata(key: string) {
    const object = this.objects.get(key);
    if (!object) throw new Error('NotFound');
    return object;
  }
  async deleteObjects(keys: readonly string[]) {
    this.deleted.push(...keys);
    return { failed: [] };
  }
  /** Ảnh đại diện tài khoản khách (tải thẳng từ máy chủ). */
  async putObject(input: { key: string; contentType: string; body: Uint8Array }) {
    this.objects.set(input.key, { sizeBytes: input.body.length, contentType: input.contentType });
  }
}

export interface TestTenant {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly pool: Pool;
  readonly staff: { readonly agent: StaffPrincipal; readonly manager: StaffPrincipal; readonly nobody: StaffPrincipal };
  /** Tạo thêm nhân viên (quyền do bên gọi chọn). */
  readonly newStaff: (label: string, roles: string[], permissions: string[]) => Promise<StaffPrincipal>;
}

export interface Harness {
  readonly admin: Pool;
  readonly platformPool: Pool;
  readonly tenants: { readonly a: TestTenant; readonly b: TestTenant };
  readonly databases: TestDatabases;
  readonly limits: FakeLimits;
  readonly rates: MemoryRateStore;
  readonly secrets: ConnectSecrets;
  readonly tokens: CustomerTokens;
  readonly identityTokens: IdentityTokens;
  readonly chat: ConnectChat;
  readonly fake: FakeOtpProvider;
  readonly platform: ConnectPlatformStore;
  readonly otp: ConnectOtpService;
  readonly auth: ConnectAuthService;
  /** Tài khoản khách dùng chung (số + mật khẩu); cổng khách giả `https://connect.svndts.com` cho mã chuyển. */
  readonly accounts: ConnectAccountService;
  readonly accountStore: ConnectAccountStore;
  /** Mã mời gõ tay (đã đăng ký làm nơi cấp mã cho `store.insertInvitation`). */
  readonly shortCodes: PlatformInviteShortCodes;
  readonly customers: ConnectCustomerService;
  readonly staff: ConnectStaffService;
  readonly storage: FakeStorage;
  readonly migrationRoot: string;
  /** Vùng Cá nhân (phần W7): chỉ có khi `buildHarness({ personal: true })` — DB thứ ba là tenant hệ thống `ca-nhan` (có cả nhân viên giả để kiểm cách ly). */
  readonly personal: { readonly tenant: TestTenant; readonly service: ConnectPersonal; readonly registry: PersonalSpaceRegistry } | null;
  close(): Promise<void>;
}

/** Giới hạn thao tác của khách trong kiểm thử: nới rộng để các bài chat dày không chạm trần; bài kiểm giới hạn tự hạ ở `limits`. */
export const ACTION_LIMITS: Record<'message' | 'upload' | 'react' | 'group-edit', { limit: number; windowSeconds: number }> = { message: { limit: 5000, windowSeconds: 60 }, upload: { limit: 5000, windowSeconds: 600 }, react: { limit: 5000, windowSeconds: 60 }, 'group-edit': { limit: 5000, windowSeconds: 3600 } };
void DEFAULT_ACTION_LIMITS;

const noCaptcha = { siteKey: null, check: async () => undefined };

/** Dựng 2 tenant (2 DB tạm) + DB nền tảng tạm với migration thật, và các dịch vụ Connect thật. Chỉ chạy với PostgreSQL cục bộ dùng một lần. */
/** `legacyGuestEntry: false`: dựng đúng như bản thật (không vào nhanh, phiên chưa gắn tài khoản bị chặn). Mặc định bật cho các bộ kiểm thử cũ dựng khách bằng `startGuest`. */
export async function buildHarness(options: { readonly personal?: boolean; readonly legacyGuestEntry?: boolean } = {}): Promise<Harness> {
  const url = new URL(ADMIN_URL as string);
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
  const admin = new Pool({ connectionString: url.toString(), max: 2 });
  admin.on('error', () => undefined);
  const root = resolve(process.cwd(), '../../../migrations');
  const created: string[] = [];
  const open = async (label: string, optionsPool: (pool: Pool) => Promise<void>) => {
    const name = `connect_${label}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    // Nhiều bộ kiểm thử cùng tạo DB một lúc: PostgreSQL có thể báo template1 đang bị dùng; thử lại ngắn.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await admin.query(`CREATE DATABASE "${name}"`);
        break;
      } catch (error) {
        if (attempt >= 20 || !/being accessed by other users|tuple concurrently updated/i.test(String((error as Error).message))) throw error;
        await new Promise((resolveWait) => setTimeout(resolveWait, 250 + attempt * 100));
      }
    }
    created.push(name);
    const dbUrl = new URL(url.toString());
    dbUrl.pathname = `/${name}`;
    const pool = new Pool({ connectionString: dbUrl.toString(), max: 6 });
    // Dọn harness xoá DB bằng `DROP DATABASE … WITH (FORCE)`: kết nối còn rảnh (vd. lời gọi Zalo OA chạy nền vừa xong) bị máy chủ cắt (57P01). Bỏ qua lỗi đó
    // thay vì để 'error' không có người nghe làm hỏng cả bộ kiểm thử.
    pool.on('error', () => undefined);
    await optionsPool(pool);
    return pool;
  };
  const tenantDb = async (slug: string, name: string): Promise<TestTenant> => {
    const id = randomUUID();
    const pool = await open('t', async (p) => {
      await p.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
      for (const migration of TENANT_CORE_MIGRATIONS) await p.query(await readFile(resolve(root, migration.path), 'utf8'));
    });
    const make = async (label: string, roles: string[], permissions: string[]): Promise<StaffPrincipal> => {
      const userId = randomUUID();
      await pool.query(`INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $3, $2, 'x', 'active', true)`, [userId, `${label}-${slug}-${userId.slice(0, 6)}@test.local`, label]);
      return { tenantId: id, userId, displayName: label, roles, permissions };
    };
    const staff = {
      // Hai tài khoản mẫu có quyền xem tất cả để các bài kiểm thử chat cũ không phụ thuộc phạm vi; kiểm thử phạm vi dùng `newStaff` với quyền tối thiểu.
      agent: await make('Nhân viên An', [], ['connect.inbox.view', 'connect.customer.view_all']),
      manager: await make('Quản lý Bình', [], ['connect.inbox.manage', 'connect.invite.manage', 'connect.group.manage', 'connect.customer.view_all', 'connect.inbox.shared', 'connect.moderate']),
      nobody: await make('Người ngoài', [], []),
    };
    return { id, slug, name, pool, staff, newStaff: make };
  };

  const platformPool = await open('p', async (p) => {
    await p.query(await readFile(resolve(root, 'platform/0001-platform.sql'), 'utf8'));
    await p.query(await readFile(resolve(root, 'platform/0031-svn-connect.sql'), 'utf8'));
    await p.query(await readFile(resolve(root, 'platform/0034-connect-ip-goc.sql'), 'utf8'));
    await p.query(await readFile(resolve(root, 'platform/0035-connect-dang-nhap-mat-khau.sql'), 'utf8'));
    await p.query(await readFile(resolve(root, 'platform/0036-connect-tai-khoan-chung.sql'), 'utf8'));
    await p.query(await readFile(resolve(root, 'platform/0037-connect-vung-ca-nhan.sql'), 'utf8'));
    await p.query(await readFile(resolve(root, 'platform/0043-connect-lien-ket-tai-khoan-erp.sql'), 'utf8'));
  });
  const a = await tenantDb('cty-a', 'Công ty A');
  const b = await tenantDb('cty-b', 'Công ty B');
  for (const t of [a, b]) await platformPool.query(`INSERT INTO tenancy_schema.tenants (id, slug, name, status) VALUES ($1, $2, $3, 'active')`, [t.id, t.slug, t.name]);
  // Vùng Cá nhân: tenant hệ thống như script dựng (`scripts/connect-personal-space-provision.mjs`), không gói, không bật feature.connect ở hạn mức.
  const personalTenant = options.personal ? await tenantDb('ca-nhan', 'Cá nhân') : null;
  if (personalTenant) {
    await platformPool.query(`INSERT INTO tenancy_schema.tenants (id, slug, name, status, system_kind) VALUES ($1, $2, $3, 'active', $4)`, [personalTenant.id, personalTenant.slug, personalTenant.name, PERSONAL_SYSTEM_KIND]);
    await platformPool.query(`UPDATE connect_platform_schema.personal_space SET tenant_id = $1 WHERE id = 1`, [personalTenant.id]);
  }
  const registry = new PersonalSpaceRegistry(platformPool, 0);
  setPersonalSpaceRegistry(registry);

  const databases = new TestDatabases(new Map([[a.id, a.pool], [b.id, b.pool], ...(personalTenant ? [[personalTenant.id, personalTenant.pool] as [string, Pool]] : [])]));
  const usage = new TenantUsageService(databases as never);
  const limits = new FakeLimits(usage);
  const customerLimits = new PersonalAwareLimits(limits, () => registry);
  const staffLimits = new PersonalDeniedLimits(limits, () => registry);
  for (const t of [a, b]) limits.features.set(`${t.id}:feature.connect`, true);
  const rates = new MemoryRateStore();
  const secrets = ConnectSecrets.fromSecret(SECRET);
  const tokens = new CustomerTokens('customer-session-secret-for-tests-0123456789');
  const identityTokens = new IdentityTokens('customer-session-secret-for-tests-0123456789');
  const fake = new FakeOtpProvider();
  const platform = new ConnectPlatformStore(platformPool);
  const otp = new ConnectOtpService(databases, platform, customerLimits, rates, secrets, { fake }, { zaloReady: async () => false }, noCaptcha);
  const auth = new ConnectAuthService(databases, platform, customerLimits, otp, tokens, identityTokens, null, { legacyGuestEntry: options.legacyGuestEntry ?? true });
  // Bộ kiểm thử cũ dựng khách bằng `startGuest` (lối vào đã bỏ ở bản thật): `legacyGuestEntry` chỉ bật trong harness; luồng mới kiểm ở connect-invite-account.integration.spec.ts.
  const storage = new FakeStorage();
  const accountStore = new ConnectAccountStore(platformPool);
  const shortCodes = new PlatformInviteShortCodes(platformPool, secrets);
  setInviteShortCodeIssuer(shortCodes);
  const accounts = new ConnectAccountService(databases, platform, accountStore, otp, auth, identityTokens, noCaptcha, { hash: hashPassword, verify: verifyPassword }, shortCodes, storage, 'https://connect.svndts.com');
  const messaging = new ConnectMessaging(databases);
  const scanner = new NoopFileScanner();
  const chat = new ConnectChat(databases, messaging, storage, async (tenantId) => (tenantId === a.id ? a.name : tenantId === b.id ? b.name : 'Cá nhân'), new ActionLimiter(rates, ACTION_LIMITS));
  const customers = new ConnectCustomerService(databases, customerLimits, chat, storage, scanner, fileRulesFrom(platform), chat.limiter);
  const staff = new ConnectStaffService(databases, staffLimits, chat, storage, scanner, 'https://connect.svndts.com');

  let personal: Harness['personal'] = null;
  if (personalTenant) {
    const service = new ConnectPersonal(databases, platformPool, platform, accountStore, registry, auth, chat, storage, tokens, rates);
    accounts.setPersonalHooks({
      isPersonalCode: (code) => code === personalTenant.slug,
      assertInvitation: (code) => service.assertInvitation(code),
      acceptForAccount: (row, sessionId, body, context) => service.acceptForAccount(row, sessionId, body, context),
      revokeForAccountSessions: (identityId, sessionIds) => service.revokeForAccountSessions(identityId, sessionIds),
      purgeAccount: (identityId) => service.purgeAccount(identityId),
    });
    customers.setRelayObserver(service);
    personal = { tenant: personalTenant, service, registry };
  }

  return {
    admin, platformPool, tenants: { a, b }, databases, limits, rates, secrets, tokens, identityTokens, chat, fake, platform, otp, auth, accounts, accountStore, shortCodes, customers, staff, storage, migrationRoot: root, personal,
    async close() {
      setInviteShortCodeIssuer(null);
      setPersonalSpaceRegistry(null);
      await Promise.all([a.pool.end(), b.pool.end(), platformPool.end(), ...(personalTenant ? [personalTenant.pool.end()] : [])]);
      for (const name of created) await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.end();
    },
  };
}

export const CTX = (ip = '203.0.113.5') => ({ ip, userAgent: 'jest' });
