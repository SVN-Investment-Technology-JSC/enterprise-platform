# Mã hoá tin nhắn khi lưu (chat nội bộ, ERP Connect, chat công việc, thông báo)

> **CẢNH BÁO: mất khoá chủ là mất toàn bộ tin nhắn đã mã hoá, không có cách khôi phục.**
> Khoá chủ (`CHAT_ENCRYPTION_KEYS`) KHÔNG nằm trong DB. Sao lưu DB không chứa nó. Trước khi bật, cất mỗi phiên bản khoá ở ít nhất
> hai nơi ngoài DB và ngoài Coolify, ví dụ trình quản lý mật khẩu của công ty và một bản giấy hoặc USB để trong két. Khi đã có dữ liệu
> mã hoá bằng một phiên bản khoá thì không được xoá khoá đó khỏi biến môi trường, trừ khi job xoay khoá đã báo xong (xem phần Xoay khoá).

Đây là mã hoá **khi lưu** (encryption at rest), không phải mã hoá đầu-cuối. Máy chủ ERP vẫn giải mã được, nên vẫn giữ được mọi chức năng:
tìm tin, trợ lý tóm tắt, xem tin trên máy mới, thông báo đẩy. Người dùng web, mobile và trợ lý máy tính không thấy khác biệt. Hợp đồng API
cũng không đổi: các trường vẫn trả bản rõ như cũ, nên app mobile không phải sửa.

Mục tiêu của việc mã hoá: ai lấy được bản dump DB, bản sao lưu, ổ đĩa của DB hoặc quyền đọc thẳng Postgres thì không đọc được nội dung chat.

## Cách hoạt động

- **Thuật toán.** Dùng AES-256-GCM của `node:crypto`, ở tầng ứng dụng, không thêm thư viện. Lõi nằm ở
  `packages/contracts/integration/src/lib/message-crypto/` (điểm vào `@enterprise-platform/contracts-integration/message-crypto`, KHÔNG nạp từ
  điểm vào chính của gói vì giao diện web cũng dùng gói đó). Lý do đặt ở đây: module Workspace không được phụ thuộc gói `platform-*`, còn outbox,
  thông báo, relay đều đã phụ thuộc `contracts-integration`. `@enterprise-platform/platform-chat/message-crypto` xuất lại đủ lõi, thêm đích job
  của chat nội bộ/Connect và phần vị trí.
- **Khoá chủ (KEK).** Lấy từ biến môi trường `CHAT_ENCRYPTION_KEYS`. Mỗi phiên bản là 32 byte ngẫu nhiên. Có thể khai báo nhiều phiên bản
  để xoay vòng.
- **Khoá dữ liệu (DEK).** Mỗi tenant có một DEK ngẫu nhiên riêng, lưu ĐÃ BỌC bằng KEK ở bảng `core_schema.message_encryption_keys` trong
  chính DB tenant (migration core 0090), kèm `version` và `kek_version`.
  - Ứng dụng tự tạo phiên bản 1 ở lần ghi đầu tiên sau khi bật mã hoá.
  - Từ DEK suy ra (HKDF-SHA256) hai khoá con: một khoá để mã hoá, một khoá cho chỉ mục tìm kiếm.
  - DEK đã giải bọc được giữ trong bộ nhớ theo từng kết nối DB, tối đa 60 giây. Vì vậy mỗi lần đọc hay ghi không phải truy vấn thêm.
- **Định dạng giá trị.** `enc:v1:<phiên bản DEK>:<base64(iv 12 byte | bản mã | tag 16 byte)>`.
  - AAD gồm tên cột (`<schema>.<bảng>.<cột>`) và phiên bản DEK. Chép bản mã sang cột khác, ví dụ từ thân tin sang ghi chú, thì giải mã báo lỗi.
  - Ràng buộc với tenant nằm ở khoá: mỗi tenant có DEK riêng, nên bản mã đem sang DB tenant khác không giải được.
  - AAD không gồm id dòng, vì nhiều chỗ ghi để Postgres tự sinh id và có chỗ chép dòng sang dòng (chia sẻ tệp khi chuyển tiếp).
  - Chuỗi rỗng giữ nguyên là chuỗi rỗng, ví dụ tin đã thu hồi.
- **Đọc hai kiểu.** Bản rõ cũ được trả nguyên, bản mã thì giải mã. Nhờ vậy dữ liệu chuyển dần sang bản mã mà không phải dừng hệ thống.
- **Lỗi giải mã.** Khi thiếu khoá, khoá sai hoặc dữ liệu hỏng, API trả chữ `[Không đọc được nội dung đã mã hoá]` thay cho nội dung,
  không báo lỗi 500. Log ghi một lần, chỉ gồm tên cột, lý do và phiên bản khoá. Không bao giờ log khoá hay bản rõ.

## Biến môi trường

