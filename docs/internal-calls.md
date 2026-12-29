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
  - **Trợ lý mất kết nối giữa lúc đổ chuông** (tắt app, mất mạng, trang chat tải lại không kịp): máy chủ chờ 6 giây (`DESKTOP_RECONNECT_GRACE_MS`; trang chat của WebView2 tải lại + bắt tay socket thường 3-5 giây), người đó vẫn
    không có trợ lý nào nối và vẫn đang được mời thì gửi lại `call.incoming` với `ringOn: 'all'` và thời gian chuông còn lại: tab web chuyển từ dải im sang đổ
    chuông. Chuông còn dưới 2 giây thì thôi.
  - Cách máy chủ biết: trang `/desktop/chat` trong trợ lý nối socket với `auth: { client: 'desktop-chat', calls: true }` (nhãn `desktop-chat-calls` của
    `NotificationProvider`); realtime-api ghi socket đó vào trạng thái trực tuyến trong Valkey với tiền tố `desktop-chat:calls:` (vẫn không tính "đang mở web").
    Chỉ trang chat (có `CallProvider`) mang nhãn này; trang hồ sơ/công việc nhúng trong trợ lý thì không. Không dựa vào kết nối của lõi Rust (khoá thiết bị):
    Trợ lý nay mở sẵn trang chat ngay khi chạy (không đợi người dùng mở khu chat), nên **trợ lý đang chạy là web chỉ hiện dải im**. Cố ý giữ như vậy
    (không đổ chuông thêm ở tab web): hai nơi cùng kêu trên một máy là thừa, điện thoại vẫn đổ chuông qua push, và trợ lý rớt thì sau 6 giây web tự đổ
    chuông. Nếu sau này cần "đổ chuông ở mọi nơi", chỉ đổi `ringTarget` ở máy chủ.
  - Nhãn chỉ ảnh hưởng nơi đổ chuông, không cho thêm quyền gì (đăng nhập vẫn bằng cookie phiên). Mã: `realtime-calls.ts` (`ringTarget`, `desktopLeft`),
    `realtime-presence.ts` (`hasDesktopCalls`), `realtime.gateway.ts`, `call-layer.tsx` (`IncomingOnAssistantBar`).
- **Chuông** 45 giây rồi tự nhỡ. Người gọi bấm huỷ khi chưa ai nhận là huỷ cả cuộc. Cuộc 1-1/nhóm vừa gọi kết thúc khi hết người nghe; cuộc đã mời thêm người giữa chừng thành "phòng họp",
  chủ phòng ở lại một mình vẫn giữ phòng. Chủ phòng rời mà còn người thì quyền chủ phòng chuyển cho người đang nghe đầu tiên.

### Cuộc gọi đến khi app mobile tắt (thông báo đẩy FCM)

Socket realtime chỉ sống khi app mobile (Flutter) còn mở; app tắt hẳn hoặc ở nền quá ~30 giây thì không nhận được `call.incoming`. Máy chủ vì vậy đẩy thêm **FCM** để điện thoại đổ chuông như Zalo.

**Kiến trúc** (không làm chậm đường tín hiệu cuộc gọi, không thêm bí mật mới ngoài `FIREBASE_SERVICE_ACCOUNT` đã có ở worker):

```text
realtime-api (quyết ai được mời / ai bận)
   └─ RabbitMQ  core.call.push.incoming | core.call.push.cancelled      (bất đồng bộ, lỗi chỉ ghi log)
        └─ worker (hàng đợi riêng core.call.push.v1) ── tra token trong DB công ty (core_schema.fcm_device_tokens)
             └─ FcmPushDispatcher.handleCallIncoming / handleCallCancelled ── FCM ──▶ Android / iOS
```

- **Khi nào đẩy "đổ chuông"** (`call.incoming`): gọi mới (`call.invite`) và mời thêm giữa cuộc (`call.add`), cho MỌI thiết bị mobile đã đăng ký token của người nhận,
  **kể cả khi người đó đang có socket** (điện thoại vẫn đổ chuông; mobile tự chống trùng theo `callId`). Không gửi cho người gọi (hoặc chủ phòng đang mời). Người đang bận
  (máy chủ đã đánh dấu `busy`) không được đẩy. Gói quá hạn chuông (`expiresAt`) bị worker bỏ, không đổ chuông muộn.
- **Khi nào đẩy "huỷ chuông"** (`call.cancelled`): người đang ở trạng thái được mời mà không còn nữa. Gồm: người gọi huỷ (`cancelled`), hết giờ chuông (`timeout`), chủ phòng kết thúc /
  hết người nghe (`ended`), và chính người đó **nhận / từ chối / rời** ở một nơi (`accepted`/`declined`/`left` kèm `handledBy: self`: gửi cho cả các thiết bị khác của họ để tắt chuông;
  thiết bị đã xử lý tự biết nên bỏ qua gói này). Nhóm: người khác nhận máy thì người còn lại vẫn đang đổ chuông, không bị huỷ.
- **Gói tin** (`firebaseCallMulticastMessage` trong `packages/platform/chat/src/lib/fcm-dispatcher.ts`):
  - **Android: DATA-ONLY** (không có khối `notification`), `priority: high`, `ttl` = thời gian chuông còn lại (không quá `ringTimeoutMs`; huỷ chuông 60 giây), `collapseKey = call:<callId>`
    (gói huỷ đè lên gói đổ chuông còn kẹt ở máy offline). App tắt hẳn vẫn chạy bộ xử lý nền FCM và tự dựng màn hình/thông báo cuộc gọi toàn màn hình.
  - **iOS khi chưa có token VoIP** (app cũ hoặc chưa cấu hình APNs): đổ chuông bằng gói **alert** (tiêu đề "<tên> đang gọi", nội dung "Cuộc gọi thoại|video" kèm " · <tên nhóm>" nếu là nhóm), `sound: default`,
    `apns-priority: 10`, `apns-push-type: alert`, `apns-expiration` = hạn chuông, `apns-collapse-id = call:<callId>`, `thread-id = callId`, `interruption-level: time-sensitive`, kèm cùng khối data.
    Huỷ chuông trên iOS là gói nền (`content-available`, `apns-priority: 5`) để app dọn thông báo theo `thread-id`.
- **iPhone tắt hẳn app: APNs VoIP (PushKit + CallKit)** (`packages/platform/chat/src/lib/apns-voip.ts`). Thiết bị iOS đăng ký thêm `voipToken` (chuỗi hex PushKit) và `apnsSandbox`
  (bản Debug Xcode) ở `POST /api/platform/v1/push/devices`, lưu cùng dòng thiết bị (`core_schema.fcm_device_tokens.voip_token`, `apns_sandbox`; migration `0039-fcm-voip-token`).
  - Chỉ `call.incoming` đi VoIP: HTTP/2 tới `api.push.apple.com` (hoặc `api.sandbox.push.apple.com` nếu `apnsSandbox`), `apns-push-type: voip`, `apns-topic: <bundle>.voip`,
    `apns-priority: 10`, `apns-expiration` = hạn chuông, JWT ES256 ký bằng khoá `.p8` (cache 50 phút). Gói JSON: `type, callId, conversationId, media, fromUserId, fromName, groupName,
    participantCount (số), ringTimeoutMs (số), expiresAt (ISO UTC), deepLink`.
  - **`call.cancelled` KHÔNG BAO GIỜ đi VoIP** (Apple thu hồi token nếu nhận VoIP mà app không bật CallKit ngay): vẫn là gói nền của FCM như trên.
  - Máy đã đổ chuông bằng VoIP thì KHÔNG gửi thêm gói alert của FCM (tránh đổ chuông hai lần). VoIP lỗi tạm thì máy đó rơi về gói FCM; APNs báo token hỏng
    (410 / `Unregistered` / `BadDeviceToken`) thì bỏ `voip_token` (giữ token FCM). Đăng xuất (`DELETE /push/devices`) xoá cả dòng nên token VoIP đi theo.
  - Biến môi trường ở worker (Coolify): `APNS_AUTH_KEY` (nội dung PEM của `AuthKey_<KeyID>.p8`, cho phép `\n`) hoặc `APNS_AUTH_KEY_PATH`; tuỳ chọn `APNS_KEY_ID` (mặc định `SV9942D4MG`),
    `APNS_TEAM_ID` (mặc định `W689RPSPTX`), `APNS_VOIP_TOPIC` (mặc định `com.savina.enterprise.platform.voip`). Chưa đặt khoá thì bỏ qua êm (log cảnh báo một lần) và iPhone vẫn nhận gói FCM.
    KHÔNG commit khoá `.p8`.
- **Hợp đồng data (mọi giá trị là chuỗi, theo FCM).** Đổ chuông:

  | Khoá | Ý nghĩa |
  | --- | --- |
  | `type` | `call.incoming` |
  | `callId`, `conversationId` | UUID |
  | `media` | `audio` hoặc `video` |
  | `fromUserId`, `fromName` | người gọi (chủ phòng nếu là mời thêm giữa cuộc) và tên hiển thị (không tra được thì "Đồng nghiệp") |
  | `groupName` | tên nhóm nếu cuộc gọi bắt đầu từ chat nhóm; **rỗng nếu 1-1** |
  | `participantCount` | số người đang tham gia + đang được mời lúc đổ chuông |
  | `ringTimeoutMs` | thời gian chuông CÒN LẠI (ms) tại lúc worker gửi (không quá 45 000) |
  | `expiresAt` | hạn chuông, ISO UTC; quá hạn thì app bỏ qua |
  | `deepLink` | đường dẫn logic của hội thoại `/chat/<conversationId>` (cùng quy ước với gói chat) |
  | `webLink` | `deepLink` đã dịch bằng `notificationDeepLink`: `/dashboard#chat/<conversationId>` |
  | `ringOn` | luôn `all` |

  Huỷ chuông: `type` = `call.cancelled`, `callId`, `reason` (`accepted`, `declined`, `cancelled`, `timeout`, `ended`, `left`), `handledBy` (`self` nếu chính người nhận đã xử lý ở thiết bị khác, còn lại là chuỗi rỗng).
  App coi `callId` đang nghe/đang đổ chuông trên chính thiết bị mình là đã xử lý và bỏ qua gói `handledBy: self`; nhớ các `callId` đã huỷ (gói huỷ có thể tới trước gói đổ chuông khi mạng chập chờn).
