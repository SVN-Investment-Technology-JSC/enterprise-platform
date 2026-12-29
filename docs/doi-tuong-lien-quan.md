# Đối tượng liên quan

## 0. Quyết định 28/12/2026: lấy Dự án làm trung tâm

Công ty quy mọi hồ sơ về dự án, nên **không làm kho liên kết chung** (mục 3 trở đi để sau, khi có nhiều hồ sơ không thuộc dự án nào cần
nối nhau). Bản này chỉ làm **chiều ngược**: màn chi tiết của hồ sơ hiện **"Dự án liên quan"**, đọc đúng liên kết đã gắn ở dự án
(`workspace_schema.related_objects`, tra `GET /api/workspace/v1/related-objects/by-object?kind=&objectId=`). **Không thêm bảng, không
đổi dữ liệu, không đụng luồng cũ.** Người xem không dùng được Dự án (401/403/404) thì khung ẩn.

| Màn | Kiểu khung | Mã |
|---|---|---|
| Hợp đồng CRM (đã có từ trước) | Tab, xem + gắn/gỡ | `features/crm/.../contracts/related-projects{,-panel}.ts(x)` |
| Khách hàng, Cơ hội, Đơn hàng CRM | Tab "Dự án liên quan", xem + gắn/gỡ (cùng khung hợp đồng, theo `kind`) | `customer-detail.tsx`, `opportunity-detail.tsx`, `order-detail.tsx` |
| Báo giá CRM | Khối trong tab "Liên quan", xem + gắn/gỡ | `quote-editor.tsx` (`RelatedProjectsSection`) |
| Phiếu thu / chi / chuyển tiền | Khối chỉ đọc | `features/finance/.../voucher-detail-screen.tsx` |
| Chứng từ kho | Khối chỉ đọc (loại theo `docType`) | `features/inventory/.../stock-document-detail.tsx` |
| Công văn đến / đi | Khối chỉ đọc | `features/correspondence/.../letter-drawer.tsx` |
| Phiếu bảo trì | Khối chỉ đọc | `features/maintenance/.../occurrence-parts.tsx` |
| Đơn nghỉ, làm thêm, công tác, đơn tuỳ biến | Khối chỉ đọc | `features/hrm/.../my-requests-view.tsx` |

Khối chỉ đọc dùng chung: `RelatedProjectsList` (`packages/shared/ui/src/lib/related-projects-list.tsx`), chỉ hiện khi có liên kết.
Mobile: chưa có ở bản này.

## Phụ lục: thiết kế kho liên kết chung (để sau)

Cho **mọi phân hệ** gắn bản ghi của mình với bản ghi của phân hệ khác (như "Liên kết đối tượng liên quan" của 1Office), và **thấy cả
hai chiều**: gắn khách hàng vào dự án thì trang khách hàng cũng thấy dự án đó. Không sửa bảng, route hay luồng cũ của phân hệ nào.

Nhánh `feat/tab-du-an-va-lien-quan` (gom chung với tab Dự án có điều kiện).

## 1. Hiện trạng (28/12/2026)

| Phần | Có gì |
|---|---|
| Hợp đồng "đối tượng liên kết được" | `packages/contracts/integration/src/lib/linkable-objects.ts`. Mỗi phân hệ mở `GET /v1/linkable/{kinds,search,resolve}` (gọi bằng phiên người dùng, phân hệ tự kiểm quyền). Đã có ở **CRM** (khách hàng, cơ hội, báo giá, hợp đồng, đơn hàng, khách tiềm năng, bảo hành, phiếu thu), **Tài chính** (phiếu thu, chi, chuyển tiền), **Kho** (phiếu nhập, xuất, chuyển, điều chỉnh, kiểm kê, vật tư, tài sản), **HRM** (đơn làm thêm, nghỉ, công tác, đơn tuỳ biến, quyết định), **Bảo trì** (phiếu), **Văn thư** (công văn đến, đi). |
| Nơi gắn liên kết | Chỉ **Dự án** và **Công việc trong dự án**: `workspace_schema.related_objects` (`workspace/0042`, `0053`), `entity_type` chỉ nhận `project`/`work_item`, `project_id` bắt buộc. Một chiều; chiều ngược chỉ hợp đồng CRM đọc (`GET /related-objects/by-object`). |
| Liên kết riêng lẻ (giữ nguyên) | `crm_schema.quote_links` (báo giá ↔ CRM), `finance_schema.voucher_related` (phiếu ↔ dự án), `hrm_schema.request_project_links` (đơn ↔ dự án), `connect_schema.work_links`, `workspace_schema.document_links`. |
| Chưa làm đối tượng được | Dự án, Công việc (khi gắn từ phân hệ khác), Quy trình/hồ sơ, Tài liệu, Lịch. |

## 2. Vì sao không nới bảng của Workspace

- Phân hệ là **tuỳ chọn theo công ty**: công ty không có Workspace thì không có `workspace_schema`.
- Mỗi phân hệ có `architecture-boundary.spec.ts` cấm migration và SQL chạm schema phân hệ khác.
- `related_objects` gắn chặt quyền thành viên dự án (`project_id` bắt buộc).

## 3. Thiết kế

