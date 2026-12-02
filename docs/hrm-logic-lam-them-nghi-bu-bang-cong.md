# Logic làm thêm giờ, nghỉ bù và bảng chấm công xuất lương (Savina)

Tài liệu mô tả đúng cách hệ thống chạy sau đợt sửa ngày 01/12/2026. Mọi con số xuất ra file Excel (Báo cáo > Bảng chấm công)
lấy từ các nguồn dưới đây; không có nguồn nào khác.

## 1. Đơn làm thêm giờ (OT)

- Tạo đơn: OT phải nằm **ngoài ca** của nhân viên, không trùng đơn OT khác, không trùng nghỉ phép hoặc công tác, không vượt
  giới hạn ngày/tuần/tháng/năm của chính sách OT (tính cả đơn chờ duyệt).
- Đơn qua đêm (kết thúc từ 00:00 ngày kế tiếp) phải khai **sáng hôm sau đi làm hay nghỉ**: đi làm (mặc định), nghỉ nửa ngày,
  nghỉ cả ngày. Khai này quyết định giờ ca đêm (mục 2).
- Đơn nhiều khoảng gửi cùng lúc là một đơn, mỗi khoảng có "sáng hôm sau" riêng. Tổng giờ của đơn là tổng giờ các khoảng.
- Khi duyệt, hệ thống ghi **ca phân loại**: giờ làm thêm và giờ ca đêm của từng khoảng (chia theo tháng nếu qua nửa đêm ngày mùng 1).

## 2. Chia giờ làm thêm và ca đêm (quy tắc công ty)

| Khoảng | Giờ làm thêm | Giờ ca đêm |
|---|---|---|
| Không qua đêm | toàn bộ | 0 |
| Bắt đầu thứ Bảy | toàn bộ | 0 |
| Qua đêm, bắt đầu CN đến thứ Sáu, sáng hôm sau **đi làm** | toàn bộ | 0 |
| Qua đêm, sáng hôm sau **nghỉ cả ngày** | phần vượt 8 giờ | tối đa 8 giờ |
| Qua đêm, sáng hôm sau **nghỉ nửa ngày** | phần vượt 4 giờ | tối đa 4 giờ |

**Tuỳ chọn "Thứ Bảy và Chủ nhật là ngày nghỉ (xét ca đêm)"** (Cấu hình → Làm thêm và nghỉ bù, mặc định tắt, lưu trong chính sách OT theo ngày hiệu lực):
khi bật, khoảng qua đêm mà **ngày hôm sau là thứ Bảy hoặc Chủ nhật** (bắt đầu thứ Sáu hoặc thứ Bảy) tính như sáng hôm sau **nghỉ cả ngày**, dù đơn khai "đi làm": tối đa 8 giờ là giờ ca đêm, phần vượt 8 giờ là giờ làm thêm. Thứ Bảy và Chủ nhật đối xử như nhau, và quy tắc "bắt đầu thứ Bảy toàn bộ là làm thêm" không còn áp khi bật. Ví dụ thứ Sáu 17:00 đến 04:00 thứ Bảy (11 giờ): 8 giờ ca đêm, 3 giờ làm thêm. Khoảng bắt đầu từ Chủ nhật hay các ngày thứ Hai đến thứ Năm không đổi. Chỉ áp cho đơn duyệt (hoặc đồng bộ lại ca phân loại) sau khi bật; ca đã sửa tay giữ nguyên.

Có ca đêm thì hệ thống ghi thêm **ngày nghỉ sau ca đêm** (ngày làm việc kế tiếp, 0,5 hoặc 1 ngày).
Hệ số lương theo khung giờ 22:00 đến 06:00 là một khái niệm "đêm" khác, chỉ dùng để tính hệ số tiền OT của đơn.

## 3. Cuối tháng: trần và giờ dư

