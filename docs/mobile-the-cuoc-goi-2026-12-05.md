# Thay đổi cho app mobile: thẻ cuộc gọi, nhặt chuông, cuộc gọi nhỡ (2026-12-05)

Dành cho nhóm mobile. Chi tiết máy chủ: `docs/internal-calls.md` (mục "Thẻ cuộc gọi trong hội thoại", "Nhặt cuộc gọi đang đổ chuông", "Thông báo Cuộc gọi nhỡ"). Mọi thay đổi **chỉ thêm**.
Migration tenant mới: `0036-chat-call-messages` (chạy tự động khi deploy).

## 1. Thẻ cuộc gọi trong hội thoại (`kind: 'call'`)

- `ChatMessageView.kind` có thêm giá trị `call`; tin này có `call` (không `null`) và `body` là chữ dự phòng ("Cuộc gọi video · 05:12", "Cuộc gọi thoại nhỡ"...) cho bản cũ.
- `call` = `{ callId, media: 'audio'|'video', mode, initiatorId, startedAt, answeredAt|null, endedAt, durationSeconds, endReason, participants: [{ userId, status }] }`.
  `endReason`: `hangup | cancelled | declined | timeout | busy | host_ended`. `status` cuối: `left` (đã vào cuộc, người gọi cũng `left`), `declined`, `missed`, `busy`, `invited`, `joined`.
- App tự suy cách hiển thị theo người xem:
  - mình là `initiatorId`: `answeredAt` có = "Đã gọi · mm:ss"; không thì `cancelled` = "Đã huỷ", `declined` = "Bị từ chối", `busy` = "Máy bận", còn lại "Không trả lời";
  - mình là người được mời: `status` của mình `left` = "Cuộc gọi · mm:ss", `declined` = "Đã từ chối", còn lại = "Cuộc gọi nhỡ" (tô đỏ).
  - Nút **GỌI LẠI**: gọi `call.invite` (socket) vào đúng `conversationId`, cùng `media`.
- Không sửa/thu hồi/ghim/thả cảm xúc/chuyển tiếp/trả lời được thẻ (API trả 400/403/404 như với tin hệ thống): ẩn các thao tác này khi `kind === 'call'`. Thẻ không có trong tìm kiếm.
- Danh sách hội thoại: `lastMessage.kind = 'call'`, `lastMessage.excerpt` đã theo người xem ("Cuộc gọi nhỡ", "Cuộc gọi video"...), có thêm `lastMessage.call`. Cuộc gọi nhỡ tăng `unreadCount` của người nhỡ; người đã nghe máy, đã từ chối, người gọi thì không.
- Realtime: nhận `core.chat.changed` `message.created` như tin thường (không có thông báo đẩy chat cho thẻ này). Máy người gọi không nhận tín hiệu: tự làm mới hội thoại khi cuộc gọi kết thúc.
- `kind` mới là điều **client phải chịu được**: `switch (kind)` thiếu nhánh `call` thì rơi về hiển thị `body`.

## 2. Nhặt cuộc gọi đang đổ chuông

`GET /api/realtime/v1/calls/ringing` (cookie đăng nhập như `calls/config`) → `{ items: [{ call: CallState, ringTimeoutMs, ringOn: 'all'|'desktop' }] }`.
Gọi khi app trở lại phía trước và mỗi lần socket nối lại; có `items[0]` thì hiện màn Nhận/Từ chối như khi nhận `call.incoming` (chống trùng theo `callId`; `ringTimeoutMs` là thời gian chuông còn lại).

## 3. Thông báo "Cuộc gọi nhỡ" (FCM, có hiển thị)

Gói **notification** thường (kênh/âm thông báo thường, không phải chuông cuộc gọi): tiêu đề "Cuộc gọi nhỡ", nội dung `<tên> · Thoại|Video` (nhóm thêm ` · <tên nhóm>`).
Data: `type: 'call.missed'`, `callId`, `conversationId`, `fromUserId`, `fromName`, `groupName`, `media`, `deepLink = /chat/<conversationId>`, `webLink`, `module: 'chat'`, `targetId`. Chạm vào thì mở hội thoại. Tag `call:<callId>:missed`.
Chỉ gửi cho người nhỡ (không gửi người đã nhận/từ chối).

## 4. Trường mới trong `CallState.participants[]` (tuỳ chọn)

`joinedAt?`, `leftAt?` (ISO). Bỏ qua được.
