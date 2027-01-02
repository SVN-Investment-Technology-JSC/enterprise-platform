# Phân quyền giá vốn, giá nhập, lợi nhuận

Giá vốn, giá nhập, lợi nhuận và biên là thông tin nội bộ nhạy cảm. Từ 2026-12-15 hai quyền xem và một quyền sửa được tách riêng,
quyền thường (lập báo giá, quản lý kho) không tự kéo theo việc xem giá vốn của người khác.

## Các quyền

| Khoá | Nhóm | Ý nghĩa | Ai có sẵn qua quyền bao hàm |
|---|---|---|---|
| `crm.quote.cost.read` | Kinh doanh | Xem giá vốn, lợi nhuận, biên (báo giá, PAKD, đơn bán, dự toán cơ hội, danh mục hàng, báo cáo doanh thu, Tổng quan, hồ sơ Quy trình do Bán hàng mở) | `crm.manage`, `crm.quote.approve` |
| `inventory.cost.read` | Kho & Tài sản | Xem giá vốn, giá nhập, giá trị tồn, chênh lệch kiểm kê | `inventory.manage`, `inventory.cost.write` |
| `inventory.cost.write` | Kho & Tài sản | Sửa giá nhập, giá vốn của vật tư và thiết bị (đã gồm xem giá vốn) | `inventory.manage` |

`crm.quote.write` (lập báo giá) **không còn** bao hàm `crm.quote.cost.read`. Người chỉ lập báo giá vẫn lập, sửa, gửi duyệt, in, gửi
khách bình thường; giá vốn, lợi nhuận, biên bị ẩn (cờ `costHidden` ở phiên bản báo giá, `costVisible: false` ở PAKD).
`crm.quote.approve` vẫn bao hàm xem giá vốn vì người duyệt cần thấy biên để quyết định; nếu muốn người duyệt không thấy thì cần tách
quyền duyệt khỏi gói này (chưa làm).

Quyền chỉ cấu hình ở màn Phân quyền trên web; không dùng migration hay SQL gán quyền riêng cho từng người.

## Điều kiện duyệt không phụ thuộc người xem

Luồng duyệt (ngưỡng biên tối thiểu, lệch PAKD, thiếu giá vốn) tính từ số đã lưu của phiên bản báo giá (`margin_percent`, `est_cost`), không từ
dữ liệu đã che. Người lập không có quyền xem vẫn thấy "cần duyệt" kèm lý do nhưng chữ về biên, giá vốn được che; thông báo gửi người khác
(`crm.quote.approval-requested`) chỉ nêu "Biên lợi nhuận dưới mức tối thiểu" không kèm số.

## Chỗ đã che theo quyền

| Chỗ | Cách che |
|---|---|
| Báo giá: chi tiết, so sánh phiên bản, lý do cần duyệt | `QuoteService` (`hideCost`, `maskCostReasons`) |
| Danh mục hàng khi lập báo giá (`avgCost`) | `QuoteService.catalogMaterials` |
| PAKD: số liệu, dòng chi phí; lập, sửa PAKD | `BusinessPlanService` (lập, sửa cần xem được giá vốn, nếu không lưu lại sẽ xoá dữ liệu thật) |
| Chi tiết cơ hội: PAKD gần nhất, giá vốn dự kiến của dự toán | `OpportunityService` (sửa dự toán bỏ qua giá vốn nếu thiếu quyền) |
| Đơn bán, đợt giao (`estUnitCost`, `actualCost`) | `CrmCostRedactionInterceptor` |
| Tổng quan, báo cáo bán hàng | `SalesDashboardService`, `SalesReportService` |
| Việc cần xử lý của CRM | `CrmTaskService` |
| Hồ sơ Quy trình do Bán hàng mở | `redactSensitiveForActor` ở Quy trình: bỏ thuộc tính `bien_loi_nhuan`, `thieu_gia_von`, `loi_nhuan`, `ty_suat_pakd`, `pakd_dat_toi_thieu`, `tong_chi_phi_pakd`, `chi_phi_doi_ngoai`, `ty_le_doi_ngoai` và dòng giá vốn, lợi nhuận, biên của thông tin nguồn (dòng có `restricted: 'cost'`; hồ sơ cũ nhận biết theo nhãn). Che cả người khởi tạo và người duyệt |
| Kho: mọi câu trả lời của API | `InventoryCostRedactionInterceptor` (che theo tên trường) |
| Kho: hồ sơ liên kết (`/v1/linkable/resolve`, dùng cho Workspace) | `withoutCostFields` bỏ dòng giá nhập |
| Mobile | Dựa vào dữ liệu và cờ server trả (`costHidden`, `costVisible`, `canViewQuoteCost`, `canReadCost`, `canWriteCost`), không tự suy quyền |

Báo cáo tuỳ biến `/reports` hiện chỉ có nguồn Nhân sự và Dự án & Công việc nên chưa có giá vốn. Khi thêm nguồn Bán hàng hoặc Kho, nguồn
đó phải tự lọc trường giá vốn theo hai quyền xem ở bảng trên.

## Sửa giá nhập, giá vốn (Kho)

`inventory.manage` (sửa danh mục) sửa được vật tư, thiết bị; `inventory.material.write` chỉ tạo, nhập Excel và sửa mã vật tư. Đổi `purchasePrice` (giá nhập) cần thêm `inventory.cost.write`, đã nằm trong
`inventory.manage` nên vai trò đang có không mất quyền. Người sửa được danh mục nhưng không có `inventory.cost.write`:

- sửa các trường khác bình thường;
- cố đặt hoặc đổi giá nhập thì bị chặn (403, mã `FORBIDDEN`: "Bạn không có quyền sửa giá nhập, giá vốn");
- gửi lại đúng giá đang lưu hoặc không gửi giá thì không tính là đổi;
- nhập hàng loạt: dòng có giá nhập bị báo lỗi theo dòng, dòng không có giá vẫn tạo được.

Ô giá nhập trên form vật tư: ẩn với người không có `inventory.cost.read`, khoá với người chỉ xem được giá.

Không gác bằng quyền này: đơn giá trên phiếu nhập kho (`unitCost` của dòng chứng từ). Đó là số thủ kho ghi nhận khi nhận hàng, tính vào giá vốn bình
quân; giữ cho `inventory.transaction.write`.
