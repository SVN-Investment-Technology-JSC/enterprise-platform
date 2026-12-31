# Nhật ký hoạt động (audit trail)

Ghi lại ai làm gì, lúc nào, trên đối tượng nào, từ IP và thiết bị nào, kết quả ra sao: mọi lần đăng nhập, mọi thao tác ghi dữ liệu của
người dùng và quản trị, cùng các lần xem, xuất hoặc tải dữ liệu nhạy cảm. Đây là yêu cầu bảo mật bắt buộc. Thời hạn lưu tối thiểu 24 tháng
theo Luật An ninh mạng 2018, NĐ 53/2022 và NĐ 147/2024 (lưu thông tin tài khoản, thời gian đăng nhập/đăng xuất, địa chỉ IP tối thiểu 2 năm).

## Ai xem được

| Ai | Xem gì | Ở đâu |
|---|---|---|
| Quản trị doanh nghiệp (vai trò hệ thống `tenant-admin`) | Nhật ký của mọi người trong doanh nghiệp; xuất CSV; kiểm tra toàn vẹn; tải bản lưu trữ | Web `/audit`; mobile ngăn menu "Nhật ký hoạt động" |
| Mỗi người dùng | Lịch sử đăng nhập, thiết bị và thao tác của chính mình | Web `/account/activity`; mobile tab Tài khoản › "Lịch sử hoạt động"; trợ lý máy tính Cài đặt › "Lịch sử hoạt động" (`/desktop/lich-su-hoat-dong?embed=1`) |
| Super admin | Nhật ký cấp nền tảng (thao tác của Super admin, đăng nhập sai không xác định được doanh nghiệp); đặt thời hạn lưu và ngưỡng cảnh báo | `/platform/audit`; chi tiết doanh nghiệp › tab "Nhật ký" |

Không có quyền tuỳ chỉnh nào mở thêm việc xem nhật ký của người khác: kiểm cứng bằng `isTenantAdmin` (giải lại vai trò từ DB tenant). Super
admin không xem được nhật ký bên trong doanh nghiệp.

## Ghi gì

1. **Đăng nhập, bảo mật** (máy chủ nền tảng ghi chủ động, `platform-identity.controller.ts`):
   - đăng nhập thành công;
   - đăng nhập thất bại, kèm lý do: sai mật khẩu, tài khoản không tồn tại, tài khoản đã khoá, không xác định được công ty, xác minh chống máy không đạt. Doanh nghiệp và người dùng được tra theo email, chạy nền, không làm chậm phản hồi;
   - đăng nhập bị chặn do thử sai nhiều lần;
   - đăng xuất;
   - đổi mật khẩu (thành công và thất bại), đặt lại mật khẩu;
   - đăng nhập trên trợ lý máy tính.
2. **Mọi thao tác ghi dữ liệu** ở 12 API (middleware `auditTrail` của `platform-module-access`, gắn trong `main.ts`):
   - POST, PUT, PATCH, DELETE của người đã đăng nhập. Token được xác minh chữ ký; request không có token thì bỏ qua;
   - không ghi nhịp nền (đang xem, đang gõ, đánh dấu đã đọc, làm mới phiên, đăng ký thiết bị, sự kiện cuộc gọi, nội bộ giữa các dịch vụ);
   - phân loại: tạo, cập nhật, xoá, quản trị (phân quyền, vai trò, khoá tài khoản), nhập dữ liệu.
3. **GET lấy dữ liệu ra:**
   - xuất (Excel/CSV/PDF/in);
   - tải tệp (`/download`, `/raw`…);
   - xem tệp (lấy link hiện ảnh/xem tệp `/attachments/:id/url`, `/preview`…): ghi loại Xem, không tính vào cảnh báo xuất nhiều;
   - xem dữ liệu nhạy cảm (lương, phiếu lương, CCCD/hộ chiếu, tài khoản ngân hàng);
   - quản trị xem nhật ký của người khác.

   Luật chọn nằm ở `classifyAuditRequest` (`packages/contracts/identity/src/lib/audit.ts`).

