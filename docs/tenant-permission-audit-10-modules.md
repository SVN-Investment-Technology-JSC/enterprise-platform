# Báo cáo Rà soát Toàn bộ Chức năng & Phân quyền 10 Phân hệ ERP

> **Phạm vi rà soát.** Kiểm kê menu, màn hình, nút và dữ liệu của 10 phân hệ ERP. Danh mục hiện hành được đối chiếu với [mã nguồn quyền](../packages/contracts/identity/src/lib/tenant-authorization.ts) trên nhánh fix/authorization-ui-usability (HEAD 33fd5d01).

---

## Phần A. Tổng quan đối chiếu 10 phân hệ và ghi nhận giao diện

Ghi nhận giao diện đến từ phiên Antigravity ngày 30/11/2026 với tài khoản quản trị tenant. Việc tải được trang chỉ xác nhận màn hình mẫu mở được trong phiên đó. Các quyền ở bảng chi tiết vẫn cần kiểm thử với vai trò giới hạn trước khi triển khai.

### Đối chiếu lại trên hệ thống dev

- Màn **Vai trò & Phân quyền** hiển thị 140 action, 5 Permission và 7 vai trò. Chuyển được sang tab **Permission**, có nút **Tạo permission**. Menu chuyển phân hệ liệt kê đủ 10 route.
- **Quy trình** hiển thị nút **Xuất Excel** và **Tạo đơn / yêu cầu**. **Bảo trì** hiển thị **Tạo lịch bảo trì**, **Ghi nhận sự cố** và cảnh báo đồng bộ phiếu với Quy trình.
- Xác nhận được thanh điều hướng **Kinh doanh** và **Tài chính**. Phần kiểm kê chi tiết của các phân hệ vẫn dựa trên mã nguồn và ghi nhận của phiên Antigravity. Phiên này dùng một tài khoản quản trị tenant để quan sát giao diện, nên chưa xác nhận hành vi với vai trò giới hạn.

### 1. Hiện trạng màn hình Phân quyền (`/authorization`)
- **Trạng thái truy cập:** `http://localhost:8080/authorization` (HTTP 200).
- **Số action tại thời điểm quan sát:** 140, gồm 132 action của 10 phân hệ và 8 action Core.
- **Cấu trúc UI hiện tại:**
  - Nhóm tab `Loại phân quyền`: **Vai trò** / **Permission**; chi tiết vai trò gồm tab **Quyền thao tác** và **Người dùng**.
  - Các nút thao tác chính: `Làm mới`, `Tạo vai trò` / `Tạo permission`, `Chỉnh sửa`, `Xóa`, `Sao chép key`.

### 2. Bảng tổng hợp 10 phân hệ

| STT | Phân hệ (`moduleKey`) | Route trình duyệt | Trạng thái live | Action hiện có | Đề xuất mới | Tách chi tiết | Khoảng trống / Rủi ro phân quyền chính cần xử lý |
|---:|---|---|---|---:|---:|---:|---|
| 1 | [**Nhân sự & Công**](#permission-audit-hrm) (`hrm`) | `/modules/hrm` | Tải thành công (HTTP 200) | 66 | 9 | 12 | Đã rất chi tiết nhưng thiếu phạm vi đơn vị (`.unit`) cho hồ sơ/chấm công/bảng công/phép/đơn/báo cáo; hợp đồng & cho nghỉ việc gộp vào `hrm.employee.manage`; cấu hình đơn mượn ké `hrm.leave.manage`; nút `Xuất Excel` chưa khóa riêng; `attendance-corrections/:id/submit\|cancel` đang đòi `hrm.request.approve`. |
| 2 | [**Quy trình**](#permission-audit-procedure) (`procedure-engine`) | `/modules/procedure` | Tải thành công (HTTP 200) | 5 | 10 | 8 | `procedure.access` mở luôn tab Ma trận RCSI (`#raci`), nút `Xuất Excel`, `Duyệt/Từ chối hàng loạt`, đổi liên kết Workspace, yêu cầu vật tư; `procedure.instance.override` gộp cả xem toàn tenant, hủy, đảo ngược, xóa hồ sơ và xóa quy trình; `procedure.definition.manage` gộp cả cài đặt phân hệ (`#settings`). |
| 3 | [**Bảo trì**](#permission-audit-maintenance) (`maintenance`) | `/modules/maintenance` | Tải thành công (HTTP 200) | 3 | 1 | 14 | Chỉ có 3 key rất thô (`read`, `occurrence.manage`, `manage`): `maintenance.read` mở cả lịch, ma trận, lịch sử; `occurrence.manage` gộp cả báo sự cố, giao việc, hoàn thành, đặt xe công ty, xóa tệp; `manage` gộp cả cấu hình, sửa/xóa lịch và `Đóng tay (override)` phiếu. |
| 4 | [**Kho & Tài sản**](#permission-audit-inventory) (`inventory`) | `/modules/inventory` | Tải thành công (HTTP 200) | 7 | 3 | 10 | `inventory.read` hiện lộ giá vốn/giá trị tồn trên báo cáo/chứng từ/vật tư và mở cả Báo cáo kho, Sổ cái, Xuất Excel; `inventory.manage` ôm hết danh mục, xóa vĩnh viễn mã hàng, cây tài sản, lắp/tháo, cấp phát, cài đặt tự duyệt; action hẹp chưa tự imply `inventory.read` trong `TENANT_ACTION_IMPLIES`. |
| 5 | [**Dự án & Công việc**](#permission-audit-workspace) (`workspace`) | `/modules/workspace` | Tải thành công (HTTP 200) | 7 | 6 | 6 | `workspace.project.create` đã khai báo nhưng chưa thực thi ở guard/UI; `workspace.read` mở luôn màn Khách hàng, Hợp đồng, Báo cáo, Tài chính dự án; `workspace.task.write` gộp luôn sửa/xóa khách hàng & hợp đồng, lưu trữ/hủy dự án, ghi chi phí; lỗ hổng guard `DELETE /v1/folders/:id` rơi vào `document.write`. |
| 6 | [**Tài chính**](#permission-audit-finance) (`finance`) | `/modules/finance` | Tải thành công (HTTP 200) | 11 | 10 | 11 | `finance.read` mặc nhiên mở toàn bộ phiếu thu/chi/chuyển tiền, số dư tài khoản và cả Báo cáo tài chính; `*.approve` gộp cả đảo bút toán phiếu đã ghi sổ (`reverse`) và xử lý phiếu nguồn từ Quy trình/CRM; `settings.manage` gộp danh mục với khóa/mở khóa sổ & bật tự duyệt; nút `Xuất Excel` chưa có quyền riêng. |
| 7 | [**Hồ sơ & Tài liệu**](#permission-audit-shared) (`shared`) | `/modules/shared` | Tải thành công (HTTP 200) | 4 | 5 | 7 | `shared.read` mở cả tải file gốc (chưa tách chỉ xem/in preview) và xem Nhật ký truy cập; `shared.document.delete` gộp cả lưu trữ/khôi phục tài liệu; xóa trên Kho NAS (`POST /nas/shares/:share/delete`) chỉ kiểm `document.write`; tài liệu mật toàn kho đòi `shared.manage`; cấu hình lưu trữ/NAS hardcode `isTenantAdmin`. |
| 8 | [**Mạng nội bộ**](#permission-audit-social) (`social`) | `/modules/social` | Tải thành công (HTTP 200) | 4 | 3 | 5 | `SocialAccessGuard` đang hardcode `canRead = true` và `canWrite = true` cho mọi user vào module; `social.manage` gộp quản lý chuyên mục, cài đặt duyệt bài và quyền xem/quản trị **mọi nhóm kể cả nhóm riêng tư** (`isGlobalGroupAdmin`); `social.post.moderate` gộp đăng thông báo/@all, duyệt bài và xử lý báo cáo vi phạm. |
| 9 | [**Kinh doanh**](#permission-audit-crm) (`crm`) | `/modules/crm` | Tải thành công (HTTP 200) | 14 | 7 | 8 | `crm.read.all` (`crmSeesEverything`) đang bị dùng nhầm làm quyền duyệt vượt hạn mức công nợ, duyệt/hủy điều chỉnh công nợ và đóng/hủy đơn đã xuất kho; `crm.quote.cost.read` chưa chặn hết giá vốn ở dashboard/báo cáo/đơn bán/danh mục vật tư; `crm.read` mở luôn công nợ, bảng giá, tài liệu nội bộ. |
| 10 | [**Văn thư**](#permission-audit-correspondence) (`correspondence`) | `/modules/correspondence` | Tải thành công (HTTP 200) | 11 | 3 | 6 | `correspondence.letter.register` gộp quá nhiều (tiếp nhận, giao phòng, sửa, hủy, đôn đốc, thêm nhanh danh mục, thao tác thay phòng ban); xóa công văn đi kèm luôn quyền tiếp nhận/ban hành/lưu trữ; `@mention` trong bình luận mở quyền đọc công văn mật cho người thiếu `confidential`; nút `Xuất Excel` sổ chưa chặn riêng. |
| **Tổng** | **10 phân hệ** | `/modules/*` | **10/10 tải thành công** | **132** *(+8 core = 140)* | **57** | **87** | **Tổng cộng 144 action đề xuất bổ sung hoặc tách chi tiết** |

---

### 3. Ghi nhận trực tiếp giao diện trên trình duyệt (Read-Only)

- **Nhân sự & Công (`/modules/hrm`):** Sidebar gồm 4 nhóm *TỔNG QUAN* (`Bàn làm việc`, `Giám sát chấm công`, `Đơn từ cần xử lý`), *CÁ NHÂN* (`Công của tôi`, `Đơn từ của tôi`, `Hồ sơ và lương`), *QUẢN LÝ* (`Nhân sự`, `Bảng công`, `Phép năm`, `Báo cáo`, `Lịch xe`), *HỆ THỐNG* (`Cấu hình`). Màn chính là dashboard với các nút nhanh (`Đăng ký nghỉ phép`, `Đơn tăng ca`, `Giải trình công`, `Đơn công tác`, `Mở Đơn từ cần xử lý`, `Theo dõi quy trình`).
- **Quy trình (`/modules/procedure`):** Sidebar gồm `Hồ sơ xử lý`, `Ma trận RCSI`, `Cài đặt`. Bảng `Danh sách hồ sơ` có 9 tab trạng thái (`Đang xử lý`, `Duyệt gấp / SLA`, `Đang theo dõi`, `Bạn đã xử lý`, `Hoàn thành`, `Từ chối`, `Đã huỷ`, `Đã huỷ hiệu lực`, `Tất cả`), nút `Xuất Excel`, `Tạo đơn / yêu cầu`, nút chuyển `Giao diện Mới/Cũ`, và các nút xử lý theo dòng (`Mở để xử lý`, `Hoàn tất`, `Duyệt`, `Không duyệt...`).
- **Bảo trì (`/modules/maintenance`):** Sidebar gồm `Tổng quan`, `Ma trận bảo trì`, `Lịch bảo trì`, `Phiếu phát sinh`, `Lịch sử`, `Cài đặt`. Màn chính có 4 tab (`Tất cả`, `Bảo trì định kỳ`, `Sự cố`, `Của tôi`), 5 thẻ KPI, banner đồng bộ Quy trình (`Thử lại X phiếu`), nút `Tạo lịch bảo trì`, `Ghi nhận sự cố`, `Hoàn thành`, và lịch tháng.
- **Kho & Tài sản (`/modules/inventory`):** Sidebar gồm `Tổng quan`, `Kho hàng`, `Cây tài sản`, `Tài sản`, `Báo cáo kho`, `Cài đặt`. Màn chính có 3 tab phiếu (`Chờ duyệt`, `Yêu cầu xuất từ đơn bán`, `Gần đây`), 5 thẻ KPI (gồm `Vật tư lắp đặt`), nút `Lập phiếu nhập/xuất`, `Mở Xuất/nhập kho`, khối `Tồn theo kho`, `Vật tư dưới mức tối thiểu`.
- **Dự án & Công việc (`/modules/workspace`):** Sidebar gồm `Công việc của tôi`, `Công việc khác`, `Dự án`, `Tài liệu`, `Báo cáo`, `Cài đặt`. Màn chính có nút `Nhắc tên` (`Nhắc tên và việc từ module khác`), `Tạo mới`, `Tìm theo`, `Bộ lọc`, thống kê `dự án / việc / việc ngoài dự án`.
- **Tài chính (`/modules/finance`):** Sidebar gồm `Dashboard`, `Phiếu thu`, `Phiếu chi`, `Chuyển tiền`, `Tài khoản`, `Báo cáo`, `Tùy chỉnh`. Màn chính hiển thị 6 thẻ KPI, biểu đồ `Dòng tiền 6 tháng gần nhất`, `Số dư tài khoản`, `Phiếu gần đây`, và 3 nút tạo (`Tạo phiếu thu`, `Tạo phiếu chi`, `Tạo phiếu chuyển tiền`).
- **Hồ sơ & Tài liệu (`/modules/shared`):** Sidebar gồm `Tài liệu công ty`, `Dung lượng`. Màn chính gồm `Cây thư mục` (`Thư mục mới`, `Tải lên`, `Thu gọn tất cả`), bộ lọc loại hồ sơ/trạng thái và bảng tài liệu (`Tên · Đối tác`, `Số hiệu`, `Hiệu lực đến`, `Cập nhật`, `Tệp`).
- **Mạng nội bộ (`/modules/social`):** Điều hướng trái gồm `Trang cá nhân`, `Bảng tin`, `Tường công ty`, `Bài viết chờ duyệt`, `Nhóm, thảo luận`, `Bài viết hẹn giờ`, `Chuyên mục` (`Quản lý chuyên mục`). Màn chính có khối soạn bài (`Đăng bài viết mới`, `Ảnh/Video/File`, `Bình chọn`, `Thông báo`), luồng bài viết và panel `Nhóm của bạn`.
- **Kinh doanh (`/modules/crm`):** Sidebar có bộ chuyển 2 phân khu: **Quản lý khách hàng** (`Khách hàng`, `Lead`, `Hoạt động chăm sóc`) và **Bán hàng** (`Tổng quan`, `Việc cần xử lý`, `Dự án bán hàng`, `Báo giá`, `Hợp đồng`, `Đơn bán`, `Công nợ`, `Bảo hành`, `Báo cáo`), cùng `Cấu hình` và liên kết `Kho hàng`. Màn mặc định hiển thị `Khách hàng` với nút `Đồng bộ` (tạo bảng giá) và `Thêm khách hàng`.
- **Văn thư (`/modules/correspondence`):** Sidebar gồm `Tổng quan`, `Cần tôi xử lý`, `Theo dõi đôn đốc`, `Công văn đến`, `Công văn đi`, `Kho lưu trữ`, `Báo cáo`, `Cấu hình`. Màn chính có 6 thẻ KPI, thống kê `Công văn đến/đi theo bước`, khối `Cần xử lý gấp` và 2 nút `Soạn công văn đi`, `Tiếp nhận công văn đến`.

---

## Thứ tự đề xuất để duyệt

1. **Tách quyền xem khỏi quyền thay đổi dữ liệu.** Kiểm chứng trước các luồng duyệt ngoại lệ hạn mức và điều chỉnh công nợ ở CRM, đảo phiếu đã ghi sổ ở Tài chính, xóa tài liệu và công văn. Xác định ai thực sự cần từng thao tác và quyền nào phải được cấp đích danh.
2. **Bảo vệ dữ liệu theo phạm vi nghiệp vụ.** Duyệt cách cấp quyền đối với hồ sơ nhân sự và lương, giá vốn, công văn mật, tài liệu mật, nhóm riêng tư và chức năng xuất dữ liệu. Với mỗi loại dữ liệu, xác định phạm vi cá nhân, đơn vị, nhóm hoặc toàn tenant theo nhu cầu thực tế.
3. **Tận dụng action đã có trước khi thêm key.** Kiểm tra cách thực thi các quyền hiện hành, ví dụ quyền đọc và đăng bài của Mạng nội bộ. Duyệt hành động mới theo từng nhóm nghiệp vụ. Các thao tác tìm kiếm, lọc, phân trang và điều hướng có thể dùng quyền đọc của màn hình tương ứng nếu không mở thêm dữ liệu.

Với mỗi action được duyệt, chốt người được cấp, phạm vi dữ liệu, điều kiện trạng thái, tác động đến permission và vai trò hiện tại, cùng quyền bao hàm nếu có. Thực thi tại API, trả capability cho giao diện và kiểm thử với người có quyền, người thiếu quyền và người có quyền nhưng nằm ngoài phạm vi dữ liệu. Xem [hướng dẫn phân quyền thao tác](./tenant-module-permissions.md).

## Ưu tiên cho 136 đề xuất sau đợt đầu

Đã loại 8 action có trong danh mục trước đợt này. Bảng dưới đánh giá từng ứng viên dựa trên luồng API, dữ liệu và quyền cũ trong phần chi tiết. Các đề xuất chưa triển khai vẫn cần xác nhận ở mã nguồn trước khi dùng để cấp quyền.

### Cao · đợt đầu (4)

Các quyền có ranh giới rõ và có thể kiểm trực tiếp qua API, không đổi phân công đang lưu.

- **finance** · `finance.books.lock`.
- **social** · `social.group.admin`.
- **crm** · `crm.customer.credit.write`.
- **correspondence** · `correspondence.letter.mention-confidential`.

### Cao · đợt tiếp (46)

Dữ liệu nhạy cảm, xóa, đảo nghiệp vụ và quyền thay đổi cấu hình có ảnh hưởng lớn. Kiểm kê đường gọi và đối chiếu cách chuyển vai trò trước khi bật.

- **hrm** · `hrm.employee.read.unit`, `hrm.employee.deactivate`, `hrm.employee.export`, `hrm.contract.read`, `hrm.contract.manage`, `hrm.attendance.read.unit`, `hrm.attendance.export`, `hrm.timesheet.read.unit`, `hrm.role.manage`, `hrm.payroll.period.manage`, `hrm.payroll.run.cancel`.
- **procedure** · `procedure.definition.delete`, `procedure.instance.read_all`, `procedure.instance.export`, `procedure.instance.reverse`, `procedure.instance.delete`, `procedure.instance.read_sensitive`.
- **maintenance** · `maintenance.schedule.delete`, `maintenance.occurrence.override`, `maintenance.attachment.delete`.
- **inventory** · `inventory.cost.read`, `inventory.material.delete`, `inventory.document.reverse`.
- **workspace** · `workspace.project.delete`, `workspace.work_item.delete`, `workspace.work_item.reverse`, `workspace.finance.read`, `workspace.document.read`.
- **finance** · `finance.receipt.delete`, `finance.payment.delete`, `finance.transfer.delete`, `finance.voucher.source.process`, `finance.voucher.source.take_over`.
- **shared** · `shared.document.download`, `shared.document.confidential`, `shared.folder.share`, `shared.storage.configure`.
- **social** · `social.directory.read`.
- **crm** · `crm.quote.delete`, `crm.order.cancel.returned`, `crm.order.close`, `crm.receivable.read`, `crm.document.internal.read`.
- **correspondence** · `correspondence.letter.revoke`, `correspondence.ledger.export`, `correspondence.delegation.manage`.

#### Tiến độ của 46 đề xuất cao tiếp theo

Đợt xóa, đóng tay và thu hồi triển khai 8 action. Đợt Tài chính và Dự án triển khai thêm 5 action. Đợt xử lý phiếu có nguồn và hủy hiệu lực công việc triển khai thêm 3 action. Đợt Kho triển khai thêm 1 action. Đợt Quy trình triển khai thêm 1 action. Đợt Hồ sơ & Tài liệu triển khai thêm 1 action. Đợt Văn thư triển khai thêm 1 action. Đợt HRM triển khai thêm 2 action. Đợt tải xuống tài liệu triển khai thêm 1 action. Đợt xuất hồ sơ Quy trình triển khai thêm 1 action. Đợt Wave 1 (`correspondence.delegation.manage`, `social.directory.read`, `inventory.cost.read`) triển khai thêm 3 action. Đợt Wave 2 (`shared.document.confidential`, `shared.storage.configure`, `workspace.finance.read`, `workspace.document.read`, `crm.receivable.read`, `crm.document.internal.read`) triển khai thêm 6 action. Đợt Wave 3 (`procedure.instance.read_all`, `procedure.instance.reverse`, `procedure.instance.delete`, `procedure.instance.read_sensitive`) triển khai thêm 4 action. Đợt Wave 4 (`hrm.employee.read.unit`, `hrm.employee.deactivate`, `hrm.employee.export`, `hrm.contract.read`, `hrm.contract.manage`, `hrm.attendance.read.unit`, `hrm.attendance.export`, `hrm.timesheet.read.unit`, `hrm.role.manage`) hoàn tất nốt 9 action ưu tiên cao của HRM. **Đã hoàn thành 46/46 đề xuất cao** (còn 68 trung bình và 18 thấp trong danh sách này).

| Action đã triển khai | Ranh giới kiểm tra |
|---|---|
| `maintenance.schedule.delete` | Xóa lịch chưa sinh phiếu và gỡ kế hoạch khỏi ma trận; cần quyền quản trị Bảo trì. |
| `maintenance.occurrence.override` | Đóng tay phiếu; cần quyền xử lý phiếu và lý do đóng tay. |
| `maintenance.attachment.delete` | Xóa tệp đính kèm; cần quyền xử lý phiếu. |
| `inventory.material.delete` | Xóa vĩnh viễn mã vật tư chưa có liên kết; cần quyền quản trị Kho. |
| `crm.quote.delete` | Xóa báo giá một phiên bản ở trạng thái Nháp hoặc Chờ duyệt. Giữ điều kiện người phụ trách có quyền lập báo giá hoặc quản trị CRM. |
| `crm.order.cancel.returned` | Hủy đơn còn hàng đã xuất và yêu cầu nhập trả, kể cả yêu cầu nhập trả lại sau hủy; cần quyền ghi đơn và phạm vi dữ liệu phù hợp. |
| `crm.order.close` | Đóng đơn bán bằng tay; cần quyền ghi đơn, đúng trạng thái, đúng phạm vi và có lý do. |
| `correspondence.letter.revoke` | Đề nghị thu hồi công văn đã ban hành hoặc hoàn tất; giữ quyền nghiệp vụ theo chiều công văn và thẩm quyền duyệt. |

| Action đợt Tài chính và Dự án | Ranh giới kiểm tra |
|---|---|
| `finance.receipt.delete`, `finance.payment.delete`, `finance.transfer.delete` | Tách theo loại phiếu chưa ghi sổ. Quyền lập hoặc duyệt, quyền theo hồ sơ nguồn và điều kiện trạng thái vẫn áp dụng. |
| `workspace.project.delete` | Huỷ dự án theo vai trò dự án hiện hành và điều kiện dự án ghi được. |
| `workspace.work_item.delete` | **Không còn tác dụng.** Xoá hẳn công việc chỉ xét vai: trong dự án là `work_item.delete` của vai, công việc lẻ là người giao việc. |

| Action đợt xử lý phiếu và hủy hiệu lực | Ranh giới kiểm tra |
|---|---|
| `finance.voucher.source.process` | Sửa, ghi sổ, trả hồ sơ và thử lại đảo phiếu có nguồn. Giữ điều kiện quyền loại phiếu và phân công theo nghiệp vụ. |
| `finance.voucher.source.take_over` | Nhận xử lý thay, cần cả quyền xử lý phiếu nguồn. |
| `workspace.work_item.reverse` | Hủy hiệu lực công việc trong, ngoài dự án và đề nghị hủy hiệu lực đơn dự án. Giữ quyền theo vai trò và điều kiện của module nguồn. |

| Action đợt Kho | Ranh giới kiểm tra |
|---|---|
| `inventory.document.reverse` | Đảo chứng từ kho đã ghi sổ. Cần quyền duyệt chứng từ và giữ điều kiện về người lập chứng từ gốc. |

| Action đợt Quy trình | Ranh giới kiểm tra |
|---|---|
| `procedure.definition.delete` | Cần quyền thiết kế. Bản lưu trữ được xóa mềm, còn bản khác chỉ được xóa khi chưa có hồ sơ tham chiếu. |

| Action đợt Hồ sơ & Tài liệu | Ranh giới kiểm tra |
|---|---|
| `shared.folder.share` | Xem và cập nhật quyền chia sẻ, mở danh bạ chia sẻ. Cần quyền Quản lý trên thư mục hoặc quyền quản trị kho. |

| Action đợt Văn thư | Ranh giới kiểm tra |
|---|---|
| `correspondence.ledger.export` | Xuất Excel sổ đăng ký và sổ theo dõi theo quyền xem và bộ lọc hiện hành. |

| Action đợt Nhân sự & Công | Ranh giới kiểm tra |
|---|---|
| `hrm.payroll.period.manage` | Tạo kỳ lương, sửa hoặc xóa kỳ trống, xem danh sách kỳ công đã khóa chưa có kỳ lương. |
| `hrm.payroll.run.cancel` | Hủy lần tính lương thuộc kỳ chưa chốt, giữ lý do và lịch sử. |

| Action đợt tải xuống tài liệu | Ranh giới kiểm tra |
|---|---|
| `shared.document.download` | Yêu cầu tải tệp trong kho tài liệu công ty và NAS. Giữ quyền xem theo thư mục, tệp và ACL NAS. |

| Action đợt xuất hồ sơ Quy trình | Ranh giới kiểm tra |
|---|---|
| `procedure.instance.export` | Xuất danh sách CSV từ bộ lọc hiện hành. API kiểm lại phạm vi hồ sơ và chỉ trả các cột của tệp xuất. |

### Trung bình (68)

Tách thao tác nghiệp vụ, cấu hình và phạm vi trung gian để giảm cấp thừa. Triển khai theo nhóm chức năng sau khi chốt điều kiện và quyền bao hàm.

- **hrm** · `hrm.leave.read.unit`, `hrm.leave.run`, `hrm.leave.settle`, `hrm.request.read.unit`, `hrm.request.config.manage`, `hrm.report.view.unit`, `hrm.report.export`, `hrm.approval.policy.manage`.
- **procedure** · `procedure.definition.archive`, `procedure.settings.manage`, `procedure.instance.create_behalf`, `procedure.instance.read_unit`, `procedure.instance.bulk_act`, `procedure.instance.cancel`, `procedure.instance.relink_workspace`, `procedure.instance.delegate`, `procedure.subtask.manage`, `procedure.material.request`.
- **maintenance** · `maintenance.schedule.write`, `maintenance.schedule.run`, `maintenance.incident.create`, `maintenance.occurrence.assign`, `maintenance.occurrence.complete`, `maintenance.occurrence.dispatch`, `maintenance.attachment.write`, `maintenance.transport.manage`, `maintenance.settings.manage`.
- **inventory** · `inventory.data.export`, `inventory.catalog.write`, `inventory.asset.write`, `inventory.asset.install`, `inventory.custody.write`, `inventory.document.cancel`, `inventory.settings.manage`.
- **workspace** · `workspace.project.archive`, `workspace.finance.write`, `workspace.customer.read`, `workspace.customer.write`, `workspace.report.export`, `workspace.settings.manage`.
- **finance** · `finance.receipt.read`, `finance.receipt.export`, `finance.payment.read`, `finance.payment.export`, `finance.transfer.read`, `finance.transfer.export`, `finance.account.read`, `finance.account.export`, `finance.report.export`, `finance.approval.manage`, `finance.project.read`.
- **shared** · `shared.document.archive`, `shared.document.lock`, `shared.folder.manage`, `shared.nas.write`.
- **social** · `social.post.announce`, `social.post.approve`, `social.report.moderate`, `social.group.create`, `social.settings.manage`.
- **crm** · `crm.opportunity.stage.manage`, `crm.tender.approve`, `crm.quote.export`, `crm.contract.approve`, `crm.report.export`, `crm.pricing.read`.
- **correspondence** · `correspondence.letter.update`, `correspondence.letter.cancel`.

### Thấp (18)

Danh mục, điều hướng hoặc quyền đọc hỗ trợ. Đối chiếu mức độ trùng với action đang có trước khi thêm mã.

- **hrm** · `hrm.position.read`, `hrm.position.manage`.
- **procedure** · `procedure.definition.read`, `procedure.audit.read`.
- **maintenance** · `maintenance.schedule.read`, `maintenance.occurrence.read`, `maintenance.history.read`.
- **inventory** · `inventory.report.read`, `inventory.serial.write`, `inventory.audit.read`.
- **workspace** · `workspace.report.read`.
- **finance** · `finance.catalog.manage`.
- **shared** · `shared.audit.read`, `shared.storage.read`.
- **social** · `social.topic.manage`.
- **crm** · `crm.warranty.resolve`.
- **correspondence** · `correspondence.letter.remind`, `correspondence.catalog.quick-add`.

## Phần B. Chi tiết từng phân hệ

Cột trạng thái phân biệt action đã khai báo trong danh mục với ứng viên bổ sung hoặc tách. Đã khai báo và đã áp dụng đầy đủ là hai mốc riêng. Các nhận định về UI và API trong phần này là kết quả rà soát nguồn của phiên Antigravity. Chỉ các key và số liệu tổng hợp được đối chiếu toàn bộ khi đưa báo cáo vào repo.

<a id="permission-audit-hrm"></a>

### 1. Nhân sự & Công (`hrm` · prefix `hrm.*` · route `/modules/hrm`)

#### 1. Menu, màn hình & tab

Hệ thống giao diện HRM (`apps/hrm-web`, `packages/features/hrm`) tổ chức điều hướng thành 4 nhóm trên sidebar (`hrm-navigation.ts`) với 12 route chính (`hrmPagePermissions` trong `hrm-permissions.tsx`, lọc menu dùng chung với chặn route trong `hrm-shell.tsx`), một số route phụ và các route cũ chuyển hướng (redirect) về tham số `?view=` của trang gộp tab (`HRM_HUBS` trong `hrm-hub-tabs.ts`). Ngoài ra backend (`GET /v1/capabilities` trong `hrm-capabilities.controller.ts`) được đánh dấu `@HrmPublicRoute()`, chỉ yêu cầu `module.access` (hoặc bất kỳ quyền `hrm.*` được mở rộng thành `hrm.read`), đồng thời tự động chèn `hrm.request.approve` nếu người dùng có `hrm.read` và đang có đơn được giao qua Procedure Engine hoặc có cấp dưới trực tiếp.

| Menu / Route | Màn hình / Tab | Mô tả chức năng | Quyền / Capability hiện kiểm soát |
|---|---|---|---|
| **TỔNG QUAN** · `/modules/hrm` (`/`) | `DashboardScreen` — Bàn làm việc | Tự động chọn giao diện Cá nhân (`MyDashboard`) nếu chỉ có quyền `hrm.self.read` hoặc Tổng hợp nếu có `hrm.dashboard.read` / quyền duyệt / công / lương; gồm khối Chấm công hôm nay, lối tắt cá nhân, phiếu chờ xử lý, tổng quan chấm công & nhân sự hôm nay, kỳ công & kỳ lương gần nhất | Route: `hrm.self.read` \| `hrm.dashboard.read` (cá nhân: `hrm.self.read`; chấm công: `hrm.self.attendance`; tổng quan: `hrm.dashboard.read`; kỳ công: `hrm.timesheet.read`; kỳ lương: `hrm.payroll.read`; phiếu chờ duyệt theo `approvalSourcesFor`) |
| **TỔNG QUAN** · `/modules/hrm/attendance-monitor` | `AttendanceMonitorScreen` — Giám sát chấm công | Theo dõi chấm công theo ngày, lọc theo đơn vị/tìm kiếm, xem chi tiết ca/check-in/check-out/ảnh chứng cứ/vi phạm và xuất Excel | Route: `hrm.attendance.read` \| `hrm.timesheet.read` \| `hrm.request.approve`; phạm vi `ALL` (`hrm.attendance.read` \| `hrm.timesheet.read`) vs `TEAM` (`hrm.request.approve`) |
| **TỔNG QUAN** · `/modules/hrm/approvals` | `ApprovalsScreen` — Đơn từ cần xử lý | Hộp thư duyệt tất cả loại đơn (Nghỉ phép, Làm thêm, Công tác, Giải trình công, Quyết định nhân sự; ẩn `shift_change`, `advance`, `profile_correction` qua `HIDDEN_REQUEST_KINDS`), chi tiết hồ sơ, tiến độ Procedure và ghi chú | Route & UI: `hrm.request.approve` \| `hrm.request.approve.all` \| `hrm.request.read` \| `hrm.request.manage` \| `hrm.advance.read` (API kiểm riêng từng loại qua `approverContext` / `ctx.getContext`) |
| **CÁ NHÂN** · `/modules/hrm/my-work` | `MyTimesheetScreen` (hub tab `timesheet`: Bảng công) | Bảng công cá nhân theo tháng (`GET /v1/timesheet-board`), KPI ngày công, lịch công tháng, chi tiết ngày, dòng thời gian chấm công và đơn từ trong tháng | Route & Tab: `hrm.self.read` |
| **CÁ NHÂN** · `/modules/hrm/my-work?view=leave` | `MyLeaveScreen` (hub tab `leave`: Phép của tôi) | Phép năm của chính mình theo năm (tồn đầu năm, phát sinh, đã dùng, đang chờ duyệt, còn lại, phép bảo lưu và hạn) và quỹ nghỉ bù của mình (số dư, giữ chỗ, các lô theo hạn dùng, sổ giao dịch phân trang) | Route & Tab: `hrm.self.leave`; API `GET /v1/me/leave-balances`, `GET /v1/me/comp-off` chỉ trả dữ liệu của người gọi |
| **CÁ NHÂN** · `/modules/hrm/requests` | `RequestsScreen` — Đơn từ của tôi | Tạo mới/sửa/điều chỉnh/rút đơn cá nhân (Nghỉ phép, OT, Công tác, Giải trình công, cùng loại đơn tùy chỉnh), xem số dư phép/nghỉ bù và lịch sử đơn; hỗ trợ mở modal Tạo đơn hộ | Route: `hrm.self.read`; nút Tạo đơn hộ: `hrm.request.create.behalf` \| `hrm.request.create.behalf.all` \| `hrm.request.manage`; gửi/sửa/rút đơn: `hrm.self.request` |
| **CÁ NHÂN** · `/modules/hrm/profile` (tab `profile`) | `ProfileScreen` — Hồ sơ và lương · Tab `Hồ sơ` | Xem và tự cập nhật thông tin liên hệ/khẩn cấp/thuế-BHXH-ngân hàng cá nhân, xem hợp đồng, tài sản cấp phát, giấy tờ đính kèm, người phụ thuộc và lịch sử công tác | Route & Tab: `hrm.self.read`; sửa hồ sơ / người thân: `hrm.self.profile.write` |
| **CÁ NHÂN** · `/modules/hrm/profile?view=payslips` | `PayslipsScreen` — Hồ sơ và lương · Tab `Phiếu lương` | Danh sách phiếu lương cá nhân đã phát hành và chi tiết các khoản thu nhập, khấu trừ, thực nhận | Route & Tab: `hrm.self.payslip` |
| **QUẢN LÝ** · `/modules/hrm/employees` (tab `employees`) | `EmployeesScreen` — Nhân sự · Tab `Nhân viên` | Danh sách nhân viên toàn tenant, lọc đơn vị/trạng thái/hồ sơ chưa đủ, đồng bộ Core, khởi tạo hàng loạt, tạo mới, sửa hồ sơ, liên kết tài khoản, gán chức danh nhanh, quản lý giấy tờ/người thân/hợp đồng/vật tư | Route & Tab: `hrm.employee.read`; sửa/tạo: `hrm.employee.manage`; nhạy cảm: `hrm.employee.sensitive`; liên kết TK: `hrm.employee.link-account`; vật tư: `hrm.custody.manage`; gán chức danh: `hrm.appointment.manage` + `hrm.appointment.approve` |
| **QUẢN LÝ** · `/modules/hrm/employees?view=decisions` | `PersonnelDecisionsScreen` — Nhân sự · Tab `Quyết định nhân sự` | Danh sách, tạo, sửa, duyệt/áp dụng hoặc hủy quyết định bổ nhiệm, điều chuyển, điều chỉnh lương, miễn nhiệm, kỷ luật, thôi việc | Route & Tab: `hrm.appointment.read`; lập/sửa/hủy: `hrm.appointment.manage`; duyệt/áp dụng: `hrm.appointment.approve` |
| **QUẢN LÝ** · `/modules/hrm/employees?view=dependents` (redirect từ `/dependents`) | Tab `dependents` **không còn tồn tại** trong `HRM_HUBS['/employees']` | Điều hướng cũ `/dependents` chuyển về `/employees?view=dependents`, nhưng `resolveHubTab` rơi về tab `employees`. Backend `HrmDependentController` (`/v1/dependents*`) vẫn tồn tại | Route UI không có tab; backend: `hrm.dependent.read`, `hrm.dependent.manage` |
| **QUẢN LÝ** · `/modules/hrm/timekeeping` (tab `timesheets`) | `TimesheetsScreen` — Bảng công · Tab `Bảng công` | Bảng công tổng hợp theo tháng (`GET /v1/timesheet-board`), lọc bất thường/đơn vị, tính công, sửa công từng ngày, chốt đơn từ, chốt công, mở lại tháng, xuất Excel | Route & Tab: `hrm.timesheet.read`; tính công: `hrm.timesheet.calculate`; chỉnh sửa: `hrm.timesheet.adjust`; khóa/chốt: `hrm.timesheet.lock`; mở lại: `hrm.timesheet.reopen`; xuất CSV/API export: `hrm.timesheet.export` |
| **QUẢN LÝ** · `/modules/hrm/timekeeping?view=data` | `AttendanceDataScreen` — Bảng công · Tab `Dữ liệu chấm công` | Lịch sử các lần vào/ra thực tế, tìm/lọc, xem ảnh & thông tin GPS/IP, nhập file dữ liệu chấm công (CSV/Excel), xuất Excel | Route & Tab: `hrm.attendance.read`; nhập file: `hrm.attendance.import` |
| **QUẢN LÝ** · `/modules/hrm/leave` (tab `balances`) | `LeaveBalancesScreen` — Phép năm · Tab `Quỹ phép năm` | Bảng số dư phép năm toàn tenant theo năm, điều chỉnh quỹ phép, xem lịch sử giao dịch, quản lý tất toán phép khi nghỉ việc | Route & Tab: `hrm.leave.read`; điều chỉnh/tất toán: `hrm.leave.manage` |
| **QUẢN LÝ** · `/modules/hrm/leave?view=comp-off` | `CompOffScreen` — Phép năm · Tab `Quỹ nghỉ bù` | Gồm 3 tab con: Số dư (`CompOffBalancesPanel`), Quy đổi OT cuối tháng (`CompOffConversionPanel`), Phân loại OT & ca đêm (`OvertimeClassifyPanel`) | Route & Tab: `hrm.comp_off.view`; quy đổi: `hrm.comp_off.convert`; điều chỉnh/hết hạn lô: `hrm.comp_off.adjust`; phân loại OT: `hrm.overtime.classify` |
| **QUẢN LÝ** · `/modules/hrm/leave?view=adjustments` | `LeaveAdjustmentHistoryScreen` — Phép năm · Tab `Lịch sử điều chỉnh` | Nhật ký hợp nhất các giao dịch điều chỉnh phép năm (`leave-transactions`) và quỹ nghỉ bù (`comp-off/adjustments`) | Route & Tab: `hrm.leave.read` \| `hrm.comp_off.view` (gọi từng nguồn theo quyền tương ứng) |
| **QUẢN LÝ** · `/modules/hrm/reports` | `ReportsScreen` — Báo cáo (6 tab: `requests`, `leave-usage`, `leave`, `overtime`, `business-trips`, `timesheet`) | Báo cáo tổng hợp đơn từ, nghỉ phép đã sử dụng, chi tiết đơn nghỉ, làm thêm giờ, công tác (5 tab dùng `ServerReportPanel`) và bảng chấm công tháng (`TimesheetReportPanel`) + xuất Excel | Route & 6 tab UI: `hrm.report.view` (riêng tab `timesheet` gọi `/v1/timesheet-board` vốn yêu cầu `hrm.timesheet.read` mới thấy toàn công ty) |
| **QUẢN LÝ** · `/modules/hrm/fleet` | `FleetHubScreen` — Lịch xe (3 tab: `schedule`, `vehicles`, `drivers`) | Xem lịch đặt xe công ty từ đơn công tác (`FleetScheduleScreen`), quản lý danh mục xe (`FleetVehiclesScreen`) và tài xế (`FleetDriversScreen`) | Tab `schedule`: `hrm.fleet.read`; tab `vehicles` & `drivers`: `hrm.fleet.manage` |
| **HỆ THỐNG** · `/modules/hrm/settings` | `SettingsCenter` — Trung tâm cấu hình (Trang tổng quan + 15 tab `?view=`) | Danh mục các nhóm cấu hình, thanh tìm kiếm cài đặt, thanh bên điều hướng | Route: hợp quyền của 15 tab trong `HRM_HUBS['/settings']` |
| `/settings?view=leave` | `LeaveSettingsScreen` — Chính sách phép năm | Cấu hình loại phép, chính sách phép năm & thâm niên, tóm tắt quỹ nghỉ bù (`CompOffFundCard`), chạy tích phép & chuyển phép thủ công | Tab: `hrm.leave.manage` (riêng `CompOffFundCard` đọc từ `hrm.policy.view` \| `hrm.policy.manage`) |
| `/settings?view=overtime-comp` | `OvertimeCompSettingsScreen` — Làm thêm và nghỉ bù | Xem/tạo phiên bản chính sách OT & quy đổi quỹ nghỉ bù | Tab: `hrm.policy.view` \| `hrm.policy.manage`; tạo phiên bản mới: `hrm.policy.manage` |
| `/settings?view=time` | `TimeSettingsScreen` — Chấm công | Bật/tắt kiểm tra GPS, sai số GPS tối đa, danh sách địa điểm GPS/IP áp dụng theo phòng ban | Tab: `hrm.time.configure` |
| `/settings?view=schedules` | `WorkSchedulesScreen` — Phân ca | Lịch phân ca tuần/tháng theo nhân viên/đơn vị, phân ca hàng loạt, mẫu lịch tuần, lịch định kỳ, lịch ngày lễ, ngoại lệ | Tab: `hrm.schedule.read`; phân ca/mẫu lịch: `hrm.schedule.manage`; hàng loạt: `hrm.schedule.bulk`; ngày lễ/ngoại lệ: `hrm.schedule.calendar` |
| `/settings?view=shifts` | `ShiftsScreen` — Danh mục ca | Danh sách, tạo, sửa, bật/ngừng, xóa ca làm việc và khung giờ nghỉ/làm tròn | Tab: `hrm.shift.read` \| `hrm.shift.manage`; thêm/sửa/xóa: `hrm.shift.manage` |
| `/settings?view=standard-work` | `TimesheetStandardScreen` — Công chuẩn | Chính sách ngày công chuẩn mặc định và ghi đè theo từng tháng | Tab: `hrm.time.configure` |
| `/settings?view=auto-attendance` | `AutoAttendanceScreen` — Chấm công tự động | Cấu hình tự động chấm công toàn đơn vị và ngoại lệ chấm công tự động theo từng nhân viên (`AutoAttendanceEmployeesPanel`) | Tab: `hrm.time.configure` |
| `/settings?view=payroll` | `PayrollSettingsScreen` — Lương (6 tab con: `formula`, `employee-params`, `grades`, `profiles`, `trip-allowance`, `sod`) | Công thức lương & OT + chạy thử (`dry-run`), tham số lương theo nhân viên, ngạch/bậc lương, hồ sơ lương, công tác phí, tách nhiệm vụ (SoD) | Tab chính: `hrm.payroll.configure` \| `hrm.salary.read` \| `hrm.salary.manage`; tab con `grades`/`profiles`: `hrm.salary.read`\|`manage`; 4 tab con còn lại: `hrm.payroll.configure` |
| `/settings?view=request-reasons` | `RequestReasonsScreen` — Loại đơn và lý do | Quản lý các loại đơn (Nghỉ phép, OT, Công tác, Giải trình, Tạm ứng) và danh mục loại/lý do bên trong (bao gồm loại đơn tùy chỉnh) | Tab: `hrm.leave.manage` |
| `/settings?view=request-quota` | `RequestQuotaScreen` — Hạn mức đơn | Thiết lập số đơn tối đa mỗi tháng theo từng loại đơn | Tab: `hrm.leave.manage` |
| `/settings?view=request-time-rules` | `RequestTimeRulesScreen` — Quy tắc thời gian đơn | Thiết lập số ngày báo trước, tạo lùi và chuyển người dự phòng | Tab: `hrm.leave.manage` |
| `/settings?view=request-proxy` | `RequestProxyScreen` — Tạo đơn hộ | Cấu hình ai được phép tạo đơn hộ cho ai/đơn vị nào | Tab: `hrm.request.proxy.configure` |
| `/settings?view=approval` | `ApprovalConfigScreen` — Duyệt đơn | Gắn quy trình Procedure hoặc Duyệt trực tiếp cho từng loại đơn, chính sách tự duyệt (`ApprovalPolicyCard`), người duyệt dự phòng cuối (`LastResortApproverCard`) | Tab: `hrm.automation.manage` (nhưng gọi `/approval-policy-settings` vốn yêu cầu `hrm.integration.manage`) |
| `/settings?view=operations` | `OperationsScreen` — Vận hành và tích hợp (3 tab con: `automation`, `workflow`, `audit`) | Lịch chạy tích/chuyển/hết hạn phép tự động, ánh xạ/gắn lại Procedure workflow, nhật ký nghiệp vụ (Audit Trail) | Tab: `hrm.automation.manage` \| `hrm.integration.manage` \| `hrm.audit.read` (mỗi tab con lọc theo từng quyền tương ứng) |
| `/settings?view=permissions` | `HrmPermissionsScreen` — Quyền và vai trò | Xem ma trận vai trò/quyền HRM và kích hoạt đồng bộ vai trò mẫu HRM lên Core Identity | Tab: `hrm.manage` (khởi tạo vai trò gọi Core `/api/auth` yêu cầu `tenant-admin`) |
| Route đặc biệt · `/modules/hrm/assistant/form` | `AssistantFormScreen` | Mở biểu mẫu tạo đơn được nhúng cho trợ lý AI (`assistant`) | Không nằm trong `hrmPagePermissions` (chỉ qua `HrmShell` nếu có quyền truy cập HRM cơ bản); thao tác gửi đơn dùng `hrm.self.request` |
| **Route cũ (Redirect) & Màn hình ẩn** · `/payroll`, `/payroll/advances` | `PayrollScreen`, `AdvancesScreen` (file màn hình còn tồn tại, route redirect về `/timekeeping?view=timesheets`) | Tính/chốt/phát hành/xuất bảng lương (`PayrollScreen`) và giải ngân/thu hồi tạm ứng (`AdvancesScreen`); backend API vẫn đang hoạt động | `PayrollScreen`: `hrm.payroll.*`, `hrm.timesheet.read`; `AdvancesScreen`: `hrm.advance.read`, `hrm.advance.disburse` |
| **Route cũ (Redirect khác)** | `/attendance`, `/calendar`, `/my-timesheet` -> `/my-work`; `/attendance-data` -> `/timekeeping?view=data`; `/timesheets`, `/timesheet-periods` -> `/timekeeping?view=timesheets`; `/personnel-decisions` -> `/employees?view=decisions`; `/leave-balances` -> `/leave?view=balances`; `/payslips` -> `/profile?view=payslips`; `/leave-settings`, `/operations`, `/payroll/settings`, `/permissions`, `/policies`, `/shifts`, `/work-schedules` -> `/settings?view=...`; `/report` -> `/reports` | Chuyển hướng tương thích liên kết cũ | Theo trang đích sau khi chuyển hướng |

---

#### 2. Các nút bấm & hành động nghiệp vụ (Buttons / Actions)

**Bàn làm việc (`DashboardScreen`, `MyDashboard`)**
- Nút **Chấm công vào** / **Chấm công ra** (`POST /v1/attendance/punch`): Ẩn/khóa khi thiếu `hrm.self.attendance` (kèm `hrm.self.read` để tải `GET /v1/my-attendance-context`). Trên backend `POST /v1/attendance/punch` và `POST /v1/attendance/check-in|check-out` kiểm tra `hrm.self.attendance`.
- Các lối tắt: **Gửi đơn từ**, **Bảng công của tôi**, **Hồ sơ**, **Phiếu lương** (`hrm.self.payslip`), **Giám sát chấm công**, **Duyệt đơn**.
- Thẻ **Cần xử lý** & liên kết sang `/approvals`: Liệt kê số lượng đơn chờ duyệt theo các nguồn mà `approvalSourcesFor(actions)` cho phép (`leave`, `ot`, `business_trip`, `attendance`, `advance`, `custom`, `personnel_decision`).
- Thẻ **Tổng quan hôm nay** (`GET /v1/dashboard/overview`): Kiểm soát bởi `hrm.dashboard.read`.
- Thẻ **Kỳ công** (`GET /v1/timesheet-periods`) & **Kỳ lương** (`GET /v1/payroll-periods`): Kiểm soát bởi `hrm.timesheet.read` và `hrm.payroll.read`.

**Giám sát chấm công (`AttendanceMonitorScreen`)**
- Bộ lọc ngày (`DatePickerInput`), tìm kiếm nhân viên, lọc đơn vị, lọc trạng thái (`Tất cả`, `Chưa vào ca`, `Đi muộn`, `Đang làm`, `Đã xong`, `Vắng`): Gọi `GET /v1/attendance-monitor?date=...` (`@RequirePermission('hrm.read')`, bên trong kiểm tra `hrm.attendance.read` / `hrm.timesheet.read` cho phạm vi `ALL`, hoặc `hrm.request.approve` cho phạm vi `TEAM`).
- Nút **Xuất Excel** (`downloadStyledXlsx`): Xuất danh sách giám sát ngày đang xem ở phía trình duyệt, **không có quyền xuất riêng** (ai xem được màn hình đều xuất được).
- Drawer chi tiết ngày công của nhân viên: Xem thông tin check-in/out, GPS/IP, ảnh tự chụp (nếu có qua `/v1/attachments/:id/download`) và danh sách đơn trong ngày.

**Đơn từ cần xử lý (`ApprovalsScreen`, `ApprovalDetailPanel`)**
- Nút **Duyệt** / **Từ chối** / **Đảo quyết định** (với đơn giải trình/công/phép/OT/công tác/tùy chỉnh) & **Duyệt / Hủy / Xóa** quyết định nhân sự:
  - Đơn nghỉ phép (`leave`): `POST /v1/leave-requests/:id/approve|reject|reverse` — backend kiểm `approverContext` (`hrm.request.approve` theo phạm vi hoặc `hrm.request.approve.all`).
  - Đơn làm thêm (`ot`): `POST /v1/ot-requests/:id/approve|reject|reverse` — backend kiểm `approverContext`.
  - Đơn công tác (`business_trip`): `POST /v1/business-trip-requests/:id/approve|reject|reverse` — backend kiểm `approverContext`.
  - Đơn giải trình chấm công (`attendance`): `POST /v1/attendance-corrections/:id/approve|reject|reverse` — backend kiểm `approverContext`.
  - Đơn tùy chỉnh (`custom`): `POST /v1/custom-requests/:id/approve|reject|reverse` — backend kiểm `approverContext`.
  - Quyết định nhân sự (`personnel_decision`): `POST /v1/personnel-decisions/:id/approve|cancel` — backend kiểm `hrm.appointment.approve` / `hrm.appointment.manage`.
  - Nút **Xem / Tải tệp đính kèm** (`GET /v1/attachments/:fileId/download`): Kiểm soát theo quyền xem đối tượng chứa tệp (`scoped` / `approverContext`).
  - Nút **Gửi bình luận** (qua Procedure / comments API) và nút **Tạo đơn hộ** (nếu được cấu hình).
  - Lưu ý: `ApprovalsScreen` cũng có danh sách đọc tổng hợp nếu người dùng chỉ có `hrm.request.read` hoặc `hrm.request.manage` (chỉ xem/tạo, UI ẩn nút duyệt khi không có `hrm.request.approve` / `hrm.request.approve.all` / `hrm.appointment.approve`).

**Công của tôi (`MyTimesheetScreen`, `MyTimesheetView`)**
- Chọn tháng (`MonthStepper`), chọn ngày trên lịch, chuyển tab **Chi tiết ngày** / **Đơn từ trong tháng**, nút **Xem chi tiết chấm công** (mở drawer `BoardDayDrawer`): Toàn bộ chỉ cần `hrm.self.read` (`GET /v1/timesheet-board`, backend tự giới hạn về đúng `employeeId` của bản thân nếu không có `hrm.timesheet.read`).

**Đơn từ của tôi (`RequestsScreen`)**
- Chọn loại đơn tạo mới (Nghỉ phép, Làm thêm giờ, Công tác, Giải trình công, Loại đơn tùy chỉnh): Gửi qua `POST /v1/leave-requests`, `POST /v1/ot-requests`, `POST /v1/business-trip-requests`, `POST /v1/attendance-corrections`, `POST /v1/custom-requests` — backend kiểm `hrm.self.request`.
- Lưu ý bất nhất trên backend `HrmAttendanceController`: `POST /v1/attendance-corrections/:id/submit` và `POST /v1/attendance-corrections/:id/cancel` hiện kiểm `hrm.request.approve` thay vì `hrm.self.request` (trong khi giao diện tự hủy dùng `POST /v1/requests/:kind/:id/withdraw` kiểm `hrm.self.request`).
- Nút **Tạo đơn hộ**: Hiện trên UI khi có `hrm.request.create.behalf` | `hrm.request.create.behalf.all` | `hrm.request.manage`; gửi đơn kèm `onBehalfOfEmployeeId` kiểm tra phạm vi proxy trong `HrmContextService`.
- Nút **Sửa tại chỗ** (chỉ áp dụng cho đơn trực tiếp đang chờ duyệt chưa qua Procedure và chưa nhóm, `PATCH` tương ứng): Kiểm `hrm.self.request`.
- Nút **Điều chỉnh đơn** (tạo đơn mới thay thế tham chiếu đơn gốc): Kiểm `hrm.self.request`.
- Nút **Hủy / Rút đơn** (`POST /v1/requests/:kind/:id/withdraw`): Kiểm `hrm.self.request`.
- Nút **Xác nhận đổi ca / Từ chối đổi ca** (`POST /v1/shift-change-requests/:id/peer-confirm`): Dành cho đồng nghiệp xác nhận chéo (`shift_change` đang nằm trong `HIDDEN_REQUEST_KINDS` nhưng hàm xử lý vẫn có trong màn hình và API).
- Nút **Xuất Excel** danh sách đơn cá nhân: Thực hiện phía trình duyệt, **không kiểm quyền xuất riêng**.

**Hồ sơ & Phiếu lương (`ProfileScreen`, `PayslipsScreen`)**
- Nút **Chỉnh sửa hồ sơ** -> **Lưu thay đổi** (`PATCH /v1/my-profile`): Hiện và cho phép khi có `hrm.self.profile.write`. Cho phép sửa thông tin cá nhân không thuộc Core (liên hệ, địa chỉ, khẩn cấp, học vấn, CCCD/MST/BHXH/TK ngân hàng của bản thân).
- Tab **Ảnh và giấy tờ** (`HrmProfileDocumentsPanel`): Tải lên (`POST /v1/attachments`), xem/tải về (`GET /v1/attachments/:id/download`), xóa tài liệu cá nhân (`DELETE /v1/attachments/:id`) — kiểm `hrm.self.profile.write`.
- Tab **Người phụ thuộc** (`HrmFamilyPanel`): Thêm/Sửa/Xóa người thân gia đình (`POST/PATCH/DELETE /v1/my-dependents`) — kiểm `hrm.self.profile.write`.
- Tab **Hợp đồng** & **Vật tư**: Chỉ xem trên hồ sơ cá nhân (`GET /v1/my-profile`).
- Tab **Phiếu lương** (`PayslipsScreen`): Xem danh sách và chi tiết phiếu lương của mình (`GET /v1/my-payslips`, backend ghi `VIEWED`) — kiểm `hrm.self.payslip`.

**Nhân sự & Quyết định nhân sự (`EmployeesScreen`, `EmployeeDetailDialog`, `PersonnelDecisionsScreen`)**
- Thanh công cụ `EmployeesScreen`:
  - Nút **Làm mới từ Core** (`POST /v1/employees/refresh-from-core`): Chặn bởi `hrm.employee.manage`.
  - Nút **Khởi tạo hồ sơ hàng loạt** (`POST /v1/employees/initialize-bulk`, mở modal chọn từ `/v1/employees/core-people`): Chặn bởi `hrm.employee.manage`.
  - Nút **Thêm nhân viên** (`POST /v1/employees`): Chặn bởi `hrm.employee.manage`.
  - Nút **Xuất Excel** (`downloadStyledXlsx`): Xuất danh sách nhân viên đang lọc ở client, **không có quyền xuất riêng** (nhưng dữ liệu nhạy cảm/lương đã bị ẩn theo `hrm.employee.sensitive` / `hrm.salary.read`).
- Trong `EmployeeDetailDialog`:
  - Nút **Sửa hồ sơ** -> **Lưu thay đổi** (`PATCH /v1/employees/:id/profile` hoặc `POST` tạo mới hồ sơ mở rộng): Chặn bởi `hrm.employee.manage`. Lưu ý: trong `expandTenantActions`, `hrm.employee.manage` **tự động kéo theo** `hrm.employee.sensitive`.
  - Nút **Gán chức danh nhanh** (trong form sửa hồ sơ, gọi tạo + duyệt quyết định nhân sự ngay): Hiện khi có cả `hrm.appointment.manage` **VÀ** `hrm.appointment.approve`.
  - Nút **Ngừng làm việc / Cho nghỉ việc** (`POST /v1/employees/:id/deactivate`): Chặn bởi `hrm.employee.manage`, **chưa tách quyền riêng** (như `hrm.employee.deactivate`).
  - Nút **Liên kết tài khoản** (`POST /v1/employees/:id/link-account`): Chặn bởi `hrm.employee.link-account`.
  - Tab **Ảnh và giấy tờ** (`HrmProfileDocumentsPanel`): Tải lên / tải xuống / xóa giấy tờ nhân viên — kiểm `hrm.employee.manage`.
  - Tab **Người phụ thuộc** (`HrmFamilyPanel`): Thêm/Sửa/Xóa (`POST/PATCH/DELETE /v1/employees/:id/dependents`) — kiểm `hrm.employee.manage` (khác với bảng `dependents` giảm trừ gia cảnh của `HrmDependentController`).
  - Tab **Hợp đồng** (`HrmContractPanel`): Tạo mới (`POST /v1/employees/:id/contracts`), Sửa (`PATCH /v1/contracts/:id`), Kích hoạt (`POST /v1/contracts/:id/activate`), Lập phụ lục (`POST /v1/contracts/:id/amendments`), Chấm dứt (`POST /v1/contracts/:id/terminate`), Xóa (`DELETE /v1/contracts/:id`) — toàn bộ hiện kiểm `hrm.employee.manage`, **không tách quyền hợp đồng riêng** và **không kiểm `hrm.salary.manage`** dù hợp đồng chứa `baseSalary` và phụ cấp.
  - Tab **Vật tư** (`HrmCustodyPanel`): Cấp phát/Ghi nhận tài sản cho nhân viên (`POST /v1/employees/:id/custody`, Thu hồi `POST /v1/custody/:id/return`, Hủy/Xóa) — kiểm `hrm.custody.manage`.
- `PersonnelDecisionsScreen`:
  - Nút **Tạo quyết định** (`POST /v1/personnel-decisions`), **Sửa** (`PATCH /v1/personnel-decisions/:id`), **Hủy** (`POST /v1/personnel-decisions/:id/cancel`), **Xóa nháp** (`DELETE /v1/personnel-decisions/:id`): Kiểm `hrm.appointment.manage`.
  - Nút **Duyệt & áp dụng** (`POST /v1/personnel-decisions/:id/approve`): Kiểm `hrm.appointment.approve` (bỏ qua kiểm `hrm.salary.manage` dù quyết định có trường điều chỉnh `toBaseSalary`).

**Bảng công & Dữ liệu chấm công (`TimesheetsScreen`, `AttendanceDataScreen`)**
- `TimesheetsScreen` (`GET /v1/timesheet-board`):
  - Nút **Tính công** (`POST /v1/timesheet-months/:month/calculate`): Chặn bởi `hrm.timesheet.calculate`.
  - Nút **Chốt đơn từ** (`POST /v1/timesheet-months/:month/close-requests`) & **Chốt công** (`POST /v1/timesheet-months/:month/close`): Chặn bởi `hrm.timesheet.lock`. Khi chốt công (nếu dùng công thức quỹ nghỉ bù không tự động cộng), dialog còn gọi `compOffApi.convert` (`POST /v1/comp-off/convert` cần `hrm.comp_off.convert`? — cần chú ý nếu người chốt công không có `hrm.comp_off.convert` bước cộng quỹ trong modal sẽ báo lỗi và chuyển sang bước "Để sau").
  - Nút **Mở lại tháng công** (`POST /v1/timesheet-months/:month/reopen`, bắt buộc nhập lý do): Chặn bởi `hrm.timesheet.reopen`.
  - Click vào ô công bất kỳ (`BoardDayDetail` -> **Sửa công / Điều chỉnh tay**, `POST /v1/timesheet-months/:month/adjust`): Chặn bởi `hrm.timesheet.adjust`.
  - Nút **Xuất Excel** (`downloadStyledXlsx`): Thực hiện ở trình duyệt trên dữ liệu `/timesheet-board` (hiện nút khi có dữ liệu, không tách `hrm.timesheet.export`; trong khi API `GET /v1/timesheet-periods/:id/export` mới kiểm `hrm.timesheet.export`).
  - API `HrmTimesheetController` (`/v1/timesheet-periods*`, `/v1/timesheets*`): Tạo/sửa/xóa kỳ công & tính kỳ kiểm `hrm.timesheet.calculate`; chỉnh sửa dòng công kiểm `hrm.timesheet.adjust`; khóa `hrm.timesheet.lock`; mở lại `hrm.timesheet.reopen`; xuất `hrm.timesheet.export`.
- `AttendanceDataScreen`:
  - Nút **Nhập file chấm công** (`POST /v1/attendance/import` — tải mẫu hoặc tải lên file chấm công từ máy chấm công): Chặn bởi `hrm.attendance.import`.
  - Nút **Xuất Excel** (`downloadStyledXlsx`): Xuất danh sách log chấm công đang lọc ở trình duyệt, **không có quyền xuất riêng**.

**Phép năm & Quỹ nghỉ bù (`LeaveBalancesScreen`, `CompOffScreen`, `LeaveAdjustmentHistoryScreen`)**
- `LeaveBalancesScreen`:
  - Nút **Điều chỉnh quỹ phép** (`POST /v1/leave-balances/:employeeId/adjust`): Chặn bởi `hrm.leave.manage`.
  - Nút **Xem chi tiết / Lịch sử biến động** (`LeaveBalanceHistoryDrawer`, gọi `GET /v1/leave-transactions`): Chặn bởi `hrm.leave.read`.
  - Thao tác **Tất toán phép nghỉ việc** (Xem `GET /v1/leave-settlements`, lập lịch/miễn/trả `POST /v1/leave-settlements/:id/schedule|waive|payout`): Chặn bởi `hrm.leave.manage`.
  - Nút **Xuất Excel** (`downloadStyledXlsx`): Xuất quỹ phép tại client, **không có quyền xuất riêng**.
- `CompOffScreen`:
  - Tab **Số dư**: Bảng số dư (`GET /v1/comp-off/balances`), nút **Điều chỉnh tay** (`POST /v1/comp-off/adjust`) & **Chạy hết hạn lô** (`POST /v1/comp-off/expire`) kiểm `hrm.comp_off.adjust`; nút xem sổ cái (`CompOffLedgerSheet`, `GET /v1/comp-off/ledger`) kiểm `hrm.comp_off.view`.
  - Tab **Quy đổi cuối tháng**: Xem trước (`GET /v1/comp-off/conversion-preview`), nút **Xác nhận cộng quỹ** (`POST /v1/comp-off/convert`) kiểm `hrm.comp_off.convert`.
  - Tab **Phân loại OT & ca đêm**: Danh sách phân loại (`GET /v1/overtime-classifications`), nút **Cập nhật phân loại** (`PATCH /v1/overtime-classifications/:id`) kiểm `hrm.overtime.classify`.
- `LeaveAdjustmentHistoryScreen`: Chỉ xem và lọc (`GET /v1/leave-transactions` với `hrm.leave.read`, `GET /v1/comp-off/adjustments` với `hrm.comp_off.view`), kèm nút **Xuất Excel** ở client (**không có quyền xuất riêng**).

**Báo cáo (`ReportsScreen`, `ServerReportPanel`, `TimesheetReportPanel`)**
- 5 tab đầu gọi `GET /v1/reports/:type` (`requests-summary`, `leave-usage`, `leave-details`, `overtime-details`, `business-trips`): Kiểm bởi `hrm.report.view`.
- Tab thứ 6 (`timesheet` — Bảng chấm công) dùng `TimesheetReportPanel` gọi `GET /v1/timesheet-board`: Tab trong `HRM_HUBS` kiểm `hrm.report.view`, nhưng backend `/timesheet-board` kiểm `hrm.timesheet.read` (nếu user có `hrm.report.view` mà không có `hrm.timesheet.read`, bảng chỉ hiện công của chính user đó!).
- Nút **Xuất Excel** ở cả 6 tab (`downloadStyledXlsx` phía client): **Không tách quyền xuất báo cáo riêng** (dùng chung `hrm.report.view`).

**Lịch xe (`FleetHubScreen`)**
- Tab **Lịch xe** (`FleetScheduleScreen`): Lọc ngày/xe/tài xế, xem các chuyến xe đặt từ đơn công tác (`GET /v1/fleet/bookings`) — kiểm `hrm.fleet.read`. (API kiểm tra xe trống `GET /v1/fleet/availability` khi làm đơn công tác chỉ kiểm `hrm.read`).
- Tab **Danh mục xe** (`FleetVehiclesScreen`): **Thêm xe**, **Sửa**, **Xóa** (`POST/PATCH/DELETE /v1/fleet/vehicles`) — kiểm `hrm.fleet.manage`.
- Tab **Tài xế** (`FleetDriversScreen`): **Thêm tài xế**, **Sửa**, **Xóa** (`POST/PATCH/DELETE /v1/fleet/drivers`) — kiểm `hrm.fleet.manage`.

**Cấu hình hệ thống (`/settings` — 15 tab)**
- `LeaveSettingsScreen` (`leave`): **Thêm/Sửa/Bật-tắt/Gộp loại phép** (`POST/PATCH /v1/leave-types`, `POST /v1/leave-types/merge`), **Lưu chính sách phép năm & thâm niên** (`PUT /v1/leave-policies`), **Chạy tích phép thủ công** (`POST /v1/leave-accruals/run`), **Chạy chuyển phép cuối năm** (`POST /v1/leave-carryovers/run`, `POST /v1/leave-carryovers/expire`) — tất cả dùng chung `hrm.leave.manage` (UI & API chưa tách quyền chạy batch kỳ phép khỏi cấu hình chính sách).
- `OvertimeCompSettingsScreen` (`overtime-comp`): **Tạo phiên bản chính sách OT & Nghỉ bù mới** (`POST /v1/overtime-comp-settings`) — kiểm `hrm.policy.manage` (xem dùng `hrm.policy.view`). Lưu ý: Controller cũ `HrmPolicyController` (`/v1/policies*`) đang kiểm cứng `hrm.manage` thay vì `hrm.policy.view`/`manage`.
- `TimeSettingsScreen` (`time`): Bật/tắt **Kiểm tra vị trí GPS**, đổi **Sai số GPS tối đa** (`PUT /v1/time-settings`), **Thêm / Sửa / Ngừng / Xóa địa điểm GPS & IP** (`POST/PATCH/DELETE /v1/attendance-sites`), đồng bộ quy tắc IP cũ — dùng chung `hrm.time.configure`. (`GET /v1/time-settings` nhận `hrm.read`).
- `WorkSchedulesScreen` (`schedules`):
  - **Phân ca** / **Tạo mẫu lịch tuần** / **Sửa** / **Sao chép** / **Ngừng mẫu** / **Áp lại mẫu** / **Kết thúc / Hủy lịch định kỳ**: Kiểm `hrm.schedule.manage`.
  - **Phân ca hàng loạt theo đơn vị / toàn công ty**: Kiểm `hrm.schedule.bulk`.
  - **Quản lý ngày lễ** (Thêm ngày lễ, Hủy ngày lễ) & **Ngoại lệ theo ngày**: Kiểm `hrm.schedule.calendar`.
- `ShiftsScreen` (`shifts`): **Thêm ca**, **Sửa ca**, **Bật/Ngừng**, **Xóa ca** (`POST/PATCH/DELETE /v1/shifts`) — kiểm `hrm.shift.manage` (`GET /v1/shifts` dùng `hrm.read` ở backend).
- `TimesheetStandardScreen` (`standard-work`): **Lưu chính sách ngày công chuẩn mặc định**, **Thêm/Xóa ghi đè theo tháng** — dùng chung `hrm.time.configure`.
- `AutoAttendanceScreen` (`auto-attendance`) + `AutoAttendanceEmployeesPanel`: **Lưu cấu hình chấm công tự động đơn vị**, **Thêm/Sửa/Gỡ nhân viên chấm công tự động** (`GET/PUT/DELETE /v1/auto-attendance-employees`) — dùng chung `hrm.time.configure`.
- `PayrollSettingsScreen` (`payroll`):
  - Tab **Công thức** (`formula`): **Thêm công thức lương**, **Cấu hình OT**, **Tạo bản kế tiếp**, **Sửa**, **Kết thúc hiệu lực**, **Xóa chưa dùng** (`POST/PATCH/DELETE /v1/payroll-configuration*`, `POST /v1/ot-configuration`), **Chạy thử công thức (Dry-run)** (`POST /v1/payroll-dry-run`) — kiểm `hrm.payroll.configure`.
  - Tab **Tham số nhân viên** (`employee-params`): **Thêm / Sửa / Xóa tham số lương riêng nhân viên** (`POST/PATCH/DELETE /v1/employees/:id/payroll-inputs*`) — kiểm `hrm.payroll.configure`.
  - Tab **Ngạch và bậc** (`grades`): **Thêm/Sửa/Kích hoạt/Ngừng/Xóa ngạch lương** (`salary-grades`) & **bậc lương** (`steps`) — kiểm `hrm.salary.manage`.
  - Tab **Hồ sơ lương** (`profiles`): **Tạo/Lưu hồ sơ lương cơ bản nhân viên** (`POST/PATCH /v1/salary-profiles`) — kiểm `hrm.salary.manage`.
  - Tab **Công tác phí** (`trip-allowance`): **Thêm/Hủy mức công tác phí** (`POST/DELETE /v1/trip-allowance-rates`) — kiểm `hrm.payroll.configure`.
  - Tab **Tách nhiệm vụ** (`sod`): Bật/tắt **Tách người tính và chốt lương**, **Tách người chốt và phát hành/chi trả** (`PUT /v1/payroll-sod-settings`) — kiểm `hrm.payroll.configure`.
- `RequestReasonsScreen` (`request-reasons`), `RequestQuotaScreen` (`request-quota`), `RequestTimeRulesScreen` (`request-time-rules`): Quản lý loại đơn tùy chỉnh (`HrmCustomRequestController`), danh mục lý do cho mọi loại đơn, hạn mức đơn/tháng và quy tắc thời gian báo trước/tạo lùi/dự phòng — **tất cả đang mượn chung quyền `hrm.leave.manage`** (dù áp dụng cho cả OT, Công tác, Giải trình, Tạm ứng, Đơn tùy chỉnh).
- `RequestProxyScreen` (`request-proxy`): **Thêm / Sửa / Xóa cấu hình tạo đơn hộ** (`POST/DELETE /v1/request-proxy-rules` hoặc tương đương) — kiểm `hrm.request.proxy.configure`.
- `ApprovalConfigScreen` (`approval`): **Gắn/Sửa quy trình duyệt Procedure vs Trực tiếp**, nút **Chuyển tất cả sang duyệt trực tiếp** (`POST /v1/operations/workflow-rules`, cần `hrm.automation.manage`), **Bật/tắt tự duyệt đơn** (`PUT /v1/approval-policy-settings`, yêu cầu lý do >= 10 ký tự) & **Chọn chức danh duyệt dự phòng cuối** (`PUT /v1/approval-policy-settings/last-resort`) — hai thẻ sau backend kiểm `hrm.integration.manage` trong khi tab `approval` chỉ kiểm `hrm.automation.manage`!
- `OperationsScreen` (`operations`):
  - Tab **Tự động hóa**: **Chạy ngay / Bật-tắt / Chỉnh giờ lịch chạy tích phép, chuyển phép, hết hạn phép** (`POST /v1/operations/schedules*`) — kiểm `hrm.automation.manage`.
  - Tab **Luồng quy trình**: **Cấu hình quy tắc chuyển tiếp Procedure**, **Ánh xạ trường dữ liệu (`ProcedureFieldMappingsDialog`)**, **Chuyển sang duyệt trực tiếp**, **Gắn lại quy trình lỗi (`retry`)** (`POST /v1/operations/workflow-rules`, `workflows/:id/retry`, `procedure-mappings`) — kiểm `hrm.integration.manage`.
  - Tab **Nhật ký nghiệp vụ**: Xem và lọc `Audit Trail` (`GET /v1/audit-logs`) — kiểm `hrm.audit.read`.
- `HrmPermissionsScreen` (`permissions`): Xem bảng vai trò/quyền HRM và nút **Đồng bộ / Khởi tạo vai trò mẫu HRM** — tab UI chặn bằng `hrm.manage`, nút đồng bộ gọi Core `/api/auth` kiểm `tenant-admin`.

**Màn hình/API Bảng lương & Tạm ứng & Người phụ thuộc (route UI bị redirect/ẩn, API còn hoạt động)**
- `PayrollScreen`: Tạo/Sửa/Xóa kỳ lương (`hrm.payroll.calculate` / `hrm.payroll.configure`? thực tế `POST /payroll-periods` kiểm `hrm.payroll.calculate`), Thêm lần tính & Tính lương (`hrm.payroll.calculate`), Hủy lần tính (`POST /payroll-runs/:id/cancel` kiểm `hrm.payroll.calculate`), Thêm/Sửa/Xóa điều chỉnh thu nhập-khấu trừ (`POST/PATCH/DELETE /payroll-runs/:id/adjustments*` kiểm `hrm.payroll.adjust`), Chốt lương (`hrm.payroll.finalize`, có kiểm tra SoD), Phát hành phiếu lương (`POST /payroll-runs/:id/payslips/generate` kiểm `hrm.payroll.publish`), Ghi nhận chi trả (`POST /payroll-totals/:id/record-payment` kiểm `hrm.payroll.pay`), Xuất Excel/CSV chi trả (`GET /payroll-runs/:id/export` kiểm `hrm.payroll.export`).
- `AdvancesScreen`: Giải ngân & lập lịch thu hồi (`hrm.advance.disburse`), Sửa/Hủy lịch thu hồi (`PATCH /salary-advance-deductions/:id`, `POST .../cancel` kiểm `hrm.advance.disburse`). (Còn duyệt đơn ứng lương qua `approverContext`).
- `HrmDependentController`: `/v1/dependents*` (`GET`, `POST`, `PATCH`, `DELETE .../terminate`) kiểm `hrm.dependent.read` / `hrm.dependent.manage`, hiện không còn tab UI hiển thị.

---

#### 3. Dữ liệu hiển thị & phạm vi nhạy cảm (Displayed Data & Scopes)

| Nhóm dữ liệu / Bảng / Báo cáo | Trường nhạy cảm hiển thị | Phạm vi dữ liệu hiện tại | Lỗ hổng phân quyền / Che giấu dữ liệu ghi nhận trong mã nguồn |
|---|---|---|---|
| **Hồ sơ cá nhân (`/profile`)** | CCCD, ngày/nơi cấp, MST TNCN, số sổ BHXH, số TK ngân hàng, hợp đồng & lương trong `my-profile`, người thân, phiếu lương | **Cá nhân** (chính user đăng nhập) | An toàn về phạm vi cá nhân (`GET /v1/my-profile` chỉ trả về hồ sơ gắn `principal.userId`), nhưng cho phép tự sửa cả MST/BHXH/TK ngân hàng chỉ với `hrm.self.profile.write`. |
| **Danh sách & Chi tiết Nhân sự (`/employees`)** | CCCD, MST, số BHXH, số TK ngân hàng, ngân hàng, ngày sinh, điện thoại cá nhân, địa chỉ, lương cơ bản & phụ cấp hợp đồng | **Toàn tenant** (`hrm.employee.read`). Không có phạm vi theo đơn vị/phòng ban. | Backend có redaction (`redactSensitiveProfile` theo `hrm.employee.sensitive`, `redactProfileSalary`/`redactContractSalary` theo `hrm.salary.read`). Tuy nhiên: (1) `expandTenantActions` tự động gán `hrm.employee.sensitive` cho bất kỳ ai có `hrm.employee.manage`; (2) `HrmContractController` & `POST /employees/:id/contracts` cho phép tạo/sửa `baseSalary` trong hợp đồng chỉ bằng `hrm.employee.manage` mà **không kiểm `hrm.salary.manage`**; (3) Thiếu hoàn toàn quyền xem nhân sự cấp đơn vị/phòng ban (`unit`-scoped). |
| **Quyết định nhân sự (`/employees?view=decisions`)** | `fromBaseSalary` (Lương cũ), `toBaseSalary` (Lương mới), chức danh, loại quyết định, lý do, kỷ luật | **Toàn tenant** (`hrm.appointment.read`). | **Lỗ hổng bảo mật dữ liệu lương**: `HrmPersonnelDecisionController` (`GET /personnel-decisions`, `GET /personnel-decisions/:id`, `GET /employees/:id/appointment-context`) trả thẳng `fromBaseSalary` và `toBaseSalary` chỉ bằng `hrm.appointment.read`, **không gọi `canSeeSalaryFields` / không kiểm `hrm.salary.read`**. Tương tự khi lập/duyệt quyết định tăng/giảm lương không kiểm `hrm.salary.manage`. |
| **Giám sát chấm công (`/attendance-monitor`)** | Trạng thái đi làm hôm nay, giờ check-in/out, GPS/IP, ảnh tự chụp, vi phạm đi muộn/về sớm | **2 cấp phạm vi**: `ALL` (`hrm.attendance.read` \| `hrm.timesheet.read`) và `TEAM` (cấp dưới theo cây báo cáo nếu có `hrm.request.approve`) | Hợp lý theo mô hình team vs toàn tenant, nhưng `hrm.request.approve` (vốn là quyền duyệt) được dùng kiêm luôn quyền xem chấm công đội nhóm thay vì có quyền `hrm.attendance.read.unit` tách biệt. |
| **Đơn từ cần xử lý (`/approvals`)** | Loại đơn, ngày nghỉ/OT/công tác, dự trù công tác phí, giải trình công, bằng chứng đính kèm, quyết định nhân sự, đơn tạm ứng | **2 cấp phạm vi**: Đơn được giao / cấp dưới (`hrm.request.approve`) vs toàn tenant (`hrm.request.approve.all`, `hrm.request.read`, `hrm.advance.read`, `hrm.appointment.read`) | Nếu cấp `hrm.request.read` thì xem được **tất cả đơn toàn tenant** (kể cả chi tiết lý do nghỉ bệnh/thai sản/tạm ứng), chưa có quyền đọc đơn theo phạm vi phòng ban/đơn vị. |
| **Bảng công & Dữ liệu chấm công (`/timekeeping`)** | Giờ chấm công chi tiết từng ngày, ảnh chụp check-in/out, tọa độ GPS, IP, công thực tế, OT, đi muộn/về sớm, công tác phí | **Toàn tenant** (`hrm.timesheet.read` cho Bảng công; `hrm.attendance.read` cho Dữ liệu chấm công). | `GET /v1/attendance-data` chỉ hỗ trợ toàn tenant (`hrm.attendance.read`). Bảng công `/v1/timesheet-board` chỉ có 2 mức: cá nhân (không có `hrm.timesheet.read`) hoặc toàn tenant (có `hrm.timesheet.read`), không có mức xem công cấp phòng ban. |
| **Phép năm & Quỹ nghỉ bù (`/leave`)** | Số dư phép năm, thâm niên, ngày hết hạn, giao dịch tất toán phép nghỉ việc, giờ OT vượt trần & ngày nghỉ bù | **Toàn tenant** (`hrm.leave.read`, `hrm.comp_off.view`). | Không có phạm vi cấp phòng ban/đơn vị (quản lý bộ phận muốn xem quỹ phép/nghỉ bù của nhân viên dưới quyền buộc phải cấp quyền xem toàn tenant). |
| **Phép của tôi (`/my-work?view=leave`)** | Phép năm theo năm, số dư quỹ nghỉ bù, lô theo hạn dùng và sổ giao dịch của chính mình | **Chỉ chính người đăng nhập** (`hrm.self.leave`). | Máy chủ lấy nhân viên từ phiên, `GET /v1/me/leave-balances` và `GET /v1/me/comp-off` không nhận mã nhân viên; không thay thế và không nới các quyền toàn tenant ở dòng trên. |
| **Báo cáo (`/reports`)** | Tổng hợp đơn, phép đã dùng, chi tiết đơn nghỉ, OT, công tác (gồm ước tính chi phí/giờ công), bảng chấm công | **Toàn tenant** (`hrm.report.view`). | (1) Chưa phân chia phạm vi theo phòng ban/đơn vị; (2) Tab `Bảng chấm công` dùng `hrm.report.view` để mở tab trên UI nhưng API `/timesheet-board` lại kiểm `hrm.timesheet.read`, dẫn tới hiển thị sai lệch (chỉ thấy 1 dòng của bản thân nếu thiếu `hrm.timesheet.read`); (3) Mọi báo cáo xuất Excel client-side không có quyền riêng. |
| **Lương, Hồ sơ lương & Bảng lương (`/settings?view=payroll`, API `/payroll-*`)** | Ngạch/bậc lương, mức lương cơ bản, tham số lương riêng từng người, công thức lương, chi tiết lương tháng, truy vết từng ngày công, phiếu lương, tài khoản nhận chi trả | **Toàn tenant** (`hrm.salary.read`, `hrm.payroll.read`, `hrm.payroll.configure`). | **Lỗ hổng bảo vệ `HrmAccessGuard`**: Chế độ mặc định của `HrmAccessGuard` là `'audit'` (`HRM_ACCESS_GUARD_MODE=enforce` mới chặn cứng), và phần lớn controller (`HrmEmployeeController`, `HrmContractController`, `HrmPayrollSettingsController`, phần lớn `HrmPayrollController`, `HrmSalaryController`, `HrmPolicyController`...) **chưa gắn decorator `@RequirePermission`**, chỉ kiểm bên trong `this.ctx.getContext(...)`. |
| **Nhật ký nghiệp vụ (`/settings?view=operations`, tab `audit`)** | Toàn bộ hành động thay đổi hồ sơ, lương, chốt công, sửa công, chính sách phê duyệt (`Audit Trail`) | **Toàn tenant** (`hrm.audit.read`). | Chứa payload chi tiết thay đổi của cả lương/nhân sự/cấu hình; cần tách bạch chặt khỏi `hrm.automation.manage` / `hrm.integration.manage` (hiện UI đã tách tab `audit` bằng `hrm.audit.read`). |

---

#### 4. Đối chiếu `TENANT_PERMISSION_ACTIONS` hiện tại & Đề xuất bổ sung/tách quyền

Bảng dưới liệt kê đầy đủ **66 action hiện có** trong `HRM_PERMISSION_ACTIONS` (`packages/contracts/identity/src/lib/tenant-authorization.ts`) kèm **các đề xuất mới / tách chi tiết** nhằm lấp đầy khoảng trống UI/API phát hiện khi rà soát.

| Key (hiện có hoặc đề xuất) | Group | Label tiếng Việt | Trạng thái | Ghi chú ánh xạ UI & API |
|---|---|---|---|---|
| `hrm.self.read` | Nhân sự & Công · Cá nhân | Xem hồ sơ, công và đơn của bản thân | Đã có | Dùng cho `/`, `/my-work`, `/requests`, `/profile`, `GET /my-profile`, `GET /my-timesheet`, `GET /my-attendance-context`, `/timesheet-board` (chế độ cá nhân) |
| `hrm.self.profile.write` | Nhân sự & Công · Cá nhân | Cập nhật thông tin cá nhân cho phép | Đã có | Nút sửa tại `/profile` (`PATCH /my-profile`, `/my-dependents`, upload tài liệu cá nhân `/attachments`) |
| `hrm.self.attendance` | Nhân sự & Công · Cá nhân | Chấm công và đăng ký trình duyệt cá nhân | Đã có | Nút Chấm công vào/ra trên `DashboardScreen` (`POST /attendance/punch`, `check-in`, `check-out`) |
| `hrm.self.request` | Nhân sự & Công · Cá nhân | Gửi, sửa và rút đơn cá nhân | Đã có | Màn hình `/requests` (tạo/sửa/điều chỉnh/rút đơn). Cần sửa `POST /attendance-corrections/:id/submit\|cancel` từ `hrm.request.approve` về `hrm.self.request` |
| `hrm.self.payslip` | Nhân sự & Công · Cá nhân | Xem phiếu lương của bản thân | Đã có | Tab `/profile?view=payslips`, lối tắt trên Dashboard (`GET /my-payslips`) |
| `hrm.self.leave` | Nhân sự & Công · Phép và đơn | Xem phép năm và quỹ nghỉ bù của chính mình | Đã có | Tab `/my-work?view=leave` (`GET /me/leave-balances`, `GET /me/comp-off`); thuộc họ `hrm.self.*` nên kéo theo `hrm.self.read`; độc lập với `hrm.leave.read` và `hrm.comp_off.view` (toàn tenant). Có sẵn trong mọi vai trò mẫu HRM; vai trò đã tạo trước đó phải tích thêm |
| `hrm.employee.read` | Nhân sự & Công · Nhân sự | Xem hồ sơ nhân viên toàn tenant | Đã có | Màn hình `/employees` (`GET /employees`, `/employees/:id/profile`, `contracts`, `dependents`, `career-events`) |
| `hrm.employee.manage` | Nhân sự & Công · Nhân sự | Tạo và sửa hồ sơ, chức danh | Đã có | Tạo/sửa nhân viên, đồng bộ/khởi tạo Core, quản lý tài liệu/người thân nhân viên. Đang kiêm cả hợp đồng, cho nghỉ việc và kéo theo `hrm.employee.sensitive` |
| `hrm.employee.sensitive` | Nhân sự & Công · Nhân sự | Xem CCCD, mã số thuế, BHXH, tài khoản ngân hàng của nhân viên | Đã có | Hiện thị/ẩn các trường nhạy cảm tại `/employees` & `EmployeeDetailDialog` (bị `expandTenantActions` tự động bật khi có `hrm.employee.manage`) |
| `hrm.employee.link-account` | Nhân sự & Công · Nhân sự | Liên kết nhân viên với tài khoản | Đã có | Nút liên kết tài khoản Core user tại `EmployeeDetailDialog` (`POST /employees/:id/link-account`) |
| `hrm.custody.manage` | Nhân sự & Công · Nhân sự | Cấp phát tài sản cho nhân viên (Kho tự kiểm trạng thái tài sản) | Đã có | Tab Vật tư tại `EmployeeDetailDialog` (`HrmCustodyPanel`, `/employees/:id/custody`, `/custody/:id/return`) |
| `hrm.appointment.read` | Nhân sự & Công · Nhân sự | Xem quyết định bổ nhiệm, điều chuyển toàn tenant | Đã có | Tab `/employees?view=decisions` (`GET /personnel-decisions*`). Cần lọc/che `fromBaseSalary`/`toBaseSalary` nếu thiếu `hrm.salary.read` |
| `hrm.appointment.manage` | Nhân sự & Công · Nhân sự | Lập, sửa và hủy quyết định nhân sự | Đã có | Tạo/sửa/xóa/hủy quyết định tại `PersonnelDecisionsScreen`; kết hợp với `approve` để gán chức danh nhanh |
| `hrm.appointment.approve` | Nhân sự & Công · Nhân sự | Duyệt và áp dụng quyết định nhân sự | Đã có | Duyệt quyết định tại `/employees?view=decisions` & `/approvals` (`POST /personnel-decisions/:id/approve`) |
| `hrm.dashboard.read` | Nhân sự & Công · Báo cáo | Xem tổng quan nhân sự toàn tenant | Đã có | Vùng tổng quan trên `/` (`GET /dashboard/overview`) |
| `hrm.shift.read` | Nhân sự & Công · Ca và công | Xem danh mục ca làm việc | Đã có | Tab `/settings?view=shifts` (`GET /shifts` hiện ở API mới chỉ kiểm `hrm.read`) |
| `hrm.shift.manage` | Nhân sự & Công · Ca và công | Cấu hình danh mục ca làm việc | Đã có | Thêm/Sửa/Bật-ngừng/Xóa ca (`POST/PATCH/DELETE /shifts`) |
| `hrm.schedule.read` | Nhân sự & Công · Ca và công | Xem lịch phân ca làm việc | Đã có | Tab `/settings?view=schedules` (`WorkSchedulesScreen`) |
| `hrm.schedule.manage` | Nhân sự & Công · Ca và công | Tạo, gán, sửa và huỷ lịch phân ca; quản lý mẫu lịch tuần | Đã có | Phân ca đơn lẻ, mẫu lịch tuần, lịch định kỳ trên `WorkSchedulesScreen` |
| `hrm.schedule.bulk` | Nhân sự & Công · Ca và công | Phân ca hàng loạt theo nhóm, phòng ban và toàn công ty | Đã có | Áp mẫu / phân ca phạm vi `UNIT` hoặc `COMPANY` trên `WorkSchedulesScreen` |
| `hrm.schedule.calendar` | Nhân sự & Công · Ca và công | Quản lý lịch lễ, Tết và lịch ngoại lệ | Đã có | `HolidaysManager` & tạo ngoại lệ trên `WorkSchedulesScreen` |
| `hrm.request.approve` | Nhân sự & Công · Phép và đơn | Duyệt, từ chối và đảo mọi loại đơn từ trong phạm vi của mình (cấp dưới, đơn được giao) | Đã có | Màn hình `/approvals`, `/attendance-monitor` phạm vi `TEAM`, API `/approve\|reject\|reverse` qua `approverContext` |
| `hrm.request.approve.all` | Nhân sự & Công · Phép và đơn | Duyệt mọi loại đơn từ toàn tenant (không giới hạn phạm vi đơn vị) | Đã có | Duyệt toàn công ty không phụ thuộc báo cáo cấp dưới tại `/approvals` |
| `hrm.attendance.read` | Nhân sự & Công · Ca và công | Xem công toàn tenant | Đã có | `/attendance-monitor` phạm vi `ALL`, `/timekeeping?view=data` (`GET /attendance-data`) |
| `hrm.attendance.import` | Nhân sự & Công · Ca và công | Nhập sự kiện từ máy chấm công | Đã có | Nút Nhập file tại `/timekeeping?view=data` (`POST /attendance/import`) |
| `hrm.time.configure` | Nhân sự & Công · Ca và công | Cấu hình công, IP, GPS, lịch nghỉ | Đã có | Các tab `/settings?view=time`, `standard-work`, `auto-attendance` (gồm `auto-attendance-employees`) |
| `hrm.leave.read` | Nhân sự & Công · Phép và đơn | Xem quỹ phép và sổ phép toàn tenant | Đã có | `/leave` tab `balances` & `adjustments` (`GET /leave-balances`, `leave-transactions`) |
| `hrm.leave.manage` | Nhân sự & Công · Phép và đơn | Cấu hình, tích, chuyển và điều chỉnh quỹ phép | Đã có | Điều chỉnh/tất toán quỹ phép tại `/leave`, đồng thời đang bị dùng ké cho 4 tab `/settings`: `leave`, `request-reasons`, `request-quota`, `request-time-rules` |
| `hrm.comp_off.view` | Nhân sự & Công · Phép và đơn | Xem quỹ nghỉ bù và sổ giao dịch toàn tenant | Đã có | `/leave?view=comp-off` & `adjustments` (`GET /comp-off/balances`, `ledger`, `adjustments`) |
| `hrm.comp_off.convert` | Nhân sự & Công · Phép và đơn | Chuyển giờ làm thêm vượt trần của tháng đã chốt thành ngày nghỉ bù | Đã có | Tab Quy đổi trên `CompOffScreen` & modal `MonthCloseDialog` (`POST /comp-off/convert`) |
| `hrm.comp_off.adjust` | Nhân sự & Công · Phép và đơn | Điều chỉnh tay quỹ nghỉ bù (có lý do) và chạy hết hạn lô | Đã có | Điều chỉnh tay & hết hạn lô trên `CompOffBalancesPanel` (`POST /comp-off/adjust`, `expire`) |
| `hrm.report.view` | Nhân sự & Công · Phép và đơn | Xem và xuất báo cáo đơn từ, nghỉ phép, làm thêm, công tác toàn tenant | Đã có | Toàn bộ 6 tab tại `/reports` (`GET /reports/*`); lưu ý tab `timesheet` đang gọi `/timesheet-board` |
| `hrm.overtime.classify` | Nhân sự & Công · Phép và đơn | Xem và sửa phân loại làm thêm / ca đêm của từng ca | Đã có | Tab `OvertimeClassifyPanel` trong `/leave?view=comp-off` (`PATCH /overtime-classifications/:id`) |
| `hrm.policy.view` | Nhân sự & Công · Phép và đơn | Xem chính sách làm thêm và nghỉ bù | Đã có | `/settings?view=overtime-comp` & `CompOffFundCard`. (Chú ý `HrmPolicyController` `/v1/policies` đang kiểm `hrm.manage` cần đổi về `hrm.policy.view`) |
| `hrm.policy.manage` | Nhân sự & Công · Phép và đơn | Tạo phiên bản chính sách làm thêm và nghỉ bù | Đã có | Lưu phiên bản tại `/settings?view=overtime-comp` (cần đồng bộ cho `HrmPolicyController`) |
| `hrm.request.read` | Nhân sự & Công · Phép và đơn | Xem đơn nghiệp vụ toàn tenant | Đã có | Cho phép vào `/approvals` ở chế độ chỉ đọc toàn bộ đơn các loại |
| `hrm.request.manage` | Nhân sự & Công · Phép và đơn | Tạo đơn thay nhân viên | Đã có | Quyền legacy vẫn được check ở `/approvals` & `Tạo đơn hộ` trên `/requests` (nên hợp nhất dần sang `create.behalf`) |
| `hrm.request.create.behalf` | Nhân sự & Công · Phép và đơn | Tạo đơn nghỉ phép, tăng ca, công tác, giải trình công hộ nhân viên trong phạm vi được cấu hình | Đã có | Nút Tạo đơn hộ tại `/requests`, tạo đơn kèm `onBehalfOfEmployeeId` theo rule proxy |
| `hrm.request.create.behalf.all` | Nhân sự & Công · Phép và đơn | Tạo đơn nghỉ phép, tăng ca, công tác, giải trình công hộ mọi nhân viên (không giới hạn phạm vi) | Đã có | Tạo đơn hộ toàn công ty không phụ thuộc rule proxy |
| `hrm.request.proxy.configure` | Nhân sự & Công · Phép và đơn | Cấu hình phạm vi tạo đơn hộ | Đã có | Tab `/settings?view=request-proxy` (`RequestProxyScreen`) |
| `hrm.advance.read` | Nhân sự & Công · Tạm ứng | Xem tạm ứng toàn tenant | Đã có | Cho phép vào `/approvals` và `AdvancesScreen` (`GET /salary-advance-requests*`) |
| `hrm.advance.disburse` | Nhân sự & Công · Tạm ứng | Giải ngân và lập lịch thu hồi ứng | Đã có | Giải ngân & sửa/hủy lịch thu hồi trong `AdvancesScreen` (route `/payroll/advances` đã redirect) |
| `hrm.timesheet.read` | Nhân sự & Công · Bảng công | Xem bảng công tổng hợp | Đã có | `/timekeeping`, `/attendance-monitor` (`ALL`), Dashboard thẻ kỳ công, `GET /timesheet-board`, `/timesheet-periods*`, `/timesheets*` |
| `hrm.timesheet.calculate` | Nhân sự & Công · Bảng công | Tạo kỳ và tính bảng công | Đã có | Nút Tính công tại `/timekeeping` (`POST /timesheet-months/:month/calculate`, `/timesheet-periods*`) |
| `hrm.timesheet.adjust` | Nhân sự & Công · Bảng công | Điều chỉnh bảng công | Đã có | Sửa công từng ngày trên `/timekeeping` (`POST /timesheet-months/:month/adjust`, `/timesheets/:id/adjust`) |
| `hrm.timesheet.lock` | Nhân sự & Công · Bảng công | Khóa bảng công | Đã có | Nút Chốt đơn từ & Chốt công (`POST /timesheet-months/:month/close-requests`, `close`, `/timesheet-periods/:id/lock`) |
| `hrm.timesheet.reopen` | Nhân sự & Công · Bảng công | Mở lại bảng công | Đã có | Nút Mở lại tháng công (`POST /timesheet-months/:month/reopen`, `/timesheet-periods/:id/reopen`) |
| `hrm.timesheet.export` | Nhân sự & Công · Bảng công | Xuất bảng công | Đã có | `GET /timesheet-periods/:id/export` (UI `/timekeeping` nút Xuất Excel hiện chưa kiểm action này) |
| `hrm.salary.read` | Nhân sự & Công · Tiền lương | Xem ngạch bậc và mức lương nhân viên | Đã có | Tab `grades`, `profiles` tại `/settings?view=payroll`; mở khóa trường lương ở hồ sơ & hợp đồng nhân viên |
| `hrm.salary.manage` | Nhân sự & Công · Tiền lương | Quản lý mức lương và ngạch bậc | Đã có | Tạo/sửa ngạch, bậc, hồ sơ lương tại `/settings?view=payroll` |
| `hrm.dependent.read` | Nhân sự & Công · Tiền lương | Xem hồ sơ người phụ thuộc toàn tenant | Đã có | `HrmDependentController` (`GET /v1/dependents*`), UI `/dependents` hiện redirect sang `/employees?view=dependents` (tab không tồn tại) |
| `hrm.dependent.manage` | Nhân sự & Công · Tiền lương | Ghi nhận và kết thúc đăng ký người phụ thuộc | Đã có | `HrmDependentController` (`POST/PATCH/terminate /v1/dependents*`) |
| `hrm.payroll.read` | Nhân sự & Công · Tiền lương | Xem bảng lương toàn tenant | Đã có | Thẻ kỳ lương trên Dashboard & toàn bộ API đọc `payroll-periods`, `payroll-runs`, `totals`, `items`, `trace`, `payslips` |
| `hrm.payroll.configure` | Nhân sự & Công · Tiền lương | Cấu hình công thức, thuế, bảo hiểm và tham số | Đã có | 4 tab con trong `/settings?view=payroll` (`formula`, `employee-params`, `trip-allowance`, `sod`) & `dry-run` |
| `hrm.payroll.calculate` | Nhân sự & Công · Tiền lương | Tạo kỳ và tính lương | Đã có | Tạo/xóa kỳ lương, thêm/hủy/tính lần lương (`PayrollScreen`, `HrmPayrollController`) |
| `hrm.payroll.adjust` | Nhân sự & Công · Tiền lương | Điều chỉnh thu nhập và khấu trừ | Đã có | Thêm/sửa/xóa khoản điều chỉnh trên lần tính lương (`POST/PATCH/DELETE /payroll-runs/:id/adjustments*`) |
| `hrm.payroll.finalize` | Nhân sự & Công · Tiền lương | Chốt lương và thu hồi tạm ứng | Đã có | Nút Chốt lương (`POST /payroll-runs/:id/finalize`) |
| `hrm.payroll.publish` | Nhân sự & Công · Tiền lương | Phát hành phiếu lương | Đã có | Nút Phát hành phiếu lương (`POST /payroll-runs/:id/payslips/generate`) |
| `hrm.payroll.pay` | Nhân sự & Công · Tiền lương | Ghi nhận chi trả | Đã có | Ghi nhận chi trả (`POST /payroll-totals/:id/record-payment`) |
| `hrm.payroll.export` | Nhân sự & Công · Tiền lương | Xuất dữ liệu thanh toán và đối soát | Đã có | Nút Xuất Excel & Xuất chi trả CSV (`GET /payroll-runs/:id/export`) |
| `hrm.automation.manage` | Nhân sự & Công · Vận hành HRM | Cấu hình lịch chạy tích phép | Đã có | Tab `/settings?view=approval` (routing) và tab con `automation` trong `/settings?view=operations` |
| `hrm.integration.manage` | Nhân sự & Công · Vận hành HRM | Cấu hình kết nối và theo dõi tích hợp | Đã có | Tab con `workflow` trong `/settings?view=operations` và 2 thẻ `ApprovalPolicyCard`, `LastResortApproverCard` trong `approval` |
| `hrm.audit.read` | Nhân sự & Công · Vận hành HRM | Xem nhật ký nghiệp vụ | Đã có | Tab con `audit` trong `/settings?view=operations` (`GET /v1/audit-logs`) |
| `hrm.fleet.read` | Nhân sự & Công · Lịch xe | Xem lịch xe công ty | Đã có | Tab Lịch xe tại `/fleet` (`GET /fleet/bookings`) |
| `hrm.fleet.manage` | Nhân sự & Công · Lịch xe | Quản lý danh mục xe và tài xế | Đã có | Tab `vehicles` & `drivers` tại `/fleet` (`POST/PATCH/DELETE /fleet/vehicles\|drivers`) |
| `hrm.read` | Nhân sự & Công · Truy cập | Vào HRM và xem danh mục dùng chung | Đã có | Truy cập tối thiểu HRM (`employee-options`, `shifts`, `time-settings`, `payroll-period-options`, `fleet/availability`, `attendance-monitor` base) |
| `hrm.manage` | Nhân sự & Công · Quản trị | Toàn quyền nghiệp vụ HRM trong tenant | Đã có | Mở toàn bộ `HRM_PERMISSION_ACTIONS`; tab `/settings?view=permissions` và toàn bộ `HrmPolicyController` |
| `hrm.employee.read.unit` | Nhân sự & Công · Nhân sự | Xem hồ sơ nhân viên trong đơn vị / đội nhóm được quản lý | Đề xuất mới | Bổ sung phạm vi cấp trưởng phòng/đơn vị (không phải cấp toàn tenant `hrm.employee.read`) cho `/employees` |
| `hrm.employee.deactivate` | Nhân sự & Công · Nhân sự | Cho nghỉ việc / ngừng kích hoạt hồ sơ nhân viên | Đề xuất tách chi tiết | Tách khỏi `hrm.employee.manage` cho nút Ngừng làm việc (`POST /employees/:id/deactivate`) |
| `hrm.employee.export` | Nhân sự & Công · Nhân sự | Xuất danh sách hồ sơ nhân viên | Đề xuất mới | Gắn cho nút Xuất Excel ở `/employees` để kiểm soát rò rỉ dữ liệu hàng loạt |
| `hrm.contract.read` | Nhân sự & Công · Nhân sự | Xem hợp đồng lao động nhân viên | Đề xuất tách chi tiết | Tách riêng tab Hợp đồng (`GET /employees/:id/contracts`) khỏi `hrm.employee.read` |
| `hrm.contract.manage` | Nhân sự & Công · Nhân sự | Tạo, sửa, kích hoạt, phụ lục và chấm dứt hợp đồng lao động | Đề xuất tách chi tiết | Tách khỏi `hrm.employee.manage` cho `HrmContractController` & `POST /employees/:id/contracts` (và kiểm kèm `hrm.salary.manage` khi sửa lương) |
| `hrm.position.read` | Nhân sự & Công · Nhân sự | Xem danh mục chức danh và mô tả công việc | Đề xuất mới | Gắn cho `GET /positions`, `GET /positions/:id/profile` thay vì dùng chung `hrm.employee.read`/`hrm.read` |
| `hrm.position.manage` | Nhân sự & Công · Nhân sự | Cấu hình mô tả công việc theo chức danh | Đề xuất tách chi tiết | Tách khỏi `hrm.employee.manage` cho `POST/PATCH/DELETE /positions/:id/profile` |
| `hrm.attendance.read.unit` | Nhân sự & Công · Ca và công | Xem chấm công và giám sát ngày của đơn vị mình | Đề xuất mới | Thay cho việc mượn `hrm.request.approve` để xem chấm công đội nhóm tại `/attendance-monitor` và `/timekeeping?view=data` |
| `hrm.attendance.export` | Nhân sự & Công · Ca và công | Xuất dữ liệu chấm công | Đề xuất mới | Gắn cho nút Xuất Excel trên `/attendance-monitor` và `/timekeeping?view=data` |
| `hrm.timesheet.read.unit` | Nhân sự & Công · Bảng công | Xem bảng công tổng hợp của đơn vị mình | Đề xuất mới | Cho phép trưởng đơn vị xem bảng công bộ phận ở `/timekeeping` và `/reports?view=timesheet` mà không lộ công toàn công ty |
| `hrm.leave.read.unit` | Nhân sự & Công · Phép và đơn | Xem quỹ phép và nghỉ bù của đơn vị mình | Đề xuất mới | Phục vụ trưởng bộ phận theo dõi quỹ phép/nghỉ bù nhân viên dưới quyền |
| `hrm.leave.run` | Nhân sự & Công · Phép và đơn | Chạy tích phép và chuyển phép thủ công | Đề xuất tách chi tiết | Tách khỏi `hrm.leave.manage` cho `POST /leave-accruals/run`, `POST /leave-carryovers/run\|expire` trên `LeaveSettingsScreen` |
| `hrm.leave.settle` | Nhân sự & Công · Phép và đơn | Tất toán quỹ phép khi nhân viên nghỉ việc | Đề xuất tách chi tiết | Tách khỏi `hrm.leave.manage` cho `leave-settlements/:id/schedule\|waive\|payout` |
| `hrm.request.read.unit` | Nhân sự & Công · Phép và đơn | Xem đơn từ của đơn vị / đội nhóm mình | Đề xuất mới | Tách khỏi `hrm.request.read` (toàn tenant) cho quản lý đơn vị |
| `hrm.request.config.manage` | Nhân sự & Công · Phép và đơn | Cấu hình loại đơn, lý do, hạn mức và quy tắc thời gian đơn | Đề xuất tách chi tiết | Khắc phục việc `request-reasons`, `request-quota`, `request-time-rules` & `HrmCustomRequestController` đang mượn chung `hrm.leave.manage` |
| `hrm.report.view.unit` | Nhân sự & Công · Báo cáo | Xem báo cáo chấm công, nghỉ phép, OT phạm vi đơn vị mình | Đề xuất mới | Bổ sung phạm vi đơn vị cho `/reports` thay vì chỉ toàn tenant |
| `hrm.report.export` | Nhân sự & Công · Báo cáo | Xuất file báo cáo nhân sự, phép, OT, công tác | Đề xuất tách chi tiết | Tách quyền xuất Excel tại `/reports` và `/leave` khỏi `hrm.report.view` / `hrm.leave.read` |
| `hrm.approval.policy.manage` | Nhân sự & Công · Vận hành HRM | Cấu hình luồng duyệt đơn, chính sách tự duyệt và duyệt dự phòng cuối | Đề xuất tách chi tiết | Thống nhất giao diện `/settings?view=approval` hiện đang chia rẽ giữa `hrm.automation.manage` và `hrm.integration.manage` |
| `hrm.role.manage` | Nhân sự & Công · Quản trị | Xem và đồng bộ vai trò mẫu phân quyền HRM | Đề xuất tách chi tiết | Tách quyền cho tab `/settings?view=permissions` thay vì bắt buộc quyền siêu quản trị `hrm.manage` |
| `hrm.payroll.period.manage` | Nhân sự & Công · Tiền lương | Tạo, sửa và xóa kỳ lương | Đã triển khai | Tách thao tác quản lý kỳ lương (`POST/PATCH/DELETE /payroll-periods*`) khỏi `hrm.payroll.calculate` |
| `hrm.payroll.run.cancel` | Nhân sự & Công · Tiền lương | Hủy lần tính lương nháp | Đã triển khai | Tách `POST /payroll-runs/:id/cancel` khỏi `hrm.payroll.calculate` để dễ kiểm soát sai sót |

---

<a id="permission-audit-procedure"></a>

### 2. Quy trình (`procedure-engine` · prefix `procedure.*` · route `/modules/procedure`)

#### 1. Menu, màn hình & tab

| Menu / Route | Màn hình / Tab | Mô tả chức năng | Quyền / Capability hiện kiểm soát |
|---|---|---|---|
| `/modules/procedure` (`apps/procedure-web/src/app/page.tsx`) | `ProcedureEngineScreen` (Khung chính phân hệ) | Tải dữ liệu từ `GET /v1/workspace`, `GET /v1/settings`, `GET /v1/organization-context`, điều hướng các view theo URL hash (`#workspace`, `#raci`, `#settings`; `#dashboard` và `#overview` tự chuyển hướng về `#workspace`). | `ProcedureAccessGuard` chỉ kiểm tra `module.access` (chỉ cần user có ít nhất 1 quyền `procedure.*` bất kỳ). |
| Sidebar: `Người dùng` -> `Hồ sơ xử lý` (`#workspace`, `#workspace/<instanceId>`) | `WorkspaceBoard` -> `CaseTable` (Tab `Cần tôi làm`, `Tôi theo dõi`, `Đã xử lý`; lọc nhóm `catalog.group`; chip `Tất cả` / `Đến hạn` / `Hoạt động`) | Danh sách và tìm kiếm hồ sơ quy trình, mở form tạo hồ sơ mới, xuất CSV, duyệt/từ chối hàng loạt. Có chế độ `Thu gọn` / `Mở rộng` để chia đôi màn hình với chi tiết hồ sơ. | Menu **không bị ẩn** theo quyền. Danh sách hồ sơ trả về lọc theo `isProcedureParticipant` (người tham gia), hoặc toàn tenant nếu có `procedure.instance.override`. |
| Khung chi tiết trong `#workspace` (`CaseLayoutA`: `CaseDetail`, `CaseFlow`, `CaseModal`, `StepDetailDialog`) | Chi tiết hồ sơ & Luồng bước RCSI + các khối chức năng (`AttributeForm`, `SubtaskPanel`, `AttachmentPanel`, `ChatPanel`, `HistoryPanel`, `LinkedPanel`, `FinanceVoucherCard`, `InstanceSource`) | Xem tiến trình từng bước theo vai S/C/A/R/I/E, điền/lưu dữ liệu biểu mẫu bước, thực hiện hành động duyệt/từ chối/trả lại/hoàn thành/thu hồi/huỷ, rã việc con bước E, gắn tài sản, yêu cầu vật tư, kiểm tồn kho, tải file, trao đổi `@mention`, xem lịch sử và phiếu Tài chính. | `GET /v1/instances/:instanceId` kiểm tra `isProcedureParticipant` hoặc `procedure.instance.override`. Từng thao tác kiểm tra theo RACI (`deriveProcedureAuthorization`) hoặc `isOverride`. |
| Component nhúng ngoài module (`ProcedureInstanceDrawer`) | Drawer chi tiết hồ sơ | Drawer cho phép phân hệ khác (như Workspace/Dashboard) mở nhanh hồ sơ theo `instanceId`. | `module.access` + `isProcedureParticipant` hoặc `procedure.instance.override`. |
| `/modules/procedure/assistant/form` (`apps/procedure-web/src/app/assistant/form/page.tsx`) | `ProcedureAssistantFormPage` (`ProcedureAssistantForm`) | Màn hình nhúng `iframe` cho Trợ lý AI mở form khởi tạo hồ sơ (`StartInstanceForm`) kèm dữ liệu điền sẵn (`?key=procedure.instance.create&rid=...`). | `module.access`; hiển thị form khi `workspace.permissions.canCreateInstances` (`procedure.instance.create`) = `true`. |
| Sidebar: `Thiết kế` -> `Ma trận RCSI` (`#raci`) | `RcsiBoard` + các modal thiết kế (`StepConfigDialog`, `AttributeEditor`, `GatewayEditor`, `BulkActionsDialog`, `BulkAssignDialog`, `DynamicApproverEditor`, `OrgPane`, `ArchivedDrawer`) | Thiết kế quy trình, gán vai R/C/S/I/I_A trên cây đơn vị/chức danh, cấu hình rẽ nhánh (Gateway), thuộc tính form, liên kết Tài chính, duyệt động, lưu trữ/công bố quy trình. | Menu **không bị ẩn** với user chỉ có `procedure.access`. Quy trình `published` hiển thị cho mọi user; `draft` và `archived` chỉ trả về nếu có `procedure.definition.manage` hoặc `procedure.definition.publish`. Nút chỉnh sửa cần `canManageDefinitions`; công bố/lưu trữ cần `canPublishDefinitions`. |
| Sidebar: `Quản trị` -> `Cài đặt` (`#settings`) | Khu vực cài đặt (`GroupCatalogEditor`) | Quản lý danh mục nhóm quy trình (`settings['catalog.group']`: thêm/sửa/xoá/sắp xếp nhóm hiển thị ở `#workspace` và `#raci`). | Menu **không bị ẩn** với user chỉ có `procedure.access`. `GET /v1/settings` chỉ kiểm `module.access`; nút `Lưu nhóm` (`PUT /v1/settings/catalog.group`) chặn server bằng `procedure.definition.manage`. |
| `#org-chart` (đã comment out khỏi `NAV` trong `procedure-engine-screen.tsx`) | `OrganizationBoard` | Giao diện cũ quản lý đơn vị và gán nhân sự tổ chức (chỉ mở được nếu gõ trực tiếp `#org-chart`; gọi `/api/procedure/v1/organization/*` không còn endpoint ở `procedure-api`). | Không kiểm quyền ẩn view; API đích không tồn tại. |
| `/modules/procedure/api/hello` (`apps/procedure-web/src/app/api/hello/route.ts`) | Route API mẫu của Next.js | Trả chuỗi `'Hello, from API!'`. | Không có nghiệp vụ phân quyền. |

---

#### 2. Các nút bấm & hành động nghiệp vụ (Buttons / Actions)

#### Cơ chế kiểm quyền chung hiện tại (`ProcedureAccessGuard` & `GET /v1/workspace`)
- `apps/procedure-api/src/app/procedure-access.guard.ts`: Không sử dụng `@RequirePermission` hay decorator kiểm quyền theo từng endpoint. Guard chỉ kiểm tra `module.access` (chỉ cần có bất kỳ 1 quyền `procedure.*`) rồi gán đúng 4 cờ vào `request.procedureActor`:
  - `canDesign` = `procedure.definition.manage`
  - `canPublish` = `procedure.definition.publish`
  - `canCreateInstances` = `procedure.instance.create`
  - `isOverride` = `procedure.instance.override`
- API không có `GET /v1/status` cho client; thay vào đó `GET /v1/workspace` trả về `permissions: { canManageDefinitions, canPublishDefinitions, canCreateInstances, canOverrideActions }`.
- `packages/contracts/identity/src/lib/tenant-authorization.ts`: `TENANT_ACTION_IMPLIES` và `expandTenantActions` **chưa có bất kỳ quy tắc suy diễn nào** cho nhóm `procedure.*` (người có `procedure.definition.manage` không tự suy diễn ra `procedure.access`).
- `packages/contracts/procedure-engine/src/lib/procedure-engine.contracts.ts` (dòng 1271–1285) vẫn còn mảng hằng `PROCEDURE_PERMISSIONS` cũ với 11 key (`procedure.definition.view`, `procedure.instance.view`, `procedure.instance.action`, `procedure.execution.manage`, ...) nhưng **không được gắn vào guard hay danh mục phân quyền thật**.

#### Nhóm 1: Khởi tạo & thao tác danh sách hồ sơ (`WorkspaceBoard`, `CaseTable`, `StartInstanceForm`, `ProcedureAssistantForm`)
- **Nút `+ Tạo hồ sơ` -> Form `StartInstanceForm` -> Nút `Khởi tạo` / `Gửi hồ sơ`** (`POST /v1/instances`, danh sách quy trình từ `GET /v1/definitions/startable`):
  - **Kiểm tra hiện tại**: UI ẩn nút nếu `!permissions.canCreateInstances`. Server kiểm tra `actor.canCreateInstances` (`procedure.instance.create`) VÀ (`actor.isOverride` hoặc người nộp nằm trong tập vai `S` của bước khởi tạo).
  - **Gộp quyền / thiếu tách riêng**: Chức năng **Tạo đơn hộ** (chọn ô `Người submit` là người khác trong `StartInstanceForm`, truyền `submitterUserId !== actor.userId`) đang kiểm chung bằng `procedure.instance.create`, chưa có quyền riêng để giới hạn ai được phép tạo hồ sơ hộ người khác.
- **Nút `Xuất Excel`** (trong `CaseTable`):
  - **Kiểm tra hiện tại**: Xuất file `.csv` trực tiếp ở client từ danh sách hồ sơ đang hiển thị. **Chưa có quyền/capability nào chặn**, mọi user vào được `#workspace` đều xuất được.
- **Nút `Duyệt hàng loạt` / `Từ chối hàng loạt`** (thanh chọn nhiều dòng trong `CaseTable` -> `POST /v1/instances/bulk-action`):
  - **Kiểm tra hiện tại**: Chỉ phụ thuộc quy trình đó có bật cờ `bulkActions` (`definitionAllowsBulkAction`) và user có quyền hành động (`approve`/`complete`/`reject`) trên từng hồ sơ hay không (hoặc `actor.isOverride`). **Chưa có action quyền cấp người dùng riêng** cho thao tác xử lý hàng loạt.

#### Nhóm 2: Xử lý từng bước & vòng đời hồ sơ (`CaseLayoutA`, `CaseDetail`, `CaseModal`, `ProcedureInstanceDrawer`, `AttributeForm`, `StepDetailDialog`, `InstanceAdminDialogs`, `ProcedureTaskApprovalController`)
- **Các nút xử lý bước (`Duyệt`, `Hoàn thành`, `Từ chối`, `Trả lại`, `Lưu ghi chú`)**:
  - Endpoint: `POST /v1/instances/:instanceId/actions` và cổng duyệt chung `POST /v1/tasks/:id/actions` (`APPROVE`, `REJECT`, `RETURN`).
  - **Kiểm tra hiện tại**: Kiểm tra `deriveProcedureAuthorization` theo vai RACI của chặng hiện tại (`S`/`E` -> `complete`; `C`/`A` -> `approve`/`reject`/`return`). Tuy nhiên nếu có `procedure.instance.override` (`actor.isOverride`), user có thể bấm tất cả các nút này trên **mọi hồ sơ, vượt cả RACI** (và bỏ qua cả ràng buộc chưa rã việc con của bước `E`).
- **Sửa & lưu giá trị trường biểu mẫu (`AttributeForm`, `StepDetailDialog`)**:
  - Endpoint: `PUT /v1/instances/:instanceId/attribute-values`.
  - **Kiểm tra hiện tại**: Chỉ cho phép sửa các key trong `editableAttributeKeys` (người có quyền `complete`/`approve` ở bước đang chạy, hoặc `actor.isOverride`).
- **Nút `Thu hồi` (`withdraw`)**:
  - Endpoint: `POST /v1/instances/:instanceId/actions` (`action: 'withdraw'`).
  - **Kiểm tra hiện tại**: Kiểm `authorization.canWithdraw` (người khởi tạo/submit khi hồ sơ còn ở bước đầu chưa có xử lý C/A tiếp theo, hoặc `actor.isOverride`).
- **Nút `Huỷ hồ sơ` (`cancel`, khi hồ sơ đang `running`)**:
  - Endpoint: `POST /v1/instances/:instanceId/actions` (`action: 'cancel'`).
  - **Kiểm tra hiện tại**: Server **chỉ cấp `cancel` khi `actor.isOverride` (`procedure.instance.override`) = `true`**. Chưa tách quyền `cancel` khỏi quyền can thiệp vượt RACI.
- **Nút `Huỷ hiệu lực` (trên hồ sơ đã `completed`/`rejected` trong `InstanceAdminDialogs` / `ProcedureEngineScreen` / `ProcedureInstanceDrawer`)**:
  - Endpoint: `POST /v1/instances/:instanceId/reverse`.
  - **Kiểm tra hiện tại**: Trên server cho phép `actor.isOverride` HOẶC (nếu là hồ sơ liên kết Workspace có cấu hình `engineReverseWho === 'admin_or_approver'`) người giữ vai `A`. Nhưng **trên UI**, biến `canReverse` đang khóa theo `workspace.permissions.canOverrideActions` (`procedure.instance.override`), khiến vai `A` không thấy nút dù cấu hình Workspace cho phép. Chưa có key quyền `reverse` riêng (thao tác này phát sự kiện hoàn tác sang Tài chính / HRM / Workspace).
- **Nút `Xoá hồ sơ` / `Xoá đơn` (`InstanceAdminDialogs`)**:
  - Endpoint: `POST /v1/instances/:instanceId/delete`.
  - **Kiểm tra hiện tại**: Kiểm `canDeleteProcedureInstance`: cho phép `actor.isOverride` (`procedure.instance.override`), hoặc tuỳ cấu hình `engineDeleteLinkedWho` cho vai `A` trên hồ sơ / người tạo trước khi có duyệt `C`/`A` (chặn nếu `completed` tuỳ policy). Chưa tách thành action `procedure.instance.delete`.
- **Nút `Đổi liên kết Workspace` (`RelinkWorkspaceDialog` trong `InstanceAdminDialogs`)**:
  - Endpoint: `POST /v1/instances/:instanceId/workspace-relink`.
  - **Kiểm tra hiện tại**: Kiểm `canRelinkProcedureWorkspace` (`isProcedureContributor` — bất kỳ người tham gia nào trừ S/I thuần tuý, hoặc `actor.isOverride`). Chưa có quyền riêng cho việc gắn/chuyển dự án hoặc đầu việc liên kết.
- **Mở chứng từ Tài chính (`Mở nhanh`, `Mở phiếu` trong `FinanceVoucherCard` / `FinanceVoucherPopup`)**:
  - **Kiểm tra hiện tại**: UI gọi `useFinanceAccess()` (`/api/finance/v1/capabilities`) để ẩn/hiện nút chuyển sang phân hệ Tài chính.

#### Nhóm 3: Thực thi bước E, vật tư, đính kèm, bình luận & uỷ quyền
- **Rã việc con (`SubtaskPanel`), gắn/đổi tài sản (`POST /v1/instances/:instanceId/asset`), lưu danh sách việc con (`POST .../subtasks`), huỷ việc con (`POST .../subtasks/:subtaskId/cancel`)**:
  - **Kiểm tra hiện tại**: Kiểm `authorization.canManageSubtasks` (`actor.isOverride` hoặc đang ở chặng `E` và user giữ vai `E`).
- **Hoàn thành việc con (`POST /v1/instances/:instanceId/subtasks/:subtaskId/complete`)**:
  - **Kiểm tra hiện tại**: `canManageSubtasks` hoặc chính `subtask.assigneeId === actor.userId`.
- **Yêu cầu vật tư (`POST /v1/instances/:instanceId/material-requests`, gọi từ `SubtaskPanel`; component `MaterialRequestPanel` hiện có file nhưng chưa được render trong UI)**:
  - **Kiểm tra hiện tại**: Nếu gửi kèm `subtaskId` kiểm `canManageSubtasks || isMine`; nếu theo bước kiểm `actor.isOverride || authorization.myRoles.length > 0` (trên backend, `myRoles.length > 0` gồm cả vai `I`).
- **Nút `Kiểm tra tồn kho` (`POST /v1/instances/:instanceId/material-check`)**:
  - **Kiểm tra hiện tại**: Chỉ kiểm `isProcedureParticipant` (hoặc `actor.isOverride`). Mọi người xem được hồ sơ đều bấm kiểm tồn kho được.
- **Tải tệp đính kèm & Bổ sung hồ sơ (`AttachmentPanel` -> `POST .../attachments` + `POST .../attachments/:attachmentId/complete`)**:
  - **Kiểm tra hiện tại**: Tải tệp bổ sung (`supplement: true`) kiểm `canSupplementProcedureInstance` (`isProcedureContributor` hoặc `actor.isOverride`); tải tệp thường ở bước kiểm `canManageSubtasks || availableActions.length > 0`; hoàn tất upload kiểm `row.uploaded_by === actor.userId`.
- **Gửi bình luận (`ChatPanel` -> `POST /v1/instances/:instanceId/comments`)**:
  - **Kiểm tra hiện tại**: Kiểm `isProcedureParticipant` (bao gồm cả vai `I` và người làm việc con) hoặc `actor.isOverride` khi hồ sơ `running`.
- **Uỷ quyền xử lý (`POST /v1/instances/:instanceId/delegations`)**:
  - **Kiểm tra hiện tại**: API backend tồn tại và kiểm `holdsStepRole` hoặc `actor.isOverride`, nhưng **hiện chưa có nút bấm hay màn hình tạo uỷ quyền trên UI** (UI mới chỉ hiển thị nhãn `· uỷ quyền từ ...` từ dữ liệu đã có).

#### Nhóm 4: Thiết kế quy trình (`#raci` — `RcsiBoard`) & Cài đặt (`#settings`)
- **Nút `+ Tạo quy trình`, `Nhân bản`, sửa bản nháp, gán vai RCSI, sửa bước/thuộc tính/gateway/duyệt động/duyệt hàng loạt, `Lưu nháp`, `Kiểm tra` (`POST /v1/definitions`, `PATCH /v1/definitions/:id`, `PATCH .../category`, `PATCH .../bulk-actions`, `POST .../validate`)**:
  - **Kiểm tra hiện tại**: UI ẩn/chặn thao tác sửa theo `canManageDefinitions`; server kiểm `actor.canDesign` (`procedure.definition.manage`).
  - **Lưu ý gộp quyền**: `PATCH .../category` (đổi nhóm) và `PATCH .../bulk-actions` (bật/tắt duyệt hàng loạt) sửa trực tiếp được cả quy trình đang **`published`** chỉ bằng `procedure.definition.manage` mà không cần `procedure.definition.publish`.
- **Nút `Sửa quy trình` (chuyển bản `published` về `draft`) & Nút `Tái kích hoạt` trong `ArchivedDrawer` (chuyển bản `archived` về `draft`)**:
  - Endpoint: `POST /v1/definitions/:definitionId/revise`.
  - **Kiểm tra hiện tại**: Kiểm **`actor.canDesign` (`procedure.definition.manage`)**, không kiểm `procedure.definition.publish` dù đang mở khoá lại bản đã công bố hoặc đã lưu trữ.
- **Nút `Công bố` (`POST /v1/definitions/:id/publish`) & Nút `Lưu trữ` (`POST /v1/definitions/:id/archive`)**:
  - **Kiểm tra hiện tại**: Cả hai đều kiểm `actor.canPublish` (`procedure.definition.publish`). Chưa tách quyền giữa công bố mới và ngừng dùng/lưu trữ.
- **Nút `Xoá` quy trình (`DELETE /v1/definitions/:definitionId`, dùng trên bản chưa có hồ sơ hoặc trong `ArchivedDrawer`)**:
  - **Kiểm tra hiện tại**: Server bắt buộc phải có **đồng thời cả `actor.canDesign` (`procedure.definition.manage`) VÀ `actor.isOverride` (`procedure.instance.override`)**. Chưa có quyền `procedure.definition.delete` độc lập.
- **Nút con mắt xem nhân sự thuộc chức danh/đơn vị trên cột ma trận `RcsiBoard`**:
  - **Kiểm tra hiện tại**: Mở modal danh sách thành viên + email từ `GET /v1/organization-context`, không kiểm quyền bổ sung.
- **Nút `Lưu nhóm` trong `#settings` (`GroupCatalogEditor` -> `PUT /v1/settings/catalog.group`)**:
  - **Kiểm tra hiện tại**: Chặn ở server bằng `actor.canDesign` (`procedure.definition.manage`), **chưa tách thành quyền cài đặt phân hệ riêng**.

---

#### 3. Dữ liệu hiển thị & phạm vi nhạy cảm (Displayed Data & Scopes)

1. **Bảng danh sách hồ sơ (`CaseTable` — dữ liệu từ `GET /v1/workspace`)**:
   - **Trường hiển thị**: Mã hồ sơ, tiêu đề, tên quy trình, nhóm quy trình, bước hiện tại, vai/người đang xử lý, người khởi tạo/submit hộ, trạng thái, hạn xử lý, chỉ báo quá hạn, số lượng việc con/tệp đính kèm, cờ `sourceType` (thủ công hay từ HRM/CRM/Workspace/Maintenance).
   - **Phạm vi hiện tại**:
     - `procedure.access`: Phạm vi **cá nhân tham gia** (`isProcedureParticipant`: người tạo, người submit hộ, người giữ bất kỳ vai S/C/A/R/I/E(x) ở bất kỳ bước nào, người được uỷ quyền, người giao/nhận việc con).
     - `procedure.instance.override`: Phạm vi **toàn tenant** (toàn bộ hồ sơ chưa xoá của mọi phòng ban).
   - **Lỗ hổng / thiếu tách quyền**:
     - **Chưa có phạm vi phòng ban/đơn vị**: Quản lý đơn vị không thể xem danh sách hồ sơ của nhân viên thuộc đơn vị mình nếu không tự nằm trong RACI của từng hồ sơ.
     - **Chưa tách quyền xem toàn tenant (`read_all`) khỏi `override`**: Để kiểm toán/giám sát hồ sơ toàn công ty buộc phải cấp `procedure.instance.override`, dẫn đến việc người giám sát có luôn toàn quyền duyệt hộ, huỷ, xoá và đảo ngược hồ sơ.

2. **Chi tiết hồ sơ, trường dữ liệu động, chứng từ Tài chính & nhật ký (`CaseLayoutA`, `AttributeForm`, `HistoryPanel`, `FinanceVoucherCard`, `InstanceSource`)**:
   - **Dữ liệu nhạy cảm**:
     - **Trường động kiểu tiền tệ (`money`) và thông tin ngân hàng thụ hưởng** (`counterpartyName`, `counterpartyAccountNo`, `counterpartyBank` — số tài khoản, ngân hàng, số tiền thanh toán/tạm ứng/chi phí). Lưu ý: khi tự động điền từ HRM (`payee-prefill.ts` gọi `/api/hrm/v1/employees/by-user/:userId/payee`), HRM có kiểm tra quyền nhạy cảm; nhưng **khi đã lưu vào `instance.attributeValues`**, mọi `isProcedureParticipant` của hồ sơ đều đọc được từ `GET /v1/instances/:id`.
     - **Tóm tắt nguồn liên kết (`sourceSummary`) & Chứng từ Tài chính (`financeVoucher`)**: Chứa mã chứng từ, số tiền, người hạch toán (`postedByName`), hoặc thông tin đơn nghỉ/ứng lương HRM, báo giá CRM. Tuy nút mở phiếu Tài chính ẩn theo `useFinanceAccess()`, phần thẻ tóm tắt mã phiếu + số tiền + người hạch toán vẫn hiển thị cho mọi người tham gia hồ sơ.
     - **Nhật ký lịch sử (`activity` trong `HistoryPanel`)**: Ghi nhận toàn bộ vết ai duyệt/từ chối/trả lại/huỷ/huỷ hiệu lực, thời điểm và lý do.
   - **Lỗ hổng / thiếu tách quyền**: Hiện **chưa có quyền che/lọc trường nhạy cảm hoặc audit** (`read_sensitive`, `audit.read`). Một người chỉ giữ vai `I` (Thông báo) ở một bước hoặc chỉ được giao 1 việc con `E(x)` vẫn xem được toàn bộ `attributeValues`, tệp đính kèm, lịch sử `activity`, bình luận và thẻ chứng từ Tài chính của cả hồ sơ.

3. **Cấu trúc quy trình & Dữ liệu tổ chức, nhân sự, kho (`RcsiBoard`, `StartInstanceForm`, `GET /v1/organization-context`, `GET /v1/asset-catalog`, `GET /v1/material-catalog`)**:
   - **Quy trình `published`**: Hiển thị cả chi tiết cấu trúc bước, biểu mẫu và ma trận RCSI cho mọi user vào `#raci`, chưa có quyền riêng để ẩn màn hình thiết kế. Quy trình `draft`/`archived` hiện chỉ lọc theo `canDesign || canPublish`.
   - **Dữ liệu cơ cấu tổ chức & email nhân sự (`GET /v1/organization-context`)**: Trả về toàn bộ cây đơn vị, chức danh và danh sách tất cả thành viên toàn tenant **kèm `displayName` và `email`** cho mọi user có `module.access` (chưa lọc theo phạm vi hay quyền riêng; modal xem chức danh trên `#raci` hiển thị trực tiếp danh sách nhân sự + email).
   - **Danh mục tài sản & tồn kho vật tư (`GET /v1/asset-catalog`, `GET /v1/material-catalog`)**: Trả về toàn bộ danh mục tài sản và số lượng tồn kho vật tư cho mọi user có `module.access`, chưa kiểm quyền xem tồn kho/vật tư riêng bên Quy trình.

4. **Dashboard / Báo cáo**:
   - Không còn màn hình dashboard riêng (`#dashboard`/`#overview` đều chuyển hướng về `#workspace`). Số liệu tổng hợp chỉ là bộ đếm trên tab `CaseTable` (`Cần tôi làm`, `Tôi theo dõi`, `Đã xử lý`, `Đến hạn`) trong phạm vi `workspace.instances` mà user nhìn thấy, cùng thao tác xuất CSV (`Xuất Excel`) chưa kiểm quyền.

---

#### 4. Đối chiếu `TENANT_PERMISSION_ACTIONS` hiện tại & Đề xuất bổ sung/tách quyền

| Key (hiện có hoặc đề xuất) | Group | Label tiếng Việt | Trạng thái | Ghi chú ánh xạ UI & API |
|---|---|---|---|---|
| `procedure.access` | Quy trình | Vào Quy trình, xem quy trình đã công bố và xử lý hồ sơ theo vai RACI | Đã có | Ánh xạ `module.access` trong `ProcedureAccessGuard`; truy cập `#workspace`, xem và xử lý hồ sơ tham gia theo RACI (`GET /v1/workspace`, `GET /v1/instances/:id`, `POST .../actions`, `PUT .../attribute-values`, bình luận, đính kèm, `GET/POST /v1/tasks/*`). Cần bổ sung quy tắc trong `TENANT_ACTION_IMPLIES` để các quyền cao hơn tự suy diễn ra `procedure.access`. |
| `procedure.definition.manage` | Quy trình | Thiết kế quy trình, phân vai RACI và cấu hình | Đã có | Hiện kiểm `actor.canDesign`: xem draft/archived, `POST/PATCH /v1/definitions`, `PATCH .../category`, `PATCH .../bulk-actions`, `POST .../validate`, `POST .../revise`, `PUT /v1/settings/:key`, và kết hợp `override` để `DELETE /v1/definitions/:id`. Cần tách phần cài đặt phân hệ và xoá định nghĩa ra riêng. |
| `procedure.definition.publish` | Quy trình | Công bố và lưu trữ quy trình | Đã có | Hiện kiểm `actor.canPublish`: `POST /v1/definitions/:id/publish` và `archive`, kèm xem quy trình draft/archived. Cần thu hẹp về công bố nếu tách riêng `archive`. |
| `procedure.instance.create` | Quy trình | Khởi tạo hồ sơ (vẫn kiểm tra vai S) | Đã có | Hiện kiểm `actor.canCreateInstances`: hiển thị nút `+ Tạo hồ sơ`, `/modules/procedure/assistant/form`, `GET /v1/definitions/startable`, `POST /v1/instances`. Hiện đang gộp cả tạo hồ sơ hộ người khác. |
| `procedure.instance.override` | Quy trình | Can thiệp hồ sơ vượt phân vai RACI, xóa hồ sơ | Đã có | Hiện kiểm `actor.isOverride`: bỏ qua kiểm tra vai S/R/C/A/I/E trên mọi bước, xem toàn bộ hồ sơ tenant, `cancel`, `reverse`, `delete` hồ sơ và cùng `canDesign` để `DELETE /v1/definitions/:id`. Nên thu hẹp đúng vai trò xử lý/phê duyệt vượt RACI, tách các quyền xem/huỷ/xoá/đảo ngược ra riêng. |
| `procedure.definition.read` | Quy trình | Xem ma trận RCSI và danh sách quy trình (bao gồm nháp, lưu trữ) | Đề xuất mới | Kiểm soát hiển thị tab `#raci` (hiện ai có `procedure.access` cũng mở được `#raci`) và quyền đọc quy trình `draft`/`archived` ở chế độ chỉ đọc mà không cần cấp `manage` hay `publish`. |
| `procedure.definition.archive` | Quy trình | Lưu trữ và tái kích hoạt quy trình | Đề xuất tách chi tiết | Tách nút `Lưu trữ` (`POST /v1/definitions/:id/archive` đang dùng `publish`) và `Tái kích hoạt` bản lưu trữ (`POST /v1/definitions/:id/revise` đang dùng `manage`) thành quyền vòng đời lưu trữ riêng. |
| `procedure.definition.delete` | Quy trình | Xoá quy trình | Đề xuất tách chi tiết | Tách thao tác xoá trên `RcsiBoard` / `ArchivedDrawer` (`DELETE /v1/definitions/:definitionId`) khỏi yêu cầu gộp cả `procedure.definition.manage` + `procedure.instance.override`. |
| `procedure.settings.manage` | Quy trình | Cấu hình danh mục và cài đặt phân hệ Quy trình | Đề xuất tách chi tiết | Kiểm soát hiển thị tab `#settings` (`GroupCatalogEditor`) và `PUT /v1/settings/:key` (hiện đang dùng chung `procedure.definition.manage`). |
| `procedure.instance.create_behalf` | Quy trình | Khởi tạo hồ sơ hộ người khác | Đề xuất tách chi tiết | Kiểm soát ô chọn `Người submit` khác bản thân trong `StartInstanceForm` và điều kiện `submitterUserId !== actor.userId` tại `POST /v1/instances` (hiện gộp trong `procedure.instance.create`). |
| `procedure.instance.read_unit` | Quy trình | Xem hồ sơ trong phạm vi đơn vị/phòng ban quản lý | Đề xuất mới | Mở rộng bộ lọc `GET /v1/workspace` và `GET /v1/instances/:id` (chỉ đọc) cho quản lý đơn vị xem hồ sơ của nhân sự thuộc đơn vị mình mà không cần nằm trong RACI. |
| `procedure.instance.read_all` | Quy trình | Xem toàn bộ hồ sơ toàn đơn vị/tenant (chỉ đọc) | Đề xuất tách chi tiết | Tách quyền xem/giám sát toàn tenant trong `GET /v1/workspace` và `GET /v1/instances/:id` khỏi `procedure.instance.override` để không trao kèm quyền duyệt/xoá. |
| `procedure.instance.export` | Quy trình | Xuất danh sách hồ sơ ra CSV | **Đã triển khai** | Kiểm tra quyền riêng khi xuất và lọc lại theo phạm vi xem hồ sơ trên server. |
| `procedure.instance.bulk_act` | Quy trình | Duyệt hoặc từ chối hồ sơ hàng loạt | Đề xuất mới | Kiểm soát các nút `Duyệt hàng loạt` / `Từ chối hàng loạt` trên `CaseTable` và endpoint `POST /v1/instances/bulk-action` (hiện chỉ kiểm cấu hình quy trình, chưa kiểm quyền user). |
| `procedure.instance.cancel` | Quy trình | Huỷ hồ sơ đang chạy | Đề xuất tách chi tiết | Tách nút `Huỷ hồ sơ` (`POST /v1/instances/:id/actions` với `action: 'cancel'`) khỏi `procedure.instance.override`. |
| `procedure.instance.reverse` | Quy trình | Huỷ hiệu lực hồ sơ đã hoàn tất hoặc bị từ chối | Đề xuất tách chi tiết | Tách nút `Huỷ hiệu lực` (`POST /v1/instances/:id/reverse`, có tác động hoàn tác sang Tài chính/HRM/Workspace) khỏi `procedure.instance.override` và đồng bộ hiển thị nút trên UI với cấu hình Workspace. |
| `procedure.instance.delete` | Quy trình | Xoá hồ sơ quy trình | Đề xuất tách chi tiết | Tách nút `Xoá hồ sơ` / `Xoá đơn` (`POST /v1/instances/:id/delete`) khỏi `procedure.instance.override`. |
| `procedure.instance.relink_workspace` | Quy trình | Gắn hoặc đổi liên kết dự án/đầu việc Workspace | Đề xuất mới | Kiểm soát nút `Đổi liên kết Workspace` (`RelinkWorkspaceDialog` -> `POST /v1/instances/:id/workspace-relink`), hiện cho phép mọi contributor trên hồ sơ. |
| `procedure.instance.delegate` | Quy trình | Uỷ quyền xử lý bước quy trình | Đề xuất mới | Kiểm soát API `POST /v1/instances/:id/delegations` (và UI uỷ quyền khi triển khai). |
| `procedure.subtask.manage` | Quy trình | Rã, huỷ việc con và gắn tài sản trên bước thực hiện | Đề xuất mới | Kiểm soát `POST .../subtasks`, `POST .../subtasks/:subtaskId/cancel`, `POST .../asset` khi cần phân quyền quản lý thực thi ngoài RACI mặc định. |
| `procedure.material.request` | Quy trình | Kiểm tra tồn kho và gửi yêu cầu vật tư từ hồ sơ | Đề xuất mới | Kiểm soát nút `Kiểm tra tồn kho` (`POST .../material-check`), tạo yêu cầu vật tư (`POST .../material-requests`) và tra cứu `GET /v1/material-catalog` (hiện backend mở cho mọi participant / `myRoles` gồm cả vai `I`). |
| `procedure.instance.read_sensitive` | Quy trình | Xem thông tin tài chính, tiền tệ và tài khoản thụ hưởng trên hồ sơ | Đề xuất mới | Che/lọc trường kiểu `money`, tài khoản ngân hàng thụ hưởng, tóm tắt nguồn `sourceSummary` và số tiền chứng từ `FinanceVoucherCard` đối với vai `I` hoặc người chỉ tham gia 1 việc con. |
| `procedure.audit.read` | Quy trình | Xem nhật ký lịch sử xử lý và vết thay đổi hồ sơ | Đề xuất mới | Kiểm soát hiển thị `HistoryPanel` (`instance.activity`) ở mức nhạy cảm (ai duyệt/từ chối/huỷ/đảo ngược và lý do) khi tách quyền giám sát/kiểm toán. |

---

<a id="permission-audit-maintenance"></a>

### 3. Bảo trì (`maintenance` · prefix `maintenance.*` · route `/modules/maintenance`)

#### 1. Menu, màn hình & tab

Cổng giao diện `apps/maintenance-web` phục vụ route chính `/modules/maintenance` (`apps/maintenance-web/src/app/page.tsx`) và chuyển tab qua hash (`useHashView` trong `packages/features/maintenance/src/lib/maintenance-screen.tsx`). Backend (`apps/maintenance-api`) không có endpoint `/v1/status`; giao diện nhận cờ quyền qua `GET /api/maintenance/v1/workspace` (`permissions: { canManageSchedules, canManageOccurrences }`), suy ra từ `MaintenanceAccessGuard` (`apps/maintenance-api/src/app/maintenance-access.guard.ts`).

| Menu / Route | Màn hình / Tab | Mô tả chức năng | Quyền / Capability hiện kiểm soát |
|---|---|---|---|
| `/modules/maintenance` (`#dashboard`, mặc định) | **Tổng quan** (`MaintenanceOverview`) | Hiển thị cảnh báo phiếu lỗi điều phối (`DispatchFailureBanner`), dải 5 chỉ số (`StatStrip`), khung **Việc cần làm** (`WorkQueue` gồm 4 tab con: `Tất cả`, `Bảo trì định kỳ`, `Sự cố`, `Của tôi`), và khung **Lịch bảo trì** dạng lịch tháng thu gọn (`SchedulePanel` -> `MaintenanceCalendar variant="summary"`). | Xem màn hình: `maintenance.read`. Nút tạo lịch: `canManageSchedules` (`maintenance.manage`). Nút ghi nhận sự cố và thao tác trên dòng việc: `canManageOccurrences` (`maintenance.occurrence.manage`). |
| `/modules/maintenance#matrix` (Nhóm `Vận hành` -> `Ma trận bảo trì`) | **Ma trận bảo trì** (`MaintenanceMatrixBoard`) + `MatrixAssetDrawer` + `MatrixBulkDialog` + `MatrixImportDialog` | Bảng thiết bị × chu kỳ (tick bật/tắt chu kỳ, chọn ngày đến hạn đầu tiên, mức ưu tiên, người phụ trách, quy trình áp dụng); lọc theo từ khoá/trạng thái/đơn vị/ưu tiên; Excel mẫu & nhập Excel; thao tác hàng loạt; ngăn chi tiết thiết bị (`MatrixAssetDrawer`) có 2 tab con: `Đầu việc (Kho)` (`AssetTaskPanel`) và `Phiếu gần đây`. | Xem bảng, lọc, tải file mẫu Excel và mở `MatrixAssetDrawer`: `maintenance.read`. Toàn bộ chức năng thêm thiết bị, sửa ô, nhập Excel, gán hàng loạt, bảo trì ngay, gỡ thiết bị, lưu ma trận: `canManageSchedules` (`maintenance.manage`). |
| `/modules/maintenance#schedules` (Nhóm `Vận hành` -> `Lịch bảo trì`) | **Lịch bảo trì** (`MaintenanceSchedulesTable` + `MaintenanceCalendar`) | Có 2 chế độ xem: `Danh sách` (bộ lọc chip trạng thái `Tất cả` / `Đang chạy` / `Tạm dừng` / `Bản nháp` / `Cần chú ý`, lọc ưu tiên, bảng lịch) và `Lịch` (lưới `Tháng` / `Tuần`, lọc theo màu trạng thái, bấm ngày mở `DayDialog`). Kèm dialog `ScheduleCreateDialog`, `ScheduleEditDialog`, `ScheduleProcedureDialog`. | Xem danh sách/lịch và lọc: `maintenance.read`. Tạo, sửa, tạm dừng, chạy lại/kích hoạt, bỏ qua kỳ tới, chọn lại quy trình, xoá lịch: `canManageSchedules` (`maintenance.manage`). |
| `/modules/maintenance#occurrences` (Nhóm `Vận hành` -> `Phiếu phát sinh`) | **Phiếu phát sinh** (`MaintenanceOccurrences` + `OccurrenceDetail` + `IncidentForm`) | Danh sách phiếu định kỳ & sự cố; lọc nhanh (`Tất cả`, `Đang mở`, `Quá hạn`, `Đến hạn 7 ngày`, `Giao cho tôi`, `Bị từ chối`), lọc theo loại/trạng thái/ưu tiên/thiết bị/khoảng ngày hạn; ngăn chi tiết phiếu (`OccurrenceDetail`) xem tiến độ Quy trình, đầu việc checklist, timeline sự kiện, tệp đính kèm. | Xem danh sách và ngăn chi tiết: `maintenance.read`. Ghi nhận sự cố, giao/đổi người phụ trách, hoàn thành, gửi lại quy trình, thử lại gửi phiếu lỗi, gỡ tệp: `canManageOccurrences` (`maintenance.occurrence.manage`). Đóng tay phiếu khi Quy trình chưa xong (`OverrideCompleteDialog`): `canManageSchedules` (`maintenance.manage`). |
| `/modules/maintenance#history` và `#history/<id>` (Nhóm `Vận hành` -> `Lịch sử`) | **Lịch sử bảo trì** (`MaintenanceHistory` + `OccurrenceDetail`) | Nhật ký toàn bộ phiếu (cả đã đóng và chưa đóng) phân trang con trỏ từ server, lọc từ khoá/loại/trạng thái/thiết bị/khoảng ngày hạn, hiển thị thống kê `tổng số` / `đã hoàn thành` / `đúng hạn %`, cột `Người phụ trách / thực hiện` (đối chiếu từ Quy trình), mở chi tiết phiếu (`OccurrenceDetail`, hỗ trợ deep-link từ thông báo/linkable). | Xem danh sách, lọc, tải thêm và mở chi tiết: `maintenance.read`. Cột người thực hiện phụ thuộc phiên người dùng ở `/api/procedure/v1/workspace`. Các thao tác xử lý trong `OccurrenceDetail`: `maintenance.occurrence.manage` và `maintenance.manage` (nút đóng tay override). |
| `/modules/maintenance#settings` (Nhóm `Quản trị` -> `Cài đặt`) | **Cài đặt** (`ModuleSettingsView` -> `FrequencyCatalogEditor`) | Quản lý danh mục **Tần suất bảo trì** (`catalog.frequency`): tìm kiếm, thêm/sửa/xoá tần suất, bật/tắt kích hoạt, đổi thứ tự, xem số lịch đang dùng. | Vào tab Cài đặt và xem danh mục: `maintenance.read` (menu không ẩn với người chỉ đọc, dùng `readOnly={!canManage}`). Lưu cấu hình: `canManageSchedules` (`maintenance.manage`). |
| `/modules/maintenance/assistant/form` | **Form nhúng Trợ lý** (`MaintenanceAssistantFormPage` -> `IncidentAssistantForm`) | Render `IncidentForm` ở chế độ nhúng trong iframe card Trợ lý, nhận bản nháp từ chat để ghi nhận sự cố. | Kiểm tra quyền trước qua `GET /api/maintenance/v1/assistant/actions` (`maintenance.incident.create` yêu cầu `maintenance.occurrence.manage`); khi lưu gọi `POST /v1/occurrences/incidents`. |
| `/api/hello` (`apps/maintenance-web/src/app/api/hello/route.ts`) | Route API mẫu Next.js | Trả chuỗi tĩnh `'Hello, from API!'`, không phục vụ nghiệp vụ Bảo trì. | Không có kiểm tra quyền (route mặc định của template Next.js). |
| Tích hợp Portal (`apps/web/src/app/(tenant)/dashboard/page.tsx`) & Linkable | Card `Bảo trì` + bảng `Sự cố bảo trì của bạn` + API `v1/linkable/*` | Portal hiển thị số lịch đang chạy, sắp đến hạn và các sự cố mở liên quan đến người dùng; Workspace gọi `v1/linkable/kinds\|search\|resolve` để gắn phiếu bảo trì làm đối tượng liên quan. | Kiểm tra quyền `maintenance.read` ở `MaintenanceAccessGuard` khi gọi `GET /v1/workspace` và `GET /v1/linkable/*`. |

---

#### 2. Các nút bấm & hành động nghiệp vụ (Buttons / Actions)

Tất cả request `GET` và `PUT /v1/me/dashboard-cards` chỉ đòi `maintenance.read` ở `MaintenanceAccessGuard`. Mọi mutation còn lại chỉ phân nhánh theo 2 nhóm đường dẫn: chứa `/occurrences` -> đòi `maintenance.occurrence.manage`, còn lại -> đòi `maintenance.manage`.

**Màn hình Tổng quan (`maintenance-screen.tsx`, `maintenance-overview.tsx`)**
- **`Làm mới`**: Gọi `GET /v1/workspace` và `GET /v1/matrix` — Hiện mở cho mọi người có `maintenance.read`.
- **`Tạo lịch bảo trì`**: Mở `ScheduleCreateDialog`, gửi `POST /v1/schedules` — Ẩn trên UI nếu `!canManageSchedules`; API chặn bằng `maintenance.manage`.
- **`Ghi nhận sự cố`**: Mở `IncidentForm`, gửi `POST /v1/occurrences/incidents` (và tải tệp lên `POST /v1/occurrences/:id/attachments`) — Ẩn trên UI nếu `!canManageOccurrences`; API chặn bằng `maintenance.occurrence.manage`.
- **Banner lỗi điều phối (`DispatchFailureBanner`)**:
  - `Mở lịch bảo trì`: Điều hướng sang `#schedules` — Ẩn nếu `!canManageSchedules`.
  - `Xem danh sách`: Điều hướng sang `#history` lọc `status=failed` — Mở cho `maintenance.read`.
  - `Thử lại` / `Thử lại N phiếu`: Gọi lần lượt `POST /v1/occurrences/:id/redispatch` — Ẩn nếu `!canManageOccurrences`; API chặn bằng `maintenance.occurrence.manage`.
- **Danh sách `Việc cần làm` (`WorkRow`)**:
  - Bấm tiêu đề phiếu: Mở chi tiết tại `#history/<id>` — `maintenance.read`.
  - `Thử lại`: Gọi `POST /v1/occurrences/:id/redispatch` — Ẩn nếu `!canManageOccurrences`; API chặn bằng `maintenance.occurrence.manage`.
  - `Gửi lại`: Mở `ResubmitDialog`, gửi `POST /v1/occurrences/:id/resubmit` — Ẩn nếu `!canManageOccurrences`; API chặn bằng `maintenance.occurrence.manage`.
  - `Hoàn thành`: Mở `CompleteOccurrenceDialog`, gửi `POST /v1/occurrences/:id/complete` (và `POST /v1/occurrences/:id/attachments` nếu đính kèm tệp) — Ẩn nếu `!canManageOccurrences`; API chặn bằng `maintenance.occurrence.manage`.
- **Các thẻ `StatStrip`, tab `Việc cần làm`, `Mở danh sách đầy đủ`, `Xem kế hoạch`, `DayDialog` -> `Mở phiếu`**: Chuyển tab/bộ lọc — Mở cho `maintenance.read`.

**Màn hình Ma trận bảo trì (`maintenance-matrix.tsx`, `matrix-asset-drawer.tsx`, `matrix-bulk-dialog.tsx`, `matrix-import-dialog.tsx`)**
- **`Excel` -> `Tải file mẫu`**: Sinh file `Mau_Nhap_Ma_Tran_Bao_Tri.xlsx` phía trình duyệt (`XLSX.writeFile`) — Không kiểm tra `canManage`, ai có `maintenance.read` đều tải được.
- **`Excel` -> `Nhập từ file Excel` -> `Nạp X/Y dòng vào ma trận`**: Đọc `.xlsx/.xls`, nếu có thiết bị mới chưa nằm trên ma trận thì gọi `POST /v1/schedules` (`activate: false`), đồng thời nạp nháp vào bảng ma trận — Ẩn trên UI nếu `!canManage`; API chặn bằng `maintenance.manage`.
- **`Thêm thiết bị từ Kho…` (`SearchableSelect`)**: Tạo lịch nháp qua `POST /v1/schedules` (`activate: false`) — Ẩn nếu `!canManage`; API chặn bằng `maintenance.manage`.
- **Chỉnh sửa trực tiếp trên lưới** (tick/bỏ tick chu kỳ, chọn `Ngày đến hạn đầu tiên` / `Chọn nhanh, xem trước`, đổi `Ưu tiên`, `Người phụ trách`, `Quy trình khi tạo phiếu`): Sửa nháp client — Disable/chuyển thành chữ tĩnh nếu `!canManage`.
- **`Bỏ thay đổi` & `Lưu thay đổi`**: Lưu thay đổi gọi `POST /v1/matrix` (tạo mới, bật lại, tạm dừng hoặc cập nhật lịch) — Ẩn nếu `!canManage`; API chặn bằng `maintenance.manage`.
- **Thanh chọn nhiều dòng**:
  - `Gán lịch hàng loạt` (`MatrixBulkDialog` -> `Áp cho N thiết bị`): Áp vào bảng nháp — Ẩn nếu `!canManage`.
  - `Bảo trì ngay` (`ConfirmDialog` -> `Tạo phiếu`): Gọi `POST /v1/matrix/:assetCode/run` cho từng thiết bị — Ẩn nếu `!canManage`; API chặn bằng `maintenance.manage`.
  - `Gỡ khỏi ma trận` (`ConfirmDialog` -> `Gỡ thiết bị`): Gọi `DELETE /v1/matrix/:assetCode` (lưu trữ toàn bộ lịch của thiết bị) — Ẩn nếu `!canManage`; API chặn bằng `maintenance.manage`.
- **Bấm tên thiết bị -> Ngăn chi tiết thiết bị (`MatrixAssetDrawer`)**:
  - Tab `Đầu việc (Kho)` (`GET /v1/assets/:code/tasks`), tab `Phiếu gần đây` (`GET /v1/occurrences/history`), nút `Xem toàn bộ lịch sử`, link `Khai báo đầu việc trong Kho` / `Sửa trong Kho` — Mở cho mọi người có `maintenance.read`.

**Màn hình Lịch bảo trì (`maintenance-schedules.tsx`, `schedule-dialogs.tsx`)**
- **Chuyển chế độ `Danh sách` / `Lịch`, tìm kiếm, lọc trạng thái/ưu tiên, điều hướng tháng/tuần/`Hôm nay`, bấm ngày mở `DayDialog`**: Mở cho `maintenance.read`. Riêng nút `Mở lịch` trong `DayDialog` kiểm `canManage`.
- **`Tạo lịch bảo trì`** (`ScheduleCreateDialog` -> `Tạo lịch`): Gọi `POST /v1/schedules` — Ẩn nếu `!canManage`; API chặn bằng `maintenance.manage`.
- **`Tạm dừng` / `Chạy lại` / `Kích hoạt`** (trên từng dòng hoặc thanh chọn nhiều dòng): Gọi `PATCH /v1/schedules/:id` (`{ status: 'paused' | 'active' }`) — Ẩn nếu `!canManage`; API chặn bằng `maintenance.manage`.
- **`Sửa lịch`** (`ScheduleEditDialog` -> `Lưu thay đổi`): Gọi `PATCH /v1/schedules/:id` (đổi quy trình, người phụ trách, ưu tiên, tuỳ chọn kích hoạt/chạy lại) — Ẩn nếu `!canManage`; API chặn bằng `maintenance.manage`.
- **`Chọn lại quy trình`** (nút trên dòng, trên banner cảnh báo `Cần chú ý`, trên thanh chọn nhiều -> `ScheduleProcedureDialog` -> `Áp dụng quy trình`): Gọi `PATCH /v1/schedules/:id` — Ẩn nếu `!canManage`; API chặn bằng `maintenance.manage`.
- **`Bỏ qua kỳ tới`** (menu `...` trên dòng hoặc thanh chọn nhiều): Gọi `POST /v1/schedules/:id/skip` — Ẩn nếu `!canManage`; API chặn bằng `maintenance.manage`.
- **`Xoá lịch`** (menu `...` trên dòng, disable trên UI nếu lịch đã sinh phiếu): Gọi `DELETE /v1/schedules/:id` — Ẩn nếu `!canManage`; API chặn bằng `maintenance.manage` (chưa tách quyền xoá riêng khỏi sửa lịch).

**Màn hình Phiếu phát sinh (`maintenance-occurrences.tsx`), Lịch sử (`maintenance-history.tsx`) & Chi tiết phiếu (`occurrence-parts.tsx`, `occurrence-procedure.tsx`, `incident-form.tsx`, `assignee-picker.tsx`)**
- **`Làm mới`**, **`Tải thêm`** (ở Lịch sử), bộ lọc tìm kiếm/nhanh/trạng thái/loại/ưu tiên/thiết bị/ngày, mở `OccurrenceDetail`, sắp xếp timeline (`Mới trước` / `Cũ trước`), link `Mở hồ sơ Quy trình`: Mở cho `maintenance.read`.
- **`Ghi nhận sự cố`** (`IncidentForm` ở màn chính & `/assistant/form`):
  - Kiểm tra xe & tài xế trống khi chọn xe công ty: `GET /v1/fleet/availability` (`maintenance.read`).
  - Lưu sự cố: `POST /v1/occurrences/incidents` (`canManageOccurrences` -> `maintenance.occurrence.manage`).
  - Tải tệp đính kèm hiện trường: `POST /v1/occurrences/:id/attachments` (`maintenance.occurrence.manage`).
- **Giao / đổi / bỏ `Người phụ trách`** (`AssigneeCell` trong bảng Phiếu phát sinh & `AssigneeSelect` trong `OccurrenceDetail`): Gọi `PATCH /v1/occurrences/:id/assignee` — Disable/chỉ hiển thị tên nếu `!canManageOccurrences`; API chặn bằng `maintenance.occurrence.manage` (chưa tách quyền giao việc riêng).
- **`Hoàn thành` / `Hoàn thành phiếu`** (trên dòng bảng hoặc trong `OccurrenceDetail`): Gọi `POST /v1/occurrences/:id/complete` (không `override`) và `POST /v1/occurrences/:id/attachments` — Ẩn nếu `!canManageOccurrences`; API chặn bằng `maintenance.occurrence.manage`.
- **`Thử lại` / `Thử lại tạo phiếu`**: Gọi `POST /v1/occurrences/:id/redispatch` — Ẩn nếu `!canManageOccurrences`; API chặn bằng `maintenance.occurrence.manage`.
- **`Gửi lại` / `Gửi lại quy trình`** (`ResubmitDialog`): Gọi `POST /v1/occurrences/:id/resubmit` — Ẩn nếu `!canManageOccurrences`; API chặn bằng `maintenance.occurrence.manage`.
- **`Đóng tay (quản trị)`** (`OverrideCompleteDialog` -> `Đóng tay phiếu`): Gọi `POST /v1/occurrences/:id/complete` với `{ override: true, note }` — Chỉ hiện khi `canManageOccurrences && canManageSchedules`; server kiểm tra `actor.canManage` (`maintenance.manage`) trong `MaintenanceApplication.completeOccurrence` (chưa có key quyền override riêng).
- **Tệp đính kèm trong `OccurrenceDetail`**:
  - `Mở / Tải`: Gọi `GET /v1/occurrences/:id/attachments/:attachmentId/download` — Mở cho mọi người có `maintenance.read`.
  - `Gỡ tệp` (icon thùng rác khi phiếu chưa đóng): Gọi `DELETE /v1/occurrences/:id/attachments/:attachmentId` — Ẩn nếu `!canManageOccurrences`; API chặn bằng `maintenance.occurrence.manage` (chưa tách quyền xoá tệp riêng).

**Màn hình Cài đặt (`maintenance-screen.tsx`, `frequency-catalog-editor.tsx`)**
- **`Thêm tần suất`**, **Sửa tần suất (`Pencil`)**, **Xoá tần suất (`Trash2`)**, checkbox **`Đang bật`**, nút đổi thứ tự (**`ArrowUp` / `ArrowDown`**), **`Lưu cấu hình`**, **`Hoàn tác`**: Gọi `PUT /v1/settings/catalog.frequency` — UI đặt `disabled={!canManage}` và `readOnly={!canManage}`; API chặn bằng `maintenance.manage` (chưa tách quyền cấu hình riêng).

**Hành động chỉ có ở API (chưa gắn nút UI hoặc cho nội bộ)**
- `PUT /v1/occurrences/:id/transport` & `GET /v1/occurrences/:id/transport`: API cho phép đổi/huỷ phương tiện đi hiện trường của phiếu sự cố sau khi tạo (`maintenance.occurrence.manage`), nhưng hiện tại UI chưa có nút sửa phương tiện trong `OccurrenceDetail` (chỉ chọn lúc tạo ở `IncidentForm`).
- `POST /v1/scheduler/run` (`runMaintenanceScheduler` trong `maintenance-api.ts`): API chạy scheduler thủ công cho tenant, kiểm `maintenance.manage` + `actor.canManage`, nhưng hiện không có nút gọi trên UI.
- `GET /v1/me/dashboard-cards` & `PUT /v1/me/dashboard-cards`: API lưu tuỳ chọn thẻ tổng quan cá nhân (`maintenance.read`), hiện chưa có UI tuỳ biến thẻ trên màn `Tổng quan`.
- `PUT /v1/settings/dashboard.cards`: API hỗ trợ lưu thẻ mặc định (`maintenance.manage`), chưa có UI trong tab `Cài đặt`.
- `POST /v1/internal/scheduler/run`, `POST /v1/internal/scheduler/reconcile`, `POST /v1/internal/data-import/validate`, `POST /v1/internal/data-import/execute`: Route nội bộ service-to-service xác thực bằng `INTERNAL_SERVICE_TOKEN` (`ModuleAccess.authorizeService`).

---

#### 3. Dữ liệu hiển thị & phạm vi nhạy cảm (Displayed Data & Scopes)

Phân hệ Bảo trì **không** chứa dữ liệu lương, giá vốn hay CCCD/công văn mật. Tuy nhiên, toàn bộ dữ liệu nghiệp vụ và dữ liệu đọc chéo từ các phân hệ khác hiện đang mở ở phạm vi **toàn tenant** cho mọi tài khoản có `maintenance.read`:

1. **Dữ liệu phạm vi toàn tenant (`maintenance.read` xem được tất cả):**
   - **Tổng quan (`StatStrip`, `WorkQueue`, `MaintenanceCalendar`)**: Số liệu `Quá hạn`, `Sắp đến hạn 7 ngày`, `Sự cố đang mở`, `Đúng hạn 30 ngày` và danh sách toàn bộ lịch/phiếu chưa đóng của cả công ty. Tab `Của tôi` / `Việc của tôi` chỉ lọc phía client trên mảng `occurrences` đã tải về từ `GET /v1/workspace`, không lọc ở server.
   - **Ma trận & Lịch bảo trì (`GET /v1/matrix`, `GET /v1/schedules`, `GET /v1/assets/:code/tasks`)**: Toàn bộ danh mục thiết bị từ Kho (kể cả thiết bị tồn kho chưa lập lịch trong `availableAssets`), `orgUnitId` (đơn vị phụ trách), danh mục đầu việc mẫu từ Kho, người phụ trách, quy trình áp dụng.
   - **Phiếu phát sinh & Lịch sử (`GET /v1/occurrences`, `GET /v1/occurrences/history`, `GET /v1/occurrences/:id`)**: Toàn bộ phiếu định kỳ và sự cố của mọi đơn vị trong tenant cùng thống kê KPI (`total`, `completed`, `onTimeRate`). Chưa có lọc phạm vi theo **cá nhân** (`assignee_id` / `created_by`) hay theo **đơn vị/phòng ban** (`orgUnitId` của thiết bị).
   - **Cài đặt (`GET /v1/settings`)**: Toàn bộ cấu hình tần suất toàn tenant; người chỉ có `maintenance.read` vẫn truy cập được tab `Cài đặt` ở chế độ chỉ đọc.
   - **Tổ chức & Lịch xe liên phân hệ (`GET /v1/organization-context`, `GET /v1/fleet/availability`)**: Bất kỳ ai có `maintenance.read` đều đọc được danh sách toàn bộ nhân sự (`members`), đơn vị (`units`) của tenant và lịch xe bận/rảnh kèm tên tài xế, khung giờ, `sourceLabel` từ HRM.

2. **Dữ liệu nhật ký & tệp nhạy cảm vận hành chưa tách quyền xem:**
   - **Nhật ký thao tác phiếu (`GET /v1/occurrences/:id/events`)**: Ghi lại chi tiết ai giao/đổi người phụ trách, ai đóng tay cưỡng bức (`override`) kèm lý do, ai định đóng phiếu bị chặn, lý do hồ sơ Quy trình bị từ chối/huỷ, ai tải/gỡ tệp đính kèm. Hiện mọi user có `maintenance.read` đều xem được.
   - **Tệp đính kèm (`GET /v1/occurrences/:id/attachments`, `download`)**: Biên bản nghiệm thu, ảnh/video hiện trường. Hiện mọi user có `maintenance.read` đều xem danh sách và tạo presigned URL tải xuống được.
   - **Cột `Người thực hiện` bên Lịch sử (`loadPerformersByInstanceCode`)**: UI gọi trực tiếp `GET /api/procedure/v1/workspace` bằng phiên đăng nhập của người dùng, nên tự động bị giới hạn theo quyền của phân hệ Quy trình (không có quyền bên Quy trình thì cột này để trống).

3. **Dữ liệu phạm vi cá nhân thực sự:**
   - `GET/PUT /v1/me/dashboard-cards` (`maintenance_schema.user_preferences`): lưu theo `(user_id, key)`, mỗi người chỉ đọc/sửa tuỳ chọn của chính mình.
   - Widget **Sự cố bảo trì của bạn** trên trang chủ Portal (`apps/web/src/app/(tenant)/dashboard/page.tsx`): server component của `apps/web` tự lọc các sự cố chưa đóng có `assigneeId === userId || createdBy === userId`, nhưng nguồn gọi vẫn là `GET /api/maintenance/v1/workspace` trả toàn tenant.

4. **Bất cập trong cấu trúc phân quyền hiện tại:**
   - `TENANT_ACTION_IMPLIES` (`packages/contracts/identity/src/lib/tenant-authorization.ts`) chỉ khai báo `'maintenance.manage': ['maintenance.read', 'maintenance.occurrence.manage']`, trong khi `maintenance.occurrence.manage` **không** imply `maintenance.read`. Do `MaintenanceAccessGuard` luôn gọi `this.access.decision(principal, 'maintenance.read')` đầu tiên, nếu admin chỉ gán `maintenance.occurrence.manage` mà quên gán kèm `maintenance.read` thì user sẽ bị chặn `403`.
   - Trong `packages/contracts/maintenance/src/lib/contracts-maintenance.ts` vẫn tồn tại hằng số `MAINTENANCE_PERMISSIONS` (`maintenance.access`, `maintenance.schedule.view`, `maintenance.schedule.manage`, `maintenance.occurrence.view`, `maintenance.occurrence.manage`) nhưng không còn được dùng trong `TENANT_PERMISSION_ACTIONS` hay guard.

---

#### 4. Đối chiếu `TENANT_PERMISSION_ACTIONS` hiện tại & Đề xuất bổ sung/tách quyền

| Key (hiện có hoặc đề xuất) | Group | Label tiếng Việt | Trạng thái | Ghi chú ánh xạ UI & API |
|---|---|---|---|---|
| `maintenance.read` | Bảo trì | Xem lịch và hồ sơ bảo trì | Đã có | Dùng tại `MaintenanceAccessGuard` làm quyền vào module và cho toàn bộ `GET` + `PUT /v1/me/dashboard-cards`. Nếu tách chi tiết bên dưới, giữ làm quyền vào module / xem tổng quan cơ bản (và cho `maintenance.occurrence.manage` cùng các quyền con imply quyền này). |
| `maintenance.occurrence.manage` | Bảo trì | Xử lý đợt bảo trì | Đã có | Guard hiện kiểm cho mọi mutation chứa `/occurrences` (`POST /incidents`, `PUT /:id/transport`, `POST /:id/complete`, `POST /:id/resubmit`, `PATCH /:id/assignee`, `POST /:id/redispatch`, `POST/DELETE /:id/attachments`). Nên giữ làm quyền tổng hợp nhóm xử lý phiếu (imply các quyền tách nhỏ bên dưới, trừ hoặc cân nhắc `attachment.delete`) để tương thích ngược. |
| `maintenance.manage` | Bảo trì | Quản lý lịch và cấu hình bảo trì (bao gồm xử lý đợt) | Đã có | Hiện gộp toàn bộ quản trị lịch, ma trận, xoá lịch, chạy scheduler, cài đặt tần suất và đóng tay override phiếu quy trình. Nên giữ làm quyền toàn quyền module trong `TENANT_ACTION_IMPLIES`. |
| `maintenance.schedule.read` | Bảo trì · Lịch & Ma trận | Xem ma trận và lịch bảo trì | Đề xuất tách chi tiết | Ánh xạ tab `Ma trận bảo trì` (`GET /v1/matrix`, `GET /v1/assets/:code/tasks`) và tab `Lịch bảo trì` (`GET /v1/schedules`). Giúp tách người chỉ xem kế hoạch với người chỉ xử lý phiếu. |
| `maintenance.schedule.write` | Bảo trì · Lịch & Ma trận | Tạo, sửa, tạm dừng và chạy lại lịch bảo trì; lưu ma trận | Đề xuất tách chi tiết | Ánh xạ `POST /v1/schedules`, `PATCH /v1/schedules/:id`, `POST /v1/schedules/:id/skip`, `POST /v1/matrix`; nút `Tạo lịch bảo trì`, `Sửa lịch`, `Tạm dừng`/`Chạy lại`/`Kích hoạt`, `Chọn lại quy trình`, `Bỏ qua kỳ tới`, `Thêm thiết bị từ Kho`, `Nhập từ file Excel`, `Gán lịch hàng loạt`, `Lưu thay đổi`. |
| `maintenance.schedule.delete` | Bảo trì · Lịch & Ma trận | Xoá lịch bảo trì và gỡ thiết bị khỏi ma trận | Đề xuất tách chi tiết | Ánh xạ `DELETE /v1/schedules/:id` (nút `Xoá lịch`) và `DELETE /v1/matrix/:assetCode` (nút `Gỡ khỏi ma trận`). Tách riêng thao tác huỷ/lưu trữ khỏi quyền sửa lịch thông thường. |
| `maintenance.schedule.run` | Bảo trì · Lịch & Ma trận | Chạy sinh phiếu bảo trì ngay không chờ đến hạn | Đề xuất tách chi tiết | Ánh xạ `POST /v1/matrix/:assetCode/run` (nút `Bảo trì ngay` trên Ma trận) và `POST /v1/scheduler/run`. |
| `maintenance.incident.create` | Bảo trì · Phiếu & Sự cố | Ghi nhận sự cố bảo trì | Đề xuất tách chi tiết | Ánh xạ `POST /v1/occurrences/incidents`, nút `Ghi nhận sự cố` và Trợ lý (`MAINTENANCE_ASSISTANT_ACTIONS.createIncident` đã đặt sẵn key `maintenance.incident.create`). Cho phép nhân viên vận hành báo hỏng mà không cần quyền đóng/giao phiếu. |
| `maintenance.occurrence.read` | Bảo trì · Phiếu & Sự cố | Xem toàn bộ phiếu phát sinh và lịch sử bảo trì | Đề xuất tách chi tiết | Ánh xạ `GET /v1/occurrences`, `GET /v1/occurrences/:id`, `GET /v1/occurrences/history`, `GET /v1/occurrences/:id/procedure`, `GET /v1/linkable/*`. Dùng để phân biệt với người chỉ xem phiếu của bản thân nếu bổ sung lọc phạm vi cá nhân. |
| `maintenance.occurrence.assign` | Bảo trì · Phiếu & Sự cố | Giao và đổi người phụ trách phiếu bảo trì | Đề xuất tách chi tiết | Ánh xạ `PATCH /v1/occurrences/:id/assignee`; control `AssigneeCell` ở bảng Phiếu phát sinh và `AssigneeSelect` trong `OccurrenceDetail`. Phù hợp vai tổ trưởng/điều phối viên. |
| `maintenance.occurrence.complete` | Bảo trì · Phiếu & Sự cố | Ghi nhận hoàn thành phiếu bảo trì | Đề xuất tách chi tiết | Ánh xạ `POST /v1/occurrences/:id/complete` (không `override`); nút `Hoàn thành` trên Tổng quan, Phiếu phát sinh và `OccurrenceDetail`. |
| `maintenance.occurrence.dispatch` | Bảo trì · Phiếu & Sự cố | Thử lại và gửi lại hồ sơ sang Quy trình | Đề xuất tách chi tiết | Ánh xạ `POST /v1/occurrences/:id/redispatch` (nút `Thử lại` / `Thử lại tạo phiếu`) và `POST /v1/occurrences/:id/resubmit` (nút `Gửi lại` / `Gửi lại quy trình`). |
| `maintenance.occurrence.override` | Bảo trì · Phiếu & Sự cố | Đóng tay phiếu bảo trì khi hồ sơ Quy trình chưa hoàn thành | Đề xuất mới | Ánh xạ `POST /v1/occurrences/:id/complete` với `{ override: true }` (hiện kiểm `actor.canManage`); nút `Đóng tay (quản trị)` và `OverrideCompleteDialog`. Tách riêng quyền ngoại lệ rủi ro cao khỏi quản lý lịch. |
| `maintenance.attachment.write` | Bảo trì · Tệp đính kèm | Tải tệp đính kèm lên phiếu bảo trì | Đề xuất tách chi tiết | Ánh xạ `POST /v1/occurrences/:id/attachments` (từ form `Ghi nhận sự cố` và form `Hoàn thành phiếu`). |
| `maintenance.attachment.delete` | Bảo trì · Tệp đính kèm | Gỡ tệp đính kèm khỏi phiếu bảo trì | Đề xuất tách chi tiết | Ánh xạ `DELETE /v1/occurrences/:id/attachments/:attachmentId`; nút `Gỡ tệp` (icon thùng rác) trong `OccurrenceDetail`. Nên cấp đích danh để tránh mất chứng từ hiện trường. |
| `maintenance.transport.manage` | Bảo trì · Phương tiện | Đặt, đổi và huỷ xe công ty cho phiếu sự cố | Đề xuất tách chi tiết | Ánh xạ `PUT /v1/occurrences/:id/transport`, `GET /v1/occurrences/:id/transport`, `GET /v1/fleet/availability` (khối `Phương tiện đi hiện trường` trong `IncidentForm`). Tách riêng vì thao tác này giữ xe trên Lịch xe HRM. |
| `maintenance.history.read` | Bảo trì · Lịch sử & Nhật ký | Xem lịch sử bảo trì, thống kê đúng hạn và nhật ký thao tác phiếu | Đề xuất tách chi tiết | Ánh xạ `GET /v1/occurrences/history`, `GET /v1/occurrences/:id/events`, tab `Lịch sử` và khối `Lịch sử thao tác` trong `OccurrenceDetail`. |
| `maintenance.settings.manage` | Bảo trì · Cấu hình | Cấu hình danh mục tần suất và tham số Bảo trì | Đề xuất tách chi tiết | Ánh xạ `PUT /v1/settings/:key` (`catalog.frequency`, `dashboard.cards`); tab `Cài đặt` (`FrequencyCatalogEditor`). Hiện đang gộp trong `maintenance.manage`. |

---

<a id="permission-audit-inventory"></a>

### 4. Kho & Tài sản (`inventory` · prefix `inventory.*` · route `/modules/inventory`)

#### 1. Menu, màn hình & tab

Route gốc Next.js duy nhất là `/modules/inventory` (`apps/inventory-web/src/app/page.tsx`), điều hướng nội bộ bằng URL hash (`useHashView` trong `packages/features/inventory/src/lib/inventory-screen.tsx`). Toàn bộ API `GET` hiện chỉ yêu cầu `inventory.read` tại `InventoryAccessGuard` (không kiểm tra capability phụ trợ ngoại trừ 2 endpoint cài đặt nhạy cảm và masking giá vốn ở `/v1/lookup/:code`). Các hash cũ (`items`, `overview`, `materials`, `warehouses`, `serials`, `reservations`, `transactions`, `trade-items`, `documents`, `approvals`, `issue-requests`, `vouchers`) được redirect về `#stock`.

| Menu / Route | Màn hình / Tab | Mô tả chức năng | Quyền / Capability hiện kiểm soát |
|---|---|---|---|
| **Tổng quan** (`/modules/inventory#dashboard`) | `InventoryOverview` (`inventory-overview.tsx`) | Bảng điều khiển tổng quan: 4 thẻ KPI (tồn kho, sắp hết, tài sản đang chạy, giao dịch 7 ngày), biểu đồ xu hướng nhập/xuất 30 ngày, phân bổ tồn theo nhóm vật tư, cảnh báo thiếu tồn/hết hàng và giao dịch gần đây. | Vào màn hình: `inventory.read`. Nút thao tác nhanh "Lập phiếu xuất / nhập / chuyển": `canWriteTransactions`. |
| **Kho hàng** → **Hàng hóa** (`/modules/inventory#stock/goods`) | `TradeItemsPage` (`trade-items-page.tsx`) + `TradeItemDrawer` + `TradeItemFormDialog` + `TradeItemImportDialog` | Danh mục Hàng hóa & Dịch vụ (`GOODS`, `SERVICE`, `COMBO`): lọc theo nhóm, loại, công dụng, trạng thái ngừng dùng; xem chi tiết tồn từng kho, giá vốn/giá bán/VAT, lịch sử. | Xem & Xuất Excel: `inventory.read`. Tạo mới, Nhập Excel, Sửa, Ngừng dùng, Khôi phục, Xoá vĩnh viễn: `canManage` (`inventory.manage`). |
| **Kho hàng** → **Nhà kho** (`/modules/inventory#stock/warehouse` & `#stock/warehouse/need-order`) | `WarehouseStockTab` (`warehouse-stock-tab.tsx`) + `WarehouseEditor` + `StorageLocationPanel` + `ExcelImportDialog` | Danh sách kho bên trái; tồn kho chi tiết theo kho bên phải (lọc theo trạng thái "Cần đặt hàng", loại, cách theo dõi); cấu hình mức tồn tối thiểu/tối đa, vị trí lưu trữ, in tem QR. | Xem tồn & Xuất Excel cần nhập, In tem QR: `inventory.read`. Tạo/sửa kho, sửa min/max trên dòng, quản lý vị trí lưu trữ: `canManage`. Nút "Nhập Excel" nạp tồn: `canWriteTransactions` (lỗi 403 nếu file có mã vật tư mới vì tạo mã cần `inventory.manage`). |
| **Kho hàng** → **Serial** (`/modules/inventory#stock/serials`) | `SerialHub` (`serial-hub.tsx`), `SerialPanel` (`serial-panel.tsx`), `SerialLifecycleDrawer`, `SerialDeclareDialog`, `SerialAssignDialog`, `SerialEnableDialog` | Theo dõi độ phủ serial theo kho (chưa gán/đã gán); danh sách từng số serial, chất lượng, trạng thái tồn kho, lịch sử vòng đời từng cá thể; khai báo trước, gắn serial cho tồn sẵn có, bật theo dõi serial. | Xem danh sách & vòng đời: `inventory.read`. Khai báo/gắn/bật/sửa/xoá serial: `canManage`. Đổi trạng thái chất lượng serial: `canWriteQuality` (`inventory.quality.write`). |
| **Kho hàng** → **Xuất/nhập kho** (`/modules/inventory#stock/movements`) | `StockMovementHub` (`stock-movement-hub.tsx`) gồm 3 tab con: `Tất cả xuất/nhập`, `Chờ duyệt`, `Yêu cầu xuất từ đơn bán` + `IssueRequestPanel` + `StockDocumentForm` + `StockDocumentDetail` | Quản lý toàn bộ chứng từ kho (`StockDocument`: nhập mua, nhập khác, xuất bán, xuất khác, điều chuyển, điều chỉnh, trả hàng) và yêu cầu xuất kho từ CRM (chọn lô FEFO, chọn serial, ghi sổ xuất/nhập trả). | Xem danh sách & chi tiết: `inventory.read`. Lập phiếu, lưu nháp, gửi duyệt, ghi sổ, huỷ phiếu, xử lý yêu cầu xuất CRM: `canWriteTransactions` (`inventory.transaction.write`). Duyệt, từ chối, đảo bút toán: `canApproveDocuments` (`inventory.document.approve`). |
| **Kho hàng** → **Lịch sử xuất nhập** (`/modules/inventory#stock/history`) | `TransactionHub` (`transaction-hub.tsx` với `hideSubTabs={true}`) + `MaterialRequisitionsCard` + `BatchRequisitionModal` + `MovementDetailDrawer` | Bảng lịch sử chứng từ & bút toán kho đã ghi sổ, xuất Excel chi tiết/tổng hợp, kèm khối thu gọn "Lệnh công tác / Yêu cầu cấp vật tư từ Bảo trì" (`MaterialRequisitionsCard`) để cấp phát hàng loạt. | Xem lịch sử & chi tiết: `inventory.read`. Xuất vật tư theo phiếu yêu cầu Bảo trì (`POST /v1/requisitions/:id/fulfil`, `POST /v1/movements/batch`): `canWriteTransactions`. |
| **Kho hàng** → **Lịch sử kiểm đếm** (`/modules/inventory#stock/stocktakes`) | `StocktakeHub` (`stocktake-hub.tsx`) + `CreateStocktakeDialog` + `MaterialStocktakePanel` + `StocktakeLotSerialDrawer` | Tạo đợt kiểm kê (chốt snapshot sổ sách theo kho/loại/toàn bộ, chọn trưởng nhóm & tổ kiểm kê), nhập số thực đếm (gồm đếm theo lô/serial), gửi duyệt, duyệt/từ chối, ghi sổ điều chỉnh kho, xem nhật ký thao tác kiểm kê & cảnh báo thiếu giữ chỗ sau ghi sổ. | Xem đợt kiểm kê, xuất Excel, xem nhật ký kiểm kê: `inventory.read`. Tạo đợt, nhập số đếm, phân bổ lô/serial, gửi duyệt, huỷ đợt: `canCreateStocktake` (`inventory.stocktake.create`). Duyệt, từ chối, ghi sổ điều chỉnh: `canApproveStocktake` (`inventory.stocktake.approve`). |
| **Cây tài sản** (`/modules/inventory#assets` & `#assets/:code`) | `AssetTree` (`asset-tree.tsx`) + `AssetListModal` + `AssetDetail` (`asset-detail.tsx`) gồm 6 tab con: `Thông số`, `Cấu trúc`, `Phụ tùng (BOM)`, `Tài liệu`, `Lịch sử vận hành`, `Kế hoạch bảo trì` + `AssetForm` + `InstallMaterialDialog` + `ReturnToStockDialog` + `BulkReturnDialog` + `IncidentRecordDialog` | Quản lý cây cấu trúc tài sản/thiết bị nhiều cấp (gắn vật tư vào tài sản, tháo dỡ/hoàn kho lẻ hoặc hàng loạt, kéo thả/chuyển cấp cha), thông số kỹ thuật, định mức phụ tùng BOM, đính kèm tài liệu kỹ thuật, hợp nhất lịch sử vận hành/bảo trì (từ module Maintenance), tạo yêu cầu sửa chữa/sự cố sang Maintenance. | Xem cây tài sản, bảng danh sách, tài liệu, BOM, lịch sử: `inventory.read`. Tạo/sửa/ngừng tài sản, lắp/tháo/hoàn kho, thêm/xoá BOM, tải lên/xoá tài liệu: `canManage` (riêng lắp/tháo/hoàn kho ở backend yêu cầu cả `canManage` và `canWriteTransactions`). Báo cáo sự cố sang Maintenance: kiểm tra ở module `maintenance`. |
| **Tài sản (Cấp phát)** (`/modules/inventory#custody`) | `CustodyPanel` (`custody-panel.tsx`) + `CustodyAssignDialog` + `CustodyDeclareDialog` | Sổ theo dõi tài sản công cụ dụng cụ theo trạng thái (`Đang sử dụng`, `Bảo trì`, `Tồn kho`, `Ngừng hoạt động`, `Đã thanh lý`) và nhân sự giữ tài sản (`assignedEmployeeId`); khai báo tài sản mới và giao cho nhân viên. | Xem sổ tài sản: `inventory.read`. Khai báo tài sản & Giao nhân viên: UI & Guard chặn `canManage` (dù service `assignCustody` chỉ kiểm tra `requireStockWriter`). Nút `Thu hồi` hiện đang bị ẩn cứng bằng hằng số `REVOKE_ENABLED = false`. |
| **Báo cáo kho** (`/modules/inventory#reports`) | `InventoryReports` (`inventory-reports.tsx`) gồm 5 tab: `Tồn theo kho`, `Tồn theo lô`, `Tồn theo serial`, `Nhập xuất` (3 chế độ: `Dòng chi tiết`, `Tổng hợp nhóm`, `Tài khoản/loại phiếu`), `Lịch sử duyệt` | Báo cáo phân tích tồn kho, hạn dùng lô, trạng thái serial, tổng hợp/chi tiết giá trị nhập xuất và nhật ký phê duyệt chứng từ; hỗ trợ phân trang và xuất Excel toàn bộ kết quả lọc. | Toàn bộ 5 báo cáo & nút Xuất Excel hiện chỉ kiểm tra `inventory.read` (không tách quyền báo cáo/xuất file hay ẩn giá vốn). |
| **Cài đặt** (`/modules/inventory#settings`) | `InventoryScreen` (khối Settings) + 9 mục cấu hình: `Hồ sơ vật tư`, `Kho`, `Cấp vị trí kho`, `Đơn vị tính`, `Duyệt chứng từ`, `Người nhận thông báo`, `Nhà cung cấp`, `Phân loại hàng hóa`, `Gợi ý cách theo dõi` | Cấu hình danh mục dùng chung (trường thông số tài sản, kho, cấp vị trí, đơn vị tính, phân loại hàng hoá, nhà cung cấp, quy tắc gợi ý theo dõi), chính sách duyệt chứng từ & kiểm kê (cho phép tự duyệt/miễn duyệt), danh sách người nhận thông báo khi tồn thấp/có phiếu chờ duyệt. | Xem toàn bộ cài đặt: `inventory.read` (riêng `GET /v1/settings-approval-policy-log` và `GET /v1/settings/suppliers/legacy-candidates` yêu cầu `inventory.manage` ở backend). Chỉnh sửa & lưu bất kỳ mục cài đặt nào: `canManage` (`inventory.manage`). |
| *Route ẩn không trên Sidebar* (`/modules/inventory#ledger`) | `LedgerTable` (`ledger-table.tsx`) | Sổ cái kho (`transactions` ledger) hiển thị toàn bộ biến động nhập/xuất/chuyển kho, giá trị đơn giá, ghi chú và xuất Excel. | Chỉ kiểm tra `inventory.read`. Không có mục menu điều hướng tới `#ledger`, chỉ truy cập trực tiếp qua URL hash. |
| *Component đã export nhưng chưa gắn UI* | `LotPanel` (`lot-panel.tsx`), `StorageLocationBulkImportDialog` (`storage-location-bulk-import-dialog.tsx`) | `LotPanel` xem danh sách lô + hạn dùng và đổi trạng thái chất lượng lô; `StorageLocationBulkImportDialog` nạp hàng loạt vị trí lưu trữ từ Excel (`PUT /v1/storage-locations/bulk`). | `LotPanel` kiểm tra `canWriteQuality`; chưa được nhúng vào `InventoryScreen` hoặc `TradeItemDrawer` hiện tại. |

---

#### 2. Các nút bấm & hành động nghiệp vụ (Buttons / Actions)

#### 2.1. Tổng quan (`InventoryOverview`)
- **Nút "Lập phiếu nhập" / "Lập phiếu xuất" / "Điều chuyển kho"** (mở `MovementForm` / `StockDocumentForm`): Hiện ẩn theo `canWriteTransactions`. Endpoint tương ứng khi lưu: `POST /v1/receipts`, `POST /v1/issues`, `POST /v1/transfers`, hoặc `POST /v1/stock-documents`.
- **Nút chuyển nhanh sang danh sách "Cần đặt hàng"** (`#stock/warehouse/need-order`), **"Chứng từ chờ duyệt"** (`#stock/movements`): Chỉ kiểm tra `inventory.read`.

#### 2.2. Kho hàng → Hàng hóa (`TradeItemsPage`, `TradeItemDrawer`, `TradeItemFormDialog`, `TradeItemImportDialog`)
- **Nút "Tạo mới"** (`TradeItemsPage`) → mở `TradeItemFormDialog` → `POST /v1/materials`: Hiện chặn UI bằng `canManage`; Guard + Service kiểm tra `inventory.manage`.
- **Nút "Nhập Excel"** (`TradeItemsPage`) → mở `TradeItemImportDialog` ("Tải tệp mẫu", "Tải N dòng chưa nhập được", "Nhập dữ liệu") → `POST /v1/materials/import` (+ `PUT /v1/settings/inventory.tradeCatalog` nếu thêm danh mục mới): Hiện chặn UI bằng `canManage`; Guard + Service kiểm tra `inventory.manage`.
- **Nút "Xuất Excel"** (`TradeItemsPage`): Xuất danh sách hàng hóa (kèm giá vốn/giá bán/tồn) phía client; hiện **không ẩn/chặn** (chỉ cần `inventory.read`).
- **Nút "Sửa"** (`TradeItemDrawer`) → mở `TradeItemFormDialog` → `PATCH /v1/materials/:code`: Chặn UI bằng `canManage`; Guard + Service kiểm tra `inventory.manage`.
- **Nút "Ngừng dùng"** (`TradeItemDrawer`) → `DELETE /v1/materials/:code`: Chặn UI bằng `canManage`; Guard + Service kiểm tra `inventory.manage`.
- **Nút "Khôi phục" / "Dùng lại"** (`TradeItemDrawer`) → `POST /v1/materials/:code/reactivate`: Chặn UI bằng `canManage`; Guard + Service kiểm tra `inventory.manage`.
- **Nút "Xoá vĩnh viễn"** (`TradeItemDrawer`) → `DELETE /v1/materials/:code/permanent`: Chặn UI bằng `canManage`; Guard + Service kiểm tra `inventory.manage` (**chưa tách quyền xoá vĩnh viễn khỏi sửa/ngừng dùng**).
- **Nút "Bật theo dõi serial"** (`SerialEnableDialog` gọi từ drawer/form) → `POST /v1/serials/enable`: Chặn bằng `canManage`.
- **Nút "Xem hồ sơ đầy đủ"** (`ItemProfileDialog` / sửa thông số qua `PATCH /v1/items/:code`): Chặn chỉnh sửa bằng `canManage`.

#### 2.3. Kho hàng → Nhà kho (`WarehouseStockTab`, `WarehouseEditor`, `StorageLocationPanel`)
- **Nút "Thêm kho" / icon Sửa kho / "Ngừng hoạt động" / "Mở lại kho"** (`WarehouseEditor`) → `POST /v1/warehouses`, `PATCH /v1/warehouses/:code`: Chặn UI bằng `canManage`; Guard + Service kiểm tra `inventory.manage`.
- **Ô nhập trực tiếp "Tối thiểu" / "Tối đa" trên dòng tồn kho** (`WarehouseStockTab`) → `PUT /v1/warehouses/:code/location-levels`: Chặn UI bằng `canManage`; Guard + Service kiểm tra `inventory.manage`.
- **Nút "Vị trí lưu trữ"** (Drawer chi tiết mặt hàng trong kho → `StorageLocationPanel`: Thêm/Sửa/Xoá vị trí, Đặt vị trí chính) → `PUT /v1/materials/:code/storage-locations/:warehouseCode`: Chặn bằng `canManage` (hiện mở được drawer ở chế độ chỉ đọc nếu thiếu `canManage`).
- **Nút "Nhập Excel"** (`WarehouseStockTab` → mở `ExcelImportDialog` trong `MovementForm` / `InventoryScreen`) → gọi `handleBulkImportData` tạo phiếu nhập kho (`POST /v1/receipts`) và có thể gọi `POST /v1/materials`: Hiện chặn UI bằng `canWriteTransactions`. **Bất nhất**: nếu file Excel có vật tư mới, client gọi `POST /v1/materials` (yêu cầu `inventory.manage`), người chỉ có `inventory.transaction.write` sẽ bị lỗi 403.
- **Nút "Xuất Excel cần nhập"** (`WarehouseStockTab`): Client export bảng vật tư dưới mức tối thiểu; hiện chỉ cần `inventory.read` (**chưa tách quyền export**).
- **Nút "In QR" / "In tem hàng loạt"** (in tem nhãn QR vật tư/kho): Chỉ cần `inventory.read` (**chưa tách quyền in tem**).

#### 2.4. Kho hàng → Serial (`SerialHub`, `SerialPanel`, `SerialLifecycleDrawer`, `SerialDeclareDialog`, `SerialAssignDialog`, `SerialEnableDialog`)
- **Nút "Khai báo serial"** (`SerialDeclareDialog`) → `POST /v1/serials`: Chặn UI bằng `canManage`; Guard + Service kiểm tra `inventory.manage`.
- **Nút "Gắn serial"** (`SerialAssignDialog`) → `POST /v1/serials/assign`: Chặn UI bằng `canManage`; Guard + Service kiểm tra `inventory.manage`.
- **Nút "Bật theo dõi serial"** (`SerialEnableDialog`) → `POST /v1/serials/enable`: Chặn UI bằng `canManage`; Guard + Service kiểm tra `inventory.manage`.
- **Nút "Sửa serial" / "Xoá serial"** (`SerialPanel` / `SerialLifecycleDrawer`) → `PATCH /v1/serials/:materialCode/:serialNumber`, `DELETE /v1/serials/:materialCode/:serialNumber`: Chặn UI bằng `canManage`; Guard + Service kiểm tra `inventory.manage`.
- **Nút "Đổi chất lượng"** (Serial & Lot) → `PATCH /v1/serials/:id/quality` và `PATCH /v1/lots/:id/quality`: Chặn UI bằng `canWriteQuality`; Guard kiểm tra `inventory.quality.write`.

#### 2.5. Kho hàng → Xuất/nhập kho & Lịch sử xuất nhập (`StockMovementHub`, `StockDocumentForm`, `StockDocumentDetail`, `MovementForm`, `IssueRequestPanel`, `TransactionHub`, `MaterialRequisitionsCard`, `BatchRequisitionModal`, `MovementDetailDrawer`, `LedgerTable`)
- **Nút "Tạo phiếu nhập / xuất / chuyển kho / điều chỉnh"**, **"Thêm vật tư mới" (trong `MovementForm`)**:
  - Mở form & tạo phiếu (`POST /v1/stock-documents`, `POST /v1/receipts`, `POST /v1/issues`, `POST /v1/transfers`): Chặn UI bằng `canWriteTransactions`; Guard kiểm tra `inventory.transaction.write`.
  - Riêng trong `MovementForm`: nếu tích "Thêm vật tư mới", nhập hàng kèm khai báo số serial mới (`POST /v1/serials`), hoặc xuất "Lắp vào Tài sản" (`targetAssetCode` → `POST /v1/items/:code/install`), UI kiểm tra thêm `canManage` (`permissionError`).
  - Nút **"Mở lệnh công tác (Quy trình)"** (`openMovementWorkOrder` gọi sang `/api/procedure/v1/instances`): Chạy khi chọn quy trình đính kèm trên phiếu, phụ thuộc quyền của module `procedure`.
- **Các nút thao tác trên chi tiết chứng từ (`StockDocumentDetail` / `StockDocumentForm`)**:
  - **"Lưu nháp" / "Sửa chứng từ"**: `POST /v1/stock-documents`, `PATCH /v1/stock-documents/:id` → chặn bằng `canWriteTransactions` (`inventory.transaction.write`).
  - **"Gửi duyệt"**: `POST /v1/stock-documents/:id/submit` → chặn bằng `canWriteTransactions` (`inventory.transaction.write`).
  - **"Ghi sổ"**: `POST /v1/stock-documents/:id/post` → chặn bằng `canWriteTransactions` (`inventory.transaction.write`).
  - **"Huỷ chứng từ"**: `POST /v1/stock-documents/:id/cancel` → chặn bằng `canWriteTransactions` (`inventory.transaction.write`) — **chưa tách riêng quyền huỷ khỏi quyền tạo/sửa**.
  - **"Duyệt"**: `POST /v1/stock-documents/:id/approve` → chặn UI bằng `canApproveDocuments` (và ẩn nếu vi phạm tự duyệt theo policy) → Guard kiểm tra `inventory.document.approve`.
  - **"Từ chối"**: `POST /v1/stock-documents/:id/reject` → chặn UI bằng `canApproveDocuments` → Guard kiểm tra `inventory.document.approve`.
  - **"Đảo bút toán"**: `POST /v1/stock-documents/:id/reverse` → chặn UI bằng `canApproveDocuments` → Guard kiểm tra `inventory.document.approve` (**chưa tách riêng quyền đảo bút toán với quyền duyệt chứng từ**).
- **Tab con "Yêu cầu xuất từ đơn bán" & "Phiếu nhập trả từ đơn bán đã huỷ" (`IssueRequestPanel`)**:
  - **"Chọn lô (FEFO)" / "Chọn serial" / "Sửa số lượng trả" / "Ghi sổ" / "Huỷ chứng từ"**: Toàn bộ gọi `/v1/stock-documents/:id/post` hoặc `/cancel` hoặc `PATCH`; chặn UI bằng `canWriteTransactions` (`inventory.transaction.write`).
- **Khối "Yêu cầu cấp vật tư từ Bảo trì" (`MaterialRequisitionsCard` & `BatchRequisitionModal`)**:
  - **"Cấp vật tư" (từng dòng / hàng loạt)** → `POST /v1/requisitions/:id/fulfil` và `POST /v1/movements/batch`: Chặn UI bằng `canWriteTransactions`; Guard kiểm tra `inventory.transaction.write`.
- **Nút "Xuất Excel" trên `TransactionHub` và `LedgerTable`**: Chỉ cần `inventory.read` (**chưa có quyền xuất file riêng**).

#### 2.6. Kho hàng → Lịch sử kiểm đếm (`StocktakeHub`, `CreateStocktakeDialog`, `MaterialStocktakePanel`, `StocktakeLotSerialDrawer`)
- **Nút "Tạo đợt kiểm kê" / "Bắt đầu kiểm đếm"**: `POST /v1/stocktakes` → chặn UI bằng `canCreateStocktake`; Guard kiểm tra `inventory.stocktake.create`.
- **Sửa số lượng thực đếm, lý do chênh lệch, chi tiết lô/serial ("Áp dụng số thực đếm")**: `PATCH /v1/stocktakes/:id` → chặn UI bằng `canCreateStocktake`; Guard kiểm tra `inventory.stocktake.create`.
- **Nút "Gửi trình duyệt"**: `POST /v1/stocktakes/:id/submit` → chặn UI bằng `canCreateStocktake`; Guard kiểm tra `inventory.stocktake.create`.
- **Nút "Huỷ đợt kiểm kê"**: `POST /v1/stocktakes/:id/cancel` → chặn UI bằng `canCreateStocktake`; Guard kiểm tra `inventory.stocktake.create` (**chưa tách quyền huỷ đợt kiểm kê**).
- **Nút "Duyệt"** / **"Từ chối"**: `POST /v1/stocktakes/:id/approve`, `POST /v1/stocktakes/:id/reject` → chặn UI bằng `canApproveStocktake` (và ẩn nút duyệt nếu người xem là `createdBy`/`submittedBy` khi `allowSelfApproval` tắt); Guard kiểm tra `inventory.stocktake.approve`.
- **Nút "Ghi sổ điều chỉnh kho"**: `POST /v1/stocktakes/:id/post` → chặn UI bằng `canApproveStocktake`; Guard kiểm tra `inventory.stocktake.approve` (**chưa tách quyền duyệt với quyền ghi sổ điều chỉnh tồn kho**).
- **Nút "Xuất Excel biên bản kiểm kê" & xem tab/modal "Nhật ký thao tác"** (`GET /v1/stocktakes/:id/audit`): Hiện chỉ kiểm tra `inventory.read` (**không chặn bằng quyền báo cáo/audit riêng**).

#### 2.7. Cây tài sản (`AssetTree`, `AssetListModal`, `AssetDetail`, `SparePartPanel`, `AssetDocumentPanel`)
- **Nút "Tạo tài sản" / "Thêm tài sản gốc" / "Thêm nhánh con"** (`AssetTree` / `AssetListModal` → `AssetForm`) → `POST /v1/assets`: Chặn UI bằng `canManage`; Guard + Service kiểm tra `inventory.manage`.
- **Nút "Đổi tên" / "Di chuyển nhánh" / "Sửa thông số kỹ thuật" / "Sửa đầu việc mẫu"** (`AssetTree` / `AssetDetail`) → `PATCH /v1/assets/:code` hoặc `PATCH /v1/items/:code`: Chặn UI bằng `canManage`; Guard kiểm tra `inventory.manage` (**lưu ý: `InventoryApplication.updateAsset` không tự gọi `requireManager`, chỉ phụ thuộc vào Guard**).
- **Nút "Lắp vật tư"** (`InstallMaterialDialog`) → `POST /v1/items/:code/install`: Chặn UI bằng `canManage`; Guard kiểm tra `inventory.manage`; Service kiểm tra cả `canManage` và `canWriteTransactions`.
- **Nút "Tháo gỡ" / "Tháo dỡ hoàn kho" / "Tháo dỡ hàng loạt" / "Ngừng sử dụng & hoàn kho"** (`ReturnToStockDialog`, `BulkReturnDialog`) → `POST /v1/items/:code/uninstall`, `POST /v1/items/:code/return`, `DELETE /v1/assets/:code`: Chặn UI bằng `canManage`; Guard kiểm tra `inventory.manage`; Service `uninstallMaterial`/`returnItemToStock` kiểm tra cả `canManage` và `canWriteTransactions`.
- **Tab "Phụ tùng (BOM)" (`SparePartPanel`)**: Nút "Thêm phụ tùng" / "Xoá phụ tùng" → `POST /v1/assets/:code/spare-parts`, `DELETE /v1/assets/:code/spare-parts/:sparePartId`: Chặn UI bằng `canManage`; Guard kiểm tra `inventory.manage`.
- **Tab "Tài liệu" (`AssetDocumentPanel`)**: Nút "Tải tài liệu lên" / "Xoá tài liệu" → `POST /v1/assets/:code/documents`, `DELETE /v1/assets/:code/documents/:documentId`: Chặn UI bằng `canManage`; Guard kiểm tra `inventory.manage`.
- **Tab "Lịch sử vận hành" / "Kế hoạch bảo trì" (`AssetDetail`)**:
  - Nút **"Ghi nhận sự cố (Maintenance)"** (`IncidentRecordDialog` → `createMaintenanceIncidentForAsset` gọi `/api/maintenance/v1/occurrences/incidents`): Kiểm tra quyền tại module `maintenance` (không chặn ở Inventory UI nếu chưa có `canManage`, nếu không đồng bộ được thì lưu tạm state trình duyệt).
  - Nút **"Ghi kết quả kiểm tra"** (`POST /v1/assets/tests`): Guard ép `inventory.manage`, trong khi `InventoryApplication.createAssetTest` chỉ kiểm tra `requireStockWriter` (`inventory.transaction.write`).

#### 2.8. Tài sản - Cấp phát (`CustodyPanel`)
- **Nút "Khai báo tài sản" (`CustodyDeclareDialog`)** → `POST /v1/materials`: Chặn UI bằng `canManage`; Guard + Service kiểm tra `inventory.manage`.
- **Nút "Giao nhân viên" / "Giao hàng loạt" (`CustodyAssignDialog`)** → `POST /v1/custody/assign`: **Bất nhất quyền**: UI (`canManage`) và Guard (`inventory.manage`) đòi quyền quản lý, nhưng `InventoryApplication.assignCustody` chỉ kiểm tra `requireStockWriter` (`inventory.transaction.write`).
- **Nút "Thu hồi"**: Hiện ẩn cứng bởi cờ `REVOKE_ENABLED = false` trong `custody-panel.tsx`.

#### 2.9. Báo cáo kho (`InventoryReports`)
- **Nút "Xuất Excel"** trên cả 5 báo cáo (`Tồn theo kho`, `Tồn theo lô`, `Tồn theo serial`, `Nhập xuất`, `Lịch sử duyệt`): Gọi `GET /v1/reports/...` phân trang toàn bộ và tạo file `.xlsx` ở client. Hiện **không kiểm tra quyền nào ngoài `inventory.read`**.

#### 2.10. Cài đặt (`InventoryScreen` Settings + editors)
- **Nút "Lưu" ở 9 mục cài đặt** (`inventory.catalog`, `warehouses`, `locationLevels`, `units`, `documents.approval`, `notifications.recipients`, `suppliers`, `inventory.tradeCatalog`, `inventory.tracking`): Gọi `PUT /v1/settings/:key`, `POST/PATCH /v1/warehouses`, `PUT /v1/warehouses/:code/location-levels`. Toàn bộ chặn UI bằng `canManage` (`disabled={!canManage}` / `readOnly={!canManage}`); Guard + Service kiểm tra `inventory.manage`.
- **Bất nhất đáng chú ý**: Chỉnh sửa chính sách duyệt (`documents.approval` — bật/tắt `waiveApproval`, `allowSelfApproval`, `stocktakeAllowSelfApproval`) và người nhận thông báo (`notifications.recipients`) là thao tác kiểm soát nội bộ rủi ro cao nhưng đang gộp chung với sửa đơn vị tính/danh mục dưới `inventory.manage`.

---

#### 3. Dữ liệu hiển thị & phạm vi nhạy cảm (Displayed Data & Scopes)

#### 3.1. Phạm vi dữ liệu hiện tại
- **100% dữ liệu nghiệp vụ hiện ở phạm vi Toàn Tenant (Tenant-wide)**:
  - Các bảng DB `warehouses`, `assets`, `materials` có cột `org_unit_id` (lưu trong `PostgresInventoryStore`), nhưng tất cả API đọc (`GET /v1/workspace`, `/v1/materials`, `/v1/stock`, `/v1/assets`, `/v1/stock-documents`, `/v1/transactions`, `/v1/stocktakes`, `/v1/reports/*`, `/v1/custody/assets`) **không lọc theo `orgUnitId` (đơn vị/phòng ban), không lọc theo kho được phân công, và không lọc theo bản ghi cá nhân (`createdBy` / `assignedEmployeeId`)**.
  - Ngoại lệ liên phân hệ: Route nội bộ `GET /v1/internal/custody/employees/:employeeId` cho phép HRM lấy tài sản gắn với một nhân viên cụ thể; còn trên UI Kho (`CustodyPanel` via `GET /v1/custody/assets`), mọi người có `inventory.read` đều xem được danh sách tài sản đang cấp phát cho **tất cả nhân viên trong toàn tenant**.

#### 3.2. Dữ liệu nhạy cảm & tình trạng che/lọc hiện tại
1. **Dữ liệu tài chính / giá vốn / định giá tồn kho** (`purchasePrice`, `unitCost`, `costAmount`, `avgCost`, `stockValue`, `valueIn`, `valueOut`, `totalVarianceValue`, `salePrice`, `vatRate`):
   - **Đang có lỗ hổng nhất quán**: Chỉ duy nhất `GET /v1/lookup/:code` (`InventoryInsightService.canSeeCost`) che thông tin giá vốn nếu user không thuộc `canManage || canWriteTransactions || canApproveDocuments`.
   - Trong khi đó, **hầu hết các màn hình & API khác lại trả nguyên vẹn giá vốn và giá trị tiền cho bất kỳ ai có `inventory.read`**:
     - `GET /v1/materials` & `TradeItemsPage` (hiển thị giá vốn, giá bán, thuế VAT, xuất Excel đầy đủ).
     - `GET /v1/reports/stock`, `/v1/reports/movements`, `/v1/reports/approvals` & `InventoryReports` (hiển thị giá trị tồn, đơn giá vốn, tổng giá trị nhập/xuất, giá trị chứng từ).
     - `GET /v1/stock-documents`, `GET /v1/transactions`, `GET /v1/stocktakes` (hiển thị `unitCost`, `costAmount`, `differenceValue`, `totalVarianceValue`).
2. **Dữ liệu nhân sự & danh bạ người dùng** (`auditor-candidates`, `custody`, lịch sử người thao tác):
   - `GET /v1/auditor-candidates` (`PostgresInventoryStore.listAuditorCandidates`) trả danh sách nhân sự tenant gồm `id`, `name`, `email`, `department`, `title`, và cờ `hasWarehouseAccess` (ai đang có quyền vào phân hệ Kho) cho bất kỳ user nào có `inventory.read`.
   - `GET /v1/custody/assets` hiển thị toàn bộ tài sản gắn với `assignedEmployeeId` / tên nhân viên đang giữ trên toàn công ty.
3. **Nhật ký kiểm toán & cấu hình kiểm soát (Audit Logs & Governance)**:
   - `GET /v1/settings-approval-policy-log` (nhật ký thay đổi chính sách duyệt/miễn tự duyệt): Đã kiểm tra `inventory.manage` tại `InventoryApplication`.
   - `GET /v1/stocktakes/:id/audit` (nhật ký chi tiết từng hành động tạo/đếm/duyệt/từ chối/huỷ/ghi sổ kiểm kê) và `GET /v1/reports/approvals` (nhật ký người lập, người gửi, người duyệt, người từ chối, lý do từ chối chứng từ): Hiện chỉ kiểm tra `inventory.read`.
   - `GET /v1/settings` (gồm danh sách nhà cung cấp, cấu hình người nhận thông báo `notifications.recipients`, chính sách miễn duyệt `documents.approval`): Hiện trả qua `GET /v1/workspace` / `GET /v1/settings` chỉ với `inventory.read`.
4. **Hồ sơ tài liệu kỹ thuật & dữ liệu liên phân hệ**:
   - `GET /v1/assets/:code/documents` trả tài liệu đính kèm thiết bị qua `inventory.read`.
   - `AssetDetail` tab `Kế hoạch bảo trì` & `Lịch sử vận hành` gọi API sang module `maintenance`; `MaterialRequisitionsCard` đọc phiếu yêu cầu từ module `maintenance`/`procedure`; `IssueRequestPanel` đọc dữ liệu tham chiếu đơn bán từ CRM (`sourceId` / đối tác).

---

#### 4. Đối chiếu `TENANT_PERMISSION_ACTIONS` hiện tại & Đề xuất bổ sung/tách quyền

**Lưu ý kỹ thuật trước khi đối chiếu**:
- Trong `packages/contracts/identity/src/lib/tenant-authorization.ts`, hiện có **7** action `inventory.*`. `TENANT_ACTION_IMPLIES['inventory.manage']` suy ra cả 6 action còn lại, nhưng **các action hẹp (`inventory.transaction.write`, `inventory.stocktake.create`, ...) hiện chưa tự imply `inventory.read`**, dẫn đến user chỉ được gán action hẹp mà quên tick `inventory.read` sẽ bị chặn tại `InventoryAccessGuard` (`await this.access.decision(principal, 'inventory.read')`).
- Theo quy chuẩn hiện có của bảng `TENANT_PERMISSION_ACTIONS` (với `Group = 'Kho & Tài sản'`), dưới đây là bảng đối chiếu toàn bộ quyền hiện có và các quyền đề xuất mới / tách chi tiết để xoá tình trạng gộp chung vào `inventory.read` và `inventory.manage`.

| Key (hiện có hoặc đề xuất) | Group | Label tiếng Việt | Trạng thái | Ghi chú ánh xạ UI & API |
|---|---|---|---|---|
| `inventory.read` | Kho & Tài sản | Xem kho và tài sản | Đã có | Quyền cơ sở để vào module (`InventoryAccessGuard`), xem tồn kho, chứng từ, tài sản. Cần thu hẹp để không mặc định mở luôn Báo cáo tổng hợp, Xuất Excel, Giá vốn và Cài đặt hệ thống. |
| `inventory.manage` | Kho & Tài sản | Quản lý kho, tài sản và cấu hình (bao gồm giao dịch) | Đã có | Hiện đang ôm toàn bộ CRUD danh mục, cấu hình hệ thống, tài sản, lắp/tháo, serial, cấp phát. Nên giữ làm quyền quản trị cấp cao phân hệ (imply các quyền con qua `TENANT_ACTION_IMPLIES`). |
| `inventory.transaction.write` | Kho & Tài sản | Nhập, xuất, chuyển kho và giữ chỗ | Đã có | Chặn `POST/PATCH /v1/stock-documents`, `/submit`, `/post`, `/cancel`, `/receipts`, `/issues`, `/transfers`, `/reservations`, `/requisitions/:id/fulfil`, `/movements/batch`. Lưu ý: nên bổ sung imply `inventory.read`. |
| `inventory.document.approve` | Kho & Tài sản | Duyệt chứng từ nhập khác, xuất khác và điều chỉnh kho | Đã có | Chặn `POST /v1/stock-documents/:id/approve` và `/reject` (hiện đang gộp cả `/reverse` — xem đề xuất tách `inventory.document.reverse`). |
| `inventory.stocktake.create` | Kho & Tài sản | Tạo đợt kiểm kê, nhập số đếm và gửi duyệt | Đã có | Chặn `POST /v1/stocktakes`, `PATCH /v1/stocktakes/:id`, `POST /v1/stocktakes/:id/submit`, `/cancel` trên `StocktakeHub` & `CreateStocktakeDialog`. |
| `inventory.stocktake.approve` | Kho & Tài sản | Duyệt và ghi sổ kiểm kê kho | Đã có | Chặn `POST /v1/stocktakes/:id/approve`, `/reject`, `/post` (có thể cân nhắc tách thêm `inventory.stocktake.post` nếu tách vai trò kế toán ghi sổ). |
| `inventory.quality.write` | Kho & Tài sản | Đổi trạng thái chất lượng của lô và serial | Đã có | Chặn `PATCH /v1/lots/:id/quality` và `PATCH /v1/serials/:id/quality` trong `SerialHub`, `SerialPanel`, `LotPanel`. |
| `inventory.cost.read` | Kho & Tài sản | Xem giá vốn, đơn giá nhập và giá trị tồn kho | Đề xuất mới | Hiện chỉ `GET /v1/lookup/:code` che giá vốn qua `canSeeCost`, còn `GET /v1/materials`, `GET /v1/reports/*`, `GET /v1/stock-documents`, `GET /v1/transactions`, `GET /v1/stocktakes` trả thẳng cho `inventory.read`. Dùng để ẩn/mask cột `purchasePrice`, `unitCost`, `costAmount`, `stockValue`, `valueIn`, `valueOut`, `differenceValue`. |
| `inventory.report.read` | Kho & Tài sản | Xem báo cáo kho và sổ cái biến động | Đề xuất tách chi tiết | Tách khỏi `inventory.read` cho màn **Báo cáo kho** (`#reports`: 5 tab `GET /v1/reports/stock`, `/movements`, `/approvals`) và **Sổ cái** (`#ledger`, `GET /v1/transactions`). |
| `inventory.data.export` | Kho & Tài sản | Xuất Excel và in tem nhãn QR kho | Đề xuất mới | Kiểm soát nút **Xuất Excel** trên `TradeItemsPage`, `WarehouseStockTab` (cần nhập), `TransactionHub`, `LedgerTable`, `StocktakeHub`, `InventoryReports`, và nút **In QR / In tem** trên `WarehouseStockTab`. |
| `inventory.catalog.write` | Kho & Tài sản | Tạo và sửa danh mục vật tư, hàng hóa, nhà kho | Đề xuất tách chi tiết | Tách khỏi `inventory.manage` cho thao tác quản lý danh mục hàng ngày: `POST/PATCH /v1/materials`, `DELETE /v1/materials/:code` (ngừng dùng), `POST /v1/materials/:code/reactivate`, `POST /v1/materials/import`, `POST/PATCH /v1/warehouses`, `PUT /v1/warehouses/:code/location-levels`, `PUT /v1/materials/:code/storage-locations/:warehouseCode`, `PUT /v1/storage-locations/bulk`. |
| `inventory.material.delete` | Kho & Tài sản | Xoá vĩnh viễn mã vật tư, hàng hóa | Đề xuất tách chi tiết | Tách riêng thao tác rủi ro mất tham chiếu `DELETE /v1/materials/:code/permanent` (nút **Xoá vĩnh viễn** trong `TradeItemDrawer`) khỏi quyền tạo/sửa danh mục thông thường. |
| `inventory.serial.write` | Kho & Tài sản | Khai báo, gắn và sửa danh mục serial | Đề xuất tách chi tiết | Tách khỏi `inventory.manage` cho nghiệp vụ kho/kỹ thuật: `POST /v1/serials`, `POST /v1/serials/assign`, `POST /v1/serials/enable`, `PATCH/DELETE /v1/serials/:materialCode/:serialNumber`. |
| `inventory.asset.write` | Kho & Tài sản | Quản lý cây tài sản, cấu trúc, BOM và tài liệu thiết bị | Đề xuất tách chi tiết | Tách khỏi `inventory.manage` cho kỹ sư/quản lý thiết bị (`AssetTree`, `AssetDetail`): `POST/PATCH/DELETE /v1/assets`, `PATCH /v1/items/:code`, `POST/DELETE /v1/assets/:code/spare-parts`, `POST/DELETE /v1/assets/:code/documents`, `POST /v1/assets/tests`. |
| `inventory.asset.install` | Kho & Tài sản | Lắp đặt và tháo dỡ vật tư, thiết bị vào tài sản | Đề xuất tách chi tiết | Hiện ở backend đòi cả `canManage` lẫn `canWriteTransactions`. Tách riêng cho thao tác `POST /v1/items/:code/install`, `POST /v1/items/:code/uninstall`, `POST /v1/items/:code/return` (`InstallMaterialDialog`, `ReturnToStockDialog`, `BulkReturnDialog`). |
| `inventory.custody.write` | Kho & Tài sản | Cấp phát và thu hồi tài sản cho nhân viên | Đề xuất tách chi tiết | Đồng bộ lại bất nhất giữa Guard (`inventory.manage`) và Service (`requireStockWriter`) cho `POST /v1/custody/assign` và màn `CustodyPanel` (gồm nút **Giao nhân viên**, **Thu hồi** khi bật `REVOKE_ENABLED`). |
| `inventory.document.reverse` | Kho & Tài sản | Đảo bút toán chứng từ kho đã ghi sổ | Đề xuất tách chi tiết | Tách `POST /v1/stock-documents/:id/reverse` khỏi `inventory.document.approve` vì đảo bút toán tác động trực tiếp sổ kế toán kho sau khi đã ghi sổ. |
| `inventory.document.cancel` | Kho & Tài sản | Huỷ chứng từ kho và huỷ đợt kiểm kê | Đề xuất tách chi tiết | (Tuỳ chọn tách nếu cần kiểm soát chặt) Tách `POST /v1/stock-documents/:id/cancel` khỏi `inventory.transaction.write` và `POST /v1/stocktakes/:id/cancel` khỏi `inventory.stocktake.create`. |
| `inventory.settings.manage` | Kho & Tài sản | Cấu hình hệ thống kho và chính sách phê duyệt | Đề xuất tách chi tiết | Tách khỏi `inventory.manage` (hoặc tách phần nhạy cảm): `PUT /v1/settings/:key` (đặc biệt `documents.approval` — tự duyệt/miễn duyệt, `notifications.recipients`), xem nhật ký cấu hình `GET /v1/settings-approval-policy-log`. |
| `inventory.audit.read` | Kho & Tài sản | Xem nhật ký kiểm toán và lịch sử phê duyệt kho | Đề xuất mới | Kiểm soát `GET /v1/stocktakes/:id/audit`, `GET /v1/settings-approval-policy-log`, `GET /v1/reports/approvals`, và `GET /v1/auditor-candidates` (tránh lộ danh sách nhân sự/email/quyền kho cho mọi user có `inventory.read`). |

---

<a id="permission-audit-workspace"></a>

### 5. Dự án & Công việc (`workspace` · prefix `workspace.*` · route `/modules/workspace`)

#### 1. Menu, màn hình & tab

Trong `apps/workspace-web`, chỉ có 2 route Next.js App Router: `/modules/workspace` (`apps/workspace-web/src/app/page.tsx` render `<WorkspaceScreen />`) và `/modules/workspace/assistant/form` (`apps/workspace-web/src/app/assistant/form/page.tsx` render `<WorkspaceAssistantFormPage />`). Toàn bộ các màn hình nghiệp vụ bên trong `/modules/workspace` điều hướng bằng hash (`#my-work`, `#tasks`, `#projects`, `#customers`, `#documents`, `#reports`, `#settings`) và query param (`?project=<id>&item=<id>&tab=<tabId>`).

| Menu / Route | Màn hình / Tab | Mô tả chức năng | Quyền / Capability hiện kiểm soát |
|---|---|---|---|
| `/modules/workspace` (`#my-work`, mặc định) | Sidebar: **Công việc của tôi** (`MyWorkView`) | Tổng quan công việc & lịch của cá nhân (lọc/tìm kiếm, danh sách nhóm theo dự án, việc ngoài dự án, nhắc tên chưa đọc, lịch hôm nay, thẻ công việc từ module khác). | Guard `GET`: `workspace.read`. Mọi mutation đi qua `workspace.task.write`. Backend `MyWorkService` luôn lọc theo `actor.userId` (kể cả `isTenantAdmin`). Nút `Tạo mới` trên UI không ẩn theo `canWriteTasks`. |
| `/modules/workspace#tasks` (`#tasks/:id`) | Sidebar: **Công việc khác** (`StandaloneTasksView`) | Giao việc ngoài dự án: 3 scope (`Tôi giao`, `Tôi thực hiện`, `Tôi theo dõi`), bảng + panel chi tiết, checklist, lịch sử tiến độ, bước quy trình, huỷ/trả lại/huỷ hiệu lực/lập việc điều chỉnh/xoá. | Guard `GET`: `workspace.read`; non-`GET`: `workspace.task.write`. Service kiểm tra vai trò trực tiếp trên việc (`assigner`, `assignee`, `participant`, `follower`, `viewer`). UI không ẩn nút `Giao việc` theo `canWriteTasks`. |
| `/modules/workspace#projects` | Sidebar: **Dự án** — Danh sách (`ProjectsListView`) | Hai chế độ qua segmented tab: **Dự án** (đang làm / tất cả / lưu trữ, bộ lọc sâu, mẫu lọc, đổi trạng thái/nhãn/chuyển nhóm hàng loạt, export Excel) và chuyển sang **Khách hàng** (`#customers`). | Guard `GET /v1/projects`: `workspace.read`; `ProjectService` lọc dự án tham gia (hoặc toàn tenant nếu `isTenantAdmin \|\| canAdminProjects`). Guard `POST /v1/projects`: chỉ kiểm `workspace.task.write` (`workspace.project.create` khai báo nhưng chưa được kiểm tra ở guard/service/UI). |
| `/modules/workspace#customers` (`hidden` khỏi nav trái; mở từ header Dự án) | **Khách hàng** (`CustomersView`) | Danh mục khách hàng và hợp đồng của từng khách (tạo/sửa/xoá khách hàng, tạo/sửa/xoá hợp đồng, gắn hợp đồng với dự án). | Guard `GET`: `workspace.read`; non-`GET`: `workspace.task.write`. Không có kiểm tra vai trò dự án hay `canManage`/`isTenantAdmin`. Khi `capabilities.customersManagedByCrm = true`, UI ẩn nút thêm/sửa/xoá khách hàng (backend trả `409 CUSTOMER_MANAGED_BY_CRM`), nhưng vẫn cho quản lý hợp đồng. |
| `/modules/workspace?project=<id>#projects` | **Chi tiết dự án** (`ProjectsView`) — Cây WBS & Header (`ProjectHeader`) | Cây phân cấp WBS bên trái (dự án & công việc con) + khung chi tiết bên phải, hỗ trợ 8 tab cấp dự án và chi tiết công việc (`NodeHeader` / `WorkItemDialog`). | Guard `GET`: `workspace.read`; xem được chi tiết nếu là thành viên dự án hoặc `isTenantAdmin \|\| canAdminProjects` (`workspace.project.admin`). Các thao tác trong dự án phụ thuộc vai trò dự án (`PROJECT_PERMISSIONS`), ngoại trừ dự án đã lưu trữ chỉ cho xem (trừ chat nếu bật). |
| `?project=<id>&tab=overview` | Tab **Tổng quan** (`TabOverview`) | Thông tin dự án (mô tả, phòng ban, nhóm báo cáo, khách hàng, thành viên), hoặc chi tiết công việc (tiến độ, checklist, điều kiện hoàn thành, phương tiện, quy trình, lịch sử tiến độ, đối tượng liên quan, nút thêm việc con). | Xem theo quyền xem dự án (`project.view_all` hoặc `project.view_related`). Sửa thành viên theo `project.manage_members`. Đổi nhóm báo cáo cho mọi thành viên/creator/owner/`isTenantAdmin`/`canAdminProjects`. |
| `?project=<id>&tab=work` | Tab **Công việc** (`TabWork`) | Bảng WBS đa cột (lọc sâu, mẫu lọc đã lưu, đổi trạng thái/tiến độ/ưu tiên/người/nhãn trực tiếp trên dòng, thêm nhóm công việc/công việc). | Xem cây: đủ nếu có `project.view_all`, ngược lại lọc nhánh liên quan (`project.view_related`). Ghi dòng: phụ thuộc `canManage` (`project.update_all`) hoặc việc của mình (`isOwnItem` + `canWrite`). |
| `?project=<id>&tab=kanban` | Tab **Kanban** (`TabKanban`) | Bảng Kanban 6 cột theo trạng thái công việc (không gồm `phase`), kéo thả đổi trạng thái (kèm lý do nếu sang Vướng mắc / điều kiện hoàn thành). | Đọc theo quyền xem cây công việc. Kéo thả chặn trên UI bởi `canWrite`, server kiểm `hasProjectRole('manager') \|\| isOwnItem` và `work_item.cancel` nếu chuyển `cancelled`. |
| `?project=<id>&tab=gantt` | Tab **Gantt** (`GanttChart`) | Biểu đồ Gantt SVG chỉ đọc theo zoom `Ngày / Tuần / Tháng`, hiển thị phụ thuộc (`FS`, `SS`, `FF`, `SF`) và nút `Hôm nay`. | Chỉ đọc qua `workspace.read` + quyền xem dự án. |
| `?project=<id>&tab=calendar` | Tab **Lịch biểu** (`TabCalendar`) | Lịch tháng/tuần dự án: sự kiện họp/sinh hoạt/khác của dự án và đơn công tác từ HRM (`businessTrip`). | Đọc: thành viên dự án hoặc `seesAllProjects`. Ghi sự kiện dự án: `member` (`calendar/events`); sửa/huỷ sự kiện: `organizerUserId === actor.userId \|\| actor.isTenantAdmin` (`canAdminProjects` không sửa hộ sự kiện người khác). |
| `?project=<id>&tab=documents` | Tab **Tài liệu** (`DocumentPanel` gắn dự án) | Kho tài liệu và thư mục theo dự án (tải lên, tạo phiên bản, xem trước/tải về, khoá/mở khoá, gắn vào công việc, gán thư mục, phân loại nội bộ/khách hàng). | Guard `GET`: `workspace.read`; `POST/PATCH/DELETE` đường dẫn tài liệu: `workspace.document.write` hoặc `workspace.document.delete`. UI ẩn tab **Tài liệu** cấp module nếu thiếu `canWriteDocuments \|\| isTenantAdmin`, nhưng trong chi tiết dự án tab Tài liệu vẫn mở (khoá thao tác ghi nếu `!canWriteDocuments`). |
| `?project=<id>&tab=requests` | Tab **Đơn từ** (`TabRequests`) | Danh sách đơn từ HRM/Quy trình gắn dự án (nghỉ phép, công tác, làm thêm giờ, tạm ứng...), lọc, xem chi tiết, huỷ hiệu lực đơn đã duyệt, và bảng tổng hợp **Chấm công dự án** theo tháng + Xuất CSV. | Guard `GET /v1/projects/:id/requests`: `workspace.read` + truy cập dự án. Huỷ hiệu lực (`POST /v1/project-requests/:id/reverse`): `owner`, người duyệt (`isApprover`), `isTenantAdmin` hoặc `canAdminProjects`. Xuất CSV không chặn riêng. |
| `?project=<id>&tab=chats` | Tab **Trao đổi** (`TabChats`) | Hai chế độ: danh sách công việc có trao đổi (`ChatFeed`) và **Dòng thời gian** 2 cột (`ChatTimelinePane`: trao đổi công việc + chat chung dự án). | Guard `GET`: `workspace.read`; `POST /v1/chat/...`: `workspace.task.write` + `member` + dự án cho chat. Sửa/thu hồi tin chỉ tác giả (`createdBy === actor.userId`). |
| `?project=<id>&tab=related` | Tab **Liên quan** (`TabRelated`) | Danh sách đối tượng liên quan (báo giá, hợp đồng, phiếu kho, khách hàng...) từ module khác gắn vào dự án hoặc công việc. | Đọc qua quyền truy cập dự án + phiên người dùng gửi sang module nguồn. Thêm liên kết: `member`; gỡ liên kết: người tạo (`member`) hoặc `manager`. |
| `?project=<id>&tab=activity` | Tab **Hoạt động** (`TabActivity`) | Nhật ký lịch sử dự án & công việc (tạo, đổi trạng thái, sửa trường dữ liệu, xoá, huỷ hiệu lực). | Đọc theo quyền xem dự án / nhánh công việc (`workspace.read`); không có quyền tách riêng cho nhật ký audit. |
| `?project=<id>&tab=finance` | Tab **Tài chính** (`TabFinance`) | Giá trị hợp đồng dự án, doanh thu/chi phí dự kiến & thực tế, sửa ngân sách từng công việc, sổ bút toán chi phí. | Chỉ hiện tab trên UI khi `project.finance` trả về (tức `hasProjectRole(access, 'manager')`: có `project.update_all`, `isTenantAdmin`, hoặc `canAdminProjects`). `member`/`viewer` gọi API nhận `403 FINANCE_FORBIDDEN`. |
| `/modules/workspace#documents` | Sidebar: **Tài liệu** (`DocumentPanel`) | Kho tài liệu toàn không gian làm việc: cây thư mục (kho chung + theo dự án), tìm kiếm, phân loại `Tất cả / Nội bộ / Khách hàng`, tải lên, phiên bản, khoá/mở, xem trước, lưu trữ. | **Sidebar ẩn mục này** trừ khi `canWriteDocuments \|\| isTenantAdmin`. Guard: `GET` chỉ cần `workspace.read`; ghi cần `workspace.document.write`; lưu trữ tài liệu & xoá thư mục kho chung cần `workspace.document.delete`. |
| `/modules/workspace#reports` | Sidebar: **Báo cáo** (`ReportsView`) | Dashboard KPI (kỳ này vs kỳ trước), biểu đồ xu hướng, trạng thái, ưu tiên, hiệu suất theo người, nhóm dự án, nhãn, tiến độ dự án, tải công việc, việc quá hạn, tài chính tổng hợp, drill-down danh sách việc & Xuất Excel. | Chỉ cần `workspace.read`. `ReportService` tự giới hạn `scope`: `'tenant'` (`seesAllProjects`), `'managed'` (có vai `owner`/`manager` ở ít nhất 1 dự án), `'self'` (chỉ việc của mình). Block Tài chính chỉ trả về khi `scope !== 'self'`. Xuất Excel không chặn quyền riêng. |
| `/modules/workspace#settings` | Sidebar (bánh răng dưới cùng): **Cài đặt** | 7 mục cấu hình tenant: `Cấu hình chung`, `Vai trò trong dự án`, `Nhóm dự án`, `Nhóm báo cáo`, `Mã dự án`, `Trạng thái và ưu tiên`, `Nhãn`. | Ai có `workspace.read` cũng vào xem được màn Cài đặt. Quyền sửa: 6 mục đầu chấp nhận `canManage \|\| isTenantAdmin` (`workspace.manage`); riêng **Nhãn** (`TagSettings` / `CatalogService`) chỉ chấp nhận `isTenantAdmin` (không cho `workspace.manage`), còn tạo nhãn mới (`POST /v1/tags`) chỉ cần `workspace.task.write`. |
| `/modules/workspace/assistant/form` | **Form nhúng Trợ lý** (`WorkspaceAssistantFormPage`) | Iframe nhúng form tạo mới cho Trợ lý Savina: `Tạo cuộc họp hoặc sự kiện` (`workspace.event.create`), `Tạo công việc trong dự án` (`workspace.work-item.create`), `Giao việc ngoài dự án` (`workspace.standalone-task.create`). | Khai báo `permission: 'workspace.task.write'` trong `WORKSPACE_ASSISTANT_ACTIONS`. `assistantUnavailableReason` chặn mở form nếu `!canWriteTasks && !isTenantAdmin`. |

---

#### 2. Các nút bấm & hành động nghiệp vụ (Buttons / Actions)

#### 2.1. Tổng thể Guard API (`apps/workspace-api/src/app/workspace-access.guard.ts`)
- Mọi endpoint thuộc `/v1/*` (trừ `/v1/internal/*` dùng `@RequireService()`) bắt buộc có `workspace.read`.
- Mọi request `GET` đều đi qua guard chỉ với `workspace.read`.
- Mọi request non-`GET` được phân vào đúng **3 nhóm quyền thô**:
  1. `DELETE` đường dẫn chứa `/documents` (trừ `/links/` và `/folder-refs/`) $\rightarrow$ `workspace.document.delete`.
  2. Đường dẫn chứa `/documents` hoặc `/folders` $\rightarrow$ `workspace.document.write`.
  3. Toàn bộ các đường dẫn non-`GET` còn lại $\rightarrow$ `workspace.task.write`.
- **`workspace.project.create`** đã khai báo trong `TENANT_PERMISSION_ACTIONS` nhưng **chưa được guard, service hay UI kiểm tra ở bất kỳ đâu**.

#### 2.2. Công việc của tôi (`#my-work`, `MyWorkView`) & Lịch cá nhân (`EventForm`)
- Nút **`Tạo mới`** (menu xổ gồm **`Dự án mới`**, **`Công việc mới`**) và nút **`Tạo sự kiện`** (trên khối Lịch hôm nay):
  - API: `POST /v1/projects`, `POST /v1/work-items`, `POST /v1/calendar/events`.
  - Hiện tại: Guard kiểm `workspace.task.write`; **UI không ẩn theo `canWriteTasks` hay `workspace.project.create`**.
- Thao tác trực tiếp trên dòng công việc dự án (đổi trạng thái **`Bắt đầu`**, **`Hoàn thành`**, **`Báo vướng mắc`**, **`Hoàn tác`**, **`Báo cáo tiến độ`** 0–100% / khối lượng / về tự động, đổi độ ưu tiên):
  - API: `PATCH /v1/work-items/:id/status`, `POST /v1/work-items/:id/progress-reports`, `PATCH /v1/work-items/:id`.
  - Hiện tại: `workspace.task.write` + là người liên quan của việc (`isOwnItem`) hoặc `manager` trong dự án; không cho làm trên việc đã lưu trữ/huỷ hiệu lực.
- Sửa / Huỷ sự kiện lịch (`Lưu thay đổi`, `Huỷ buổi này` / `Huỷ từ buổi này trở đi` / `Huỷ toàn bộ sự kiện`) & Phản hồi lời mời (`Tham gia` / `Có thể` / `Từ chối`):
  - API: `PATCH /v1/calendar/events/:id`, `DELETE /v1/calendar/events/:id`, `POST /v1/calendar/events/:id/respond`.
  - Hiện tại: Guard `workspace.task.write`. Service cho sửa/huỷ khi `organizerUserId === actor.userId || actor.isTenantAdmin` (nếu thuộc dự án còn phải dự án chưa lưu trữ); phản hồi chỉ dành cho người được mời.
- Đặt phương tiện / xe công ty trong `WorkItemForm` và `EventForm` (`TransportSection`):
  - API đọc lịch xe: `GET /v1/fleet/availability`, `GET /v1/fleet/transports/:sourceType/:sourceId` (`workspace.read`); lưu kèm payload `transport` qua HRM bằng phiên người dùng.
- Tìm nhanh (`QuickSearch`, phím `Ctrl+K`): chỉ đọc (`GET /v1/my-work`, `GET /v1/projects`, `GET /v1/documents`) với `workspace.read`.

#### 2.3. Công việc khác (`#tasks`, `StandaloneTasksView`)
- Nút **`Giao việc`**, **`Sửa`**, **`Thêm việc con`**, **`Lập công việc điều chỉnh`**, **`Lưu mẫu lọc`**, **`Xoá mẫu`**:
  - API: `POST /v1/standalone-tasks`, `PATCH /v1/standalone-tasks/:id`, `POST /v1/saved-filters`, `DELETE /v1/saved-filters/:id`.
  - Hiện tại: `workspace.task.write`. Không kiểm `canWriteTasks` để ẩn nút `Giao việc` trên UI. Sửa việc hoặc thêm việc con chỉ người giao (`assigner`), hoặc người tham gia tùy hành động theo rules ở `StandaloneTaskService`.
- Đổi trạng thái (`Bắt đầu`, `Gửi duyệt`, `Phê duyệt / Hoàn thành`, `Trả lại`, `Huỷ việc`, `Báo vướng mắc`, `Hoàn tác`), **`Huỷ hiệu lực`** (`ReverseStandaloneTaskDialog`), **`Xoá`** (`DELETE`):
  - API: `PATCH /v1/standalone-tasks/:id/status`, `POST /v1/standalone-tasks/:id/reverse`, `DELETE /v1/standalone-tasks/:id`.
  - Hiện tại: `workspace.task.write` + kiểm vai trò trên từng việc (chỉ `assigner` được duyệt/trả lại/huỷ/huỷ hiệu lực/xoá; `assignee`/`participant` được làm và gửi duyệt). Không có quyền tenant tách riêng cho việc độc lập.
- Báo cáo tiến độ & Checklist (`ChecklistPanel`, nút **`Quản lý`** / **`Thêm đầu việc`**, **`Cập nhật`**):
  - API: `POST /v1/standalone-tasks/:id/progress-reports`, `POST/PATCH/DELETE /v1/standalone-tasks/:id/checklist*`.
  - Hiện tại: `workspace.task.write` + `assigner`/`assignee`/`participant`.

#### 2.4. Danh sách Dự án (`#projects`, `ProjectsListView`) & Chi tiết Dự án (`ProjectsView`)
- Nút **`Tạo dự án`** (ở `ProjectsListView`), **`Tạo dự án mới`** (ở `ProjectsView`), nút **`+`** trên sidebar:
  - API: `POST /v1/projects` (kèm gọi nối tiếp `PATCH /v1/projects/:id/finance` nếu có giá trị hợp đồng, `PUT /v1/projects/:id/members`, `PUT /v1/projects/:id/report-group`, `POST /v1/projects/:id/related-objects`).
  - **Lỗ hổng lớn**: `workspace.project.create` **chưa từng được kiểm tra** ở guard, `ProjectService.create` hay UI — bất kỳ ai có `workspace.task.write` đều tạo được dự án mới và tự thành chủ nhiệm (`owner`).
- Nút **`Export`** (menu: **`Xuất tất cả`**, **`Chọn trường để export`**, **`Xuất theo nhóm báo cáo`** trong `ProjectsListView`):
  - Thực hiện hoàn toàn ở trình duyệt từ dữ liệu `GET /v1/projects` & `GET /v1/projects/:id/members` (`workspace.read`). Không có quyền `workspace.project.export` hay `workspace.report.export`; cột `Tổng giá trị dự án` chỉ xuất hiện khi API trả `finance` (`manager`/`isTenantAdmin`/`canAdminProjects`).
- Thao tác hàng loạt trên bảng Dự án (`Đổi trạng thái`, `Gắn nhãn`, `Chuyển nhóm`):
  - API: `PATCH /v1/projects/:id`.
  - Hiện tại: `workspace.task.write` + `project.update_status` (đổi trạng thái) hoặc `manager` (`project.update_all`, `isTenantAdmin`, `canAdminProjects`).
- Đóng hồ sơ / Lưu trữ & Mở lưu trữ (**`Đóng hồ sơ`**, **`Mở lưu trữ`** ở menu dòng `⋯` và banner cảnh báo):
  - API: `POST /v1/projects/:id/archive`, `POST /v1/projects/:id/unarchive`.
  - Hiện tại: `workspace.task.write` + `requireProjectPermission(access, 'project.update_status')`. Chưa tách quyền tenant riêng cho lưu trữ/mở lưu trữ dự án.
- Huỷ dự án (**`Huỷ dự án`** trong menu cây / `CancelProjectDialog`):
  - API: `DELETE /v1/projects/:id`.
  - Hiện tại: `workspace.task.write` + `requireProjectRole(access, 'owner')` (hoặc `isTenantAdmin`/`canAdminProjects`). Chưa có action tenant riêng như `workspace.project.cancel` / `delete`.
- Quản lý thành viên (**`Thành viên`** / `MembersDialog` — thêm/bớt/đổi vai, toast **`Hoàn tác`**):
  - API: `PUT /v1/projects/:id/members`.
  - Hiện tại: `workspace.task.write` + `requireProjectPermission(access, 'project.manage_members')`.
- Đổi nhóm báo cáo (**`ProjectReportGroupChip`**):
  - API: `PUT /v1/projects/:id/report-group`.
  - Hiện tại: Guard `workspace.task.write`; `ProjectReportGroupService.setForProject` cho phép **mọi thành viên dự án** (kể cả vai `viewer`), người tạo dự án, `owner`, `isTenantAdmin`, `canAdminProjects` (và không chặn cả khi dự án đã lưu trữ!).
- Công việc trong dự án (nút **`Thêm công việc`**, **`Thêm công việc con`**, **`Thêm công việc ngang cấp`**, **`Thêm nhóm công việc`**, **`Chỉnh sửa`**, **`Di chuyển…`** / **`Đưa lên cấp gốc`**, đổi trạng thái **`Bắt đầu`**, **`Hoàn thành`** có điều kiện xác nhận, **`Báo vướng mắc`** / **`Sửa lý do`**, **`Hoàn tác`**, **`Huỷ công việc`**, **`Huỷ hiệu lực…`**, **`Xoá công việc`**, **`Tạo quy trình`** / **`Xem quy trình`** / **`Đổi quy trình`** / **`Thử lại`**, thêm/gỡ phụ thuộc `dependencies`, thêm/gỡ checklist, báo cáo tiến độ):
  - API: `POST /v1/work-items`, `PATCH /v1/work-items/:id`, `PATCH /v1/work-items/:id/status`, `POST /v1/work-items/:id/move`, `POST /v1/work-items/:id/reverse`, `DELETE /v1/work-items/:id`, `POST /v1/work-items/:id/progress-reports`, `POST/PATCH/DELETE /v1/work-items/:id/checklist*`, `POST/DELETE /v1/work-items/:id/dependencies*`, `POST /v1/work-items/:id/procedure-request`, `POST /v1/work-items/:id/procedure/change`.
  - Hiện tại: Guard đều chỉ kiểm `workspace.task.write`. Trong service kiểm quyền theo dự án:
    - Tạo/báo tiến độ/sửa cơ bản: `member` (`manager` hoặc `isOwnItem`). Giao việc cho người khác / đặt điều kiện hoàn thành / sửa tỷ trọng / đổi phụ thuộc / di chuyển: `manager` (`project.update_all`).
    - Huỷ công việc (`status = 'cancelled'`): `requireProjectPermission(access, 'work_item.cancel')`.
    - Huỷ hiệu lực việc đã xong (`reverse`): `hasProjectRole(access, 'owner')` (bao gồm `isTenantAdmin`, `canAdminProjects`).
    - **Xoá hẳn công việc (`DELETE /v1/work-items/:id`)**: `WorkItemDeletionService` chỉ kiểm `!permissionsOf(access).has('work_item.delete')` của VAI trong dự án (mặc định chủ nhiệm; tenant bật thêm cho vai khác như Quản lý) — tức **kể cả `isTenantAdmin` và `workspace.project.admin` không phải thành viên có `work_item.delete` cũng bị từ chối**; không còn đòi cờ tenant `workspace.work_item.delete` (công việc lẻ ngoài dự án cũng chỉ xét người giao việc).
- Tab **Tài chính** (`TabFinance` — sửa **`Giá trị hợp đồng`**, sửa **`Doanh thu dự kiến` / `Chi phí dự kiến`**, nút **`Ghi chi phí thực tế`** / thêm bút toán chi phí):
  - API: `PATCH /v1/projects/:id/finance`, `PATCH /v1/work-items/:id/costs`, `POST /v1/work-items/:id/cost-entries`.
  - Hiện tại: Guard `workspace.task.write`; `FinanceService` chỉ kiểm `hasProjectRole(access, 'manager')` (`project.update_all`, `isTenantAdmin`, `canAdminProjects`). **Chưa có action tenant riêng cho xem/ghi tài chính dự án**.
- Tab **Đơn từ** (`TabRequests`):
  - Nút **`Huỷ hiệu lực`** / **`Gửi lại yêu cầu huỷ`** đơn đã duyệt (`POST /v1/project-requests/:id/reverse`): `workspace.task.write` + `owner`, `isApprover`, `isTenantAdmin`, hoặc `canAdminProjects`.
  - Nút **`Xuất báo cáo (CSV)`** (chấm công dự án): xử lý ở client từ dữ liệu đọc được, chưa có quyền export riêng.
- Tab **Trao đổi** (`ChatDrawer` & `TabChats` / `ChatTimelinePane`):
  - **`Gửi`**, **`Trả lời`**, **`Đính kèm tệp`**, **`Tải tệp mới lên`** (gắn tài liệu qua `UploadDialog` cần `canWriteDocuments`): API `POST /v1/chat/messages`, `POST /v1/chat/messages/:id/reply`. Kiểm `workspace.task.write` + `member` + cấu hình `chatOnArchived`.
  - **`Sửa`** (trong 15 phút) & **`Thu hồi`**: `PATCH/DELETE /v1/chat/messages/:id` — chỉ chính tác giả (`createdBy === actor.userId`), quản trị cũng không sửa/xoá hộ.
- Tab **Liên quan** (`TabRelated`, `RelatedObjectsEditor`, `RelatedObjectCreateDialog`):
  - **`Thêm đối tượng`**, **`Tạo mới…`** (tạo hồ sơ ở module khác như CRM khách hàng/báo giá/hợp đồng), **`Gỡ liên kết`**: API `POST /v1/projects/:id/related-objects`, `POST /v1/work-items/:id/related-objects`, `DELETE /v1/related-objects/:id`, `POST /v1/related-objects/create`. Guard kiểm `workspace.task.write`; tạo hồ sơ nguồn chuyển tiếp phiên sang module gốc kiểm quyền của module đó.

#### 2.5. Khách hàng & Hợp đồng (`#customers`, `CustomersView`)
- Nút **`Khách hàng mới`**, **`Sửa`** (biểu tượng bút), **`Xoá`** khách hàng:
  - API: `POST /v1/customers`, `PATCH /v1/customers/:id`, `DELETE /v1/customers/:id`.
  - Hiện tại: **Không ẩn theo capability quyền**, guard chỉ kiểm `workspace.task.write`, **`CustomerService` không kiểm `canManage`/`isTenantAdmin`**. Chỉ khi `customersManagedByCrm = true` mới ẩn trên UI và backend chặn `409`.
  - Ngoài ra khi tạo dự án ở chế độ CRM: `POST /v1/crm-customers/:crmCustomerId/link` chỉ kiểm `canManage || isTenantAdmin` khi truyền `customerId` tường minh; link bình thường chỉ cần `workspace.task.write`.
- Nút **`Thêm hợp đồng`**, **`Sửa`**, **`Xoá`** hợp đồng:
  - API: `POST /v1/contracts`, `PATCH /v1/contracts/:id`, `DELETE /v1/contracts/:id`.
  - Hiện tại: Guard chỉ kiểm `workspace.task.write`; **`ContractService` không kiểm vai trò hay quyền quản trị nào**, và không bị khoá ngay cả khi CRM đang quản lý khách hàng.

#### 2.6. Tài liệu (`#documents` & tab Tài liệu, `DocumentPanel`)
- **`Tải lên`** (tạo tài liệu mới, tối đa nhiều tệp), **`Phiên bản mới`**, **`Đổi nhãn nội bộ / khách hàng`** (`audience`), **`Gắn vào công việc`** / **`Gỡ liên kết`**, **`Thêm vào thư mục`** / gỡ tham chiếu thư mục, **`Khoá để sửa`** / **`Mở khoá`**, **`Tạo thư mục`**, **`Đổi tên thư mục`**, **`Chuyển thư mục`**:
  - API: `POST /v1/documents`, `POST /v1/documents/:id/versions`, `POST /v1/documents/:id/versions/:versionId/complete`, `PATCH /v1/documents/:id/audience`, `POST/DELETE /v1/documents/:id/links*`, `POST/DELETE /v1/documents/:id/folder-refs*`, `POST /v1/documents/:id/lock`, `POST /v1/documents/:id/unlock`, `POST/PATCH /v1/folders*`.
  - Guard kiểm `workspace.document.write`. Ở cấp service (`DocumentService`): với kho chung (`!projectId`) nhiều thao tác (tạo/sửa/chuyển thư mục, gán/gỡ folder-ref, chỉnh audience ngoài dự án) đòi hỏi `actor.canManage || actor.isTenantAdmin`; với tài liệu/thư mục thuộc dự án đòi hỏi `member` dự án.
- **`Lưu trữ tài liệu`** (`DELETE /v1/documents/:id`) và **`Xoá thư mục`** (`DELETE /v1/folders/:id`):
  - Lưu trữ tài liệu: Guard kiểm `workspace.document.delete`; service kiểm `actor.canDeleteDocuments`, thêm điều kiện: nếu thuộc dự án phải `manager` dự án, nếu kho chung phải `actor.canManage || actor.isTenantAdmin`. UI chỉ hiện nút khi có `canDeleteDocuments`.
  - Xoá thư mục: **Guard kiểm nhầm `workspace.document.write`** (vì path là `/folders/:id`, không phải `/documents`). Trong service: thư mục dự án cho mọi `member` xoá (nếu rỗng); thư mục kho chung mới kiểm `actor.canDeleteDocuments`.
- **`Xem trước`** & **`Tải về`** (`GET /v1/documents/:id/download`):
  - Guard `workspace.read`; service lọc theo quyền xem dự án (nếu gắn dự án) hoặc `workspace.read` (nếu kho chung).

#### 2.7. Báo cáo (`#reports`, `ReportsView`)
- Nút **`Xuất Excel`** (mở `ExportDialog` chọn phần xuất) và drill-down bấm vào các thẻ KPI / ô bảng (`ReportItemsDialog`):
  - API: `GET /v1/reports`, `GET /v1/reports/items`.
  - Hiện tại: chỉ cần `workspace.read`. `Xuất Excel` chạy ở client, chưa có quyền xem báo cáo hay xuất báo cáo tách riêng khỏi `workspace.read`.

#### 2.8. Cài đặt (`#settings`)
- **Cấu hình chung** (`GeneralSettings`: bật/tắt tự tạo công việc mẫu, sửa danh sách công việc mẫu, cách tính tiến độ mặc định, quy tắc báo cáo tiến độ, tự lưu trữ, mở lưu trữ, chat khi lưu trữ, thứ tự ngày công, liên kết Quy trình) — API `PUT /v1/project-archive-settings`, `PUT /v1/workday-rules`: kiểm `canManage || isTenantAdmin`.
- **Vai trò trong dự án** (`ProjectRoleSettings`: **`Thêm vai trò`**, **`Sửa`**, **`Xoá`**) — API `POST/PUT/DELETE /v1/project-roles*`: kiểm `canManage || isTenantAdmin`.
- **Nhóm dự án** (`ProjectGroupSettings`: **`Thêm nhóm`**, **`Sửa`**, **`Xoá`**) — API `POST/PUT/DELETE /v1/project-groups*`: kiểm `canManage || isTenantAdmin`.
- **Nhóm báo cáo** (`ProjectReportGroupSettings`: **`Thêm nhóm`**, lên/xuống, **`Xoá`**, **`Lưu`**) — API `PUT /v1/project-report-groups`: kiểm `canManage || isTenantAdmin`.
- **Mã dự án** (`ProjectCodeSettings`: chọn mẫu/tiền tố/token/độ dài số/cách reset, **`Lưu`**) — API `PUT /v1/project-code-rule`: kiểm `canManage || isTenantAdmin`.
- **Trạng thái và ưu tiên** (`LabelSettings`: đổi tên/màu/thứ tự trạng thái, **`Thêm mức`** / **`Xoá mức`** ưu tiên, **`Lưu cài đặt`**) — API `PUT /v1/label-settings`: kiểm `canManage || isTenantAdmin`.
- **Nhãn** (`TagSettings`: **`Thêm nhãn`**, **`Sửa nhãn`**, **`Ẩn nhãn` / `Dùng lại nhãn`**, **`Xoá nhãn`**):
  - **Không đồng nhất**: `PATCH/DELETE /v1/tags/:id` kiểm `actor.isTenantAdmin` (từ chối `workspace.manage`), và UI (`tag-settings.tsx`) chỉ bật `canEdit` khi `capabilities.isTenantAdmin`; trong khi `POST /v1/tags` cho phép **mọi user có `workspace.task.write`** tạo nhãn toàn tenant!

---

#### 3. Dữ liệu hiển thị & phạm vi nhạy cảm (Displayed Data & Scopes)

| Nhóm dữ liệu / Bảng / Báo cáo | Trường nhạy cảm / Dữ liệu chính | Phạm vi hiển thị hiện tại | Ghi chú thiếu quyền che / lọc riêng |
|---|---|---|---|
| **Tài chính dự án** (`TabFinance`, `ProjectForm`, `ProjectsListView`, `ReportsView`, Export dự án/báo cáo) | `contractValue` (giá trị hợp đồng trước VAT), doanh thu/chi phí dự kiến (`plannedCost`), chi phí thực tế (`actualCost`), lợi nhuận dự kiến/thực tế, sổ chi tiết bút toán chi phí (`cost_entries` kèm mô tả, ngày chi, người ghi). | Theo dự án: chỉ user có `hasProjectRole(access, 'manager')` (tức `project.update_all`, `isTenantAdmin`, hoặc `workspace.project.admin`). Ở Báo cáo tổng hợp: chỉ trả `bundle.finance` khi `scope !== 'self'`. | **Chưa có quyền tenant độc lập** (ví dụ `workspace.finance.read` / `workspace.finance.write`): một người chỉ là `manager` một dự án nhỏ hay được gán `workspace.project.admin` mặc nhiên thấy toàn bộ giá trị hợp đồng, chi phí, lợi nhuận. |
| **Khách hàng & Hợp đồng Workspace** (`CustomersView`, `/v1/customers*`, `/v1/contracts*`) | Danh sách toàn bộ khách hàng (`code`, `name`, `note`, `crmCustomerId`), số lượng dự án/hợp đồng, toàn bộ hợp đồng và **giá trị hợp đồng (`value`)**, ngày ký, ghi chú. | **Toàn tenant** cho mọi user có `workspace.read`. Không lọc theo dự án tham gia hay phòng ban. | Bất kỳ user nào vào được Workspace (`workspace.read`) đều đọc được toàn bộ khách hàng và giá trị các hợp đồng của công ty; bất kỳ ai có `workspace.task.write` đều sửa/xoá được hợp đồng. |
| **Báo cáo tổng hợp & Dashboard** (`ReportsView`, `/v1/reports`, `/v1/reports/items`) | KPI tiến độ, tỷ lệ đúng hạn, giờ hoàn thành theo từng nhân sự (`performance`), tải công việc của từng nhân sự (`workload`), danh sách việc trễ hạn, tiến độ từng dự án, tổng hợp tài chính, drill-down chi tiết việc. | `ReportService` chia 3 mức tự động: `'tenant'` (`isTenantAdmin \|\| canAdminProjects`), `'managed'` (user là `owner`/`manager` ở ít nhất 1 dự án $\rightarrow$ thấy các dự án mình quản lý và toàn bộ nhân sự trong các dự án đó), `'self'` (chỉ việc của mình). | **Chưa có action riêng** cho Báo cáo (`workspace.report.read`) và Xuất Excel (`workspace.report.export`). User chỉ có `workspace.read` (nhất là nếu làm quản lý 1 dự án hoặc có `project.admin`) truy cập và xuất được toàn bộ dữ liệu hiệu suất nhân sự trong phạm vi đó. |
| **Danh sách Dự án & Thành viên** (`ProjectsListView`, `/v1/projects`, `/v1/project-refs`, `/v1/projects/:id/members`) | Mã/tên dự án, phòng ban phụ trách (`orgUnitId`), chủ đầu tư/khách hàng, tiến độ, danh sách thành viên & vai trò trong dự án. | Thành viên dự án (trừ khi `isTenantAdmin \|\| workspace.project.admin` thấy **toàn tenant**). Lưu ý không có tầng lọc theo **phòng ban/đơn vị** (`orgUnitId` chỉ là thuộc tính hiển thị/lọc, không dùng để phân quyền). | Chỉ có 2 cực: dự án tham gia vs toàn tenant (`workspace.project.admin`); chưa hỗ trợ phạm vi cấp đơn vị/phòng ban (`orgUnitId`) nếu cần. |
| **Công việc dự án & Nhật ký hoạt động** (`TabWork`, `TabActivity`, `/v1/projects/:id/work-items`, `/v1/projects/:id/activity`, `/v1/work-items/:id/history`) | Tên, mô tả, lý do vướng mắc, lý do huỷ / huỷ hiệu lực, điều kiện hoàn thành, lịch sử chuyển trạng thái và lịch sử sửa từng trường (`WorkItemStatusHistoryEntry`), dấu vết xoá công việc. | Trong dự án: thành viên có `project.view_all` thấy cả cây và nhật ký cả dự án; thiếu `project.view_all` (`project.view_related`) chỉ thấy các nhánh mình phụ trách/cùng làm/tạo. `isTenantAdmin` và `workspace.project.admin` thấy toàn bộ. | **Chưa tách quyền xem nhật ký audit (`activity`/`history`)** khỏi quyền xem dự án chung; mọi thành viên xem được công việc đều xem được toàn bộ log thay đổi trường và lý do huỷ hiệu lực của việc đó. |
| **Đơn từ gắn dự án & Chấm công dự án** (`TabRequests`, `/v1/projects/:id/requests`) | Danh sách đơn HRM/Quy trình gắn dự án (nghỉ phép, công tác, làm thêm giờ, tạm ứng — gồm ngày, giờ, loại đơn, chi tiết công tác, hồ sơ quy trình, lý do huỷ hiệu lực) + bảng chấm công từng thành viên theo ngày trong tháng + Export CSV. | **Mọi thành viên dự án** (kể cả `viewer` / `member`) gọi `GET /v1/projects/:id/requests` đều xem được toàn bộ đơn từ và bảng chấm công của các thành viên khác trong dự án đó! | Chưa có quyền tách riêng để giới hạn việc xem đơn từ (đặc biệt đơn tạm ứng, nghỉ phép, bảng công dự án) và xuất CSV chấm công chỉ cho quản lý dự án / chủ nhiệm. |
| **Tài liệu & Kho lưu trữ** (`DocumentPanel`, `/v1/documents*`, `/v1/folders*`) | Tệp tài liệu, phiên bản, phân loại đối tượng (`audience`: `internal` nội bộ vs `customer` khách hàng), nhật ký tải/xem (`DocumentDetail`), thư mục kho chung toàn công ty và thư mục dự án. | Tài liệu kho chung (`!projectId`): **mọi user có `workspace.read`** đều thấy (kể cả khi tab Tài liệu trên sidebar bị ẩn vì thiếu `canWriteDocuments`). Tài liệu dự án: lọc theo dự án truy cập (hoặc `seesAllProjects`). | 1) Sidebar ẩn menu Tài liệu theo `canWriteDocuments`, nhưng API `GET /v1/documents` không yêu cầu quyền đọc riêng ngoài `workspace.read`. 2) Chưa tách quyền xem tài liệu `customer` vs `internal` hay quyền xem nhật ký tải/xem tài liệu. |
| **Trao đổi (Chat)** (`ChatDrawer`, `TabChats`) | Nội dung tin nhắn, lượt nhắc `@`, danh sách `Đã xem`, tệp đính kèm. | Thành viên dự án hoặc `seesAllProjects`. Trong `ChatTimelinePane`, việc đọc không đánh dấu đã đọc. | Chưa phân biệt xem chat chung dự án vs chat công việc không thuộc mình (mọi thành viên dự án đều đọc được timeline trao đổi các công việc trong dự án). |
| **Công việc ngoài dự án & Việc của tôi** (`MyWorkView`, `StandaloneTasksView`) | Việc cá nhân, việc được giao, lịch cá nhân, nhắc tên. | **Cá nhân / theo vai trò trên việc**: `MyWorkService` và `StandaloneTaskService` chặn cứng theo `actor.userId`; user ngoài cuộc (kể cả `isTenantAdmin`) nhận `404` với standalone task. | Riêng `CalendarService.update` và `CalendarService.cancel` cho phép `actor.isTenantAdmin` sửa/huỷ sự kiện của người khác, trong khi `CalendarService.range` (không có `projectId`) chỉ trả lịch của chính mình. |
| **Danh bạ nhân sự & Cấu hình hệ thống** (`/v1/directory`, `/v1/project-roles`, `/v1/tags`, `/v1/project-archive-settings`, `/v1/workday-rules`, ...) | Tên, email, chức vụ, đơn vị công tác của toàn bộ nhân viên tenant (`/v1/directory`); toàn bộ cấu hình quy tắc hệ thống. | **Toàn tenant** cho mọi user có `workspace.read`. | Chưa tách quyền xem cấu hình hệ thống (`#settings`) khỏi người dùng thường (hiện ai có `workspace.read` cũng vào tab Cài đặt đọc toàn bộ cấu hình). |

---

#### 4. Đối chiếu `TENANT_PERMISSION_ACTIONS` hiện tại & Đề xuất bổ sung/tách quyền

Trong `packages/contracts/identity/src/lib/tenant-authorization.ts`:
- Các quyền hiện có: `workspace.read`, `workspace.manage`, `workspace.task.write`, `workspace.document.write`, `workspace.document.delete`, `workspace.project.create`, `workspace.project.admin`.
- Quy tắc kéo theo hiện có (`TENANT_ACTION_IMPLIES`):
  - `workspace.manage` $\rightarrow$ `workspace.read`, `workspace.task.write`, `workspace.document.write` (cố ý chưa gồm `workspace.document.delete`, `workspace.project.create`, `workspace.project.admin`).
  - `workspace.project.admin` $\rightarrow$ `workspace.read`, `workspace.task.write` (cố ý không gồm quyền tài liệu, `workspace.project.create`, `workspace.manage`).

| Key (hiện có hoặc đề xuất) | Group | Label tiếng Việt | Trạng thái | Ghi chú ánh xạ UI & API |
|---|---|---|---|---|
| `workspace.read` | Dự án & Công việc | Xem dự án, công việc và tài liệu | Đã có | Guard `workspace-access.guard.ts` dùng làm cổng vào toàn module và mọi route `GET /v1/*`. Cần cập nhật UI ẩn/tách những vùng dữ liệu nhạy cảm (Khách hàng, Hợp đồng, Báo cáo, Cài đặt) sang quyền riêng hoặc giữ tối thiểu cho Công việc của tôi / Dự án tham gia. |
| `workspace.task.write` | Dự án & Công việc | Ghi dự án và công việc | Đã có | Guard dùng chung cho mọi route non-`GET` ngoài `/documents` và `/folders`. Hiện quá rộng: đang cho phép luôn tạo dự án, sửa/xoá khách hàng & hợp đồng, tạo nhãn tenant, ghi sổ tài chính dự án. Nên thu hẹp chỉ còn thao tác công việc, trao đổi, lịch cá nhân/dự án, và các UI tạo/sửa việc nên kiểm `capabilities.canWriteTasks`. |
| `workspace.project.create` | Dự án & Công việc | Tạo dự án mới | Đã có | **Đã khai báo nhưng chưa thực thi**: cần đưa vào `WorkspaceStatus.capabilities.canCreateProjects`, kiểm tra ở `POST /v1/projects` (`WorkspaceAccessGuard` hoặc `ProjectService.create`) và ẩn/khoá nút `Tạo dự án`, `Dự án mới`, nút `+` trên sidebar nếu thiếu quyền (hoặc theo `isTenantAdmin`). |
| `workspace.project.admin` | Dự án & Công việc | Xem và thao tác toàn bộ dự án | Đã có | Đang cấp `canAdminProjects` trong `WorkspaceActor` (xem và có vai trò quản trị trên mọi dự án trong tenant). Lưu ý đồng bộ khai báo `canAdminProjects` vào type `WorkspaceStatus.capabilities` ở `workspace-api.ts`. |
| `workspace.manage` | Dự án & Công việc | Quản trị dự án, công việc và tài liệu | Đã có | Đang mở 6/7 mục trong `#settings` (`PUT project-archive-settings`, `workday-rules`, `project-roles`, `project-groups`, `project-report-groups`, `project-code-rule`, `label-settings`) và thao tác thư mục kho chung. Lưu ý sửa sự bất nhất ở `CatalogService` (`PATCH/DELETE /v1/tags/:id`) để hoặc nhận `workspace.manage` hoặc tách thành `workspace.settings.manage`. |
| `workspace.document.write` | Dự án & Công việc | Ghi tài liệu | Đã có | Guard kiểm cho mọi `POST/PATCH/DELETE` có `/documents` hoặc `/folders` (trừ `DELETE /documents/:id`). UI đang dùng quyền này để ẩn mục sidebar `#documents` (dù `GET /v1/documents` vẫn mở cho `workspace.read`). |
| `workspace.document.delete` | Dự án & Công việc | Xoá và lưu trữ tài liệu | Đã có | Guard kiểm cho `DELETE /v1/documents/:id`; service kiểm khi lưu trữ tài liệu và xoá thư mục kho chung (`!projectId`). **Cần vá lỗ hổng guard**: `DELETE /v1/folders/:id` hiện rơi vào `workspace.document.write`, cần map đúng hoặc kiểm chặt hơn ở guard. |
| `workspace.project.archive` | Dự án & Công việc | Lưu trữ và mở lưu trữ dự án | Đề xuất tách chi tiết | Tách khỏi `workspace.task.write` cho `POST /v1/projects/:id/archive`, `POST /v1/projects/:id/unarchive` và menu `Đóng hồ sơ…` / nút `Mở lưu trữ` (kết hợp `project.update_status` trong dự án). |
| `workspace.project.delete` | Dự án & Công việc | Huỷ dự án | Đề xuất tách chi tiết | Tách khỏi `workspace.task.write` cho `DELETE /v1/projects/:id` (`Huỷ dự án` trong `CancelProjectDialog`), hiện chỉ kiểm `owner` dự án hoặc `isTenantAdmin`/`canAdminProjects`. |
| `workspace.work_item.delete` | Dự án & Công việc | Xoá hẳn công việc | Đề xuất tách chi tiết | Ánh xạ tới `DELETE /v1/work-items/:id` (`Xoá công việc` / `DeleteWorkItemDialog`) và `DELETE /v1/standalone-tasks/:id`. Làm rõ quy tắc kết hợp giữa quyền tenant và `PROJECT_PERMISSIONS['work_item.delete']`. |
| `workspace.work_item.reverse` | Dự án & Công việc | Huỷ hiệu lực công việc và đơn từ | Đề xuất tách chi tiết | Ánh xạ tới `POST /v1/work-items/:id/reverse`, `POST /v1/standalone-tasks/:id/reverse`, `POST /v1/project-requests/:id/reverse` (`Huỷ hiệu lực…` công việc đã xong và đơn đã duyệt). |
| `workspace.finance.read` | Dự án & Công việc | Xem tài chính và giá trị hợp đồng dự án | Đề xuất mới | Tách quyền xem `GET /v1/projects/:id/finance`, `GET /v1/projects/:id/cost-entries`, `GET /v1/work-items/:id/cost-entries`, trường `contractValue` trong `GET /v1/projects`, khối `Tài chính tổng hợp` trong `#reports` và cột `Tổng giá trị dự án` khi Export; tránh để `workspace.project.admin` mặc nhiên thấy hết số tiền nếu không được cấp quyền tài chính. |
| `workspace.finance.write` | Dự án & Công việc | Cập nhật tài chính và chi phí dự án | Đề xuất mới | Tách khỏi `workspace.task.write` cho `PATCH /v1/projects/:id/finance`, `PATCH /v1/work-items/:id/costs`, `POST /v1/work-items/:id/cost-entries` và toàn bộ nút sửa giá trị hợp đồng / dự toán / `Ghi chi phí thực tế` trong `TabFinance` và `ProjectForm`. |
| `workspace.customer.read` | Dự án & Công việc | Xem danh mục khách hàng và hợp đồng | Đề xuất mới | Tách khỏi `workspace.read` cho `GET /v1/customers`, `GET /v1/customers/:id`, `GET /v1/customers/:id/contracts` và màn hình `#customers` (hiện đang mở toàn tenant cho mọi user có `workspace.read`, làm lộ giá trị hợp đồng). |
| `workspace.customer.write` | Dự án & Công việc | Tạo, sửa và xoá khách hàng, hợp đồng | Đề xuất mới | Tách khỏi `workspace.task.write` cho `POST/PATCH/DELETE /v1/customers*`, `POST/PATCH/DELETE /v1/contracts*`, nút tạo nhanh khách hàng trong `ProjectForm` và các nút `Khách hàng mới` / `Thêm hợp đồng` / `Sửa` / `Xoá` trong `CustomersView`. |
| `workspace.report.read` | Dự án & Công việc | Xem báo cáo tiến độ và hiệu suất | Đề xuất mới | Tách khỏi `workspace.read` cho màn hình `#reports` (`ReportsView`), `GET /v1/reports`, `GET /v1/reports/items` (có thể kết hợp `scope` theo dự án tham gia / quản lý / toàn tenant). |
| `workspace.report.export` | Dự án & Công việc | Xuất báo cáo Excel và CSV | Đề xuất mới | Kiểm soát các nút xuất dữ liệu ở client (`Xuất Excel` ở `ReportsView`; `Export` $\rightarrow$ `Xuất tất cả` / `Chọn trường để export` / `Xuất theo nhóm báo cáo` ở `ProjectsListView`; `Xuất báo cáo (CSV)` ở `TabRequests`), giúp chặn tải hàng loạt dữ liệu dự án/chấm công/tài chính. |
| `workspace.document.read` | Dự án & Công việc | Xem và tải tài liệu kho chung | Đề xuất tách chi tiết | Tách khỏi `workspace.read` để kiểm soát màn `#documents`, `GET /v1/documents*`, `GET /v1/folders*`, `GET /v1/documents/:id/download` đồng bộ với việc UI đang ẩn menu `Tài liệu` khi thiếu quyền tài liệu. |
| `workspace.settings.manage` | Dự án & Công việc | Cấu hình danh mục và quy tắc Dự án & Công việc | Đề xuất tách chi tiết | Tách phần cấu hình hệ thống (`#settings`: `project-archive-settings`, `workday-rules`, `project-roles`, `project-groups`, `project-report-groups`, `project-code-rule`, `label-settings`, và thống nhất luôn `POST/PATCH/DELETE /v1/tags*`) khỏi quyền quản trị vận hành dự án/tài liệu của `workspace.manage`. |

---

<a id="permission-audit-finance"></a>

### 6. Tài chính (`finance` · prefix `finance.*` · route `/modules/finance`)

#### 1. Menu, màn hình & tab

Tất cả các route frontend nằm trong `apps/finance-web/src/app/**` (với `basePath: '/modules/finance'` trong `apps/finance-web/next.config.js`), được bảo vệ ở tầng UI bởi `FinanceShell` + `canOpenPage` (`packages/features/finance/src/lib/finance-shell.tsx`, `finance-permissions.tsx`) dựa trên kết quả `GET /api/finance/v1/capabilities`. Ở backend, `FinanceAccessGuard` (`apps/finance-api/src/app/finance-access.guard.ts`) chỉ kiểm tra quyền vào module (`module.access` — có ít nhất 1 quyền `finance.*` hoặc `tenant.manage`), còn kiểm tra chi tiết từng hành động nằm trong `FinanceApplication` (`packages/modules/finance/src/lib/application/finance.application.ts`).

| Menu / Route | Màn hình / Tab | Mô tả chức năng | Quyền / Capability hiện kiểm soát |
|---|---|---|---|
| Menu: `Dashboard`<br>Route: `/modules/finance` (`/`) | `DashboardScreen` | Tổng quan tài chính: 4 thẻ KPI tháng hiện tại (Thu, Chi, Chênh lệch, Tổng số dư), 2 thẻ KPI cá nhân (Phiếu chờ bạn duyệt, Phiếu nháp/từ chối của bạn), biểu đồ dòng tiền 6 tháng, danh sách số dư tài khoản, 8 phiếu gần đây và các nút tạo nhanh. | Mọi user có ít nhất 1 quyền `finance.*` (`hasAnyFinanceAccess`). Khối KPI tiền, biểu đồ và số dư tài khoản chỉ có dữ liệu khi thỏa `canSeeBalances` (`finance.read` \| `finance.account.manage` \| `finance.report.read` \| bất kỳ `finance.*.approve`). |
| Menu: `Phiếu thu`<br>Route: `/modules/finance/receipts` | `VoucherListScreen` (`kind="RECEIPT"`):<br>- Tab trạng thái: `Tất cả`, `Nháp`, `Đã duyệt`<br>- Bộ lọc phạm vi: `Tất cả phiếu`, `Của tôi`, `Chờ tôi duyệt`, `Chờ tôi ghi sổ`, `Chờ ghi sổ (tất cả)`, `Từ quy trình` | Danh sách phiếu thu: thống kê theo kỳ, lọc theo tháng/khoảng ngày, tìm kiếm, lọc tài khoản/dự án/lý do, sắp xếp ở server, chọn cột hiển thị cá nhân, duyệt hàng loạt, menu chuột phải, xuất CSV. | `canOpenKind(c, 'RECEIPT')`: có `finance.receipt.create` \| `finance.receipt.approve` \| `finance.read`.<br>Các pill lọc `Chờ tôi duyệt`, `Chờ tôi ghi sổ`, `Chờ ghi sổ (tất cả)` ẩn nếu thiếu `finance.receipt.approve`. |
| Route: `/modules/finance/receipts/new`<br>Route nhúng: `/modules/finance/embed/receipts/new` | `VoucherFormScreen` (`kind="RECEIPT"`) | Biểu mẫu tạo mới hoặc nhân bản (`?from=<id>`) phiếu thu; gồm thông tin chung, hạch toán dự án, chi tiết dòng + thuế, hóa đơn, đính kèm, ghi chú rich-text, dự án liên quan. | UI kiểm trang gốc `/receipts` (`canOpenKind(c, 'RECEIPT')`); API `POST /v1/vouchers` kiểm `finance.receipt.create` (chặn nếu chỉ có `finance.read` hoặc `approve`). |
| Route: `/modules/finance/receipts/[id]`<br>Route nhúng: `/modules/finance/embed/receipts/[id]` | `VoucherDetailScreen` (`kind="RECEIPT"`) | Xem chi tiết phiếu thu, nguồn hồ sơ Quy trình/CRM (`SourcePanel`), tiến độ quy trình (`ProcedurePanel`), khối liên quan (`RelatedPanel`), dòng chi tiết, hóa đơn, tệp đính kèm, ghi chú và lịch sử xử lý. | UI kiểm trang gốc `/receipts`. API `GET /v1/vouchers/:id` kiểm `canViewVoucher`: `finance.read` \| `finance.receipt.approve` \| là chủ phiếu (`created_by = userId` và không phải nguồn CRM). |
| Route: `/modules/finance/receipts/[id]/edit`<br>Route nhúng: `/modules/finance/embed/receipts/[id]/edit` | `VoucherFormScreen` (`kind="RECEIPT"`, `id`) | Sửa phiếu thu thường (nháp, chờ duyệt trực tiếp, bị từ chối) hoặc phiếu có nguồn Quy trình/CRM (chờ ghi sổ). | UI khóa form nếu `!permissions.canEdit && !permissions.sourced.canEditSourced`. API `PUT /v1/vouchers/:id` kiểm `finance.receipt.create` + là chủ phiếu (phiếu thường) hoặc `finance.receipt.approve` + `can-act` (phiếu có nguồn). |
| Menu: `Phiếu chi`<br>Route: `/modules/finance/payments` (cùng `/new`, `/[id]`, `/[id]/edit` và `/embed/payments/*`) | `VoucherListScreen`, `VoucherFormScreen`, `VoucherDetailScreen` (`kind="PAYMENT"`) | Danh sách, tạo, sửa, nhân bản, xem chi tiết, duyệt/từ chối/huỷ/ghi sổ/trả hồ sơ phiếu chi (tương tự Phiếu thu, hỗ trợ thêm từ bước Tài chính của Quy trình). | `canOpenKind(c, 'PAYMENT')`: `finance.payment.create` \| `finance.payment.approve` \| `finance.read`. Thao tác tạo/sửa kiểm `finance.payment.create`; duyệt/ghi sổ/trả hồ sơ kiểm `finance.payment.approve`. |
| Menu: `Chuyển tiền`<br>Route: `/modules/finance/transfers` (cùng `/new`, `/[id]`, `/[id]/edit`) | `VoucherListScreen`, `VoucherFormScreen`, `VoucherDetailScreen` (`kind="TRANSFER"`) | Quản lý lệnh chuyển tiền nội bộ giữa tài khoản nguồn và tài khoản đích (không có dòng chi tiết, lý do, đối tượng, hóa đơn, hạch toán dự án hay luồng nguồn `INHERITED`). | `canOpenKind(c, 'TRANSFER')`: `finance.transfer.create` \| `finance.transfer.approve` \| `finance.read`. Tạo/sửa kiểm `finance.transfer.create`; duyệt/đảo/huỷ kiểm `finance.transfer.approve`. |
| Menu: `Tài khoản`<br>Route: `/modules/finance/accounts` | `AccountsScreen` + Modal `AccountDialog` + Drawer `LedgerDrawer` | Danh sách tài khoản ngân hàng & quỹ tiền mặt, số dư, tiền chờ chi, số lượng phiếu theo loại, tổng thu/chi; thêm/sửa tài khoản; xem Sổ tài khoản (bút toán sổ cái và số dư lũy tiến); xuất CSV. | UI & `GET /v1/accounts/:id/ledger` kiểm `canSeeBalances` (`finance.read` \| `finance.account.manage` \| `finance.report.read` \| bất kỳ `finance.*.approve`). Thêm/sửa tài khoản & hiện tài khoản ngừng dùng kiểm `finance.account.manage` (riêng `includeInactive` cho phép thêm `finance.settings.manage`). |
| Menu: `Báo cáo`<br>Route: `/modules/finance/reports` | `ReportsScreen`:<br>- Tab `Sổ thu chi` (`LedgerReport`)<br>- Tab `Phân tích` (`AnalysisView`) | - `Sổ thu chi`: bảng sổ cái chi tiết theo từng chứng từ, dư đầu kỳ, phát sinh thu/chi, tồn quỹ lũy tiến, tải vô hạn (`offset`/`limit`), xuất CSV.<br>- `Phân tích`: KPI tổng thu/chi/chênh lệch, biểu đồ dòng tiền, phân tích theo lý do & dự án, bảng biến động tài khoản, xuất CSV. | `capabilities.canReadReports`, `GET /v1/reports/summary` và `GET /v1/reports/ledger` kiểm: `finance.report.read` **hoặc** `finance.read` (`canReadAll`). |
| Menu: `Tùy chỉnh`<br>Route: `/modules/finance/settings` | `SettingsScreen`:<br>- Tab `Lý do thu`<br>- Tab `Lý do chi`<br>- Tab `Đối tượng thu chi`<br>- Tab `Quy trình duyệt`<br>- Tab `Khoá sổ và duyệt` | Cấu hình danh mục lý do thu/chi (mã, tên, đang dùng, bắt buộc dự án), danh mục đối tượng thu chi, gán quy trình duyệt (Trực tiếp / Procedure) theo từng loại phiếu, cấu hình ngày khoá sổ, cho phép tự duyệt, bắt buộc hạch toán dự án. | `capabilities.canManageSettings` (`finance.settings.manage`). API `POST/PUT /v1/catalogs/*`, `GET/PUT /v1/approval-bindings*`, `PUT /v1/settings` đều kiểm `finance.settings.manage`. (Lưu ý: `GET /v1/catalogs` và `GET /v1/settings` chỉ kiểm `hasAnyFinanceAccess`). |
| Route ẩn: `/modules/finance/open/[linkId]` | `OpenLinkScreen` | Đổi `linkId` (`sourceId` từ hồ sơ bên Procedure Engine) sang `id` & `kind` phiếu rồi điều hướng về màn chi tiết phiếu. | API `GET /v1/vouchers/by-link/:linkId` kiểm `hasAnyFinanceAccess` + `canViewVoucher` của phiếu đích. |

---

#### 2. Các nút bấm & hành động nghiệp vụ (Buttons / Actions)

#### A. Tổng quan (`DashboardScreen`)
- **Nút tạo nhanh (`Tạo phiếu thu`, `Tạo phiếu chi`, `Tạo phiếu chuyển tiền`)**: Điều hướng sang `/{receipts|payments|transfers}/new`. Ẩn/hiện theo `capabilities.{receipt|payment|transfer}.create`.
- **Nút `Xem tất cả` (khối Số dư tài khoản)**: Điều hướng `/accounts`. Chỉ hiển thị khi khối `showMoney` có dữ liệu (`canSeeBalances`).
- **Click mã phiếu ở `Phiếu gần đây`**: Điều hướng tới chi tiết phiếu.

#### B. Danh sách phiếu (`VoucherListScreen`)
- **Nút `Tạo mới`**: Điều hướng `/{path}/new`. Ẩn/hiện theo `capabilities.{kind}.create`.
- **Nút `Làm mới`**: Gọi `GET /v1/vouchers`. Chặn bởi quyền mở màn hình (`create` \| `approve` \| `finance.read`).
- **Nút `Xuất Excel`**: Xuất CSV (`downloadCsv`) các dòng đang hiển thị ở trang hiện tại (`voucherCsvRows`). **Chưa tách quyền riêng**, ai mở được danh sách đều bấm được khi có dữ liệu (`!data?.items.length`).
- **Popover `Cột` (`ColumnPicker`: bật/tắt cột, `Xuống dòng` / `Gọn một dòng`, `Về mặc định`) + kéo đổi bề ngang/vị trí cột**: Lưu cấu hình cột cá nhân qua `GET/PUT /v1/preferences/list-columns/:listKey` (chỉ kiểm `hasAnyFinanceAccess`) và `localStorage`.
- **Thanh duyệt hàng loạt (`Duyệt X phiếu` + checkbox chọn dòng)**:
  - API: `POST /v1/vouchers/bulk-approve`.
  - UI chỉ hiện cột checkbox và thanh duyệt hàng loạt khi `capabilities.{kind}.approve` là `true`.
  - Backend chạy duyệt từng phiếu theo đúng luật đơn lẻ (`approveVoucher` với `finance.<kind>.approve`, hoặc `postSourced` cho phiếu `INHERITED`).
- **Menu chuột phải (`buildVoucherMenu` trong `voucher-context-menu.ts`)**:
  - `Sửa`: hiện khi `canEdit || sourced.canEditSourced`, mở `/{path}/{id}/edit`.
  - `Duyệt ghi sổ`: hiện khi `canApprove || sourced.canPost`; nếu có `approveBlockedReason` thì hiện mục mờ kèm tooltip lý do. Gọi `POST /v1/vouchers/:id/post-sourced` (phiếu `INHERITED`), `POST /v1/vouchers/:id/procedure-action` (phiếu `PROCEDURE` đang `PENDING`), hoặc `POST /v1/vouchers/:id/approve` (phiếu thường).
  - `Huỷ`: hiện khi `canCancel` (đỏ, không Popconfirm xác nhận), gọi `POST /v1/vouchers/:id/cancel` (phiếu chưa ghi sổ -> **xóa cứng khỏi DB**; phiếu đã ghi sổ -> **đảo bút toán** rồi chuyển `CANCELLED`).
  - `Nhân bản`: hiện khi `capabilities.{kind}.create`, mở `/{path}/new?from={id}`.

#### C. Biểu mẫu lập & sửa phiếu (`VoucherFormScreen`)
- **Nút `Gửi duyệt` (phiếu thường) / `Lưu` (phiếu có nguồn)**:
  - Gọi `POST /v1/vouchers` (tạo mới, kiểm `finance.<kind>.create`) hoặc `PUT /v1/vouchers/:id` (sửa phiếu thường kiểm `finance.<kind>.create` + chủ phiếu; sửa phiếu `INHERITED` kiểm `finance.<kind>.approve` + `procedureStepCanAct` nếu là nguồn Quy trình).
  - Sau khi lưu, tự upload tệp đính kèm (`POST /v1/vouchers/:id/attachments` -> PUT S3 -> `POST /v1/vouchers/:id/attachments/:attachmentId/complete`) và với phiếu thường chưa `PENDING` sẽ gọi tiếp `POST /v1/vouchers/:id/submit` (kiểm `finance.<kind>.create` + chủ phiếu).
  - Lưu ý: Khi sửa phiếu `REJECTED` hoặc `PENDING` (`DIRECT`), `PUT /v1/vouchers/:id` tự động chuyển thẳng sang `PENDING` và kích hoạt lại quy trình (nếu có).
- **Nút `Hủy bỏ`**: Quay lại danh sách hoặc trang chi tiết.
- **Nút `Thêm dòng` / `Xoá dòng X`** (chi tiết thu/chi): Không kiểm quyền riêng, khóa khi phiếu nguồn ngoài Quy trình (`fromSource('amount')`).
- **Nút `Thêm hóa đơn` / `Xoá hoá đơn X`**: Không kiểm quyền riêng.
- **Khu vực `Đính kèm` (`Chọn từ máy`, kéo thả tệp, `Gỡ <file>`, `Bỏ <file>`, tải xuống tệp)**:
  - Upload/xác nhận/xóa tệp: `POST .../attachments`, `POST .../complete`, `DELETE .../attachments/:attachmentId`. Server (`attachments.store.ts`) kiểm: chủ phiếu + `finance.<kind>.create` (phiếu thường `DRAFT`/`REJECTED`), hoặc `finance.<kind>.approve` (phiếu `INHERITED` đang `OPEN`).
  - Tải xuống tệp (`GET .../attachments/:attachmentId/download`): chỉ kiểm quyền xem phiếu (`canViewVoucher`).
- **Rich-text `Ghi chú` (`NoteEditor`)**: Hỗ trợ dán/thả ảnh (chuyển thành file đính kèm hoặc gọi `uploadFinanceNoteImage` với `purpose: 'NOTE_IMAGE'`).

#### D. Chi tiết phiếu (`VoucherDetailScreen`)
Mọi nút hành động đều dựa trên đối tượng `voucher.permissions` do server tính toán (`computeVoucherPermissions` + khối `INHERITED` trong `FinanceApplication.buildVoucher`):
- **Nút `Sửa` / `Bổ sung thông tin`**: Hiện theo `can.canEdit` (`create` + chủ phiếu) hoặc `sourced.canEditSourced` (`approve` + được giao bước + không bị người khác giữ khóa mềm).
- **Nút `Gửi duyệt`**: Hiện theo `can.canSubmit` (chủ phiếu có `create`, trạng thái `DRAFT`/`REJECTED`). Gọi `POST /v1/vouchers/:id/submit`.
- **Nút `Duyệt`**: Hiện theo `can.canApprove`.
  - Nếu phiếu duyệt trực tiếp (`DIRECT`): gọi `POST /v1/vouchers/:id/approve` (kiểm `finance.<kind>.approve`, kiểm `allowSelfApproval`, ghi sổ cái và cấp mã chính thức). Hỗ trợ duyệt thẳng từ `DRAFT`/`REJECTED` nếu loại phiếu cấu hình `DIRECT`.
  - Nếu phiếu đang chạy quy trình (`PROCEDURE` + `PENDING`): gọi `POST /v1/vouchers/:id/procedure-action` (`action: 'approve'`). **Lưu ý kiểm quyền**: endpoint `procedureAction` chỉ kiểm `canViewVoucher` (tức `finance.read` hoặc `create` hoặc `approve`), quyền duyệt bước thực tế giao cho Procedure Engine kiểm tra qua session của người dùng (`applyProcedureAction`).
- **Nút `Từ chối`** (Popconfirm bắt buộc nhập lý do): Hiện theo `can.canReject`. Gọi `POST /v1/vouchers/:id/reject` (kiểm `finance.<kind>.approve`, không phải tự từ chối phiếu mình) hoặc `POST /v1/vouchers/:id/procedure-action` (`action: 'reject'`).
- **Nút `Thử lại` / `Áp lại`**: Hiện theo `can.canRetryProcedure` khi đồng bộ Procedure bị kẹt (`START_PENDING`, `FAILED`, `CONFLICT`), cấp cho chủ phiếu (`create`) hoặc người duyệt (`approve`). Gọi `POST /v1/vouchers/:id/procedure-retry`.
- **Nút mờ `Duyệt ghi sổ` (disabled)**: Hiện khi có quyền duyệt nhưng `approveBlockedReason` khác null (thiếu trường, không được tự duyệt, đang cấu hình qua quy trình, chưa tới lượt, người khác giữ khóa mềm).
- **Nút `Nhân bản`**: Hiện theo `capabilities.{kind}.create`.
- **Nút `Huỷ`**: Hiện theo `can.canCancel`, gọi `POST /v1/vouchers/:id/cancel` (không có hộp thoại xác nhận):
  - Phiếu thường chưa ghi sổ: chủ phiếu (`create`) hoặc người có `approve` (khi `status !== 'DRAFT'`) -> xóa cứng phiếu; nếu đang `PENDING` (`PROCEDURE`), gọi Procedure hủy hồ sơ trước.
  - Phiếu thường đã ghi sổ (`APPROVED`): yêu cầu `finance.<kind>.approve` -> gọi `postReversal` (đảo bút toán vào ngày hôm nay, chuyển `CANCELLED`).
  - Phiếu `INHERITED`: chưa ghi sổ -> xóa phiếu & phát `finance.voucher.returned` (yêu cầu `approve` + `can-act` nếu đang `OPEN`); đã ghi sổ nguồn CRM -> đảo bút toán (`approve`); đã ghi sổ nguồn Quy trình -> bị chặn (`canCancel = false`, phải hủy hiệu lực ở Procedure).
  - *Ghi chú backend*: Tồn tại thêm `DELETE /v1/vouchers/:id` (`deleteDraft`, chỉ chủ phiếu có `create` khi `DRAFT` hoặc `PENDING` trực tiếp) và `POST /v1/vouchers/:id/reverse` (`reverseVoucher`, yêu cầu `finance.<kind>.approve` và bắt buộc `note`, dùng được cho phiếu thường & nguồn CRM đã ghi sổ). Trên UI không có nút riêng gọi 2 endpoint này mà gộp vào nút `Huỷ`.
- **Các nút riêng cho phiếu có nguồn (`INHERITED`)**:
  - `Trả hồ sơ` (Popconfirm bắt buộc lý do): Hiện theo `sourced.canReturnSource` (`finance.<kind>.approve` + `can-act` + không bị người khác giữ khóa mềm). Gọi `POST /v1/vouchers/:id/return-source`.
  - `Ghi sổ` (Popconfirm): Hiện theo `sourced.canPost` (`finance.<kind>.approve` + `can-act` + không bị giữ khóa mềm + không tự ghi sổ phiếu CRM do mình đề nghị trừ khi bật `allowSelfApproval`). Gọi `POST /v1/vouchers/:id/post-sourced`.
  - `Nhận xử lý thay` (Popconfirm): Hiện theo `sourced.canTakeOver` (`finance.<kind>.approve` + `can-act` + đang có người khác giữ khóa mềm TTL 30 phút). Gọi `POST /v1/vouchers/:id/take-over`.
  - `Đảo lại`: Hiện theo `sourced.canRetryReversal` (`finance.<kind>.approve` khi nguồn ở trạng thái `REVERSAL_PENDING`). Gọi `POST /v1/vouchers/:id/retry-source-reversal`.

#### E. Danh sách tài khoản & Sổ tài khoản (`AccountsScreen`)
- **Checkbox `Hiện tài khoản ngừng dùng`**: Hiện luôn trên header; nhưng API `GET /v1/accounts?includeInactive=true` chỉ trả tài khoản ngừng dùng nếu có `finance.account.manage` hoặc `finance.settings.manage`.
- **Nút `Làm mới`**: Gọi `GET /v1/accounts`.
- **Nút `Xuất Excel`**: Xuất CSV toàn bộ danh sách tài khoản hiện có (bao gồm số dư, tổng thu, tổng chi). **Chưa tách quyền riêng** (ai vào được `/accounts` tức thỏa `canSeeBalances` đều xuất được).
- **Nút `Thêm tài khoản` & Nút `Sửa` (hình bút chì từng dòng)**: Ẩn/hiện theo `capabilities.canManageAccounts` (`finance.account.manage`). Mở modal `AccountDialog` (`POST /v1/accounts`, `PUT /v1/accounts/:id`), cho phép sửa mã, tên, loại, thông tin ngân hàng, **số dư đầu kỳ** (UI khóa khi đã có phát sinh thu/chi nhưng backend `accounts.store.ts` cho phép sửa `openingBalance` dù đã có bút toán), ngày bắt đầu sử dụng (khóa khi có bút toán), **cho phép số dư âm (thấu chi)** (`allowNegative`), **đang hoạt động** (`isActive`).
- **Nút `Sổ tài khoản` (hình quyển sách từng dòng)**: Hiện cho mọi user mở được `/accounts` (`canSeeBalances`). Mở `LedgerDrawer` gọi `GET /v1/accounts/:id/ledger`.
- **Link số đếm (`Phiếu thu`, `Phiếu chi`, `Phiếu chuyển tiền`)**: Chuyển tới danh sách phiếu lọc theo `accountId` và `month=all` (nếu user không có quyền mở loại phiếu đó thì sẽ bị chặn khi chuyển trang).

#### F. Báo cáo (`ReportsScreen` & `LedgerReport`)
- **Bộ lọc thời gian (presets `Tháng này`, `Tháng trước`, `Quý này`, `Năm nay`, `30 ngày gần nhất`, `Từ ngày`, `Đến ngày`), bộ lọc `Tài khoản`, bộ lọc `Dự án` (tab Phân tích), nút `Làm mới`**: Gọi `GET /v1/reports/ledger` và `GET /v1/reports/summary`. Chặn bởi `finance.report.read` **hoặc** `finance.read`.
- **Nút `Export` (tab `Sổ thu chi`)**: Tải tối đa 5.000 dòng từ `GET /v1/reports/ledger` và xuất file CSV. **Chưa có quyền xuất báo cáo riêng**.
- **Nút `Xuất Excel` (tab `Phân tích`)**: Xuất CSV tổng hợp dòng tiền, thu/chi theo lý do, theo dự án, biến động tài khoản. **Chưa có quyền xuất báo cáo riêng**.
- **Nút `Hiện tất cả` (cuối bảng `Sổ thu chi`)**: Tải phần còn lại lên tới 5.000 dòng.

#### G. Tùy chỉnh (`SettingsScreen`)
Tất cả các tab và nút thao tác trong `/settings` hiện được bảo vệ gộp bởi duy nhất 1 quyền `finance.settings.manage` (`capabilities.canManageSettings`):
- **Tab `Lý do thu` / `Lý do chi`**: Nút `Thêm`, nút `Sửa` (bút chì từng dòng), nút `Lưu` trong dialog (gồm checkbox `Đang dùng` và `Bắt buộc chọn dự án`). API: `POST /v1/catalogs/reasons`, `PUT /v1/catalogs/reasons/:id`.
- **Tab `Đối tượng thu chi`**: Nút `Thêm`, nút `Sửa`, nút `Lưu` trong dialog (mã, tên, `Đang dùng`). API: `POST /v1/catalogs/counterparty-groups`, `PUT /v1/catalogs/counterparty-groups/:id`.
- **Tab `Quy trình duyệt`**: Chọn `Cách duyệt` (`DIRECT` / `PROCEDURE`) và `Quy trình` cho từng loại phiếu (`Phiếu thu`, `Phiếu chi`, `Lệnh chuyển tiền`), nút `Lưu` từng dòng. API: `GET /v1/approval-bindings`, `GET /v1/approval-bindings/procedure-definitions`, `PUT /v1/approval-bindings/:kind`.
- **Tab `Khoá sổ và duyệt`**: Chọn `Khoá sổ đến ngày` (khóa hoặc xóa ngày để mở lại sổ), checkbox `Cho phép người lập tự duyệt phiếu của mình`, checkbox `Bắt buộc hạch toán dự án cho mọi phiếu thu/chi`, nút `Lưu cấu hình`. API: `PUT /v1/settings`.

---

#### 3. Dữ liệu hiển thị & phạm vi nhạy cảm (Displayed Data & Scopes)

#### A. Bảng dữ liệu, Dashboard, Báo cáo và trường thông tin nhạy cảm
1. **Dữ liệu số dư tài khoản & dòng tiền công ty**:
   - Hiển thị ở: `DashboardScreen` (KPI tháng, tổng số dư, biểu đồ 6 tháng, danh sách số dư tài khoản + tiền chờ chi `pendingOut`), `AccountsScreen` (số dư đầu kỳ, tổng thu, tổng chi, tổng tiền, chờ chi, số tài khoản ngân hàng, chủ tài khoản, chi nhánh, mức cho phép thấu chi), `LedgerDrawer` (sổ cái từng bút toán và `balanceAfter`), `VoucherFormScreen` (số dư trong dropdown chọn tài khoản `accountOptions`), `ReportsScreen` (toàn bộ sổ thu chi, tồn quỹ lũy tiến, biến động tài khoản, thu chi theo lý do và theo dự án).
   - Cơ chế che hiện tại: Backend dùng `canSeeBalances(actor)` để ẩn số dư (`balance: null`, `pendingOut: null`, `totalReceipts: null`, `totalPayments: null`, `receiptCount: null`, `paymentCount: null`, `transferCount: null`) đối với người chỉ có quyền lập phiếu (`finance.*.create`). Tuy nhiên, nếu người dùng có `finance.*.approve` (kể cả chỉ duyệt 1 loại phiếu), `finance.read`, `finance.account.manage` hoặc `finance.report.read`, họ xem được **toàn bộ số dư, biến động và sổ cái của tất cả tài khoản ngân hàng/quỹ tiền mặt công ty**.
2. **Báo cáo thu chi & tồn quỹ (`ReportsScreen`)**:
   - Bao gồm dữ liệu nhạy cảm cấp công ty: tổng doanh thu/chi phí thực tế, tồn quỹ lũy tiến từng ngày, cơ cấu thu/chi theo từng lý do và từng dự án.
   - Bất cập hiện tại: Người chỉ có `finance.read` (mô tả là xem phiếu/tài khoản) cũng tự động xem được toàn bộ báo cáo vì `finance.application.ts` check `can(actor, 'finance.report.read') || canReadAll(actor)`.
3. **Thông tin chi tiết chứng từ & đối tác**:
   - Danh sách & chi tiết phiếu thu/chi/chuyển tiền: số tiền, diễn giải chi tiết từng dòng, thuế suất, danh sách hóa đơn (`invoiceNo`, `invoiceDate`, `taxCode`, `amount`), thông tin người nộp/nhận (`counterpartyName`, `counterpartyAccountNo`, `counterpartyBank`), tệp đính kèm chứng từ (PDF/ảnh/Word/Excel), ghi chú HTML + ảnh nhúng, lịch sử xử lý (`voucher_events`: người tạo/sửa/gửi/duyệt/từ chối/trả hồ sơ/nhận xử lý thay/đảo bút toán + thời gian + lý do).
   - Thông tin từ nguồn ngoài: mã hồ sơ quy trình, tên quy trình, người đề nghị từ CRM (`requestedByName`), mã lần thu CRM.
4. **Cấu hình nhạy cảm kế toán**:
   - `booksLockedUntil` (ngày khóa sổ), `allowSelfApproval` (cấu hình cho phép tự duyệt), `requireAllocation` (bắt buộc hạch toán dự án).
   - Hiện `GET /v1/settings` và `GET /v1/catalogs` chỉ yêu cầu `hasAnyFinanceAccess`, tức mọi người vào được Finance đều đọc được cấu hình khóa sổ và cấu hình cho phép tự duyệt.
5. **Dữ liệu dự án liên kết từ Workspace**:
   - `GET /v1/workspace/projects` và `GET /v1/workspace/projects/:projectId/work-items` trả về danh sách dự án và công việc **toàn tenant** cho mọi người dùng vào được Tài chính (không lọc theo thành viên dự án).
   - Ngược lại, API `GET /v1/projects/:projectId/vouchers` (dùng cho tab "Tài chính" bên Workspace) kiểm tra cả quyền ở Workspace (`projectFinanceAccess`) lẫn `finance.read` ở Tài chính, và cố tình ẩn tên tài khoản ngân hàng/người nộp nhận (`FinanceProjectVoucher`).

#### B. Phân biệt phạm vi dữ liệu (Cá nhân vs Phòng ban vs Toàn tenant)
- **Phạm vi Cá nhân (`created_by = userId` và không phải nguồn CRM)**:
  - Áp dụng cho người chỉ có quyền `finance.<kind>.create` (không có `finance.read` và không có `finance.<kind>.approve`): chỉ thấy và thao tác trên phiếu do chính mình lập (`OWNER_SQL` trong `vouchers.store.ts`). Không thấy số dư tài khoản, không thấy báo cáo, không thấy phiếu từ CRM (kể cả khi mình là người đề nghị thu bên CRM).
  - Cá nhân hóa giao diện: bộ cột hiển thị (`preferences/list-columns/:listKey`) lưu riêng theo từng `userId`.
- **Phạm vi Phòng ban / Đơn vị**:
  - **Không tồn tại** trong phân hệ Tài chính. Mã nguồn không có cột hay cơ chế lọc theo `departmentId` / `orgUnitId`. (Chỉ có cơ chế bước Quy trình: với bộ lọc `Chờ tôi ghi sổ` (`scope=to-post`), Tài chính hỏi Procedure Engine `can-act` cho các bước giao theo đơn vị/chức danh, giới hạn tối đa `TO_POST_CANDIDATE_LIMIT = 50` phiếu mới nhất).
- **Phạm vi Toàn tenant**:
  - Người có `finance.read`: thấy toàn bộ phiếu của cả 3 loại (thu, chi, chuyển tiền) trên toàn tenant, thấy toàn bộ số dư tài khoản, sổ cái tài khoản, và toàn bộ báo cáo thu chi (`Sổ thu chi` & `Phân tích`).
  - Người có `finance.<kind>.approve`: mặc nhiên thấy **toàn bộ phiếu thuộc loại phiếu đó trên toàn tenant** (gồm cả phiếu nháp của người khác chưa gửi duyệt, phiếu đã duyệt, phiếu CRM/Procedure), đồng thời thấy toàn bộ số dư và sổ cái của tất cả tài khoản (`canSeeBalances`). Chưa tách được phạm vi "chỉ xem phiếu chờ duyệt của mình / đã gửi duyệt" với "xem toàn bộ phiếu nháp của người khác".
  - Người có `finance.account.manage` hoặc `finance.report.read`: thấy toàn bộ tài khoản, số dư và sổ cái toàn tenant.

---

#### 4. Đối chiếu `TENANT_PERMISSION_ACTIONS` hiện tại & Đề xuất bổ sung/tách quyền

| Key (hiện có hoặc đề xuất) | Group | Label tiếng Việt | Trạng thái | Ghi chú ánh xạ UI & API |
|---|---|---|---|---|
| `finance.read` | Tài chính · Truy cập | Vào Tài chính, xem toàn bộ phiếu, tài khoản và báo cáo | Đã có | Hiện cho phép xem toàn bộ phiếu (thu/chi/chuyển tiền), xem số dư & sổ tài khoản, tab Tài chính dự án (`GET /v1/projects/:projectId/vouchers`), và kéo theo luôn quyền xem Báo cáo (`canReadReports`). Nếu tách các quyền `.read` chi tiết bên dưới thì nên đưa `finance.read` về quyền đọc dùng chung/tối thiểu hoặc bao hàm bởi các quyền chi tiết qua `TENANT_ACTION_IMPLIES`. |
| `finance.manage` | Tài chính · Quản trị | Toàn quyền nghiệp vụ Tài chính trong tenant | Đã có | Bao hàm toàn bộ các quyền `finance.*` qua `TENANT_ACTION_IMPLIES`. |
| `finance.receipt.read` | Tài chính · Phiếu thu | Xem toàn bộ phiếu thu toàn tenant | Đề xuất mới | Tách quyền xem toàn bộ phiếu thu khỏi `finance.read` và khỏi `finance.receipt.approve` (để người chỉ duyệt không mặc nhiên xem nháp cá nhân của người khác nếu không muốn, hoặc cho kế toán viên chỉ xem phiếu thu mà không xem phiếu chi/báo cáo). Ánh xạ: `/receipts`, `GET /v1/vouchers?kind=RECEIPT`, `GET /v1/vouchers/:id`, `GET /v1/linkable/*` (`finance.receipt`). |
| `finance.receipt.create` | Tài chính · Phiếu thu | Lập, sửa và gửi duyệt phiếu thu của mình | Đã có | Ánh xạ: nút `Tạo mới` (`/receipts/new`), `Nhân bản`, `Sửa`, `Gửi duyệt`, `Thử lại`/`Áp lại` (chủ phiếu), đính kèm/gỡ tệp trên phiếu thu của mình (`POST/PUT /v1/vouchers`, `POST /v1/vouchers/:id/submit`, `attachments`). Hiện đang gộp cả quyền xóa/huỷ phiếu nháp (`DELETE /v1/vouchers/:id`, `POST /v1/vouchers/:id/cancel`). |
| `finance.receipt.delete` | Tài chính · Phiếu thu | Xoá hoặc huỷ phiếu thu chưa ghi sổ của mình | Đề xuất tách chi tiết | Tách từ `finance.receipt.create` cho thao tác xóa/huỷ phiếu chưa ghi sổ (`DELETE /v1/vouchers/:id`, nút `Huỷ` gọi `POST /v1/vouchers/:id/cancel` khi chưa `APPROVED`). |
| `finance.receipt.approve` | Tài chính · Phiếu thu | Duyệt, từ chối và huỷ phiếu thu | Đã có | Ánh xạ: nút `Duyệt`, `Duyệt ghi sổ`, `Duyệt X phiếu` (`bulk-approve`), `Từ chối`, `Huỷ` phiếu chưa ghi sổ của người khác, và toàn bộ thao tác phiếu nguồn (`post-sourced`, `return-source`, `take-over`, `updateSourced`, `retry-source-reversal`). Hiện cũng gộp cả đảo bút toán phiếu đã ghi sổ và kiểm soát cả quyền xem phiếu thu toàn tenant. |
| `finance.receipt.reverse` | Tài chính · Phiếu thu | Huỷ phiếu thu đã ghi sổ (đảo bút toán) | Đề xuất tách chi tiết | Tách từ `finance.receipt.approve`: kiểm soát riêng hành động rủi ro cao làm biến động sổ cái (`POST /v1/vouchers/:id/reverse` và `POST /v1/vouchers/:id/cancel` khi `status === 'APPROVED'`). |
| `finance.receipt.export` | Tài chính · Phiếu thu | Xuất danh sách phiếu thu ra Excel/CSV | Đề xuất mới | Hiện nút `Xuất Excel` trên `VoucherListScreen` (`kind="RECEIPT"`) chưa có quyền kiểm soát riêng. |
| `finance.payment.read` | Tài chính · Phiếu chi | Xem toàn bộ phiếu chi toàn tenant | Đề xuất mới | Tương tự `finance.receipt.read` cho màn `/payments`, `GET /v1/vouchers?kind=PAYMENT`, `GET /v1/vouchers/:id`, `linkable` (`finance.payment`). |
| `finance.payment.create` | Tài chính · Phiếu chi | Lập, sửa và gửi duyệt phiếu chi của mình | Đã có | Ánh xạ: `Tạo mới` (`/payments/new`), `Nhân bản`, `Sửa`, `Gửi duyệt`, đính kèm trên phiếu chi của mình. |
| `finance.payment.delete` | Tài chính · Phiếu chi | Xoá hoặc huỷ phiếu chi chưa ghi sổ của mình | Đề xuất tách chi tiết | Tách từ `finance.payment.create` cho `DELETE /v1/vouchers/:id` và nút `Huỷ` phiếu chi chưa ghi sổ. |
| `finance.payment.approve` | Tài chính · Phiếu chi | Duyệt, từ chối và huỷ phiếu chi | Đã có | Ánh xạ: `Duyệt`, `Duyệt ghi sổ`, `bulk-approve`, `Từ chối`, `Huỷ` phiếu chờ duyệt, và các thao tác phiếu nguồn Quy trình (`post-sourced`, `return-source`, `take-over`, `updateSourced`, `retry-source-reversal`). |
| `finance.payment.reverse` | Tài chính · Phiếu chi | Huỷ phiếu chi đã ghi sổ (đảo bút toán) | Đề xuất tách chi tiết | Tách từ `finance.payment.approve` cho thao tác đảo bút toán phiếu chi đã ghi sổ (`reverse` / `cancel` khi `APPROVED`). |
| `finance.payment.export` | Tài chính · Phiếu chi | Xuất danh sách phiếu chi ra Excel/CSV | Đề xuất mới | Kiểm soát nút `Xuất Excel` trên `VoucherListScreen` (`kind="PAYMENT"`). |
| `finance.transfer.read` | Tài chính · Chuyển tiền | Xem toàn bộ lệnh chuyển tiền toàn tenant | Đề xuất mới | Tách quyền đọc toàn bộ lệnh chuyển tiền (`/transfers`, `GET /v1/vouchers?kind=TRANSFER`, `linkable` `finance.transfer`). |
| `finance.transfer.create` | Tài chính · Chuyển tiền | Lập, sửa và gửi duyệt lệnh chuyển tiền của mình | Đã có | Ánh xạ: `Tạo mới` (`/transfers/new`), `Nhân bản`, `Sửa`, `Gửi duyệt`, đính kèm trên lệnh chuyển tiền của mình. |
| `finance.transfer.delete` | Tài chính · Chuyển tiền | Xoá hoặc huỷ lệnh chuyển tiền chưa ghi sổ của mình | Đề xuất tách chi tiết | Tách từ `finance.transfer.create` cho `DELETE /v1/vouchers/:id` và nút `Huỷ` lệnh chuyển tiền chưa ghi sổ. |
| `finance.transfer.approve` | Tài chính · Chuyển tiền | Duyệt, từ chối và huỷ lệnh chuyển tiền | Đã có | Ánh xạ: `Duyệt`, `Duyệt ghi sổ`, `bulk-approve`, `Từ chối`, `Huỷ` lệnh chuyển tiền. |
| `finance.transfer.reverse` | Tài chính · Chuyển tiền | Huỷ lệnh chuyển tiền đã ghi sổ (đảo bút toán) | Đề xuất tách chi tiết | Tách từ `finance.transfer.approve` cho thao tác đảo bút toán lệnh chuyển tiền đã ghi sổ. |
| `finance.transfer.export` | Tài chính · Chuyển tiền | Xuất danh sách lệnh chuyển tiền ra Excel/CSV | Đề xuất mới | Kiểm soát nút `Xuất Excel` trên `VoucherListScreen` (`kind="TRANSFER"`). |
| `finance.voucher.source.process` | Tài chính · Phiếu có nguồn | Xử lý, sửa, ghi sổ và trả hồ sơ phiếu tạo từ Quy trình/CRM | Đề xuất tách chi tiết | Hiện gộp vào `finance.receipt.approve` / `finance.payment.approve`. Cho phép tách riêng vai trò kế toán ghi sổ phiếu từ Quy trình/CRM (`updateSourced`, `post-sourced`, `return-source`, `retry-source-reversal`) với người duyệt phiếu thường. |
| `finance.voucher.source.take_over` | Tài chính · Phiếu có nguồn | Nhận xử lý thay phiếu có nguồn đang được người khác giữ | Đề xuất tách chi tiết | Ánh xạ: nút `Nhận xử lý thay` (`POST /v1/vouchers/:id/take-over`). Hiện gộp chung vào `finance.<kind>.approve`. |
| `finance.account.read` | Tài chính · Danh mục | Xem danh sách tài khoản, số dư và sổ tài khoản | Đề xuất mới | Tách khỏi `canSeeBalances` gộp chung (`finance.read`, `finance.report.read`, `finance.*.approve`). Ánh xạ: menu `Tài khoản` (`/accounts`), `GET /v1/accounts`, `GET /v1/accounts/:id`, `GET /v1/accounts/:id/ledger` (`LedgerDrawer`), khối số dư ở Dashboard. |
| `finance.account.manage` | Tài chính · Danh mục | Quản lý tài khoản ngân hàng và quỹ tiền mặt của công ty | Đã có | Ánh xạ: `Thêm tài khoản`, `Sửa` tài khoản (`POST /v1/accounts`, `PUT /v1/accounts/:id`), checkbox/query `includeInactive`. |
| `finance.account.export` | Tài chính · Danh mục | Xuất danh sách tài khoản và số dư ra Excel/CSV | Đề xuất mới | Kiểm soát nút `Xuất Excel` trên `AccountsScreen`. |
| `finance.report.read` | Tài chính · Báo cáo | Xem báo cáo thu chi và dòng tiền | Đã có | Ánh xạ: menu `Báo cáo` (`/reports`), `GET /v1/reports/summary`, `GET /v1/reports/ledger`. **Cần sửa** `finance.application.ts` để bỏ việc `finance.read` tự động mở được Báo cáo nếu giữ tách biệt quyền này. |
| `finance.report.export` | Tài chính · Báo cáo | Xuất báo cáo thu chi và sổ quỹ ra Excel/CSV | Đề xuất mới | Kiểm soát nút `Export` ở tab `Sổ thu chi` (`LedgerReport`) và nút `Xuất Excel` ở tab `Phân tích` (`AnalysisView`), cũng như giới hạn tải 5.000 dòng khi export. |
| `finance.settings.manage` | Tài chính · Cấu hình | Cấu hình danh mục lý do, quy trình duyệt và khoá sổ | Đã có | Hiện đang gộp toàn bộ màn `/settings` (`catalogs`, `approval-bindings`, `settings`). Có thể giữ làm action cha (manage) hoặc tách 3 nhóm con bên dưới. |
| `finance.catalog.manage` | Tài chính · Cấu hình | Quản lý danh mục lý do thu/chi và đối tượng thu chi | Đề xuất tách chi tiết | Tách từ `finance.settings.manage`: kiểm soát 3 tab `Lý do thu`, `Lý do chi`, `Đối tượng thu chi` (`POST/PUT /v1/catalogs/reasons`, `POST/PUT /v1/catalogs/counterparty-groups`). |
| `finance.approval.manage` | Tài chính · Cấu hình | Cấu hình quy trình duyệt cho từng loại phiếu | Đề xuất tách chi tiết | Tách từ `finance.settings.manage`: kiểm soát tab `Quy trình duyệt` (`GET/PUT /v1/approval-bindings*`). |
| `finance.books.lock` | Tài chính · Cấu hình | Khoá sổ, mở lại sổ và cấu hình quy tắc duyệt (tự duyệt, bắt buộc dự án) | Đề xuất tách chi tiết | Tách từ `finance.settings.manage`: kiểm soát tab `Khoá sổ và duyệt` (`PUT /v1/settings`), đặc biệt là thao tác nhạy cảm mở lại kỳ đã khóa sổ và bật `allowSelfApproval` (nhân sự quản trị danh mục thông thường không nên tự mở khóa sổ hoặc bật tự duyệt). |
| `finance.project.read` | Tài chính · Dự án | Xem tab Thu chi của dự án Workspace | Đề xuất mới | Tách khỏi `finance.read` cho endpoint `GET /v1/projects/:projectId/vouchers`, giúp chủ nhiệm dự án xem được dòng tiền dự án mình phụ trách mà không cần cấp `finance.read` để xem toàn bộ phiếu/tài khoản công ty. |

---

<a id="permission-audit-shared"></a>

### 7. Hồ sơ & Tài liệu (`shared` · prefix `shared.*` · route `/modules/shared`)

#### 1. Menu, màn hình & tab

Phân hệ **Hồ sơ & Tài liệu** (`shared`, App web `apps/shared-web`, route Next.js `/modules/shared` với trang duy nhất `apps/shared-web/src/app/page.tsx` render `<SharedScreen />`) sử dụng `ModuleShell` và điều hướng hash (`useHashView`) qua 3 mục sidebar chính cùng các sub-view/tab sau:

| Menu / Route | Màn hình / Tab | Mô tả chức năng | Quyền / Capability hiện kiểm soát |
|---|---|---|---|
| **Tài liệu · Tài liệu công ty**<br>`/modules/shared#library`<br>`/modules/shared#library/<folderId>` | `SharedScreen` → `LibraryView` (`ContentsTable`, `FolderTree`, `FolderDetail` / `DocumentDetail`) | Kho tài liệu cấp công ty theo cây thư mục tối đa 6 cấp; tìm kiếm toàn kho/nhánh, lọc theo loại hồ sơ (`KIND_OPTIONS`) và trạng thái (`Đang dùng`, `Sắp hết hiệu lực` ≤ 60 ngày, `Đã lưu trữ`); kéo thả tệp/thư mục để tải lên; xem trước PDF/ảnh, tải xuống, quản lý phiên bản, khoá/mở khoá, lưu trữ, chia sẻ thư mục. | Guard yêu cầu `shared.read` (`GET /v1/status`, `GET /v1/folders`, `GET /v1/documents`, `GET /v1/documents/:id`).<br>Các nút/thao tác trên giao diện ẩn hiện theo `capabilities` (`canManage`, `canWriteDocuments`, `canDeleteDocuments`, `isTenantAdmin`) kết hợp quyền trên từng thư mục (`SharedFolder.access`: `viewer`, `editor`, `manager`). |
| **Cây thư mục → Thùng rác**<br>`/modules/shared#library/trash` | `LibraryView` → `TrashPanel` | Danh sách thư mục và tài liệu đã chuyển vào Thùng rác (tìm kiếm theo tên, vị trí, số hiệu); cho phép khôi phục về chỗ cũ hoặc chọn thư mục khác, xoá vĩnh viễn từng mục hoặc dọn sạch Thùng rác. | Thanh bên cây thư mục chỉ hiện mục `Thùng rác` và chỉ cho vào route `library/trash` khi `capabilities.canDeleteDocuments \|\| capabilities.isTenantAdmin` (`shared.document.delete` hoặc `tenant-admin`).<br>Nút `Xoá vĩnh viễn` và `Dọn Thùng rác` chỉ hiện khi `purge` = `isTenantAdmin \|\| (canDeleteDocuments && canManage)`. |
| **Tài liệu · Kho NAS**<br>`/modules/shared#nas` | `SharedScreen` → `NasView` | Duyệt trực tiếp các thư mục chia sẻ được ánh xạ từ NAS công ty (Synology DSM, không sao chép vào kho nền tảng): xem danh sách, xem trước PDF/ảnh, tải về, tạo thư mục, đổi tên, kéo thả di chuyển, tải tệp/thư mục lên, xoá mục trên NAS. | Menu chỉ hiện khi `status.nasEnabled === true` (tenant đã bật kết nối NAS).<br>Server yêu cầu `shared.read`, tài khoản ERP đã được ghép với tài khoản NAS (`nas_accounts.erp_user_id`), và quyền đọc/ghi trên thư mục chia sẻ NAS (bị chặn trần ghi bởi `canWriteDocuments \|\| isSharedManager`). |
| **Quản trị · Dung lượng** → Tab **Dung lượng**<br>`/modules/shared#storage` | `SharedScreen` → `StorageSettings` (`tab='usage'`) → `StorageView` | Theo dõi tổng dung lượng tệp đã dùng của cả tenant so với hạn mức gói (kèm gói mua thêm), biểu đồ thanh mức độ, thống kê theo từng phân hệ (`shared`, `workspace`, `procedure-engine`, `hrm`, `inventory`, `maintenance`, `finance`, `social`, `chat`) và bảng quy định dung lượng các gói. | Menu và màn hình `StorageSettings` chỉ hiện khi `capabilities.canManage` (`shared.manage` hoặc `tenant-admin`).<br>Lưu ý: endpoint `GET /v1/storage` thực tế chỉ kiểm `shared.read` ở Guard, vì banner cảnh báo dung lượng ở `SharedScreen` gọi `loadStorageUsage()` cho mọi người dùng đã vào phân hệ. |
| **Quản trị · Dung lượng** → Tab **Kho lưu trữ ngoài**<br>`/modules/shared#storage` | `StorageSettings` (`tab='external'`) → `ExternalStoragePanel` | Cấu hình kho đối tượng S3 riêng của tenant (NAS S3/MinIO/S3/R2, chế độ `proxy` qua ERP hoặc `direct`), theo dõi số tệp/dung lượng nằm ở kho nền tảng vs kho ngoài, thử kết nối, lưu cấu hình và chuyển lô tệp từ máy chủ ERP sang kho ngoài. | Tab nằm trong `StorageSettings` (`capabilities.canManage` để xem qua `GET /v1/settings/storage`).<br>Form sửa, nút `Thử kết nối`, `Lưu cấu hình`, `Chuyển sang kho ngoài` chỉ bật khi `settings.editable` = `actor.isTenantAdmin` (và máy chủ có `SHARED_STORAGE_SECRET_KEY`). `shared.manage` chỉ xem được, không sửa được. |
| **Quản trị · Dung lượng** → Tab **Kết nối NAS**<br>`/modules/shared#storage` | `StorageSettings` (`tab='nas'`) → `NasConnectionPanel` | Cấu hình kết nối Synology DSM (URL, tài khoản, mật khẩu, chu kỳ đồng bộ phút, chọn danh sách thư mục chia sẻ ánh xạ vào ERP), thử kết nối, lưu cấu hình và bấm đồng bộ danh bạ/quyền NAS ngay. | Xem cấu hình: `shared.manage` hoặc `tenant-admin` (`GET /v1/settings/nas`).<br>Nút `Đồng bộ ngay` (`POST /v1/settings/nas/sync`): `shared.manage` hoặc `tenant-admin`.<br>Sửa form, `Thử kết nối` (`POST /v1/settings/nas/test`), `Lưu` (`PUT /v1/settings/nas`): chỉ `tenant-admin` (`settings.editable`). |
| **Quản trị · Dung lượng** → Tab **Tài khoản NAS**<br>`/modules/shared#storage` | `StorageSettings` (`tab='accounts'`) → `NasAccountsPanel` | Xem danh sách tài khoản đồng bộ từ NAS, nhóm trên NAS, trạng thái ghép với nhân sự ERP (`Tự ghép`, `Ghép tay`, `Chưa ghép`), lọc tài khoản chưa ghép và chọn/gỡ ghép nhân sự ERP. | Xem danh sách (`GET /v1/settings/nas/accounts`): `shared.manage` hoặc `tenant-admin`.<br>Thay đổi ghép nhân sự (`PUT /v1/settings/nas/accounts/:name`): chỉ `tenant-admin` (`settings.editable`). |

---

#### 2. Các nút bấm & hành động nghiệp vụ (Buttons / Actions)

#### A. Thanh đầu trang `SharedScreen` & Thanh công cụ `LibraryView`
- **Nút `Thư mục mới`** (header `SharedScreen`, mở `FolderDialog` tạo mới):
  - API: `POST /api/shared/v1/folders`.
  - Hiện/kiểm soát: Ở gốc kho cần `capabilities.canManage` (`shared.manage`); trong một thư mục cần `rightsOf(capabilities, current.access).write` (`shared.document.write` + quyền `Sửa` ở thư mục, hoặc `shared.manage`).
- **Nút `Tải lên`** (header `SharedScreen`, mở `UploadDialog`):
  - API: `POST /api/shared/v1/documents` → `PUT <uploadUrl>` → `POST /api/shared/v1/documents/:id/versions/:versionId/complete` (và có thể gọi `POST /api/shared/v1/folders` nếu tải cả cây thư mục, hoặc `POST /api/shared/v1/documents/:id/versions` nếu tải lại tệp bị lỗi dở).
  - Hiện/kiểm soát: Hiện khi có ít nhất 1 thư mục có quyền `write` (`canUploadSomewhere`), disabled khi vượt hạn mức cứng (`usage.enforcement === 'hard' && tone === 'over'`). Guard & Service yêu cầu `shared.document.write` (hoặc `shared.manage`) + quyền `Sửa` trên thư mục đích.
- **Ô tìm kiếm, bộ lọc `Loại hồ sơ` & `Trạng thái`** (`Đang dùng`, `Sắp hết hiệu lực`, `Đã lưu trữ`):
  - API: `GET /api/shared/v1/documents?folderId=...&search=...&kind=...&status=...&expiringWithinDays=60`.
  - Hiện/kiểm soát: Không chặn theo action riêng; ai có `shared.read` đều dùng được, kết quả tự lọc theo thư mục và độ mật người gọi được xem (`canSee`).

#### B. Cây thư mục (`FolderTree`), Bảng nội dung (`ContentsTable`), Menu chuột phải (`ContextMenu`) & Panel chi tiết (`FolderDetail`, `DocumentDetail`)

1. **Thao tác với Thư mục:**
   - **Mở thư mục** (double-click dòng hoặc nút `Mở thư mục` trên `FolderDetail`, mục menu `Mở` / `Đến vị trí thư mục`): điều hướng hash `#library/<folderId>`, không tách quyền riêng (chỉ cần thấy thư mục).
   - **Tạo thư mục con / Tải file lên / Tải thư mục lên** (menu chuột phải trên dòng thư mục, vùng trống thư mục, hoặc kéo thả tệp/thư mục vào dòng/bảng/cây):
     - API: `POST /v1/folders`, `POST /v1/documents`, `POST /v1/documents/:id/versions/:versionId/complete`.
     - Quyền kiểm soát: `write` = `(role >= editor) && (shared.document.write || shared.manage)`. Riêng tại gốc kho: `Tạo thư mục` cần `shared.manage`; `Tải file lên`/`Tải thư mục lên` cần `shared.document.write || shared.manage` và chọn thư mục con có quyền `write`.
   - **Chia sẻ thư mục** (nút `Chia sẻ` trên `FolderDetail`, mục menu `Chia sẻ` → `ShareDialog` với nút `Thêm`, `Bỏ`, `Cập nhật`):
     - API: `GET /v1/folders/:id/shares`, `GET /v1/directory`, `PUT /v1/folders/:id/shares`.
     - Quyền kiểm soát: `canShare` = `shared.manage || isTenantAdmin || (role === 'manager' && shared.document.write)`. Hiện chưa tách action riêng cho việc chia sẻ thư mục; chủ sở hữu thư mục có `shared.document.write` tự động chia sẻ được thư mục mình tạo.
   - **Sửa thông tin thư mục / Đổi tên / Cập nhật mô tả** (nút `Sửa thông tin` trên `FolderDetail` → `FolderDialog`, hoặc menu `Cập nhật mô tả`, `Thay đổi tên`, `Thông tin hồ sơ` → `QuickEditDialog`/`FolderDialog`):
     - API: `PATCH /v1/folders/:id`.
     - Quyền kiểm soát: `write` = `(role >= editor) && (shared.document.write || shared.manage)`.
   - **Di chuyển thư mục** (menu `Di chuyển tới thư mục` → `MoveDialog`, hoặc đổi `Nằm trong` trong `FolderDialog`):
     - API: `PATCH /v1/folders/:id` (truyền `parentId`).
     - Quyền kiểm soát: `shared.manage` hoặc `tenant-admin` (`isSharedManager(actor)`). Thư mục có `systemModule` (ví dụ `correspondence`) bị chặn di chuyển ở service.
   - **Xoá thư mục vào Thùng rác** (nút `Xoá` kèm `Popconfirm` trên `FolderDetail`, hoặc menu `Xoá` → `ConfirmDialog`):
     - API: `DELETE /v1/folders/:id`.
     - Quyền kiểm soát: `shared.document.delete` (hoặc `tenant-admin`) + `role >= editor`; nếu là thư mục gốc (`depth === 0`) bắt buộc thêm `shared.manage` (`isSharedManager`). Bị chặn nếu có tài liệu bị người khác khoá hoặc có tài liệu `restricted`/`confidential` mà người xoá không thấy.

2. **Thao tác với Tài liệu:**
   - **Xem trước (PDF, ảnh)** (double-click, nút `Xem` trên `DocumentDetail`, mục menu `Xem` → `Preview`):
     - API: `GET /v1/documents/:id/download?mode=preview` (ghi log `view`).
     - Quyền kiểm soát: `shared.read` + `canSee(actor, document, role)`.
   - **Tải xuống** (nút `Tải xuống` trên `DocumentDetail` / `Preview`, icon tải từng phiên bản trên `DocumentDetail`, mục menu `Tải xuống`):
     - API: `GET /v1/documents/:id/download?versionId=...&mode=download` (ghi log `download`).
     - Quyền kiểm soát: `shared.read` + `canSee(actor, document, role)`. Hiện chưa tách quyền riêng giữa xem và tải xuống.
   - **Tải phiên bản mới** (nút `Phiên bản mới` trên `DocumentDetail`, mục menu `Phiên bản mới` → `VersionDialog`):
     - API: `POST /v1/documents/:id/versions` → `PUT <uploadUrl>` → `POST /v1/documents/:id/versions/:versionId/complete`.
     - Quyền kiểm soát: `write` (`shared.document.write` hoặc `shared.manage`) + `role >= editor` + tài liệu đang `active` + không bị người khác khoá.
   - **Sửa thông tin / Đổi tên / Cập nhật mô tả / Thẻ / Quản lý hiệu lực / Di chuyển tới thư mục** (nút `Sửa thông tin` trên `DocumentDetail` → `DocumentDialog`, hoặc menu tương ứng → `QuickEditDialog`/`MoveDialog`):
     - API: `PATCH /v1/documents/:id`.
     - Quyền kiểm soát: `write` (`shared.document.write` hoặc `shared.manage`) + `role >= editor` + tài liệu `active` + không bị người khác khoá (nếu chuyển thư mục cần thêm `write` ở thư mục đích).
   - **Nhân bản** (menu chuột phải `Nhân bản`):
     - API: `POST /v1/documents/:id/duplicate`.
     - Quyền kiểm soát: `write` (`shared.document.write` hoặc `shared.manage`) + `role >= editor` + tài liệu `active`.
   - **Khoá / Mở khoá** (nút `Khoá` / `Mở khoá` trên `DocumentDetail`, mục menu `Khoá` / `Mở khoá`):
     - API: `POST /v1/documents/:id/lock` và `DELETE /v1/documents/:id/lock`.
     - Quyền kiểm soát: `Khoá` cần `write` (`shared.document.write` / `shared.manage`) + `role >= editor`. `Mở khoá` của chính mình cần qua được Guard `canWriteDocuments || canDeleteDocuments` (vì là HTTP `DELETE`); mở khoá của người khác cần `role === 'manager'` (bao gồm `shared.manage`, `tenant-admin` hoặc chủ sở hữu/quản lý thư mục). Chưa tách quyền `lock`/`unlock` riêng.
   - **Lưu trữ / Khôi phục trạng thái** (nút `Lưu trữ` kèm `Popconfirm` / nút `Khôi phục` trên `DocumentDetail`, mục menu `Lưu trữ` / `Khôi phục` → `ConfirmDialog`):
     - API: `POST /v1/documents/:id/archive` và `POST /v1/documents/:id/restore`.
     - Quyền kiểm soát: Đang dùng chung `shared.document.delete` (hoặc `tenant-admin`) + `role >= editor`. Chưa tách quyền lưu trữ/khôi phục trạng thái riêng với quyền xoá.
   - **Xoá tài liệu vào Thùng rác** (nút `Xoá` kèm `Popconfirm` trên `DocumentDetail`, mục menu `Xoá` → `ConfirmDialog`):
     - API: `DELETE /v1/documents/:id`.
     - Quyền kiểm soát: `shared.document.delete` (hoặc `tenant-admin`) + `role >= editor` + không bị người khác khoá.

#### C. Thùng rác (`TrashPanel`)
- **Xem danh sách Thùng rác**: `GET /v1/trash` — kiểm `shared.document.delete` (hoặc `tenant-admin`) và chỉ trả mục thuộc thư mục người gọi có quyền `Sửa` trở lên (và đủ quyền xem độ mật).
- **Khôi phục / Khôi phục vào thư mục…** (nút `Khôi phục` trên header, double-click dòng, menu `Khôi phục` / `Khôi phục vào thư mục…` → `MoveDialog`):
  - API: `POST /v1/trash/:kind/:id/restore`.
  - Quyền kiểm soát: `shared.document.delete` (hoặc `tenant-admin`) + `role >= editor` (và nếu chọn `targetFolderId` thì cần `canDeleteIn` ở thư mục đích; nếu khôi phục thư mục gốc cần `shared.manage`).
- **Xoá vĩnh viễn / Dọn Thùng rác** (nút `Xoá vĩnh viễn`, `Dọn Thùng rác` trên header, menu `Xoá vĩnh viễn` → `ConfirmDialog`):
  - API: `DELETE /v1/trash/:kind/:id` và `DELETE /v1/trash`.
  - Quyền kiểm soát: Service `requirePurge` kiểm `actor.isTenantAdmin || (actor.canDeleteDocuments && actor.canManage)` (phải có đồng thời cả `shared.document.delete` và `shared.manage`). Chưa tách thành action `purge` riêng.

#### D. Kho NAS (`NasView`)
- **Làm mới / Chuyển thư mục chia sẻ / Mở thư mục / Xem trước / Tải về / Xem thêm**:
  - API: `GET /v1/nas`, `GET /v1/nas/shares/:share/entries`, `GET /v1/nas/shares/:share/download`.
  - Quyền kiểm soát: `shared.read` + tài khoản ERP đã ghép NAS + quyền `read`/`write` trên NAS.
- **Thư mục mới / Tải thư mục / Tải tệp / Kéo thả tải lên / Đổi tên / Kéo thả di chuyển / Xoá**:
  - API: `POST /v1/nas/shares/:share/folders`, `POST /v1/nas/shares/:share/uploads` (+ `PUT /v1/files/:token`), `POST /v1/nas/shares/:share/rename`, `POST /v1/nas/shares/:share/move`, `POST /v1/nas/shares/:share/delete`.
  - Quyền kiểm soát: NAS cấp quyền `write` **VÀ** ERP có `shared.document.write` hoặc `shared.manage` (`erpCanWrite`). Đáng chú ý: **nút `Xoá` trên NAS (`nasDelete`) cũng chỉ kiểm quyền ghi (`shared.document.write` / `shared.manage`), không kiểm `shared.document.delete`**.

#### E. Quản trị Dung lượng, Kho lưu trữ ngoài & Kết nối NAS (`StorageSettings`)
- **Kho lưu trữ ngoài (`ExternalStoragePanel`)**:
  - Xem: `GET /v1/settings/storage` → `shared.manage` / `tenant-admin`.
  - `Thử kết nối` (`POST /v1/settings/storage/test`), `Lưu cấu hình` (`PUT /v1/settings/storage`), `Chuyển sang kho ngoài` (`POST /v1/settings/storage/transfer`): **hardcode chỉ cho `actor.isTenantAdmin`**, kể cả `shared.manage` cũng không bấm được (UI ẩn nút khi `!settings.editable`).
- **Kết nối NAS (`NasConnectionPanel` & `NasAccountsPanel`)**:
  - Xem cấu hình & tài khoản (`GET /v1/settings/nas`, `GET /v1/settings/nas/accounts`) và xem bảng quyền share NAS (`GET /v1/nas/shares/:share/permissions`, chưa nối lên UI): `shared.manage` / `tenant-admin`.
  - Nút `Đồng bộ ngay` (`POST /v1/settings/nas/sync`): `shared.manage` / `tenant-admin`.
  - `Thử kết nối` (`POST /v1/settings/nas/test`), `Lưu` (`PUT /v1/settings/nas`), chọn/gỡ ghép nhân sự ERP (`PUT /v1/settings/nas/accounts/:name`): **hardcode chỉ cho `actor.isTenantAdmin`**.

#### F. Route nội bộ & Proxy tệp (không có UI trong `shared-web`)
- `POST /v1/internal/storage/capacity-check` và `/v1/internal/filings/*` (`createDocument`, `addVersion`, `completeUpload`, `download`, `trashDocument`, `updateFolder`): xác thực bằng `x-service-token` + `x-tenant-id` ở `SharedAccessGuard`, phục vụ các phân hệ khác (ví dụ Văn thư - `correspondence`, Mạng nội bộ...).
- `GET /v1/files/:token`, `PUT /v1/files/:token`: route proxy luồng tệp dùng ticket HMAC ký sẵn (TTL 300s) cho kho ngoài chế độ `proxy` và Kho NAS.

---

#### 3. Dữ liệu hiển thị & phạm vi nhạy cảm (Displayed Data & Scopes)

1. **Danh sách & cây thư mục (`folders`, `ContentsTable`, `FolderDetail`):**
   - Hiển thị: tên, đối tác, số hiệu, ngày ký, hiệu lực đến, ngày cập nhật, số lượng tài liệu trực tiếp/cả nhánh, tổng dung lượng nhánh (`totalBytes`), ghi chú, quyền của người đang xem trên thư mục (`access`).
   - Phạm vi: Theo từng thư mục được chia sẻ (`folder_shares`: `everyone`, `unit` kèm đơn vị con, `position`, `user` hoặc chủ sở hữu `createdBy`) kế thừa từ thư mục cha xuống con; `shared.manage` / `tenant-admin` thấy toàn bộ cây thư mục của tenant (`access.everything = true`).

2. **Danh sách & chi tiết tài liệu (`documents`, `DocumentDetail`):**
   - Hiển thị: tên, loại hồ sơ, độ mật (`Nội bộ`, `Hạn chế`, `Mật`), số hiệu, đối tác/nơi ban hành, ngày ban hành, hiệu lực từ/đến, người tải lên (`createdByName`), vị trí thư mục (`folderPath`), nguồn (`sourceLabel`, ví dụ hồ sơ từ Văn thư), thẻ (`tags`), mô tả, trạng thái khoá/lưu trữ, danh sách mọi phiên bản (`versions`: số phiên bản, ghi chú thay đổi, người tải lên, dung lượng).
   - Phạm vi độ mật (`canSee` trong `folder-access.ts`):
     - `internal` (Nội bộ): ai vào được thư mục đều thấy (`viewer` trở lên).
     - `restricted` (Hạn chế): người có quyền `Sửa` trở lên ở thư mục, hoặc chính người tạo (`createdBy`).
     - `confidential` (Mật): người có quyền `Quản lý` ở thư mục (chủ sở hữu thư mục hoặc được chia sẻ `manager`), hoặc chính người tạo (`createdBy`), hoặc `shared.manage` / `tenant-admin`.
     - **Chưa có quyền phân hệ tách riêng cho tài liệu Mật/Hạn chế**: Hiện phụ thuộc hoàn toàn vào vai trò trên thư mục (`folder_shares`) hoặc `shared.manage`; không có action kiểu `shared.document.confidential` để cho phép một nhóm chức năng đọc/kiểm soát tài liệu mật tập trung.

3. **Nhật ký truy cập tài liệu (`accessLog` trong `DocumentDetail`):**
   - Hiển thị: 10–30 dòng gần nhất từ bảng `shared_schema.document_access_logs` (thời gian, tên người dùng `userName`, hành động: `view`, `download`, `upload`, `update`, `move`, `lock`, `unlock`, `archive`, `restore`, `delete`, số phiên bản).
   - Phạm vi & lưu ý: Bất kỳ người dùng nào xem được tài liệu (`shared.read` + `canSee`) đều thấy toàn bộ lịch sử ai đã xem/tải/sửa tài liệu đó trong `DocumentDetail`. **Chưa có quyền riêng để ẩn/lọc nhật ký truy cập (`audit`/`access-log`)**.
   - Ngoài ra, DB còn có bảng `shared_schema.purge_log` (lưu lịch sử xoá vĩnh viễn) và `shared_schema.nas_access_logs` (nhật ký thao tác NAS), hiện chưa có màn hình/API hiển thị.

4. **Dữ liệu chia sẻ & Danh bạ nhân sự/tổ chức (`ShareDialog`, `GET /v1/directory`, `GET /v1/folders/:id/shares`):**
   - Hiển thị: Chủ sở hữu thư mục, danh sách chia sẻ kế thừa và trực tiếp (tên nhân sự, email, chức danh, đơn vị/phòng ban, ngày hết hạn), toàn bộ danh sách người dùng đang hoạt động và cây đơn vị/chức danh của tenant (`SharedDirectory`).
   - Phạm vi: Chỉ trả về khi người gọi có quyền chia sẻ ít nhất một thư mục (`isSharedManager` hoặc `role === 'manager' && canWriteDocuments`). Tuy nhiên danh bạ trả toàn bộ nhân sự và sơ đồ tổ chức toàn tenant.

5. **Thùng rác (`TrashPanel`, `GET /v1/trash`):**
   - Hiển thị: Tên mục đã xoá, vị trí cũ (`location`), số thư mục con/tài liệu đi theo, dung lượng, ngày xoá, tên người xoá (`deletedByName`).
   - Phạm vi: Lọc theo thư mục người dùng có quyền `Sửa` trở lên + quyền `shared.document.delete` (trừ `shared.manage`/`tenant-admin` thấy toàn tenant); tài liệu `restricted`/`confidential` trong Thùng rác vẫn được lọc lại theo `canSee`.

6. **Thống kê dung lượng toàn tenant (`StorageView`, `GET /v1/storage`):**
   - Hiển thị: Tổng dung lượng đã dùng/hạn mức gói của cả tenant, số lượng tệp và dung lượng chi tiết của **tất cả các phân hệ khác trong tenant** (`Workspace`, `Quy trình`, `Nhân sự`, `Kho/Tài sản`, `Bảo trì`, `Tài chính`, `Mạng nội bộ`, `Chat nội bộ`).
   - Phạm vi & lưu ý: Đây là số liệu quản trị toàn tenant, nhưng `GET /v1/storage` **chưa kiểm `shared.manage` ở backend** (chỉ cần `shared.read` là gọi trực tiếp được API này).

7. **Thông tin cấu hình kết nối hạ tầng & tài khoản NAS (`ExternalStoragePanel`, `NasConnectionPanel`, `NasAccountsPanel`):**
   - Hiển thị: Endpoint S3/NAS nội bộ, `accessKeyId`, `bucket`, `region`, tài khoản quản trị NAS (`username`), danh sách share trên NAS, danh sách toàn bộ tài khoản NAS + nhóm NAS + nhân sự ERP được ghép (`erpUserName`, email, đơn vị). Mật khẩu / `secretAccessKey` không bao giờ trả về (chỉ có cờ `hasSecret`).
   - Phạm vi: Giới hạn cho `shared.manage` và `tenant-admin` (trong đó chỉ `tenant-admin` được sửa).

---

#### 4. Đối chiếu `TENANT_PERMISSION_ACTIONS` hiện tại & Đề xuất bổ sung/tách quyền

Hiện tại `packages/contracts/identity/src/lib/tenant-authorization.ts` mới chỉ có 4 action cho `shared.*` (với `TENANT_ACTION_IMPLIES`: `shared.manage` → `[shared.read, shared.document.write]`; `shared.document.write` → `[shared.read]`; `shared.document.delete` → `[shared.read]`). Đối chiếu với toàn bộ chức năng thực tế của phân hệ:

| Key (hiện có hoặc đề xuất) | Group | Label tiếng Việt | Trạng thái | Ghi chú ánh xạ UI & API |
|---|---|---|---|---|
| `shared.read` | `Hồ sơ & Tài liệu` | Xem tài liệu công ty | **Đã có** | Kiểm tại `SharedAccessGuard` cho mọi endpoint người dùng; mở kho `LibraryView`, `NasView` (nếu có tài khoản NAS), xem trước/tải xuống tài liệu được chia sẻ. |
| `shared.document.write` | `Hồ sơ & Tài liệu` | Tải lên và sửa tài liệu công ty | **Đã có** | `SharedAccessGuard` (`canWriteDocuments`). Dùng cho `POST /v1/folders` (thư mục con), `PATCH /v1/folders/:id` (đổi tên/meta), `POST /v1/documents`, `PATCH /v1/documents/:id`, `POST /v1/documents/:id/versions`, `POST .../complete`, `POST .../duplicate`, `POST .../lock`, `DELETE .../lock`, ghi lên Kho NAS (`/v1/nas/shares/:share/uploads\|folders\|rename\|move\|delete`). |
| `shared.document.delete` | `Hồ sơ & Tài liệu` | Lưu trữ và xoá tài liệu công ty | **Đã có** | `SharedAccessGuard` (`canDeleteDocuments`). Hiện đang gộp chung cho xoá vào Thùng rác (`DELETE /v1/folders/:id`, `DELETE /v1/documents/:id`), xem/khôi phục Thùng rác (`GET /v1/trash`, `POST /v1/trash/:kind/:id/restore`), và cả lưu trữ/khôi phục trạng thái (`POST /v1/documents/:id/archive`, `POST /v1/documents/:id/restore`). |
| `shared.manage` | `Hồ sơ & Tài liệu` | Quản trị kho tài liệu công ty | **Đã có** | `SharedAccessGuard` (`canManage`). Cho phép thấy toàn bộ thư mục/tài liệu (kể cả mật), tạo/chuyển/xoá thư mục gốc (`depth === 0`), gỡ khoá hộ, chia sẻ mọi thư mục, xem tab `Dung lượng` và cấu hình Kho ngoài / Kết nối NAS / Tài khoản NAS, kích hoạt `POST /v1/settings/nas/sync`, và kết hợp với `shared.document.delete` để xoá vĩnh viễn Thùng rác. |
| `shared.document.download` | `Hồ sơ & Tài liệu` | Tải xuống tệp tài liệu công ty và NAS | **Đã triển khai** | Kiểm quyền khi cấp vé tải, còn vé xem trước dùng quyền xem hiện hành. |
| `shared.document.archive` | `Hồ sơ & Tài liệu` | Lưu trữ và khôi phục trạng thái tài liệu | **Đề xuất tách chi tiết** | Tách khỏi `shared.document.delete`. Hiện `POST /v1/documents/:id/archive`, `POST /v1/documents/:id/restore` (nút `Lưu trữ`, `Khôi phục` ở `DocumentDetail` và menu chuột phải) đang yêu cầu quyền xoá, khiến người làm công tác lưu trữ văn bản hết hiệu lực bắt buộc phải có quyền xoá vào Thùng rác. |
| `shared.document.lock` | `Hồ sơ & Tài liệu` | Khoá và mở khoá tài liệu (kể cả mở khoá hộ) | **Đề xuất tách chi tiết** | Hiện `POST /v1/documents/:id/lock` dùng `shared.document.write`, `DELETE /v1/documents/:id/lock` kiểm `canWriteDocuments \|\| canDeleteDocuments` ở Guard và quyền `manager` thư mục để mở khoá hộ. Tách riêng giúp phân quyền rõ cho người kiểm soát phiên bản / gỡ khoá khi nhân sự nghỉ việc mà không cần cấp `shared.manage`. |
| `shared.document.confidential` | `Hồ sơ & Tài liệu` | Xem tài liệu có độ mật Hạn chế và Mật toàn kho | **Đề xuất mới** | Hiện quyền xem tài liệu `confidential` chỉ phụ thuộc `role === 'manager'` trên thư mục hoặc `shared.manage` (dẫn tới muốn đọc công văn mật phải trao quyền quản trị cả kho). Bổ sung tương tự `correspondence.letter.confidential` để kiểm soát tập trung trong `canSee()`. |
| `shared.folder.manage` | `Hồ sơ & Tài liệu` | Tạo, chuyển và xoá thư mục gốc của kho | **Đề xuất tách chi tiết** | Tách phần quản trị cấu trúc khung cây thư mục gốc (`POST /v1/folders` không có `parentId`, `PATCH /v1/folders/:id` đổi `parentId`, `DELETE /v1/folders/:id` khi `depth === 0`) ra khỏi `shared.manage` tổng quát nếu cần phân tách giữa người quản lý cấu trúc kho và người quản trị hạ tầng lưu trữ. |
| `shared.folder.share` | `Hồ sơ & Tài liệu` | Chia sẻ và phân quyền thư mục | **Đã triển khai** | Kiểm tra quyền riêng ở màn chia sẻ, API đọc và cập nhật quyền chia sẻ, và API danh bạ. Giữ phạm vi quản lý theo thư mục. |
| `shared.trash.purge` | `Hồ sơ & Tài liệu` | Xoá vĩnh viễn và dọn sạch Thùng rác | **Đề xuất tách chi tiết** | Hiện `DELETE /v1/trash/:kind/:id` và `DELETE /v1/trash` (`requirePurge`) bắt buộc đồng thời `shared.document.delete && shared.manage`. Nên tách thành action đích danh (không tự implied bởi `shared.manage` hay `shared.document.delete`) vì đây là thao tác mất dữ liệu vật lý không thể khôi phục. |
| `shared.nas.write` | `Hồ sơ & Tài liệu` | Tạo, sửa, di chuyển và tải tệp lên Kho NAS | **Đề xuất tách chi tiết** | Hiện thao tác ghi trên `NasView` (`/v1/nas/shares/:share/uploads\|folders\|rename\|move`) dùng chung `shared.document.write`. Tách riêng để kiểm soát việc đẩy tệp trực tiếp lên NAS nội bộ độc lập với kho tài liệu công ty trên ERP. |
| `shared.nas.delete` | `Hồ sơ & Tài liệu` | Xoá tệp và thư mục trên Kho NAS | **Đề xuất mới** | Hiện `POST /v1/nas/shares/:share/delete` và nút `Xoá` trên `NasView` chỉ kiểm `shared.document.write` (bỏ qua hoàn toàn `shared.document.delete`!), đây là rủi ro mất dữ liệu trên NAS. Cần tách quyền xoá NAS riêng biệt. |
| `shared.audit.read` | `Hồ sơ & Tài liệu` | Xem nhật ký truy cập tài liệu | **Đề xuất mới** | Hiện `accessLog` trong `GET /v1/documents/:id` (`DocumentDetail` → mục `Nhật ký truy cập`) trả về cho mọi người xem được tài liệu. Nên có quyền riêng để che lịch sử đọc/tải của người khác đối với người dùng thường. |
| `shared.storage.read` | `Hồ sơ & Tài liệu` | Xem thống kê dung lượng tệp toàn tenant | **Đề xuất tách chi tiết** | Hiện tab `Dung lượng` ẩn bằng `shared.manage`, nhưng `GET /v1/storage` chỉ kiểm `shared.read` ở backend trong khi dữ liệu trả về lộ thống kê dung lượng của tất cả các phân hệ khác (`hrm`, `finance`, `chat`...). Cần bổ sung kiểm quyền ở backend cho endpoint này (trừ thông báo cảnh báo tổng nếu tách endpoint riêng). |
| `shared.storage.configure` | `Hồ sơ & Tài liệu` | Cấu hình kho lưu trữ ngoài, chuyển tệp và kết nối NAS | **Đề xuất mới** | Hiện các thao tác `PUT/POST /v1/settings/storage*`, `PUT/POST /v1/settings/nas*`, `PUT /v1/settings/nas/accounts/:name` đang hardcode chỉ cho `isTenantAdmin` (ngay cả `shared.manage` cũng chỉ xem, riêng `POST /v1/settings/nas/sync` thì `shared.manage` chạy được). Nếu muốn ủy quyền cho nhân sự IT/Quản trị tài liệu mà không cần cấp `tenant-admin`, cần tách action riêng. |

---

<a id="permission-audit-social"></a>

### 8. Mạng nội bộ (`social` · prefix `social.*` · route `/modules/social`)

#### 1. Menu, màn hình & tab

Phân hệ **Mạng nội bộ** (`social`) dựng bằng một catch-all route duy nhất `apps/social-web/src/app/[[...slug]]/page.tsx` gọi `<SocialScreen />` (`packages/features/social/src/lib/social-screen.tsx`), tự đọc URL (prefix `/modules/social`) và chuyển đổi view phía trình duyệt. `ModuleShell` được cấu hình `hideNavigation`, thay bằng `SocialTopBar`, `LeftRail` (`ProfileCard`, `SocialNavCard`, `SavedRecent`, `TopicFilter`), `SocialTabStrip` (màn hình hẹp) và `QuickBoard` (`BirthdayWidget`, `CompanyNotices`, `MyGroupsCard`).

| Menu / Route | Màn hình / Tab | Mô tả chức năng | Quyền / Capability hiện kiểm soát |
|---|---|---|---|
| Tab `Bảng tin` — `/modules/social`, `/modules/social/feed/<topicId>` | `SocialScreen` (`feed`) + `SocialFeed` (`source: 'all'`) | Bảng tin tổng hợp (Tường công ty + các nhóm người dùng là thành viên), lọc theo chuyên mục ở `TopicFilter`, ô soạn bài `ComposerBox`, cập nhật bài mới realtime (`social.feed.changed`). | `SocialAccessGuard` chỉ đòi probe `module.access` (`canRead = true`, `canWrite = true` cho mọi thành viên tenant). Ô `ComposerBox` kiểm tra `me.permissions.includes('social.post.write')` (hiện luôn `true` từ `GET /v1/me`); nút tắt `Thông báo` kiểm tra `social.post.moderate`. |
| Route `/modules/social/posts/<postId>` (và `/comments/<commentId>`) | `SocialScreen` (`post` focused) | Hiển thị bài viết được liên kết từ thông báo/chi tiết (mở sẵn bình luận, cuộn tới `commentId`) phía trên bảng tin tổng hợp. | `SocialPostAccess.requireVisible` lọc theo trạng thái bài, nhóm riêng tư và `visibility` của bài. |
| Tab `Tường công ty` — `/modules/social/wall`, `/modules/social/wall/<topicId>`, `/modules/social/wall/announcements` | `SocialScreen` (`wall`) + sub-filter `Tất cả` / `Thông báo` | Luồng bài viết trên Tường công ty (`source: 'wall'`), lọc theo chuyên mục và lọc riêng bài loại `announcement`. | Mở cho mọi thành viên tenant (`module.access`); lọc visibility tại `PostVisibilityService` (`company`, `unit`, `custom`, `private`). |
| Tab `Bài viết chờ duyệt` — `/modules/social/pending` (legacy `/moderation`, `/my-posts/pending`, `/my-posts/rejected`) | `PendingView` — Tab `Cần duyệt` (`review`) | Danh sách bài Tường công ty trạng thái `pending` chờ kiểm duyệt (`GET /v1/moderation/posts`), kèm khối công tắc cài đặt `ApprovalSetting` (`wallRequireApproval`). | Tab chính hiện khi `social.post.moderate` hoặc `(myPending + myRejected) > 0`. Sub-tab `Cần duyệt` chỉ hiện và gọi API khi có `social.post.moderate`. Khối `ApprovalSetting` chỉ hiện và sửa được khi có `social.manage`. |
| Tab `Bài viết chờ duyệt` — `/modules/social/pending` | `PendingView` — Tab `Bài của tôi đang chờ` (`pending`) | Danh sách bài do chính người xem tạo đang chờ duyệt (`GET /v1/me/posts?status=pending`). | Mọi thành viên tenant (`module.access`), chỉ trả bài của `actor.userId`. |
| Tab `Bài viết chờ duyệt` — `/modules/social/pending` | `PendingView` — Tab `Bài bị từ chối` (`rejected`) | Danh sách bài của chính người xem bị từ chối kèm lý do (`rejectReason`) và nút sửa gửi lại (`GET /v1/me/posts?status=rejected`). | Mọi thành viên tenant (`module.access`), chỉ trả bài của `actor.userId`; nút sửa theo `post.capabilities.canEdit`. |
| *(Chưa nối UI)* — `contracts-social-routes.ts` khai báo `pending?tab=reports` | Chưa có tab báo cáo moderator trong `PendingView` | Hàng đợi báo cáo Tường công ty & nhóm công khai cho moderator (`GET /v1/moderation/reports`). | Backend `SocialReportService` chặn bằng `mayModerate(actor)` (`social.post.moderate` hoặc `tenant-admin`); UI chưa dựng tab này. |
| Tab `Nhóm, thảo luận` — `/modules/social/groups` | `GroupsView` — Tab `Nhóm của bạn` (`mine`) | Danh sách nhóm người dùng đã tham gia (nhóm ưu tiên lên đầu), menu thao tác nhanh và nút `Tạo nhóm`. | Mở cho mọi thành viên tenant (`module.access`). |
| Tab `Nhóm, thảo luận` — `/modules/social/groups` | `GroupsView` — Tab `Tất cả nhóm` (`all`) | Lưới thẻ các nhóm công khai và nhóm riêng tư mà người dùng thấy được, ô tìm kiếm nhóm, nút `Tham gia` / `Gửi yêu cầu`. | Mở cho mọi thành viên tenant (`module.access`); nếu có `social.manage` / `tenant-admin` (`isGlobalGroupAdmin`) sẽ thấy cả nhóm riêng tư chưa tham gia. |
| `/modules/social/groups/<groupId>` | `GroupDetailView` — Chế độ `access: 'preview'` | Trang xem trước nhóm riêng tư khi người ngoài mở trực tiếp link (chỉ hiện tên, icon, loại riêng tư, nút gửi/huỷ yêu cầu tham gia). | Áp cho người chưa là thành viên của nhóm `private` và không có `social.manage` / `tenant-admin`. |
| `/modules/social/groups/<groupId>` | `GroupDetailView` — Tab `Bảng tin` (`feed` / `announcements`) | Bảng tin của nhóm, `ComposerBox`, chip lọc `Tất cả` / `Bài thông báo` / các chủ đề của nhóm, cột phải `GroupSide` (thành viên, quản trị viên, nhóm gợi ý). | Thành viên (hoặc mọi người với nhóm công khai, hoặc `social.manage`). `ComposerBox` hiện theo `group.capabilities.canPost`; nút `Thông báo` theo `group.capabilities.canManage`. |
| `/modules/social/groups/<groupId>/members` | `GroupDetailView` — Tab `Thành viên` (`members`) | Danh sách thành viên, tìm kiếm, lọc theo vai trò (`admin`/`member`), đổi vai trò, gỡ thành viên, thêm thành viên, đồng bộ theo phòng ban/vị trí. | Xem danh sách: thành viên hoặc `social.manage` (người ngoài nhóm công khai bị 403 `GROUP_NOT_MEMBER`, nhóm riêng tư bị 404). Các nút quản trị chặn theo `group.capabilities.canManage` và `canSyncMembers`. |
| `/modules/social/groups/<groupId>/requests` | `GroupDetailView` — Tab `Yêu cầu tham gia` (`requests`) | Hàng đợi yêu cầu xin gia nhập nhóm riêng tư (duyệt / từ chối). | Ẩn/redirect về `feed` nếu `!group.capabilities.canManage`; API kiểm tra `requireManageable` (admin nhóm hoặc `social.manage`). |
| `/modules/social/groups/<groupId>/reports` | `GroupDetailView` — Tab `Báo cáo` (`reports`) | Hàng đợi báo cáo vi phạm thuộc nhóm (lọc `open`/`resolved`/`dismissed`, xử lý/bỏ qua). | Ẩn/redirect về `feed` nếu `!group.capabilities.canManage`; API kiểm tra `requireManageable` (admin nhóm hoặc `social.manage`). |
| `/modules/social/groups/<groupId>/topics` | `GroupDetailView` + `GroupTopicsDialog` (`topics`) | Hộp thoại quản lý chủ đề riêng của nhóm (thêm, đổi tên, xoá). | Mở khi `group.capabilities.canManage` và `access === 'full'`; API kiểm tra `requireManageable`. |
| Tab `Bài viết hẹn giờ` — `/modules/social/scheduled` | `ScheduledView` | Danh sách bài đang hẹn giờ đăng của chính mình (`GET /v1/me/posts?status=scheduled`), cho phép đổi giờ, đăng ngay, huỷ hẹn. | Luôn hiện trong nav; chỉ trả bài của `actor.userId`. Nút thao tác theo `capabilities.canReschedule`, `canPublishNow`, `canDelete`. |
| Link `Xem tất cả` ở khối `Bài đã lưu gần đây` (`LeftRail`) — `/modules/social/saved` | `SavedView` | Danh sách bài đã lưu, lọc theo tab thư mục (`Tất cả`, `Chưa phân loại`, thư mục tự tạo), kéo thả bài vào thư mục, tạo/đổi tên/xoá thư mục. | Mọi thành viên tenant (`module.access`); dữ liệu phạm vi cá nhân (`actor.userId`), bài không còn quyền xem bị ẩn. |
| Link `Trang cá nhân`, tên tác giả, thẻ `PersonHover` — `/modules/social/profile/<userId>` | `ProfileView` — Tab `Bài viết` & `Giới thiệu` | Thông tin nhân sự cơ bản (tên, chức vụ, phòng ban, email, ngày/tháng sinh, ngày vào công ty), danh sách bài đã đăng người xem thấy được, nút sang HRM. | Mọi thành viên tenant (`module.access`). Nút `Hồ sơ trong Nhân sự` (`/modules/hrm/employees`) chỉ hiện khi `profile.canOpenInHrm` (`isSelf \|\| isTenantAdmin`). |
| Ô `SearchBox` trên `SocialTopBar` — `/modules/social/search?q=...` | `SearchView` — Tab `Tất cả` / `Bài viết` / `Người` / `Nhóm` | Tìm kiếm tổng hợp và chi tiết; tab `Bài viết` có bộ lọc chuyên mục, nhóm, tác giả, khoảng thời gian. | Mọi thành viên tenant (`module.access`); bài và nhóm lọc qua `PostVisibilityService` (`seesAllGroups` nếu `social.manage`). |
| Link `Sinh nhật sắp tới` ở `BirthdayWidget` (`QuickBoard`) — `/modules/social/birthday` | `BirthdayView` | Lịch sinh nhật sắp tới trong 6 tháng (hiện ngày/tháng sinh và tuổi tròn), lọc theo tên hoặc đơn vị. | Mọi thành viên tenant (`module.access`). |
| Nút bánh răng ở khối `Chuyên mục` (`LeftRail`) | `TopicDialog` (modal) | Tạo, đổi tên, bật/tắt trạng thái (`isActive`), xoá chuyên mục Tường công ty. | Nút chỉ hiện khi `social.manage`; API kiểm tra `mayManage(actor)`. |

---

#### 2. Các nút bấm & hành động nghiệp vụ (Buttons / Actions)

#### 2.1. Bảng tin, Soạn bài & Tương tác bài viết (`SocialScreen`, `ComposerBox`, `ComposerDialog`, `PostCard`, `PostMenu`)
- **Nút mở soạn bài** (`Bạn đang nghĩ gì? Đăng bài viết mới`, `Ảnh/Video/File`, `Bình chọn`, `Thông báo` trên `ComposerBox`):
  - UI ẩn hiện theo `me.permissions.includes('social.post.write')` (hiện tại `SocialAccessGuard` luôn gán `canWrite = true` nên **mọi thành viên tenant đều có `social.post.write`**).
  - Lối tắt `Thông báo`: trên Tường công ty ẩn nếu thiếu `social.post.moderate`; trong nhóm ẩn nếu thiếu `group.capabilities.canManage`.
- **Đăng bài viết / Gửi duyệt / Hẹn giờ đăng / Đăng thông báo** (`POST /v1/posts`):
  - Backend (`SocialPublishingService.create`) **không kiểm tra `social.post.write` thật** vì guard gán `canWrite = true` cho mọi người có `module.access`.
  - Đăng loại `announcement`, ghim ngay (`pinned: true`), hoặc `@all` (`mentionsAll: true`):
    - Bài Tường công ty: kiểm tra `mayModerate(actor)` (`social.post.moderate` hoặc `tenant-admin`).
    - Bài nhóm: kiểm tra `isGroupAdmin` (vai trò `admin` của nhóm hoặc `social.manage`).
  - Đăng bài vào nhóm: kiểm tra `GroupPostingPort.canPost` (chế độ `all` / `admins` / `selected`).
  - Khi `settings.wallRequireApproval === true` và bài Tường công ty có `visibility === 'company'`: bài vào trạng thái `pending` trừ khi `mayModerate(actor)` được miễn duyệt.
- **Tùy chỉnh quyền xem bài viết** (`VisibilityControl` + `AudienceDialog` khi tạo/sửa bài Tường công ty):
  - UI cho chọn `Công khai` (`company`), `Phòng ban` (`unit`), `Tùy chỉnh` (`custom` — tra danh sách người `GET /v1/people` và sơ đồ tổ chức `GET /v1/org/nodes`), `Chỉ mình tôi` (`private`).
  - Khống chế theo `editing.capabilities.canChangeVisibility` (`isAuthor && !groupId && (published || scheduled)`). Bài `announcement`, `pinned`, `mentionsAll`, `requiresReadConfirmation` bị khoá ở `company`.
- **Tải lên, kiểm tra trạng thái, huỷ, bỏ tệp đính kèm / video** (`POST /v1/attachments/uploads`, `/attachments/:id/complete`, `/attachments/:id/parts`, `/attachments/:id/abort`, `/attachments/:id/discard`, `/attachments/status`):
  - Backend kiểm tra `mayWrite(actor)` (hiện đang luôn `true` cho mọi user có `module.access`) và sở hữu `uploadedBy === actor.userId`.
  - Tải ảnh/file xem trước và tải xuống trực tiếp qua presigned URL (`a[download]` ở `FileList`, `ImageLightbox`, `MediaViewer`).
- **Sửa bài viết / Sửa và gửi lại** (`PostMenu` -> `Sửa bài viết`, hoặc nút `Sửa và gửi lại` ở `PendingView`, gọi `PATCH /v1/posts/:id`):
  - UI hiện theo `post.capabilities.canEdit` (`!activity && (isAuthor || mayModerate(actor))`).
  - Backend kiểm tra phân mảnh theo nhóm trường: nội dung (`isAuthor || mayModerate`), đổi `visibility`/`audience` (chỉ `isAuthor`), đổi `scheduledAt` (chỉ `isAuthor` khi `scheduled`), đổi `commentsDisabled` (`isAuthor || mayModerate || isGroupAdmin`), đổi `groupTopicId` (`isAuthor || isGroupAdmin`).
- **Xóa bài viết** (`PostMenu` -> `Xóa bài viết`, gọi `DELETE /v1/posts/:id`):
  - UI hiện theo `post.capabilities.canDelete`; backend kiểm tra `SocialPostAccess.mayDelete` (`isAuthor || isGroupAdmin || (mayModerate && groupPrivacy !== 'private')`). Lưu ý: moderator không xoá được bài trong nhóm riêng tư trừ khi có `social.manage` / admin nhóm.
- **Ghim / Bỏ ghim bài viết** (`PostMenu` -> `Ghim bài viết` / `Bỏ ghim bài viết`, gọi `PUT /v1/posts/:id/pin`):
  - UI hiện theo `post.capabilities.canPin`; backend kiểm tra `mayPin` (`isGroupAdmin` với bài nhóm, `mayModerate` với bài Tường công ty; chỉ áp dụng cho bài `published` và `visibility === 'company'`).
- **Bật / Tắt tính năng bình luận** (`PostMenu` -> `Tắt tính năng bình luận` / `Bật tính năng bình luận`, gọi `PATCH /v1/posts/:id` với `{ commentsDisabled }`):
  - UI hiện theo `post.capabilities.canToggleComments`; backend kiểm tra `mayToggleComments` (`isAuthor || mayModerate || isGroupAdmin`).
- **Xem lịch sử chỉnh sửa** (`PostMenu` -> `Lịch sử chỉnh sửa` -> `PostEditHistoryDialog`, gọi `GET /v1/posts/:id/edits`):
  - UI hiện theo `post.capabilities.canViewHistory` (khi `editCount > 0`); backend kiểm tra `mayViewHistory` (`isAuthor`, hoặc `isGroupAdmin` với bài nhóm, hoặc `mayModerate` với bài Tường công ty).
- **Thả / Bỏ cảm xúc bài viết & Xem người thả cảm xúc** (`Thích` / `ReactionPicker` -> `PUT /v1/posts/:id/reaction`; `ReactionSummary` -> `GET /v1/posts/:id/reactions`):
  - UI chặn nút thả theo `me.permissions.includes('social.post.write')`; backend kiểm tra `mayWrite(actor)` (đang mở cho mọi user) và bài đã `published`. Xem danh sách người phản ứng kiểm tra `mayRead(actor)`.
- **Bình luận, Trả lời (3 cấp), Sửa, Xoá, Cảm xúc bình luận** (`CommentSection`):
  - Tạo bình luận / trả lời (`POST /v1/posts/:id/comments`): UI hiện ô nhập theo `capabilities.canComment && !commentsDisabled`; backend kiểm tra `mayCommentOnPost` (đang mở cho mọi user) và `!post.commentsDisabled`.
  - Sửa / Xoá bình luận (`PATCH /v1/comments/:id`, `DELETE /v1/comments/:id`): UI hiện menu `⋯` theo `comment.capabilities.canEdit` / `canDelete`; backend kiểm tra `mayEditContent(actor, row.authorId)` (chính chủ hoặc `social.post.moderate`).
  - Cảm xúc bình luận (`PUT /v1/comments/:id/reaction`, `GET /v1/comments/:id/reactions`): backend kiểm tra `mayWrite(actor)` / `mayRead(actor)`.
- **Bình chọn (Poll)** (`PostPoll`):
  - Bỏ phiếu / Đổi phiếu / Bỏ phiếu của tôi (`PUT /v1/posts/:id/poll/vote`): UI hiện theo `poll.canVote && !poll.isClosed`. **Lưu ý:** Backend `SocialPollService.vote` không kiểm tra `mayWrite(actor)`, chỉ kiểm tra `access.requirePublished(actor, postId)`.
  - Xem ai đã chọn (`Xem ai đã chọn` -> `VotersDialog`, gọi `GET /v1/posts/:id/poll/voters`): mở cho mọi người xem được bài nếu `!poll.anonymous`.
  - Đóng bình chọn sớm (`Đóng bình chọn`, gọi `POST /v1/posts/:id/poll/close`): UI hiện theo `post.capabilities.canClosePoll`; backend kiểm tra `isAuthor || mayModerate(actor)`.
- **Xác nhận đã đọc** (`ReadConfirmationBlock`):
  - Nút `Tôi đã đọc và hiểu` (`PUT /v1/posts/:id/read-confirmation`): UI hiện theo `published && summary.canConfirm`; backend kiểm tra người gọi nằm trong phạm vi cần xác nhận (mọi nhân viên active với Tường công ty, thành viên nhóm với bài nhóm, trừ tác giả).
  - Nút `Xem danh sách` (`ConfirmationsDialog`, gọi `GET /v1/posts/:id/read-confirmations`): UI hiện theo `post.capabilities.canViewReadConfirmations`; backend kiểm tra `mayViewReadConfirmations` (`isAuthor || mayModerate || isGroupAdmin`).
- **Lưu bài viết & Quản lý thư mục bài đã lưu** (`BookmarkDialog`, `SavedView`, `NewFolderDialog`):
  - Nút `Lưu bài` / `Đã lưu` (`PUT /v1/posts/:id/bookmark`), kéo thả chuyển thư mục, nút `Chuyển sang thư mục khác` trong `PostMenu` (tại màn `SavedView`).
  - Nút `Thư mục mới`, `Đổi tên thư mục`, `Xoá thư mục` (`POST/PATCH/DELETE /v1/bookmark-folders`): thao tác cá nhân, chỉ cần `module.access` (chưa tách quyền riêng).
- **Báo cáo bài viết / bình luận (Backend có, UI chưa có nút)**:
  - `SocialPostViewAssembler` trả `capabilities.canReport = published && !isAuthor`, `SocialReportsController` có `POST /v1/reports` nhận `targetType: 'post' | 'comment' | 'group'`, nhưng UI `PostMenu` / `CommentRow` hiện **chưa có nút Báo cáo** (chỉ có ở `GroupDetailView` cho nhóm).

#### 2.2. Kiểm duyệt, Hẹn giờ & Cài đặt (`PendingView`, `ScheduledView`)
- **Duyệt bài / Từ chối bài** (`Duyệt bài` -> `POST /v1/posts/:id/approve`; `Từ chối` -> `RejectDialog` -> `POST /v1/posts/:id/reject`):
  - UI hiện theo `post.capabilities.canModerate`; backend `SocialModerationService` kiểm tra `mayModerate(actor)` (`social.post.moderate` hoặc `tenant-admin`).
- **Cài đặt duyệt bài Tường công ty** (`ApprovalSetting` switch `Bài trên Tường công ty cần duyệt` -> `PATCH /v1/settings`):
  - UI chỉ hiện khi `me.permissions.includes('social.manage')`; backend `SocialSettingsService.update` kiểm tra `mayManage(actor)` (`social.manage`). (`GET /v1/settings` mở cho mọi thành viên đọc).
- **Đổi giờ hẹn / Đăng ngay / Huỷ hẹn bài hẹn giờ** (`ScheduledView` -> `Đổi giờ` gọi `PATCH /v1/posts/:id`, `Đăng ngay` gọi `POST /v1/posts/:id/publish-now`, `Huỷ hẹn` gọi `DELETE /v1/posts/:id`):
  - UI theo `capabilities.canReschedule`, `canPublishNow`, `canDelete`; backend chỉ cho phép tác giả (`row.authorId === actor.userId`) đối với `publishNow` và đổi `scheduledAt`.
- **Xử lý hàng đợi báo cáo toàn hệ thống** (`GET /v1/moderation/reports`, `POST /v1/moderation/reports/:reportId/resolve`):
  - Backend kiểm tra `mayModerate(actor)` (`social.post.moderate`); UI chưa dựng giao diện cho 2 endpoint này.

#### 2.3. Quản lý chuyên mục (`TopicDialog` & `ComposerDialog`)
- **Nút mở `TopicDialog`** (icon bánh răng `Quản lý chuyên mục` ở `LeftRail`): chỉ hiện khi `me.permissions.includes('social.manage')`.
- **Thêm / Sửa tên / Bật-tắt (`Switch`) / Xoá chuyên mục** (`POST /v1/topics`, `PATCH /v1/topics/:id`, `DELETE /v1/topics/:id`):
  - Backend `SocialTopicService` kiểm tra `mayManage(actor)` (`social.manage`).
- **Tạo nhanh chuyên mục trong `ComposerDialog`** (`MultiSelect` `onCreate`): hiện khi `me.permissions.includes('social.manage')`.

#### 2.4. Nhóm & Thảo luận (`GroupsView`, `GroupDetailView`, `GroupMembersPanel`, `GroupJoinRequests`, `GroupTopicsDialog`, `GroupReports`)
- **Tạo nhóm** (`Tạo nhóm` -> `GroupFormDialog` -> `POST /v1/groups`, kèm chọn chế độ `manual` hoặc `org` + nguồn phòng ban/vị trí, `postPermission`, quản lý thêm):
  - **Không kiểm tra quyền `social.*`**: mọi thành viên tenant (`module.access`) đều bấm tạo được nhóm.
- **Sửa nhóm / Đổi nguồn thành viên / Xoá nhóm** (`GroupMenu` -> `Sửa nhóm` gọi `PATCH /v1/groups/:id` + `PUT /v1/groups/:id/member-sources`; `Xóa nhóm` gọi `DELETE /v1/groups/:id`):
  - UI hiện theo `group.capabilities.canManage` / `canDelete`; backend kiểm tra `requireManageable` (vai trò `admin` của nhóm HOẶC `isGlobalGroupAdmin`: `social.manage` / `tenant-admin`).
- **Tham gia / Gửi yêu cầu / Huỷ yêu cầu / Rời nhóm / Ưu tiên nhóm / Copy link nhóm**:
  - `Tham gia` (`POST /v1/groups/:id/join`, `canJoin`), `Gửi yêu cầu tham gia` (`canRequestJoin`), `Huỷ yêu cầu` (`DELETE /v1/groups/:id/join-request`), `Rời nhóm` (`POST /v1/groups/:id/leave`, `canLeave` — chặn gỡ/rời admin cuối cùng), `Ưu tiên lên trên` / `Bỏ ưu tiên` (`PUT /v1/groups/:id/priority`, `canPrioritize`, tối đa 10 nhóm), `Copy link nhóm` (client clipboard).
- **Quản lý thành viên nhóm** (`GroupMembersPanel`, `GroupSide`):
  - `Thêm thành viên` (`POST /v1/groups/:id/members`), đổi vai trò `Quản trị viên`/`Thành viên` (`PATCH /v1/groups/:id/members/:userId`), `Xoá khỏi nhóm` (`DELETE /v1/groups/:id/members/:userId`), `Đồng bộ lại` theo phòng ban/vị trí kèm tùy chọn `prune` (`POST /v1/groups/:id/sync-members`):
  - UI theo `group.capabilities.canManage` và `canSyncMembers`; backend kiểm tra `requireManageable` (admin nhóm hoặc `social.manage`).
- **Duyệt / Từ chối yêu cầu tham gia nhóm** (`GroupJoinRequests` -> `Duyệt` `POST /v1/groups/:id/join-requests/:requestId/approve`, `Từ chối` `POST .../reject`):
  - Backend kiểm tra `requireManageable` (admin nhóm hoặc `social.manage`). *(Ghi chú: `GET /v1/groups/join-requests` cho phép admin nhóm lấy inbox yêu cầu của các nhóm mình làm `admin` nhưng UI chưa dùng).*
- **Quản lý chủ đề trong nhóm** (`GroupTopicsDialog` -> `POST/PATCH/DELETE /v1/groups/:id/topics`, và tạo nhanh trong `ComposerDialog` khi `group.myMembership.role === 'admin' || canManageTopics`):
  - Backend kiểm tra `requireManageable` (admin nhóm hoặc `social.manage`).
- **Báo cáo nhóm & Xử lý báo cáo trong nhóm**:
  - `GroupMenu` -> `Báo cáo` -> `Báo cáo vi phạm nhóm` -> `GroupReportDialog` (`POST /v1/reports` với `targetType: 'group'`): UI hiện theo `group.capabilities.canReport` (`myRole !== 'admin'`).
  - `Báo cáo gửi tới nhóm` / Tab `Báo cáo` -> `Đã xử lý` / `Bỏ qua` (`ResolveDialog` -> `POST /v1/groups/:id/reports/:reportId/resolve`): UI hiện theo `group.capabilities.canManage`; backend kiểm tra `requireManageable`.

#### 2.5. Hồ sơ, Tìm kiếm, Sinh nhật (`ProfileView`, `PersonHover`, `SearchView`, `BirthdayView`)
- **Nút `Hồ sơ trong Nhân sự`** (`ProfileView`): liên kết tới `/modules/hrm/employees`, hiện theo `profile.canOpenInHrm` (`isSelf || isTenantAdmin`).
- **Nút `Nhắn tin`** (`PersonHover` -> `PersonCard`): gọi `openChat({ userId })` từ `@enterprise-platform/feature-chat` (khi `!profile.isSelf`).
- **Tìm kiếm & Bộ lọc tìm kiếm** (`SearchBox`, `SearchView`): gọi `GET /v1/search`, `/search/posts`, `/search/people`, `/search/groups` — chưa tách quyền riêng.

---

#### 3. Dữ liệu hiển thị & phạm vi nhạy cảm (Displayed Data & Scopes)

| Nhóm dữ liệu / Màn hình | Dữ liệu & trường thông tin hiển thị | Phạm vi hiển thị hiện tại | Ghi chú dữ liệu nhạy cảm & khoảng trống phân quyền |
|---|---|---|---|
| **Bảng tin, Tường công ty, Chi tiết bài, Tìm kiếm bài** (`GET /v1/feed`, `/posts`, `/posts/:id`, `/search/posts`) | Nội dung HTML, tiêu đề, tệp/ảnh/video (presigned URL), chuyên mục, tác giả (tên, chức vụ, phòng ban, avatar), danh sách người được nhắc (`mentions`), `mentionsAll`, phản ứng, bình luận, số người bỏ phiếu bình chọn. | **Phạm vi kết hợp:**<br>- Tường công ty `company`: toàn tenant.<br>- `unit`: chỉ người cùng phòng ban tác giả (kèm phòng cha/con) & tác giả.<br>- `custom`: chỉ `audience.users` & `audience.units` (kèm phòng con) & tác giả (`audience` chỉ trả về cho tác giả).<br>- `private`: chỉ tác giả.<br>- Nhóm `public`: toàn tenant; nhóm `private`: thành viên nhóm + `social.manage`/`tenant-admin`. | `SocialAccessGuard` đang cho `canRead = true` với **mọi thành viên tenant**, nên `social.read` chưa thực sự kiểm soát quyền xem bảng tin. Ngoài ra, người có `social.manage` có cờ `seesAllGroups = true`, xem được **tất cả bài trong mọi nhóm riêng tư** dù không phải thành viên. |
| **Danh sách người đã/chưa xác nhận đã đọc** (`GET /v1/posts/:id/read-confirmations`) | Danh sách nhân viên thuộc đối tượng phải xác nhận (toàn công ty hoặc thành viên nhóm), trạng thái đã/chưa xác nhận, thời điểm xác nhận (`confirmedAt`), tổng tỷ lệ `confirmedCount/audienceCount`. | Chỉ **tác giả**, **moderator** (`social.post.moderate`) và **admin nhóm** (với bài nhóm) xem được. | Tác giả có thể xem trạng thái đọc của toàn bộ nhân viên công ty trên bài Tường công ty, chưa có quyền riêng tách biệt cho việc thống kê tuân thủ đọc công văn/thông báo toàn công ty. |
| **Danh sách người bỏ phiếu bình chọn** (`GET /v1/posts/:id/poll/voters`) | Tên, chức vụ, phòng ban, lựa chọn cụ thể của từng người (`optionId`) và `votedAt`. | Mọi người xem được bài viết đều xem được (nếu `!poll.anonymous`). Nếu `anonymous = true`, ẩn với tất cả (kể cả tác giả). | Chưa có quyền tách riêng nếu muốn giới hạn người xem chi tiết lá phiếu bình chọn công khai. |
| **Lịch sử chỉnh sửa bài viết** (`GET /v1/posts/:id/edits`) | Toàn bộ các phiên bản tiêu đề, nội dung HTML cũ trước khi sửa, người sửa (`editedBy`) và thời điểm sửa (`editedAt`). | Chỉ **tác giả**, **moderator** (bài Tường công ty), **admin nhóm** (bài nhóm). | Ghi nhận đúng phạm vi nhạy cảm (moderator không xem được lịch sử bài nhóm nếu không phải admin nhóm), nhưng đang gộp chung vào `social.post.moderate`. |
| **Hàng đợi chờ duyệt & Bài bị từ chối** (`GET /v1/moderation/posts`, `/me/posts`, `/me/inbox`) | Nội dung bài chưa công khai (`pending`, `rejected`, `scheduled`), lý do từ chối (`rejectReason`), người duyệt (`moderatedBy`, `moderatedAt`). | - `me/posts`: **cá nhân** tác giả.<br>- `moderation/posts`: **moderator** (`social.post.moderate`), chỉ thấy bài Tường công ty `visibility = 'company'`. | Đã che bài riêng tư/giới hạn quyền xem khỏi moderator; nhưng hành động xem hàng đợi và quyết định duyệt/từ chối đang gộp chung một quyền `social.post.moderate`. |
| **Hàng đợi báo cáo vi phạm** (`GET /v1/moderation/reports`, `GET /v1/groups/:id/reports`) | Người báo cáo (`reporter`), lý do báo cáo (`reason`), đối tượng bị báo cáo (`group`/`post`/`comment`), người xử lý (`handledBy`), ghi chú xử lý (`handleNote`). | - Hàng đợi nhóm: admin nhóm & `social.manage`.<br>- Hàng đợi moderator: `social.post.moderate` (chỉ Tường công ty & nhóm công khai, không lộ nhóm riêng tư). | **Dữ liệu nhạy cảm (danh tính người tố cáo + nội dung vi phạm)**. Hiện gộp chung vào `social.post.moderate` và quyền quản trị nhóm, chưa có quyền riêng cho xem/xử lý báo cáo. |
| **Hồ sơ nhân viên trên Mạng nội bộ** (`GET /v1/people/:userId/profile`, `ProfileView`, `PersonHover`) | Họ tên, chức vụ (`position`), phòng ban (`unitName`), **Email**, **Mã nhân viên (`employeeCode`)**, **Ngày/tháng sinh (`birthday`)**, **Ngày vào công ty (`joinedAt`)**, tổng số bài viết hiển thị được. | **Toàn tenant**: bất kỳ thành viên nào có `module.access` đều xem được hồ sơ của mọi nhân viên đang làm việc trong danh bạ Tenant Core/HRM. | Trường `email`, `employeeCode`, `joinedAt`, `birthday` được mở cho **toàn bộ nhân viên**, không có quyền riêng để ẩn/che thông tin nhân sự đối với tài khoản khách/cộng tác viên hoặc nhóm hạn chế. *(Ghi chú: năm sinh, SĐT, CCCD, lương không đi qua API này).* |
| **Widget & Trang Sinh nhật** (`GET /v1/birthdays/upcoming`, `/birthdays`, `BirthdayWidget`, `BirthdayView`) | Danh sách toàn bộ nhân viên có ngày sinh trong 1–12 tháng tới: tên, avatar, đơn vị, ngày/tháng sinh (`dd/MM`), **Tuổi tròn (`age`)** tính từ `birthYear` của HRM. | **Toàn tenant**: mọi thành viên đều xem được lịch sinh nhật và **tuổi** của toàn bộ nhân viên công ty. | **Thông tin nhạy cảm cá nhân (`age` suy ra năm sinh)**: dù không trả raw `birthYear`, việc hiển thị `age` cho toàn tenant chưa có quyền riêng hoặc cấu hình ẩn tuổi. |
| **Danh bạ nhân sự & Sơ đồ tổ chức** (`GET /v1/people`, `/search/people`, `GET /v1/org/nodes`) | Danh sách tối đa 200 nhân viên (tên, chức vụ, phòng ban), toàn bộ cây phòng ban & vị trí kèm **quy mô nhân sự (`memberCount`)** từng đơn vị/vị trí. | **Toàn tenant**: mở cho mọi thành viên (`SocialOrgService.list` không kiểm tra action nào ngoài `module.access`; `/people` kiểm tra `mayWrite` đang luôn `true`). | Bất kỳ thành viên nào cũng tra cứu được cơ cấu tổ chức, chức danh và quân số (`memberCount`) từng phòng ban. |
| **Danh sách nhóm & thành viên nhóm** (`GET /v1/groups`, `/groups/:id`, `/groups/:id/members`) | Tên, mô tả, quyền riêng tư, số thành viên, danh sách thành viên, **nguồn thành viên theo phòng ban (`memberSources`)**, **danh sách người được phép đăng (`postPermittedUsers`)**, nhật ký đồng bộ gần nhất (`lastSyncedAt`). | - Nhóm `private`: ẩn với người ngoài (trừ `social.manage` / `tenant-admin` thấy tất cả!).<br>- `memberSources` và `postPermittedUsers`: chỉ trả cho `admin` nhóm và `social.manage`.<br>- `members`: thành viên nhóm hoặc `social.manage`. | **Rò rỉ phạm vi quyền:** `social.manage` (mô tả chỉ là "Quản lý chuyên mục") hiện đang kéo theo `isGlobalGroupAdmin`, cho phép **xem và thao tác toàn bộ nhóm riêng tư** trên toàn tenant (kể cả nội dung thảo luận mật của nhóm lãnh đạo/dự án riêng). |
| **Bài đã lưu & Thư mục** (`GET /v1/bookmarks`, `/bookmark-folders`) | Bài đã lưu và cấu trúc thư mục cá nhân của người dùng. | **Cá nhân** (`actor.userId`), tự động ẩn bài nếu mất quyền xem bài gốc. | Đúng phạm vi cá nhân. |

---

#### 4. Đối chiếu `TENANT_PERMISSION_ACTIONS` hiện tại & Đề xuất bổ sung/tách quyền

Hiện tại `packages/contracts/identity/src/lib/tenant-authorization.ts` (dòng 531–534 và 680–682) mới có **4 action** cho nhóm `Mạng nội bộ`, nhưng trên thực tế `SocialAccessGuard` đang gán cứng `canRead = true` và `canWrite = true` cho mọi người dùng vào được module (`module.access`), còn `social.manage` lại kiêm luôn cài đặt phân hệ lẫn toàn quyền quản trị mọi nhóm (kể cả nhóm riêng tư).

| Key (hiện có hoặc đề xuất) | Group | Label tiếng Việt | Trạng thái | Ghi chú ánh xạ UI & API |
|---|---|---|---|---|
| `social.read` | Mạng nội bộ | Xem bảng tin, bài viết, hồ sơ và nhóm công khai | Đã có *(cần thực thi ở Guard)* | Đã có trong `TENANT_PERMISSION_ACTIONS` (`Xem bảng tin và bài viết`), nhưng `SocialAccessGuard` đang hardcode `canRead = true`. Cần kiểm tra `social.read` (hoặc cấp mặc định cho vai trò nhân viên chuẩn) cho các route đọc (`GET /feed`, `/posts`, `/topics`, `/groups`, `/people/:id/profile`, `/search`, `/birthdays*`, `/settings`). |
| `social.post.write` | Mạng nội bộ | Đăng bài, bình luận và bày tỏ phản ứng | Đã có *(cần thực thi & làm rõ phạm vi)* | Đã có trong `TENANT_PERMISSION_ACTIONS`, nhưng `SocialAccessGuard` đang hardcode `canWrite = true`. Ánh xạ: `ComposerBox`, `ComposerDialog`, `POST /v1/posts`, sửa/xoá bài của mình, `POST/PATCH/DELETE /v1/posts/:id/comments`, `PUT /posts/:id/reaction`, `PUT /comments/:id/reaction`, `PUT /posts/:id/poll/vote`, `PUT /posts/:id/read-confirmation`, `/v1/attachments/*`, `PUT /posts/:id/bookmark`, `/bookmark-folders*`. |
| `social.post.moderate` | Mạng nội bộ | Kiểm duyệt bài viết và bình luận | Đã có *(hoặc tách chi tiết bên dưới)* | Đang kiểm soát: duyệt/từ chối bài (`PendingView`, `POST /posts/:id/approve`, `/reject`, `GET /moderation/posts`), sửa/xoá bài & bình luận người khác (trừ bài nhóm riêng tư), ghim bài Tường công ty, đăng loại `announcement` & `@all` trên Tường công ty, miễn duyệt bài, xem danh sách xác nhận đọc, đóng sớm poll, xem lịch sử sửa Tường công ty, xem & xử lý báo cáo moderator (`/moderation/reports*`). |
| `social.manage` | Mạng nội bộ | Quản trị Mạng nội bộ: chuyên mục, cấu hình và quản lý toàn bộ nhóm | Đã có *(cần cập nhật label hoặc tách chi tiết)* | Hiện trong code `social.manage` không chỉ quản lý chuyên mục (`/v1/topics*`, `TopicDialog`), mà còn sửa cài đặt duyệt bài (`PATCH /v1/settings`, `ApprovalSetting`) VÀ kích hoạt `isGlobalGroupAdmin` (xem, sửa, xoá, quản lý thành viên/chủ đề/báo cáo của **mọi nhóm kể cả nhóm riêng tư**). Cần tách quyền `social.group.admin` / `social.settings.manage` hoặc sửa label phản ánh đúng thực tế. |
| `social.post.announce` | Mạng nội bộ | Đăng thông báo công ty, ghim bài và nhắc tất cả (@all) trên Tường công ty | Đề xuất tách chi tiết | Tách khỏi `social.post.moderate`: bộ phận truyền thông nội bộ/HCNS có thể cần đăng `announcement`, ghim bài (`PUT /posts/:id/pin`) và dùng `@all` trên Tường công ty mà không cần quyền sửa/xoá bài người khác hay duyệt hàng chờ. |
| `social.post.approve` | Mạng nội bộ | Duyệt và từ chối bài viết chờ đăng trên Tường công ty | Đề xuất tách chi tiết | Tách khỏi `social.post.moderate`: tách rõ nghiệp vụ duyệt bài (`GET /moderation/posts`, `POST /posts/:id/approve`, `POST /posts/:id/reject`) khỏi quyền sửa/xoá nội dung của người khác. |
| `social.report.moderate` | Mạng nội bộ | Xem và xử lý hàng đợi báo cáo vi phạm trên Mạng nội bộ | Đề xuất mới | Tách khỏi `social.post.moderate` cho `GET /v1/moderation/reports` và `POST /v1/moderation/reports/:reportId/resolve` (hiện UI `PendingView` chưa nối tab báo cáo). Dữ liệu chứa danh tính người tố cáo và nội dung bị báo cáo. |
| `social.group.create` | Mạng nội bộ | Tạo nhóm thảo luận mới | Đề xuất mới | Hiện mọi user đều tạo được nhóm (`POST /v1/groups`), kể cả tạo nhóm tự động đồng bộ theo phòng ban/vị trí (`mode: 'org'`). Nên tách quyền để kiểm soát việc tạo nhóm tràn lan trong doanh nghiệp. |
| `social.group.admin` | Mạng nội bộ | Xem và quản trị mọi nhóm thảo luận (bao gồm nhóm riêng tư) | Đề xuất tách chi tiết | Tách `isGlobalGroupAdmin` ra khỏi `social.manage` (`seesAllGroups`, quản lý/sửa/xoá mọi nhóm, thành viên, sync org, yêu cầu tham gia, báo cáo nhóm). Tránh việc người chỉ được cấp quyền quản lý chuyên mục (`social.manage`) lại xem được toàn bộ nhóm riêng tư. |
| `social.topic.manage` | Mạng nội bộ | Quản lý danh mục chuyên mục Tường công ty | Đề xuất tách chi tiết | Tách phần quản lý chuyên mục (`TopicDialog`, `POST/PATCH/DELETE /v1/topics`, xem chuyên mục đã tắt) ra khỏi `social.manage` nếu giữ `social.manage` làm quyền quản trị tổng. |
| `social.settings.manage` | Mạng nội bộ | Cấu hình cài đặt Mạng nội bộ (bật/tắt chế độ duyệt bài) | Đề xuất tách chi tiết | Tách khỏi `social.manage` cho công tắc `ApprovalSetting` trên `PendingView` và `PATCH /v1/settings` (`wallRequireApproval`). |
| `social.directory.read` | Mạng nội bộ | Xem hồ sơ đồng nghiệp, danh bạ và lịch sinh nhật | Đề xuất mới | Hiện `GET /v1/people/:userId/profile`, `GET /v1/birthdays/upcoming`, `GET /v1/birthdays`, `GET /v1/org/nodes`, `GET /v1/search/people` mở cho mọi user có `module.access` (trả email, mã nhân viên, ngày vào công ty, ngày/tháng sinh và tuổi). Tách quyền riêng giúp hạn chế tài khoản khách/CTV xem thông tin nhân sự và tuổi tác toàn công ty. |

---

<a id="permission-audit-crm"></a>

### 9. Kinh doanh (`crm` · prefix `crm.*` · route `/modules/crm`)

#### 1. Menu, màn hình & tab

Toàn bộ phân hệ **Kinh doanh (`crm`)** chạy trên một route Next.js duy nhất ở `apps/crm-web/src/app/page.tsx` (`/modules/crm`), điều hướng nội bộ bằng hash URL (`#<view>/<sub>`, cấu hình tại `packages/features/crm/src/lib/crm-nav.model.ts` và `crm-screen.tsx`). Mọi API ngoài `/health` và `/v1/internal/*` đi qua `CrmAccessGuard` (`apps/crm-api/src/app/crm-access.guard.ts`), mặc định chỉ chặn ở tầng guard bằng quyền `crm.read`; các quyền chi tiết hơn được kiểm trong service và cờ `capabilities` từ `GET /v1/status`.

| Menu / Route | Màn hình / Tab | Mô tả chức năng | Quyền / Capability hiện kiểm soát |
|---|---|---|---|
| Phân hệ `Quản lý khách hàng` (`#customers`) | Danh sách khách hàng (`CustomerList`) | Tìm kiếm, lọc theo nhóm/loại/người phụ trách, sắp xếp, phân trang danh sách khách hàng | Menu & màn hình: `crm.read` (`canRead`). Tạo mới: `crm.opportunity.write` (`canWriteOpportunity`) |
| `#customers/<id>` | Chi tiết khách hàng — Tab `Thông tin` (`InfoTab`) | Xem/sửa thông tin chung, MST, nhóm, phân loại, hạn mức tín dụng, thời hạn thanh toán và thẻ `Chân dung khách hàng` (`ProfileNotePanel`) | Xem: `crm.read` + phạm vi dữ liệu. Sửa thông tin & chân dung: `crm.opportunity.write`. Tạo nhanh nhóm/loại KH: `crm.manage` |
| `#customers/<id>` | Chi tiết khách hàng — Tab `Người liên hệ` (`ContactsTab`) | Xem, thêm, sửa, xoá, đặt người liên hệ chính của khách hàng | Xem: `crm.read`. Thao tác CRUD & đặt liên hệ chính: `crm.opportunity.write` |
| `#customers/<id>` | Chi tiết khách hàng — Tab `Cơ hội` (`OpportunitiesTab`) | Liệt kê các cơ hội/dự án bán hàng thuộc khách hàng và tạo cơ hội mới | Xem: `crm.read`. Tạo cơ hội mới: `crm.opportunity.write` |
| `#customers/<id>` | Chi tiết khách hàng — Tab `Hoạt động` (`ActivityPanel`) | Xem và ghi nhận lịch sử gọi điện, họp, email, nhắc việc gắn với khách hàng | Xem: `crm.read`. Thêm/sửa hoạt động: `crm.opportunity.write` |
| `#customers/<id>` | Chi tiết khách hàng — Tab `Tài liệu` (`DocumentsPanel`) | Xem, tải xuống, tải lên, khoá/mở khoá, đổi quyền xem (`internal`/`customer`), quản lý thư mục/phiên bản/xoá tài liệu của khách hàng | Xem/tải: `crm.read`. Tải lên/sửa/khoá/đổi audience: `crm.document.write`. Xoá: `crm.document.delete`. Mở khoá tài liệu người khác: `crm.manage` |
| `#customers/<id>` | Chi tiết khách hàng — Tab `Dòng thời gian` (`CustomerTimeline`) | Dòng thời gian tổng hợp cơ hội, chuyển giai đoạn, hoạt động, báo giá, hợp đồng, đơn bán, công nợ, bảo hành | `crm.read` (dữ liệu từng mục đã lọc theo phạm vi dữ liệu ở server) |
| Phân hệ `Quản lý khách hàng` (`#leads`) | Danh sách & xử lý Lead (`LeadsPage`) | Tìm kiếm, lọc theo trạng thái (`NEW`, `WORKING`, `CONVERTED`, `DISQUALIFIED`) và người phụ trách; tạo, sửa và chuyển đổi Lead thành Khách hàng + Cơ hội | Xem: `crm.read`. Thêm/sửa/chuyển đổi: `crm.opportunity.write` |
| Phân hệ `Quản lý khách hàng` (`#activities` & `#activities/<id>`) | Danh sách hoạt động chăm sóc (`ActivityPanel`) | Theo dõi công việc/hoạt động mở, quá hạn, hoàn thành trên các khách hàng và dự án trong phạm vi | Xem: `crm.read`. Sửa/đổi trạng thái: `crm.opportunity.write` |
| Phân hệ `Bán hàng` (`#overview`) | Tổng quan bán hàng (`CrmDashboard`) | Thẻ KPI kỳ hiện tại vs kỳ trước, biểu đồ xu hướng doanh thu/đơn mới, phễu pipeline, Top khách hàng, Top sản phẩm, khối `Việc cần chú ý` | `crm.read` (mọi số liệu lọc theo phạm vi dữ liệu; nút link sang `Báo cáo` chỉ hiện với `isTenantAdmin \|\| canReadReport`) |
| Phân hệ `Bán hàng` (`#tasks`) | Việc cần xử lý (`TasksPage`) | Gom nhóm việc cần làm: `Cần tôi duyệt` (báo giá, PAKD trình riêng, duyệt vượt hạn mức, điều chỉnh công nợ), `Việc cần xử lý` (báo giá/đơn/đợt giao/hợp đồng/bảo hành), `Giai đoạn cần xử lý` (`MyStageTasks`), `Cảnh báo` | Menu & màn: `crm.read` (`GET /v1/my-tasks`); từng khối kiểm capability tương ứng (`canApproveQuote`, `canApproveReceivable`, `canManage`, `canReadReport`, v.v.) |
| Phân hệ `Bán hàng` (`#opportunities`) | Cơ hội / Dự án bán hàng — Chế độ `Bảng` & `Kanban` | Chuyển đổi giữa danh sách phân trang (`OpportunityList`) và bảng Kanban kéo-thả theo luồng (`OpportunityKanban`), lọc theo từ khoá, luồng, người phụ trách | Xem: `crm.read`. Tạo mới & kéo-thả chuyển giai đoạn: `crm.opportunity.write` |
| `#opportunities/<id>` | Chi tiết cơ hội — Tab `Thông tin` | Tiến độ giai đoạn (`StagePlan`), `Ước tính doanh số` (`EstimatePanel`), `Đối thủ cạnh tranh` (`CompetitorPanel`), `Khuyến mãi áp dụng` (`OpportunityPromotionsPanel`), nút `Báo giá mới` | Xem: `crm.read`. Sửa thông tin/ước tính/đối thủ/khuyến mãi: `crm.opportunity.write`. Đổi người phụ trách giai đoạn: `crm.opportunity.write` (chủ dự án hoặc `crm.manage`). Bỏ qua giai đoạn: `crm.opportunity.write` (chủ dự án, người đảm nhận giai đoạn hiện tại hoặc `crm.manage`). Tạo báo giá: `crm.quote.write` |
| `#opportunities/<id>` | Chi tiết cơ hội — Tab `Hồ sơ dự thầu` (`TenderPanel`) | Xem/lập thông tin gói thầu, liên danh đối tác (`tender/partners`), kết quả thầu, trình/duyệt phương án tham gia | Xem: `crm.read`. Lập/sửa thầu, đối tác, kết quả, gửi duyệt: `crm.opportunity.write`. Duyệt/từ chối phương án thầu: `crm.quote.approve` |
| `#opportunities/<id>` | Chi tiết cơ hội — Tab `Báo giá`, `Hoạt động`, `Tài liệu` | Danh sách báo giá của dự án, tab hoạt động chăm sóc và tab tài liệu gắn cơ hội | Báo giá: `crm.read` (tạo: `crm.quote.write`). Hoạt động: `crm.opportunity.write`. Tài liệu: `crm.document.write` / `crm.document.delete` |
| Phân hệ `Bán hàng` (`#quotes`) | Danh sách báo giá (`QuotesPage`) | Lọc theo từ khoá, trạng thái, bộ lọc `Cần tôi duyệt`, hợp đồng liên kết, khách hàng, người phụ trách | Xem: `crm.read`. Tạo báo giá mới: `crm.quote.write` |
| `#quotes/new?...` & `#quotes/<id>` | Không gian lập/sửa & chi tiết báo giá (`QuoteWorkspace` / `QuoteEditor`) | Bố cục 2 cột: trái nhập thông tin chung, chọn tổ chức báo giá (`QuoteSellerSection`), dòng hàng (`QuoteLinesTable`), cập nhật chi tiết/phí/chiết khấu/thuế/trường tuỳ biến (`QuoteDetailsBlock`), khuyến mãi, tài liệu tham chiếu (`QuoteDocumentReferences`), người theo dõi & liên kết khác; phải xem trước mẫu in (`QuotePreviewPane`), chuyển đổi phiên bản, `Phương án kinh doanh` (`BusinessPlanPanel`), `So sánh phiên bản` (`QuoteCompare`), lịch sử duyệt (`QuoteApproval`) | Xem: `crm.read` (ẩn giá vốn/lợi nhuận nếu thiếu `canViewQuoteCost`). Sửa/lưu/gửi duyệt/gửi khách/khách chấp nhận/từ chối/tạo phiên bản mới: `crm.quote.write`. Duyệt/từ chối báo giá & PAKD: `crm.quote.approve`. Xoá báo giá: `crm.quote.write` (nếu là owner) hoặc `crm.manage`. Chuyển thành hợp đồng & đơn: `crm.order.write`. Lưu tổ chức mới: `crm.manage`. Đính/gỡ tài liệu tham chiếu: `crm.document.write` |
| Phân hệ `Bán hàng` (`#contracts` & `#contracts/<id>`) | Danh sách & chi tiết hợp đồng (`ContractsPage`, `ContractDetail`) | Quản lý hợp đồng 3 loại (mua bán, nguyên tắc, dịch vụ), dòng hàng giá khung, đợt thanh toán, liên kết đơn bán, xác nhận/huỷ/hoàn thành/thanh lý | Xem: `crm.read`. Tạo, sửa, cấu hình đợt thanh toán, xác nhận/huỷ/hoàn thành/thanh lý: `crm.contract.write`. Kích hoạt đợt thanh toán: UI kiểm `crm.contract.write`, API cho phép `crm.contract.write \|\| crm.receivable.write`. Tạo đơn bán từ hợp đồng: `crm.order.write` |
| Phân hệ `Bán hàng` (`#orders` & `#orders/<id>`) | Danh sách & chi tiết đơn bán (`OrdersPage`, `OrderDetail`) | Lọc đơn (`trễ hẹn giao`, trạng thái, khách hàng, hợp đồng), lập đơn trực tiếp/từ hợp đồng, sửa đơn Nháp, xác nhận (kiểm hạn mức & giữ hàng Kho), quản lý đợt giao, yêu cầu xuất kho, ghi chú đơn hàng, duyệt hạn mức, thu tiền | Xem: `crm.read`. Lập/sửa/xác nhận/lập đợt giao/yêu cầu xuất kho/huỷ đơn chưa xuất/ghi chú đơn hàng: `crm.order.write`. Duyệt/từ chối vượt hạn mức trực tiếp: `isTenantAdmin \|\| canManage \|\| canReadAll` (`crmSeesEverything`). Huỷ đơn đã xuất kho / yêu cầu nhập trả / đóng tay Hoàn tất: `crm.order.write` + `crmSeesEverything` |
| Phân hệ `Bán hàng` (`#receivables` & `#receivables/<customerId>`) | Công nợ phải thu & Sổ công nợ khách hàng (`ReceivablesPage`, `CustomerLedger`) | Theo dõi tuổi nợ khách hàng (Tab `Tuổi nợ theo khách`), danh sách `Phiếu thu`, danh sách `Điều chỉnh công nợ`, Tab `Đang chờ duyệt` (duyệt vượt hạn mức & điều chỉnh chờ duyệt); chi tiết sổ công nợ từng khách hàng + modal xem nhanh phiếu thu Tài chính (`FinanceVoucherDialog`) | Menu & xem: `crm.read`. Lập/gửi lại/huỷ phiếu thu, bù trừ tiền thừa, lập điều chỉnh công nợ: `crm.receivable.write`. Duyệt/từ chối vượt hạn mức & điều chỉnh công nợ: `isTenantAdmin \|\| canManage \|\| canReadAll`. Cấu hình công nợ ở góc trang: `crm.manage`. Xem phiếu thu Tài chính: `canViewFinanceVouchers` từ `GET /v1/status` |
| Phân hệ `Bán hàng` (`#warranty` & `#warranty/<id>`) | Bảo hành & đổi trả (`WarrantyPage`, `WarrantyDetail`) | Tra cứu lịch sử serial đã giao (`SerialLookup`), danh sách yêu cầu bảo hành, cấu hình kho bảo hành nhanh, quy trình Tiếp nhận → Nhận hàng kho cách ly → Kiểm định từng dòng → Chốt hướng xử lý (sinh chứng từ Kho & điều chỉnh công nợ) → Đóng yêu cầu | Menu & xem: `crm.read`. Tiếp nhận, từ chối, nhận hàng, kiểm định, chốt xử lý, đồng bộ chứng từ, đóng case: `crm.warranty.write`. Lưu cấu hình kho bảo hành: `crm.manage` |
| Phân hệ `Bán hàng` (`#reports`) | Báo cáo bán hàng (`ReportsPage`) — 5 tab: `Doanh thu & Lợi nhuận`, `Chuyển đổi`, `Cảnh báo`, `Đấu thầu`, `Công nợ` | Phân tích doanh thu, giá vốn, lợi nhuận gộp, biên lợi nhuận theo nhiều chiều; tỷ lệ chuyển đổi theo nhân viên; danh sách cảnh báo; kết quả đấu thầu; báo cáo tuổi nợ & đơn quá hạn; xuất file Excel (`.xlsx`) | Menu & API (`GET /v1/reports/*`): `crm.report.read` (`isTenantAdmin \|\| canReadReport`). Chưa kiểm `crm.quote.cost.read` ở tab/API Doanh thu & Lợi nhuận; chưa có quyền riêng cho Xuất Excel |
| Nhóm `Chung` (`#settings` & `#settings/<tab>`) | Cài đặt bán hàng (`CrmSettings`) — 10 tab: `Chung`, `Luồng bán hàng`, `Loại tài liệu`, `Bảng giá`, `Chính sách chiết khấu`, `Khuyến mãi`, `Xem trước báo giá`, `Mẫu, loại & mã báo giá`, `Tổ chức báo giá`, `Cách duyệt` | Cấu hình chung (nhóm/loại KH, mục tiêu doanh số, hạn mức, giữ hàng, kho bảo hành, tài liệu), luồng & giai đoạn/quy tắc chuyển/cảnh báo/gợi ý chăm sóc, loại tài liệu, bảng giá & đồng bộ danh mục Kho, chính sách chiết khấu, khuyến mãi, mô phỏng Engine tính giá, thiết kế mẫu in báo giá (`LayoutDesigner` — PDF/Word preview), loại báo giá, mẫu đánh mã, cột picker, trường tuỳ biến, tổ chức bán hàng, ngưỡng duyệt báo giá/PAKD & gắn Quy trình (`approval_bindings`) | Menu & màn `#settings`: `isTenantAdmin \|\| canManage` ở sidebar. Tuy nhiên ở backend, hầu hết API `GET` (`price-lists`, `discount-policies`, `promotions/catalog`, `quote-templates`, `quote-types`, `quote-code-settings`, `custom-fields`, `sales-organizations`, `document-types`, `approval-bindings`, `quote-approval/settings`, `sales-settings`, `receivable-settings`, `warranty/settings`, `customer-groups`, `customer-kinds`, `settings`) hiện chỉ qua guard `crm.read` (trừ `pipelines`, `pricing/catalog-sync`, `approval-bindings/procedures` kiểm `crm.manage`). Mọi API ghi (`POST`/`PUT`/`PATCH`/`DELETE`) trong 10 tab đều kiểm `crm.manage` |
| Footer Sidebar (bấm link ngoài) | Nút `Kho hàng` (`/modules/inventory`) | Điều hướng sang phân hệ Kho | Kiểm qua `GET /v1/status`: `inventoryEntitled && canAccessInventory` |
| Top Banner (`PriceListSyncBanner`) | Banner đồng bộ giá danh mục Kho | Cảnh báo khi danh mục Kho thay đổi và cho phép bấm `Đồng bộ ngay` | Chỉ hiện và thao tác với `isTenantAdmin \|\| canManage` (`POST /v1/pricing/catalog-sync`) |

---

#### 2. Các nút bấm & hành động nghiệp vụ (Buttons / Actions)

#### 2.1. Khách hàng, Người liên hệ, Lead, Hoạt động & Tài liệu
- **Khách hàng (`CustomerList`, `CustomerDetail`, `CustomerFormDialog`, `ProfileNotePanel`)**:
  - `Thêm khách hàng` / `Lưu` (`POST /v1/customers`), `Sửa` (`PATCH /v1/customers/:id`): UI ẩn nút theo `canWriteOpportunity`; API kiểm `requireSalesWriter` (`crm.opportunity.write`). **Lưu ý**: Trong form tạo/sửa (`CustomerFormDialog` & `CustomerService`), người có `crm.opportunity.write` có thể sửa luôn **`Hạn mức tín dụng` (`creditLimit`)** và **`Thời hạn thanh toán` (`paymentTermDays`)** — chưa tách quyền tài chính/quản trị riêng.
  - Xác nhận lưu khi trùng MST (`confirmDuplicateTaxCode` trong `CustomerFormDialog`): dùng `crm.opportunity.write`.
  - `Tạo phân loại mới` / `Tạo nhóm mới` ngay trong `CustomerFormDialog`: UI kiểm `canManage`; API `POST /v1/customer-kinds`, `POST /v1/customer-groups` kiểm `crm.manage`.
  - `Sửa chân dung khách hàng` / `Lưu` (`PUT /v1/customers/:id/profile`): UI kiểm `canWriteOpportunity`; API kiểm `crm.opportunity.write`.
  - `Thêm người liên hệ` (`POST /v1/customers/:id/contacts`), `Sửa` (`PATCH /v1/customers/:id/contacts/:contactId`), `Đặt làm chính` (`POST .../primary`), `Xoá` (`DELETE /v1/customers/:id/contacts/:contactId`): UI & API kiểm `crm.opportunity.write`. Hiện không có nút/API xoá khách hàng.
- **Lead (`LeadsPage`)**:
  - `Thêm lead` (`POST /v1/leads`), `Sửa` (`PATCH /v1/leads/:id`), đổi trạng thái (`NEW`, `WORKING`, `DISQUALIFIED`), `Chuyển thành khách hàng & cơ hội` (`POST /v1/leads/:id/convert`): UI kiểm `canWriteOpportunity`; API kiểm `crm.opportunity.write`.
- **Hoạt động (`ActivityPanel`, `CareSuggestionDialog`)**:
  - `Thêm hoạt động` (`POST /v1/activities`), `Sửa` / `Hoàn thành` / `Huỷ` (`PATCH /v1/activities/:id`), `Tạo lịch chăm sóc lại` (từ `CareSuggestionDialog` khi cơ hội chuyển sang Thua): UI & API kiểm `crm.opportunity.write`.
- **Tài liệu (`DocumentsPanel`, `document-dialogs.tsx`)**:
  - `Tải lên` (`POST /v1/documents`), `Tạo thư mục` (`POST /v1/document-folders`), `Tải lên phiên bản mới` (`POST /v1/documents/:id/versions` + `.../complete`), `Sửa thông tin` (`PATCH /v1/documents/:id`), `Khoá` (`POST /v1/documents/:id/lock`), `Đổi quyền xem` (`PATCH /v1/documents/:id/audience` chuyển giữa `internal` và `customer`): UI & API kiểm `crm.document.write`.
  - `Mở khoá` (`POST /v1/documents/:id/unlock`): người đang giữ khoá mở khoá được với `crm.document.write`; mở khoá hộ người khác yêu cầu `crm.manage`.
  - `Xoá tài liệu` (`DELETE /v1/documents/:id`): UI & API kiểm `crm.document.delete` (và không bị người khác khoá).
  - `Tải xuống` (`GET /v1/documents/:id/download`) & `Xem trước`: chỉ kiểm `crm.read` (trong phạm vi dữ liệu), kể cả với tài liệu đánh dấu `internal`.

#### 2.2. Cơ hội / Dự án bán hàng & Đấu thầu
- **Cơ hội (`OpportunitiesPage`, `OpportunityKanban`, `OpportunityDetail`, `StagePlan`, `EstimatePanel`, `CompetitorPanel`, `OpportunityPromotionsPanel`)**:
  - `Tạo cơ hội` (`POST /v1/opportunities`), `Sửa cơ hội` (`PATCH /v1/opportunities/:id`), kéo-thả Kanban / nút chuyển giai đoạn (`PATCH /v1/opportunities/:id/stage`): UI & API kiểm `crm.opportunity.write`. Lưu ý riêng ở `OpportunityService`: chuyển sang giai đoạn tiếp theo / Thua / Thắng chỉ cho phép **chủ dự án**, **người đảm nhận giai đoạn hiện tại** hoặc **`crm.manage`**.
  - `Đổi người đảm nhận` / `Đặt hạn` trên kế hoạch giai đoạn (`PATCH /v1/opportunities/:id/stage-plan/:stageId/assignee`): yêu cầu `crm.opportunity.write` VÀ (là chủ dự án hoặc `crm.manage`).
  - `Bỏ qua giai đoạn` (`POST /v1/opportunities/:id/stage-plan/:stageId/skip`): yêu cầu `crm.opportunity.write` VÀ (là chủ dự án, người đảm nhận giai đoạn hiện tại hoặc `crm.manage`).
  - `Sửa ước tính doanh số` (`estimateTotalValue`, `estimateCostValue` qua `PATCH /v1/opportunities/:id`), `Sửa đối thủ` (`competitorName`, `competitorPrice`): kiểm `crm.opportunity.write`.
  - `Gắn khuyến mãi` / `Gỡ khuyến mãi` (`POST /v1/opportunities/:id/promotions`, `DELETE .../promotions/:linkId`): kiểm `crm.opportunity.write`.
  - `Báo giá mới` từ màn chi tiết cơ hội: kiểm `canWriteQuote` (`crm.quote.write`).
- **Đấu thầu (`TenderPanel`, `tender-dialogs.tsx`)**:
  - `Lập hồ sơ dự thầu` (`POST /v1/opportunities/:id/tender`), `Cập nhật hồ sơ thầu` (`PUT .../tender`), `Thêm/Sửa/Xoá đối tác liên danh` (`POST/PUT/DELETE .../tender/partners`), `Gửi duyệt phương án thầu` (`POST .../tender/plan/submit`), `Cập nhật kết quả thầu` (`POST .../tender/result`): UI & API kiểm `crm.opportunity.write`.
  - `Duyệt phương án` (`POST /v1/opportunities/:id/tender/plan/approve`) & `Từ chối phương án` (`POST .../tender/plan/reject`): UI (`tender.model.ts`) & API (`tender.service.ts`) đang **dùng chung quyền `crm.quote.approve` (`canApproveQuote`)**, chưa tách quyền duyệt hồ sơ thầu riêng.

#### 2.3. Báo giá, Phương án kinh doanh & Xuất báo giá
- **Báo giá (`QuotesPage`, `QuoteEditor`, `QuoteLinesTable`, `QuoteSellerSection`, `QuoteDocumentReferences`, `ExportMenu`)**:
  - `Lập báo giá` (`POST /v1/quotes`), `Sinh mã báo giá` (`POST /v1/quotes/code/generate`): `crm.quote.write`.
  - `Lưu thay đổi` (`PATCH /v1/quotes/:id/versions/:versionNo`), `Thêm dòng` (`POST .../lines`), `Thêm nhiều dòng` (`POST .../lines/batch`), `Sửa dòng` (`PATCH .../lines/:lineId`), `Xoá dòng` (`DELETE .../lines/:lineId`), `Tính lại giá` (`POST .../recalculate`), `Gắn/gỡ khuyến mãi` (`PUT .../promotions`), `Tạo phiên bản mới` (`POST .../revise`): UI & API kiểm `crm.quote.write`.
  - `Lưu thành tổ chức` (trong `QuoteSellerSection` khi chọn `Nhập thủ công`, gọi `POST /v1/sales-organizations`): UI & API kiểm `crm.manage`.
  - `Thêm người theo dõi` / `Gỡ` (`POST/DELETE /v1/quotes/:id/followers`) và `Gắn liên kết` / `Gỡ` (`POST/DELETE /v1/quotes/:id/links`): UI kiểm `canWriteQuote`; API kiểm `crm.quote.write`.
  - `Đính tài liệu tham chiếu` / `Gỡ` (`POST/DELETE /v1/quotes/:id/document-references`): UI kiểm `canWriteDocument`; API kiểm `crm.document.write`.
  - `Gửi duyệt` (`POST .../submit`), `Gửi khách hàng` (`POST .../send`), `Khách chấp nhận` (`POST .../accept`), `Khách từ chối` (`POST .../decline`): UI & API kiểm `crm.quote.write`.
  - `Duyệt` (`POST .../approve`), `Từ chối duyệt` (`POST .../reject`): UI & API kiểm `crm.quote.approve` (chặn tự duyệt báo giá mình gửi, chặn duyệt tay nếu đang duyệt qua Quy trình).
  - `Xoá báo giá` (`DELETE /v1/quotes/:id`): API (`quote.service.ts:819`) cho phép **người phụ trách có `crm.quote.write`** HOẶC **người có `crm.manage`** (không cần `crm.quote.write`). UI dùng `canDeleteQuote` khớp với server. Chưa có quyền `crm.quote.delete` tách riêng.
  - `Chuyển thành hợp đồng & đơn` (`POST /v1/quotes/:id/convert`): UI (`quote-editor.tsx:444`) & API (`quote-conversion.service.ts:26`) **chỉ kiểm `crm.order.write`**, không kiểm `crm.contract.write` mặc dù tạo cả Hợp đồng lẫn Đơn bán.
  - `Xuất` → `PDF / In` & `Word (.docx)` (`ExportMenu`): xử lý ở client từ dữ liệu báo giá đang xem, **hiển thị cho mọi người có quyền `crm.read`**, chưa kiểm quyền xuất file riêng.
- **Phương án kinh doanh (`BusinessPlanPanel`)**:
  - `Lập/Lưu PAKD` (`PUT /v1/quotes/:id/versions/:versionNo/business-plan`) & `Trình duyệt PAKD` (`POST .../submit`): UI & API kiểm `crm.quote.write`.
  - `Duyệt PAKD` (`POST .../approve`) & `Từ chối PAKD` (`POST .../reject`): UI & API kiểm `crm.quote.approve`.

#### 2.4. Hợp đồng & Đợt thanh toán
- **Hợp đồng (`ContractsPage`, `ContractDetail`)**:
  - `Lập hợp đồng` (`POST /v1/contracts`), `Sửa` / `Thêm mặt hàng` / `Đổi vật tư` / `Xoá dòng` (`PATCH /v1/contracts/:id`), `Lưu đợt thanh toán` (`PUT /v1/contracts/:id/payment-terms`), `Xác nhận hợp đồng` (`POST .../confirm`), `Huỷ hợp đồng` (`POST .../cancel`), `Hoàn thành` (`POST .../complete`), `Thanh lý` (`POST .../liquidate`): UI & API kiểm `crm.contract.write`. Chưa tách quyền riêng cho xác nhận/huỷ/thanh lý hợp đồng.
  - `Ghi nhận đợt thanh toán đến hạn` (`POST /v1/contracts/:id/payment-terms/:termId/trigger`): **UI** (`fulfillment.model.ts:120`) chỉ mở nút khi có `crm.contract.write`, nhưng **API** (`receivable.service.ts:187`) cho phép cả `crm.contract.write` lẫn `crm.receivable.write`.
  - `Lập đơn bán từ hợp đồng`: hiện theo `canWriteOrder` (`crm.order.write`).

#### 2.5. Đơn bán, Giữ hàng & Xuất/Trả kho
- **Đơn bán (`OrdersPage`, `OrderDetail`, `OrderInfoNote`, `CancelOrderDialog`, `OrderReceivablePanel`)**:
  - `Lập đơn bán` (`POST /v1/orders`), `Sửa đơn Nháp` / `Thêm/Xoá/Đổi vật tư dòng` (`PATCH /v1/orders/:id`), `Thêm/Sửa ghi chú thông tin đơn hàng` (`PUT /v1/orders/:id/info-note`), `Xác nhận đơn` (`POST /v1/orders/:id/confirm`), `Lập/Sửa đợt giao` (`POST /v1/orders/:id/deliveries`, `PATCH .../deliveries/:deliveryId`), `Bỏ đợt giao` (`POST .../deliveries/:deliveryId/cancel`), `Yêu cầu xuất kho` (`POST .../deliveries/:deliveryId/request-issue`), `Yêu cầu xuất kho toàn bộ` (`POST /v1/orders/:id/request-issue-all`), `Huỷ yêu cầu xuất` (`POST .../deliveries/:deliveryId/cancel-issue`), `Huỷ đơn bán` (chưa xuất kho, `POST /v1/orders/:id/cancel`): UI & API kiểm `crm.order.write`.
  - **Các thao tác đang bị gộp điều kiện `crmSeesEverything` (`isTenantAdmin || canManage || canReadAll`)**:
    - `Huỷ đơn và yêu cầu nhập trả` (đơn đã xuất kho, `POST /v1/orders/:id/cancel`), `Yêu cầu nhập trả lại đợt đã huỷ` (`POST .../deliveries/:deliveryId/request-return`), `Đóng đơn (Hoàn tất)` bằng tay (`POST /v1/orders/:id/close`): UI (`fulfillment.model.ts:147`) & API (`sales-order.service.ts:611, 635, 659`) đòi `crm.order.write` KẾT HỢP `crmSeesEverything`. Điều này làm user có `crm.order.write + crm.read.all` (chỉ được cấp quyền xem toàn bộ) có quyền đóng/huỷ đơn đã xuất kho như Quản lý bán hàng.
    - `Duyệt vượt hạn mức` / `Từ chối vượt hạn mức` (`POST /v1/orders/:id/credit-approval/approve|reject`, ở `OrderReceivablePanel`, `ReceivablesPage`, `TasksPage`): UI (`receivables.model.ts:58`) & API (`credit-limit.service.ts:60-62, 78`) **chỉ kiểm `crmSeesEverything(actor)` (`isTenantAdmin || canManage || canReadAll`)**! User chỉ có quyền `crm.read.all` (không có bất kỳ quyền write nào) vẫn duyệt/từ chối được vượt hạn mức công nợ.

#### 2.6. Công nợ phải thu & Phiếu thu
- **Công nợ (`ReceivablesPage`, `CustomerLedger`, `FinanceVoucherDialog`)**:
  - `Lập phiếu thu` (`POST /v1/receipts`), `Gửi lại sang Tài chính` (`POST /v1/receipts/:id/resend`), `Huỷ phiếu thu` (`POST /v1/receipts/:id/cancel`), `Bù trừ tiền thừa` (`POST /v1/receivables/credits/:entryId/apply`), `Lập điều chỉnh công nợ` (`POST /v1/receivable-adjustments`): UI & API kiểm `crm.receivable.write`.
  - `Duyệt điều chỉnh công nợ` (`POST /v1/receivable-adjustments/:id/approve`): API (`receivable-adjustment.service.ts:44-51, 146`) & UI (`receivables.model.ts:58`) kiểm `crmSeesEverything(actor)` (`isTenantAdmin || canManage || canReadAll`) và chặn người lập tự duyệt (`createdBy !== actor.userId`). User chỉ có `crm.read.all` vẫn duyệt được điều chỉnh tăng/giảm công nợ!
  - `Huỷ điều chỉnh công nợ` (`POST /v1/receivable-adjustments/:id/cancel`): API (`receivable-adjustment.service.ts:158`) cho phép **người lập (`createdBy === actor.userId`)** hoặc **`crmSeesEverything(actor)`** (không kiểm thêm `crm.receivable.write`).
  - `Xem phiếu thu` (mở modal Tài chính) / `Mở trong Tài chính`: hiện khi `status.canViewFinanceVouchers` (API Tài chính tự kiểm quyền xem phiếu).
  - `Cấu hình công nợ` (trên trang `ReceivablesPage`, gọi `PUT /v1/receivable-settings`): UI & API kiểm `crm.manage`.

#### 2.7. Bảo hành & Đổi trả
- **Bảo hành (`WarrantyPage`, `WarrantyDetail`)**:
  - `Tiếp nhận yêu cầu` (`POST /v1/warranty/cases`), `Từ chối tiếp nhận` (`POST .../cases/:id/reject`), `Nhận hàng về kho cách ly` (`POST .../cases/:id/receive`), `Lưu kết quả kiểm định` (`POST .../cases/:id/lines/:lineId/inspect`), `Chốt hướng xử lý` (`POST .../cases/:id/lines/:lineId/resolve` — sinh phiếu xuất đổi/chuyển kho/điều chỉnh giảm trừ công nợ), `Gửi lại chứng từ` (`POST .../cases/:id/sync-documents`), `Đóng yêu cầu` (`POST .../cases/:id/close`): UI & API đều kiểm gộp một quyền **`crm.warranty.write`**.
  - `Cấu hình kho bảo hành` (`PUT /v1/warranty/settings`): UI & API kiểm `crm.manage`.

#### 2.8. Báo cáo & Cài đặt
- **Báo cáo (`ReportsPage`)**:
  - `Xuất Excel` trên cả 5 tab (`Doanh thu`, `Chuyển đổi`, `Cảnh báo`, `Đấu thầu`, `Công nợ`): tạo file `.xlsx` ở trình duyệt, hiện cho mọi người vào được màn báo cáo (`crm.report.read`). Chưa có quyền tách riêng cho xuất file.
- **Cài đặt (`CrmSettings`, 10 tab & `PriceListSyncBanner`)**:
  - Mọi thao tác ghi cấu hình (Cài đặt chung, nhóm/loại KH, mục tiêu doanh số, hạn mức & công nợ, cài đặt bán hàng, cài đặt kho bảo hành, quy tắc tài liệu, luồng/giai đoạn/quy tắc chuyển/cảnh báo/chăm sóc lại, loại tài liệu, bảng giá & dòng giá & dán bảng tính, đồng bộ danh mục Kho, chính sách chiết khấu, khuyến mãi, mô phỏng báo giá, thiết kế mẫu in báo giá, loại báo giá, mẫu mã, cột picker, trường tuỳ biến, tổ chức báo giá, ngưỡng duyệt báo giá/PAKD, gắn Quy trình `approval-bindings`): UI & API kiểm `crm.manage`.

---

#### 3. Dữ liệu hiển thị & phạm vi nhạy cảm (Displayed Data & Scopes)

#### 3.1. Cơ chế phân chia phạm vi dữ liệu hiện tại
- `CrmDataScopeService.resolve(actor)` (`packages/modules/crm/src/lib/application/data-scope.ts`) chia 3 mức hiển thị tự động (không có tham số API để người dùng tự mở rộng phạm vi):
  1. **Toàn tenant (`kind: 'all'`)**: áp dụng khi `crmSeesEverything(actor)` = `isTenantAdmin || canManage || canReadAll` (`crm-actor.ts:40-42`).
  2. **Đơn vị / nhóm cấp dưới (`kind: 'users'`, `userIds.length > 1`)**: gồm bản thân + danh sách cấp dưới qua quan hệ báo cáo (`Báo cáo cho`) từ Tenant Core.
  3. **Cá nhân (`kind: 'users'`, chỉ có `actor.userId`)**: chỉ thấy bản ghi mình phụ trách (`ownerUserId`) hoặc (với cơ hội/báo giá/tài liệu) cơ hội có giai đoạn `ACTIVE`/`PENDING` đang giao cho mình.
- Phạm vi này áp dụng nhất quán cho danh sách & chi tiết Khách hàng, Lead, Cơ hội, Hoạt động, Tài liệu, Báo giá, Hợp đồng, Đơn bán, Công nợ/Phiếu thu/Điều chỉnh, Bảo hành, `CrmDashboard` và `SalesReportService`.

#### 3.2. Dữ liệu nhạy cảm & các điểm chưa có quyền che/lọc riêng
1. **Giá vốn, lợi nhuận gộp & biên lợi nhuận (`crm.quote.cost.read`)**:
   - **Đã kiểm quyền `canViewQuoteCost(actor)`**: Chi tiết & so sánh báo giá (`QuoteService.get`, `QuoteService.compare`), Phương án kinh doanh (`BusinessPlanService.detail`), thẻ `PAKD gần nhất` trên chi tiết Cơ hội (`OpportunityService.get`), và khối Việc cần xử lý (`CrmTaskService`). Cập nhật 2026-12-15: `crm.quote.write` KHÔNG còn bao hàm `crm.quote.cost.read`; chỉ `crm.quote.approve` và `crm.manage` còn bao hàm (xem `docs/quyen-gia-von.md`).
   - **CHƯA kiểm `crm.quote.cost.read` (lộ giá vốn/lợi nhuận)**:
     - **Dashboard Tổng quan (`GET /v1/dashboard` & `dashboard-page.tsx`)**: Bất kỳ user nào có `crm.read` đều xem được KPI `Lợi nhuận gộp`, `Biên lợi nhuận` và cột `Lợi nhuận` trong bảng `Top khách hàng` và `Top sản phẩm`.
     - **Báo cáo Doanh thu & Lợi nhuận (`GET /v1/reports/sales` & `reports-page.tsx`)**: Chỉ kiểm `crm.report.read`, không kiểm `crm.quote.cost.read`, hiển thị đầy đủ `Giá vốn thực tế`, `Lợi nhuận gộp`, `Biên` cho mọi người có quyền xem báo cáo.
     - **Chi tiết đơn bán (`GET /v1/orders/:id` & `order-detail.tsx`)**: `SalesOrderService.get` trả về trường `actualCost` trên từng dòng đơn & đợt giao mà không kiểm `canViewQuoteCost`; UI (`order-detail.tsx:369, 931`) hiển thị cột `Giá vốn thực tế` cho mọi user có `crm.read`.
     - **Ước tính trên Cơ hội (`EstimatePanel` & `OpportunityService`)**: Trường `estimateCostValue` (`Giá vốn dự kiến`) và `Lợi nhuận dự kiến` hiển thị cho mọi user `crm.read` và sửa được bằng `crm.opportunity.write`, khác với `latestBusinessPlan` vốn được ẩn theo `crm.quote.cost.read`.
     - **Danh mục mặt hàng Kho (`GET /v1/catalog/materials` — `QuoteService.catalogMaterials`)**: Luôn trả trường `avgCost` (`Giá vốn bình quân`) cho mọi user `crm.read`; được hiển thị trong `MaterialPickerDialog` (khi chọn hàng cho Hợp đồng/Đơn bán), `MaterialPicker` (khi chọn hàng cho Báo giá — phụ thuộc cấu hình cột), và `AddPriceItemsDialog` (Bảng giá).
2. **Dữ liệu tài chính, hạn mức & sổ công nợ khách hàng**:
   - `creditLimit`, `paymentTermDays`, tổng dư nợ, nợ quá hạn, lịch sử phiếu thu, điều chỉnh công nợ hiển thị cho mọi người có `crm.read` (trong phạm vi dữ liệu) tại `CustomerDetail`, `ReceivablesPage`, `CustomerLedger`, `OrderReceivablePanel`. Chưa có quyền riêng như `crm.receivable.read`.
   - Ngược lại, nút xem chi tiết chứng từ bên Tài chính (`FinanceVoucherDialog`) được bảo vệ tốt qua cờ `canViewFinanceVouchers` từ `GET /v1/status` và API Tài chính tự kiểm 403.
3. **Tài liệu nội bộ (`audience = 'internal'` vs `'customer'`)**:
   - Tài liệu trên khách hàng/cơ hội/báo giá có phân loại đối tượng xem (`internal` / `customer`), nhưng `GET /v1/documents` và `GET /v1/documents/:id/download` chỉ kiểm `crm.read` + phạm vi dữ liệu; chưa có quyền phân biệt ai được xem tài liệu nội bộ nhạy cảm.
4. **Dữ liệu Cài đặt thương mại (Bảng giá, Chính sách chiết khấu, Khuyến mãi, Quy tắc duyệt)**:
   - Giao diện ẩn tab `#settings` khi không có `crm.manage`, nhưng tại backend các endpoint `GET /v1/price-lists`, `GET /v1/price-lists/:id`, `GET /v1/discount-policies`, `GET /v1/promotions/catalog`, `GET /v1/quote-approval/settings`, `GET /v1/quote-approval/business-plan-settings`, `GET /v1/sales-settings`, `GET /v1/receivable-settings`, `GET /v1/warranty/settings` chỉ qua guard `crm.read`. Mọi user `crm.read` gọi trực tiếp API đều đọc được bảng giá, chính sách chiết khấu và ngưỡng duyệt biên lợi nhuận/chiết khấu.
5. **Dữ liệu không có trong CRM**:
   - Không lưu bảng lương, CCCD/hồ sơ nhân sự hay công văn mật trong `crm_schema`. Dữ liệu lịch sử/audit nằm dưới dạng `Dòng thời gian` khách hàng, `Lịch sử duyệt` báo giá/PAKD và `Lịch sử thay đổi` phiên bản (`crm.read`).

---

#### 4. Đối chiếu `TENANT_PERMISSION_ACTIONS` hiện tại & Đề xuất bổ sung/tách quyền

Hiện tại `packages/contracts/identity/src/lib/tenant-authorization.ts` (dòng 535–560) định nghĩa **14 key** cho phân hệ Kinh doanh (`group: 'Kinh doanh'`). Dưới đây là bảng đối chiếu toàn bộ quyền hiện có và các key đề xuất bổ sung/tách chi tiết theo chuẩn `crm.<đối_tượng>.<động_từ>`:

| Key (hiện có hoặc đề xuất) | Group | Label tiếng Việt | Trạng thái | Ghi chú ánh xạ UI & API |
|---|---|---|---|---|
| `crm.read` | Kinh doanh | Xem CRM trong phạm vi dữ liệu của mình | Đã có | Guard toàn cục `CrmAccessGuard`; mở 11 màn hình chính (`#customers`, `#leads`, `#activities`, `#overview`, `#tasks`, `#opportunities`, `#quotes`, `#contracts`, `#orders`, `#receivables`, `#warranty`). Nên giữ làm quyền nền tảng, nhưng cần chặn bớt các API `GET` nhạy cảm (giá vốn, cài đặt, báo giá/công nợ chi tiết) |
| `crm.read.all` | Kinh doanh | Xem toàn bộ dữ liệu CRM | Đã có | Dùng trong `CrmDataScopeService` để mở phạm vi toàn tenant. **Cần tách khẩn cấp** khỏi logic duyệt (`CreditLimitService`, `ReceivableAdjustmentService`, `SalesOrderService` huỷ/đóng đơn) — hiện `crmSeesEverything` đang biến quyền chỉ-đọc này thành quyền duyệt tài chính & quản lý đơn |
| `crm.opportunity.write` | Kinh doanh | Quản lý khách hàng, lead, cơ hội và hoạt động của mình | Đã có | `POST/PATCH /customers`, `/profile`, `/contacts`, `POST/PATCH /leads`, `/convert`, `POST/PATCH /opportunities`, `/stage`, `/skip`, `/assignee`, `/activities`, `/tender`, `/tender/partners`, `/tender/plan/submit`, `/tender/result`, `/opportunities/:id/promotions` |
| `crm.customer.credit.write` | Kinh doanh | Thiết lập hạn mức tín dụng và thời hạn thanh toán khách hàng | Đề xuất tách chi tiết | Tách từ `crm.opportunity.write` đối với trường `creditLimit` và `paymentTermDays` trên `POST/PATCH /v1/customers` và `CustomerFormDialog` để nhân viên sale không tự nâng hạn mức nợ khách hàng |
| `crm.opportunity.stage.manage` | Kinh doanh | Điều phối người phụ trách và bỏ qua giai đoạn cơ hội | Đề xuất tách chi tiết | Tách phần ghi đè của `crm.manage` trong `OpportunityService.updateStageAssignee` & `skipStage` (`PATCH .../stage-plan/:stageId/assignee`, `POST .../skip`) |
| `crm.tender.approve` | Kinh doanh | Duyệt phương án dự thầu | Đề xuất tách chi tiết | Tách khỏi `crm.quote.approve` tại `POST /v1/opportunities/:id/tender/plan/approve\|reject` (`TenderPanel` & `TenderService`) |
| `crm.quote.write` | Kinh doanh | Lập báo giá | Đã có | `POST /quotes`, `PATCH/POST/DELETE .../versions/:versionNo*`, `PUT .../business-plan`, `submit`, `send`, `accept`, `decline`, `revise`, `followers`, `links`. Từ 2026-12-15 không còn kéo theo `crm.quote.cost.read` (lập báo giá không gồm xem giá vốn); lập, sửa PAKD cần thêm quyền xem giá vốn |
| `crm.quote.approve` | Kinh doanh | Duyệt báo giá | Đã có | `POST /quotes/:id/versions/:versionNo/approve\|reject`, `POST .../business-plan/approve\|reject`. Nên tách việc duyệt phương án thầu sang `crm.tender.approve` |
| `crm.quote.delete` | Kinh doanh | Xoá báo giá | Đề xuất tách chi tiết | Tách khỏi `crm.quote.write` / `crm.manage` cho `DELETE /v1/quotes/:id` (`QuoteService.remove` và `canDeleteQuote` trên `QuoteEditor`) |
| `crm.quote.export` | Kinh doanh | Xuất file báo giá (PDF, Word) | Đề xuất mới | Kiểm soát hiển thị nút `Xuất` (`ExportMenu` — `PDF / In`, `Word (.docx)`) trên `QuoteEditor` và trình xem báo giá |
| `crm.quote.cost.read` | Kinh doanh | Xem giá vốn và lợi nhuận của báo giá, phương án kinh doanh | Đã có | Đã kiểm ở `QuoteService.get/compare`, `BusinessPlanService.detail`, `OpportunityService.get` (`latestBusinessPlan`). **Cần bổ sung kiểm tra** quyền này cho: `SalesDashboardService` (profit/margin), `SalesReportService.sales` (`costAmount`, `profit`), `SalesOrderService.get` (`actualCost`), `Opportunity.estimateCostValue`, và `GET /v1/catalog/materials` (`avgCost`) |
| `crm.order.write` | Kinh doanh | Lập và xác nhận đơn bán | Đã có | `POST/PATCH /orders`, `/info-note`, `/confirm`, `/deliveries`, `/request-issue`, `/request-issue-all`, `/cancel` (khi chưa xuất kho), và `POST /quotes/:id/convert` |
| `crm.order.cancel.returned` | Kinh doanh | Huỷ đơn đã xuất kho và yêu cầu nhập trả | Đề xuất tách chi tiết | Thay thế kiểm tra `crm.order.write && crmSeesEverything` ở `POST /v1/orders/:id/cancel` (đã có hàng xuất) và `POST /v1/orders/:id/deliveries/:deliveryId/request-return` |
| `crm.order.close` | Kinh doanh | Đóng hoàn tất đơn bán bằng tay | Đề xuất tách chi tiết | Thay thế kiểm tra `crm.order.write && crmSeesEverything` ở `POST /v1/orders/:id/close` |
| `crm.order.credit.approve` | Kinh doanh | Duyệt vượt hạn mức công nợ đơn bán | Đề xuất mới | Thay thế `crmSeesEverything` trong `CreditLimitService.canDecideOrderCreditDirect` & `POST /v1/orders/:id/credit-approval/:decision` và màn `TasksPage` / `ReceivablesPage` / `OrderReceivablePanel` |
| `crm.contract.write` | Kinh doanh | Quản lý hợp đồng | Đã có | `POST/PATCH /contracts`, `PUT .../payment-terms`, `POST .../confirm\|cancel\|complete\|liquidate`, `POST .../payment-terms/:termId/trigger`. Nên xem xét kiểm kèm khi chạy `POST /quotes/:id/convert` (hoặc tách `crm.quote.convert`) |
| `crm.contract.approve` | Kinh doanh | Xác nhận, thanh lý và huỷ hợp đồng | Đề xuất tách chi tiết | Tuỳ chọn tách bước pháp lý (`confirm`, `liquidate`, `cancel`) khỏi bước soạn thảo hợp đồng Nháp (`crm.contract.write`) |
| `crm.receivable.read` | Kinh doanh | Xem sổ công nợ và phiếu thu khách hàng | Đề xuất mới | Hiện màn `#receivables` & `GET /v1/receivables/*`, `GET /v1/receipts/*`, `GET /v1/receivable-adjustments/*` chỉ kiểm `crm.read`; nên tách riêng nếu không muốn mọi nhân viên sale xem sổ công nợ |
| `crm.receivable.write` | Kinh doanh | Thu tiền và điều chỉnh công nợ | Đã có | `POST/GET /receipts`, `resend`, `cancel`, `POST /receivables/credits/:entryId/apply`, `POST /receivable-adjustments`, và `triggerPaymentTerm` ở backend |
| `crm.receivable.adjustment.approve` | Kinh doanh | Duyệt và huỷ điều chỉnh công nợ | Đề xuất mới | Thay thế `crmSeesEverything` trong `ReceivableAdjustmentService.isAdjustmentApprover`, `POST /v1/receivable-adjustments/:id/approve` và quyền manager trong `cancel` |
| `crm.warranty.write` | Kinh doanh | Xử lý bảo hành và đổi trả | Đã có | `POST /warranty/cases`, `reject`, `receive`, `inspect`, `resolve`, `sync-documents`, `close` |
| `crm.warranty.resolve` | Kinh doanh | Chốt hướng xử lý đổi hàng và giảm trừ công nợ bảo hành | Đề xuất tách chi tiết | Tách bước `POST /v1/warranty/cases/:id/lines/:lineId/resolve` & `close` (sinh chứng từ Kho & điều chỉnh giảm công nợ) khỏi khâu tiếp nhận/kiểm định ban đầu |
| `crm.report.read` | Kinh doanh | Xem báo cáo CRM | Đã có | Guard UI tab `#reports` và `ReportsController` (`GET /v1/reports/*`) |
| `crm.report.export` | Kinh doanh | Xuất Excel báo cáo CRM | Đề xuất mới | Kiểm soát nút `Xuất Excel` trên 5 tab của `ReportsPage` (hiện ai có `crm.report.read` đều xuất được toàn bộ bảng) |
| `crm.document.write` | Kinh doanh | Tải lên, khoá và đổi đối tượng xem tài liệu CRM | Đã có | `POST/PATCH /documents`, `/versions`, `/lock`, `/unlock` (chính mình), `/audience`, `POST /document-folders`, `POST/DELETE /quotes/:id/document-references` |
| `crm.document.internal.read` | Kinh doanh | Xem và tải tài liệu nội bộ CRM | Đề xuất mới | Phân quyền xem/tải các tài liệu có `audience = 'internal'` trên `GET /v1/documents` & `GET /v1/documents/:id/download` (hiện mọi `crm.read` đều tải được) |
| `crm.document.delete` | Kinh doanh | Xoá tài liệu CRM | Đã có | `DELETE /v1/documents/:id` |
| `crm.pricing.read` | Kinh doanh | Xem bảng giá, chính sách chiết khấu và khuyến mãi | Đề xuất mới | Khoá các API `GET /v1/price-lists*`, `GET /v1/discount-policies*`, `GET /v1/promotions/catalog*`, `GET /v1/pricing/settings` (hiện đang mở cho mọi `crm.read`) |
| `crm.manage` | Kinh doanh | Quản trị bán hàng: bảng giá, chính sách, nhóm khách hàng, hạn mức và cấu hình | Đã có | Guard cho toàn bộ tab `#settings/*` và các endpoint ghi cấu hình (`settings`, `customer-groups`, `customer-kinds`, `pipelines`, `document-types`, `price-lists`, `pricing/*`, `discount-policies`, `promotions/catalog`, `quote-templates`, `quote-types`, `quote-code-settings`, `quote-line-picker-settings`, `custom-fields`, `sales-organizations`, `approval-bindings`, `quote-approval/*`, `sales-settings`, `receivable-settings`, `warranty/settings`), mở khoá hộ tài liệu người khác. Nên tách bước duyệt hạn mức/điều chỉnh công nợ ra khỏi quyền cấu hình hệ thống này |

---

<a id="permission-audit-correspondence"></a>

### 10. Văn thư (`correspondence` · prefix `correspondence.*` · route `/modules/correspondence`)

#### 1. Menu, màn hình & tab

Ứng dụng Next.js (`apps/correspondence-web/src/app/page.tsx`) chỉ có một route gốc `/` (qua gateway `/modules/correspondence`), hiển thị `<CorrespondenceScreen />` (`packages/features/correspondence/src/lib/correspondence-screen.tsx`) và điều hướng bằng hash (`useHashView`, `CORRESPONDENCE_VIEWS`). Guard API (`apps/correspondence-api/src/app/correspondence-access.guard.ts`) chặn toàn bộ endpoint (trừ `/health`) bằng quyền tối thiểu `correspondence.read` và trả về cờ `capabilities` qua `GET /api/correspondence/v1/status` (có tính thêm cơ chế `effective()` trong `CorrespondenceCore`: người nằm trong `settings.clerkUserIds` tự được bật thêm `canRegister`, `canCreateOutgoing`, `canPublish`, `canArchive`, `canReadAll` lúc chạy).

| Menu / Route | Màn hình / Tab | Mô tả chức năng | Quyền / Capability hiện kiểm soát |
|---|---|---|---|
| Nhóm `Văn thư` · `/modules/correspondence#overview` | `OverviewView` (`overview-view.tsx`) | Bảng điều khiển tổng quan: 6 thẻ đếm nhanh (`Cần tôi xử lý`, `Công văn đến đang xử lý`, `Công văn đi đang xử lý`, `Đang trình duyệt`, `Quá hạn`, `Đã lưu trữ`), sơ đồ đếm theo bước (`Công văn đến theo bước`, `Công văn đi theo bước`), bảng `Cần xử lý gấp` (6 công văn hạn gần nhất). | UI: mọi người vào được phân hệ.<br>API: `GET /v1/overview` chỉ kiểm `correspondence.read` (lọc theo `canViewLetter`). |
| Nhóm `Văn thư` · `/modules/correspondence#mine` | `LetterListView` (`box="mine"`) | Danh sách công văn đang chờ chính người xem thao tác ở bước hiện tại (`awaitingMe`), có badge đếm trên sidebar. | UI: mọi người vào được phân hệ.<br>API: `GET /v1/letters?box=mine` (`correspondence.read`, lọc `canViewLetter` + `awaitsViewer`). |
| Nhóm `Văn thư` · `/modules/correspondence#tracking` | `TrackingView` (`tracking-view.tsx`) + tab lọc `Quá hạn` / `Sắp đến hạn (3 ngày)` / `Tất cả có hạn` | Theo dõi công văn còn mở có hạn xử lý (sắp xếp quá hạn lên đầu), xem người đang xử lý và đôn đốc. | UI: ẩn menu nếu `!canTrack` (`capabilities.canRegister \|\| capabilities.canReadReports \|\| capabilities.isTenantAdmin`).<br>API: `GET /v1/letters?box=tracking` **chỉ kiểm `correspondence.read`**, chưa chặn riêng theo `canTrack` ở backend. |
| Nhóm `Sổ công văn` · `/modules/correspondence#incoming` | `LetterListView` (`box="incoming"`) + chip lọc bước (`Tất cả`, `Văn thư tiếp nhận`, `Phòng ban xử lý`, `Đang trình duyệt`, `Chờ hoàn tất`, `Đã lưu trữ`, `Chờ duyệt huỷ`, `Đã huỷ`) | Danh sách công văn đến, lọc theo kỳ/khoảng ngày, loại văn bản, sổ đăng ký, tìm kiếm nhanh và xuất sổ đăng ký Excel. | UI: mọi người vào được phân hệ.<br>API: `GET /v1/letters?box=incoming` (`correspondence.read`, lọc theo `canViewLetter`). |
| Nhóm `Sổ công văn` · `/modules/correspondence#outgoing` | `LetterListView` (`box="outgoing"`) + chip lọc bước (`Tất cả`, `Đang soạn thảo`, `Văn thư kiểm tra`, `Đang trình duyệt`, `Chờ ban hành`, `Đã lưu trữ`, `Chờ duyệt huỷ`, `Đã huỷ`) | Danh sách công văn đi, lọc theo kỳ/khoảng ngày, loại văn bản, sổ đăng ký, tìm kiếm nhanh và xuất sổ đăng ký Excel. | UI: mọi người vào được phân hệ.<br>API: `GET /v1/letters?box=outgoing` (`correspondence.read`, lọc theo `canViewLetter`). |
| Nhóm `Sổ công văn` · `/modules/correspondence#archive` | `ArchiveView` (`archive-view.tsx`) | Cây lưu trữ hồ sơ (`Năm › Công văn đến / Công văn đi › Hồ sơ › Tệp`), tìm kiếm, lọc `Chỉ hồ sơ đã lưu trữ`, xem trước và tải tệp. | UI: mọi người vào được phân hệ.<br>API: `GET /v1/archive-tree` chỉ kiểm `correspondence.read` (lọc theo `canViewLetter`, bỏ công văn đã huỷ). |
| Nhóm `Sổ công văn` · `/modules/correspondence#reports` | `ReportView` (`report-view.tsx`) gồm 3 tab:<br>- `Thống kê`<br>- `Sổ công văn đến` (`LedgerView`)<br>- `Sổ công văn đi` (`LedgerView`) | - Tab `Thống kê`: tổng hợp năm (tổng đến/đi/hoàn tất/đang mở/trễ hạn, biểu đồ 12 tháng, bảng theo loại văn bản, bảng theo phòng ban).<br>- Tab `Sổ công văn đến` / `Sổ công văn đi`: bảng sổ theo dõi công văn theo năm, lọc tháng, thu phóng kiểu Excel, xuất Excel. | UI: hiện menu Báo cáo khi `canLedger` (`canRegister \|\| canReadReports \|\| canPublish \|\| canArchive \|\| isTenantAdmin`). Tab `Thống kê` chỉ hiện khi `canReadReports \|\| isTenantAdmin`.<br>API:<br>- `GET /v1/reports`: kiểm `canReadReports \|\| isTenantAdmin` (`correspondence.report.read`).<br>- `GET /v1/ledger`: kiểm gộp `canReadReports \|\| canRegister \|\| canPublish \|\| canArchive \|\| isTenantAdmin`. |
| Nút bánh răng `Cấu hình` · `/modules/correspondence#settings` | `ConfigView` (`config-view.tsx`) gồm 4 tab:<br>- `Quy trình duyệt` (`WorkflowManager`)<br>- `Danh mục` (`CatalogManager`)<br>- `Sổ và đánh số` (`SettingsView` + `RegisterManager`)<br>- `Sơ đồ tổ chức` (`OrganizationView`) | Thiết lập quy trình duyệt (đến/đi), quản lý danh mục (`Loại văn bản`, `Độ khẩn`, `Độ mật`), cài đặt sổ văn thư (người làm văn thư, ký hiệu cơ quan/đơn vị, tiền tố hồ sơ, hạn mặc định, ủy quyền duyệt, cách giao phòng ban), sổ đăng ký cấp số và xem sơ đồ tổ chức (chỉ đọc). | UI: chỉ hiện nút bánh răng và màn hình khi `canConfigure \|\| isTenantAdmin`.<br>API:<br>- Đọc `GET /v1/config` và `GET /v1/directory`: **chỉ kiểm `correspondence.read`**.<br>- Ghi (`PUT /v1/settings`, `POST/PUT/DELETE` cho `catalog`, `workflows`, `registers`): kiểm `canConfigure \|\| isTenantAdmin` (`correspondence.config`). |
| Ngăn trượt phải (Overlay) · `/modules/correspondence#letters/<id>` | `LetterDrawer` (`letter-drawer.tsx`) + các dialog (`EditLetterDialog`, `OutgoingDialog`, `RemindDialog`, `FilePreview`) | Chi tiết công văn: thanh tiến trình `FlowStepper`, hộp thao tác theo bước `LetterActionPanel`, bút phê, thông tin chung, `AssignmentsSection` (phòng ban xử lý), `StepsSection` (ý kiến duyệt), `CommentsSection` (trao đổi + `@mention`), `AttachmentsSection` (tệp), `Lịch sử xử lý`. | UI: mở từ dòng bảng hoặc deep-link thông báo.<br>API: `GET /v1/letters/:id` kiểm `correspondence.read` + `canViewLetter` (404 nếu không có quyền xem). Nút thao tác ẩn/hiện theo `letter.actions` từ backend. |

---

#### 2. Các nút bấm & hành động nghiệp vụ (Buttons / Actions)

#### 2.1. Thanh tiêu đề chính & Danh sách công văn (`CorrespondenceScreen`, `LetterListView`, `TrackingView`)
- **Nút `Soạn công văn đi`** (`OutgoingDialog` tại `correspondence-screen.tsx`) → `POST /v1/outgoing`:
  - UI ẩn/hiện theo `capabilities.canCreateOutgoing`; API kiểm `actor.canCreateOutgoing || actor.isTenantAdmin` (quyền `correspondence.outgoing.create` hoặc người nằm trong `clerkUserIds`).
  - *Lưu ý*: Khi soạn, người dùng chọn được bất kỳ `authorUnitId` nào trong toàn bộ sơ đồ tổ chức (`directory.units`), không bị giới hạn chỉ phòng ban của mình.
- **Nút `Tiếp nhận công văn đến`** (`IntakeDialog`) → `POST /v1/letters`:
  - UI ẩn/hiện theo `capabilities.canRegister`; API kiểm `actor.canRegister || actor.isTenantAdmin` (quyền `correspondence.letter.register` hoặc `clerkUserIds`).
  - Nếu chọn `Thư riêng` (`personal: true`) kèm `addressedUserId`, API chuyển thẳng sang giai đoạn `closing` với `closerIds = [addressedUserId]` và bỏ qua quy trình duyệt.
- **Nút `+` thêm nhanh mục danh mục** (`CatalogField` trong `IntakeDialog`, `OutgoingDialog`, `DispatchForm`) → `POST /v1/catalog/quick`:
  - UI ẩn/hiện theo `canQuickAdd = canConfigure || canRegister || isTenantAdmin`.
  - API kiểm `actor.canConfigure || actor.isTenantAdmin || actor.canRegister` (chưa tách quyền riêng; ai có quyền tiếp nhận `register` cũng thêm được loại văn bản, độ khẩn, độ mật mới).
- **Nút `Xuất sổ đăng ký`** (`LetterListView`, gọi `downloadRegister` xuất `.xlsx` ở client):
  - **Không kiểm tra capability/permission nào** (chỉ cần thấy danh sách công văn đến/đi là bấm xuất được tệp Excel Nghị định 30). Chưa có endpoint/action xuất riêng.
- **Nút `Đôn đốc`** trên bảng `TrackingView` và trên header `LetterDrawer` → mở `RemindDialog` → `POST /v1/letters/:id/remind`:
  - Trong `TrackingView`: UI kiểm `canTrack` (`canRegister || canReadReports || isTenantAdmin`).
  - Trong `LetterDrawer`: UI kiểm `letter.actions.remind`, API kiểm `open && stage !== 'received' && (canTrack || isTenantAdmin || waitsOnCurrentStep(viewer, letter))`. Chưa có action riêng cho việc đôn đốc (đang dùng ghép `register` / `report.read` hoặc vai trò người đang chờ bước).

#### 2.2. Kho lưu trữ & Báo cáo (`ArchiveView`, `ReportView`, `LedgerView`)
- **Nút `Mở công văn`** trong `ArchiveView`: điều hướng tới `#letters/<id>` (`correspondence.read`).
- **Nút `Xem` (tên tệp / icon mắt)** và **Nút `Tải xuống`** trong `ArchiveView`, `AttachmentsSection`, `FilePreview` → `GET /v1/letters/:id/attachments/:attachmentId/download?mode=preview|download`:
  - Không có quyền tải/xem tệp riêng; API chỉ kiểm `correspondence.read` + `canViewLetter` (kể cả tệp của công văn mật nếu người xem thấy được công văn đó).
- **Nút `Xuất Excel`** trong `LedgerView` (gọi `downloadLedger` ở client):
  - Không có quyền xuất riêng; chỉ cần vào được tab `Sổ công văn đến` / `Sổ công văn đi` (`canReadReports || canRegister || canPublish || canArchive || isTenantAdmin`).
- **Nút thu phóng (`Thu nhỏ`, `Phóng to`, `Vừa khung`, `100%`)** trong `LedgerView`: thao tác giao diện thuần client.

#### 2.3. Ngăn chi tiết công văn (`LetterDrawer`, `LetterActionPanel`, `AssignmentsSection`, `AttachmentsSection`, `CommentsSection`)
- **Nút `Soạn trả lời`** (`LetterDrawer` → `OutgoingDialog`) → `POST /v1/outgoing`:
  - UI/API kiểm `actions.reply` (`incoming && canCreateOutgoing && stage !== 'cancelled'`).
- **Nút `Sửa thông tin`** (`LetterDrawer` → `EditLetterDialog`) → `PATCH /v1/letters/:id`:
  - UI/API kiểm `actions.edit` (`open && (canRegister || (stage === 'drafting' && actsAsAuthor))`).
  - *Lưu ý*: Chưa tách quyền sửa riêng; người có `correspondence.letter.register` sửa được mọi công văn đang mở (kể cả công văn đi ở bước kiểm tra/trình duyệt/chờ ban hành).
- **Nút `Phân loại và chuyển bước` / `Giao phòng ban xử lý` / `Chuyển "<bước>"`** (`DispatchForm`) → `POST /v1/letters/:id/dispatch`:
  - UI/API kiểm `actions.dispatch` (`incoming && stage === 'received' && canRegister`).
- **Nút `Gửi "<bước>"` / `Gửi phòng ban xử lý`** (`SendToClerkForm`) → `POST /v1/letters/:id/send-to-clerk`:
  - UI/API kiểm `actions.sendToClerk` (`!incoming && stage === 'drafting' && (actsAsAuthor || canRegister)`).
- **Nút `Đạt, chuyển "<bước>"`** (`SubmitForm`) → `POST /v1/letters/:id/submit`:
  - UI/API kiểm `actions.submit` (`actsOnCheck`: nếu bước `check` trong quy trình có gán người riêng `ownActors` thì chỉ người được giao hoặc `isTenantAdmin`; mặc định kiểm `canRegister`).
- **Nút `Duyệt` / `Duyệt (x/y)` / `Giao phòng ban xử lý` / `Gửi bút phê`** (`ApproveForm` kèm Popconfirm) → `POST /v1/letters/:id/approve`:
  - UI/API kiểm `actions.approve` (`stage === 'reviewing' && actsOnActiveStep`: người được giao bước duyệt đó, người được ủy quyền hợp lệ theo ngày trong `settings.delegations`, hoặc `isTenantAdmin`). Không kiểm action phân quyền tĩnh ở bước này mà kiểm theo danh sách người được giao trên bước (`assigneeUserIds`).
- **Nút `Phân công`** (chọn người xử lý cho phòng ban trong `AssignmentsSection`) → `POST /v1/letters/:id/assignments/:assignmentId/handler`:
  - UI/API kiểm `assignment.canAssignHandler` (`stage === 'processing' && status === 'pending' && role !== 'info'` và người thao tác là `canRegister`, trưởng đơn vị `headUnitIds.has(unitId)`, hoặc nhân sự thuộc phòng đó khi phòng chưa có người xử lý). Chưa có action phân quyền riêng cho trưởng đơn vị/phân công.
- **Nút `Gửi kết quả`** (phòng ban phản hồi trong `AssignmentsSection`) → `POST /v1/letters/:id/assignments/:assignmentId/respond`:
  - UI/API kiểm `assignment.canRespond` (`canRegister`, trưởng đơn vị `headUnitIds.has(unitId)`, người được phân công `handlerUserId`, hoặc nhân sự trong phòng khi chưa chỉ định `handlerUserId`).
- **Nút `Hoàn tất, lưu trữ` / `Hoàn tất` / `Đã nhận` (thư riêng)** (`CompleteForm`) → `POST /v1/letters/:id/complete`:
  - UI/API kiểm `actions.complete` (`incoming && stage === 'closing' && closesLetter`). Nếu quy trình có `endActor` thì chỉ người thuộc `endActor` (hoặc `isTenantAdmin`); nếu là thư riêng thì chỉ `addressedUserId` (hoặc `isTenantAdmin`); nếu không cấu hình `endActor` thì kiểm `canArchive` (`correspondence.letter.archive`).
- **Nút `Đánh số, ban hành`** (`PublishForm`) → `POST /v1/letters/:id/publish`:
  - UI/API kiểm `actions.publish` (`!incoming && stage === 'publishing' && closesLetter`). Nếu không có `endActor` thì kiểm `canPublish` (`correspondence.letter.publish`). Cho phép chọn sổ cấp số, người ký, chức vụ, số bản, phòng ban nhận nội bộ.
- **Nút `Cập nhật tình trạng gửi`** (`ArchivedPanel`) → `POST /v1/letters/:id/delivery`:
  - UI/API kiểm `actions.updateDelivery` (`!incoming && stage === 'archived' && canPublish`).
- **Nút `Không đạt, trả lại` / `Trả lại` / `Trả lại văn thư` / `Trả văn thư (việc chung)`** (`ReturnControl` → `ReasonDialog`) → `POST /v1/letters/:id/return`:
  - UI/API kiểm `actions.returnTargets.length > 0` (theo bước đang xử lý: người duyệt bước đang chạy, văn thư kiểm tra, phòng ban xử lý nếu không phải `canRegister`, hoặc người làm ô cuối `closesLetter`).
- **Nút `Huỷ công văn`** (`CancelButton` → `ReasonDialog`) → `POST /v1/letters/:id/cancel`:
  - UI/API kiểm `actions.cancel` (`open && (canRegister || (stage === 'drafting' && authorUserId === userId))`). Chưa tách quyền hủy công văn riêng khỏi `register`.
- **Nút `Đề nghị huỷ công văn`** (`RevokeRequestButton` trong `ArchivedPanel`) → `POST /v1/letters/:id/revoke`:
  - UI/API kiểm `actions.requestRevoke` (`stage === 'archived' && (isTenantAdmin || (incoming ? canArchive : canPublish))`). Chưa tách quyền riêng cho đề nghị thu hồi/sửa đổi văn bản đã ban hành/lưu trữ.
- **Nút `Đồng ý huỷ` / `Không huỷ`** (`RevokingPanel`) → `POST /v1/letters/:id/revoke/decision`:
  - UI/API kiểm `actions.decideRevoke` (`stage === 'revoking' && (revokeApproverIds.includes(userId) || isTenantAdmin)`).
- **Nút `Rút đề nghị`** (`RevokingPanel`) → `POST /v1/letters/:id/revoke/withdraw`:
  - UI/API kiểm `actions.withdrawRevoke` (`stage === 'revoking' && (revokeRequestedBy === userId || clerkOfDirection)`).
- **Nút `Xoá công văn`** (`CancelledPanel`) → `DELETE /v1/letters/:id`:
  - UI/API kiểm `actions.remove` (`stage === 'cancelled' && (isTenantAdmin || canRegister || canPublish || canArchive)`). Chưa tách quyền xóa riêng: bất kỳ ai giữ 1 trong 3 quyền `register` / `publish` / `archive` đều xóa mềm công văn đã hủy và đẩy tệp sang Thùng rác của Hệ dùng chung.
- **Tệp đính kèm (`AttachmentsSection`, `AssignmentsSection`)**:
  - **Nút tải tệp mới** (`Tải bản quét công văn đến`, `Tải dự thảo`, `Tải bản ban hành đã ký`, `Tải tài liệu kèm theo`, `Tải tệp kết quả`) → `POST /v1/letters/:id/attachments` + `POST .../complete`: kiểm `actions.attachKinds` (theo vai trò ở bước hiện tại: `canRegister`, `canRespondFor`, `actsAsAuthor`, `actsOnCheck`, `closesLetter`, `actsOnActiveStep`).
  - **Nút `Phiên bản mới`** (`VersionButton`) → `POST /v1/letters/:id/attachments/:attachmentId/versions`: kiểm `file.canVersion` (tương tự `attachKinds` + `canRespondFor` với tệp kết quả).
  - **Nút gỡ tệp** (icon thùng rác) → `DELETE /v1/letters/:id/attachments/:attachmentId`: kiểm `file.canDelete` (`open && (uploadedBy === userId || canRegister)` và đúng giai đoạn của loại tệp).
  - Không có action quyền riêng cho quản lý tệp văn thư.
- **Nút `Gửi` trao đổi** (`CommentsSection`) → `POST /v1/letters/:id/comments`:
  - UI/API kiểm `actions.comment` (`letter.stage !== 'cancelled'`, áp dụng cho mọi người xem được công văn). Hỗ trợ `@mention` tối đa 20 người.

#### 2.4. Màn hình Cấu hình (`ConfigView`, `SettingsView`)
Mọi thao tác ghi dưới đây đều chỉ hiển thị khi `canConfigure || isTenantAdmin` và API kiểm `requireConfigure` (`correspondence.config` hoặc `tenant-admin`):
- **Cài đặt sổ văn thư** (`SettingsView`): thêm/bỏ `Người làm văn thư` (`clerkUserIds`, tối đa 10 người), thêm/bỏ `Ký hiệu đơn vị` (`unitCodes`), thêm/bỏ `Ủy quyền duyệt` (`delegations`, tối đa 50 mục), sửa ký hiệu cơ quan, tiền tố hồ sơ, hạn mặc định, cách giao phòng ban + nút `Lưu cấu hình` → `PUT /v1/settings`.
- **Sổ đăng ký** (`RegisterManager` / `RegisterDialog`): nút `Thêm sổ` (`POST /v1/registers`), nút `Sửa` (`PUT /v1/registers/:id`), nút xóa icon thùng rác (`DELETE /v1/registers/:id`).
- **Danh mục** (`CatalogManager` / `CatalogDialog`): nút `Thêm` (`POST /v1/catalog`), nút `Sửa` (`PUT /v1/catalog/:id`), nút xóa icon thùng rác (`DELETE /v1/catalog/:id`).
- **Quy trình duyệt** (`WorkflowManager` / `WorkflowDialog`): nút `Thêm quy trình` (`POST /v1/workflows`), nút `Sửa` (`PUT /v1/workflows/:id`), nút xóa icon thùng rác (`DELETE /v1/workflows/:id`), cùng các nút chỉnh sửa bước (`Lên`, `Xuống`, `Bỏ bước`, thêm 3 loại bước `Phòng ban xử lý`, `Văn thư kiểm tra`, `Lãnh đạo duyệt / chỉ đạo`).
- *Lưu ý*: Chưa tách quyền chi tiết giữa quản lý danh mục/quy trình/sổ và cấu hình ủy quyền duyệt (`delegations`) hay chỉ định `clerkUserIds` (vốn cấp quyền vận hành văn thư ngầm ở runtime).

---

#### 3. Dữ liệu hiển thị & phạm vi nhạy cảm (Displayed Data & Scopes)

#### 3.1. Bảng dữ liệu, Dashboard, Báo cáo & Phạm vi hiển thị (`canViewLetter` & `visibilityClause`)
Tất cả danh sách công văn, tổng quan, sổ theo dõi, báo cáo và cây lưu trữ đều đi qua bộ lọc `visibilityClause` (SQL trong `postgres-correspondence-store.ts`) và `canViewLetter` (`domain/letter-rules.ts`). Phạm vi dữ liệu hiện chia theo 3 mức:
1. **Phạm vi liên quan (cá nhân + phòng ban trực tiếp)** — mặc định với người chỉ có `correspondence.read`:
   - Cá nhân: là người tiếp nhận (`receivedBy`), người soạn (`authorUserId`), người nhận đích danh (`addressedUserId`), người làm ô cuối (`closerIds`), người có thẩm quyền duyệt hủy (`revokeApproverIds`), người được giao hoặc đã thực hiện một bước (`steps.assigneeUserIds`, `steps.actedBy`), người được phân công/đã gửi kết quả (`assignments.handlerUserId`, `assignments.submittedBy`), hoặc **người được nhắc tên (`@mention`) trong trao đổi**.
   - Phòng ban: thành viên thuộc đơn vị trực tiếp (`memberUnits` — không tính đơn vị cha) của phòng soạn thảo (`authorUnitId`) hoặc phòng ban được giao xử lý/nhận để biết (`assignments.unitId`).
   - *Điểm lưu ý*: Trong `OverviewView`, `ReportView`, `LedgerView`, nếu người dùng có `correspondence.report.read` nhưng **không có** `correspondence.letter.read-all` và `correspondence.letter.confidential`, các con số thống kê (`overview`, `reports`) và dòng trong `ledger` chỉ phản ánh các công văn *họ nhìn thấy được*, không có chỉ báo trên UI rằng số liệu bị giới hạn phạm vi (khác với số liệu toàn tenant).
2. **Phạm vi toàn tenant (công văn thường, trừ công văn mật)** — người có `correspondence.letter.read-all` (hoặc được suy ra từ `register`, `publish`, `archive`, `confidential`, `manage`, hoặc nằm trong `settings.clerkUserIds`):
   - Xem toàn bộ công văn đến, công văn đi, báo cáo, sổ theo dõi, kho lưu trữ của toàn tenant đối với các công văn có `confidentiality.restricted = false`.
3. **Phạm vi toàn tenant bao gồm công văn mật** — người có `correspondence.letter.confidential` (hoặc `correspondence.manage` / `tenant-admin`):
   - Xem thêm các công văn có độ mật gắn cờ `restricted = true` (kể cả thông tin niêm phong `sealed`, tệp đính kèm, bút phê, lịch sử).

#### 3.2. Dữ liệu nhạy cảm & các vùng chưa có quyền che/lọc riêng
1. **Công văn mật (`restricted = true`) qua cơ chế `@mention` và `clerkUserIds`**:
   - Hàm `involves()` (`letter-rules.ts`) cho phép người được `@mention` trong `comments` xem toàn bộ công văn — kể cả công văn mật (`restricted = true`) — và tải mọi tệp đính kèm của công văn đó mà **không cần** `correspondence.letter.confidential`. Bất kỳ ai đang xem được công văn mật đều có thể `@mention` người bất kỳ trong toàn tenant (`directory.people`) để cấp quyền đọc công văn mật đó (hiện chưa có quyền kiểm soát ai được quyền chia sẻ/nhắc tên trên công văn mật).
   - Người được thêm vào `settings.clerkUserIds` tự động nhận `canReadAll` (không nhận `canReadConfidential`), nhưng lại sửa được thông tin công văn thường đang mở hoặc xóa công văn đã hủy.
2. **Nhật ký xử lý công văn (`history` trong `LetterDrawer`) & Ý kiến các bước duyệt (`StepsSection`) & Bút phê (`directive`)**:
   - Hiển thị toàn bộ lịch sử hành động (`action`, `summary`, `note`, `actorName`, `at`), nội dung bút phê chỉ đạo và lý do trả lại/hủy công văn cho **bất kỳ ai xem được công văn đó** (`canViewLetter`). Không có quyền riêng để ẩn/lọc nhật ký thao tác hay ghi chú nội bộ giữa văn thư và lãnh đạo.
3. **Dữ liệu cấu hình hệ thống & Ủy quyền duyệt (`GET /v1/config`)**:
   - API `GET /v1/config` **không kiểm `correspondence.config`** (chỉ cần `correspondence.read`). Do đó mọi nhân viên vào được Văn thư đều gọi API đọc được toàn bộ `settings` (bao gồm danh sách `clerkUserIds`, toàn bộ lịch sử/khoảng ngày `delegations` ủy quyền ký duyệt của lãnh đạo kèm ghi chú), toàn bộ `workflows` và `registers` (kể cả tên sổ mật, số thứ tự đã cấp trong năm `issuedThisYear`).
4. **Sơ đồ tổ chức & Danh sách lãnh đạo (`GET /v1/directory`)**:
   - Chỉ cần `correspondence.read`: trả về toàn bộ cây đơn vị, thành viên, chức danh, trưởng đơn vị, toàn bộ danh sách người dùng active của tenant (`people`) và danh sách lãnh đạo có quyền `correspondence.letter.direct` (`leaders`). Chưa tách quyền đọc danh bạ/lãnh đạo.
5. **Thư riêng gửi đích danh (`personal = true`)**:
   - Người tiếp nhận (`receivedBy`) vẫn thuộc `involves()`, và bất kỳ ai có `correspondence.letter.read-all` (hoặc `confidential` nếu gắn độ mật) vẫn thấy bản ghi siêu dữ liệu của thư riêng trong danh sách/tổng quan (`canViewLetter` không loại trừ `personal`). Không có cơ chế ẩn siêu dữ liệu thư riêng khỏi người khác ngoài người nhận đích danh (`addressedUserId`) và người vào sổ.

---

#### 4. Đối chiếu `TENANT_PERMISSION_ACTIONS` hiện tại & Đề xuất bổ sung/tách quyền

Đối chiếu 11 key hiện có trong `packages/contracts/identity/src/lib/tenant-authorization.ts` với thực tế UI/API của phân hệ Văn thư và đề xuất bổ sung/tách quyền theo chuẩn `correspondence.<đối_tượng>.<động_từ>`:

| Key (hiện có hoặc đề xuất) | Group | Label tiếng Việt | Trạng thái | Ghi chú ánh xạ UI & API |
|---|---|---|---|---|
| `correspondence.read` | Văn thư | Xem công văn mình liên quan (được giao, được trình, phòng mình) | Đã có | Guard `CorrespondenceAccessGuard` đòi cho mọi route. Kiểm soát `#overview`, `#mine`, `#incoming`, `#outgoing`, `#archive`, `#letters/<id>`, `GET /v1/status`, `/config`, `/directory`, `/overview`, `/archive-tree`, `/letters*`, `/linkable/*`, `/attachments/:id/download`. |
| `correspondence.letter.read-all` | Văn thư | Xem mọi công văn (trừ công văn mật) | Đã có | Ánh xạ `canReadAll`. Mở rộng `visibilityClause` / `canViewLetter` sang toàn tenant cho văn bản không mật. |
| `correspondence.letter.confidential` | Văn thư | Xem công văn mật | Đã có | Ánh xạ `canReadConfidential`. Mở rộng `visibilityClause` / `canViewLetter` cho văn bản có độ mật `restricted = true`. |
| `correspondence.letter.register` | Văn thư | Văn thư: tiếp nhận công văn đến, giao phòng ban, kiểm tra và trình duyệt công văn đi | Đã có | Ánh xạ `canRegister`. Hiện đang gộp quá rộng: tiếp nhận (`POST /v1/letters`), giao phòng (`dispatch`), kiểm tra (`submit`), sửa (`PATCH`), hủy (`cancel`), xóa (`DELETE`), đôn đốc (`remind`), xem sổ (`ledger`), thêm nhanh danh mục (`/catalog/quick`), phân công/gửi kết quả thay phòng ban, gỡ tệp người khác. |
| `correspondence.outgoing.create` | Văn thư | Soạn công văn đi gửi văn thư | Đã có | Ánh xạ `canCreateOutgoing`. Nút `Soạn công văn đi`, `Soạn trả lời`, `POST /v1/outgoing`. |
| `correspondence.letter.direct` | Văn thư | Lãnh đạo: được chọn để xem xét, duyệt công văn | Đã có | Ánh xạ `canDirect` (cấp đích danh, không kế thừa từ `manage` hay `tenant-admin`). Dùng truy vấn `store.leaders()` cho `directory.leaders` và ứng viên bước duyệt `pool: 'leaders'`. |
| `correspondence.letter.publish` | Văn thư | Đánh số, ban hành công văn đi và theo dõi gửi | Đã có | Ánh xạ `canPublish`. Nút `Đánh số, ban hành` (`POST /v1/letters/:id/publish`), `Cập nhật tình trạng gửi` (`POST /v1/letters/:id/delivery`), cùng kéo theo quyền xem sổ theo dõi và đề nghị hủy/xóa công văn đi. |
| `correspondence.letter.archive` | Văn thư | Hoàn tất và lưu trữ công văn đến | Đã có | Ánh xạ `canArchive`. Nút `Hoàn tất, lưu trữ` (`POST /v1/letters/:id/complete`), cùng kéo theo quyền xem sổ theo dõi và đề nghị hủy/xóa công văn đến. |
| `correspondence.report.read` | Văn thư | Xem báo cáo văn thư | Đã có | Ánh xạ `canReadReports`. Tab `Thống kê` (`GET /v1/reports`), tab `Sổ công văn đến/đi` (`GET /v1/ledger`), và đang dùng chung cho quyền mở tab `Theo dõi đôn đốc`. |
| `correspondence.config` | Văn thư | Cấu hình văn thư: danh mục, quy trình duyệt, người duyệt, sổ và đánh số | Đã có | Ánh xạ `canConfigure`. Màn hình `Cấu hình` và toàn bộ endpoint ghi `PUT /v1/settings`, `/v1/catalog*`, `/v1/workflows*`, `/v1/registers*`. |
| `correspondence.manage` | Văn thư | Quản trị văn thư: toàn quyền nghiệp vụ và cấu hình | Đã có | Bao hàm mọi action trừ `correspondence.letter.direct` trong `TENANT_ACTION_IMPLIES`. |
| `correspondence.letter.update` | Văn thư | Sửa thông tin công văn đang xử lý (ngoài bản nháp cá nhân) | Đề xuất tách chi tiết | Tách khỏi `correspondence.letter.register` cho nút `Sửa thông tin` (`EditLetterDialog`, `PATCH /v1/letters/:id`) khi công văn đã qua bước đầu hoặc không phải do mình soạn. |
| `correspondence.letter.cancel` | Văn thư | Hủy công văn đang trong quá trình xử lý | Đề xuất tách chi tiết | Tách khỏi `correspondence.letter.register` cho nút `Huỷ công văn` (`CancelButton`, `POST /v1/letters/:id/cancel`) đối với công văn đang mở (trừ bản nháp `drafting` do chính người soạn tự hủy). |
| `correspondence.letter.revoke` | Văn thư | Đề nghị thu hồi, sửa đổi công văn đã ban hành hoặc hoàn tất | Đề xuất tách chi tiết | Tách khỏi `correspondence.letter.publish` / `correspondence.letter.archive` cho nút `Đề nghị huỷ công văn` (`POST /v1/letters/:id/revoke`) và `Rút đề nghị` (`POST /v1/letters/:id/revoke/withdraw`). |
| `correspondence.letter.delete` | Văn thư | Xóa công văn đã hủy khỏi hệ thống | Đề xuất tách chi tiết | Hiện cho phép bất kỳ ai giữ `register`, `publish` hoặc `archive` xóa mềm (`DELETE /v1/letters/:id` và đẩy tệp sang Thùng rác). Cần tách riêng và không tự suy ra từ quyền nghiệp vụ thường (tương tự `workspace.document.delete`). |
| `correspondence.letter.remind` | Văn thư | Theo dõi tiến độ và đôn đốc xử lý công văn | Đề xuất mới | Phục vụ menu `Theo dõi đôn đốc` (`TrackingView`) và nút `Đôn đốc` (`POST /v1/letters/:id/remind`) cho bộ phận tổng hợp/văn thư mà không cần cấp nhầm quyền tiếp nhận (`register`) hay quyền xem báo cáo (`report.read`). |
| `correspondence.ledger.export` | Văn thư | Xuất sổ đăng ký và sổ theo dõi công văn ra Excel | **Đã triển khai** | Kiểm tra riêng khi yêu cầu dữ liệu để xuất Excel. Giữ phạm vi xem sổ và từng công văn. |
| `correspondence.catalog.quick-add` | Văn thư | Thêm nhanh mục danh mục khi nhập công văn | Đề xuất tách chi tiết | Hiện nút `+` (`CatalogField`, `POST /v1/catalog/quick`) gộp vào `correspondence.letter.register`. Tách riêng giúp tránh người nhập liệu làm phình danh mục loại văn bản/độ khẩn/độ mật dùng chung. |
| `correspondence.delegation.manage` | Văn thư | Quản lý ủy quyền duyệt công văn | Đề xuất tách chi tiết | Tách phần `Ủy quyền duyệt` (`settings.delegations` trong `SettingsView` / `PUT /v1/settings`) khỏi `correspondence.config` hoặc `clerkUserIds`, vì thay đổi người duyệt thay lãnh đạo có rủi ro nghiệp vụ cao. |
| `correspondence.letter.mention-confidential` | Văn thư | Nhắc tên và chia sẻ quyền xem công văn mật | Đề xuất mới | Hiện mọi người xem được công văn mật có thể `@mention` người bất kỳ trong `CommentsSection` (`POST /v1/letters/:id/comments`) để mở quyền đọc công văn mật đó cho người không có `correspondence.letter.confidential`. |
