# Hợp đồng: liên kết hai chiều với dự án/công việc, thông tin mặt hàng, chỉnh sửa trước khi duyệt

- Ngày: 2026-12-22, bổ sung 2026-12-23 (chỉnh sửa trước khi duyệt)
- Phạm vi: phân hệ Kinh doanh (CRM), phân hệ Workspace (dự án, công việc)
- Trạng thái: đã duyệt ngày 2026-12-23

## Bối cảnh

Người dùng mở chi tiết hợp đồng và hỏi hai việc đầu; việc thứ ba bổ sung ngày 2026-12-23:

1. Không tìm thấy chỗ gắn hợp đồng với đối tượng liên quan, ví dụ dự án hoặc công việc.
2. Muốn xem ngay tại hợp đồng: sản phẩm gì, số lượng, thuế, chiết khấu.
3. Cho phép chỉnh sửa hợp đồng sau khi tạo, trước bước duyệt.

## Hiện trạng

| Nội dung | Hiện có |
|---|---|
| Gắn từ dự án/công việc sang hợp đồng | Có: tab "Liên quan" → "Thêm liên kết" → "Hợp đồng bán" |
| Gắn hoặc xem dự án/công việc từ hợp đồng | Không |
| Sản phẩm, số lượng, giá, % VAT, thành tiền trước VAT | Có, ở tab "Mặt hàng & giá khung" |
| Tiền thuế từng dòng | Không hiện |
| Chiết khấu | Không hiện. Hợp đồng từ báo giá có lưu; hợp đồng lập riêng luôn lưu 0% và không có ô nhập |
| Sửa thông tin chung, đợt thanh toán khi còn Nháp | Có: nút "Sửa thông tin" và tab "Đợt thanh toán" |
| Sửa số lượng, giá, % VAT của dòng đã thêm | Không có nút sửa; phải bỏ dòng rồi thêm lại. API đã nhận sửa dòng |
| Sửa mặt hàng của hợp đồng lập từ báo giá | Không, máy chủ chặn; dòng theo báo giá đã chốt |
| Sửa khi đang chờ duyệt | Máy chủ chặn, phải thu hồi trước; nhưng các nút sửa vẫn hiện, bấm lưu mới báo lỗi |
| Sửa khi đã duyệt, chưa xác nhận | Được, nhưng lần duyệt mất hiệu lực và phải trình lại; giao diện không báo trước |
| Lịch sử sửa nội dung | Không ghi; chỉ lưu người và thời điểm sửa cuối |
| Xác nhận hợp đồng không có mặt hàng | Vẫn cho, không cảnh báo; Hiệu lực rồi thì không thêm dòng được |

## Quyết định

### 1. Liên kết hai chiều hợp đồng và dự án/công việc

- Thêm tab "Liên quan" ở chi tiết hợp đồng: xem, gắn và gỡ dự án/công việc.
- Hai chiều là **một liên kết nhìn từ hai phía**: gắn ở hợp đồng thì dự án/công việc thấy ngay, và ngược lại. Gỡ ở một
  phía thì phía kia cũng mất.
- Một hợp đồng gắn được nhiều dự án/công việc, và ngược lại.
- Hợp đồng đã Hiệu lực vẫn gắn, gỡ được, vì không đổi nội dung hợp đồng.

Hướng kỹ thuật:

- Dùng lại bảng `workspace_schema.related_objects`, không tạo bảng liên kết thứ hai ở CRM để tránh lệch dữ liệu.
- Workspace thêm API tra ngược theo loại và mã hồ sơ (`crm.contract` + id), kèm index mới bằng file migration mới.
- CRM không đọc, ghi thẳng schema của Workspace; đi qua API của Workspace.
- Quyền kiểm ở server cả hai phía: xem được hợp đồng, và là thành viên của dự án chưa lưu trữ thì gắn được, không cần
  quyền sửa hợp đồng. Dự án người
  xem không có quyền thì không lộ tên.
- Công ty không dùng Workspace thì ẩn tab.

### 2. Thông tin mặt hàng

- Thêm cột "Chiết khấu", "Tiền thuế" và dòng tổng (tiền hàng, thuế, tổng cộng).
- Giá khung là giá **sau** chiết khấu, giữ nguyên nghĩa hiện nay nên giá lấy sang đơn bán không đổi. Nhập giá trước
  chiết khấu và % chiết khấu thì hệ thống tính ra giá khung.
- Thêm ô nhập chiết khấu cho hợp đồng lập riêng. Hợp đồng từ báo giá vẫn theo báo giá đã chốt, không sửa.

### 3. Cảnh báo khi xác nhận

- Hợp đồng chưa có mặt hàng thì cảnh báo trước khi chuyển Hiệu lực, không chặn: hợp đồng nguyên tắc có thể không cần
  mặt hàng.

### 4. Chỉnh sửa hợp đồng sau khi tạo, trước bước duyệt

Phần lớn đã có; việc cần làm là bù chỗ thiếu và làm rõ lúc nào sửa được:

| Tình trạng hợp đồng | Sửa |
|---|---|
| Nháp, chưa trình duyệt hoặc không cần duyệt | Được |
| Nháp, bị từ chối duyệt | Được, sửa xong trình lại |
| Nháp, đang chờ duyệt | Không; thu hồi lần trình rồi sửa |
| Nháp, đã duyệt nhưng chưa xác nhận | Được, có cảnh báo: lần duyệt hết hiệu lực, phải trình lại |
| Hiệu lực trở đi | Không |

- Thêm nút "Sửa dòng" ở bảng mặt hàng: sửa số lượng, giá khung, % VAT (và chiết khấu theo mục 2).
- Đang chờ duyệt thì ẩn các nút sửa, ghi rõ "Thu hồi lần trình duyệt để sửa".
- Ghi lịch sử mỗi lần sửa: ai, lúc nào, trường nào, giá trị cũ và mới.
- Sửa dòng hiện làm giá trị hợp đồng tự tính lại, ghi đè số đã nhập tay. Khi giá trị đang lưu khác số tính từ dòng thì hỏi
  giữ số cũ hay cập nhật.
- Hợp đồng lập từ báo giá: vẫn sửa được thông tin chung và đợt thanh toán, không sửa mặt hàng.
- Quyền giữ như hiện tại: người có quyền quản lý hợp đồng, kiểm ở máy chủ.

## Code liên quan

- `packages/features/crm/src/lib/contracts/contract-detail.tsx`: các tab, bảng mặt hàng
- `packages/modules/crm/src/lib/application/contract.service.ts`: `buildLines` (chiết khấu luôn 0), `update`, `confirm`
- `packages/modules/crm/src/lib/application/object-approval.service.ts`: `onEdit` (chặn sửa khi chờ duyệt, huỷ lần duyệt cũ)
- `packages/features/crm/src/lib/contracts/contracts-page.tsx`: `ContractFormDialog`, form "Sửa thông tin"
- `packages/features/crm/src/lib/fulfillment.model.ts`: `contractActions` (hiện nút sửa, chưa xét tình trạng duyệt)
- `packages/modules/crm/src/lib/presentation/linkable.controller.ts`: CRM công bố hợp đồng để gắn
- `packages/modules/workspace/src/lib/application/related-object.service.ts`: gắn, gỡ, liệt kê liên kết
- `packages/features/workspace/src/lib/components/tab-related.tsx`: tab "Liên quan"
- `migrations/tenant/workspace/0042-workspace-related-objects.sql`: bảng liên kết

## Liên quan

- [Không phải bước nào trong CRM cũng có hoàn tác](2026-12-22-crm-hoan-tac-trang-thai.md)
