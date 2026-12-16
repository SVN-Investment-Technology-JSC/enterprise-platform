# SVN Connect: ma trận ngang bằng với chat nội bộ ERP

Yêu cầu của chủ dự án: chat với khách hàng phải NGANG BẰNG chat nội bộ ERP. Tài liệu này liệt kê mọi chức năng của chat nội bộ (đọc từ
`packages/platform/chat`, `packages/contracts/chat`, `packages/features/chat`, `apps/realtime-api`) và trạng thái của từng chức năng trong Connect.
Cập nhật lần cuối cùng đợt làm này; cột "Ghi chú" nêu rõ phần nào còn dở.

Quy ước trạng thái:

- **Làm**: đã có ở máy chủ (bảng, API, test) trong nhánh `feat/svn-connect`.
- **Làm sau**: chưa làm trong đợt này, có lý do và có chỗ trong schema/API để làm tiếp, KHÔNG phải vì cô lập bảo mật.
- **Không áp dụng**: mâu thuẫn trực tiếp với nguyên tắc cô lập (khách không thấy nhân viên khác ngoài hội thoại chung, không có dữ liệu toàn tenant).

Nguyên tắc ánh xạ API: Connect mirror chat nội bộ để giao diện và mobile tái dùng một bộ thành phần. DTO hội thoại và tin nhắn của Connect
DÙNG LẠI hình dạng `ChatConversationView` / `ChatMessageView` của `contracts-chat` (id người gửi và thành viên là `participantId`, nhân viên hay khách
đều là UUID nên không đụng nhau); giao diện lấy tên người từ `members` của hội thoại (danh bạ của khách CHỈ gồm người trong hội thoại chung).
Đường dẫn: chat nội bộ `/api/platform/v1/chat/...` ↔ nhân viên `/api/platform/v1/connect/chat/...` ↔ khách `/api/connect/v1/chat/...` (cùng hậu tố).

## 1. Hội thoại

| Chức năng chat nội bộ | Connect | Ghi chú |
|---|---|---|
| Danh sách hội thoại, chưa đọc, `unreadTotal` | Làm | Khách: hội thoại mình là thành viên. Nhân viên: hộp thư chung + nhóm mình tham gia |
| Hội thoại 1-1 | Làm | "Direct" = khách với doanh nghiệp (mỗi khách một hội thoại), không có 1-1 khách với khách |
| Nhóm | Làm | Nhân viên tạo; khách không tự tạo nhóm / thêm người, được rời nhóm |
| Hội thoại "công ty" (mọi nhân viên) | Không áp dụng | Gồm mọi nhân viên: mâu thuẫn cô lập |
| Danh bạ toàn công ty, sơ đồ tổ chức, tên gợi nhớ (alias) | Không áp dụng | Khách chỉ thấy người trong hội thoại chung; nhân viên dùng danh bạ ERP khi thêm nhân viên vào nhóm |
| Ghim hội thoại, tắt thông báo (vô thời hạn / tạm), ẩn, đánh dấu chưa đọc | Làm | Bảng `conversation_prefs` theo từng người |
| Xoá lịch sử phía mình (`clear`), xoá hội thoại phía mình (`delete`) | Làm | `cleared_seq` trong `conversation_prefs` |
| Đánh dấu đã đọc tất cả | Làm | |
| Tìm hội thoại / tìm tin trong hội thoại | Làm | Tìm tin trong một hội thoại; lọc hộp thư theo tên/số điện thoại (nhân viên) |
| Thông tin hội thoại: ảnh/video, tệp, liên kết đã chia sẻ | Làm sau | API `shared` cùng dạng; giao diện dùng lại `conversation-info` |
| Nhắc hẹn (reminders) | Làm sau | Bảng đã dự trữ (`reminders`), cần job quét ở worker |

## 2. Tin nhắn

