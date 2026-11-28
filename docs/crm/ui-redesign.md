# CRM: làm lại giao diện (2026-11)

Mục tiêu: mọi màn hình của phân hệ Kinh doanh (CRM) dùng chung một bộ thành phần, đẹp và dễ thao tác: bảng, bộ lọc,
form, ngăn kéo, trang chi tiết, xem trước tệp, chọn người, các bước giai đoạn và luồng duyệt.

## Vấn đề của giao diện cũ

| Vấn đề | Cách sửa |
|---|---|
| Hộp thoại đóng khi bấm nền hoặc Esc, mất dữ liệu đang nhập | `CrmDialog` / `FormDialog` / `FormDrawer`: bấm nền hoặc Esc đóng ngay khi chưa nhập gì (thao tác nhanh); đã nhập dở thì chân form hỏi "Đóng và bỏ thay đổi?", bấm nền lần nữa là đóng; rời trang có cảnh báo |
| Bảng không sắp xếp được, chữ bị cắt "…", cột không đổi độ rộng | `DataTable`: sắp xếp mọi cột (server), kéo mép tiêu đề để co giãn (nhớ theo bảng), chữ tự xuống dòng |
| Ô tiền gõ số thô | `VnNumberInput` (shared-ui): gõ 10000 hiện 10.000 ngay khi gõ |
| Trang chi tiết là một danh sách `dl` dài, giá trị trống để trắng | `DetailHeader` + `DetailLayout` (cột chính + cột tóm tắt 320px) + `InfoList` (trống hiện "—") + `TabBar` có số đếm |
| "Đang tải…" bằng chữ, lỗi thay cả trang | `LoadingState` (khung mờ), `ErrorState` có nút Thử lại, `EmptyState` nói vì sao trống và nút tiếp theo |
| Chọn người chỉ là danh sách tên | `PersonSelect` (ảnh chữ cái, "Tôi" lên đầu), `PersonChip` trong bảng |
| Tài liệu chỉ tải về | `FilePreview`: xem ảnh, PDF, văn bản, video ngay; chuyển tệp bằng ← → |
| Giai đoạn, luồng duyệt hiển thị bằng chữ | `Steps` (thanh bước ngang), `FlowList` (lịch sử duyệt dọc, ý kiến kèm theo) |

## Chuẩn tối thiểu (bắt buộc ở mọi màn)

1. **Bảng**: chỉ dùng `DataTable` (`ui/data-table.tsx`). Mọi cột sắp xếp được: danh sách phân trang ở server truyền
   `sort`/`onSortChange` và gửi `sort: toSortParam(sort)` lên API (khoá = `dataIndex`, nằm trong `*_SORT_KEYS` của
   `@enterprise-platform/contracts-crm`); danh sách đã tải đủ dùng `clientSort`. Cột tính toán khai `sortKey` hoặc
   `sortValue`. Mọi cột có `width` ban đầu hợp lý. Không dùng `ellipsis`. Mỗi bảng một `tableId` cố định
   (`crm.<màn>.<bảng>`).
2. **Ô số, tiền, số lượng, phần trăm**: `VnNumberInput` của shared-ui (`maxDecimals` 0 cho tiền VND, 2 cho phần trăm,
   3 cho số lượng). Không dùng `type="number"` hay input thô. Hiển thị tiền bằng `MoneyCell` hoặc `formatMoney`.
3. **Form**: hộp nhỏ (dưới ~6 trường) dùng `CrmDialog`/`FormDialog`; form nhiều trường dùng `FormDrawer` (hoặc
   `CrmDialog drawer`). Luôn truyền `dirty` (tính bằng `useFormState` hoặc so với giá trị ban đầu). Chia nhóm bằng
   `FormSection`. Lỗi trường hiện ngay dưới ô (`Field error`), lỗi chung ở `error` của khung.
4. **Ô chọn**: `SearchableSelect`; chọn người dùng `PersonSelect`. Không dùng thẻ `<select>`, không emoji.
5. **Trang danh sách**: `PageHeader` (tiêu đề, số bản ghi, câu mô tả, một nút chính) → `Card flush` chứa `FilterBar`
   (`SearchInput`, `FilterItem`, `ChipGroup`, "Xoá bộ lọc") và `DataTable` có phân trang.
6. **Trang chi tiết**: `DetailPage` > `DetailHeader` (quay lại, mã, trạng thái, tên, `MetaItem`, nút) > `Steps` nếu có
   giai đoạn hoặc luồng > `DetailLayout main={TabBar + nội dung} aside={Card tóm tắt, người, lịch sử duyệt}`.
7. **Thao tác trong dòng**: `IconAction` (có `label`, xoá thì `confirm`), thao tác ít dùng gom vào `ActionMenu`.
   Bấm cả dòng để mở chi tiết (`onRowClick`).
8. **Trạng thái tải**: `LoadingState`, `ErrorState onRetry`, `EmptyState` (lọc không ra kết quả khác với chưa có dữ liệu).
9. **Không hiện mã bản ghi** (mã khách hàng, mã báo giá, mã đơn...) thành cột hay dòng phụ trong bảng: cột đầu là tên
   dễ đọc (tên khách, tên báo giá, tiêu đề hợp đồng; đơn bán là khách hàng kèm ngày). Mã chỉ còn ở nhãn nhỏ của
   `DetailHeader` và vẫn tìm được theo mã. Giữ mã mặt hàng (SKU của Kho) và mã trong Cấu hình.
10. **Duyệt**: mọi việc duyệt (báo giá, phương án kinh doanh, phương án thầu, vượt hạn mức, điều chỉnh công nợ) dùng
    `ApprovalPanel` ngay dưới đầu trang chi tiết, cùng một kiểu: chờ ai, lý do, số liệu chính, ô ý kiến, hai nút Duyệt /
    Từ chối cạnh nhau. Mọi việc chờ duyệt gom ở một hộp "Chờ duyệt" trong Việc cần xử lý, duyệt ngay tại đó.
11. Chữ giao diện tiếng Việt có dấu đầy đủ, ngắn gọn, nói việc người dùng làm được.

## Bộ thành phần

Tất cả nhập từ `packages/features/crm/src/lib/ui` (`import { DataTable, ... } from '../ui'`). Nút và ô nhập dùng class
có sẵn trong `sales.module.scss` (`buttonPrimary`, `buttonGhost`, `buttonDanger`, `input`, `textarea`); `Field`,
`StatusPill`, `CrmDialog` ở `components/crm-ui.tsx`.

Màn mẫu: `customers/customer-list.tsx` (danh sách đủ chuẩn).

## Phân việc

| Nhóm | Thư mục |
|---|---|
| Khách hàng, lead, hoạt động, tài liệu | `customers/`, `leads/`, `activities/`, `documents/`, `ActivitiesPage` trong `crm-screen.tsx` |
| Dự án bán hàng, đấu thầu, việc cần xử lý | `opportunities/`, `tender/`, `tasks/` |
| Báo giá | `quotes/` |
| Hợp đồng, đơn bán, công nợ, bảo hành | `contracts/`, `orders/`, `receivables/`, `warranty/` |
| Cấu hình, giá | `settings/`, `pricing/` |
| Mẫu in báo giá, tổng quan, báo cáo | `quote-layout/`, `dashboard/`, `reports/` |
