# Cuộc gọi nội bộ (thoại, video, họp nhóm)

Gọi thoại/video 1-1 và nhóm trong chat nội bộ, họp nhiều người, chia sẻ màn hình. Chạy trên **web** và trong **trợ lý máy tính** (trợ lý nhúng đúng trang chat của web nên có
sẵn). Hình và tiếng đi qua máy chủ **LiveKit** (SFU, mã nguồn mở Apache 2) tự dựng ngay trong stack của ERP; mọi cuộc gọi, kể cả 1-1, đi một đường duy nhất.

## Kiến trúc

```text
trình duyệt / trợ lý ──socket.io──▶ realtime-api  : mời, chuông, từ chối, hết giờ, người tham gia, chủ phòng (Valkey, không ghi DB)
        │                              │  ▲ kiểm thành viên cuộc trò chuyện / danh bạ bằng cookie của người gọi (core API)
        │  POST /api/realtime/v1/calls/:id/token  ◀── cấp thẻ vào phòng (ngắn hạn, chỉ cho người đã "joined")
        └──wss://<miền ERP>/livekit──▶ gateway ──▶ livekit:7880      (tín hiệu WebRTC)
        └──UDP 7882 / TCP 7881 / TURN 3478──────▶ livekit             (hình và tiếng)
                                       realtime-api ──http://livekit:7880──▶ tắt mic, mời ra, đóng phòng (khoá của máy chủ)
```

- **Mã** nằm trong monorepo, đúng chỗ của từng việc: hợp đồng `packages/contracts/realtime/src/lib/call-signal.ts`; mời/chuông/chủ phòng `apps/realtime-api/src/app/realtime-calls*.ts`;
  thẻ và quản trị phòng `realtime-livekit.ts`, `realtime-calls.controller.ts`; giao diện `packages/features/chat/src/lib/call/` (thẻ cuộc gọi: `call-card.ts`, `call/call-card.tsx`); máy chủ LiveKit `infrastructure/livekit/`.
- **Phòng** đặt tên `ep-<tenantId>-<callId>` nên không bao giờ trùng giữa hai công ty. Người trong phòng định danh bằng `userId`.
- **Quyền** do máy chủ quyết, không tin client: gọi được người nào do core API (thành viên cuộc trò chuyện, không gọi cuộc chung toàn công ty); mời thêm giữa cuộc phải là **chủ phòng** và
  người được mời phải là người dùng của công ty; thẻ vào phòng chỉ cấp cho người đang `joined` và chỉ vào đúng một phòng; thẻ không có quyền quản trị phòng (tắt mic, mời ra, đóng
  phòng đều đi qua API của ta, nơi kiểm chủ phòng). Một người một lúc chỉ ở một cuộc ("dấu bận" trong Valkey, tự hết hạn nếu máy ngừng gửi nhịp tim). Giới hạn tần suất: 6 lần gọi/mời
  mỗi phút mỗi người.
