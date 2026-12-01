# Thiết kế lại nghiệp vụ Phép năm và Đơn từ (chỉ trong module HRM)

Phạm vi: chỉ code, migration và giao diện của module HRM. Không sửa Core (`core_schema`, `packages/platform/*`, `apps/web`) và module khác
(procedure-engine, workspace, notifications...). HRM chỉ gọi Procedure Engine qua cổng đã có.

## 1. Phép năm: chỉ MỘT cấu hình

- Mỗi tenant có **đúng một** lý do nghỉ được đánh dấu là phép năm (`leave_types.is_annual = true`, chỉ một dòng, có chỉ mục duy nhất).
- **Chính sách phép năm** là một biểu mẫu duy nhất (không danh sách lịch, không phiên bản trên giao diện):
  - Căn cứ tính: ngày vào làm hoặc ngày ký HĐLĐ chính thức (`accrual_basis`).
  - Số ngày phép một năm (`annual_days`), cộng hằng tháng theo logic đã có (`+1/tháng`, mốc bắt đầu sau N tháng).
  - Cho ứng phép (`advance_allowed`).
  - Thâm niên: cứ đạt N năm thì cộng thêm M ngày (các mốc `leave_seniority_tiers`).
  - Chuyển phép sang năm sau: tối đa bao nhiêu ngày, hạn dùng (cột sẵn có của `leave_types`).
- Lưu xuống bảng cũ `leave_accrual_schedules` + tiers: sửa chính sách = tạo phiên bản mới có hiệu lực từ một tháng (hành vi cũ, ẩn khỏi giao diện).
  Lịch sử vẫn tra được qua audit.
- Các lý do nghỉ khác (nghỉ ốm, cưới, không lương...) **không có cấu hình phép năm** và **không trừ quỹ**.

## 2. Quỹ phép = danh sách hiện tại

Một bảng: mỗi nhân viên một dòng cho năm đang xem. Cột: mã, họ tên, đơn vị, được hưởng năm nay, chuyển từ năm trước, đã dùng, chờ duyệt,
còn lại. Lọc theo năm và tìm theo tên. Thao tác phụ: điều chỉnh (quyền quản lý) và xem lịch sử của một người. Không có quyết toán nghỉ việc,
không có các tab sổ giao dịch toàn tenant trên màn chính.

## 3. Đơn từ: LÝ DO là danh mục cấu hình, tách khỏi MÔ TẢ

Mỗi đơn có hai thông tin khác nhau, không được lẫn:

| | Lý do | Mô tả |
|---|---|---|
| Là gì | Chọn từ **danh mục cấu hình** của loại đơn | Văn bản **tự do** bổ sung chi tiết |
| Ai tạo | Quản trị cấu hình trước (Cấu hình, Lý do đơn từ / Lý do nghỉ) | Người làm đơn nhập |
| Có ý nghĩa nghiệp vụ | Có (có lương hay không lương, chọn cách duyệt riêng, thống kê) | Không, chỉ để giải thích |
| Bắt buộc | Luôn bắt buộc | Chỉ bắt buộc khi lý do được cấu hình "cần mô tả" (ví dụ lý do "Khác") |

- **Đơn nghỉ**: lý do chính là **Lý do nghỉ** (loại nghỉ, `leave_types`). Mỗi lý do có: tên, **có lương / không lương**, có trừ quỹ phép năm hay
  không (chỉ lý do phép năm trừ quỹ), cần chứng từ hay không, đang dùng hay ngừng.
  - Có lương: ngày nghỉ được tính là ngày công có lương trong bảng công. Không lương: không tính công, không bao giờ trừ quỹ phép.
- **Đơn làm thêm giờ, công tác, giải trình công, đổi ca**: lý do nằm ở danh mục `request_reasons` (kind `OVERTIME`, `BUSINESS_TRIP`,
  `ATTENDANCE_CORRECTION`, `SHIFT_CHANGE`; cố định 4 loại, không có "loại đơn" tự tạo). Mỗi lý do có: mã, tên, diễn giải (hướng dẫn cho
  người chọn), có lương / không lương (**chỉ áp dụng cho làm thêm giờ**: OT không lương không sinh tiền OT; loại khác luôn "có lương"),
  cần mô tả hay không, đang dùng hay ngừng.
