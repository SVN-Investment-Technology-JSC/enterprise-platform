# Lưu trữ chat: đo thật và khuyến nghị (2026-12-02)

Câu hỏi: chat sẽ rất nhiều tin, lưu thế nào cho nhẹ nhất; JSON có nhẹ nhất không?

Cách đo: Postgres 16 tạm, **2 triệu tin** giả lập, mỗi phương án nạp cùng một dữ liệu (script ở `tools/load-test/chat-storage/`).
Không kết nối DB thật nên **chưa biết dung lượng chat thật hiện nay**.

## Kết luận ngắn

1. **JSON không nhẹ hơn.** Gộp mọi thứ vào một cột JSONB chỉ giảm **5%** (1086 → 1028 MB), đổi lại mất ràng buộc, mất chỉ mục tìm tệp, và thêm một cảm xúc cũng phải ghi lại cả dòng tin. Tách bảng chuẩn hoá còn **nặng hơn 3%**.
2. **Cái đang tốn dung lượng nhất không phải nội dung tin mà là chỉ mục chống gửi trùng `client_id`.** Nó chiếm **233 MB trên 1086 MB (21%)**, thêm cột `client_id` trong dòng tin khoảng 72 MB nữa. Chuyển việc này sang một bảng khoá tạm giữ 1–2 ngày thì **giảm 27%** dung lượng và giảm 22% lượng ghi WAL, mà không đổi cách người dùng thấy chat.
3. Mỗi tin hiện tốn **khoảng 570 byte** trong DB (cả chỉ mục, cảm xúc, tệp). 30.000 tin/ngày là khoảng **6 GB/năm**; 500.000 tin/ngày (5000 người) khoảng **100 GB/năm**. DB không phải nút thắt; **tệp đính kèm trong kho S3 mới là phần lớn dung lượng** (xem mục 5).
4. Không cần phân vùng, tách bảng nóng/lạnh hay nén đặc biệt ở quy mô này. Truy vấn trang tin 200 dòng chỉ **1,6–2,9 ms** ở 2 triệu tin.
5. Việc đáng làm: (a) bảng khoá tạm thay `client_id`, (b) chỉ mục trigram để tìm tin nhanh, (c) gỡ chỉ mục "tin có liên kết" đang chặn tối ưu HOT khi sửa/xoá tin. Chi tiết ở mục 7.

## 1. Hiện trạng (đọc từ migration và code)

| Bảng | Điểm đáng chú ý |
|---|---|
| `chat_schema.messages` (chat lõi) | id `uuid` ngẫu nhiên; `client_id varchar(64)` (trình duyệt gửi `crypto.randomUUID()` dạng chữ, 36 ký tự); `mentions uuid[]`; `system_event jsonb` (chỉ tin hệ thống); `kind varchar(16)`; 2 cột bool; 2 cột `timestamptz`; `body` tối đa 5000 ký tự |
| Chỉ mục của `messages` | khoá chính; `(conversation_id, created_at DESC, id DESC)`; duy nhất `(conversation_id, sender_id, client_id)` một phần; GIN `mentions`; `reply_to_id` một phần; "tin có liên kết" (regex `body ~* 'https?://'`) một phần |
| `attachments`, `reactions`, `pinned_messages` | bảng riêng; `storage_key varchar(700) UNIQUE` (khoá kho S3, khoảng 130 ký tự); cảm xúc khoá `(message_id, user_id)` |
| `members` | mốc đã đọc / đã nhận **theo người** (không lưu theo từng tin), nên nhóm đông không nhân bản dữ liệu |
| Workspace `chat_messages` | cùng kiểu: `mentions uuid[]`, `attachment_document_ids uuid[]`, chỉ mục `parent_id` **đầy đủ** (95% là NULL) |
| Tệp | nằm trong kho S3, bảng chỉ giữ khoá và thông tin tệp (~750 byte/tệp) |

Tin bị xoá: chat lõi `recallMessage` **xoá nội dung, nhắc tên, cảm xúc và tệp đính kèm** (trả khoá để xoá khỏi kho). Workspace `softDeleteMessage` xoá nội dung và nhắc tên; tôi **không thấy** nó xoá cảm xúc, ghim hay danh sách tài liệu đính kèm của tin đó. Cả hai giữ lại "cái vỏ" (khoảng 260 byte).