| Biến | Giá trị | Ý nghĩa |
|---|---|---|
| `CHAT_ENCRYPTION` | `on` / `off` (mặc định off) | Bật ghi bản mã. Tắt thì vẫn đọc được bản mã nếu còn khoá. |
| `CHAT_ENCRYPTION_KEYS` | `v1:<base64>,v2:<base64>` | Các khoá chủ. Phiên bản viết bằng chữ, số, `_`, `-`, tối đa 32 ký tự. |
| `CHAT_ENCRYPTION_KEY_CURRENT` | ví dụ `v2` (tuỳ chọn) | Khoá chủ dùng để bọc DEK mới. Mặc định là khoá ghi cuối trong danh sách. |
| `CHAT_ENCRYPTION_JOB` | `encrypt` / `rotate` / `decrypt` / không đặt | Job nền ở **worker**. Không đặt thì job dừng. |
| `CHAT_ENCRYPTION_ROTATE_ID` | ví dụ `2027-06` | Nhãn lần xoay DEK (bắt buộc khi dùng `rotate`). Mỗi nhãn tạo đúng một phiên bản. |
| `CHAT_ENCRYPTION_JOB_BATCH` | mặc định 200 | Số dòng mỗi lô của job (10–2000). |
| `CHAT_ENCRYPTION_JOB_INTERVAL_MS` | mặc định 10000 | Nhịp chạy job. Mỗi nhịp mỗi tenant làm tối đa khoảng 4 giây. |
| `OUTBOX_RETENTION_DAYS` | mặc định 7; `0` = tắt | Job ở **worker**: xoá sự kiện outbox ĐÃ GIAO quá số ngày này. Sự kiện chưa giao hoặc bị đỗ lỗi không bị xoá. |
| `OUTBOX_RETENTION_INTERVAL_MS` | mặc định 21600000 (6 giờ) | Nhịp chạy job dọn outbox. Mỗi nhịp mỗi tenant tối đa khoảng 5 giây, xoá theo lô 2000 dòng. |

Ba biến `CHAT_ENCRYPTION`, `CHAT_ENCRYPTION_KEYS` và `CHAT_ENCRYPTION_KEY_CURRENT` phải **giống hệt nhau** ở mọi ứng dụng có đọc hoặc ghi các
cột mã hoá:
- **api**: chat nội bộ, Connect, vị trí;
- **workspace-api**: chat công việc/dự án, nhắc hẹn của Workspace;
- **worker**: job, relay outbox (giải mã trước khi phát), nhắc hẹn, thẻ cuộc gọi, thẻ họp, đồng bộ phiếu, thông báo đẩy;
- **notification-worker**: ghi chuông thông báo, relay sự kiện đồng bộ của chuông;
- **realtime-api**: đọc chuông (danh sách, đồng bộ lại) và ghi/đọc hộp thông báo của trợ lý máy tính (`desktop_notices`).

Thiếu hoặc sai khoá thì ứng dụng vẫn chạy, ghi bản rõ và cảnh báo một lần trong log (`[ma-hoa-tin] ...`). Ứng dụng thiếu khoá mà gặp bản mã thì hiện
`[Không đọc được nội dung đã mã hoá]`.

## Tạo khoá và đặt trong Coolify

Người phụ trách hạ tầng tự làm bước này. Không dán khoá vào chat, ticket hay repo.

```bash
# Tạo một khoá chủ 32 byte (chạy trên máy tin cậy, không lưu lịch sử shell nếu được):
openssl rand -base64 32
```

1. Cất khoá vừa tạo vào trình quản lý mật khẩu với tên kiểu `ERP CHAT_ENCRYPTION_KEYS v1`, kèm ngày tạo. Làm thêm bản sao lưu thứ hai
   ngoài hệ thống (xem cảnh báo ở đầu).
2. Trong Coolify, ở **api**, **workspace-api**, **worker**, **notification-worker** và **realtime-api**, thêm biến bí mật:
   - `CHAT_ENCRYPTION_KEYS=v1:<khoá base64>`
   - `CHAT_ENCRYPTION=on` (đặt ở bước 2 của thứ tự triển khai, xem dưới)
3. Không đặt `CHAT_ENCRYPTION_JOB` lúc này.

## Thứ tự triển khai

1. **Migrate.** Deploy bản có migration core `0090-ma-hoa-tin-nhan`, `0091-ma-hoa-vi-tri`, `0092-ma-hoa-thong-bao` và workspace
   `0055-chat-ma-hoa-tin-nhan` (migrator chạy như thường lệ), lúc này chưa bật mã hoá.
   - 0091: cột `location_points.coords` (toạ độ bản mã), bỏ NOT NULL của `lat`/`lng`, cột `message_encryption_jobs.last_key` (con trỏ khoá ghép).
   - 0092: nới tiêu đề/nội dung của `notifications` và `desktop_notices` sang text.
   - workspace 0055: `chat_messages.search_tokens` + GIN có điều kiện, bỏ CHECK 5000 ký tự của thân tin, nới tiêu đề nhắc hẹn sang text.
   - Migration thêm bảng khoá, bảng tiến độ job, cột `search_tokens` (kèm chỉ mục GIN điều kiện) và cột `connect_schema.conversations.preview_tokens`.
   - Nó bỏ ràng buộc độ dài cũ trên các cột sẽ chứa bản mã, nới varchar thành text (không ghi lại bảng).
   - Dựng chỉ mục GIN phải quét bảng tin một lần. Bảng vài triệu tin mất vài giây và khoá ghi trong lúc đó. Lần deploy vốn đã dừng hệ thống
     khoảng 2 phút nên chấp nhận được.
   - Giới hạn độ dài trên bản rõ vẫn đúng như cũ (5000 ký tự thân tin, 4000 ghi chú nội bộ...), nay kiểm ở ứng dụng.
