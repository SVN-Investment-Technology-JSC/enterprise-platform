# Triển khai Kết nối AMIS Kế toán

Hướng dẫn đưa tính năng lên môi trường thật, cấu hình cho một công ty, kiểm tra, xử lý sự cố và làm tiếp. Thiết kế:
[amis-ke-toan.md](amis-ke-toan.md). Tóm Open API MISA: [amis-ke-toan-api.md](amis-ke-toan-api.md).

## 1. Bản này có gì

| Phần | Trạng thái |
|---|---|
| Super admin: ứng dụng MISA (Client ID, địa chỉ API) | Xong |
| Tính năng theo công ty `feature.amis_accounting` (mặc định tắt) | Xong |
| Kho: kết nối (mã công ty, mã kết nối), kiểm tra, đồng bộ tay và định kỳ | Xong |
| Lấy danh mục (vật tư, kho, đơn vị, nhà cung cấp/khách hàng) và tồn kho từ AMIS (chế độ `pull`) | Xong |
| Đối chiếu mã ERP ↔ AMIS, xem tồn kho AMIS cạnh tồn ERP | Xong |
| Đẩy phiếu kho ERP lên AMIS (chế độ `push`) | Chưa làm (thiết kế ở mục 8 của tài liệu thiết kế) |
| Nhận callback của MISA | Chưa làm (không cần cho `pull`) |
| Màn trên di động, trợ lý máy tính | Không có ở bản này (cấu hình chỉ làm trên web) |

Chưa gọi thử MISA thật: mọi test dùng MISA giả. Ba giả định cần xác nhận khi chạy thật nằm ở mục 12 của tài liệu thiết kế.

## 2. Mã nguồn ở đâu

| Lớp | Tệp |
|---|---|
| Migration | `migrations/platform/0042-amis-app.sql`, `migrations/tenant/inventory/0034-amis-connection.sql` (đăng ký ở `apps/migrator/src/main.ts`, `packages/platform/entitlement/src/lib/tenant-migrations.ts`) |
| Hợp đồng | `packages/contracts/identity/src/lib/platform-amis.ts`, `packages/contracts/inventory/src/lib/contracts-inventory-amis.ts`, tính năng ở `packages/contracts/tenancy/src/lib/tenant-limits-catalog.ts` |
| Platform (Super admin) | `packages/platform/identity/src/lib/amis-app.{service,controller,secrets}.ts` |
| Kho (máy chủ) | `packages/modules/inventory/src/lib/domain/amis.ts` (logic thuần), `application/amis.{port,service}.ts`, `infrastructure/amis-gateway.ts` (gọi MISA), `infrastructure/postgres-amis.store.ts`, `infrastructure/amis-secrets.ts`, `infrastructure/http-amis-platform.ts`, `presentation/amis.controller.ts` |
| Worker | `apps/worker/src/main.ts`, hàm `processAmisTick` |
| Giao diện | Super admin `apps/web/src/app/platform/amis/*`; Kho `packages/features/inventory/src/lib/amis-api.ts`, `components/amis-panel.tsx`, mục menu trong `inventory-screen.tsx` |
| Icon | `packages/shared/brand-icon/src/lib/slots.ts`: `nav.amis` (Super admin), `sidebar.inventory.amis` (menu Kho). Đổi được ở Super admin / Thư viện icon. |
| Biến môi trường | `infrastructure/docker/compose.coolify.yml`, `compose.full.yml`: `AMIS_SECRET_KEY` cho `api` và `inventory-api` |

Không sửa bảng, route hay luồng cũ của Kho. Chỉ thêm: bảng `amis_*`, route `/amis/*`, mục menu ẩn khi chưa bật, một bước trong vòng
lặp worker.

## 3. Trước khi deploy (một lần)

1. Tạo khoá mới, **không dùng lại** khoá Mail, Google Drive hay kho:
   ```bash
   openssl rand -base64 48
   ```
2. Coolify, ứng dụng ERP: thêm biến `AMIS_SECRET_KEY` = khoá vừa tạo, **cùng giá trị** cho cả hai service `api` và `inventory-api`.
   Không ghi khoá vào repo, chat hay tài liệu.
3. Lưu khoá ở nơi giữ bí mật của công ty. **Mất hoặc đổi khoá** thì Super admin phải nhập lại Client ID và từng công ty dán lại mã
   kết nối (dữ liệu đã lấy về vẫn còn).

## 4. Deploy

