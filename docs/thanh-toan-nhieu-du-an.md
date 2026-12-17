# Hồ sơ nhiều dự án: một luồng duyệt, bước Tài chính tách mỗi dự án một phiếu

## Phạm vi

- Một hồ sơ quy trình chia số tiền cho NHIỀU dự án. Luồng duyệt như mọi hồ sơ: mỗi người duyệt một lần cho cả hồ sơ.
- Bật theo cấu hình mẫu quy trình: công tắc **"Tách phiếu theo dự án"** ở bước Tài chính (thiết kế quy trình). Không gắn với tên
  quy trình. Mẫu không bật (kể cả hoàn ứng) giữ nguyên một hồ sơ một dự án một phiếu.
- Không giới hạn số dự án. Mẫu có thể đặt **"Số dự án tối đa"** để chặn lạm dụng (bỏ trống = không giới hạn).
- Bước Tài chính sinh N phiếu (mỗi dự án một phiếu, đúng số tiền dự án đó), cùng thuộc hồ sơ, idempotent.
- Hoàn ứng/tạm ứng: giữ nguyên logic cũ; KHÔNG có liên kết/đối chiếu tạm ứng theo dự án.

## Dữ liệu

### Quy trình (`procedure_schema`, JSON trong snapshot hồ sơ, không cần migration)

- `instance.projectAllocations[]`: `{ key (uuid cố định), projectId, projectCode, projectName?, amount, content?, counterpartyName?,
  counterpartyAccountNo?, counterpartyBank?, voucherDate? }`.
  - Kiểm (dùng chung web và server, `projectAllocationIssues`): ít nhất một dòng, có dự án, không trùng dự án, số tiền nguyên dương,
    không quá `maxProjects`.
  - **Số tiền hồ sơ tự bằng tổng các dòng**: server ghi đè thuộc tính số tiền cấp quy trình mà bước Tài chính đọc (ánh xạ
    `process:<mã>` hoặc mã chuẩn `so_tien`) mỗi lần lưu phân bổ hoặc lưu thuộc tính. Chọn cách này thay vì "kiểm tổng = số tiền" vì
    người dùng không thể nhập lệch, và điều kiện rẽ nhánh theo số tiền vẫn đúng. Mẫu bật tách phiếu bắt buộc có thuộc tính số tiền
    cấp quy trình và không dùng công thức số tiền (chặn lúc công bố).
  - Người nhận/STK/ngân hàng/nội dung/ngày: ô **"Áp dụng cho toàn bộ phiếu"** mặc định bật (dùng giá trị chung của hồ sơ). Bỏ tick thì
    nhập riêng từng dòng; ô riêng để trống vẫn dùng giá trị chung.
- `workspaceLink` giữ nguyên là liên kết công việc chính (dự án dòng đầu), thêm `allocationKey`.
- `extraWorkspaceLinks[]`: công việc ở các dự án dòng 2..N (`allocationKey`, `status`, `workItemId`, `removedAt`...). Hồ sơ cũ không có.
- Bước Tài chính: `financeVoucher.vouchers[]` theo `allocationKey` (`requested | linked | posted | cancelled`). Các trường đơn lẻ cũ
  (`voucherId`, `code`, `amount`) vẫn điền (phiếu dòng đầu còn hiệu lực, tổng tiền) cho ứng dụng cũ.

### Tài chính (`finance_schema.voucher_sources`)

- Cột mới `allocation_key VARCHAR(100) NOT NULL DEFAULT ''` (`''` = phiếu đơn, nguồn Bán hàng). Khoá dòng, chỉ số i/N và dự án nằm ở
  `snapshot.allocation`.
- Unique mới `(tenant_id, instance_id, allocation_key)`; unique cũ `(tenant_id, instance_id)` gỡ ở pha 2.
- Mỗi phiếu hạch toán `alloc_type = PROJECT` cho dự án của dòng (khoá trường hạch toán như phiếu INHERITED cũ), nên tab Tài chính
  của từng dự án và báo cáo theo `alloc_project_id` đúng sẵn: mỗi dự án chỉ thấy phiếu của mình.