## 2. Dữ liệu giả lập

2 triệu tin, 300 người, 1.200 cuộc (1 cuộc chung ≈ 9% số tin; phân bố rất lệch). Độ dài tin trung vị 44 ký tự, trung bình 68, dài nhất 3.889 (chỉ 61 tin trên 2.000 ký tự). 1% tin hệ thống, 2% đã xoá, 10% có nhắc tên, 5% trả lời, 5% có tệp (97 nghìn tệp), 2,9% có cảm xúc (116 nghìn lượt). Văn bản không có đường dẫn, nên chỉ mục "tin có liên kết" rỗng (trong thực tế sẽ lớn hơn chút).

## 3. So sánh phương án lưu tin (2 triệu tin, cả bảng tệp và cảm xúc)

| Phương án | Tổng | Byte/tin | So hiện tại | Trong đó: dòng tin / chỉ mục |
|---|---|---|---|---|
| **a_current** (đúng migration hiện có) | 1086 MB | 569 | – | 520 / 530 MB |
| a1: id bigint | 998 MB | 523 | −8% | 502 / 463 |
| a2: id uuid v7 | 1068 MB | 560 | −2% | 520 / 513 |
| a3: chỉ mục gọn (GIN một phần, chỉ mục client hẹp) | 1043 MB | 547 | −4% | 520 / 485 |
| **a6: bỏ `client_id`, dùng bảng khoá tạm** | **797 MB** | **418** | **−27%** | 448 / 297 |
| a4: bigint + sắp lại cột + `kind` smallint + bảng khoá tạm | 700 MB | 367 | −36% | 423 / 227 |
| a5: a4 + phân vùng theo tháng | 699 MB | 367 | −36% | 424 / 226 |
| b: gộp mọi thứ vào JSONB | 1028 MB | 539 | −5% | 545 / 533 |
| c: cột thường + JSONB cho tệp và cảm xúc | 1039 MB | 545 | −4% | 560 / 530 |
| d: nhắc tên ra bảng riêng | 1114 MB | 584 | +3% | 485 / 520 (+162 MB bảng con) |

Chỉ mục lớn nhất của phương án hiện tại: duy nhất `client_id` **233 MB**, `(conversation_id, created_at, id)` 204 MB, khoá chính 79 MB. GIN nhắc tên chỉ 10 MB (mảng rỗng gần như không tốn).

Độ trễ (p50, ms; 2 triệu tin; cache nóng; cuộc "giữa" có 20 nghìn tin, cuộc chung 188 nghìn):

| Phương án | Trang 200 tin | Trang cuộc chung | Đếm chưa đọc 40 cuộc | Ghi 1 tin | Xoá mềm 1 tin | Xoá 1 cuộc 20 nghìn tin |
|---|---|---|---|---|---|---|
| a_current | 2,9 | 1,4 | 8,2 | 0,09 | 0,09 | 1017 ms |
| a6 (bỏ client_id) | 2,8 | 1,5 | 6,7 | 0,08 | 0,09 | 764 ms |
| a4 | 1,6 | 1,3 | 9,9 | 0,08 | 0,09 | 648 ms |
| a5 (phân vùng) | 2,5 | 1,4 | 7,5 | 0,05 | **0,54** | bỏ cả tháng: **15 ms** |
| b (JSONB) | 0,45 | 0,32 | 11,8 | 0,07 | 0,07 | 89 ms |
| c | 0,77 | 0,48 | 3,2 | 0,10 | 0,10 | 327 ms |
| d (bảng nhắc tên) | 2,7 | 1,7 | 5,6 | 0,11 | 0,16 | 934 ms |

Đọc kết quả:

- Phương án JSONB nhanh hơn ở "trang 200 tin" chủ yếu vì **không phải gọi thêm 2 truy vấn lấy cảm xúc và tệp**, không phải vì JSON nhỏ hơn. Cách hiện tại có thể gộp thành một lượt gọi mà không đổi bảng (tôi chưa đo riêng).
- Phân vùng **không giúp** ở đây: nhỏ hơn không đáng kể, tra theo id chậm hơn 6 lần (phải dò mọi phân vùng), trang tin chậm hơn, và mất khoá ngoại. Lợi ích duy nhất là xoá cả tháng cũ trong 15 ms.
- Số "xoá 1 cuộc" của JSONB thấp vì không phải xoá dây chuyền sang bảng cảm xúc và tệp.
- Số "cuộc chung, tìm từ hiếm" dao động 140–630 ms giữa các lần chạy (phụ thuộc cache); không dùng để so sánh phương án.
- Thời gian nạp 2 triệu tin: 33–48 giây; a5 chỉ 11 giây vì không có khoá ngoại (ước tính kiểm tra khoá ngoại tốn khoảng 20 giây/2 triệu tin, suy ra từ chênh lệch giữa a4 và a5).

