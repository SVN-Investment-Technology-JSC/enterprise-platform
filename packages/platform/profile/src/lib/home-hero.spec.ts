import {
  HOME_HERO_DEFAULTS,
  HOME_HERO_MIN_CONTRAST,
  HOME_HERO_PRESETS,
  contrastRatio,
  homeHeroContrastIssues,
  homeHeroCss,
  mergeHomeHero,
  resolveHomeHero,
  sanitizeHomeHeroOverrides,
} from '@enterprise-platform/contracts-identity';

describe('contrastRatio', () => {
  it('trắng trên đen là 21, cùng màu là 1', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 1);
    expect(contrastRatio('#336699', '#336699')).toBeCloseTo(1, 5);
  });
  it('không phụ thuộc thứ tự', () => {
    expect(contrastRatio('#8be1ff', '#072144')).toBeCloseTo(contrastRatio('#072144', '#8be1ff'), 8);
  });
});

describe('mặc định và bộ màu dựng sẵn', () => {
  it('mặc định đạt tương phản AA trên cả hai đầu dải màu (chữ nhấn không còn xám nhạt)', () => {
    expect(homeHeroContrastIssues(HOME_HERO_DEFAULTS)).toEqual([]);
    expect(contrastRatio(HOME_HERO_DEFAULTS.accent, HOME_HERO_DEFAULTS.bgTo)).toBeGreaterThanOrEqual(HOME_HERO_MIN_CONTRAST);
  });
  it.each(HOME_HERO_PRESETS.map((preset) => [preset.id, preset] as const))('bộ màu %s đạt tương phản', (_id, preset) => {
    expect(homeHeroContrastIssues({ ...HOME_HERO_DEFAULTS, ...preset.values })).toEqual([]);
  });
});

describe('sanitizeHomeHeroOverrides', () => {
  it('nhận giá trị hợp lệ, chuẩn hoá màu về chữ thường, chuỗi số thành số', () => {
    const { value, errors } = sanitizeHomeHeroOverrides({ bgFrom: '#0A5A96', titleSize: '30', bodySize: 15, bgMode: 'solid', fontFamily: 'arial' });
    expect(errors).toEqual([]);
    expect(value).toEqual({ bgFrom: '#0a5a96', titleSize: 30, bodySize: 15, bgMode: 'solid', fontFamily: 'arial' });
  });
  it('từ chối màu sai, số ngoài khoảng, font ngoài danh sách, kiểu nền lạ', () => {
    const { errors } = sanitizeHomeHeroOverrides({ accent: 'red', titleSize: 99, buttonSize: 2.5, fontFamily: 'comic', bgMode: 'image', bgAngle: 400 });
    expect(errors).toHaveLength(6);
  });
  it('không nhận CSS tự do', () => {
    const { value, errors } = sanitizeHomeHeroOverrides({ bgFrom: 'url(javascript:alert(1))', textPrimary: '#fff;} body{display:none', fontFamily: 'x;y' });
    expect(errors).toHaveLength(3);
    expect(value).toEqual({});
  });
  it('khoá lạ, giá trị rỗng hoặc null được bỏ qua', () => {
    expect(sanitizeHomeHeroOverrides({ bogus: 1, titleSize: null, accent: '' })).toEqual({ value: {}, errors: [] });
    expect(sanitizeHomeHeroOverrides(undefined)).toEqual({ value: {}, errors: [] });
  });
  it('không phải đối tượng thì báo lỗi', () => {
    expect(sanitizeHomeHeroOverrides([1]).errors).toHaveLength(1);
    expect(sanitizeHomeHeroOverrides('x').errors).toHaveLength(1);
  });
});

describe('mergeHomeHero và resolveHomeHero', () => {
  it('thứ tự ưu tiên: người dùng, công ty, mặc định hệ thống', () => {
    const merged = mergeHomeHero({ titleSize: 30, bodySize: 16 }, { titleSize: 22 });
    expect(merged.titleSize).toBe(22);
    expect(merged.bodySize).toBe(16);
    expect(merged.buttonSize).toBe(HOME_HERO_DEFAULTS.buttonSize);
  });
  it('chưa chỉnh gì thì ra đúng mặc định', () => {
    expect(resolveHomeHero({}, {})).toEqual(HOME_HERO_DEFAULTS);
  });
  it('ép tương phản: chữ không đạt được thay bằng trắng hoặc đen đọc rõ; phần đạt giữ nguyên', () => {
    const resolved = resolveHomeHero({}, { bgMode: 'solid', bgFrom: '#ffffff', textPrimary: '#f0f0f0', accent: '#1d4ed8' });
    expect(resolved.textPrimary).toBe('#18181b');
    expect(resolved.textSecondary).toBe('#18181b');
    expect(resolved.accent).toBe('#1d4ed8');
    expect(homeHeroContrastIssues(resolved)).toEqual([]);
  });
  it('dải màu: chữ phải đọc được trên cả hai đầu', () => {
    const issues = homeHeroContrastIssues({ ...HOME_HERO_DEFAULTS, bgFrom: '#000000', bgTo: '#ffffff', textPrimary: '#ffffff' });
    expect(issues.map((issue) => issue.field)).toContain('textPrimary');
  });
});

describe('homeHeroCss', () => {
  it('nền dải màu và nền đơn sắc; biến CSS đặt trên khối chào', () => {
    expect(homeHeroCss(HOME_HERO_DEFAULTS).background).toBe('linear-gradient(135deg, #072144 0%, #0a5a96 100%)');
    expect(homeHeroCss({ ...HOME_HERO_DEFAULTS, bgMode: 'solid', bgFrom: '#112233' }).background).toBe('#112233');
    expect(homeHeroCss(HOME_HERO_DEFAULTS).vars['--hero-title-size']).toBe('26px');
    expect(homeHeroCss(HOME_HERO_DEFAULTS).fontStack).toBeNull();
  });
  it('font tự lưu kèm tệp CSS cần nạp', () => {
    const css = homeHeroCss({ ...HOME_HERO_DEFAULTS, fontFamily: 'inter' });
    expect(css.fontCss).toBe('/fonts/inter.css');
    expect(css.fontStack).toContain('Inter');
  });
});
