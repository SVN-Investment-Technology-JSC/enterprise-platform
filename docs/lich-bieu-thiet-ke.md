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
| `core.calendar.settings` | Cấu hình: loại lịch, phòng họp, công cụ, nguồn tự động, giờ hiển thị, luồng duyệt xe (`CalendarScope.canManage`); chỉnh được hai danh sách người duyệt, người điều chỉnh | read, fleet.dispatch (khoá cũ, không còn tác dụng điều xe), fleet.request, fleet.manage |
| `core.calendar.fleet.request` | Đăng ký xe: gửi, sửa, huỷ đăng ký của chính mình, xem trạng thái | read |
| `core.calendar.fleet.dispatch` | Khoá CŨ "Điều xe (cũ, đã ngưng)": KHÔNG còn tác dụng duyệt hay điều xe; ẩn khỏi màn Vai trò và phân quyền và gói chọn nhanh (`TENANT_RETIRED_ACTION_KEYS`), vẫn là khoá hợp lệ trong dữ liệu để vai trò đang giữ không vỡ | read |
| `core.calendar.fleet.manage` | Khai báo xe và tài xế | read |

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

Mọi thay đổi ghi outbox cùng transaction (skill `erp-events`): `core.calendar-event.invited|updated|cancelled|responded|reminder` và `core.calendar-fleet.dispatched` (có lịch điều xe mới: báo người điều chỉnh đã chọn trong cấu hình, chưa chọn ai thì quản trị tenant; trừ người vừa xếp lịch)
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

## Đăng ký xe và duyệt (tab Điều xe)

Luồng: **đăng ký** (`fleet.request`) → **duyệt** (người duyệt do Lịch biểu cấu hình) → **chuyến lên lịch + báo tài xế** (cơ chế điều xe sẵn có). Điều xe trực tiếp (người điều chỉnh do Lịch biểu cấu hình) vẫn như cũ.
**Người duyệt và người điều chỉnh KHÔNG phải quyền chung.** Không phải ai quản lý cũng được duyệt, nên hai việc này là cấu hình riêng của Lịch biểu (Cài đặt, tab "Duyệt xe", cần `core.calendar.settings`), không nằm ở
Vai trò và phân quyền (đã gỡ khoá `core.calendar.fleet.approve`). Chỉ còn quyền chung: `fleet.request` (Đăng ký xe, gói "Điều xe: nhân viên đăng ký xe"), `fleet.manage` (quản lý xe, tài xế), `settings` (vào Cài đặt Lịch).
Server (`fleetAccess`) quyết định:
- **Duyệt** (xem mọi đăng ký, duyệt, từ chối, trả lại) ⇔ có tên trong "Người duyệt đăng ký xe", hoặc quản trị tenant.
- **Điều chỉnh** (đổi, huỷ, khôi phục chuyến đã duyệt, điều xe trực tiếp, có lịch sử) ⇔ có tên trong "Người điều chỉnh lịch điều xe (đã duyệt)", hoặc quản trị tenant.
- Cấu hình Lịch biểu (`core.calendar.settings`), khoá cũ `core.calendar.fleet.dispatch` hay vai trò quản lý KHÔNG tự duyệt hay điều chỉnh. **Danh sách trống = chỉ quản trị tenant** duyệt, điều chỉnh được (không còn dự phòng theo quyền cũ);
  chưa có bảng cấu hình (`config` null, chưa chạy migration `0053`) cũng chỉ quản trị tenant. Thêm, bớt người có hiệu lực ngay (server đọc cấu hình mỗi lần). `scope` trả `canApproveFleet`, `canDispatch` đã tính sẵn nên web và mobile chỉ cần đọc cờ, không tự suy từ quyền.
- Thay đổi cấu hình (ai thêm, bớt ai, lúc nào, trước và sau) ghi vào `authorization_audit` (operation `calendar.fleet.settings.update`).

- **Lưu trữ** (migration core `0053`, chỉ thêm bảng): `calendar_fleet_requests` (đăng ký; `status` PENDING, APPROVED, REJECTED, RETURNED, CANCELLED; `dispatch_id` là chuyến tạo khi duyệt)
  và `calendar_fleet_settings` (một dòng: bật/tắt, người duyệt, người nhận mọi đăng ký mới, người điều chỉnh ở cột thêm bởi migration `0055`). Đăng ký KHÔNG nằm trong `calendar_dispatches`
  nên chưa duyệt thì không lên lịch, không chiếm xe, không vào báo cáo. Chưa chạy migration: mọi đọc chịu được (không bảng thì `fleetRequestsAvailable = false`, UI ẩn nút, Lịch biểu như cũ).
- **Biểu mẫu**: giờ đi, về (cả ngày, sáng, chiều, chọn giờ), điểm đi, điểm đến, mục đích, dự án, số người, người đi cùng, mức ưu tiên (Thấp, Bình thường, Cao, Khẩn), xe mong muốn,
  cần báo lãnh đạo, báo thêm cho người khác. Người đăng ký KHÔNG chọn tài xế.
