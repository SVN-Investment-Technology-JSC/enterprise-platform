# Phiên bản ứng dụng di động (báo/bắt buộc cập nhật SVN ERP)

App Flutter SVN ERP (Android, iOS) tự kiểm bản mới ở mọi lần mở / quay lại từ nền bằng cấu hình do **quản trị nền tảng**
đặt ở trang Super admin **/platform/mobile-app-version** ("Phiên bản ứng dụng di động"). Đây là nguồn sự thật do mình
kiểm soát; In-App Updates của Google Play và iTunes lookup chỉ là nguồn phụ phía app (xem `docs/cap-nhat-phien-ban.md` của
repo mobile). Khi có bản mới, máy chủ còn **đẩy thông báo FCM** "Đã có SVN ERP x.y.z" tới máy còn bản cũ.

## Cấu hình (theo nền tảng android / ios)

| Trường | Ý nghĩa |
|---|---|
| Phiên bản mới nhất + build | Bản đã lên store. App thấp hơn → nhắc không chặn "Có bản x.y.z" (Cập nhật / Để sau). Build Android = versionCode; iOS để trống thì chỉ so phiên bản. |
| Tối thiểu bắt buộc + build | App thấp hơn → màn chặn "Cần cập nhật" (chỉ có nút Cập nhật). Để trống = không bắt buộc. Không được cao hơn bản mới nhất. |
| Đường dẫn store | Mặc định CH Play / App Store của `com.savina.enterprise.platform`. |
| Ghi chú phát hành | Hiện trong hộp nhắc và làm nội dung thông báo đẩy (rút một dòng ≤ 200 ký tự). |
| Nhắc người dùng | Tắt thì app không nhắc bản mới (bản tối thiểu vẫn chặn). |
| Hoãn "Để sau" (giờ) | 1–720, mặc định 24. |

Cài đặt chung: **Tự gửi thông báo** khi lưu phiên bản cao hơn hoặc khi tự phát hiện (mặc định bật); **Tự phát hiện** bản mới
trên store (mặc định tắt) với chu kỳ phút (5–1440, mặc định 15); bundle iOS, quốc gia App Store (`vn`), gói Android, kênh
Google Play (`production`).

## Endpoint

- `GET /api/platform/v1/public/mobile-app-version` — công khai, không cần đăng nhập (màn đăng nhập của app cũng gọi), giới hạn
  120 lần/phút/IP, `Cache-Control: public, max-age=30`, máy chủ giữ bản đọc 30 giây. Chỉ trả `android`, `ios`, `updatedAt`
  (không có cài đặt hay bí mật). Lỗi DB / chưa chạy migration → trả mặc định (không có phiên bản) để app không bao giờ hỏng.
- Quản trị (chỉ `platform-admin`, ghi cần CSRF): `GET|PUT /api/platform/v1/brand/mobile-app-version`,
  `POST …/push` `{platform}` (Gửi thông báo ngay), `POST …/store-lookup` `{platform}` (Lấy từ store, chỉ điền form),
  `PUT|DELETE …/play-credentials` `{json}` (service account, chỉ ghi).
- Đăng ký thiết bị `POST /api/platform/v1/push/devices` nhận thêm tuỳ chọn `appVersion` (`1.4.0`) và `appBuild` (số nguyên).
  App cũ không gửi vẫn chạy; DB tenant chưa có cột (chưa chạy 0065) thì bỏ qua hai trường.

Hợp đồng chung (kiểu, kiểm đầu vào, so phiên bản, gói push) ở `packages/contracts/identity/src/lib/mobile-app-version.ts`;
máy chủ ở `packages/platform/chat/src/lib/app-release/`.

## Thông báo đẩy "có bản mới"

Gói FCM có khối hiển thị (máy chạy app cũ không biết loại này vẫn hiện thông báo hệ thống) kèm data:

```json
{ "type": "app.update", "platform": "android", "version": "1.4.1", "build": "32",
  "storeUrl": "https://play.google.com/store/apps/details?id=com.savina.enterprise.platform",
  "required": "false", "deepLink": "" }
```

Tiêu đề "Đã có SVN ERP 1.4.1", thẻ `app-update:<platform>` (thông báo sau thay thông báo trước). `required` = bản tối thiểu
bằng đúng bản mới nhất.

- **Lần đầu điền phiên bản là đặt mốc, không tự gửi** (lưu tay hay tự phát hiện): app hiện hành (≤ 1.4.0) chưa báo phiên bản
  khi đăng ký thiết bị nên mọi máy đều bị coi là bản cũ; tự gửi lúc đó sẽ báo nhầm cho cả máy đã ở bản mới. Muốn báo bản đầu
  tiên thì bấm "Gửi thông báo ngay". Từ lần nâng phiên bản sau, lưu/tự phát hiện bản cao hơn mới tự gửi.
