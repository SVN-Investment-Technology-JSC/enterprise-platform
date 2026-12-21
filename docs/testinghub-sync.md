# Đồng bộ báo giá với Testinghub

Báo giá dịch vụ thí nghiệm lập ở ERP (Kinh doanh) sang Testinghub thành phiếu khối lượng, để bên thí nghiệm chốt phiếu,
lập dự án và thử nghiệm như hiện nay.

## Luồng

1. Ở báo giá, dòng dịch vụ thí nghiệm ghi **Thiết bị**: nhà máy, cấp áp (kV), ký hiệu thiết bị. Nhập ở hộp **Thêm dòng
   báo giá** (áp cho mọi dòng của lần thêm) hoặc **Hiệu chỉnh** từng dòng. Mã dịch vụ phải trùng mã giá ở Testinghub.
2. Khách chấp nhận báo giá. Job trong worker (mỗi 2 phút) gửi báo giá sang Testinghub
   (`POST /integrations/erp/volume-lists`):
   - dòng cùng nhà máy, cấp áp, thiết bị thành một thiết bị; mỗi dòng là một chỉ tiêu (mã giá, số lượng, đơn giá sau
     chiết khấu dòng, trước VAT);
   - chiết khấu tổng đơn thành `discount_percent`; VAT, vận chuyển, phí không sang;
   - dòng không gắn thiết bị (phí công tác...) không sang;
   - gửi lại cùng mã báo giá thì Testinghub trả phiếu đã có, không tạo trùng.
3. Báo giá ghi số phiếu (nhãn **Testinghub #id · Nháp** ở đầu màn báo giá) và lịch sử "Đã tạo phiếu khối lượng
   Testinghub". Bên Testinghub phiếu bị khoá sửa, chỉ Chốt hoặc Hủy.
4. Phiếu chốt hoặc huỷ bên Testinghub: job đọc danh sách thay đổi (`GET /integrations/erp/changes`), nhãn trên báo giá đổi
   theo và lịch sử ghi một dòng.

Chỉ báo giá khách chấp nhận **sau lúc bật** mới gửi: lần chạy đầu của job ghi mốc vào
`crm_schema.external_sync_state.enabled_at`.

## Cấu hình (biến môi trường của `worker` trên Coolify)

| Biến | Giá trị |
|---|---|
| `TESTINGHUB_API_URL` | `https://backend.savinatestinghub.com/api/v1` |
| `TESTINGHUB_API_TOKEN` | API token tạo ở Testinghub › Cài đặt › API token, tài khoản "ERP đồng bộ", phạm vi ERP. Chỉ đặt ở Coolify. |
| `TESTINGHUB_TENANT_ID` | id tenant ERP được đồng bộ (bảng `tenancy_schema.tenants` của DB nền tảng) |

Thiếu một trong ba biến thì job không chạy. Thu hồi token ở Testinghub là job ngừng gửi ngay.

## Khi có lỗi

- **Testinghub từ chối phiếu** (mã dịch vụ chưa có trong bảng mã giá, không xác định được loại thiết bị...): báo giá hiện
  nhãn **Chưa sang Testinghub** và khung lỗi ghi lý do. Job gửi lại sau một giờ, nên sửa bên Testinghub (thêm mã giá) là
  lượt sau tự sang.
- **Không gọi được Testinghub** (mạng, token sai, máy chủ lỗi): job dừng lượt, ghi lỗi vào
  `crm_schema.external_sync_state.last_error` và log worker dòng "Đồng bộ Testinghub lỗi kết nối"; lượt sau làm lại.
  Báo giá không bị đánh lỗi.

## Chưa có

Phiếu lập bên Testinghub chưa tạo báo giá ở ERP; job hiện bỏ qua các phiếu đó trong danh sách thay đổi.
