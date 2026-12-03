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

`/modules/*`, `/chat/*`, `/calendar*`, `/dashboard*` (sửa ở `APP_LINK_PATHS`; khai báo cả dạng cũ `paths` lẫn dạng mới
`components` cho iOS).

## Vân tay Android (bắt buộc cho App Links)

`assetlinks.json` cần vân tay SHA-256 của chứng chỉ ký app. Chưa đặt thì endpoint trả **404** (cố ý: không phát tệp giả).

1. Google Play Console > app > **Test and release > App integrity > App signing** > chép **SHA-256 certificate
   fingerprint** của *App signing key* (dạng `AA:BB:...:99`, 32 cặp). Nếu cài thử bản ký bằng upload key ngoài Play, thêm
   cả vân tay của upload key.
2. Người phụ trách deploy đặt biến môi trường cho service `web` trên Coolify:
   `ANDROID_APP_SHA256_FINGERPRINTS=AA:BB:...:99` (nhiều vân tay thì cách nhau bằng dấu phẩy).
3. Khởi động lại / deploy `web`. Biến được đọc lúc có request, không cần build lại.

## Kiểm tra sau khi deploy

```bash
curl -i https://erp.svndts.com/.well-known/apple-app-site-association
curl -i https://erp.svndts.com/.well-known/assetlinks.json
```

Đạt: `HTTP/2 200`, `content-type: application/json`, đúng JSON. Thêm:

- iOS: Apple đệm tệp qua CDN, có thể kiểm tra `https://app-site-association.cdn-apple.com/a/v1/erp.svndts.com` (vài giờ
  sau khi đổi mới thấy bản mới). Cài lại app để iOS tải lại.
- Android: `adb shell pm get-app-links com.savina.enterprise.platform` phải ra `erp.svndts.com: verified`.
