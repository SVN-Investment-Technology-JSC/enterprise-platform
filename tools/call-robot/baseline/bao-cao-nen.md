# Báo cáo NỀN của robot kiểm thử cuộc gọi (mã đang chạy prod)

- Nhánh: `test/goi-robot-e2e` @ `ab8b489d`
- Mã sản phẩm được kiểm: `c002d473 Merge pull request #344` = `origin/dev/release` (mã đang chạy prod); nhánh robot chỉ thêm thư mục `tools/call-robot`.
- Chạy: 2026-12-22T10:36:16.082Z → 2026-12-22T10:42:38.616Z
- Kết quả: **16 đạt**, **10 không đạt**, 0 lỗi, 1 bỏ qua (tổng 27 kịch bản)
- Môi trường: chrome 158.0.8127.88, liveKitImage erp-livekit:latest (mẫu cấu hình của worktree, đổi số cổng), valkey valkey/valkey:9.1.2-alpine, node v24.22.3
- Chuông máy chủ robot: 15 giây (VPS: 45 giây; rút ngắn để kịch bản "không ai nghe" chạy nhanh). Thiết bị mở cùng lúc nhiều nhất: 10.

## Nhận xét (viết tay sau khi chạy, mã prod `dev/release` @ c002d473)

Robot dựng máy chủ gọi thật (realtime-api), Valkey + LiveKit thật, mã gọi web thật trong Chrome; chỉ core API và RabbitMQ/FCM là giả.

### Lỗi thật robot tìm ra

1. **[Nghiêm trọng] REST của cuộc gọi không báo ai cả (Nest tiêm `gateway = undefined`)** — kịch bản 00.
   `RealtimeCallsController` và `RealtimeConnectCallsController` khai `@Optional() private readonly gateway?: RealtimeGateway | null` và
   `origins?: RealtimeOriginPolicy | null`. TypeScript (strictNullChecks, đúng cấu hình build `tsconfig.app.json` / ts-loader `transpileOnly`)
   ghi kiểu `X | null` vào `design:paramtypes` là `Object` (robot in ra: `[Object, RealtimeCalls, Object, Object, Object]`), Nest tìm nhà cung
   cấp `Object`, không có, `@Optional` nên tiêm `undefined`. Hệ quả: mọi thao tác qua REST (`accept`, `decline`, `end`, `heartbeat`, và toàn bộ
   REST của khách Connect) chỉ đổi trạng thái trong Valkey, KHÔNG phát `call.incoming`/`call.state` cho ai. Kiểm Origin ở REST cũng không chạy
   (rủi ro thấp nhờ cookie `SameSite=Lax`). Unit test tự `new` controller, `app.module.spec.ts` chỉ kiểm gateway nên không lộ.
   Hệ quả robot đo được:
   - 03 Từ chối (web từ chối bằng REST): người gọi không nhận `call.state`; chỉ kết thúc vì phòng LiveKit bị xoá → màn **"Bạn đã rời cuộc gọi."**
     thay vì "Người nhận đã từ chối cuộc gọi.".
   - 08 Nghe ở máy 1 → máy 2 (cùng tài khoản) **vẫn đổ chuông** tới khi tự hết giờ; 09 từ chối ở máy 1 → máy 2 đổ chuông thêm ~17 giây (chuông
     của robot 15 giây; trên VPS 45 giây thì ~47 giây).
   - 19b Đóng cửa sổ cuộc gọi (sendBeacon `POST calls/:id/end`) → bên kia thấy "Bạn đã rời cuộc gọi.".
   - 22 SVN Connect, **khách gọi doanh nghiệp (REST): web/trợ lý của nhân viên KHÔNG đổ chuông** (chỉ có push FCM cho điện thoại); chỉ thấy khi
     tab hiện lại/socket nối lại (nhặt `/calls/ringing`). NV1 nghe → NV2 vẫn đổ chuông. Khách cúp → nhân viên thấy "Bạn đã rời cuộc gọi.".
   - 01 người gọi biết "đã nhận" chỉ nhờ lưới an toàn phía web (thấy người nhận trong phòng LiveKit), không phải nhờ `call.state`.
   Sửa gợi ý: `@Optional() @Inject(RealtimeGateway)` / `@Optional() @Inject(RealtimeOriginPolicy)` (hoặc bỏ `| null`) ở hai controller; thêm
   kiểm `module.get(RealtimeCallsController)` có gateway vào `app.module.spec.ts`.

2. **[Nghiêm trọng] Hai thiết bị cùng tài khoản cùng vào một cuộc → đá nhau khỏi LiveKit / cuộc gọi chết** — kịch bản 08, 08b, 08c.
   Máy chủ giữ người tham gia theo NGƯỜI (không theo thiết bị): máy 2 gọi `accept` khi người đó đã `joined` vẫn được `ok` + thẻ vào phòng;
   danh tính LiveKit = userId nên máy vào sau đá máy trước (DUPLICATE_IDENTITY), phía web coi là "mất kết nối" và vào lại.
   - 08b: hai máy bấm Nhận cách nhau ~100 ms → máy vào sau đá máy vào trước khỏi LiveKit; máy bị đá coi là lỗi nối (`abortJoin`) và gửi `end` →
     **cả cuộc gọi kết thúc sau ~0,2 giây** (người gọi thấy "Cuộc gọi đã kết thúc · 00:00"), cả hai máy báo "Không nối được tới máy chủ cuộc gọi.
     Kiểm tra mạng rồi thử lại." (sai lý do). Lần chạy khác thứ tự đảo lại nhưng kết cục như nhau.
   - 08c: máy 1 đang nói, người dùng bấm Nhận ở máy 2 (hộp vẫn còn do lỗi 1) → hai máy **đá nhau mỗi ~1,5 giây không dừng** (10 giây: máy 1 bị
     ngắt 4 lần, máy 2 3 lần), máy 1 mất tiếng tới ~2 giây mỗi lần.
   Lỗi 1 làm lỗi 2 rất dễ xảy ra (máy 2 cứ đổ chuông). Sửa gợi ý: `accept` của người đã `joined` từ thiết bị khác thì trả "đã nhận ở thiết bị
   khác" (hoặc chuyển máy có chủ đích); phía web coi DUPLICATE_IDENTITY là "bị thay thế" (không vào lại, không gửi `end`).

3. **[Trung bình] Trợ lý máy tính (khung nhúng): cuộc gọi đến bị bỏ qua khi màn "đã kết thúc" của cuộc trước chưa đóng** — kịch bản 20.
   `CallController.onIncoming` bỏ qua khi `phase !== 'idle'`; socket có nhận `call.incoming` nhưng không đổ chuông; bấm "Đóng" xong cũng không
   hiện lại (chỉ nhặt khi socket nối lại/tab hiện lại) → nhỡ cả cuộc. Tab web (chế độ launcher) không bị vì cuộc gọi chạy ở cửa sổ riêng.

4. **[Mục tiêu nhánh sửa] Nhận máy mà không vào phòng (app treo)** — kịch bản 13. Nhận bằng REST: người gọi thấy "đã nhận", đồng hồ chạy, im lặng
   **75 giây** (CALL_HEARTBEAT_TTL_MS) rồi "Bạn đã rời cuộc gọi."; thẻ cuộc gọi ghi "Cuộc gọi thoại đi · 1 phút 15 giây" dù không ai nói. Nhận
   bằng socket (app cũ, socket vẫn sống): **không bao giờ tự kết thúc** (> 45 giây theo dõi).

### Ghi nhận (không phải lỗi sản phẩm)
- LiveKit tự nối lại (signal/resume/full) và ép TCP: cuộc không rớt, tiếng trở lại; mỗi lần mất tiếng ~2,1-2,7 giây (14). Offline 8 giây: mất
  tiếng ~2 giây sau khi có mạng (15).
- Rớt socket realtime 5 giây và 40 giây (quá 30 giây chờ): cuộc không rớt nhờ thời gian chờ + nhịp tim REST của bản 17/12 (15).
- Đua huỷ/nghe 20 vòng: 20/20 nhất quán, không cuộc "ma" (10). Tải 5 cuộc đồng thời: đạt (18).

## Tổng hợp

