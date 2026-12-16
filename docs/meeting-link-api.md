# API họp bằng link (máy chủ) - hợp đồng chốt

Họp có link `https://erp.svndts.com/meet/<mã>`: tạo ở chat, ai đăng nhập CÙNG công ty mở link là vào, không đổ chuông. Hợp đồng kiểu dữ liệu nằm ở
`packages/contracts/chat/src/lib/contracts-chat-meetings.ts` và `packages/contracts/realtime/src/lib/{call-signal,meeting-join}.ts`.
Mô tả kiến trúc, bảo mật, triển khai: `docs/internal-calls.md`, mục "Họp bằng link".

## 1. Cuộc họp bền (core API, đường `/api/platform/v1/meetings`)

Mọi người dùng doanh nghiệp đăng nhập đều dùng được (không cần quyền phân hệ). Ghi (POST, PATCH, DELETE) cần mã CSRF như mọi request ghi của ERP.
Cookie phiên `ep_access`. Mọi phản hồi `Cache-Control: no-store`.

| Gọi | Kết quả |
| --- | --- |
| `POST /api/platform/v1/meetings` body `{ "title": "Họp giao ban", "description": "tuỳ chọn", "scheduledAt": "2026-12-07T02:00:00Z", "endAt": "2026-12-07T03:00:00Z", "allowGuests": false, "participantUserIds": ["uuid"] }` | `201` `MeetingView` |
| `GET /api/platform/v1/meetings/mine` | `200` `{ "items": MeetingView[] }`: cuộc họp CÒN HẠN do chính mình tạo HOẶC mình được mời (tối đa 200, `role` cho biết); sắp diễn ra (có giờ dự kiến chưa qua) lên đầu theo giờ gần nhất, rồi mới tạo trước |
| `PATCH /api/platform/v1/meetings/:id` body `{ "allowGuests"?: boolean, "participantUserIds"?: ["uuid"] }` | `200` `MeetingView`; chỉ người tạo (người được mời/người khác: `404`). Ít nhất một trường. `participantUserIds` thay TOÀN BỘ danh sách, người MỚI nhận thông báo mời, người bị bỏ không còn thấy cuộc họp |
| `GET /api/platform/v1/meetings/by-code/:code` | `200` `MeetingView` (cùng công ty, còn hạn); mở link cũng gia hạn 30 ngày. Mọi lý do khác: `404` chung |
| `DELETE /api/platform/v1/meetings/:id` | `200` `{ "id": "...", "revoked": true }`; chỉ người tạo, người khác/không có/đã thu hồi: `404` |

- `title`: bắt buộc, 1-120 ký tự (gọn khoảng trắng). `description` tối đa 1000, `scheduledAt` ISO 8601 có múi giờ (năm 2000-2100); cả hai tuỳ chọn (`null` được).
- `endAt` (giờ kết thúc, migration `0060`): tuỳ chọn; có thì phải có `scheduledAt`, sau `scheduledAt` và cách không quá 7 ngày. API và cột vẫn giữ nhưng từ 2026-12-16
  KHÔNG client nào gửi `endAt` nữa (web, trợ lý, mobile, nút "Tạo phòng họp" của Lịch biểu): giao diện chỉ có giờ BẮT ĐẦU.
- `participantUserIds` (người tham gia, migration `0060`, bảng `chat_schema.meeting_participants`): id người dùng ĐANG HOẠT ĐỘNG của công ty, tối đa 200, bỏ trùng; người tạo bị bỏ qua
  (luôn là chủ phòng). Id lạ/đã nghỉ/sai dạng: `400`, không tạo gì. Mỗi người được mời nhận thông báo "<Tên> mời bạn họp trực tuyến" (xem mục 5). Lịch biểu tạo phòng cho lịch Online thì KHÔNG
  gửi danh sách này (lịch đã tự thông báo người tham dự).
- Lỗi: `400` sai dữ liệu (tiếng Việt trong `message`); `404` message `"Cuộc họp không tồn tại hoặc bạn không có quyền."` (KHÔNG phân biệt không có / hết hạn / thu hồi /
  công ty khác); `429` quá nhanh (tạo 10/phút, tra 60/phút mỗi người); `503` DB công ty chưa chạy migration `0037` (khi tạo); danh sách thì trả rỗng.

