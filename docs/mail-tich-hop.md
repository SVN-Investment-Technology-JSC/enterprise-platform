# Mail tích hợp (webmail IMAP/SMTP)

Ứng dụng lõi **Mail** (`/mail`, như Lịch biểu và Báo cáo): nhân viên đọc và gửi thư công ty ngay trong ERP, nối hộp thư của nhà cung cấp
mail hosting đang dùng (ví dụ PA Vietnam) qua IMAP/SMTP. ERP **không** là máy chủ mail và **không lưu thư**.

## Kiến trúc

| Lớp | Nơi | Ghi chú |
|---|---|---|
| Hợp đồng | `packages/contracts/mail` | kiểu, luật dùng chung web/mobile (gợi ý `mail.{tên miền}`, kiểm địa chỉ, khung iframe CSP, danh mục màu, gom hội thoại) |
| Server | `packages/platform/mail` | NestJS `/api/platform/v1/mail`, chạy trong `apps/api` (cùng `TenantCoreAccess` như Lịch) |
| Quét thư mới | `packages/platform/mail/src/watcher.ts` | gọi từ `apps/worker` (`processMailJobs`), chạy nền, 120 giây một lượt |
| Giao diện | `packages/features/mail`, trang `apps/web/src/app/(tenant)/mail` | 3 cột kiểu Outlook, 1 cột trên điện thoại |
| Dữ liệu | migration core **0057** `0057-mail-tich-hop.sql` (đã áp ở savina, KHÔNG sửa) và **0058** `0058-mail-mo-rong.sql` (chưa áp) | 0057: `mail_server_settings` (1 dòng/tenant), `mail_accounts` (N dòng/người). 0058: chữ ký, mẫu thư, luật, trả lời tự động, nhóm người nhận, thư hẹn giờ (+ tệp), liên kết nghiệp vụ. Tenant mới chạy tới 0057 vẫn dùng được Mail cơ bản và nhận báo thư mới; các tính năng mở rộng báo chưa sẵn sàng (có test) |

Thư viện: `imapflow` 1.7.8 (MIT), `mailparser` 3.15.5 (MIT), `nodemailer` 10.6.7 (MIT-0), `sanitize-html` (MIT, đã dùng ở Tài chính), Tiptap (MIT, đã dùng ở Tài chính).
Không dùng `packages/adapters/mail`: gói đó gửi **thư hệ thống** bằng SMTP cấu hình qua biến môi trường (một cấu hình chung, không đính kèm); Mail gửi
**bằng SMTP của chính hộp thư người dùng** (đúng SPF/DKIM của nhà cung cấp) và không bao giờ đi qua SMTP thông báo của hệ thống.

### Mô hình cấu hình
1. **Cấu hình chung của tenant** (người có `mail.settings`, nút "Cấu hình máy chủ" trong Mail): bật/tắt Mail, tên miền email, máy chủ IMAP
   (host, cổng, SSL/TLS hay STARTTLS), máy chủ SMTP, mẫu tên đăng nhập (email đầy đủ hay phần trước `@`), tên máy chủ trong chứng chỉ (SNI),
   "Bỏ qua kiểm tra chứng chỉ" (mặc định tắt, có cảnh báo), tệp đính kèm tối đa mỗi thư, số hộp thư tối đa mỗi người, cho phép máy chủ riêng cho
   từng hộp thư, lưu bản sao thư đã gửi. Nút **Kiểm tra kết nối** thử bắt tay TLS và lời chào của IMAP/SMTP **không cần mật khẩu**.
   Máy chủ gợi ý `mail.{tên miền}` với IMAP 993/SSL, SMTP 465/SSL chỉ là mặc định gợi ý, **chưa xác minh với PA**; quản trị sửa tự do.
2. **Người dùng**: lần đầu chỉ nhập email (điền sẵn nếu email ERP cùng tên miền, sửa được) và mật khẩu hộp thư rồi "Kiểm tra và lưu"
   (đăng nhập thử đúng một lần IMAP + SMTP). Thêm tối đa N hộp thư; mỗi hộp có tên hiển thị, màu, chữ ký, mặc định gửi từ, thứ tự, bật/tắt
   báo thư mới; đổi mật khẩu và ngắt kết nối từng hộp trong Cài đặt Mail. Máy chủ riêng chỉ hiện khi quản trị cho phép.
