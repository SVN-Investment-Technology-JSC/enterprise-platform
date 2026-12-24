import { appLinksFromEnv, appStoreId, normalizePhone, cleanMessageText, normalizeTenantCode, zaloPhone, maskPhone } from '@enterprise-platform/contracts-connect';
import { connectNoticeTag, connectPushText, parseConnectMessage } from '../push.js';
import { MemoryRateStore } from './connect-rate-limiter.js';
import { ConnectSecrets } from './connect-secrets.js';
import { CustomerTokens, IdentityTokens, customerTokenFrom, identityTokenFrom } from './customer-tokens.js';
import { APP_OTP_NO_CAPTCHA_PER_IP_HOUR, APP_OTP_NO_CAPTCHA_PER_PHONE_HOUR, chooseChannel, clientIp, skipsCaptchaForApp } from './connect-otp.service.js';
import { DEFAULT_OTP_SETTINGS } from './connect-platform-store.js';
import { cleanConnectAlias } from './connect-chat.service.js';
import { FRESH_SESSION_SOURCES } from './connect-store.js';

const SECRET = 'a-test-secret-that-is-long-enough-0123456789';

describe('ConnectSecrets (mã hoá bí mật OA)', () => {
  const secrets = ConnectSecrets.fromSecret(SECRET);
  it('mã hoá/giải mã khứ hồi, bản mã không chứa bản rõ, mỗi lần một bản mã khác', () => {
    const a = secrets.encrypt('refresh-token-bi-mat', 'zalo.refresh_token');
    const b = secrets.encrypt('refresh-token-bi-mat', 'zalo.refresh_token');
    expect(a).not.toBe(b);
    expect(a).not.toContain('refresh-token-bi-mat');
    expect(secrets.decrypt(a, 'zalo.refresh_token')).toBe('refresh-token-bi-mat');
  });
  it('bản mã gắn với trường: chép sang trường khác, khoá khác hay sửa đổi đều lỗi', () => {
    const cipher = secrets.encrypt('x', 'zalo.app_secret');
    expect(() => secrets.decrypt(cipher, 'zalo.refresh_token')).toThrow();
    expect(() => ConnectSecrets.fromSecret(`${SECRET}-khac`).decrypt(cipher, 'zalo.app_secret')).toThrow();
    expect(() => secrets.decrypt(`${cipher.slice(0, -2)}AA`, 'zalo.app_secret')).toThrow();
    expect(() => secrets.decrypt('rác', 'zalo.app_secret')).toThrow();
  });
  it('khoá gốc quá ngắn hoặc thiếu thì không dùng được (không có khoá mặc định)', () => {
    expect(ConnectSecrets.fromEnv({ CONNECT_SECRET_KEY: 'ngan' } as never)).toBeUndefined();
    expect(ConnectSecrets.fromEnv({} as never)).toBeUndefined();
    expect(ConnectSecrets.fromEnv({ CONNECT_SECRET_KEY: SECRET } as never)).toBeDefined();
  });
  it('băm theo mục đích: cùng đầu vào khác mục đích cho kết quả khác', () => {
    expect(secrets.hmac('otp', 'x')).not.toBe(secrets.hmac('ip', 'x'));
    expect(secrets.hmac('otp', 'x')).toBe(secrets.hmac('otp', 'x'));
  });
});

describe('thẻ khách (cx1) và thẻ danh tính (cid1)', () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let now = 1_000_000;
  const tokens = new CustomerTokens(SECRET, () => now);
  const identities = new IdentityTokens(SECRET, () => now);

  it('cấp và xác minh; sửa đổi, hết hạn, khoá khác đều bị từ chối', () => {
    const { token } = tokens.issue({ tenantId: uuid(1), accountId: uuid(2), sessionId: uuid(3) });
    expect(tokens.verify(token)).toMatchObject({ tenantId: uuid(1), accountId: uuid(2), sessionId: uuid(3) });
    const [prefix, body, sig] = token.split('.');
    const tampered = Buffer.from(JSON.stringify({ v: 1, t: uuid(9), a: uuid(2), s: uuid(3), e: now + 100_000 })).toString('base64url');
    expect(tokens.verify(`${prefix}.${tampered}.${sig}`)).toBeUndefined();
    expect(tokens.verify(`${prefix}.${body}.${sig}x`)).toBeUndefined();
    expect(new CustomerTokens(`${SECRET}-khac`, () => now).verify(token)).toBeUndefined();
    now += 31 * 60_000;
    expect(tokens.verify(token)).toBeUndefined();
    now = 1_000_000;
  });

  it('hai loại thẻ không dùng thay nhau, và không phải JWT nhân viên', () => {
    const tenant = tokens.issue({ tenantId: uuid(1), accountId: uuid(2), sessionId: uuid(3) }).token;
    const identity = identities.issue({ identityId: uuid(4), sessionId: uuid(5) }).token;
    expect(tokens.verify(identity)).toBeUndefined();
    expect(identities.verify(tenant)).toBeUndefined();
    expect(identities.verify(identity)).toMatchObject({ identityId: uuid(4) });
    // Bộ trích thẻ chỉ lấy đúng loại.
    expect(customerTokenFrom(`Bearer ${identity}`, undefined)).toBeUndefined();
    expect(identityTokenFrom(`Bearer ${tenant}`, undefined)).toBeUndefined();
    expect(customerTokenFrom(undefined, tenant)).toBe(tenant);
    // Thẻ có đúng 3 phần nhưng phần đầu không phải JWT (không phải JSON base64): bộ kiểm JWT nhân viên từ chối.
    expect(() => JSON.parse(Buffer.from(tenant.split('.')[0], 'base64url').toString())).toThrow();
  });

  it('JWT/Bearer lạ không bị nhầm thành thẻ khách', () => {
    const jwtLike = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln';
    expect(customerTokenFrom(`Bearer ${jwtLike}`, undefined)).toBeUndefined();
    expect(tokens.verify(jwtLike)).toBeUndefined();
    expect(tokens.verify(undefined)).toBeUndefined();
    expect(tokens.verify('cx1.a')).toBeUndefined();
  });
});

