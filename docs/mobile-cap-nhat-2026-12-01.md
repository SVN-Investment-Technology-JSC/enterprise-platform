# Yêu cầu cập nhật app mobile: các thay đổi ngày 01/12/2026

Tài liệu cho nhóm app mobile. Mỗi mục ghi rõ app cần làm gì, API hoặc sự kiện nào đổi, và trạng thái hiện tại.
Mọi API gọi bằng `Authorization: Bearer <token>`; request ghi bằng Bearer không cần mã CSRF (như chat hiện nay).
Chữ hiển thị tiếng Việt có dấu, ngày dd/MM/yyyy, múi giờ Asia/Ho_Chi_Minh.

Trạng thái: **Đã có trong code** (đã viết và chạy test, chưa deploy), **Đang làm** (chưa xong), **Chỉ web** (mobile không cần làm).
Chưa mục nào được deploy. Thứ tự deploy đề xuất ở cuối tài liệu.


## Đọc trước: mobile cần làm gì

**Giả định:** source app mobile đang ở bản **trước** các thay đổi này (trước 01/12/2026; riêng chat, đợt xoá lịch sử/ảnh nhóm
vào code ngày 30/11/2026). Vì vậy nhiều mục dưới đây là **chức năng mới app chưa có**, không chỉ là chỉnh sửa. Bảng sau
cho biết mỗi mục thuộc loại nào; nhóm mobile đối chiếu với source của mình, mục nào app đã có rồi thì chỉ chỉnh theo phần "việc cần làm".

| # | Mục | Loại với app cũ | Việc mobile cần làm | Ưu tiên |
|---|---|---|---|---|
| 1 | Lịch biểu (mục 1) | **Làm mới hoàn toàn** (app chưa có màn này) | Màn Lịch biểu, form tạo/sửa lịch, phòng họp, phản hồi lời mời, cài đặt (nếu quản lý), deep link `/calendar?event=` | Cao |
| 2 | Thông báo Lịch biểu (1.5) | **Làm mới** (loại thông báo mới) | Hiện module `calendar` trong chuông, mở đúng lịch khi bấm | Cao |
| 3 | Chat: tin bị thu hồi (2.1) | **Chỉnh hành vi** (app có FCM chat từ 12/11, chưa biết `chat.recalled`) | Xử lý `data.type = chat.recalled`, đặt thẻ `ep-chat:<messageId>`, xoá thông báo cục bộ | Cao |
| 4 | Mạng nội bộ: bài mới trên Tường công ty (2.2) | **Chỉnh nhỏ** | Hiện loại thông báo mới `social.wall.post.published` trong chuông, tuỳ chọn tắt được | Trung bình |
| 5 | Quy trình: "không cần duyệt nữa" (2.3) | **Chỉnh nhỏ** | Hiện loại thông báo `procedure.approval.not_required` | Trung bình |
| 6 | HRM: sửa đơn đang chờ duyệt (3.1) | **Làm mới** (hai thao tác mới) | Nút "Chỉnh sửa" cho người duyệt, "Chỉnh sửa đơn" cho người nộp, hiện thay đổi trước/sau | Cao |
| 7 | HRM: bỏ "Trả lại", "Hủy phê duyệt" quay về "Chờ duyệt" (3.2) | **Chỉnh hành vi cũ** | Bỏ nút Trả lại nếu có; sau hủy phê duyệt đơn hiện "Chờ duyệt" | Cao |
| 8 | HRM: nhiều người duyệt ANY/ALL (3.3) | **Làm mới** hiển thị | Hiện trạng thái từng người duyệt và ghi chú chế độ | Trung bình |
| 9 | HRM: lọc Duyệt đơn theo ngày áp dụng (3.4) | **Chỉnh hành vi cũ** | Đổi quy tắc giao khoảng ngày nếu app có bộ lọc ngày | Thấp |
| 10 | Chat: xoá lịch sử phía mình, kho chia sẻ, ảnh nhóm (mục 4) | **Làm mới nếu app chưa có** (code ngày 30/11) | Ba thao tác mới của hội thoại | Trung bình |
| 11 | Dự án, Bảng chấm công (mục 5) | **Chỉ web** | Không cần làm | Không |
| 12 | Quy trình: xem trước tệp (mục 5) | **Tuỳ chọn** | Có route mới cấp URL xem trước; dùng nếu muốn xem tệp ngay trong app thay vì mở ngoài | Thấp |