- **Trạng thái cuộc gọi** (`call.incoming`, `call.state`): máy chủ là nguồn sự thật; mọi thiết bị của một người (web, trợ lý) cùng nhận, nhận ở nơi nào thì nơi kia tắt chuông.
- **Đổ chuông ở đâu** (có trợ lý thì chỉ trợ lý): máy chủ quyết cho từng người nhận và ghi vào `call.incoming` trường `ringOn`:
  - Người nhận có **Trợ lý máy tính đang mở trang chat** (kết nối realtime của trang đó còn sống ở bất kỳ replica nào) → `ringOn: 'desktop'`: CHỈ trợ lý đổ chuông,
    hiện hộp Nhận/Từ chối và bật khung chat lên. Các tab web của người đó **không kêu, không bật hộp**, không thông báo hệ điều hành; một tab hiện dải nhỏ
    "<người gọi> đang gọi · đang hiện ở Trợ lý máy tính" có nút **Nhận ở đây** (mở cửa sổ cuộc gọi như bấm Nhận).
  - Không có trợ lý (hoặc máy chủ không biết được: Valkey lỗi, tắt trạng thái trực tuyến) → `ringOn: 'all'`: web đổ chuông như trước. Vắng trường = `all`.
  - **Trợ lý mất kết nối giữa lúc đổ chuông** (tắt app, mất mạng, trang chat tải lại không kịp): máy chủ chờ 3 giây (`DESKTOP_RECONNECT_GRACE_MS`), người đó vẫn
    không có trợ lý nào nối và vẫn đang được mời thì gửi lại `call.incoming` với `ringOn: 'all'` và thời gian chuông còn lại: tab web chuyển từ dải im sang đổ
    chuông. Chuông còn dưới 2 giây thì thôi.
  - Cách máy chủ biết: trang `/desktop/chat` trong trợ lý nối socket với `auth: { client: 'desktop-chat', calls: true }` (nhãn `desktop-chat-calls` của
    `NotificationProvider`); realtime-api ghi socket đó vào trạng thái trực tuyến trong Valkey với tiền tố `desktop-chat:calls:` (vẫn không tính "đang mở web").
    Chỉ trang chat (có `CallProvider`) mang nhãn này; trang hồ sơ/công việc nhúng trong trợ lý thì không. Không dựa vào kết nối của lõi Rust (khoá thiết bị):
    WebView chat chỉ tạo khi người dùng mở khu chat lần đầu, trước đó trợ lý có chạy cũng không đổ chuông được, nên vẫn để web đổ chuông.
  - Nhãn chỉ ảnh hưởng nơi đổ chuông, không cho thêm quyền gì (đăng nhập vẫn bằng cookie phiên). Mã: `realtime-calls.ts` (`ringTarget`, `desktopLeft`),
    `realtime-presence.ts` (`hasDesktopCalls`), `realtime.gateway.ts`, `call-layer.tsx` (`IncomingOnAssistantBar`).
- **Chuông** 45 giây rồi tự nhỡ. Người gọi bấm huỷ khi chưa ai nhận là huỷ cả cuộc. Cuộc 1-1/nhóm vừa gọi kết thúc khi hết người nghe; cuộc đã mời thêm người giữa chừng thành "phòng họp",
  chủ phòng ở lại một mình vẫn giữ phòng. Chủ phòng rời mà còn người thì quyền chủ phòng chuyển cho người đang nghe đầu tiên.

### Cửa sổ cuộc gọi riêng (web)

Trên web, cuộc gọi là một thứ **độc lập**: chạy trong cửa sổ riêng `/call` (trang của app web chính, qua gateway như các trang khác, có kết nối realtime riêng),
nên đang gọi vẫn chuyển phân hệ (tải lại trang) bình thường mà không rớt cuộc gọi.

- Bấm **Gọi** hoặc **Nhận** ở bất kỳ trang phân hệ nào sẽ mở cửa sổ `/call?start=<cuộc trò chuyện>&media=...` hoặc `/call?accept=<callId>` bằng `window.open` (tên cửa sổ cố định `ep-call-window`
  nên mở lại thì dùng lại, không thành hai cửa sổ). Màn xem trước và toàn bộ giao diện cuộc gọi chạy trong cửa sổ đó.
- Trang phân hệ chỉ còn **chuông** (hộp Nhận/Từ chối), **nút gọi** và thanh **"Quay lại cuộc gọi"** khi cửa sổ cuộc gọi đang mở (bấm thì cửa sổ được đưa lên trước). Đang có cửa sổ cuộc gọi thì nút
  gọi bị khoá.
- **Nhiều tab ERP cùng mở**: (khi web là nơi đổ chuông, xem "Đổ chuông ở đâu") chỉ MỘT tab đổ chuông và hiện hộp Nhận/Từ chối. Tab người dùng đang nhìn được ưu tiên, giành quyền qua localStorage; nhận hay từ chối ở một tab thì các tab khác
  tắt chuông (BroadcastChannel, không có thì sự kiện `storage`). Cửa sổ cuộc gọi báo "còn mở" mỗi 2 giây; quá 6 giây không báo thì các tab coi như đã đóng.
- **Trình duyệt chặn popup**: hiện hộp "Trình duyệt đã chặn cửa sổ cuộc gọi" có nút **Mở cửa sổ cuộc gọi** (người dùng bấm thì trình duyệt cho mở).
- **Đóng cửa sổ = rời cuộc gọi**: trình duyệt hỏi xác nhận khi đang gọi; máy chủ thấy kết nối của cửa sổ đóng thì cho người đó rời. Huỷ ở màn xem trước thì cửa sổ tự đóng.
- **Trợ lý máy tính** không mở popup trình duyệt: cuộc gọi chạy ngay trong khung chat như trước (chế độ `embedded`). Cầu nối `{type:'call', state, from}` (mục "Trợ lý máy tính") đủ để app mở
  cửa sổ riêng của nó sau này.
