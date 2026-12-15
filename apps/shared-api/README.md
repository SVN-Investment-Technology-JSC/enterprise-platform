# shared-api

API của phân hệ **Hệ dùng chung** (`/api/shared`, cổng 3342; giao diện `shared-web`
ở `/modules/shared`, cổng 3010). Phần đầu tiên là **Tài liệu công ty** — kho tài
liệu cấp công ty, tách khỏi tài liệu dự án của Workspace.

- Bảng: `shared_schema` trong DB tenant (`migrations/tenant/shared`).
- Tệp: presigned URL qua MinIO/S3, khoá `tenants/<tenantId>/shared/…`.
- Quyền phân hệ: `shared.read`, `shared.document.write`, `shared.document.delete`
  (lưu trữ, xoá, khôi phục), `shared.manage` (quản trị kho: thấy cả kho, dựng thư
  mục gốc, chuyển thư mục, xem dung lượng, xoá vĩnh viễn).

## Tải lên

- Nhận **mọi định dạng tệp**, tối đa 200 MB một tệp. Kiểu tệp chỉ cần đúng dạng
  `loại/kiểu`; trình duyệt không nhận ra thì lưu `application/octet-stream`.
- URL tải về luôn ký kèm `Content-Disposition: attachment`, nên tệp HTML, SVG…
  không mở thành trang trên tên miền kho. Chỉ PDF và ảnh được xem tại chỗ.
- **Tải cả thư mục** (giao diện: nút chọn thư mục `webkitdirectory`, hoặc kéo thả):
  dựng lại cây thư mục con bằng `POST /v1/folders`, thư mục cùng tên đã có thì nhập
  vào, rồi tải từng tệp như tải lẻ. Tệp đã có trong thư mục (cùng tên tệp, cùng dung
  lượng) thì bỏ qua; tệp hỏng giữa chừng thì lần tải lại thêm phiên bản vào đúng tài
  liệu đã tạo.
- **Kéo thả** tệp, thư mục từ máy: thả lên một thư mục ở cây hay ở bảng là vào thư
  mục đó, thả chỗ trống của bảng là vào thư mục đang mở, thả lên gốc kho thì chọn
  thư mục trong hộp thoại. Thư mục đọc đệ quy (`webkitGetAsEntry`) nên giữ cả thư
  mục rỗng; nút chọn thư mục thì không, vì trình duyệt chỉ trả các tệp. Thả nhiều
  thư mục và tệp lẻ một lúc: mỗi thư mục là một gốc, tệp lẻ vào thẳng thư mục đích.

## Chia sẻ thư mục

Vào được phân hệ **chưa có nghĩa là thấy cả kho**. Một thư mục chỉ hiện với
người được chia sẻ và với chủ sở hữu (người tạo); quản trị kho (`shared.manage`)
và quản trị tenant thấy cả kho. Thư mục người dùng không được vào trả `404` như
không có.

- Chia sẻ cho: **Mọi người**, **Phòng ban** (node đơn vị của sơ đồ tổ chức — gồm
  cả các đơn vị bên dưới), **Chức danh** (người đang giữ chức danh), **Nhân sự**
  (từng người). Mỗi dòng có quyền và thời hạn tuỳ chọn (còn hiệu lực tới hết ngày
  đó, theo giờ Việt Nam). Bảng `shared_schema.folder_shares` (migration 0003).
- Quyền ở một thư mục áp xuống mọi thư mục con, chỉ cộng thêm (thư mục con không
  hẹp hơn thư mục cha được). Thư mục con được chia sẻ riêng thì hiện như một gốc
  trong cây của người được chia sẻ; đường dẫn bắt đầu từ đó.
- Quyền phân hệ là trần: "Sửa" chỉ cho ghi khi có `shared.document.write`, chỉ cho
  xoá khi có `shared.document.delete`.