- Giờ làm thêm tính lương = nhỏ nhất của (giờ làm thêm thực tế, trần tháng, trần năm còn lại). Trần tháng hiện 40 giờ.
- Giờ dư = giờ thực tế trừ giờ tính lương. Ngày nghỉ bù đề xuất = giờ dư / 8 x 1,5, làm tròn 1 số lẻ.
- Cột **"Giờ làm thêm/ Ca đêm"** của bảng công = giờ tính lương + giờ ca đêm (ca đêm không bị cắt trần).
- Tháng đã chốt công: số liệu lấy từ **ảnh chụp lúc chốt**, cùng số liệu với lương. Tháng chưa chốt: tính trực tiếp, và hệ thống
  tự sinh ca phân loại cho đơn duyệt trước khi bật quy tắc (trước đây bước này bị thiếu nên giờ bị hụt).
- Tháng chưa bật quy tắc (ví dụ tháng 10 của Savina): không có trần, không phân loại; cột giờ làm thêm lấy theo đơn đã duyệt.

## 4. Quỹ nghỉ bù

- **Cộng quỹ:** HR xác nhận chuyển giờ dư thành ngày nghỉ bù sau khi chốt công (hoặc tự động nếu bật). Mỗi người một lô mỗi tháng.
- **Đơn Nghỉ bù:** chỉ theo ngày, bước 0,5 ngày. Gửi đơn thì giữ chỗ trong quỹ (lô gần hết hạn trước), không đủ số dư thì
  không gửi được. Duyệt thì giữ chỗ thành đã dùng. Từ chối, rút, hủy thì hoàn lại.
- **Duyệt đơn nghỉ bù tạo trước khi bật quỹ** (không có giữ chỗ): từ nay hệ thống giữ chỗ và trừ quỹ ngay lúc duyệt; không đủ
  số dư thì không duyệt được (HR cần điều chỉnh quỹ trước).
- **Hủy phê duyệt** đơn nghỉ bù: đơn bị hủy hẳn và hoàn quỹ (không về "Chờ duyệt" như các loại đơn khác).
- Sửa trực tiếp đơn nghỉ bù chưa hỗ trợ: người duyệt từ chối đơn để người nộp gửi đơn mới.

## 5. Bảng chấm công xuất lương

**Trang TH** (mỗi nhân viên một dòng):
- Ô ngày: số công thực tế (giữ số lẻ), `CT` / `CT/2` công tác, `P` / `P/2` phép và nghỉ có lương (**kể cả nghỉ bù**: trang TH không có ký hiệu hay cột riêng cho nghỉ bù),
  `KL` / `KL/2` nghỉ không lương, `N` ngày nghỉ tuần, `x` không chấm công, `0` thiếu công vào/ra, `ON` / `ON/2` làm việc từ xa cả ngày / nửa ngày (đơn remote đã duyệt, đối chiếu với **ca làm việc của từng ngày** như đơn nghỉ: phủ cả ca là ON, đúng nửa ca - ví dụ 08:00-12:00 hoặc 13:00-17:00 của ca 08:00-17:00 nghỉ trưa 12:00-13:00 - là ON/2; ngày nghỉ, lễ và đơn ngoài giờ ca không có phần remote; công tác, nghỉ phép, nghỉ không lương cùng ngày thắng ON, nên nửa remote + nửa nghỉ giữ ký hiệu nghỉ). Màn Bảng công trên web ghi ON, ON/2 cùng quy tắc.
- Ngày công làm việc = số công + CT + CT/2 + P + P/2 + KL/2 x 0,5 + ON/2 x 0,5, trừ "Trừ CT/phép ngày nghỉ, thứ Bảy" và
  "Trừ ngày nghỉ sau ca đêm". CT, phép, nghỉ bù rơi vào Chủ nhật tính 0 công, thứ Bảy tính 0,5 (theo ca của ngày đó); ON/2 chỉ cộng 0,5 nên chỉ trừ nửa phần chênh sức chứa (thứ Bảy ca 4 giờ trừ 0,25).
