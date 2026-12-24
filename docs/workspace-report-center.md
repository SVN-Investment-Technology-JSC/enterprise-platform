# Trung tâm báo cáo (Dự án & Công việc → Báo cáo)

Thư viện **12 báo cáo dựng sẵn dùng chung cho mọi tenant**, nhóm theo đối tượng người xem, mỗi báo cáo có form tham số, xem trên màn hình (web, ứng dụng di động) và **xuất Excel, PDF, Word, CSV** từ cùng một nguồn dữ liệu nên số liệu trên màn hình và trong tệp luôn khớp.

Khác "báo cáo riêng theo tenant" (`docs/workspace-custom-reports.md`, mỗi công ty một bộ viết bằng code, giữ nguyên): Trung tâm báo cáo không cần cấp riêng cho tenant nào, tenant chỉ **bật/tắt và giới hạn người xem** trong Cài đặt → Trung tâm báo cáo. Báo cáo chuẩn (màn tổng quan cũ) và báo cáo Savina không đổi hành vi; màn Báo cáo giờ có thêm tab "Trung tâm báo cáo" (mặc định mở tab này).

Hợp đồng kiểu dữ liệu: `packages/contracts/workspace/src/lib/report-center.ts`. Mã server: `packages/modules/workspace/src/lib/application/report-center/`, bộ xuất tệp: `.../infrastructure/report-export/`.

## Thư viện báo cáo

| Khoá | Báo cáo | Nhóm | Tham số | Có số tiền |
|---|---|---|---|---|
| `my-tasks` | Công việc của tôi | Nhân viên | kỳ (theo hạn), dự án, trạng thái việc | không |
| `my-progress-log` | Nhật ký báo cáo tiến độ cá nhân | Nhân viên | kỳ, dự án | không |
| `my-workload` | Khối lượng công việc cá nhân | Nhân viên | (không) | không |
| `project-detail` | Báo cáo chi tiết một dự án | Quản lý | **dự án (bắt buộc)** | có |
| `member-progress` | Tiến độ công việc theo thành viên | Quản lý | kỳ, dự án, phòng ban, người, trạng thái việc | không |
| `overdue-upcoming` | Công việc quá hạn và sắp đến hạn | Quản lý | kỳ (đến ngày = mốc "sắp đến hạn"), dự án, người, trạng thái việc | không |
| `by-department` | Báo cáo dự án theo phòng ban | Quản lý | phòng ban, trạng thái dự án, phân loại | có |
| `budget-cost` | Ngân sách và chi phí dự án | Quản lý | dự án, phòng ban, trạng thái dự án, phân loại | có |
| `portfolio` | Tổng quan danh mục dự án | Lãnh đạo | phòng ban, trạng thái dự án, phân loại, khách hàng | có |
| `project-health` | Sức khoẻ dự án (xanh, vàng, đỏ) | Lãnh đạo | phòng ban, trạng thái dự án, phân loại, khách hàng | có |
| `revenue-collection` | Doanh thu và thu tiền theo kỳ | Lãnh đạo | kỳ, gộp theo tháng/quý/năm, phòng ban, phân loại, khách hàng | có |
| `staffing` | Năng lực và phân bổ nhân sự | Lãnh đạo | phòng ban, trạng thái dự án | không |

Báo cáo chi tiết một dự án gồm: chỉ số chính, thông tin chung (khách hàng, hợp đồng, thời gian, người phụ trách), tiến độ theo giai đoạn, danh sách công việc, sơ đồ Gantt tóm tắt và mốc, việc theo trạng thái, thành viên và khối lượng, việc quá hạn và rủi ro, tài chính dự án (hợp đồng, đã thu, còn phải thu, ngân sách, chi phí thực tế, dự kiến, lãi gộp ước tính, thu chi gần đây), vật tư đã xuất kho cho dự án, hồ sơ quy trình liên quan và trạng thái, hồ sơ liên quan ở module khác, số tài liệu, hoạt động gần đây.

