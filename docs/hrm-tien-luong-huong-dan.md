# Tiền lương trong HRM: hướng dẫn cho quản trị và người dùng

Cập nhật 10/12/2026. Áp dụng cho bản HRM có migration `0100`–`0104`. Tài liệu kỹ thuật liên quan:
[danh mục quyền HRM](HRM-RBAC-actions.md), [quyết định nhân sự](hrm-fix-plan/HRM_PERSONNEL_DECISIONS.md).

Nguyên tắc: **quản trị cấu hình một lần, kế toán thao tác đơn giản hằng tháng, nhân viên tự xem phần của mình.**

## 1. Mục Tiền lương gồm gì

Menu **QUẢN LÝ → Tiền lương** (`/payroll`). Mỗi tab chỉ hiện khi người dùng có quyền tương ứng (bảng quyền ở mục 5).

| Tab | Dùng để |
|---|---|
| Bảng lương | Lập bảng lương tháng, kiểm tra, nhập phát sinh, tính, gửi duyệt, duyệt, chốt, phát hành phiếu, chi trả, điều chỉnh sau chốt |
| Mức lương nhân viên | Danh sách mức lương đang áp dụng; bấm một người mở **hồ sơ lương** của người đó |
| Chính sách lương | Khoản lương, chính sách, áp dụng cho ai, nhóm nhân viên, xem thử |
| Tạm ứng | Giải ngân và thu hồi tạm ứng |
| Thiết lập | Ngạch bậc lương, công tác phí, hệ số tăng ca, duyệt và tách nhiệm vụ, công thức nâng cao (thu gọn) |

**Hồ sơ lương nhân viên** gom mọi thứ về lương của một người ở một chỗ. Mở ở tab Mức lương nhân viên hoặc tab "Lương"
trong hồ sơ nhân viên. Gồm:

- **Mức lương**: mức đang áp dụng theo ngày và lịch sử thay đổi.
- **Bảng lương theo tháng**: công hưởng lương, tổng thu nhập, khấu trừ, thực lĩnh, trạng thái; bấm một tháng xem từng khoản.
- **Thưởng và phát sinh theo tháng**: bảng tháng × khoản (%KPI, số tiền thực tế) theo chính sách đang áp dụng; người có
  quyền nhập sửa trực tiếp từng ô. Khoản điều chỉnh tay trong bảng lương hiện kèm, chỉ xem.
- **Chính sách lương đang áp dụng**: các khoản của tháng chọn, cách tính và lấy từ chính sách nào.

## 2. Cấu hình một lần

Làm theo thứ tự. Mọi thay đổi có ngày hiệu lực; kỳ lương đã chốt không bị ảnh hưởng.

### 2.1. Khoản lương và chính sách (tab Chính sách lương)

1. **Tạo nhanh từ mẫu** để có sẵn: lương theo công, phụ cấp ăn trưa theo ngày công, chuyên cần, tăng ca, bảo hiểm bắt
   buộc 10,5% có trần, thuế TNCN lũy tiến. Sửa lại số liệu cho đúng doanh nghiệp.
2. **Chính sách** là một tập dòng "khoản + cách tính + thông số". Cách tính chọn sẵn, chỉ nhập số:

   | Cách tính | Ý nghĩa |
   |---|---|
   | Lương theo hồ sơ lương | Mức lương trong hồ sơ, theo công hưởng lương hoặc cả tháng |
   | Cố định theo tháng | Số tiền cố định, có thể chia theo công |
   | Theo ngày công / Theo giờ | Đơn giá × công hoặc giờ hưởng lương |
   | Theo tỷ lệ | % của lương hoặc của một khoản khác |
   | Theo chấm công (có điều kiện) | Đạt mọi điều kiện (đi muộn, nghỉ không lương, công tối thiểu) thì hưởng, ví dụ chuyên cần |
   | Theo KPI | Số tiền × %KPI nhập mỗi tháng; thiếu %KPI thì báo lỗi, không tự lấy 100% |
   | Nhập số tiền thực tế | Thưởng, phát sinh nhập mỗi tháng; có thể đặt bắt buộc |
   | Tăng ca theo hệ số đã duyệt | Đơn giá giờ × giờ tăng ca đã nhân hệ số |
   | Bảo hiểm bắt buộc, Thuế TNCN lũy tiến | Khoản khấu trừ theo tháng |
   | Không áp dụng | Bỏ một khoản cho đối tượng cụ thể |

   Cờ chịu thuế, đóng bảo hiểm, làm tròn nằm trong mục "Nâng cao" (thu gọn). Công tác phí, thu hồi tạm ứng, điều chỉnh
   tay và thực lĩnh do hệ thống tự thêm.
