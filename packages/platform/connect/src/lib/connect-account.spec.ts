import {
  canResetAccountPasswordWithoutCurrent,
  CONNECT_ACCOUNT_LOGIN_LIMITS,
  CONNECT_DEFAULT_ACCOUNT_PRIVACY,
  CONNECT_INVITE_SHORT_CODE_PATTERN,
  inviteExpiryText,
  isAccountDeleteConfirm,
  isAccountHandoff,
  mergeAccountPrivacy,
  normalizeInviteShortCode,
} from '@enterprise-platform/contracts-connect';
import { HttpException } from '@nestjs/common';
import type { AccountRow, ConnectAccountStore } from './connect-account-store.js';
import { privacyOf } from './connect-account-store.js';
import { ConnectAccountService, nextTermsVersion, passwordProblem, sniffAvatar, type PasswordHasher } from './connect-account.service.js';
import type { ConnectAuthService } from './connect-auth.service.js';
import type { ConnectDatabases } from './connect-deps.js';
import { asInviteShortCode, deriveInviteShortCode, inviteShortCodeHash, PlatformInviteShortCodes } from './connect-invite-codes.js';
import type { ConnectOtpService } from './connect-otp.service.js';
import type { ConnectPlatformStore } from './connect-platform-store.js';
import { MemoryRateStore } from './connect-rate-limiter.js';
import { ConnectSecrets } from './connect-secrets.js';
import { IdentityTokens } from './customer-tokens.js';

/**
 * Luật của tài khoản khách dùng chung KHÔNG cần PostgreSQL: luật đặt lại mật khẩu, mã mời gõ tay, giới hạn/khoá đăng nhập (DB nền tảng là bản giả trong bộ nhớ).
 * Bản chạy với PostgreSQL thật ở `connect-account.integration.spec.ts`.
 */

describe('canResetAccountPasswordWithoutCurrent (quên mật khẩu khi không có OTP)', () => {
  it.each([
    [true, 1, false, true],
    [true, 0, false, true],
    [false, 1, false, false],
    [true, 2, false, false],
    [true, 1, true, false],
    [true, 5, true, false],
  ])('phiên doanh nghiệp mới=%s, %i doanh nghiệp, Cá nhân=%s → %s', (freshCompanySession, linkedCompanies, personalEnabled, expected) => {
    expect(canResetAccountPasswordWithoutCurrent({ freshCompanySession, linkedCompanies, personalEnabled })).toBe(expected);
  });
});

describe('mã mời gõ tay', () => {
  const secrets = ConnectSecrets.fromSecret('connect-secret-for-tests-0123456789abcdef');

  it('chuẩn hoá: không phân biệt hoa thường, bỏ dấu cách/gạch, từ chối ký tự dễ nhầm và độ dài sai', () => {
    expect(normalizeInviteShortCode('abc7k2q')).toBe('ABC-7K2Q');
    expect(normalizeInviteShortCode(' ABC 7K2Q ')).toBe('ABC-7K2Q');
    expect(normalizeInviteShortCode('abc-7k2q')).toBe('ABC-7K2Q');
    for (const bad of ['ABO-7K2Q', 'AB1-7K2Q', 'ABC-7K2', 'ABC-7K2QQ', '', 'ABC_7K2I']) expect(normalizeInviteShortCode(bad)).toBeNull();
    // Mã dài (link) không bao giờ bị coi là mã ngắn.
    expect(asInviteShortCode('Zx8k2Q7mP4rT9vB1nC6dF3hJ')).toBeNull();
    expect(asInviteShortCode('abc-7k2q')).toBe('ABC-7K2Q');
  });

  it('dẫn xuất: đúng dạng, cố định theo (mã dài, lần thử), khác nhau giữa các lần thử; dựng lại được từ băm đã lưu', () => {
    const codeHash = 'a'.repeat(64);
    const first = deriveInviteShortCode(secrets, codeHash, 0);
    expect(first).toMatch(CONNECT_INVITE_SHORT_CODE_PATTERN);
    expect(deriveInviteShortCode(secrets, codeHash, 0)).toBe(first);
    expect(deriveInviteShortCode(secrets, codeHash, 1)).not.toBe(first);
    expect(deriveInviteShortCode(ConnectSecrets.fromSecret('khoa-khac-hoan-toan-0123456789abcdefgh'), codeHash, 0)).not.toBe(first);
    const codes = new PlatformInviteShortCodes({ query: jest.fn() } as never, secrets);
    expect(codes.recover(codeHash, inviteShortCodeHash(deriveInviteShortCode(secrets, codeHash, 2)))).toBe(deriveInviteShortCode(secrets, codeHash, 2));
    expect(codes.recover(codeHash, inviteShortCodeHash('ZZZ-ZZZZ'))).toBeNull();
    expect(codes.recover(codeHash, null)).toBeNull();
  });

  it('cấp mã: trùng mã của lời mời khác thì thử mã kế; chưa có bảng (0036) thì không có mã, không lỗi', async () => {
    const rows = new Map<string, string>();
    const pool = {
      query: jest.fn(async (sql: string, params: unknown[]) => {
        if (sql.startsWith('INSERT')) {
          if (rows.has(params[0] as string)) return { rowCount: 0, rows: [] };
          rows.set(params[0] as string, params[2] as string);
          return { rowCount: 1, rows: [] };
        }
        return { rowCount: rows.get(params[0] as string) === params[2] ? 1 : 0, rows: [] };
      }),
    };
    const codes = new PlatformInviteShortCodes(pool as never, secrets);
    const input = { tenantId: 't', invitationId: 'inv-1', codeHash: 'b'.repeat(64), kind: 'tenant' as const, shared: false, expiresAt: new Date() };
    rows.set(inviteShortCodeHash(deriveInviteShortCode(secrets, input.codeHash, 0)), 'inv-khac');
    expect(await codes.issue(input)).toBe(deriveInviteShortCode(secrets, input.codeHash, 1));
    // Gọi lại cho đúng lời mời đó: trả lại đúng mã.
    expect(await codes.issue(input)).toBe(deriveInviteShortCode(secrets, input.codeHash, 1));
    const missing = new PlatformInviteShortCodes({ query: jest.fn(async () => Promise.reject(Object.assign(new Error('no table'), { code: '42P01' }))) } as never, secrets);
    expect(await missing.issue(input)).toBeNull();
  });
});