- **Một lần cho mỗi nền tảng + phiên bản**: bảng `brand_schema.mobile_app_push_runs` (khoá `(platform, version, build)`, build
  chưa biết lưu -1; trùng phiên bản mà một bên chưa biết build cũng coi là đã gửi). "Gửi thông báo ngay" lần hai trả lượt cũ.
- **Worker** (`apps/worker`, nhịp `WORKER_APP_RELEASE_INTERVAL_MS`, mặc định 30 giây, không chặn tick 1 giây) duyệt mọi
  tenant đang hoạt động, dưới khoá SHARED của vòng đời tenant: đọc `core_schema.fcm_device_tokens` đúng nền tảng của người
  dùng đang hoạt động, chỉ máy còn bản cũ (`app_version` trống = app cũ chưa báo → vẫn gửi), bỏ người đã tắt nhóm
  **"Cập nhật ứng dụng"** (`notification_schema.preferences` module `app`, category `update`, `toast_enabled = false`), gửi
  theo lô 500, dọn token chết như dispatcher hiện có. Mỗi tenant xong ghi vào `brand_schema.mobile_app_push_tenants` nên chạy
  lại / khởi động lại không gửi trùng tenant đã xong. Tenant bận thì thử lại lượt sau; quá 24 giờ thì đóng lượt kèm lỗi.
  Chỉ chạy một worker (không khoá phân tán giữa nhiều bản worker).
- **Khách SVN Connect**: nếu tenant có bảng `connect_schema.customer_devices` thì gửi thêm cho thiết bị khách `kind='fcm'` đúng
  nền tảng, chưa thu hồi. Bảng này chưa có cột phiên bản nên khách nhận mọi lần có bản mới (mỗi phiên bản một lần); khi Connect
  thêm cột `app_version`/`app_build` thì worker tự lọc. Worker không sửa bảng của Connect.
- Không gửi gì khi chưa đặt `FIREBASE_SERVICE_ACCOUNT` ở worker (lượt giữ trạng thái chờ) hoặc DB platform chưa chạy 0032.
- Nhóm "Cập nhật ứng dụng" (`app:update`, mức thông tin, mặc định bật) nằm trong danh mục tuỳ chọn thông báo
  (`PUSH_ONLY_NOTIFICATION_PREFERENCES`), không sinh thông báo chuông.

## Tự phát hiện bản mới

Bật ở trang Super admin. Worker theo chu kỳ:

- **iOS**: `https://itunes.apple.com/lookup?bundleId=…&country=vn` (công khai). Store có bản cao hơn bản đã lưu → cập nhật
  "phiên bản mới nhất iOS" (build để trống; ghi chú lấy của store, store trống thì giữ ghi chú cũ) và tạo lượt gửi nếu bật tự
  gửi. Store trả bản thấp hơn (cache CDN của Apple) thì không hạ.
- **Android**: Google Play **không có API công khai** cho phiên bản. Muốn tự phát hiện, tạo service account trong Google Cloud,
  bật *Google Play Android Developer API*, mời email service account vào Play Console (Người dùng và quyền → quyền **Xem thông
  tin ứng dụng**), tải khoá JSON rồi dán vào khối "Google Play Developer API" ở trang Super admin. Worker ký JWT RS256 bằng
  `node:crypto`, gọi `edits.insert` → `edits.tracks.get(<kênh>)` → `edits.delete`, lấy versionCode lớn nhất của release
  `completed`/`inProgress` (rollout dần cũng tính), versionName đọc từ tên release (mặc định Play Console đặt theo versionName,
  ví dụ "32 (1.4.1)"). Chưa cấu hình thì Android dựa vào việc lưu tay ở Super admin.
- Kết quả từng lần (lúc kiểm, bản thấy được, lỗi) lưu ở `brand_schema.mobile_app_version.detect_status` và hiện trên trang.

## Bí mật

JSON service account chỉ ghi: máy chủ kiểm dạng, mã hoá AES-256-GCM (HKDF từ `MOBILE_APP_SECRET_KEY`, ≥ 32 ký tự) rồi lưu
`brand_schema.mobile_app_version.play_credentials`; API chỉ trả `configured` và email đã che. Đặt **cùng một khoá** ở `api`
và `worker`. Đổi khoá thì phải dán lại JSON.

## Migration (chưa áp)

- Platform `0032-mobile-app-version.sql` (0031 thuộc nhánh SVN Connect): `brand_schema.mobile_app_version` (một dòng),
  `mobile_app_push_runs`, `mobile_app_push_tenants`.
- Tenant core `0065-fcm-app-version.sql` (0060–0064 thuộc nhánh Họp / SVN Connect): `fcm_device_tokens.app_version`,
  `app_build`. Khi gộp các nhánh, giữ thứ tự 0060 → 0065 trong `TENANT_CORE_MIGRATIONS`.

## Biến môi trường mới

| Biến | Ở đâu | Mặc định |
|---|---|---|
| `MOBILE_APP_SECRET_KEY` | api, worker | trống (không lưu được service account) |
| `WORKER_APP_RELEASE_INTERVAL_MS` | worker | 30000 (0 = tắt) |
