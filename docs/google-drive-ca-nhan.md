# Google Drive cá nhân (khu Tài liệu)

Mỗi người dùng tự kết nối Google Drive của chính mình. Tệp **vẫn nằm ở Google**: ERP chỉ giữ **lối tắt** (thông tin tham chiếu) và **xem, tải ngay
trong ERP bằng tài khoản Google của người đang xem**. Không chiếm dung lượng ERP, không tính hạn mức lưu trữ (trừ khi người dùng chủ động "Nhập
bản sao"). Chỉ phát triển thêm: luồng Tài liệu, Kho NAS, kho ngoài hiện có không đổi.

Nhánh `feat/google-drive-ca-nhan`. Migration: `tenant/shared/0010-shared-google-drive.sql`, `platform/0033-google-drive-app.sql` (chưa áp prod).

## 1. Thiết kế

| Việc | Cách làm |
|---|---|
| Ứng dụng OAuth Google | **Một** ứng dụng chung của SVN. Client ID, client secret, khoá Picker, chế độ truy cập do **Super admin** cấu hình (chỉ web, `Dữ liệu & Tích hợp / Google Drive`). Client secret **chỉ ghi**, mã hoá AES-256-GCM, không bao giờ trả ra API. |
| Bật theo công ty | Tính năng `feature.google_drive` trong danh mục hạn mức (Super admin bật theo tenant hoặc theo gói). **Mặc định TẮT**, kể cả gói "không giới hạn mặc định". Platform không trả lời được thì coi là tắt. |
| Ẩn khi chưa sẵn sàng | Giao diện chỉ hiện khi: tính năng bật cho công ty **và** ứng dụng Google đã cấu hình đủ **và** máy chủ có `GOOGLE_DRIVE_SECRET_KEY`. Thiếu một trong ba: `GET /google-drive/status` trả `enabled:false`, menu ẩn, mọi route khác trả 404 `GOOGLE_DRIVE_DISABLED`. |
| Kết nối | Authorization Code + **PKCE (S256)** + **state** dùng một lần (băm khi lưu, hết hạn 10 phút, gắn người bắt đầu). `state` có dạng `<tenantId>.<chuỗi ngẫu nhiên>`. Google gọi lại `/api/shared/v1/google-drive/callback` **không cần cookie** (di động mở bằng trình duyệt trong app): guard chỉ dùng tiền tố tenant của `state` để mở DB, danh tính lấy từ phiên đã lưu lúc bắt đầu. Cầm `state` của người khác mà không có `code` của đúng phiên đó (PKCE) thì không nối được gì. Refresh token **mã hoá** (khoá con HKDF, dữ liệu xác thực kèm theo là `tenant:người dùng`), không có API nào trả ra, không ghi log. |
| Ngắt kết nối | Thu hồi token ở Google rồi xoá khỏi DB. Lối tắt đã tạo còn nhưng không mở được tới khi kết nối lại. Đổi sang tài khoản Google khác thì thu hồi token của tài khoản cũ. |
| Riêng tư | Mọi hàm lấy token theo `actor.userId`; không route nào nhận id người dùng khác. Quản trị tenant cũng không đọc được token hay duyệt Drive của người khác. |
| Lối tắt | Bảng `google_drive_shortcuts`: id tệp, tên, loại, link, chủ tệp (tên theo Google), thời điểm sửa, trạng thái truy cập. **Không** có nội dung. Đặt "chỉ của tôi" hoặc vào một thư mục Tài liệu (cần quyền ghi như tải tài liệu lên). Thư mục Google cũng là lối tắt (thư mục). |
| Xem, tải trong ERP | `GET /google-drive/shortcuts/:id/content?mode=preview\|download`: máy chủ dùng **token của chính người xem**, stream thẳng từ Google về trình duyệt (hỗ trợ `Range` cho PDF, video). Google Docs/Slides xem bằng bản PDF, Sheets bằng xlsx, Drawings bằng ảnh; tải về chọn Word/Excel/PowerPoint hoặc PDF. **Không** lưu bản sao, không ghi DB, không cache dùng chung. Tối đa 1 GB mỗi lượt (lớn hơn: mở trực tiếp trên Google). Dùng khung xem sẵn có (`FilePreviewDialog`: PDF, ảnh, Word, Excel, CSV, văn bản, video, âm thanh). |
| Quyền theo từng người | Người xem chưa kết nối Google: "Kết nối Google Drive để xem". Đã kết nối nhưng tài khoản Google đó không có quyền: "Tài khoản Google của bạn (email của **họ**) chưa có quyền xem tệp này. Hãy nhờ chủ tệp chia sẻ". Có quyền: xem ngay. ERP **không** cấp hay đổi quyền Drive. Người xem không thấy token hay email của người tạo lối tắt. |
| Nhập bản sao (tuỳ chọn) | Nút riêng, tính dung lượng như tải lên thường, đúng quyền ghi thư mục, quét giới hạn hiện có. Tệp thường tải nguyên bản; Google Docs/Sheets/Slides xuất sang docx/xlsx/pptx hoặc PDF. Chạy nền, stream (8 MiB một phần khi ghi kho). |
| Xuất lên Drive | Từ một hay nhiều tài liệu ERP (cần quyền tải xuống như thường). Đích: thư mục "SVN ERP" do ứng dụng tạo, hoặc thư mục người dùng chọn. Tải lên theo phiên **resumable**, từng đoạn 8 MiB, tự thử lại khi đứt mạng. |
| Việc nền | Bảng `google_drive_transfers` là hàng đợi bền (nhận việc bằng `FOR UPDATE SKIP LOCKED`, giữ chỗ 5 phút có gia hạn). Chạy ngay trong `shared-api`, mở danh sách việc thì tự nhận lại việc dở sau khi máy chủ khởi động lại. Có tiến độ, lỗi từng tệp, "Thử lại". |
| Nhật ký | `shared_schema.admin_log` của khu Tài liệu: kết nối, ngắt kết nối, thêm/gỡ/chuyển lối tắt, xem, tải, nhập, xuất. Chỉ ghi thông tin lối tắt (id, tên, loại), **không** token, email hay nội dung. Xem/tải ghi một lần cho mỗi lượt mở từ đầu (không ghi lại các lượt `Range`). |
| Tìm kiếm | Theo **tên lối tắt** trong ERP. Không tìm theo nội dung tệp Google. |
| Không làm | Đồng bộ hai chiều tự động (mức 3): hướng sau. |

### Vì sao không dùng worker

Khu Tài liệu hiện không có việc nền riêng (chuyển lô kho ngoài, lưu hồ sơ Văn thư đều chạy trong `shared-api`). Đưa nhập/xuất vào `worker` buộc
`worker` kéo cả `module-shared` (SDK S3, Nest) và khai thêm dependency, rủi ro lặp lại sự cố 11/12 (thiếu gói npm). Bộ chạy
(`GoogleDriveTransferService.drain(tenantId)`) là lớp thuần, nếu sau này cần thì worker gọi đúng hàm đó cho từng tenant; không phải viết lại.

## 2. Hai chế độ phạm vi Google (Super admin chọn)

| | **A. Chọn tệp (Picker)** — mặc định | **B. Duyệt đầy đủ** |
|---|---|---|
| Scope | `drive.file` | `drive.file` + `drive.readonly` |
| Nhóm Google | Không phải "restricted": dùng được ngay | **Restricted**: cần Google xác minh ứng dụng + đánh giá bảo mật |
| Người dùng làm gì | Chọn tệp, thư mục bằng **Google Picker** (Của tôi / Được chia sẻ / Gần đây có sẵn trong Picker); mỗi lần chọn thủ công | Duyệt ngay trong ERP: **Của tôi · Được chia sẻ với tôi · Gần đây**, breadcrumb, tìm theo tên, chọn nhiều tệp |
| ERP đọc được | Chỉ tệp người dùng đã chọn qua Picker (hoặc tệp ERP tạo ra) | Mọi tệp tài khoản đó thấy được |
| Người xem lối tắt của người khác | Lần đầu phải bấm "Cho phép" (Picker `setFileIds([id])`, một chạm) rồi xem được ở các lần sau | Xem ngay, không cần bước đó |
| Thư mục Drive | Chọn được thư mục (lối tắt thư mục); **không** duyệt được bên trong | Duyệt bên trong, thêm lối tắt hàng loạt |
| Chuyển A sang B | Chỉ đổi chế độ ở Super admin. Người đã kết nối bằng quyền hẹp thấy nút **Cấp thêm quyền** (kết nối lại xin thêm `drive.readonly`); giao diện tự ẩn các mục duyệt cho tới khi họ cấp. Không viết lại code. |

Giao diện tự ẩn "Của tôi / Được chia sẻ với tôi / Gần đây" khi kết nối chỉ có quyền hẹp.

## 3. Việc chủ dự án làm với Google Cloud (một lần)

1. Tạo/chọn dự án Google Cloud. Bật **Google Drive API** và **Google Picker API**.
2. **OAuth consent screen**: loại External, tên "SVN ERP", logo, email hỗ trợ, tên miền ERP vào Authorized domains, liên kết chính sách riêng tư và điều khoản.
3. Scopes: `userinfo.email`, `userinfo.profile`, `drive.file` (chế độ A). Chế độ B thêm `drive.readonly`.
4. **Chế độ A**: để trạng thái *In production*; `drive.file` không cần xác minh nặng (có thể vẫn hiện màn "chưa xác minh" nếu thiếu logo/tên miền, nên điền đủ).
   **Chế độ B**: `drive.readonly` là scope restricted: nộp **xác minh ứng dụng** và **đánh giá bảo mật (CASA)** của Google; cần quay video demo, giải trình việc dùng dữ liệu, chính sách bảo mật nêu rõ việc đọc Drive. Trong lúc chờ, chỉ tối đa 100 người dùng thử (test users).
5. **Credentials** → OAuth client ID loại **Web application**. Authorized redirect URI: `https://<tên-miền-ERP>/api/shared/v1/google-drive/callback` (đúng giá trị ô "Địa chỉ chuyển hướng" ở Super admin).
6. **API key** cho trình duyệt (Picker): hạn chế theo HTTP referrer = tên miền ERP và chỉ cho "Google Picker API". **Số dự án** (project number) là "Mã dự án" ở Super admin.
7. Đặt `GOOGLE_DRIVE_SECRET_KEY` (chuỗi ngẫu nhiên >= 32 ký tự, **mới, riêng**, không dùng lại khoá Mail hay kho) trong Coolify, **cùng giá trị** cho `api` và `shared-api`; redeploy hai service. Repo không chứa khoá thật; `compose.*.yml` chỉ chuyển biến này vào container.
8. Super admin: `Dữ liệu & Tích hợp / Google Drive` nhập Client ID, Client secret, khoá trình duyệt, mã dự án, địa chỉ chuyển hướng, chọn chế độ, lưu.
9. Bật cho từng công ty: tính năng **Google Drive cá nhân** ở Khách hàng (ghi đè) hoặc ở Gói dịch vụ.
10. Ứng dụng di động: nếu cần quay về app, điền deep link ở "Quay về ứng dụng di động" (ví dụ `svnerp://google-drive`); để trống thì quay về trang web.

Không đổi quyền, không cần cấu hình gì ở phía công ty hay người dùng. Mỗi người tự bấm "Kết nối Google Drive".

## 4. Biến môi trường

| Biến | Service | Ý nghĩa |
|---|---|---|
| `GOOGLE_DRIVE_SECRET_KEY` (mới) | `api`, `shared-api` | Khoá gốc >= 32 ký tự. `api` mã hoá client secret; `shared-api` mã hoá refresh token. Thiếu hoặc ngắn: không lưu được mã bí mật / tính năng ẩn. Hai nơi dùng nhãn HKDF khác nhau nên lộ một loại không giải mã được loại kia. **Đổi khoá thì mọi người phải kết nối lại và Super admin nhập lại client secret.** |

Dùng lại `INTERNAL_SERVICE_TOKEN`, `PLATFORM_TENANT_LIMITS_URL` đã có (shared-api đọc cấu hình ứng dụng qua `GET /api/platform/internal/v1/google-drive/app`). Không thêm dependency npm: Google gọi bằng `fetch`.

## 5. Dữ liệu

Platform `0033-google-drive-app`: `subscription_schema.platform_google_drive_app` (một dòng). Tenant `shared/0010-shared-google-drive`:
`shared_schema.google_drive_connections` (một dòng một người), `google_drive_oauth_states`, `google_drive_shortcuts`, `google_drive_transfers`.
Chỉ thêm, chạy lại được. Xoá hẳn thư mục Tài liệu thì lối tắt đặt trong đó đi theo (chỉ là tham chiếu).

## 6. Hợp đồng API (web và mobile)

Gốc `/api/shared/v1/google-drive`. Cookie phiên + `x-csrf-token` như mọi route Tài liệu; mobile dùng Bearer như hiện có. Lỗi: `{ statusCode, code, message }` (tiếng Việt).
Người có `shared.read` dùng được; quyền chi tiết kiểm theo thao tác (ghi vào thư mục: quyền ghi như tải lên; xuất/tải: quyền tải xuống).

| Route | Việc |
|---|---|
| `GET /status` | `{ enabled, mode, connected, email?, scopeLevel?, canBrowse, needsMorePermission, pickerAvailable, state?, lastError? }`. `enabled:false` thì ẩn mọi thứ. |
| `POST /connect` `{ returnTo?: 'web'\|'mobile', level?: 'file'\|'readonly' }` | `{ authUrl }`. **Mobile**: mở `authUrl` bằng trình duyệt trong app (ASWebAuthenticationSession / Custom Tabs), Google gọi lại `/callback`, rồi ERP chuyển tới deep link đã cấu hình `…?gdrive=ok` hoặc `…?gdrive=error&message=…`. Nếu chưa cấu hình deep link thì về trang web. |
| `GET /callback?code&state&error` | Google gọi lại; **không cần phiên ERP** (danh tính nằm trong `state` bí mật dùng một lần). Trả 302 về trang Tài liệu hoặc deep link. |
| `DELETE /connection` | Thu hồi ở Google, xoá khỏi DB (204). |
| `POST /picker-session` | `{ accessToken, expiresInSeconds, clientId, apiKey, appId }` cho Picker của **chính người dùng** (mã truy cập ngắn hạn; refresh token không bao giờ ra khỏi máy chủ). Picker chỉ chạy trên web; **mobile** chế độ A mở trang web Tài liệu trong trình duyệt trong app để chọn tệp, hoặc dùng chế độ B. |
| `GET /files?view=mine\|shared\|recent&parentId&q&pageToken` | Duyệt Drive (chỉ khi `canBrowse`; ngược lại 403). `GET /folders?parentId` chỉ thư mục (chọn đích xuất). |
| `GET /shortcuts?folderId&q` | Lối tắt của tôi (không `folderId`) hoặc lối tắt trong thư mục Tài liệu (người thấy thư mục mới thấy). |
| `POST /shortcuts` `{ fileIds[], folderId? }` | Thêm hàng loạt (tối đa 100); máy chủ tự đọc thông tin từ Google bằng token của người gọi. Trả `{ added[], failed[{fileId,message}] }`. |
| `PATCH /shortcuts/:id` `{ folderId\|null }`, `DELETE /shortcuts/:id`, `POST /shortcuts/refresh` `{ ids? }` | Chuyển, gỡ (chủ, quản trị kho, người quản lý thư mục), kiểm tra lại quyền và thông tin (chủ lối tắt). Tệp mất quyền: trạng thái `no_access`/`missing`, mục không bị xoá. |
| `GET /shortcuts/:id/access` | Tình trạng của **người đang xem**: `state` = `ok` \| `not_connected` \| `no_access` \| `needs_grant` \| `unavailable`, `email` (của chính họ), `preview { fileName, contentType, sizeBytes, isFolder, isGoogleApp }`, `message`, `pickerAvailable`. |
| `GET /shortcuts/:id/content?mode=preview\|download&format=office\|pdf` | Luồng nội dung, `Range` được chuyển cho Google (206). Lỗi: 409 `GOOGLE_DRIVE_NOT_CONNECTED`, 403 `GOOGLE_DRIVE_NEEDS_GRANT`, 403 `GOOGLE_DRIVE_NO_ACCESS`, 413 `GOOGLE_DRIVE_TOO_LARGE`, 503 `GOOGLE_DRIVE_UNAVAILABLE`. **Mobile**: dùng nguyên URL này (cùng Bearer) với bộ xem sẵn có hoặc tải về; "Mở trên Google" chỉ là tuỳ chọn phụ (`webViewLink`, mở app Drive). |
| `POST /imports` `{ fileIds[], folderId, exportFormat? }`, `POST /exports` `{ documentIds[], destinationFolderId? }` | 202 `{ batchId, items[] }`; việc bị từ chối ngay vào danh sách với `status:'failed'` + lý do. |
| `GET /transfers?batchId`, `POST /transfers/:id/retry`, `DELETE /transfers/:id` | Tiến độ (`queued`/`running`/`done`/`failed`), lỗi từng tệp, thử lại, dọn danh sách. Hỏi lại mỗi 3 giây khi còn việc. |

### Vị trí và icon (đồng bộ cho mobile)

- Khu **Hồ sơ & Tài liệu**, nhóm "Tài liệu", mục **Google Drive của tôi** ngay dưới **Kho NAS** (hash `#google-drive`, `#google-drive/add`, `#google-drive/connect`). Icon slot `sidebar.shared.google-drive` (đơn sắc, mặc định `GoogleDriveIcon`, Super admin đổi được ở Thư viện icon). Chỉ hiện khi `status.enabled`.
- Super admin: nhóm **Dữ liệu & Tích hợp**, mục **Google Drive** (`/platform/google-drive`), slot `nav.google-drive`. Chỉ web.
- Tìm nhanh toàn cục (phân hệ `shared`): "Google Drive của tôi", "Thêm lối tắt Drive", "Kết nối Google Drive" (gõ không dấu cũng ra).
- Trong danh sách Tài liệu, lối tắt có icon Google Drive riêng và nhãn nhỏ "Google Drive" (khác tệp ERP); bấm để xem ngay trong ERP. Mobile: cùng nhãn, cùng icon, cùng quy tắc mở.
- Quyền: dùng sẵn `shared.read`, `shared.document.write`, `shared.document.download`; **không thêm quyền mới, không migration gán quyền**. Bật theo công ty là tính năng, không phải quyền.

## 7. Kiểm thử

- Google giả trong bộ nhớ (`test-support/google-drive-fakes.ts`) có phân quyền theo email và theo Picker; Google giả qua HTTP thật cho gateway (PKCE, `invalid_grant`, `Range`, tải lên resumable chia đoạn, đứt mạng giữa chừng, phiên tải lên trỏ ra ngoài).
- Cô lập: người A không dùng được kết nối của B; state của A không hoàn tất được bởi B; bản mã gắn `tenant:người dùng`; phản hồi và log không chứa token hay email người tạo; người xem có quyền xem được, không có quyền bị chặn đúng thông báo, chưa kết nối được mời kết nối; quyền hẹp phải cấp qua Picker; luồng không chạm kho ERP.
- PostgreSQL thật (container tạm): migration chạy lại được, SKIP LOCKED, lấy lại việc hết hạn giữ chỗ, ràng buộc duy nhất. Chạy khi có `SHARED_TEST_ADMIN_URL` (xem `postgres-google-drive-store.integration.spec.ts`).
- Hồi quy Tài liệu/NAS: toàn bộ test `module-shared`, `shared-api`, `shared-web` giữ nguyên và xanh.

## 8. Giả định CHƯA kiểm với Google thật

Chưa gọi Google thật (không có client). Cần thử khi chủ dự án cấu hình xong:

1. Với `drive.file`, `files.get` trên tệp được chọn qua Picker bằng **tài khoản khác** (người xem lối tắt của người khác) trả 200 sau khi người đó chọn lại tệp qua `setFileIds`; chưa chọn thì 404 (ERP coi là `needs_grant`).
2. `drive.file` không liệt kê nội dung bên trong một thư mục đã chọn: nên chế độ A chỉ thêm được **lối tắt thư mục**, không duyệt bên trong.
3. Picker: `DocsView.setOwnedByMe(false)` ra tab "được chia sẻ", `RECENTLY_PICKED` ra tệp gần đây; `setFileIds` chỉ hiện đúng tệp đó.
4. `files.list` với `'me' in owners`/`sharedWithMe`/`viewedByMeTime` và `corpora=allDrives` cho thư mục con trong ổ chung; sắp xếp `folder,name_natural`.
5. `files.export` Docs/Slides sang PDF, Sheets sang xlsx, Drawings sang png; giới hạn xuất 10 MB của Google; `Range` trên `alt=media` trả 206 đúng `Content-Range`.
6. Phiên tải lên resumable: `308` kèm `Range: bytes=0-N` khi hỏi `bytes */total`; chunk không cần header `Authorization`.
7. `prompt=consent select_account` luôn trả refresh token mới; thu hồi ở trang tài khoản Google làm `invalid_grant` ở lần làm mới kế.
8. Tệp "lối tắt" (shortcut) của Google Drive (mime `application/vnd.google-apps.shortcut`) chưa được giải thành tệp đích.
9. Chưa hỗ trợ xem trước Office đời cũ (`.doc`, `.xls`, `.ppt`) từ Drive: bộ chuyển PDF của ERP đọc từ kho ERP nên cần lưu bản sao, trái nguyên tắc không lưu; người dùng tải về hoặc "Nhập bản sao" để xem. Word/Excel mới và Google Docs/Sheets/Slides xem được.

## 9. Phần còn lại / hướng sau

- Mobile (lượt sau): màn Google Drive của tôi, xem/tải theo hợp đồng ở mục 6, deep link sau OAuth.
- Đồng bộ hai chiều tự động (mức 3): chưa làm.
- Chuyển bộ chạy nhập/xuất sang `worker` nếu tải lớn.
- Giải lối tắt Google (shortcut) thành tệp đích; thùng rác Drive.
- Giới hạn số lối tắt hoặc số lượt xem theo gói (đưa vào danh mục hạn mức) nếu cần thương mại hoá.