Cách dùng tài liệu: đọc cột "Loại"; mục "Làm mới" cần thiết kế màn/luồng mới, mục "Chỉnh" chỉ đổi hành vi hay thêm xử lý nhỏ.
Kiểu dữ liệu chính xác nằm ở các file `packages/contracts/*` được trích dẫn trong từng mục; khi có khác biệt giữa tài liệu và contract, **contract là chuẩn**.

---

## 1. Lịch biểu (tính năng mới, ưu tiên cao)

Trạng thái: **Đã có trong code**. Chạy trong core, không phải phân hệ riêng: không có `/modules/calendar`.

### 1.1. Vị trí trong app
- Là một **ứng dụng ở cuối danh sách ứng dụng** (mã hiển thị `LB`, tên "Lịch biểu"), không nằm trong nhóm "Cá nhân".
- Không có trong danh mục phân hệ (`/api/platform/v1/modules/catalog`), nên app phải tự thêm mục này.
- Chỉ hiện khi người dùng có quyền `core.calendar.read`, hoặc là quản trị tenant (`tenant.manage`). Danh sách quyền lấy từ
  `GET /api/auth/v1/me` (`principal.permissions`).

### 1.2. Quyền (đều là action trong nhóm "Lịch biểu")
| Quyền | Ý nghĩa |
|---|---|
| `core.calendar.read` | Xem lịch của mình, lịch được mời, lưới phòng họp |
| `core.calendar.create` | Tạo, sửa, xoá lịch của mình |
| `core.calendar.room.book` | Đặt phòng họp |
| `core.calendar.view_team` | Xem lịch cấp dưới và thành viên đơn vị mình làm trưởng |
| `core.calendar.view_all` | Xem lịch mọi người |
| `core.calendar.event.manage` | Sửa, xoá lịch do người khác tạo |
| `core.calendar.settings` | Cấu hình Lịch biểu |

Quyền cao bao hàm quyền thấp: `view_all` > `view_team` > `read`; `create`, `room.book`, `event.manage`, `settings` đều bao hàm `read`.
Mobile chỉ dùng để ẩn/hiện nút; **máy chủ mới là nơi quyết định** (trả 403 nếu không đủ quyền).
Quyền mới có hiệu lực ở phiên đăng nhập kế tiếp hoặc sau khi phiên làm mới; không cần mobile xử lý riêng.

### 1.3. API (`/api/platform/v1/calendar`, kiểu dữ liệu đầy đủ ở `packages/contracts/calendar/src/lib/contracts-calendar.ts`)
| Route | Việc |
|---|---|
| `GET scope` | `CalendarScope`: `selfUserId`, `canViewAll`, `canManage`, `canBookRooms`, `people[]` (người được xem lịch, kèm `relation`: SELF/SUBORDINATE/OTHER, đơn vị, chức danh) |
| `GET people-tree` | `CalendarPeopleTree`: cây đơn vị + người, để chọn người tham gia (mọi người dùng đọc được) |
| `GET items?from&to&userIds&sources&typeIds` | `CalendarItemsResponse`: các mục hiển thị trên lịch (đã gộp lịch tự tạo và dữ liệu HRM, đã che theo quyền). `userIds`, `sources`, `typeIds` là chuỗi phân cách bằng dấu phẩy. Tối đa 200 người mỗi lần. Khoảng xem tối đa 400 ngày |
| `GET events/:id` | `CalendarEvent` đầy đủ |
| `POST events` | Tạo lịch (`SaveCalendarEventRequest`) |
| `PUT events/:id` | Sửa lịch (áp dụng cho cả chuỗi lặp) |
| `DELETE events/:id?occurrenceStart=<ISO>` | Xoá lịch; có `occurrenceStart` thì chỉ xoá lần lặp đó. Trả 204 |
| `POST events/:id/respond` | Phản hồi lời mời: `{ "response": "ACCEPTED" \| "DECLINED" \| "TENTATIVE" }` |
| `GET rooms/bookings?from&to&roomIds` | Lịch đặt phòng (lưới phòng họp theo tuần). Tối đa 93 ngày |
| `GET settings` | Loại lịch, phòng họp, công cụ hỗ trợ, nguồn tự động, nhắc trước mặc định, giờ hiển thị |
| `PUT settings`, `POST/PUT/DELETE settings/event-types`, `settings/rooms`, `settings/tools` | Cấu hình (cần `core.calendar.settings`) |
| `GET/POST/PUT/DELETE attendee-groups` | Nhóm người tham gia lưu sẵn của cá nhân |

