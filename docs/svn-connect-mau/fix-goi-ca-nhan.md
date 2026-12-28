# SVN Connect theo mẫu — Fix: GỌI trong vùng CÁ NHÂN (khách ↔ khách)

Nhánh `feat/mau-fix-goi-canhan` (gốc `3cac13f75`, đã gồm W0–W7). Khoảng trống của W7 (mục 8): `ConnectCallService.customerTarget` trả `not_supported`
cho hội thoại cá nhân, và web vùng cá nhân TẢI LẠI ĐỊNH KỲ (danh sách 10 giây, khung chat 8 giây) vì socket khách của trình duyệt cần cookie doanh nghiệp.
Bản này đóng cả hai: gọi 1-1 bạn bè và gọi nhóm cá nhân, và realtime web cho vùng cá nhân.

Dùng LẠI nguyên hạ tầng gọi của W6 (máy trạng thái cuộc gọi, LiveKit, thẻ `kind='call'`, đẩy chuông `connect.call.*`, worker ghi thẻ). KHÔNG thêm dịch vụ ngoài.

## 1. Quyết định

| Quyết định | Lý do |
|---|---|
| Mọi cuộc gọi cá nhân đi đường `group` của máy trạng thái (kể cả chat bạn bè 1-1: nhóm 2 người) | realtime-api chỉ đổ chuông KHÁCH qua `customers`/`customerIds`; đường 1-1 cũ chỉ đổ chuông nhân viên. Dùng group là cách duy nhất đổ chuông một khách khác mà không viết máy trạng thái thứ hai. |
| Không theo cài đặt gọi của DOANH NGHIỆP (`connect_schema.call_settings`), mà theo cài đặt VÙNG CÁ NHÂN | Vùng cá nhân không có doanh nghiệp/gói; bật/tắt và trần số người là của Super admin vùng cá nhân. |
| realtime-api BỎ cổng `feature.video_call` của gói khi `target.personal` | Vùng cá nhân không có gói; api đã quyết theo cài đặt vùng cá nhân. |
| Thẻ LiveKit gắn tenant cá nhân (`callRoomName(tenantId, callId)`); bản ghi cuộc gọi lưu theo tenant | Cách ly: thẻ/cuộc của vùng cá nhân không bao giờ chạm phòng/cuộc của doanh nghiệp và ngược lại. |
| Web: thẻ CÁ NHÂN (Bearer `cx1`) cho cả REST cuộc gọi và socket (`auth.token`), không cookie | Không đè phiên doanh nghiệp; socket vào đúng phòng riêng của khách trong tenant cá nhân. |

## 2. Hợp đồng (bổ sung, không phá vỡ)

- `ConnectPersonalSpaceSettings` (`contracts-connect/connect-personal.ts`): thêm `callsEnabled` (mặc định true) và `callMax` (2–50, mặc định 8). Vào
  `CONNECT_DEFAULT_PERSONAL_SPACE_SETTINGS`, `CONNECT_PERSONAL_SETTING_RANGES` (callMax), và `ConnectPersonalSessionResponse.settings` (cho web/mobile biết bật & trần).
- `ConnectCallTarget` (realtime-api `realtime-call-ports.ts`) và `ConnectCallTargetResponse` (api `connect-call.service.ts`): thêm cờ `personal`. `parseConnectCallTarget`
  đọc `personal`.
- Danh sách người mời (`ConnectCallCandidates`) và kiểm "Thêm người" (`ConnectCallAddCheck`) dùng lại nguyên của W6 (phía khách: `staff` rỗng cho vùng cá nhân).

## 3. API

### 3.1 Khách — realtime-api (`/api/connect/v1/calls`, thẻ `cx1` CÁ NHÂN qua `Authorization: Bearer`)
Giống hệt khách doanh nghiệp (W6), nay chạy được trong tenant cá nhân:
`POST calls` `{conversationId, media}` → `CallStartResponse` · `POST calls/:id/{accept,decline,end,heartbeat,token,add}` · `GET calls/config` · `GET calls/ringing`.
`POST calls/:id/add` `{customerIds}` mời thêm thành viên KHÁC của chính hội thoại.