## 4. Thí nghiệm phụ

| Thí nghiệm | Kết quả |
|---|---|
| **Tìm tin có chỉ mục trigram** (`pg_trgm`, 364 MB bảng) | Chỉ mục **133 MB** (khoảng 66 byte/tin), dựng 13 giây. Tìm từ hiếm trong cuộc chung: 140 → **0,3 ms**; từ hiếm trong 40 cuộc: 610 → **0,3 ms**. Từ phổ biến (nhiều kết quả): 630 → 235–380 ms, vẫn chậm. Ghi 1 tin không chậm đi (0,05–0,09 ms) |
| Nén TOAST, tin dài trung bình 3,8 nghìn ký tự | pglz **131 MB**; lz4 **214 MB** (lz4 nén kém hơn, đẩy dữ liệu ra TOAST). lz4 nhanh hơn khi ghi (12,5 giây so với 14,9 giây). **Không giảm dung lượng** |
| Tin trung bình 885 ký tự | 120 MB cho cả pglz và lz4: dưới ngưỡng 2 KB, Postgres không nén; `toast_tuple_target` hạ xuống 256 **không có tác dụng** (không đổi) |
| BRIN theo `created_at` | 0,1 MB so với 42,9 MB (b-tree), nhưng truy vấn trang tin vẫn phải đi theo `conversation_id`, nên chỉ có ích để quét theo thời gian (lưu trữ, xoá cũ) |
| Workspace: chỉ mục `parent_id` | Đầy đủ **15,6 MB**, một phần (bỏ NULL) **3 MB** (−81%). GIN nhắc tên đầy đủ 4,3 MB, một phần 2,4 MB. Số tuyệt đối nhỏ |
| **Sửa/xoá tin và HOT** (40.000 lần sửa/xoá trên 2 triệu tin) | Chỉ mục hiện tại: **0,4% HOT**. Bỏ chỉ mục "tin có liên kết": 21,6%. Thêm `fillfactor = 90`: **94,7%**. Bỏ luôn GIN nhắc tên: 99,6%. Mỗi lần sửa không HOT phải ghi thêm vào **cả 6 chỉ mục** của bảng và làm phình chúng (3,3 MB/40.000 lần so với 0,1 MB) |

Giải thích HOT: chỉ mục "tin có liên kết" có điều kiện phụ thuộc vào `body` và `is_deleted`, nên **mọi lần sửa nội dung hay xoá** đều coi như đổi cột có chỉ mục và phải cập nhật tất cả chỉ mục. Cách thay: thêm cột `has_link boolean` (tính lúc gửi/sửa) và dùng nó làm điều kiện chỉ mục.

## 5. Quy mô ước tính (mỗi năm, DB)

Giả định số tin/ngày (52 người hiện tại ≈ vài nghìn đến vài chục nghìn):

| Tin/ngày | Tin/năm | Hiện tại (569 B) | Bỏ client_id (418 B) | Bản gọn (367 B) | + chỉ mục tìm tin (+66 B) |
|---|---|---|---|---|---|
| 10.000 | 3,65 triệu | 2,1 GB | 1,5 GB | 1,3 GB | +0,24 GB |
| 30.000 | 11 triệu | 6,2 GB | 4,6 GB | 4,0 GB | +0,7 GB |
| 100.000 | 36,5 triệu | 21 GB | 15 GB | 13 GB | +2,4 GB |
| 500.000 (5.000 người) | 182 triệu | 104 GB | 76 GB | 67 GB | +12 GB |

Đây là ngoại suy tuyến tính từ 2 triệu tin; chưa đo ở 10 triệu trở lên.

