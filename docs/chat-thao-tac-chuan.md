# Chuẩn thao tác chat (một kiểu cho mọi khung chat, theo Zalo)

Áp cho MỌI khung chat: chat nội bộ, chat khách (nhân viên trong tab Khách hàng, khách ở cổng khách, tài khoản ERP làm khách qua cầu nối), chat công việc, trên web,
trợ lý máy tính (dùng trang web) và app. Phần nào nơi đó không có tính năng (vd. không có quyền ghim) thì ẨN mục đó, KHÔNG đổi thứ tự hay đổi chữ các mục còn lại.
Một thành phần dùng chung cho mỗi phần (web: `feature-chat`; app: `chat/presentation`), các nơi chỉ truyền khả năng + hàm xử lý.

## 1. Rê chuột lên tin (web)

Thanh nút nhỏ cạnh bong bóng, thứ tự: **❤ Thả tim** (bấm là thả/bỏ ❤) · **☺ Thả cảm xúc** (mở hàng 6 cảm xúc) · **↩ Trả lời** · **↪ Chuyển tiếp** · **⋯ Thêm**.
Không có nút Sửa / Thu hồi ở thanh này (nằm trong menu). Bấm đúp vào bong bóng = Thả tim. Hội thoại chỉ đọc (nhóm đã giải tán, bị khoá): chỉ còn **⋯**.

## 2. Menu tin nhắn

Mở bằng: chuột phải lên tin · nút **⋯** · phím Menu / Shift+F10 · nhấn giữ 0,45 giây trên màn cảm ứng (web và app). Cùng MỘT menu ở mọi nơi; không góp vào menu chuột
phải chung của ERP. Đang bôi đen chữ trong tin thì chuột phải để trình duyệt hiện menu sao chép. Tin đang mở menu có viền vàng. Esc / bấm ra ngoài / cuộn: đóng.
Menu theo giao diện sáng/tối của ứng dụng (như Zalo bản máy tính), mỗi mục có biểu tượng (lucide) bên trái.

Thứ tự (mục không áp dụng thì ẩn):

| # | Mục | Khi nào hiện |
|---|---|---|
| 0 | Hàng 6 cảm xúc (thích, tim, haha, wow, buồn, giận; đang chọn thì tô) | Tin chưa thu hồi, được thả cảm xúc |
| 1 | **Trả lời** (trỏ đúng một ảnh/tệp của album: **Trả lời ảnh này** / **Trả lời tệp này**) | Được gửi tin |
| 2 | **Chuyển tiếp** | Có chuyển tiếp |
| 3 | **Sao chép** | Tin có chữ (không phải nhãn dán) |
| 4 | **Tải xuống** (tệp đang trỏ, hoặc tệp duy nhất) · **Tải xuống tất cả (n tệp)** | Tin có tệp |
| 5 | **Ghim tin nhắn** / **Bỏ ghim tin nhắn** | Được ghim |
| 6 | **Lưu tin nhắn** / **Bỏ lưu tin nhắn** | Tin có chữ hoặc tệp, chưa thu hồi |
| 7 | **Nhắc hẹn** | Có nhắc hẹn về tin |
| 8 | **Đánh dấu chưa đọc** | Tin đã gửi, chưa thu hồi |
| 9 | **Sửa tin** | Tin của mình, còn trong hạn sửa |
| 10 | **Đặt làm ảnh nhóm** | Nhóm, tin có ảnh, có quyền đổi ảnh nhóm |
| 11 | Mục riêng của phân hệ: **Tạo việc**, **Biến thành…**, **Gỡ tin** | Theo phân hệ |
| — | (vạch ngăn) | |
| 12 | **Thu hồi** (đỏ; quá hạn: mờ + "Quá hạn" và dòng ghi hạn) | Tin của mình, chưa thu hồi |
| 13 | **Xoá chỉ ở phía tôi** (đỏ) | Luôn |

Tin đã thu hồi: menu chỉ còn **Xoá chỉ ở phía tôi**. Hội thoại chỉ đọc: ẩn cảm xúc, Trả lời, Ghim, Nhắc hẹn, Sửa tin, Thu hồi, Đặt làm ảnh nhóm.

Hộp xác nhận: "Thu hồi tin nhắn?" — "Mọi người trong cuộc trò chuyện sẽ không còn thấy nội dung và tệp của tin này." · "Xoá tin nhắn ở phía bạn?" — "Tin chỉ mất
ở phía bạn, người khác vẫn thấy."

## 3. Trong và dưới bong bóng

- Trạng thái tin của mình (như Zalo): chỉ dưới **tin cuối của mình**: "Đang gửi" / "Gửi lỗi · Gửi lại" / "✓ Đã gửi" / "✓ Đã nhận" / "✓ Đã xem" + tối đa 4 ảnh đại diện,
  "+N". Chỉ MỘT dấu ✓ (không ✓✓), không có dấu ✓ trong từng bong bóng.