### 3.2 Khách — api (`/api/connect/v1`, thẻ cá nhân)
- `GET chat/conversations/:id/call-candidates` → `ConnectCallCandidates` (chỉ thành viên khác; `staff: []`). (`personalRouteAllowed` đã cho `chat/*`.)
- `GET|PUT me/call-prefs` → `ConnectCustomerCallPrefs` (đặt "Nhận cuộc gọi đến" theo TÀI KHOẢN cá nhân). **MỚI cho phép thẻ cá nhân** (thêm `me/call-prefs` vào `PERSONAL_ALLOWED`).

### 3.3 Nội bộ (realtime-api → api, `x-service-token`)
`GET platform/internal/v1/connect/calls/target/:tenantId/:conversationId?customerId=` và `.../calls/add-check/...`: với tenant cá nhân, `ConnectCallService` rẽ nhánh
`personalTarget`/`personalAddCheck`/`personalCandidates` — dạng group, `staffIds: []`, cờ `personal`, trần `callMax`, tôn trọng `customer_call_prefs.ring_enabled`.

### 3.4 Super admin
`GET|PUT /api/platform/v1/connect-admin/personal-space`: thêm `callsEnabled`, `callMax` (giao diện: ô tích "Cho gọi…" + ô số "Số người tối đa…").

## 4. Realtime web vùng cá nhân (thay cho tải lại định kỳ)
- `usePersonalRealtime` (`personal/personal-calls.tsx`): mở socket khách bằng `auth.token` = thẻ cá nhân (realtime-api đã nhận `auth.token` cho socket khách từ W7-mobile;
  `realtime.gateway` đọc `auth.token` kể cả khi có Origin/cookie), vào phòng `connect:customer:<tenant cá nhân>:<khách>`, nghe `connect.customer.changed` → tải lại.
  Giữ TẢI LẠI DỰ PHÒNG 30 giây (trước là 8–10 giây). Hành vi khu DOANH NGHIỆP không đổi (vẫn cookie).
- Nút gọi hiện trong khung chat cá nhân (prop `personalCalls` của `ConnectThread`: không theo `meetings/config` của doanh nghiệp); màn cuộc gọi là `CustomerCallScreen` xanh dùng chung,
  cấp qua `ConnectPersonalCalls` (một `CustomerCallProvider` với `api=personalCallApi`, `token=personalBearer`, `registerSlot=false` để không đè nút gọi của khu doanh nghiệp).

## 5. Bảo mật / cách ly
- Khách chỉ thao tác cuộc gọi của chính mình (`isConnectCustomer`); cuộc lưu theo tenant → khách tenant khác không chạm được (test IDOR).
- Thẻ LiveKit chỉ vào phòng `ep-<tenant cá nhân>-<callId>`; phòng hai tenant không trùng.
- Vùng cá nhân không có nhân viên → `staffIds`/`staff` luôn rỗng; không lộ gì của doanh nghiệp.
- "Thêm người" chỉ thành viên của chính hội thoại.

## 6. Mobile cần gì (các agent mobile làm sau)
- Gọi: dùng lại nguyên REST/sự kiện gọi của W6 nhưng với thẻ CÁ NHÂN (Bearer `cx1` của `personal/session`). Nút gọi hiện trong khung chat cá nhân khi `settings.callsEnabled`.
- Socket khách bằng `auth.token` = thẻ cá nhân (app đã làm cho W7); chuông `connect.call.push.incoming` có `tenantCode='ca-nhan'` → mở `/ca-nhan/chat/<id>`.
- Đặt "Nhận cuộc gọi đến" cá nhân: `GET|PUT /api/connect/v1/me/call-prefs` bằng thẻ cá nhân.

## 7. Chưa làm / hạn chế (trung thực)
- Chat bạn bè 1-1 vẫn hiện THẺ cuộc gọi dạng "nhóm" ("Cuộc gọi nhóm …") vì dùng đường group; nội dung/đổ chuông đúng, chỉ nhãn thẻ là group (worker W6 giữ nguyên).
- Web chưa có màn đặt "Nhận cuộc gọi đến" riêng cho vùng cá nhân (route đã mở; chỉ thiếu UI). App nên làm.
- Kiểm thử tích hợp PostgreSQL (`connect-goi-ca-nhan.integration.spec.ts`) chạy ở CI, chưa chạy ở máy phát triển.