**Tệp đính kèm mới là phần lớn.** Giả định 5% tin có tệp, mỗi tệp trung bình 2,5 MB: 30.000 tin/ngày là khoảng 1.500 tệp ≈ **3,7 GB/ngày ≈ 1,4 TB/năm** trong kho S3, gấp hơn 200 lần phần DB cho cùng số tin. Trong DB mỗi tệp chỉ tốn khoảng 750 byte và mỗi lượt cảm xúc khoảng 140 byte. Muốn tiết kiệm dung lượng thật sự, nên nén/thu nhỏ ảnh khi tải lên (ảnh điện thoại 3–8 MB → 300–600 KB) và đặt chính sách lưu giữ cho tệp.

## 6. Lưu giữ và xoá thật

- Nội dung tin đã xoá **được xoá khỏi cột** (không chỉ ẩn ở giao diện), cả chat lõi và Workspace. Tốt.
- Workspace nên xoá thêm cảm xúc, ghim và `attachment_document_ids` của tin bị xoá (chat lõi đã làm).
- Không cần xoá tin cũ tự động ở quy mô này (6 GB/năm cho 30.000 tin/ngày). Nếu sau này cần, phân vùng theo tháng chỉ đáng khi vượt khoảng **100 triệu dòng** hoặc có yêu cầu pháp lý xoá theo thời hạn.
- Tin thu hồi/xoá giữ lại cái vỏ 260 byte để giữ thứ tự và trích dẫn; có thể dọn vỏ không còn được trích dẫn sau N tháng, nhưng tiết kiệm không đáng kể.

## 7. Khuyến nghị theo ưu tiên

| # | Việc | Lợi | Rủi ro / công |
|---|---|---|---|
| **1** | **Chống gửi trùng bằng bảng khoá tạm** `message_client_keys (sender_id, client_id, message_id, created_at)` khoá `(sender_id, client_id)`, dọn bản ghi quá 1–2 ngày (worker); tin mới ghi `client_id = NULL` | −27% dung lượng, −22% WAL, ghi nhanh hơn | Đổi code gửi tin (chat lõi). Cột và chỉ mục cũ giữ lại cho tương thích, bỏ ở đợt sau. Làm **sớm khi dữ liệu còn nhỏ**: dọn dữ liệu cũ (`UPDATE ... SET client_id = NULL` theo lô rồi thu hồi chỗ trống) chỉ rẻ khi bảng còn nhỏ |
| **2** | **Chỉ mục trigram** cho tìm tin | Tìm từ hiếm 140–630 ms → 0,3 ms, giữ nhanh khi bảng lớn lên | Cần quyền `CREATE EXTENSION pg_trgm` (kiểm tra trên DB thật), +66 byte/tin, dựng chỉ mục khoá ghi (xem mục 8) |
| 3 | Thay chỉ mục "tin có liên kết" bằng cột `has_link`, đặt `fillfactor = 90` cho `messages` | Sửa/xoá tin gần như hết làm phình chỉ mục (HOT 0,4% → 95%) | Đổi code ghi `has_link`; `fillfactor` chỉ áp cho dữ liệu mới |
| 4 | Workspace: chỉ mục `parent_id` và GIN nhắc tên thành chỉ mục một phần | −13 MB/2 triệu tin (nhỏ) | Rất ít rủi ro |
| 5 | Workspace: xoá cảm xúc, ghim, danh sách tài liệu khi xoá tin | Đúng nguyên tắc "xoá là xoá luôn" | Đổi code |
| 6 | Nén/thu nhỏ ảnh khi tải lên; chính sách lưu giữ tệp | Giảm chi phí kho S3 lớn nhất | Cần quyết chính sách |

**Không nên làm:**

- Gộp mọi thứ vào JSONB: chỉ −5%, mất khoá ngoại và chỉ mục tìm tệp, sửa một cảm xúc phải ghi lại cả dòng tin và cập nhật mọi chỉ mục.
- Đổi id sang bigint: chỉ −8% nhưng đổi API và ứng dụng di động. Id uuid v7: −2%, bỏ.
- Đổi kiểu cột / sắp lại cột: mỗi thứ dưới 1–2%.
- Nén lz4 hay hạ `toast_tuple_target`: không giảm dung lượng.
- Phân vùng và tách bảng nóng/lạnh: chưa cần; làm chậm tra theo id 6 lần.

### Kế hoạch migration đề xuất (chưa viết, chưa áp)

