# Đối chiếu đồng bộ web, trợ lý máy tính, mobile (2026-12-15)

Phạm vi: thay đổi web từ 2026-12-09 đến 2026-12-15 (nhánh gộp `test/gop-local-2026-12-15`). Quy ước: cấu hình admin và tính năng
super-admin chỉ làm web; mobile và trợ lý chỉ phần sử dụng.

- Trợ lý: trang nhúng của web (Lịch, phân hệ, chat) tự cập nhật khi deploy web; chỉ phần Rust và `desktop/assistant/ui/*` cần bản trợ lý mới (`docs/desktop-assistant.md` mục 6f).
- Mobile: KHÔNG có nhánh gộp cho đợt 12-14 và 12-15. `erp-mobile-all2` (`release/gop-mobile-tat-ca-2026-12-09`) đã cũ. Đã dựng
  `feat/mobile-dong-bo-2026-12-15` (worktree `/home/tho/erp-mobile-dongbo`) gộp mọi nhánh mobile của đợt, không xung đột (trừ nhánh Cá nhân hoá cỡ chữ do việc khác làm).

| Nhóm web | Trợ lý | Mobile (nhánh) | Thiếu gì |
|---|---|---|---|
| a. Lịch, Điều xe: đăng ký, duyệt, điều chỉnh, lịch sử, cờ `canApproveFleet`/`canDispatch`, thông báo `core.calendar-fleet.*` | Đủ: khu Lịch dùng `CalendarScreen` của web; `/calendar?dispatch=` và `?fleetRequest=` mở trang nhúng (`route.rs`, có test) | Đủ: `feat/mobile-lich-dieu-xe`, `dang-ky-duyet-xe`, `dieu-xe-bo-du-phong`, `lich-cho-duyet`; `NotificationTarget` có `calendarDispatch`, `calendarFleetRequest` | Mobile: giờ mặc định lịch mới 09:00-10:00 (web 07:30-17:00), đã sửa `c0fbff7`. Cấu hình "Duyệt xe": chỉ web (đúng quy ước) |
| b. Kinh doanh: Báo giá cột, thứ tự cột, trường `x:`; Quy trình duyệt gộp (Báo giá, Hợp đồng bán, Đơn bán) | Đủ: khu Kinh doanh nhúng cả phân hệ; thông báo duyệt đi qua hồ sơ quy trình (`xu-ly/<id>`); đã ghi vào bảng 6c | Đủ: `feat/mobile-bao-gia-truong-chu-ky` (cột, thứ tự, mặc định theo người), `feat/mobile-crm-luong-duyet` (Trình duyệt, Thu hồi, tiến trình) | Thiết kế sơ đồ Quy trình duyệt: chỉ web (đúng quy ước) |
| c. Chia sẻ link thư mục NAS, Kho NAS | Đủ: bấm liên kết mở vào Explorer cửa sổ Tài liệu (`nas_target`, `nas-open`) | Đủ: `feat/mobile-nas-lien-ket` (`NasLinkCard`, `sharedNas`) | Không |
| d. Chat/Công việc: chip tệp đính kèm, hộp công việc thu gọn/mở rộng, thông báo nhóm theo phạm vi | Tự cập nhật (trang `/desktop/chat` dùng `features/chat`); thông báo nhóm: máy chủ + `fix/tro-ly-bao-khi-mo-web` | Đủ: ô tệp chờ gửi (`3b7174c`), `feat/mobile-chat-menu-tai-xuong`, `fix/mobile-trao-doi-cong-viec-mo-du-an` | Không |
| e. HRM: lương/quyết định/phiếu lương chuẩn 1Office; phụ lục hợp đồng; điều chỉnh chấm công HR; Quy trình nối tiếp; phạm vi xem | Tự cập nhật (khu Nhân sự, Quy trình là cả phân hệ nhúng); thêm dòng bảng 6c cho phản hồi phiếu lương | Có: `release/mobile-hrm-chuan-1office-2026-12-14`, `feat/mobile-quy-trinh-noi-tiep`, phạm vi xem theo nhánh (`1706ea1`, `0c60aa6`) | Mobile: phụ lục hợp đồng (chưa có), màn HR xử lý phản hồi phiếu lương (chưa có), tab "Tất cả" cho người chỉ xem đơn theo nhánh (chưa có), kiểm nhãn "Điều chỉnh của HR" sau migration 0112 |
| f. Báo cáo tuỳ biến (`/reports`, ô icon `module.report`) | THIẾU, đã bổ sung: khu "Báo cáo" (`Tab::Reports`, quyền `report.*`), icon `module.report`, nâng `nav::MAX_KEYS` 16 lên 24 | Có bản chỉ xem (`feat/mobile-bao-cao-pham-vi`) | Không |
| g. Thông báo mới `hrm.payslip.feedback.*`, loại chỉ gỡ (`hrm.approval.part-done`, `finance.voucher.status-changed`, `procedure.step.acted`) | Đủ (route chung); đã ghi vào bảng 6c | `hrm.payslip.feedback.sent` (gửi tới HR) mở màn Phiếu lương CỦA MÌNH, không có màn HR | Như mục e |

Ghi chú rủi ro: người được chọn làm người duyệt/điều chỉnh xe chỉ vào được Lịch nếu có `core.calendar.read` (cấu hình duyệt xe không tự cấp); cả web, trợ lý lẫn mobile đều phụ thuộc điều này.
