# SVN Connect: ma trận ngang bằng với chat nội bộ ERP

Yêu cầu của chủ dự án: chat với khách hàng phải NGANG BẰNG chat nội bộ ERP. Tài liệu này liệt kê mọi chức năng của chat nội bộ (đọc từ
`packages/platform/chat`, `packages/contracts/chat`, `packages/features/chat`, `apps/realtime-api`) và trạng thái của từng chức năng trong Connect.
Trạng thái ghi theo đúng những gì ĐÃ có test ở nhánh `feat/svn-connect`; cột "Ghi chú" nêu rõ phần nào còn dở (danh sách đầy đủ: `docs/svn-connect.md` mục 9).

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
| Danh bạ toàn công ty, sơ đồ tổ chức | Không áp dụng | Khách chỉ thấy người trong hội thoại chung; nhân viên dùng danh bạ ERP khi thêm nhân viên vào nhóm |
| Tên gợi nhớ (alias) | Làm (23/12) | Theo HỘI THOẠI 1-1 thay vì theo người: `PATCH chat/conversations/:id { alias }` (cả hai phía), lưu `conversation_prefs.alias` (migration core 0070), chỉ người đặt thấy (`alias` trong danh sách, hội thoại, trang tin); nhóm hay quá 60 ký tự 400; rỗng/null là xoá; báo các thiết bị khác của người đặt làm mới. DB chưa chạy 0070: đặt tên trả 503 |
| Ghim hội thoại, tắt thông báo (vô thời hạn / tạm), ẩn, đánh dấu chưa đọc | Làm | Bảng `conversation_prefs` theo từng người |
| Xoá lịch sử phía mình (`clear`), xoá hội thoại phía mình (`delete`) | Làm | `cleared_seq` trong `conversation_prefs` |
| Đánh dấu đã đọc tất cả | Làm | Khách `POST /api/connect/v1/chat/conversations/read-all`; nhân viên `POST /api/platform/v1/connect/chat/conversations/read-all` (23/12): hội thoại khách trong danh sách chat của chính mình + nhóm khách mình là thành viên, `{ count }` |
| Tìm hội thoại / tìm tin trong hội thoại | Làm | Tìm tin trong một hội thoại; lọc hộp thư theo tên/số điện thoại (nhân viên) |
| Thông tin hội thoại: ảnh/video, tệp, liên kết đã chia sẻ | Làm sau | API `shared` cùng dạng; giao diện dùng lại `conversation-info` |
| Nhắc hẹn (reminders) | Làm (29/12) | Bảng `connect_schema.reminders` (migration core 0087), route `chat/reminders/...` hai phía (mirror chat nội bộ, cùng DTO `ChatReminder`), worker quét 30 giây. "Nhắc tôi" cho mọi người; chỉ nhân viên chọn "Cả cuộc" (khách nhận qua `connect.notice` kind `reminder`, nhân viên qua `connect.staff.notice` kind `reminder`). Giao diện: nút đầu khung + danh sách, "Nhắc về tin này", mục ở cột thông tin, hai phía + khung phía khách trong ERP + trợ lý. Xem `svn-connect.md` 4.3.16 |
| Trợ lý tóm tắt tin chưa đọc | Làm (29/12, phía nhân viên) | Như chat nội bộ (từ 15 tin chưa đọc, khoá `chat.unread.summary`): giao diện gửi phần chữ nhân viên đã đọc được qua API Connect; bỏ tin tự xoá của khách. Không đổi API |
| "Xem tin nhắn gốc" từ màn xem ảnh/tệp và Kho lưu trữ | Làm (29/12) | Chuột phải hoặc nút trên thanh công cụ; tin đã thu hồi/tự xoá thì không có. Dùng `messageId` sẵn có của `shared`, không đổi API |

## 2. Tin nhắn