3. Công ty không dùng mail hosting: tenant không cấu hình gì; người dùng mở Mail chỉ thấy thông báo ngắn "Công ty chưa cấu hình máy chủ Mail"
   (quản trị thấy nút cấu hình).

### Quyền (cấu hình ở web, không gán sẵn bằng migration)
- `mail.use` "Dùng Mail: nối hộp thư công ty của mình, đọc và gửi thư" (nhóm Mail).
- `mail.settings` "Cấu hình máy chủ Mail của công ty" (đã gồm `mail.use`; **không** đọc được thư người khác).
- Gói chọn nhanh: "Mail: người dùng", "Mail: quản trị máy chủ". Quản trị tenant có cả hai.

### Bảo mật
- Mật khẩu hộp thư mã hoá **AES-256-GCM**, khoá con HKDF từ biến môi trường **`MAIL_SECRET_KEY`** (≥ 32 ký tự, riêng của Mail, không dùng chung khoá
  kho NAS); bản mã gắn với mã hộp thư (AAD) nên chép sang dòng khác không giải mã được. Không có API nào trả mật khẩu; quản trị không đọc được thư hay mật khẩu.
  Chưa đặt khoá thì Mail báo "chưa sẵn sàng" (không vỡ chức năng khác). **Khoá phải đặt cho cả `api` và `worker`** (worker cần để quét thư mới).
- Chống SSRF: máy chủ mail bị chặn nếu phân giải vào mạng riêng/loopback/link-local/CGNAT; kết nối thẳng vào IP đã kiểm (chống DNS đổi đáp án), chứng chỉ vẫn
  kiểm theo tên máy chủ. Máy nội bộ (dev, mail nội bộ) mở bằng `MAIL_ALLOWED_HOSTS` (tên, `*.đuôi`, IP, CIDR).
- Kiểm tra chứng chỉ TLS **bật mặc định**; lỗi chứng chỉ báo bằng tiếng Việt kèm tên có trong chứng chỉ và hướng dẫn nhập "Tên máy chủ trong chứng chỉ".
  STARTTLS là bắt buộc (không tự hạ xuống không mã hoá).
- Nội dung thư: HTML làm sạch ở máy chủ (`sanitize-html`: bỏ script, form, iframe, sự kiện, `url()` trong CSS; liên kết chỉ http/https/mailto/tel, mở tab mới
  `noopener`), **ảnh từ bên ngoài bị chặn mặc định** (chống pixel theo dõi, có nút "Hiện ảnh"), hiển thị trong **iframe sandbox không script** với CSP
  `default-src 'none'`. Tệp đính kèm luôn tải xuống dạng nhị phân (SVG/HTML không mở trực tiếp), `nosniff`.
- Mật khẩu sai trả **422** (không phải 401, để trình duyệt không hiểu là hết phiên ERP); hộp thư chuyển `auth_failed` và **dừng mọi lần tự thử lại** cho tới khi
  người dùng nhập lại mật khẩu (tránh bị hosting khoá tài khoản). Lỗi mạng nghỉ luỹ thừa 5 giây → 2 phút.
- Chống spam: tối đa 50 người nhận mỗi thư, 60 thư/giờ/người (`MAIL_SEND_PER_HOUR`), tệp đính kèm ≤ cấu hình (tối đa 50 MB), tên tệp/tiêu đề được làm sạch chống chèn header.

### Kết nối IMAP và hiệu năng
- **Mỗi hộp thư một kết nối IMAP**, dùng chung cho mọi yêu cầu (xếp hàng), đóng sau 60 giây nhàn rỗi; mỗi người tối đa **3 kết nối đồng thời** (vượt thì đóng kết nối dùng lâu nhất).
- Trình duyệt thăm dò thư mới mỗi 60 giây (chỉ khi trang đang mở, hộp thư đang xem); hộp thư khác 5 phút một lần (huy hiệu). Worker quét nền (IMAP ngắn, chỉ xem UIDNEXT/chưa đọc) chỉ với
  hộp thư người dùng Mail trong 3 ngày qua mà **không đang mở Mail**, mỗi 120 giây (`MAIL_WATCH_INTERVAL_SECONDS`, 0 = tắt), tối đa 20 hộp/tenant/lượt.
