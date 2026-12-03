# Ghi chú của app trợ lý gửi phía server

Hợp đồng gốc: `docs/desktop-assistant.md`. File này liệt kê chỗ app đã **giả định** hoặc cần server **bổ sung/chỉnh**; không sửa hợp đồng.

## Cần server làm đúng (app dựa vào)

1. **Từ chối khoá thiết bị trên socket.** App coi khoá là bị gỡ (xoá khoá + danh sách, không nối lại) khi nhận một trong:
   - sự kiện `assistant.revoked` (có hoặc không có `reason`), hoặc
   - gói `CONNECT_ERROR` (`44{"message":"unauthorized","data":{"code":"invalid_token"}}`: `message` hoặc `data.code` chứa `unauthorized`, `invalid_token`, `token` hay `forbidden`).

   Nếu server chỉ đóng kết nối khi khoá sai (kiểu `client.disconnect(true)` trong `handleConnection`), app **không** biết đó là lỗi xác thực hay lỗi tạm thời, nên gọi thêm `GET /api/realtime/v1/desktop/notices?limit=1` với khoá đó: **401/403 thì mới coi là bị gỡ**; lỗi khác thì nối lại bình thường. Vì vậy endpoint này PHẢI trả 401 (hoặc 403) khi khoá sai/đã thu hồi.
2. **`after` là id của thông báo cuối cùng app nhận được, theo đúng thứ tự của hộp thư server** (thứ tự giao `items`: cũ → mới). Cả thông báo realtime lẫn trang bù phải cùng thứ tự id, nếu không app bù thiếu hoặc lặp (lặp thì app khử trùng theo `id`). Mục bỏ lỡ app luôn coi `alert = false` dù server gửi gì.
3. **`GET /api/realtime/v1/desktop/notices` phải được gateway chuyển tới realtime-api** (hiện web chỉ rewrite `/api/*` sang `api`): kiểm đường chuyển của `/api/realtime/*`.
4. **Trang `/account/desktop-assistant?code=<userCode>` phải xử lý tham số `code`** (luồng 1a: app mở thẳng địa chỉ này).
5. `deviceToken` trả **một lần**; app lưu vào Credential Manager và không bao giờ ghi vào tệp, nhật ký hay thông báo lỗi.
6. Hạn mức: app tối đa **1 kết nối websocket** mỗi máy; nối lại 1s…60s có độ lệch ngẫu nhiên.

## Tải dần khi cuộn (mục 3 và 4 của hợp đồng)

- Mỗi mục có "cửa sổ" hiển thị, mặc định 30 mục mới nhất; `{"cmd":"more","category":...}` nới thêm 30. Máy hết mục mà server có thể còn thì app gọi
  `GET …/notices?before=<id mục cũ nhất của mục đó trên máy>&category=<mục>&limit=30` (Bearer) và hợp kết quả vào kho (khử trùng theo `id`).
- Server **phải** trả `{ items (cũ → mới), hasMore }` cho đúng `category`; mốc `before` không còn thì rỗng + `hasMore:false`. 401/403 → app coi như bị gỡ; lỗi
  khác → app giữ nguyên dữ liệu và thử lại ở lần cuộn sau.
- "Server có thể còn": lần hỏi gần nhất báo `hasMore`; chưa hỏi lần nào thì coi là CÓ THỂ còn chỉ khi kho máy đã đạt trần ghi đĩa (200 mục của mục đó). Kho máy < 200
  mục mà chưa hỏi server thì coi như hết (app không hỏi). Bộ nhớ giữ tối đa 1000 mục mỗi mục thông báo, tệp trên đĩa luôn cắt còn 200 mục mới nhất.
- Ảnh chụp trạng thái cho giao diện: `categories[i] = { id, label, unread, alert, items, hasMore, loadingMore }`; `items` chỉ gồm cửa sổ (mới → cũ); `unread` tính trên toàn kho.
- Mục mới (live hoặc bù) chen vào đầu và cửa sổ tăng 1. Đóng cửa sổ danh sách thì mọi cửa sổ về 30.

## Hợp đồng còn thiếu (đề xuất)

- **Máy tự gỡ liên kết** (menu khay/ cửa sổ danh sách "Gỡ liên kết"): hợp đồng chỉ có `DELETE /devices/:id` bằng cookie của người dùng. App hiện **chỉ xoá khoá và dữ liệu cục bộ**; máy vẫn nằm trong danh sách "máy đã liên kết" trên web tới khi người dùng gỡ ở đó, và khoá còn hiệu lực phía server. Đề xuất: `DELETE /api/auth/v1/desktop/devices/self` với `Authorization: Bearer <deviceToken>` (204). Khi có endpoint này app gọi nó (cố gắng tốt nhất, lỗi mạng không chặn việc gỡ).
- Phiên bản app tối thiểu / buộc cập nhật: chưa có; app gửi `appVersion` khi liên kết và khi kết nối.

## Việc app đã làm theo hợp đồng mới

- `verifyPath` (đường dẫn tương đối) được ghép với `ERP_ASSISTANT_BASE_URL`; vẫn nhận `verifyUrl` cũ **nếu cùng địa chỉ ERP**; giá trị lạ thì tự dựng `/account/desktop-assistant?code=<userCode>`.
- `link-requests/token` gửi kèm `deviceName` (`COMPUTERNAME`), `appVersion`, `os` = `windows`.
- `svnerp-assistant://link?code=<deviceCode>`: chỉ host `link` + đúng một tham số `code` (16–512 ký tự `[A-Za-z0-9_-]`); mọi thứ khác bị bỏ qua.
- Tự cài đặt, một bản duy nhất, gỡ cài đặt: xem mã `src/install.rs` (quyết định, có test) và `src/platform/installer.rs`.

## Chưa kiểm được vì thiếu Windows thật (người dùng thử giúp)

1. **Bấm thông báo từ Trung tâm thông báo** (sau khi banner trôi đi): Windows có thể gọi app lên như bản chạy mới (app chuyển cho bản đang chạy và mở cửa sổ danh sách) thay vì chạy trình xử lý của thông báo. Bấm khi còn banner thì mở đúng link.
2. **Tự cài**: chạy `erp-assistant.exe` tải về → có tự chép vào `%LOCALAPPDATA%\SVN ERP Assistant\`, tạo lối tắt "SVN ERP Assistant" trong Start Menu, và chạy bản đã cài.
3. **`svnerp-assistant://link?code=...`** bấm từ trình duyệt (Chrome/Edge hỏi "Mở SVN ERP Assistant?"): có chạy bản đã cài và liên kết không.
4. **Cửa sổ danh sách (WebView2)**: mở từ khay (bấm trái), chữ tiếng Việt, bấm mục thì mở đúng trang. Máy thiếu WebView2 thì app mở `/dashboard` trên web.
5. **Credential Manager**: sau khi liên kết, mục "SVN ERP Assistant" xuất hiện trong *Credential Manager → Windows Credentials*; sau "Gỡ liên kết"/"Gỡ cài đặt" thì mất.
6. **Một bản duy nhất**: chạy `erp-assistant.exe` lần hai (hoặc bấm đường dẫn `svnerp-assistant://`) → bản đầu đưa cửa sổ danh sách lên, bản hai thoát, không có cửa sổ console chớp.
7. **Gỡ cài đặt…** (menu khay): xoá lối tắt, tự chạy, khoá đăng ký, thư mục dữ liệu và mục Credential Manager.
8. Kích thước thật của `.exe` (phần lõi mạng + TLS đo được ≈ 1,7 MB trên Linux; ước tính tổng 3,5–4,5 MB).
