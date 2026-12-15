# Thay đổi cho app mobile — đợt 2026-12-03

Dành cho nhóm mobile. Nhánh: `feat/style-back-lich-chat-2026-12-03` (sau đợt `feat/chat-dieu-dong-duyet-don-2026-12-02`).
Mọi API **chỉ thêm**, đường dẫn cũ không đổi. Hai thay đổi **hành vi** mobile phải để ý: (1) link tải file giờ buộc tải về, (2) địa chỉ kho file đổi tên miền (mục 1).

Tiền tố: core/chat/lịch/giao diện `/api/platform/v1/...`; Workspace `/api/workspace/v1/...`; HRM `/api/hrm/v1/...`; Quy trình `/api/procedure/v1/...`; Tài chính `/api/finance/v1/...`; đăng nhập `/api/auth/v1/...`.
Tên miền chính thức: `https://erp.svndts.com`.

Migration tenant mới (chạy tự động khi deploy): `0031-ui-theme`, `0032-calendar-fleet`, `0033-calendar-fleet-projects`.

---

## 1. Tệp: kho lưu trữ đổi sang NAS và link "tải về" (QUAN TRỌNG)

### 1.1 Địa chỉ kho đổi
- Toàn bộ file đã chuyển từ S3 cũ sang MinIO trên NAS. Mọi URL ký sẵn (presigned) giờ có dạng
  `https://minio-erp.savinatestinghub.com/erp-documents/<đường-dẫn>?X-Amz-...`.
- **Không hard-code tên miền kho** trong app; luôn dùng nguyên URL server trả về. Nếu app có danh sách tên miền cho phép (ATS, network security config, allow-list WebView…) thì thêm `minio-erp.savinatestinghub.com`.
- URL có hạn (thường 2–5 phút, riêng video dài hơn): **không lưu lại**, mỗi lần mở/tải gọi lại API để xin URL mới.
- Tệp **Tài liệu chung** và **NAS công ty** vẫn đi qua đường chuyển tiếp của máy chủ (`/api/shared/...`), giữ nguyên.

### 1.2 Link tải về buộc tải xuống (`Content-Disposition: attachment`)
Trước đây nhiều API "tải xuống" trả URL không đặt header, nên trình duyệt có thể mở PDF/ảnh thay vì tải. Giờ các API tải về luôn trả URL kèm `Content-Disposition: attachment; filename*=UTF-8''<tên>`, tên tệp đúng tên gốc.

**Mobile cần làm:** với API tải về, dùng download manager/Share sheet (iOS `UIActivityViewController`, Android `DownloadManager`) hoặc tải bằng HTTP rồi lưu. **Không mở URL này bằng WebView hay trình xem PDF nhúng** (sẽ bị tải về thay vì hiện).

Muốn **xem trước tại chỗ** thì dùng API xem trước (trả URL `inline`, đúng `Content-Type`):

| Module | Xem trước (inline) | Tải về (attachment) |
|---|---|---|
| Chat nội bộ | `GET /platform/v1/chat/attachments/:id/url` (ảnh, PDF, video, âm thanh inline; loại khác tự là attachment) | `GET /platform/v1/chat/attachments/:id/url?download=1` (**mới**; luôn attachment, kể cả ảnh/PDF) |
| Workspace (Tài liệu, chat công việc) | `GET /documents/:id/download?mode=preview` (PDF, văn bản, ảnh) | `GET /documents/:id/download` (không `mode`) |
| Quy trình (tệp hồ sơ) | `GET /instances/:instanceId/attachments/:attachmentId/preview` | trường `downloadUrl` trong danh sách tệp |
| Tài liệu chung | `?mode=preview` như Workspace | không `mode` (đã attachment từ trước) |
| CRM (tài liệu, báo giá) | — | `downloadUrl` của phiếu tải |
| HRM (giấy tờ, chứng từ đơn) | — | `GET /attachments/:id/download` → `{ data: { fileName, url } }` |
| Tài chính (đính kèm phiếu) | — | `GET /vouchers/:id/attachments/:attachmentId/download` → `{ fileName, url }` |
| Kho (tài liệu tài sản), Bảo trì (đính kèm sự cố) | — | URL tải của từng tài liệu |
| Mạng xã hội | ảnh, video: inline như cũ | tệp đính kèm khác: attachment (mới) |

