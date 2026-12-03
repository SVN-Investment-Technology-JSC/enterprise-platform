import { sanitizeUiThemeOverrides, uiThemeCss, UI_THEME_TOKENS } from '@enterprise-platform/contracts-identity';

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
    expect(Object.keys(vars)).toHaveLength(4);
    expect(flags).toEqual(['font', 'accent', 'row-height']);
  });

  it('đổi cỡ chữ bật cờ fs một lần; đổi màu chủ đạo bật cờ accent một lần', () => {
    expect(uiThemeCss({ fsBody: '15', fsSmall: '14' }).flags).toEqual(['fs']);
    expect(uiThemeCss({ accent: '#112233', accentStrong: '#223344' }).flags).toEqual(['accent']);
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
