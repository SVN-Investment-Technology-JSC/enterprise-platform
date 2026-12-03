import {
  APP_PROMPT_SKIP_KEY,
  APP_TARGET_KEY,
  appOpenUrl,
  appPromptSkipped,
  appTargetFor,
  isInsideSavinaApp,
  isMobileDevice,
  rememberAppTarget,
  safeAppTarget,
  skipAppPrompt,
} from './open-in-app';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Zalo iOS';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36 Zalo android';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

function memory(): Storage {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) } as unknown as Storage;
}
const at = (href: string) => {
  const url = new URL(href, 'https://erp.svndts.com');
  return { pathname: url.pathname, search: url.search, hash: url.hash };
};

describe('mở link ERP bằng ứng dụng Savina', () => {
  it('chỉ hỏi trên điện thoại, không hỏi khi đang ở trong chính app Savina', () => {
    expect(isMobileDevice(IPHONE)).toBe(true);
    expect(isMobileDevice(ANDROID)).toBe(true);
    expect(isMobileDevice(WINDOWS)).toBe(false);
    expect(isInsideSavinaApp(`${ANDROID} SavinaApp/1.0`)).toBe(true);
    expect(isInsideSavinaApp(ANDROID, { ReactNativeWebView: {} })).toBe(true);
    expect(isInsideSavinaApp(ANDROID, {})).toBe(false);
  });

  it('giữ nguyên đường dẫn kèm ?query và #hash; ở trang đăng nhập thì dùng trang đã ghi lại trước khi bị chuyển', () => {
    const storage = memory();
    rememberAppTarget(at('/modules/procedure?tab=1#workspace/5abc'), storage);
    expect(storage.getItem(APP_TARGET_KEY)).toBe('/modules/procedure?tab=1#workspace/5abc');
    // Trang đăng nhập không ghi đè trang đã nhớ.
    rememberAppTarget(at('/login'), storage);
    expect(appTargetFor(at('/login'), storage)).toBe('/modules/procedure?tab=1#workspace/5abc');
    // Trang khác: mở đúng trang đang xem.
    expect(appTargetFor(at('/dashboard#chat/c1'), storage)).toBe('/dashboard#chat/c1');
    // Trang đăng nhập, chưa nhớ gì: dùng ?next= rồi mới tới trang chủ.
    expect(appTargetFor(at('/login?next=%2Faccount%2Fdesktop-assistant'), memory())).toBe('/account/desktop-assistant');
    expect(appTargetFor(at('/login'), memory())).toBe('/');
    expect(appTargetFor(at('/login'), undefined)).toBe('/');
  });

  it('không nhận đường dẫn ra ngoài', () => {
    for (const bad of ['https://evil.test/x', '//evil.test', '\\\\evil', 'javascript:alert(1)', '', '/a\nb', `/${'a'.repeat(2100)}`]) {
      expect(safeAppTarget(bad)).toBeUndefined();
    }
    const storage = memory();
    storage.setItem(APP_TARGET_KEY, '//evil.test/x');
    expect(appTargetFor(at('/login?next=https://evil.test'), storage)).toBe('/');
  });

  it('Android dùng Intent (có app thì mở, chưa cài quay lại web); iOS gọi thẳng savinaerp://', () => {
    expect(appOpenUrl('/modules/procedure#workspace/5', ANDROID, 'https://erp.svndts.com/login')).toBe(
      'intent://open?url=%2Fmodules%2Fprocedure%23workspace%2F5#Intent;scheme=savinaerp;package=com.savina.enterprise.platform;' +
        'S.browser_fallback_url=https%3A%2F%2Ferp.svndts.com%2Flogin;end',
    );
    expect(appOpenUrl('/modules/procedure#workspace/5', IPHONE, 'https://erp.svndts.com/x')).toBe('savinaerp://open?url=%2Fmodules%2Fprocedure%23workspace%2F5');
  });

  it('"BỎ QUA" nhớ trong phiên', () => {
    const storage = memory();
    expect(appPromptSkipped(storage)).toBe(false);
    skipAppPrompt(storage);
    expect(storage.getItem(APP_PROMPT_SKIP_KEY)).toBe('1');
    expect(appPromptSkipped(storage)).toBe(true);
    expect(appPromptSkipped(undefined)).toBe(false);
  });
});
