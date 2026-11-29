# Kho: định mức tồn, mã QR và API tra cứu theo mã

## Định mức tồn (tối thiểu / tối đa)
- Mức tối thiểu/tối đa là trường của vật tư (`materials.min_stock`, `max_stock`), áp cho TỔNG tồn mọi kho.
- Định mức nằm ngay trong màn **Kho hàng > Nhà kho** (không có tab riêng): `GET v1/stock-levels` (số liệu tính ở máy chủ;
  lọc, sắp xếp, phân trang ở máy chủ). Mỗi dòng là một mặt hàng với Tồn thực tế, Khả dụng, Tối thiểu, Tối đa, Thiếu, Đề xuất
  nhập, Trạng thái; chip lọc nhanh Cần nhập / Hết hàng / Dưới tối thiểu / Sắp hết / Đủ / Chưa đặt định mức (có số đếm), cùng ô
  tìm, phân loại và kho. Cột Giữ chỗ không hiện ở bảng (xem trong ngăn chi tiết của dòng).
- Công thức (một nguồn: `packages/contracts/inventory/src/lib/contracts-inventory-insight.ts`, có test):
  - Khả dụng = thực tế − giữ chỗ − không Đạt.
  - Trạng thái: `Chưa đặt định mức` (tối thiểu ≤ 0), `Hết hàng` (khả dụng ≤ 0), `Dưới tối thiểu` (khả dụng < tối thiểu),
    `Sắp hết` (tối thiểu ≤ khả dụng ≤ 120% tối thiểu), `Đủ`.
  - Thiếu = tối thiểu − khả dụng nếu dương.
  - Đề xuất nhập (chỉ khi Sắp hết, Dưới tối thiểu, Hết hàng) = mức đích − khả dụng; mức đích là tối đa nếu đã đặt và ≥ tối thiểu,
    nếu không là 2 × tối thiểu.
- Sửa nhanh tối thiểu/tối đa dùng `PATCH v1/materials/:code` (quyền `inventory.manage`); máy chủ kiểm tối thiểu ≤ tối đa, lưu xong
  kiểm lại và, nếu vật tư đã dưới tối thiểu, ghi sự kiện `inventory.stock.low` MỘT lần cho mỗi mức tối thiểu (`sourceId =
  min-level:<id>:<mức>`), nên lưu lại cùng mức hay đổi tối đa không phát thêm. Người nhận thông báo cấu hình ở Cài đặt (không đổi ở đây).
- "Xuất Excel cần nhập" (thanh công cụ Nhà kho) lấy mọi dòng Sắp hết/Dưới tối thiểu/Hết hàng theo bộ lọc hiện tại.
- Tổng quan: "Xem tất cả" ở panel "Vật tư cần bổ sung" và thẻ "Dưới mức tối thiểu" mở `#stock/warehouse/need-order` (Nhà kho với
  chip "Cần nhập" đã bật). Liên kết cũ `#stock/reorder` tự chuyển về đó.
- Lọc theo kho chỉ giữ vật tư có dòng tồn ở kho đó và thêm cột "Tồn tại kho"; trạng thái vẫn tính trên tổng mọi kho.
  Bấm một dòng mở ngăn chi tiết: tồn theo kho, lịch sử xuất nhập, serial (của kho đang chọn nếu có chọn kho).

## Mã QR
- **Nội dung QR = chính mã sản phẩm** (`code` thuần, ví dụ `AST-MBA-KHO-01`), không tiền tố, không URL: mọi ứng dụng quét đọc được.
- Sinh phía client bằng gói `qrcode` (byte mode, sửa lỗi M, viền 2 module trên tem). Hộp thoại dùng chung `PrintQrDialog`
  (`components/print-qr-dialog.tsx`): khổ 50×30, 70×40 mm hoặc A4 lưới 3×8, số bản mỗi mã, xem trước, In (`window.print()` với CSS
  `@media print` chỉ in vùng tem, `@page` đúng khổ), Tải PNG/SVG của một mã.
