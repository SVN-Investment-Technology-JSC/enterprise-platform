# Kết nối MISA AMIS Kế toán (Kho)

Nối phân hệ Kho của ERP với **MISA AMIS Kế toán** qua Open API của MISA. **Bật theo từng công ty**: công ty không bật thì Kho chạy y như
trước, không đọc, không ghi, không gọi ra ngoài.

Nhánh `feat/amis-ke-toan`. Tài liệu API gốc của MISA: <https://developer.misa.vn/products-openapi/AMISKT> (trang dựng bằng JavaScript;
toàn bộ nội dung lấy được dạng JSON ở `https://developer.misa.vn/backend/api/products/docs/AMISKT`). Phần API ERP dùng tới được tóm ở
[amis-ke-toan-api.md](amis-ke-toan-api.md). Triển khai, cấu hình, xử lý sự cố, bàn giao: [amis-ke-toan-trien-khai.md](amis-ke-toan-trien-khai.md).

## 1. Bối cảnh và quyết định

| Câu hỏi | Trả lời |
|---|---|
| Công ty nào dùng | Hiện **Posotec** (kho đang làm trên AMIS). Savina không dùng. Công ty khác muốn dùng: Super admin bật tính năng, công ty tự dán mã kết nối. |
| Open API của AMIS cho làm gì | **Đẩy vào AMIS**: danh mục (vật tư, kho, đơn vị, đối tượng...) và 19 loại chứng từ (nhập kho, xuất kho, chuyển kho, kiểm kê, mua hàng nhập kho, bán hàng, thu chi...). **Đọc từ AMIS**: danh mục, **tồn kho theo kho** (số lượng, giá trị, đơn giá, lô, hạn dùng), công nợ, trạng thái chứng từ do mình đẩy lên. **Không có API đọc từng phiếu nhập/xuất tạo trên AMIS.** |
| Chiều đồng bộ | Mỗi công ty chọn một **chế độ**: `pull` = AMIS là gốc, ERP lấy danh mục + tồn kho về để xem (Posotec, giai đoạn 1); `push` = ERP là gốc, phiếu kho duyệt trên ERP tự đẩy lên AMIS (giai đoạn 2). Không chạy hai chiều cùng lúc cho cùng dữ liệu (tránh lệch). |
| Tài khoản MISA | **Một** ứng dụng đối tác của SVN (Client ID cấp ở developer.misa.vn) dùng chung cho mọi công ty. Mỗi công ty có **mã kết nối** (`access_code`) riêng do quản trị AMIS của công ty đó lấy, cùng **mã công ty** (`org_company_code`) tự đặt. |

## 2. Giai đoạn

| Giai đoạn | Nội dung | Trạng thái |
|---|---|---|
| 1. Nền + `pull` | Cấu hình Super admin (Client ID), bật theo công ty, kết nối (mã kết nối, kiểm tra), lấy danh mục (vật tư, kho, đơn vị, đối tượng) và tồn kho về ERP định kỳ, **bảng đối chiếu mã** ERP ↔ AMIS, xem **tồn kho AMIS** trong Kho. | Đang làm trên nhánh này |
| 2. `push` | Phiếu kho ERP (nhập mua, nhập khác, xuất, chuyển kho, kiểm kê) duyệt xong tự đẩy lên AMIS; trạng thái trên phiếu (Đang gửi / Đã lập + số chứng từ AMIS / Lỗi, Gửi lại); khoá sửa phiếu đã lập; tài khoản kế toán mặc định theo loại phiếu, nhóm hàng. | Thiết kế ở mục 8, chưa làm |
| 3. Callback | Nhận kết quả MISA gọi về (HMAC-SHA256, khoá là Client ID) thay vì hỏi trạng thái định kỳ. | Tuỳ chọn, mục 8.5 |
| Tuỳ chọn | Khởi tạo kho ERP từ AMIS (vật tư, kho theo mã AMIS + phiếu tồn đầu kỳ tại ngày chốt) khi công ty chuyển sang nhập trên ERP. Không có lịch sử từng phiếu. | Chưa làm, chỉ khi công ty quyết định |

## 3. Kiến trúc

