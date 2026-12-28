# SVN Connect theo mẫu — W6: gọi nhóm, "Thêm người", lịch sử gọi, họp online với khách

Mẫu: `erp_chat_mockup.html` màn **13** (Gọi điện trong app) và **14** (Họp online), sơ đồ "Gọi điện thoại cá nhân/nhóm". Nhánh `feat/mau-w6-goi-hop`.
Nền cuộc gọi 1-1 khách ↔ nhân viên: `docs/svn-connect.md` mục 4.3.7 và `ERP-local/connect-goi-hop-dong.md` (vẫn đúng; tài liệu này chỉ ghi phần THÊM).
Hợp đồng kiểu: `packages/contracts/connect/src/lib/connect-goi-hop.ts`, `packages/contracts/realtime/src/lib/{call-signal,connect-call}.ts`.
Migration: tenant core **0078** `0078-connect-goi-nhom-hop-online.sql` (chỉ bảng mới, chạy lại được, api/worker tự bỏ qua khi chưa có bảng).

## 1. Quyết định

| Quyết định | Lý do |
|---|---|
| "👥 Thêm người" dùng lại máy trạng thái cuộc gọi (`call.add`), cuộc 1-1 thành cuộc nhóm (`connect.group = true`, `mode: 'room'`) | Không có máy trạng thái thứ hai; chuông, nhịp tim, chờ nối lại, thẻ LiveKit y như cũ |
| Cuộc gọi với khách KHÔNG BAO GIỜ thành "phòng một người": còn một người là kết thúc (khác cuộc nội bộ đã thêm người) | Khách không được ở một mình trong phòng LiveKit của công ty |
| Ai mời được ai do **api** quyết (realtime-api không chạm DB): nhân viên hỏi bằng cookie của chính họ, khách hỏi qua đường nội bộ | Cùng mô hình "ai gọi được ai" của 1-1 |
| Khách chỉ mời được **người của chính hội thoại**: khách khác đang hoạt động, nhân viên khách đã thấy (phụ trách, chủ hội thoại riêng, thành viên, người đã nhắn) | Không lộ danh bạ nhân viên cho khách |
| Gọi cả nhóm trong hội thoại nhóm: đổ chuông mọi khách đang hoạt động + nhân viên thành viên (trừ người gọi), trong trần `groupCallMax` | Như gọi nhóm nội bộ; một người nghe máy KHÔNG làm người khác tắt chuông (khác "khách gọi 1-1: ai nhận trước được") |
| Nhỡ cuộc gọi nhóm: khách/nhân viên được mời mà không nghe đều được báo, kể cả khi người khác đã nói chuyện | Như cuộc gọi nhóm nội bộ; 1-1 giữ luật cũ |
| Lịch sử gọi là bảng riêng `call_logs` (worker ghi CÙNG giao dịch với thẻ cuộc gọi, idempotent theo `call_id`) | Thẻ trong chat có thể bị xoá lịch sử phía người xem; hồ sơ khách cần bản bền, tra theo khách |
| Ghi vào CRM bằng SỰ KIỆN `connect.crm.activity_requested` (outbox cùng giao dịch) → CRM tự ghi hoạt động `CALL`/`MEETING` trạng thái DONE | Không ghi chéo schema; CRM tắt ở tenant thì bỏ qua; inbox chống trùng + dấu `[SVN Connect: <nguồn>]` |
| Họp online dùng lại **cuộc họp bằng link** của chat nội bộ (`chat_schema.meetings`) làm phòng; `connect_schema.meetings` gắn phòng đó với MỘT hội thoại (+ đơn hàng của hội thoại) | Nhân viên vào `/meet/<mã>` như mọi cuộc họp (ghi âm, chia sẻ màn hình, chat trong họp có sẵn); không thêm hạ tầng |
| Khách vào phòng họp bằng **thẻ khách** (`connect.meeting.join`), như "khách vào bằng link" (`guests`) nhưng thêm `connectGuests`: tín hiệu đi phòng riêng của khách, thẻ LiveKit chỉ vào đúng phòng, KHÔNG thấy mã link họp | Không cần bật "cho khách" của link; khách không mở phòng (chưa có nhân viên → `not_started`), phòng đóng khi nhân viên cuối cùng rời |
| Thẻ mời / nhắc / huỷ / biên bản họp là tin `kind: 'system'` với `systemEvent.type = 'connect.meeting'` | Không đổi ràng buộc `kind` của bảng tin (tránh đụng các phần khác); bản cũ hiện `body` (giờ tuyệt đối) |
| Ghi hình: ghi âm hiện có lưu trên MÁY người ghi (hợp đồng ghi âm 07/12, không tải lên máy chủ) → biên bản có ô "link ghi hình" nhân viên tự dán (chỉ https) | Không có bản ghi nào trên máy chủ để gắn tự động |
| Không thêm khoá quyền mới | Gọi/mời họp khách đi theo quyền hộp thư khách hiện có (`connect.inbox.view` + phạm vi hội thoại), như gọi 1-1; ghi cài đặt cần `connect.inbox.manage` (đã có nhãn ở nhóm "Khách hàng · SVN Connect") |