2. **Bật ghi mã hoá.** Đặt `CHAT_ENCRYPTION_KEYS` và `CHAT_ENCRYPTION=on` cho api, workspace-api, worker, notification-worker, realtime-api rồi
   redeploy **cùng lúc**. Từ lúc này mọi tin mới, sửa tin, ghi chú, bình chọn, nhắc hẹn, tên tệp, toạ độ, bản sao trong outbox và thông báo
   mới đều được ghi bản mã. Dữ liệu cũ vẫn đọc và tìm bình thường (bản rõ).
   - Phải đặt cho worker cùng lúc với api: outbox ghi bản mã thì chỉ relay có khoá mới giải mã được trước khi phát.
3. **Chuyển dữ liệu cũ.** Đặt thêm `CHAT_ENCRYPTION_JOB=encrypt` **chỉ ở worker** rồi redeploy worker.
   - Job chạy theo lô nhỏ, dùng UPDATE tự commit từng dòng và không khoá bảng. Con trỏ lưu ở `core_schema.message_encryption_jobs`, nên
     dừng giữa chừng (redeploy, đổi biến) thì lần sau chạy tiếp.
   - Job làm cùng lúc ba việc: mã hoá bản rõ cũ, dựng `search_tokens`, và bọc lại DEK sang khoá chủ hiện hành nếu cần.
   - Theo dõi log worker: `[ma-hoa-tin] Tenant ...: encrypt N dòng`, rồi `xong (encrypt)` cho từng tenant.
   - Muốn dừng thì xoá `CHAT_ENCRYPTION_JOB` (hoặc đặt `off`) rồi redeploy worker.
4. Khi mọi tenant đã báo `xong`, xoá `CHAT_ENCRYPTION_JOB` khỏi worker.
5. Sau khi chuyển xong, xoá chỉ mục trigram cũ của thân tin chat nội bộ và chat công việc (chúng chỉ phục vụ tìm bằng ILIKE trên bản rõ và nay chỉ
   còn tốn chỗ). Chạy tay trên từng DB tenant, ngoài giờ cao điểm:
   ```sql
   DROP INDEX CONCURRENTLY IF EXISTS chat_schema.idx_chat_messages_body_trgm;
   DROP INDEX CONCURRENTLY IF EXISTS workspace_schema.idx_chat_messages_body_trgm;
   ```

## Kiểm sau triển khai

Chạy trên DB tenant bằng tài khoản chỉ đọc:

```sql
-- Khoá dữ liệu: có đúng một dòng đang dùng; wrapped_key bắt đầu bằng kw1:
SELECT version, kek_version, is_active, created_at FROM core_schema.message_encryption_keys ORDER BY version;

-- Tin mới đã là bản mã:
SELECT left(body, 12) AS head, search_tokens IS NOT NULL AS indexed FROM chat_schema.messages ORDER BY created_at DESC LIMIT 5;
SELECT left(body, 12) AS head FROM connect_schema.messages ORDER BY seq DESC LIMIT 5;

-- Còn bao nhiêu bản rõ (sau khi job xong phải về 0):
SELECT count(*) FROM chat_schema.messages WHERE body <> '' AND body NOT LIKE 'enc:%';
SELECT count(*) FROM connect_schema.messages WHERE body <> '' AND body NOT LIKE 'enc:%';
SELECT count(*) FROM chat_schema.attachments WHERE file_name NOT LIKE 'enc:%';
SELECT count(*) FROM workspace_schema.chat_messages WHERE body <> '' AND body NOT LIKE 'enc:%';
SELECT count(*) FROM chat_schema.messages WHERE location_meta IS NOT NULL AND NOT location_meta ? 'sealed';
SELECT count(*) FROM chat_schema.location_points WHERE lat IS NOT NULL;
SELECT count(*) FROM connect_schema.location_points WHERE lat IS NOT NULL;
SELECT count(*) FROM notification_schema.notifications WHERE title NOT LIKE 'enc:%';
SELECT count(*) FROM core_schema.desktop_notices WHERE title NOT LIKE 'enc:%';
-- Bản sao trong outbox (sự kiện mới): đoạn trích là bản mã.
SELECT event_type, left(payload->'payload'->>'excerpt', 12) FROM integration_schema.outbox_events
 WHERE event_type IN ('core.chat.message', 'connect.message.sent') ORDER BY occurred_at DESC LIMIT 5;

-- Tiến độ job:
SELECT target, mode, key_version, rows_changed, passes, done_at FROM core_schema.message_encryption_jobs ORDER BY target;
```

