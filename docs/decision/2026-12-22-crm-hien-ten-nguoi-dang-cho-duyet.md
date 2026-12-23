# Báo giá: hiện tên người đang chờ duyệt

- Ngày: 2026-12-22
- Phạm vi: phân hệ Kinh doanh (CRM), màn chi tiết báo giá, hợp đồng, đơn bán
- Trạng thái: đã duyệt ngày 2026-12-23

## Bối cảnh

Báo giá đang ở bước Duyệt chỉ ghi "Đang chờ duyệt". Người dùng muốn thấy tên cụ thể người đang phải duyệt.

## Quyết định

Bước "Duyệt" của báo giá đang chờ duyệt phải hiện tên người duyệt, thay cho câu chung "Đang chờ duyệt".

## Hiện trạng

| Cách duyệt | Ai duyệt được | Đã có tên chưa |
|---|---|---|
| Qua Quy trình | Người được giao ở bước đang chạy | Quy trình trả nhãn đã cấu hình cho bước, có thể là chức danh hoặc đơn vị chứ không phải tên người; CRM mới dùng ở màn Việc cần xử lý |
| Trực tiếp trong CRM | Bất kỳ ai có quyền duyệt báo giá, trong phạm vi, trừ người trình | Không giao cho một người cố định; hệ thống chỉ gửi thông báo tới cấp trên gần nhất của người trình |

Khối duyệt và lịch sử duyệt cũng chỉ ghi chung: "Người có quyền duyệt báo giá", "đang chờ người duyệt trên Quy trình".

Hợp đồng, đơn bán đã hiện "Đang chờ …" ở thanh tiến độ khi luồng duyệt bật sơ đồ, cũng theo nhãn đó.

## Cách làm

1. **Duyệt qua Quy trình:** hiện tên người của bước đang chạy, ví dụ "Chờ Nguyễn Văn A duyệt". Quy trình nhiều bước thì tên
   đổi theo bước hiện tại. Bước giao cho chức danh thì đổi ra người đang giữ chức danh; giao cho đơn vị thì hiện tên đơn vị.
2. **Duyệt trực tiếp:** hiện tên cấp trên gần nhất của người trình. Cần tính ở server và trả kèm chi tiết báo giá.
3. **Nhiều người:** hiện tối đa 2 tên rồi "+N người", rê chuột xem đủ.
4. **Không xác định được tên** (chưa khai cấp trên, Quy trình không trả lời): giữ câu chung như hiện nay, không để lỗi làm
   hỏng màn báo giá.
5. Dùng cùng một tên ở ba chỗ: thanh các bước, khối duyệt, lịch sử duyệt.

## Đã chốt

1. Duyệt trực tiếp: chỉ hiện cấp trên gần nhất, vì đó là người nhận thông báo. Người khác có quyền vẫn duyệt được.
2. Làm luôn cho hợp đồng và đơn bán. Phương án kinh doanh không làm đợt này.

## Code liên quan

- `packages/features/crm/src/lib/quotes/quote-approval.model.ts`: `quoteProgressSteps`, `approvalFlowEntries`, `procedureStatusText`
- `packages/features/crm/src/lib/quotes/quote-approval.tsx`: khối duyệt (`waitingOn`)
- `packages/modules/crm/src/lib/application/crm-task.service.ts`: `currentSteps`, lấy bước và tên người xử lý từ Quy trình
- `packages/modules/crm/src/lib/application/quote.service.ts`: `superiors`, cấp trên gần nhất
- `packages/contracts/crm/src/lib/quotes.ts`: `QuoteDetail`
- `packages/features/crm/src/lib/approval-flows/object-approval-card.tsx`: khối duyệt của hợp đồng, đơn bán
