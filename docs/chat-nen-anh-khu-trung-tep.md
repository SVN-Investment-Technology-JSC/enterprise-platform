# Chat: nén ảnh khi gửi và không lưu trùng tệp (2026-12-25)

Số liệu prod savina 25/12: 969 tệp chat nội bộ, 1,36 GB; ảnh 741 tệp 319 MB (82 ảnh > 1 MB = 214 MB); 47 bản trùng (cùng tên + cỡ) = 124 MB.

## 1. Nén ảnh trước khi tải lên

| | Web + trợ lý máy tính (`/desktop/chat`) | Mobile (Flutter) |
|---|---|---|
| Ở đâu | `packages/features/chat/src/lib/chat-image-compress.ts`, gọi trong ô soạn chung (`composer.tsx`): chat nội bộ, chat công việc, ERP Connect (nhân viên + khách) | `lib/features/chat/data/services/chat_image_compress.dart`: nút "Ảnh, video", chụp ảnh, dán ảnh (chat nội bộ, ERP Connect) |
| Nén | cạnh dài tối đa 2048 px, JPEG chất lượng 0,8 (80) | như web |
| Không nén | GIF, SVG, PNG/WebP động, ảnh < 300 KB, ảnh không giải mã được | như web |
| PNG/WebP trong suốt | giữ PNG, chỉ thu kích thước (không cần thu thì gửi nguyên) | như web |
| Nén xong không nhỏ hơn | gửi bản gốc | như web |
| Hướng ảnh / EXIF | vẽ lại qua canvas: xoay đúng theo EXIF, mất hết EXIF/GPS | giải mã bằng bộ giải mã hệ điều hành (xoay theo EXIF), mã hoá lại không kèm EXIF/GPS |
| Gửi ảnh gốc | nút "Đính kèm tệp" (kẹp giấy) gửi nguyên bản | nút "Tệp" gửi nguyên bản |

Máy chủ không đổi giới hạn (`CHAT_MAX_ATTACHMENT_BYTES` 100 MB, Connect theo cài đặt).

## 2. Không lưu trùng tệp (chat nội bộ)

- Migration core `0086-chat-tep-khu-trung`: cột `attachments.content_sha256`, chỉ mục `(content_sha256, size_bytes)`, bỏ UNIQUE của `storage_key` (thay bằng chỉ mục thường).
- **Máy chủ tự tính hash sau khi tải lên** (đọc object từ kho theo luồng). Không có API nhận hash từ máy khách, nên không ai lấy được tệp của người khác bằng cách khai hash.
- `POST attachments/:id/complete`: tệp tới 8 MB tính hash ngay (hạn 4 giây), trước khi đánh dấu xong. Lúc đó chưa ai lấy được URL của tệp nên đổi khoá an toàn. Có object cùng hash + cỡ trong tenant (và object đó còn trong kho đúng cỡ) thì bản ghi mới trỏ về `storage_key` cũ, object vừa tải bị xoá. Không có thì lưu hash.
- Tệp lớn hơn, hoặc tính ngay bị quá hạn: báo xong trước, khử trùng ở nền (lần lượt từng tệp, tối đa 200 tệp chờ). Object cũ chỉ bị xoá sau 6 phút (URL ký đã phát hết hạn), và chỉ khi lúc đó không còn bản ghi nào trỏ tới. api dừng giữa chừng thì object thừa ở lại, không mất dữ liệu (script `--orphans` dọn được).
- Lỗi đọc kho/lỗi DB khi khử trùng không làm hỏng tệp hay tin: tệp vẫn hoàn tất, chỉ không có hash.
- Chuyển tiếp tin kèm tệp: bản ghi mới ở cuộc đích **dùng chung object** (không sao chép trong kho nữa). Tenant chưa chạy 0086 thì vẫn sao chép như cũ.
- **Xoá an toàn:** mọi chỗ xoá object chat (thu hồi tin, đổi/gỡ ảnh nhóm, dọn tệp tải dở quá 24 giờ, khử trùng) lọc qua `releasableKeys`: chỉ xoá khoá không còn bản ghi nào trỏ tới. Khi đã hết bản ghi thì không bản ghi nào trỏ lại được (muốn dùng chung phải khoá `FOR SHARE` một bản ghi đang trỏ tới), nên không có tranh chấp.
- **Quyền không đổi:** URL ký vẫn theo bản ghi attachment của từng hội thoại (kiểm thành viên theo `attachment.id`). Hai bản ghi dùng chung object vẫn là hai bản ghi riêng (tên tệp, cuộc, người gửi riêng).
- Thống kê dung lượng theo phân hệ (`usageByModule`) vẫn cộng `size_bytes` từng bản ghi, nên là dung lượng "logic", lớn hơn dung lượng thật trong kho.

