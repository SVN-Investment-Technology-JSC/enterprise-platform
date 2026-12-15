# Lịch biểu: thiết kế

Lịch biểu là **chức năng chung của hệ thống**, không phải phân hệ riêng. Vị trí giống chat: chạy trong core (`apps/api`),
giao diện là trang `/calendar` của `apps/web` (mục "Cá nhân" ở thanh bên), không có `apps/calendar-*` riêng.

## Gói code

| Gói | Vai trò |
|---|---|
| `packages/contracts/calendar` (`contracts-calendar`) | Kiểu, hằng số, tên sự kiện outbox. **Nguồn chuẩn của hợp đồng**, đọc kỹ trước khi làm. |
| `packages/platform/calendar` (`platform-calendar`) | NestJS trong core: service, store Postgres, controller `platform/v1/calendar`. Mẫu: `platform-chat`. |
| `packages/features/calendar` (`feature-calendar`) | Màn hình React của trang `/calendar`. |
| `migrations/tenant/core/0020-calendar.sql` | Bảng trong `core_schema` (tiền tố `calendar_`), như chat đặt ở core. |
| HRM | Thêm route nội bộ `GET v1/internal/calendar/feed` (service token) trả `HrmCalendarFeed`. |
| HRM | Route nội bộ `GET v1/internal/calendar/pending` (service token) trả `HrmCalendarPending`: đơn nghỉ, công tác CHƯA duyệt (`PENDING`) cho cột "Chờ duyệt" cạnh lịch; core phơi ra `GET /api/platform/v1/calendar/pending` (cùng phạm vi xem với `items`, không có lý do/nơi đến). |

## Dữ liệu hiển thị

Một lịch gồm 5 nguồn (`CalendarSource`): `EVENT` (người dùng tạo, gồm cả lịch họp), `LEAVE`, `TRIP`, `BIRTHDAY`, `HOLIDAY`
(bốn nguồn sau lấy từ HRM, chỉ đơn đã duyệt). Core **không đọc** `hrm_schema`; gọi route nội bộ của HRM bằng
`INTERNAL_SERVICE_TOKEN` như `HttpFleetAvailabilityClient` của workspace, lỗi HRM thì vẫn trả được các lịch `EVENT`.
Nguồn tự động bật/tắt và đổi màu trong cấu hình.

## Phân quyền

Lịch biểu là chức năng của core, nên các action nằm ở nhóm "Lịch biểu" trong `TENANT_PERMISSION_ACTIONS` (tiền tố `core.calendar.*`,
không ánh xạ vào phân hệ nào). Server kiểm đúng action ở từng route; ẩn nút ở giao diện không phải phân quyền.

| Action | Cho phép | Bao hàm |
|---|---|---|
| `core.calendar.read` | Xem lịch của mình, lịch được mời, lưới phòng họp, cấu hình; phản hồi lời mời | |
| `core.calendar.create` | Tạo, sửa, xoá lịch của chính mình (mời người, lịch lặp, nhóm người tham gia) | read |
| `core.calendar.room.book` | Đặt phòng họp. Kết hợp `everyoneCanBookRooms`: bật thì ai tạo được lịch cũng đặt được; tắt thì chỉ người có quyền này | read |
| `core.calendar.view_team` | Xem lịch cấp dưới (xem bên dưới); không có thì quản lý cũng chỉ thấy chính mình | read |
| `core.calendar.view_all` | Xem lịch của mọi người trong tổ chức | view_team, read |
| `core.calendar.event.manage` | Sửa, xoá lịch do người khác tạo (không xem được lịch riêng tư của người khác) | read |
| `core.calendar.settings` | Cấu hình: loại lịch, phòng họp, công cụ, nguồn tự động, giờ hiển thị (`CalendarScope.canManage`) | read |

Vai trò "Nhân viên mặc định" (`tenant-user`) có sẵn read, create, room.book, view_team (migration core `0021`); view_all,
event.manage, settings do quản trị cấp. `view_team` chỉ có tác dụng với người thực sự có cấp dưới hoặc làm trưởng đơn vị.

Phạm vi xem (`CalendarScope`), tính ở server từ `core_schema`, không tin client:

- Chính mình luôn có (khi có `read`).
- Có `view_team`: thêm **mọi cấp dưới** (trực tiếp và gián tiếp) theo chuỗi `reports_to_position_id` (có ô ghi đè của phân
  công) **và** mọi thành viên các đơn vị mình làm trưởng (người giữ chức danh quản lý chính `head_position_id` của đơn vị, gồm đơn vị con).
- Có `view_all`: mọi người dùng đang hoạt động.
- `userIds` trong truy vấn phải nằm trong phạm vi xem, ngoài phạm vi thì 403.
- Lịch `isPrivate`: chỉ người tạo thấy (không ai khác, kể cả quản lý, `view_all` hay `event.manage`); người khác chỉ thấy khung
  giờ "Bận". Lịch `isAnonymous`: người **không tham gia** chỉ thấy "Bận" (`masked`), không có tiêu đề; người tham gia và người
  có `event.manage` thấy đầy đủ.
- Lịch họp có người tham gia tự xuất hiện trong lịch của từng người tham gia ("link về lịch cá nhân"), mở được chi tiết nếu
  là người tham gia, người tạo, có người tham gia nằm trong phạm vi xem của mình, hoặc không bị che.

## Lịch họp, phòng họp

