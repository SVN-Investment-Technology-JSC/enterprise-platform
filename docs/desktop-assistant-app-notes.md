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

## Cài tự động bằng tệp tải từ web (mã nằm trong tên tệp)

**Cờ dòng lệnh** (không phân biệt hoa/thường): `--link-code <mã>` hoặc `--link-code=<mã>` (hoặc `svnerp-assistant://link?code=<mã>`), `--install`,
`--silent`, `--first-run`, `--background`, `--show`. Mã: 16–512 ký tự `A-Z a-z 0-9 _ -`; sai dạng thì bỏ (chạy thường: không làm gì; có `--install`
hoặc `--silent`: thoát mã 2).

**Người dùng chạy `SVN-ERP-Assistant-<mã>.exe` vừa tải (không phải bấm thêm):**
1. App đọc tên tệp của chính nó (`SVN-ERP-Assistant-([A-Za-z0-9_-]{20,200})`; chịu được ` (1)`, `(2)`, `.EXE`, đường dẫn đầy đủ; quá dài/quá ngắn/ký tự lạ dính liền thì
   bỏ, không cắt bớt). Mã trên dòng lệnh được ưu tiên hơn mã trong tên tệp.
2. Quyết định: chưa cài → **cài**; đã cài và tệp này **mới hơn** (so `major.minor.patch` với tệp `version.txt` cạnh bản đã cài; chưa có đánh dấu thì coi là cũ) → **cập nhật**
   (ghi đè qua tệp tạm + đổi tên, giữ nguyên dữ liệu, bản đang chạy được yêu cầu thoát trước); đã cài và không cũ hơn → **không ghi đè**, chỉ chạy bản đã cài.
3. Chạy bản đã cài với `[--first-run] [--silent --background] --link-code <mã>` (không mã và không im lặng thì `--first-run` khi vừa cài, `--show` khi chỉ chạy lại).
   Bản cài đổi mã lấy khoá thiết bị ngay (yêu cầu đã duyệt sẵn), không cần xác nhận thêm, rồi hiện đúng **một** thông báo "Trợ lý SVN ERP đã sẵn sàng".
4. Đã cài và đã liên kết mà chạy lại tệp mới tải **có mã**: app thay khoá cũ bằng khoá của tài khoản trong mã và **xoá danh sách của tài khoản cũ**.
5. Không có mã trong tên: tự cài rồi mở luồng liên kết bằng mã (mục 1a của hợp đồng), như trước.

**Triển khai hàng loạt:** `erp-assistant.exe --install --silent [--link-code <mã>]`: không cửa sổ, không toast (kể cả "đã sẵn sàng"), không hộp thoại. Mã thoát:
`0` xong · `2` tham số sai · `3` không có thư mục dữ liệu người dùng · `4` không chép được tệp · `5` không ghi đè được bản cũ (bản cũ giữ nguyên) · `6` không đăng ký được ·
`7` không chạy được bản đã cài. `0` nghĩa là **đã cài và đã chạy app**; việc đổi mã lấy khoá diễn ra ngay sau đó trong app và không báo ngược về tiến trình cài.
Script: `desktop/assistant/deploy/Install-SvnErpAssistant.ps1 -ExePath <đường dẫn> [-LinkCode <mã>] [-LogPath <tệp>]` (mã thoát riêng 10–13 cho lỗi của script). Cài theo
người dùng, không cần quyền admin; phải chạy trong phiên của chính người dùng (GPO logon script, Intune "logged on credentials").

**Mã không bao giờ vào nhật ký, màn hình hay tệp dữ liệu:** mã nằm trong `Secret` (ghi đè bằng 0 khi giải phóng, `Debug` in `Secret(***)`); mảng tham số của tiến trình được ghi
đè sau khi dùng; tệp chuyển tiếp giữa hai bản chạy được ghi đè rồi mới xoá. Có test kiểm nhật ký và tệp dữ liệu không chứa mã/khoá. Giới hạn: dòng lệnh của tiến trình cài
đặt (và của bản đã cài lúc khởi động) tồn tại ngắn trong hệ điều hành; mã sống 15 phút và dùng một lần.

