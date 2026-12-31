# Kế hoạch: phiếu yêu cầu vật tư từ đơn hàng (CRM sang Kho)

Cập nhật: 2026-12-26. Nhánh `feat/kho-cong-viec-moi`. Tài liệu này là nơi truy vết các quyết định; mỗi thay đổi code
ở dưới đều dẫn về một mã quyết định (Q-xx).

## 1. Mục tiêu

Bỏ việc CRM giữ hàng trong Kho. Khi sale chốt đơn hàng, mỗi đợt giao trở thành một **phiếu yêu cầu vật tư** gửi sang Kho.
Thủ kho xác nhận (đủ hàng thì xuất), hoặc chuyển sang chờ hàng (thiếu thì đề xuất vật tư, mua, nhập kho), hoặc từ chối
kèm lý do. Kho là nơi quyết định kho nào xuất; sale chỉ quyết định khách nhận gì, khi nào, ở đâu.

## 2. Quyết định đã chốt

| Mã | Quyết định | Nguồn |
|---|---|---|
| Q-01 | CRM không giữ hàng. CRM chỉ đọc tồn hiện tại để sale tham khảo. | Người dùng, 2026-12-24 |
| Q-02 | Không xử lý "tồn rõ" và "hàng tương tự" ở CRM; để người dùng tự quyết. | Người dùng |
| Q-03 | POSO không có giữ chỗ trong kho. Tồn hiển thị là tồn thật; hai sale có thể cùng thấy 100. | Hội thoại với người POSO |
| Q-04 | Phiếu yêu cầu chỉ sinh khi **chốt đơn hàng**, không sinh khi báo giá được duyệt. | Người dùng |
| Q-05 | Thủ kho phải bấm xác nhận mới xuất. Phiếu là phiếu thật, không phải "nháp". | Người dùng |
| Q-06 | Luồng gọn: phiếu yêu cầu, xác nhận (ghi lịch sử, trừ tồn), hoàn thành. "Ghi sổ" chỉ là từ kỹ thuật, giao diện dùng "Xác nhận xuất kho". | Người dùng |
| Q-07 | Mỗi đợt giao của CRM là một phiếu yêu cầu riêng. Kho chỉ có hai kết cục cho một phiếu: xuất đủ 100%, hoặc bị chặn chờ hàng. | Người dùng |
| Q-08 | Không tách phiếu ở Kho. Cần tách thì thủ kho trao đổi để sale sửa đơn thành hai đợt. | Người dùng |
| Q-09 | Thiếu hàng: phiếu vẫn tồn tại, giao diện cảnh báo kèm nút "Tạo đề xuất vật tư" nhanh. Thủ kho cũng tự đề xuất được khi không có phiếu. | Người dùng |
| Q-10 | Báo giá và đơn chỉ hiện **tồn tổng mọi kho** để tham khảo. Sale không chọn kho. | Người dùng |
| Q-11 | Đợt giao theo nhu cầu của khách (dòng hàng, số lượng, ngày nhận, nơi nhận), không theo kho. | Người dùng |
| Q-12 | Thủ kho từ chối phiếu phải có lý do. Sale thấy lý do rồi sửa đơn và gửi lại, giữ nguyên, hoặc hủy. | Người dùng, 2026-12-25 |
| Q-13 | Dữ liệu cũ (đơn đã giữ hàng) tiếp tục chạy theo cách cũ, không chuyển đổi. | Đề xuất, chờ xác nhận |
| Q-14 | CRM không chiếm chỗ. Thay bằng việc Kho nhìn thấy **nhu cầu cộng dồn** của mọi phiếu chờ theo từng vật tư và hạn giao. | Góp ý thực tế (Claude) và agent GPT, người dùng đồng ý tiếp tục, 2026-12-26 |
| Q-15 | Khi hai phiếu tranh hàng, **con người quyết** (thủ kho, trao đổi với sale). Phần mềm chỉ hiển thị thông tin và không khoá, không tự xếp thứ tự. Thiết kế UI cho dễ quyết là việc kiểm thử sau khi hoàn thiện kế hoạch. | Người dùng, 2026-12-26 |
| Q-16 | Hạn giao của phiếu là ngày chứng từ (`documentDate`); CRM đã gửi `plannedDate` của đợt vào đó. Không thêm cột hạn giao mới. | Đọc code, 2026-12-26 |
| Q-17 | Giữ hàng ở phía Kho theo yêu cầu thủ kho (cho đơn cam kết cứng) là ngoại lệ, **chưa làm**; chỉ làm nếu chủ CRM xác nhận có nhóm cam kết cứng thật. | Đề xuất, chờ chủ CRM |

## 3. Luồng chuẩn