3. **Áp dụng cho ai**: chọn đối tượng (Toàn công ty, Nhóm nhân viên, Phòng ban, Chức vụ, Nhân viên), chọn chính sách,
   nhập ngày từ, ngày đến.
4. **Thứ tự ưu tiên**, xét từng khoản cho từng ngày: **Nhân viên → Chức vụ → Phòng ban → Nhóm nhân viên → Toàn công ty**.
   Mỗi khoản lấy ở mức cụ thể nhất có khai khoản đó; mức trên chỉ ghi đè những khoản nó khai. Phòng ban không có phân
   công thì lấy của phòng ban cha gần nhất.
5. **Ngoại lệ một người**: chọn đối tượng "Nhân viên", chỉ khai những khoản khác với chính sách chung.
6. **Xem thử**: chọn nhân viên và tháng để xem khoản nào áp dụng, lấy từ đâu, trước khi tính thật.

Nhân viên không có chính sách hiệu lực hoặc thiếu hồ sơ lương sẽ bị báo ở bước Kiểm tra, hệ thống không tự đoán.

### 2.2. Mức lương nhân viên (tab Mức lương nhân viên)

- Bấm một người → **Thay đổi lương**: nhập mức mới và ngày áp dụng. Lương có lịch sử riêng, độc lập với quyết định.
- Đổi lương giữa tháng được chia kỳ: ví dụ đổi từ 16/12 thì 01–15/12 tính mức cũ, 16–31/12 tính mức mới.
- Huỷ được lần thay đổi mới nhất (bắt buộc lý do), không huỷ được nếu đã dùng trong kỳ lương đã chốt.

### 2.3. Quyết định nhân sự có hoặc không đổi lương

Ở **Nhân sự → Quyết định nhân sự**: chọn loại, nhân viên, chức vụ và phòng ban mới, ngày hiệu lực, rồi chọn
**giữ nguyên lương** (mặc định) hoặc **đổi lương** và nhập mức mới. Quyết định đổi lương tạo một mốc trong lịch sử lương
từ ngày áp dụng lương mới. Quyết định không tạo hay sửa hợp đồng; quyết định hết hạn không tự khôi phục chức vụ cũ.

### 2.4. Thiết lập (tab Thiết lập)

- **Ngạch bậc lương**: khung lương để chọn nhanh khi đổi lương. Người chỉ có quyền xem lương thấy mục này ở chế độ xem.
- **Công tác phí**, **Hệ số tăng ca**: theo mốc hiệu lực.
- **Duyệt và tách nhiệm vụ**:
  - *Bắt buộc duyệt trước khi chốt*: bảng lương phải gửi duyệt và được duyệt mới chốt được. Tắt thì chốt ngay sau khi tính.
  - *Người duyệt khác người tính*; *Người chốt khác người tính*; *Người phát hành và chi trả khác người chốt*.
- **Nâng cao**: công thức tự gõ và tham số riêng, chỉ dùng cho tenant chưa chuyển sang chính sách lương.

## 3. Hằng tháng (kế toán lương)

Ở tab **Bảng lương**:

1. **Lập bảng lương tháng**: chọn tháng có bảng công đã khoá.
2. **Kiểm tra**: danh sách lỗi và cảnh báo trước khi tính (kỳ công chưa khoá, thiếu hồ sơ lương hoặc chính sách, thiếu
   %KPI, đổi lương giữa kỳ, vào hoặc nghỉ việc giữa kỳ, thiếu tài khoản ngân hàng, quyết định chờ áp dụng...). Sửa hết lỗi
   mới tính được.
3. **Nhập phát sinh**: %KPI, thưởng, số tiền thực tế theo khoản; nhập trong bảng của kỳ hoặc từng người trong hồ sơ lương
   (mục Thưởng và phát sinh theo tháng). Nhập được cả trước khi lập bảng lương. Sửa số nhập thì lần tính chưa chốt của
   tháng phải tính lại.
4. **Tính lương**: hệ thống lấy công từ bảng công đã khoá và nghỉ đã duyệt, không nhập tay công. Bấm một người để xem diễn
   giải từng khoản.
