# Yêu cầu cập nhật app mobile: các thay đổi ngày 01/12/2026

Tài liệu cho nhóm app mobile. Mỗi mục ghi rõ app cần làm gì, API hoặc sự kiện nào đổi, và trạng thái hiện tại.
Mọi API gọi bằng `Authorization: Bearer <token>`; request ghi bằng Bearer không cần mã CSRF (như chat hiện nay).
Chữ hiển thị tiếng Việt có dấu, ngày dd/MM/yyyy, múi giờ Asia/Ho_Chi_Minh.

Trạng thái: **Đã có trong code** (đã viết và chạy test, chưa deploy), **Đang làm** (chưa xong), **Chỉ web** (mobile không cần làm).
Chưa mục nào được deploy. Thứ tự deploy đề xuất ở cuối tài liệu.


## Tóm tắt nhanh đợt sửa 01-02/12/2026 (HRM)

Đợt này thêm các thay đổi HRM sau (mục 13 đến 17 trong bảng bên dưới). Cột "App" cho biết nhóm mobile có phải làm gì:

| Thay đổi | App |
|---|---|
| Đơn làm thêm giờ: có `nextDayRest` cho khoảng qua đêm, hiện theo giờ (không còn phút) | **Cần chỉnh hiển thị** |
| Tạo đơn hộ: chỉ người được cấu hình tạo được; route `GET /request-proxy/capabilities`; lỗi 403 `HRM_PROXY_FORBIDDEN` | **Cần chỉnh** (ẩn nút, xử lý 403) |
| Loại đơn mới "Làm việc từ xa" (`REMOTE`, nhập từ ngày giờ đến ngày giờ như nghỉ phép); ngày công có `remote`, `remoteShare` (ký hiệu ON, ON/2) | Form đơn tuỳ chỉnh dùng được ngay; hiện ON nếu app có ngày công |
| "Phép của tôi": `GET /v1/me/leave-balances`, `GET /v1/me/comp-off`, quyền mới `hrm.self.leave` | **Màn mới** nếu app muốn cho nhân viên xem phép năm và quỹ nghỉ bù |
| Ngày lễ: lặp hằng năm và sửa ngày lễ đã tạo (`PATCH /work-schedule-holidays/:id`) | Chỉ nhãn "Lặp hằng năm" nếu có màn ngày lễ |
| Nghỉ bù trên báo cáo bảng công là phép (`P`, `P/2`), không còn ký hiệu NB; ON không tính cơm ca | Chỉ web (xuất Excel) |
| Duyệt đơn (web) làm lại giao diện, bỏ cảnh báo quá hạn; Lịch biểu cho gõ giờ trực tiếp | Chỉ web |