Mỗi dòng gồm:
- người làm: mã, tên, email, phiên;
- thời gian, phân hệ, loại, nhãn tiếng Việt ("Duyệt đơn nghỉ phép");
- phương thức và mẫu đường dẫn;
- đối tượng (loại và mã, lấy từ tham số đường dẫn);
- kết quả (thành công, bị từ chối, thất bại, lỗi) và mã HTTP, lý do;
- IP thật (Express `trust proxy` qua `applyTrustProxy`);
- User-Agent, thiết bị ("Web · Chrome · Windows", "App Android", "Trợ lý máy tính"). App mobile gửi `x-app-platform`;
- mã request, thời gian xử lý.

**Không bao giờ ghi:**
- giá trị trường gửi lên (chỉ ghi tên trường);
- mật khẩu, token, OTP (tên trường bí mật bị bỏ, giá trị trong chuỗi truy vấn bị che `***`);
- nội dung tin nhắn.

## Lưu ở đâu, chống sửa xoá

- DB của từng doanh nghiệp: bảng `core_schema.audit_events` (migration core 0093).
  - **Chia phân vùng theo tháng.** Migration tạo sẵn tháng trước, tháng này và 24 tháng tới; worker tạo tiếp hằng ngày. Thiếu phân vùng thì bộ ghi tự tạo rồi ghi lại.
  - **Chỉ cho thêm.** Trigger chặn UPDATE, DELETE và TRUNCATE (cả bảng cha lẫn từng tháng), trừ phiên bảo trì của job lưu trữ (`SET LOCAL audit.maintenance = 'on'`).
  - **Nối chuỗi.**
    - `seq` liên tục, cấp dưới khoá dòng `core_schema.audit_chain`.
    - `hash = sha256(prev_hash + "\n" + nội dung chuẩn hoá)`, xem `auditCanonical` trong `packages/adapters/database/src/lib/audit-trail.ts`.
    - Nhờ vậy, sửa hoặc xoá thẳng trong DB (vượt trigger) làm đứt chuỗi và bị phát hiện:
      - **sửa** → sai hash;
      - **xoá giữa chuỗi** → hở số;
      - **xoá dòng cuối** → đầu chuỗi trỏ tới dòng không còn.
- Nhật ký nền tảng: `audit_schema.audit_logs` (platform 0044).
  - Chỉ cho thêm, trừ hai trường hợp:
    - khi đang xoá hẳn một doanh nghiệp (job xoá tenant), được phép dọn các dòng của doanh nghiệp đó;
    - phiên bảo trì của job dọn quá hạn.
- Đường ghi:
  - Các dịch vụ gửi lô (200 sự kiện hoặc 2 giây) tới `POST /api/platform/internal/v1/audit-events` bằng service token.
  - api nền tảng ghi thẳng trong tiến trình.
  - Hàng đợi trong bộ nhớ tối đa 20.000 sự kiện. Lỗi thì thử lại, giãn dần tới 60 giây. Đầy thì bỏ cũ nhất và ghi log máy chủ. Khi dịch vụ dừng, hàng đợi được gửi nốt, tối đa 3 giây.

## Thời hạn lưu và lưu trữ

Super admin đặt ở `/platform/audit` (mặc định) và ở tab "Nhật ký" của từng doanh nghiệp (ghi đè):

| Cấu hình | Mặc định | Giới hạn |
|---|---|---|
| Thời hạn lưu | 24 tháng | 24–120 |
| Giữ trong CSDL | 24 tháng | 3 tới thời hạn lưu |
| Đăng nhập sai | 5 lần trong 15 phút | 3–100 lần, 1–1440 phút |
| Xuất dữ liệu | 20 lần/giờ | 1–10.000 |
| Cảnh báo thiết bị mới | bật | |

Worker chạy nhịp bảo trì 6 giờ một lần (`AUDIT_MAINTENANCE_INTERVAL_MS`, lần đầu sau 2 phút):
- **Tháng cũ hơn "giữ trong CSDL" (không tính tháng hiện tại):**
  1. Nén gzip JSONL lên kho tệp của doanh nghiệp tại `tenants/<id>/audit/YYYY-MM.jsonl.gz`. Doanh nghiệp có kho riêng (NAS) thì nằm luôn trên NAS.
  2. Ghi một dòng vào `audit_archives` (số dòng, seq và hash đầu/cuối, sha256 của tệp).
  3. Gỡ phân vùng khỏi DB.

  Quản trị tải bản lưu trữ theo tháng ở nút "Bản lưu trữ".