- Giờ gửi: trong bong bóng, góc dưới (HH:mm), mọi tin.
- Thu hồi: tin của mình "Bạn đã thu hồi một tin nhắn", của người khác "Tin nhắn đã được thu hồi". Gỡ bởi quản trị: "Tin nhắn đã bị gỡ". Tự xoá: "Tin nhắn đã tự xoá".
- Đã sửa: "(đã sửa)". Cảm xúc: chip dưới bong bóng, bấm giữ / rê xem ai thả.

## 4. Menu một hội thoại trong danh sách

Mở bằng chuột phải · nút **⋯** (hiện khi rê chuột; màn cảm ứng luôn hiện) · nhấn giữ trên màn cảm ứng. App: nhấn giữ, vuốt trái hiện **Xoá**. Thứ tự:

1. **Ghim hội thoại** / **Bỏ ghim hội thoại**
2. **Đánh dấu chưa đọc** / **Đánh dấu đã đọc**
3. **Đổi tên gợi nhớ** (1-1)
4. **Đổi tên nhóm** (nhóm, có quyền)
5. **Thêm vào nhóm** (1-1, nơi có tạo nhóm)
6. **Tắt thông báo** ▸ (1 giờ · 4 giờ · Đến 8 giờ sáng · Cho đến khi bật lại) / **Bật thông báo**
7. **Ẩn trò chuyện**
8. (vạch) **Xoá lịch sử trò chuyện** (nơi có) · **Rời nhóm** (nhóm) · **Giải tán nhóm** (chủ nhóm) · **Xoá hội thoại** — đỏ

Mục riêng của nhân viên với khách (chuyển phụ trách, chia sẻ, thông tin khách…) nằm SAU mục 7, trước vạch đỏ.

## 5. Ô soạn tin

- Thanh nút (trái sang phải): **Ảnh, video** · **Tệp** · **Vị trí** · **Chụp màn hình** · mục riêng của phân hệ (**#** gắn chứng từ…) | ô nhập + **☺ Biểu cảm, nhãn dán** |
  **🎤 Ghi âm** (nơi gửi được ghi âm) · **Gửi**.
- App: các nút nằm trong nút **⋯ Thêm**, thứ tự Ảnh, video · Tệp · Vị trí · Chụp ảnh (thay Chụp màn hình) · Danh thiếp.
- Gợi ý ô nhập: "Nhập tin nhắn tới {tên hội thoại}" (đang sửa: "Sửa tin nhắn…"). Enter gửi, Shift+Enter xuống dòng, dán ảnh/tệp, kéo thả tệp vào khung.
- Thanh trả lời: "Trả lời {tên}" + trích dẫn + ✕; thanh sửa: "Đang sửa tin · Esc để huỷ".
- Ký tự gọi: `@` nhắc tên (nơi có), `/` mẫu trả lời nhanh (nhân viên với khách), `#` gắn chứng từ (nơi có).
- Chuột phải trong ô nhập: menu sao chép/dán của trình duyệt (không chặn).

## 6. Tin nhắn đã lưu

Mỗi người xem lại tin đã lưu của mình: web ở menu ⋯ đầu danh sách chat (**Tin nhắn đã lưu**), app ở menu tương ứng. Bấm một tin: mở đúng hội thoại, cuộn tới tin.

## 7. Tìm kiếm (như Zalo)

Ô tìm đầu danh sách chat nội bộ. Gõ 1 ký tự: lọc người/nhóm tại máy như cũ. Gõ từ 2 ký tự: hiện tab **Tất cả · Liên hệ · Tin nhắn · File**.

- Không phân biệt hoa thường **và dấu** ("thong bao" ra "Thông báo", đ → d), chứa chuỗi con; tên tệp coi `_`, `-`, `.` như khoảng trắng ("Thong_Bao_Ford.docx" ra
  "thong bao"). Chữ khớp được tô màu trong kết quả.
- **Liên hệ**: người trong danh bạ và nhóm (lọc tại máy). **Tin nhắn**: mọi cuộc mình đang tham gia (`GET chat/search/messages`), bỏ tin thu hồi, tin trước mốc
  "Xoá lịch sử", tin "Xoá chỉ ở phía tôi"; mỗi dòng: hội thoại, "Người gửi: đoạn trích", giờ. **File**: tệp đã gửi theo tên (`GET chat/search/files`).
- **Tất cả**: mỗi phần vài dòng đầu, tiêu đề có số ("Tin nhắn (20+)"), nút "Xem tất cả …" sang tab tương ứng.
- Bấm một tin hoặc tệp: mở đúng hội thoại, cuộn tới tin.
- Tìm trong MỘT hội thoại (nội bộ và khách) và ô tìm hộp thư khách cũng không phân biệt dấu.

## 8. Nhóm của tôi

Menu ⋯ đầu danh sách chat nội bộ: **Nhóm của tôi (N)** — mọi nhóm mình đang tham gia (kể cả cuộc chung công ty và nhóm đã "Ẩn trò chuyện", có nhãn "Đã ẩn"),
ô tìm không dấu, số thành viên; bấm để mở. Máy chủ: `GET chat/groups`.
