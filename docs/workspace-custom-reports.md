# Báo cáo riêng theo tenant (Dự án & Công việc → Báo cáo)

Mỗi công ty có báo cáo dự án khác nhau. Thay vì cài cứng "nếu là công ty X", khung này tách ba việc, mỗi việc một người quyết:

| Lớp | Ai quyết | Ở đâu |
|---|---|---|
| **Được cấp** (`available`) | Bên vận hành | Cài đặt tenant `custom_reports.available` (SQL bên dưới) |
| **Bật / tắt, ai xem** | Quản trị tenant | Dự án & Công việc → Cài đặt → **Báo cáo riêng** |
| **Nội dung báo cáo** | Lập trình | Một "nhà cung cấp" (provider) ở server |

Tenant chưa được cấp báo cáo nào thì thấy đúng màn Báo cáo chuẩn như trước (không có dải chọn) và mục Cài đặt chỉ ghi "chưa có báo cáo riêng". Tên báo cáo của công ty này **không lộ** sang công ty khác: danh mục trong Cài đặt chỉ liệt kê phần được cấp.

## Cách hoạt động

- Cài đặt nằm trong `workspace_settings` (khoá `custom_reports`), dạng
  `{ "available": ["savina-du-an"], "reports": [{ "key": "savina-du-an", "enabled": true, "audience": "everyone" }] }`.
  `audience`: `everyone` (mọi người dùng module, mỗi người chỉ thấy dữ liệu trong phạm vi của mình) hoặc `admins` (quản trị tenant hoặc người giữ `workspace.manage`).
- API (đều qua guard Workspace): `GET v1/custom-reports` (danh sách báo cáo người gọi được xem), `GET v1/custom-reports/:key?from&to&projectIds&userId` (chạy báo cáo), `GET/PUT v1/custom-report-settings`.
- Server kiểm: báo cáo phải nằm trong `available`, đã bật, và người gọi thuộc đối tượng xem; không thì báo "không có hoặc chưa được bật" (không chỉ ẩn trên giao diện). Quản trị tenant **không tự cấp thêm** báo cáo được (lưu cài đặt giữ nguyên `available`).
- **Phạm vi dữ liệu** là cùng hàng rào với báo cáo chuẩn: `ReportService.customScope` trả `projectIds` mà người gọi được xem (đã dịch theo vai, dự án đích danh, nhóm, nhãn). Provider chỉ truy vấn trong tập này, không tự mở rộng.
- Provider **chỉ đọc**, trả một **tài liệu dạng khối** (`CustomReportDocument` trong `contracts-workspace/custom-reports.ts`): `kpis`, `table`, `bars`, `text`. Giao diện vẽ mọi khối bằng `CustomReportBlockView` và xuất Excel từ chính tài liệu (`custom-report-export.ts`) — thêm báo cáo mới **không phải viết lại giao diện**.

## Thêm một báo cáo mới cho một công ty

1. Viết provider ở `packages/modules/workspace/src/lib/application/custom-reports/<ten>.report.ts` (xem `savina-du-an.report.ts`):
   `key` ổn định, `name`, `description`, và `run(context, params)` trả `CustomReportDocument`. Cần số liệu chưa có thì thêm hàm **chỉ đọc** vào `WorkspaceStore.report` (kèm kiểm thử), đừng truy vấn ngoài `projectIds` của context.
2. Đăng ký trong `custom-reports/registry.ts`.
3. Viết test cho provider (xem `custom-report.service.spec.ts`).
4. Triển khai, rồi **cấp cho tenant** (bên dưới). Quản trị tenant bật trong Cài đặt.

## Cấp báo cáo cho một tenant (bên vận hành)

Chạy trên DB của tenant đó. Câu lệnh giữ nguyên phần `reports` đã có (nếu quản trị đã chỉnh) và chỉ thêm khoá vào `available`; chưa có dòng thì tạo mới, bật sẵn cho mọi người:

```sql
INSERT INTO workspace_schema.workspace_settings (key, value, updated_at)
VALUES (
  'custom_reports',
  '{"available":["savina-du-an"],"reports":[{"key":"savina-du-an","enabled":true,"audience":"everyone"}]}'::jsonb,
  now()
)
ON CONFLICT (key) DO UPDATE
  SET value = jsonb_set(
        workspace_schema.workspace_settings.value,
        '{available}',
        (SELECT to_jsonb(array_agg(DISTINCT k)) FROM jsonb_array_elements_text(
           COALESCE(workspace_schema.workspace_settings.value->'available', '[]'::jsonb) || '["savina-du-an"]'::jsonb) AS k)
      ),
      updated_at = now();
```

Thu hồi: bỏ khoá khỏi `available` (báo cáo biến mất ngay, cài đặt bật/tắt của tenant vẫn được giữ).

## Báo cáo hiện có

### `savina-du-an` — Báo cáo Savina

Form theo bảng báo cáo mẫu của Savina (xuất từ 1Office): cột **Tên dự án, Mã dự án, Trạng thái, Người tạo, Phân loại dự án, Giá trị hợp đồng, Nhân viên báo cáo, Ngày báo cáo, Nội dung báo cáo, Phòng ban phụ trách** (bỏ "Dòng tiền", thêm "Giá trị hợp đồng").

- **Nguồn:** các tin nhắn trong kênh **"Chung của dự án"** (không lấy kênh trao đổi của từng công việc, không lấy tin đã xoá). **Mỗi tin nhắn là một dòng**, kèm thông tin dự án; "Nhân viên báo cáo" là người nhắn, "Ngày báo cáo" là ngày giờ nhắn (múi giờ tenant). Xếp theo mã dự án rồi giờ nhắn.
- **Bộ lọc:** kỳ (theo **ngày nhắn**; mặc định "Tháng này"), dự án, phân loại dự án (`project_type`), trạng thái dự án, nhân viên báo cáo (người nhắn), và hộp tick **"Mỗi dự án chỉ lấy báo cáo mới nhất trong kỳ"** (ra đúng dạng một dòng một dự án như file mẫu). Lọc theo phân loại dùng đúng đường lọc "nhóm dự án" của báo cáo chuẩn.
- **Phạm vi:** quản trị tenant thấy mọi dự án; người quản lý/chủ nhiệm thấy dự án mình phụ trách; thành viên thường chỉ thấy tin của chính mình trong dự án mình tham gia. Báo cáo này **lấy cả dự án đã huỷ** (form mẫu có trạng thái "Hủy"), báo cáo chuẩn thì không.
- **Tên người, phòng ban:** người tạo / nhân viên báo cáo lấy tên từ danh bạ (kể cả người đã nghỉ); "Phòng ban phụ trách" là đơn vị gắn với dự án (`org_unit_id`), để trống nếu dự án chưa gắn. Tên trạng thái theo cài đặt "Trạng thái và ưu tiên" của tenant.
- **Excel:** đúng một bảng như form mẫu (các số liệu phụ trên màn hình không vào tệp). Giá trị hợp đồng là **số thật** định dạng `#,##0`; cột tên dự án, nội dung, phòng ban xuống dòng trong ô, nội dung giữ cả dấu xuống dòng của tin nhắn. Tối đa **5.000 dòng** mỗi lần; nhiều hơn thì cắt và báo thu hẹp bộ lọc.
- **Chưa làm:** tin nhắn trả lời (reply) được tính như tin thường; không có cột "Dòng tiền".
