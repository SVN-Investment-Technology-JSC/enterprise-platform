# Robot kiểm thử cuộc gọi (end-to-end)

Robot gọi thoại/video tự động giữa nhiều "thiết bị" thử, chạy hoàn toàn trên máy phát triển với hạ tầng thử riêng (không đụng prod, không
dữ liệu thật), để chứng minh tính năng gọi chạy đúng và chạy lại được sau mỗi lần sửa.

## Chạy

```bash
# Từ gốc worktree. Lệnh nặng: luôn chạy qua khoá chung để máy không đơ.
flock /tmp/erp-heavy.lock node tools/call-robot/run.mjs            # mọi kịch bản (~7 phút)
flock /tmp/erp-heavy.lock node tools/call-robot/run.mjs --nhanh    # bỏ kịch bản lâu (~3 phút)
flock /tmp/erp-heavy.lock node tools/call-robot/run.mjs --chi 01,08,22   # chỉ vài kịch bản (theo tiền tố mã)
node tools/call-robot/run.mjs --chuong 20    # thời gian đổ chuông của máy chủ robot (giây, mặc định 15; VPS là 45)
flock /tmp/erp-heavy.lock node tools/call-robot/run.mjs --webhook   # LiveKit gửi webhook sự kiện phòng tới realtime-api (như đặt LIVEKIT_WEBHOOK_URL trên VPS)
node tools/call-robot/run.mjs --don-dep      # xoá container goi-robot-* còn sót (lần chạy bị kill -9)
```

Mã thoát `0` khi mọi kịch bản đạt, `1` khi có kịch bản không đạt/lỗi.

**Yêu cầu** (không tải gì từ mạng, chỉ dùng thứ đã có trên máy):

- Docker với image `erp-livekit:latest` (build từ `infrastructure/livekit/Dockerfile`) và `valkey/valkey:9.1.2-alpine`.
- `node_modules` của monorepo (worktree dùng symlink sang `ERP-int` cũng được): `esbuild`, `typescript`, `playwright-core`, `livekit-client`,
  `livekit-server-sdk`, `socket.io(-client)`, `@nestjs/*`, `redis`.
- Chrome của máy ở `/usr/bin/google-chrome` (đổi bằng biến `ROBOT_CHROME`). Node ≥ 22.

**Tài nguyên**: 1 tiến trình Node (máy chủ + robot), 1 Chrome headless (mỗi thiết bị một tab; nhiều nhất 10 tab ở kịch bản tải), container
Valkey (≤ 256 MB) và LiveKit (≤ 768 MB). Mọi cổng chỉ mở ở `127.0.0.1`; container tên `goi-robot-<lần chạy>-*`, nhãn `goi-robot=1`, luôn bị
xoá khi robot dừng (kể cả lỗi hay Ctrl+C).

## Cái gì thật, cái gì giả

| Thành phần | Trong robot |
| --- | --- |
| realtime-api: `RealtimeGateway` (socket.io + `RedisStreamsIoAdapter`), `RealtimeCalls`, `RealtimeCallsController`, `RealtimeConnectCallsController`, `RealtimePresence`, `RabbitCallPush` | **Thật**, chạy trong Nest ngay trong tiến trình robot, biên dịch bằng TypeScript của repo đúng cấu hình build (decorator metadata giống hệt VPS) |
| Kho cuộc gọi / trạng thái trực tuyến | **Thật**: `RedisCallStore`, `RedisPresenceStore` trên Valkey (container) |
| LiveKit (SFU) | **Thật**: image `erp-livekit` + `entrypoint.sh` và mẫu `infrastructure/livekit/livekit.yaml.tmpl` của worktree (chỉ đổi số cổng để không đụng LiveKit khác trên máy), khoá thử ngẫu nhiên, TURN tắt. `--webhook`: LiveKit gửi webhook (ký thật) qua cầu chuyển nghe ở địa chỉ docker0 tới `RealtimeLiveKitWebhookController` thật |
| Máy khách web | **Thật**: `CallController`, `callApi`, `createLiveKitCallRoom` + `livekit-client`, `BrowserNotificationClient`, `realtime-bus`, `authFetch`, đo đạc `createCallTelemetry` (`POST calls/:id/events`) trong Chrome; lớp vỏ `client/harness.ts` chỉ thay phần React (`CallProvider`/`NotificationCenter`) |
| Máy khách cổng khách ERP Connect | **Thật**: `CustomerCallController`, `customerCallApi` (`client/customer-harness.ts`) |
| Core API (phiên đăng nhập, thành viên hội thoại, danh bạ, Connect) | **Giả** (`src/core-fake.ts`); realtime-api vẫn gọi bằng các máy khách HTTP thật của nó |
| RabbitMQ → worker → FCM/APNs, thẻ cuộc gọi trong DB | **Giả**: bộ phát RabbitMQ bị thay bằng bộ GHI; robot kiểm gói push (`core.call.push.*`) và thẻ cuộc gọi (`core.call.ended` → `callMetaOf` + `callCardText` thật) |
| Micro/camera | Thiết bị giả của Chrome (micro phát tiếng bíp, camera hình chạy) |