- Mã: `packages/features/chat/src/lib/call/call-window-link.ts` (điều phối thuần, có test), `call-window-app.tsx` (trang cửa sổ), `apps/web/src/app/call/page.tsx`; ba chế độ của
  `CallProvider`: `launcher` (trang phân hệ), `window` (cửa sổ cuộc gọi), `embedded` (trợ lý).

### Giao diện (người dùng thấy gì)

- Nút **Gọi thoại / Gọi video** ở đầu hội thoại 1-1 và nhóm (ẩn ở cuộc chung toàn công ty và khi máy chủ chưa bật gọi; khoá khi nhóm vượt số người tối đa).
- **Màn "Xem trước"** trước khi vào (cả gọi đi lẫn nhận): giải thích bằng tiếng Việt vì sao cần quyền rồi mới xin, xem camera, thanh đo mic, chọn micro/camera/loa (có nút thử loa), bật/tắt
  mic và camera trước khi vào; quyền bị từ chối / không có thiết bị / thiết bị bị ứng dụng khác chiếm đều có hướng dẫn riêng (trình duyệt hoặc Cài đặt Windows trong trợ lý); luôn có lối
  **"Vào mà không dùng mic/camera"** (chỉ nghe/xem). Thiết bị đã chọn và trạng thái mic/camera được nhớ cho lần sau.
- **Cuộc gọi đến**: hộp thoại có chuông, ba lối: Nhận (ngay, với mic/camera theo lần trước; cuộc thoại không bao giờ tự bật camera), Từ chối, "Xem trước micro/camera rồi nhận".
- **Trong cuộc gọi**: lưới / diễn giả (ghim một người; người chia sẻ màn hình tự thành khung chính), người đang nói viền xanh, tắt/bật mic và camera, **chia sẻ màn hình** (kèm âm thanh hệ thống nếu
  trình duyệt cho), danh sách người tham gia, **chat trong cuộc gọi** (xem mục "Chat trong cuộc gọi" bên dưới), đổi thiết bị giữa chừng (rút/cắm thiết bị thì tự về mặc định và báo), tự nối
  lại khi mất mạng; trong trợ lý thu nhỏ được thành thanh nhỏ để dùng tiếp khung chat. **Chủ phòng**: mời thêm người, tắt mic người khác, mời ra khỏi phòng, chuyển quyền chủ phòng, kết thúc cho tất cả.
- **Thẻ cuộc gọi trong khung tin nhắn** (như Zalo): xem mục "Thẻ cuộc gọi" bên dưới. Khi cuộc gọi kết thúc người dùng cũng thấy thẻ "đã kết thúc" ngay lúc đó. Không có tính năng giơ tay.

### Nhặt cuộc gọi đang đổ chuông

Tín hiệu `call.incoming` có thể không tới (tab ngủ, mất socket, vừa mở trang). Web hỏi thêm `GET /api/realtime/v1/calls/ringing` (`callApi.ringing`) và đưa từng mục
`{ call, ringTimeoutMs, ringOn }` vào `controller.onIncoming`, nên theo đúng luật đổ chuông sẵn có (`ringOn` quyết nơi chuông, một tab giành chuông, trợ lý).

- **Khi nào hỏi** (`call-ringing.ts`, hook `useRingingPickup` trong `CallProvider`): lúc trang khởi động, mỗi khi realtime nối lại, và khi tab hiện lại (`visibilitychange`). Hai lần hỏi cách nhau dưới 1,5 giây thì bỏ lần sau.
  Cửa sổ cuộc gọi riêng (`mode: 'window'`) không hỏi.
- **Lọc** (`CallController.pickupRinging`): chỉ khi đang rảnh; bỏ cuộc mình không còn ở trạng thái `invited`, cuộc chuông còn dưới 2 giây, cuộc vừa nhận/từ chối/báo xử lý ở tab khác trong 60 giây
  (máy chủ có thể chưa kịp ghi nhận); trùng cuộc đang hiện thì không đổi gì; chuông tự tắt theo thời gian còn lại (+3 giây dự phòng).