- **Token chết** xoá theo cơ chế sẵn có của FCM (`registration-token-not-registered` xoá ngay; lỗi tạm thời tăng `failure_count`, quá 20 lần thì xoá).
- **Biến môi trường**: `CALL_PUSH_ENABLED` (mặc định `true`, `false` để tắt) đặt ở **cả `realtime-api` (ngừng phát sự kiện) lẫn `worker` (ngừng gửi)**; cần `FIREBASE_SERVICE_ACCOUNT` ở worker (đã có cho push chat). Chưa
  có FCM thì worker không gửi gì và chuông trong ứng dụng không đổi. `WORKER_CALL_PUSH_PREFETCH` (mặc định 8) chỉnh số gói xử lý song song.
- **Android xử lý NATIVE (app mobile)**: gói `call.incoming` / `call.cancelled` được dịch vụ FCM native của app dựng thành thông báo cuộc gọi (CallStyle, chuông, rung, toàn màn hình) hoặc tắt ngay khi tiến trình
  được hệ thống dựng lại (kể cả sau khi vuốt tắt app), không chờ engine Flutter; isolate nền của Flutter vẫn nhận cùng gói nhưng bỏ qua vì `callId` đã được ghi nhận. Máy chủ KHÔNG đổi cách gửi (vẫn
  data-only, `priority: high`, `ttl` = chuông còn lại, `collapseKey = call:<callId>`): đó là cấu hình đúng để FCM giao tới app đã bị dừng. Hãng máy coi vuốt tắt là "buộc dừng" (Xiaomi, Oppo, Realme, Vivo, Huawei,
  một số Samsung) thì không giao FCM nếu chưa cấp "Tự khởi động": chỉ hướng dẫn được ở app, không bật được bằng mã.
- **Thử cuộc gọi đến** (`POST /api/realtime/v1/calls/test-ring`, mọi người dùng đã đăng nhập): sau 10 giây gửi MỘT push cuộc gọi thử (cùng gói data-only như cuộc gọi thật, `test: true` trong sự kiện nội bộ,
  tên người gọi hiện "Cuộc gọi thử", không tra DB) tới các điện thoại của CHÍNH người bấm, rồi gửi huỷ chuông khi hết giờ. Tối đa một lần mỗi 20 giây mỗi người (429 nếu dồn); 503 nếu tắt tính năng gọi hoặc
  `CALL_PUSH_ENABLED=false`. Dùng cho nút "Thử cuộc gọi đến" ở Cài đặt thông báo của app mobile để người dùng vuốt tắt app rồi kiểm nghiệm. Không tạo cuộc gọi thật; bấm Nghe trên cuộc thử sẽ báo "cuộc gọi không còn".
- **Giới hạn**: iOS chưa có CallKit/PushKit nên chỉ là thông báo alert (không đổ chuông liên tục, không hiện màn hình gọi hệ thống; app đã tắt hẳn do người dùng vuốt thì iOS không đánh thức
  được bằng gói data); Android phụ thuộc quyền "hiện toàn màn hình" và không bị hệ thống tối ưu pin hạn chế; thứ tự giữa gói đổ chuông và gói huỷ không đảm bảo tuyệt đối. Gửi push là cố gắng tốt nhất:
  FCM/RabbitMQ lỗi thì cuộc gọi trong ứng dụng vẫn chạy bình thường.
- **Cách kiểm** (không đụng dữ liệu thật): `pnpm nx test platform-chat` (gói tin, người nhận, huỷ chuông, lỗi FCM, cờ tắt) và `pnpm nx test realtime-api` (`realtime-call-push.spec.ts`);
  kiểm với PostgreSQL thật: `CORE_CHAT_TEST_ADMIN_URL=postgresql://<user>:<mk>@127.0.0.1:<cổng>/postgres pnpm --filter @enterprise-platform/platform-chat exec jest call-push.integration`.
  Kiểm trên máy thật: dùng hai tài khoản, một tài khoản đăng nhập app mobile rồi vuốt tắt hẳn app, tài khoản kia gọi; xem log worker (`Call push consumer`) và `docker logs` của realtime-api (`[call-push]`) khi không thấy chuông.
- Mã: hợp đồng `packages/contracts/realtime/src/lib/call-push.ts`; phát sự kiện `apps/realtime-api/src/app/realtime-call-push.ts` + `realtime-calls.ts` (`pushIncoming`, `pushCancels`); gửi
  `packages/platform/chat/src/lib/call-push-payload.ts`, `fcm-dispatcher.ts`; hàng đợi `core.call.push.v1` ở `apps/worker/src/main.ts`.

### Thẻ cuộc gọi trong hội thoại

Trước đây client từng gửi dòng tóm tắt dạng chữ ("Cuộc gọi video · 05:12") vào chat rồi được gỡ (`postHistory`). Nay thay bằng **tin `call` có cấu trúc do máy chủ tạo**: không còn client nào tự ghi tóm tắt.

```text
realtime-api (cuộc gọi thực sự kết thúc, MỌI endReason)
   └─ RabbitMQ  core.call.ended   (đúng một sự kiện cho mỗi cuộc, bất đồng bộ, lỗi chỉ ghi log; realtime-api không chạm DB công ty)
        └─ worker (hàng đợi core.call.ended.v1) ── recordCallMessage: INSERT tin kind='call' (idempotent theo callId) + tín hiệu realtime message.created
             └─ nếu tin vừa được tạo lần đầu: FcmPushDispatcher.handleCallMissed ── thông báo "Cuộc gọi nhỡ" (mục dưới)
```

- **Tin**: bảng `chat_schema.messages`, `kind = 'call'` (migration core `0036-chat-call-messages`, thêm cột `call_meta jsonb`, cho phép `kind = 'call'`, chỉ mục duy nhất theo `call_meta->>'callId'`). `sender_id` = người gọi
  (coi như đã đọc), `body` = chữ dự phòng cho bản app cũ chưa biết `call` ("Cuộc gọi video · 05:12", "Cuộc gọi thoại nhỡ", "Cuộc gọi thoại bị từ chối", "Cuộc gọi thoại · máy bận"). Tin nằm ở thời điểm GHI (không phải lúc
  kết thúc) để không rơi trước mốc đã đọc của ai. Hội thoại đã mất hoặc cuộc chung toàn công ty (không gọi được) thì không tạo tin.
- **Hợp đồng `ChatMessageView`** (`packages/contracts/chat`): `kind: 'text' | 'system' | 'call'`, thêm `call?: ChatCallMeta | null` (chỉ tin `call`). Client đọc `call`:

  | Trường | Ý nghĩa |
  | --- | --- |
  | `callId`, `media` (`audio`\|`video`), `mode` (`pair`\|`room`), `initiatorId` | định danh, loại, người gọi |
  | `startedAt`, `answeredAt` (hoặc `null` nếu không ai nhận), `endedAt` | ISO UTC |
  | `durationSeconds` | thời lượng đàm thoại (từ lúc hai bên có tiếng `connectedAt`; máy chủ cũ / chưa biết mốc có tiếng: từ lúc có người nhận); 0 nếu không ai nhận hoặc `join_timeout` |
  | `endReason` | `hangup`, `cancelled` (người gọi huỷ khi chưa ai nhận), `declined` (mọi người từ chối), `timeout` (hết chuông), `busy`, `host_ended`, `join_timeout` (đã nhận máy nhưng không nối được tiếng: "Không kết nối được") |
  | `participants[]` | `{ userId, status }`, trạng thái CUỐI: `left` (đã vào cuộc, kể cả người gọi), `declined` (từ chối, hoặc bấm kết thúc khi đang đổ chuông), `missed` (hết chuông / người gọi huỷ), `busy`, `invited`, `joined` |

  **Hiển thị theo góc nhìn từng người do client tự suy** từ `participants` + id người xem: người gọi (`initiatorId` = mình): có `answeredAt` thì "đã gọi + thời lượng", không thì theo `endReason`
  (`cancelled` đã huỷ, `declined` bị từ chối, `busy` máy bận, còn lại không trả lời). Người được mời: trạng thái của mình `left` = đã nghe máy, `declined` = đã từ chối, còn lại (`missed`/`busy`/`invited`) = cuộc gọi nhỡ.
  Nút "GỌI LẠI" là việc của client (gọi `call.invite` vào đúng hội thoại).
- **Trong danh sách hội thoại**: `lastMessage.kind = 'call'`, `lastMessage.excerpt` đã theo góc nhìn người xem ("Cuộc gọi nhỡ", "Cuộc gọi video", "Cuộc gọi thoại", "Cuộc gọi đã huỷ", "Cuộc gọi không trả lời",
  "Cuộc gọi bị từ chối", "Đã từ chối cuộc gọi", "Người nhận đang bận") và `lastMessage.call`.
- **Chưa đọc**: tính như tin thường cho người KHÔNG phải người gọi và chưa nghe máy (trạng thái cuối `missed`); người đã nhận, đã từ chối, người gọi thì không tăng số chưa đọc. "Đánh dấu đã đọc tất cả" tính cả thẻ này.
- **Không làm được với thẻ**: sửa, thu hồi, ghim, thả cảm xúc, chuyển tiếp, trả lời (`kind !== 'text'` bị từ chối như tin hệ thống); không xuất hiện ở tìm kiếm tin hay mục tệp/liên kết. Xoá lịch sử/ẩn cuộc trò chuyện phía mình như mọi tin.
  Thẻ mới hiện lại cuộc đã bị người dùng ẩn (như tin mới).
- **Realtime**: tín hiệu `core.chat.changed` `message.created` tới các thành viên còn lại (không gồm người gọi: máy người gọi tự làm mới khi cuộc gọi kết thúc). KHÔNG ghi `core.chat.message` nên KHÔNG có thông báo đẩy chat (đã có
  thông báo "Cuộc gọi nhỡ" riêng, tránh trùng). Client không nên hiện toast/thông báo máy tính cho tin `kind: 'call'` nhận qua tín hiệu này.