- Danh sách thư lấy trực tiếp từ IMAP: không lọc thì phân trang theo số thứ tự (nhanh với hộp thư lớn); lọc/tìm thì SEARCH rồi cắt trang. Thư > 6 MB chỉ tải phần văn bản.
- Báo thư mới: worker ghi `core.mail.received` vào outbox (cùng giao dịch với việc nhớ mốc đã báo; nhiều worker không báo trùng) → notification-worker → chuông, thông báo đẩy, trợ lý desktop
  theo đường thông báo chung. Deep link `/mail?account=<id>&uid=<uid>`.

## API (hợp đồng chung cho web và mobile; `/api/platform/v1/mail`, cookie hoặc Bearer, ghi cần CSRF trừ Bearer)

Lỗi: `{ statusCode, code, message }`, `message` là tiếng Việt. Mã: `MAIL_NOT_READY` 503, `MAIL_NO_ACCOUNT` 409/404, `MAIL_AUTH_FAILED` 422, `MAIL_SERVER_UNREACHABLE`/`MAIL_CERTIFICATE`/`MAIL_TLS_MISMATCH`/`MAIL_SERVER_ERROR` 502,
`MAIL_BACKOFF` 503, `MAIL_INVALID` 400, `MAIL_NOT_FOUND` 404, `MAIL_TOO_MANY` 429, `MAIL_FORBIDDEN` 403. Mọi lời gọi thao tác nhận `account=<mã hộp thư>` (query) hoặc `accountId` (body); bỏ trống là hộp mặc định.

| Method | Đường dẫn | Mục đích |
|---|---|---|
| GET | `/status` | quyền, trạng thái sẵn sàng (`notReady`: schema/key/server/disabled), danh sách hộp thư, gợi ý email, giới hạn |
| GET/PUT | `/settings` | cấu hình máy chủ chung (`mail.settings`) |
| POST | `/settings/test` | kiểm tra kết nối không mật khẩu (IMAP, SMTP) |
| POST | `/accounts` | thêm hộp thư, hoặc sửa mật khẩu/đăng nhập khi body có `id`; thử đăng nhập một lần |
| PUT | `/accounts/:id` | tên, màu, chữ ký, mặc định, thông báo, thứ tự |
| DELETE | `/accounts/:id` | ngắt kết nối một hộp thư |
| GET | `/folders?account=` | thư mục (vai trò inbox/sent/drafts/trash/junk/archive/other, tổng, chưa đọc) |
| POST/PUT/DELETE | `/folders` | tạo, đổi tên, xoá thư mục tuỳ chỉnh |
| GET | `/poll?account=&folder=` | tổng, chưa đọc, uidNext (huy hiệu, phát hiện thư mới) |
| GET | `/messages?account=&folder=&filter=unread|starred|attachments&q=&scope=all|from|to|subject|body&since=&before=&page=&pageSize=` | danh sách |
| GET | `/messages/:uid?account=&folder=&images=1&peek=1` | đọc thư (HTML đã làm sạch, đính kèm); không `peek` thì đánh dấu đã đọc |
| GET | `/messages/:uid/attachments/:part`, `/messages/:uid/raw` | tải tệp đính kèm, tải `.eml` |
| POST | `/messages/flag` | `seen/unseen/flag/unflag` |
| POST | `/messages/category` | danh mục màu 1..6 (IMAP keyword `$label1..6`, dùng chung với Thunderbird) |
| POST | `/messages/move` | chuyển thư mục; không đích thì vào Thùng rác (xoá hẳn nếu đang ở Thùng rác) |
| POST | `/send`, `/drafts` | multipart: field `payload` (JSON `ComposeMailRequest`) + `files` |

Kiểu dữ liệu: `packages/contracts/mail/src/lib/mail-contracts.ts`.