- **404 / lỗi / mạng**: coi như không có cuộc nào, lặng lẽ (máy chủ cũ chưa có đường dẫn này vẫn chạy bình thường).

### Thẻ cuộc gọi trong khung tin nhắn

Cuộc gọi kết thúc thì máy chủ ghi MỘT tin loại `call` vào hội thoại; web vẽ thành **thẻ** (ô bo góc nền xanh nhạt, tiêu đề đậm, dòng phụ có biểu tượng, đường kẻ, nút chữ xanh **GỌI LẠI**) ở chat web
và trang `/desktop/chat` của trợ lý (cùng `ThreadView`). Chat công việc không có cuộc gọi nên không vẽ thẻ. Chat trong cuộc gọi và tệp vẫn KHÔNG lưu.

- **Dữ liệu** (`call-card.ts`, phía web khai báo dung sai): tin `kind: 'call'` kèm `call: { callId, media: 'audio'|'video', mode: 'pair'|'room', initiatorId, startedAt, answeredAt|null, endedAt,
  durationSeconds, endReason, participants: [{ userId, status }] }`, `body` là chữ dự phòng. Thiếu trường tuỳ chọn thì suy ra (thời lượng từ mốc nhận và kết thúc, người gọi từ người gửi tin); thiếu `media` hoặc thiếu hẳn
  `call` thì tin hiện như tin chữ bằng `body`. Dải tin (`threadItems`) cho mục riêng `kind: 'call'` và cắt chuỗi tin liền nhau của cùng người.
- **Chữ theo góc nhìn người xem** (`callCardText`, hàm thuần có test):

  | Người xem | Kết quả | Tiêu đề | Dòng phụ |
  | --- | --- | --- | --- |
  | Người gọi | có người nhận | Cuộc gọi video/thoại đi | thời lượng (X phút Y giây) |
  | Người gọi | tự huỷ khi chưa ai nhận | Bạn đã hủy | Cuộc gọi video/thoại |
  | Người gọi | hết chuông không ai nghe | Không trả lời | Cuộc gọi video/thoại |
  | Người gọi | mọi người từ chối / bận | Người nhận đã từ chối / Người nhận đang bận | Cuộc gọi video/thoại |
  | Người nhận | đã nhận | Cuộc gọi video/thoại đến | thời lượng |
  | Người nhận | nhỡ (hết chuông hoặc người gọi huỷ) | Cuộc gọi nhỡ (tiêu đề đỏ nhẹ) | Cuộc gọi video/thoại |
  | Người nhận | tự từ chối | Bạn đã từ chối | Cuộc gọi video/thoại |

  Cuộc gọi nhóm (hội thoại nhóm hoặc `mode: 'room'`) thêm chữ "nhóm" ("Cuộc gọi video nhóm đến"). Kết quả của người nhận lấy từ trạng thái của CHÍNH họ trong `participants` (`joined`/`left` = đã nhận,
  `declined` = từ chối, còn lại = nhỡ); của người gọi: có `answeredAt` hoặc ai đó đã vào = có người nhận, rồi `endReason`/trạng thái những người được mời.
- **GỌI LẠI** (`call/call-card.tsx`): bắt đầu cuộc gọi cùng loại (thoại/video) tới chính hội thoại này bằng luồng sẵn có (`useCallStarter`: ở trang phân hệ mở cửa sổ cuộc gọi riêng, ở trợ lý mở màn xem trước trong khung);
  khoá khi đang trong cuộc gọi/đang đổ chuông; ẩn khi trang không có cuộc gọi, tính năng chưa bật hoặc ở cuộc chung toàn công ty.
- **Thẻ không có menu** sửa/thu hồi/trả lời/chuyển tiếp/ghim/nhắc. Dòng cuối ở danh sách hội thoại: "Cuộc gọi video" / "Cuộc gọi thoại", cuộc nhỡ của người nhận là "Cuộc gọi nhỡ" (`callPreviewText`;
  không có dữ liệu `call` trong bản xem trước thì dùng `excerpt`).
- **Chưa làm / ghi chú**: tìm kiếm trong hội thoại, "Ảnh/tệp/liên kết đã chia sẻ" và thông báo hệ điều hành của tin cuộc gọi do máy chủ quyết (web chưa xử lý riêng); không có khung/danh sách "Lịch sử cuộc gọi" riêng
  (bỏ theo yêu cầu: lịch sử nằm ngay trong hội thoại).