Bảng **Danh sách công việc** có mọi giai đoạn, việc, mốc ở mọi cấp, trừ việc đã huỷ. Màn hình hiện 40 việc đầu, PDF và Word 100 việc đầu, kèm tổng số; Excel và CSV đủ dòng. PDF và Word tự bỏ các cột có `paperOptional` khi bảng không vừa bề ngang trang và ghi tên cột bị bỏ dưới bảng.

## Ai xem được gì

Ba lớp, đều kiểm ở server (ẩn nút ở giao diện không phải là phân quyền):

1. **Nhóm đối tượng** theo vai trò người gọi (mặc định):
   - Nhân viên (`staff`): mọi người dùng module; dữ liệu luôn là của CHÍNH người gọi (tham số `userId` bị bỏ qua).
   - Quản lý (`manager`): người là chủ nhiệm hoặc quản lý ít nhất một dự án (mức `managed`), hoặc quản trị tenant / quản trị dự án / `workspace.report.all` (mức `tenant`).
   - Lãnh đạo (`executive`): quản trị tenant, người giữ `workspace.project.admin`, hoặc người giữ **`workspace.report.all`**.
2. **Cài đặt của tenant** (`workspace_settings`, khoá `report_center`): mỗi báo cáo bật/tắt và chọn người xem `default` (theo nhóm) hoặc `admins` (chỉ quản trị tenant / `workspace.manage`). Quản trị chỉ THU HẸP được người xem. Không có bản ghi nghĩa là mặc định (bật hết, theo nhóm). Báo cáo bị tắt hay ngoài quyền thì server trả 403, kể cả khi gọi thẳng.
3. **Phạm vi dữ liệu**: cùng hàng rào với báo cáo chuẩn (`ReportService.customScope`): quản trị tenant thấy mọi dự án, người giữ `workspace.report.all` thấy mọi dự án, người quản lý thấy dự án mình phụ trách, thành viên thường thấy dự án mình tham gia. Báo cáo bị huỷ không nằm trong phạm vi.

**Số tiền** theo đúng luật tài chính dự án đang có (`FinanceService.listWithContractValue`): tenant chặn `workspace.finance.read` thì không ai (trừ quản trị tenant) thấy tiền; quản trị tenant và quản trị dự án thấy mọi dự án; người khác chỉ thấy dự án mình là chủ nhiệm hoặc quản lý. `workspace.report.all` KHÔNG kéo theo quyền xem tiền. Dự án không được xem tiền: số tiền không rời cơ sở dữ liệu (truy vấn tài chính chỉ chạy cho dự án được xem) và các cột/khối tiền bị bỏ hoặc để trống kèm lưu ý ở đầu báo cáo.

## API (đều qua guard Workspace, tiền tố `/api/workspace`)

| Method và đường dẫn | Mô tả |
|---|---|
| `GET /v1/report-center/catalog` | Danh sách báo cáo người gọi được dùng: `{ items: ReportCenterCatalogItem[], canSeeMoney }`. Mỗi mục: `key`, `name`, `description`, `audience`, `params` (ô tham số báo cáo dùng), `required` (tham số bắt buộc), `hasMoney`, `formats`. |
| `GET /v1/report-center/reports/:key?<tham số>` | **Xem**: trả `ReportDocument` (JSON). |
| `GET /v1/report-center/reports/:key/export?format=xlsx\|pdf\|docx\|csv&<tham số>` | **Xuất**: trả tệp nhị phân, `Content-Disposition: attachment; filename="<TenBaoCao>_<PhamVi>_<yyyyMMdd>.<đuôi>"` (tên chỉ có chữ không dấu, số, `_`, `-`, `.`), `Cache-Control: no-store`. Cùng tham số và cùng kiểm quyền với xem. |
| `GET /v1/report-center/settings` | Cài đặt của tenant: `{ catalog, settings, canEdit }`. |
| `PUT /v1/report-center/settings` | Lưu: `{ settings: [{ key, enabled, viewers: 'default'\|'admins' }] }` (chỉ quản trị tenant hoặc `workspace.manage`). |

