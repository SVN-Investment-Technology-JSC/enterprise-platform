# Bảo trì: làm lại giao diện (2026-11)

Mục tiêu: mọi màn của phân hệ Bảo trì (`packages/features/maintenance`) cùng một chuẩn, dễ thao tác, đi đúng logic
của module (`packages/modules/maintenance`, `packages/contracts/maintenance`). Không cần giữ form cũ.

## Chuẩn tối thiểu (bắt buộc ở mọi màn)

1. **Bảng**: chỉ dùng `ui/data-table.tsx` (`DataTable`). Cột nào cũng sắp xếp được (`sortValue`, hoặc `sort` +
   `onSortChange` khi máy chủ sắp xếp), kéo mép tiêu đề để co giãn (nhớ theo `tableId`, dạng `maintenance.<màn>.<bảng>`),
   chữ trong ô tự xuống dòng. **Cấm** `truncate`, `line-clamp-*`, `text-ellipsis`, `overflow-hidden` kèm `whitespace-nowrap`
   trên chữ dữ liệu: người dùng phải đọc đủ nội dung. Chỉ cột thao tác được `sortValue: false`.
   Danh sách phân trang theo con trỏ ở máy chủ: sắp xếp trên các dòng đã tải và ghi rõ điều đó ở chân bảng.
2. **Biểu mẫu**: hộp nhỏ dùng `ui/form-dialog.tsx` (`FormDialog`, `FormField`); biểu mẫu dài dùng `drawer`. Luôn truyền
   `dirty`. Bấm ra ngoài hoặc Esc là đóng ngay khi chưa nhập gì; đã nhập dở thì hỏi một lần (đã có sẵn trong khung).
3. **Ngày chứng từ khi tạo mới điền sẵn hôm nay** (ngày bắt đầu lịch, ngày xảy ra sự cố...); người dùng sửa nếu cần.
4. **Không hiện mã bản ghi làm cột riêng** (mã sự cố INC-…, mã phiếu Quy trình): cột đầu là tên dễ đọc (tên thiết bị kèm
   việc). Mã chỉ còn là nhãn nhỏ trong chi tiết, vẫn tìm được theo mã. **Giữ mã thiết bị** (định danh thiết bị, như SKU)
   và mã cấu hình (tần suất).
5. **Việc cần làm hiện rõ**: nút chính của màn nằm một chỗ cố định; hành động theo dòng đặt cuối dòng; hành động
   ít dùng gom vào menu. Trạng thái bằng nhãn màu + chữ (không chỉ màu).
6. **Trạng thái tải, lỗi, trống**: đang tải (chữ ngắn trong bảng/khối), lỗi có nút thử lại, trống nói vì sao trống và
   việc tiếp theo. Lỗi kỹ thuật đổi thành lời người dùng hiểu (`maintenance-messages.ts`).
7. Chữ giao diện tiếng Việt có dấu đầy đủ, ngắn gọn, nói việc người dùng làm được. Không emoji.
8. Gọn trên màn hẹp (không tràn ngang trừ bảng cuộn ngang), bàn phím dùng được (tab, Enter, Esc), có `aria-label`.

## Bộ thành phần (`src/lib/ui`)

`data-table.tsx`, `sort.ts`, `form-dialog.tsx`, `confirm-dialog.tsx`, `table-pager-bar.tsx`, `button.tsx`, `badge.tsx`,
`card.tsx`, `popover.tsx`, `tooltip.tsx`, `input.tsx`, `checkbox.tsx`. Ô chọn dùng `SearchableSelect` của shared-ui,
ngày dùng `DatePickerInput` của shared-ui/date-picker.

Tổng quan (`maintenance-dashboard.cards.tsx`) đã làm lại: thẻ số có dòng giải thích, danh sách có hạn bằng lời, banner
phiếu lỗi tạo bên Quy trình. Dùng làm mẫu về giọng chữ và bố cục.

## Phân việc

| Nhóm | File |
|---|---|
| Ma trận bảo trì | `components/maintenance-matrix.tsx`(+scss), `components/asset-task-panel.tsx`, vùng `view === 'matrix'` |
| Lịch bảo trì, Cài đặt | `components/maintenance-schedules.tsx`, `components/frequency-catalog-editor.tsx`, vùng `schedules`, `settings`, hộp tạo lịch |
| Phiếu phát sinh, Lịch sử | `components/maintenance-history.tsx`(+scss), vùng `occurrences`, `history` (tách ra file riêng) |
| Ghi nhận sự cố, trợ lý | `components/incident-form.tsx`, `maintenance-assistant-form.tsx`, khung và thanh đầu trang của màn chính |
