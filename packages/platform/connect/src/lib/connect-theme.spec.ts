import { CONNECT_ERP_DEFAULT_THEME_VARS, type ConnectPortalTheme } from '@enterprise-platform/contracts-connect';
import { FAMILY_DEFAULT_BASE, NEUTRAL_TONES, UI_THEME_TOKENS, uiThemeCss } from '@enterprise-platform/contracts-identity';
import type { AccountRow, CompanyLinkRow, ConnectAccountStore } from './connect-account-store.js';
import { ConnectAccountService, type PasswordHasher } from './connect-account.service.js';
import { ConnectAuthService } from './connect-auth.service.js';
import type { ConnectDatabases, ConnectLimits } from './connect-deps.js';
import type { ConnectOtpService } from './connect-otp.service.js';
import type { ConnectPlatformStore } from './connect-platform-store.js';
import { EMPTY_PORTAL_THEME, loadPortalTheme, PortalThemeCache, themeAccent, type ThemeQuery } from './connect-theme.js';
import { CustomerTokens, IdentityTokens } from './customer-tokens.js';

/**
 * Giao diện công ty cho phía khách (24/12): `GET portal/:tenantCode` trả `theme` = `uiThemeCss(cấu hình Giao diện của công ty)`, danh sách doanh nghiệp của
 * `account/me` có `accent` (màu nhấn) để tô ô logo. Không cần PostgreSQL (DB tenant giả trả dòng `core_schema.ui_theme`).
 */

/** Cấu hình thật của SAVINA trên prod (24/12). */
const SAVINA = { bg: '#eef6fb', info: '#004f8b', accent: '#8eceff', border: '#def4ff', textSub: '#0b77c8', thColor: '#8a310e', rowHover: '#ffc094', textMuted: '#0b77c8', neutralTone: 'gray', tableBorder: '#ee7721', borderStrong: '#ffffff' };

function themeDb(overrides: unknown, calls: string[] = []): ThemeQuery & { calls: string[] } {
  return {
    calls,
    async query<R extends object>(sql: string) {
      calls.push(sql);
      if (/core_schema\.ui_theme/.test(sql)) return { rows: (overrides === undefined ? [] : [{ overrides }]) as unknown as R[] };
      throw new Error(`câu hỏi không mong đợi: ${sql}`);
    },
  };
}

describe('loadPortalTheme', () => {
  it('cấu hình SAVINA → đúng biến như màn nhân viên (uiThemeCss), có màu nhấn, chữ trên nền nhấn, xám gray', async () => {
    const theme = await loadPortalTheme(themeDb(SAVINA));
    expect(theme).toEqual(uiThemeCss(SAVINA));
    expect(theme.vars['--ept-accent']).toBe('#8eceff');
    expect(theme.vars['--ept-primary-contrast']).toBe('#18181b');
    expect(theme.vars['--ept-info-500']).toBe('#004f8b');
    expect(theme.vars['--ept-bg']).toBe('#eef6fb');
    expect(theme.vars['--ept-neutral-100']).toBe('#f3f4f6');
    expect(theme.fonts).toEqual([]);
    expect(theme.flags).toEqual(expect.arrayContaining(['accent', 'c-primary', 'c-info', 'c-neutral']));
  });

  it('công ty chưa đổi giao diện (không có dòng / overrides rỗng) → giao diện rỗng', async () => {
    expect(await loadPortalTheme(themeDb(undefined))).toEqual(EMPTY_PORTAL_THEME);
    expect(await loadPortalTheme(themeDb({}))).toEqual({ vars: {}, fonts: [], flags: [] });
  });

  it('khoá lạ / giá trị sai bị bỏ; DB lỗi (chưa có bảng) → giao diện rỗng chứ không ném lỗi', async () => {
    const theme = await loadPortalTheme(themeDb({ accent: 'red; background:url(x)', khongCo: '#000000', info: '#004f8b' }));
    expect(theme.vars['--ept-accent']).toBeUndefined();
    expect(theme.vars['--ept-info-500']).toBe('#004f8b');
    const broken: ThemeQuery = { query: async () => Promise.reject(Object.assign(new Error('relation does not exist'), { code: '42P01' })) };
    expect(await loadPortalTheme(broken)).toEqual(EMPTY_PORTAL_THEME);
  });

  it('themeAccent: màu nhấn của công ty hoặc null khi mặc định', () => {
    expect(themeAccent(uiThemeCss(SAVINA))).toBe('#8eceff');
    expect(themeAccent(EMPTY_PORTAL_THEME)).toBeNull();
  });
});

describe('CONNECT_ERP_DEFAULT_THEME_VARS (mặc định ERP phía khách)', () => {
  it('khớp đúng thứ uiThemeCss sinh cho màu gốc mặc định, xám slate và màu chữ/nền/viền mặc định', () => {
    const families = uiThemeCss({ accent: FAMILY_DEFAULT_BASE.primary, info: FAMILY_DEFAULT_BASE.info, success: FAMILY_DEFAULT_BASE.success, warning: FAMILY_DEFAULT_BASE.warning, danger: FAMILY_DEFAULT_BASE.danger }).vars;
    const expected: Record<string, string> = Object.fromEntries(Object.entries(families).filter(([name]) => name.startsWith('--ept-')));
    for (const [step, value] of Object.entries(NEUTRAL_TONES['slate'].ramp)) expected[`--ept-neutral-${step}`] = value;
    for (const token of UI_THEME_TOKENS) if (token.group === 'color' && token.kind === 'color') expected[token.cssVar] = token.default;
    expect(CONNECT_ERP_DEFAULT_THEME_VARS).toEqual(expected);
  });
});