1. **Đợt A (app + migration thêm):** `CREATE TABLE IF NOT EXISTS chat_schema.message_client_keys ...`; app dùng `INSERT ... ON CONFLICT DO NOTHING` để chống trùng, ghi `client_id = NULL`. Tương thích ngược: bản app cũ vẫn dùng cột cũ.
2. **Đợt B (sau 1–2 bản phát hành):** `DROP INDEX IF EXISTS uq_chat_messages_client; ALTER TABLE ... DROP COLUMN IF EXISTS client_id` (đổi metadata, chỉ cần khoá ngắn với `lock_timeout = '3s'`); dọn dữ liệu cũ theo lô.
3. **Đợt C:** `CREATE EXTENSION IF NOT EXISTS pg_trgm` và chỉ mục trigram; cột `has_link`.

## 8. Rủi ro với migrator của repo

- Migrator **bọc mỗi file trong một transaction** nên **không dùng được `CREATE INDEX CONCURRENTLY`**. Chỉ mục thường khoá **ghi** trong lúc dựng: trigram 13 giây cho 2 triệu tin, tuyến tính theo kích thước. Header mặc định `statement_timeout = '30s'` đủ cho bảng nhỏ; bảng lớn cần nâng timeout hoặc dựng chỉ mục `CONCURRENTLY` bằng tay ngoài migrator rồi để file migration chỉ còn `IF NOT EXISTS` (không làm gì).
- Đây là lý do nên làm các thay đổi chỉ mục **sớm, khi bảng còn nhỏ**.
- `DROP COLUMN` và `DROP INDEX` cần khoá ngắn; luôn đặt `lock_timeout`.
- Đổi kiểu cột hay sắp lại cột phải ghi lại cả bảng: tránh.

## 9. Hạn chế của bài đo

- Dữ liệu giả lập, không phải chat thật; văn bản không có đường dẫn nên chỉ mục "có liên kết" không được đo thật.
- Một máy, Postgres 16 với `fsync=off`; độ trễ ghi tuyệt đối sẽ cao hơn trên đĩa thật, nhưng so sánh giữa các phương án vẫn đúng.
- Cache nóng (dữ liệu vừa nạp); chưa đo truy vấn nguội.
- Mới đo 2 triệu tin; số liệu ở quy mô lớn hơn là ngoại suy.
- Số "tìm từ hiếm trong cuộc chung" dao động mạnh theo cache.
- Phương án phân vùng không có khoá ngoại nên thời gian nạp không so sánh được.
- Lệnh để user tự kiểm dung lượng chat thật (tôi không chạy): `SELECT count(*), pg_size_pretty(pg_total_relation_size('chat_schema.messages')) FROM chat_schema.messages;` và tương tự cho `workspace_schema.chat_messages`.

## 10. Kết quả sau khi áp dụng (2026-12-02)

Đã làm theo khuyến nghị 1–5 (code + migration, **chưa áp vào DB thật**): migration core `0029` (khoá chống gửi trùng tạm, cột `has_link`, trigram) và `0030` (gỡ `uq_chat_messages_client`, `idx_chat_messages_links`), workspace `0048` (chỉ mục `parent_id` một phần, trigram); chat lõi gửi tin dùng bảng khoá, tin mới ghi `client_id = NULL`; Workspace xoá tin dọn đủ cảm xúc, ghim, tài liệu đính kèm, dòng trích. Code chịu được khi migration chưa áp (lùi về cách cũ, tự nhận ra sau tối đa 1 phút khi vừa áp).

Đo lại trên cùng 2 triệu tin giả, **dùng đúng file migration của repo** (phương án `a8_applied` trong `run.mjs`; `a9_applied_lean` = a8 nhưng bỏ trigram để tách tác dụng). Máy dùng chung với các việc khác nên độ trễ nhiễu ±30%; dung lượng và WAL thì chính xác.