### 1.4. Hành vi cần làm đúng
- **Nguồn mục lịch** (`CalendarItem.source`): `EVENT` (lịch tự tạo, gồm lịch họp), `LEAVE` (nghỉ phép), `TRIP` (công tác), `BIRTHDAY`, `HOLIDAY`.
  Bốn nguồn sau lấy từ HRM, chỉ gồm đơn **đã duyệt**. Màu lấy từ `CalendarItem.color`; bật/tắt từng nguồn do cấu hình.
- **Mặc định xem ai:** chưa chọn người nào thì xem mọi người trong `scope.people` (nhân viên thường chỉ có mình; quản lý thêm cấp dưới).
  Khi xem nhiều người, hiện tên người **đứng trước** nội dung: `Trần Quốc Vương: Công tác: Bình Phước`. Sinh nhật không lặp tên.
- **Mục che (`masked: true`)**: hiện "Bận", không mở chi tiết. Lịch `isPrivate` chỉ người tạo thấy; lịch `isAnonymous` người không tham gia chỉ thấy "Bận".
- **Lịch cả ngày:** gửi `00:00` ngày đầu đến `23:59` ngày cuối; khi đọc, giờ kết thúc đúng 00:00 hiểu là mốc loại trừ (ngày cuối là ngày hôm trước).
- **Lịch lặp:** `recurrence { frequency NONE|DAILY|WEEKLY|MONTHLY|YEARLY, interval, byWeekday[0=CN..6=T7], until, count }`. Tối đa 2 năm. Sửa lịch lặp áp dụng cả chuỗi.
- **Vai trò trong lịch:** chủ trì (`HOST` / `hostUserIds`), hỗ trợ (`supportUserIds`), tham gia (`attendeeUserIds`); mỗi người có `response`. Một người chỉ giữ một vai trò, ưu tiên chủ trì > hỗ trợ > tham gia.
- **Chọn người tham gia theo cây đơn vị**: tích đơn vị là chọn mọi người trong đơn vị và đơn vị con; có tab "Nhóm người dùng" (`attendee-groups`). Gửi lên server là danh sách người, không gửi đơn vị.
- **Đặt phòng trùng giờ** trả **409** với body `{ code: "ROOM_CONFLICT", message, conflicts[] }` (kể cả các lần lặp trong 2 năm). App phải hiện lỗi này rõ ràng.
- **Link đơn từ trong mục LEAVE/TRIP** (`CalendarItem.link`): đơn của chính mình mở màn "Đơn từ của tôi" (`/modules/hrm/requests?request=<id>`);
  đơn của người khác mở màn Duyệt đơn (`/modules/hrm/approvals?type=leave|business_trip&request=<id>`). HRM tự kiểm quyền xem đơn đó.
- **Lỗi** trả dạng `{ statusCode, code, message }`, `message` tiếng Việt, hiện thẳng cho người dùng.

