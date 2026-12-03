import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  COLOR_FAMILIES,
  COLOR_STEPS,
  NEUTRAL_TONES,
  UI_THEME_FONTS,
  UI_THEME_ROLES,
  UI_THEME_TOKENS,
  colorRamp,
  contrastOn,
  sanitizeUiThemeOverrides,
  uiThemeCss,
} from '@enterprise-platform/contracts-identity';

describe('sanitizeUiThemeOverrides', () => {
  it('nhận giá trị hợp lệ và chuẩn hoá màu về chữ thường', () => {
    const { value, errors } = sanitizeUiThemeOverrides({ accent: '#FFC90A', thSize: 13, thWeight: '600', thTransform: 'none', fontFamily: 'arial' });
    expect(errors).toEqual([]);
    expect(value).toEqual({ accent: '#ffc90a', thSize: '13', thWeight: '600', thTransform: 'none', fontFamily: 'arial' });
  });

  it('bỏ khoá lạ và giá trị sai, ghi lỗi; giá trị rỗng nghĩa là về mặc định', () => {
    const { value, errors } = sanitizeUiThemeOverrides({ nope: '1', accent: 'red', thSize: '99', fsBody: '14.5', thWeight: '900', fontFamily: 'comic', rowHeight: '' });
    expect(value).toEqual({});
    expect(errors).toHaveLength(6);
  });

  it('không cho chèn CSS qua giá trị', () => {
    const { value, errors } = sanitizeUiThemeOverrides({ accent: '#fff;} body{display:none', link: 'url(javascript:1)', thColor: '#12345g' });
    expect(value).toEqual({});
    expect(errors).toHaveLength(3);
  });

  it('đầu vào không phải object là lỗi', () => {
    expect(sanitizeUiThemeOverrides(null).errors).toHaveLength(1);
    expect(sanitizeUiThemeOverrides([]).errors).toHaveLength(1);
    expect(sanitizeUiThemeOverrides('x').errors).toHaveLength(1);
  });
});

describe('uiThemeCss', () => {
  it('chỉ sinh biến cho token đã đặt, px có đơn vị, font là chuỗi font-family', () => {
    const { vars, flags } = uiThemeCss({ thSize: '13', accent: '#112233', fontFamily: 'arial', rowHeight: '48' });
    expect(vars['--ep-th-size']).toBe('13px');
    expect(vars['--ept-accent']).toBe('#112233');
    expect(vars['--font-sans']).toContain('Arial');
    expect(vars['--ep-row-height']).toBe('48px');
    expect(flags).toEqual(['font', 'th', 'row-height', 'c-primary', 'accent']);
  });

  it('đổi bất kỳ token đầu cột nào bật cờ th một lần (lưới div theo token bảng); không đổi thì không có cờ', () => {
    expect(uiThemeCss({ thBg: '#112233', thSize: '14', thWeight: '600' }).flags).toEqual(['th']);
    expect(uiThemeCss({ tdSize: '14' }).flags).toEqual([]);
    expect(uiThemeCss({}).flags).toEqual([]);
  });

  it('đổi cỡ chữ bật cờ fs một lần; đổi màu chủ đạo bật cờ accent một lần', () => {
    expect(uiThemeCss({ fsBody: '15', fsSmall: '14' }).flags).toEqual(['fs']);
    expect(uiThemeCss({ accent: '#112233' }).flags).toEqual(['c-primary', 'accent']);
  });

  it('font tự lưu: có font-family và tệp CSS cần nạp; font hệ thống thì không cần tệp', () => {
    const inter = uiThemeCss({ fontFamily: 'inter' });
    expect(inter.vars['--font-sans']).toContain('Inter Variable');
    expect(inter.fonts).toEqual(['/fonts/inter.css']);
    expect(uiThemeCss({ fontFamily: 'arial' }).fonts).toEqual([]);
    expect(UI_THEME_FONTS.filter((font) => font.css).every((font) => /^\/fonts\/[a-z0-9-]+\.css$/.test(font.css as string))).toBe(true);
    expect(new Set(UI_THEME_FONTS.map((font) => font.id)).size).toBe(UI_THEME_FONTS.length);
  });

  it('font mặc định không sinh biến (giữ Be Vietnam Pro)', () => {
    expect(uiThemeCss({ fontFamily: 'default' }).vars).toEqual({});
  });
});