| Chỉ số (2 triệu tin) | Trước (a_current) | Sau (a8, đủ trigram) | Sau, không trigram (a9) |
|---|---|---|---|
| **Dung lượng tổng** | 1087 MB (570 B/tin) | **989 MB (518 B/tin), −9%** | **815 MB (427 B/tin), −25%** |
| Bảng tin: dòng / chỉ mục | 495 / 507 MB | 493 / ~410 MB | 443 / 285 MB |
| WAL khi nạp 2 triệu tin | 1813 MB | 3611 MB (trigram gấp đôi) | 1409 MB (−22%) |
| Tìm từ hiếm, một cuộc 20 nghìn tin | 36 ms | **0,2 ms** | 32 ms |
| Tìm từ hiếm, cuộc chung 189 nghìn tin | 165 ms (EXPLAIN: 351 ms) | **0,14 ms (EXPLAIN: 0,3 ms)** | 144 ms |
| Tin phổ biến, cuộc chung | 1,0 ms | 0,8 ms | 0,8 ms |
| Trang 200 tin | 2,6–3,2 ms | 2,4–2,6 ms | 1,6 ms |
| Ghi 1 tin (kèm 1 khoá) | 0,09 ms | 0,12–0,35 ms | 0,13 ms |
| Xoá mềm 1 tin | 0,08–0,11 ms | 0,08–0,26 ms | 0,09 ms |
| Xoá cả cuộc 20 nghìn tin | 910 ms | 940 ms | 845 ms |

Đọc kết quả:

- **Bảng khoá tạm đúng như dự đoán:** bỏ chỉ mục `client_id` và gộp chỉ mục liên kết xuống còn 815 MB, **−25%** (báo cáo ước −27%), WAL −22%, ghi 1 tin chỉ thêm khoảng 0,04 ms cho dòng khoá.
- **Trigram đổi dung lượng lấy tốc độ tìm:** thêm khoảng 175 MB chỉ mục (88 byte/tin, nhiều hơn ước 66 byte vì văn bản thật có nhiều từ) và WAL gấp đôi lúc nạp ồ ạt, nhưng **tìm từ hiếm giảm từ 36–165 ms xuống dưới 0,3 ms** và giữ nhanh khi bảng lớn lên (EXPLAIN dùng `Bitmap Index Scan on idx_chat_messages_body_trgm`). Từ rất phổ biến thì không cần chỉ mục (đã nhanh vì có `LIMIT`). Ghi một tin hơi chậm hơn (0,12 ms, trong khoảng nhiễu) nhưng vẫn rất nhỏ so với việc mạng.
- **Phát hiện khi đo: trigram và HOT mâu thuẫn.** Chỉ mục trigram nằm trên cột `body` nên mọi lần **sửa/xoá nội dung** đều không dùng được HOT dù có `fillfactor = 90` (đo: 0% HOT; bỏ trigram thì 89,8% HOT khi xoá 20.000 tin). Vì vậy migration chỉ đặt `fillfactor = 90` **khi không tạo được trigram** (không đủ quyền tạo extension); có trigram thì giữ mặc định để khỏi tốn thêm khoảng 10% dung lượng (đo: 1042 MB với fillfactor so với 989 MB không). Sửa/xoá chỉ vài phần trăm số tin nên cái giá này nhỏ.
- Chỉ mục `has_link` cho mục "Liên kết" thay chỉ mục điều kiện theo `body` (không còn là lý do chặn HOT); dữ liệu giả không có đường dẫn nên chưa đo được lợi ích thực của nó.
- Workspace: chỉ mục `parent_id` một phần theo đo cũ (15,6 → 3 MB trên 2 triệu tin, −81%); chưa đo lại riêng vì Workspace không có trong bộ seed.

Rủi ro khi áp lên DB thật:

- Dựng chỉ mục (`message_client_keys` nhỏ; `has_link`, trigram, `parent_id` một phần) **khoá ghi** bảng tin trong lúc chạy; migrator bọc mỗi file trong một giao dịch nên không dùng `CREATE INDEX CONCURRENTLY`. Bảng chat hiện còn nhỏ (vài giây); header đặt `lock_timeout = 3s`, `statement_timeout = 60s`.
- `0030` gỡ hai chỉ mục chỉ sau khi `0029` đã có khoá tạm và `has_link`. Bản app **cũ** chạy sau `0030` vẫn chạy nhưng mất bảo đảm duy nhất của `client_id` (tin gửi trùng khi mạng chập chờn có thể thành hai tin) và mục "Liên kết" chậm hơn; cột `client_id` vẫn giữ (bỏ ở đợt sau).
- Không đủ quyền `CREATE EXTENSION pg_trgm` trên DB thật: migration chỉ ghi NOTICE và bỏ qua, tìm tin vẫn chạy như cũ.
- Cách chạy lại bài đo: `node tools/load-test/chat-storage/run.mjs a_current a8_applied a9_applied_lean`.