**Thứ tự triển khai:** chạy migration 0086 rồi đưa api mới lên. Sau khi api mới đã khử trùng (hoặc đã chạy script ghi thật), **không quay lại api cũ**: api cũ xoá object khi thu hồi tin mà không đếm tham chiếu, sẽ xoá mất tệp đang dùng chung.

Chưa làm: ERP Connect (`connect_schema.attachments`, ~10 chỗ xoá object) và tệp chat công việc (tài liệu Workspace) chưa khử trùng; chỉ được nén ảnh khi gửi.

## 3. Dọn tệp cũ: `tools/chat/dedupe-chat-attachments.mjs`

Chạy trên máy có quyền vào DB tenant và kho (như api). Cần `PLATFORM_DATABASE_URL`, `TENANT_DATABASE_URL_TEMPLATE`, `S3_INTERNAL_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (môi trường hoặc `.env` ở gốc repo). Tenant phải đã có migration 0086 và api mới.

```bash
# Xem trước (mặc định): chỉ ĐỌC kho để tính hash, in số object/dung lượng sẽ tiết kiệm. Không ghi gì.
node tools/chat/dedupe-chat-attachments.mjs --tenant=savina
# Chỉ ước lượng theo DB (cùng tên + cỡ), không đọc kho:
node tools/chat/dedupe-chat-attachments.mjs --tenant=savina --no-read
# Thêm: nén lại ảnh > 1 MB (cần sharp, đi kèm Next.js) / object mồ côi (cũ hơn 24 giờ):
node tools/chat/dedupe-chat-attachments.mjs --tenant=savina --recompress --orphans
# Ghi thật (sao lưu danh sách khoá bị đổi/xoá, mỗi dòng một JSON, ghi TRƯỚC từng thay đổi):
node tools/chat/dedupe-chat-attachments.mjs --tenant=savina --apply --confirm=savina --backup=chat-dedupe-savina.jsonl
# Thận trọng hơn: lần đầu chỉ đổi bản ghi, giữ object thừa (--keep-objects), kiểm xong chạy lại không có cờ này để xoá.
```

Các bước: (a) tính hash cho object chưa có; (b) gộp nhóm trùng về object cũ nhất (khoá dòng, object giữ lại phải còn đúng cỡ, xoá object chỉ khi không còn bản ghi nào trỏ tới); (c) `--recompress`: ảnh JPEG/PNG/WebP > 1 MB nén lại về 2048 px JPEG 80 (PNG trong suốt giữ PNG, bỏ ảnh động), ghi object mới `<khoá cũ>.nen.jpg`, đổi bản ghi (cỡ, loại, hash, đuôi tên tệp) rồi xoá object cũ; (d) `--orphans`: object dưới `tenants/<id>/core/chat/` không bản ghi nào trỏ tới.

Khôi phục từ file sao lưu: với mỗi dòng `merge`/`recompress`, sao chép object đang giữ sang khoá cũ (`from`) rồi `UPDATE chat_schema.attachments SET storage_key = <from>` (và cỡ/loại/tên cũ với `recompress`) theo `id`. Nên chạy lúc ít người dùng: người đang xem ảnh vừa nén lại có thể phải mở lại.

Đã thử cục bộ (Postgres + MinIO trong docker tạm): 6 object 29,9 MB (3 ảnh trùng 9,7 MB, 2 PDF trùng) → 3 object 1,0 MB; chạy lại không còn gì để gộp.
