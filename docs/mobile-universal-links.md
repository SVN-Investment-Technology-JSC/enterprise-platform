# Universal Links (iOS) và App Links (Android)

Bấm một liên kết web của hệ thống trên điện thoại (vd dán link `https://erp.svndts.com/modules/...` vào Zalo, email) thì
điện thoại mở thẳng app mobile `com.savina.enterprise.platform` vào đúng màn hình; máy chưa cài app thì mở web như thường.
App tự đọc đường dẫn để mở đúng màn hình; web chỉ phát hai tệp xác thực dưới đây.

## Hai endpoint

App `web` phục vụ (gateway chuyển mọi đường dẫn không thuộc phân hệ nào về `web`, không cần cấu hình nginx). Cả hai trả
thẳng 200, `Content-Type: application/json`, không chuyển hướng, không cần đăng nhập.

| Endpoint | Nền tảng | Mã nguồn |
|---|---|---|
| `GET /.well-known/apple-app-site-association` | iOS | `apps/web/src/app/.well-known/apple-app-site-association/route.ts` |
| `GET /.well-known/assetlinks.json` | Android | `apps/web/src/app/.well-known/assetlinks.json/route.ts` |

Nội dung dựng ở `apps/web/src/lib/app-links.ts` (Team ID `W689RPSPTX`, bundle/package `com.savina.enterprise.platform`).

## Đường dẫn mở bằng app

`/modules/*`, `/chat/*`, `/calendar*`, `/dashboard*`, `/meet/*` (link họp bằng link `https://erp.svndts.com/meet/<mã>`: cài app thì mở thẳng màn xem trước cuộc họp, chưa cài thì mở trang web `/meet/<mã>`; Android `assetlinks.json` không đổi) (sửa ở `APP_LINK_PATHS`; khai báo cả dạng cũ `paths` lẫn dạng mới
`components` cho iOS).

## Vân tay Android

`assetlinks.json` phát sẵn 4 vân tay SHA-256 do đội mobile cung cấp (Google Play App Signing: khoá ký cổ điển, khoá hậu
lượng tử, khoá cũ và khoá upload), nằm ở `ANDROID_APP_SHA256_FINGERPRINTS` trong `apps/web/src/lib/app-links.ts`. Vân tay là
dữ liệu công khai nên để thẳng trong mã, deploy xong là chạy, không phải đặt biến môi trường.

Khi đổi khoá ký: sửa danh sách đó rồi deploy. Hoặc đặt biến môi trường `ANDROID_APP_SHA256_FINGERPRINTS` cho service `web`
trên Coolify (nhiều vân tay cách nhau bằng dấu phẩy); biến hợp lệ **thay toàn bộ** danh sách trong mã, đọc lúc có request
nên chỉ cần khởi động lại `web`.

## Kiểm tra sau khi deploy

```bash
curl -i https://erp.svndts.com/.well-known/apple-app-site-association
curl -i https://erp.svndts.com/.well-known/assetlinks.json
```

Đạt: `HTTP/2 200`, `content-type: application/json`, đúng JSON. Thêm:

- iOS: Apple đệm tệp qua CDN, có thể kiểm tra `https://app-site-association.cdn-apple.com/a/v1/erp.svndts.com` (vài giờ
  sau khi đổi mới thấy bản mới). Cài lại app để iOS tải lại.
- Android: `adb shell pm get-app-links com.savina.enterprise.platform` phải ra `erp.svndts.com: verified`.