| Chức năng | Connect | Ghi chú |
|---|---|---|
| Gửi, lịch sử, cuộn tải thêm (`before`), phân trang | Làm | Cũ → mới, `hasMore` |
| Trả lời (reply) kèm xem trước tin gốc | Làm | `replyTo` cùng dạng |
| Sửa tin (cửa sổ 15 phút), thu hồi, "đã chỉnh sửa" | Làm | Chỉ tin của chính mình |
| Cảm xúc (reaction) | Làm | Cùng 6 loại |
| Ghim tin (tối đa 5 mỗi hội thoại) | Làm | Khách ghim được trong nhóm nếu nhóm cho phép (`membersPin`) |
| @nhắc tên và @tất cả | Làm | Chỉ nhắc được thành viên của hội thoại |
| Chuyển tiếp tin | Làm | CHỈ giữa các hội thoại Connect mà người chuyển là thành viên; chặn tuyệt đối giữa chat nội bộ và kênh khách (không có API, id hai kho tách biệt, có test) |
| Ảnh, tệp, xem trước, tải về (URL có hạn) | Làm | Khách: ảnh, PDF, Office, văn bản (không nén). Nhân viên theo loại của chat nội bộ |
| Video, ghi âm giọng nói | Làm sau | Cần mở thêm loại `audio/*`, `video/*` và trình phát; chưa có hạ tầng quét virus |
| Xem trước tệp Office | Làm sau | Dùng lại dịch vụ `office-preview` khi cắm |
| Nhãn dán (sticker) | Làm sau | Id nhãn dán là dữ liệu tĩnh của `contracts-chat`; chỉ cần nhận `sticker` ở API |
| Vị trí / chia sẻ vị trí trực tiếp | Làm sau | Cần chính sách riêng tư (khách chia sẻ vị trí) và bản đồ |
| Thẻ cuộc gọi trong hội thoại | Làm sau | Đi cùng cụm gọi |
| Đã gửi / đã nhận / đã xem | Làm | `reads` + `last_delivered_seq`; nhân viên có thể ẩn đã xem bằng cài đặt chat |
| Đang gõ | Làm | Đường riêng `connect.typing`, chỉ trong phạm vi hội thoại; chiều khách → nhân viên/nhóm. Nhân viên → khách chưa làm |
| Trạng thái trực tuyến (presence) | Không áp dụng | Presence toàn tenant. Người trong cùng hội thoại chỉ thấy "đang gõ" và "đã xem" |

## 3. Nhóm

| Chức năng | Connect | Ghi chú |
|---|---|---|
| Tạo nhóm, thêm / bớt thành viên, rời nhóm | Làm | Nhân viên có quyền `connect.group.manage`; khách chỉ được rời |
| Vai trò trưởng / phó / thành viên, nhường quyền | Làm | Chỉ nhân viên làm trưởng/phó; khách luôn là thành viên |
| Đổi tên, đổi ảnh nhóm | Làm | |
| Thiết lập nhóm (`membersEditInfo`, `membersPin`, `membersPost`, `joinApproval`) | Làm | |
| Link/QR mời vào nhóm + yêu cầu duyệt vào nhóm | Làm | Mã mời nhóm lưu băm, có hạn, thu hồi được; duyệt bởi trưởng/phó (nhân viên) |
| Ghi chú nhóm, bình chọn (poll) | Làm | Nhân viên và khách tham gia nhóm; poll chỉ khách trong nhóm bỏ phiếu |
| Giải tán nhóm | Làm | Nhân viên có quyền quản lý nhóm |

## 4. Thông báo

| Chức năng | Connect | Ghi chú |
|---|---|---|
| Chuông thông báo + trợ lý máy tính cho nhân viên | Làm | Sự kiện `connect.*` trong catalog (module `chat`, nhóm "Khách hàng"); cùng luật phạm vi theo phân hệ |
| Web push / FCM cho nhân viên | Làm | Qua thông báo ERP sẵn có |
| Web push / FCM cho khách | Làm (đăng ký), Làm sau (gửi) | Đăng ký thiết bị có (`/devices`); bộ gửi ở worker chưa nối |
| Cài đặt thông báo theo phân hệ (nhân viên) | Làm | Danh mục thông báo tự có nhóm mới |

## 5. Gọi thoại, video, chia sẻ màn hình, họp

| Chức năng | Connect | Ghi chú |
|---|---|---|
| Gọi 1-1 và nhóm giữa nhân viên và khách, thông báo cuộc gọi đến, chia sẻ màn hình, họp bằng link | Làm sau | Thiết kế: thẻ LiveKit riêng cho khách gắn tenant + hội thoại (không dùng phòng nội bộ), tái dùng `realtime-calls`. KHÔNG làm trong đợt này, xem mục "Còn dở" trong `svn-connect.md` |

## 6. Điều chỉnh ưu tiên

Mục (a) cô lập và bảo mật là cố định. Các hàng "Làm" ở máy chủ được bổ sung theo thứ tự bảng ở trên, mỗi cụm một commit. Hàng nào ghi "Làm sau" là việc CÒN LẠI
của đợt này, không phải quyết định loại bỏ.