## 2. Dữ liệu (core 0078)

- `connect_schema.call_settings` (1 dòng): `group_calls_enabled`, `customer_add_people`, `group_call_max` (2–50, mặc định 8), `customer_meetings_enabled`, `meeting_reminder_minutes`
  (0–1440, mặc định 15; 0 = tắt), `meeting_max_schedule_days` (1–30), `meeting_default_minutes` (15–480), `meeting_summary_card`, `crm_activity_enabled`.
- `connect_schema.customer_call_prefs`: thiết bị mặc định của khách (`mic_on`, `camera_on`, `speaker_on`, `noise_suppression`, `ring_enabled`). `ring_enabled = false`:
  nhân viên gọi khách đó được trả "Khách đã tắt nhận cuộc gọi, hãy nhắn tin cho khách."; cuộc gọi nhóm bỏ khách đó khỏi danh sách đổ chuông.
- `connect_schema.call_logs`: chiều (`inbound` khách gọi / `outbound`), `media`, `is_group`, `outcome` (answered | missed | declined | busy | cancelled | failed), người gọi,
  `customer_ids[]` (GIN), `staff_ids[]` (đã gọi/đã nghe), `participants` (kèm tên lúc gọi), thời điểm, `duration_seconds`, `message_id` (thẻ cuộc gọi).
- `connect_schema.meetings`: `room_meeting_id` (→ `chat_schema.meetings.id`, không FK để giữ lịch sử), `conversation_id`, `crm_order_id`, tên, giờ bắt đầu/kết thúc,
  người tạo (staff | customer), `cancelled_at`, `reminded_at`, `sessions_count`, `last_session`.
- `connect_schema.meeting_sessions`: mỗi lần phòng mở → đóng (PK `meeting_id, call_id`), người tham gia, `minutes`, `recording_url`, `message_id` (thẻ biên bản).

## 3. API

### 3.1 Khách — api (`/api/connect/v1`, thẻ khách theo tenant; ghi bằng cookie cần `x-connect-csrf`)

| Route | Kết quả |
|---|---|
| `GET meetings/config` | `ConnectMeetingConfig` `{ enabled, customerCanCreate, maxScheduleDays, defaultMinutes, groupCallsEnabled, customerAddPeople }` |
| `GET meetings?conversationId=` | `ConnectMeetingList` (sắp/đang diễn ra trước, rồi đã kết thúc trong 7 ngày; đã huỷ hiện thêm 1 ngày) |
| `POST meetings` `CreateConnectMeetingBody` (`conversationId` bắt buộc; `scheduledAt` vắng = "Họp ngay") | 201 `ConnectMeetingView`; 403 khi công ty tắt khách tạo họp; 400 giờ đã qua / quá xa / thời lượng sai; 409 chưa có nhân viên phụ trách; 429 quá 10 cuộc/giờ |
| `GET meetings/:id`, `POST meetings/:id/cancel` (chỉ người tạo) | `ConnectMeetingView` |
| `GET me/call-prefs`, `PUT me/call-prefs` (một phần) | `ConnectCustomerCallPrefs` |
| `GET chat/conversations/:id/call-candidates` | `ConnectCallCandidates` (chỉ người của chính hội thoại; `subtitle` luôn null) |