- **Quá "thời hạn lưu":** gỡ thẳng phân vùng và xoá bản lưu trữ khỏi kho; `audit_archives.purged_at` ghi lại lúc xoá.
- **Kiểm chuỗi tăng dần:** mỗi doanh nghiệp tối đa 1 lần mỗi 20 giờ, chỉ kiểm phần mới từ `audit_chain.verified_seq`. Phát hiện sai lệch thì cảnh báo quản trị.
- **Nhật ký nền tảng quá thời hạn lưu mặc định:** xoá theo lô.

Nút "Kiểm tra toàn vẹn" ở `/audit` kiểm toàn bộ phần còn trong DB, nối với hash cuối của tháng đã lưu trữ ngay trước nó.

## Cảnh báo bất thường

Worker chạy 5 phút một lần (`AUDIT_ALERT_INTERVAL_MS`):
1. Ghi dòng `security.alert.*` vào nhật ký.
2. Ghi sự kiện `core.security.alert` vào outbox của doanh nghiệp.
3. notification-worker tạo thông báo chuông và đẩy về máy. Thông báo ở mức bắt buộc (không tắt được), nhóm "Hệ thống".

| Cảnh báo | Khi nào | Báo ai | Mở tới |
|---|---|---|---|
| Đăng nhập sai nhiều lần | ≥ ngưỡng lần sai hoặc bị chặn trong cửa sổ | Chính người đó + quản trị | `/account/activity` |
| Đăng nhập từ thiết bị mới | Đăng nhập thành công từ IP và thiết bị đều chưa dùng trong 90 ngày. Không báo lần đầu của tài khoản mới | Chính người đó | `/account/activity` |
| Xuất dữ liệu nhiều | ≥ ngưỡng lần xuất hoặc tải tệp trong 1 giờ (xem ảnh/tệp không tính) | Quản trị | `/audit?actorId=…` |
| Nhật ký bị sửa ngoài hệ thống | Kiểm chuỗi hằng ngày phát hiện sai lệch | Quản trị | `/audit` |

Mỗi cảnh báo chỉ báo một lần cho cùng người trong cùng cửa sổ.

## Biến môi trường

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `AUDIT_TRAIL` | bật | `off` để tắt bộ ghi HTTP ở một dịch vụ (khẩn cấp). Đăng nhập vẫn ghi |
| `PLATFORM_AUDIT_URL` | suy từ `PLATFORM_ACCESS_DECISION_URL` | Địa chỉ nhận lô của máy chủ nền tảng |
| `TRUST_PROXY` | `loopback, linklocal, uniquelocal` | Chặng proxy được tin để lấy IP thật; `false` để tắt |
| `AUDIT_JOBS` | bật | `off` để tắt việc nền của worker |
| `AUDIT_ALERT_INTERVAL_MS` | 300000 | Nhịp cảnh báo |
| `AUDIT_MAINTENANCE_INTERVAL_MS` | 21600000 | Nhịp bảo trì |

## API

| Đường dẫn | Ai | Ghi chú |
|---|---|---|
| `POST /api/platform/internal/v1/audit-events` | Dịch vụ (`x-service-token`) | Tối đa 2000 sự kiện/lần |
| `GET /api/platform/v1/audit/me[/export]` | Mọi người dùng | Chỉ dòng của chính mình (máy chủ ép `actorId`) |
| `GET /api/platform/v1/audit/events`, `/export`, `/archives`, `/archives/:month/download`, `/settings`; `POST /verify` | Chỉ tenant-admin | Xuất, kiểm và tải bản lưu trữ đều được ghi lại |
| `GET /api/platform/v1/admin/audit`, `GET/PUT …/admin/audit/settings`, `GET/PUT …/tenants/:id/audit-settings` | Super admin | |

Lọc: `from`, `to` (mặc định 30 ngày gần nhất), `actorId`, `module`, `category`, `outcome`, `ip`, `q`, `cursor`, `limit` (≤ 200). CSV tối đa
100.000 dòng, UTF-8 có BOM, chặn công thức Excel.

## Kiểm thử

Test tích hợp chạy trên PostgreSQL thật (tạo database tạm):
- `AUDIT_TEST_ADMIN_URL=postgres://… npx jest` trong `packages/adapters/database` (`audit-trail.integration.spec.ts`);
- `packages/platform/identity` (`audit.service.integration.spec.ts`);
- `apps/worker` (`audit-jobs.integration.spec.ts`).