### 1.5. Thông báo của Lịch biểu
Năm loại sự kiện: `core.calendar-event.invited|updated|cancelled|responded|reminder` (payload `CoreCalendarEventPayload`).
- Hiện trong **chuông thông báo** với module `calendar` (nhãn "Lịch biểu"); category `calendar` (mời, sửa, huỷ, phản hồi) và `calendar-reminder` (nhắc giờ họp, mức ưu tiên cao hơn).
- **Deep link:** `/calendar?event=<id>[&at=<ISO lần lặp>]`. App phải mở màn chi tiết lịch đó. `at` là lần lặp của lịch lặp.
- Huỷ cả chuỗi lịch thì các thông báo mời/nhắc cũ của lịch đó đổi chữ thành "Lịch đã bị huỷ"; huỷ một lần lặp thì chỉ có thông báo huỷ.
- Nhắc trước giờ họp do máy chủ gửi mỗi phút, không trùng.
- **Chưa có push FCM cho thông báo lịch** (Web Push/FCM hiện chỉ có cho chat). Mobile sẽ thấy thông báo lịch trong chuông; cần push thì phải làm thêm ở máy chủ. Báo lại nếu app cần.

### 1.6. Chưa làm (giai đoạn sau)
Tab Phương tiện, đồng bộ lịch ngoài (Google/Outlook), sửa riêng một lần lặp, chia sẻ lịch cho người ngoài phạm vi quản lý.

---

## 2. Thông báo đẩy và thông báo trong chuông

### 2.1. Chat: tin bị thu hồi (**Đã có trong code**, ảnh hưởng app mobile)
- Thu hồi tin nhắn không còn để lộ nội dung trong **chuông thông báo** (thông báo "nhắc đến bạn" của tin đó bị gỡ nội dung) và trong **thông báo đẩy**.
- **FCM:** máy chủ gửi bản thay thế cùng thẻ với thông báo của tin gốc: Android `notification.tag` và iOS `apns-collapse-id` = `ep-chat:<messageId>`.
  Tiêu đề bản thay thế: **"Tin nhắn đã được thu hồi"**, thân rỗng. `data`: `type = "chat.recalled"`, `module = "chat"`, `conversationId`, `messageId`, `targetId`, `deepLink`, `webLink`.
- **Việc mobile cần làm:**
  1. Khi app đang mở (foreground) nhận `data.type = "chat.recalled"`, **xoá thông báo cục bộ hoặc toast** của tin có `messageId` đó (nếu app tự hiển thị).
  2. Bảo đảm thẻ thông báo của tin chat mới là `ep-chat:<messageId>`, để bản thay thế ghi đè được thông báo cũ (chỉ thay được thông báo của tin gửi từ bản có thẻ trở đi).
  3. Thông báo người dùng đã đọc hoặc đã chụp lại thì không rút được.

### 2.2. Mạng nội bộ: bài mới trên Tường công ty (**Đã có trong code**)
- Bài thường đăng lên **Tường công ty** nay báo cho **mọi người dùng** của công ty (mức thông tin, tắt được trong tuỳ chọn thông báo).
  Sự kiện `social.wall.post.published`; payload có `postId`, `authorName`, `title?`, `excerpt?` (tối đa 120 ký tự), `origin` (`direct|approved|scheduled`).
- Người đã được nhắc tên trong bài không nhận thêm thông báo này (đã có thông báo nhắc tên riêng).
- Mobile: hiện đúng thông báo này trong chuông; tuỳ chọn thông báo (module Mạng nội bộ) tắt được.

### 2.3. Quy trình: "không cần duyệt nữa" (**Đã có trong code**)
- Sự kiện `procedure.approval.not_required`: khi phê duyệt của một bước không còn cần nữa (ví dụ một người duyệt khác đã duyệt đủ theo chế độ "một trong các người"), người còn lại nhận thông báo "không cần duyệt nữa".
- Mobile: hiện thông báo như thông báo thường, bấm vào mở hồ sơ.

---

## 3. HRM: đơn từ (**Đã có trong code**)