| # | Kịch bản | Kết quả | Số đo chính | Điều kiện không đạt |
| --- | --- | --- | --- | --- |
| 00-tiem-phu-thuoc | Máy chủ: controller REST cuộc gọi nhận đủ gateway + chính sách Origin (DI như bản build thật) | KHÔNG ĐẠT |  | RealtimeCallsController có gateway (REST accept/decline/end/heartbeat phát call.state tới các bên) (gateway = undefined: REST chỉ đổi kho, KHÔNG báo người gọi/thiết bị khác qua socket); RealtimeCallsController có chính sách Origin (chặn trang lạ bấm nhận/từ chối hộ) (origins = undefined: REST không kiểm Origin); RealtimeConnectCallsController có gateway (gateway = undefined); RealtimeConnectCallsController có chính sách Origin (origins = undefined) |
| 01-goi-thoai-1-1 | Gọi thoại 1-1: đổ chuông, nghe, nói 6 giây, người gọi cúp, thẻ cuộc gọi | ĐẠT | Đổ chuông: A bấm gọi → máy B hiện cuộc gọi đến: 13 ms; B bấm nghe → B vào phòng: 191 ms; B bấm nghe → A thấy "đã nhận": 196 ms |  |
| 02-nguoi-nhan-cup | Người nhận cúp máy giữa cuộc | ĐẠT | B bấm nghe → nghe được hai chiều: 793 ms; B cúp → A biết cuộc gọi kết thúc: 15 ms |  |
| 03-tu-choi | Người nhận bấm Từ chối | KHÔNG ĐẠT | B từ chối → A biết: 18 ms | A: màn "Người nhận đã từ chối cuộc gọi." ({"text":"Bạn đã rời cuộc gọi.","reason":"removed"}); A nhận call.state "đã từ chối" qua socket (không có call.state nào tới A sau khi B từ chối) |
| 04-khong-ai-nghe | Không ai nghe máy: hết giờ chuông | ĐẠT | A bấm gọi → hết chuông (máy chủ đặt 15 s): 15.0 s; A bấm gọi → máy B tắt chuông: 15.0 s |  |
| 05-nguoi-goi-huy | Người gọi huỷ khi đang đổ chuông | ĐẠT | A huỷ → máy B tắt chuông: 20 ms; A huỷ → màn A kết thúc: 13 ms |  |
| 06-may-ban | Gọi người đang trong cuộc khác (máy bận) | ĐẠT | C gọi → C thấy "máy bận": 8 ms; A–B: khoảng mất tiếng dài nhất trong lúc C gọi: 101 ms |  |
| 07-offline-roi-online | Người nhận offline lúc gọi (push được ghi) → lên mạng khi còn chuông → nhặt /calls/ringing → nghe | ĐẠT | A bấm gọi → push được phát: 16 ms; B lên mạng → hiện cuộc gọi đến (nhặt GET /calls/ringing): 16 ms; B bấm nghe → nghe được hai chiều: 814 ms |  |
| 08-hai-thiet-bi-nghe | Hai thiết bị cùng tài khoản: cả hai đổ chuông, nghe ở máy 1 → máy 2 tắt chuông, máy 2 không vào được cuộc | KHÔNG ĐẠT | Đổ chuông ở B-may1: 9 ms; Đổ chuông ở B-may2: 9 ms; Máy 1 nghe → máy 2 tắt chuông: không đo được | Máy 1 nghe → máy 2 tắt chuông ≤ 1000 ms (không đo được); Máy 2 báo "Bạn đã nhận cuộc gọi này ở một thiết bị khác." (null); Máy 2 nhận call.state "đã nhận" qua socket; Máy 2 bấm Nhận muộn bị máy chủ từ chối (không cấp thẻ vào phòng) ({"ok":true,"error":null,"token":true}) |
| 08b-hai-thiet-bi-cung-bam-nghe | Hai thiết bị cùng tài khoản bấm Nhận gần như cùng lúc | KHÔNG ĐẠT | A nghe B: khoảng mất tiếng dài nhất (từ giây thứ 3 sau khi bấm nghe): 9120 ms | Đúng MỘT thiết bị ở trong cuộc gọi (0 thiết bị in-call); Không thiết bị nào bị đá qua lại (LiveKit DUPLICATE_IDENTITY) (máy 1 bị ngắt 1 lần, máy 2 1 lần); A nghe B: khoảng mất tiếng dài nhất (từ giây thứ 3 sau khi bấm nghe) ≤ 1500 ms (9120 ms) |
| 08c-may-2-bam-nghe-khi-may-1-dang-noi | Máy 1 đang nói; máy 2 (cùng tài khoản) còn hộp cuộc gọi đến và người dùng bấm Nhận ở máy 2 | KHÔNG ĐẠT | Sau khi bấm Nhận ở máy 2: A mất tiếng B dài nhất (10 s): 700 ms; Sau khi bấm Nhận ở máy 2: máy 1 mất tiếng A dài nhất (10 s): 2200 ms | Sau khi bấm Nhận ở máy 2: máy 1 mất tiếng A dài nhất (10 s) ≤ 1500 ms (2200 ms); Máy 1 không bị đẩy khỏi phòng LiveKit (máy 1 bị ngắt 4 lần, máy 2 3 lần trong 10 giây (hai máy cùng danh tính LiveKit đá nhau)); Máy 2 không vào được cuộc của máy 1 (máy 2: in-call) |
| 09-hai-thiet-bi-tu-choi | Hai thiết bị cùng tài khoản: từ chối ở máy 1 → cả hai tắt chuông | KHÔNG ĐẠT | Máy 1 từ chối → máy 2 tắt chuông: 17.0 s; Máy 1 từ chối → A biết: 14 ms | Máy 1 từ chối → máy 2 tắt chuông ≤ 1000 ms (16967 ms) |
| 10-dua-huy-nghe | Đua: người gọi huỷ đúng lúc người nhận bấm nghe (20 lần) | ĐẠT | Thời gian ổn định chậm nhất sau khi đua: 239 ms |  |
| 11-bam-nghe-hai-lan | Bấm Nhận hai lần (giao diện) và gửi nhận hai lần cùng lúc (giao thức) | ĐẠT | Bấm nghe (2 lần) → nghe được hai chiều: 859 ms |  |
| 12-hai-nguoi-goi-mot-nguoi | Hai người gọi cùng lúc cho một người | ĐẠT | B nghe → nghe được hai chiều với người thắng: 779 ms |  |
| 13-nhan-may-khong-vao-phong | Người nhận bấm nghe nhưng không vào phòng (app treo): hệ thống xử lý thế nào | KHÔNG ĐẠT | Biến thể REST: bấm nghe → máy chủ tự kết thúc cuộc gọi: 75.1 s; Biến thể socket: bấm nghe → máy chủ tự kết thúc cuộc gọi (theo dõi 45 s): không đo được | [mục tiêu] Biến thể REST: cuộc gọi tự kết thúc trong ≤ 30 s (join_timeout) (75 s); [mục tiêu] Biến thể socket: cuộc gọi tự kết thúc trong ≤ 30 s (join_timeout) (sau 45 s vẫn chưa kết thúc) |
| 14-livekit-noi-lai | Gián đoạn mạng LiveKit (signal/resume/full reconnect) và ép đi TCP: tiếng trở lại, cuộc không bị cúp | ĐẠT | signal-reconnect: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A): 2100 ms; resume-reconnect: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A): 2900 ms; full-reconnect: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A): 2300 ms |  |
| 14b-livekit-force-tls | Ép đi TURN/TLS 443 (force-tls) | BỎ QUA |  | Không dựng được: cấu hình thử không có TURN/TLS: cần tên miền + chứng chỉ (LIVEKIT_TURN_TLS_DOMAIN, proxy 443 giải TLS); trên VPS mục này cũng đang TẮT theo docs/internal-calls.md ("TURN/TLS qua 443... chưa làm"). Mạng chỉ mở 443 hiện sẽ không gọi được. |
| 15-socket-realtime-rot | Rớt socket realtime (tiếng LiveKit vẫn tốt): 5 giây và 40 giây (quá thời gian chờ 30 giây) → cuộc gọi không bị cúp | ĐẠT | Mất socket 5 giây: socket nối lại sau khi có mạng: 104 ms; Mất socket 5 giây: mất tiếng dài nhất: 101 ms; Mất socket 40 giây: socket nối lại sau khi có mạng: 105 ms |  |
| 16-video-1-1 | Gọi video 1-1: hình + tiếng hai chiều | ĐẠT | B nghe (xem trước, bật camera) → tiếng hai chiều: 783 ms; B nghe → thấy hình hai chiều: 583 ms; Mất tiếng dài nhất trong cuộc video (4 s): 102 ms |  |
| 17-goi-nhom | Gọi nhóm 3 người, thêm người thứ 4 giữa cuộc, một người rời rồi được mời vào lại, chủ phòng kết thúc cho tất cả | ĐẠT | Nhóm: đổ chuông ở B: 10 ms; Nhóm: đổ chuông ở C: 9 ms; 3 người: người cuối bấm nghe → mọi cặp nghe được nhau (6 cặp): 836 ms |  |
| 18-tai-5-cuoc | Tải: 5 cuộc gọi 1-1 đồng thời (10 thiết bị) | ĐẠT | 5 cuộc: đổ chuông chậm nhất: 12 ms; 5 cuộc: bấm nghe → hai chiều, chậm nhất: 1468 ms; 5 cuộc trong 10 giây: mất tiếng dài nhất: 102 ms |  |
| 19-nhan-qua-cua-so-rieng | Web: nhận ở tab chính → mở cửa sổ cuộc gọi riêng (/call?accept=) → nghe được | ĐẠT | Bấm Nhận ở tab → nghe được hai chiều ở cửa sổ cuộc gọi: 985 ms; A cúp → cửa sổ cuộc gọi biết: 14 ms |  |
| 19b-dong-cua-so-cuoc-goi | Web: đóng cửa sổ cuộc gọi khi đang nói (sendBeacon REST end) → bên kia biết cuộc gọi kết thúc | KHÔNG ĐẠT | B đóng cửa sổ → A biết cuộc gọi kết thúc: 16 ms | A: màn "Cuộc gọi đã kết thúc · mm:ss" (lý do hangup) ({"text":"Bạn đã rời cuộc gọi.","reason":"removed"}); A nhận call.state "đã kết thúc" qua socket |
| 20-goi-den-khi-con-man-ket-thuc | Trợ lý/khung nhúng: cuộc gọi đến ngay sau cuộc trước khi màn "đã kết thúc" chưa đóng | KHÔNG ĐẠT |  | B đổ chuông cuộc của C dù màn "đã kết thúc" cuộc trước còn mở (B ended: cuộc gọi đến bị bỏ qua) |
| 21-connect-nhan-vien-goi-khach | SVN Connect: nhân viên gọi khách → khách nghe → nhân viên cúp | ĐẠT | Nhân viên bấm gọi → máy khách đổ chuông: 8 ms; Khách bấm nghe → nghe được hai chiều: 743 ms; Nhân viên cúp → khách biết: 25 ms |  |
| 22-connect-khach-goi | SVN Connect: khách gọi doanh nghiệp → 2 nhân viên đổ chuông → NV1 nghe → NV2 tắt chuông → khách cúp | KHÔNG ĐẠT | Khách bấm gọi → NV1 đổ chuông (socket): không đo được; Khách bấm gọi → NV2 đổ chuông (socket): không đo được; NV1 nghe → NV2 tắt chuông: không đo được | Khách bấm gọi → NV1 đổ chuông (socket) ≤ 1500 ms (không đo được); Khách bấm gọi → NV2 đổ chuông (socket) ≤ 1500 ms (không đo được); NV1 nghe → NV2 tắt chuông ≤ 1000 ms (không đo được); NV1: màn "Cuộc gọi đã kết thúc" (lý do hangup) ({"text":"Bạn đã rời cuộc gọi.","reason":"removed"}) |