- Lưu: `reason_id` + `reason_name` (bản chụp tên, đổi tên lý do không làm đổi đơn cũ); mô tả nằm ở cột `reason` cũ (API: `description`).
  Đơn cũ chưa có lý do: hiển thị mô tả cũ, lý do để trống.
- Làm thêm giờ tính hệ số theo chính sách OT (loại ngày/đêm do hệ thống suy ra), không có danh mục "loại OT".
- Quy tắc kiểm tra giữ lại: không chồng ngày giữa nghỉ, công tác, OT chờ duyệt hoặc đã duyệt; OT phải nằm ngoài ca; Chủ nhật chưa phân ca
  là ngày trống; kết quả quy trình được đồng bộ ngay khi thao tác.
- Tenant mới: quản trị bấm "Tạo lý do mặc định" (tenant HRM đã có được seed sẵn ở migration 0045).

## 4. Mỗi đơn có người duyệt, theo một trong hai cách

| Cách | Ý nghĩa | Người duyệt |
|---|---|---|
| **Duyệt trực tiếp**, nguồn **Quản lý trực tiếp** (mặc định) | Đơn đi thẳng lên quản lý trực tiếp của người làm đơn (suy ra từ sơ đồ tổ chức) | Quản lý trực tiếp (không cần quyền duyệt); người giữ chức danh dự phòng (nếu có); người có quyền duyệt trong phạm vi cấp dưới; người có `hrm.request.approve.all`, `hrm.manage` |
| **Duyệt trực tiếp**, nguồn **Chỉ định chức danh** | Đơn đi tới người đang giữ một chức danh do quản trị chọn | Người giữ chức danh được chỉ định (không cần quyền duyệt); người giữ chức danh dự phòng (nếu có); người có quyền như trên |
| **Theo quy trình** | Đơn khởi tạo một quy trình duyệt của Procedure Engine | Người do quy trình chỉ định theo từng bước |

- Với duyệt trực tiếp, **chức danh dự phòng là tuỳ chọn** ở cả hai nguồn (có thể để trống).
- Người được cấu hình duyệt (quản lý trực tiếp, chức danh chỉ định, chức danh dự phòng) được giao đơn nên duyệt được mà
  không cần `hrm.request.approve`. Quyền `hrm.request.approve` chỉ mở rộng cho cấp trên gián tiếp trong phạm vi cấp dưới.
- Lưu ở `request_procedure_bindings`: `mode` (DIRECT hoặc PROCEDURE), `direct_approver_source` (DIRECT_MANAGER hoặc POSITION),
  `approver_position_id` (bắt buộc khi POSITION, ràng buộc ở bảng), `fallback_position_id` (dự phòng).
- Chọn cách duyệt theo **loại đơn** (nghỉ, OT, công tác, đổi ca, giải trình công, ứng lương, đính chính hồ sơ) và có thể chọn **riêng cho từng lý do**
  của 5 loại đơn có danh mục (ví dụ lý do nghỉ không lương phải qua quy trình).
- Lưu trong bảng cũ `request_procedure_bindings` (kind + sub_type_code = mã lý do). Không có binding thì dùng Quản lý trực tiếp.
- Khi tạo đơn, giao diện cho người làm đơn biết trước: "Người duyệt: Quản lý trực tiếp (tên)", "Chức danh chỉ định (người giữ)" hoặc "Duyệt theo quy trình: tên quy trình".
- Không tự duyệt đơn của chính mình (trừ khi tenant bật ngoại lệ, mặc định tắt).

## 5. Gỡ bỏ so với bản gộp từ nhánh Hai và leave-annual-policy

- Gỡ "loại đơn tự tạo" (request_reason_categories), danh mục "Loại OT" và việc OT không hệ số. Giữ bảng `request_reasons` nhưng đổi thành danh mục lý do
  cố định 4 loại có `paid` và `requires_description`.
- Gỡ các màn "Cấu hình phép / Lý do nghỉ / Lịch cộng phép nhiều phiên bản" thay bằng một biểu mẫu chính sách phép năm và bảng lý do nghỉ.
- Giữ nguyên: quy tắc kiểm tra ở mục 3, đồng bộ kết quả quy trình, migration `0034-hrm-offboarding-event-envelope`,
  logic cộng phép tháng và thâm niên theo ngày, đơn nghỉ không giữ chỗ phép khi gửi (kiểm tra quỹ lúc duyệt).