Trên giao diện, kiểm các việc sau:
- Mở chat nội bộ và chat với khách: tin cũ, tin mới, trích dẫn trả lời, tin ghim, tên tệp đều hiện đúng.
- Tìm tin trong một cuộc, tìm trên mọi cuộc (Connect) và tìm ở hộp thư nhân viên đều ra kết quả.
- Đăng nhập trên máy mới vẫn thấy lịch sử.
- Thông báo đẩy vẫn có nội dung xem trước (trừ doanh nghiệp đã bật "Ẩn nội dung trong thông báo đẩy").
- Chuông thông báo: danh sách, tìm, đánh dấu đã đọc; trợ lý máy tính: hộp thông báo.
- Chat công việc: luồng tin, tìm trong kênh, dòng thời gian dự án, hộp thư; chia sẻ vị trí: bản đồ, hành trình.
- Trợ lý máy tính vẫn tóm tắt được.
- Log không có dòng `[ma-hoa-tin] Không giải mã được`.

## Xoay khoá

Có hai mức xoay, làm độc lập với nhau.

**Xoay khoá chủ (KEK), ví dụ khi nghi lộ biến môi trường.** Chỉ bọc lại DEK, không phải mã hoá lại tin.
1. Tạo khoá mới bằng `openssl rand -base64 32`, cất ngoài hệ thống như trên.
2. Đặt `CHAT_ENCRYPTION_KEYS=v1:<cũ>,v2:<mới>` ở mọi ứng dụng có khoá (api, workspace-api, worker, notification-worker, realtime-api). Khoá ghi cuối là khoá hiện hành, hoặc đặt
   `CHAT_ENCRYPTION_KEY_CURRENT=v2`. Đặt `CHAT_ENCRYPTION_JOB=encrypt` ở worker rồi redeploy.
3. Job bọc lại mọi DEK bằng `v2` (log `bọc lại N khoá dữ liệu`). Kiểm: `SELECT DISTINCT kek_version FROM core_schema.message_encryption_keys` chỉ
   còn `v2` ở **mọi** tenant.
4. Khi đó mới bỏ `v1:` khỏi `CHAT_ENCRYPTION_KEYS` và xoá `CHAT_ENCRYPTION_JOB`. Vẫn giữ bản sao lưu của `v1` thêm một thời gian, vì bản sao lưu
   DB cũ còn DEK bọc bằng `v1`.

**Xoay khoá dữ liệu (DEK), định kỳ hoặc khi nghi lộ DEK.** Phải mã hoá lại toàn bộ tin.
1. Ở worker đặt `CHAT_ENCRYPTION_JOB=rotate` và `CHAT_ENCRYPTION_ROTATE_ID=<nhãn mới, ví dụ 2027-06>` rồi redeploy worker.
2. Với mỗi tenant, job tạo phiên bản DEK mới (một lần cho mỗi nhãn) và đặt nó làm phiên bản đang dùng.
3. Job chờ 2 phút để mọi tiến trình api nạp lại khoá (khoá giữ trong bộ nhớ tối đa 60 giây).
4. Sau đó job mã hoá lại mọi dòng về phiên bản mới, gồm cả HMAC tìm kiếm, vì khoá tìm kiếm suy ra từ DEK. Trong lúc chạy, tìm kiếm khớp theo
   mọi phiên bản còn giữ.
5. Kiểm số dòng còn phiên bản cũ, phải về 0:
   `SELECT count(*) FROM chat_schema.messages WHERE body LIKE 'enc:%' AND body NOT LIKE 'enc:v1:<phiên bản mới>:%'`.
   Sau đó xoá hai biến job.
6. Phiên bản DEK cũ được giữ lại trong bảng (`is_active = false`, `retired_at`). Bản sao lưu DB cũ vẫn mở được bằng phiên bản đó. Không xoá
   các dòng này.

## Rollback

- **Rollback mã ứng dụng về bản trước 0090 khi chưa bật mã hoá.** Làm như mọi bản khác. Migration 0090 chỉ thêm bảng và cột, nới ràng buộc,
  nên bản cũ vẫn chạy.
- **Tắt mã hoá nhưng giữ bản mới.** Đặt `CHAT_ENCRYPTION=off` (giữ nguyên `CHAT_ENCRYPTION_KEYS`) rồi redeploy. Tin mới ghi bản rõ, tin đã mã hoá
  vẫn đọc được. Tìm kiếm hoạt động cho cả hai loại.
- **Quay hẳn về bản rõ** (bắt buộc trước khi chạy lại bản ứng dụng cũ, vì bản cũ không đọc được bản mã và sẽ hiện chuỗi `enc:v1:...`):
  1. Đặt `CHAT_ENCRYPTION=off` ở mọi ứng dụng có khoá (api, workspace-api, worker, notification-worker, realtime-api). Giữ `CHAT_ENCRYPTION_KEYS`.
  2. Ở worker đặt `CHAT_ENCRYPTION_JOB=decrypt` rồi redeploy. Job giải mã mọi cột về bản rõ (kể cả chat công việc, toạ độ, chuông, hộp trợ lý)
     và xoá `search_tokens`/`preview_tokens`. Sự kiện outbox đã ghi bản mã không được giải mã ngược: relay vẫn giải mã khi còn khoá, và job dọn
     outbox xoá chúng sau `OUTBOX_RETENTION_DAYS` ngày. Giữ khoá cho worker ít nhất chừng đó ngày sau khi tắt.
  3. Kiểm `SELECT count(*) FROM chat_schema.messages WHERE body LIKE 'enc:%'` (và các bảng khác như ở phần Kiểm) về 0 ở mọi tenant.
  4. Chỉ sau đó mới deploy bản ứng dụng cũ hoặc bỏ khoá. Ràng buộc độ dài cũ của DB không tự đặt lại. Ứng dụng vẫn kiểm độ dài như cũ.