- Nghỉ bù là nghỉ có phép nên nằm trong ô `P` / `P/2` và cột "Phép". Việc tách ngày nghỉ bù, trừ quỹ chỉ có ở trang QUY-NB.
- Ngày tính cơm ca bằng ngày công làm việc. Công tác đếm đủ số ngày theo đơn, kể cả cuối tuần. **Làm việc từ xa:** ngày `ON` (cả ngày) không vào ngày công làm việc nên **không tính cơm ca**; ngày `ON/2` (nửa ngày làm tại văn phòng) tính **nửa ngày công và nửa ngày cơm ca**. Cột "Làm Online" = đếm ON + đếm ON/2 x 0,5; cột "Văn phòng" cộng thêm đếm ON/2 x 0,5.

**Trang CT:** đơn công tác đã duyệt trong tháng. **Trang LTG-CĐ:** đơn làm thêm đã duyệt, kèm tổng theo chính sách.

**Trang QUY-NB:** mỗi nhân viên: giờ làm thêm thực tế, giờ tính lương, giờ vượt trần, giờ ca đêm, ngày nghỉ bù đề xuất, ngày nghỉ
sau ca đêm, **nghỉ bù đã nghỉ trong tháng** (đã gồm trong cột Phép của trang TH), trong đó **chưa trừ vào quỹ**, nghỉ bù chờ duyệt, đã chuyển vào quỹ cho
tháng này, quỹ còn dùng được và đang giữ chỗ. Số dư quỹ là số tại lúc xuất (sổ quỹ không lưu số dư theo từng ngày).

## 6. Việc cần HR kiểm tra tay

- **Đơn nghỉ bù đã duyệt trước khi bật quỹ** (Savina: 42 đơn, 50 ngày từ 01/11): cột "chưa trừ vào quỹ" ở trang QUY-NB cho biết.
  Cần xác nhận số dư đầu kỳ nhập ngày 30/11 đã trừ các ngày này chưa; chưa thì điều chỉnh quỹ.
- **Ca đêm tháng 11 bằng 0:** 23 đơn qua đêm nhưng không đơn nào khai "sáng hôm sau nghỉ". Nếu thực tế có nghỉ thì cần người
  nộp đơn khai đúng (hoặc HR sửa ca phân loại).
- **Tháng 10** chưa bật quy tắc nên không tự chuyển được giờ dư sang quỹ; số dư tháng 10 phải nhập tay (đã có trong số dư đầu kỳ).

## 7. Ngày lễ lặp lại hằng năm (Cấu hình, Phân ca, Lịch lễ/Tết)

Khi tạo ngày lễ, bật "Lặp lại hằng năm" để không phải nhập lại mỗi năm.

- **Lặp theo dương lịch:** cùng ngày và tháng mỗi năm (01/01, 30/04 và 01/05, 02/09 và 03/09). Khoảng lễ nhiều ngày giữ nguyên số ngày
  liên tiếp, kể cả khi vắt qua giao năm (30/12 đến 02/01). Ngày 29/02 lấy 28/02 ở năm không nhuận.
- **Ngày lễ âm lịch không tự lặp được** (Tết Nguyên đán, Giỗ Tổ) vì ngày dương đổi mỗi năm; chỉ loại "Ngày lễ" và "Ngày đặc biệt" được
  bật lặp, loại Tết và Bù thì phải tạo lại mỗi năm. Hệ thống không tự đổi âm lịch sang dương lịch.
- **Cách hoạt động:** mỗi ngày lễ lặp là một "series" (bảng `hrm_schema.company_holiday_series`, migration 0093); mỗi năm là một
  dòng `company_holidays` riêng có `series_id`, tạo bằng đúng luồng tạo ngày lễ thường nên lịch công, lịch từng nhân viên, kiểm tra
  xung đột đơn đã duyệt và nhật ký không đổi. Lúc tạo, hệ thống sinh sẵn năm của ngày lễ và các năm tới đến hết năm hiện tại cộng 2.