## Bảng số đo

| Kịch bản | Số đo | Giá trị | Ngưỡng | Đạt |
| --- | --- | --- | --- | --- |
| 01-goi-thoai-1-1 | Đổ chuông: A bấm gọi → máy B hiện cuộc gọi đến | 13 ms | ≤ 1500 ms | đạt |
| 01-goi-thoai-1-1 | B bấm nghe → B vào phòng | 191 ms |  |  |
| 01-goi-thoai-1-1 | B bấm nghe → A thấy "đã nhận" | 196 ms | ≤ 1000 ms | đạt |
| 01-goi-thoai-1-1 | B bấm nghe → nghe được hai chiều | 1003 ms | ≤ 2000 ms | đạt |
| 01-goi-thoai-1-1 | Khoảng mất tiếng dài nhất khi đang nói (6 s) | 100 ms | ≤ 1500 ms | đạt |
| 01-goi-thoai-1-1 | A cúp → B biết cuộc gọi kết thúc | 23 ms | ≤ 1000 ms | đạt |
| 02-nguoi-nhan-cup | B bấm nghe → nghe được hai chiều | 793 ms | ≤ 2000 ms | đạt |
| 02-nguoi-nhan-cup | B cúp → A biết cuộc gọi kết thúc | 15 ms | ≤ 1000 ms | đạt |
| 03-tu-choi | B từ chối → A biết | 18 ms | ≤ 1000 ms | đạt |
| 04-khong-ai-nghe | A bấm gọi → hết chuông (máy chủ đặt 15 s) | 15.0 s | ≤ 16500 ms | đạt |
| 04-khong-ai-nghe | A bấm gọi → máy B tắt chuông | 15.0 s | ≤ 16500 ms | đạt |
| 05-nguoi-goi-huy | A huỷ → máy B tắt chuông | 20 ms | ≤ 1000 ms | đạt |
| 05-nguoi-goi-huy | A huỷ → màn A kết thúc | 13 ms | ≤ 1000 ms | đạt |
| 06-may-ban | C gọi → C thấy "máy bận" | 8 ms | ≤ 1500 ms | đạt |
| 06-may-ban | A–B: khoảng mất tiếng dài nhất trong lúc C gọi | 101 ms | ≤ 1500 ms | đạt |
| 07-offline-roi-online | A bấm gọi → push được phát | 16 ms | ≤ 1000 ms | đạt |
| 07-offline-roi-online | B lên mạng → hiện cuộc gọi đến (nhặt GET /calls/ringing) | 16 ms | ≤ 2000 ms | đạt |
| 07-offline-roi-online | B bấm nghe → nghe được hai chiều | 814 ms | ≤ 2000 ms | đạt |
| 07-offline-roi-online | A cúp → B biết | 16 ms | ≤ 1000 ms | đạt |
| 08-hai-thiet-bi-nghe | Đổ chuông ở B-may1 | 9 ms | ≤ 1500 ms | đạt |
| 08-hai-thiet-bi-nghe | Đổ chuông ở B-may2 | 9 ms | ≤ 1500 ms | đạt |
| 08-hai-thiet-bi-nghe | Máy 1 nghe → máy 2 tắt chuông | không đo được | ≤ 1000 ms | **không** |
| 08-hai-thiet-bi-nghe | Máy 1 nghe → nghe được hai chiều với A | 818 ms | ≤ 2000 ms | đạt |
| 08b-hai-thiet-bi-cung-bam-nghe | A nghe B: khoảng mất tiếng dài nhất (từ giây thứ 3 sau khi bấm nghe) | 9120 ms | ≤ 1500 ms | **không** |
| 08c-may-2-bam-nghe-khi-may-1-dang-noi | Sau khi bấm Nhận ở máy 2: A mất tiếng B dài nhất (10 s) | 700 ms | ≤ 1500 ms | đạt |
| 08c-may-2-bam-nghe-khi-may-1-dang-noi | Sau khi bấm Nhận ở máy 2: máy 1 mất tiếng A dài nhất (10 s) | 2200 ms | ≤ 1500 ms | **không** |
| 09-hai-thiet-bi-tu-choi | Máy 1 từ chối → máy 2 tắt chuông | 17.0 s | ≤ 1000 ms | **không** |
| 09-hai-thiet-bi-tu-choi | Máy 1 từ chối → A biết | 14 ms | ≤ 1000 ms | đạt |
| 10-dua-huy-nghe | Số vòng có trạng thái cuối không nhất quán | 0 |  |  |
| 10-dua-huy-nghe | Thời gian ổn định chậm nhất sau khi đua | 239 ms |  |  |
| 11-bam-nghe-hai-lan | Bấm nghe (2 lần) → nghe được hai chiều | 859 ms | ≤ 2000 ms | đạt |
| 12-hai-nguoi-goi-mot-nguoi | B nghe → nghe được hai chiều với người thắng | 779 ms | ≤ 2000 ms | đạt |
| 13-nhan-may-khong-vao-phong | Biến thể REST: bấm nghe → máy chủ tự kết thúc cuộc gọi | 75.1 s |  |  |
| 13-nhan-may-khong-vao-phong | Biến thể socket: bấm nghe → máy chủ tự kết thúc cuộc gọi (theo dõi 45 s) | không đo được |  |  |
| 14-livekit-noi-lai | signal-reconnect: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A) | 2100 ms | ≤ 3000 ms | đạt |
| 14-livekit-noi-lai | resume-reconnect: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A) | 2900 ms | ≤ 3000 ms | đạt |
| 14-livekit-noi-lai | full-reconnect: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A) | 2300 ms | ≤ 5000 ms | đạt |
| 14-livekit-noi-lai | force-tcp: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A) | 2389 ms | ≤ 5000 ms | đạt |
| 15-socket-realtime-rot | Mất socket 5 giây: socket nối lại sau khi có mạng | 104 ms | ≤ 3000 ms | đạt |
| 15-socket-realtime-rot | Mất socket 5 giây: mất tiếng dài nhất | 101 ms | ≤ 1500 ms | đạt |
| 15-socket-realtime-rot | Mất socket 40 giây: socket nối lại sau khi có mạng | 105 ms | ≤ 3000 ms | đạt |
| 15-socket-realtime-rot | Mất socket 40 giây: mất tiếng dài nhất | 109 ms | ≤ 1500 ms | đạt |
| 15-socket-realtime-rot | Offline 8 giây: socket realtime nối lại sau khi có mạng | 118 ms | ≤ 3000 ms | đạt |
| 16-video-1-1 | B nghe (xem trước, bật camera) → tiếng hai chiều | 783 ms | ≤ 2000 ms | đạt |
| 16-video-1-1 | B nghe → thấy hình hai chiều | 583 ms | ≤ 3000 ms | đạt |
| 16-video-1-1 | Mất tiếng dài nhất trong cuộc video (4 s) | 102 ms | ≤ 1500 ms | đạt |
| 17-goi-nhom | Nhóm: đổ chuông ở B | 10 ms | ≤ 1500 ms | đạt |
| 17-goi-nhom | Nhóm: đổ chuông ở C | 9 ms | ≤ 1500 ms | đạt |
| 17-goi-nhom | 3 người: người cuối bấm nghe → mọi cặp nghe được nhau (6 cặp) | 836 ms | ≤ 3000 ms | đạt |
| 17-goi-nhom | Mời thêm → D đổ chuông | 9 ms | ≤ 1500 ms | đạt |
| 17-goi-nhom | 4 người: D bấm nghe → mọi cặp nghe được nhau (12 cặp) | 867 ms | ≤ 3000 ms | đạt |
| 17-goi-nhom | Sau khi C rời: A, B, D mất tiếng dài nhất | 105 ms | ≤ 1500 ms | đạt |
| 17-goi-nhom | C vào lại → mọi cặp nghe được nhau | 829 ms | ≤ 3000 ms | đạt |
| 17-goi-nhom | Chủ phòng kết thúc → B biết | 16 ms | ≤ 1000 ms | đạt |
| 17-goi-nhom | Chủ phòng kết thúc → C biết | 14 ms | ≤ 1000 ms | đạt |
| 17-goi-nhom | Chủ phòng kết thúc → D biết | 15 ms | ≤ 1000 ms | đạt |
| 18-tai-5-cuoc | 5 cuộc: đổ chuông chậm nhất | 12 ms | ≤ 2000 ms | đạt |
| 18-tai-5-cuoc | 5 cuộc: bấm nghe → hai chiều, chậm nhất | 1468 ms | ≤ 3000 ms | đạt |
| 18-tai-5-cuoc | 5 cuộc trong 10 giây: mất tiếng dài nhất | 102 ms | ≤ 1500 ms | đạt |
| 18-tai-5-cuoc | 5 cuộc: cúp → bên kia biết, chậm nhất | 26 ms | ≤ 1000 ms | đạt |
| 19-nhan-qua-cua-so-rieng | Bấm Nhận ở tab → nghe được hai chiều ở cửa sổ cuộc gọi | 985 ms | ≤ 3000 ms | đạt |
| 19-nhan-qua-cua-so-rieng | A cúp → cửa sổ cuộc gọi biết | 14 ms | ≤ 1000 ms | đạt |
| 19b-dong-cua-so-cuoc-goi | B đóng cửa sổ → A biết cuộc gọi kết thúc | 16 ms | ≤ 1000 ms | đạt |
| 21-connect-nhan-vien-goi-khach | Nhân viên bấm gọi → máy khách đổ chuông | 8 ms | ≤ 1500 ms | đạt |
| 21-connect-nhan-vien-goi-khach | Khách bấm nghe → nghe được hai chiều | 743 ms | ≤ 2000 ms | đạt |
| 21-connect-nhan-vien-goi-khach | Nhân viên cúp → khách biết | 25 ms | ≤ 1000 ms | đạt |
| 22-connect-khach-goi | Khách bấm gọi → NV1 đổ chuông (socket) | không đo được | ≤ 1500 ms | **không** |
| 22-connect-khach-goi | Khách bấm gọi → NV2 đổ chuông (socket) | không đo được | ≤ 1500 ms | **không** |
| 22-connect-khach-goi | NV1 nghe → NV2 tắt chuông | không đo được | ≤ 1000 ms | **không** |
| 22-connect-khach-goi | NV1 bấm nghe → nghe được hai chiều với khách | 755 ms | ≤ 2000 ms | đạt |
| 22-connect-khach-goi | NV1 bấm nghe → khách thấy "đã nhận" (đồng hồ chạy) | 145 ms | ≤ 1000 ms | đạt |
| 22-connect-khach-goi | Khách cúp → NV1 biết | 15 ms | ≤ 1000 ms | đạt |