Mọi chức năng ở trên chưa deploy; thứ tự deploy và việc quản trị phải làm sau deploy nằm ở mục 6.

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
| 13 | HRM: đơn làm thêm giờ trả `nextDayRest`, hiện theo giờ (3.6) | **Chỉnh hiển thị** (trường mới, đổi đơn vị) | Hiện "Sáng hôm sau" cho khoảng qua đêm; đổi phút sang giờ; đơn nhiều khoảng hiện từng khoảng gọn | Cao |
| 14 | HRM: ngày lễ lặp hằng năm, danh sách có `seriesId`/`repeatYearly` (3.7) | **Tuỳ chọn** (trường mới, chỉ nhãn) | Chỉ hiện nhãn "Lặp hằng năm" nếu app có màn danh sách ngày lễ; không cần làm gì khác | Thấp |
| 15 | HRM: quyền tạo đơn hộ nay phải được cấu hình, route mới `capabilities` (3.8) | **Chỉnh** (lỗi 403 mới, ẩn nút) | Chỉ hiện "Tạo đơn hộ" khi `kinds` khác rỗng; xử lý 403 `HRM_PROXY_FORBIDDEN` bằng thông báo máy chủ trả | Trung bình |
| 16 | HRM: loại đơn "Làm việc từ xa" (REMOTE), cờ `isRemote`, ngày công có `remote` và `remoteShare` (3.9) | **Tuỳ chọn** (loại đơn tuỳ chỉnh mới + trường mới) | Form đơn tuỳ chỉnh đã dùng được (nhập từ ... đến ... như đơn nghỉ phép); nếu app hiện ngày công thì hiện nhãn "ON" (`remoteShare` 1 hoặc thiếu) hoặc "ON/2" (`remoteShare` 0.5) khi `remote` | Thấp |
| 17 | HRM: "Phép của tôi", route `me/leave-balances` và `me/comp-off`, quyền `hrm.self.leave` (3.10) | **Làm mới** (màn mới, quyền mới) | Màn xem phép năm và quỹ nghỉ bù của chính mình; chỉ hiện khi có `hrm.self.leave` | Trung bình |
| 18 | Quy trình: xoá tài liệu đính kèm (mục 5) | **Tuỳ chọn** (route mới, cờ `canDelete` mới trên từng tệp) | Hiện nút Xoá ở tệp có `canDelete = true`, gọi route xoá kèm lý do tuỳ chọn; tệp đã xoá không còn trong danh sách | Thấp |
| 19 | Quy trình: sửa và xoá trao đổi của hồ sơ (route `PATCH instances/:id/comments/:commentId`, `POST instances/:id/comments/:commentId/delete`) | **Tuỳ chọn** (route mới, cờ mới trên từng trao đổi) | Hiện nút Sửa khi `activity[].canEdit = true` (chỉ người viết, 15 phút đầu) và nút Xoá khi `canDelete = true` (người viết hoặc quản trị). Trao đổi đã xoá biến mất khỏi `activity` (không có chỗ giữ chỗ), trao đổi đã sửa có `editedAt`; sau khi gọi thì nạp lại hồ sơ | Thấp |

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

### 3.6. Đơn làm thêm giờ: "Sáng hôm sau" và hiển thị theo giờ
Nguồn: `HrmOtRequest`, `HrmOtGroupRange` ở `packages/contracts/hrm/src/lib/contracts-hrm.ts`; API `GET /api/hrm/v1/ot-requests` (và đơn trả về khi tạo, duyệt).
- **Trường mới `nextDayRest`** (`NONE` | `HALF` | `FULL`) trên đơn (`HrmOtRequest`) và trên **từng khoảng** trong `groupRanges[]` của đơn nhiều khoảng. Nghĩa: `NONE` sáng hôm sau **đi làm**, `HALF` **nghỉ nửa ngày**, `FULL` **nghỉ cả ngày**. Giá trị này quyết định phân loại làm thêm / ca đêm (người duyệt phải thấy). Trường **vắng** khi API cũ hoặc tenant chưa có cột: hiện "Chưa khai báo (mặc định: đi làm)".
- **Chỉ có nghĩa với khoảng qua đêm** (kết thúc từ 00:00 ngày kế tiếp trở đi, kể cả đúng 00:00, ví dụ 17:00 đến 00:00 hoặc 17:00 đến 03:00). Khoảng không qua đêm: ẩn dòng "Sáng hôm sau" hoặc hiện "—".
- Nhãn: `NONE` "Đi làm", `HALF` "Nghỉ nửa ngày", `FULL` "Nghỉ cả ngày".
- **Thời lượng làm thêm hiển thị bằng GIỜ, không hiện phút.** API vẫn trả `plannedMinutes` (phút); mobile đổi sang giờ: làm tròn 2 chữ số thập phân, bỏ số 0 thừa, dấu phẩy ("2520" phút là "42 giờ", 90 là "1,5 giờ", 45 là "0,75 giờ").
- **Đơn nhiều khoảng:** tổng giờ = tổng `plannedMinutes` của các khoảng trong `groupRanges` (không dùng `plannedMinutes` của khoảng chính). Không xếp chồng nhiều dòng "dd/MM/yyyy HH:mm -> dd/MM/yyyy HH:mm"; mỗi khoảng một dòng gọn gồm Ngày (thứ + dd/MM), Từ giờ - Đến giờ (thêm "(hôm sau)" khi qua đêm), Số giờ, Sáng hôm sau, cuối là dòng Tổng giờ. Trên danh sách chỉ hiện khoảng đầu và nhãn "+4 khoảng · 42 giờ".
- **Đơn OT không có "Số lượng nghỉ", "Số khoản nghỉ", "Bắt đầu", "Kết thúc"** (đó là nhãn của nghỉ phép). Thay bằng "Số khoảng làm thêm" (chỉ khi từ 2 khoảng) và "Tổng thời gian làm thêm".
- **Đơn nghỉ phép:** `duration` (và `groupRanges[].duration`) tính theo **ngày hoặc giờ tuỳ loại nghỉ**; trường mới `leaveUnit` (`DAYS` | `HOURS`) trên `HrmLeaveRequest` cho biết đơn vị. Hiện kèm đơn vị ("2,5 ngày", "4 giờ"); vắng `leaveUnit` thì coi là ngày như trước.
- Mục "Thời lượng OT" trong thẻ việc cần duyệt (`UniversalTaskDto`, đơn OT) nay là giờ ("10 giờ") thay vì "600 phút (~10.0 giờ)".
- Mobile: hiện "Sáng hôm sau" cho khoảng qua đêm ở chi tiết đơn (đơn của tôi, duyệt đơn); đổi mọi chỗ hiện phút của đơn OT sang giờ; đơn nhiều khoảng hiện dạng bảng/danh sách gọn như trên.

