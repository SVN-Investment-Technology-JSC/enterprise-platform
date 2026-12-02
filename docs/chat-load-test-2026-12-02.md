# Đo tải chat qua đường đi thật (2026-12-02)

Công cụ và cách chạy lại: [tools/load-test/chat/README.md](../tools/load-test/chat/README.md).

## Cách đo

- **Đường đi thật:** HTTP (api) → outbox của tenant → worker → RabbitMQ → realtime-api → WebSocket. Api, worker và realtime-api chạy
  từ bản build; Postgres 16, RabbitMQ 3.13 và Valkey 9 là container tạm trên 127.0.0.1. Không chạm DB thật, không dùng tunnel.
- **Dữ liệu:** 300 người dùng đăng nhập thật và giữ 300 kết nối WebSocket; 1 cuộc chung (~100k tin), 60 nhóm (20 nhóm 50 người,
  20 nhóm 30 người, 20 nhóm 12 người), 1000 chat 1-1; tổng ~500k tin cũ.
- **Máy khách giả** làm đúng như trình duyệt: gộp (debounce 300 ms) rồi làm mới đúng cuộc có tin mới (ghi "đã nhận"), 20% người
  đang mở đúng cuộc đó gọi thêm "đã đọc". Độ trễ vòng lặp của máy đo luôn dưới 50 ms (số đo không bị méo).
- **Độ trễ giao tin** = từ lúc gửi tin (POST) tới lúc máy khác nhận tín hiệu `message.created`, đo ở từng máy nhận.
- Mỗi kịch bản chờ outbox và hàng đợi RabbitMQ cạn rồi mới sang kịch bản sau. Một máy chạy cả tải lẫn dịch vụ (20 lõi), mạng loopback.
- "Trước" là commit gốc `3fd6dd00` (build riêng), "sau" là nhánh `perf/chat-load-test-2026-12-02`, cùng máy đo, cùng dữ liệu.

## Phát hiện và số đo trước/sau

### 1. Relay outbox của worker chỉ phát tối đa 50 sự kiện mỗi giây (nghiêm trọng)

Mỗi tick (1 giây) relay lấy một lô 50 sự kiện, mỗi sự kiện chờ broker xác nhận riêng và một câu UPDATE riêng. Tín hiệu chat
(tin mới, đã nhận, đã đọc) đều đi qua đường này nên mọi đợt dồn việc làm tin chat đến trễ hàng chục giây.

| Tình huống | Trước | Sau |
|---|---|---|
| 300 người mở chat cùng lúc, rồi một tin gửi vào cuộc chung: tin tới 95% người sau | **76,8 giây** (outbox dồn 3.416 sự kiện) | **1,6 giây** (outbox không dồn) |
| Cuộc chung 20 tin/giây: giao tin p50 / p95 | 4,3 s / 8,8 s, **mất 24%** trong thời gian đo | 0,11 s / 0,21 s, không mất |
| Nhóm 50 người, 20 nhóm × 1 tin/giây: giao tin p50 / p95 | 14,1 s / 16,4 s, **mất 90%** | 0,36 s / 0,48 s, không mất |
| Outbox cạn sau kịch bản | 45 giây trở lên (còn 2.800–3.700 sự kiện) | dưới 1 giây |
| Rút cạn 5.000 sự kiện giả | ~100 giây (50/giây) | ~2 giây (~2.500/giây) |

Sửa: relay phát cả lô bằng MỘT lần xác nhận (`publishBatch`, lỗi thì lùi về từng sự kiện), ghi trạng thái bằng một UPDATE cho cả lô,
phát liên tục tới khi hết sự kiện (`flushUntilDrained`, lô 200, tối đa 0,8 giây mỗi tick) và có thêm vòng relay riêng 200 ms
để tin không chờ nhịp tick 1 giây (độ trễ giao tin cuộc chung p50 ~0,6 s xuống ~0,04–0,14 s).

### 2. Consumer push chat làm kẹt pool kết nối của worker (nghiêm trọng)

Mỗi sự kiện của consumer giữ HAI kết nối tenant cùng lúc (IdempotentInbox giữ một kết nối trong giao dịch, handler cần thêm kết
nối khác) nhưng pool chỉ có 4 kết nối còn prefetch là 8. Dưới tải, cả 4 kết nối ở trạng thái `idle in transaction` chờ nhau tới hết
hạn ("timeout exceeded when trying to connect"), đồng thời relay outbox cũng không lấy được kết nối nên **tín hiệu realtime
của chat dừng hẳn**: sau đợt cuộc chung 20 tin/giây outbox còn 462 và hàng đợi còn 370 sự kiện, 300 giây sau vẫn không cạn.