## Triển khai (cấu hình cần nhập, chưa làm gì trên máy chủ)
1. Migration core 0057 đã áp ở savina; 0058 chưa áp ở đâu (chạy bằng migrator khi user duyệt).
2. Biến môi trường cho `api` **và** `worker`: `MAIL_SECRET_KEY` (≥ 32 ký tự, khoá mới riêng cho Mail), tuỳ chọn `MAIL_ALLOWED_HOSTS`, `MAIL_SEND_PER_HOUR`, `MAIL_WATCH_INTERVAL_SECONDS`.
3. Cấp `mail.use` cho vai trò/nhân viên và `mail.settings` cho quản trị ở Phân quyền (web).
4. Quản trị vào Mail → "Cấu hình máy chủ": tên miền, IMAP (host/cổng/bảo mật), SMTP, mẫu tên đăng nhập, (tuỳ chọn) tên máy chủ trong chứng chỉ, giới hạn → "Kiểm tra kết nối" → Lưu.
5. Mỗi người tự nhập mật khẩu hộp thư của mình lần đầu mở Mail.

## Thử với hộp thư thật (người dùng tự nhập mật khẩu)
Mở `/mail` bằng tài khoản có `mail.use`; quản trị cấu hình máy chủ trước. Nếu "Kiểm tra kết nối" báo lỗi chứng chỉ, đọc tên có trong chứng chỉ ở thông báo và nhập vào "Tên máy chủ trong chứng chỉ"; chỉ bật "Bỏ qua kiểm tra chứng chỉ" khi hết cách.
Thử đủ vòng: nối hộp thư → xem thư mục → mở thư → gửi cho chính mình (kiểm thư ở Đã gửi, nếu thấy **hai bản** thì tắt "Lưu bản sao thư đã gửi" vì hosting đã tự lưu) → trả lời, chuyển tiếp → đính kèm → tìm kiếm tiếng Việt có dấu.

### Test tự động với máy chủ giả
```bash
docker run -d --name erp-mail-greenmail --memory 512m -p 127.0.0.1:23465:3465 -p 127.0.0.1:23993:3993 \
  -e GREENMAIL_OPTS='-Dgreenmail.setup.test.smtps -Dgreenmail.setup.test.imaps -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=alice:alice-pass@erp.test,bob:bob-pass@erp.test,admin:admin-pass@erp.test' \
  greenmail/standalone:2.1.3
MAIL_TEST_HOST=127.0.0.1 MAIL_TEST_IMAP_PORT=23993 MAIL_TEST_SMTP_PORT=23465 \
  pnpm nx test platform-mail --maxWorkers=2     # chạy cả hai spec tích hợp; không đặt biến thì bỏ qua
docker rm -f erp-mail-greenmail
```
(Tài khoản/mật khẩu trong lệnh là dữ liệu giả của GreenMail.) Nếu jest dùng `node_modules` ngoài `.pnpm`, thêm `--transformIgnorePatterns` như trong cấu hình.

