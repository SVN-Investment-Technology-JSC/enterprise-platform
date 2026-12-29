# Đồng bộ báo giá với Testinghub

Hai chiều:
- báo giá lập ở ERP (Kinh doanh) sang Testinghub thành phiếu khối lượng ngay lúc lập, để bên thí nghiệm nhập thiết bị,
  chốt phiếu, lập dự án và thử nghiệm;
- phiếu khối lượng lập bên Testinghub sang ERP thành báo giá, để Kinh doanh lập hợp đồng, theo dõi doanh thu.

Phiếu lập bên Testinghub thì báo giá ở ERP chỉ xem. Báo giá lập ở ERP thì trên phiếu chỉ khoá các ô lấy từ báo giá (khách,
địa chỉ, hạng mục, số phiếu, ngày tiếp nhận, ghi chú); nhà máy, thiết bị, chỉ tiêu, giá, người phụ trách nhập ở Testinghub
hoặc duyệt từ đề xuất kèm báo giá.

## ERP → Testinghub

1. Lập báo giá, kể cả còn Nháp và chưa có dòng. Job trong worker (mỗi 2 phút) gửi sang Testinghub
   (`POST /integrations/erp/volume-lists`), bên đó tạo một phiếu khối lượng nháp:
   - `external_ref` là id báo giá (mã báo giá đổi được), số phiếu là mã báo giá;
   - ghi chú phiếu là danh sách dịch vụ (kèm ô Thiết bị nếu có), tổng tiền và ghi chú của báo giá;
   - mã dịch vụ không cần trùng mã giá Testinghub; người phụ trách không sang.
2. Báo giá ghi số phiếu (nhãn **Testinghub #id · Nháp** ở đầu màn báo giá) và lịch sử "Đã tạo phiếu khối lượng
   Testinghub".
3. Tới khi phiếu chốt, báo giá đổi thì phiếu ghi lại các ô lấy từ báo giá, phần bên thí nghiệm nhập giữ nguyên:
   - sửa báo giá, phiên bản mới, đổi tên khách: gửi lại nội dung (so mã băm `external_hash`, không đổi thì không gọi);
   - khách từ chối: phiếu huỷ; hoàn tác hoặc có phiên bản mới: phiếu mở lại, trừ khi người bên Testinghub đã tự huỷ;
   - xoá báo giá: phiếu còn trống thì xoá, đã nhập thiết bị thì huỷ. Nhật ký xoá giữ `testinghubId` để job gỡ.
4. Phiếu chốt hoặc huỷ bên Testinghub: job đọc danh sách thay đổi (`GET /integrations/erp/changes`), nhãn trên báo giá đổi
   theo và lịch sử ghi một dòng. Phiếu đã chốt thì không hoàn tác "Khách chấp nhận" ở ERP được nữa.
   Bản điều chỉnh lập bên Testinghub sau khi chốt không sang ERP.

Chỉ báo giá lập **sau lúc bật** mới gửi: lần chạy đầu của job ghi mốc vào `crm_schema.external_sync_state.enabled_at`.

### Đề xuất nhà máy, thiết bị, hạng mục

1. Đính kèm bảng khối lượng, yêu cầu báo giá của khách (Excel, Word, PDF, bản scan, ảnh) ở tab **Tài liệu** của báo giá. Màn
   báo giá nhờ Trợ lý đọc ngay, từng phần một, theo khai báo `crm.quote-volume.outline`
   (`packages/contracts/crm/src/lib/assistant-outlines.ts`); tiến độ hiện ở khung **Khối lượng từ tệp**. Máy chủ giữ phần đã đọc
   (`crm_schema.quote_volume_readings`), đóng trang giữa chừng thì lần mở sau đọc tiếp. Tệp có phiên bản mới thì đọc lại.
2. Đọc xong, job gộp các tệp với cột Thiết bị của dòng báo giá (`domain/quote-volume.ts`): trùng thiết bị thì số lượng, cấp điện
   áp theo báo giá và ghi chú chỗ tệp ghi khác. Kết quả gửi ở ô `proposal`; tệp bị bỏ qua hay xoá thì gửi lại.
3. Testinghub xếp loại thiết bị, ghép phép thử với hạng mục của loại đó, không chắc thì để trống. Phòng thí nghiệm bấm **Xem đề
   xuất** trên phiếu, sửa rồi bấm tạo thì nhà máy, thiết bị mới vào phiếu. Phép thử không ghép được ghi ở mô tả thiết bị.
   Tài liệu không ghi phép thử thì lấy hạng mục cơ bản của loại thiết bị (Testinghub › Cài đặt › Thiết bị).

Danh mục loại thiết bị lấy từ Testinghub mỗi giờ (`GET /integrations/erp/device-types`, lưu ở `external_sync_state.device_types`).
Testinghub chưa có đường này thì job không gửi `proposal` và màn báo giá không đọc tệp.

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

- **Testinghub từ chối phiếu**: báo giá hiện nhãn **Chưa sang Testinghub** và khung lỗi ghi lý do. Job gửi lại sau một giờ,
  hoặc ngay khi báo giá đổi.
- **Không gọi được Testinghub** (mạng, token sai, máy chủ lỗi): job dừng lượt, ghi lỗi vào
  `crm_schema.external_sync_state.last_error` và log worker dòng "Đồng bộ Testinghub lỗi kết nối"; lượt sau làm lại.
  Báo giá không bị đánh lỗi.