"Nghe được" đo bằng `getStats` của WebRTC ở bên NHẬN: gói tiếng vẫn tới VÀ năng lượng tiếng đã giải mã vượt ngưỡng (~ -50 dBFS), lấy mẫu mỗi
100 ms. Kịch bản 01 tự kiểm bộ đo (tắt micro thì bên kia phải "không nghe thấy").

## Kịch bản

| Mã | Nội dung | Điều kiện đạt chính |
| --- | --- | --- |
| 00 | Nest tiêm đủ gateway + chính sách Origin cho controller REST (và gateway cho controller webhook) | REST phát `call.state`, có kiểm Origin |
| 01 | Thoại 1-1: chuông, nghe, nói 6 s, người gọi cúp | chuông ≤ 1,5 s; nghe hai chiều ≤ 2 s; mất tiếng ≤ 1,5 s; bên kia biết kết thúc ≤ 1 s; thẻ "đã nghe" đúng thời lượng ±2 s; dọn sạch |
| 02 | Người nhận cúp | người gọi biết ≤ 1 s, lý do `hangup` |
| 03 | Từ chối | người gọi biết ≤ 1 s, màn "Người nhận đã từ chối", thẻ `declined`, push huỷ chuông `handledBy: self` |
| 04 | Không ai nghe (hết chuông) | kết thúc đúng thời gian chuông, thẻ `timeout`, B "nhỡ", báo cuộc gọi nhỡ |
| 05 | Người gọi huỷ khi đang chuông | máy nhận tắt chuông ≤ 1 s, thẻ `cancelled` |
| 06 | Máy bận | người gọi thấy "bận" ≤ 1,5 s, người bận được báo, cuộc đang nói không ảnh hưởng |
| 07 | Người nhận offline → push được ghi → lên mạng → nhặt `GET /calls/ringing` → nghe | hiện chuông ≤ 2 s sau khi có mạng, nghe hai chiều ≤ 2 s |
| 08 | Hai thiết bị cùng tài khoản: nghe ở máy 1 | máy 2 tắt chuông ≤ 1 s, máy 2 bấm muộn bị từ chối |
| 08b | Hai thiết bị bấm Nhận gần như cùng lúc | đúng một thiết bị trong cuộc, không bị đá qua lại |
| 08c | Máy 1 đang nói, người dùng bấm Nhận ở máy 2 | máy 1 vẫn nói, cuộc không rớt |
| 09 | Hai thiết bị: từ chối ở máy 1 | máy 2 tắt chuông ≤ 1 s |
| 10 | Đua huỷ/nghe 20 lần | 20/20 vòng trạng thái cuối nhất quán, không cuộc "ma", không kẹt |
| 11 | Bấm Nhận hai lần / hai yêu cầu nhận cùng lúc | một phòng, idempotent |
| 12 | Hai người gọi cùng lúc cho một người | một cuộc chuông, một cuộc "bận" |
| 13 | Nhận máy nhưng không vào phòng (app treo), REST và socket | người gọi "Đang kết nối…" (không chạy đồng hồ); tự kết thúc ≤ 30 s `join_timeout`, nhật ký `call.join_timeout`; màn "Không kết nối được" + Gọi lại; thẻ "Không kết nối được", 0 s |
| 14 | LiveKit signal/resume/full reconnect, ép TCP | tiếng trở lại, cuộc không bị cúp, TCP thật |
| 14b | Ép TURN/TLS | bỏ qua: cấu hình thử (và VPS) chưa có TURN/TLS |
| 15 | Rớt socket realtime 5 s / 40 s, offline 8 s | cuộc không bị cúp, tiếng không mất |
| 16 | Video 1-1 | hình + tiếng hai chiều |
| 17 | Nhóm 3 → thêm người thứ 4 → một người rời rồi được mời lại → chủ phòng kết thúc | mọi cặp nghe được nhau ≤ 3 s |
| 18 | Tải 5 cuộc đồng thời | cả 5 cuộc đạt |
| 19 | Web: nhận ở tab → cửa sổ cuộc gọi riêng | nghe hai chiều ≤ 3 s |
| 19b | Web: đóng cửa sổ cuộc gọi khi đang nói (sendBeacon `POST calls/:id/end`) | bên kia biết ≤ 1 s, màn "Cuộc gọi đã kết thúc" |
| 20 | Khung nhúng (trợ lý): cuộc gọi đến khi màn "đã kết thúc" chưa đóng | vẫn đổ chuông |
| 21 | ERP Connect: nhân viên gọi khách | như 1-1 |
| 22 | ERP Connect: khách gọi, 2 nhân viên đổ chuông | nhân viên đổ chuông, người kia tắt chuông khi một người nghe |
| 23 | Người nhận vào phòng chậm 6 s | hai bên "Đang kết nối…" (không đồng hồ), không bị cúp; đồng hồ và `connectedAt` từ lúc có tiếng; thẻ tính từ lúc có tiếng; đo đạc của cả hai máy tới máy chủ (`call.client`), không gói nào bị bỏ; `--webhook`: `participant_joined` của cả hai |
| 24 | Người nhận không vào được phòng (mọi lần nối treo) rồi bấm Gọi lại | B tự thử lại (lần 2, thẻ mới); máy chủ kết thúc `join_timeout` ≤ 32 s; hai bên "Không kết nối được" + Gọi lại; Gọi lại đổ chuông ≤ 1,5 s, nghe hai chiều ≤ 2 s |