- Thuộc về phòng ban, chức danh nào đọc từ organization context của Tenant Core
  (`TENANT_CORE_ORGANIZATION_CONTEXT_URL`, service token), giữ 60 giây. Tenant Core
  lỗi thì chỉ còn quyền đích danh, quyền "Mọi người" và thư mục mình tạo — thiếu
  quyền chứ không thừa.

| Quyền ở thư mục | Được làm |
| --- | --- |
| Xem | thấy thư mục, mở và tải tài liệu "Nội bộ" |
| Sửa | thêm tải lên, sửa, tạo thư mục con, khoá, lưu trữ và xoá; thấy tài liệu "Hạn chế" |
| Quản lý (chủ sở hữu có sẵn) | thêm chia sẻ thư mục, mở khoá người khác; thấy tài liệu "Mật" |

| Route | Ý nghĩa |
| --- | --- |
| `GET /v1/folders` | thư mục người dùng được vào, mỗi thư mục kèm `access` (quyền của họ) |
| `GET /v1/folders/:id/shares` | chủ sở hữu, chia sẻ đặt trên thư mục và chia sẻ kế thừa từ thư mục cha |
| `PUT /v1/folders/:id/shares` | thay toàn bộ chia sẻ đặt trên thư mục, thân `{ shares: [{ principalType, principalId?, role, expiresOn? }] }` |
| `GET /v1/directory` | người dùng, phòng ban, chức danh để chọn khi chia sẻ |

## Xoá và Thùng rác

Xoá tài liệu hay thư mục là chuyển vào **Thùng rác** (`deleted_at`), khôi phục
được. Tệp vẫn nằm trong kho nên **vẫn tính vào dung lượng** cho tới khi xoá vĩnh
viễn. "Lưu trữ" là trạng thái riêng, không phải xoá.

| Thao tác | Quyền |
| --- | --- |
| Xoá tài liệu hay thư mục; xem, khôi phục từ Thùng rác | `shared.document.delete` (hoặc quản trị tenant) và quyền Sửa ở thư mục |
| Xoá thư mục gốc, khôi phục thư mục về gốc | thêm `shared.manage` |
| Xoá vĩnh viễn, dọn Thùng rác | `shared.document.delete` **và** `shared.manage` (hoặc quản trị tenant) |

Thùng rác của mỗi người chỉ có những mục nằm ở thư mục họ có quyền Sửa.

- Xoá thư mục kéo cả nhánh và tài liệu bên trong vào Thùng rác một lượt
  (`deleted_batch`); khôi phục cũng cả nhánh. Thư mục còn tài liệu người khác
  đang khoá, hoặc tài liệu người xoá không được xem theo độ mật, thì không xoá được.
- Khôi phục về chỗ cũ. Chỗ đó đã có mục cùng tên thì mục khôi phục thêm hậu tố
  "(khôi phục)"; chỗ cũ không còn thì `409 FOLDER_UNAVAILABLE` và người dùng chọn
  thư mục khác (`targetFolderId`).
- Xoá vĩnh viễn xoá dòng dữ liệu (kèm phiên bản, nhật ký truy cập) rồi xoá tệp
  trong kho theo lô. Kho từ chối thì chỉ ghi log, tệp mồ côi dọn sau. Mỗi lần xoá
  ghi một dòng vào `shared_schema.purge_log` (chỉ ghi thêm).
- Không tự dọn sau một số ngày: Thùng rác chỉ vơi khi có người xoá vĩnh viễn.

| Route | Ý nghĩa |
| --- | --- |
| `DELETE /v1/documents/:id`, `DELETE /v1/folders/:id` | chuyển vào Thùng rác |
| `POST /v1/documents/:id/duplicate` | nhân bản trong cùng thư mục, tệp sao chép ngay trong kho |
| `GET /v1/trash` | các mục đang ở Thùng rác |
| `POST /v1/trash/{folders,documents}/:id/restore` | khôi phục, thân `{ targetFolderId? }` |
| `DELETE /v1/trash/{folders,documents}/:id`, `DELETE /v1/trash` | xoá vĩnh viễn một mục, dọn sạch |

