# Kho: chuẩn bảng và màn danh sách (2026-11)

Mọi bảng dữ liệu của module Kho (`packages/features/inventory`) theo MỘT chuẩn, dùng chung thành phần trong `src/lib/ui`.
Mẫu đã làm: `components/inventory-overview.tsx` (Tổng quan). Xem chế độ dữ liệu mẫu để thử: `?demo=inventory`.

## Bảng (`ui/data-table.tsx`, `DataTable`)
1. **Sort mọi cột** (`sortValue`; chỉ cột thao tác/ô chọn được `sortValue: false`). Danh sách phân trang ở máy chủ truyền
   `sort`/`onSortChange` và gửi khoá lên API; còn lại sắp xếp tại chỗ.
2. **Kéo mép tiêu đề để co giãn cột**, nhớ theo `tableId` (dạng `inventory.<màn>.<bảng>`). Bảng tự co các cột chưa chỉnh tay
   cho vừa khung (không dưới `minWidth`); chỉ cuộn ngang khi thật sự hết chỗ. Mỗi cột phải có `width` và `minWidth` hợp lý.
3. **Chữ tự xuống dòng, không bao giờ cắt "…"** (cấm `truncate`, `line-clamp`, `text-ellipsis`, `whitespace-nowrap` cho chữ dữ liệu).
4. **Phân trang mặc định** (10/20/50/100, nhớ theo bảng). Bảng điều khiển phân trang từ ngoài dùng `pagination.controlled`.
   Chỉ bảng rất ngắn trong ngăn kéo/hộp thoại được `pagination={false}`.
5. **Căn lề**: chữ căn trái; số lượng, tiền, tỷ lệ căn phải (`align: 'right'`, số tabular); trạng thái/nhãn căn trái; cột thao tác
   căn phải hoặc giữa. Tiêu đề cột cùng căn với dữ liệu của nó.
6. **Cỡ chữ/màu đồng nhất**: ô thường `text-sm text-slate-800`, chữ phụ `text-xs text-slate-500`; nhãn trạng thái dùng cùng
   một kiểu (`DocumentStatusBadge`, Badge của kit); số dương/âm của tồn: xanh `text-emerald-700` / đỏ `text-red-700`.
   Không tự đặt cỡ chữ lẻ (`text-[13px]`, `text-[0.8125rem]`) cho chữ dữ liệu chính.
7. **Mã bản ghi không làm cột riêng nếu có tên dễ đọc**; mã vật tư/mã kho (định danh hàng hoá) giữ, hiển thị chữ thường
   (mono nếu cần) KHÔNG nền màu.
8. **Đơn vị tính là cột riêng "ĐVT"**, không nối vào số ("36 Cái" là sai). Cột số lượng/tồn/khả dụng/giữ chỗ/định mức chỉ chứa số
   (căn phải, tabular); cột ĐVT dùng `unitColumn` (`components/movement-cells.tsx`: rộng 76, tối thiểu 72, căn trái, `text-sm
   text-slate-600`, sắp xếp theo chữ). Một cột số: ĐVT ngay sau nó. Nhiều cột số cùng đơn vị của một vật tư: MỘT cột ĐVT ngay sau
   cột Vật tư/Tên (bảng không có cột vật tư, ví dụ tồn theo kho của một vật tư: sau cụm cột số). Phiếu nhiều dòng khác đơn vị: ô số
   tổng "—" và ĐVT "nhiều ĐVT" (`documentQuantity().mixed`, `DocumentQuantityText`). Ngoài bảng (thẻ số liệu, khối tóm tắt) dùng
   nhãn riêng `UnitTag` cạnh số. Test `specs/unit-column.spec.tsx` quét mã nguồn để không tái phạm.

## Màn danh sách (`ui/fill-card.tsx`, `FillCard`)
Một khung hình: tiêu đề + thanh lọc (`ui/filter-bar.tsx`: `FilterBar`, `FilterSearch`, `FilterChips`, `FilterSelect`,
`FilterDateRange`, `FilterReset`) ở trên, bảng `flex-1` cuộn trong khung, chân phân trang luôn thấy. Trang không cuộn dọc ở
màn từ 1280px; chỉ thân bảng cuộn. Nút chính của màn nằm một chỗ (góc phải tiêu đề).

## Bảng nhập liệu trong form (dòng hàng của phiếu, kiểm kê...)
Không bắt buộc sort/phân trang, nhưng phải: chữ xuống dòng không cắt, ô số căn phải, tiêu đề cột căn đúng, cùng cỡ chữ/
màu với bảng chuẩn, ô nhập số dùng `VnNumberInput`.