```
Super admin (web) ──PUT──▶ api (platform)  ── subscription_schema.platform_amis_app (Client ID mã hoá)
                                 ▲ GET internal/v1/amis/app (service token)
                                 │ GET internal/v1/tenant-limits/:id  (feature.amis_accounting)
Kho (web) ──/api/inventory/v1/amis/*──▶ inventory-api ──HTTPS──▶ developer.misa.vn/apis (MISA)
                                 ▲          │
worker (mỗi 5 phút/tenant) ──POST v1/internal/amis/tick (service token, x-tenant-id)
                                            └── inventory_schema.amis_* (DB tenant)
```

- Mọi lời gọi MISA và mọi mã bí mật nằm ở **inventory-api**. Worker **không** gọi MISA, không cần khoá: chỉ gõ cửa `tick` theo
  từng tenant (worker đã có `INVENTORY_API_URL`, `INTERNAL_SERVICE_TOKEN`). Không thêm dependency npm (gọi MISA bằng `fetch`).
- `tick` trả lời ngay (`202`), việc đồng bộ chạy nền trong inventory-api, có **khoá advisory theo tenant** nên worker và nút "Đồng bộ
  ngay" chạy trùng không sao.
- Tenant không bật: `tick` trả `{ skipped: 'disabled' }` ngay, không đọc bảng AMIS, không gọi ra ngoài.

## 4. Cấu hình

### 4.1 Super admin (một lần, chỉ web)

`Dữ liệu & Tích hợp / AMIS Kế toán` (`/platform/amis`):

- **Client ID** (chỉ ghi, mã hoá AES-256-GCM bằng khoá con HKDF từ `AMIS_SECRET_KEY`, không bao giờ trả lại; chỉ báo "đã đặt").
- **Địa chỉ API** (mặc định `https://developer.misa.vn/apis`).
- Client Secret của MISA **không cần** cho Open API AMIS Kế toán (xác thực chỉ bằng Client ID + mã kết nối) nên ERP không lưu.

Bật cho từng công ty: tính năng **Kết nối AMIS Kế toán** (`feature.amis_accounting`, nhóm Tích hợp, phân hệ Kho) ở Khách hàng (ghi đè)
hoặc Gói dịch vụ. **Mặc định tắt.** Platform không trả lời được thì coi là tắt.

### 4.2 Công ty (Kho / AMIS Kế toán)

Chỉ hiện khi: tính năng bật cho công ty **và** Super admin đã đặt Client ID **và** máy chủ có `AMIS_SECRET_KEY`.
Mục **Kho / AMIS Kế toán**. Sửa cần `inventory.manage`; xem cần `inventory.read`. **Không thêm quyền mới.**

| Ô | Ý nghĩa |
|---|---|
| Mã công ty (`org_company_code`) | Mã tự đặt, không dấu, ví dụ `posotec`. Gửi kèm mọi lời gọi; MISA dùng để phân biệt dữ liệu từng khách của đối tác. Đổi mã = coi như kết nối mới. |
| Mã kết nối (`access_code`) | Quản trị AMIS của công ty lấy ở AMIS Kế toán: **Các tiện ích và thiết lập → Kết nối ứng dụng → API kết nối**, tích "Cho phép đẩy dữ liệu từ phần mềm khác qua kết nối API lên AMIS Kế toán", lấy mã. Chỉ ghi, mã hoá, không trả lại. |
| Chế độ | `pull` (AMIS là gốc). `push` chưa mở ở giai đoạn 1. |
| Chu kỳ | Phút giữa hai lần lấy tồn kho (mặc định 15, tối thiểu 5). Danh mục lấy lại toàn bộ mỗi ngày một lần, giữa ngày chỉ lấy phần thay đổi. |
| Nút | **Kiểm tra kết nối** (lấy token + thông tin công ty AMIS), **Đồng bộ ngay**, **Ngắt kết nối** (xoá mã kết nối, token; giữ bản chụp đã lấy để còn đối chiếu). |

Nên thử trên **bộ dữ liệu thử** của AMIS trước (AMIS cho tạo dữ liệu mới bằng tài khoản quản trị) rồi mới dán mã kết nối của dữ liệu thật.

## 5. Dữ liệu

Platform `0042-amis-app.sql`: `subscription_schema.platform_amis_app` (một dòng: `client_id_enc`, `base_url`, `updated_by`, `updated_at`).