1. PR nhánh `feat/amis-ke-toan` vào `dev/release`, CI xanh, merge.
2. Chạy deploy như mọi bản (Coolify, workflow `deploy-production.yml`). Migrator tự chạy `platform/0042-amis-app` và
   `tenant/inventory/0034-amis-connection` cho mọi tenant. Cả hai **chỉ thêm bảng**, chạy lại được, không khoá bảng cũ.
3. Sau deploy: `api`, `inventory-api`, `worker` khoẻ; trang Kho của các công ty **không thấy** mục AMIS (tính năng còn tắt).

## 5. Cấu hình cho một công ty (ví dụ Posotec)

| Bước | Ai | Làm gì |
|---|---|---|
| 1 | Chủ tài khoản developer.misa.vn | Mở ứng dụng đã được duyệt "AMIS Kế toán DN", lấy **Client ID**. Client Secret không cần. |
| 2 | Super admin ERP | Dữ liệu & Tích hợp → **AMIS Kế toán**: dán Client ID, giữ địa chỉ API mặc định, Lưu. Thấy "Đã cấu hình". |
| 3 | Super admin ERP | Khách hàng → Posotec → Tính năng: bật **Kết nối AMIS Kế toán** (hoặc bật trong Gói dịch vụ). |
| 4 | Quản trị AMIS của Posotec | Vào AMIS Kế toán (`amisapp.misa.vn`): **Các tiện ích và thiết lập → Kết nối ứng dụng → API kết nối**, tích "Cho phép đẩy dữ liệu từ phần mềm khác qua kết nối API lên AMIS Kế toán", chọn dữ liệu kế toán, lấy **mã kết nối**. Nên thử trên **bộ dữ liệu thử** trước. |
| 5 | Người có quyền quản lý kho của Posotec | ERP → Kho & Tài sản → **AMIS Kế toán** → Kết nối: Mã công ty `posotec`, dán mã kết nối, tích Tự đồng bộ, Lưu → **Kiểm tra kết nối** (thấy tên công ty AMIS) → **Đồng bộ ngay**. |
| 6 | Kho, kế toán Posotec | Mục **Đối chiếu mã**: xem mã hàng, mã kho nào chỉ có một bên hoặc khác tên; mục **Tồn kho AMIS**: so tồn AMIS với tồn ERP. |

Mã công ty phải **duy nhất** giữa các công ty dùng chung Client ID (dùng tên công ty viết liền không dấu).

## 6. Kiểm tra sau triển khai

- [ ] Super admin / AMIS Kế toán: "Đã cấu hình", "Có khoá mã hoá".
- [ ] Công ty chưa bật (vd Savina): menu Kho không có mục AMIS; `GET /api/inventory/v1/amis/status` trả `available:false`.
- [ ] Posotec: Kiểm tra kết nối báo thành công kèm tên công ty.
- [ ] Đồng bộ ngay: lịch sử đồng bộ có một dòng "Thành công", số hàng, kho, dòng tồn khác 0.
- [ ] Sau khoảng 15 phút (chu kỳ mặc định) có thêm dòng "Định kỳ".
- [ ] Đối chiếu mã và Tồn kho AMIS có dữ liệu; người không có quyền xem giá vốn không thấy cột Giá trị.
- [ ] Log `worker` không có dòng `[amis] ... tick trả 5xx` lặp lại.

Đọc trạng thái trong DB tenant (chỉ đọc):

```sql
BEGIN READ ONLY;
SELECT enabled, mode, org_company_code, status, last_error_code, last_catalog_sync_at, last_balance_sync_at, blocked_until
  FROM inventory_schema.amis_connection;
SELECT trigger, full_refresh, started_at, finished_at, ok, counts, error_code FROM inventory_schema.amis_sync_runs ORDER BY started_at DESC LIMIT 10;
SELECT kind, count(*) FROM inventory_schema.amis_catalog GROUP BY kind;
SELECT count(*) FROM inventory_schema.amis_balances;
ROLLBACK;
```

## 7. Xử lý sự cố