- **Giới hạn**: cuộc gọi kết thúc nhưng replica giữ hẹn giờ chuông chết đột ngột (không ai gọi `expire`) thì không có sự kiện nào nên không có thẻ (hiếm; bản ghi cuộc gọi tự hết hạn).
- **Triển khai**: chạy migrator (migration core 0036) TRƯỚC khi đưa API/worker mới lên (truy vấn tin dùng cột `call_meta`); bản app cũ chạy bình thường với schema mới.
- Mã: `packages/contracts/realtime/src/lib/call-ended.ts` (`CORE_CALL_ENDED_EVENT`), `packages/platform/chat/src/lib/call-message.ts` (đọc sự kiện, `callMetaOf`, chữ dự phòng, xem trước), `call-message.store.ts`
  (`recordCallMessage`), `chat.store.ts` (đọc tin, chưa đọc, xem trước), `apps/worker/src/main.ts` (hàng đợi `core.call.ended.v1`), `apps/realtime-api/src/app/realtime-calls.ts` (`logEnded`).

### Họp bằng link

Tạo cuộc họp có link `https://erp.svndts.com/meet/<mã>`, gửi vào chat hay chia sẻ nơi khác; **ai đăng nhập cùng công ty mở link là vào** (xem trước mic/camera rồi Tham gia), không đổ chuông,
không cần ai mời. Hợp đồng API cho web và mobile: **`docs/meeting-link-api.md`**.

```text
web / mobile ──POST /api/platform/v1/meetings (tạo), GET .../mine, GET .../by-code/:code, DELETE .../:id ──▶ core API (chat_schema.meetings, DB công ty)
     │
     └─socket `meeting.join {code}` ──▶ realtime-api ──GET by-code (cookie của chính người vào)──▶ core API   (cuộc họp thuộc công ty này, còn hạn?)
                                          └─ Valkey: phòng họp (con trỏ meetingId -> callId) + CallState có `meeting`, không `conversationId`
        thẻ LiveKit: POST /api/realtime/v1/calls/:callId/token (như cuộc gọi); heartbeat, call.moderate, call.add, call.end dùng nguyên
```

- **Hai nửa**: cuộc họp BỀN (tên, mã, người tạo, giờ dự kiến, thu hồi) nằm ở DB công ty qua core API, bảng `chat_schema.meetings` (migration core **0037-chat-meetings**, bảng mới, tương thích ngược);
  PHÒNG họp (ai đang trong phòng) là trạng thái tạm trong Valkey, tái dùng nguyên máy trạng thái cuộc gọi (`mode: 'room'`, LiveKit, chủ phòng, mute/kick, giới hạn `CALL_MAX_PARTICIPANTS` = 25 trên VPS).
  realtime-api vẫn KHÔNG chạm DB công ty: mỗi lần `meeting.join` nó hỏi core bằng cookie của người vào (nên thu hồi/hết hạn có hiệu lực ngay cho người vào sau).
- **Không phải cuộc gọi trong hội thoại**: `CallState.conversationId` vắng, `CallState.meeting = { id, code, title, ownerId }`; KHÔNG sinh thẻ cuộc gọi trong chat (`core.call.ended` không phát), KHÔNG push
  "đang gọi"/"cuộc gọi nhỡ". Người đang trong họp là "bận" với cuộc gọi khác như thường.
- **Mã link**: 12 ký tự viết thường từ 32 ký tự (Crockford, không i/l/o/u) = **60 bit** từ CSPRNG; duy nhất trong công ty (chỉ mục duy nhất, trùng thì sinh lại); so khớp không phân biệt hoa/thường.
  Mã là bí mật chia sẻ, nên tra mã giới hạn **60 lần/phút/người** (core) và vào họp **20 lần/phút/người** (realtime), tạo **10/phút/người**.
- **Bảo mật**: mọi đường đều theo công ty của phiên (mỗi công ty một DB nên người công ty khác không có cách nào tra ra); không tồn tại / hết hạn / thu hồi / khác công ty / mã sai dạng đều trả CÙNG một câu
  404 "Cuộc họp không tồn tại hoặc bạn không có quyền." (không lộ tên cuộc họp cho người ngoài). Chỉ người tạo thu hồi (người khác nhận 404 như không có). Thẻ LiveKit chỉ cấp cho người đang `joined`,
  không có quyền quản trị phòng (như cuộc gọi).
- **Chủ phòng** = người tạo cuộc họp khi họ ở trong phòng (họ vào sau thì lấy lại quyền); chưa vào thì người đầu tiên tạm giữ, rời thì chuyển cho người đang nghe đầu tiên, `make-host` chuyển tay.
  Chủ phòng tắt mic (`mute`), mời ra (`kick`), kết thúc cho tất cả (`call.end {all:true}`), mời thêm (`call.add`).
- **Mời ra không vào lại**: `CallState.kicked` ghi người bị mời ra; họ không tự vào lại bằng link (`forbidden`) tới khi phòng đóng (hết người / kết thúc cho tất cả) hoặc chủ phòng chủ động mời lại. Người đó vẫn
  mở được link từ tài khoản khác.
- **Vòng đời phòng**: người đầu tiên mở phòng, hết người thì phòng đóng NGAY (không chờ 2-5 phút) và con trỏ được xoá; link vẫn dùng được, người vào sau mở phòng mới. Cuộc họp bền hết hạn sau **30 ngày kể từ
  lần dùng cuối** (mở trang hoặc vào họp; ghi tối đa mỗi giờ một lần) hoặc khi người tạo thu hồi; hàng cũ (thu hồi > 30 ngày, không dùng > 90 ngày) được dọn khi có người tạo cuộc họp mới. Thu hồi khi phòng đang họp thì
  phòng đó chạy tới khi hết người, người mới không vào được.
- **Mời thêm đổ chuông**: chủ phòng bấm "mời thêm" = `call.add` hiện có (kiểm danh bạ công ty, tối đa 50 người/lần): người được mời nhận `call.incoming` qua socket với `call.meeting` (tiêu đề cuộc họp) và nhận/từ chối
  bằng `call.accept`/`call.decline`; chuông 45 giây. **Chưa đẩy FCM** cho lời mời họp (app mobile tắt hẳn thì không đổ chuông, mở link vẫn vào được).
- **Triển khai**: chạy migrator (core 0037) TRƯỚC khi đưa `api` mới lên (nếu `api` chạy trước migration thì tạo họp trả 503, danh sách rỗng, đọc 404, không hỏng chỗ khác); sau đó `api`, rồi `realtime-api`
  (cần `PLATFORM_INTERNAL_URL` đã có), rồi `web`. Không có biến môi trường bắt buộc mới; tuỳ chọn `MEETING_PUBLIC_BASE_URL` (ở `api`, mặc định `https://erp.svndts.com`) cho trường `url`. `worker` không đổi. Nginx không đổi
  (`location /` đã chuyển `/meet/*` sang `apps/web`).
- **Chưa làm**: ghi hình, phòng chờ, khách ngoài công ty, push FCM cho lời mời họp, thời gian chờ khi phòng trống (tải lại trang khi là người duy nhất sẽ mở phòng mới), danh sách cuộc họp tôi được mời (chỉ có "do tôi tạo").
- Mã: hợp đồng `packages/contracts/chat/src/lib/contracts-chat-meetings.ts`, `packages/contracts/realtime/src/lib/{call-signal,meeting-join}.ts`; core `packages/platform/chat/src/lib/meeting.{store,service,controller}.ts`;
  realtime `apps/realtime-api/src/app/realtime-calls.ts` (`joinMeeting`), `realtime-meeting-directory.ts`, `realtime-call-store.ts` (con trỏ phòng), `realtime.gateway.ts` (`meeting.join`).
- **Cách kiểm**: `pnpm nx test realtime-api` (`realtime-meetings.spec.ts`), `pnpm nx test platform-chat`; với PostgreSQL thật: `CORE_CHAT_TEST_ADMIN_URL=postgresql://<user>:<mk>@127.0.0.1:<cổng>/postgres pnpm --filter @enterprise-platform/platform-chat exec jest meeting`.

### Bắt máy nhanh và không rớt cuộc gọi (17/12/2026)

Sự cố 16-17/12: người nhận bấm bắt máy thì xoay lâu / không vào được; bắt được thì không nghe tiếng; cuộc gọi dài hay rớt. Nguyên nhân và cách sửa:

- **Nhận máy phụ thuộc socket.** App vừa thức dậy từ push có cookie hết hạn: bắt tay socket bị từ chối (400 "Session is not active."), làm mới phiên rồi
  socket.io lùi dần 2-30 giây mới nối lại; nhận máy (`call.accept`) chỉ đi socket nên chờ tới hết chuông. Nay có REST (không cần socket), dùng chung logic với socket:

  | Đường (`POST /api/realtime/v1/calls/:callId/...`) | Trả về (HTTP 200) | Ghi chú |
  | --- | --- | --- |
  | `accept` | `{ ok: true, call, token }` (`token` đúng dạng `POST .../token`) hoặc `{ ok: false, error, message }` | Nhận + thẻ LiveKit MỘT lượt. Nhận lại khi đã nhận vẫn `ok`. |
  | `decline` | `{ ok: true }` hoặc lỗi | Như `call.decline`. |
  | `end` | `{ ok: true }` hoặc lỗi | Như `call.end` (không có "kết thúc cho tất cả"). Web gọi bằng `navigator.sendBeacon` khi đóng cửa sổ cuộc gọi. |
  | `heartbeat` | như `CallAck` | Nhịp tim khi socket chưa nối lại được. |

  Đăng nhập như các đường `calls/*` (401 khi chưa đăng nhập). Có `Origin` mà không nằm trong `REALTIME_ALLOWED_ORIGINS` thì 403 (chặn trang lạ bấm hộ); app
  không gửi `Origin` thì cho qua. Mọi bên nhận đúng sự kiện như khi dùng socket (người gọi thấy "đã nhận", thiết bị khác tắt chuông, huỷ push). Máy chủ cũ trả
  404: client lùi về socket. Hợp đồng: `CallAcceptResponse`, `CallDeclineResponse`, `CallEndResponse`, `callRestPath` trong `contracts-realtime`.