## Cây (`ui/tree.tsx`: `TreeView`, `TreeRow`)
Mọi cây của Kho (cây tài sản ở tab Cây tài sản, cấu trúc thiết bị ở tab "Cấu trúc" của chi tiết) dùng MỘT thành phần cây; không
tự dựng cây riêng. Cây nhận danh sách PHẲNG các hàng đang hiện (cấp `depth`, có con, đang mở), nên dùng được cho mọi nguồn dữ liệu.
1. **Hàng**: cao tối thiểu 36px (`min-h-9`), tên dài xuống dòng đủ chữ (cấm `truncate`/ellipsis), thụt lề 16px mỗi cấp kèm
   đường dẫn mờ (`slate-200`), nút mở/thu vùng bấm 24px (`size-6`, chevron lucide), biểu tượng theo loại nút (`TreeKindIcon`:
   nhà máy `Factory`, hệ thống/khu `Layers`, thiết bị `Cog`, vật tư `Package`, vị trí `MapPin`).
2. **Chữ/màu**: tên `text-sm text-slate-800` (dòng chọn thêm `font-semibold`), mã `font-mono text-xs text-slate-500` KHÔNG nền
   màu, số nút con là nhãn nhỏ `slate-100`, tình trạng/cấp trọng yếu dùng `AssetStatusBadge`/`AssetCriticalityBadge` (cùng kiểu
   nhãn trạng thái chứng từ), từ khoá tìm được tô `bg-amber-200`. Cấm cỡ chữ lẻ (`text-[13px]`...).
3. **Trạng thái dòng**: rê chuột `bg-slate-50`; dòng chọn `bg-blue-50` + viền trái 2px `blue-600`; kéo thả thả vào được viền xanh.
   Hàng của tình trạng bình thường (Đang vận hành) không gắn nhãn để cây gọn; chỉ gắn khi khác thường và cấp Trọng yếu.
4. **Nút thao tác trên dòng** (thêm con, gỡ/tháo): nhóm nút icon nhỏ (`Button size="icon-xs" variant="ghost"`) nổi ở góc phải dòng,
   hiện khi rê chuột, có tiêu điểm hoặc đang chọn, luôn có `aria-label`; không chiếm chỗ của tên.
5. **Bàn phím**: Tab vào cây dồn tiêu điểm vào dòng đang chọn (hoặc dòng đầu); ↑/↓ đổi dòng, Home/End, → mở nhánh (đã mở thì
   xuống con đầu), ← thu nhánh (đã thu/không có con thì lên cha), Enter/Space chọn. Có `role="tree"`/`treeitem`, `aria-level`,
   `aria-expanded`, `aria-selected`.
6. **Tìm trong cây**: ô `FilterSearch` ở đầu cây; kết quả giữ chuỗi tổ tiên (cây tự mở đường tới kết quả kể cả nhánh đang thu).
7. **Cây có cột số liệu (bảng cây)** khi cần số lượng/ĐVT/tồn: truyền `columns` cho `TreeView`; số căn phải (`align: 'right'`,
   tabular), ĐVT là cột riêng, KHÔNG nối "số + chữ" vào một ô.
8. **Màn cây tài sản**: thanh trên (tiêu đề `text-base font-bold`, công tắc Cây | Dạng bảng, nút chính "Thêm" góc phải); bên dưới
   hai khung `bg-white` viền `slate-200` bo `xl`: cây (trái, `clamp(19rem,27vw,28rem)`) và chi tiết (phải) tự cuộn; cả trang không cuộn.
   Đầu chi tiết: tên `text-xl font-bold`, lưới thông tin (nhãn `text-xs font-bold slate-500` trên, giá trị `text-sm`), tab con dạng
   nút phân đoạn `h-9` (tab chọn `bg-primary`), thân tab cuộn riêng.

## Kiểm
Mỗi màn: test đơn vị cho hành vi chính (sort, phân trang, lọc), và XEM BẰNG MẮT ở `?demo=inventory` (1600x950 và 1366x768):
không cuộn dọc cả trang, không cuộn ngang khi đủ chỗ, không chữ bị cắt, lề thẳng hàng.

## Định mức tồn trong Nhà kho và mã QR (2026-11)
Chi tiết ở `qr-and-lookup.md`. Định mức tồn KHÔNG còn tab riêng: nằm trong bảng **Nhà kho** (`components/warehouse-stock-tab.tsx`),
mỗi mặt hàng một dòng với cột Tồn thực tế, Khả dụng, Tối thiểu, Tối đa, Thiếu, Đề xuất nhập, Trạng thái (Giữ chỗ chỉ ở ngăn chi
tiết cho bảng khỏi chật; khi lọc một kho thêm cột Tồn tại kho). Bảng phân trang, sắp xếp, lọc ở máy chủ (`sort`/`onSortChange` +
`pagination.controlled`) cùng chip lọc nhanh có số đếm; ô Tối thiểu/Tối đa sửa ngay trên dòng bằng `VnNumberInput`
(`components/level-input.tsx`). Quét mã bằng camera không làm trên web (do ứng dụng ngoài làm, gọi API tra cứu).
