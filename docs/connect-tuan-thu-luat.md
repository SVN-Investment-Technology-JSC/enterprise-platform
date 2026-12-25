# ERP Connect — tuân thủ luật (nhật ký truy cập, kiểm duyệt, thoả thuận)

> **BẢN NHÁP — CẦN PHÁP CHẾ DUYỆT.** Nội dung thoả thuận mặc định (`CONNECT_DEFAULT_ACCOUNT_TERMS`) và các mốc thời hạn dưới đây do kỹ thuật soạn theo
> Luật An ninh mạng 2018, NĐ 53/2022, NĐ 147/2024, Luật Bảo vệ dữ liệu cá nhân 2025 (91/2025/QH15, hiệu lực 01/01/2026) và NĐ 356/2025. Chữ "bản nháp"
> chỉ ghi ở tài liệu này và chú thích mã, **không** hiện cho khách.

## 1. Nhật ký truy cập (giữ ≥ 24 tháng)

- Bảng `connect_platform_schema.access_log` (migration platform `0041-connect-nhat-ky-truy-cap`): đăng nhập, đăng xuất, hết phiên, thu hồi phiên; thời gian,
  IP, nền tảng, thiết bị (tên máy / User-Agent), cách vào. Phạm vi `account` (tài khoản chung SĐT + mật khẩu) và `company` (phiên vào từng doanh nghiệp).
- Ghi ngay khi đăng nhập / đăng xuất (`ConnectAccessLog.record`, không bao giờ làm hỏng đăng nhập). Nhịp dọn sẵn có của api `ConnectMaintenance`
  (6 giờ/lần, lượt đầu 3 phút sau khi khởi động) bù dòng còn thiếu từ bảng phiên (kể cả "hết phiên", "thu hồi" khi khoá khách, đổi mật khẩu, đăng xuất máy khác)
  TRƯỚC khi bảng phiên xoá phiên cũ (30 ngày), rồi xoá dòng quá thời hạn giữ.
- Thời hạn giữ: `otp_settings.access_log_months`, mặc định 24, Super admin sửa ở `/platform/connect` › "Nhật ký truy cập của khách" (24–120 tháng; máy chủ
  và CHECK của DB đều chặn dưới 24). Quá hạn thì xoá dòng `access_log` và các dòng truy cập (đăng nhập/đăng xuất) cũ trong `identity_audit` và
  `connect_schema.audit_logs`. Nhật ký kiểm duyệt **không** bị xoá theo thời hạn này.
- Xem:
  - Super admin: `/platform/connect` — mọi doanh nghiệp + tài khoản chung, lọc SĐT (đủ số hoặc ≥ 4 số cuối), ngày, sự kiện; xuất CSV (tối đa 20.000 dòng).
  - Quản trị doanh nghiệp (quyền `connect.moderate`): khung chat › tab Khách hàng › "⋯" › **Nhật ký** (tab Truy cập | Kiểm duyệt), hoặc Thông tin khách ›
    dòng **Nhật ký › Truy cập** (chỉ khách đó). Chỉ phiên vào doanh nghiệp mình. Trợ lý máy tính dùng chung trang `/desktop/chat` nên có sẵn.
  - API: `GET /api/platform/v1/connect-admin/access-log`, `GET|PUT …/access-log/retention`, `GET /api/platform/v1/connect/moderation/access-log`.

## 2. Kiểm duyệt (quyền `connect.moderate`)

- Quyền mới `connect.moderate` (nhóm "Khách hàng · ERP Connect", nằm ở mục nâng cao), kéo theo `connect.inbox.view`. Không có migration gán quyền cho ai:
  quản trị tenant tự cấp ở trang Phân quyền; vai trò quản trị tenant / `tenant.manage` có sẵn.
- **Gỡ tin của khách**: menu ⋯ (chuột phải / nhấn giữ) của tin khách › "Gỡ tin" (web, mobile phía nhân viên, trợ lý). Bắt nhập lý do. Tin bị ẩn với mọi người
  ("Tin nhắn đã bị gỡ"), tệp không tải được nữa nhưng vẫn giữ trong kho; bản gốc (nội dung, tệp, thời điểm gửi) + lý do + người gỡ lưu ở
  `connect_schema.audit_logs` (action `message.moderate`). Cột `messages.moderated_at` (migration tenant `0085-connect-kiem-duyet`).
- **Khoá / mở khoá tài khoản khách** (theo doanh nghiệp): Thông tin khách › "Khoá tài khoản" / "Mở khoá" (thay nút "Chặn khách" cũ, trước đây quyền
  `connect.inbox.manage`). Bắt nhập lý do; khoá thì thu hồi mọi phiên + tắt thiết bị nhận đẩy của khách ở doanh nghiệp đó; khách nhận 403 `company_blocked`
  "Tài khoản đã bị khoá" (đăng nhập, vào doanh nghiệp, mọi request). Ghi `customer.block` / `customer.unblock` kèm lý do, người làm.
- Chưa có: khoá tài khoản chung trên TOÀN nền tảng (mọi doanh nghiệp) từ trang Super admin — nếu cơ quan chức năng yêu cầu khoá ở mức nền tảng thì cần bổ sung.

## 3. Thoả thuận + quyền riêng tư (Luật BVDLCN 2025)

- Nội dung mặc định: `packages/contracts/connect/src/lib/connect-account-auth.ts` › `CONNECT_DEFAULT_ACCOUNT_TERMS` (phiên bản `2026-12-25`). Super admin sửa
  ở `/platform/connect` › "Thoả thuận ứng dụng của khách" (bảng `account_terms`); sửa nội dung thì phiên bản tự tăng.
- Phiên bản + thời điểm khách đồng ý: `connect_identities.terms_version`, `terms_accepted_at` (+ dòng `account.terms-accept` kèm IP ở `identity_audit`).
- Phiên bản đổi (hoặc tài khoản chưa từng đồng ý): lần mở / đăng nhập sau, cổng khách (web, mobile) chặn bằng màn "Thoả thuận" — "Đồng ý" thì vào, "Không đồng ý"
  thì đăng xuất (`termsAcceptanceRequired`). Máy chủ chưa chặn API khi chưa đồng ý (để app cũ không bị khoá); nếu pháp chế yêu cầu chặn ở máy chủ thì bổ sung.
- Rút đồng ý: Cài đặt › Thoả thuận › "Rút lại đồng ý" → trang Xoá tài khoản sẵn có (rút đồng ý = yêu cầu xoá tài khoản).

## Việc cần làm sau

1. Pháp chế duyệt nội dung thoả thuận (tên đơn vị vận hành, mục "8. Liên hệ": email / hotline / địa chỉ bộ phận hỗ trợ, thời hạn trả lời yêu cầu, có cần đánh giá
   tác động / thông báo xử lý dữ liệu với cơ quan chức năng không). Sửa ở trang Super admin (không cần deploy) hoặc sửa hằng số + đổi `version`.
2. Xác nhận thời hạn giữ nhật ký (mặc định 24 tháng) và việc xoá dòng truy cập cũ sau thời hạn.
3. Cấp quyền `connect.moderate` cho người kiểm duyệt ở từng doanh nghiệp (trang Phân quyền).
