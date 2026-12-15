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

## Giới hạn đã biết và việc chưa làm
Không làm giả những gì IMAP/SMTP không có:
- **Danh mục chuẩn Exchange, hộp thư dùng chung kiểu Exchange, đồng bộ lịch/danh bạ CalDAV/CardDAV**: IMAP không có; PA Vietnam có hỗ trợ CalDAV/CardDAV hay không **chưa xác minh**. Danh mục màu dùng IMAP keyword (`$label1..6`), tên danh mục cố định ở client.
- **Tab Ưu tiên/Khác (Focused)**: Outlook tính bằng AI phía Exchange; IMAP không có. Chưa làm.
- **Gửi hẹn giờ** (cần bộ lập lịch phía máy chủ giữ nội dung thư): chưa làm. Đã có **hoàn tác gửi 8 giây** (phía trình duyệt; đóng tab trong 8 giây đó thì thư không đi).
- **Luật tự động** (ERP áp lúc đồng bộ, hoặc Sieve/ManageSieve nếu hosting hỗ trợ), **trả lời tự động vắng mặt** (Sieve vacation), **chặn người gửi/danh sách thư rác phía ERP**: chưa làm; cần xác minh hosting có Sieve không. "Báo thư rác" hiện chuyển thư vào thư mục Thư rác.
- **Danh bạ** (gợi ý người nhận từ thư đã gửi/nhận): mới gợi ý từ thư đang hiển thị; chưa có danh bạ nhân sự ERP/khách hàng CRM, nhóm người nhận.
- **Ghim thư, xem trước nội dung ở danh sách, tab hộp thư đến hợp nhất đầy đủ** (hợp nhất hiện chỉ trang đầu mỗi hộp), **tìm trong thư đang đọc**, **xem trước đính kèm bằng trình xem của ERP** (hiện chỉ tải về), **bảng/cỡ chữ/màu trong trình soạn** (cần thêm tiện ích Tiptap), **mẫu thư**, **nhiều chữ ký mỗi hộp** (hiện 1 chữ ký/hộp), **xác nhận đã đọc** (chỉ *yêu cầu*, người nhận quyết định).
- **Gắn thư vào nghiệp vụ ERP** (khách hàng/cơ hội/báo giá/công việc, chuyển thư thành công việc, gửi báo giá/hợp đồng đính PDF từ ERP) và **lịch ICS** (nhận lời mời họp → Lịch biểu, tạo lời mời khi soạn): chưa làm.
- OAuth (Gmail/Microsoft 365), IMAP IDLE (đang thăm dò), hộp thư dùng chung, chống thư rác phía ERP: giai đoạn sau.
- Tìm kiếm trên máy chủ GreenMail không khớp chữ có dấu ngoài ASCII; máy chủ thật (Dovecot, Cyrus) thường hỗ trợ — cần thử với hosting thật.
- Lần đầu mở Mail ở tenant đã chạy migration nhưng chưa có `MAIL_SECRET_KEY` thì Mail báo chưa sẵn sàng.

## Mobile (Flutter) và trợ lý desktop

**Mobile** (repo `erp-mobile`, nhánh `feat/mobile-mail`, `lib/features/mail`): dùng đúng các endpoint ở trên (không có API riêng cho mobile).
Màn: (1) nối hộp thư lần đầu (email + mật khẩu, "Kiểm tra và lưu"); (2) hộp thư: ngăn kéo theo từng hộp thư + "Tất cả hộp thư đến", danh sách nhóm theo ngày, tìm kiếm, lọc nhanh, vuốt xoá/lưu trữ, chọn nhiều (xoá, lưu trữ, đã đọc, cờ);
(3) đọc thư (HTML đã làm sạch dựng bằng widget gốc, không WebView, ảnh ngoài bị chặn, tải/chia sẻ đính kèm); (4) soạn thư (Gửi từ, To/Cc/Bcc, đính kèm, chữ ký, nháp tự lưu 30 giây, trả lời/trả lời tất cả/chuyển tiếp);
(5) cài đặt Mail cá nhân (chữ ký, thông báo từng hộp, mặc định, đổi mật khẩu, ngắt kết nối, thêm hộp thư). Cấu hình máy chủ chung chỉ ở web. Thông báo `core.mail.received` đi theo đường FCM chung và mở Mail; khi đang mở app thì thăm dò 60 giây.
Chưa có trên mobile: danh mục màu (API đã có), thư mục tuỳ chỉnh (tạo/đổi tên/xoá), hoàn tác gửi, tìm theo trường/ngày, mở thẳng đúng thư từ thông báo (hiện mở Mail), xem trước đính kèm trong app.

**Trợ lý desktop**: mở `/mail` nhúng và nhận thông báo thư mới qua đường chung (xem `docs/desktop-assistant.md`). Khu "Thư" riêng, huy hiệu chưa đọc và nút "Thư mới" ở khay **chưa làm**.
