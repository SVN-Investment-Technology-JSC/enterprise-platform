import { COLOR_FAMILIES, COLOR_STEPS, FAMILY_DEFAULT_BASE, NEUTRAL_TONES, NEUTRAL_TONE_IDS, colorRamp, contrastOn } from './ui-theme-color.js';
import { FAMILY_KEY, UI_THEME_FONTS, UI_THEME_ROLES, UI_THEME_TOKENS, UI_THEME_TRANSFORMS, UI_THEME_WEIGHTS, type UiThemeToken } from './ui-theme.js';
import { UI_THEME_NATIVE_VERSION, nativeUiTheme, withUiThemeCss, type UiThemeNative } from './ui-theme-native.js';

const tokenDefault = (key: string): string => {
  const token = UI_THEME_TOKENS.find((entry) => entry.key === key);
  if (!token) throw new Error(`thiếu token ${key}`);
  return token.default;
};

/** Bảng sắc độ dạng khoá chuỗi như bản native trả về. */
const steps = (ramp: Readonly<Record<number, string>>) => Object.fromEntries(COLOR_STEPS.map((step) => [String(step), ramp[step]]));

/** Một giá trị hợp lệ KHÁC mặc định của token. */
function otherValue(token: UiThemeToken): string {
  const pick = (values: readonly string[]) => values.find((value) => value !== token.default) as string;
  switch (token.kind) {
    case 'color':
      return token.default === '#123456' ? '#654321' : '#123456';
    case 'px':
      return String(Number(token.default) === token.max ? token.min : token.max);
    case 'weight':
      return pick(UI_THEME_WEIGHTS);
    case 'transform':
      return pick(UI_THEME_TRANSFORMS);
    case 'font':
      return pick(UI_THEME_FONTS.map((font) => font.id));
    case 'tone':
      return pick(NEUTRAL_TONE_IDS);
  }
}

/** Bỏ danh sách token đã đặt, chỉ so giá trị đã tính. */
const withoutList = (native: UiThemeNative) => ({ ...native, overridden: [] });

describe('nativeUiTheme: mặc định', () => {
  const native = nativeUiTheme({});

  it('mọi giá trị lấy đúng mặc định của token, không mục nào bị đánh dấu đã đổi', () => {
    expect(native.version).toBe(UI_THEME_NATIVE_VERSION);
    expect(native.overridden).toEqual([]);
    expect(native.font).toEqual({ id: tokenDefault('fontFamily'), overridden: false });
    expect(native.colors).toEqual({
      text: tokenDefault('text'),
      textSub: tokenDefault('textSub'),
      textMuted: tokenDefault('textMuted'),
      bg: tokenDefault('bg'),
      surface: tokenDefault('surface'),
      border: tokenDefault('border'),
      borderStrong: tokenDefault('borderStrong'),
      link: colorRamp(FAMILY_DEFAULT_BASE.info)[700],
    });
    expect(native.fontSizes).toEqual({
      caption: Number(tokenDefault('fsCaption')),
      small: Number(tokenDefault('fsSmall')),
      body: Number(tokenDefault('fsBody')),
      title: Number(tokenDefault('fsTitle')),
      heading: Number(tokenDefault('fsHeading')),
    });
    expect(native.icons).toEqual({
      xs: Number(tokenDefault('iconXs')),
      sm: Number(tokenDefault('iconSm')),
      md: Number(tokenDefault('iconMd')),
      lg: Number(tokenDefault('iconLg')),
      xl: Number(tokenDefault('iconXl')),
    });
    expect(native.table).toEqual({
      thBg: tokenDefault('thBg'),
      thColor: tokenDefault('thColor'),
      thSize: Number(tokenDefault('thSize')),
      thWeight: Number(tokenDefault('thWeight')),
      thTransform: tokenDefault('thTransform'),
      thHeight: Number(tokenDefault('thHeight')),
      tdSize: Number(tokenDefault('tdSize')),
      tdColor: tokenDefault('tdColor'),
      rowHeight: Number(tokenDefault('rowHeight')),
      rowHover: tokenDefault('rowHover'),
      border: tokenDefault('tableBorder'),
    });
  });

  it('họ màu: màu gốc mặc định, chữ tương phản và 11 bậc sinh bằng colorRamp', () => {
    expect(Object.keys(native.families)).toEqual([...COLOR_FAMILIES]);
    for (const family of COLOR_FAMILIES) {
      const base = FAMILY_DEFAULT_BASE[family];
      expect(tokenDefault(FAMILY_KEY[family])).toBe(base);
      expect(native.families[family]).toEqual({ base, overridden: false, contrast: contrastOn(base), ramp: steps(colorRamp(base)) });
      expect(Object.keys(native.families[family].ramp)).toEqual(COLOR_STEPS.map(String));
    }
  });

  it('tông xám mặc định và đủ vai trò chữ', () => {
    const tone = tokenDefault('neutralTone');
    expect(native.neutral).toEqual({ tone, overridden: false, ramp: steps(NEUTRAL_TONES[tone]?.ramp ?? {}) });
    expect(Object.keys(native.roles)).toEqual(UI_THEME_ROLES.map((role) => role.id));
    for (const role of UI_THEME_ROLES) {
      expect(native.roles[role.id]).toEqual({ size: Number(role.size), weight: Number(role.weight) });
      expect(String(native.roles[role.id]?.size)).toBe(tokenDefault(`role_${role.id}_size`));
    }
  });
});