## Phạm vi dữ liệu

### Cột được mã hoá

| Bảng.cột | Ghi chú |
|---|---|
| `chat_schema.messages.body` | Thân tin, gồm chữ dự phòng của vị trí, nhãn dán, cuộc gọi. Kèm `search_tokens` (HMAC). |
| `chat_schema.messages.system_event` → `title`, `question` | Chỉ của tin hệ thống `note.created` / `poll.created` (bản sao tiêu đề ghi chú, câu hỏi bình chọn). |
| `chat_schema.attachments.file_name` | Tên tệp gốc. Khoá object mới chỉ còn `file.<đuôi>` (xem dưới). |
| `chat_schema.group_notes.title`, `.body` | Ghi chú nhóm. |
| `chat_schema.polls.question`, `chat_schema.poll_options.label` | Bình chọn. |
| `chat_schema.reminders.title` | Nội dung nhắc hẹn (thường chép từ tin). |
| `connect_schema.messages.body` | Thân tin chat với khách, gồm chữ dự phòng của thẻ ERP, cuộc gọi, cuộc họp, sự kiện nhóm. Kèm `search_tokens`. |
| `connect_schema.conversations.last_message_preview` | Bản sao 200 ký tự của tin cuối. Kèm `preview_tokens` để tìm ở hộp thư nhân viên. |
| `connect_schema.attachments.file_name` | Tên tệp gốc. |
| `connect_schema.internal_notes.body` | Ghi chú nội bộ của nhân viên về hội thoại. |
| `connect_schema.group_notes.title`, `.body` | Ghi chú nhóm khách. |
| `connect_schema.polls.question`, `connect_schema.poll_options.label` | Bình chọn nhóm khách. |
| `connect_schema.reminders.title` | Nhắc hẹn trong chat với khách. |
| `connect_schema.audit_logs.detail.original` (action `message.moderate`) | Bản gốc của tin bị gỡ: cả khối JSON được mã hoá thành một chuỗi. Lý do gỡ, người gỡ vẫn là bản rõ. |
| `chat_schema.messages.location_meta`, `connect_schema.messages.location_meta` → `lat`, `lng`, `accuracy`, `label` | Gom thành MỘT bản mã ở khoá `sealed`. Giờ bắt đầu/cập nhật/hết hạn/dừng và quãng đường để bản rõ (ứng dụng tính còn hạn). |
| `chat_schema.location_points`, `connect_schema.location_points` → `coords` | Điểm hành trình mới: toạ độ là bản mã ở `coords`, `lat`/`lng`/`accuracy` để NULL. |
| `workspace_schema.chat_messages.body` | Thân tin chat công việc/dự án. Kèm `search_tokens`. |
| `workspace_schema.chat_reminders.title` | Nhắc hẹn trong chat công việc/dự án. |
| `integration_schema.outbox_events.payload` → `payload.excerpt`, `title`, `text`, `body` | Theo loại sự kiện (`OUTBOX_SEALED_PAYLOAD_KEYS`): `core.chat.message`, `core.chat.mention`, `connect.message.sent`, `workspace.mention.created`, `workspace.chat.message.created` (`excerpt`); `core.chat.reminder.due`, `workspace.chat.reminder.due` (`title`); `connect.notice` (`text`); `connect.staff.notice` (`title`, `body`). Relay giải mã trước khi phát. |
| `notification_schema.notifications.title`, `.body` | Chuông thông báo (mọi phân hệ). |
| `notification_schema.notification_events.payload.notification.title`, `.body` | Bản sao trong sự kiện đồng bộ chuông (giữ 7 ngày). Relay giao realtime và `sync` giải mã. |
| `core_schema.desktop_notices.title`, `.body` | Hộp thông báo của trợ lý máy tính. |

Không có bảng lịch sử sửa tin (chỉ có cờ `is_edited`/`edited_at`). Trích dẫn trả lời và tin ghim không lưu bản sao nội dung, chỉ lưu id. Nháp
tin chỉ nằm ở `localStorage` của trình duyệt (docs/chat-ban-nhap.md), không lưu ở máy chủ.

### Cột KHÔNG mã hoá và lý do