5. **Gửi duyệt** → **Duyệt** hoặc **Từ chối** (bắt buộc lý do; bị từ chối thì sửa và tính lại).
6. **Chốt**: kết quả, dữ liệu đầu vào và chính sách đã dùng được lưu lại; đổi lương hay chính sách sau này không làm đổi
   bảng lương đã chốt. Tháng đã chốt khoá số nhập phát sinh.
7. **Phát hành phiếu lương**: nhân viên nhận thông báo và xem phiếu.
8. **Chi trả**: xuất dữ liệu thanh toán, ghi nhận đã chi trả.

**Điều chỉnh sau chốt**: không mở khoá bản đã chốt. Người có quyền mở **lần điều chỉnh** (bắt buộc lý do, có nhật ký),
sửa số nhập, điều chỉnh tay hoặc sửa công (bảng công được mở lại cho lần điều chỉnh), rồi đi đủ tính → duyệt → chốt.
Chốt xong, nhân viên có chênh lệch nhận **phiếu điều chỉnh** chỉ ghi phần tăng hoặc giảm; chi trả phần chênh lệch. Tăng
lương hồi tố cho tháng đã chốt nhập dạng điều chỉnh tay trong lần điều chỉnh.

## 4. Nhân viên tự xem

Ở **CÁ NHÂN → Hồ sơ và lương** (`/profile`) và ứng dụng di động:

- **Lộ trình thăng tiến**: quá trình công tác (quyết định đã áp dụng, chức vụ, đơn vị, hợp đồng theo thời gian).
- **Mức lương**: mức hiện hành, thay đổi sắp tới, lịch sử (quyền `hrm.self.salary`).
- **Phiếu lương**: từng phiếu đã phát hành, nhóm Thu nhập, Khấu trừ, Thực lĩnh, mỗi dòng có diễn giải ngắn. Phiếu điều
  chỉnh có nhãn "Phiếu điều chỉnh", nằm ngay sau phiếu gốc, ghi phần tăng giảm và thực lĩnh sau điều chỉnh. In hoặc lưu
  PDF bằng nút "In / Lưu PDF". Phiếu không có công thức nội bộ, số tài khoản chỉ hiện 4 số cuối.

## 5. Quyền

Nguồn: `packages/contracts/identity/src/lib/tenant-authorization.ts`. Cấu hình ở **Cấu hình → Quyền và vai trò** (cần `hrm.manage`).

| Quyền | Cho phép | Ghi chú |
|---|---|---|
| `hrm.self.salary` | Xem mức lương và lịch sử lương của mình | Có trong bộ quyền nhân viên |
| `hrm.self.payslip` | Xem phiếu lương của mình | Có trong bộ quyền nhân viên |
| `hrm.career.read` | Xem quá trình công tác mọi nhân viên | Người có `hrm.employee.read` hoặc `hrm.appointment.read` tự có |
| `hrm.career.read.unit` | Xem quá trình công tác nhân viên thuộc cấp | |
| `hrm.appointment.read` / `.read.unit` | Xem quyết định nhân sự toàn công ty / thuộc cấp | |
| `hrm.appointment.manage` | Lập, sửa, huỷ quyết định | |
| `hrm.appointment.approve` | Duyệt và áp dụng quyết định | Đổi lương trong quyết định cần thêm quyền xem lương |
| `hrm.salary.read` | Xem mức lương nhân viên và ngạch bậc (Thiết lập, chế độ xem) | Kéo theo `hrm.salary.read.unit` |
| `hrm.salary.read.unit` | Xem mức lương nhân viên thuộc cấp | Không cấp mặc định cho trưởng bộ phận |
| `hrm.salary.manage` | Đổi, huỷ mức lương; quản lý ngạch bậc | Kéo theo quyền xem lương |
| `hrm.payroll.policy.read` | Xem chính sách, khoản lương, phạm vi áp dụng | |
| `hrm.payroll.policy.manage` | Tạo, sửa chính sách, khoản lương, nhóm, phạm vi áp dụng | Kéo theo `.policy.read` |
| `hrm.payroll.read` | Xem bảng lương toàn công ty | Mọi quyền `hrm.payroll.*` thao tác bảng lương kéo theo quyền này |
| `hrm.payroll.read.unit` | Xem bảng lương đã chốt của nhân viên thuộc cấp | Không thấy số tài khoản |
| `hrm.payroll.period.manage` | Tạo, sửa, xoá kỳ lương trống | |
| `hrm.payroll.input` | Nhập %KPI, thưởng, số tiền thực tế theo tháng | Tách khỏi `adjust` |
| `hrm.payroll.calculate` | Tạo lần tính và tính lương | |
| `hrm.payroll.adjust` | Điều chỉnh tay thu nhập, khấu trừ | |
| `hrm.payroll.submit` | Gửi duyệt bảng lương | |
| `hrm.payroll.approve` | Duyệt hoặc từ chối bảng lương | Tách nhiệm vụ cấu hình được |
| `hrm.payroll.finalize` | Chốt lương, thu hồi tạm ứng | |
| `hrm.payroll.reopen` | Mở lần điều chỉnh cho bảng lương đã chốt | Bắt buộc lý do, có nhật ký |
| `hrm.payroll.run.cancel` | Huỷ lần tính lương | |
| `hrm.payroll.publish` | Phát hành phiếu lương | |
| `hrm.payroll.pay` | Ghi nhận chi trả | |
| `hrm.payroll.export` | Xuất dữ liệu thanh toán, đối soát | |
| `hrm.payroll.configure` | Thiết lập (công tác phí, hệ số tăng ca, tách nhiệm vụ, công thức nâng cao) | Kéo theo `.policy.read`, không kéo theo xem bảng lương |
| `hrm.advance.read` / `hrm.advance.disburse` | Xem / giải ngân và thu hồi tạm ứng | |
| `hrm.audit.read` | Xem lịch sử thay đổi | |

