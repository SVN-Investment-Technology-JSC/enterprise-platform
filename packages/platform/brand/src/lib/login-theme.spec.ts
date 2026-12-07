import {
  LOGIN_THEME_PRESETS,
  LOGIN_THEME_TOKENS,
  defaultLoginTheme,
  loginOnAccent,
  loginPresetOverrides,
  loginThemeContrastIssues,
  parseLoginThemeResponse,
  resolveLoginTheme,
  sanitizeLoginThemeOverrides,
  type LoginThemeConfig,
  type LoginThemeOverrides,
} from '@enterprise-platform/contracts-identity';
import { BadRequestException } from '@nestjs/common';
import { LoginThemeService } from './login-theme.service.js';
import type { LoginThemeStore } from './login-theme.store.js';

describe('sanitizeLoginThemeOverrides', () => {
  it('nhận màu, số px, chữ và cờ hợp lệ; chuẩn hoá màu chữ thường và gộp khoảng trắng', () => {
    const { value, errors } = sanitizeLoginThemeOverrides({ wave: '#AABBCC', radius: 20, titleSize: '36', brandName: '  Acme   ERP ', showModules: '0' });
    expect(errors).toEqual([]);
    expect(value).toEqual({ wave: '#aabbcc', radius: '20', titleSize: '36', brandName: 'Acme ERP', showModules: '0' });
  });

  it('bỏ khoá lạ và giá trị sai; rỗng là về mặc định', () => {
    const { value, errors } = sanitizeLoginThemeOverrides({ nope: '1', wave: 'blue', radius: '99', titleSize: '10', showModules: 'yes', brandName: 'x'.repeat(31), eyebrow: '' });
    expect(value).toEqual({});
    expect(errors).toHaveLength(6);
  });

  it('không cho chèn CSS hay HTML qua giá trị', () => {
    const { value, errors } = sanitizeLoginThemeOverrides({ wave: '#fff;} body{display:none', title: 'url(javascript:1)', tagline: '<script>alert(1)</script>', footer: 'dòng\u0000ẩn' });
    expect(value).toEqual({});
    expect(errors).toHaveLength(4);
  });

  it('đầu vào không phải object là lỗi', () => {
    expect(sanitizeLoginThemeOverrides(null).errors).toHaveLength(1);
    expect(sanitizeLoginThemeOverrides([]).errors).toHaveLength(1);
  });
});

describe('resolveLoginTheme', () => {
  it('không cấu hình thì ra mặc định đủ biến CSS, chữ và cờ; không có màu nào viết cứng ngoài token', () => {
    const theme = defaultLoginTheme();
    for (const token of LOGIN_THEME_TOKENS) if (token.cssVar) expect(theme.vars[token.cssVar]).toBeDefined();
    expect(theme.vars['--ept-login-radius']).toBe('28px');
    expect(theme.vars['--ept-login-title-size']).toBe('32px');
    expect(theme.texts.eyebrow).toBe('ĐĂNG NHẬP DOANH NGHIỆP');
    expect(theme.texts.strengths).toHaveLength(3);
    expect(theme.show).toEqual({ modules: true, illustration: true, strengths: true });
  });

  it('mặc định đạt tương phản, và chữ nút trên gradient là màu đọc rõ nhất', () => {
    expect(loginThemeContrastIssues({})).toEqual([]);
    expect(defaultLoginTheme().vars['--ept-login-on-accent']).toBe('#ffffff');
    expect(loginOnAccent('#fde047', '#facc15')).not.toBe('#ffffff');
  });

  it('cấu hình đè lên mặc định; giá trị sai bị bỏ', () => {
    const theme = resolveLoginTheme({ wave: '#112233', radius: '12', showModules: '0', footer: 'Liên hệ IT', bogus: 'x', accentFrom: 'oops' });
    expect(theme.vars['--ept-login-wave']).toBe('#112233');
    expect(theme.vars['--ept-login-radius']).toBe('12px');
    expect(theme.show.modules).toBe(false);
    expect(theme.texts.footer).toBe('Liên hệ IT');
    expect(theme.vars['--ept-login-accent-from']).toBe(defaultLoginTheme().vars['--ept-login-accent-from']);
  });

  it('mọi bảng màu mẫu đều đạt tương phản và đổi tông nền, nút', () => {
    const base = defaultLoginTheme().vars;
    for (const preset of LOGIN_THEME_PRESETS) {
      const overrides = loginPresetOverrides(preset.base);
      expect(sanitizeLoginThemeOverrides(overrides).errors).toEqual([]);
      expect(loginThemeContrastIssues(overrides)).toEqual([]);
      if (preset.id !== 'blue') expect(resolveLoginTheme(overrides).vars['--ept-login-accent-to']).not.toBe(base['--ept-login-accent-to']);
    }
  });

  it('báo tương phản thấp khi chữ gần màu nền', () => {
    const issues = loginThemeContrastIssues({ title: '#eeeeee' });
    expect(issues.map((issue) => issue.label)).toContain('Màu chữ tiêu đề trên nền thẻ');
  });
});