describe('tiện ích hợp đồng tài khoản', () => {
  it('quyền riêng tư: gộp một phần, bỏ khoá lạ, từ chối giá trị sai; bản lưu thiếu khoá lấy mặc định', () => {
    const merged = mergeAccountPrivacy(CONNECT_DEFAULT_ACCOUNT_PRIVACY, { readReceipts: false, autoDelete: '24h', hacker: 1 });
    expect('value' in merged && merged.value).toEqual({ ...CONNECT_DEFAULT_ACCOUNT_PRIVACY, readReceipts: false, autoDelete: '24h' });
    expect(mergeAccountPrivacy(CONNECT_DEFAULT_ACCOUNT_PRIVACY, { autoDelete: '1y' })).toHaveProperty('error');
    expect(mergeAccountPrivacy(CONNECT_DEFAULT_ACCOUNT_PRIVACY, { readReceipts: 'no' })).toHaveProperty('error');
    expect(mergeAccountPrivacy(CONNECT_DEFAULT_ACCOUNT_PRIVACY, null)).toHaveProperty('error');
    expect(privacyOf({ typingIndicator: false, historyRetention: 3 })).toEqual({ ...CONNECT_DEFAULT_ACCOUNT_PRIVACY, typingIndicator: false });
    expect(privacyOf(null)).toEqual(CONNECT_DEFAULT_ACCOUNT_PRIVACY);
  });

  it('xác nhận xoá, hạn lời mời, phiên bản thoả thuận, mật khẩu, loại ảnh', () => {
    for (const ok of ['XOÁ', 'xoá', ' XOA ', 'XÓA']) expect(isAccountDeleteConfirm(ok)).toBe(true);
    for (const bad of ['XO', 'xoa nhe', '', null]) expect(isAccountDeleteConfirm(bad)).toBe(false);
    const now = new Date('2026-12-23T00:00:00Z');
    expect(inviteExpiryText('2026-12-30T00:00:00Z', 1, now)).toBe('hết hạn sau 7 ngày, dùng 1 lần');
    expect(inviteExpiryText('2026-12-25T00:00:00Z', null, now)).toBe('hết hạn sau 2 ngày');
    expect(inviteExpiryText('2026-12-23T05:00:00Z', 1, now)).toBe('hết hạn sau 5 giờ, dùng 1 lần');
    expect(inviteExpiryText('2126-12-23T00:00:00Z', null, now)).toBe('');
    expect(nextTermsVersion('2026-12-01', new Date('2026-12-23T03:00:00Z'))).toBe('2026-12-23');
    expect(nextTermsVersion('2026-12-23', new Date('2026-12-23T03:00:00Z'))).toBe('2026-12-23.2');
    expect(nextTermsVersion('2026-12-23.2', new Date('2026-12-23T03:00:00Z'))).toBe('2026-12-23.3');
    expect(passwordProblem('ngan')).toMatch(/từ 8/);
    expect(passwordProblem('x'.repeat(129))).toMatch(/từ 8/);
    expect(passwordProblem('du-dai-roi')).toBeNull();
    expect(sniffAvatar(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toEqual({ type: 'image/jpeg', ext: 'jpg' });
    expect(sniffAvatar(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))).toEqual({ type: 'image/png', ext: 'png' });
    expect(sniffAvatar(new Uint8Array(Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPVP8 ', 'latin1')))).toEqual({ type: 'image/webp', ext: 'webp' });
    expect(sniffAvatar(new Uint8Array(Buffer.from('<svg onload=alert(1)></svg>')))).toBeNull();
    expect(isAccountHandoff({ handoffUrl: 'https://x/dang-nhap#a' })).toBe(true);
  });
});

/* -------------------- Đăng nhập: giới hạn theo IP và số, khoá sau 10 lần sai (DB nền tảng giả) -------------------- */

const PHONE = '+84901234567';

function account(overrides: Partial<AccountRow> = {}): AccountRow {
  return {
    id: '00000000-0000-4000-8000-0000000000c1', phone_e164: PHONE, phone_hash: 'h', phone_verified_at: null, display_name: 'Chị Lan', status: 'active', password_hash: 'h:mat-khau-dung',
    password_set_at: new Date(), failed_count: 0, locked_until: null, avatar_key: null, avatar_version: 0, job_title: null, language: 'vi', privacy: {}, terms_version: null, terms_accepted_at: null,
    personal_enabled_at: null, deleted_at: null, created_at: new Date('2026-12-01T00:00:00Z'), ...overrides,
  } as AccountRow;
}

function harness() {
  const row = account();
  const rates = new MemoryRateStore();
  const handoffs: string[] = [];
  const sessions: string[] = [];
  const accounts = {
    isReady: async () => true,
    byPhone: async (phone: string) => (phone === row.phone_e164 ? row : null),
    byId: async () => row,
    recordFailure: async (_id: string, attempts: number, minutes: number) => {
      const r = row as { failed_count: number; locked_until: Date | null };
      if (r.failed_count + 1 >= attempts) {
        r.failed_count = 0;
        r.locked_until = new Date(Date.now() + minutes * 60_000);
      } else r.failed_count += 1;
      return Boolean(r.locked_until);
    },
    clearFailures: async () => Object.assign(row, { failed_count: 0, locked_until: null }),
    createHandoff: async (input: { codeHash: string }) => void handoffs.push(input.codeHash),
    insertSession: async () => {
      sessions.push('s');
      return '00000000-0000-4000-8000-0000000000d1';
    },
    companies: async () => [],
    terms: async () => ({ version: 'v1', title: 't', body: 'b', updatedAt: null, isDefault: true }),
  } as unknown as ConnectAccountStore;
  const otp = {
    hashIp: (ip: string) => `ip:${ip}`,
    hashPhone: (phone: string) => `ph:${phone}`,
    throttle: async (key: string, limit: number, windowSeconds: number) => {
      const hit = await rates.hit(key, windowSeconds);
      if (hit.count > limit) throw new HttpException('Bạn thao tác quá nhanh.', 429);
    },
  } as unknown as ConnectOtpService;
  const platform = { audit: async () => undefined } as unknown as ConnectPlatformStore;
  const hasher: PasswordHasher = { hash: async (value) => `h:${value}`, verify: async (stored, value) => stored === `h:${value}` };
  const service = new ConnectAccountService({} as ConnectDatabases, platform, accounts, otp, {} as ConnectAuthService, new IdentityTokens('identity-secret-for-tests-0123456789abcdef'), { siteKey: null, check: async () => undefined }, hasher, null, null, 'https://connect.svndts.com');
  return { service, row, handoffs, sessions };
}

const status = (promise: Promise<unknown>) => promise.then(() => 200, (error: HttpException) => error.getStatus());
let ipSeq = 0;
const ctx = (ip?: string) => ({ ip: ip ?? `203.0.113.${(ipSeq += 1) % 250}`, userAgent: 'jest' });

describe('ConnectAccountService.login', () => {
  it('sai số, sai mật khẩu, số chưa có tài khoản đều 401 cùng một câu; đúng thì cấp phiên tài khoản', async () => {
    const { service } = harness();
    const messages = await Promise.all([
      service.login({ phone: '0901234567', password: 'sai' }, ctx()).catch((e: Error) => e.message),
      service.login({ phone: '0912000000', password: 'mat-khau-dung' }, ctx()).catch((e: Error) => e.message),
      service.login({ phone: 'khong-phai-so', password: 'x' }, ctx()).catch((e: Error) => e.message),
    ]);
    expect(new Set(messages)).toEqual(new Set(['Số điện thoại hoặc mật khẩu không đúng.']));
    const issued = await service.login({ phone: '0901 234 567', password: 'mat-khau-dung' }, ctx());
    expect(isAccountHandoff(issued as never)).toBe(false);
    expect((issued as { response: { account: { phone: string; hasPassword: boolean } } }).response.account).toMatchObject({ phone: PHONE, hasPassword: true });
  });

  it(`khoá ${CONNECT_ACCOUNT_LOGIN_LIMITS.lockMinutes} phút sau ${CONNECT_ACCOUNT_LOGIN_LIMITS.lockAttempts} lần sai liên tiếp: đúng mật khẩu cũng 401 cho tới khi hết khoá`, async () => {
    const { service, row } = harness();
    for (let i = 0; i < CONNECT_ACCOUNT_LOGIN_LIMITS.lockAttempts; i += 1) expect(await status(service.login({ phone: PHONE, password: `sai-${i}` }, ctx()))).toBe(401);
    expect(row.locked_until).not.toBeNull();
    // Bộ đếm theo số đã đầy (10/15 phút) nên lượt thứ 11 bị chặn ở giới hạn tốc độ trước.
    expect(await status(service.login({ phone: PHONE, password: 'mat-khau-dung' }, ctx()))).toBe(429);
    const again = harness();
    Object.assign(again.row, { locked_until: new Date(Date.now() + 60_000) });
    expect(await status(again.service.login({ phone: PHONE, password: 'mat-khau-dung' }, ctx()))).toBe(401);
    Object.assign(again.row, { locked_until: new Date(Date.now() - 1_000) });
    expect(await status(again.service.login({ phone: PHONE, password: 'mat-khau-dung' }, ctx()))).toBe(200);
  });

  it(`giới hạn ${CONNECT_ACCOUNT_LOGIN_LIMITS.perIp} lần / IP và ${CONNECT_ACCOUNT_LOGIN_LIMITS.perPhone} lần / số trong 15 phút (429)`, async () => {
    const { service } = harness();
    for (let i = 0; i < CONNECT_ACCOUNT_LOGIN_LIMITS.perIp; i += 1) await status(service.login({ phone: `09120000${String(i).padStart(2, '0')}`, password: 'x' }, ctx('198.51.100.7')));
    expect(await status(service.login({ phone: PHONE, password: 'mat-khau-dung' }, ctx('198.51.100.7')))).toBe(429);
    const other = harness();
    for (let i = 0; i < CONNECT_ACCOUNT_LOGIN_LIMITS.perPhone; i += 1) await status(other.service.login({ phone: '0912345678', password: 'x' }, ctx()));
    expect(await status(other.service.login({ phone: '0912345678', password: 'x' }, ctx()))).toBe(429);
    // Số khác vẫn đăng nhập được.
    expect(await status(other.service.login({ phone: PHONE, password: 'mat-khau-dung' }, ctx()))).toBe(200);
  });

  it('trang ERP (`handoff`): không cấp phiên, chỉ trả link cổng khách kèm mã một lần (chỉ lưu băm)', async () => {
    const { service, handoffs, sessions } = harness();
    const result = await service.login({ phone: PHONE, password: 'mat-khau-dung', handoff: true }, ctx());
    expect(isAccountHandoff(result as never)).toBe(true);
    const url = (result as { handoffUrl: string }).handoffUrl;
    expect(url).toMatch(/^https:\/\/connect\.svndts\.com\/dang-nhap#[A-Za-z0-9_-]{43}$/);
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]).not.toContain(url.split('#')[1]);
    expect(sessions).toHaveLength(0);
  });
});

describe('ConnectAccountService.verifyOwnership (gộp tài khoản SĐT vào tài khoản ERP)', () => {
  it('cùng kiểm tra như đăng nhập (401 chung, khoá sau nhiều lần sai, giới hạn theo IP), đúng thì trả tài khoản và KHÔNG cấp phiên nào', async () => {
    const { service, row, sessions, handoffs } = harness();
    expect(await status(service.verifyOwnership('0901234567', 'sai', ctx()))).toBe(401);
    expect(await status(service.verifyOwnership('0912000000', 'mat-khau-dung', ctx()))).toBe(401);
    expect((await service.verifyOwnership('0901 234 567', 'mat-khau-dung', ctx())).id).toBe(row.id);
    expect(sessions).toHaveLength(0);
    expect(handoffs).toHaveLength(0);
    Object.assign(row, { locked_until: new Date(Date.now() + 60_000) });
    expect(await status(service.verifyOwnership(PHONE, 'mat-khau-dung', ctx()))).toBe(401);
    const other = harness();
    for (let i = 0; i < CONNECT_ACCOUNT_LOGIN_LIMITS.perIp; i += 1) await status(other.service.verifyOwnership(`09120000${String(i).padStart(2, '0')}`, 'x', ctx('198.51.100.8')));
    expect(await status(other.service.verifyOwnership(PHONE, 'mat-khau-dung', ctx('198.51.100.8')))).toBe(429);
  });
});