`MeetingView`:

```json
{
  "id": "uuid",
  "code": "k3m9x2tq7d4h",
  "url": "https://erp.svndts.com/meet/k3m9x2tq7d4h",
  "path": "/meet/k3m9x2tq7d4h",
  "title": "Họp giao ban",
  "description": null,
  "scheduledAt": "2026-12-07T02:00:00.000Z",
  "createdBy": "uuid",
  "createdByName": "Nguyễn Văn A",
  "createdAt": "ISO UTC",
  "lastUsedAt": "ISO UTC",
  "expiresAt": "ISO UTC (= lastUsedAt + 30 ngày)",
  "isOwner": true,
  "role": "owner | invited | link",
  "endAt": "2026-12-07T03:00:00.000Z",
  "participants": [{ "userId": "uuid", "name": "Trần Thị B", "positionName": "Trưởng phòng", "unitName": "Hành chính" }],
  "allowGuests": false,
  "guestUrl": "chỉ có khi allowGuests VÀ người gọi là người tạo"
}
```

`role`: `owner` = người tạo (thu hồi, sửa người tham gia, bật/tắt khách); `invited` = người được mời (chỉ xem, vào họp); `link` = người cùng công ty mở bằng mã mà không được mời.
`participants`: người được mời (không gồm người tạo), theo tên; chức danh/đơn vị lấy từ sơ đồ tổ chức hiện tại (phân công còn hiệu lực, ưu tiên phân công chính), không có thì `null`.

Mã: 12 ký tự viết thường, bảng `0123456789abcdefghjkmnpqrstvwxyz` (60 bit ngẫu nhiên, CSPRNG). So khớp không phân biệt hoa/thường; client nên cắt khoảng trắng; máy chủ tự đổi `i/l` thành `1`,
`o` thành `0`. `url` dựng từ biến môi trường tuỳ chọn `MEETING_PUBLIC_BASE_URL` (mặc định `https://erp.svndts.com`); client nên ưu tiên `url`, hoặc ghép `origin + path`.

## 2. Vào phòng họp (realtime-api, socket.io)

Tên sự kiện client gửi: **`meeting.join`** (hằng `CALL_MEETING_JOIN_CLIENT_EVENT`), body `{ "code": "k3m9x2tq7d4h" }`, trả qua `ack` một `CallAck` (cùng dạng `call.accept`):

- Thành công: `{ "ok": true, "call": CallState }`. `call.meeting = { id, code, title, ownerId }`, `call.mode = "room"`, `call.status = "active"`, `call.media = "video"`,
  **KHÔNG có `conversationId`** (trường này nay là tuỳ chọn trong `CallState`; cuộc họp không có thẻ cuộc gọi trong hội thoại). `call.hostId` = chủ phòng.
- Lỗi: `{ "ok": false, "error": "...", "message": "..." }`:
  `not_found` (cuộc họp không tồn tại / hết hạn / thu hồi / khác công ty / mã sai dạng, một câu chung), `forbidden` (đã bị chủ phòng mời ra khỏi phiên họp này),
  `too_many` (phòng đủ người, `CALL_MAX_PARTICIPANTS`, hiện 25), `busy` (đang ở cuộc gọi/họp khác), `rate_limited` (quá 20 lần vào/phút), `unavailable`, `not_supported` (tắt tính năng gọi/họp).

Sau khi vào (ack ok), client làm y như sau khi nhận máy một cuộc gọi nhóm:

1. Xin thẻ LiveKit: `POST /api/realtime/v1/calls/<call.callId>/token` (không body, cookie) -> `{ url, token, roomName, identity, isHost }`.
2. Nghe `call.state` (mọi người trong phòng nhận mỗi khi có người vào/rời/đổi chủ phòng), gửi `call.heartbeat` `{ callId }` mỗi 20 giây.
3. Chủ phòng: `call.moderate` `{ callId, userId, action: 'mute' | 'kick' | 'make-host' }`, `call.add` `{ callId, userIds: [...] }` (mời thêm: xem dưới), `call.end` `{ callId, all: true }` (kết thúc cho tất cả).
4. Rời: `call.end` `{ callId }`. Socket ngắt (đóng tab, mất mạng) thì máy chủ tự cho rời. Chia sẻ màn hình, chat trong họp, gửi tệp: như cuộc gọi (kênh dữ liệu LiveKit, không lưu).

Hành vi cần biết:

- Người đầu tiên vào tạo phòng; người sau vào chung phòng (`joined` ngay, không chuông). Chủ phòng = người tạo cuộc họp nếu họ ở trong phòng (họ vào sau thì lấy lại quyền); chưa vào thì người đầu tiên tạm giữ,
  rời thì chuyển cho người đang nghe đầu tiên, `make-host` chuyển tay.
- Hết người thì phòng đóng ngay; link vẫn dùng được, người vào lại mở phòng mới (không có thời gian chờ 2-5 phút: tải lại trang khi là người duy nhất sẽ mở phòng mới, người khác vào sau không bị ảnh hưởng).
- `kick`: người bị mời ra không tự vào lại bằng link tới khi phòng đóng (hết người) hoặc chủ phòng chủ động `call.add` lại họ.
- Người đang họp không nhận/gọi cuộc khác ("dấu bận" như cuộc gọi). Vào lại cùng phòng từ tab thứ hai của chính mình là idempotent.

## 3. Mời thêm người vào họp (chủ phòng, `call.add`)

Dùng đúng `call.add` hiện có: người được mời nhận `call.incoming` qua socket (web/app đang mở; trường `call.meeting` có để hiện "Mời vào cuộc họp <tên>"; `call.conversationId` vắng) và `call.accept`
`{ callId }` để vào (hoặc `call.decline`). Chuông 45 giây như cuộc gọi. **Chưa có push FCM** cho lời mời họp (app mobile tắt thì không đổ chuông); app đang mở nhận qua socket. Người được mời cũng có thể mở link.
Client dùng `call.meeting` để phân biệt lời mời họp (không có `conversationId`, không có `deepLink` chat).

## 4. Việc phía web

- Nginx gateway đã chuyển mọi đường không khớp sang `apps/web` (`location / -> platform_web`), nên `/meet/<mã>` tới được `apps/web` mà KHÔNG phải sửa nginx.
- `apps/web/src/proxy.ts` phải coi `/meet/*` là trang cần đăng nhập (thêm vào `protectedTenantRoute`, `matcher`, và đặt `next` như `/call`), và `NEXT_PAGES` ở `login-form.tsx` phải cho phép
  `^/meet/[0-9a-hjkmnp-tv-z]{12}$` để đăng nhập xong quay lại đúng link. (Máy chủ không đụng phần này.)

## 5. Thông báo mời họp

Khi tạo cuộc họp có `participantUserIds` (hoặc PATCH thêm người), máy chủ ghi sự kiện outbox `core.chat.meeting.invited` (`CORE_MEETING_INVITED_EVENT`, payload
`CoreMeetingInvitedPayload`: `meetingId, code, title, scheduledAt, endAt, actorUserId, actorName, recipientUserIds, summary, deepLink`) trong CÙNG giao dịch. notification-worker tạo thông báo
module `chat`, category `meeting` ("Mời họp trực tuyến"): tiêu đề "<Tên> mời bạn họp trực tuyến", nội dung "<tên phòng> · <giờ bắt đầu>" (chỉ giờ bắt đầu, `endAt` cũ nếu có cũng bỏ qua), `deepLink` = `/meet/<mã>` (đường cho phép
của `notificationDeepLink`). Web mở trang vào họp, mobile mở phòng họp (`meetingCodeOf`), trợ lý mở cửa sổ họp (mục 5n). Thông báo này đẩy FCM như thông báo thường (`fcm-dispatcher.ts` chỉ bỏ
các thông báo `chat` KHÁC `meeting`, vì tin nhắc tên đã có gói đẩy riêng).