Sửa: prefetch của consumer push chat 8 → 2 (`WORKER_CHAT_PUSH_PREFETCH`), pool tenant của consumer 4 → 8
(`WORKER_MAX_CONNECTIONS_PER_TENANT`), và relay outbox dùng pool RIÊNG 2 kết nối (`WORKER_RELAY_CONNECTIONS_PER_TENANT`) nên
consumer kẹt cũng không chặn được tín hiệu realtime. Sau sửa, outbox cạn trong 0,4 giây sau mỗi kịch bản.

### 3. Tín hiệu "đã nhận" gửi cho cả nhóm (nghiêm trọng ở nhóm lớn)

Mỗi lần ai đó mở cuộc có tin mới, hệ thống phát tín hiệu "đã nhận" tới mọi thành viên, dù chỉ người ĐÃ GỬI tin mới cần biết
(dấu ✓✓ nằm trên tin của họ). Nhóm 50 người: mỗi tin sinh ~49 tín hiệu × 49 người nhận.

| 20 nhóm 50 người × 1 tin/giây, 20 giây | Trước | Sau |
|---|---|---|
| Tín hiệu `delivered` nhận được | **778.904** | **19.368** (giảm 40 lần) |
| CPU realtime-api (trung bình / đỉnh) | 108% / 128% (nghẽn một lõi) | 37% / 51% |

Sửa: `markDeliveredWithSenders` (chat.store.ts) trả thêm những người đã gửi tin vừa được nhận; chỉ gửi tín hiệu cho họ. Dấu ✓✓ trên
tin của người gửi vẫn hiện như cũ; thành viên khác không còn nhận tín hiệu thừa (giao diện vốn bỏ qua tín hiệu này ở danh sách).

### 4. Pool kết nối DB của api cho chat lõi quá nhỏ (trung bình)

`CORE_TENANT_POOL_SIZE` mặc định 6. Nhóm 50 người × 20 nhóm: pool 6 → 20 làm POST gửi tin p50 535 ms → 24 ms và giao tin p50
318 ms → 144 ms. Mặc định mới là 12 (biến vẫn chỉnh được). **Khi nâng, cần tăng `max_connections` của Postgres** (tenant-db trong
compose đang dùng mặc định 100).

### 5. Debounce của trình duyệt bị "đói" khi tin tới dồn dập (trải nghiệm)

Debounce cuối 300 ms: cuộc chung từ khoảng 10 tin/giây trở lên thì danh sách (số chưa đọc) không cập nhật cho tới khi cuộc chung
im lặng (đo được: ở 40–80 tin/giây mỗi máy chỉ làm mới 1 lần trong cả 15 giây). Sửa: `refreshDelay` chặn trần chờ 2 giây
(chat-refresh-plan.ts, chat-context.tsx).

### 6. Không sửa, ghi nhận

- **Tìm tin** (ILIKE trên cuộc chung ~100k tin): p50 ~0,8–1,0 s khi 300 người tìm cùng lúc (có khớp hay không khớp đều quét). Với cuộc chung
  vài trăm nghìn tin trở lên nên thêm chỉ mục `pg_trgm` (cần quyền tạo extension, chậm thêm mỗi lần gửi tin): chưa làm.
- **Trang tin** 60 yêu cầu song song: p50 ~100 ms, p95 ~0,8 s (xếp hàng chờ kết nối DB).
- **Mở chat đồng loạt** (300 người, mỗi người nhiều cuộc còn tin chưa nhận): danh sách p50 0,55 s, p95 0,69 s; tải hết trong 0,7 giây.
  Nối lại WebSocket đồng loạt: 300/300 kết nối lại trong 0,2–0,7 giây, không lỗi.
- **Api một tiến trình Node** bão hoà ở khoảng 1.000 yêu cầu/giây (CPU ~100%), chủ yếu là ghi/đọc socket tới Postgres (nhiều truy vấn
  nhỏ mỗi yêu cầu). Mỗi tin vào nhóm 50 người kéo theo ~49 lần làm mới của các máy khác.

## Kết quả sau sửa (300 người trực tuyến, 1 bản api, 1 worker, 1 realtime-api)

