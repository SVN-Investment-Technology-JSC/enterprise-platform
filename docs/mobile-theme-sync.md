# Giao diện mobile theo cấu hình của web

Mobile (Flutter) vẽ đúng giao diện mà từng công ty (tenant) cấu hình ở trang "Giao diện" của web: màu thương hiệu và trạng thái,
tông xám, font, thang cỡ chữ, chữ theo vai trò, cỡ icon, bảng dữ liệu. Mobile không tự giữ mặc định và không tự sinh sắc độ màu:
mọi giá trị đã được máy chủ tính sẵn, mobile chỉ ánh xạ khoá sang theme của mình.

## Nguồn dữ liệu (theo từng công ty, cần đăng nhập)

| API | Dùng cho |
|---|---|
| `GET /api/platform/v1/theme` | Đọc trường `native` (kiểu `UiThemeNative`). `css` là của web, chỉ chứa token đã đổi nên mobile bỏ qua. |
| `GET /api/platform/v1/brand/slots/manifest` | Icon thương hiệu theo vị trí (Super admin → Vị trí sử dụng icon, dùng chung toàn hệ thống; có `ETag`, trả 304 khi không đổi). Mobile dựng SVG từ `model` như `AppIcon` của web. |

`native` do `nativeUiTheme()` ở `packages/contracts/identity/src/lib/ui-theme-native.ts` sinh ra, từ cùng danh sách
`UI_THEME_TOKENS` mà web dùng:

- `version`: `UI_THEME_NATIVE_VERSION`. Chỉ tăng khi đổi cấu trúc (đổi tên, bỏ, đổi kiểu trường); thêm trường thì không tăng.
  Gặp bản lớn hơn bản mình hiểu thì mobile dùng mặc định đóng gói.
- `overridden`: key các token công ty đã đặt (kể cả khi bằng mặc định).
- `font`: `id` là mã trong `UI_THEME_FONTS` (`default` là font mặc định của ứng dụng).
- `families.<primary|info|success|warning|danger>`: `base` (màu gốc, bậc 500), `contrast` (màu chữ trên nền gốc), `ramp`
  (11 bậc `50`...`950`).
- `neutral`: `tone` và `ramp` của tông xám. `neutral.overridden` và `font.overridden` chỉ đúng khi khác mặc định, giống web.
- `colors`: chữ chính, phụ, mờ, nền trang, nền thẻ, hai màu đường kẻ, và `link` (bậc 700 của họ `info`).
- `fontSizes`, `icons`: số px. `roles.<id vai trò>`: `size` (px), `weight`. Vai trò chưa chỉnh riêng thì theo thang cỡ chữ
  như web: đổi mốc gần nhất là đổi theo, cỡ lệch mốc giữ khoảng chênh.
- `table`: px và độ đậm là số, màu và `thTransform` (`none` | `uppercase`) là chuỗi.

Lưu ý: khi công ty chưa đổi họ màu, một số chỗ trên web còn dùng màu Tailwind gốc (ví dụ liên kết `#1d4ed8`), còn `native`
luôn sinh bậc từ màu gốc (liên kết `#1b47a9`). Khi công ty đã đổi màu thì hai bên trùng nhau.

## Mặc định đóng gói trong mobile

Tệp `packages/contracts/identity/mobile/web-theme-defaults.json` là `{ version, defaults: nativeUiTheme({}) }`. Mobile chép tệp này
vào `lib/core/theme/web_theme/web_theme_defaults.g.dart` (sinh bằng `dart run tool/sync_web_theme.dart <tệp>`) để vẽ đúng mặc định khi chưa tải được giao diện của công ty (lần mở đầu, mất mạng).

Kiểm thử `web-theme-defaults.spec.ts` của `contracts-identity` so tệp với token hiện tại và hỏng ngay khi token đổi.

## Quy tắc khi thêm hoặc đổi token giao diện trên web

1. Sửa `UI_THEME_TOKENS` (`ui-theme.ts`). Token mới thì thêm luôn vào `nativeUiTheme`; quên thì kiểm thử "mọi token khi đổi đều
   làm bản native đổi theo" sẽ hỏng.
2. Sinh lại tệp chụp:
   `UPDATE_MOBILE_THEME=1 npx jest -c packages/contracts/identity/jest.config.cts web-theme-defaults`
   (hoặc `UPDATE_MOBILE_THEME=1 npx nx test contracts-identity`).
3. Commit tệp JSON cùng PR web.
4. Ở repo mobile chạy `dart run tool/sync_web_theme.dart <đường dẫn web-theme-defaults.json>` trong cùng đợt, commit, và thêm ánh xạ cho trường mới nếu có (`lib/core/theme/web_theme/`).

## Phía mobile làm gì với cấu hình

- `WebThemeController` (`lib/core/theme/web_theme/`): lấy `native` theo công ty đang đăng nhập, lưu theo tenant, áp trước màn đầu
  tiên khi mở app, hỏi lại khi quay lại app. Web đổi cấu hình thì app đổi theo, không cần ra bản mới.
- Màu viết cứng trong mã mobile được xếp vào họ/bậc bằng đúng thuật toán `mapColor` của `tools/gen-ui-theme-tailwind.mjs`
  (bản Dart có test so 3000 màu với web) và đổi thành hằng `WebPalette.*` (`EpColor`): mặc định vẽ màu gốc, công ty đổi họ màu
  thì vẽ bậc tương ứng, giống luật ghi đè `ui-theme-tailwind.css` của web. Đổi thuật toán đó trên web thì chép sang
  `web_color_map.dart` của mobile và chạy `dart run tool/web_theme_codemod.dart`.
- Thang cỡ chữ áp cho mọi cỡ chữ của app (nội suy giữa các mốc 12/13/14/16/20); vai trò chữ, nền, chữ, đường kẻ, bảng vào theme.