### Chat trong cuộc gọi

Khung chat bên phải cửa sổ cuộc gọi (`call-chat.tsx`): tin chữ, **biểu tượng cảm xúc**, **gửi tệp** và **xem trước tệp**. Mọi thứ chỉ nằm trong bộ nhớ trình duyệt của những người đang
trong cuộc: **kết thúc cuộc gọi là xoá sạch** (tin, tệp, URL `blob:` được thu hồi) và cuộc gọi sau bắt đầu với chat trống. Không tạo bản ghi nào trong chat thường, không lưu ở máy chủ.

- **Biểu tượng cảm xúc**: nút mặt cười (tooltip "Chèn biểu tượng cảm xúc") mở bảng `EmojiPicker` của chat thường, nổi trên ô nhập; chèn tại vị trí con trỏ (thay vùng đang chọn). Đóng
  khi bấm ra ngoài, bấm lại nút hoặc nhấn Esc (Esc dừng ở bảng, không lan ra làm đóng cuộc gọi/cửa sổ). Biểu tượng khai bằng mã điểm Unicode ở `emoji-palette.ts` (luật `check-ui-rules`).
- **Gửi tệp**: nút kẹp giấy, kéo thả hoặc dán (Ctrl+V) tệp vào khung chat. Tệp đi **trực tiếp qua phòng LiveKit** bằng byte stream (`localParticipant.streamBytes`, topic
  `ep.call.file`, thuộc tính `mid` = id tin) tới mọi người trong phòng; không qua kho lưu trữ, không qua API của ta. Người gửi thấy thẻ tệp ngay ("Đang gửi... 40%" rồi dung lượng); người nhận
  thấy thẻ "Đang nhận... 40%" và chỉ bấm xem được khi nhận đủ. Mất phòng giữa chừng thì thẻ dở dang báo lỗi.
- **Giới hạn** (`CALL_FILE_MAX_BYTES`, `CALL_FILE_MAX_COUNT` trong `contracts-realtime`, luật ở `call-files.ts`): tối đa **20 MB/tệp**, tối đa **5 tệp một lượt**, tổng tệp một trình duyệt giữ
  cho một cuộc gọi tối đa 200 MB (quá thì không gửi/nhận thêm). Tệp rỗng, quá 20 MB, quá 5 tệp, hoặc loại chạy được/kịch bản (`.exe .bat .js .ps1 .msi .html .svg ...`) bị từ chối với lời báo tiếng
  Việt và không được gửi.
- **An toàn khi nhận** (`call-room-livekit.ts` + `CallController`): chỉ đăng ký đúng topic `ep.call.file`; bỏ qua stream từ người không có trong phòng LiveKit hoặc không ở trạng thái `joined`
  của cuộc gọi, stream không khai dung lượng hoặc quá 20 MB (đóng ngay, không đọc), tệp bị đọc thừa/thiếu byte so với khai báo, id trùng, tệp của chính mình. Người gửi lấy từ danh tính LiveKit
  (không tin trường tự khai); id tin = `<người gửi>:<mid>` để không ai đè tin của người khác. Tên tệp làm sạch (bỏ đường dẫn, ký tự điều khiển/đảo chiều, tối đa 120 ký tự, giữ đuôi); loại nội
  dung theo đuôi tệp rồi mới theo loại khai báo (loại kịch bản/lạ thành `application/octet-stream`). **Không bao giờ tự mở tệp nhận được.**
- **Xem trước / tải về**: bấm thẻ tệp mở `FilePreviewDialog` dùng chung (ảnh, PDF, video, âm thanh, Word, Excel, CSV, văn bản; loại khác hiện lời giải thích + nút Tải về), `resolveTicket` trả
  URL `blob:` của tệp trong bộ nhớ; nút Tải về lưu blob xuống máy (`downloadFromUrl`); tệp nén (zip/rar/7z) bấm là tải luôn. URL `blob:` tạo khi cần và thu hồi khi kết thúc cuộc gọi.
