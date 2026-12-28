# Đồng bộ báo giá với Testinghub

Hai chiều:
- báo giá dịch vụ thí nghiệm lập ở ERP (Kinh doanh) sang Testinghub thành phiếu khối lượng, để bên thí nghiệm chốt
  phiếu, lập dự án và thử nghiệm như hiện nay;
- phiếu khối lượng lập bên Testinghub sang ERP thành báo giá, để Kinh doanh lập hợp đồng, theo dõi doanh thu.

Bản ghi tạo ở hệ nào thì sửa ở hệ đó; bên kia chỉ xem.

## ERP → Testinghub

1. Ở báo giá, dòng dịch vụ thí nghiệm ghi **Thiết bị**: nhà máy, cấp áp (kV), ký hiệu thiết bị. Nhập ở hộp **Thêm dòng
   báo giá** (áp cho mọi dòng của lần thêm) hoặc **Hiệu chỉnh** từng dòng. Mã dịch vụ phải trùng mã giá ở Testinghub.
2. Khách chấp nhận báo giá. Job trong worker (mỗi 2 phút) gửi báo giá sang Testinghub
   (`POST /integrations/erp/volume-lists`):
   - dòng cùng nhà máy, cấp áp, thiết bị thành một thiết bị; mỗi dòng là một chỉ tiêu (mã giá, số lượng, đơn giá sau
     chiết khấu dòng, trước VAT);
   - chiết khấu tổng đơn thành `discount_percent`; VAT, vận chuyển, phí không sang;
   - dòng không gắn thiết bị (phí công tác...) không sang;
   - người phụ trách chỉ có ở ERP, không sang;
   - gửi lại cùng mã báo giá thì Testinghub trả phiếu đã có, không tạo trùng.
3. Báo giá ghi số phiếu (nhãn **Testinghub #id · Nháp** ở đầu màn báo giá) và lịch sử "Đã tạo phiếu khối lượng
   Testinghub". Bên Testinghub phiếu bị khoá sửa, chỉ Chốt hoặc Hủy.
4. Phiếu chốt hoặc huỷ bên Testinghub: job đọc danh sách thay đổi (`GET /integrations/erp/changes`), nhãn trên báo giá đổi
   theo và lịch sử ghi một dòng.

Chỉ báo giá khách chấp nhận **sau lúc bật** mới gửi: lần chạy đầu của job ghi mốc vào
`crm_schema.external_sync_state.enabled_at`.

## Testinghub → ERP

1. Job đọc danh sách thay đổi; phiếu lập bên Testinghub (không có `external_ref`) vào hàng đợi
   `crm_schema.external_inbound`. Phiếu tạo trước lúc bật chiều này (`external_sync_state.inbound_enabled_at`) không
   sang.
2. Job đọc chi tiết phiếu (`GET /integrations/erp/volume-lists/:id`) rồi ghi báo giá qua đường ghi riêng của Kinh doanh
   (không qua bảng giá, chính sách, duyệt):
   - mỗi chỉ tiêu một dòng: mặt hàng Kho cùng mã với mã giá, số lượng, đơn giá của phiếu, VAT 0, ba ô Thiết bị theo cây
     phiếu; chiết khấu của phiếu thành chiết khấu tổng đơn;
   - mã giá chưa có trong danh mục Kho: tự tạo dịch vụ cùng mã, tên là hạng mục thí nghiệm kèm loại thiết bị, đơn vị
     "Cái", mô tả ghi "Từ Testinghub, phiếu khối lượng #id", người tạo "Testinghub" (`POST v1/internal/services` của
     Kho). Mã đã có thì dùng bản đang có, không sửa tên hay đơn vị;
   - khách: khách CRM trùng tên (bỏ dấu, hoa thường, khoảng trắng); không có thì tạo khách mới;
   - người phụ trách: người lập phiếu, khớp nhân viên ERP theo email; không khớp thì `TESTINGHUB_DEFAULT_OWNER_ID`.
3. Trạng thái báo giá theo phiếu: nháp → Nháp, đã chốt → Khách chấp nhận, đã huỷ hoặc xoá → Khách từ chối. Phiếu sửa khi
   còn nháp thì báo giá ghi lại tại chỗ.
4. Bản điều chỉnh: bản trước chưa chốt thì thành phiên bản mới của cùng báo giá; bản trước đã chốt thì thành **báo giá
   mới** liên kết báo giá cũ (Đối tượng liên quan). Bản trước bỏ dở, chưa sang ERP thì bản mới thành báo giá riêng. Đã có
   bản mới hơn ở ERP thì bản cũ không ghi nữa; bản cũ được chốt thì báo ở khung phiếu chưa sang.
5. Báo giá này có nhãn **Từ Testinghub #id** và bị chặn sửa, gửi duyệt, chuyển trạng thái, xoá ở ERP (409
   `QUOTE_MANAGED_BY_TESTINGHUB`); vẫn lập hợp đồng, đơn từ báo giá đã chấp nhận được.

Phiếu chưa ghi được (chỉ tiêu chưa có mã giá hoặc đơn giá, không tìm được người phụ trách, mã đang dùng cho thiết bị
trong Kho, phiếu đổi sau khi báo giá đã chuyển hợp đồng...)
hiện ở khung **Phiếu Testinghub chưa sang báo giá** trên trang Báo giá kèm lý do. Job thử lại sau một giờ, hoặc ngay khi
phiếu đổi bên Testinghub.

## Cấu hình (biến môi trường của `worker` trên Coolify)

| Biến | Giá trị |
|---|---|
| `TESTINGHUB_API_URL` | `https://backend.savinatestinghub.com/api/v1` |
| `TESTINGHUB_API_TOKEN` | API token tạo ở Testinghub › Cài đặt › API token, tài khoản "ERP đồng bộ", phạm vi ERP. Chỉ đặt ở Coolify. |
| `TESTINGHUB_TENANT_ID` | id tenant ERP được đồng bộ (bảng `tenancy_schema.tenants` của DB nền tảng) |
| `TESTINGHUB_DEFAULT_OWNER_ID` | (tuỳ chọn) userId người phụ trách báo giá từ Testinghub khi email người lập không khớp ai |

Thiếu một trong ba biến thì job không chạy. Thu hồi token ở Testinghub là job ngừng gửi ngay.

## Khi có lỗi

- **Testinghub từ chối phiếu** (mã dịch vụ chưa có trong bảng mã giá, không xác định được loại thiết bị...): báo giá hiện
  nhãn **Chưa sang Testinghub** và khung lỗi ghi lý do. Job gửi lại sau một giờ, nên sửa bên Testinghub (thêm mã giá) là
  lượt sau tự sang.
- **Không gọi được Testinghub** (mạng, token sai, máy chủ lỗi): job dừng lượt, ghi lỗi vào
  `crm_schema.external_sync_state.last_error` và log worker dòng "Đồng bộ Testinghub lỗi kết nối"; lượt sau làm lại.
  Báo giá không bị đánh lỗi.