| Chức năng | Connect | Ghi chú |
|---|---|---|
| Gửi, lịch sử, cuộn tải thêm (`before`), phân trang | Làm | Cũ → mới, `hasMore` |
| Trả lời (reply) kèm xem trước tin gốc | Làm | `replyTo` cùng dạng |
| Sửa tin (cửa sổ 15 phút), thu hồi, "đã chỉnh sửa" | Làm | Chỉ tin của chính mình |
| Cảm xúc (reaction) | Làm | Cùng 6 loại |
| Ghim tin (tối đa 5 mỗi hội thoại) | Làm | Khách ghim được trong nhóm nếu nhóm cho phép (`membersPin`) |
| @nhắc tên và @tất cả | Làm | Chỉ nhắc được thành viên của hội thoại |
| Chuyển tiếp tin | Làm | CHỈ giữa các hội thoại Connect mà người chuyển là thành viên (tệp đính kèm chỉ chuyển được khi kho hỗ trợ sao chép); chặn tuyệt đối giữa chat nội bộ và kênh khách (không có API, id hai kho tách biệt, có test) |
| Ảnh, tệp, tải về (URL có hạn) | Làm | Khách: ảnh, PDF, Office, văn bản (không nén), tệp vãng lai nhỏ hơn theo cấu hình. Thu hồi tin xoá tệp khỏi kho. Chưa quét virus |
| Video, ghi âm giọng nói | Làm sau | Cần mở thêm loại `audio/*`, `video/*` và trình phát; chưa có hạ tầng quét virus |
| Xem trước tệp Office | Làm sau | Dùng lại dịch vụ `office-preview` khi cắm |
| Nhãn dán (sticker) | Làm sau | Id nhãn dán là dữ liệu tĩnh của `contracts-chat`; chỉ cần nhận `sticker` ở API |
| Vị trí / chia sẻ vị trí trực tiếp | Làm (29/12) | Như chat nội bộ: bấm chia sẻ mới bắt đầu, 15 / 60 / 480 phút, người gửi dừng bất cứ lúc nào, tự hết hạn (tính khi đọc), chỉ người vào được hội thoại thấy; hành trình ở `connect_schema.location_points` (migration core 0088). Hai phía + cầu nối tài khoản ERP, xem `svn-connect.md` 4.3.6. Bản đồ của Connect vẽ bằng OpenStreetMap (ảnh Google qua máy chủ chỉ có ở chat nội bộ) |
| Thẻ cuộc gọi trong hội thoại | Làm sau | Đi cùng cụm gọi |
| Đã gửi / đã xem | Làm | `reads`; `members[].lastReadAt` trong trang tin. "Đã nhận" riêng và ẩn đã xem theo cài đặt chat: làm sau |
| Đang gõ | Làm (hai chiều, 23/12) | Cả khách lẫn nhân viên `emit('connect.typing', { conversationId })`; nhận bao thư `connect.typing` với `data: ConnectTypingSignal` (`actorType`, `actorId`). Khách gõ: api kiểm thành viên (đường nội bộ). Nhân viên gõ: api kiểm bằng cookie của chính nhân viên (`GET platform/v1/connect/chat/conversations/:id/typing-recipients`, phạm vi như mọi đường đọc); khách chưa được biết nhân viên đó (chưa nhắn, không phải người phụ trách) thì tín hiệu không có mã/tên. Không tới phòng công ty |
| Trạng thái trực tuyến (presence) | Làm (29/12, chỉ 1-1) | Không dùng presence toàn tenant: khách ở không gian riêng `connect:<tenant>` (Valkey, realtime-api ghi; api đọc). Nhân viên thấy khách (đầu khung + chấm ở dòng) CHỈ khi khách bật "Hiện trạng thái trực tuyến" và hội thoại trong phạm vi xem; khách thấy nhân viên đã hiện với mình (người phụ trách / đã nhắn). `GET chat/presence?conversationIds=` hai phía; tín hiệu `connect.presence.changed` chỉ tới nhân viên của khách. Nhóm: chưa hiện |

## 3. Nhóm