Tham số (query string, chuỗi; danh sách cách nhau dấu phẩy; mọi tham số không được báo cáo khai báo đều bị bỏ qua):

| Tham số | Ý nghĩa |
|---|---|
| `from`, `to` | Kỳ, `YYYY-MM-DD` theo múi giờ tenant; tối đa 800 ngày; vắng thì dùng kỳ mặc định của báo cáo (tháng này; doanh thu: năm nay) |
| `projectId` | Một dự án (bắt buộc với `project-detail`) |
| `projectIds` | Nhiều dự án |
| `unitIds` | Phòng ban (id đơn vị trong cây cơ cấu, tự gồm đơn vị con) |
| `userId` | Một người (báo cáo cá nhân bỏ qua tham số này) |
| `statuses` | Trạng thái dự án (`planning,active,on_hold,completed`) |
| `taskStatuses` | Trạng thái công việc (`todo,in_progress,blocked,review,done,cancelled`) |
| `groups` | Phân loại dự án (tên; `__none__` là chưa phân loại) |
| `customerIds` | Khách hàng (id khách hàng của Workspace) |
| `granularity` | `month` (mặc định), `quarter`, `year` (doanh thu và thu tiền) |
| `hide` | Chỉ khi **xuất**: mã các phần, trường bị bỏ khỏi tệp (xem "Chọn nội dung") |

Lỗi: JSON `{ statusCode, code, message }` với `message` tiếng Việt hiện thẳng cho người dùng (400 tham số sai, 403 không được xem, 504 quá 25 giây).

### Dựng màn hình trên ứng dụng di động

Có hai cách, dùng cùng API:
- **Tải tệp** (đơn giản nhất): gọi `export?format=pdf` hoặc `xlsx`, lưu tệp / mở bằng trình xem của máy; tên tệp lấy từ `Content-Disposition`.
- **Vẽ native từ `ReportDocument`**: tài liệu gồm `title`, `subtitle`, `header` (công ty, kỳ, phạm vi, bộ lọc, người xuất, giờ xuất), `notices` (lưu ý đầu báo cáo, hiện đầu trang), `orientation` và `blocks` theo thứ tự hiển thị. Số là SỐ THÔ (tiền: đồng; phần trăm: 0 đến 100; ngày `YYYY-MM-DD`; giờ ISO), mỗi nơi tự định dạng theo `format` của cột (`#.##0`, `dd/MM/yyyy`). Các khối: `kpis` (`items[].value`, `format`, `tone`, `hint`), `facts` (nhãn: giá trị), `table` (`columns`, `rows`, `totals`, ô có thể là `{ v, tone }` với `tone` là `good|warn|bad|info|muted|default`), `chart` (`kind`: `bar|hbar|stacked|pie|line`, `labels`, `series[].values`, `pointTones`), `gantt` (`rows[]` có `kind: phase|task|milestone`, `start`, `end`, `percent`, `tone`; kèm `start`, `end`, `today` của trục), `text`.

## Xuất tệp