- **Tác vụ nền hằng ngày** (cùng tác vụ cộng phép, nghỉ bù) sinh các năm còn thiếu đến hết năm kế tiếp; chạy lại không tạo trùng.
  Không sinh bù năm đã qua. Năm nào vướng đơn nghỉ hoặc công tác đã duyệt (hoặc kỳ công đã khoá) thì bỏ qua năm đó, ghi cảnh báo trong
  kết quả lần chạy (`holidaySeries.warnings`) và nhật ký `WORK_HOLIDAY_SERIES_YEAR_SKIPPED`; ngày hôm sau thử lại, hết vướng thì tự sinh.
- **Huỷ riêng một năm:** nút "Huỷ riêng năm này" (huỷ ngày lễ như cũ); năm đó không bị sinh lại, các năm khác giữ nguyên.
- **Dừng lặp:** nút "Dừng lặp từ năm sau" (`POST /work-schedule-holidays/series/:id/stop`, quyền `hrm.schedule.calendar`) đặt series
  về đã dừng và huỷ các năm có ngày bắt đầu sau hôm nay; giữ các năm đã qua và năm đang diễn ra. Muốn lặp lại thì tạo ngày lễ mới.
- **Sửa ngày lễ đã tạo** (cả ngày lễ tạo tay trước đây và từng năm của series): nút "Sửa" trên mỗi dòng đang áp dụng, API
  `PATCH /work-schedule-holidays/:id` (quyền `hrm.schedule.calendar`, gửi đủ nội dung như tạo, tuỳ chọn `expectedUpdatedAt` chống ghi đè).
  Giữ nguyên id của dòng. Trong một giao dịch: gỡ hiệu lực bản cũ (lịch nhân viên của ngày cũ trở về lịch thường đã bị lễ thay thế, xoá dòng
  lịch công ty do nó tạo) rồi áp bản mới bằng đúng luồng tạo (kiểm kỳ công của cả ngày cũ lẫn ngày mới, đơn nghỉ/công tác đã duyệt ở ngày mới,
  đồng bộ lịch công ty, nhật ký `HOLIDAY_UPDATE` và `WORK_HOLIDAY_UPDATED` ghi cả nội dung trước và sau). Vướng bước nào thì trả 409/400 kèm
  lý do và lùi lại toàn bộ, ngày lễ giữ như cũ. Chỉ đổi tên hoặc ghi chú thì không áp lại lịch (vẫn sửa được khi kỳ công đã khoá). Ngày lễ đã huỷ không sửa được.
- **Sửa một năm của series:** chỉ sửa đúng dòng đó, giữ `series_id` nên tác vụ nền không sinh lại bản gốc; chỉ được đổi ngày trong cùng năm
  (muốn dời sang năm khác thì huỷ riêng năm này rồi tạo mới). Tích "Áp dụng cho các năm sau" (`applyToFollowingYears`, chỉ khi series đang lặp
  và loại Ngày lễ hoặc Ngày đặc biệt) thì cập nhật luôn khuôn của series và các năm sau đang áp dụng; năm nào vướng thì bỏ qua kèm lý do
  (`followingSkipped`), năm đó giữ nguyên. Các năm sau từng được sửa riêng sẽ bị ghi đè theo nội dung mới.
- **Bật lặp cho ngày lễ tạo tay (chuyển thành ngày lễ lặp hằng năm):** trong form Sửa của ngày lễ chưa lặp, loại Ngày lễ hoặc Ngày đặc biệt có ô "Lặp lại hằng năm" (`repeatYearly` ở `PATCH /work-schedule-holidays/:id`). Hệ thống sửa dòng đó (nếu có đổi), tạo series từ chính dòng này và sinh các năm tới như lúc tạo mới; năm nào vướng đơn đã duyệt hoặc kỳ công đã khoá được bỏ qua kèm lý do (`repeatSkipped`). Ngày lễ đã thuộc nhóm lặp, đã huỷ hoặc loại Tết/Bù thì không bật được.