## Hạn mức dung lượng

Một hạn mức chung cho **cả tenant**: tệp của mọi phân hệ (Tài liệu công ty,
Workspace, HRM, Quy trình, Kho, Bảo trì) cộng vào một con số. Platform giữ con
số (`GET /api/platform/internal/v1/tenant-limits/:tenantId`, service token);
phân hệ này đo dung lượng đang dùng và chặn tải lên khi vượt.

| Gói | Dung lượng | Khi vượt |
| --- | --- | --- |
| Chưa gắn gói | 50 GB | chặn tải lên |
| Tiêu Chuẩn (`standard`) | 50 GB | chặn tải lên |
| Doanh Nghiệp (`enterprise`) | 500 GB | chặn tải lên |
| Gói mua thêm | bội 100 GB, cộng dồn | — |

- Cảnh báo từ 80% (thanh trên đầu trang và trang Dung lượng).
- Gói mua thêm: bảng `subscription_schema.tenant_limit_addons` (migration platform 0009).
- Platform không trả lời được thì dùng con số đã biết gần nhất; chưa có thì 50 GB
  và **chỉ cảnh báo**, không chặn, để Platform nghỉ không làm hỏng tải lên.

Biến môi trường: như `workspace-api` (database, platform access, S3,
`TENANT_CORE_ORGANIZATION_CONTEXT_URL`) cộng `PLATFORM_TENANT_LIMITS_URL`.

## Kho lưu trữ ngoài của tenant

Mỗi tenant tự cấu hình được một kho S3 riêng (NAS Synology chạy MinIO, S3, R2…) ở tab
**Dung lượng → Kho lưu trữ ngoài** (quản trị tenant sửa, quản trị kho xem). Bật thì tệp mới
của Tài liệu chung và hồ sơ Văn thư lưu vào kho đó; mỗi phiên bản ghi nơi lưu của nó
(`document_versions.storage_location`), nên tệp cũ vẫn mở được, và chuyển dần sang kho ngoài
bằng nút "Chuyển tệp". Tệp ở kho ngoài không tính vào hạn mức dung lượng của nền tảng.

- `proxy`: trình duyệt tải lên, tải xuống qua `/api/shared/v1/files/<phiếu>`; máy chủ chuyển
  tiếp luồng, không lưu tệp. Kho chỉ cần máy chủ ERP thấy được (mạng nội bộ, Tailscale, VPN).
- `direct`: URL ký sẵn trỏ thẳng tới địa chỉ công khai của kho (https, mở CORS cho tên miền ERP).

Biến môi trường:

- `SHARED_STORAGE_SECRET_KEY`: khoá gốc, ít nhất 32 ký tự. Mã hoá khoá truy cập kho của tenant
  (AES-256-GCM) và ký phiếu chuyển tiếp. Trống thì tính năng tắt. Đổi khoá thì tenant phải nhập
  lại secret key.
- `SHARED_EXTERNAL_STORAGE_ALLOWED_HOSTS`: máy chủ kho được phép, cách nhau dấu phẩy (tên máy,
  `*.đuôi`, IP, CIDR). Có danh sách thì chỉ những máy này (http hay https). Trống thì chỉ kho
  công khai qua https, chặn địa chỉ nội bộ, để tenant không trỏ kho vào dịch vụ của nền tảng.

## Kho NAS (ánh xạ thư mục chia sẻ của NAS)

Tab **Dung lượng → Kết nối NAS** (quản trị tenant sửa): địa chỉ DSM, tài khoản kết nối, các thư mục
chia sẻ ánh xạ vào ERP, chu kỳ đồng bộ. Người dùng thấy mục **Kho NAS**: duyệt, xem, tải, tải lên,
tạo thư mục, đổi tên, xoá trực tiếp trên NAS; tệp không sao chép về ERP.

