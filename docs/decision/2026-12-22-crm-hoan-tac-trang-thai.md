# Không phải bước nào trong CRM cũng có hoàn tác

- Ngày: 2026-12-22
- Phạm vi: phân hệ Kinh doanh (CRM), các bước nối sang Kho và Tài chính
- Trạng thái: đã duyệt ngày 2026-12-23

## Bối cảnh

Người dùng lỡ bấm "Khách chấp nhận" trên báo giá, hỏi có hoàn tác được không và góp ý bước nào cũng phải có hoàn tác.

Trước thay đổi này, "Khách chấp nhận" là trạng thái cuối: không quay lại "Gửi khách", không tạo phiên bản mới, không xoá được. Nút chạy
ngay khi bấm, không hỏi xác nhận.

## Quyết định

1. Bước **chưa ảnh hưởng ra ngoài hoặc sang bộ phận khác** thì nên cho hoàn tác.
2. Bước **đã phát sinh hàng, tiền hoặc giấy tờ gửi ra ngoài** thì không hoàn tác. Xử lý bằng nghiệp vụ huỷ hoặc điều chỉnh,
   giữ lại lịch sử.

## Áp dụng

| Bước | Hoàn tác | Lý do | Cách xử lý |
|---|---|---|---|
| Khách chấp nhận hoặc từ chối, chưa kéo theo việc khác | Có | Chưa phát sinh kho, công nợ | Xem mục "Thay đổi phần mềm" |
| Đã gửi báo giá cho khách | Không | Khách đã cầm bản đó | Tạo phiên bản mới, giữ bản cũ để đối chiếu |
| Đã xuất kho | Không | Hàng đã rời kho, hoàn tác làm lệch tồn | Huỷ đơn bán; CRM yêu cầu Kho lập phiếu nhập trả nháp, thủ kho ghi sổ |
| Phiếu thu đã ghi sổ | Không | Lệch sổ quỹ, công nợ, mất dấu vết | Kế toán đảo phiếu ở Tài chính; CRM chuyển "Phiếu đã bị đảo" và mở lại công nợ |

"Tạo phiên bản mới" chỉ dùng được khi báo giá ở Đã duyệt, Gửi khách hoặc Bị từ chối duyệt.

## Thay đổi phần mềm

1. Thêm "Hoàn tác phản hồi của khách", đưa báo giá từ "Khách chấp nhận" hoặc "Khách từ chối" về "Gửi khách". Bắt buộc
   ghi lý do, ghi lịch sử; ngày gửi và bản đã gửi khách giữ nguyên.
2. Không hoàn tác được khi:
   - báo giá đã chuyển hoặc gắn vào hợp đồng, đơn;
   - báo giá đã có phiếu bên Testinghub, hoặc lập từ Testinghub;
   - cơ hội đã Thắng mà không còn báo giá nào khác được khách chấp nhận;
   - báo giá bị đóng theo cơ hội đã Thua.
3. Hỏi xác nhận khi bấm "Khách chấp nhận".
4. Báo giá đã quá hạn hiệu lực vẫn hoàn tác được, nhưng cảnh báo trước vì hệ thống sẽ tự chuyển sang Hết hạn.

## Code liên quan

- `packages/contracts/crm/src/lib/quotes.ts`: `QUOTE_STATUS_TRANSITIONS`, `QUOTE_REVISABLE_STATUSES`
- `packages/features/crm/src/lib/quotes/quote-editor.tsx`: nút "Khách chấp nhận"
- `packages/modules/crm/src/lib/application/quote.service.ts`: `customerStep`
- `packages/modules/crm/src/lib/infrastructure/delivery-returns.ts`: nhập trả khi huỷ đơn
- `packages/modules/crm/src/lib/infrastructure/finance-events.ts`: đảo phiếu thu