## Chi tiết từng kịch bản

### 00-tiem-phu-thuoc — Máy chủ: controller REST cuộc gọi nhận đủ gateway + chính sách Origin (DI như bản build thật): KHÔNG ĐẠT (0.0 s)

Điều kiện:

- [ ] RealtimeCallsController có gateway (REST accept/decline/end/heartbeat phát call.state tới các bên) — gateway = undefined: REST chỉ đổi kho, KHÔNG báo người gọi/thiết bị khác qua socket
- [ ] RealtimeCallsController có chính sách Origin (chặn trang lạ bấm nhận/từ chối hộ) — origins = undefined: REST không kiểm Origin
- [ ] RealtimeConnectCallsController có gateway — gateway = undefined
- [ ] RealtimeConnectCallsController có chính sách Origin — origins = undefined

Quan sát:

- Nguyên nhân: tham số `@Optional() gateway?: RealtimeGateway | null` và `origins?: RealtimeOriginPolicy | null`. TypeScript (strictNullChecks, đúng cấu hình build của realtime-api) ghi kiểu `X | null` vào `design:paramtypes` là `Object`; Nest tìm nhà cung cấp `Object`, không có, và vì @Optional nên tiêm `undefined`. Kiểm thử đơn vị tự `new` controller nên không lộ. Sửa: thêm `@Inject(RealtimeGateway)` / `@Inject(RealtimeOriginPolicy)` (hoặc bỏ `| null`).

<details><summary>Bằng chứng</summary>

```text
design:paramtypes RealtimeCallsController = [Object, RealtimeCalls, Object, Object, Object]
design:paramtypes RealtimeConnectCallsController = [RealtimeCalls, Object, Object, Object]
```

</details>


### 01-goi-thoai-1-1 — Gọi thoại 1-1: đổ chuông, nghe, nói 6 giây, người gọi cúp, thẻ cuộc gọi: ĐẠT (11.2 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| Đổ chuông: A bấm gọi → máy B hiện cuộc gọi đến | 13 ms | ≤ 1500 ms |
| B bấm nghe → B vào phòng | 191 ms |  |
| B bấm nghe → A thấy "đã nhận" | 196 ms | ≤ 1000 ms |
| B bấm nghe → nghe được hai chiều | 1003 ms | ≤ 2000 ms |
| Khoảng mất tiếng dài nhất khi đang nói (6 s) | 100 ms | ≤ 1500 ms |
| A cúp → B biết cuộc gọi kết thúc | 23 ms | ≤ 1000 ms |

Điều kiện:

- [x] Đổ chuông: A bấm gọi → máy B hiện cuộc gọi đến ≤ 1500 ms — 13 ms
- [x] push "đổ chuông" (FCM) được phát cho B — 1 gói
- [x] B bấm nghe → A thấy "đã nhận" ≤ 1000 ms — 196 ms
- [x] B bấm nghe → nghe được hai chiều ≤ 2000 ms — 1003 ms
- [x] Khoảng mất tiếng dài nhất khi đang nói (6 s) ≤ 1500 ms — 100 ms
- [x] Tự kiểm bộ đo: B tắt micro thì A không nghe thấy B — 0 mẫu "nghe được" khi B tắt micro
- [x] B bật lại micro thì A nghe lại B
- [x] A cúp → B biết cuộc gọi kết thúc ≤ 1000 ms — 23 ms
- [x] A: màn kết thúc "hangup" — {"text":"Cuộc gọi đã kết thúc · 00:09","reason":"hangup"}
- [x] B: màn kết thúc "hangup" — {"text":"Cuộc gọi đã kết thúc · 00:09","reason":"hangup"}
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended
- [x] thẻ cuộc gọi: đã nghe (có answeredAt) — answeredAt=2026-12-22T10:36:18.446Z
- [x] thẻ cuộc gọi: thời lượng ≈ thời gian nói thật (±2 giây) — thẻ 10 s, thực tế 9.9 s
- [x] thẻ cuộc gọi: lý do hangup, A và B đều "left" — ["left","left"]
- [x] không có thông báo "cuộc gọi nhỡ"

Quan sát:

- A biết "đã nhận" qua: KHÔNG có call.state qua socket — A tự suy từ việc B có mặt trong phòng LiveKit / nhịp tim
- Thẻ cuộc gọi: endReason=hangup, answeredAt=2026-12-22T10:36:18.446Z, 10 s, người: left/left; hiển thị: A: "Cuộc gọi thoại đi · 10 giây"; B: "Cuộc gọi thoại đến · 10 giây"

<details><summary>Bằng chứng</summary>

```text
mức tiếng A nghe B: {"first":1797935779430,"last":1797935785430,"bytes":20305,"energy":1.8031794296893469,"packets":180,"samples":6.639999999999903,"level":0.7575344444862702,"peak":1.000000000000011,"lastPacketAt":1797935785430,"count":61}; B nghe A: {"first":1797935779243,"last":1797935785443,"bytes":20108,"energy":1.685532791736999,"packets":175,"samples":6.669999999999902,"level":0.49999084478245975,"peak":1.000000000000011,"lastPacketAt":1797935785443,"count":63}
```

</details>


### 02-nguoi-nhan-cup — Người nhận cúp máy giữa cuộc: ĐẠT (5.1 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| B bấm nghe → nghe được hai chiều | 793 ms | ≤ 2000 ms |
| B cúp → A biết cuộc gọi kết thúc | 15 ms | ≤ 1000 ms |

Điều kiện:

- [x] B bấm nghe → nghe được hai chiều ≤ 2000 ms — 793 ms
- [x] B cúp → A biết cuộc gọi kết thúc ≤ 1000 ms — 15 ms
- [x] A: màn kết thúc "hangup" ("Cuộc gọi đã kết thúc · mm:ss") — {"text":"Cuộc gọi đã kết thúc · 00:03","reason":"hangup"}
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended
- [x] thẻ cuộc gọi: đã nghe, lý do hangup — hangup

Quan sát:

- Thẻ cuộc gọi: endReason=hangup, answeredAt=2026-12-22T10:36:29.633Z, 4 s, người: left/left; hiển thị: A: "Cuộc gọi thoại đi · 4 giây"; B: "Cuộc gọi thoại đến · 4 giây"


### 03-tu-choi — Người nhận bấm Từ chối: KHÔNG ĐẠT (2.1 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| B từ chối → A biết | 18 ms | ≤ 1000 ms |

Điều kiện:

- [x] B từ chối → A biết ≤ 1000 ms — 18 ms
- [ ] A: màn "Người nhận đã từ chối cuộc gọi." — {"text":"Bạn đã rời cuộc gọi.","reason":"removed"}
- [ ] A nhận call.state "đã từ chối" qua socket — không có call.state nào tới A sau khi B từ chối
- [x] B: hết chuông, về rảnh — {"phase":"idle","incoming":null}
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended
- [x] thẻ cuộc gọi: lý do declined, B "declined"
- [x] push huỷ chuông cho các máy khác của B: lý do declined, handledBy self — [{"reason":"declined","handledBy":"self"}]
- [x] không có thông báo "cuộc gọi nhỡ" (B tự từ chối)

Quan sát:

- Thẻ cuộc gọi: endReason=declined, answeredAt=không, 0 s, người: left/declined; hiển thị: A: "Người nhận đã từ chối · Cuộc gọi thoại"; B: "Bạn đã từ chối · Cuộc gọi thoại"

<details><summary>Bằng chứng</summary>

```text
03-tu-choi:A: +18ms lk:connection state=disconnected index=1 | +18ms snap:connection connection=disconnected | +18ms lk:disconnected reason=removed index=1 | +18ms snap:phase phase=ended callId=dfa99574-ae40-4696-a190-7098166f8569 | +18ms snap:ended reason=removed text=Bạn đã rời cuộc gọi. | +18ms snap:participants identities=[]
```

</details>


### 04-khong-ai-nghe — Không ai nghe máy: hết giờ chuông: ĐẠT (16.0 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| A bấm gọi → hết chuông (máy chủ đặt 15 s) | 15.0 s | ≤ 16500 ms |
| A bấm gọi → máy B tắt chuông | 15.0 s | ≤ 16500 ms |

Điều kiện:

- [x] A bấm gọi → hết chuông (máy chủ đặt 15 s) ≤ 16500 ms — 15015 ms
- [x] A bấm gọi → máy B tắt chuông ≤ 16500 ms — 15015 ms
- [x] A: màn "Không ai bắt máy." — {"text":"Không ai bắt máy.","reason":"timeout"}
- [x] B: thông báo cuộc gọi nhỡ — "Cuộc gọi thoại nhỡ từ Người dùng."
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended
- [x] thẻ cuộc gọi: lý do timeout, B "missed"
- [x] push huỷ chuông cho B: lý do timeout — [{"reason":"timeout"}]
- [x] báo "cuộc gọi nhỡ" cho B

Quan sát:

- Thẻ cuộc gọi: endReason=timeout, answeredAt=không, 0 s, người: left/missed; hiển thị: A: "Không trả lời · Cuộc gọi thoại"; B: "Cuộc gọi nhỡ · Cuộc gọi thoại"


### 05-nguoi-goi-huy — Người gọi huỷ khi đang đổ chuông: ĐẠT (2.5 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| A huỷ → máy B tắt chuông | 20 ms | ≤ 1000 ms |
| A huỷ → màn A kết thúc | 13 ms | ≤ 1000 ms |

Điều kiện:

- [x] A huỷ → máy B tắt chuông ≤ 1000 ms — 20 ms
- [x] A huỷ → màn A kết thúc ≤ 1000 ms — 13 ms
- [x] A: màn "Cuộc gọi đã huỷ." — {"text":"Cuộc gọi đã huỷ.","reason":"cancelled"}
- [x] B: thông báo cuộc gọi nhỡ — "Cuộc gọi thoại nhỡ từ Người dùng."
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended
- [x] thẻ cuộc gọi: lý do cancelled, B "missed"
- [x] push huỷ chuông cho B: lý do cancelled — [{"reason":"cancelled"}]
- [x] báo "cuộc gọi nhỡ" cho B

Quan sát:

- Thẻ cuộc gọi: endReason=cancelled, answeredAt=không, 0 s, người: left/missed; hiển thị: A: "Bạn đã hủy · Cuộc gọi thoại"; B: "Cuộc gọi nhỡ · Cuộc gọi thoại"


### 06-may-ban — Gọi người đang trong cuộc khác (máy bận): ĐẠT (4.2 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| C gọi → C thấy "máy bận" | 8 ms | ≤ 1500 ms |
| A–B: khoảng mất tiếng dài nhất trong lúc C gọi | 101 ms | ≤ 1500 ms |

Điều kiện:

- [x] A–B nghe được nhau
- [x] C gọi → C thấy "máy bận" ≤ 1500 ms — 8 ms
- [x] C: màn "Người nhận đang bận" — {"text":"Người này đang trong một cuộc gọi khác.","reason":"busy"}
- [x] B đang nói chuyện vẫn được báo "C vừa gọi lúc bạn đang bận" — "Người dùng vừa gọi thoại cho bạn lúc bạn đang bận."
- [x] thẻ cuộc gọi "máy bận" được ghi — busy
- [x] không push "đổ chuông" cho B khi B bận
- [x] A–B: khoảng mất tiếng dài nhất trong lúc C gọi ≤ 1500 ms — 101 ms
- [x] A–B vẫn trong cuộc gọi — B in-call
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended

Quan sát:

- Thẻ cuộc gọi: endReason=busy, answeredAt=không, 0 s, người: left/busy; hiển thị: C: "Người nhận đang bận · Cuộc gọi thoại"; B: "Cuộc gọi nhỡ · Cuộc gọi thoại"


### 07-offline-roi-online — Người nhận offline lúc gọi (push được ghi) → lên mạng khi còn chuông → nhặt /calls/ringing → nghe: ĐẠT (4.3 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| A bấm gọi → push được phát | 16 ms | ≤ 1000 ms |
| B lên mạng → hiện cuộc gọi đến (nhặt GET /calls/ringing) | 16 ms | ≤ 2000 ms |
| B bấm nghe → nghe được hai chiều | 814 ms | ≤ 2000 ms |
| A cúp → B biết | 16 ms | ≤ 1000 ms |

Điều kiện:

- [x] push "đổ chuông" (FCM) được phát cho B dù B không có socket — ["5468863e-23ee-4c50-b22d-0c222ddad2f2"]
- [x] gói push có đủ callId, hội thoại, loại, người gọi, hạn chuông — {"media":"audio","ringTimeoutMs":15000,"expiresAt":"2026-12-22T10:37:14.143Z"}
- [x] A bấm gọi → push được phát ≤ 1000 ms — 16 ms
- [x] B lên mạng → hiện cuộc gọi đến (nhặt GET /calls/ringing) ≤ 2000 ms — 16 ms
- [x] B bấm nghe → nghe được hai chiều ≤ 2000 ms — 814 ms
- [x] A cúp → B biết ≤ 1000 ms — 16 ms
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended

Quan sát:

- B thấy cuộc gọi qua: nhặt GET /calls/ringing


### 08-hai-thiet-bi-nghe — Hai thiết bị cùng tài khoản: cả hai đổ chuông, nghe ở máy 1 → máy 2 tắt chuông, máy 2 không vào được cuộc: KHÔNG ĐẠT (7.4 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| Đổ chuông ở B-may1 | 9 ms | ≤ 1500 ms |
| Đổ chuông ở B-may2 | 9 ms | ≤ 1500 ms |
| Máy 1 nghe → máy 2 tắt chuông | không đo được | ≤ 1000 ms |
| Máy 1 nghe → nghe được hai chiều với A | 818 ms | ≤ 2000 ms |

Điều kiện:

- [x] Đổ chuông ở B-may1 ≤ 1500 ms — 9 ms
- [x] Đổ chuông ở B-may2 ≤ 1500 ms — 9 ms
- [ ] Máy 1 nghe → máy 2 tắt chuông ≤ 1000 ms — không đo được
- [ ] Máy 2 báo "Bạn đã nhận cuộc gọi này ở một thiết bị khác." — null
- [ ] Máy 2 nhận call.state "đã nhận" qua socket
- [x] Máy 1 nghe → nghe được hai chiều với A ≤ 2000 ms — 818 ms
- [ ] Máy 2 bấm Nhận muộn bị máy chủ từ chối (không cấp thẻ vào phòng) — {"ok":true,"error":null,"token":true}
- [x] Cuộc gọi vẫn của máy 1 (A và B đang nghe) — active
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended

<details><summary>Bằng chứng</summary>

```text
08-hai-thiet-bi-nghe:B-may2: +9ms rt:call.incoming callId=8de5a140-5462-4a5a-9ded-59a4841c2eff ringOn=all ringTimeoutMs=15000 | +9ms snap:incoming callId=8de5a140-5462-4a5a-9ded-59a4841c2eff ringOn=all ringTimeoutMs=15000
```

</details>


### 08b-hai-thiet-bi-cung-bam-nghe — Hai thiết bị cùng tài khoản bấm Nhận gần như cùng lúc: KHÔNG ĐẠT (13.5 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| A nghe B: khoảng mất tiếng dài nhất (từ giây thứ 3 sau khi bấm nghe) | 9120 ms | ≤ 1500 ms |

Điều kiện:

- [ ] Đúng MỘT thiết bị ở trong cuộc gọi — 0 thiết bị in-call
- [ ] Không thiết bị nào bị đá qua lại (LiveKit DUPLICATE_IDENTITY) — máy 1 bị ngắt 1 lần, máy 2 1 lần
- [ ] A nghe B: khoảng mất tiếng dài nhất (từ giây thứ 3 sau khi bấm nghe) ≤ 1500 ms — 9120 ms
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended

Quan sát:

- Sau 12 giây: máy 1 idle, máy 2 idle; phòng LiveKit tạo: máy 1 1, máy 2 1; bị đá khỏi phòng: máy 1 1, máy 2 1

<details><summary>Bằng chứng</summary>

```text
08b-hai-thiet-bi-cung-bam-nghe:B-may1: +2ms act:accept callId=fd9f8d25-6cd3-45b0-91e8-0e8659ab4bfa preview=false | +3ms snap:phase phase=joining | +13ms lk:create index=1 | +16ms lk:connection state=connecting index=1 | +162ms lk:connection state=disconnected index=1 | +162ms lk:disconnected reason=lost index=1 | +169ms snap:phase phase=idle | +169ms snap:error text=Không nối được tới máy chủ cuộc gọi. Kiểm tra mạng rồi thử l
08b-hai-thiet-bi-cung-bam-nghe:B-may2: +105ms act:accept callId=fd9f8d25-6cd3-45b0-91e8-0e8659ab4bfa preview=false | +105ms snap:phase phase=joining | +117ms lk:create index=1 | +121ms lk:connection state=connecting index=1 | +182ms lk:connection state=disconnected index=1 | +182ms lk:disconnected reason=removed index=1 | +191ms snap:phase phase=idle | +191ms snap:error text=Không nối được tới máy chủ cuộc gọi. Kiểm tra mạng rồi thử l
```

</details>


### 08c-may-2-bam-nghe-khi-may-1-dang-noi — Máy 1 đang nói; máy 2 (cùng tài khoản) còn hộp cuộc gọi đến và người dùng bấm Nhận ở máy 2: KHÔNG ĐẠT (15.3 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| Sau khi bấm Nhận ở máy 2: A mất tiếng B dài nhất (10 s) | 700 ms | ≤ 1500 ms |
| Sau khi bấm Nhận ở máy 2: máy 1 mất tiếng A dài nhất (10 s) | 2200 ms | ≤ 1500 ms |

Điều kiện:

- [x] A và máy 1 nghe được nhau
- [x] Sau khi bấm Nhận ở máy 2: A mất tiếng B dài nhất (10 s) ≤ 1500 ms — 700 ms
- [ ] Sau khi bấm Nhận ở máy 2: máy 1 mất tiếng A dài nhất (10 s) ≤ 1500 ms — 2200 ms
- [x] Cuộc gọi vẫn còn (máy chủ active) — active
- [x] Máy 1 vẫn trong cuộc gọi — in-call
- [ ] Máy 1 không bị đẩy khỏi phòng LiveKit — máy 1 bị ngắt 4 lần, máy 2 3 lần trong 10 giây (hai máy cùng danh tính LiveKit đá nhau)
- [ ] Máy 2 không vào được cuộc của máy 1 — máy 2: in-call
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended

Quan sát:

- Máy 2 VẪN còn hộp cuộc gọi đến 4 giây sau khi máy 1 nghe; người dùng bấm Nhận ở máy 2.

<details><summary>Bằng chứng</summary>