- **Socket ngắt là rời cuộc ngay.** Trước đây socket ngắt (mất mạng, đổi 4G/wifi, hoặc `RealtimeSessionRevalidator` ngắt khi access token 1 giờ của lúc bắt tay
  hết hạn) thì người đó rời NGAY, cuộc 1-1 kết thúc và phòng LiveKit bị xoá dù tiếng vẫn tốt. Nay máy chủ chờ `CALL_RECONNECT_GRACE_MS` (30 giây): trong lúc đó
  thiết bị gửi nhịp tim (socket mới hoặc REST, ở replica nào cũng được, ghi "còn sống" trong Valkey `enterprise:call:<t>:seen:<call>:<user>`) thì ở lại và
  socket mới giữ người đó trong cuộc; không thì rời như trước. Người nhận bằng REST (chưa socket nào giữ) im lặng quá 75 giây (`CALL_HEARTBEAT_TTL_MS`) thì rời.
  Web gửi nhịp tim ngay khi vào phòng và ngay khi realtime nối lại.
- **Socket web nối lại ngay** (`packages/shared/ui/src/lib/notification-client.ts`): có mạng lại (`online`, kể cả khi trang ẩn), trang hiện lại / được
  chọn, hoặc trợ lý máy tính gửi tin `{type:'wake', reason:'resume'|'network'}` lúc máy thức dậy / đổi mạng: nếu socket đang đứt (kể cả đang chờ nhịp
  lùi tới 30 giây của socket.io) thì làm mới phiên, đóng hẳn rồi mở lại để bắt tay ngay; socket đang nối tốt (kể cả đang gọi) thì không đụng. Nối xong
  trang tự nhặt cuộc gọi đang đổ chuông (`GET calls/ringing`, `useRingingPickup`).
- **Kiểm lại phiên của socket**: phiên hết hạn / bị thu hồi / đổi người (401/403) vẫn ngắt ngay như trước (không nới bảo mật; thu hồi chủ động vẫn ngắt tức thì
  qua `session.revoked`). Dịch vụ xác thực lỗi TẠM (503, VPS quá tải) thì không ngắt hàng loạt: hỏi lại sau 15 giây, lỗi tạm 3 lần liên tiếp mới ngắt.
- **Web bắt máy**: một lượt REST `accept` (cửa sổ cuộc gọi mới mở không chờ socket nữa); lúc ĐANG ĐỔ CHUÔNG nạp sẵn `livekit-client` và `prepareConnection` tới
  địa chỉ LiveKit (`calls/config` trả thêm `liveKitUrl`), KHÔNG đụng micro/camera trước khi bấm Nhận; khi vào phòng, micro mở song song và không chặn việc vào
  phòng (nghe được người kia trước khi micro sẵn sàng); micro/loa đã nhớ không còn thì dùng mặc định.
- **Không nghe tiếng trên web**: cửa sổ cuộc gọi mở bằng "Nhận" chưa có thao tác của người dùng nên trình duyệt có thể CHẶN phát tiếng. Web theo dõi
  `AudioPlaybackStatusChanged`, hiện nút "Bấm để bật âm thanh" và cú bấm/phím đầu tiên trên trang gọi `room.startAudio()`.
- **Lúc nghe lúc không**: máy chủ LiveKit chưa bật codec `audio/red` (client đã bật RED) nên mất gói là mất tiếng; đã thêm vào `enabled_codecs`. Có chỉ báo
  "Mạng yếu" (ConnectionQuality) cho mình và từng người. Mạng chặn UDP cần TURN/TLS 443 (mục "Triển khai").
- **Gọi người đang bận**: người bận nhận `call.state` của cuộc "máy bận" ngay; web hiện "X vừa gọi ... cho bạn lúc bạn đang bận". Chưa có "cuộc gọi chờ" thật
  (giữ máy để nghe cuộc thứ hai).
- **Cuộc gọi nhỡ ở trợ lý máy tính**: realtime-api báo ngay thông báo loại `chat` "Cuộc gọi nhỡ" (`<người gọi> · Thoại|Video`, mở `/dashboard#chat/<hội thoại>`).
- **Nhật ký vòng đời** (realtime-api, Logger `CallLifecycle`, MỘT dòng JSON mỗi việc, chỉ id và số đo): `call.invite` (người mời, danh sách được mời/bận),
  `call.ring` (`ringOn`, socket gửi được không), `call.push` (incoming/cancelled, số người), `call.accept` / `call.decline` (`via: socket|rest`, `sinceStartMs`),
  `call.token` (`via: accept|token`), `call.socket_lost`, `call.reattach`, `call.leave` (`cause`: hangup, hangup_rest, socket_lost, heartbeat_lost, kicked,
  socket_closed), `call.timeout` (người nhỡ), `call.end` (lý do, `talkMs`, `sinceStartMs`, trạng thái cuối từng người), `call.ringing` (nhặt chuông; rỗng
  thì có `reason`: `no_busy_key`, `not_invited`, `ended`, `ring_over`, `call_missing`, `store_error`). Xem: `docker logs <realtime-api> | grep CallLifecycle`.

### Biết khi nào hai bên thật sự có tiếng, đo đạc phía máy khách (22/12/2026)

Sự cố 22/12: cuộc `4ce70054` người nhận bấm Nhận lúc +9 s nhưng 18 s sau mới nối được LiveKit (lần nối đầu hỏng); người gọi nghe im lặng nên cúp ở +26 s; máy
chủ vẫn ghi `talkMs` 17 s và thẻ "17 giây" vì tính từ lúc bấm Nhận. Sửa:

- **Mốc "hai bên có tiếng"** (`CallState.connectedAt`, mở rộng tương thích ngược của `call.state`): lần đầu có HAI người đang trong cuộc (`joined`) cùng ở trong
  phòng LiveKit với đường tiếng đã thông. Thêm `CallState.mediaTracked` (máy chủ nhận được sự kiện phòng của cuộc này) và `participants[].inRoom`, `roomJoinedAt`.
  App cũ bỏ qua trường lạ. Đọc: `answeredAt` có mà `connectedAt` chưa, `mediaTracked: true` = "bên kia đã nghe, đang kết nối"; có `connectedAt` = "đã kết nối",
  đếm giờ từ đó. Máy chủ phát `call.state` mỗi khi có người vào/rời phòng lúc cuộc đang diễn ra (không phát lúc đang đổ chuông).
- **Nguồn**: (1) **webhook LiveKit** `participant_joined` (LiveKit bản hiện tại gửi khi kết nối của người đó đã hoạt động) / `participant_left` /
  `participant_connection_aborted` / `track_published`; (2) máy chủ **hỏi thẳng LiveKit** (`listParticipants`, trạng thái `ACTIVE` = ICE đã thông) lúc kiểm
  "nhận rồi mà không vào phòng"; (3) mốc `remote_audio` của máy khách (dưới).
- **Webhook**: `POST /api/realtime/v1/internal/livekit/webhook`, chỉ trong mạng Docker (gateway chặn mọi `/api/<x>/v1/internal/...` từ internet). Kiểm chữ ký
  bằng `WebhookReceiver` của `livekit-server-sdk`: tiêu đề `Authorization` là JWT ký bằng `LIVEKIT_API_SECRET`, claim `sha256` = băm thân GỐC (LiveKit gửi
  `application/webhook+json`, realtime-api tự đọc thân thô). Sai chữ ký 401, chưa cấu hình LiveKit 404. Bật phía LiveKit: `LIVEKIT_WEBHOOK_URL` (entrypoint thêm
  khối `webhook:` với `api_key` = `LIVEKIT_API_KEY`). **Không đặt thì không có webhook** nhưng máy chủ vẫn biết lúc có tiếng nhờ mốc `remote_audio` của máy khách
  và nhờ hỏi thẳng LiveKit lúc kiểm "nhận rồi mà không vào phòng" (dưới); chỉ thiếu mốc vào/rời phòng tức thời (đã chạy thử bằng robot cả hai cách).
- **Thời lượng** (`talkMs` của `call.end`, `durationSeconds` của thẻ): từ `connectedAt`; theo dõi được phòng mà chưa bao giờ có tiếng thì 0. `CallEndedPayload` và
  `ConnectCallEndedPayload` thêm `connectedAt` (worker tính từ đó; máy chủ cũ thì như trước).
- **`endReason: 'join_timeout'` ("Không kết nối được")**: đã có người nhận máy mà hai bên CHƯA BAO GIỜ cùng có tiếng: người nhận quá hạn vào phòng (dưới), hoặc
  một bên cúp / bỏ cuộc khi còn "Đang kết nối…" (từ 5 s sau lúc nhận máy; cúp sớm hơn, vd. người gọi huỷ đúng lúc bên kia bấm nghe, là `hangup` 0 giây) mà
  máy chủ đã theo dõi được phòng (như `4ce70054`). Thẻ: hai bên thấy "Không kết nối được" + "Gọi lại"; chữ dự
  phòng "Cuộc gọi thoại · không kết nối được"; xem trước "Cuộc gọi không kết nối được"; thời lượng 0; không tính nhỡ. App cũ: lý do lạ → chữ chung. (Tên này
  khớp app mobile; trên web/trợ lý màn kết thúc cũng mang `reason: 'join_timeout'` + `canRedial`.)
- **Nhận máy mà không vào được phòng** (`CALL_JOIN_TIMEOUT_MS`, mặc định 20 s; 0 = tắt; có hay không có webhook): 20 s sau khi có người bấm Nhận mà chưa có
  `connectedAt`, máy chủ kiểm (cẩn thận để KHÔNG cúp nhầm khi mạng chậm): còn người đang đổ chuông (cuộc nhóm) → kiểm lại khi hết chuông; hỏi thẳng LiveKit
  (`listParticipants`): người "vắng" thật ra đã ở trong phòng (webhook trễ/mất/chưa cấu hình) → ghi nhận theo giờ vào phòng của LiveKit (thời lượng vẫn đúng);
  đang nối dở (đã vào phòng, ICE chưa thông) → chờ thêm 10 s một lần; LiveKit không trả lời → KHÔNG cúp; vắng thật → kết thúc `join_timeout`, nhật ký
  `call.join_timeout` (`absent: ["<userId>:absent|joining"]`). Hẹn kiểm chỉ ở replica nhận lệnh Nhận (replica đó tắt giữa chừng thì không kiểm; web/app tự bỏ
  cuộc sau 30 s).