- **Excel** (`exceljs`): sheet "Tổng quan" có tên công ty, tên báo cáo, kỳ, phạm vi, người xuất, ngày giờ xuất, thẻ chỉ số, thông tin chung, biểu đồ dạng bảng kèm thanh dữ liệu, các bảng ngắn; mỗi bảng dài (trên 14 dòng hoặc trên 8 cột) có sheet riêng, mục lục có liên kết. Đầu bảng có màu, viền, chữ trái số phải, tiền `#,##0`, phần trăm, ngày `dd/mm/yyyy`, ô trạng thái tô xanh/vàng/đỏ, đóng băng hàng tiêu đề, bộ lọc tự động, dòng tổng bằng công thức `SUBTOTAL(109)` (chỉ khi đúng là tổng các dòng, số khác giữ tĩnh), in A4 vừa chiều ngang, lặp tiêu đề mỗi trang, chân trang số trang. Số là số thật, văn bản bắt đầu bằng `=` vẫn là chữ.
- **PDF A4** (`pdfkit`, thuần JavaScript, KHÔNG cần trình duyệt không giao diện): đầu trang có biểu tượng chữ cái đầu và tên công ty, dải tiêu đề, thẻ chỉ số, thông tin chung, bảng sọc dòng với đầu bảng lặp khi sang trang và dòng tổng, biểu đồ vector (cột, cột chồng, ngang, tròn, đường), Gantt tóm tắt có vạch hôm nay, chân trang người xuất, giờ xuất, số trang. Font **Noto Sans** (SIL OFL 1.1) đã cắt gọn (Latin và tiếng Việt, 2 x 56 KB) nhúng sẵn trong `noto-sans.generated.ts` nên chữ có dấu không bao giờ vỡ.
- **Word** (`docx`): khổ A4, đầu và chân trang, chỉ số, thông tin chung, bảng lặp hàng tiêu đề, màu trạng thái như PDF. Biểu đồ và Gantt in dạng bảng số liệu như Excel. Chữ dùng font Arial có sẵn trên máy người đọc.
- **CSV**: chỉ các bảng, UTF-8 có BOM, ngăn cách `;` (Excel tiếng Việt), tiền là số thô, ngày `dd/MM/yyyy`, chặn công thức.

### Chọn nội dung

Nút **Chọn nội dung** ở mỗi báo cáo cho bỏ bớt từng phần (chỉ số, thông tin chung, biểu đồ, Gantt, từng bảng) hoặc từng trường (thẻ chỉ số, dòng thông tin, cột bảng). Lựa chọn áp dụng cho bản xem trước, bản in, Excel, PDF, Word và CSV, nhớ theo từng báo cáo trong trình duyệt.

Mã phần và trường do `reportSections` (`packages/contracts/workspace/src/lib/report-fields.ts`) sinh từ loại khối, tiêu đề và khoá cột, dùng chung cho web và server. Đổi tiêu đề khối thì lựa chọn cũ của phần đó mất hiệu lực và phần đó hiện lại. Việc bỏ trường chỉ để gọn tệp, không thay cho phân quyền: phần không được xem đã bị server loại từ trước. API xem luôn trả đủ nội dung được phép; `hide` bỏ hết nội dung thì server trả 400.

## Dữ liệu từ module khác

Workspace không ghi chéo schema. Hai phần đọc qua API công khai của module kia, **dưới danh nghĩa người xem** (chuyển tiếp access token), chỉ khi báo cáo cần:
- **Thu chi dự án** (Tài chính, `GET {FINANCE_API_URL}/v1/projects/:id/vouchers`): số đã thu và còn phải thu, thu chi gần đây. Tối đa 60 dự án, 6 lượt song song, 5 giây mỗi lượt.
- **Vật tư xuất kho** (Kho, `GET {INVENTORY_API_URL}/v1/stock-documents?docType=ISSUE_PROJECT&sourceType=project`): lọc theo dự án phía Workspace, tối đa 1.000 chứng từ.

Module đó chưa bật, người xem không có quyền hoặc không trả lời kịp thì báo cáo vẫn ra, thiếu phần đó và có lưu ý ở đầu báo cáo (khác nhau giữa "chưa bật hoặc chưa trả lời" và "không có quyền"). Hai biến môi trường này đã có sẵn ở `workspace-api` (compose), không cần cấu hình thêm; không có migration.

## Số liệu và cách đánh giá

