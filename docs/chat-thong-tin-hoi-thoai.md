# Thông tin hội thoại (kiểu Zalo)

Bảng bên phải khung chat. Mở bằng cách bấm **tên hội thoại + dòng "N thành viên · M đang trực tuyến"** ở tiêu đề (1-1: tên + trạng thái), hoặc nút panel ở góc phải; bấm lại / nút X để đóng. Cửa sổ ≤ 900 px (hoặc khung tin < 760 px) hiện dạng ngăn kéo có màn mờ, ≤ 480 px phủ kín bề ngang. Trạng thái mở nhớ trong `localStorage` (`ep-chat:info-panel`).
Chat trong trợ lý nhúng đúng trang `/desktop/chat?embed=1` nên có sẵn bảng này khi deploy web, không có phần native nào phải đổi.

## Ánh xạ Zalo → ERP

| Zalo | ERP | Ghi chú |
|---|---|---|
| Ảnh + tên nhóm, đổi tên/ảnh | Có | Nhóm: trưởng/phó nhóm luôn đổi được; thành viên theo thiết lập nhóm. Cuộc chung: `core.chat.company.manage` |
| Tắt thông báo (1 giờ / 4 giờ / 8:00 sáng mai / vĩnh viễn) | Có | `muted` + `mutedUntil`; hạn hết là tự bật lại, máy chủ tính người nhận thông báo (kể cả thông báo của trợ lý) |
| Ghim hội thoại | Có | `pinnedAt`, riêng từng người |
| Thêm thành viên / Tạo nhóm trò chuyện (từ 1-1) | Có | Nhóm bật "duyệt thành viên mới": thành viên thường chỉ gửi được yêu cầu chờ duyệt |
| Quản lý nhóm | Có | Chỉ trưởng/phó nhóm (xem dưới) |
| Tìm tin nhắn | Có | Nút "Tìm tin nhắn" mở ô tìm của hội thoại |
| Thành viên nhóm: danh sách, tìm, nhãn Trưởng/Phó nhóm, mời ra, bổ nhiệm/gỡ phó nhóm, nhường trưởng nhóm | Có | Có thêm tab "Theo phòng ban" |
| Bảng tin nhóm: Danh sách nhắc hẹn | Có | Có sẵn từ trước |
| Bảng tin nhóm: Ghi chú (ghim lên đầu hội thoại) | Có | Tối đa 3 ghi chú ghim, hiện thành thanh dưới tiêu đề |
| Bảng tin nhóm: Bình chọn | Có | Một/nhiều lựa chọn, thêm lựa chọn, ẩn danh, hạn chót, khoá, xoá |
| Tin nhắn đã ghim | Có | Dải ở đầu hội thoại (có từ trước) + mục trong bảng (nhảy tới tin, bỏ ghim) |
| Ảnh/Video, File, Link, "Xem tất cả" | Có | Có từ trước. Bộ lọc theo người gửi/ngày: chưa làm (API chưa lọc phía máy chủ) |
| Nhóm chung (1-1) | Có | Tính từ danh sách cuộc của mình |
| Ẩn trò chuyện | Có | Tự hiện lại khi có tin mới; chưa có mã PIN như Zalo |
| Xoá lịch sử trò chuyện (phía mình) | Có | Có từ trước |
| Rời nhóm | Có | Trưởng nhóm rời: phó nhóm (vào sớm nhất) hoặc người vào sớm nhất kế nhiệm |
| Giải tán nhóm | Có | Chỉ trưởng nhóm: mọi người rời nhóm, tin giữ nguyên nhưng không mở lại được |
| Link tham gia nhóm | Có | Bật/tắt, sao chép, tạo link mới; mở `/dashboard#chat/join/<mã>` hiện hộp xem trước nhóm rồi Tham gia / Gửi yêu cầu |
| Chế độ phê duyệt thành viên mới | Có | Danh sách chờ duyệt (Duyệt/Từ chối) trong Quản lý nhóm |
| Cho phép thành viên: đổi tên-ảnh / ghim, ghi chú, bình chọn / gửi tin | Có | 3 công tắc trong Quản lý nhóm |
| Chuyển quyền trưởng nhóm | Có | |
| Tin nhắn tự xoá | Không làm | Cần tác vụ dọn nền và lọc ẩn ở mọi truy vấn tin (danh sách, tìm, ảnh/tệp/link, chưa đọc, xem trước). Để sau |
| Báo xấu | Không làm | Không có luồng kiểm duyệt nội bộ |
| Đánh dấu tin từ trưởng/phó nhóm, cho thành viên mới đọc tin gần nhất, chặn khỏi nhóm | Không làm | Ngoài phạm vi đợt này |
| Ghi chú/bình chọn của chat 1-1 | Không làm | Zalo cũng chỉ có ở nhóm |

## Quyền

Quyền trong nhóm là **vai trò của người gọi** (`owner` trưởng nhóm, `deputy` phó nhóm, `member`), không phải khoá catalog; không thêm khoá quyền mới và không có migration cấp quyền.

- Trưởng nhóm: mọi thứ; bổ nhiệm/gỡ phó nhóm, nhường quyền, giải tán, mời ra bất kỳ ai (trừ chính mình).
- Phó nhóm: Quản lý nhóm (thiết lập, link mời, duyệt thành viên), mời ra thành viên thường; không bổ nhiệm, không nhường quyền, không giải tán.
- Thành viên: theo `ChatGroupSettings` (mặc định cho phép hết, giống hành vi trước đây): `membersEditInfo`, `membersPin` (ghim tin, tạo ghi chú, tạo bình chọn), `membersPost` (tắt = chỉ trưởng/phó nhóm gửi tin), `joinApproval`.
- Xoá ghi chú / khoá-xoá bình chọn: người tạo, trưởng nhóm, phó nhóm.
- Cuộc chung toàn công ty: vẫn dùng `core.chat.company.manage` (không đổi).
- Máy chủ kiểm lại mọi quyền; giao diện chỉ ẩn nút.

## API mới (`/api/platform/v1/chat`)

`GET conversations/:id/group-info` · `PATCH conversations/:id/group-settings` · `PUT conversations/:id/members/:userId/role` · `POST conversations/:id/transfer-owner` · `POST conversations/:id/dissolve` · `POST|DELETE conversations/:id/invite` · `POST conversations/:id/join-requests/:userId/approve` · `DELETE conversations/:id/join-requests/:userId` · `GET|POST conversations/join/:token` · `GET|POST conversations/:id/notes`, `PATCH|DELETE …/notes/:noteId` · `GET|POST conversations/:id/polls`, `PUT …/polls/:pollId/votes`, `POST …/polls/:pollId/options`, `POST …/polls/:pollId/close`, `DELETE …/polls/:pollId`.
`ChatConversationView.myRole` có thêm `deputy`, thêm `groupSettings`; tin hệ thống mới: `role.changed`, `owner.transferred`, `member.joined`, `note.created`, `poll.created`. Hợp đồng ở `packages/contracts/chat`.

## Migration

`migrations/tenant/core/0056-chat-group-management.sql` (đăng ký ở `tenant-migrations.ts`): nới ràng buộc vai trò (`deputy`), cột `conversations.group_settings`, `invite_token`, bảng `join_requests`, `group_notes`, `polls`, `poll_options`, `poll_votes`. Idempotent. Tenant chưa chạy migration: đọc ra mặc định/rỗng, ghi trả 503 kèm thông báo; chat vẫn dùng bình thường.