## Đọc kết quả

Mỗi lần chạy ghi vào `tools/call-robot/out/<thời điểm>/` (không commit):

- `bao-cao-<thời điểm>.md`: bảng tổng hợp (kịch bản / kết quả / số đo chính / điều kiện không đạt), chi tiết từng kịch bản (số đo, điều kiện,
  quan sát, bằng chứng là dòng thời gian sự kiện của từng thiết bị). Điều kiện ghi **[mục tiêu nhánh sửa]** là hành vi chưa có, đã biết.
- `ket-qua.json`: cùng dữ liệu dạng máy đọc.
- `robot.log`, `server.log` (log Nest + nhật ký vòng đời `CallLifecycle` của realtime-api), `browser-console.log`, `livekit.log` (khi có lỗi).
- `out/moi-nhat.txt`: đường dẫn báo cáo gần nhất.

Báo cáo nền (code đang chạy prod, nhánh `dev/release`) nằm ở `tools/call-robot/baseline/`: `bao-cao-nen.md` (có phần nhận xét các lỗi
robot tìm ra ở đầu) và `ket-qua-nen.json`.

## Chạy trên nhánh khác (ví dụ nhánh sửa)

Robot chỉ có thư mục mới `tools/call-robot/` (không sửa tệp sản phẩm nào), luôn đóng gói từ mã nguồn của **chính worktree đang đứng**:

```bash
git checkout <nhánh-sửa>
git checkout test/goi-robot-e2e -- tools/call-robot     # hoặc cherry-pick các commit của robot
flock /tmp/erp-heavy.lock node tools/call-robot/run.mjs
```

So bảng tổng hợp với báo cáo nền: điều kiện "không đạt" trên prod phải thành "đạt" trên nhánh sửa. Nếu nhánh sửa đổi hợp đồng (tên sự
kiện, trường REST), sửa robot theo trong `client/harness.ts` / `src/scenarios/*`.

## Giới hạn (robot KHÔNG kiểm được)

- App mobile (Flutter), CallKit/PushKit trên iPhone, ConnectionService/thông báo toàn màn hình Android, màn hình khoá, chế độ tiết kiệm pin.
- Push thật (FCM/APNs) và worker: robot chỉ kiểm gói realtime-api phát ra RabbitMQ; thẻ cuộc gọi kiểm bằng hàm thuần của worker/web, không ghi DB.
- Mạng di động thật, NAT/tường lửa công ty, TURN/TLS 443, mất gói/độ trễ thật trên Internet (LiveKit chạy ở 127.0.0.1); rớt mạng chỉ giả lập
  bằng `simulateScenario` của livekit-client, cắt socket, và chế độ offline của Chrome.
- Trợ lý máy tính (Rust/WebView2) và cửa sổ `/call` thật của Next.js: robot chạy đúng mã `CallController` của chúng nhưng không có giao diện
  React, không có popup, không đo thời gian tải ứng dụng web.
- Quyền micro/camera thật, thiết bị cắm/rút, trình duyệt chặn tự phát tiếng (robot chạy Chrome với `--autoplay-policy=no-user-gesture-required`).
- Nhiều replica realtime-api (robot chạy một replica; Valkey/Redis Streams vẫn thật).
- Core API thật (quyền hội thoại, danh bạ) và hạn mức theo gói (`PlatformCallTenantLimits` không dùng).