- Cùng định nghĩa với báo cáo chuẩn: việc "đóng" là `done` hoặc `cancelled`; "quá hạn" là việc chưa đóng có `planned_end` trước hôm nay (theo múi giờ tenant); đếm cả giai đoạn, việc, mốc.
- Tiến độ dự án lấy `progress_percent` của dự án (đã tính sẵn như màn Dự án); **tiến độ kế hoạch** = tỷ lệ thời gian đã trôi giữa ngày bắt đầu và kết thúc.
- **Sức khoẻ dự án**: đỏ khi dự án đang chạy quá ngày kết thúc, chậm kế hoạch từ 25 điểm, từ 30% việc mở (tối thiểu 3 việc) quá hạn, hoặc chi phí dự kiến vượt ngân sách trên 10%; vàng khi chậm từ 10 điểm, có việc quá hạn hoặc vướng mắc, hoặc đã chi từ 90% ngân sách; còn lại xanh. Dự án hoàn thành luôn xanh; lập kế hoạch hoặc huỷ không đánh giá. Ngưỡng nằm ở `report-metrics.ts` (`healthOf`) và được in trong chính báo cáo.
- Chi phí thực tế = tổng chi đã ghi trên công việc của dự án (gồm phiếu chi đã duyệt từ Tài chính); chi phí dự kiến, lãi gộp ước tính theo `finance.rules.ts` như tab Tài chính của dự án. Đã thu = phiếu thu đã ghi sổ hạch toán cho dự án.
- Mức tải nhân sự = giờ ước tính còn lại chia 40 giờ mỗi tuần.

## Thêm một báo cáo mới

1. Thêm khoá vào `REPORT_CENTER_KEYS` (contracts) và mục trong `report-catalog.ts`.
2. Viết hàm dựng `(ctx: ReportContext) => ReportDocument` (xem `builders-*.ts`, dùng `documentOf`), đăng ký trong `REPORT_BUILDERS` và khai báo dữ liệu cần nạp trong `NEEDS` của `report-center.service.ts`.
3. Thiếu truy vấn thì thêm hàm **chỉ đọc** vào `ReportCenterStore` (cổng) và `PostgresReportCenterStore`, luôn lọc theo `projectIds` đã qua hàng rào phạm vi.
4. Viết test với `fixtureContext` (dữ liệu giả lập, `report-center.fixtures.ts`); giao diện và bản xuất không phải sửa.

## Kiểm thử và tệp mẫu

- Logic: `report-metrics.spec.ts`, `report-builders.spec.ts`, `report-center.service.spec.ts`; xuất tệp: `report-export.spec.ts` (đọc lại workbook, kiểm PDF có font nhúng và bảng ánh xạ ký tự tiếng Việt, đọc chữ bằng `pdftotext` nếu máy có); SQL thật: `postgres-report-center.integration.spec.ts` (chạy khi có `WORKSPACE_TEST_ADMIN_URL`, PostgreSQL cục bộ dùng một lần).
- Jest của `module-workspace` đổi `transformIgnorePatterns` để chuyển `fontkit` (chỉ có bản ESM, do `pdfkit` kéo theo) sang CommonJS; chạy thật trên Node 24 thì `pdfkit` nạp bình thường.

## Xuất tệp Báo cáo chuẩn và báo cáo riêng

Tab **Báo cáo chuẩn** và báo cáo riêng theo tenant (`docs/workspace-custom-reports.md`) dùng chung bộ dựng tệp, quyền `workspace.report.export` và nhật ký `report.export` với Trung tâm báo cáo (`exportReportFile`). `ReportFileService` đổi số liệu của chúng sang `ReportDocument`.

| API | Việc |
|---|---|
| `GET /v1/report-files/standard/sections` | Các phần, trường để chọn; tham số như `GET /v1/reports` |
| `GET /v1/report-files/standard/export` | Tệp báo cáo chuẩn; thêm `format` và `hide` |
| `GET /v1/report-files/custom/:key/export` | Tệp báo cáo riêng; tham số như `GET /v1/custom-reports/:key`, thêm `format` và `hide` |

- PDF, Word: mỗi bảng tối đa 100 dòng, ô chữ quá dài bị rút gọn, có ghi chú. Excel, CSV: đủ dòng, mỗi danh sách việc tối đa 5.000.
- Báo cáo chuẩn: Chọn nội dung chỉ áp cho tệp. Báo cáo riêng: áp cho cả màn hình và tệp.
- Nút Xuất Excel của báo cáo riêng dựng tệp ở trình duyệt để giữ đúng form mẫu của công ty, nên không qua kiểm quyền và nhật ký ở server; web chỉ ẩn nút khi thiếu quyền.
