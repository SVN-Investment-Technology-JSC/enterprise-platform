# Giao diện mobile theo cấu hình của web

Mobile (Flutter) vẽ đúng giao diện mà từng công ty (tenant) cấu hình ở trang "Giao diện" của web: màu thương hiệu và trạng thái,
tông xám, font, thang cỡ chữ, chữ theo vai trò, cỡ icon, bảng dữ liệu. Mobile không tự giữ mặc định và không tự sinh sắc độ màu:
mọi giá trị đã được máy chủ tính sẵn, mobile chỉ ánh xạ khoá sang theme của mình.

## Nguồn dữ liệu (theo từng công ty, cần đăng nhập)

| API | Dùng cho |
|---|---|
| `GET /api/platform/v1/theme` | Đọc trường `native` (kiểu `UiThemeNative`). `css` là của web, chỉ chứa token đã đổi nên mobile bỏ qua. |
| `GET /api/platform/v1/brand/slots/manifest` | Danh sách icon thương hiệu của công ty (có `ETag`, trả 304 khi không đổi); tải SVG ở `slots/:slot/svg`. |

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
vào `assets/theme/web_theme_defaults.json` để vẽ đúng mặc định khi chưa tải được giao diện của công ty (lần mở đầu, mất mạng).

Kiểm thử `web-theme-defaults.spec.ts` của `contracts-identity` so tệp với token hiện tại và hỏng ngay khi token đổi.

## Quy tắc khi thêm hoặc đổi token giao diện trên web

1. Sửa `UI_THEME_TOKENS` (`ui-theme.ts`). Token mới thì thêm luôn vào `nativeUiTheme`; quên thì kiểm thử "mọi token khi đổi đều
   làm bản native đổi theo" sẽ hỏng.
2. Sinh lại tệp chụp:
   `UPDATE_MOBILE_THEME=1 npx jest -c packages/contracts/identity/jest.config.cts web-theme-defaults`
   (hoặc `UPDATE_MOBILE_THEME=1 npx nx test contracts-identity`).
3. Commit tệp JSON cùng PR web.
4. Chép tệp sang repo mobile ở `assets/theme/web_theme_defaults.json` trong cùng đợt, và thêm ánh xạ cho trường mới nếu có.
