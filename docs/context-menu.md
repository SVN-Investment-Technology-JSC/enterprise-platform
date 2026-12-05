# Menu chuột phải của ERP

Bấm chuột phải ở đâu trong ERP (mọi ứng dụng web, và trang web nhúng trong trợ lý máy tính) cũng ra menu của ERP đúng
với chỗ con trỏ, thay cho menu của trình duyệt. Tài liệu này mô tả hạ tầng, quy ước khi gắn menu cho màn mới, và bảng
phủ sóng hiện tại.

## Hành vi chung

- **Một menu duy nhất, gom theo vùng lồng nhau.** Vùng trong cùng đứng trên: chữ đang bôi đen, rồi ảnh/liên kết/người
  dùng dưới con trỏ, rồi dòng bảng hay thẻ, rồi mục của cả màn (tạo mới, tải lại dữ liệu, tìm trên màn hình này), cuối cùng
  là mục chung (Quay lại, Tải lại trang, Sao chép đường dẫn trang, Mở chat, Tìm nhanh trong ERP, Hỏi Trợ lý, Đi tới các trang
  của phân hệ). Khi đã có mục của đối tượng dưới con trỏ, mục chung gom vào menu con "Thao tác chung" cho menu gọn.
- **Giữ menu gốc của trình duyệt** ở ô nhập liệu (input chữ, textarea, ô chọn, vùng `contenteditable`, ô soạn tin chat) để
  dán và sửa chính tả. **Shift + chuột phải** luôn ra menu gốc (lối thoát). Phím Menu và Shift+F10 mở menu ERP tại phần tử
  đang focus.
- Chữ đang bôi đen: "Sao chép", "Tìm trên màn hình này" (điền vào ô tìm của màn), "Tìm trong ERP" (mở hộp tìm nhanh và điền
  sẵn), "Gửi vào chat".
- Liên kết: mở trong tab mới, sao chép liên kết, gửi vào chat. Ảnh: mở ảnh trong tab mới, lưu ảnh, sao chép ảnh (trình
  duyệt cho phép ghi ảnh vào bộ nhớ tạm), sao chép địa chỉ ảnh. Video: phát/tạm dừng, lưu video, sao chép địa chỉ.
- Người dùng (ảnh đại diện `UserAvatar` ở mọi nơi): Nhắn tin, Sao chép tên.
- Bàn phím trong menu: ↑ ↓ Home End, gõ chữ cái để nhảy, Enter/Space chạy, → mở menu con, ← hoặc Esc quay lại, Esc ở
  menu gốc đóng và trả focus, Tab đóng. Bấm ra ngoài, cuộn trang, đổi cỡ cửa sổ, rời cửa sổ đều đóng. Menu tự kẹp trong
  khung nhìn, menu con hết chỗ bên phải thì mở sang trái.
- **Quyền và xác nhận.** Mục chỉ có khi người dùng có quyền làm thao tác đó: màn khai báo menu dùng đúng cờ quyền của nút
  tương ứng; mục tự nhận từ DOM thì "mượn" chính nút đang hiện trên màn (bấm hộ nút), nên nút ẩn theo quyền hay đang bị
  khoá thì không có mục. Thao tác nguy hiểm (xoá, huỷ, từ chối) vẫn qua hộp xác nhận của nút gốc.

## Hạ tầng (`packages/shared/ui/src/lib/context-menu`)