- Quyền lấy từ NAS: người dùng, nhóm, thành viên, quyền từng thư mục chia sẻ (Không truy cập thắng,
  rồi Đọc/Ghi, rồi Chỉ đọc), đồng bộ theo chu kỳ khi có người mở Kho NAS hoặc bấm Đồng bộ ngay.
  Quyền ACL riêng trên thư mục con chưa đọc được (DSM chặn API ACL); quyền tuỳ chỉnh coi như Chỉ đọc.
- Tài khoản NAS ghép với nhân sự ERP: tự ghép theo thư điện tử hoặc cách đặt tên (tên + chữ đầu họ,
  tên đệm), còn lại ghép tay; ghép tay giữ qua các lần đồng bộ. Chưa ghép thì không vào Kho NAS.
- Quyền ghi tài liệu của phân hệ trong ERP vẫn là trần: NAS cho ghi mà ERP chỉ cho xem thì chỉ xem.
- Tài khoản kết nối phải thuộc nhóm administrators của NAS (DSM chỉ cho quản trị đọc quyền), không
  bật xác minh hai bước. Địa chỉ NAS đi qua cùng danh sách `SHARED_EXTERNAL_STORAGE_ALLOWED_HOSTS`;
  mật khẩu mã hoá bằng `SHARED_STORAGE_SECRET_KEY`.
- Tệp đi qua `/api/shared/v1/files/<phiếu>` như kho ngoài chế độ proxy; tải lên tối đa 5 GB một tệp.
  Nhật ký xem, tải, tải lên, đổi tên, xoá ở `shared_schema.nas_access_logs`.

```bash
pnpm dev:shared
```

## Phát triển cục bộ

### Kho NAS giả lập (chỉ để phát triển, KHÔNG BAO GIỜ bật ở production)

Máy dev không nối được NAS thật (địa chỉ Tailscale) và không có `SHARED_STORAGE_SECRET_KEY` của
production để giải mã mật khẩu NAS. Muốn thử Kho NAS (duyệt, tải, tải lên, liên kết…) thì bật NAS giả:

```bash
SHARED_NAS_DEV_FAKE=1 pnpm dev:shared
```

- Dữ liệu mẫu nằm ở `~/ERP-local/nas-fake/` (đổi bằng `SHARED_NAS_DEV_FAKE_DIR`), tự tạo ở lần chạy đầu;
  mỗi thư mục con là một thư mục chia sẻ (SAVINA, HC NS, KINH DOANH, PHÒNG OM, SVN DTS, THÍ NGHIỆM,
  DL CÁ NHÂN), có tên chứa dấu cách, `( ) & #` và thư mục `@eaDir`. Muốn thêm tệp thì bỏ vào thư mục này
  rồi khởi động lại; xoá thư mục để tạo lại bản mẫu. Mọi thay đổi trong ERP (tải lên, đổi tên, xoá…) chỉ nằm
  trong bộ nhớ, khởi động lại là về như đĩa.
- Chỉ phần nói chuyện với NAS là giả (bỏ qua địa chỉ, tài khoản, mật khẩu). Cấu hình kết nối, tài khoản NAS
  đã ghép và quyền vẫn đọc từ DB như thật, nên thử được "không có quyền" bằng tài khoản chưa ghép.
- Không ghi gì về NAS vào DB: lưu cấu hình NAS, đồng bộ, ghép tài khoản, lưu cấu hình kho ngoài bị chặn;
  nhật ký truy cập chỉ ra log; đồng bộ định kỳ bị tắt (NAS giả không có tài khoản, quyền để đồng bộ).
- Không có `SHARED_STORAGE_SECRET_KEY` thì shared-api tự sinh khoá tạm để ký phiếu tải tệp (mất khi khởi động lại).
- Chốt chặn: bật `SHARED_NAS_DEV_FAKE` khi `NODE_ENV=production` thì shared-api từ chối khởi động. Tuyệt đối
  không đặt biến này trong cấu hình production, staging dùng chung.