- **Nhật ký mới** (`CallLifecycle`): `call.media` (sự kiện phòng: `kind`, `userId`, `track`, `reason`), `call.connected` (`via: webhook|livekit_api|client`,
  `answerToConnectMs` = bấm Nhận → có tiếng: con số chính để theo dõi), `call.join_check`, `call.join_timeout`, `call.ring_overdue`, `call.client`,
  `call.client_dropped`, `call.webhook_rejected`; `call.end` thêm `answeredMs`, `connectedMs`, `mediaTracked`.

**Đo đạc phía máy khách** (hợp đồng `packages/contracts/realtime/src/lib/call-telemetry.ts`): `POST /api/realtime/v1/calls/:callId/events` (nhân viên: cookie
phiên web hoặc phiên app như các đường `calls/*`; khách vào họp cũng được) và `POST /api/connect/v1/calls/:callId/events` (khách SVN Connect, thẻ `cx1`).

```json
{ "platform": "ios|android|web|desktop", "appVersion": "2.1.0", "network": "wifi|cellular|ethernet|none|unknown", "sentAt": "ISO (tuỳ chọn)",
  "events": [ { "stage": "answer_tapped", "at": "2026-12-22T01:00:09.120Z", "detail": "≤ 200 ký tự" } ] }
```

- `stage` ∈ `incoming_shown`, `answer_tapped`, `accept_ok`, `token_ok`, `room_connecting`, `room_connected`, `remote_audio`, `reconnecting`, `reconnected`,
  `connect_retry`, `connect_failed`, `ended_local`, và (29/12, chỉ cuộc 1-1) `mic_opening`, `mic_published`, `mic_failed`, `remote_mic`, `audio_heard`. Tối đa
  20 mốc/lần (thừa bỏ), mốc lạ / giờ sai bị bỏ, chuỗi bị làm sạch (bỏ xuống dòng) và cắt.
- Mốc micro/tiếng (29/12, sự cố 17031500: người nhận vào phòng 1,8 s nhưng micro tới máy chủ 13 s sau): `mic_opening` bắt đầu mở micro của mình (lần đầu trong
  cuộc); `mic_published` LiveKit đã xác nhận phát micro, `detail` `ms=<từ mic_opening>`; `mic_failed` mở/phát micro hỏng, `detail`
  `permission|busy|timeout|other` (không gửi nội dung lỗi gốc; `timeout` = mở quá 10 s chưa phát, phát được sau đó vẫn có `mic_published`); `remote_mic` lần đầu thấy micro của người kia đã phát và mình đã đăng ký nhận, `detail`
  `ms=<từ lúc người đó vào phòng>`; `audio_heard` lần đầu THỰC SỰ có tiếng người kia (luồng đã đăng ký, không tắt tiếng, `packetsReceived`/`bytesReceived` > 0, hỏi mỗi 300 ms; không
  đọc được số liệu thì tính từ lúc đăng ký nhận), gửi NGAY.
  `remote_audio` giữ nguyên nghĩa (máy chủ dùng làm `connectedAt`), `detail` `heard` (nhận được luồng tiếng) hoặc `no_mic` (người kia không phát micro quá 3 s).
  Mỗi mốc một lần mỗi cuộc. Giao diện cuộc 1-1 chỉ đếm giờ khi có tiếng thật ("Đang chờ tiếng…"; người kia có micro nhưng tự tắt vẫn coi là thông; vào phòng
  10 s chưa PHÁT micro thì "Chưa nghe được tiếng của <tên>" và đếm giờ; đã phát mà chưa có gói tiếng vẫn "Đang chờ tiếng…"; micro tới muộn thì dòng báo
  biến mất, đồng hồ chạy tiếp). Cùng luật cho cuộc gọi với khách ERP Connect (cổng khách, cá nhân, cầu nối, trợ lý) và app mobile.
- Luôn **204** (sai dạng, không thuộc cuộc gọi, quá 30 lần/phút cũng 204: đo đạc không làm phiền cuộc gọi); 401 chưa đăng nhập, 403 `Origin` lạ. Nhận cả thân
  `text/plain` (`sendBeacon`). Chỉ người trong cuộc; cuộc đã kết thúc vẫn nhận (bản ghi giữ 10 phút sau khi kết thúc). Máy chủ cũ (chưa có đường này) trả 404:
  app tắt đo đạc.
- Dung sai cho app: `network` kiểu `connectivity_plus` (`mobile`, `4g`, `lte`... → `cellular`; `wi-fi` → `wifi`); `at`/`sentAt` dạng số mili-giây cũng đọc được;
  mốc lạ bị bỏ riêng mốc đó (mốc đúng vẫn ghi) và tên mốc lạ ghi vào `call.client_dropped` (`reason: unknown_stage`, `stages`) để sửa app.
- Mỗi mốc một dòng `{"event":"call.client", callId, userId, stage, sinceStartMs, lagMs, clientAt, platform, appVersion, network, detail}`; `sinceStartMs` theo giờ
  máy chủ (có `sentAt` thì bù lệch giờ máy khách, không thì tin đồng hồ máy khách); `lagMs` = gửi muộn bao lâu.
- `remote_audio` (nghe được tiếng người khác) mà máy chủ chưa có `connectedAt` thì lấy làm `connectedAt` (cứu khi webhook trễ/mất hoặc chưa cấu hình). MỖI máy
  gửi `remote_audio` của chính nó (kể cả khi đồng hồ đã chạy theo `connectedAt` của máy chủ): có mốc của cả hai bên mới biết tiếng thông hai chiều. Nên gửi
  `remote_audio`, `audio_heard`, `room_connected`, `connect_failed`, `ended_local` NGAY (không gom), các mốc khác gom ~1 s; `ended_local` một lần mỗi cuộc.
- Xem: `docker logs <realtime-api> 2>&1 | grep '"call.client"' | grep <callId>`.

**Máy chủ — rà máy trạng thái (22/12)**: hẹn giờ chuông chỉ ở replica nhận lệnh gọi; replica đó tắt (deploy) thì người gọi kẹt "Đang đổ chuông" mãi. Nay nhịp tim
thấy chuông quá hạn hơn 5 s thì tự cho hết chuông (`call.ring_overdue`). Kiểm "còn sống" lỗi Valkey thì thử lại một lần sau 5 s. Controller REST/webhook nhận
gateway bằng `@Inject(...)` tường minh: trước đây `@Optional() gateway?: RealtimeGateway | null` bị TypeScript ghi kiểu `Object` nên Nest tiêm `undefined` và
REST nhận/từ chối/cúp KHÔNG báo ai qua socket (robot kịch bản 00; `app.module.spec.ts` chặn lặp lại).

**Một người — MỘT thiết bị nhận máy (22/12)**: cùng tài khoản mở ở nhiều nơi (điện thoại, web, trợ lý) thì đổ chuông ở mọi nơi nhưng chỉ nơi bấm Nhận ĐẦU TIÊN
giữ cuộc gọi. Thiết bị = băm của phiên đăng nhập (`participants[].device`, ổn định qua làm mới phiên; khách Connect theo phiên thẻ `cx1`). Hợp đồng:

- Nhận ở thiết bị thứ hai (REST `POST calls/:id/accept`, `POST connect/v1/calls/:id/accept`): **HTTP 409**, thân
  `{ "statusCode": 409, "ok": false, "error": "answered_elsewhere", "code": "answered_elsewhere", "message": "Bạn đã nhận cuộc gọi này trên thiết bị khác." }`,
  KHÔNG có thẻ; socket `call.accept` trả ack `{ ok: false, error: "answered_elsewhere", message }`. Lấy thẻ (`POST .../token`) từ thiết bị đó cũng 409 như trên.
  Máy chủ gửi `call.state` cho người đó để mọi thiết bị khác tắt chuông (mình là `joined`).
- Thiết bị không giữ cuộc gọi gửi `end` (REST hay socket) thì bị BỎ QUA (`call.end_ignored`): thiết bị bị từ chối không được làm rớt cuộc đang nói.
- Thiết bị bị LiveKit đá vì trùng danh tính (`DUPLICATE_IDENTITY`) thì nhường: không vào lại, không gọi `end`. Định danh LiveKit vẫn là `userId` (không thêm hậu
  tố thiết bị: hậu tố làm một người thành hai trong phòng, đếm người/chủ phòng sai).

**Web và trợ lý máy tính** (`packages/features/chat/src/lib/call/`): nối LiveKit tối đa 3 lần (chờ 10/12/15 s, thẻ mới từ lần 2), màn "Đang kết nối…" (lần 2+:
"Mạng chậm, đang thử kết nối lại (lần N/3)…", có nút Huỷ); bên kia đã nghe mà chưa có tiếng: "Đang kết nối…" + ô "<tên> · Đang kết nối…", CHỈ đếm giờ khi nhận
được tiếng của người kia (hoặc máy chủ báo `connectedAt`; người kia không có micro thì sau 3 s); cuộc 1-1 quá 30 s vẫn chưa có tiếng → "Không kết nối được" kèm
**Gọi lại**; mất phòng giữa cuộc → "Đang kết nối lại…", cố vào lại trong 45 s (dậy sớm khi có mạng lại), nhịp tim không tới máy chủ vì mất mạng KHÔNG làm cúp;
bị đá vì trùng danh tính thì nhường; gửi mốc đo đạc (`platform: desktop` khi chạy trong trợ lý). Trợ lý nhúng trang web nên không cần bản exe mới.

### Nhặt cuộc gọi đang đổ chuông (chống lỡ chuông)