### 3.1 Kho liên kết chung ở lõi

Như Lịch biểu, Chat: tính năng lõi, bảng trong `core_schema`, chạy ở service `api`, gói `packages/platform/related-objects`.

`core_schema.object_links` (migration `core/0087-doi-tuong-lien-quan.sql`, chỉ thêm bảng):

| Cột | Ý nghĩa |
|---|---|
| `id` | uuid |
| `a_kind`, `a_id` | Đầu thứ nhất (khoá loại `<phân hệ>.<loại>`, ví dụ `crm.customer`) |
| `b_kind`, `b_id` | Đầu thứ hai |
| `a_label`, `a_code`, `b_label`, `b_code` | Nhãn chụp lúc gắn (mã + tên ngắn, **không số tiền**), để hiện khi bên kia không trả lời hoặc người xem không có quyền |
| `created_by`, `created_at` | Ai gắn |

Mỗi liên kết lưu **một lần**, cặp được xếp theo thứ tự (`(a_kind,a_id) < (b_kind,b_id)`) nên không trùng hai chiều; ràng buộc duy nhất
trên cặp đã xếp. Tra theo một đầu bất kỳ bằng hai chỉ mục (`a_kind, a_id`) và (`b_kind, b_id`). Tối đa 50 liên kết mỗi bản ghi.

### 3.2 Nhà cung cấp đối tượng (dùng lại hợp đồng `linkable`)

- `api` có bộ đăng ký nhà cung cấp như `workspace/infrastructure/http-linkable-provider.ts`: gọi `/v1/linkable/*` của từng phân hệ
  **bằng phiên người dùng**, không bao giờ bằng service token.
- Thêm nhà cung cấp mới (cùng hợp đồng): **Workspace** (`workspace.project`, `workspace.work_item`), sau đó Quy trình, Tài liệu, Lịch.
- Phân hệ công ty chưa có thì `module_unavailable`, ô chọn không hiện loại đó.

### 3.3 API (`/api/platform/v1/related-objects`)

| Route | Việc |
|---|---|
| `GET /kinds` | Các loại người dùng chọn được (gộp `kinds` của mọi phân hệ đang có). |
| `GET /search?kind=&q=` | Chuyển sang `search` của phân hệ sở hữu loại đó. |
| `GET /?kind=&id=` | Mọi liên kết của một bản ghi, **cả hai chiều**, gộp thêm liên kết cũ của Workspace (dự án, công việc) để màn nào cũng thấy đủ. Phần thông tin hiện ra lấy bằng `resolve` của phân hệ gốc theo quyền người xem; không xem được thì chỉ hiện nhãn chụp kèm "Không có quyền xem" / "Không còn". |
| `POST /` `{ from:{kind,id}, to:{kind,id} }` | Gắn. Chỉ được gắn khi người dùng **xem được cả hai đầu** (`resolve` của cả hai phân hệ trả về bản ghi). |
| `DELETE /:id` | Gỡ: người đã gắn, hoặc người xem được cả hai đầu và có quyền sửa bản ghi nguồn. |

### 3.4 Giao diện

- Một khung **"Liên quan"** dùng chung (`packages/features/shared`), đầu vào `{ kind, id }`: danh sách theo nhóm loại, nút "Liên kết"
  (chọn loại → chọn bản ghi, như 1Office), nút gỡ. Tải khi mở khung, không tải sẵn ở danh sách.
- Gắn vào trang chi tiết: CRM (khách hàng, hợp đồng, báo giá, đơn hàng), HRM (đơn từ), Tài chính (phiếu), Kho (phiếu), Văn thư (công
  văn), Bảo trì (phiếu). Dự án và Công việc giữ khung hiện có, chỉ thêm phần liên kết chiều ngược.
- Mobile: cùng khung, cùng API, đợt sau.

## 4. Giữ an toàn

| Rủi ro | Cách xử lý |
|---|---|
| Lộ dữ liệu | Gắn cần xem được cả hai đầu; thông tin đầy đủ luôn đọc lại theo quyền người xem; nhãn chụp chỉ mã + tên ngắn. |
| Bản ghi đích bị xoá | Hiện "Không còn" từ nhãn chụp, nút gỡ vẫn dùng được. |
| Tốc độ | Khung chỉ tải khi mở; `resolve` gom theo loại (tối đa 50 id/lượt), 3 giây/nhà cung cấp, quá thì hiện nhãn chụp. |
| Trùng liên kết cũ | Bảng riêng lẻ cũ giữ nguyên. Liên kết dự án cũ được đọc gộp vào; chuyển hẳn sang kho chung là việc sau. |
| Phân hệ không bật | Không đọc schema phân hệ; chỉ gọi API, lỗi thì bỏ qua loại đó. |

## 5. Đợt

1. Kho liên kết chung + API hai chiều + nhà cung cấp Workspace + khung "Liên quan" dùng chung + gắn vào CRM khách hàng, hợp đồng.
2. Gắn khung cho đơn từ HRM, phiếu Tài chính, phiếu Kho, Văn thư, Bảo trì, báo giá, đơn hàng.
3. Nhà cung cấp Quy trình, Tài liệu, Lịch; mobile; chuyển liên kết dự án cũ sang kho chung.