## Giao diện web (bố cục, phân trang, menu, phím tắt)
- **Một khung hình**: khung Mail cao đúng phần còn lại của cửa sổ dưới thanh của shell (đo thật, trừ phần đệm của vùng cuộn chứa nó) và **khoá vùng cuộn ngoài** suốt thời gian màn Mail mở; chỉ danh sách thư, nội dung thư và cây thư mục cuộn (thanh cuộn mảnh, chỉ hiện khi rê chuột, không bao giờ cuộn ngang). Thanh lệnh, thanh lọc, thanh phân trang, đầu thư cố định.
- **Bố cục theo bề rộng thật của khung** (không theo cửa sổ): `>=1100` ba cột (thư mục | danh sách | khung đọc) có thanh kéo đổi độ rộng, lưu theo trình duyệt, bấm đúp để đặt lại; `900-1099` khung đọc nằm dưới danh sách; `600-899` thư mục thành ngăn kéo, khung đọc dưới danh sách, chỉ hiện khi chọn thư; `<600` một cột, mở thư thì có nút "Danh sách thư".
- **Thanh lệnh** tự thu theo bề rộng (nhãn không xuống dòng): đủ nhãn, rồi nút phụ chỉ icon, rồi nút phụ vào menu "...". Chỉ giữ thao tác trên thư đang chọn (Thư mới, Xoá, Lưu trữ, Di chuyển, Thư rác, Đã đọc, Cờ, Ghim, Danh mục, Bước nhanh). Trả lời / Trả lời tất cả / Chuyển tiếp là 3 icon ở đầu thư trong khung đọc; In, Tải .eml, Gắn vào hồ sơ, Chặn người gửi, Tìm trong thư nằm trong menu "..." của đầu thư (không lặp ở hai nơi).
- **Phân trang đầy đủ** (thư mục, tìm kiếm, bộ lọc, "Tất cả hộp thư đến"): Trước/Sau, "51-100 / 1.234", bấm vào để nhảy tới trang, 25/50/100 thư mỗi trang. Tổng lấy từ IMAP (EXISTS hoặc kết quả SEARCH); "~" khi chỉ là ước lượng (lọc "có đính kèm" chỉ xét 500 thư mới nhất). "Tất cả hộp thư đến" gộp đúng thứ tự thời gian: mỗi hộp tải đủ `trang x cỡ trang` thư mới nhất rồi cắt trang gộp (trang càng sâu càng tốn). Mỗi chế độ xem nhớ trang đang đứng. Tổng chưa có bộ nhớ đệm riêng (mỗi lần mở trang đọc lại từ phiên IMAP đang giữ).
- **Menu chuột phải / nhấn giữ (cảm ứng)**: trên thư (Trả lời..., Danh mục và Di chuyển có menu con, Chặn người gửi, Tạo luật từ thư này, Gắn vào khách hàng/công việc, In, Tải .eml, Mở trong cửa sổ mới, "Không phải thư rác" khi đang ở Thư rác; áp cho mọi thư đang chọn), trên thư mục (Đánh dấu tất cả đã đọc, Thư mục mới, Đổi tên, Xoá, Làm trống Thùng rác/Thư rác, Thuộc tính), trên hộp thư (Làm mới, Cài đặt, Ngắt kết nối), trên người gửi/nhận (Sao chép địa chỉ, Soạn thư mới, Chặn) và trên khoảng trống danh sách. Có phím tắt ở bên phải mục, mũi tên/Enter/Esc, lật vị trí khi sát mép. **Chưa có**: "Thêm vào danh bạ" (chưa có danh bạ ERP gắn với Mail), "Sắp xếp" (máy chủ trả theo UID giảm dần), "Thu gọn/Mở rộng" cho thư mục cha.
- **Thao tác nhanh trên dòng thư** (rê chuột hoặc dòng đang chọn thay cho ngày giờ): Xoá, Lưu trữ, Cờ, Đã đọc/chưa đọc, Ghim; chọn tối đa 4 ở Cài đặt Mail -> Giao diện. **Bước nhanh** (mức tối thiểu): tối đa 8 bước, mỗi bước tối đa 6 thao tác (chuyển thư mục, lưu trữ, xoá, gắn danh mục, gắn cờ, đã đọc, chuyển tiếp cho người định sẵn). Lưu theo trình duyệt (không đồng bộ giữa máy); chuyển/lưu trữ/xoá chạy sau cùng; chuyển tiếp chỉ mở sẵn thư để bấm Gửi.
- **Phím tắt** (phím `?` hiện bảng): Ctrl+N/N thư mới, Ctrl+R/R trả lời, Ctrl+Shift+R/Shift+R trả lời tất cả, Ctrl+F chuyển tiếp, Delete/Backspace xoá, E lưu trữ, Q đã đọc, U chưa đọc, Insert/F/S cờ, mũi tên/J/K đổi thư, Ctrl+A chọn cả trang, `/` tìm.
- **Soạn thư**: cửa sổ nổi nằm trong một dock ở đáy, chừa chỗ cho nút chat nổi của shell (cửa sổ toàn khung/màn hẹp thì nằm trên nút chat), nhiều cửa sổ xếp cạnh nhau, thu nhỏ/phóng to; `<640px` toàn màn hình. Không dùng `autofocus` của Tiptap (nó cuộn trang): focus với `scrollIntoView: false`. Trả lời: con trỏ ở đầu thân trống, phần trích dẫn thư gốc thu gọn sau nút "..." (xem trong khung an toàn, có thể bỏ), ghép vào cuối khi gửi/lưu nháp. Dải dưới: Gửi, Hẹn giờ, Đính kèm, Chữ ký, Mẫu, Họp, Ưu tiên (icon cờ có menu), Xác nhận đã đọc (icon), Lưu nháp, Bỏ. **Chưa có**: kéo cửa sổ soạn tới vị trí khác.
- **Tên thư mục** hiển thị tiếng Việt theo SPECIAL-USE rồi theo tên quen dùng (Drafts, Sent Items, Deleted Items, Junk E-mail, Spam, Archive...): Thư nháp, Đã gửi, Lưu trữ, Thư rác, Thùng rác. Mỗi vai trò chỉ một thư mục chính (ưu tiên có SPECIAL-USE); thư mục trùng vai trò và thư mục tự tạo giữ tên gốc.

