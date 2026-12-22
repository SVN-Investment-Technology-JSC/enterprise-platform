# Emoji, nhãn dán và "Ẩn trạng thái đã xem" trong chat nội bộ

Hợp đồng chung cho web, trợ lý máy tính (nhúng trang chat web) và mobile. Chat công việc (work chat) không có nhãn dán; chỉ dùng bảng emoji mới.

## Nhãn dán

- Bộ nhãn dán: Noto Emoji Animation của Google (CC BY 4.0), 139 tệp Lottie JSON chia 8 bộ. Danh sách, bộ và từ khoá gợi ý nằm ở
  `packages/contracts/chat/src/lib/contracts-chat-stickers.ts` (`CHAT_STICKER_PACKS`, `CHAT_STICKERS`, `isChatStickerId`, `chatStickerPath`,
  `chatStickerEmoji`, `suggestChatStickers`, `searchChatStickers`). Máy chủ kiểm id bằng chính danh sách này.
- Id: `noto-<mã điểm Unicode hex thường, nối bằng _>` (`noto-1f600`, `noto-2764_fe0f`). Tệp: `/stickers/noto/<mã>.json` ở gốc ERP
  (`apps/web/public/stickers`, `Cache-Control: public, max-age=31536000, immutable` đặt trong `apps/web/next.config.js`). Mobile tải cùng đường dẫn.
- Ghi nguồn/giấy phép: `apps/web/public/stickers/LICENSE-NOTO.txt`; trong giao diện là nút "ⓘ" của tab Nhãn dán.
- Tải/cập nhật tệp: `node tools/chat/download-noto-stickers.mjs` (chỉ `fonts.gstatic.com`, kiểm Lottie hợp lệ, ghi `tools/chat/noto-stickers.manifest.json`).
  Thêm nhãn dán mới = thêm dòng vào contract rồi chạy lại script.

### API

- Gửi: `POST /api/platform/v1/chat/conversations/:id/messages` với `{ sticker: "noto-1f600", replyToId?, replyToAttachmentId?, clientId? }`. `body` bỏ qua; máy chủ đặt `[Nhãn dán]`
  (app cũ hiện chữ này). Id lạ, kèm `attachmentIds` hoặc `location` là 400.
- Xem: `ChatMessageView.sticker?: string` (vắng ở tin thường; tin thu hồi không còn `sticker`). Vẫn là `kind: 'text'`, nên trả lời, thả cảm xúc,
  ghim, chuyển tiếp (giữ `sticker`), thu hồi, tìm kiếm (theo chữ "Nhãn dán"), đếm chưa đọc, đã nhận/đã xem chạy như tin thường. Sửa tin nhãn dán: 409.
- Xem trước danh sách hội thoại và thông báo đẩy dùng `body` = "[Nhãn dán]" (kèm tên người gửi theo khuôn hiện có), không lộ id.
- Cột `chat_schema.messages.sticker_id` (migration core 0048).

### Giao diện web

- Bảng chọn: tab "Nhãn dán" (tìm kiếm, Gần đây, Yêu thích bằng sao, 8 bộ; bấm là gửi ngay) và tab "Emoji" (đủ bộ Unicode theo emojibase, tìm kiếm tiếng
  Việt không dấu, nhóm, màu da, dùng gần đây; lưới ảo hoá). Máy tính: bảng nổi; cửa sổ <= 520px (điện thoại, trợ lý): bảng trượt từ đáy.
- Gợi ý nhãn dán khi ô soạn chỉ có một emoji hoặc một từ khoá ngắn ("haha", "yêu", "cảm ơn", "ok"...). Gõ tắt `:)` `:D` `<3`... đổi thành emoji khi gõ
  khoảng trắng/gửi; `:tên` gợi ý emoji, `:tên:` đổi ngay.
- Tin nhãn dán hiện lớn (150px, 120px khi hẹp), không khung, phát 3 lần khi vào khung nhìn rồi dừng (bấm để phát lại); tôn trọng `prefers-reduced-motion`;
  tải lỗi thì hiện emoji tương ứng. Dữ liệu emoji sinh bằng `node tools/chat/build-emoji-data.mjs`.

## Ẩn trạng thái đã xem

- `GET /api/platform/v1/chat/settings` -> `ChatSettings { hideReadReceipts }`; `PUT` cùng đường với `UpdateChatSettingsRequest { hideReadReceipts: boolean }`
  (chỉ đổi của chính mình; phát `prefs.changed` cho thiết bị khác của mình). Bảng `chat_schema.user_settings` (migration core 0049); chưa có bảng thì GET trả mặc định, PUT 503.
- Ẩn thật ở máy chủ: với người đã bật, `ChatMessagePage.members[].lastReadAt` trả `null` cho người khác (giữ `lastDeliveredAt`) nên bên gửi thấy "Đã nhận"; không báo
  tín hiệu `read` cho người khác; cuộc chung toàn công ty bỏ họ khỏi danh sách người đã đọc. Chính họ vẫn thấy mốc của mình, số chưa đọc không đổi; không đối ứng.
  (Không thay bằng `lastDeliveredAt`: giao diện coi "mốc đọc >= giờ tin" là "đã xem".)
- Web: ô tích "Ẩn trạng thái đã xem" trong hộp "Cài đặt chat" (nút bánh răng ở tiêu đề khung nổi; ở trang chat riêng/trợ lý là nút bánh răng cạnh ô tìm kiếm của danh sách).