- Chủ trì / hỗ trợ / tham gia (`CalendarAttendeeRole`), mỗi người có phản hồi (`CalendarResponse`).
- Chọn người tham gia theo **cây đơn vị** (`GET calendar/people-tree`, mọi người dùng đọc được): tích đơn vị là chọn mọi người
  trong đơn vị đó (kể cả đơn vị con); có tab "Nhóm người dùng" (nhóm lưu sẵn của cá nhân). Lưu ở server là danh sách người.
- Phòng họp **cấu hình động** (`CalendarRoom`): thêm/sửa/ẩn trong cấu hình. Đặt phòng chặn trùng giờ với mọi lần lặp trong 2
  năm tới (409 `ROOM_CONFLICT` kèm danh sách lịch trùng). Tab "Phòng họp": mặc định lưới tháng (bấm ngày ra danh sách lượt đặt); chế độ phụ lưới tuần, hàng là phòng, cột là ngày.
- Lịch lặp: ngày/tuần/tháng/năm, khoảng cách, thứ trong tuần, kết thúc theo ngày hoặc số lần. Xoá được một lần lặp.
- Nhắc trước (phút), công cụ hỗ trợ (cấu hình), số người dự kiến, hình thức trực tuyến (đường dẫn) hoặc trực tiếp (địa điểm).

## Thông báo

Mọi thay đổi ghi outbox cùng transaction (skill `erp-events`): `core.calendar-event.invited|updated|cancelled|responded|reminder` và `core.calendar-fleet.dispatched` (có lịch điều xe mới: báo người giữ quyền `core.calendar.fleet.dispatch` hoặc `core.calendar.settings` cùng quản trị tenant, trừ người vừa xếp lịch)
(hằng số trong contracts), payload `CoreCalendarEventPayload`. Người nhận: người được mời (invited), người tham gia (updated,
cancelled), người tạo (responded). Không gửi cho chính người thao tác. Thêm vào `notification-catalog.ts`, nhãn trong
trung tâm thông báo, deep link `/calendar?event=<id>`. Nhắc trước giờ họp do worker quét định kỳ.

**Chuyến điều xe tới tài xế và người đặt xe** (`core.calendar-fleet.trip-notified`, loại thông báo "Điều xe", `CoreCalendarFleetTripPayload`):
mỗi lần tạo (kể cả điều theo lô: một thông báo cho cả lượt), sửa và huỷ lịch điều xe, `CalendarFleetService` ghi một dòng outbox cho mỗi
nhóm (vai, loại) cùng giao dịch. Vai `driver`: tài khoản gắn với tài xế (`calendar_drivers.user_id`; tài xế chỉ có tên thì bỏ qua êm);
vai `requester`: `requesterUserId`. Loại: `assigned` (được điều), `changed` (đổi xe, tài xế, giờ đi/về, nơi đến, mục đích, dự án; nêu cái đã đổi),
`released` (không còn phụ trách: đổi tài xế hoặc người đặt), `cancelled`. Sửa số người đi hoặc ghi chú không phát gì. Người thao tác không tự nhận;
người vừa là tài xế vừa là người đặt chỉ nhận thông báo của tài xế. Deep link `fleetDispatchLink` (`/calendar?dispatch=<id>&at=<giờ đi>`).
Logic chọn người nhận nằm ở `calendar-fleet-notices.ts` (hàm thuần, có test).

## Hiển thị tab Điều xe và Phòng họp

Cả hai mặc định lưới tháng như tab Lịch (chuyến/lượt đặt là thanh, nhiều ngày kéo dài, quá ba mục thì "+ N chuyến khác"); bấm ngày hoặc
"+ N" mở danh sách của ngày (hộp thoại; trên điện thoại là ngăn kéo từ dưới lên). Điều xe còn có lưới tuần theo xe và danh sách chuyến theo
tháng; lọc theo xe và tài xế, nút "Chuyến của tôi" cho tài xế có tài khoản. Lựa chọn nhớ trong `calendar-prefs.ts` (phiên bản 3: lựa chọn tuần lưu từ trước bị bỏ).

## API (`/api/platform/v1/calendar`, mọi route cần đăng nhập; ghi cần CSRF như chat)

| Route | Việc |
|---|---|
| `GET scope` | `CalendarScope` (cần `read`) |
| `GET people-tree` | `CalendarPeopleTree` |
| `GET items?from&to&userIds&sources&typeIds` | `CalendarItemsResponse` (gộp EVENT + HRM, đã che theo quyền) |
| `GET events/:id` · `POST events` · `PUT events/:id` · `DELETE events/:id?occurrenceStart=` | lịch (`CalendarEvent`) |
| `POST events/:id/respond` | `RespondCalendarEventRequest` |
| `GET rooms/bookings?from&to&roomIds` | `CalendarRoomBookingsResponse` |
| `GET settings` · `PUT settings` | `CalendarSettings` / `UpdateCalendarSettingsRequest` |
| `POST/PUT/DELETE settings/event-types`, `settings/rooms`, `settings/tools` | cần `core.calendar.settings` |
| `GET/POST/PUT/DELETE attendee-groups` | nhóm người tham gia của cá nhân |

## Giai đoạn sau (chưa làm ở bản đầu)

Tab Phương tiện (dùng danh sách xe của HRM), đồng bộ lịch ngoài (Google/Outlook), ngoại lệ sửa riêng một lần lặp,
chia sẻ lịch cho người ngoài phạm vi quản lý.