- Web chỉ **in** QR; không quét. Nơi in: cột chọn ở **Hàng hóa** và **Tài sản**, danh mục thiết bị (hàng loạt), nút "In mã QR" ở chi tiết hàng hóa và thiết bị.

## Camera/quét mã do ứng dụng bên ngoài làm
Giao diện web KHÔNG có màn quét (không camera, không ô dán mã, không lịch sử quét, không liên kết sâu `#stock/scan/<mã>`).
Việc quét QR/mã vạch do ứng dụng di động/ứng dụng ngoài đảm nhiệm, gọi API tra cứu dưới đây. Web chỉ in tem QR.

## API tra cứu theo mã (cho ứng dụng quét)
| Đường dẫn | Xác thực | Ghi chú |
|---|---|---|
| `GET v1/lookup/:code` | Đăng nhập thường (phiên người dùng), quyền `inventory.read` | Người có quyền ghi kho/duyệt chứng từ thấy giá vốn bình quân, người chỉ đọc nhận `null` |
| `GET v1/internal/lookup/:code` | Service token (tuyến `internal/`) | Cùng kết quả, KHÔNG trả giá vốn |

- `:code` là nội dung quét được. **Nội dung QR chính là mã sản phẩm thuần** (ví dụ `AST-MBA-KHO-01`), nên ứng dụng chỉ cần gửi
  nguyên chuỗi đọc được (mã vạch, số serial cũng được); nhớ mã hoá URL (`encodeURIComponent`). Máy chủ chuẩn hoá: bỏ ký tự điều khiển/CR/LF
  của máy quét, dài tối đa 255 ký tự; còn nhận cả chuỗi dạng liên kết `…#stock/scan/<mã>` (tương thích mã in cũ) và lấy phần mã.
- Khớp không phân biệt hoa thường, thử theo thứ tự: mã (`code`), mã vạch (`barcode`), mã QR của thiết bị (`qr_code`), mã nội bộ
  (`internal_code`), số serial; tầng đầu có kết quả thì dừng.
- Trả về `InventoryLookupResponse` (`packages/contracts/inventory`, `contracts-inventory-insight.ts`):
  - `query`: mã đã chuẩn hoá.
  - `profile?: InventoryItemProfile`: có khi chỉ một mặt hàng khớp.
  - `candidates: InventoryLookupCandidate[]`: khi nhiều mặt hàng khớp (`code`, `name`, `kind`, `unit`, `matchedBy`, `matchedValue`) để
    ứng dụng cho người dùng chọn rồi gọi lại với `code` đã chọn.
- `InventoryItemProfile`: loại (vật tư/thiết bị/dịch vụ), mã, tên, phân loại, ĐVT, mã vạch/QR, mô tả, tối thiểu/tối đa, trạng thái tồn,
  tổng thực tế/giữ chỗ/khả dụng, giá vốn bình quân (xem bảng trên), tồn theo kho kèm vị trí kệ/ô, theo lô (hạn dùng, chất lượng),
  serial (tổng, trong kho, đã xuất, 20 serial đầu), giữ chỗ đang mở, 5 giao dịch gần nhất; thiết bị: tình trạng, độ quan trọng, vị trí
  lắp đặt, người giữ, thiết bị cha/con, phụ tùng BOM; vật tư là phụ tùng của những thiết bị nào.
- Mã lỗi (thân lỗi `{ statusCode, code, message }`):

| HTTP | `code` | Khi nào |
|---|---|---|
| 404 | `LOOKUP_NOT_FOUND` | Không mã/mã vạch/serial nào khớp |
| 400 | `VALIDATION` | Mã rỗng hoặc dài quá 255 ký tự |
| 401 | `UNAUTHENTICATED` | Thiếu phiên đăng nhập hoặc service token |
| 403 | (từ lớp phân quyền) | Không có quyền `inventory.read` |