**Không tạo máy trùng (server đã làm, app đã nối):** `POST /link-requests/token` tự gỡ khoá cũ của chính người đó có cùng `deviceName`.
App thêm `DELETE /api/auth/v1/desktop/devices/self` (Bearer khoá cũ, thời gian chờ 5 giây, chạy nền, không chặn giao diện) ở ba chỗ:
(1) "Gỡ liên kết máy này" (`Command::Unlink`) gọi trước khi xoá khoá cục bộ; (2) liên kết lại bằng mã duyệt sẵn (`LinkWithCode`) khi đang có khoá: gọi bằng khoá cũ
rồi mới thay (kể cả khi mã thuộc tài khoản khác); (3) liên kết lại bằng luồng xin mã khi còn khoá cũ: gọi bằng khoá cũ sau khi lưu khoá mới. Lỗi mạng/401/5xx/quá giờ chỉ ghi nhật ký
(không có khoá) và vẫn xoá cục bộ ngay. Máy bị server gỡ (`assistant.revoked`, 401) thì không gọi lại. Thoát app ngay sau khi gỡ có thể làm mất cuộc gọi nền này; khoá cũ khi đó còn hiệu lực
trên server tới khi người dùng gỡ máy ở web (hoặc bị dồn khi vượt 5 máy).

**Giới hạn đã biết:** khi triển khai im lặng mà đã có một bản app đang chạy (cùng phiên đăng nhập), mã được chuyển cho bản đang chạy qua tệp chuyển tiếp và có thể hiện
thông báo "đã sẵn sàng" một lần (cờ im lặng không đi theo bản chuyển tiếp). Chạy tại lúc đăng nhập (chưa có bản nào chạy) thì im lặng đúng như mong đợi.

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
2. **Tự cài**: chạy `erp-assistant.exe` tải về → có tự chép vào `%LOCALAPPDATA%\SVN ERP Assistant\`, tạo lối tắt "SVN ERP Assistant" trong Start Menu, và chạy bản đã cài. **Tệp `SVN-ERP-Assistant-<mã>.exe` (cả bản có ` (1)` trong tên): app tự liên kết, không hỏi gì thêm, hiện đúng một thông báo "đã sẵn sàng".**
3. **`svnerp-assistant://link?code=...`** bấm từ trình duyệt (Chrome/Edge hỏi "Mở SVN ERP Assistant?"): có chạy bản đã cài và liên kết không.
4. **Cửa sổ danh sách (WebView2)**: mở từ khay (bấm trái), chữ tiếng Việt, bấm mục thì mở đúng trang. Máy thiếu WebView2 thì app mở `/dashboard` trên web.
5. **Credential Manager**: sau khi liên kết, mục "SVN ERP Assistant" xuất hiện trong *Credential Manager → Windows Credentials*; sau "Gỡ liên kết"/"Gỡ cài đặt" thì mất.
6. **Một bản duy nhất**: chạy `erp-assistant.exe` lần hai (hoặc bấm đường dẫn `svnerp-assistant://`) → bản đầu đưa cửa sổ danh sách lên, bản hai thoát, không có cửa sổ console chớp.
7. **Gỡ cài đặt…** (menu khay): xoá lối tắt, tự chạy, khoá đăng ký, thư mục dữ liệu và mục Credential Manager.
8. Kích thước thật của `.exe` (phần lõi mạng + TLS đo được ≈ 1,7 MB trên Linux; ước tính tổng 3,5–4,5 MB).

## Chưa kiểm được trên Windows thật (cài tự động)

1. Tên tệp thật do Chrome/Edge lưu (có ` (1)` khi trùng) → app có tách đúng mã và liên kết ngay không.
2. Chạy lại tệp mới tải khi bản cũ **đang chạy**: có thoát bản cũ, ghi đè, giữ nguyên danh sách và cài đặt; chạy tệp **cũ hơn/bằng** phiên bản: không ghi đè, chỉ đưa cửa sổ lên.
3. `erp-assistant.exe --install --silent` (và có `--link-code <mã>`): không chớp cửa sổ/toast, mã thoát 0; thử một lỗi (vd thư mục cài chỉ đọc) để xem mã thoát khác 0.
4. Script `Install-SvnErpAssistant.ps1` (chưa chạy được ở đây: máy dựng không có PowerShell) từ GPO/Intune trong phiên người dùng.
5. Mã liên kết không xuất hiện trong `assistant.log` (kiểm bằng mắt sau một lần cài thật) và không còn tệp `forward.txt`.

8. Gỡ liên kết thật (bấm "Gỡ liên kết máy này" rồi vào trang quản lý máy của web để xác nhận máy đã biến mất); liên kết lại sang tài khoản khác không để lại máy cũ.
