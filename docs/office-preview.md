# Xem trước tệp Office đời cũ qua PDF

Tệp **Word/Excel/PowerPoint đời cũ** (`.doc .xls .ppt .pptx .odt .ods .odp .rtf`) trình duyệt không tự dựng được. Máy chủ chuyển chúng sang **PDF** bằng **Gotenberg** (LibreOffice không giao diện) rồi
khung xem trước dùng chung hiện PDF như mọi PDF khác, trong web lẫn trong **trợ lý máy tính** (PDF dựng bằng blob, không bật hộp Lưu). `docx`, `xlsx`, `csv`, `pdf`, ảnh vẫn dựng tại trình duyệt như cũ (web không xin bản PDF của `docx`/`xlsx`), nhưng máy chủ CŨNG chuyển được `docx`/`xlsx` sang PDF để **ứng dụng di động** xem đúng bố cục (điện thoại không dựng được Word/Excel); tệp nén
(`zip rar 7z`) bấm là tải thẳng về máy.

## Kiến trúc

```text
trình duyệt / trợ lý ──GET /api/v1/chat/attachments/:id/preview──▶ api (core)      ┐ kiểm quyền Y HỆT lấy URL tải; đuôi tệp thuộc
                      ──GET /api/workspace/v1/documents/:id/download?mode=pdf──▶ workspace-api ┘ nhóm chuyển được
                                   │  OfficePreviewConverter (packages/adapters/storage/src/lib/office-preview.ts)
                                   │  1. đã có <khoá gốc>.preview.pdf trong kho?  có ─▶ ký URL inline, xong (không chuyển lại)
                                   │  2. chưa: đọc tệp gốc (≤ 20 MB) ─▶ POST http://office-preview:3000/forms/libreoffice/convert (multipart)
                                   │  3. PDF nhận về ─▶ lưu ở <khoá gốc>.preview.pdf ─▶ ký URL inline (5 phút)
                                   ▼
                      { url, expiresAt, contentType: 'application/pdf', fileName: '<tên gốc>.pdf' }
```

- **`office-preview`** là một container riêng (`infrastructure/office-preview/Dockerfile`, bọc `gotenberg/gotenberg:8.40.0-libreoffice`, ghim phiên bản) chỉ nằm trong mạng nội bộ của compose: **không `ports`,
  không qua gateway**; chỉ `api` và `workspace-api` gọi `http://office-preview:3000`. Không service nào `depends_on` nó, nên container tắt/lỗi chỉ làm tính năng này báo "hãy tải về".
- **Bản PDF được lưu lại** ở khoá dẫn xuất ổn định `<khoá gốc>.preview.pdf` (cùng thư mục tệp gốc nên bị dọn cùng khi xoá công ty; thu hồi tin chat thì xoá luôn). Mọi người xem sau, kể cả ở tiến trình khác,
  dùng lại bản này. Tệp gốc không bao giờ đổi nên không có chuyện bản cũ.
- **Gộp yêu cầu trùng**: nhiều người mở cùng một tệp lúc nó chưa có bản PDF thì chỉ chuyển một lần.
- Nơi dùng: chat nội bộ (`packages/platform/chat`), tệp đính kèm trao đổi công việc (`packages/features/chat/src/lib/work-attachments.tsx`) và tab **Tài liệu** của Workspace
  (`packages/modules/workspace` `mode=pdf`, giao diện `packages/features/workspace/.../document-preview.tsx`). Khung xem trước dùng chung ở `packages/shared/ui/src/lib/file-preview/` bật bằng
  `convertOffice` (không bật thì hành vi cũ: báo tải về).

## Giới hạn

| Hạng mục | Giá trị |
|---|---|
| Tệp nguồn | ≤ **20 MB** (lớn hơn: báo "tải về", không xin chuyển) |
| Thời gian một lần chuyển | cắt ở **60 giây** (Gotenberg `--api-timeout`); ERP chờ tối đa 65 giây |
| Song song | tối đa **2 lần chuyển / tiến trình ERP**, hàng chờ tối đa 20 (đầy thì báo "đang bận"); Gotenberg tự xếp hàng thêm (một LibreOffice, hàng đợi 10, quá thì 503) |
| Thử lại | 1 lần khi Gotenberg trả 503 (đang khởi động lại LibreOffice) |
| LibreOffice | khởi động lại sau mỗi **25** lần chuyển; tự tắt sau **2 phút** rảnh (trả RAM); mở lại khi có tệp mới |
| Bảo mật | không `ports`; `read_only` + `tmpfs /tmp`, `cap_drop: ALL`, `no-new-privileges`; tắt `downloadFrom` và webhook; chặn mọi kết nối ra ngoài của LibreOffice (liên kết/ảnh ở xa trong tệp). Macro: giữ mức mặc định của LibreOffice (chỉ macro ký tin cậy) và không có mạng nên macro/JS không làm được gì |
| Riêng tư | tên gửi cho Gotenberg luôn là `source.<đuôi>` (tên thật không rời hệ thống); nhật ký ERP chỉ ghi đuôi tệp, mã lỗi và thời gian, không ghi tên tệp hay khoá |
| Tài nguyên | trần compose **2 CPU / 2 GB RAM** (gồm `/tmp` 512 MB), `cpu_shares: 256` nhường CPU khi VPS bận |