### 3.5. Sửa lỗi dữ liệu liên quan
- Đơn giải trình công kiểu cũ (chỉ lưu một mốc giờ) nay duyệt được bình thường (một mốc giờ chuyển thành một lần chấm vào hoặc ra).
- Màn Người dùng của web ẩn các tài khoản nhân viên đã nghỉ (đuôi `@inactive.invalid`); app không cần xử lý.

### 3.7. Ngày lễ lặp hằng năm (Cấu hình, Phân ca)
Nguồn: `HrmHoliday`, `CreateHolidayRequest` ở `packages/contracts/hrm/src/lib/contracts-hrm.ts`; API `GET /api/hrm/v1/work-schedule-holidays`.
- Mỗi dòng ngày lễ trả thêm `seriesId` (mã chung của các năm, `null` nếu ngày lễ tạo tay) và `repeatYearly` (`true` nếu thuộc ngày lễ lặp đang bật, `false` nếu chưa lặp hoặc đã dừng lặp). Mỗi năm vẫn là một dòng riêng với `fromDate`/`toDate` của năm đó; lịch công và lịch nhân viên không đổi cách đọc.
- Lặp theo **dương lịch** (cùng ngày, tháng mỗi năm); Tết Nguyên đán, Giỗ Tổ (âm lịch) vẫn phải tạo từng năm. Chỉ loại `HOLIDAY` và `SPECIAL` lặp được.
- Tạo thêm cờ `repeatYearly` trong `POST /work-schedule-holidays`, route mới `POST /work-schedule-holidays/series/:id/stop` (quyền `hrm.schedule.calendar`) dừng lặp. Đây là thao tác của HR trên web.
- Sửa ngày lễ đã tạo: route mới `PATCH /api/hrm/v1/work-schedule-holidays/:id` (quyền `hrm.schedule.calendar`), kiểu `UpdateHolidayRequest` và `HrmUpdateHolidayResult`; mỗi dòng danh sách trả thêm `updatedAt` (gửi lại làm `expectedUpdatedAt`, lệch thì 409 `HRM_STALE_VERSION`). Lỗi nghiệp vụ trả 409 (kỳ công đã khoá, có đơn nghỉ/công tác đã duyệt, ngày lễ đã huỷ) hoặc 400 (dòng của ngày lễ lặp dời sang năm khác). Đây là thao tác của HR trên web.
- Mobile không cần làm gì; nếu app có màn danh sách ngày lễ thì hiện nhãn "Lặp hằng năm" khi `repeatYearly` là `true`.