### Workspace (`workspace_schema.external_references`)

- Cột mới `allocation_key VARCHAR(100)` (NULL = công việc chính và mọi liên kết cũ). `findByExternalId` chỉ trả công việc chính
  (`allocation_key IS NULL`) nên mọi chỗ cũ (đính kèm, đổi công việc liên kết...) không đổi; `listByExternalId` trả mọi công việc.

## Sự kiện

| Sự kiện | Thay đổi |
|---|---|
| `procedure.step.finance_voucher_requested` | thêm `allocations[]` tuỳ chọn (`key, index, projectId, amount`, người nhận/nội dung đã gộp chung/riêng, `workItemId`). Vắng = 1 phiếu như cũ. |
| `finance.voucher.linked/posted/returned/unposted` | thêm `allocationKey`, `allocationCount` tuỳ chọn. |
| `finance.voucher.cancelled` (MỚI) | Tài chính → Quy trình: huỷ RIÊNG một phiếu của hồ sơ nhiều dự án. |
| `procedure.instance.workspace_link_requested` | thêm `allocationKey` cho công việc ở dự án phụ; Workspace trả `procedure_linked`/`procedure_link_rejected` kèm khoá. |
| `procedure.instance.workspace_link_removed` (MỚI) | Quy trình → Workspace: bỏ một dự án khỏi bảng phân bổ, gỡ công việc của dự án đó. |

Hợp đồng bước Tài chính khai hai bản (Quy trình, Tài chính) như trước; `finance-procedure-contract-parity.spec.ts` (module Tài chính)
bắt lệch kiểu/tên giữa hai bản.

## Hành vi

- **Mở hồ sơ**: form web/app thay ô dự án bằng bảng phân bổ. Dòng đầu là dự án chính (công việc cha, người phụ trách...). Ứng dụng
  cũ không gửi bảng phân bổ cho mẫu đã bật: server trả lỗi "hãy cập nhật ứng dụng".
- **Workspace**: mỗi dự án có một công việc "Theo quy trình" trỏ về cùng hồ sơ (tạo dưới quyền người mở; không phải thành viên dự án
  thì công việc dự án đó bị từ chối, các dự án khác không ảnh hưởng). Kết quả hồ sơ (hoàn thành, mở lại, huỷ hiệu lực, xoá) áp cho mọi
  công việc của hồ sơ. Tài liệu đính kèm chỉ đưa vào công việc chính.
- **Sửa phân bổ** (web, chi tiết hồ sơ): khi hồ sơ ở trước bước Tài chính hoặc bị trả về; người đang xử lý bước hiện tại hoặc quản trị.
  Thêm dòng → thêm công việc; bỏ dòng → gỡ công việc, phiếu nháp của dòng đó bị huỷ khi hồ sơ tới lại bước Tài chính. Không bỏ được
  dòng đầu (dùng "Đổi dự án"), không bỏ/sửa số tiền dòng đã có phiếu ghi sổ, không đổi dự án của dòng đã lưu (xoá rồi thêm dòng).
- **Kế toán**: mỗi phiếu xử lý theo đúng logic phiếu đơn hiện nay (ghi sổ, trả hồ sơ, huỷ, huỷ ghi sổ). Khác biệt:
  - Bước Tài chính đóng khi **mọi phiếu còn hiệu lực đã ghi sổ**.
  - **Huỷ một phiếu chỉ huỷ phiếu đó**, không trả/huỷ hồ sơ, không đụng phiếu khác (phiếu đơn cũ vẫn "huỷ = trả hồ sơ về"). Huỷ phiếu
    chưa ghi sổ cuối cùng khi các phiếu khác đã ghi sổ thì bước đóng ngay. Huỷ hết mọi phiếu (chưa phiếu nào ghi sổ) thì hồ sơ được trả
    về như huỷ phiếu đơn.
  - **Trả hồ sơ** (luật cũ, áp cho cả hồ sơ): các phiếu nháp anh em cùng chờ hồ sơ quay lại; phiếu đã ghi sổ giữ nguyên và được báo lại
    khi hồ sơ tới lại bước. Hồ sơ quay lại thì mọi dòng còn trong bảng có phiếu (dòng có phiếu bị huỷ riêng trước đó nhận phiếu mới).
  - **Huỷ ghi sổ** một phiếu: bút toán đảo, phiếu về nháp. Bước còn chờ thì hồ sơ ở nguyên bước; hồ sơ đã xong thì mở lại về bước Tài
    chính như luật cũ. Các phiếu anh em sang cùng lần kích hoạt mới.
  - Huỷ hiệu lực hồ sơ: đảo mọi phiếu đã ghi sổ, huỷ mọi phiếu nháp; kiểm trước "đảo được không" trên mọi phiếu.