Lỗi trả về là câu tiếng Việt hiện thẳng trong khung kèm nút **Tải về** (không bao giờ tự tải xuống): "Máy chủ chưa bật xem trước tệp Office…", "Tệp lớn hơn 20 MB…", "Máy chủ đang bận…",
"Không chuyển được tệp để xem trước, hãy tải về." Mã HTTP: 400 (loại không hỗ trợ), 413 (quá 20 MB), 404, 502 (chuyển lỗi), 503 (chưa bật/bận).

## Biến môi trường

| Biến | Nơi đặt | Ý nghĩa |
|---|---|---|
| `OFFICE_PREVIEW_URL` | `api`, `workspace-api` | Địa chỉ **nội bộ** của Gotenberg. Compose (`compose.coolify.yml`, `compose.full.yml`) mặc định `http://office-preview:3000` khi biến **không được đặt**; **đặt rỗng thì TẮT**: máy chủ API không gọi đi đâu, mọi tệp chỉ tải về như cũ. Ngoài compose (`pnpm dev`) không đặt thì tắt. |

Không cần khoá/bí mật nào. Không có migration DB.

### Cách tắt / bật

- **Tắt toàn bộ**: trên Coolify đặt `OFFICE_PREVIEW_URL` = rỗng (và có thể bỏ service `office-preview` khỏi stack nếu muốn nhả RAM). Giao diện vẫn hiện tệp xem được, bấm thì hiện lời báo + nút Tải về.
- **Bật**: bỏ biến đó đi (hoặc đặt `http://office-preview:3000`) và để service `office-preview` chạy.
- Chạy thử cục bộ: `docker build -f infrastructure/office-preview/Dockerfile -t erp-office-preview .`, `docker run --rm -p 13000:3000 erp-office-preview`, đặt `OFFICE_PREVIEW_URL=http://localhost:13000`
  cho API. Kiểm tích hợp: `OFFICE_PREVIEW_TEST_URL=http://127.0.0.1:13000 pnpm --filter @enterprise-platform/adapter-storage exec jest office-preview`.

## Dung lượng và CPU (ước lượng cho VPS dùng chung)

- Lúc rảnh: container ~10 MB RAM, **0% CPU** (LibreOffice chưa chạy hoặc đã tự tắt sau 2 phút; đã đo). Ảnh Docker ~1 GB trên đĩa (LibreOffice + font), kéo một lần.
- Đang chuyển: LibreOffice chiếm ~100-250 MB RAM khi vừa mở (đã đo: tệp `.doc`/`.xls` nhỏ chuyển trong dưới 1 giây), tệp 5-20 MB có thể lên 600 MB-1,2 GB và ~1 vCPU trong vài giây (tệp nhỏ dưới 1 giây, tệp rất nặng tới 60 giây rồi bị cắt). Trần 2 CPU / 2 GB không để nó
  lấn ERP; `cpu_shares` thấp nhường cho các service khác khi máy bận.
- Bản PDF lưu trong kho: thường bằng 10-50% tệp gốc, chỉ tạo cho tệp thật sự có người mở xem.
- Tệp Word/Excel đúng chuẩn mới (`docx`, `xlsx`) KHÔNG đi qua đây nên không tốn tài nguyên này.

## Chưa làm

- Tài liệu công ty (`company-document.service.ts`), hồ sơ lưu trữ (`filing.service.ts`), tệp đính kèm quy trình (`procedure-attachment.service.ts`) và Thư từ: cùng bộ chuyển đổi dùng được nhưng mỗi nơi có hợp đồng
  tải/xem và quyền riêng, cần thêm chế độ `pdf` và bật `convertOffice` ở giao diện tương ứng. Chưa bật nên các nơi đó vẫn báo "tải về".
- Khoá `<khoá gốc>.preview.pdf` chưa được xoá khi xoá một tài liệu Workspace lẻ (chỉ khi thu hồi tin chat hoặc xoá cả công ty); bản PDF mồ côi là rác nhỏ, không lộ ra ngoài vì không có URL nào trỏ tới.
