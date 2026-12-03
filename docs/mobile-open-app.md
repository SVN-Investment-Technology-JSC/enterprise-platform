# Mở link ERP bằng ứng dụng Savina (popup "Xem trên ứng dụng Savina?")

Trình duyệt trong ứng dụng (Zalo, Messenger, Facebook…) tự chặn Universal Links / App Links (`docs/mobile-universal-links.md`), nên
bấm link ERP trong Zalo không nhảy sang app. Web hỏi người dùng rồi gọi custom scheme của app.

## Phía mobile (đã có, không cần build thêm)
- Scheme `savinaerp://open?url=<encodeURIComponent(pathname + search + hash)>`; Android package `com.savina.enterprise.platform`.
- App nhận đủ `pathname`, `?query`, `#hash` (ví dụ `/modules/procedure#workspace/<id>`) và mở đúng màn hình.

## Phía web
- `OpenInAppPrompt` (`packages/shared/ui/src/lib/open-in-app/`), gắn ở `ModuleShell`, `ModuleShellLight` (không hỏi trong phiên quản
  trị nền tảng) và trang đăng nhập doanh nghiệp.
- Hiện khi user agent là điện thoại (`Android|iPhone|iPad|iPod`), không nằm trong khung nhúng, chưa bấm "BỎ QUA" trong phiên
  (`sessionStorage.savina_skip_app_prompt = '1'`), và KHÔNG chạy bên trong chính app Savina (user agent chứa `SavinaApp`/`SavinaERP`, hoặc có
  `window.ReactNativeWebView`).
- Mọi trang (trừ `/login`) ghi `sessionStorage.savina_app_target = pathname + search + hash` ngay khi mở, nên khi bị đẩy sang `/login` vẫn
  mở đúng trang trong app. Ở `/login`: dùng trang đã ghi, rồi `?next=`, không có thì `/`. Chỉ nhận đường dẫn tương đối cùng nguồn.
- "ĐỒNG Ý": Android dùng `intent://open?url=…#Intent;scheme=savinaerp;package=com.savina.enterprise.platform;S.browser_fallback_url=…;end`
  (chưa cài app thì ở lại web); iOS gọi `savinaerp://open?url=…`; sau 1,5 giây trang vẫn hiện thì báo ngắn "chưa mở được ứng dụng".

## Cần mobile xác nhận
- Nếu app mở trang web ERP trong WebView của chính nó, user agent của WebView đó có chứa `SavinaApp` (hoặc có `ReactNativeWebView`) để popup
  không hiện bên trong app. Nếu khác, báo lại chuỗi user agent để web thêm vào.
