# SVN Connect — Hoàn thiện: trang pháp lý công khai + nhóm khách trong danh sách chat

Nhánh `feat/mau-fix-trang-cong-khai` (cắt từ đầu lô tích hợp `3cac13f75`). Hai việc nhỏ chốt lô "Connect theo mẫu khách".

## 1. Trang công khai Chính sách riêng tư / Điều khoản sử dụng

Mục tiêu: có URL công khai `/privacy` và `/terms` để Google cho Publish ứng dụng OAuth (Google Drive cá nhân) — Google yêu cầu URL Chính sách riêng tư và Điều khoản công khai, không cần đăng nhập.

Hai trang đã có sẵn từ commit `ada56ae46` (18/12, nằm trong base) tại:
- `apps/web/src/app/privacy/page.tsx` → `https://erp.svndts.com/privacy`
- `apps/web/src/app/terms/page.tsx` → `https://erp.svndts.com/terms`
- Khung chung + style: `apps/web/src/app/_legal/legal-page.tsx`, `apps/web/src/app/_legal/legal-page.module.scss`

Đợt này bổ sung/hoàn thiện:
- **Email liên hệ mặc định** `lienhe@svndts.com` (trước đây để trống nếu không đặt biến môi trường). `legalContactEmail()` trong `_legal/legal-page.tsx` nay luôn trả một địa chỉ; vẫn đè được bằng `NEXT_PUBLIC_LEGAL_CONTACT_EMAIL`. Hằng số: `LEGAL_CONTACT_EMAIL_DEFAULT`.
- **Liên kết từ trang đăng nhập**: thêm dòng "Chính sách riêng tư · Điều khoản sử dụng" dưới chân thẻ đăng nhập (`apps/web/src/app/_components/login-form.tsx`, style `.legal` trong `login/login-screen.module.css`), hiện cho cả cổng doanh nghiệp và cổng quản trị.

### Phục vụ KHÔNG cần đăng nhập — vì sao đã đúng sẵn
`apps/web/src/proxy.ts` (middleware):
- `/privacy`, `/terms` không nằm trong `protectedTenantRoute`/`protectedPlatformRoute` → không có cookie `ep_access` vẫn `NextResponse.next()` (không chuyển về `/login`).
- `hostIsolation`: trên **host ERP** (`erp.svndts.com`) hai đường này không bị viết lại vào `/connect-portal` (chỉ `/connect-portal/*` mới bị chặn). Trên host cổng khách (`connect.svndts.com`) chúng bị viết lại vào cổng khách (404) — đúng ý: trang pháp lý dùng URL host ERP.
- Đã khoá hành vi bằng kiểm thử trong `apps/web/src/proxy.spec.ts`.

### Việc còn lại của người dùng (ngoài code)
Sau khi deploy: dán `https://erp.svndts.com/privacy` vào Google Cloud Console → Branding → Privacy policy URL (và `.../terms` cho Terms of service), rồi bấm Publish. **Không** đụng Google Console trong lô này.

### Biến môi trường (tuỳ chọn)
`NEXT_PUBLIC_LEGAL_CONTACT_EMAIL` — đè email liên hệ; không đặt thì dùng `lienhe@svndts.com`. Không bắt buộc để deploy.

## 2. Hiện NHÓM khách trong "Tin nhắn › Khách hàng" (phía nhân viên)

Trước đây danh sách chat của nhân viên (`GET /api/platform/v1/connect/chat-list`) chỉ trả hội thoại 1-1 với khách; nhóm khách chỉ ở màn `/customers`. Chủ doanh nghiệp muốn nhóm khách cũng hiện trong danh sách "Khách hàng" của khung chat nội bộ.