```
Sale chốt đơn ─► CRM sinh phiếu yêu cầu cho từng đợt giao (không gắn kho)
                    │
                    ▼
        Kho: PHIẾU YÊU CẦU, trạng thái "Chờ xác nhận"
                    │   thủ kho mở phiếu, thấy tồn từng kho
     ┌──────────────┼───────────────────────────┐
     ▼              ▼                           ▼
  Đủ hàng      Kho này thiếu,              Thiếu toàn hệ thống
  (một kho)    kho khác còn                (shortage)
     │         (đổi kho xuất hoặc          nút "Tạo đề xuất vật tư"
     │          chuyển kho trước)          ─► hồ sơ mua ─► nhập kho
     │              │                           │
     └──────────────┴──────► XÁC NHẬN XUẤT KHO ◄┘ (khi đã đủ)
                              │ trừ tồn, lưu lịch sử
                              ▼
                  sự kiện "đã xuất" gửi CRM
        CRM ghi số thực xuất, giá vốn, serial, doanh số, công nợ
                              │
                              ▼
                   Đợt giao "Đã xuất" ─► đơn Đã giao một phần / Đã giao đủ ─► Hoàn tất

Nhánh phụ: Thủ kho TỪ CHỐI (lý do bắt buộc) ─► CRM đưa đợt về Kế hoạch kèm lý do
           Sale hủy đơn ─► phiếu chưa xác nhận tự đóng
```

Thông tin chia nhau: **Kho** cung cấp số thực xuất, giá vốn, serial, kho, thời điểm. **CRM** giữ khách, đơn giá, chiết
khấu, thuế, điều khoản, công nợ. Kho không cần biết giá bán.

## 4. Phân đợt thực hiện

### Đợt 1: phía Kho (làm trước, không phá luồng CRM hiện tại)

CRM hiện vẫn gửi phiếu có kho và giữ hàng; Đợt 1 làm cho thủ kho xử lý phiếu đúng theo luồng mới trên phiếu đã có.

| Phương diện | Việc | Quyết định |
|---|---|---|
| Backend | `StockDocumentService.issueReadiness`: tính mỗi phiếu đủ hàng ở kho của phiếu, phải chuyển kho, hay thiếu toàn hệ thống | Q-09 |
| Backend | `StockDocumentService.rejectIssueRequest`: từ chối phiếu có nguồn, lý do bắt buộc, phát `inventory.stock-document.cancelled` kèm lý do (CRM đã xử lý thành "Kho đã huỷ chứng từ xuất") | Q-12 |
| Backend | `MaterialProposalService.createFromWarehouse`: thủ kho tạo đề xuất vật tư từ phiếu hoặc tự tạo | Q-09 |
| API | `GET v1/stock-documents/issue-readiness?ids=` | Q-09 |
| API | `POST v1/stock-documents/:id/reject-request` (`{ reason }`), quyền ghi phát sinh kho | Q-12 |
| API | `POST v1/material-proposals` (thủ kho), quyền ghi phát sinh kho | Q-09 |
| Backend | `issueReadiness` cộng dồn nhu cầu mọi phiếu chờ có nguồn (DRAFT, PENDING, APPROVED) theo vật tư: `competing` (xếp theo hạn giao rồi mã), `openDemand`, `cumulativeShortage`, `contested`. Không đổi mức đủ/thiếu của từng phiếu và không khoá thao tác | Q-14, Q-15, Q-16 |
| UI | Màn "Yêu cầu xuất từ đơn bán": huy hiệu "Tranh hàng" ở danh sách; khung các phiếu chờ khác (mã, hạn giao, số cần) và số thiếu cộng dồn; dòng "n phiếu chờ khác, tổng nhu cầu" ở cột tồn | Q-14, Q-15 |
| UI | Màn "Yêu cầu xuất từ đơn bán": cột tình trạng hàng; bảng dòng hiện tồn kho phiếu và tổng; cảnh báo thiếu kèm nút đề xuất; đổi kho xuất của phiếu; nút "Từ chối" kèm hộp lý do; "Ghi sổ" đổi thành "Xác nhận xuất kho" | Q-05, Q-06, Q-09, Q-12 |

### Đợt 2: phía CRM (cần chủ CRM xem lại; người dùng không phụ trách CRM)

| Phương diện | Việc | Quyết định |
|---|---|---|
| Backend | Chốt đơn tự gọi `requestIssueAll` cho các dòng hàng (bỏ dòng dịch vụ); bỏ giữ hàng ở đơn và hợp đồng; bỏ cài đặt `reservationHoldDays`, `allowShortageConfirm` | Q-01, Q-04 |
| Backend | Bỏ chọn kho trên dòng đơn và đợt giao (`issueWarehouse`, `WAREHOUSE_REQUIRED`); `issuePrecheck` bỏ kiểm giữ hàng | Q-10, Q-11 |
| API | `POST v1/internal/issue-requests` cho phép không gửi `warehouseCode` (Kho cần một kho tạm cho tới khi thủ kho chọn) | Q-10 |
| UI | Đơn hàng hiện trạng thái phiếu yêu cầu và lý do bị từ chối; bỏ cột kho, giữ hàng, "tồn theo kho" | Q-10, Q-12 |