### 3.1. Sửa đơn đang chờ duyệt
Hai route mới (đều trong HRM, cần đúng quyền như duyệt/tạo đơn):
- `POST /api/hrm/v1/requests/:kind/:id/revise`: **người duyệt** đang được giao sửa nội dung đơn (nút "Chỉnh sửa"). Body `ReviseHrmRequestPayload`: các trường sửa + `approve?: boolean` (`true` = "Lưu và phê duyệt"), `note?`, `idempotencyKey?`.
- `POST /api/hrm/v1/requests/:kind/:id/edit`: **người nộp** sửa đơn đang chờ duyệt của chính mình (nút "Chỉnh sửa đơn"). Body `OwnerReviseHrmRequestPayload`: các trường sửa + `expectedUpdatedAt?` (chống ghi đè khi đơn đã đổi).
- Trường sửa (`ReviseHrmRequestFields`, **trường không gửi giữ giá trị cũ**): `fromAt`, `toAt` (nghỉ phép, làm thêm giờ, công tác; dạng `YYYY-MM-DDTHH:mm` giờ địa phương), `fromDate`, `toDate` (đổi ca), `punches[{kind IN|OUT, at}]` (giải trình công), `reasonId`, `description`, `destination` (công tác), `leaveTypeId`, `attachmentFileId` (nghỉ phép), `requestedShiftId` (đổi ca).
- Giá trị mới được kiểm bằng đúng quy tắc khi tạo đơn. Kết quả `HrmRequestRevisionResult`: danh sách `changes[{field,label,before,after}]` và `approved`.
- Mobile: thêm thao tác sửa cho người nộp (đơn chờ duyệt) và cho người duyệt; hiện danh sách thay đổi trước/sau; xử lý lỗi 409/400 theo `message`.

### 3.2. Thay đổi trạng thái và thao tác duyệt
- **Bỏ "Trả lại"** (không còn thao tác này). Quyết định duyệt còn: `approve`, `reject`, `cancel`, `reverse`.
- **"Hủy phê duyệt"** (`reverse`) một đơn đã duyệt: đơn **quay về trạng thái "Chờ duyệt"** (không có trạng thái mới), các bước duyệt phải làm lại. Ô trao đổi/ý kiến của đơn luôn mở, không bị khoá theo trạng thái.
- Gọi qua `POST /api/hrm/v1/requests/:kind/:id/actions`.
- Mobile: bỏ nút "Trả lại" nếu có; sau khi hủy phê duyệt hiển thị lại là "Chờ duyệt".

### 3.3. Nhiều người duyệt, chế độ "một trong" hoặc "tất cả"
- Đơn có từ 2 người duyệt có chế độ `directApprovalMode`: `ANY` (mặc định, một người duyệt là đủ) hoặc `ALL` (mọi người/chức danh đều phải duyệt). Trường vắng mặt hiểu là `ANY`.
- Đơn qua quy trình có thêm `procedureApprovalNotes[]` (tóm tắt, ví dụ "Bước 2 "Phê duyệt": 2 người phê duyệt, cả hai phải duyệt"); vắng khi không có bước nhiều người.
- Danh sách người duyệt và trạng thái từng người có ở view đơn: `request-workflows/approvers` (POST) và `request-direct-approvals` (GET).
- Mobile: hiện trạng thái duyệt của từng người (đã duyệt/chờ/không cần nữa) và ghi chú chế độ ANY/ALL.

### 3.4. Bộ lọc khoảng ngày trong màn Duyệt đơn
- Lọc theo khoảng ngày giờ tính theo **ngày áp dụng của đơn**, không phải ngày gửi: đơn từ 29/11 đến 02/12 hiện khi lọc bất kỳ khoảng nào **giao** với 29/11–02/12.
- Đơn không có khoảng áp dụng thì dùng ngày làm việc/ngày yêu cầu/ngày tạo. Đang xử lý ở client (`appliedDateRange`); mobile áp cùng quy tắc nếu có bộ lọc tương tự.