Ghi chú:
- Chat: `GET .../attachments/:id/url` **không** có `download` thì hành vi như cũ (ảnh/PDF/video/âm thanh inline). Nút "Tải về" của app nên gọi thêm `?download=1`.
- Xem trước Word/Excel/CSV không có URL inline đặc biệt: tải tệp (URL attachment cũng đọc bằng HTTP được) rồi dựng bằng thư viện của app, hoặc cho mở bằng app ngoài qua Share sheet.
- CORS: kho cho phép đọc từ mọi origin (web dùng để dựng Word/Excel ngay trong trình duyệt); app native không bị ảnh hưởng.

---

## 2. Lịch điều xe (Lịch biểu) — thêm mới

Điều xe giờ nằm trong **Lịch biểu** (xe, tài xế và lịch điều xe riêng của Lịch). Ở web, các màn điều xe cũ của HRM đã gỡ.

### 2.1 Quyền
| Việc | Quyền (admin tenant luôn có) |
|---|---|
| Xem lịch điều xe, danh mục xe/tài xế | `core.calendar.read` |
| Khai báo xe, tài xế | `core.calendar.settings` |
| Xếp, sửa, huỷ lịch điều xe | (cập nhật 2026-12-15) không theo quyền: đọc cờ `canDispatch` của `scope`; do "Người điều chỉnh lịch điều xe" cấu hình, trống thì chỉ quản trị tenant |

`GET /platform/v1/calendar/scope` trả thêm `canDispatch` (có thể xếp lịch). Bản server cũ không có trường này: coi như `false`.

### 2.2 Route (`/platform/v1/calendar`)
| Route | Việc |
|---|---|
| `GET /fleet` | `{ vehicles[], drivers[] }` danh mục xe và tài xế |
| `POST /fleet/vehicles`, `PUT /fleet/vehicles/:id`, `DELETE /fleet/vehicles/:id` | Xe: `plateNo`, `name`, `seats`, `color`, `active`, `sortOrder`, `note` (cần `settings`) |
| `POST /fleet/drivers`, `PUT /fleet/drivers/:id`, `DELETE /fleet/drivers/:id` | Tài xế: `userId` (lấy tên theo nhân viên) hoặc `name`, `phone`, `licenseNo`, `active`, `note` (cần `settings`) |
| `GET /fleet/dispatches?from&to&vehicleIds=a,b` | Lịch điều xe trong khoảng (ISO), tối đa ~92 ngày |
| `POST /fleet/dispatches` | Xếp một lịch |
| `POST /fleet/dispatches/batch` | Xếp **nhiều khoảng thời gian** một lượt (`periods[]`); tất cả hoặc không |
| `PUT /fleet/dispatches/:id` | Sửa |
| `DELETE /fleet/dispatches/:id` | Huỷ (giữ lại để tra cứu, không còn chiếm xe) |

Thân xếp lịch: `vehicleId`, `driverId?`, `startAt`, `endAt`, `destination?`, `purpose?`, `passengers?`, `requesterUserId?` (người dùng xe), `projects?[]` (tối đa 20 `{id, code?, name?}`), `note?`. Batch: như trên nhưng thay `startAt/endAt` bằng `periods: [{startAt, endAt}]` (tối đa 31).

**Trùng giờ → HTTP 409**, mã `FLEET_CONFLICT`: `{ code, resource: 'vehicle' | 'driver', message, conflicts: [{ dispatchId, startAt, endAt, destination }] }`. Với batch, `message` có "Khoảng thời gian N: ...". Mobile hiển thị cảnh báo kèm danh sách giờ trùng.

### 2.3 Hiện trên tab Lịch
- `GET /platform/v1/calendar/items` thêm nguồn **`DISPATCH`** (nhãn "Điều xe"), nằm chung `sources=` như `LEAVE`, `TRIP`… Mỗi lịch điều xe là một mục: tiêu đề theo xe + nơi đến, có biển số, tài xế.
- Web có cấu hình ẩn/hiện nguồn này như các nguồn khác.

### 2.4 Thông báo "có lịch điều xe mới" (mới)
- Sự kiện `core.calendar-fleet.dispatched`, khi **xếp mới** (một lịch hoặc một lượt nhiều khoảng = **một thông báo**). Sửa và huỷ **không** phát thông báo.
- Người nhận (cập nhật 2026-12-15): người điều chỉnh đã chọn trong cấu hình Lịch biểu, chưa chọn ai thì quản trị tenant; **trừ người vừa xếp**.
- Thông báo: module `calendar`, category `calendar`, tiêu đề "`<tên>` vừa xếp lịch điều xe", nội dung "`<xe> <biển số> · <giờ> · Tài xế … · <nơi đến>` (N khoảng thời gian)"; `deepLink` = `/calendar`; `data.eventId` = mã lịch điều xe đầu tiên của lượt. Mobile mở màn Lịch (nên tới tab/khoảng chứa ngày đó nếu làm được).
- Chỉ có hiệu lực sau khi **worker thông báo** được deploy cùng đợt.