- **Khối Nguồn bên Tài chính**: "Phiếu i/N · dự án" và các phiếu anh em (link).
- **Ngân sách**: dòng vượt ngân sách còn lại của dự án (`budgetVariance` của Workspace) chỉ CẢNH BÁO, không chặn.
- **Trợ lý**: tham số `projectAllocations[]` điền sẵn bảng phân bổ trên form xác nhận.

## Migration

| File | Pha | Đăng ký | Nội dung |
|---|---|---|---|
| `migrations/tenant/finance/0016-voucher-sources-allocation-key.sql` | 1 | có | thêm cột `allocation_key` + unique mới. Chỉ thêm. |
| `migrations/tenant/finance/0017-voucher-sources-drop-instance-unique.sql` | 2 | có (đăng ký 17/12/2026, sau khi pha 1 chạy trên prod) | gỡ unique cũ một hồ sơ một phiếu (nới lỏng). |
| `migrations/tenant/workspace/0052-external-ref-allocation-key.sql` | 1 | có | thêm cột `allocation_key` (NULL). Chỉ thêm. |

Mỗi file một giao dịch (migrator bọc), chạy lại được (`IF NOT EXISTS`/`IF EXISTS`).

## Thứ tự deploy an toàn

1. Merge nhánh, deploy như thường: migrator áp 0016 và 0052 (chỉ thêm cột/index), rồi code mới chạy. Khi unique cũ còn, Tài chính báo
   `splitByProject` = chưa hỗ trợ nên **không mẫu nào công bố được** công tắc tách phiếu; mọi hồ sơ chạy như cũ. Lùi image ở bước này an
   toàn (bản cũ không đọc cột mới).
2. Chạy ổn định, chắc chắn không cần lùi về bản cũ: PR một dòng đăng ký `0017` vào `TENANT_MODULE_MIGRATIONS.finance` (và bỏ khỏi
   `DELIBERATELY_UNREGISTERED`), deploy. Sau đó capabilities báo `splitByProject`, người thiết kế mới công bố được mẫu bật công tắc.
3. Sau bước 2, nếu buộc phải lùi image về bản cũ: hồ sơ nhiều dự án đã có nhiều dòng nguồn; bản cũ chỉ đọc dòng đầu. Tránh lùi, hoặc
   tắt công tắc ở các mẫu trước.

Mobile: app cũ mở mẫu bật công tắc nhận lỗi "cập nhật ứng dụng"; app mới (nhánh `feat/mobile-thanh-toan-nhieu-du-an`) có bảng phân bổ.

## Giới hạn đã biết

- Sửa bảng phân bổ chỉ trên web (app chỉ xem).
- Không đổi được dự án chính bằng bảng phân bổ (dùng "Đổi dự án").
- Công việc dự án phụ không mang công việc cha/người phụ trách/giờ ước lượng của dự án chính.
- Huỷ hiệu lực một công việc ở dự án phụ bên Workspace huỷ hiệu lực cả hồ sơ (như công việc chính).
- Tệp đính kèm của hồ sơ chỉ vào thư mục công việc chính.
- Phân bổ chỉ đến cấp dự án (chưa xuống công việc), nhập số tiền (không %).
- Mở hồ sơ từ trang dự án phụ vẫn thấy đủ N phiếu trong hồ sơ (tab Tài chính của dự án chỉ thấy phiếu của dự án đó).