- **Hợp đồng**: `CallChatMessage` có thêm trường tuỳ chọn `file` (`CallChatFile`: `id`, `name`, `size`, `type`) và `text` để trống với tin tệp; tin chữ cũ không đổi. Tin trên kênh chat
  (`ep.call.chat`) không được tự khai `file`: thẻ tệp chỉ sinh ra từ byte stream.
- **Chưa thử trên cuộc gọi thật** (chỉ có thử nghiệm đơn vị với phòng giả): tốc độ truyền 20 MB giữa hai trình duyệt qua LiveKit, hành vi khi người nhận vào phòng giữa lúc đang gửi
  (tệp chỉ tới những người đang ở trong phòng lúc bắt đầu gửi), và mạng chập chờn giữa chừng.

## Biến môi trường

| Biến | Nơi đặt | Ý nghĩa |
| --- | --- | --- |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Coolify (bí mật) | Cặp khoá dùng chung cho `livekit` và `realtime-api`. Tạo: `openssl rand -hex 8` / `openssl rand -hex 32`. **Không đưa vào Git.** |
| `LIVEKIT_PUBLIC_URL` | Coolify | Địa chỉ trình duyệt nối tới, qua gateway: `wss://<miền ERP>/livekit`. |
| `LIVEKIT_NODE_IP` | Coolify | IP công khai của VPS (WebRTC báo cho trình duyệt). Chưa đặt thì `livekit` ở chế độ nghỉ. |
| `LIVEKIT_TURN_DOMAIN` | Coolify | Tên miền/IP của TURN; mặc định bằng `LIVEKIT_NODE_IP`. |
| `CALL_ROOM_MAX_PARTICIPANTS` | Coolify | Trần số người một cuộc/phòng (mặc định 25 trên VPS dùng chung). |
| `LIVEKIT_SUBSCRIPTION_LIMIT_VIDEO` | Coolify | Mỗi người nhận tối đa chừng này luồng hình cùng lúc (mặc định 16). |
| `CALL_ENABLED` | Coolify | `false` để tắt hẳn tính năng gọi. |
| `CALL_TOKEN_TTL_SECONDS` | tuỳ chọn | Tuổi thọ thẻ vào phòng (mặc định 900 giây, chỉ dùng lúc nối). |
| `LIVEKIT_TURN_RELAY_START` / `_END`, `LIVEKIT_LOG_LEVEL` | tuỳ chọn | Dải UDP của TURN (mặc định 50000-50100), mức log. |

**Không đặt `LIVEKIT_API_KEY`** thì không có gì thay đổi với phần còn lại của hệ thống: `livekit` ở chế độ nghỉ, `realtime-api` không có cấu hình nên nút gọi tự ẩn. Có thể deploy trước, bật gọi sau.

## Triển khai trên VPS hiện tại (Coolify)

Chạy **ngay trên VPS đang dùng** (103.146.22.214), cùng stack với ERP:

1. **Image**: `infrastructure/livekit/Dockerfile` bọc `livekit/livekit-server` (ghim phiên bản); cấu hình sinh từ biến môi trường lúc khởi động (`entrypoint.sh` + `livekit.yaml.tmpl`), không có bí mật nào
   trong image. Dịch vụ `livekit` đã nằm trong `tools/deployment/services.json` nên CI tự build và đẩy `livekit-production` lên GHCR như các dịch vụ khác; `infrastructure/docker/compose.coolify.yml`
   kéo image đó.
2. **Tín hiệu qua gateway**: `infrastructure/nginx/nginx.docker.conf` có `location /livekit/` (WebSocket, cắt tiền tố) tới `livekit:7880`; không cần tên miền hay chứng chỉ riêng, dùng chứng chỉ của miền ERP.
3. **Hình và tiếng không qua gateway**: các cổng sau phải **mở ở tường lửa của nhà cung cấp VPS** (tường lửa của chính VPS đang tắt):

   | Cổng | Giao thức | Việc |
   | --- | --- | --- |
   | 7881 | TCP | WebRTC qua TCP (khi mạng công ty chặn UDP) |
   | 7882 | UDP | WebRTC qua UDP (một cổng cho mọi kết nối) |
   | 3478 | UDP | TURN nhúng của LiveKit |
   | 50000-50100 | UDP | Dải relay của TURN |

   UDP 443 do `coolify-proxy` giữ (HTTP/3) nên LiveKit không dùng 443.