| Kịch bản | Giao tin p50 / p95 | API (POST gửi tin p50) | CPU api / realtime / worker (TB) |
|---|---|---|---|
| Cuộc chung 5 tin/giây | 35 ms / 218 ms | 10 ms | 8% / 3% / 2% |
| Cuộc chung 20 tin/giây | 110 ms / 205 ms | 9 ms | 7% / 8% / 3% |
| Cuộc chung 40 tin/giây | 137 ms / 211 ms | 8 ms | 10% / 11% / 4% |
| Cuộc chung 80 tin/giây (24.000 tín hiệu/giây tới máy khách) | 143 ms / 211 ms | 9 ms | 18% / 23% / 7% |
| 20 nhóm 50 người × 1 tin/giây | 361 ms / 478 ms | 383 ms | 64% / 37% / 4% |
| Hỗn hợp: cuộc chung 5/s + 20 nhóm + gõ + đọc trang | 73 ms / 109 ms | 32 ms | 21% / 11% / 2% |
| 20 nhóm × 3 tin/giây (60 tin/giây vào nhóm) | 999 ms / 1.328 ms | **2,4 s** | **94% / 52%** / 9% (api nghẽn) |
| 40 nhóm × 2 tin/giây (80 tin/giây vào nhóm) | 1.086 ms / 2.218 ms | **3,0 s** | **101% / 56%** / 10% (api nghẽn) |

## Kết luận

- **Chịu được:** 300 người trực tuyến cùng lúc, cuộc chung tới ~80 tin/giây với độ trễ giao tin ổn định ~0,15 s (p95 ~0,2 s); nhóm 50 người
  khoảng 20–25 tin/giây tổng cộng (20 nhóm hoạt động đồng thời) với p95 dưới 0,5 s. Mức dùng thực tế của một công ty cỡ này
  (vài chục nghìn tin mỗi ngày, trung bình dưới 1 tin/giây, đỉnh vài tin/giây) thấp hơn các ngưỡng này nhiều lần.
- **Gãy ở đâu trước:** api (một tiến trình Node, ~1.000 yêu cầu/giây) khi nhiều nhóm lớn nhắn dồn dập, khoảng 40–60 tin/giây vào các
  nhóm 50 người; sau đó tới realtime-api (một lõi, khoảng 30–40 nghìn lần phát mỗi giây). Trước các sửa này, hệ thống gãy ở mức
  vài chục tin/giây trong đợt dồn (relay 50 sự kiện/giây) và có thể **đứng hẳn** khi worker kẹt pool.
- **Việc cần trước khi cả công ty dùng (đã làm trong nhánh này):** relay theo lô và vòng relay nhanh, tách pool relay, hạ prefetch push,
  "đã nhận" chỉ báo cho người gửi, nâng pool api. **Phải deploy cùng lúc api và worker** (thay đổi ở cả hai).
- **Nên làm tiếp (chưa làm, có ước lượng):**
  1. Tăng `max_connections` của tenant-db trong compose lên ~300 và đặt `CORE_TENANT_POOL_SIZE` theo tải (0,5 ngày, cần quyết định vận hành).
  2. Chạy 2 bản api (hoặc cluster) nếu có nhiều nhóm lớn hoạt động cùng lúc; realtime-api đã hỗ trợ nhiều bản qua Redis Streams nhưng chưa đo (1 ngày để đo).
  3. Giảm số lần làm mới mỗi tin: gắn số chưa đọc mới vào tín hiệu hoặc cho máy khách tự tăng số chưa đọc tại chỗ thay vì gọi API (2–3 ngày, đổi giao thức).
  4. `pg_trgm` cho tìm tin khi cuộc chung vượt ~1 triệu tin (0,5 ngày, cần quyền extension).
  5. Cache phiên 5 giây trong `verifyTenantSession` (bớt 1 truy vấn DB nền tảng mỗi yêu cầu, ~10% CPU api) cân nhắc kỹ vì thu hồi phiên sẽ trễ tới 5 giây.
- **Chưa đo:** WebSocket qua mạng và nginx thật (TLS, giới hạn kết nối), nhiều bản realtime-api, chat công việc (Workspace) và push điện thoại,
  chạy nhiều giờ (rò bộ nhớ), tải 1.000+ người dùng. Số CPU tuyệt đối phụ thuộc máy đo (20 lõi, loopback).

## Thay đổi hành vi và triển khai

- `delivered` chỉ gửi cho người gửi tin; không đổi giao diện của người gửi.
- Biến môi trường mới (đều có mặc định): `WORKER_OUTBOX_BATCH_SIZE` (200), `WORKER_OUTBOX_DRAIN_BUDGET_MS` (800),
  `WORKER_OUTBOX_FAST_INTERVAL_MS` (200, 0 là tắt vòng nhanh), `WORKER_RELAY_CONNECTIONS_PER_TENANT` (2), `WORKER_CHAT_PUSH_PREFETCH` (2),
  `WORKER_MAX_CONNECTIONS_PER_TENANT` (4 → 8), `CORE_TENANT_POOL_SIZE` (6 → 12).
- Kết nối Postgres tăng: mỗi tenant đang hoạt động thêm tối đa ~6 kết nối ở worker (pool consumer 4 → 8, thêm pool relay 2) và +6 ở mỗi bản api.
- Không có migration.