describe('nativeUiTheme: công ty đã đổi', () => {
  it('giá trị đổi hiện ra đã tính sẵn và được đánh dấu', () => {
    const native = nativeUiTheme({
      accent: '#DC2626',
      info: '#0f766e',
      neutralTone: 'zinc',
      fontFamily: 'inter',
      fsBody: '16',
      'role_page-title_size': '24',
      role_button_weight: '700',
      iconMd: '18',
      thSize: '14',
      thTransform: 'none',
      tableBorder: '#112233',
    });
    expect(native.families.primary).toEqual({ base: '#dc2626', overridden: true, contrast: '#ffffff', ramp: steps(colorRamp('#dc2626')) });
    expect(native.families.info).toEqual({ base: '#0f766e', overridden: true, contrast: contrastOn('#0f766e'), ramp: steps(colorRamp('#0f766e')) });
    expect(native.families.success.overridden).toBe(false);
    expect(native.colors.link).toBe(colorRamp('#0f766e')[700]);
    expect(native.neutral).toEqual({ tone: 'zinc', overridden: true, ramp: steps(NEUTRAL_TONES['zinc']?.ramp ?? {}) });
    expect(native.font).toEqual({ id: 'inter', overridden: true });
    expect(native.fontSizes.body).toBe(16);
    expect(native.roles['page-title']).toEqual({ size: 24, weight: Number(tokenDefault('role_page-title_weight')) });
    expect(native.roles['button']?.weight).toBe(700);
    expect(native.icons.md).toBe(18);
    expect(native.table).toMatchObject({ thSize: 14, thTransform: 'none', border: '#112233' });
    // Danh sách đã đổi theo thứ tự của UI_THEME_TOKENS, không theo thứ tự gửi lên.
    const keys = ['accent', 'info', 'neutralTone', 'fontFamily', 'fsBody', 'role_page-title_size', 'role_button_weight', 'iconMd', 'thSize', 'thTransform', 'tableBorder'];
    expect(native.overridden).toEqual(UI_THEME_TOKENS.map((token) => token.key).filter((key) => keys.includes(key)));
  });

  it('vai trò chưa chỉnh riêng theo thang cỡ chữ như web; đã chỉnh thì giữ cỡ đã chỉnh', () => {
    const native = nativeUiTheme({ fsHeading: '24', fsCaption: '13', 'role_section-title_size': '15' });
    expect(native.roles['page-title']?.size).toBe(24); // 20 = mốc tiêu đề trang
    expect(native.roles['badge']?.size).toBe(13); // 12 = mốc chú thích
    expect(native.roles['nav-count']?.size).toBe(12); // 11 = chú thích - 1
    expect(native.roles['button']?.size).toBe(13); // mốc chữ nhỏ không đổi
    expect(native.roles['section-title']?.size).toBe(15);
  });

  it('tông slate và font mặc định đặt tường minh: vẫn nằm trong danh sách đã đặt nhưng không tính là đổi (như uiThemeCss)', () => {
    const native = nativeUiTheme({ neutralTone: 'slate', fontFamily: 'default' });
    expect(native.overridden).toEqual(['fontFamily', 'neutralTone']);
    expect(native.neutral.overridden).toBe(false);
    expect(native.font.overridden).toBe(false);
  });

  it('mọi token khi đổi đều làm bản native đổi theo (thêm token trên web mà quên ở đây thì hỏng)', () => {
    const defaults = JSON.stringify(withoutList(nativeUiTheme({})));
    for (const token of UI_THEME_TOKENS) {
      const native = nativeUiTheme({ [token.key]: otherValue(token) });
      expect([token.key, native.overridden]).toEqual([token.key, [token.key]]);
      expect([token.key, JSON.stringify(withoutList(native)) === defaults]).toEqual([token.key, false]);
    }
  });
});

describe('nativeUiTheme: dữ liệu xấu', () => {
  it('không bao giờ ném lỗi; giá trị sai và khoá lạ bị bỏ về mặc định', () => {
    const defaults = nativeUiTheme({});
    const bad = { accent: 'red', info: '#fff;} body{', fsBody: '99', neutralTone: 'pink', fontFamily: 'comic', thTransform: 'lowercase', role_badge_weight: '900', bogus: 'x' };
    expect(() => nativeUiTheme(bad)).not.toThrow();
    expect(nativeUiTheme(bad)).toEqual(defaults);
    for (const input of [null, undefined, [], 'x', 42]) expect(nativeUiTheme(input as never)).toEqual(defaults);
  });
});

describe('withUiThemeCss', () => {
  it('trả kèm bản native cạnh CSS của web', () => {
    const response = withUiThemeCss({ overrides: { thSize: '13' }, updatedAt: null });
    expect(response.css.vars).toEqual({ '--ep-th-size': '13px' });
    expect(response.native).toEqual(nativeUiTheme({ thSize: '13' }));
    expect(response.native.table.thSize).toBe(13);
  });
});