## Tạo đơn hộ nhân viên (nghỉ phép, tăng ca, công tác)

- **Phạm vi loại đơn**: chỉ nghỉ phép (`leave`), tăng ca (`ot`) và công tác (`business_trip`). Các loại khác giữ quy tắc cũ.
- **Cấu hình là DANH SÁCH ĐƯỢC PHÉP** (từ 01/12/2026): chỉ người được cấu hình ở mục Cấu hình tạo đơn hộ mới tạo hộ được,
  đúng loại đơn và đúng nhóm nhân viên đã cấu hình. Một người tạo hộ được loại đơn K cho nhân viên X khi và chỉ khi (a) có
  quyền `hrm.request.create.behalf` VÀ (b) có ít nhất một dòng cấu hình đang bật áp cho mình với loại K (dòng chỉ định đúng
  tài khoản đó, hoặc dòng để trống người được tạo hộ = mọi người có quyền tạo hộ) và X nằm trong phạm vi của các dòng đó
  (hợp các dòng). Không còn phạm vi mặc định "cấp dưới": không có dòng nào áp thì 403 `HRM_PROXY_FORBIDDEN` ("Bạn chưa được
  cấu hình tạo đơn hộ. Liên hệ quản trị nhân sự để được thêm vào mục Cấu hình tạo đơn hộ."); thiếu quyền `behalf` thì 403 cùng
  mã với thông báo "Bạn không có quyền tạo đơn hộ nhân viên."; ngoài phạm vi thì 403 `HRM_PROXY_OUT_OF_SCOPE`.
- **Quyền**: `hrm.request.create.behalf` (điều kiện đủ điều kiện, cần thêm dòng cấu hình), `hrm.request.proxy.configure`
  (cấu hình). Ngoại lệ không cần cấu hình và không giới hạn phạm vi: `hrm.request.create.behalf.all` (cấp đích danh trong
  Phân quyền), `hrm.manage`, `tenant.manage`. `hrm.request.manage` (duyệt/quản lý đơn) KHÔNG còn mặc nhiên cho tạo hộ.
- **Phạm vi động** (bảng `hrm_schema.request_proxy_rules`, màn Thiết lập > Đơn từ & phê duyệt > Tạo đơn hộ): mỗi cấu hình
  áp cho mọi người có quyền (để trống người được tạo hộ) hoặc một tài khoản, theo loại đơn, với phạm vi `SUBORDINATES` (cấp
  dưới theo sơ đồ tổ chức), `SAME_UNIT`, `UNIT_LIST` (gồm đơn vị con), `EMPLOYEE_LIST` hoặc `ALL`. Nhiều cấu hình cùng áp
  thì lấy hợp.
- **Ghi dấu**: cột `submitted_by`, `created_on_behalf`, `on_behalf_reason`, `on_behalf_by_name` trên ba bảng đơn; nhật ký
  `REQUEST_CREATE_ON_BEHALF`; sự kiện `hrm.request.created-on-behalf` báo cho chủ đơn. Lý do tạo hộ bắt buộc (tối đa 500 ký tự).
- **Chốt chặn nghiệp vụ** chạy theo nhân viên được tạo hộ (kỳ công, chồng đơn, quỹ phép, ca, hạn mức tháng...), không theo người tạo.
- **Duyệt**: người tạo hộ không duyệt, từ chối hay huỷ hiệu lực đơn do chính mình tạo hộ (kể cả khi tenant cho tự duyệt);
  rút đơn không bị chặn.
- **API**: `GET /request-proxy/candidates?kind=&q=` (danh sách chọn; 403 khi chưa được cấu hình),
  `GET /request-proxy/capabilities` (trả `{ kinds: [...] }`: các loại đơn người dùng tạo hộ được, có phạm vi khác rỗng; không
  bao giờ 403; giao diện chỉ hiện nút "Tạo đơn hộ" khi `kinds` khác rỗng), `GET/POST/PUT/DELETE /request-proxy/rules` (cấu
  hình); route tạo đơn nhận thêm `employeeId` của nhân viên và `onBehalfReason`.

## Làm việc từ xa (ký hiệu ON trên bảng công)

- **Là loại đơn tuỳ chỉnh** (Cấu hình > Loại đơn, engine GENERIC, bảng `custom_requests`), không phải engine mới. Mã `REMOTE` "Làm việc từ xa"
  được migration `0094-hrm-remote-work-request-type` tạo sẵn cho tenant đã có (tenant mới được tạo khi đọc danh mục lần đầu): nhập thời gian
  "từ ... đến ..." y như đơn nghỉ phép (`RANGE_DATETIME`, form dùng `RequestTimeRange`), **không có dòng mô tả** ở màn chọn loại (`description = NULL`), trường bắt buộc "Địa điểm làm việc", lý do trong danh mục `request_reasons` (`kind = REMOTE`, cấu hình được),
  mô tả tự do như mọi đơn. Quản trị sửa tên, trường, lý do, bật/tắt, xoá được vì không phải loại hệ thống.
- **Cờ ON** là cột `request_reason_categories.is_remote` (`HrmRequestType.isRemote`), bật bằng công tắc "Hiển thị ký hiệu ON (làm việc từ xa) trên
  bảng công" ở hộp thoại loại đơn. Chỉ loại GENERIC có thời gian (`RANGE_DATETIME`, `DATE_RANGE`, `SINGLE_DATE`) bật được, không cho "Không có thời gian" (`NONE`) (ràng buộc ở DB, API và hộp thoại).
  Loại tuỳ chỉnh không bật cờ vẫn chỉ ghi nhận và duyệt, không đụng bảng công.
- **Người duyệt không hardcode**: cấu hình ở đường duyệt theo loại đơn tuỳ chỉnh với mã loại `REMOTE` (`sub_type_code`), duyệt trực tiếp hoặc qua
  quy trình, một hay nhiều người duyệt (ANY/ALL) như các đơn khác. **Tạo hộ**: đơn tuỳ chỉnh (kể cả REMOTE) chưa nằm trong `PROXY_KINDS` của cấu hình tạo hộ (chỉ nghỉ phép, tăng ca, công tác, giải trình công), nên chỉ người có `hrm.request.manage` tạo hộ được; mục Cấu hình tạo đơn hộ chưa áp cho loại này.
- **Chống trùng khi tạo đơn** (loại có cờ): không có hai đơn làm việc từ xa chồng khoảng giờ [từ, đến) cùng chờ duyệt hoặc đã duyệt (08:00-12:00 và 13:00-17:00 cùng ngày vẫn hợp lệ); không trùng ngày nghỉ phép
  hoặc công tác đang chờ hoặc đã duyệt (409, thông báo tiếng Việt). Chiều ngược lại (nghỉ phép, công tác tạo sau trùng ngày đơn remote) không bị chặn;
  khi đó nghỉ phép/công tác thắng ON ở báo cáo.
- **Bảng công**: `loadBoard` nạp cờ của loại cho đơn tuỳ chỉnh (`HrmDayRequest.remote`); ngày là ngày làm việc theo lịch (`kind = WORK`) có đơn remote **đã duyệt** chạm tới ngày đó và khoảng đơn **rơi vào giờ làm việc của ca** thì `HrmBoardDay.remote = true` kèm `remoteShare` (xem mục dưới). Các ngày đơn chạm tới là mọi ngày địa phương từ ngày của `from_at` đến ngày của `to_at` trừ 1 ms (đơn kết thúc đúng 00:00 không lan sang ngày sau). Đơn chờ duyệt hoặc từ chối chỉ hiện trong danh sách đơn của ngày. Ngày nghỉ tuần, lễ, chưa có lịch không đặt cờ; đơn nằm hoàn toàn ngoài giờ ca (ví dụ 18:00-20:00) hoặc chỉ trùng giờ nghỉ trưa không có phần remote nên không đặt cờ.
- **Phần ngày làm việc từ xa (`HrmBoardDay.remoteShare`)**: đơn remote là xin làm ở nhà trong khi ngày đó đã có ca làm việc, nên khoảng "từ ... đến ..." được đối chiếu với **ca của chính ngày đó** (giờ ca và giờ nghỉ trưa của lịch phân ca) giống cách đơn nghỉ phép tính số ngày (`computeRequestTime`/`leaveDayWeight`). Hàm thuần `remoteShareOf` (domain `timesheet-day`): phút làm việc của khoảng trong ca (đã trừ nghỉ trưa, hợp các đơn chồng nhau, không cộng trùng); phủ cả ca (>= ca - 1 phút) là **1**; đúng nửa ca (dung sai 5 phút, ví dụ 08:00-12:00 hoặc 13:00-17:00 của ca 08:00-17:00 nghỉ trưa 12:00-13:00) là **0.5**; phần khác quy về bội số 0.5 gần nhất (tối thiểu 0.5, tối đa 1); không có phút nào trong ca là **0** (không có phần remote). Hai đơn sáng + chiều cùng ngày cộng thành 1. Khác đơn nghỉ ở một điểm: "cả ngày" luôn là 1 dù ca ngắn (ca sáng thứ Bảy 4 giờ phủ trọn là 1, không phải 0.5) vì làm từ xa cả ca thì không còn phần làm tại văn phòng. Đơn không có giờ (loại nhập theo ngày, dữ liệu cũ) hoặc ngày không có thông tin ca tính cả ngày (1). `remote` boolean vẫn giữ để tương thích; có `remote` mà thiếu `remoteShare` thì coi như cả ngày.
- **Số ngày xem trước khi tạo đơn**: `GET /requests/time-preview?kind=remote` (cùng hàm `remoteShareOf`, `computeRemoteTime`) trả `totalDays` = tổng phần ngày làm việc từ xa của từng ngày làm việc trong khoảng (ngày nghỉ, lễ, chưa phân ca và phần ngoài ca chỉ là cảnh báo, không có lỗi chặn gửi đơn). Form đơn của loại có `isRemote` hiện "Số ngày làm việc từ xa: X ngày (Y giờ)", nên con số xem trước chính là số ngày bảng công sẽ ghi ON / ON/2.
- **Ô ngày ở báo cáo bảng chấm công** (`payrollDayCell`): ngày làm việc theo lịch có `remote` ghi `ON` khi `remoteShare >= 1` (hoặc thiếu), `ON/2` khi `remoteShare = 0.5`, kể cả khi có dữ liệu chấm công. Ưu tiên: công tác, nghỉ phép (kể cả nghỉ bù, ghi `P`), nghỉ không lương cùng ngày (kể cả nửa ngày) thắng ON và ON/2: nửa ngày remote cộng nửa ngày nghỉ phép/công tác cùng ngày giữ ký hiệu nghỉ/công tác (`P/2`, `CT/2`, `KL/2`), `ON/2` không hiện và ngày đó là "nửa nghỉ, nửa remote" nhưng bảng không tách (giới hạn). ON cả ngày **không cộng vào "Ngày công làm việc"**, nên **không tính cơm ca** (cơm ca = ngày công làm việc), chỉ cột "Làm Online" đếm. `ON/2`: nửa ngày còn lại làm tại văn phòng nên **cộng 0,5 vào "Ngày công làm việc" (và cơm ca) và "Văn phòng"**, cột "Làm Online" cộng 0,5. Công thức Excel: Làm Online = `COUNTIF(ON) + COUNTIF(ON/2)*0.5`; Ngày công làm việc và Văn phòng cộng thêm `COUNTIF(ON/2)*0.5`. `ON/2` rơi vào ngày có sức chứa thấp (thứ Bảy ca 4 giờ, sức chứa 0,5) chỉ trừ nửa phần chênh sức chứa (0,25) khỏi ngày công, như P/2 nhưng theo phần 0,5 mà ON/2 đóng góp.
- **Màn Bảng công (web)**: lưới tháng, lịch tháng của một nhân viên, tooltip, chip chi tiết ngày và xuất CSV ghi `ON` hoặc `ON/2` ở ô ngày theo đúng quy tắc của `payrollDayCell` (hàm `remoteOnSymbol`/`isRemoteOnDay`: dùng chung quy tắc, nên công tác, nghỉ bù, nghỉ phép thắng ON và ngày có công thực tế vẫn ghi ON). Chú giải "Chú thích số công" có mục ON và ON/2, tooltip của ô có dòng "ON: Làm việc từ xa" / "ON/2: nửa ngày làm việc từ xa" (hoặc "Có đơn làm việc từ xa đã duyệt" khi ngày giữ ký hiệu khác), ngăn kéo chi tiết ngày có chip "ON · Làm việc từ xa" / "ON/2 · Nửa ngày làm việc từ xa" và đơn nằm trong danh sách đơn của ngày.
