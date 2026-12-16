# Quy trình duyệt của Kinh doanh

Cấu hình ở **Kinh doanh → Cấu hình → Phê duyệt → Quy trình duyệt**. Một mục menu duy nhất; "Duyệt báo giá" cũ không còn là mục riêng
(đường dẫn cũ `#settings/approval` mở Quy trình duyệt).

## Đối tượng và luật chung
- Đối tượng cần duyệt: **Báo giá**, **Hợp đồng bán**, **Đơn bán**, **Đơn bán vượt hạn mức công nợ**. Muốn đối tượng nào cần duyệt thì tạo
  quy trình cho đối tượng đó. Mỗi đối tượng tối đa một quy trình **Hoạt động**.
- Chưa có quy trình Hoạt động: Hợp đồng, Đơn bán **không cần duyệt** (Xác nhận như cũ); Báo giá và Đơn vượt hạn mức duyệt theo cách mặc định
  (ngưỡng, duyệt trực tiếp).
- Có quy trình Hoạt động: quy trình quyết định ai duyệt. Báo giá luôn đi theo quy trình (kể cả không vượt ngưỡng; nhánh không có bước là duyệt
  thẳng). Hợp đồng, Đơn bán: **Trình duyệt** (đúng quyền ghi hợp đồng, đơn), **Xác nhận bị chặn tới khi Đã duyệt**; bị từ chối thì vẫn Nháp kèm lý do;
  sửa sau khi duyệt thì phải trình lại; đang chờ thì không sửa được (có nút **Thu hồi**).
- Tạm dừng hay xoá quy trình: hồ sơ đang chạy vẫn xử lý; đối tượng mới không cần duyệt.

## Sơ đồ
Bắt đầu → các nút (bước duyệt, khối điều kiện) → Đã duyệt. Khối điều kiện gồm nhiều **điều kiện** xét lần lượt; mỗi điều kiện có các **nhóm**
("Đồng thời thỏa mãn các điều kiện sau": nhiều dòng nối VÀ), nhiều nhóm nối HOẶC. Thỏa thì đi theo các bước của điều kiện, không thì xét điều
kiện kế, cuối cùng là "Còn lại". Hai khối điều kiện không đứng liền nhau.

Trường theo đối tượng (xem `APPROVAL_FLOW_FIELDS` trong `packages/contracts/crm/src/lib/approval-flow.ts`): giá trị (báo giá, đơn bán có cả **chưa VAT** và **sau VAT**), biên lợi nhuận, chiết khấu, loại, nhóm
khách, người tạo / người phụ trách (và "thuộc đơn vị, chức danh" chọn bằng cây có tìm kiếm), có dòng tự do, ghi đè giá, vượt ngưỡng... Toán tử theo kiểu
trường: số, tiền (=, ≠, >, ≥, <, ≤, trong khoảng); danh sách (là, không là, thuộc, không thuộc); đơn vị/chức danh (thuộc, không thuộc).

Người duyệt: người cụ thể, chức danh, trưởng đơn vị, quản lý trực tiếp của người lập (kèm người thay thế); nhiều người thì "một trong số họ" hoặc "tất cả".
Muốn duyệt lần lượt thì thêm nhiều bước.

**Giá trị chưa VAT** (`gia_tri_chua_vat` của báo giá, `gia_tri_don_chua_vat` của đơn bán) = tiền hàng sau chiết khấu + phí vận chuyển thu của khách (`net_amount + shipping_amount`),
đúng phần doanh thu mà **biên lợi nhuận** tính trên. **Giá trị sau VAT** (`tong_gia_tri`, `gia_tri_don`) là tổng cộng đã gồm thuế. Hợp đồng chỉ có một giá trị (`gia_tri_hop_dong`), chưa có cột chưa VAT.

**Giá vốn, biên trên hồ sơ Quy trình.** Điều kiện duyệt vẫn dùng số đã lưu của báo giá, không phụ thuộc người xem. Nhưng hồ sơ Quy trình do luồng này sinh ra chỉ hiện các thuộc tính `bien_loi_nhuan`, `thieu_gia_von` và các dòng giá vốn, lợi nhuận, biên của thông tin nguồn cho người có quyền `crm.quote.cost.read` (người không có quyền thấy hồ sơ bình thường, thiếu các dòng đó). Xem `docs/quyen-gia-von.md`.
Biên lợi nhuận tính theo phần trăm (nhập 40 là 40%); báo giá thiếu giá vốn thì không có biên và rơi vào nhánh "Còn lại".

## Ngưỡng
Ngưỡng duyệt báo giá (hạn mức chiết khấu theo vai, biên tối thiểu, so lệch phương án kinh doanh) là **một phần của quy trình Báo giá**: thẻ **Ngưỡng** trong trình
thiết kế (và trang `#settings/approval-flows/thresholds` khi chưa có quy trình). Một bộ cho cả công ty, lưu ở chỗ cũ (`crm_schema.settings`, khoá `quote.approval`).
Điều kiện "Vượt ngưỡng duyệt hiện hành" trong sơ đồ dùng bộ này. Phần "Cách duyệt" (gắn tay quy trình) đã bỏ khỏi giao diện.

## Quyền (nhóm Kinh doanh, không đi theo `crm.manage`)
`crm.approval_flow.read` xem; `.write` tạo, sửa, nhân bản (và **sửa ngưỡng**); `.activate` kích hoạt, tạm dừng (sửa sơ đồ của quy trình đang Hoạt động cần cả `.write` và `.activate`);
`.delete` xoá. Quản trị bán hàng (`crm.manage`) vẫn sửa được ngưỡng như trước. Trình duyệt hợp đồng/đơn dùng quyền ghi hợp đồng/đơn hiện có.

## Kỹ thuật
- Sơ đồ lưu ở `crm_schema.settings` (khoá `approval.flow.<id>`); khi Hoạt động được biên dịch thành định nghĩa của module Quy trình (`managedBy`, ẩn khỏi màn Quy trình).
  Nhiều nhóm HOẶC tách thành nhiều nhánh của máy chạy (tối đa 20 nhánh mỗi khối). "Thuộc đơn vị/chức danh" là công thức `max(...) >= 1` trên thuộc tính 0/1 mà CRM tính
  sẵn cho từng nút tổ chức lúc tạo hồ sơ.
- Nguồn Quy trình: `crm_quote`, `crm_order_credit`, `crm_contract_approval`, `crm_order_approval`.
- **Migration 0042** (`object_approvals`, nới CHECK nguồn của `procedure_links`) cần cho duyệt hợp đồng, đơn; chưa chạy thì hợp đồng/đơn không có thông tin duyệt (không lỗi).