## Danh bạ, thư mục do người dùng đặt và luật nhanh
**Migration `0059-mail-thong-bao.sql`** (idempotent, đăng ký trong `tenant-migrations.ts`, **chưa áp**; 0058 đã áp và không sửa): cột `mail_accounts.notify_mode`, bảng `mail_contacts` (danh bạ cá nhân, cách ly theo `user_id`) và `mail_folder_meta` (màu, yêu thích thư mục). Tenant mới tới 0058 vẫn chạy: các API phần này trả `MAIL_NOT_READY` êm, giao diện bỏ qua (không có Yêu thích/màu, Danh bạ báo chưa sẵn sàng).
- **Danh bạ ("Người")**: nút Danh bạ ở thanh lệnh. Tab Người (tìm kiếm, thẻ: tên, nhiều email, nhiều điện thoại, công ty, chức vụ, ghi chú; từ thẻ bấm "Soạn thư" hoặc "Thư gần đây" = tìm mọi thư của người đó) và tab Nhóm (danh sách phân phối: gõ tên nhóm khi soạn là điền cả nhóm). Nhập/xuất **CSV** (nhận cả tiêu đề tiếng Việt, Outlook, Google; dấu phẩy hoặc chấm phẩy; xuất UTF-8 có BOM) và **vCard .vcf** (xuất 3.0, đọc 2.1/3.0/4.0); đọc tệp ở trình duyệt rồi `POST /contacts/import` (tối đa 2000/lần; trùng địa chỉ chính thì gộp, dữ liệu đã có được giữ). "Thêm vào danh bạ": menu chuột phải thư và menu chuột phải người gửi/nhận trong khung đọc. API: `GET/PUT /contacts`, `DELETE /contacts/:id`, `POST /contacts/import`.
- **Gợi ý khi soạn thư** (`GET /suggest`, mỗi gợi ý ghi nguồn nhỏ): nhóm cá nhân, người đã gửi thư tới (Đã gửi, nhớ 10 phút), danh bạ cá nhân, nhân sự ERP (`core_schema.users` đang hoạt động: **không có quyền xem danh bạ nhân sự riêng, mọi người dùng Mail đều thấy tên và email đồng nghiệp**, giống chat), khách hàng/liên hệ CRM (`crm_schema.customer_contacts`, `customers.email`; chỉ khi người dùng có `crm.read`; tenant không bật CRM thì bỏ qua).
- **Thư mục**: tạo ngay ở cây trái (nút "+"), thư mục con (chuột phải -> Thư mục mới), hoặc khi chuyển thư (menu Di chuyển -> "Thư mục mới..." tạo thật trên máy chủ rồi chuyển luôn). imapflow tự mã hoá tên thư mục theo **UTF-7 sửa đổi** của IMAP, tự thêm tiền tố namespace và dùng dấu phân cách của máy chủ (test GreenMail: tạo/chuyển/đổi tên/xoá "Khách hàng" và "Khách hàng.Hà Nội"; **chưa thử PA Vietnam thật**). Đổi tên, xoá, **Yêu thích** (ghim lên đầu cây), **màu** thư mục (6 màu; chưa có icon riêng), số chưa đọc từng thư mục, kéo thả nhiều thư vào thư mục.
- **Luật nhanh một bước**: chuột phải thư -> "Tạo luật từ thư này" hoặc nút Luật ở thanh lệnh: "Luôn chuyển thư từ người gửi / miền / có chủ đề này vào thư mục..." Hộp thoại dạng câu ("Khi thư [từ người gửi] [..] thì chuyển vào [thư mục / thư mục mới] [gắn danh mục] [đã đọc] [cờ]"), xem trước số thư khớp ở thư mục đang xem, tuỳ chọn "Áp dụng cho thư hiện có" (chạy luật trên tối đa 500 thư mới nhất của thư mục). Gợi ý "Chuyển các thư tương tự vào thư mục này?" sau khi chuyển tay 2 thư cùng người gửi vào cùng thư mục (đếm theo trình duyệt, tắt ở Cài đặt Mail -> Giao diện). Danh sách luật (Cài đặt Mail -> Luật): bật/tắt, lên/xuống (`PUT /accounts/:id/rules/order`), sửa, xoá, chạy trên thư hiện có. Danh mục màu dùng song song với thư mục.
- **Luật chạy phía ERP, không phải trên máy chủ mail**: áp cho thư mới (a) khi worker quét hộp thư người không mở Mail và (b) khi người dùng đang mở Mail: mỗi lần thăm dò thấy thư mới, trình duyệt gọi `POST /accounts/:id/rules/run` với `minUid` (chỉ thư mới, không đụng thư cũ). Đóng Mail thì chờ nhịp quét của worker (vài phút). **Chưa xác minh PA Vietnam có Sieve/ManageSieve không**, nên chưa đẩy luật lên máy chủ; nếu có thì đề xuất sau (luật trên máy chủ chạy ngay khi thư tới và không cần ERP).
- **Chưa có**: icon riêng cho thư mục (mới có màu), vCard/CSV xuất cả nhóm, điều kiện luật "gửi đến" riêng trong hộp thoại nhanh (có ở trình sửa luật đầy đủ), chia sẻ danh bạ giữa người dùng.

