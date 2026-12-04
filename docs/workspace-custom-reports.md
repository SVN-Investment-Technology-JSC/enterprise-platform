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

- `savina-du-an` — **Báo cáo Savina**: hiện là khung mẫu (dự án trong phạm vi, tiến độ, việc quá hạn) để chạy thử đường đi cấu hình → server → giao diện → Excel. Nội dung thật sẽ chốt theo yêu cầu của Savina rồi thay vào `run`.