### Thay đổi
- **Máy chủ** `packages/platform/connect/src/lib/connect-staff.service.ts` → `chatList()`: câu SQL nay gồm thêm **nhóm (`c.kind = 'group'`) mà nhân viên đang là THÀNH VIÊN** (`participants` còn hiệu lực, `left_at IS NULL`), đứng chung và xếp theo thời gian với hội thoại 1-1. Nhóm đã giải tán vẫn hiện (đọc lại lịch sử). Hành vi 1-1 giữ nguyên.
  - Phạm vi dựa theo **thành viên**, không theo quyền `connect.group.manage`: người quản lý nhóm vẫn thấy mọi nhóm ở **màn Khách hàng** (`conversations()`), nhưng **danh sách chat** chỉ gồm nhóm của chính mình → không rò nhóm mình không tham gia. Khớp đúng tập nhóm mà `readAll()` (Đánh dấu đã đọc tất cả) đã dùng.
- **Giao diện (feature-chat)** `packages/features/chat/src/lib/conversation-list.tsx`: dòng của nguồn khách khi là nhóm dùng **ảnh nhóm** (`ConversationAvatar kind='group'`, biểu tượng nhóm) và thêm **dấu "Nhóm"** cạnh nhãn "Khách" (dấu "Nhóm" hiện cả ở tab Khách hàng để phân biệt với 1-1). Số chưa đọc, dòng phụ, bấm-mở giữ như cũ.
- **Giao diện (feature-connect)** `packages/features/connect/src/lib/chat-list.tsx`: `toChatListItem` vốn đã ánh xạ `kind: 'group'`; `customerPreview` nay xử lý nhóm chưa có tin (để trống thay vì câu của 1-1). Khung chat mở nhóm (`ConnectChatListThread`) đã sẵn sàng cho nhóm (đầu khung "Nhóm khách · N thành viên", gọi nhóm, họp...), mở giống như từ màn Khách hàng.

### API / DTO / realtime (cho agent mobile)
- Route KHÔNG đổi: `GET /api/platform/v1/connect/chat-list` → `{ items: StaffConversation[], unreadTotal }`. Nay `items` gồm cả `kind: 'group'`.
- DTO: `StaffConversation` (= `ConnectConversationView` + trường nhân viên). Với nhóm: `kind: 'group'`, `title` = tên nhóm, `customer: null`, `memberCount`, `myRole`, `dissolvedAt`, `avatarVersion`, `unreadCount`, `lastMessage`.
- Mở thread nhóm: như cũ — `GET /api/platform/v1/connect/chat/conversations/:id`, `.../messages`, đánh dấu đọc `POST .../read`. Ảnh nhóm (nếu cần): `GET .../group-avatar`.
- Realtime: tín hiệu `connect.staff.changed` (đã có) để nạp lại danh sách.
- Mobile nên render nhóm trong danh sách "Khách hàng" bằng biểu tượng nhóm + dấu "Nhóm", mở sang luồng nhóm có sẵn (giống màn Khách hàng).

### Bảo mật / chống rò
- Lọc theo thành viên nhóm (tham số hoá), không theo quyền → không bao giờ trả nhóm nhân viên không tham gia. Có kiểm thử đối chứng: cùng một nhóm, người quản lý-nhóm-không-thành-viên KHÔNG thấy ở chat-list nhưng THẤY ở `/customers`.
- Chỉ-đọc, không migration, không cấp quyền qua DB.

## Migrations
Không có. (Dùng lại cột/bảng sẵn có: `conversations`, `participants`.)

## Chưa làm / rủi ro
- Danh sách chat chủ ý KHÔNG hiện mọi nhóm cho người `connect.group.manage` (chỉ nhóm của chính mình) để tránh ngập danh sách cá nhân; nếu chủ doanh nghiệp muốn "quản lý nhóm thấy mọi nhóm trong chat-list" thì cần đổi luật (và cân nhắc giới hạn số lượng).
- Ảnh nhóm ở dòng nguồn khách dùng biểu tượng nhóm mặc định (không tải ảnh nhóm đã đặt) vì ảnh nhóm Connect phục vụ ở endpoint riêng của nhân viên, khác `chatGroupAvatarUrl` của chat nội bộ; nếu cần ảnh thật thì nối thêm ở bước sau.
- Trợ lý máy tính nhúng web `/customers` + `/desktop/chat` nên tự có; không cần wiring riêng.