---

## 3. Giao diện theo công ty (theme)

Quản trị cấu hình font, cỡ chữ, màu thương hiệu, bảng… cho cả công ty ở trang web "Giao diện hệ thống".

- `GET /platform/v1/theme` — **mọi người dùng đọc được**: `{ overrides: { [token]: giá trị }, updatedAt, css: { vars, flags, fonts } }`.
  - `overrides`: chỉ các mục công ty đã đặt (rỗng = dùng mặc định). Màu là `#rrggbb` thường.
  - `css.vars`: biến CSS đã dựng sẵn, dành cho web.
- **Mobile (tuỳ chọn):** có thể đọc `overrides.accent` (màu chủ đạo/thương hiệu) để đồng bộ màu nhấn; các mục còn lại chỉ có ý nghĩa với web. Không bắt buộc, không đổi thì app vẫn đúng.
- `PUT /platform/v1/theme` — đổi giao diện, **chỉ web dùng**, cần admin tenant hoặc quyền mới **`core.appearance.manage`** ("Xem và đổi giao diện hệ thống").

### 3.1 Quyền mới trong danh mục phân quyền
- `core.appearance.manage` (nhóm "Giao diện hệ thống"). Quản trị gán qua Vai trò & phân quyền như mọi quyền khác; có trong `permissions` của `/me` khi người dùng được cấp.
- Mobile không có màn cấu hình giao diện nên **không cần làm gì**; chỉ cần không lỗi khi gặp quyền mới trong danh sách.

---

## 4. HRM / Workspace / Bảo trì — gỡ chọn xe công ty cũ

Ở web, các form sau **không còn** chọn "Xe công ty", xe/tài xế, giờ đi/giờ về, hay cảnh báo xe bận. Chỉ còn "Phương tiện ngoài (tự sắp xếp)":
- HRM: đơn công tác và loại đơn "Cần phương tiện".
- Workspace: công việc và lịch họp.
- Bảo trì: biểu mẫu sự cố.

**Mobile cần làm:** ẩn/bỏ phần chọn xe công ty ở các form tương ứng (nếu app có), không gọi `.../fleet/availability` nữa. Điều xe làm trong Lịch (mục 2).
Backend và dữ liệu cũ **giữ nguyên**: API cũ vẫn nhận/trả, đơn đã lưu có "Xe công ty" vẫn đọc và hiển thị được, không bắt buộc gửi trường xe nên đơn vẫn tạo bình thường.

---

## 5. Chỉ web (mobile không cần làm, ghi để biết)

- Nút **Quay lại** trên mọi module; **âm lịch** dưới ngày dương trong Lịch (tính cục bộ, không có API; mobile muốn hiện thì dùng thuật toán Hồ Ngọc Đức, mã tham khảo: `packages/features/calendar/src/lib/lunar.ts`).
- Chat công việc: cuộn vô hạn ở 3 tab, "Xem chi tiết" trong menu chuột phải, bỏ alias cho chat công việc.
- Quy trình: lọc theo nhân viên/phòng ban (cây tổ chức); đưa Dự án/Cột/Xuất Excel/Tạo đơn lên cùng hàng bộ lọc.
- Khung **xem trước tệp** dùng chung (PDF, ảnh, Word, Excel, CSV, văn bản, video, âm thanh) có nút Tải về, thu phóng, vừa khung, toàn màn hình; áp dụng cho Chat, Quy trình, Workspace.
- Chat: thẻ tệp đính kèm sửa lại giao diện (tên dài không tràn khung).

---

## 6. Việc cần làm của mobile (tóm tắt)
1. Xử lý **tải về** bằng download manager/Share sheet cho các API ở mục 1.2; không mở URL tải về bằng WebView. Dùng `?download=1` cho nút "Tải về" của chat.
2. Cho phép tên miền `minio-erp.savinatestinghub.com`; luôn dùng nguyên URL server trả, không lưu URL.
3. Lịch: thêm nguồn `DISPATCH` (hiện lịch điều xe); nếu có màn xếp lịch thì theo mục 2 và xử lý 409 `FLEET_CONFLICT`.
4. Nhận thông báo `core.calendar-fleet.dispatched` (`deepLink` = `/calendar`).
5. Ẩn chọn "Xe công ty" ở form đơn công tác/phương tiện, công việc, lịch họp, sự cố (mục 4).
6. Chịu được quyền mới `core.appearance.manage` trong `permissions`.