4. **Biến môi trường** trong Coolify theo bảng trên, rồi bấm Deploy (việc của người phụ trách, không tự động).
5. **Kiểm tra sau deploy**: mở chat bằng hai tài khoản ở hai trình duyệt, gọi nhau; trong cuộc gọi có hình/tiếng hai chiều. Nếu nối được tín hiệu mà không có hình/tiếng: gần như chắc chắn là cổng UDP/TCP ở
   trên chưa mở hoặc `LIVEKIT_NODE_IP` sai.

### Mức tải và giới hạn (đã tính cho VPS này)

Đo ngày 2026-12-05: 10 vCPU, 18 GB RAM, **CPU đang dùng ~70%** (còn ~3 vCPU rảnh), 1 IP công khai, đường lên ≥ 200 Mb/s. LiveKit chỉ chuyển tiếp (không giải/mã hoá hình) nên nhẹ CPU; thứ hạn chế
là **băng thông ra** của VPS và 3 vCPU rảnh.

- Mỗi người gửi camera 720p tối đa ~1,2 Mb/s (trần đặt ở client, simulcast 3 lớp, `dynacast` bỏ lớp không ai xem), chia sẻ màn hình ~2,5 Mb/s, tiếng ~30 kb/s. Mỗi người nhận tối đa 16 luồng hình
  (`subscription_limit_video`), mỗi ô lưới nhận lớp vừa cỡ ô (`adaptiveStream`), thường 150-400 kb/s.
- Băng thông ra của máy chủ ≈ `N × min(N-1, 16) × ~0,3 Mb/s` nếu mọi người bật camera: N = 10 → ~27 Mb/s; N = 25 → ~120 Mb/s; N = 50 → ~240 Mb/s (vượt đường lên). Họp chỉ có tiếng thì N = 50 chỉ vài Mb/s.
- **Khuyến nghị cho VPS này**: `CALL_ROOM_MAX_PARTICIPANTS=25` (mặc định), tổng khoảng **một cuộc họp 25 người bật camera, hoặc vài cuộc nhỏ cùng lúc**. Giờ cao điểm của ERP nên theo dõi CPU/băng thông khi
  họp lớn. Họp đông hơn (hàng trăm người) hoặc muốn không ảnh hưởng ERP thì chuyển `livekit` sang **máy riêng 4 vCPU/8 GB** hoặc **LiveKit Cloud**: chỉ đổi `LIVEKIT_PUBLIC_URL`, `LIVEKIT_API_URL`, khoá
  và bỏ service `livekit` khỏi compose; mã không đổi.

## Chạy thử trên máy phát triển

```bash
# 1. Máy chủ LiveKit (khoá thử nghiệm, chỉ dùng cục bộ)
docker build -f infrastructure/livekit/Dockerfile -t erp-livekit .
docker run --rm -p 7880:7880 -p 7881:7881 -p 7882:7882/udp \
  -e LIVEKIT_API_KEY=devkey -e LIVEKIT_API_SECRET=dev-secret-phai-dai-it-nhat-32-ky-tu-ok \
  -e LIVEKIT_NODE_IP=127.0.0.1 -e LIVEKIT_TURN_ENABLED=false erp-livekit

# 2. realtime-api trỏ tới nó
export LIVEKIT_URL=ws://localhost:7880 LIVEKIT_API_KEY=devkey LIVEKIT_API_SECRET=dev-secret-phai-dai-it-nhat-32-ky-tu-ok
```

Mở ERP bằng hai tài khoản ở hai trình duyệt (hoặc một cửa sổ ẩn danh) tại **`http://localhost`** hoặc HTTPS: trình duyệt chỉ cho dùng micro/camera ở `localhost` và `https://`, **không** ở `http://<địa-chỉ-IP-LAN>`.
Cổng nginx cục bộ cần có `/livekit/` (đã thêm vào `nginx.conf`) hoặc đặt `LIVEKIT_URL=ws://localhost:7880` để trình duyệt nối thẳng.

Kiểm tích hợp với máy chủ thật: `LIVEKIT_TEST_URL=ws://127.0.0.1:7880 LIVEKIT_TEST_KEY=devkey LIVEKIT_TEST_SECRET=... pnpm --filter @enterprise-platform/realtime-api exec jest livekit.integration`.

## Trợ lý máy tính