`ConnectMeetingView` phía khách: `joinPath = /<mã-dn>/hop/<id>`, `copyLink = <CONNECT_PORTAL_ORIGIN>/<mã-dn>/hop/<id>`; KHÔNG có mã link họp.

### 3.2 Khách — realtime-api (`/api/connect/v1/calls`, gateway chuyển tiền tố này)

| Route / sự kiện | Kết quả |
|---|---|
| `POST calls/:callId/add` `{ userIds?, customerIds? }` | `CallAck` (HTTP 200). Lỗi: `forbidden` (chưa vào cuộc / công ty không cho khách thêm người / người ngoài hội thoại), `not_found`, `invalid`, `busy`, `too_many`, `rate_limited`, `not_supported` (phòng họp) |
| `POST calls/meetings/:meetingId/join` `{}` | `CallStartResponse` `{ ok, call, token }`; `not_started` = phòng chưa có nhân viên (chờ, thử lại mỗi 5 s); `not_found` |
| Socket khách `call.add` `{ callId, userIds?, customerIds? }` | ack `CallAck` |
| Socket khách `connect.meeting.join` `{ meetingId }` | ack `CallAck`, rồi `POST calls/:callId/token` |
| Rời / nhịp tim / xin lại thẻ (cả phòng họp) | `calls/:callId/end|heartbeat|token` có sẵn |

`call.state` gửi khách: cuộc nhóm có `connect.group`, `connect.conversationKind`, `connect.customerIds`, `connect.names` (chỉ tên người khách được thấy); phòng họp có
`meeting` (mã = ''), `guests`, `connectGuests`, chỉ người đang trong phòng. Đẩy chuông khách (`connect.call.push.incoming`) thêm `group: true`; mỗi khách một gói.

### 3.3 Nhân viên — api (`/api/platform/v1/connect`, JWT; ghi cần CSRF)

| Route | Kết quả |
|---|---|
| `GET call-settings`, `PUT call-settings` (cần `connect.inbox.manage`, có nhật ký `call_settings.update`) | `ConnectCallSettings` |
| `GET chat/conversations/:id/call-candidates?q=` | `ConnectCallCandidates` (khách + thành viên; `q` ≥ 2 ký tự tìm nhân viên đang hoạt động) |
| `GET chat/conversations/:id/call-add-check?userIds=a,b&customerIds=c` | realtime-api hỏi bằng cookie của nhân viên |
| `GET chat/conversations/:id/calls?before=&limit=`, `GET customers/:id/calls?before=&limit=` | `ConnectCallLogPage` (chỉ hội thoại người xem mở được; khách ngoài phạm vi 404) |
| `GET chat/conversations/:id/meetings`, `POST chat/conversations/:id/meetings` (`staffUserIds?` mời thêm đồng nghiệp) | `ConnectMeetingList` / 201 `ConnectMeetingView` (`joinPath = /meet/<mã>`) |
| `GET meetings/:id`, `POST meetings/:id/cancel`, `PUT meetings/:id/session` `{ minutes?, recordingUrl? }` | `ConnectMeetingView` |
| Socket nhân viên `call.add` `{ callId, userIds, customerIds? }` | Mọi nhân viên ĐANG trong cuộc gọi Connect (không cần là chủ phòng) |

### 3.4 Nội bộ (realtime-api → api, `x-service-token`)