| Chức năng | Connect | Ghi chú |
|---|---|---|
| Tạo nhóm, thêm / bớt thành viên, đổi tên, rời nhóm | Làm | Nhân viên có `connect.group.manage` qua `POST/PATCH groups`. Rời nhóm: khách `POST /api/connect/v1/chat/conversations/:id/leave`, nhân viên `POST /api/platform/v1/connect/chat/conversations/:id/leave` (23/12); trưởng nhóm phải nhường quyền trước (409; khác chat nội bộ tự chuyển quyền). Chưa có tin hệ thống "X đã vào nhóm" |
| Link/QR mời vào nhóm | Làm | Lời mời `kind=group` (băm, có hạn, thu hồi); khách vãng lai hay đã xác minh đều vào được |
| Vai trò trưởng / phó / thành viên, nhường quyền | Làm | `PUT chat/conversations/:id/members/:memberId/role`, `POST chat/conversations/:id/transfer-owner` (cả hai phía) |
| Giải tán nhóm | Làm (23/12) | `POST chat/conversations/:id/dissolve` (cả hai phía), chỉ trưởng nhóm. Khác chat nội bộ: thành viên KHÔNG bị cho rời, nhóm còn trong danh sách kèm `dissolvedAt` để đọc lại lịch sử; gửi/sửa/thu hồi/cảm xúc/ghim/thêm người/thiết lập/ghi chú/bình chọn/tải tệp/tạo link mời đều 403; tin hệ thống `systemEvent.type = 'group.dissolved'`; link mời nhóm bị thu hồi, yêu cầu chờ duyệt bị bỏ; vẫn được: tuỳ chọn riêng, đánh dấu đã đọc, xoá phía mình, rời nhóm |
| Thiết lập nhóm (`membersEditInfo`, `membersPin`, `membersPost`, `joinApproval`) | Làm một phần | Máy chủ ĐÃ thực thi `membersPost`, `membersPin` và `joinApproval` (tạo yêu cầu chờ duyệt); chưa có API đổi thiết lập và API duyệt/từ chối yêu cầu |
| Đổi ảnh nhóm | Làm sau | Cột `avatar_version` đã có |
| Ghi chú nhóm, bình chọn (poll) | Làm sau | Bảng đã có (`group_notes`, `polls`, `poll_options`, `poll_votes`), chưa có API |

## 4. Thông báo

| Chức năng | Connect | Ghi chú |
|---|---|---|
| Chuông thông báo + trợ lý máy tính cho nhân viên | Làm | Sự kiện `connect.*` trong catalog (module `chat`, nhóm "Khách hàng"); cùng luật phạm vi theo phân hệ |
| Web push / FCM cho nhân viên | Làm | Qua thông báo ERP sẵn có |
| Web push / FCM / Zalo cho khách | Làm | Thứ tự: push app + web push → Zalo (chỉ khi đã xác minh số, OA cấu hình, khách bật). Tắt thông báo có hạn (`muted_until`) quá hạn thì báo lại; được @nhắc tên thì vẫn báo khi đang tắt (23/12, như phía nhân viên). KHÔNG email |
| Cài đặt thông báo theo phân hệ (nhân viên) | Làm | Danh mục thông báo tự có nhóm mới |

## 4b. Đăng nhập của khách

| Chức năng | Connect | Ghi chú |
|---|---|---|
| Đăng nhập bằng số điện thoại + mật khẩu | Làm (23/12) | Zalo OTP chưa dùng được (chưa mua gói OA). Mật khẩu là của TỪNG tài khoản khách trong TỪNG doanh nghiệp (`connect_schema.customer_credentials`, migration core 0070; băm scrypt như mật khẩu nhân viên), tra số → doanh nghiệp qua `connect_platform_schema.customer_login_index` (chỉ băm số, migration platform 0035). `GET/PUT /api/connect/v1/me/password`, `POST /api/connect/v1/auth/password` (401 chung, khoá 15 phút sau 10 lần sai, giới hạn theo IP và số, nhiều doanh nghiệp → `choose`), `POST /api/connect/v1/auth/handoff` (mã một lần ~60 giây từ trang đăng nhập ERP sang cổng khách). Quên mật khẩu: nhân viên "Cấp lại link vào", phiên vào bằng link/QR/ghép máy ≤ 30 phút đặt lại không cần mật khẩu cũ; đổi mật khẩu thu hồi các phiên khác. Nhân viên thấy `hasPassword` |

## 5. Gọi thoại, video, chia sẻ màn hình, họp

| Chức năng | Connect | Ghi chú |
|---|---|---|
| Gọi 1-1 và nhóm giữa nhân viên và khách, thông báo cuộc gọi đến, chia sẻ màn hình, họp bằng link | Làm sau | Thiết kế: thẻ LiveKit riêng cho khách gắn tenant + hội thoại (không dùng phòng nội bộ), tái dùng `realtime-calls`. KHÔNG làm trong đợt này, xem mục "Còn dở" trong `svn-connect.md` |

## 6. Điều chỉnh ưu tiên

Mục (a) cô lập và bảo mật là cố định. Các hàng "Làm" ở máy chủ được bổ sung theo thứ tự bảng ở trên, mỗi cụm một commit. Hàng nào ghi "Làm sau" là việc CÒN LẠI
của đợt này, không phải quyết định loại bỏ.