Trợ lý nhúng trang `/desktop/chat` nên có nút gọi, màn xem trước và cửa sổ cuộc gọi như web. Phần riêng của trợ lý (Rust, `desktop/assistant`):

- **Quyền thiết bị** (`platform/webview.rs`): micro và camera được cấp thẳng cho gốc ERP (không hiện hộp hỏi của WebView2 mỗi lần; công tắc quyền riêng tư của Windows vẫn có hiệu lực), mọi quyền của gốc khác
  bị từ chối. Tắt quyền ở Windows thì màn xem trước hướng dẫn mở **Cài đặt Windows > Quyền riêng tư và bảo mật > Micrô/Camera**.
- **Có trợ lý thì chỉ trợ lý đổ chuông** (mục "Đổ chuông ở đâu"): trang chat của trợ lý luôn đổ chuông; tab web cùng người chỉ hiện dải im. Thay đổi nằm ở web
  và realtime-api (trang chat nhúng lấy từ web), không cần cài lại trợ lý.
- **Cuộc gọi đến khi cửa sổ chat đang ẩn**: trang chat báo `{type:'call', state:'incoming', from}` qua cầu nối; app hiện khung chat lên (nổi trên cùng) để người dùng thấy hộp Nhận/Từ chối. Khi
  `state: 'active'` khung chat **không tự thu khi bấm ra ngoài** (X/Esc vẫn thu được và cuộc gọi tiếp tục); `idle` trở lại bình thường.
- **Khu Chat đã tách ra cửa sổ riêng**: tin `incoming` từ trang chat của cửa sổ tách đưa chính cửa sổ đó lên (bỏ thu nhỏ, lấy focus) và khung trợ lý hạ xuống dưới nó
  (khung không còn đè cửa sổ tách đang được dùng, `docs/desktop-assistant.md` mục 5l); micro/camera của cửa sổ tách được cấp như khung chính (cùng `webview::remote`).
- **Chia sẻ màn hình** dùng `getDisplayMedia` của WebView2 (hộp chọn màn hình của Chromium).

## Việc chưa làm và giới hạn đã biết

- **Ghi hình cuộc họp: không làm theo yêu cầu.**
- Phòng họp tức thời có đường dẫn mời, phòng chờ/duyệt vào, làm mờ nền, cửa sổ nổi thu nhỏ (PiP) khi chuyển sang trang khác, âm báo tiếng khi có người vào: chưa làm.
- Gọi từ một thiết bị: nếu cùng tài khoản mở web trên hai máy (không có trợ lý), cả hai cùng đổ chuông, nhận ở nơi nào thì nơi kia tắt chuông. Có trợ lý
  đang chạy ở máy A thì web ở máy B cũng chỉ hiện dải im (bấm "Nhận ở đây" để nhận ở B).
- Replica realtime giữ socket của trợ lý chết đột ngột (không kịp báo ngắt) thì mục trực tuyến của trợ lý còn tới 90 giây: trong lúc đó cuộc gọi mới vẫn chỉ hiện
  dải im ở web (vẫn bấm "Nhận ở đây" được).
- Chat trong cuộc gọi không lưu lịch sử (chỉ người đang ở trong cuộc thấy); tệp gửi trong cuộc gọi chỉ tới những người đang ở trong phòng lúc gửi, không gửi lại cho người vào sau.
- Trình duyệt Firefox/Safari không chọn được loa ra (chỉ Chrome/Edge); ô chọn loa tự ẩn.

### Chỉ thiết kế (không làm)

- **Phòng thảo luận nhỏ (breakout)**: mỗi nhóm nhỏ là một phòng LiveKit con tên `ep-<tenant>-<callId>-b<n>`; chủ phòng chia người bằng lệnh mới `call.breakout` (máy chủ tạo phòng con, cấp thẻ cho từng người), gọi
  lại về phòng chính khi hết giờ; hợp đồng `CallState` thêm `breakouts`.
- **Lịch họp tích hợp Lịch biểu**: sự kiện của module Lịch biểu có nút "Họp trực tuyến" tạo một phòng cố định (tên phòng theo id sự kiện), người được mời nhận chuông/đường dẫn đúng giờ; dùng lại
  `call.add` (mời thêm) và thẻ vào phòng, thêm bảng lưu phòng đã lên lịch trong DB của tenant.