describe('chuẩn hoá và làm sạch', () => {
  it('số điện thoại về E.164, từ chối số thiếu mã/sai đầu số', () => {
    expect(normalizePhone('0901 234 567')).toBe('+84901234567');
    expect(normalizePhone('+84 901.234.567')).toBe('+84901234567');
    expect(normalizePhone('84901234567')).toBe('+84901234567');
    expect(normalizePhone('0084901234567')).toBe('+84901234567');
    expect(normalizePhone('901234567')).toBeNull();
    expect(normalizePhone('0201234567')).toBeNull();
    expect(normalizePhone('abc')).toBeNull();
    expect(normalizePhone(undefined)).toBeNull();
    expect(zaloPhone('+84901234567')).toBe('84901234567');
    expect(maskPhone('+84901234567')).toBe('+84******567');
  });
  it('tin nhắn: bỏ ký tự điều khiển/đảo chiều, giữ chữ thuần (HTML không bị diễn giải ở máy chủ), cắt độ dài', () => {
    expect(cleanMessageText('  a‮b​c\r\n\r\n\r\n\r\n\r\nd  ')).toBe('abc\n\n\nd');
    expect(cleanMessageText('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
    expect(cleanMessageText('x'.repeat(10), 4)).toBe('xxxx');
    expect(cleanMessageText(5)).toBe('');
  });
  it('mã doanh nghiệp chỉ gồm chữ thường, số, gạch ngang', () => {
    expect(normalizeTenantCode(' Cty-A ')).toBe('cty-a');
    expect(normalizeTenantCode('a b')).toBeNull();
    expect(normalizeTenantCode('../x')).toBeNull();
  });
});

describe('bộ đếm giới hạn', () => {
  it('đếm theo cửa sổ, tự hết hạn; cờ khoá tạm chỉ tạo một lần', async () => {
    let now = 0;
    const store = new MemoryRateStore(() => now);
    expect((await store.hit('k', 60)).count).toBe(1);
    expect((await store.hit('k', 60)).count).toBe(2);
    now += 61_000;
    expect((await store.hit('k', 60)).count).toBe(1);
    expect(await store.setFlag('f', 10)).toBe(true);
    expect(await store.setFlag('f', 10)).toBe(false);
    expect(await store.flagTtl('f')).toBeGreaterThan(0);
    now += 11_000;
    expect(await store.setFlag('f', 10)).toBe(true);
  });
});

describe('xin OTP từ app khi máy chủ bật captcha', () => {
  it('chỉ app, có bật captcha và không kèm token mới bỏ qua captcha', () => {
    expect(skipsCaptchaForApp({ app: true, siteKey: 'site', token: undefined })).toBe(true);
    expect(skipsCaptchaForApp({ app: true, siteKey: 'site', token: '   ' })).toBe(true);
    expect(skipsCaptchaForApp({ app: true, siteKey: 'site', token: 'tok' })).toBe(false);
    expect(skipsCaptchaForApp({ app: false, siteKey: 'site', token: undefined })).toBe(false);
    expect(skipsCaptchaForApp({ app: undefined, siteKey: 'site', token: undefined })).toBe(false);
    expect(skipsCaptchaForApp({ app: true, siteKey: null, token: undefined })).toBe(false);
  });

  it('hạn mức không captcha của app chặt hơn hạn mức mặc định', () => {
    expect(APP_OTP_NO_CAPTCHA_PER_IP_HOUR).toBeLessThan(DEFAULT_OTP_SETTINGS.perIpHour);
    expect(APP_OTP_NO_CAPTCHA_PER_PHONE_HOUR).toBeLessThanOrEqual(DEFAULT_OTP_SETTINGS.perPhoneHour);
  });
});

describe('chọn kênh OTP', () => {
  it('chỉ Zalo (khi bật và cấu hình đủ) hoặc bản giả; KHÔNG email/SMS; không có kênh thì ẩn xác minh', () => {
    expect(chooseChannel({ settings: DEFAULT_OTP_SETTINGS, zaloReady: true, fake: false })).toBe('none');
    expect(chooseChannel({ settings: { ...DEFAULT_OTP_SETTINGS, zaloEnabled: true }, zaloReady: false, fake: false })).toBe('none');
    expect(chooseChannel({ settings: { ...DEFAULT_OTP_SETTINGS, zaloEnabled: true }, zaloReady: true, fake: false })).toBe('zalo');
    expect(chooseChannel({ settings: DEFAULT_OTP_SETTINGS, zaloReady: false, fake: true })).toBe('fake');
  });
});

describe('liên kết ứng dụng và gói thông báo', () => {
  it('liên kết cửa hàng chỉ nhận https; thiếu thì là app SVN ERP chính thức; `none` tắt nút; tên mặc định SVN ERP', () => {
    expect(appLinksFromEnv({})).toEqual({ name: 'SVN ERP', iosUrl: 'https://apps.apple.com/app/svn-erp/id6833822060', androidUrl: 'https://play.google.com/store/apps/details?id=com.savina.enterprise.platform', androidPackage: 'com.savina.enterprise.platform' });
    expect(appLinksFromEnv({ CONNECT_APP_IOS_URL: 'none', CONNECT_ANDROID_PACKAGE: 'none' } as never)).toMatchObject({ iosUrl: null, androidPackage: null });
    expect(appStoreId('https://apps.apple.com/app/svn-erp/id6833822060')).toBe('6833822060');
    expect(appStoreId(null)).toBeNull();
    expect(appLinksFromEnv({ CONNECT_APP_IOS_URL: 'http://x', CONNECT_APP_ANDROID_URL: 'https://play.google.com/store/apps/details?id=a.b', CONNECT_ANDROID_PACKAGE: 'a.b' } as never)).toMatchObject({ iosUrl: null, androidUrl: 'https://play.google.com/store/apps/details?id=a.b', androidPackage: 'a.b' });
  });
  it('gói thông báo: tiêu đề là tên doanh nghiệp, nội dung ngắn gọn và không mang mã nhân viên', () => {
    const parsed = parseConnectMessage({ conversationId: 'c', messageId: 'm', senderType: 'staff', senderId: 'u', senderName: 'An', excerpt: 'x'.repeat(400), customerRecipientIds: ['k'], deepLink: '/connect/c' });
    expect(parsed).not.toBeNull();
    const text = connectPushText(parsed as never, { id: 't', code: 'cty', name: 'Công ty A' });
    expect(text.title).toBe('Công ty A');
    expect(text.body.length).toBeLessThanOrEqual(160);
    expect(text.body).not.toContain('"u"');
    expect(connectNoticeTag('cty', 'c')).toBe('connect:cty:c');
    expect(parseConnectMessage({})).toBeNull();
  });
});

describe('clientIp: IP gốc lưu theo yêu cầu pháp lý', () => {
  it('giữ nguyên IPv4/IPv6, bỏ tiền tố IPv4-mapped, không có thì null', () => {
    expect(clientIp('113.161.5.20')).toBe('113.161.5.20');
    expect(clientIp('::ffff:113.161.5.20')).toBe('113.161.5.20');
    expect(clientIp('2001:ee0:4f0b:1::7')).toBe('2001:ee0:4f0b:1::7');
    expect(clientIp('  10.0.0.1 ')).toBe('10.0.0.1');
    expect(clientIp('unknown')).toBeNull();
    expect(clientIp('')).toBeNull();
    expect(clientIp(undefined)).toBeNull();
    expect(clientIp('x'.repeat(100))).toHaveLength(64);
  });
});

describe('tên gợi nhớ (alias) và nguồn phiên "mới"', () => {
  it('gọn khoảng trắng; null/rỗng là xoá; quá 60 ký tự, ký tự điều khiển hay không phải chuỗi là 400', () => {
    expect(cleanConnectAlias('  Anh   Ba\tKho ')).toBe('Anh Ba Kho');
    expect(cleanConnectAlias('')).toBeNull();
    expect(cleanConnectAlias('   ')).toBeNull();
    expect(cleanConnectAlias(null)).toBeNull();
    expect(cleanConnectAlias(undefined)).toBeNull();
    expect(cleanConnectAlias('x'.repeat(60))).toHaveLength(60);
    for (const bad of ['x'.repeat(61), 'a\u0000b', 42, { alias: 'x' }]) expect(() => cleanConnectAlias(bad)).toThrow();
  });

  it('chỉ phiên vào bằng link do doanh nghiệp cấp (link cá nhân/gửi lại, link vào lại) là "phiên doanh nghiệp mới" cho luật đặt lại mật khẩu tài khoản', () => {
    for (const source of ['link', 'reentry']) expect(FRESH_SESSION_SOURCES.has(source)).toBe(true);
    // QR công ty/link chung (vãng lai), ghép máy, OTP, đổi bằng tài khoản thì không: không phải doanh nghiệp cấp cho đúng người.
    for (const source of ['guest', 'pairing', 'otp', 'password', 'identity', 'account', '', 'null']) expect(FRESH_SESSION_SOURCES.has(source)).toBe(false);
  });
});