### 3.8. Tạo đơn hộ: chỉ người được cấu hình mới tạo được
Nguồn: `packages/modules/hrm/src/lib/infrastructure/hrm-request-proxy.ts`, route `v1/request-proxy/*`. Áp cho nghỉ phép, tăng ca, công tác, giải trình công.
- **Quy tắc mới (máy chủ kiểm):** mục "Cấu hình tạo đơn hộ" là danh sách được phép. Người có quyền `hrm.request.create.behalf` vẫn **phải có ít nhất một dòng cấu hình đang bật áp cho mình** (đúng loại đơn; dòng để trống người được tạo hộ áp cho mọi người có quyền) thì mới tạo hộ được, và chỉ cho nhân viên nằm trong phạm vi của các dòng đó. **Không còn** phạm vi mặc định "cấp dưới", và `hrm.request.manage` **không còn** mặc nhiên cho tạo hộ. Chỉ `hrm.request.create.behalf.all`, `hrm.manage`, `tenant.manage` tạo hộ không cần cấu hình.
- **Lỗi 403 mới** khi gọi `GET /request-proxy/candidates?kind=` hoặc route tạo đơn có `employeeId` của người khác: `error.code = HRM_PROXY_FORBIDDEN`. Có hai thông báo: "Bạn không có quyền tạo đơn hộ nhân viên." (thiếu quyền) và "Bạn chưa được cấu hình tạo đơn hộ. Liên hệ quản trị nhân sự để được thêm vào mục Cấu hình tạo đơn hộ." (có quyền nhưng chưa được cấu hình). Ngoài phạm vi vẫn là 403 `HRM_PROXY_OUT_OF_SCOPE`. Hiện thẳng `error.message` của máy chủ.
- **Route mới `GET /api/hrm/v1/request-proxy/capabilities`** (quyền `hrm.read`, không bao giờ 403): trả `{ data: { kinds: ("leave"|"ot"|"business_trip"|"correction")[] } }`, các loại đơn người dùng tạo hộ được (phạm vi khác rỗng). **Mobile: chỉ hiện nút/ô "Tạo đơn hộ" và "Tạo cho" khi `kinds` khác rỗng**, và chỉ cho chọn các loại trong `kinds`; không dựa vào quyền `behalf` nữa.