| Cột | Lý do |
|---|---|
| `messages.mentions`, `has_link`, `kind`, `reply_to_id`, `sticker_id`, `created_at`, người gửi, cờ đã đọc | Siêu dữ liệu cần cho SQL (đếm chưa đọc, nhắc tên, mục Liên kết, phân trang). `has_link`, `mentions` vẫn tính từ bản rõ TRƯỚC khi mã hoá. |
| `messages.call_meta`, `erp_card` (Connect), phần giờ của `location_meta` | Siêu dữ liệu có cấu trúc (thời lượng gọi, mã/trạng thái phiếu, hạn chia sẻ vị trí) được SQL dùng để lọc và làm mới. |
| `conversations.title` (tên nhóm), `contact_aliases.alias`, `conversation_prefs.alias` | Tên hiển thị, dùng để tìm và sắp xếp danh sách, hiện trong thông báo. |
| `sender_name`, `author_name`, `created_by_name` | Tên người, không phải nội dung trao đổi. |
| `connect_schema.quick_replies` | Mẫu trả lời do công ty soạn, không phải tin trao đổi, cần tìm theo từ gõ tắt. |
| `chat_schema.meetings`, `connect_schema.meetings`, `meeting_sessions.minutes`, `group_events` | Lịch họp và sự kiện, ngoài phạm vi chat. Biên bản họp nên làm đợt sau nếu cần. |
| `connect_schema.personal_posts`, bình luận (vùng Cá nhân) | Mạng xã hội cá nhân, không phải chat. |
| `attachments.storage_key` | Phải là bản rõ để tải object. Khoá MỚI không còn tên tệp: `.../<id>/file.pdf`. Khoá CŨ vẫn còn tên tệp đã bỏ dấu, nên đổi bằng script chép object khi cần. |
| Tệp đính kèm của chat công việc | Là tài liệu dự án (`workspace_schema.documents`), không phải dữ liệu chat; tên tài liệu cần tìm và sắp xếp. |
| `outbox_events` của các sự kiện khác | Chỉ mang id, người nhận, đường dẫn (tín hiệu `changed`, đã đọc...). Sự kiện của phân hệ khác (HRM, Tài chính...) ngoài phạm vi. |
| `notifications.data`, `deep_link`, `source_*` | Id và đường dẫn, SQL dùng để gộp, gỡ, dọn thông báo. |

### Bản sao nội dung ở chỗ khác

Bản sao trong outbox, chuông thông báo, sự kiện đồng bộ chuông và hộp thông báo của trợ lý nay đều là bản mã (bảng trên). Còn lại bản rõ:
- payload trên RabbitMQ và gói gửi FCM/APNs/Web Push (đi qua bộ nhớ và hàng đợi, không nằm trong DB). Muốn không gửi nội dung ra dịch vụ đẩy
  thì bật "Ẩn nội dung trong thông báo đẩy" (xem dưới);
- sự kiện outbox ghi TRƯỚC khi bật mã hoá: job dọn outbox xoá sau `OUTBOX_RETENTION_DAYS` ngày (job `encrypt` không đi qua outbox);
- `connect.partner.notice` (báo người dùng ERP của công ty khác): phát thẳng lên RabbitMQ, không lưu.

### Dọn outbox

Trước đây `integration_schema.outbox_events` không có job dọn nào nên bản sao nội dung còn mãi. Worker nay xoá sự kiện ĐÃ GIAO (`published_at`
có giá trị) quá `OUTBOX_RETENTION_DAYS` ngày (mặc định 7), theo lô, mỗi `OUTBOX_RETENTION_INTERVAL_MS`. Bảng không có chỉ mục theo `published_at`
nên mỗi lô quét bảng một lần; lần chạy đầu trên bảng lớn mất vài lượt nhịp. Log: `[outbox] Tenant ...: đã xoá N sự kiện ...`.

### Ẩn nội dung trong thông báo đẩy

- Tính năng `feature.push_hide_preview` ("Ẩn nội dung trong thông báo đẩy") ở Super admin → Hạn mức & tính năng: bật cho từng doanh nghiệp
  (ghi đè), theo gói hoặc mặc định hệ thống, như các tính năng khác. Mặc định **tắt**.
- Bật thì worker chỉ gửi "Tin nhắn mới từ <tên>" (không tên nhóm, không đoạn trích) cho:
  - chat nội bộ (Web Push và FCM/APNs), chat công việc/dự án;
  - tin khách nhắn tới nhân viên (Connect): "Tin nhắn mới từ <khách>"; thẻ cuộc gọi nhỡ chỉ "Cuộc gọi nhỡ từ <khách>";
  - thông báo cho khách: tiêu đề là tên doanh nghiệp, nội dung "Tin nhắn mới từ <tên>"; thông báo nhóm khách: "Bạn có thông báo mới".
- Worker đọc tính năng qua bảng hạn mức của DB nền tảng, giữ 60 giây mỗi doanh nghiệp, nên bật/tắt có hiệu lực sau tối đa 1 phút. Lỗi đọc thì
  coi như tắt (không chặn thông báo).
- Không áp cho: chuông thông báo của phân hệ khác gửi lên điện thoại, cửa sổ báo của trợ lý máy tính (không đi qua dịch vụ đẩy bên ngoài).

## Tìm kiếm

Cách đã chọn là **chỉ mục mù (blind index)**, rồi **giải mã và lọc lại** đúng như cách tìm cũ.

- **Khi ghi.** Mỗi tin chữ lưu `search_tokens bigint[]`: HMAC-SHA256, cắt 64 bit, bằng khoá tìm kiếm suy ra từ DEK. HMAC tính trên mọi tiền tố dài
  1–12 ký tự của từng từ (dãy chữ cái hoặc chữ số Unicode, chữ thường, NFC), cho cả bản có dấu lẫn bản bỏ dấu tiếng Việt (đ → d). Trần là 4000
  HMAC mỗi tin.