## Thông báo thư mới (bật/tắt, đồng bộ mọi nơi)
- Luồng: worker quét hộp thư của người dùng Mail gần đây (mà không đang mở Mail) -> `core.mail.received` -> chuông web, đẩy mobile, toast trợ lý, gộp tối đa một thông báo mỗi hộp mỗi 5 phút.
- **Công tắc tổng** = tuỳ chọn thông báo CHUNG của ERP (phân hệ `mail`, bảng `notification_schema.preferences`, lưu phía máy chủ theo người dùng, dùng chung web/mobile/trợ lý): Cài đặt Mail -> Thông báo, Cài đặt thông báo của ERP (nhóm Mail, có thể tắt riêng từng kênh) và mobile (Cài đặt Mail) cùng đọc/ghi một nơi, tắt một nơi là tắt mọi nơi. Mail ghi cả dòng "cả phân hệ" (`*`) và dòng loại `mail` để dòng riêng không thắng nhầm.
- **Máy chủ tôn trọng ngay từ nguồn**: `sweepMail` hỏi `notification_schema.preferences` (`mailNotificationsMuted`) trước khi phát; đang tắt thì không phát sự kiện nhưng vẫn dời mốc (bật lại không dồn thư cũ). Notification worker vẫn lọc theo tuỳ chọn như mọi phân hệ.
- **Theo từng hộp thư**: công tắc "Báo thư mới của hộp thư này" (`notify`, đã có) và **chế độ báo** `all` | `important` (migration `0059-mail-thong-bao.sql`, cột `mail_accounts.notify_mode`, API `GET/PUT /accounts/:id/notify`): `important` chỉ báo thư gắn cờ hoặc `Importance: high` / `X-Priority` 1-2 / `Priority: urgent`. Tenant chưa có 0059 vẫn chạy, mọi thư mới được báo như trước.
- **Chỉ Hộp thư đến, không báo thư đã vào Thư rác**: sẵn có vì worker chỉ xét thư CHƯA ĐỌC của Hộp thư đến sau khi luật đã chạy (thư bị luật chuyển vào Thư rác hoặc đánh dấu đã đọc không được báo); thư máy chủ mail tự xếp thẳng vào Thư rác không nằm ở Hộp thư đến nên không được báo.
- **Trợ lý**: công tắc toast "Thư mới (Mail)" theo máy (xem `docs/desktop-assistant.md`).
- **Chưa có**: chế độ "Không làm phiền" theo giờ (hệ thống thông báo chung chưa có mẫu để dùng chung; trợ lý chỉ có "Tạm dừng báo" theo máy).