**Gợi ý vai trò** (đã có sẵn trong vai trò mẫu HRM):

| Vai trò | Quyền lương chính |
|---|---|
| HRM - Nhân viên | `hrm.self.salary`, `hrm.self.payslip` |
| HRM - Trưởng bộ phận | Quyết định và quá trình công tác thuộc cấp; thêm `hrm.salary.read.unit`, `hrm.payroll.read.unit` nếu muốn cho xem lương thuộc cấp |
| HRM - Nhân sự (hồ sơ) | `hrm.appointment.read`, `.manage` |
| HRM - Trưởng phòng nhân sự | `hrm.appointment.approve`, `hrm.salary.read` |
| HRM - C&B (người tính lương) | `hrm.salary.manage`, `hrm.payroll.configure`, `.policy.manage`, `.input`, `.calculate`, `.adjust`, `.submit` |
| HRM - Người chốt lương | `hrm.payroll.approve`, `.finalize`, `.publish`, `.reopen` |
| HRM - Kế toán chi trả | `hrm.payroll.export`, `.pay`, `hrm.advance.read`, `.disburse` |
| HRM - Quản trị HRM | `hrm.manage` (toàn quyền) |

Người tính và người duyệt, chốt nên là hai người khác nhau; bật các công tắc ở Thiết lập → Duyệt và tách nhiệm vụ.

## 6. Lưu ý

- **Số liệu thuế và bảo hiểm trong mẫu chỉ để tham khảo.** Tỷ lệ đóng, trần, mức giảm trừ gia cảnh và biểu thuế phải kiểm
  theo văn bản pháp luật hiện hành trước khi dùng, và cập nhật bằng phiên bản chính sách mới khi luật thay đổi.
- **Hồ sơ lương loại NET** ở chế độ chính sách được tính như lương gộp (Gross); hệ thống chỉ cảnh báo ở bước Kiểm tra,
  không tự quy đổi NET sang Gross.
- **Tenant chưa có phân công chính sách nào** vẫn tính bằng công thức lương cũ (Thiết lập → Nâng cao), hành vi không đổi.
  Chỉ khi có phân công chính sách đầu tiên thì kỳ lương mới chuyển sang tính theo chính sách.
- Công chỉ lấy từ bảng công đã khoá; nghỉ có lương không cộng thêm vào công hưởng lương (không tính trùng). Đi muộn, về sớm
  không tự trừ tiền theo số lần; chỉ dùng làm điều kiện của khoản "Theo chấm công" nếu chính sách khai.
- Migration HRM: `0100` mốc ngày của quyết định; `0101` huỷ hồ sơ lương và nguồn quyết định; `0102` chính sách lương;
  `0103` nối bảng công và số nhập theo tháng; `0104` gửi duyệt, duyệt, điều chỉnh sau chốt. Không sửa các file này sau
  khi đã merge; thay đổi tiếp bằng migration mới.