| Hiện tượng | Nguyên nhân thường gặp | Xử lý |
|---|---|---|
| Không thấy mục AMIS trong Kho | Tính năng chưa bật, Super admin chưa đặt Client ID, hoặc thiếu `AMIS_SECRET_KEY` trên `inventory-api` | Kiểm 3 điều kiện; `status` trả rõ `featureEnabled`, `appConfigured`, `encryptionAvailable`. |
| "MISA không cấp token" | Sai mã kết nối hoặc mã công ty, mã kết nối đã bị tạo lại ở AMIS, hoặc đổi `AMIS_SECRET_KEY` | Lấy lại mã kết nối ở AMIS, dán lại, Kiểm tra kết nối. |
| "MISA từ chối Client ID" (`InvalidAppID`) | Client ID sai hoặc của ứng dụng khác | Super admin dán lại Client ID. |
| "AMIS chưa chọn dữ liệu kế toán" (`DBAmisNotConnectDBACT`) | Bước 4 mục 5 chưa chọn dữ liệu | Quản trị AMIS chọn dữ liệu kết nối. |
| "Ứng dụng đã bị ngắt kết nối" (`AppIDDisconnect`) | MISA ngắt ứng dụng | Liên hệ MISA. |
| "MISA tạm khoá" (`KeyBlocked`) | Có ≥ 30 lời gọi lỗi trong 10 giây theo Client ID (tính chung mọi công ty) | Chờ tới giờ mở khoá hiện trên màn; ERP tự ngừng gọi tới lúc đó. Tìm nguyên nhân lỗi trong lịch sử đồng bộ trước khi chạy lại. Khoá vĩnh viễn (`KeyPermanentlyBlocked`): liên hệ MISA. |
| Lỗi cấu hình thì không tự chạy lại | Thiết kế: tránh gọi lỗi lặp lại làm MISA khoá | Sửa cấu hình rồi bấm Lưu hoặc Kiểm tra kết nối; định kỳ tự chạy lại. |
| Đồng bộ dừng giữa chừng | Quá 10 phút một lượt hoặc chạm giới hạn gọi | Lần sau tự làm tiếp; bấm "Lấy lại toàn bộ" nếu nghi số liệu lệch. |
| Số tồn AMIS cũ | Định kỳ chưa tới hoặc tự đồng bộ đang tắt | Bấm Đồng bộ ngay, kiểm "Tự đồng bộ" và chu kỳ. |

ERP không ghi log mã kết nối, token hay Client ID; câu lỗi trên màn là câu của ERP (không chép nội dung MISA trả về).

## 8. Tắt hoặc gỡ

- Tắt cho một công ty: Super admin tắt tính năng (mục AMIS ẩn, worker không gọi), hoặc công ty bấm **Ngắt kết nối** (xoá mã kết nối,
  token; giữ bản chụp đã lấy).
- Quay lại bản trước: deploy lại image cũ. Bảng `amis_*` và `platform_amis_app` để nguyên vô hại (code cũ không đọc tới). **Không**
  xoá migration đã chạy.

## 9. Chạy test

```bash
npx jest -c packages/modules/inventory/jest.config.cts packages/modules/inventory/src/lib/domain/amis.spec.ts packages/modules/inventory/src/lib/infrastructure/amis-gateway.spec.ts packages/modules/inventory/src/lib/application/amis.service.spec.ts
```

```bash
npx jest -c packages/platform/identity/jest.config.cts packages/platform/identity/src/lib/amis-app.service.spec.ts packages/platform/identity/src/lib/tenant-limits
```

```bash
cd apps/web && npx jest -c jest.config.cts src/app/platform/amis
```

Jest đọc gói workspace từ `dist`: sửa `contracts-*` thì build lại gói đó trước (`cd packages/contracts/inventory && npx tsc --build tsconfig.lib.json`).

## 10. Làm tiếp

1. **Thử với MISA thật** (dữ liệu thử của Posotec): xác nhận 3 giả định ở mục 12 tài liệu thiết kế, sửa `domain/amis.ts` nếu MISA trả khác.
2. **Giai đoạn 2 `push`** theo mục 8 tài liệu thiết kế: bảng hàng đợi `amis_document_sync`, ghép loại phiếu, tài khoản mặc định cấu hình
   được, trạng thái trên phiếu kho (web và mobile), khoá sửa phiếu đã lập.
3. **Khởi tạo kho từ AMIS** (nếu công ty chuyển hẳn sang nhập trên ERP): tạo vật tư, kho theo mã AMIS và phiếu tồn đầu kỳ bằng tồn AMIS
   tại ngày chốt. Không xoá dữ liệu kho đang có nếu chưa sao lưu và chưa được chủ dữ liệu đồng ý.
4. Kết nối phần mềm kế toán khác (Fast, Bravo...) dùng cùng khuôn: tính năng riêng, bảng riêng, cổng gọi riêng.