## Giới hạn đã biết và việc chưa làm
Không làm giả những gì IMAP/SMTP không có:
- **Danh mục chuẩn Exchange, hộp thư dùng chung kiểu Exchange, đồng bộ lịch/danh bạ CalDAV/CardDAV**: IMAP không có; PA Vietnam có hỗ trợ CalDAV/CardDAV hay không **chưa xác minh**. Danh mục màu dùng IMAP keyword (`$label1..6`), tên danh mục cố định ở client.
- **Tab Ưu tiên/Khác**: xấp xỉ phía ERP (người mình từng gửi thư tới, thư gắn cờ/ghim/có danh mục/đã trả lời), không phải AI của Exchange.
- **Luật tự động, trả lời tự động vắng mặt, hẹn giờ gửi, chữ ký nhiều mẫu, mẫu thư, nhóm người nhận, ghim, xem trước, lời mời họp (iTIP), gắn thư vào nghiệp vụ**: đã làm (migration `0058-mail-mo-rong.sql`, chưa áp; tenant ở 0057 vẫn chạy, các tính năng này báo "chưa sẵn sàng" êm).
- **Chưa làm**: tạo công việc từ thư; gửi báo giá/hợp đồng đính PDF từ ERP; gợi ý người nhận từ khách hàng CRM; huy hiệu số thư chưa đọc trên tab icon của trợ lý desktop; thêm vào danh bạ; kéo cửa sổ soạn; bộ nhớ đệm tổng số thư.
- OAuth (Gmail/Microsoft 365), IMAP IDLE (đang thăm dò), hộp thư dùng chung, chống thư rác phía ERP: giai đoạn sau.
- Tìm kiếm trên máy chủ GreenMail không khớp chữ có dấu ngoài ASCII; máy chủ thật (Dovecot, Cyrus) thường hỗ trợ — cần thử với hosting thật.
- Lần đầu mở Mail ở tenant đã chạy migration nhưng chưa có `MAIL_SECRET_KEY` thì Mail báo chưa sẵn sàng.
- Test tích hợp dùng chung một GreenMail: chạy từng spec một và khởi động lại GreenMail giữa các lần (hai spec song song dùng chung hộp bob sẽ nhiễu nhau).

## Mobile (Flutter) và trợ lý desktop

**Mobile** (repo `erp-mobile`, nhánh `feat/mobile-mail`, `lib/features/mail`): dùng đúng các endpoint ở trên (không có API riêng cho mobile).
Màn: (1) nối hộp thư lần đầu (email + mật khẩu, "Kiểm tra và lưu"); (2) hộp thư: ngăn kéo theo từng hộp thư + "Tất cả hộp thư đến", danh sách nhóm theo ngày, tìm kiếm, lọc nhanh, vuốt xoá/lưu trữ, chọn nhiều (xoá, lưu trữ, đã đọc, cờ);
(3) đọc thư (HTML đã làm sạch dựng bằng widget gốc, không WebView, ảnh ngoài bị chặn, tải/chia sẻ đính kèm); (4) soạn thư (Gửi từ, To/Cc/Bcc, đính kèm, chữ ký, nháp tự lưu 30 giây, trả lời/trả lời tất cả/chuyển tiếp);
(5) cài đặt Mail cá nhân (chữ ký, thông báo từng hộp, mặc định, đổi mật khẩu, ngắt kết nối, thêm hộp thư). Cấu hình máy chủ chung chỉ ở web. Thông báo `core.mail.received` đi theo đường FCM chung và mở Mail; khi đang mở app thì thăm dò 60 giây.
Chưa có trên mobile: danh mục màu (API đã có), thư mục tuỳ chỉnh (tạo/đổi tên/xoá), hoàn tác gửi, tìm theo trường/ngày, mở thẳng đúng thư từ thông báo (hiện mở Mail), xem trước đính kèm trong app.

**Trợ lý desktop**: mở `/mail` nhúng và nhận thông báo thư mới qua đường chung (xem `docs/desktop-assistant.md`). Khu "Thư" riêng, huy hiệu chưa đọc và nút "Thư mới" ở khay **chưa làm**.