- **Khi tìm.** HMAC tiền tố của từng từ gõ vào lọc ra ứng viên (`search_tokens @> ...`, có chỉ mục GIN). Ứng viên được giải mã và lọc lại bằng
  bản rõ, giữ đúng ngữ nghĩa cũ ở từng nơi:
  - tìm trong một cuộc (chat nội bộ và Connect, từ 31/12), ô tìm chung của danh sách chat (`GET chat/search/messages`, `search/files`) và hộp thư nhân viên: không phân biệt hoa thường **và không phân biệt dấu** (như Zalo; ứng viên theo biến thể bỏ dấu, lọc lại bằng `containsFolded`);
  - tìm trên mọi cuộc của Connect: bỏ dấu ("bao gia" ra "báo giá");
  - tìm ở hộp thư nhân viên theo tin cuối: `preview_tokens`, như ILIKE.
- **Tin bản rõ cũ** (chưa chuyển) vẫn tìm bằng điều kiện cũ trên `body`. Vì vậy trong lúc job đang chạy, tìm kiếm vẫn đầy đủ.
- **Phân trang** giữ như cũ (`before`, `hasMore`). Ứng viên được đọc theo lô, tối đa 3000 ứng viên cho một trang.
- **Chat công việc** (`workspace_schema.chat_messages.search_tokens`): tìm trong kênh và lọc dòng thời gian dự án như ILIKE (lọc lại sau khi giải
  mã); ô tìm của trang trao đổi dự án khớp theo đầu từ (không lọc lại), các trường mã/tiêu đề công việc vẫn ILIKE.
- **Chuông thông báo**: không có chỉ mục mù. Tenant có khoá thì đọc theo lô (mới → cũ), giải mã, lọc bằng cùng cách chuẩn hoá không dấu như SQL
  cũ; quét tối đa 3000 thông báo cho một trang. Tenant chưa có khoá vẫn tìm bằng SQL.
- **Mục "Liên kết" của Connect.** Ứng viên lấy theo HMAC của tiền tố "http", rồi lọc lại bằng biểu thức cũ. Mục "Liên kết" của chat nội bộ vẫn
  dùng cột `has_link`.

Khác biệt so với trước (rất nhỏ):
1. Từ **đầu tiên** của cụm tìm phải là **đầu một từ** trong tin. Ví dụ "ợp đồng" không còn ra "hợp đồng", trong khi "hợp đồ", "đồng" vẫn ra.
   Các từ sau trong cụm, cụm có dấu cách, dấu câu, gõ dở đều giữ nguyên như cũ.
2. Câu tìm không có chữ cái hay chữ số nào (ví dụ chỉ `://`) thì không lọc được theo HMAC. Khi đó máy chủ giải mã tối đa 3000 tin gần nhất để lọc.
3. Tìm ở hộp thư nhân viên theo tin cuối khớp theo đầu từ (không lọc lại sau khi giải mã). Các trường còn lại (tên khách, số điện thoại, tên
   nhóm) vẫn ILIKE như cũ.

Cách "giải mã cả cuộc rồi lọc" đã cân nhắc nhưng không chọn. Với cuộc chung hàng chục nghìn tin, mỗi lần gõ phải giải mã hết, nên chậm. Cách đó
cũng không dùng được cho tìm trên mọi cuộc.

## Các đường đọc/ghi đã đi qua lớp mã hoá

- **Chat nội bộ** (`packages/platform/chat`):
  - `chat.store.ts`: danh sách cuộc với xem trước tin cuối và `system_event`; trang tin; trích dẫn trả lời; tìm tin; tin ghim; tệp của tin;
    mục Ảnh/Tệp/Liên kết; ghi, sửa, thu hồi tin; ghi và đọc tệp, chia sẻ tệp khi chuyển tiếp.
  - `chat-group.store.ts` (ghi chú, bình chọn), `chat-reminder.store.ts`, `chat-reminder-sweep.ts` (worker, nội dung nhắc đưa vào sự kiện),
    `call-message.store.ts` (worker, thẻ cuộc gọi), `chat-location.ts`.
  - `chat.service.ts`: khoá object không chứa tên tệp. Chuyển tiếp đọc bản rõ rồi ghi lại bản mã.