Client (mobile khi app trở lại phía trước hoặc socket nối lại; web khi tab hiện lại hoặc socket nối lại) có thể lỡ `call.incoming`. `GET /api/realtime/v1/calls/ringing` (đăng nhập thường như `calls/config`, `Cache-Control: no-store`):

```json
{ "items": [ { "call": { "...CallState": "..." }, "ringTimeoutMs": 31200, "ringOn": "all" } ] }
```

- Chỉ cuộc mà **người gọi API** đang ở trạng thái `invited`, chưa kết thúc, còn chuông (≥ 1 giây). `ringTimeoutMs` là thời gian chuông CÒN LẠI (tính từ `invitedAt` của riêng người đó, nên người được mời thêm giữa cuộc tính giờ riêng);
  `ringOn` quyết như `call.incoming` (`desktop` nếu người đó có trợ lý máy tính đang mở trang chat). Mỗi người một lúc chỉ ở một cuộc nên tối đa một mục. Tắt tính năng gọi hoặc kho Valkey lỗi thì `items: []`. Người ngoài cuộc, người gọi,
  người đã nhận/từ chối không bao giờ thấy.
- Client nhận được `items` thì hiện hộp Nhận/Từ chối như khi nhận `call.incoming` (chống trùng theo `callId`).
- App mobile hỏi đường này mỗi 3 giây suốt lúc đổ chuông: mỗi lần chỉ là xác thực phiên + 2-3 lần đọc Valkey; nhật ký `call.ringing` giống hệt nhau chỉ ghi
  một dòng mỗi 30 giây (mỗi replica) nên không ngập log.
- Mã: `RealtimeCalls.ringing` và `RealtimeCallsController.ringing` (`apps/realtime-api/src/app/realtime-calls*.ts`).

### Thông báo "Cuộc gọi nhỡ" (FCM)

Cùng lúc tạo thẻ, worker gửi **thông báo đẩy HIỂN THỊ** (alert, kênh/âm thông báo thường của app, KHÔNG phải chuông cuộc gọi) cho những người được mời mà **không nhận và không tự từ chối** (hết chuông hoặc người gọi huỷ; trạng thái cuối `missed`).
Không gửi cho người gọi, người đã nhận (kể cả đã rời), người đã từ chối, người đang bận ở cuộc khác (`busy`). Chỉ gửi khi thẻ vừa được tạo lần đầu (sự kiện giao lại không báo hai lần) và sự kiện không quá 15 phút tuổi.

- Tiêu đề **"Cuộc gọi nhỡ"**; nội dung `<tên người gọi> · Thoại|Video` (nhóm: `<tên> · Thoại|Video · <tên nhóm>`).
- Data (toàn chuỗi): `type: 'call.missed'`, `callId`, `conversationId`, `fromUserId`, `fromName`, `groupName` (rỗng nếu 1-1), `media`, `deepLink` = `/chat/<conversationId>`, `webLink` = `/dashboard#chat/<conversationId>`, thêm `module: 'chat'`, `targetId`
  = conversationId (cùng quy ước gói chat). Thẻ thay thế `tag = call:<callId>:missed` (Android `notification.tag`, iOS `apns-collapse-id`).
- Tôn trọng `CALL_PUSH_ENABLED=false` ở worker (tắt gửi; thẻ trong hội thoại vẫn được tạo). Dùng đường FCM đã có (`FcmPushDispatcher.handleCallMissed`). Web: người nhận đang mở tab nhận trạng thái kết thúc qua `call.state` như trước.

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
- **Đóng cửa sổ = rời cuộc gọi**: trình duyệt hỏi xác nhận khi đang gọi; đóng thật thì cửa sổ gửi `POST calls/:id/end` bằng `sendBeacon` (rời ngay); không gửi
  được thì máy chủ cho rời sau thời gian chờ nối lại (30 giây). Huỷ ở màn xem trước thì cửa sổ tự đóng.
- **Trợ lý máy tính** không mở popup trình duyệt: cuộc gọi chạy ngay trong khung chat như trước (chế độ `embedded`). Cầu nối `{type:'call', state, from}` (mục "Trợ lý máy tính") đủ để app mở
  cửa sổ riêng của nó sau này. Link họp (`/meet/<mã>`) cũng vào ngay trong khung (xem "Giao diện họp bằng link").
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
- **Thẻ cuộc gọi trong hội thoại** (mục "Thẻ cuộc gọi trong hội thoại"): khi cuộc gọi kết thúc, máy chủ tạo một tin dạng thẻ trong hội thoại (đã gọi, cuộc gọi đến, nhỡ, đã huỷ, bị từ chối) như Zalo.
  Chat trong cuộc gọi và tệp gửi trong cuộc gọi vẫn KHÔNG lưu. Không có tính năng giơ tay.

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

### Ghi âm cuộc gọi

Ghi âm cuộc gọi (1-1, nhóm) và cuộc họp bằng link **trên máy người ghi**, lưu về máy của người đó. Web và trang `/desktop/chat` của trợ lý dùng chung mã
(`call/call-recording.ts` logic thuần, `call/call-recorder.ts` phần trình duyệt, `CallController.startRecording/stopRecording/saveRecording`). Mobile làm theo cùng hành vi.

- **Ai cũng ghi được**: nút **Ghi âm** (chấm tròn đỏ) trên thanh điều khiển của mọi người tham gia. Bấm là ghi; nút thành **Dừng ghi** kèm đồng hồ mm:ss đỏ nhấp nháy (cả ở thanh thu nhỏ).
  Nhiều người ghi cùng lúc thì mỗi người một tệp riêng.
- **Chỉ phía người ghi**: chỉ người đang ghi thấy trạng thái ghi của mình. **Người khác trong phòng không được báo** (không có tín hiệu nào gửi qua LiveKit, không nhãn/chấm đỏ
  ở máy người khác) theo quyết định của chủ sản phẩm. Người dùng tự chịu trách nhiệm xin phép người được ghi theo quy định công ty và pháp luật.
- **Ghi gì**: âm thanh cả cuộc gọi trộn thành một tệp: micro đang phát của mình (tắt micro thì phần của mình im, người khác vẫn được ghi) + mọi luồng âm thanh đã nhận của người khác
  (cả âm thanh chia sẻ màn hình). Bộ trộn `AudioContext` → `MediaStreamAudioDestinationNode` cập nhật mỗi giây và mỗi khi phòng đổi (người vào sau/ra giữa chừng, đổi micro, vào lại phòng sau
  mất kết nối). Luồng trộn **không nối ra loa** (âm thanh vẫn phát như cũ qua thẻ `<audio>` của LiveKit), nên không vọng. **Chỉ âm thanh, không ghi hình.**
- **Định dạng**: `MediaRecorder` (mẩu 1 giây, gom trong bộ nhớ), ưu tiên `audio/webm;codecs=opus` (`.webm`; Chrome, Edge, WebView2, Firefox), Safari ra `audio/mp4` (`.m4a`). Khoảng 30 MB/giờ.
- **Dừng**: bấm Dừng ghi, hoặc cuộc gọi kết thúc / mình rời phòng / bị mời ra / mất kết nối hẳn. Mất kết nối tạm thời (đang nối lại) thì vẫn ghi tiếp.
- **Lưu**: bấm Dừng ghi thì mở ngay hộp chọn nơi lưu của hệ điều hành (`showSaveFilePicker`, tên mặc định `ghi-am-<tên cuộc họp | người kia | cuoc-goi-nhom>-<yyyyMMdd-HHmm>.<đuôi>`, bỏ dấu).
  Tự dừng (cuộc gọi kết thúc) thì hiện hộp **"Lưu bản ghi âm vào đâu?"** (Chọn nơi lưu / Bỏ) vì trình duyệt chỉ mở hộp chọn khi người dùng bấm; hộp này hiện cả sau khi cuộc gọi đã kết thúc,
  đè lên màn "đã kết thúc". Huỷ hộp chọn hoặc bấm Bỏ thì hỏi lại **"Bỏ bản ghi âm này?"** (Bỏ / Lưu). Trình duyệt không có `showSaveFilePicker` (Firefox, Safari) thì tải xuống bằng
  `<a download>` (trình duyệt hỏi nơi lưu theo cài đặt của nó). Còn bản ghi chưa lưu thì chưa ghi tiếp được.
- **Không lưu máy chủ**: bản ghi chỉ nằm trong bộ nhớ trang của người ghi cho tới khi lưu; không tải lên máy chủ/VPS/NAS/S3, không gửi vào chat. Đang ghi hoặc còn bản ghi chưa lưu mà đóng
  thẻ/cửa sổ thì trình duyệt hỏi lại (`beforeunload`); đóng hẳn là mất bản ghi.
- **Lỗi** (trình duyệt không hỗ trợ, `MediaRecorder` lỗi giữa chừng, ghi tệp lỗi): báo "Không ghi âm được: ..." / "Không lưu được bản ghi âm...", cuộc gọi vẫn chạy bình thường; lỗi giữa chừng thì
  dừng ghi và vẫn lưu được phần đã ghi. Trình duyệt không có `AudioContext`/`MediaRecorder` thì nút Ghi âm bị tắt kèm lời giải thích.
- **Trợ lý máy tính**: trang `/desktop/chat` dùng đúng mã web. WebView2 có `showSaveFilePicker` (Chromium); nếu thiếu thì `<a download>` blob đi qua trình xử lý tải xuống của app
  (`with_download_started_handler` trong `platform/webview.rs`: hộp "Lưu thành" của Windows, xong toast "Mở"), như nút Tải về tệp trong chat cuộc gọi. Cửa sổ họp riêng của trợ lý: trang đang ghi/còn
  bản ghi chưa lưu gắn `data-ep-recording` lên `<html>`, nên khi đóng cửa sổ app hỏi **"Bỏ bản ghi âm?"** (kể cả khi cuộc họp đã kết thúc) thay vì "Rời cuộc họp?", và không thay bằng cuộc họp khác
  cho tới khi lưu/bỏ (`meeting::Busy::Recording`).
- **Chưa thử trên trình duyệt/trợ lý thật** (chỉ có thử nghiệm đơn vị với đồ giả): chất lượng tiếng trộn, `showSaveFilePicker` trong WebView2 của máy người dùng, Safari, cuộc họp dài (bộ nhớ).