| Thành phần | Việc |
|---|---|
| `ContextMenuRoot` | Gắn **một lần** ở layout gốc của mỗi ứng dụng web (cạnh `TitleTooltips`, đã gắn ở cả 11 app). Nghe `contextmenu` ở `window`, quyết định menu ERP hay menu gốc, gom vùng và mở menu. |
| `ContextMenuPopup` | Hộp menu dùng chung (portal vào `body`): mục, nhóm có tiêu đề, đường kẻ, menu con, phím tắt hiển thị, mục nguy hiểm, mục bị khoá có lý do. Mọi menu chuột phải cũ (chat, Tài liệu, Tài chính, Dự án & Công việc, báo giá CRM, bước quy trình) đều vẽ bằng hộp này. |
| `contextMenuHandler(build, options)` | Tạo `onContextMenu` cho một vùng (dòng, thẻ...), dùng được trong vòng lặp. `build` chạy lúc mở menu nên đọc trạng thái mới nhất. |
| `useContextMenu(build, { level: 'page' })` | Như trên nhưng ổn định giữa các lần vẽ; `level: 'page'` cho mục của cả màn (xếp sau mục của đối tượng). |
| `ContextMenuArea` | Bọc ngoài một khối có sẵn (`display: contents`, không đổi bố cục) để thêm vùng menu mà không sửa sâu bên trong (khung soạn tin, khung cuộc gọi...). |
| `openContextMenu(at, items)` | Mở menu dùng chung bằng tay, ví dụ nút "…" của dòng. |
| `useGlobalContextMenu(build)` | Mục chung do khung góp (module shell: "Đi tới", Trợ lý). Màn hình không dùng. |
| `registerContextMenuCapability` | Khung chat đăng ký `openChat`, `messageUser`, `shareToChat`; module shell đăng ký `quickSearch`. Thiếu thì mục tương ứng tự ẩn. |
| `copyItem`, `linkItems`, `openInNewTabItem`, `copyLinkItem`, `shareToChatItem`, `messageUserItem`, `proxyControls` | Mục dựng sẵn để nhãn, phím và thông báo thống nhất ("Đã sao chép"...). |

Đường nhập riêng `@enterprise-platform/shared-ui/context-menu` (cùng mô-đun với bản xuất ở gốc gói): màn hình nhập từ đây để
test của màn (thường giả lập cả `@enterprise-platform/shared-ui`) vẫn chạy menu thật.

Thuộc tính DOM mà hạ tầng hiểu:

| Thuộc tính | Ý nghĩa |
|---|---|
| `data-ctx-page-actions` | Vùng nút thao tác đầu trang; menu chung của màn mượn các nút này. Module shell (cả hai kiểu khung) đã gắn cho `actions`. |
| `data-ctx-user-id`, `data-ctx-user-name` | Phần tử là một người dùng (đã gắn ở `UserAvatar`). |
| `data-ctx-row`, `data-ctx-title`, `data-ctx-open` | Đánh dấu một khối là "dòng", tiêu đề nhóm của dòng, dòng bấm để mở. |
| `data-ctx-skip` | Nút không được mượn vào menu. |
| `data-ctx-label` | Nhãn dùng khi mượn nút (khi `aria-label`/chữ của nút không hợp). |
| `data-ctx-scope` | Phạm vi riêng (như hộp thoại): nút của màn phía sau không lọt vào. |
| `data-native-context-menu` | Vùng tự xử lý chuột phải hoặc cần menu gốc (khung vẽ, bản đồ). |

Thành phần cũ tự gọi `preventDefault` trong `onContextMenu` (khung vẽ Brand Studio, Tài liệu, Tài chính, Dự án & Công việc)
thì menu chung nhường cho nó.

## Gắn menu cho màn mới

```tsx
import { contextMenuHandler, copyItem, linkItems } from '@enterprise-platform/shared-ui/context-menu';

<tr
  onClick={() => open(row)}
  onContextMenu={contextMenuHandler(() => ({
    id: 'receipt',
    title: row.code,
    items: [
      { id: 'open', label: 'Mở', onSelect: () => open(row) },
      canApprove ? { id: 'approve', label: 'Duyệt', onSelect: () => approveButtonOf(row).click() } : null,
      copyItem('copy-code', 'Sao chép mã', row.code),
      ...linkItems(hrefOf(row), row.code),
    ],
  }))}
>
```

Quy ước:

1. Gọi **đúng hàm của nút tương ứng** (hoặc bấm hộ nút để giữ hộp xác nhận), không viết lại logic nghiệp vụ.
2. Điều kiện hiện mục dùng **đúng cờ quyền** mà màn dùng cho nút đó.
3. Thao tác nguy hiểm vẫn qua `Popconfirm`/hộp xác nhận như nút gốc.
4. Không gắn `onContextMenu` gọi `preventDefault` riêng nữa: dùng `contextMenuHandler` để menu còn gom được mục của màn.
5. Viết test với `ContextMenuRoot` (xem `approval-table.context-menu.spec.tsx`, `tab-kanban.spec.tsx`).

## Bảng phủ sóng

"Riêng" là menu khai báo cho đối tượng đó. "Tự nhận" là mục hạ tầng tự lấy từ DOM: dòng bảng/thẻ có nút thì mượn nút đang
hiện (đúng quyền, giữ xác nhận), dòng bấm được có "Mở", luôn có "Sao chép ô", "Sao chép dòng"; mục của màn lấy nút đầu trang,
nút Thêm/Tạo/Lập, Làm mới (thành "Tải lại dữ liệu"), Xuất, và ô tìm kiếm. Mọi trang đều có ít nhất menu chung.

| Phân hệ | Màn / thành phần | Menu |
|---|---|---|
| Khung chung (mọi phân hệ) | Vùng trống mọi trang | Chung: Quay lại, Tải lại trang, Sao chép đường dẫn trang, Mở chat, Tìm nhanh trong ERP (phân hệ có Ctrl+K), Hỏi Trợ lý (tenant bật Trợ lý), Đi tới các trang trên thanh bên; cộng nút đầu trang (`actions`) của màn |
| Khung chung | Ảnh đại diện người dùng ở mọi nơi | Riêng: Nhắn tin, Sao chép tên |
| Khung chung | Liên kết, ảnh, video, chữ bôi đen ở mọi nơi | Tự nhận (xem phần Hành vi chung) |
| Chat | Dòng cuộc trò chuyện (chat nội bộ, trao đổi công việc) | Riêng: Xem chi tiết, Ghim, Đánh dấu đã đọc/chưa đọc, Đổi tên gợi nhớ/nhóm, Thêm vào nhóm, Tắt thông báo (menu con), Ẩn, Xoá (có xác nhận) + mục của màn |
| Chat | Tin nhắn | Riêng: Thả cảm xúc (menu con), Trả lời, Sao chép nội dung, Chuyển tiếp, Ghim/Bỏ ghim, Sửa tin, Nhắc về tin này, Thu hồi/Xoá (có xác nhận); chữ bôi đen trong tin có "Sao chép" đứng đầu |
| Chat | Ô soạn tin | Menu gốc của trình duyệt (ô nhập liệu) |
| Chat | "Gửi vào chat" từ mọi nơi | Hộp chọn nơi nhận (dùng lại hộp Chuyển tiếp), gửi tin chữ kèm đường dẫn |
| Nhân sự | Bảng đơn cần duyệt | Riêng: Xem chi tiết, Duyệt (qua hộp xác nhận), Từ chối, Chỉnh sửa, Hủy phê duyệt theo quyền, Sao chép tên |
| Nhân sự | Các bảng khác (nhân viên, bảng công, phép, lương, quyết định...) | Tự nhận |
| Dự án & Công việc | Cây công việc, danh sách dự án, tab Công việc, ô sửa nhanh, Tài liệu dự án, dòng thời gian trao đổi | Riêng (có sẵn, nay vẽ bằng hộp chung) |
| Dự án & Công việc | Thẻ Kanban | Riêng: Mở công việc, Chuyển sang (chỉ cột hợp lệ, khi có quyền ghi), Sao chép mã/tên, Mở tab mới, Sao chép đường dẫn, Gửi vào chat |
| Dự án & Công việc | Các màn khác | Tự nhận |
| Lịch biểu | Mục lịch (lịch tháng, tuần, ngày) | Riêng: Xem chi tiết, Sao chép tiêu đề, Sao chép thời gian và nội dung |
| Lịch biểu | Ô ngày ở lịch tháng | Riêng: Tạo sự kiện ngày D/M (khi được tạo), Xem lịch ngày D/M |
| Lịch biểu | Lịch xe, phòng họp, cài đặt | Tự nhận |
| Quy trình | Bảng hồ sơ dùng chung (Hồ sơ xử lý, hồ sơ trong các phân hệ) | Riêng: Mở hồ sơ, các thao tác đang hiện ở cột Hành động (Duyệt, Không duyệt..., qua ô xác nhận như nút), Sao chép mã hồ sơ, Mở tab mới, Sao chép đường dẫn, Gửi vào chat |
| Quy trình | Bước trên sơ đồ RCSI | Riêng (có sẵn, nay vẽ bằng hộp chung) |
| Quy trình | Các màn khác | Tự nhận |
| Tài chính | Danh sách phiếu thu/chi/chuyển tiền | Riêng (có sẵn, nay vẽ bằng hộp chung) |
| Tài chính | Tài khoản, báo cáo, cài đặt | Tự nhận |
| Hồ sơ & Tài liệu | Bảng tài liệu, cây thư mục, chỗ trống của bảng, thùng rác | Riêng (có sẵn: xem, tải, định vị, chia sẻ, đổi tên, chuyển, khoá, lưu trữ, xoá...; nay vẽ bằng hộp chung) |
| Kinh doanh (CRM) | Dòng báo giá | Riêng (có sẵn, nay vẽ bằng hộp chung) |
| Kinh doanh (CRM) | Khách hàng, cơ hội, báo giá, hợp đồng, đơn bán, công nợ... (bảng `DataTable`) | Tự nhận: Mở (dòng bấm được), nút trên dòng, sao chép ô/dòng |
| Kho & Tài sản, Bảo trì, Văn thư, Mạng nội bộ | Mọi màn | Tự nhận |
| Quản trị nền tảng (`apps/web`) | Mọi màn | Tự nhận; khung vẽ Brand Studio giữ hành vi riêng |