- **ERP Connect** (`packages/platform/connect`):
  - `connect-store.ts`: các hàm ghi và đọc tin, xem trước, tệp, ghi chú nội bộ. `openMessageRows`/`sealMessageBody`/`previewSet` là cổng chung.
  - `connect-chat.service.ts`: danh sách, trang tin, trích dẫn, ghim, tìm, sửa, thu hồi, chuyển tiếp, mục Liên kết/Ảnh/Tệp.
  - `connect-message-actions.service.ts`: tìm trên mọi cuộc, tin đã lưu. `connect-staff.service.ts`: tìm ở hộp thư, tệp.
    `connect-customer.service.ts`: tệp của khách.
  - `connect-groups.ts`: ghi chú, bình chọn. `connect-reminders.ts` và `connect-reminders-sweep.ts`. `connect-moderation.service.ts`: bản gốc tin
    bị gỡ. `connect-customer-settings.service.ts`: xuất PDF, dung lượng.
  - Các đường còn lại: `connect-work.service.ts` (tạo việc, phiếu từ tin); `connect-crm-store.ts`, `connect-crm.service.ts` (thẻ đơn hàng,
    hoạt động); `connect-work-store.ts` (worker đồng bộ phiếu); `connect-meetings.ts`, `connect-meeting-worker.ts`, `connect-call-message.ts`;
    `connect-group-events.ts`; `connect-location.ts`; `connect-account.service.ts` (xem trước tin ở tài khoản chung).
- **Chat công việc** (`packages/modules/workspace`): `postgres-workspace-store.ts` (luồng tin, trích dẫn, ghim, tìm, hộp thư, trang trao đổi,
  dòng thời gian, "nhắc tôi", báo cáo trao đổi, outbox), `postgres-workspace-chat-reminder.store.ts`, `workspace-chat-reminder-sweep.ts`.
- **Vị trí**: `chat-location.ts`, `chat.store.ts` (chat nội bộ); `connect-location.ts`, `connect-store.ts` (`openMessageRows` giải mã cả
  `location_meta`). Hàm chung ở `platform-chat/src/lib/message-crypto/location-crypto.ts`.
- **Outbox**: mọi nơi ghi sự kiện có nội dung gọi `sealOutboxEnvelope(For)` (`chat-events.ts`, `chat-reminder-sweep.ts`, `connect-events.ts`,
  `connect-invite-trace.ts`, `writeOutbox` của Workspace, `workspace-chat-reminder-sweep.ts`); `TransactionalOutboxRelay` (adapter-events) giải mã.
- **Thông báo**: `postgres-notification-store.ts`, `notification-delivery-relay.ts` (module Thông báo); `realtime-assistant.ts` (realtime-api).
- **Không đọc các cột này từ DB** nên không phải sửa:
  - các bộ gửi thông báo đẩy (FCM/APNs/Web Push) và consumer của notification-worker, realtime-api: nhận nội dung qua RabbitMQ sau khi relay đã
    giải mã bao thư outbox.
  - Hai chỗ đọc thẳng bảng đính kèm, nhưng chỉ đọc `size_bytes`: `postgres-shared-store.ts` và `tenant-usage.ts`.
- **Công cụ** `tools/chat/dedupe-chat-attachments.mjs`: bỏ qua đổi đuôi tên tệp đã mã hoá khi `--recompress`. Ở chế độ ước lượng `--no-read`,
  nhóm theo tên tệp sẽ không còn đúng với bản mã. Hai công cụ khác chỉ dùng cho dữ liệu bản rõ:
  - `tools/chat/scrub-recalled-mention-notifications.mjs` so đoạn trích với `body` (cả hai nay có thể là bản mã: chỉ chạy trước khi bật);
  - `tools/load-test/*` tự sinh dữ liệu giả.

## Giới hạn và đề xuất

- **Không phải mã hoá đầu-cuối.** Máy chủ ứng dụng có khoá nên đọc được nội dung, và người có quyền vào biến môi trường của Coolify cùng DB thì
  đọc được hết. Mã hoá này bảo vệ trước rò rỉ DB, bản sao lưu và ổ đĩa, không bảo vệ trước người quản trị máy chủ ứng dụng.
- **Thông báo đẩy** vẫn mang bản rõ (đoạn trích) tới FCM/APNs/Web Push, trừ doanh nghiệp bật "Ẩn nội dung trong thông báo đẩy" (mục trên).
  Connect còn có cờ `preview` trong `notify_prefs` của khách và `customer_push_preview` của doanh nghiệp.
- **Tệp đính kèm trên MinIO/NAS chưa mã hoá** (ngoài phạm vi). Đề xuất bật SSE của MinIO:
  - SSE-KMS bằng KES, hoặc `MINIO_KMS_SECRET_KEY` cho máy đơn;
  - đặt mã hoá mặc định cho bucket (`mc encrypt set sse-s3 <alias>/<bucket>`);
  - với NAS, bật mã hoá thư mục hoặc ổ.
  Khi đó cũng chép lại các object cũ có tên tệp trong khoá.
- **Biên bản họp, lịch họp, sự kiện nhóm, vùng Cá nhân** chưa mã hoá (ngoài phạm vi).
- Mỗi DEK chỉ nên mã hoá dưới khoảng 2³² giá trị (giới hạn IV ngẫu nhiên của GCM). Xoay DEK định kỳ (ví dụ hằng năm) là đủ dư.
- **Chi phí.**
  - Bản mã dài hơn bản rõ khoảng 1,4 lần cộng 40 byte.
  - `search_tokens` thêm khoảng 0,5–1 KB mỗi tin, cộng chỉ mục GIN.
  - Giải mã một trang 30–50 tin tốn dưới 1 ms CPU.
  - Lần đầu mỗi kết nối DB (rồi mỗi 60 giây) thêm hai truy vấn nhỏ để nạp khoá.