- **Duyệt**: danh sách "Chờ duyệt" (ưu tiên cao trước); mỗi đăng ký kèm các đăng ký chờ khác giao giờ (ưu tiên, dự án, cùng xe mong muốn) và các chuyến đã xếp giao giờ (xe, tài xế bận) để so sánh;
  duyệt một hoặc nhiều đăng ký một lượt (tất cả hoặc không; `POST fleet/requests/:id/approve`, `fleet/requests/approve-batch`) tạo chuyến qua `CalendarFleetService.dispatchApproved`
  (kiểm trùng xe, tài xế, đủ chỗ như điều xe; 409 `FLEET_CONFLICT` thì đăng ký vẫn chờ). Từ chối và trả lại bắt buộc lý do; trả lại thì người đăng ký sửa rồi gửi lại.
- **Cấu hình** (Cài đặt, tab "Duyệt xe", cần `settings`): bốn phần: Bật đăng ký xe; Người duyệt đăng ký xe; Người điều chỉnh lịch điều xe (đã duyệt); Người nhận thông báo mỗi đăng ký mới (chỉ để biết).
  Tắt luồng thì không nhận đăng ký mới (409 `FLEET_REQUESTS_DISABLED`; đăng ký đang chờ vẫn duyệt được), điều xe trực tiếp không đổi. Mặc định bật, nhưng chưa ai được cấp `fleet.request` thì chưa ai thấy nút.
  Mỗi danh sách là chip người được chọn, thêm bớt được; lưu bằng `PUT fleet/request-settings`. Người đăng ký còn chọn thêm người được báo riêng cho từng chuyến; không còn cờ "cần báo lãnh đạo" (đăng ký cũ có cờ vẫn đọc bình thường, cột `notify_boss` giữ nguyên nhưng bỏ qua).
- **Thông báo** `core.calendar-fleet.request-notified` (loại "Điều xe", `CoreCalendarFleetRequestPayload`, deep link `/calendar?fleetRequest=<id>`): `submitted` tới người duyệt đã chọn (chưa chọn ai thì chỉ báo quản trị tenant, qua `recipientPermissions` = `tenant.manage`; không báo theo vai trò hay quyền cũ) và người được báo (người nhận mọi đăng ký, người đăng ký chọn thêm); chuyến xếp mới (`dispatched`) tới người điều chỉnh đã chọn (chưa chọn ai thì quản trị tenant);
  `approved` tới người đăng ký và người đăng ký chọn báo thêm cho chuyến này; `rejected`, `returned` tới người đăng ký kèm lý do; `withdrawn` (rút) tới người duyệt. Tài xế nhận
  thông báo chuyến (`trip-notified`, "assigned") như điều xe thường; người đăng ký không nhận thêm thông báo chuyến lúc duyệt (đã có `approved`), vẫn nhận khi chuyến đổi hoặc huỷ.
- **Quyền xem**: người đăng ký chỉ thấy đăng ký của mình (người được báo mở được đăng ký đó qua liên kết); người duyệt thấy tất cả; chuyến đã duyệt hiện trên lịch theo quy tắc cũ.

| Route | Quyền |
|---|---|
| `GET fleet/requests?view=mine` · `POST fleet/requests` · `PUT fleet/requests/:id` · `POST fleet/requests/:id/cancel` | request |
| `GET fleet/requests?view=queue\|all` · `POST fleet/requests/:id/approve` · `approve-batch` · `reject` · `return` | người duyệt (cấu hình) hoặc quản trị tenant |
| `POST fleet/dispatches`, `batch` · `PUT`, `DELETE fleet/dispatches/:id` · `POST fleet/dispatches/:id/restore` | người điều chỉnh (cấu hình) hoặc quản trị tenant |
| `GET fleet/dispatches/:id/history` | người duyệt, người điều chỉnh, settings, người dùng xe của chuyến (đầy đủ); tài xế của chuyến (cơ bản); người khác 403 |
| `GET fleet/requests/:id` | chủ đăng ký, người duyệt, hoặc người được báo trong đăng ký |
| `GET/PUT fleet/request-settings` | settings |

## Lịch sử điều chỉnh chuyến

Mọi lần xếp, duyệt, sửa, huỷ, khôi phục một chuyến ghi một dòng vào `calendar_fleet_dispatch_history` (migration core `0054`, chỉ thêm bảng): người làm (bản chụp tên), lúc nào, các trường đổi từ cũ sang mới
(đã đổi thành tên dễ đọc: biển số kèm tên xe, tên tài xế, giờ theo giờ Việt Nam), lý do, đăng ký gốc. Chuyến đã duyệt từ đăng ký xe BẮT BUỘC nêu lý do (3 đến 500 ký tự) khi sửa, huỷ, khôi phục; chuyến xếp trực tiếp thì tuỳ chọn.
Sửa mà không đổi gì thì không ghi, không đòi lý do. Người dùng xe, số người, dự án phải gửi lại nguyên khi sửa (máy chủ thay toàn bộ chuyến). Thông báo tài xế cũ, mới và người đăng ký (`trip-notified`, kèm mục đã đổi) giữ nguyên.
Xem: hộp điều xe có tab "Lịch sử"; chi tiết đăng ký đã duyệt hiện lịch sử chuyến. Chưa chạy 0054: lịch sử "chưa khả dụng", điều chỉnh không đòi lý do, mọi thứ khác như cũ.

## Giai đoạn sau (chưa làm ở bản đầu)

Tab Phương tiện (dùng danh sách xe của HRM), đồng bộ lịch ngoài (Google/Outlook), ngoại lệ sửa riêng một lần lặp,
chia sẻ lịch cho người ngoài phạm vi quản lý.