### Đợt 3 và 4
- Đơn cũ đã giữ hàng vẫn xuất theo luồng cũ (Q-13).
- Chạy toàn bộ kiểm tra CI cục bộ, thử trên trình duyệt, tách commit theo đường dẫn.

### Tiến độ (cập nhật 2026-12-25)

| Hạng mục | Trạng thái | Kiểm chứng |
|---|---|---|
| Đợt 1, backend: `rejectIssueRequest`, `issueReadiness`, `createFromWarehouse` | Xong | `stock-document.service.spec` (từ chối, 5 nhóm tình trạng hàng), `material-proposal.service.spec` (4 ca) |
| Đợt 1, API: 3 route mới + quy tắc quyền ở guard | Xong | `inventory-access.guard.spec` |
| Đợt 1, UI: màn phiếu yêu cầu xuất | Xong | `issue-request-panel.spec` (5 ca), `stock-document-model.spec` |
| Đợt 1, nhu cầu cộng dồn (backend và UI) | Xong (2026-12-26) | `stock-document.service.spec` (3 ca: 100-70-60, đủ cho tất cả, dòng trùng và giữ hàng cũ), `issue-request-panel.spec` (2 ca), `stock-document-model.spec` |
| Đợt 1, thử trên trình duyệt | Chưa | cần chạy `pnpm dev` và đăng nhập tenant có phiếu `crm_delivery` |
| Đợt 2, backend CRM: xác nhận đơn không giữ hàng, tự gửi phiếu yêu cầu xuất (`autoIssueAll`), không bắt buộc chọn kho | Xong trên nhánh, chờ chủ CRM xem lại (2026-12-28) | `sales-order.service.spec` (xác nhận không giữ hàng, tự sinh phiếu, Kho lỗi vẫn giữ đơn, đơn chỉ dịch vụ, hợp đồng cũ), `issue-plan.spec`, các spec tích hợp Postgres của module-crm |
| Đợt 2, API Kho: `POST v1/internal/issue-requests` cho phép bỏ `warehouseCode`; Kho nhận kho tạm là kho hoạt động có mã nhỏ nhất | Xong | `stock-document.service.spec` (kho tạm, dấu nội dung không đổi khi thêm kho, không có kho nào) |
| Đợt 2, UI CRM: bỏ cột Kho giữ hàng, Giữ hàng, kho xuất ở đợt giao, kho mặc định, hạn giữ (chỉ còn hiện ở đơn cũ), hộp xác nhận không còn ô tuỳ chọn, bỏ cấu hình giữ hàng | Xong trên nhánh | `order-issue.spec`, `fulfillment.model.spec` |
| Đợt 2, thử trên trình duyệt | Chưa | cần chạy `pnpm dev` |

Chưa chạy: test có Postgres thật (`INVENTORY_TEST_ADMIN_URL`) cho các file store, vì Đợt 1 không đổi store.

## 5. Góp ý thực tế và nhận xét của agent GPT (Codex)

Bàn về câu hỏi "CRM giữ chỗ có cần không". Hai nguồn: nhận xét của Claude dựa trên dữ liệu mẫu và code; nhận xét của agent GPT trong session Codex (2026-12-26) đọc lại tài liệu này.

**Kết luận chung:** bỏ giữ chỗ ở CRM (Q-01), nhưng phải thay bằng khả năng nhìn thấy nhu cầu cộng dồn (Q-14). Bỏ giữ chỗ mà thiếu cái nhìn này chỉ đẩy việc phát hiện xung đột từ lúc chốt đơn sang lúc xuất kho, tức là muộn hơn.

