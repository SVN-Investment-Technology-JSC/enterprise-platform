# Báo cáo tuỳ biến

Ứng dụng lõi **Báo cáo** (`/reports`, như Lịch biểu: không có dịch vụ riêng, không cần bật theo gói). Người dùng tự dựng
báo cáo từ nguồn dữ liệu của các phân hệ: chọn cột, lọc, nhóm, tổng hợp, hiển thị dạng thẻ số, bảng, biểu đồ cột hoặc tròn.

## Nguyên tắc an toàn

- Báo cáo chỉ lưu **cách lấy** dữ liệu (`core_schema.reports`, migration core 0052). Số liệu do phân hệ gốc tính lại mỗi
  lần xem, **bằng phiên của người xem** (trình duyệt gọi thẳng `/api/<phân hệ>/v1/report-sources/:key/query`). Chia sẻ báo
  cáo không chia sẻ dữ liệu: mỗi người chỉ thấy phần mình được xem ở phân hệ gốc (toàn công ty, theo nhánh, hoặc của mình).
- Truy vấn dựng từ danh mục trường khai báo sẵn ở phân hệ (`contracts-report/engine`), giá trị luôn là tham số, tối đa
  5.000 dòng mỗi khối. Trường cần quyền (`requires`) bị khoá với người không có quyền. Không có nguồn Lương ở đợt này.

## Quyền (nhóm "Báo cáo")

| Khoá | Ý nghĩa |
|---|---|
| `report.access` | Vào Báo cáo, xem báo cáo của mình, được chia sẻ và mẫu hệ thống |
| `report.create` | Tạo; sửa, xoá báo cáo của mình (sửa báo cáo được chia sẻ quyền sửa) |
| `report.share` | Chia sẻ cho người, đơn vị (gồm đơn vị con), vai trò |
| `report.export` | Xuất Excel |
| `report.manage` | Mọi việc trên mọi báo cáo (không gồm nguồn dữ liệu) |
| `report.source.hrm`, `report.source.workspace` | Dùng nguồn của phân hệ (các khoá tài chính, kho, CRM, bảo trì để sẵn cho đợt sau) |

## Nguồn hiện có

- Nhân sự (`/api/hrm/v1/report-sources`): Nhân sự, Vắng mặt và công tác (gộp nghỉ phép, công tác, vắng mặt), Đơn công
  tác, Đơn nghỉ phép, Đơn tăng ca, Đơn vắng mặt, Chấm công theo ngày.
- Dự án & Công việc (`/api/workspace/v1/report-sources`): Dự án, Công việc (tên người, đơn vị tra từ danh bạ).

Thêm nguồn: khai báo `ReportSourceDefinition` ở phân hệ (xem `hrm-report-sources.ts`), thêm route `report-sources` theo
mẫu `HrmReportSourcesController`, tính phạm vi theo đúng luật của màn gốc, thêm phân hệ vào `REPORT_SOURCE_MODULES`.

## Mẫu hệ thống

Trong mã (`report-templates.ts`), ai vào Báo cáo cũng thấy, nhân bản để chỉnh: Vắng mặt và công tác (hôm nay), Công tác
theo nhân viên, Giờ tăng ca theo đơn vị, Tiến độ dự án.
