# Bản nháp tin nhắn chat

Nhắn dở rồi chuyển sang khung chat, tab hay trang khác thì khi quay lại, chữ vẫn còn như Zalo.

## Vì sao trước đây mất

`ThreadView`/`WorkThreadView` được gắn `key` theo mã cuộc trò chuyện (và bị gỡ hẳn khi đổi tab Tin nhắn / Công việc hay
đổi route), nên `Composer` bị gỡ và state `text` cục bộ mất theo.

## Cách lưu

- Logic thuần (khoá, tuần tự hoá, dọn cũ, quyết định đồng bộ tab, định dạng xem trước): `packages/features/chat/src/lib/chat-draft.ts`.
- Kho lưu `localStorage` (bọc try/catch, rơi về bộ nhớ phiên khi bị chặn/đầy): `chat-draft-store.ts`; hook/singleton: `chat-draft-react.ts`.
- Khoá: `ep-chat-draft:v1:<máy chủ>:<mã người dùng>:<chat|work>:<mã cuộc>[:edit]`. Phạm vi máy chủ + người dùng nên người khác hay tenant khác
  trên cùng trình duyệt không thấy nháp. Đăng xuất (`revokeSession`) xoá mọi khoá `ep-chat-draft:`.
- Nội dung: chữ, người được nhắc (`@`), tin đang trả lời (mã, người gửi, trích đoạn). Nháp đang SỬA tin là khoá `:edit` riêng; nháp
  thường được cất lại và trả về khi sửa xong/huỷ.
- Ghi khi ngừng gõ 300 ms, và ngay khi rời ô, ẩn tab (`visibilitychange`), `pagehide`, `beforeunload`, đổi cuộc. Gửi thành công hoặc xoá hết chữ thì
  xoá nháp; gửi lỗi thì giữ nguyên.
- Giới hạn: tối đa 200 nháp mỗi người dùng, quá 30 ngày thì dọn, chữ tối đa 5000 ký tự; đầy dung lượng thì bỏ nửa nháp cũ nhất.
- Nhiều tab: sự kiện `storage` đồng bộ nháp sang tab khác; tab đang focus và đang gõ không bị ghi đè.

## Hiển thị

Hội thoại (không phải cuộc đang mở) có nháp: góc phải hàng tên hiện nhãn đỏ "Chưa gửi" thay giờ tin cuối, dòng dưới là nội dung nháp
cắt một dòng. Áp dụng `ConversationList` và `WorkInboxList`, nên cả chat nổi lẫn `/desktop/chat` (dùng chung `ChatPanel`).

## Ô soạn đã phủ

Chat 1-1, nhóm, cuộc chung toàn công ty (`ThreadView`), trao đổi công việc và kênh chung dự án (`WorkThreadView`), `/desktop/chat`. Đều dùng một `Composer`, bật bằng prop `draftKind`.
Chưa phủ: bình luận Mạng nội bộ (`social`), công văn và các ô nhập khác dùng thành phần riêng.

## Tệp đính kèm chưa gửi

`File` không lưu bền được. Chat nội bộ giữ các tệp đã tải xong trong bộ nhớ theo từng cuộc khi đổi khung trong cùng phiên (tối đa 20 cuộc);
tải lại trang thì mất. Tệp đang tải dở khi đổi khung bị bỏ. Trao đổi công việc vẫn dọn tệp khi rời khung (tệp đã nằm trong kho tài liệu dự án, giữ lại sẽ sinh tài liệu mồ côi).