### Giao diện họp bằng link (web)

Phần web của "Họp bằng link" (hợp đồng máy chủ: `docs/meeting-link-api.md`; kiến trúc/bảo mật phía máy chủ ở mục "Họp bằng link"). Không ghi hình, không phòng chờ, không khách ngoài công ty (chưa làm).

- **Nút "Họp"** (biểu tượng camera) ở đầu cột danh sách hội thoại của khung chat web và trang `/desktop/chat` của trợ lý mở hộp **Họp trực tuyến** (một màn, theo mẫu 2026-12-16):
  Người tổ chức → Chức danh/Phòng ban CỦA NGƯỜI TỔ CHỨC (chỉ đọc) → Tên cuộc họp + ngày/giờ BẮT ĐẦU (không có giờ kết thúc) → khung **Đường dẫn phòng họp** (Tạo cuộc họp; hàng "N thành viên" + nút
  **Mời** chọn người tham gia hàng loạt) → ô "Cho phép khách tham gia cuộc họp" → **Danh sách phòng họp** 3 cột Tên phòng họp | Link | Chi tiết. Menu "…" của mỗi dòng: Xem chi tiết, Vào họp,
  Sao chép link, **Chia sẻ vào chat** (chọn NHIỀU nhóm/hội thoại và người, chưa có hội thoại thì mở 1-1; ghi chú tuỳ chọn; chủ phòng có "Kèm link cho khách"; lỗi từng nơi thì thử lại riêng nơi đó),
  bật/tắt khách, Sao chép lời mời cho khách, Thu hồi (ba mục cuối chỉ chủ phòng). Hộp kéo đổi kích thước được (màn ≥ 600px, nhớ cỡ trong `localStorage`).
- **Trang `/meet/<mã>`** (`apps/web/src/app/meet/[code]/page.tsx`, `call/meeting-app.tsx`): trang ĐỘC LẬP như cửa sổ cuộc gọi riêng (`CallProvider` chế độ `window`, kết nối realtime riêng, báo "còn sống" cho các tab ERP nên
  có thanh "Quay lại cuộc gọi"; chuyển phân hệ ở tab khác không rớt cuộc họp). Luồng: chưa đăng nhập thì `proxy.ts` chuyển tới `/login?next=/meet/<mã>` (đăng nhập xong quay lại đúng link, `safeNextPath` cho phép
  `/meet/<mã>`); đã đăng nhập thì hỏi `by-code` rồi hiện **màn xem trước mic/camera** (`CallPreJoin`) và **Tham gia**. Cuộc họp không có / hết hạn / thu hồi / khác công ty đều hiện một câu chung "Cuộc họp không
  tồn tại hoặc bạn không có quyền." (máy chủ không phân biệt). Huỷ xem trước hoặc họp xong thì trang hiện "Vào lại cuộc họp" và lối về ERP (không `window.close()` vì có thể là tab thường).
- **Trong họp** dùng nguyên `CallWindow` (lưới/diễn giả, ghim, mic/camera, chia sẻ màn hình, người tham gia, chat + biểu tượng + gửi tệp không lưu, mời thêm người, Rời / Kết thúc cho tất cả) cộng: tên cuộc họp ở
  đầu, nút **Sao chép link cuộc họp**, mọi người (không chỉ chủ phòng) đều mời thêm người được. Chủ phòng có tắt mic / chuyển quyền / mời ra / kết thúc cho tất cả. Chạy trên `CallController` (không có controller thứ hai):
  `beginMeeting(code)` -> xem trước (`PreviewIntent` loại `meeting`) -> `confirmPreview` gọi `meetingApi.join(code)`: socket `meeting.join` (thử lại tới ~12 giây nếu socket chưa nối), rồi xin thẻ
  LiveKit `POST calls/:id/token`, heartbeat/moderate/add/end như cuộc gọi. Lời mời vào họp (`call.add`) tới như cuộc gọi đến; nhận máy thì giao diện hiện như cuộc họp (đọc `call.meeting`).
- **Lớp dữ liệu mỏng** `call/meeting-api.ts` (mọi tên đường dẫn/sự kiện ở một chỗ): `POST/GET mine/GET by-code/:code/DELETE :id` ở `/api/platform/v1/meetings`, vào họp bằng socket `meeting.join`. Mã lỗi đổi sang mã kiểu
  HTTP (404 không có, 403 bị mời ra, 409 đủ người/đang bận, 429 quá nhanh, 0 mất mạng).
- **Link họp dán trong chat** hiện bấm được (`message-bubble.tsx`, `meetingCodeFromHref`: chỉ link cùng gốc trang hoặc `https://erp.svndts.com`): trang phân hệ web mở cửa sổ họp riêng (`launcher.requestWindow({kind:'meeting'})`,
  cùng cửa sổ/tên `ep-call-window`, đã có cửa sổ cuộc gọi/họp thì đưa lên trước; popup bị chặn thì hiện hộp "Mở cửa sổ cuộc gọi"); tin có link thường thì giữ như cũ.
- **Trợ lý máy tính (WebView2)**: vào họp NGAY TRONG khung chat (chế độ `embedded`, `controller.beginMeeting`), cùng cách cuộc gọi đang chạy ở đó. Lý do: không có popup, quyền mic/camera đã cấp cho gốc ERP, cầu nối
  `{type:'call', state:'active'}` đã giữ khung chat không tự thu, và KHÔNG phải sửa Rust. Hạn chế: họp gắn với cửa sổ chat của trợ lý (đóng/tải lại khung là rời họp); muốn họp ở cửa sổ riêng thì mở link bằng trình duyệt.
- **Mobile**: `/meet/*` đã thêm vào `APP_LINK_PATHS` (`apps/web/src/lib/app-links.ts`) để iPhone mở link bằng app (`docs/mobile-universal-links.md`).
- **Chưa làm**: ghi hình, phòng chờ, khách ngoài công ty, push FCM cho lời mời họp (máy chủ), hiện lịch sử họp.

## Biến môi trường

| Biến | Nơi đặt | Ý nghĩa |
| --- | --- | --- |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Coolify (bí mật) | Cặp khoá dùng chung cho `livekit` và `realtime-api`. Tạo: `openssl rand -hex 8` / `openssl rand -hex 32`. **Không đưa vào Git.** |
| `LIVEKIT_PUBLIC_URL` | Coolify | Địa chỉ trình duyệt nối tới, qua gateway: `wss://<miền ERP>/livekit`. |
| `LIVEKIT_NODE_IP` | Coolify | IP công khai của VPS (WebRTC báo cho trình duyệt). Chưa đặt thì `livekit` ở chế độ nghỉ. |
| `LIVEKIT_TURN_DOMAIN` | Coolify | Tên miền/IP của TURN; mặc định bằng `LIVEKIT_NODE_IP`. |
| `LIVEKIT_TURN_TLS_DOMAIN` | Coolify (livekit) | Tên miền RIÊNG cho TURN/TLS qua 443 (ví dụ `turn.erp.svndts.com`). Trống = tắt TURN/TLS (TURN UDP 3478 vẫn chạy). Cần thêm router TCP ở proxy 443, xem "TURN/TLS". |
| `LIVEKIT_TURN_TLS_LISTEN_PORT` | tuỳ chọn | Cổng TCP trong container nhận TURN đã giải TLS (mặc định 5349). |
| `LIVEKIT_TURN_TLS_TRAEFIK` | Coolify | `true` bật router TCP của Traefik (nhãn trong `compose.coolify.yml`) cho tên miền TURN/TLS. Mặc định `false`. |
| `CALL_ROOM_MAX_PARTICIPANTS` | Coolify | Trần số người một cuộc/phòng (mặc định 25 trên VPS dùng chung). |
| `LIVEKIT_SUBSCRIPTION_LIMIT_VIDEO` | Coolify | Mỗi người nhận tối đa chừng này luồng hình cùng lúc (mặc định 16). |
| `CALL_ENABLED` | Coolify | `false` để tắt hẳn tính năng gọi. |
| `CALL_PUSH_ENABLED` | Coolify | `false` để tắt đẩy FCM cho cuộc gọi đến khi app mobile tắt (đặt cho cả `realtime-api` và `worker`; mặc định bật, cần `FIREBASE_SERVICE_ACCOUNT` ở worker). Cũng tắt thông báo "Cuộc gọi nhỡ" (ở worker); thẻ cuộc gọi trong hội thoại không phụ thuộc cờ này. |
| `CALL_TOKEN_TTL_SECONDS` | tuỳ chọn | Tuổi thọ thẻ vào phòng (mặc định 900 giây, chỉ dùng lúc nối). |
| `LIVEKIT_WEBHOOK_URL` | Coolify (livekit) | Bật webhook sự kiện phòng gửi realtime-api: `http://realtime-api:3338/api/realtime/v1/internal/livekit/webhook`. Trống = tắt (như cũ). Xem "Biết khi nào hai bên thật sự có tiếng". |
| `CALL_JOIN_TIMEOUT_MS` | Coolify (realtime-api) | Nhận máy mà quá hạn này (ms) hai bên chưa có tiếng thì kiểm với LiveKit, vắng thật thì kết thúc `join_timeout` ("Không kết nối được"). Mặc định 20000 (10000–120000); 0 = tắt. Chạy cả khi chưa có webhook. |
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

   UDP 443 do `coolify-proxy` giữ (HTTP/3) nên LiveKit không dùng 443. TURN/TLS dùng TCP 443 chung với `coolify-proxy` theo tên miền (mục dưới).

### TURN/TLS qua 443 (mạng chặn UDP)

Mạng công ty/khách sạn/4G một số nhà mạng chặn UDP và cả 7881: không có TURN/TLS thì cuộc gọi không có tiếng hoặc lùi về TCP 7881 (chậm, giật). LiveKit luôn
báo client địa chỉ `turns:<LIVEKIT_TURN_TLS_DOMAIN>:443`; `coolify-proxy` (Traefik) giữ 443 nên giải TLS ở đó rồi chuyển TCP thường vào `livekit:5349`
(`external_tls: true`). Mặc định TẮT (biến trống), không ảnh hưởng gì. Bật (việc của người phụ trách hạ tầng, chưa làm):