| Góp ý | Nguồn | Xử lý |
|---|---|---|
| Giữ chỗ phải có người nhả; kéo theo chọn kho ở CRM, vượt phạm vi sale | Claude | Giữ Q-01, Q-10, Q-11 |
| Tình huống tồn 100, đơn A 70 giao thứ Sáu, đơn B 60 giao ngày mai: từng phiếu đều đủ, cộng lại thiếu 30 | GPT | Đã làm (Q-14, mục Đợt 1). Dùng làm ca nghiệm thu |
| Kho vẫn quyết định nguồn xuất; sale chỉ thấy trạng thái của đợt mình (đã tiếp nhận, dự kiến đáp ứng, có nguy cơ trễ) | GPT | Phía Kho xong. Phần sale thấy ở Đợt 2 (CRM) |
| Phân biệt ngày khách yêu cầu và ngày Kho dự kiến đáp ứng | GPT | Chỉ dạng nhẹ, suy ra từ tình trạng hàng; không thêm trạng thái hay bước duyệt |
| Nút "Tạo đề xuất" nên thấy phần thiếu chung, hàng đang về kịp hạn, đề xuất đã mở | GPT | Mới thấy thiếu cộng dồn. Hàng đang về và đề xuất đã mở: việc còn mở (mục 6) |
| Khách chịu nhận trước 69/70: thủ kho báo sale, sale sửa thành hai đợt | GPT | Không mâu thuẫn Q-08. Cần liên kết hai đợt với đợt gốc (mục 6) |
| Khách mua đúng serial hoặc lô (máy demo) | GPT | Ngoài phạm vi hiện tại (đã chọn tạm bỏ qua serial); ghi vào mục 6 |
| Tách "Kho đã xuất" khỏi "khách đã nhận" (vận chuyển, ký nhận 8/10) | GPT | Hỏi chủ CRM xem bước xác nhận giao hàng hiện có khớp sơ đồ không |
| Khi hai phiếu tranh nhau, người quyết là con người | Người dùng | Q-15; UI chỉ hỗ trợ |

### Câu hỏi cho chủ CRM

1. Đơn thường cách bao nhiêu ngày từ chốt đến giao?
2. Đã có sự cố bán trùng hàng thực tế chưa? Bao nhiêu lần, loại hàng nào?
3. Có nhóm khách hoặc hàng cam kết giao cứng không (dự án, hợp đồng khung)? Nếu có thì cần Q-17.
4. Giữ hàng hiện được dùng thật ở bao nhiêu phần trăm đơn?
5. Bước xác nhận giao hàng hiện có tách "Kho đã xuất" và "khách đã nhận" không?

### Ca nghiệm thu (kiểm thử sau khi hoàn thiện kế hoạch)

Tồn 100, phiếu 70 hạn thứ Sáu, phiếu 60 hạn ngày mai. Khi phiếu thứ hai đến, thủ kho mở bất kỳ phiếu nào cũng thấy huy hiệu "Tranh hàng", phiếu còn lại với hạn giao, và thiếu cộng dồn 30; nút xác nhận vẫn bấm được vì quyết định là của thủ kho. Việc xem UI này đã giúp thủ kho quyết dễ hay chưa được thử trên trình duyệt.

## 6. Việc còn mở

1. **Nhiều kho trong một phiếu:** Đợt 1 cho thủ kho đổi kho xuất của cả phiếu. Phân bổ từng dòng vào kho khác nhau chưa làm; cần người dùng chọn giữa "phân bổ từng dòng" và "luôn chuyển kho trước".
2. **Kho khi phiếu chưa có kho:** đã chọn kho tạm là kho đang hoạt động có mã nhỏ nhất (Đợt 2); thủ kho đổi kho xuất ở màn phiếu. Có thể cải tiến chọn kho có nhiều hàng nhất cho các vật tư của phiếu.
   Còn lại ở Đợt 2: hợp đồng cũ vẫn có thể giữ hàng ở backend (`contract.service`, cài đặt `reservationHoldDays`, `allowShortageConfirm` vẫn được lưu nhưng đơn mới không dùng); gỡ hẳn cần quyết định riêng vì liên quan Q-13.
3. **Nhắc việc quá hạn:** phiếu chờ xác nhận hoặc "Kho từ chối" quá 24 giờ chưa xử lý chưa có nhắc.
4. **Quyền từ chối:** hiện dùng quyền ghi phát sinh kho; có thể tách quyền riêng.
5. **Bộ nghe "đề xuất đã nhập đủ":** sự kiện `inventory.material-proposal.fulfilled` chưa có bên nhận ở CRM.
6. **Nâng cấp từ góp ý GPT:** đề xuất vật tư lấy theo thiếu cộng dồn (hiện lấy theo thiếu của phiếu); hiện hàng đang về kịp hạn và đề xuất đã mở trước khi tạo đề xuất; liên kết hai đợt khi tách 69/70; điều kiện serial hoặc lô cụ thể trên phiếu.
7. Báo cáo, không sửa: job nhắc hết hạn giữ hàng ở `notification-worker` đọc `inventory_schema.reservations`.

## 7. Dữ liệu mẫu (1Office, 7.455 đơn) dùng để định cỡ

58,2% đơn xuất đủ; 34,5% không qua kho; 1,4% xuất một phần; 1,9% đơn dùng nhiều kho; 0,4% khách hủy. Luồng mới làm
cho xuất một phần và xuất quá không còn xảy ra ở cấp phiếu (Q-07).