describe('UI_THEME_TOKENS', () => {
  it('key và biến CSS không trùng; mặc định luôn hợp lệ', () => {
    expect(new Set(UI_THEME_TOKENS.map((t) => t.key)).size).toBe(UI_THEME_TOKENS.length);
    expect(new Set(UI_THEME_TOKENS.map((t) => t.cssVar)).size).toBe(UI_THEME_TOKENS.length);
    const defaults = Object.fromEntries(UI_THEME_TOKENS.map((t) => [t.key, t.default]));
    expect(sanitizeUiThemeOverrides(defaults).errors).toEqual([]);
  });
});

describe('họ màu: một màu gốc sinh 11 sắc độ', () => {
  it('bậc 500 là màu gốc; nhạt dần về trắng ở bậc thấp, đậm dần về đen ở bậc cao', () => {
    const ramp = colorRamp('#dc2626');
    expect(ramp[500]).toBe('#dc2626');
    expect(Object.keys(ramp)).toHaveLength(COLOR_STEPS.length);
    const light = (hex: string) => Number.parseInt(hex.slice(1, 3), 16) + Number.parseInt(hex.slice(3, 5), 16) + Number.parseInt(hex.slice(5, 7), 16);
    for (let i = 1; i < COLOR_STEPS.length; i += 1) expect(light(ramp[COLOR_STEPS[i] as 100])).toBeLessThan(light(ramp[COLOR_STEPS[i - 1] as 50]));
    expect(ramp[50]).toMatch(/^#f/);
  });

  it('màu chữ tương phản: nền vàng sáng dùng chữ tối, nền đỏ đậm dùng chữ trắng', () => {
    expect(contrastOn('#ffc90a')).toBe('#18181b');
    expect(contrastOn('#dc2626')).toBe('#ffffff');
    expect(contrastOn('#1e3a8a')).toBe('#ffffff');
  });

  it('đổi màu chủ đạo: sinh đủ bậc, chữ tương phản, biến cũ và bảng amber/yellow của Tailwind đi theo', () => {
    const { vars, flags } = uiThemeCss({ accent: '#dc2626' });
    for (const step of COLOR_STEPS) {
      expect(vars[`--ept-primary-${step}`]).toBe(colorRamp('#dc2626')[step]);
      expect(vars[`--color-amber-${step}`]).toBe(colorRamp('#dc2626')[step]);
      expect(vars[`--color-yellow-${step}`]).toBe(colorRamp('#dc2626')[step]);
    }
    expect(vars['--ept-primary-contrast']).toBe('#ffffff');
    expect(vars['--ept-accent']).toBe(colorRamp('#dc2626')[500]);
    expect(vars['--ept-accent-strong']).toBe(colorRamp('#dc2626')[600]);
    expect(flags).toEqual(expect.arrayContaining(['accent', 'c-primary']));
    // Nút gradient từ màu chủ đạo sang màu đậm hơn không còn lệch màu: cả hai cùng một họ.
    expect(vars['--ept-accent']).not.toBe('#ffc90a');
    expect(vars['--ept-accent-strong']).not.toBe('#d9ab00');
  });

  it('mỗi họ màu ánh xạ đúng bảng Tailwind; liên kết lấy bậc 700 của họ thông tin', () => {
    const { vars } = uiThemeCss({ info: '#0f766e', success: '#4d7c0f', warning: '#c2410c', danger: '#9f1239' });
    expect(vars['--color-blue-600']).toBe(colorRamp('#0f766e')[600]);
    expect(vars['--color-sky-500']).toBe('#0f766e');
    expect(vars['--ept-link']).toBe(colorRamp('#0f766e')[700]);
    expect(vars['--color-emerald-500']).toBe('#4d7c0f');
    expect(vars['--color-orange-500']).toBe('#c2410c');
    expect(vars['--color-rose-500']).toBe('#9f1239');
    expect(vars['--ept-danger-contrast']).toBe('#ffffff');
  });

  it('không đổi họ nào thì không sinh biến màu nào (mặc định giữ nguyên)', () => {
    const { vars } = uiThemeCss({ thSize: '13' });
    expect(Object.keys(vars).filter((name) => name.startsWith('--ept-') || name.startsWith('--color-'))).toEqual([]);
  });

  it('tông xám khác slate thay bảng slate; slate là mặc định nên không sinh gì', () => {
    const { vars, flags } = uiThemeCss({ neutralTone: 'zinc' });
    expect(vars['--color-slate-500']).toBe(NEUTRAL_TONES['zinc']?.ramp[500]);
    expect(vars['--ept-neutral-100']).toBe(NEUTRAL_TONES['zinc']?.ramp[100]);
    expect(flags).toContain('c-neutral');
    expect(uiThemeCss({ neutralTone: 'slate' }).vars).toEqual({});
    expect(sanitizeUiThemeOverrides({ neutralTone: 'pink' }).errors).toHaveLength(1);
  });
});

describe('vai trò chữ và cỡ icon', () => {
  it('mỗi vai trò có cặp cỡ chữ và độ đậm riêng, kèm cờ riêng', () => {
    const { vars, flags } = uiThemeCss({ 'role_nav-group_size': '13', 'role_nav-group_weight': '600', iconMd: '18' });
    expect(vars['--ept-role-nav-group-size']).toBe('13px');
    expect(vars['--ept-role-nav-group-weight']).toBe('600');
    expect(vars['--ept-icon-md']).toBe('18px');
    expect(flags).toEqual(expect.arrayContaining(['role-nav-group-size', 'role-nav-group-weight', 'icons']));
  });

  it('mọi vai trò đều có mô tả "áp dụng cho" và mặc định hợp lệ', () => {
    expect(UI_THEME_ROLES.length).toBeGreaterThanOrEqual(10);
    for (const role of UI_THEME_ROLES) {
      const size = UI_THEME_TOKENS.find((token) => token.key === `role_${role.id}_size`);
      expect(size?.usedFor).toBe(role.usedFor);
      expect(role.usedFor.length).toBeGreaterThan(10);
    }
    const defaults = Object.fromEntries(UI_THEME_TOKENS.map((token) => [token.key, token.default]));
    expect(sanitizeUiThemeOverrides(defaults).errors).toEqual([]);
  });
});

describe('khớp giữa danh mục token và stylesheet', () => {
  const read = (name: string) => readFileSync(resolve(__dirname, '../../../../shared/ui/src/lib', name), 'utf8');
  const css = `${read('ui-theme.css')}\n${read('ui-theme-tailwind.css')}`;

  it('mọi cờ mà một token hoặc họ màu có thể bật đều có luật tương ứng trong ui-theme.css', () => {
    const flags = new Set<string>(['accent', 'c-neutral', ...COLOR_FAMILIES.map((family) => `c-${family}`)]);
    for (const token of UI_THEME_TOKENS) if (token.flag) flags.add(token.flag);
    const missing = [...flags].filter((flag) => !css.includes(`data-ep-${flag}`) && !(flag.startsWith('c-') && css.includes(`data-ep-${flag}]`)));
    // Cờ `font` và `accent` được ui-theme.css dùng trực tiếp; `c-*` dùng ở ui-theme-tailwind.css (sinh tự động).
    expect(missing.filter((flag) => !['c-warning', 'c-success', 'c-info', 'c-neutral', 'c-danger', 'c-primary'].includes(flag))).toEqual([]);
  });

  it('mọi vai trò có luật cỡ chữ và độ đậm; luật icon có đủ năm mức', () => {
    for (const role of UI_THEME_ROLES) {
      expect(css).toContain(`html[data-ep-role-${role.id}-size]`);
      expect(css).toContain(`html[data-ep-role-${role.id}-weight]`);
    }
    for (const level of ['xs', 'sm', 'md', 'lg', 'xl']) expect(css).toContain(`var(--ept-icon-${level})`);
  });
});