```text
08c-may-2-bam-nghe-khi-may-1-dang-noi:B-may1: +64ms lk:connection state=disconnected index=1 | +64ms lk:disconnected reason=lost index=1 | +1571ms lk:create index=2 | +1572ms lk:connection state=connecting index=2 | +1644ms lk:connection state=connected index=2 | +3124ms lk:connection state=disconnected index=2 | +3124ms lk:disconnected reason=lost index=2 | +4631ms lk:create index=3 | +4632ms lk:connection state=connecting index=3 | +4705ms lk:connection state=connected index=3 | +6187ms lk:connection state=disconnected index=3 | +6187ms lk:disconnected reason=lost index=3 | +7694ms lk:create index=4 | +7694ms lk:connection state=connecting index=4 | +7768ms lk:connection state=connected index=4 | +9241ms lk:connection state=disconnected index=4 | +9241ms lk:disconnected reason=lost index=4
08c-may-2-bam-nghe-khi-may-1-dang-noi:B-may2: +3ms act:accept callId=7b200bf3-2059-42fb-9fe4-065828bc35dc preview=false | +3ms snap:phase phase=joining | +13ms lk:create index=1 | +18ms lk:connection state=connecting index=1 | +118ms lk:connection state=connected index=1 | +123ms snap:phase phase=in-call callId=7b200bf3-2059-42fb-9fe4-065828bc35dc | +1594ms lk:connection state=disconnected index=1 | +1594ms lk:disconnected reason=lost index=1 | +3100ms lk:create index=2 | +3101ms lk:connection state=connecting index=2 | +3173ms lk:connection state=connected index=2 | +4656ms lk:connection state=disconnected index=2 | +4656ms lk:disconnected reason=lost index=2 | +6165ms lk:create index=3 | +6166ms lk:connection state=connecting index=3 | +6237ms lk:connection state=connected index=3 | +7716ms lk:connection state=disconnected index=3 | +7716ms lk:disconnected reason=lost index=3 | +9223ms lk:create index=4 | +9223ms lk:connection state=connecting index=4 | +9291ms lk:connection state=connected index=4
```

</details>


### 09-hai-thiet-bi-tu-choi — Hai thiết bị cùng tài khoản: từ chối ở máy 1 → cả hai tắt chuông: KHÔNG ĐẠT (19.2 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| Máy 1 từ chối → máy 2 tắt chuông | 17.0 s | ≤ 1000 ms |
| Máy 1 từ chối → A biết | 14 ms | ≤ 1000 ms |

Điều kiện:

- [ ] Máy 1 từ chối → máy 2 tắt chuông ≤ 1000 ms — 16967 ms
- [x] Máy 1 từ chối → A biết ≤ 1000 ms — 14 ms
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended

<details><summary>Bằng chứng</summary>

```text
09-hai-thiet-bi-tu-choi:B-may2: +16967ms snap:incoming
09-hai-thiet-bi-tu-choi:A: +14ms lk:connection state=disconnected index=1 | +14ms snap:connection connection=disconnected | +14ms lk:disconnected reason=removed index=1 | +14ms snap:phase phase=ended callId=b58d67df-53f2-41e1-8f3f-ee59c654e7f4 | +14ms snap:ended reason=removed text=Bạn đã rời cuộc gọi. | +14ms snap:participants identities=[]
```

</details>


### 10-dua-huy-nghe — Đua: người gọi huỷ đúng lúc người nhận bấm nghe (20 lần): ĐẠT (34.8 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| Số vòng có trạng thái cuối không nhất quán | 0 |  |
| Thời gian ổn định chậm nhất sau khi đua | 239 ms |  |

Điều kiện:

- [x] 20/20 vòng có trạng thái cuối nhất quán, không cuộc "ma", không kẹt — 0 vòng lỗi

Quan sát:

- Kết cục 20 vòng: cancelled ×14, hangup/đã nghe ×6


### 11-bam-nghe-hai-lan — Bấm Nhận hai lần (giao diện) và gửi nhận hai lần cùng lúc (giao thức): ĐẠT (2.5 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| Bấm nghe (2 lần) → nghe được hai chiều | 859 ms | ≤ 2000 ms |

Điều kiện:

- [x] Bấm nghe (2 lần) → nghe được hai chiều ≤ 2000 ms — 859 ms
- [x] Chỉ một phòng LiveKit được mở ở máy B
- [x] Phòng LiveKit có đúng 2 người — ["17623d70-8276-4f00-8a8b-ba24821b531c","ef027bb8-bebe-4d76-8156-f51f6ef29cae"]
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended
- [x] Hai lần nhận cùng lúc đều trả "đã nhận" (idempotent) — {"first":{"ok":true,"error":null,"token":true},"second":{"ok":true,"error":null,"token":true}}
- [x] Bản ghi có đúng một B (joined) — [{"userId":"17623d70-8276-4f00-8a8b-ba24821b531c","status":"joined","joinedAt":"2026-12-22T10:38:35.173Z"},{"userId":"ef027bb8-bebe-4d76-8156-f51f6ef29cae","status":"joined","joinedAt":"2026-12-22T10:38:35.240Z"}]
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended


### 12-hai-nguoi-goi-mot-nguoi — Hai người gọi cùng lúc cho một người: ĐẠT (2.3 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| B nghe → nghe được hai chiều với người thắng | 779 ms | ≤ 2000 ms |

Điều kiện:

- [x] Đúng một cuộc đổ chuông, cuộc kia "máy bận" — đổ chuông 1, bận 1
- [x] B đổ chuông đúng cuộc thắng
- [x] B được báo người kia vừa gọi lúc bận — "Người dùng vừa gọi thoại cho bạn lúc bạn đang bận."
- [x] B nghe → nghe được hai chiều với người thắng ≤ 2000 ms — 779 ms
- [x] Cuộc thua có thẻ "máy bận" — busy
- [x] Dấu bận của người thua đã nhả
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended


### 13-nhan-may-khong-vao-phong — Người nhận bấm nghe nhưng không vào phòng (app treo): hệ thống xử lý thế nào: KHÔNG ĐẠT (76.4 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| Biến thể REST: bấm nghe → máy chủ tự kết thúc cuộc gọi | 75.1 s |  |
| Biến thể socket: bấm nghe → máy chủ tự kết thúc cuộc gọi (theo dõi 45 s) | không đo được |  |

Điều kiện:

- [x] Nhận bằng REST được chấp nhận — {"ok":true,"error":null,"token":true}
- [x] Nhận bằng socket được chấp nhận — true
- [ ] **[mục tiêu nhánh sửa]** Biến thể REST: cuộc gọi tự kết thúc trong ≤ 30 s (join_timeout) — 75 s
- [ ] **[mục tiêu nhánh sửa]** Biến thể socket: cuộc gọi tự kết thúc trong ≤ 30 s (join_timeout) — sau 45 s vẫn chưa kết thúc
- [x] A không nghe được gì từ B (đúng: B không vào phòng)

Quan sát:

- A thấy "đã nhận" (đồng hồ chạy) dù B chưa vào phòng: có
- Màn A khi cuộc gọi tự kết thúc: {"text":"Bạn đã rời cuộc gọi.","reason":"removed"}
- Thẻ cuộc gọi: endReason=hangup, answeredAt=2026-12-22T10:38:39.170Z, 75 s, người: left/left; hiển thị: A: "Cuộc gọi thoại đi · 1 phút 15 giây"; B: "Cuộc gọi thoại đến · 1 phút 15 giây"
- Thẻ cuộc gọi ghi "đã nghe" 75 giây dù hai bên chưa hề nói chuyện.


### 14-livekit-noi-lai — Gián đoạn mạng LiveKit (signal/resume/full reconnect) và ép đi TCP: tiếng trở lại, cuộc không bị cúp: ĐẠT (27.9 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| signal-reconnect: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A) | 2100 ms | ≤ 3000 ms |
| resume-reconnect: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A) | 2900 ms | ≤ 3000 ms |
| full-reconnect: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A) | 2300 ms | ≤ 5000 ms |
| force-tcp: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A) | 2389 ms | ≤ 5000 ms |

Điều kiện:

- [x] Nghe được hai chiều trước khi thử
- [x] signal-reconnect: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A) ≤ 3000 ms — 2100 ms
- [x] signal-reconnect: tiếng trở lại hai chiều
- [x] signal-reconnect: cuộc gọi không bị cúp (A, B in-call; máy chủ active) — A in-call, B in-call, máy chủ active
- [x] resume-reconnect: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A) ≤ 3000 ms — 2900 ms
- [x] resume-reconnect: tiếng trở lại hai chiều
- [x] resume-reconnect: cuộc gọi không bị cúp (A, B in-call; máy chủ active) — A in-call, B in-call, máy chủ active
- [x] full-reconnect: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A) ≤ 5000 ms — 2300 ms
- [x] full-reconnect: tiếng trở lại hai chiều
- [x] full-reconnect: cuộc gọi không bị cúp (A, B in-call; máy chủ active) — A in-call, B in-call, máy chủ active
- [x] force-tcp: mất tiếng dài nhất (14-livekit-noi-lai:B<-14-livekit-noi-lai:A) ≤ 5000 ms — 2389 ms
- [x] force-tcp: tiếng trở lại hai chiều
- [x] force-tcp: cuộc gọi không bị cúp (A, B in-call; máy chủ active) — A in-call, B in-call, máy chủ active
- [x] force-tcp: B nhận tiếng qua TCP — {"protocol":"tcp","candidateType":"prflx","relayProtocol":null}
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended

Quan sát:

- signal-reconnect: B đổi trạng thái kết nối LiveKit 2 lần; 14-livekit-noi-lai:B: +225ms lk:connection state=reconnecting index=1 | +225ms snap:connection connection=reconnecting | +2239ms lk:connection state=connected index=1 | +2239ms snap:connection connection=connected
- resume-reconnect: B đổi trạng thái kết nối LiveKit 3 lần; 14-livekit-noi-lai:B: +70ms lk:connection state=reconnecting index=1 | +70ms snap:connection connection=reconnecting | +513ms lk:connection state=reconnecting index=1 | +2547ms lk:connection state=connected index=1 | +2547ms snap:connection connection=connected
- full-reconnect: B đổi trạng thái kết nối LiveKit 2 lần; 14-livekit-noi-lai:B: +130ms lk:connection state=reconnecting index=1 | +130ms snap:connection connection=reconnecting | +2159ms lk:connection state=connected index=1 | +2159ms snap:connection connection=connected
- force-tcp: B đổi trạng thái kết nối LiveKit 2 lần; 14-livekit-noi-lai:B: +42ms lk:connection state=reconnecting index=1 | +42ms snap:connection connection=reconnecting | +2070ms lk:connection state=connected index=1 | +2070ms snap:connection connection=connected


### 14b-livekit-force-tls — Ép đi TURN/TLS 443 (force-tls): BỎ QUA (0.0 s)

Không dựng được: cấu hình thử không có TURN/TLS: cần tên miền + chứng chỉ (LIVEKIT_TURN_TLS_DOMAIN, proxy 443 giải TLS); trên VPS mục này cũng đang TẮT theo docs/internal-calls.md ("TURN/TLS qua 443... chưa làm"). Mạng chỉ mở 443 hiện sẽ không gọi được.


### 15-socket-realtime-rot — Rớt socket realtime (tiếng LiveKit vẫn tốt): 5 giây và 40 giây (quá thời gian chờ 30 giây) → cuộc gọi không bị cúp: ĐẠT (63.2 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| Mất socket 5 giây: socket nối lại sau khi có mạng | 104 ms | ≤ 3000 ms |
| Mất socket 5 giây: mất tiếng dài nhất | 101 ms | ≤ 1500 ms |
| Mất socket 40 giây: socket nối lại sau khi có mạng | 105 ms | ≤ 3000 ms |
| Mất socket 40 giây: mất tiếng dài nhất | 109 ms | ≤ 1500 ms |
| Offline 8 giây: socket realtime nối lại sau khi có mạng | 118 ms | ≤ 3000 ms |

Điều kiện:

- [x] Nghe được hai chiều trước khi thử
- [x] Mất socket 5 giây: máy chủ vẫn giữ B trong cuộc — active / B joined
- [x] Mất socket 5 giây: socket nối lại sau khi có mạng ≤ 3000 ms — 104 ms
- [x] Mất socket 5 giây: mất tiếng dài nhất ≤ 1500 ms — 101 ms
- [x] Mất socket 5 giây: cuộc gọi tiếp tục (A, B in-call; máy chủ active) — A in-call, B in-call, máy chủ active
- [x] Mất socket 40 giây: máy chủ vẫn giữ B trong cuộc — active / B joined
- [x] Mất socket 40 giây: socket nối lại sau khi có mạng ≤ 3000 ms — 105 ms
- [x] Mất socket 40 giây: mất tiếng dài nhất ≤ 1500 ms — 109 ms
- [x] Mất socket 40 giây: cuộc gọi tiếp tục (A, B in-call; máy chủ active) — A in-call, B in-call, máy chủ active
- [x] Offline 8 giây: socket realtime nối lại sau khi có mạng ≤ 3000 ms — 118 ms
- [x] Offline 8 giây: cuộc gọi tiếp tục — A in-call, B in-call, máy chủ active
- [x] Offline 8 giây: tiếng hai chiều sau khi có mạng
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended

Quan sát:

- Mất socket 5 giây: nhật ký máy chủ call.socket_lost, call.reattach(socket)
- Mất socket 40 giây: nhật ký máy chủ call.socket_lost, call.reattach(rest), call.reattach(rest), call.reattach(socket)
- Offline 8 giây: mất tiếng dài nhất 2200 ms (15-socket-realtime-rot:B<-15-socket-realtime-rot:A); 15-socket-realtime-rot:B: +1ms rt:disconnected | +8008ms lk:connection state=reconnecting index=1 | +8008ms snap:connection connection=reconnecting | +8027ms rt:connected | +10033ms lk:connection state=connected index=1 | +10033ms snap:connection connection=connected


### 16-video-1-1 — Gọi video 1-1: hình + tiếng hai chiều: ĐẠT (6.0 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| B nghe (xem trước, bật camera) → tiếng hai chiều | 783 ms | ≤ 2000 ms |
| B nghe → thấy hình hai chiều | 583 ms | ≤ 3000 ms |
| Mất tiếng dài nhất trong cuộc video (4 s) | 102 ms | ≤ 1500 ms |

Điều kiện:

- [x] B nghe (xem trước, bật camera) → tiếng hai chiều ≤ 2000 ms — 783 ms
- [x] B nghe → thấy hình hai chiều ≤ 3000 ms — 583 ms
- [x] A thấy hình B và B thấy hình A — {"aSees":1797936086797,"bSees":1797936086789}
- [x] Hình có kích thước thật (> 0) và khung hình vẫn chạy — {"A":{"first":1797936086797,"last":1797936091099,"frames":89,"width":320,"height":180},"B":{"first":1797936086789,"last":1797936091089,"frames":89,"width":320,"height":180}}
- [x] Mất tiếng dài nhất trong cuộc video (4 s) ≤ 1500 ms — 102 ms
- [x] A biết B cúp
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended

Quan sát:

- Thẻ cuộc gọi: endReason=hangup, answeredAt=2026-12-22T10:41:26.223Z, 5 s, người: left/left; hiển thị: A: "Cuộc gọi video đi · 5 giây"; B: "Cuộc gọi video đến · 5 giây"


### 17-goi-nhom — Gọi nhóm 3 người, thêm người thứ 4 giữa cuộc, một người rời rồi được mời vào lại, chủ phòng kết thúc cho tất cả: ĐẠT (8.1 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| Nhóm: đổ chuông ở B | 10 ms | ≤ 1500 ms |
| Nhóm: đổ chuông ở C | 9 ms | ≤ 1500 ms |
| 3 người: người cuối bấm nghe → mọi cặp nghe được nhau (6 cặp) | 836 ms | ≤ 3000 ms |
| Mời thêm → D đổ chuông | 9 ms | ≤ 1500 ms |
| 4 người: D bấm nghe → mọi cặp nghe được nhau (12 cặp) | 867 ms | ≤ 3000 ms |
| Sau khi C rời: A, B, D mất tiếng dài nhất | 105 ms | ≤ 1500 ms |
| C vào lại → mọi cặp nghe được nhau | 829 ms | ≤ 3000 ms |
| Chủ phòng kết thúc → B biết | 16 ms | ≤ 1000 ms |
| Chủ phòng kết thúc → C biết | 14 ms | ≤ 1000 ms |
| Chủ phòng kết thúc → D biết | 15 ms | ≤ 1000 ms |

Điều kiện:

- [x] Nhóm: đổ chuông ở B ≤ 1500 ms — 10 ms
- [x] Nhóm: đổ chuông ở C ≤ 1500 ms — 9 ms
- [x] 3 người: người cuối bấm nghe → mọi cặp nghe được nhau (6 cặp) ≤ 3000 ms — 836 ms
- [x] Chủ phòng mời thêm D được
- [x] Mời thêm → D đổ chuông ≤ 1500 ms — 9 ms
- [x] 4 người: D bấm nghe → mọi cặp nghe được nhau (12 cặp) ≤ 3000 ms — 867 ms
- [x] A thấy C rời phòng
- [x] Sau khi C rời: A, B, D mất tiếng dài nhất ≤ 1500 ms — 105 ms
- [x] Cuộc gọi vẫn diễn ra sau khi C rời — active
- [x] Chủ phòng mời C vào lại được
- [x] C đổ chuông lần hai
- [x] C vào lại → mọi cặp nghe được nhau ≤ 3000 ms — 829 ms
- [x] Chủ phòng kết thúc → B biết ≤ 1000 ms — 16 ms
- [x] Chủ phòng kết thúc → C biết ≤ 1000 ms — 14 ms
- [x] Chủ phòng kết thúc → D biết ≤ 1000 ms — 15 ms
- [x] Mọi người thấy "Chủ phòng đã kết thúc" — ["host_ended","host_ended","host_ended"]
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended

Quan sát:

- Thẻ cuộc gọi: endReason=host_ended, answeredAt=2026-12-22T10:41:32.860Z, 6 s, người: left/left/left/left; hiển thị: A: "Cuộc gọi thoại nhóm đi · 6 giây"; B: "Cuộc gọi thoại nhóm đến · 6 giây"; C: "Cuộc gọi thoại nhóm đến · 6 giây"; D: "Cuộc gọi thoại nhóm đến · 6 giây"


### 18-tai-5-cuoc — Tải: 5 cuộc gọi 1-1 đồng thời (10 thiết bị): ĐẠT (16.1 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| 5 cuộc: đổ chuông chậm nhất | 12 ms | ≤ 2000 ms |
| 5 cuộc: bấm nghe → hai chiều, chậm nhất | 1468 ms | ≤ 3000 ms |
| 5 cuộc trong 10 giây: mất tiếng dài nhất | 102 ms | ≤ 1500 ms |
| 5 cuộc: cúp → bên kia biết, chậm nhất | 26 ms | ≤ 1000 ms |

Điều kiện:

- [x] 5 cuộc: đổ chuông chậm nhất ≤ 2000 ms — 12 ms
- [x] 5 cuộc: bấm nghe → hai chiều, chậm nhất ≤ 3000 ms — 1468 ms
- [x] Cả 5 cuộc đều nghe được hai chiều — 1: ok; 2: ok; 3: ok; 4: ok; 5: ok
- [x] 5 cuộc trong 10 giây: mất tiếng dài nhất ≤ 1500 ms — 102 ms
- [x] 5 cuộc: cúp → bên kia biết, chậm nhất ≤ 1000 ms — 26 ms
- [x] cuộc 1: bản ghi cuộc gọi đã kết thúc — status=ended
- [x] cuộc 1: dấu bận đã nhả cho mọi người
- [x] cuộc 1: phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] cuộc 1: đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended
- [x] cuộc 2: bản ghi cuộc gọi đã kết thúc — status=ended
- [x] cuộc 2: dấu bận đã nhả cho mọi người
- [x] cuộc 2: phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] cuộc 2: đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended
- [x] cuộc 3: bản ghi cuộc gọi đã kết thúc — status=ended
- [x] cuộc 3: dấu bận đã nhả cho mọi người
- [x] cuộc 3: phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] cuộc 3: đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended
- [x] cuộc 4: bản ghi cuộc gọi đã kết thúc — status=ended
- [x] cuộc 4: dấu bận đã nhả cho mọi người
- [x] cuộc 4: phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] cuộc 4: đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended
- [x] cuộc 5: bản ghi cuộc gọi đã kết thúc — status=ended
- [x] cuộc 5: dấu bận đã nhả cho mọi người
- [x] cuộc 5: phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] cuộc 5: đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended


### 19-nhan-qua-cua-so-rieng — Web: nhận ở tab chính → mở cửa sổ cuộc gọi riêng (/call?accept=) → nghe được: ĐẠT (1.9 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| Bấm Nhận ở tab → nghe được hai chiều ở cửa sổ cuộc gọi | 985 ms | ≤ 3000 ms |
| A cúp → cửa sổ cuộc gọi biết | 14 ms | ≤ 1000 ms |

Điều kiện:

- [x] Bấm Nhận ở tab → nghe được hai chiều ở cửa sổ cuộc gọi ≤ 3000 ms — 985 ms
- [x] Tab chính hết chuông
- [x] A cúp → cửa sổ cuộc gọi biết ≤ 1000 ms — 14 ms
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended

Quan sát:

- Trang cửa sổ của robot nhẹ hơn trang /call thật (Next.js): số đo không gồm thời gian tải ứng dụng web.


### 19b-dong-cua-so-cuoc-goi — Web: đóng cửa sổ cuộc gọi khi đang nói (sendBeacon REST end) → bên kia biết cuộc gọi kết thúc: KHÔNG ĐẠT (4.1 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| B đóng cửa sổ → A biết cuộc gọi kết thúc | 16 ms | ≤ 1000 ms |

Điều kiện:

- [x] A và cửa sổ cuộc gọi của B nghe được nhau
- [x] B đóng cửa sổ → A biết cuộc gọi kết thúc ≤ 1000 ms — 16 ms
- [ ] A: màn "Cuộc gọi đã kết thúc · mm:ss" (lý do hangup) — {"text":"Bạn đã rời cuộc gọi.","reason":"removed"}
- [ ] A nhận call.state "đã kết thúc" qua socket
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended

<details><summary>Bằng chứng</summary>

```text
19b-dong-cua-so-cuoc-goi:A: +10ms snap:participants identities=["f5093c97-cd9e-44f7-bac7-cebcc6bc9f18"] | +16ms lk:connection state=disconnected index=1 | +16ms snap:connection connection=disconnected | +16ms lk:disconnected reason=removed index=1 | +16ms snap:phase phase=ended callId=4b45f199-e14c-441d-9bd1-987e0c9e5f25 | +16ms snap:ended reason=removed text=Bạn đã rời cuộc gọi. | +16ms snap:participants identities=[]
```

</details>


### 20-goi-den-khi-con-man-ket-thuc — Trợ lý/khung nhúng: cuộc gọi đến ngay sau cuộc trước khi màn "đã kết thúc" chưa đóng: KHÔNG ĐẠT (12.5 s)

Điều kiện:

- [ ] B đổ chuông cuộc của C dù màn "đã kết thúc" cuộc trước còn mở — B ended: cuộc gọi đến bị bỏ qua
- [x] cuộc 1: bản ghi cuộc gọi đã kết thúc — status=ended
- [x] cuộc 1: dấu bận đã nhả cho mọi người
- [x] cuộc 1: phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] cuộc 1: đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended
- [x] cuộc 2: bản ghi cuộc gọi đã kết thúc — status=ended
- [x] cuộc 2: dấu bận đã nhả cho mọi người
- [x] cuộc 2: phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] cuộc 2: đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện core.call.ended

Quan sát:

- Sau khi B bấm "Đóng": chuông KHÔNG hiện lại (chỉ nhặt khi socket nối lại/tab hiện lại)

<details><summary>Bằng chứng</summary>

```text
20-goi-den-khi-con-man-ket-thuc:B: +6ms rt:call.incoming callId=aead0ebb-553f-478a-b283-f611779c6066 ringOn=all ringTimeoutMs=15000
```

</details>


### 21-connect-nhan-vien-goi-khach — SVN Connect: nhân viên gọi khách → khách nghe → nhân viên cúp: ĐẠT (4.8 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| Nhân viên bấm gọi → máy khách đổ chuông | 8 ms | ≤ 1500 ms |
| Khách bấm nghe → nghe được hai chiều | 743 ms | ≤ 2000 ms |
| Nhân viên cúp → khách biết | 25 ms | ≤ 1000 ms |

Điều kiện:

- [x] Nhân viên bấm gọi → máy khách đổ chuông ≤ 1500 ms — 8 ms
- [x] push đổ chuông tới thiết bị của khách được phát
- [x] Khách bấm nghe → nghe được hai chiều ≤ 2000 ms — 743 ms
- [x] Nhân viên thấy khách đã nhận
- [x] Nhân viên cúp → khách biết ≤ 1000 ms — 25 ms
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện connect.call.ended
- [x] thẻ cuộc gọi Connect: đã nghe, lý do hangup — hangup, answeredAt=2026-12-22T10:42:14.791Z

Quan sát:

- Màn khách khi kết thúc: {"phase":"ended","callId":"36c078ac-7a67-45e0-86a5-09a0e7499c1d","status":"active","endReason":null,"endedText":"Đã kết thúc · 00:03","error":null,"connection":"idle"}


### 22-connect-khach-goi — SVN Connect: khách gọi doanh nghiệp → 2 nhân viên đổ chuông → NV1 nghe → NV2 tắt chuông → khách cúp: KHÔNG ĐẠT (18.7 s)

| Số đo | Giá trị | Ngưỡng |
| --- | --- | --- |
| Khách bấm gọi → NV1 đổ chuông (socket) | không đo được | ≤ 1500 ms |
| Khách bấm gọi → NV2 đổ chuông (socket) | không đo được | ≤ 1500 ms |
| NV1 nghe → NV2 tắt chuông | không đo được | ≤ 1000 ms |
| NV1 bấm nghe → nghe được hai chiều với khách | 755 ms | ≤ 2000 ms |
| NV1 bấm nghe → khách thấy "đã nhận" (đồng hồ chạy) | 145 ms | ≤ 1000 ms |
| Khách cúp → NV1 biết | 15 ms | ≤ 1000 ms |

Điều kiện:

- [ ] Khách bấm gọi → NV1 đổ chuông (socket) ≤ 1500 ms — không đo được
- [ ] Khách bấm gọi → NV2 đổ chuông (socket) ≤ 1500 ms — không đo được
- [x] push đổ chuông (FCM) cho nhân viên được phát
- [ ] NV1 nghe → NV2 tắt chuông ≤ 1000 ms — không đo được
- [x] NV1 bấm nghe → nghe được hai chiều với khách ≤ 2000 ms — 755 ms
- [x] NV1 bấm nghe → khách thấy "đã nhận" (đồng hồ chạy) ≤ 1000 ms — 145 ms
- [x] Khách cúp → NV1 biết ≤ 1000 ms — 15 ms
- [ ] NV1: màn "Cuộc gọi đã kết thúc" (lý do hangup) — {"text":"Bạn đã rời cuộc gọi.","reason":"removed"}
- [x] bản ghi cuộc gọi đã kết thúc — status=ended
- [x] dấu bận đã nhả cho mọi người
- [x] phòng LiveKit không còn ai (không có cuộc "ma") — phòng đã đóng
- [x] đúng một sự kiện "cuộc gọi kết thúc" (thẻ cuộc gọi) — 1 sự kiện connect.call.ended

Quan sát:

- Nhân viên KHÔNG đổ chuông qua socket; chỉ khi tab hiện lại (nhặt /calls/ringing) mới thấy: có, sau 69 ms

<details><summary>Bằng chứng</summary>

```text
22-connect-khach-goi:NV1: 
22-connect-khach-goi:NV2: 
22-connect-khach-goi:NV1: +7ms snap:participants identities=["c3fb16ec-8ad7-47d7-be95-ff825279b81a"] | +14ms lk:connection state=disconnected index=1 | +14ms snap:connection connection=disconnected | +14ms lk:disconnected reason=removed index=1 | +15ms snap:phase phase=ended callId=7d17820f-a3d8-45e4-b830-7b15edfcc995 | +15ms snap:ended reason=removed text=Bạn đã rời cuộc gọi. | +15ms snap:participants identities=[]
```

</details>


## Ghi chú môi trường

- Số lần realtime-api hỏi core giả: auth.me 369, chat.typing-recipients 51, people 1, connect.session 13, connect.staff-target 1, connect.customer-target 1.
- Thật: gateway socket.io + RedisStreamsIoAdapter, RealtimeCalls, REST controller, RedisCallStore trên Valkey, LiveKit (image erp-livekit), mã gọi web (CallController, callApi, phòng LiveKit, BrowserNotificationClient) trong Chrome.
- Giả: core API (phiên đăng nhập, thành viên hội thoại, danh bạ, Connect), bộ phát RabbitMQ (push FCM và thẻ cuộc gọi chỉ được GHI LẠI), micro/camera (thiết bị giả của Chrome).
- Log: `robot.log`, `server.log` (CallLifecycle của realtime-api), `browser-console.log`, `livekit.log` (khi có lỗi), `ket-qua.json` cùng thư mục.
