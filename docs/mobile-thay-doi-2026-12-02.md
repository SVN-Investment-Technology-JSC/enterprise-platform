# Thay đổi cho app mobile — đợt 2026-12-02 (đầy đủ, kèm logic)

Dành cho nhóm mobile. Nhánh: `feat/chat-dieu-dong-duyet-don-2026-12-02` (sau đợt `feat/gop-chat-lich-hrm-quy-trinh-2026-12-02` đã merge #234). Mọi API đều CHỈ THÊM, đường dẫn cũ không đổi; deploy cả hệ thống một lần (api, worker, notification-worker, realtime-api, procedure-api, web).

Tiền tố: chat nội bộ `/api/platform/v1/chat/...`; Workspace `/api/workspace/v1/...`; HRM `/api/hrm/v1/...`; Quy trình `/api/procedure/v1/...`; đăng nhập `/api/auth/v1/...`.
Tên miền chính thức: `https://erp.svndts.com` (tên miền cũ enterprise-platform.savinatestinghub.com bỏ).

---

## 1. Đăng nhập, token, khoá tài khoản (QUAN TRỌNG)

**Thời hạn:** access token (JWT RS256) **60 phút**; refresh token **30 ngày** tính từ lúc đăng nhập, xoay vòng. Mọi token nằm trong cookie (`ep_access`, refresh path `/api/auth`, `ep_csrf`, `ep_access_expiry` = mili giây hết hạn); body login chỉ trả `principal` và `redirectTo`.
- Refresh trước khi hết hạn (còn ~5 phút) hoặc khi gặp 401: `POST /api/auth/v1/refresh`, header `X-CSRF-Token` = cookie `ep_csrf`, kèm cookie refresh. Mỗi lần refresh cấp refresh token MỚI, token cũ hết hiệu lực: lưu ngay, **chỉ gọi refresh một lần tại một thời điểm** (hai refresh song song thì cái chậm bị 401 và có thể mất phiên). 401 ở refresh = phải đăng nhập lại, đừng lặp.

**Giới hạn đăng nhập sai (đã đổi):**
- **Sai mật khẩu 5 lần cho một email thì chặn 15 phút** (cấu hình được; tự mở khi hết hạn hoặc khi đăng nhập đúng; admin mở khoá được). Thông báo: "Đăng nhập sai quá nhiều lần nên tạm bị chặn. Thử lại sau khoảng N phút hoặc liên hệ quản trị viên để mở khoá." (HTTP 429). Giới hạn theo IP: 50 lần/15 phút, nay theo **IP thật** của người dùng (trước đây cả công ty dùng chung một bộ đếm vì IP proxy nên hay bị chặn oan).
- **App đang gửi 2 request đăng nhập cho mỗi lần bấm** (thấy trong log): sửa chỉ gửi **một** request mỗi lần bấm, và khoá nút trong lúc chờ. Server có chống đếm đôi (hai request giống hệt trong 1 giây chỉ tính một lần sai) nhưng đừng dựa vào đó.
- Admin mở khoá: trang chi tiết người dùng của cổng quản trị (nút "Mở khoá đăng nhập"); mobile không cần làm gì, chỉ hiển thị thông báo 429 cho người dùng.

---

## 2. HRM — Điều động nhân viên và QLTT (quản lý trực tiếp tạm thời)

**Khái niệm:** HCNS lập **lệnh điều động** cho một nhân viên (nơi đến, dự án liên quan, từ ngày–đến ngày, người **QLTT**). Lệnh gửi duyệt qua Quy trình (mặc định QT-DD-NV, chọn ở cài đặt HRM). Khi hồ sơ Quy trình hoàn thành, lệnh **Có hiệu lực**: trong khoảng ngày điều động, **quản lý trực tiếp của nhân viên = QLTT**; ngoài khoảng quay về quản lý cũ (tính **động theo ngày**, không có tác vụ đổi qua đổi lại; cây sơ đồ tổ chức KHÔNG bị đổi, chỉ có nhãn "QLTT: Tên (dd/mm–dd/mm)").

**Trạng thái lệnh:** `DRAFT` (nháp) → `PENDING` (chờ duyệt) → `EFFECTIVE` (có hiệu lực) | `REJECTED` | `CANCELLED`; hiển thị thêm `EXPIRED` khi quá `đến ngày`. Hồ sơ Quy trình hoàn thành → EFFECTIVE; từ chối → REJECTED; huỷ → CANCELLED; hồ sơ mở lại → về PENDING và gỡ QLTT; huỷ hiệu lực → về DRAFT.

**Route (quyền `hrm.secondment.manage`, chỉ HCNS/admin):**
| Route | Việc |
|---|---|
| `GET /secondments`, `GET /secondments/:id` | Danh sách (lọc, tìm), chi tiết kèm lịch sử |
| `POST /secondments` | Tạo lệnh (nhân viên, nơi đến, `projects[]` tối đa 20 `{id,label}`, từ/đến ngày, QLTT, quy trình, lý do) |
| `POST /secondments/:id/submit` | Gửi duyệt: mở hồ sơ Quy trình **thay nhân viên** (nhân viên là người khởi tạo vai S, bước khởi tạo tự xong; "HCNS … tạo thay" ghi trong hồ sơ) |
| `POST /secondments/:id/dates` | Sửa ngày sau khi duyệt, KHÔNG cần duyệt lại; chỉ kéo dài/rút ngắn; không đổi nhân viên hay QLTT; có lịch sử |
| `POST /secondments/:id/projects` | Đổi dự án liên quan (chỉ là thông tin lưu trữ, không ảnh hưởng quyền/người duyệt) |
| `POST /secondments/:id/end-early` | Kết thúc sớm (kèm lý do) |
| `POST /secondments/:id/cancel`, `/sync` | Huỷ (huỷ luôn hồ sơ đang chạy); đối soát trạng thái với hồ sơ Quy trình |
| `GET /secondments/context`, `/procedure-options`, `PUT /secondments/settings` | Danh sách nhân viên/QLTT chọn được, danh sách quy trình, cài quy trình mặc định |

Lỗi: hai lệnh chồng ngày cho cùng nhân viên (đang chờ hoặc có hiệu lực) → HTTP 409 tiếng Việt. Dự án liên quan nhận id UUID **bất kỳ hình dạng 8-4-4-4-12 hex** (dự án nhập từ dữ liệu cũ DA-IMP-* có id không đúng chuẩn RFC-4122: nếu mobile tự kiểm id phía app thì **đừng ép version/variant**).

### 2.1 Luật người duyệt đơn từ khi có QLTT (mobile hiển thị người duyệt, nút duyệt, danh sách)
- **Theo NGÀY CỦA ĐƠN:** ngày của đơn nằm trong khoảng điều động → **QLTT** là quản lý trực tiếp/người duyệt; ngoài khoảng → quản lý cũ. **Đơn nhiều ngày tính theo ngày BẮT ĐẦU của đơn** (thứ tự lấy ngày: `from_date`, `work_date`, `request_date`, `from_at`, ngày tạo); một đơn chỉ có MỘT người duyệt cho cả đơn.
- Đơn **đã duyệt/đã từ chối**: giữ nguyên người đã xử lý. Đơn **đang chờ duyệt** có ngày trong khoảng: **chuyển sang QLTT** (kể cả lệnh làm muộn với ngày bắt đầu trong quá khứ); QLTT nhận một thông báo gộp "Đơn chờ duyệt chuyển sang bạn". Lệnh huỷ/rút ngắn → đơn đang chờ tự quay về quản lý cũ.
- **Quản lý cũ** trong khoảng đó: vẫn XEM đơn/công việc của nhân viên nhưng **không có trong "Chờ tôi duyệt", không có nút duyệt, không nhận thông báo**, server từ chối nếu cố duyệt. **HCNS có quyền duyệt toàn tenant (`hrm.request.approve.all`) không đổi**: vẫn thấy và duyệt mọi đơn.
- `GET request-direct-approvers` trả thêm `actingManagerUserId` (người QLTT của đơn nếu có); `GET /capabilities` trả thêm `userId` và nhận `?fresh=1` (bỏ cache năng lực).
- Danh sách "Chờ tôi duyệt", số đếm các thẻ loại đơn, và `GET /tasks/pending` (Bàn làm việc) dùng cùng một nguồn nên số khớp nhau. `tasks/pending` nay trả `total` đúng (trước đây bị cắt theo `limit`).
- Quy trình (Procedure): bước "Quản lý trực tiếp của người khởi tạo" tính theo ngày bước kích hoạt; hồ sơ đang chờ ở bước đó mà chưa ai quyết định thì tự giao lại cho QLTT khi lệnh có hiệu lực (`POST internal/initiators/:userId/refresh-managers`, nội bộ).
- Chưa xét QLTT ở Lịch, CRM, Kho, Bảo trì, báo cáo chấm công (chỉ đơn từ và Quy trình, theo yêu cầu).

---

## 3. HRM — Bảng công và chấm công

- **Ô công ngày có đơn nghỉ nửa ngày:** hiển thị **đúng công thực tế theo giờ chấm** (ví dụ 0.49, KHÔNG làm tròn lên 0.5). Đỏ khi đi trễ hoặc chưa đủ công của nửa còn lại (nghỉ không lương: kỳ vọng = công ngày − 0.5; nghỉ có lương: công đã gồm cả nửa nghỉ). Về sớm do phần nghỉ bao phủ không tính. Xanh khi đủ. `workdayUnits` của server đã đúng; mobile chỉ dùng số đó, không thay bằng số ngày của đơn.
- **Điều chỉnh chấm công của HR:** `POST /attendance-events/adjust` (quyền `hrm.attendance.adjust`): trong một lần có thể huỷ các lần chấm sai (`voidEventIds`, tối đa 50) và thêm giờ chấm đúng (`punches`, tối đa 10). Lần chấm bị huỷ không bị xoá: đánh dấu `voided_by_correction_id` ("đã huỷ bởi điều chỉnh của HR") và còn trong lịch sử; công của ngày tính lại. Huỷ giờ vào mà chỉ còn giờ ra → ngày đó **thiếu giờ vào** (bất thường) cho tới khi thêm giờ vào đúng. Kỳ đã chốt công thì không điều chỉnh được.
- Làm thêm cuối tuần, ngày lễ sắp tới hiển thị `L`, chốt đơn từ tính công, chấm đỏ đơn chờ duyệt: như tài liệu đợt trước.

---

## 4. Chat nội bộ (lõi) — `/api/platform/v1/chat`

Tính năng mới của đợt này (cộng dồn với tài liệu trước):
- **Đánh dấu đã đọc tất cả:** `POST /conversations/read-all` → `{ count }` (xử lý theo lô một giao dịch, gỡ cả dấu "đánh dấu chưa đọc", kể cả cuộc tắt thông báo; bấm lặp trong 2 giây trả `count: 0`).
- **Tên gợi nhớ (chỉ người đặt thấy):** `GET /aliases`, `PUT /aliases/:userId {alias: string|null}` (≤60 ký tự). Chỉ dùng hiển thị ở chat 1-1 và danh sách "Mọi người"; **không áp** cho tên người gửi trong nhóm, `@`, thông báo.
- **Nhắc hẹn (reminders):** `GET/POST /reminders/conversations/:conversationId`, `PATCH/DELETE /reminders/:reminderId`: tiêu đề, giờ (tương lai, tối đa 5 năm), lặp (không/ngày/tuần/tháng, giờ VN), phạm vi (chỉ mình / cả hội thoại), tối đa 100 chưa xong mỗi hội thoại. Đến giờ phát thông báo chuông `core.chat.reminder.due` (link `/chat/<id>`).
- **`@all`:** token đặc biệt id `00000000-0000-0000-0000-000000000000` trong danh sách `mentions` của tin. Dùng được ở **nhóm ≥2 người và cuộc chung "Tất cả nội bộ"**, KHÔNG ở chat 1-1. Gửi `@all` ở 1-1 thì server bỏ qua êm (tin vẫn gửi). Client cũ không hiểu token thì hiển thị như chữ thường. **Luật tắt thông báo thống nhất:** người bị `@tên` hoặc `@all` **luôn nhận** thông báo (toast/push, số chưa đọc, chấm @) dù đã tắt hội thoại; người gửi không tự nhận; sửa tin thêm `@all` chỉ báo một lần.
- **Cuộc chung đổi ảnh/tên:** quyền `core.chat.company.manage` (admin tenant tự đủ). `ChatConversationView.canManage` cho biết người xem có quyền; ảnh và tên dùng route nhóm hiện có (`PATCH /conversations/:id`, ảnh đại diện) cho `kind: 'company'`.
- **Giới hạn tốc độ gửi tin:** tối đa **60 tin / 10 giây / người**, quá thì HTTP 429 tiếng Việt. App cần xử lý 429 (hiện "Gửi quá nhanh", cho gửi lại), không retry vòng.
- **Chống gửi trùng:** gửi lại cùng `clientId` trong 2 ngày trả đúng tin cũ (không tạo tin mới). Bắt buộc dùng **clientId ổn định cho mỗi tin** khi retry sau lỗi mạng.
- **Chat 1-1 đã ẩn:** mở lại bằng `POST conversations/direct` thì tự hiện lại.
- **Tin xoá/thu hồi:** thông báo đã phát cho tin đó bị xoá khỏi danh sách thông báo; xoá tin không bao giờ tạo/đẩy lên đầu một thông báo.
- Danh sách trả cuộc ghim lên đầu; `unreadTotal` đã cộng cuộc "đánh dấu chưa đọc" là 1 và bỏ cuộc tắt thông báo: **không cộng thêm phía app**. Tín hiệu `core.chat.changed` có `change: 'prefs.changed'` (chỉ gửi cho chính người đổi tuỳ chọn): tải lại danh sách; bỏ qua nếu vừa tự đổi trong ~3 giây.
- Tín hiệu "đã nhận" (delivered) nay chỉ gửi cho **người gửi tin** (không gửi cả nhóm).
- Chọn thành viên nhóm theo phòng ban: `GET /api/platform/v1/people/organization` (đơn vị, chức danh, người; cùng quyền danh bạ).

---

## 5. Chat công việc và Trao đổi chung của dự án — `/api/workspace/v1`

**Phạm vi mới (QUAN TRỌNG):** là **thành viên dự án** thì thấy và nhận chat của **mọi công việc trong dự án** và **"Trao đổi chung" của dự án** (không còn chỉ người phụ trách/cùng thực hiện). Người ngoài dự án nhận 404.

- **Hộp thư:** `GET /chat-inbox` có hai kiểu phân trang: theo mốc (`before`, `limit`, trả `hasMore`, `nextBefore`; kiểu cũ) và **theo số trang** (`page`, `limit`, `q` tìm không dấu, `filter` = `all|unread|mentions`, `projectId`): trả thêm `total`, `page`, `pageCount`, `pageSize`. Ghim lên đầu trang 1. `GET /chat-inbox/projects` danh sách dự án để lọc. `ChatInboxItem` thêm `kind` (`work_item` mặc định | `project`), `muted`, `mutedUntil`, `pinnedAt`, `markedUnread`, `alias`, `mentionsMe`. Với `kind: 'project'`, `workItemId` là **id dự án** (và tiêu đề "Trao đổi chung · tên dự án"); mọi route theo `:workItemId` dùng được cho cả hai.
- **Tuỳ chọn kênh:** `PATCH /chat-inbox/:workItemId/prefs` (`pinned`, `muted` + `mutedUntil`, `markedUnread`, `hidden`, `alias` ≤100 ký tự), `POST /chat-inbox/:workItemId/delete` (xoá hội thoại phía mình, 204), `POST /chat-inbox/:workItemId/read` (đọc nhẹ, 204), **`POST /chat-inbox/read-all`** → `{ count }` (tất cả kênh công việc + dự án, theo lô).
- **Tin:** gửi nhận thêm `attachmentDocumentIds`, `replyToMessageId`; được phép CHỈ có tệp; thêm biểu cảm `PUT chat/messages/:id/reaction` (`like|love|haha|wow|sad|angry`, null bỏ), ghim `PUT/DELETE chat/messages/:id/pin` (tối đa 5), tìm `GET chat/:entityType/:entityId/search?q=`; `entityType` là `work_item` hoặc `project`. **Xoá tin là xoá hẳn** (không còn dòng "đã thu hồi"): dọn luôn tệp tham chiếu, biểu cảm, ghim; tin khác từng trả lời tin đó hiển thị "đã xoá" không lộ nội dung. Giới hạn tốc độ 60 tin/10 giây/người (429).
- **Nhắc hẹn chat công việc/dự án:** `GET/POST /chat-reminders/:entityType/:entityId`, `PATCH/DELETE /chat-reminders/:id`. Thấy: ai xem được dự án; tạo: thành viên dự án; sửa/xoá: người tạo hoặc quản lý dự án; "chỉ mình tôi" không lộ cho người khác. Đến giờ báo **chuông** `workspace.chat.reminder.due` (link `/dashboard#chat/work/<id>`).
- **`@all`** ở chat công việc/dự án: gửi tới mọi thành viên dự án, trừ người gửi; vượt qua tắt thông báo (luật mục 4).
- **Tệp mồ côi:** `POST /documents/:id/discard-chat-upload` (bỏ tệp vừa tải lên chưa gửi; của chính mình, trong 2 giờ, chưa gắn tin).
- **Công việc của tôi:** ba route my-work nhận `focus=open|overdue|completed_week`.
- Tín hiệu `workspace.chat.changed` thêm `change: 'prefs'` (chỉ cho chính người đổi, không mang tin): chỉ **tải lại hộp thư**, đừng tải lại luồng đang mở (sẽ vô tình đánh dấu đã đọc). Sau "Đánh dấu chưa đọc" hoặc "Ẩn", **không** gọi `read`/refetch luồng mở.

---

## 6. Thông báo (chuông) và push — LOGIC MỚI

**Mọi tin chat đều KHÔNG báo ở chuông** (đã có số chưa đọc + chấm @ ở icon chat). Ngoại lệ BÁO CHUÔNG:
- **Trao đổi chung của dự án** (tin mới và nhắc tên),
- **Nhắc hẹn** (chat nội bộ `core.chat.reminder.due`, chat công việc `workspace.chat.reminder.due`),
- bình luận hồ sơ Quy trình (nhắc tên), và mọi thông báo ngoài chat (đơn từ, quy trình, tài chính...).

Thông báo chuông của chat đã dọn khỏi DB. Bỏ thông báo "Tài liệu đã được phát hành" (không còn phát).
- **Xoá/thu hồi tin → thông báo chuông đã phát cho tin đó biến mất** (chat lõi, trao đổi dự án, bình luận Quy trình). Mobile làm mới danh sách thông báo khi nhận tín hiệu tổng hợp; thông báo chuông cập nhật có cờ `toastEnabled:false` thì **không bật toast**.
- **Web Push (đóng hẳn app):** chat công việc và dự án nay cũng có push như chat nội bộ: tiêu đề "Tên người gửi · CV005 · Báo giá" (dự án: "… · Trao đổi chung · mã dự án"), thêm "nhắc đến bạn" khi bị `@`, đoạn trích 100 ký tự; người nhận = thành viên dự án trừ người gửi và người tắt kênh, riêng người bị `@tên`/`@all` luôn nhận; thẻ (tag) theo tin; **tin bị xoá → thông báo cùng thẻ bị thay bằng "Tin nhắn đã được xoá"**. Bấm thông báo mở `/dashboard#chat/work/<id công việc hoặc dự án>`. Push cho **FCM (mobile)** chưa có cho chat công việc/dự án: nếu mobile cần, báo lại để làm; hiện app nên dựa vào tín hiệu realtime + đồng bộ khi mở app.
- Liên kết thông báo trao đổi mở `#chat/work/<id>`; thông báo lệnh điều động mở `/modules/hrm/secondments?order=<id>`.

---

## 7. Realtime

- `core.chat.changed`: thêm `change = 'prefs.changed'`; `workspace.chat.changed`: thêm `change = 'prefs'`. `realtime-api` cũ coi loại lạ là lỗi, nên phải deploy cùng lúc; app bản cũ bỏ qua loại lạ êm.
- Tín hiệu "đã xem/đã nhận" ở nhóm lớn đã được gộp/giảm (hiệu năng); app đừng tải lại danh sách cho mỗi tín hiệu: **làm mới đúng cuộc** theo tín hiệu và gộp (debounce ~300 ms, tối đa chờ 2 giây). Khi realtime khởi động lại, **rải ngẫu nhiên 0–2 giây** trước khi tải lại (tránh 300 máy cùng gọi một lúc).
- Hiệu năng đã đo (300 người đồng thời): tin tới người cuối sau ~1,6 giây; nhóm 50 người 20 tin/giây độ trễ p95 < 0,5 giây.

---

## 8. Quy trình / Tài chính / Workspace (đợt trước, nhắc lại)

- Huỷ ghi sổ phiếu từ quy trình: `POST /v1/vouchers/:id/unpost-source` (Tài chính, quyền `finance.voucher.source.unpost`); hồ sơ Quy trình và công việc liên kết mở lại; sự kiện `finance.voucher.unposted`, `procedure.instance.reopened`.
- Quy trình: sửa/xoá trao đổi (`PATCH/POST .../comments/:commentId[/delete]`), xoá tài liệu hồ sơ (`POST .../attachments/:attachmentId/delete`); ai tham gia hồ sơ (kể cả quyền xem toàn bộ hồ sơ) xoá/bổ sung được tài liệu. Xoá bình luận phát `procedure.comment.deleted`.

---

## 9. Giao diện / hành vi nên đồng bộ trên mobile

- Ô nhập tin nhắn **mặc định 2 dòng**, giãn tới ~9 dòng; Enter gửi, Shift+Enter (mobile: nút xuống dòng) xuống dòng.
- Chat công việc/dự án có đủ: trả lời, biểu cảm, đã xem, "đang nhập", đính kèm/ảnh (lưới ảnh), tìm tin, ghim tin (≤5), chuyển tiếp, sao chép, bấm avatar mở chat 1-1, menu nhấn giữ (thay cho chuột phải).
- Menu hội thoại (nhấn giữ): ghim, đánh dấu chưa đọc/đã đọc, thêm vào nhóm (chat 1-1), tắt thông báo (1 giờ, 4 giờ, đến 8:00 sáng mai, đến khi mở lại), ẩn, xoá hội thoại (phía mình), đổi tên gợi nhớ (1-1 và công việc), đổi tên nhóm. Ẩn: cuộc ẩn hiện lại khi có tin mới hơn mốc ẩn hoặc khi người đó mở/gửi tin.
- Logo mặc định SVG mới; favicon/icon thông báo mới (`/brand-icon-192.png`, `/brand-icon-512.png`).

---

## 10. Việc cần nhóm mobile làm (tóm tắt)

1. Gửi **một** request đăng nhập mỗi lần bấm; xử lý 429 (đăng nhập và gửi tin); refresh token tuần tự, lưu token mới ngay.
2. Hộp thư tab Dự án & Công việc: dùng phân trang theo số trang + tìm + lọc; hiển thị kênh `kind: 'project'`; "Đánh dấu đã đọc tất cả".
3. `@all` (token id toàn số 0), luật nhận thông báo `@` vượt tắt kênh; tin chỉ có tệp hợp lệ; `clientId` ổn định khi retry.
4. Xử lý tín hiệu `prefs`/`prefs.changed`; làm mới theo cuộc, debounce, jitter khi reconnect.
5. Đơn từ: hiển thị người duyệt theo `actingManagerUserId`; danh sách "Chờ tôi duyệt" và `tasks/pending` lấy từ server (đã loại đơn thuộc QLTT khác); ô công hiển thị theo `workdayUnits`, không làm tròn theo số ngày của đơn.
6. (Nếu cần) màn Điều động cho HCNS trên app: dùng các route mục 2.
7. Báo lại nếu cần push FCM cho chat công việc/dự án.

## 11. Cần deploy và DB

Migration mới (migrator tự áp lúc deploy): core `0026`–`0030`, hrm `0095`–`0096`, workspace `0047`–`0048`, cùng các migration đợt trước (core `0022`–`0025`, workspace `0044`–`0046`, finance `0013`, procedure `0016`). Nên đặt DB tenant `max_connections=300` (đã cấu hình trong compose).