### Chưa làm / để menu chung

- Tài liệu (Hồ sơ & Tài liệu) chưa có "Sao chép đường dẫn" và "Gửi vào chat": tài liệu chưa có đường dẫn mở thẳng; cần thêm
  đường dẫn trước.
- Tin nhắn chat chưa có "Tạo việc": chưa có chức năng tạo việc từ tin nhắn để gọi lại (đang có "Nhắc về tin này").
- Các menu riêng có sẵn của Tài liệu, Tài chính, Dự án & Công việc vẫn tự mở (gọi `preventDefault`) nên chưa gom thêm mục
  chung của màn; chuyển sang `contextMenuHandler` khi sửa các màn đó.
- Màn chỉ có mục tự nhận nên được khai báo menu riêng dần (ưu tiên bảng dùng nhiều): khách hàng, đơn bán CRM, nhân viên HRM,
  phiếu kho.

## Trợ lý máy tính (WebView2)

Trang web trong trợ lý (chat `/desktop/chat`, trang xử lý hồ sơ) là chính trang ERP nên có cùng menu. WebView2 chỉ hiện menu
mặc định của nó khi trang không chặn sự kiện `contextmenu`; menu ERP luôn `preventDefault` nên hai menu không chồng nhau, còn ô
nhập liệu (trang không chặn) vẫn có menu mặc định của WebView2 để dán, sửa chính tả. Vì vậy không tắt
`AreDefaultContextMenusEnabled` ở phía Rust. Trang nội bộ của trợ lý (thanh tab, Thông báo, HTML nhúng) không thuộc phạm vi
này. Chưa thử trên Windows thật.
