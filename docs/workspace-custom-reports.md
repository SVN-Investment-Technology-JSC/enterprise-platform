# Báo cáo riêng theo tenant (Dự án & Công việc → Báo cáo)

> Bộ báo cáo dựng sẵn dùng chung cho mọi tenant (12 báo cáo theo đối tượng, xuất Excel, PDF, Word, CSV) nằm ở **Trung tâm báo cáo**: xem `docs/workspace-report-center.md`. Tài liệu này chỉ nói về báo cáo RIÊNG của từng công ty.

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
- **Quyền xem và xuất toàn bộ dự án (`workspace.report.all`, nhóm Dự án & Công việc):** cấp đích danh trong Phân quyền cho người cần xuất báo cáo riêng của mọi dự án mà không phải là quản trị tenant hay thành viên từng dự án. Chỉ mở rộng phạm vi ĐỌC của **báo cáo riêng** (không đổi báo cáo chuẩn, không cho xem hay sửa dự án ở nơi khác); kéo theo `workspace.read`. `workspace.manage` **không** tự có quyền này. Người đã được bật báo cáo (đối tượng xem) mà không có quyền vẫn chỉ thấy phần trong vai của mình.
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

**Logic: gốc là TẬP DỰ ÁN, tin nhắn chỉ được chọn theo ngày nhắn.**
- **Dự án:** toàn bộ dự án từ trước đến giờ trong phạm vi người xem, lọc theo **trạng thái dự án (mặc định "đang chạy")**, phân loại dự án, dự án cụ thể, và (tuỳ chọn) **kỳ thực hiện của dự án**.
- **Tin nhắn:** với mỗi dự án, lấy các tin của kênh **"Chung của dự án"** có **ngày nhắn nằm trong kỳ**. Mỗi tin là một dòng kèm thông tin dự án. "Nhân viên báo cáo" là người nhắn, "Ngày báo cáo" là ngày giờ nhắn (múi giờ tenant). Xếp theo mã dự án rồi giờ nhắn. Không lấy kênh trao đổi của từng công việc, không lấy tin đã xoá.
- **Dự án không có tin trong kỳ vẫn hiện**, một dòng, ô nội dung để trống (thấy ngay dự án chưa báo cáo). Số liệu phụ trên màn hình đếm: số dự án, dự án có/chưa báo cáo trong kỳ, số tin, số nhân viên.
- **Lọc theo nhân viên** (người nhắn) thì chỉ lấy tin của người đó và **chỉ dự án có tin của họ** (không còn dòng trống).

**Hai thanh kỳ, hai nghĩa khác nhau:**
1. **Ngày nhắn tin báo cáo** (thanh chính; mặc định "Tháng này"): chỉ chọn TIN. Tham số `from`/`to`.
2. **Dự án thực hiện trong kỳ** (mặc định "Tất cả" = toàn bộ dự án từ trước đến giờ): chọn DỰ ÁN có thời gian thực hiện [bắt đầu, kết thúc] **giao** với khoảng chọn; dự án thiếu ngày bắt đầu hay kết thúc coi như mở về phía đó. Tham số `projectFrom`/`projectTo` (`YYYY-MM-DD`).

Các ô lọc khác: dự án, phân loại dự án (`project_type`, cùng đường lọc "nhóm dự án" của báo cáo chuẩn), trạng thái dự án (chọn sẵn "đang chạy", xoá chọn để lấy mọi trạng thái), nhân viên báo cáo, và hộp tick **"Mỗi dự án chỉ lấy báo cáo mới nhất trong kỳ"** (ra đúng dạng một dòng một dự án như file mẫu).

- **Phạm vi:** quản trị tenant, người giữ quyền **`workspace.report.all`** (xem mục dưới) hoặc `workspace.project.admin` thấy và xuất **toàn bộ dự án**; người quản lý/chủ nhiệm thấy dự án mình phụ trách; thành viên thường chỉ thấy tin của chính mình trong dự án mình tham gia. Dòng đầu của phần điều kiện (cũng nằm trong tệp Excel) ghi rõ "Phạm vi: …" để biết tệp là toàn bộ hay một phần. Báo cáo này **lấy cả dự án đã huỷ** (chọn trạng thái Hủy để xem), báo cáo chuẩn thì không.
- **Giá trị hợp đồng theo quyền tài chính** (cùng luật danh sách dự án): quản trị tenant / quản trị dự án thấy mọi dự án; người khác chỉ thấy giá trị của dự án mình là chủ nhiệm hoặc quản lý, dự án khác để trống; tenant chặn `workspace.finance.read` thì không thấy. Không thấy giá trị dự án nào trong bảng thì **bỏ hẳn cột** (trên màn hình lẫn Excel). `workspace.report.all` không kéo theo quyền xem tiền.
- **Tên người, phòng ban:** người tạo / nhân viên báo cáo lấy tên từ danh bạ (kể cả người đã nghỉ); "Phòng ban phụ trách" là đơn vị gắn với dự án (`org_unit_id`), để trống nếu dự án chưa gắn. Tên trạng thái theo cài đặt "Trạng thái và ưu tiên" của tenant.
- **Chọn nội dung:** nút **"Chọn nội dung"** trên thanh công cụ (mọi báo cáo riêng đều có) bật, tắt từng phần và từng cột, dùng chung hộp chọn với Trung tâm báo cáo. Phần đã bỏ biến mất khỏi màn hình **và** mọi tệp xuất. Lựa chọn nhớ theo trình duyệt của từng người, riêng từng báo cáo (`localStorage`); lựa chọn của nút "Cột hiển thị" trước đây được tự chuyển sang.
- **PDF, Word:** server dựng qua `GET /v1/report-files/custom/:key/export` (`docs/workspace-report-center.md`), cần quyền `workspace.report.export`, có ghi nhật ký. Mỗi bảng tối đa 100 dòng, nội dung quá dài được rút gọn.
- **Excel:** đúng một bảng như form mẫu (số liệu phụ trên màn hình không vào tệp). Giá trị hợp đồng là **số thật** định dạng `#,##0`; cột tên dự án, nội dung, phòng ban xuống dòng trong ô, nội dung giữ cả dấu xuống dòng của tin nhắn. Tối đa **5.000 dòng** mỗi lần; nhiều hơn thì cắt và báo thu hẹp bộ lọc.
- **Chưa làm:** tin nhắn trả lời (reply) được tính như tin thường; không có cột "Dòng tiền".