Tenant `inventory/0034-amis-connection.sql` (chỉ thêm bảng, không đụng bảng Kho cũ, chạy lại được):

| Bảng | Nội dung |
|---|---|
| `amis_connection` | Một dòng: `enabled`, `mode`, `org_company_code`, `access_code_enc`, `access_token_enc` + `token_expires_at` (token 24 giờ, giữ để không xin lại mỗi lần: MISA chỉ cho 10 lần xin token/phút), `interval_minutes`, `status` (`unconfigured`/`ok`/`error`/`blocked`), `last_error`, `blocked_until`, mốc lần lấy danh mục/tồn, con trỏ `last_sync_time` từng loại, `company_name` (theo AMIS), `updated_by`, `updated_at`. |
| `amis_catalog` | Bản chụp danh mục AMIS: `kind` (`item`/`stock`/`unit`/`account_object`), `amis_id`, `code`, `name`, `unit_name`, `inactive`, `extra` (jsonb: loại hàng, nhóm, NCC/KH...), `synced_at`. Khoá (`kind`, `amis_id`). |
| `amis_balances` | Tồn kho AMIS: `stock_id`, `item_id`, `lot_no`, mã/tên kho, mã/tên hàng, `quantity`, `amount`, `unit_price`, `expiry_date`, `synced_at`. Khoá (`stock_id`, `item_id`, `lot_no`). |
| `amis_sync_runs` | Nhật ký mỗi lần đồng bộ: loại, bắt đầu, kết thúc, kết quả, số dòng, lỗi (giữ 200 lần gần nhất). Không chứa mã bí mật. |

Tồn kho ERP (`material_inventory`) **không bị ghi đè**: tồn AMIS nằm bảng riêng, giao diện hiện cạnh nhau.

## 6. API của ERP

Gốc `/api/inventory/v1/amis`. Phiên + CSRF như mọi route Kho. Lỗi `{ statusCode, code, message }` tiếng Việt.

| Route | Quyền | Việc |
|---|---|---|
| `GET /status` | `inventory.read` | `{ available, featureEnabled, appConfigured, encryptionAvailable, configured, enabled, mode, orgCompanyCode, accessCodeSet, intervalMinutes, status, lastError, blockedUntil, companyName, lastCatalogSyncAt, lastBalanceSyncAt, running, counts{items,stocks,units,accountObjects,balances} }`. `available:false` thì giao diện ẩn mục AMIS. |
| `PUT /connection` | `inventory.manage` | `{ orgCompanyCode?, accessCode?, enabled?, mode?, intervalMinutes? }`. `accessCode` vắng = giữ, chuỗi rỗng = xoá. Đổi mã công ty hoặc mã kết nối thì bỏ token cũ. |
| `DELETE /connection` | `inventory.manage` | Ngắt kết nối (xoá mã kết nối, token; tắt). |
| `POST /test` | `inventory.manage` | Xin token, gọi `get_company_info`, trả `{ ok, companyName?, message }`. |
| `POST /sync` | `inventory.manage` | Chạy đồng bộ nền ngay (`202 { started }`, đang chạy thì `{ started:false, running:true }`). `?full=1`: lấy lại toàn bộ. |
| `GET /runs` | `inventory.read` | 20 lần đồng bộ gần nhất. |
| `GET /reconciliation?kind=item\|stock\|unit&state=&q=` | `inventory.read` | So mã ERP ↔ AMIS: `matched` (trùng mã, trùng tên), `name_differs` (trùng mã, khác tên), `erp_only`, `amis_only`. So mã không phân biệt hoa thường, bỏ khoảng trắng đầu cuối; tên so sau khi bỏ dấu, gộp khoảng trắng. Trả `{ summary{...}, rows[] }`. |
| `GET /balances?q=&stockCode=&limit=&offset=` | `inventory.read` | Tồn AMIS, kèm tồn ERP cùng mã hàng + mã kho (nếu có) để so. Giá trị, đơn giá ẩn với người không có `inventory.cost.read`. |
| `POST /v1/internal/amis/tick` | service token + `x-tenant-id` | Worker gọi; đến hạn thì chạy đồng bộ nền. |

## 7. Luồng `pull` (giai đoạn 1)