describe('parseLoginThemeResponse', () => {
  it('đúng hình dạng thì giữ; sai thì rơi về mặc định', () => {
    const theme = resolveLoginTheme({ wave: '#112233' });
    expect(parseLoginThemeResponse(JSON.parse(JSON.stringify(theme)))).toEqual(theme);
    expect(parseLoginThemeResponse(null)).toEqual(defaultLoginTheme());
    expect(parseLoginThemeResponse({ vars: 1, texts: {}, show: {} })).toEqual(defaultLoginTheme());
  });

  it('bỏ biến lạ và giá trị có ký tự nguy hiểm', () => {
    const theme = JSON.parse(JSON.stringify(defaultLoginTheme()));
    theme.vars['--evil'] = '#fff';
    theme.vars['--ept-login-wave'] = 'url(x)';
    theme.texts.title = '<b>x</b>';
    const parsed = parseLoginThemeResponse(theme);
    expect(parsed.vars['--evil']).toBeUndefined();
    expect(parsed.vars['--ept-login-wave']).toBe(defaultLoginTheme().vars['--ept-login-wave']);
    expect(parsed.texts.title).toBe(defaultLoginTheme().texts.title);
  });
});

class MemoryStore implements LoginThemeStore {
  loads = 0;
  config: LoginThemeConfig = { overrides: {}, updatedAt: null };
  failLoad = false;
  async load() {
    this.loads += 1;
    if (this.failLoad) throw new Error('db down');
    return this.config;
  }
  async save(overrides: LoginThemeOverrides) {
    this.config = { overrides, updatedAt: '2026-12-07T00:00:00.000Z' };
    return this.config;
  }
}

describe('LoginThemeService', () => {
  it('đọc công khai trả mặc định khi chưa cấu hình, và cache ngắn để không đọc DB mỗi lần', async () => {
    const store = new MemoryStore();
    let now = 1000;
    const service = new LoginThemeService(store, { now: () => now });
    expect(await service.publicTheme()).toEqual(defaultLoginTheme());
    await service.publicTheme();
    expect(store.loads).toBe(1);
    now += 31_000;
    await service.publicTheme();
    expect(store.loads).toBe(2);
  });

  it('DB lỗi thì trả mặc định thay vì lỗi', async () => {
    const store = new MemoryStore();
    store.failLoad = true;
    expect(await new LoginThemeService(store).publicTheme()).toEqual(defaultLoginTheme());
  });

  it('lưu xong thì đọc công khai thấy ngay; đặt lại bằng {}', async () => {
    const service = new LoginThemeService(new MemoryStore());
    await service.publicTheme();
    const saved = await service.save('admin-1', { overrides: { eyebrow: 'ĐĂNG NHẬP', showModules: '0' } });
    expect(saved.overrides).toEqual({ eyebrow: 'ĐĂNG NHẬP', showModules: '0' });
    expect((await service.publicTheme()).texts.eyebrow).toBe('ĐĂNG NHẬP');
    await service.save('admin-1', { overrides: {} });
    expect(await service.publicTheme()).toEqual(defaultLoginTheme());
  });

  it('từ chối giá trị sai hoặc chữ khó đọc, không ghi gì', async () => {
    const store = new MemoryStore();
    const service = new LoginThemeService(store);
    await expect(service.save('a', { overrides: { wave: 'red' } })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.save('a', { overrides: { card: '#111111' } })).rejects.toMatchObject({ response: { code: 'LOGIN_THEME_LOW_CONTRAST' } });
    expect(store.config.updatedAt).toBeNull();
  });

  it('giới hạn tốc độ đọc công khai theo IP, sang phút mới thì mở lại', () => {
    let now = 0;
    const service = new LoginThemeService(new MemoryStore(), { perMinute: 3, now: () => now });
    expect([1, 2, 3, 4].map(() => service.allow('1.1.1.1'))).toEqual([true, true, true, false]);
    expect(service.allow('2.2.2.2')).toBe(true);
    now += 60_001;
    expect(service.allow('1.1.1.1')).toBe(true);
  });
});