### 3.9. Loại đơn "Làm việc từ xa" và ký hiệu ON trên bảng công
Nguồn: `HrmRequestType`, `SaveRequestTypeRequest`, `HrmDayRequest`, `HrmBoardDay` ở `packages/contracts/hrm/src/lib/contracts-hrm.ts`; migration `tenant/hrm/0094-hrm-remote-work-request-type.sql`. Chưa áp vào DB thật.
- **Loại đơn mới `REMOTE` "Làm việc từ xa"** (loại tuỳ chỉnh, engine `GENERIC`, nhập thời gian "từ ... đến ..." như đơn nghỉ phép (`RANGE_DATETIME`, gửi `fromAt`/`toAt` dạng ngày giờ, đơn có `durationMinutes`), **không có dòng mô tả** (`description = null`, màn chọn loại đơn không hiện mô tả), không phải loại hệ thống nên quản trị sửa/tắt/xoá được). Migration tạo cho tenant đã có; tenant mới được tạo khi đọc danh mục loại đơn lần đầu. Có một trường bắt buộc "Địa điểm làm việc" (`fields`, khoá `work_location`) và danh mục lý do (`request_reasons.kind = REMOTE`: "Công việc cần tập trung", "Hỗ trợ khách hàng từ xa", "Lý do cá nhân", "Khác" bắt buộc mô tả); lý do bắt buộc chọn như mọi loại tuỳ chỉnh có danh mục lý do. Mobile dùng đúng luồng đơn tuỳ chỉnh có sẵn (`GET /request-types?engine=GENERIC`, `POST /custom-requests`), không cần màn mới.
- **Người duyệt không hardcode:** cấu hình ở Cấu hình > đường duyệt theo loại đơn tuỳ chỉnh, mã loại `REMOTE` (`sub_type_code`), cho phép nhiều người duyệt (ANY/ALL) như các đơn khác.
- **Trường mới `isRemote?: boolean`** trên `HrmRequestType` (và `SaveRequestTypeRequest` cho `POST`/`PATCH /request-types`): `true` là loại làm việc từ xa. Chỉ loại `GENERIC` có thời gian (`RANGE_DATETIME`, `DATE_RANGE` hoặc `SINGLE_DATE`, không phải `NONE`) đặt được, sai trả 400; loại hệ thống không đổi được. Vắng thì coi là `false`.
- **Chặn trùng khi tạo đơn của loại có `isRemote`** (409, tiếng Việt): không có hai đơn làm việc từ xa chồng khoảng giờ (từ-đến) đang chờ duyệt hoặc đã duyệt (08:00-12:00 và 13:00-17:00 cùng ngày vẫn hợp lệ), không trùng ngày nghỉ phép hoặc công tác đang chờ duyệt hoặc đã duyệt. Mobile hiện nguyên `error.message`.
- **Bảng công:** `HrmDayRequest.remote?: boolean` (đơn tuỳ chỉnh thuộc loại làm việc từ xa), `HrmBoardDay.remote?: boolean` và `HrmBoardDay.remoteShare?: number` (**trường mới**: phần ngày làm việc từ xa, 1 cả ngày, 0.5 nửa ngày). Đơn remote chọn khoảng "từ ngày giờ - đến ngày giờ" và được đối chiếu với **ca làm việc của từng ngày** như đơn nghỉ phép: phủ cả ca là 1, đúng nửa ca (08:00-12:00 hoặc 13:00-17:00 của ca 08:00-17:00 nghỉ trưa 12:00-13:00) là 0.5, ngoài giờ ca hoặc ngày nghỉ/lễ/chưa có lịch thì không có phần remote. `HrmBoardDay.remote = true` (kèm `remoteShare`) khi ngày là ngày làm việc theo lịch (`kind = 'WORK'`) và có đơn remote **đã duyệt** có phần rơi vào giờ ca; đơn chờ duyệt hoặc từ chối không đặt cờ (đơn vẫn có trong `requests` với `status`). Có `remote` mà không có `remoteShare` (dữ liệu cũ) thì coi như cả ngày. Hai đơn sáng + chiều cùng ngày cộng thành 1.
- **Ký hiệu ON, ON/2 ở báo cáo bảng chấm công (xuất xlsx và xem trước):** ô ngày ghi `ON` khi `remote = true`, là ngày làm việc theo lịch và `remoteShare >= 1` (hoặc thiếu), ghi `ON/2` khi `remoteShare = 0.5`, kể cả khi có dữ liệu chấm công. Ưu tiên ô: công tác (`CT`, `CT/2`), nghỉ phép kể cả nghỉ bù (`P`, `P/2`), nghỉ không lương (`KL`, `KL/2`) cùng ngày thắng `ON` và `ON/2` (nửa ngày remote + nửa ngày nghỉ cùng ngày giữ ký hiệu nghỉ). `ON` cả ngày **không tính vào "Ngày công làm việc" và không tính cơm ca** (cơm ca bằng ngày công làm việc), chỉ cột "Làm Online" đếm. `ON/2`: nửa còn lại làm tại văn phòng nên cộng 0,5 vào "Ngày công làm việc" (và cơm ca) và "Văn phòng", cột "Làm Online" cộng 0,5. Chú giải có thêm `ON/2` "Nửa ngày làm việc từ xa".
- **Màn Bảng công trên web** (lưới tháng, lịch tháng một nhân viên, ngăn kéo chi tiết ngày, xuất CSV) cũng ghi `ON` hoặc `ON/2` ở ô ngày theo đúng quy tắc trên (có trong chú giải, tooltip và chi tiết ngày). API bảng công thêm trường `remoteShare` (optional, tương thích ngược); ngày cuối của đơn tuỳ chỉnh là ngày của `toAt` trừ 1 ms (đơn kết thúc đúng 00:00 không lan sang ngày sau). **API xem trước thời gian đơn** `GET /requests/time-preview` nhận thêm `kind=remote` (trả `totalDays` là số ngày làm việc từ xa theo ca, không có lỗi chặn); form đơn của loại có `isRemote` hiện "Số ngày làm việc từ xa" từ API này.
- Mobile: nếu app có màn ngày công, hiện nhãn "ON" hoặc "ON/2" theo `remoteShare` và cùng quy tắc ưu tiên; nếu không thì không cần làm gì. Form đơn REMOTE là form đơn tuỳ chỉnh có `RANGE_DATETIME` (từ ngày giờ, đến ngày giờ); nếu app muốn hiện số ngày dự kiến thì gọi `GET /requests/time-preview?kind=remote`.

