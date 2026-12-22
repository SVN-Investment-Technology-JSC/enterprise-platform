import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { UI_THEME_NATIVE_VERSION, nativeUiTheme } from './ui-theme-native.js';

/**
 * Tệp chụp giao diện mặc định của web cho mobile. Mobile (Flutter) đóng gói bản sao (`dart run tool/sync_web_theme.dart <tệp này>` sinh `lib/core/theme/web_theme/web_theme_defaults.g.dart`) để vẽ
 * đúng mặc định khi chưa tải được giao diện của công ty, và kiểm thử của mobile so ánh xạ với tệp này. Xem `docs/mobile-theme-sync.md`.
 */
const SNAPSHOT = resolve(__dirname, '../../mobile/web-theme-defaults.json');

const FIX =
  'Token giao diện web đã đổi nên packages/contracts/identity/mobile/web-theme-defaults.json không còn khớp. Chạy lại kiểm thử với ' +
  'UPDATE_MOBILE_THEME=1 (ví dụ: UPDATE_MOBILE_THEME=1 npx jest -c packages/contracts/identity/jest.config.cts web-theme-defaults) ' +
  'để sinh lại tệp, commit tệp đó, rồi ở repo mobile chạy `dart run tool/sync_web_theme.dart <đường dẫn tệp này>` và commit.';

describe('tệp mặc định giao diện cho mobile', () => {
  it('khớp với token giao diện hiện tại của web', () => {
    const expected = `${JSON.stringify({ version: UI_THEME_NATIVE_VERSION, defaults: nativeUiTheme({}) }, null, 2)}\n`;
    if (process.env['UPDATE_MOBILE_THEME'] === '1') {
      mkdirSync(dirname(SNAPSHOT), { recursive: true });
      writeFileSync(SNAPSHOT, expected);
      return;
    }
    // Máy Windows có thể lấy tệp về với CRLF; chỉ so nội dung.
    const current = existsSync(SNAPSHOT) ? readFileSync(SNAPSHOT, 'utf8').replace(/\r\n/g, '\n') : '';
    try {
      expect(current).toBe(expected);
    } catch (error) {
      throw new Error(`${FIX}\n\n${error instanceof Error ? error.message : String(error)}`);
    }
  });
});