`GET platform/internal/v1/connect/calls/add-check/:tenantId/:conversationId?customerId=&userIds=&customerIds=` ·
`GET platform/internal/v1/connect/meetings/:tenantId/:meetingId/access?customerId=` (cuộc họp chưa huỷ, link còn hiệu lực, khách là thành viên đang hoạt động).
`GET .../call-target` và `calls/target` cũ nay trả thêm `group, customers, maxParticipants, conversationTitle, staffNames` cho hội thoại nhóm.

## 4. Luồng nền (worker)

- `connect.call.ended` (hàng đợi `connect.call.ended.v1`): thẻ cuộc gọi (cuộc nhóm: "Cuộc gọi nhóm thoại · 05:12", thẻ có `group`, `joinedCount`, `names`), dòng `call_logs`,
  yêu cầu CRM (khi khách gắn `crm_customer_id` và bật `crm_activity_enabled`), báo nhỡ (`missedCustomerIds`, `missedStaffIds`).
- `connect.meeting.room_ended` (cùng hàng đợi; realtime-api phát khi MỌI phòng họp bằng link đóng): chỉ làm khi cuộc họp gắn Connect; phiên dưới 1 phút một người thì bỏ;
  ghi `meeting_sessions`, thẻ "📝 Biên bản họp" (khi bật), `last_session`, yêu cầu CRM "Gặp mặt".
- Nhắc giờ họp: mỗi 30 giây (`processConnectMeetingJobs`), cuộc họp bắt đầu trong `meeting_reminder_minutes` phút tới: thẻ "⏰ Sắp đến giờ họp", `connect.notice` cho khách,
  `connect.message.sent` (người gửi hệ thống) cho nhân viên được mời, đánh dấu `reminded_at` (khoá dòng, cùng giao dịch).
- Tạo cuộc họp: thẻ "📹 Mời họp online", `connect.notice` cho khách, `core.chat.meeting.invited` cho nhân viên được mời (thông báo "mời bạn họp trực tuyến", mở `/meet/<mã>`,
  thấy ở "Cuộc họp của tôi"). Huỷ: thu hồi link họp + thẻ huỷ.
- CRM: `packages/modules/crm/src/lib/infrastructure/crm-connect-activities.ts` (hàng đợi CRM, chỉ tenant bật CRM).

## 5. Bảo mật

- Khách chỉ thao tác cuộc gọi/phòng có chính mình (`customerIds` / `connectGuests`); mọi trường hợp khác "Cuộc gọi không còn" (kiểm thử IDOR ở `realtime-connect-group-calls.spec.ts`).
- Bản gửi khách lọc nhân viên chỉ đang đổ chuông (cả trong `names`); phòng họp không có mã link; "Thêm người" của khách không có chức danh/đơn vị (kiểm thử `connect-goi-hop.spec.ts`).
- Thẻ LiveKit của khách: đúng phòng, ≤ 10 phút, tên = tên của CHÍNH khách đó.
- Giới hạn: khách tạo họp 10/giờ; mời thêm 6 lần/phút/người, tối đa 20 người/lần; vào phòng 20 lần/phút; trần người theo cài đặt + gói.
- Nhật ký: `meeting.create`, `meeting.cancel`, `meeting.session.update`, `call_settings.update` (`connect_schema.audit_logs`); vòng đời cuộc gọi `call.add`, `meeting.join` (CallLifecycle).

## 6. Chưa làm / cần biết

- Không tự gắn bản ghi hình (ghi âm chỉ nằm trên máy người ghi); biên bản có ô dán link https. Giao diện nhân viên để dán link chưa có (chỉ API `PUT meetings/:id/session`).
- Trạng thái "đang diễn ra" của cuộc họp tính theo giờ lịch, không theo phòng thật (realtime-api không báo lúc phòng MỞ).
- Mobile (Flutter), App Links/AASA cho `/*/hop/*` của cổng khách: phần mobile.
- Kiểm thử tích hợp PostgreSQL (`connect-goi-hop.integration.spec.ts`) chạy ở CI, chưa chạy được ở máy phát triển.