### 3.10. Phép của tôi: phép năm và quỹ nghỉ bù của chính mình
Trạng thái: **Đã có trong code** (chưa deploy). Nguồn kiểu dữ liệu: `HrmMyLeaveBalances`, `HrmMyCompOff` ở `packages/contracts/hrm/src/lib/contracts-hrm-my-leave.ts`.
- **Quyền mới `hrm.self.leave`** ("Xem phép năm và quỹ nghỉ bù của chính mình", nhóm Phép và đơn, thuộc họ `hrm.self.*`). Lấy từ `GET /api/hrm/v1/capabilities` (`actions`) hoặc `principal.permissions`; **chỉ hiện mục "Phép của tôi" khi có quyền này**. Độc lập với `hrm.leave.read` và `hrm.comp_off.view` (toàn tenant, dành cho quản lý): có quyền toàn tenant mà không có `hrm.self.leave` thì **không** gọi được hai route dưới. Vai trò mẫu và tenant mới có sẵn quyền; vai trò đã tạo trước đó phải được quản trị tích thêm trong Phân quyền, nên app xử lý 403 bằng cách ẩn mục chứ không báo lỗi.
- `GET /api/hrm/v1/me/leave-balances?year=` (mặc định năm hiện tại, 2000 đến 2100, sai trả 400). Trả `{ data: { year, employeeId, summary, balances[] } }`: `summary` là tóm tắt phép năm (`openingBalance` tồn đầu năm, `accrued` phát sinh, `adjusted`, `entitlement` được hưởng, `used`, `pending` đang chờ duyệt, `remaining`, `available` dùng ngay được, `carryoverRemaining` phép bảo lưu và `carryoverExpiryDate` hạn, `null` khi không có), `null` nếu công ty chưa có loại phép năm; `balances[]` là từng loại phép có quỹ (kèm `leaveTypeName`, `isAnnual`, `entitlement`, `carryover`). Quỹ nghỉ bù không nằm ở đây.
- `GET /api/hrm/v1/me/comp-off?page=&pageSize=` (mặc định trang 1, 20 dòng, tối đa 100). Trả `{ data: HrmMyCompOff }`: `enabled`, `available` còn dùng được, `reserved` đang giữ chỗ cho đơn chờ duyệt, `usageStepDays`, `nextExpiry`, `lots[]` (các lô còn số dư: `openedOn` ngày nhận, `expiresOn` hạn dùng hoặc `null`, `granted`, `remaining`, `expired`), `entries[]` (sổ giao dịch mới nhất trước: `kind` ACCRUAL/RESERVE/USAGE/RELEASE/ADJUST/EXPIRE, `days` có dấu, `occurredOn`, `expiresOn`, `reason`...) và `pagination { page, pageSize, total }`. **Quỹ nghỉ bù tắt thì `enabled = false`, mọi số bằng 0, không lô, không dòng sổ**: app hiện "Công ty chưa bật quỹ nghỉ bù". Dòng sổ không có thông tin người thao tác. Số dư dùng để xin nghỉ bù vẫn lấy từ `GET /comp-off/availability` như cũ.
- **Bảo mật:** nhân viên luôn lấy từ phiên đăng nhập, cả hai route **không nhận `employeeId`** (không có tham số để xem người khác). Thiếu quyền trả 403 `{ statusCode, code, message }` với `message` tiếng Việt ("Bạn chưa được cấp quyền xem phép năm và quỹ nghỉ bù của chính mình."); tài khoản chưa liên kết hồ sơ nhân sự trả 404 (`HRM_EMPLOYEE_NOT_FOUND` hoặc `HRM_PROFILE_NOT_INITIALIZED`), hiện nguyên `message`. Ngày dd/MM/yyyy ở phía hiển thị; API trả ngày dạng `YYYY-MM-DD`.
- Web: tab "Phép của tôi" trong Công của tôi (`/my-work?view=leave`).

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
- **Quy trình: xoá tài liệu đính kèm (đợt 02/12, tuỳ chọn cho mobile).** Người tải nhầm hoặc tải trùng tệp xoá được ngay trong tab "Tệp & tài liệu".
  - Route mới: `POST /api/procedure/v1/instances/:instanceId/attachments/:attachmentId/delete`, body `{ "reason"?: string }` (lý do tuỳ chọn, tối đa 500 ký tự), trả 200 `{ attachmentId, alreadyDeleted }`; gọi lại với tệp đã xoá trả 200 `alreadyDeleted: true`, không ghi thêm nhật ký. Lỗi: 403 (không đủ quyền hoặc không có mặt trong hồ sơ), 404 (không thấy hồ sơ hoặc tệp), 400 (lý do quá dài), 409 (tệp là bằng chứng của đầu việc đã hoàn thành, hoặc tenant chưa nâng cấp); `message` là câu tiếng Việt hiển thị thẳng cho người dùng.
  - `GET .../attachments` trả thêm `canDelete` (boolean) trên từng tệp: chỉ hiện nút Xoá khi `true`. Máy chủ vẫn kiểm quyền khi gọi xoá. Ai xoá được (hồ sơ đang chạy): mọi người có liên quan đến hồ sơ (người khởi tạo, người tạo hộ, người giữ vai bất kỳ ở bất kỳ bước nào kể cả theo dõi, người được uỷ quyền, người được giao đầu việc, người đang xử lý bước hiện tại), người tải tệp lên, và quản trị; người có quyền xem toàn bộ hồ sơ cũng xoá và bổ sung được tài liệu (ai xem được hồ sơ thì xoá và bổ sung được); hồ sơ đã hoàn thành, huỷ hoặc từ chối chỉ quản trị quy trình (override) xoá được.
  - Tệp đã xoá không còn trong danh sách, không xem trước hay tải về được (route `preview` trả 404). Việc xoá hiện trong nhật ký hồ sơ (`activity[].action = "attachment_delete"`, `summary` "Đã xoá tài liệu “<tên tệp>”.", `comment` là lý do); app hiển thị mục này như một thao tác thường, không cần xử lý riêng. Không có thông báo đẩy.
  - Xoá mềm: đối tượng trong kho vẫn giữ; tài liệu đã được đưa sang dự án Workspace là bản riêng của dự án và không bị xoá theo.