1. Xin token khi chưa có hoặc còn dưới 30 phút (`POST /amiskt/v1/token`, header `ClientID`, thân `access_code` + `org_company_code`).
   Gặp `InvalidToken`/`ExpiredToken`/`InvalidAccessToken` thì bỏ token, xin lại **một** lần.
2. Danh mục: `get_dictionary` với `data_type` 3 (kho), 4 (đơn vị), 2 (vật tư), 1 (đối tượng), phân trang `skip/take` (1000), lần đầu và
   mỗi ngày một lần lấy toàn bộ (thay bản chụp), các lần khác truyền `last_sync_time` để lấy phần thay đổi; mục bị xoá lấy bằng
   `get_dictionary_delete`.
3. Tồn kho: `get_list_inventory_balance` (tối đa 100 dòng/trang), lần đầu và mỗi ngày lấy toàn bộ (thay bảng), các lần khác lấy phần
   thay đổi theo `last_sync_time` rồi trừ phần đã xoá (`get_list_inventory_balance_delete`).
4. Ghi `amis_sync_runs`, cập nhật mốc và trạng thái.

**Giới hạn và an toàn (bắt buộc):**

- MISA: 200 lần gọi/60 giây cho đa số API, 10 lần xin token/60 giây (tính theo token). ERP giữ nhịp ≤ 120 lần/phút mỗi tenant.
- `TooManyRequests` → chờ tới `RetryAt` rồi gọi tiếp (tối đa 2 phút; quá thì dừng lượt, lần sau làm tiếp).
- **MISA khoá theo Client ID khi có 30 lời gọi lỗi (HTTP ≥ 400) trong 10 giây** (10 phút → 30 phút → 120 phút, lần thứ 11 khoá vĩnh
  viễn) và Client ID **dùng chung mọi công ty**. Vì vậy: mỗi lượt dừng ngay sau **3 lỗi liên tiếp**; lỗi cấu hình (sai mã kết nối,
  `InvalidAPPID`...) đặt trạng thái `error` và **không tự thử lại** tới khi người dùng sửa; `KeyBlocked` ghi `blocked_until` = `UnblockAt`
  và mọi tenant không gọi MISA tới lúc đó.
- Không ghi log mã kết nối, token, Client ID. Lỗi trả về giao diện chỉ là mã lỗi + câu tiếng Việt.

## 8. Thiết kế giai đoạn 2 (`push`), chưa làm

8.1 **Khi nào đẩy**: phiếu kho chuyển sang đã ghi sổ (sự kiện `stock_document_events` có sẵn). Hàng đợi bền `amis_document_sync`
(`document_id`, `voucher_type`, `org_refid` = id phiếu, `status` queued/sent/created/failed, `refno_finance`, `error`, `attempts`,
`next_attempt_at`), nhận việc bằng `FOR UPDATE SKIP LOCKED`.

8.2 **Ghép loại phiếu** (cấu hình được, không viết cứng):

| ERP `doc_type` | AMIS |
|---|---|
| `RECEIPT_PURCHASE` | Mua hàng nhập kho (`pu_voucher`) |
| `RECEIPT_OTHER`, `RECEIPT_SALES_RETURN` | Nhập kho `voucher_type 7` (`reftype` 2014 nhập khác, 2013 hàng bán trả lại) |
| `ISSUE_*` | Xuất kho (`in_outward`) |
| `TRANSFER` | Chuyển kho (`in_transfer`) |
| `ADJUSTMENT` (kiểm kê) | Kiểm kê kho (`in_audit`) |

8.3 **Trước mỗi chứng từ** bảo đảm danh mục: thiếu đơn vị, kho, vật tư, đối tượng bên AMIS thì `save_dictionary` (khớp theo mã), ghi
liên kết id. Tài khoản kế toán (152/153/156, 331, 632, 1111...) lấy từ cấu hình theo loại phiếu và nhóm hàng (ERP không lưu tài khoản
trên vật tư). Tối đa 500 dòng/chứng từ: phiếu dài hơn thì tách.

8.4 **Kết quả**: hỏi `get_voucher_request_status` (≤ 50 `org_refid`/lần) mỗi lượt `tick` cho phiếu đang chờ; `status 1` = đã lập
(lưu `refno_finance`), `3` = lỗi (hiện lỗi, nút Gửi lại). Phiếu đã lập trên AMIS thì **khoá sửa/đảo trên ERP** (AMIS trả
`IsCreatedVoucher` khi cập nhật chứng từ đã sinh); chưa lập thì huỷ bằng `DELETE /amiskt/v1/delete`.