### 3.5. Sửa lỗi dữ liệu liên quan
- Đơn giải trình công kiểu cũ (chỉ lưu một mốc giờ) nay duyệt được bình thường (một mốc giờ chuyển thành một lần chấm vào hoặc ra).
- Màn Người dùng của web ẩn các tài khoản nhân viên đã nghỉ (đuôi `@inactive.invalid`); app không cần xử lý.

---

## 4. Chat nội bộ (đã có trong commit `24394f4a`, nhắc lại để mobile bám theo)
Các route chat (`/api/platform/v1/chat`) mới gồm:
- `POST conversations/:id/clear`: xoá lịch sử **chỉ phía mình** (người khác vẫn thấy).
- `GET conversations/:id/shared`: kho chia sẻ của hội thoại (ảnh, tệp, liên kết).
- `PUT/DELETE/GET conversations/:id/avatar`: đặt, gỡ, lấy ảnh đại diện nhóm (chọn từ ảnh trong hội thoại hoặc tải từ máy).

---

## 5. Thay đổi chỉ ở web (mobile không cần làm, ghi để biết)
- **Dự án & Công việc:** thanh tab tuỳ chỉnh ở danh sách dự án (33 tab dựng sẵn theo trạng thái và vai trò, tuỳ chỉnh lưu theo trình duyệt); thêm route đọc `GET /api/workspace/v1/my-work/project-load` (số việc còn mở, chưa bắt đầu, quá hạn của người gọi theo từng dự án). Tab "Trao đổi" trong khung xem nhanh dự án đã đưa lên vị trí thứ 3.
- **HRM > Báo cáo > Bảng chấm công:** xem trước và xuất Excel theo mẫu xuất lương (ký hiệu CT, KL, P...; có trang công tác và làm thêm giờ). Chỉ web.
- **Quy trình:** "Xem trực tiếp" tệp hồ sơ giờ xem trước ngay trong trang (PDF, ảnh, Word, Excel/CSV, văn bản, video, âm thanh).
  Có thêm một route mới mà mobile **có thể dùng** nếu muốn xem trước tệp bằng khung nhúng: `GET /api/procedure/v1/instances/:instanceId/attachments/:attachmentId/preview`
  trả URL ký mới (hạn 300 giây, `Content-Disposition: inline`), cùng quyền với route danh sách tệp; chỉ cấp cho PDF, ảnh (không SVG), docx, xlsx, csv, văn bản, video, âm thanh, loại khác trả 400.
  `downloadUrl` trong danh sách tệp cũng chỉ sống 300 giây, nên mobile mở tệp sau thời gian đó thì phải tải lại danh sách hoặc gọi route trên.

---

## 6. Triển khai và hạ tầng
- **Migration mới (core):** `0020-calendar` (bảng Lịch biểu), `0021-calendar-default-permissions` (gói quyền mặc định "Lịch biểu (mặc định)" gắn vào vai trò "Nhân viên mặc định"). Đã áp vào DB tenant `savina`; deploy sau thì migrator thấy đã áp và bỏ qua.
- **Biến môi trường cho `api` (core):** `HRM_API_URL` (dạng `http://hrm-api:3339/api/hrm`) và `INTERNAL_SERVICE_TOKEN`. Thiếu thì Lịch biểu chỉ có lịch tự tạo, mất nghỉ phép, công tác, sinh nhật, ngày lễ.
- **Thứ tự deploy đề xuất:** migrator, notification-worker, các API (core, hrm, workspace), worker, rồi web. `apps/worker` cần chạy để có nhắc giờ họp.
- **Quyền:** gói quyền của công ty (ví dụ "Ban lãnh đạo", "Quản lý") **không tự có** quyền Lịch biểu; quản trị phải tích nhóm "Lịch biểu" trong Phân quyền. Người đang đăng nhập sẽ nhận quyền mới sau khi phiên làm mới.
- Các thay đổi trên **chưa commit/chưa deploy**; app mobile nên test trên bản local hoặc dev trước.