- **HRM > Báo cáo > Bảng chấm công (đợt 02/12):** tab TH theo đúng file mẫu của công ty (2 dòng trống đầu, khối ký tên); nghỉ bù ghi `P`/`P/2` như phép (không còn ký hiệu và cột NB, việc tách nghỉ bù chỉ ở tab QUY-NB); tab CT có hai cột con "Ko GĐĐ", "Có GĐĐ"; tab LTG-CĐ tách giờ làm thêm và ca đêm theo ca phân loại, kèm giờ được tính (trần 40 giờ), giờ quy ra nghỉ bù và ghi chú ngày nghỉ sau ca đêm. Logic đầy đủ: `docs/hrm-logic-lam-them-nghi-bu-bang-cong.md`.
- **HRM > Duyệt đơn (web):** màn "Đơn từ cần xử lý" làm lại dạng bảng, bấm biểu tượng mắt mở cửa sổ chi tiết, bỏ cảnh báo quá hạn, bộ lọc ngày theo ngày áp dụng.
- **Lịch biểu (web):** ô giờ bắt đầu, giờ kết thúc cho gõ trực tiếp; thêm vị trí icon `module.calendar`.

---

## 6. Triển khai và hạ tầng
- **Migration mới (core):** `0020-calendar` (bảng Lịch biểu), `0021-calendar-default-permissions` (gói quyền mặc định "Lịch biểu (mặc định)" gắn vào vai trò "Nhân viên mặc định"). Đã áp vào DB tenant `savina`; deploy sau thì migrator thấy đã áp và bỏ qua.
- **Biến môi trường cho `api` (core):** `HRM_API_URL` (dạng `http://hrm-api:3339/api/hrm`) và `INTERNAL_SERVICE_TOKEN`. Thiếu thì Lịch biểu chỉ có lịch tự tạo, mất nghỉ phép, công tác, sinh nhật, ngày lễ.
- **Thứ tự deploy đề xuất:** migrator, notification-worker, các API (core, hrm, workspace), worker, rồi web. `apps/worker` cần chạy để có nhắc giờ họp.
- **Quyền:** gói quyền của công ty (ví dụ "Ban lãnh đạo", "Quản lý") **không tự có** quyền Lịch biểu; quản trị phải tích nhóm "Lịch biểu" trong Phân quyền. Người đang đăng nhập sẽ nhận quyền mới sau khi phiên làm mới.
- **Migration HRM mới (đợt 02/12):** `0093-hrm-holiday-series` (ngày lễ lặp hằng năm) và `0094-hrm-remote-work-request-type` (cờ `is_remote`, loại đơn mặc định `REMOTE` cùng lý do). Cả hai đã được áp tay vào DB tenant `savina` trước khi deploy (chưa ghi sổ migrator); migrator lúc deploy chạy lại, các file đều idempotent. Tenant khác sẽ nhận khi deploy.
- **Việc quản trị sau khi deploy (không tự có):**
  1. Phân quyền: tích "Xem phép năm và quỹ nghỉ bù của chính mình" (`hrm.self.leave`) cho vai trò cần dùng; vai trò đã tạo trong DB không tự nhận.
  2. Cấu hình > đường duyệt: đặt người duyệt cho loại đơn tuỳ chỉnh mã `REMOTE` (savina đã có cấu hình mặc định: quản lý trực tiếp, dự phòng theo chức danh, chế độ ANY).
  3. Phân quyền: tạo đơn hộ nay cần dòng trong Cấu hình tạo đơn hộ; gói "Nhân viên" và "Quản lý" mất khả năng tạo hộ mặc định.
- **Migration Quy trình mới (đợt 02/12):** `0016-attachment-soft-delete` (thêm cột `deleted_at`, `deleted_by`, `delete_reason` cho `procedure_schema.attachments`). Chưa áp vào DB nào. Code đọc cột qua `to_jsonb` nên bản mới chạy được cả trước khi migrator áp migration; khi đó danh sách tệp trả `canDelete = false` và route xoá trả 409 "Hệ thống chưa được nâng cấp để xoá tài liệu".
- Các thay đổi trên **chưa deploy**; app mobile nên test trên bản local hoặc dev trước.