describe('PortalThemeCache', () => {
  it('nhớ theo doanh nghiệp trong thời hạn, hết hạn thì đọc lại; lỗi mở DB → giao diện rỗng', async () => {
    let now = 1_000;
    const cache = new PortalThemeCache(60_000, () => now);
    const calls: string[] = [];
    const db = themeDb(SAVINA, calls);
    const opened = jest.fn(async () => db);
    await cache.get('t1', opened);
    await cache.get('t1', opened);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    now += 61_000;
    await cache.get('t1', opened);
    expect(opened).toHaveBeenCalledTimes(2);
    expect(await cache.get('t2', async () => Promise.reject(new Error('pool lỗi')))).toEqual(EMPTY_PORTAL_THEME);
  });
});

/* ----------------------------- portal(): trả theme của công ty ----------------------------- */

function authHarness(overrides: Record<string, unknown> | undefined) {
  const calls: string[] = [];
  const pools = new Map<string, ThemeQuery>([['tenant-savina', themeDb(overrides, calls)]]);
  const databases = { pool: async (id: string) => pools.get(id) ?? themeDb(undefined) } as unknown as ConnectDatabases;
  const otp = {
    tenantOrThrow: async () => ({ id: 'tenant-savina', slug: 'savina', name: 'SAVINA' }),
    verificationAvailable: async () => false,
  } as unknown as ConnectOtpService;
  const service = new ConnectAuthService(
    databases,
    {} as ConnectPlatformStore,
    {} as ConnectLimits,
    otp,
    new CustomerTokens('customer-secret-for-tests-0123456789abcdef'),
    new IdentityTokens('identity-secret-for-tests-0123456789abcdef'),
    null,
  );
  return { service, calls };
}

describe('ConnectAuthService.portal → theme', () => {
  it('trả theme = uiThemeCss(cấu hình công ty), đọc DB tenant một lần cho nhiều lượt mở', async () => {
    const { service, calls } = authHarness(SAVINA);
    const info = await service.portal('savina');
    expect(info.theme).toEqual(uiThemeCss(SAVINA));
    expect(info.theme?.vars['--ept-accent']).toBe('#8eceff');
    await service.portal('savina');
    expect(calls.filter((sql) => sql.includes('ui_theme'))).toHaveLength(1);
  });

  it('công ty mặc định (POSOTEC chưa đổi giao diện) → theme rỗng', async () => {
    const { service } = authHarness(undefined);
    expect((await service.portal('posotec')).theme).toEqual({ vars: {}, fonts: [], flags: [] });
  });
});

/* ----------------------------- account/me: `accent` của từng doanh nghiệp ----------------------------- */

describe('ConnectAccountService.companyViews → accent', () => {
  it('doanh nghiệp đổi màu nhấn có accent, doanh nghiệp mặc định null', async () => {
    const link = (tenant_id: string, slug: string, name: string): CompanyLinkRow => ({
      tenant_id, slug, name, customer_account_id: `acc-${slug}`, joined_at: new Date(), invited_by_kind: null, invited_by_id: null, invited_by_name: null, invited_via: null, invited_at: null,
    });
    const tenantDb = (themeOverrides: unknown): ThemeQuery => ({
      async query<R extends object>(sql: string) {
        if (sql.includes('ui_theme')) return { rows: (themeOverrides === undefined ? [] : [{ overrides: themeOverrides }]) as unknown as R[] };
        if (sql.includes('to_jsonb(a)')) return { rows: [{ account: { status: 'active', portal_permissions: ['chat'] }, last: null }] as unknown as R[] };
        if (sql.includes('count(*)')) return { rows: [{ n: 2 }] as unknown as R[] };
        throw new Error(`câu hỏi không mong đợi: ${sql}`);
      },
    });
    const pools: Record<string, ThemeQuery> = { 'tenant-savina': tenantDb(SAVINA), 'tenant-posotec': tenantDb(undefined) };
    const databases = { pool: async (id: string) => pools[id] } as unknown as ConnectDatabases;
    const auth = new ConnectAuthService(databases, {} as ConnectPlatformStore, {} as ConnectLimits, {} as ConnectOtpService, new CustomerTokens('customer-secret-for-tests-0123456789abcdef'), new IdentityTokens('identity-secret-for-tests-0123456789abcdef'), null);
    jest.spyOn(auth, 'assertFeatureOn').mockResolvedValue(undefined);
    const accounts = { companies: async () => [link('tenant-savina', 'savina', 'SAVINA'), link('tenant-posotec', 'posotec', 'POSOTEC')] } as unknown as ConnectAccountStore;
    const hasher: PasswordHasher = { hash: async (value) => value, verify: async () => false };
    const service = new ConnectAccountService(databases, {} as ConnectPlatformStore, accounts, {} as ConnectOtpService, auth, new IdentityTokens('identity-secret-for-tests-0123456789abcdef'), { siteKey: null, check: async () => undefined }, hasher, null, null, 'https://connect.svndts.com');
    const views = await service.companyViews({ id: 'identity-1' } as AccountRow);
    const byCode = Object.fromEntries(views.map((v) => [v.tenantCode, v]));
    expect(byCode['savina']).toMatchObject({ accent: '#8eceff', unread: 2, status: 'active' });
    expect(byCode['posotec']).toMatchObject({ accent: null, status: 'active' });
  });
});

// Kiểu dùng ở trên phải khớp hợp đồng (tránh lệch định dạng mà app di động đang đọc).
const _shape: ConnectPortalTheme = uiThemeCss({});
void _shape;