8.5 **Callback** (tuỳ chọn): route công khai nhận `{ app_id, signature, data_type, org_company_code, data }`, kiểm
`signature = HMAC-SHA256(data, ClientID)` dạng hex thường, tìm tenant theo `org_company_code` (phải là duy nhất toàn hệ thống), ghi kết
quả. Đăng ký URL ở trang dev MISA, mục Cấu hình Webhook.

8.6 Cần biết trước khi chạy `push` cho một công ty: kế toán **ngừng nhập phiếu kho trên AMIS**; tồn đầu kỳ và mã hàng, mã kho hai bên
khớp (dùng bảng đối chiếu ở giai đoạn 1).

## 9. Biến môi trường

| Biến | Service | Ý nghĩa |
|---|---|---|
| `AMIS_SECRET_KEY` (mới) | `api`, `inventory-api` | Khoá gốc ≥ 32 ký tự, **mới, riêng** (không dùng lại khoá Mail, Google Drive, kho). `api` mã hoá Client ID; `inventory-api` mã hoá mã kết nối và token. Hai nơi dùng nhãn HKDF khác nhau. Thiếu: mục AMIS ẩn. **Đổi khoá thì Super admin nhập lại Client ID và từng công ty dán lại mã kết nối.** |

Dùng lại `INTERNAL_SERVICE_TOKEN`, `PLATFORM_TENANT_LIMITS_URL` (inventory-api đã có), `INVENTORY_API_URL` (worker đã có).

## 10. Giao diện

- **Super admin**: nhóm Dữ liệu & Tích hợp, mục **AMIS Kế toán** (`/platform/amis`), icon slot `nav.amis`, tìm nhanh theo "misa",
  "amis", "ke toan". Chỉ web.
- **Kho**: mục menu **AMIS Kế toán** (nhóm Quản trị, hash `#amis`, icon slot `sidebar.inventory.amis`), **chỉ hiện khi
  `status.available`**; ba phần: Kết nối · Đối chiếu mã · Tồn kho AMIS. Bảng dùng `DataTable` chuẩn của Kho (sắp xếp, kéo cột, xuống
  dòng, phân trang). Không đưa vào ô Tìm nhanh của Portal (`module-sections.ts`) vì mục chỉ hiện ở công ty đã bật (cùng quy ước với Kho NAS).
- Nhãn ngắn, không câu giải thích trên màn; hướng dẫn nằm ở tài liệu triển khai.
- Di động và trợ lý máy tính: giai đoạn 1 không có màn riêng (cấu hình chỉ làm trên web). Khi có `push`, trạng thái AMIS trên phiếu kho
  phải hiện cả trên mobile (dùng chung trường trong API phiếu kho).

## 11. Kiểm thử

- MISA giả trong bộ nhớ (`test-support/amis-fakes.ts`): token, phân trang, `last_sync_time`, `TooManyRequests` có `RetryAt`,
  `KeyBlocked`, sai mã kết nối, token hết hạn.
- Logic thuần: đối chiếu mã (hoa thường, dấu, khoảng trắng), phân trang, dừng sau 3 lỗi, không tự thử lại khi lỗi cấu hình.
- Tenant không bật: `tick` không gọi MISA, không đọc bảng AMIS; API phiếu kho và tồn kho không đổi.
- Không có mã bí mật trong phản hồi API, nhật ký đồng bộ, log.

## 12. Giả định CHƯA kiểm với MISA thật

1. Định dạng `Data` của các hàm lấy dữ liệu (mảng JSON hay chuỗi JSON) và nơi MISA trả mốc `last_sync_time` cho lần sau (đoán là
   `CustomData`). Code chấp nhận cả hai; không đọc được mốc thì dùng giờ bắt đầu lượt trừ 5 phút.
2. `get_dictionary` không cần `org_company_code` trong thân (token đã gắn công ty); hàm tồn kho thì cần.
3. Chứng từ đẩy lên (giai đoạn 2) có tự lập không hay nằm ở "Đề nghị lập chứng từ kế toán" chờ kế toán bấm "Lập CT kế toán".