1. DNS: bản ghi A `turn.erp.svndts.com` -> `103.146.22.214` (không bật proxy CDN).
2. Coolify (biến của app): `LIVEKIT_TURN_TLS_DOMAIN=turn.erp.svndts.com` và `LIVEKIT_TURN_TLS_TRAEFIK=true`. Nhãn Traefik (router TCP
   `erp-livekit-turn` theo SNI, Traefik tự lấy chứng chỉ Let's Encrypt qua HTTP-01) đã nằm sẵn trong `compose.coolify.yml`, chỉ bật khi
   `LIVEKIT_TURN_TLS_TRAEFIK=true`; mạng Docker mặc định `fhad5x6mtrudc6ds8fedlwu9` (đổi bằng `LIVEKIT_TRAEFIK_NETWORK` nếu app khác uuid).
   Router chỉ khớp đúng tên miền TURN nên không đụng các tên miền khác (Traefik vẫn chuyển `erp.svndts.com` như cũ). Không cần mở cổng mới ở tường lửa.
3. Deploy lại `livekit`; log có dòng `TURN/TLS bật cho turn.erp.svndts.com`. Kiểm: `openssl s_client -connect turn.erp.svndts.com:443 -servername turn.erp.svndts.com`
   thấy chứng chỉ hợp lệ; gọi thử từ mạng chỉ mở 443.

### Bộ đệm UDP

ĐÃ LÀM 17/12/2026 trên VPS prod (`/etc/sysctl.d/90-livekit.conf`, 5 MB); có hiệu lực cho LiveKit từ lần khởi động/deploy kế tiếp.
LiveKit cảnh báo `UDP receive buffer is too small` (VPS từng `net.core.rmem_max = 212992`, gợi ý 5 MB): bộ đệm nhỏ làm rơi gói khi VPS bận, nghe như mất tiếng.
Trên MÁY CHỦ (không đặt được trong container): `sysctl -w net.core.rmem_max=5000000 net.core.wmem_max=5000000` và ghi vào `/etc/sysctl.d/90-livekit.conf`
cho lần khởi động sau, rồi khởi động lại `livekit`.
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

### Họp bằng link trong trợ lý máy tính

Chi tiết app: `docs/desktop-assistant.md` mục 5n. Tóm tắt:

- **Trong khung chat (mặc định, do web)**: nút "Họp" và link họp trong tin nhắn vào họp ngay trong trang `/desktop/chat` (chế độ `embedded`), như cuộc gọi.
- **Cửa sổ họp riêng của trợ lý (app Rust)**: link `/meet/<mã>` đến từ ngoài khung chat (dòng/toast thông báo, liên kết ERP mà trang chat chuyển cho app, `svnerp-assistant://meet?code=<mã>`, tin cầu nối `{type:'meeting', code}`) mở MỘT cửa sổ
  họp riêng nạp `/meet/<mã>` bằng cùng phiên WebView2; đóng cửa sổ là rời họp (hỏi xác nhận khi đang họp); luật điều hướng cho `/meet/<mã>` cùng gốc đi tới cửa sổ này thay vì trình duyệt.
- Cầu nối thêm một tin trang → app: `{type:'meeting', code}` (mã họp; app kiểm dạng, mở cửa sổ họp riêng). Web có thể dùng làm nút "Mở cửa sổ riêng"; chưa dùng thì họp vẫn chạy trong khung.

## Việc chưa làm và giới hạn đã biết

- **Ghi hình cuộc họp: không làm theo yêu cầu.** Ghi âm thì có, chỉ lưu trên máy người ghi (mục "Ghi âm cuộc gọi").
- Phòng họp tức thời có đường dẫn mời, phòng chờ/duyệt vào, làm mờ nền, cửa sổ nổi thu nhỏ (PiP) khi chuyển sang trang khác, âm báo tiếng khi có người vào: chưa làm.
- Gọi từ một thiết bị: nếu cùng tài khoản mở web trên hai máy (không có trợ lý), cả hai cùng đổ chuông, nhận ở nơi nào thì nơi kia tắt chuông. Có trợ lý
  đang chạy ở máy A thì web ở máy B cũng chỉ hiện dải im (bấm "Nhận ở đây" để nhận ở B).
- Replica realtime giữ socket của trợ lý chết đột ngột (không kịp báo ngắt) thì mục trực tuyến của trợ lý còn tới 90 giây: trong lúc đó cuộc gọi mới vẫn chỉ hiện
  dải im ở web (vẫn bấm "Nhận ở đây" được).
- Thẻ cuộc gọi không có "nhật ký riêng" ngoài hội thoại (quyết định sản phẩm: như Zalo). Chat trong cuộc gọi không lưu lịch sử (chỉ người đang ở trong cuộc thấy); tệp gửi trong cuộc gọi chỉ tới những người đang ở trong phòng lúc gửi, không gửi lại cho người vào sau.
- Trình duyệt Firefox/Safari không chọn được loa ra (chỉ Chrome/Edge); ô chọn loa tự ẩn.

### Chỉ thiết kế (không làm)

- **Phòng thảo luận nhỏ (breakout)**: mỗi nhóm nhỏ là một phòng LiveKit con tên `ep-<tenant>-<callId>-b<n>`; chủ phòng chia người bằng lệnh mới `call.breakout` (máy chủ tạo phòng con, cấp thẻ cho từng người), gọi
  lại về phòng chính khi hết giờ; hợp đồng `CallState` thêm `breakouts`.
- **Lịch họp tích hợp Lịch biểu**: sự kiện của module Lịch biểu có nút "Họp trực tuyến" tạo một phòng cố định (tên phòng theo id sự kiện), người được mời nhận chuông/đường dẫn đúng giờ; dùng lại
  `call.add` (mời thêm) và thẻ vào phòng, thêm bảng lưu phòng đã lên lịch trong DB của tenant.

## Thông báo tin nhắn chat: một thông báo mỗi cuộc, và gỡ khi đã đọc ở máy khác

Thẻ thông báo tin chat nội bộ là thẻ theo CUỘC trò chuyện, `ep-chat-c:<conversationId>` (chữ thường, 45 byte): Android `notification.tag`, iOS `apns-collapse-id` (kèm `thread-id`), Web Push `tag`, và `data.tag` trong gói FCM. Nhiều tin cùng một cuộc chỉ để lại MỘT thông báo trên máy (tin sau thay tin trước, nội dung là tin mới nhất). Chat công việc / trao đổi dự án dùng thẻ theo LUỒNG `ep-chat-w:<threadId>` (từ 29/12; trước đó theo tin `ep-chat:<messageId>`); tin bị xoá chỉ thay thông báo khi là tin mới nhất của luồng (`latest` trong `workspace.chat-message.deleted`). Tin khách ERP Connect: `ep-chat-x:connect:<conversationId>`.

- **Thu hồi tin** (`type: 'chat.recalled'`, thông báo thường kèm `data.tag`): chỉ gửi khi tin bị thu hồi là tin MỚI NHẤT của cuộc; đã có tin mới hơn thì không gửi gì (khỏi đè thông báo của tin mới).
- **Đã đọc ở thiết bị khác** (`core.chat.conversation-read`, ghi cùng giao dịch với `markRead`/`markAllRead`, tối đa 30 cuộc mỗi sự kiện): worker gửi tới CÁC THIẾT BỊ FCM CỦA CHÍNH NGƯỜI ĐỌC gói im lặng, mỗi cuộc một gói, gộp trong 10 giây theo (người, cuộc):
  ```json
  { "type": "chat.read", "action": "cancel", "module": "chat", "conversationId": "<id>", "targetId": "<id>", "tag": "ep-chat-c:<id>" }
  ```
  - Android: DATA-ONLY, `priority: high`, `ttl` 10 phút, `collapseKey: chat-read:<id>`. Bộ xử lý nền của app gỡ thông báo theo `tag` (`NotificationManager.cancel(tag, id)` / `cancelByTag`).
  - iOS: `apns-push-type: background`, `apns-priority: 5`, `content-available: 1`, `apns-collapse-id: ep-chat-r:<id>`. App gỡ thông báo đã hiện bằng `UNUserNotificationCenter.removeDeliveredNotifications(withIdentifiers:)` với định danh = `apns-collapse-id` của thông báo tin (`ep-chat-c:<id>`) hoặc theo `thread-id`.
  - Không có thông báo nào để gỡ thì app bỏ qua. Web Push không cần gói này (trang tự đóng thông báo khi mở).
  - Nhân viên đọc hội thoại KHÁCH (ERP Connect, `connect.conversation.changed` kèm `change: 'read'`, `actorType: 'staff'`): cùng gói `chat.read`, `tag: ep-chat-x:connect:<id>`.
- **Số trên biểu tượng app** (29/12): gói hiển thị mang tổng chưa đọc thật của người nhận: iOS `aps.badge`, Android `data.badge` (chuỗi số). Nhân viên = chat nội bộ + tin khách
  trong "Của tôi" (cùng luật chấm đỏ của web: cuộc tắt thông báo chỉ tính tin nhắc tên, đánh dấu chưa đọc tính 1; chưa tính khách chia sẻ theo đơn vị). Khách = tổng chưa đọc của
  khách ở doanh nghiệp đó. Không tính được thì iOS hiện 1 như trước.
- **Cuộc đã tắt thông báo** (29/12): người tắt (không được @nhắc) không nhận banner nhưng nhận gói IM LẶNG chỉ đổi số:
  ```json
  { "type": "chat.badge", "module": "chat", "badge": "<n>", "conversationId": "<id>", "targetId": "<id>", "tag": "<thẻ của cuộc>" }
  ```
  Android data-only ưu tiên cao (app đặt số); iOS `apns-push-type: alert`, `apns-priority: 5`, `aps: { badge: n }` (không âm, không banner). Chat nội bộ: người nhận lấy từ
  `silentUserIds` của `core.chat.message`; chat khách: `connectStaffPushAudience`.
