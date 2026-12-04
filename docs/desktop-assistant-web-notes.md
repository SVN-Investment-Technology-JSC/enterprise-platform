# Trợ lý máy tính: ghi chú phía web

Phần web bám `docs/desktop-assistant.md` (mục 1, 1b). Không cần thêm quyền hay mục menu mới: mọi người dùng công ty đều dùng được
trang này, quyền do chính phiên đăng nhập bảo đảm ở server (API `/api/auth/v1/desktop/*`).

## Đã làm

| Việc | Nơi |
|---|---|
| Kiểu, hằng số, đường dẫn giao thức `svnerp-assistant://link?code=` | `packages/shared/ui/src/lib/desktop-assistant/desktop-assistant-contract.ts` |
| API client (`createLinkCode`, `listDesktopDevices`, `revokeDesktopDevice`, `approveLinkRequest`, `describeLinkRequest`) | `desktop-assistant-api.ts` |
| Hook cài tự động (xin mã, thăm dò đường tải, tải bộ cài, hỏi máy mới mỗi 3 giây, hết hạn 15 phút) | `use-desktop-install.ts` |
| Ba bước có trạng thái và mục "Gặp sự cố?" (dự phòng) | `desktop-install-steps.tsx` |
| Lời mời ở trang đăng nhập doanh nghiệp (khách chưa đăng nhập, bộ cài chung) | `desktop-assistant-login-invite.tsx`; gắn bằng prop `assistantInvite` của `LoginForm` (`apps/web/src/app/_components/login-form.tsx`), chỉ `app/login/page.tsx` bật |
| Lời mời (thẻ nổi, Để sau ẩn 3 ngày, Không cần ẩn 7 ngày rồi mời lại nếu chưa cài, theo người dùng) | `desktop-assistant-invite.tsx`, `assistant-invite-model.ts` |
| Chỗ gắn lời mời | `ModuleShellLight` và `ClassicShell` (`packages/features/module-shell`), cạnh `ChatLauncher`; `apps/web` chạy trong khung này nên cũng có |
| Trang `/account/desktop-assistant` | `apps/web/src/app/(tenant)/account/desktop-assistant/` |
| Lối vào từ "Tài khoản của tôi" | `account-workspace.tsx` (thẻ thêm cuối trang, chỉ người dùng công ty) |

## Hành vi cần biết

- Lời mời chỉ hiện trên máy tính Windows (user agent), ngoài khung nhúng (iframe), ngoài trang `/account/desktop-assistant`, khi người
  dùng chưa có máy nào liên kết. `GET /api/auth/v1/desktop/devices` lỗi hoặc 404 (máy chủ chưa hỗ trợ) thì **không hiện và không báo
  lỗi**; kết quả nhớ trong phiên. "Chưa có máy" chỉ nhớ 5 phút để người vừa cài xong ở trang khác không bị mời lại.
- "Để sau" và "Không cần" lưu `localStorage` theo `ep-desktop-assistant-invite:<userId>`.
- **Luồng chính là cài tự động** (hợp đồng 1b/1d): bấm "Đồng ý cài trợ lý" thì web gọi `POST …/link-codes`, nhận `downloadUrl`
  (`/api/auth/v1/desktop/installer?code=<deviceCode>`, cùng origin, không cần cookie), rồi tải bằng một thẻ `<a download>` ẩn. Tên tệp
  do máy chủ đặt (`SVN-ERP-Assistant-<mã>.exe`) nên mở tệp là app tự cài và tự liên kết; người dùng không bấm gì thêm. Không còn URL
  GitHub nào ở phía web. `downloadUrl` từ máy chủ chỉ được nhận nếu bắt đầu bằng `/api/` (không `//`, không dấu gạch ngược); khác thì web tự dựng từ mã.
- **Thăm dò trước khi tải**: web gửi `HEAD downloadUrl` (không tải thân tệp, không tiêu thụ mã) để báo lỗi thân thiện thay vì đưa người
  dùng sang trang JSON lỗi: 404 "mã hết hạn, bấm Thử lại", 503 "chưa có bản, nhờ quản trị viên", 429, mạng đứt. Máy chủ trả 405/501
  cho HEAD thì coi như được và tải thẳng.
- Ba bước hiển thị: Đang tải bộ cài (nhắc bấm "Giữ" nếu Chrome chặn), Mở tệp vừa tải (nhắc "Windows đã bảo vệ PC của bạn" → Thông tin
  thêm → Vẫn chạy), Tự liên kết (trang tự nhận máy mới, báo "Đã liên kết máy X").
- **Dự phòng** nằm trong mục "Gặp sự cố?": liên kết "Tải lại bộ cài", nút giao thức `svnerp-assistant://link?code=` (người dùng tự bấm,
  web không tự mở), và trên trang là phần nhập mã (`userCode`, `?code=`). Mã chỉ nằm trong bộ nhớ trang và trong `href`, không ghi vào
  storage hay log.
- Hết 15 phút mà chưa thấy máy mới thì báo hết hạn và cho thử lại (xin mã mới).
- "Đã liên kết" khi thấy một máy MỚI trong danh sách (máy được tạo lúc app đổi mã lấy khoá, thường trước khi nó kết nối socket); không
  đợi `online`, để người dùng không phải chờ thêm. Máy "mới" = id chưa có trong danh sách lúc bấm. Nếu danh sách lúc bấm không lấy được thì chỉ tính máy có `createdAt` trong
  vòng 2 phút trước lúc bấm trở đi.
- Danh sách máy là danh sách thẻ, không phải bảng dữ liệu (tối đa 5 dòng cố định, không cần sắp xếp/đổi cỡ cột).

## Lời mời ở trang đăng nhập (khách chưa đăng nhập)

- Chỉ trang `/login` của doanh nghiệp; `/login/admin` (nền tảng) không có. Chỉ Windows máy tính, ngoài iframe.
- **Vị trí**: nằm trong luồng trang, ngay dưới form đăng nhập (không nổi), nên không che form ở mọi độ rộng, kể cả màn hình hẹp. Khác
  thẻ của người đã đăng nhập (nổi ở góc phải dưới).
- Bấm "Đồng ý cài trợ lý": `HEAD /api/auth/v1/desktop/installer` (không `?code=`) để báo lỗi thân thiện (404 không thấy bộ cài, 503 chưa
  phát hành, 429, mạng đứt), rồi tải bộ cài chung `SVN-ERP-Assistant.exe`. Ba bước: Đang tải (bấm Giữ nếu Chrome hỏi), Mở tệp vừa tải
  (SmartScreen: Thông tin thêm, Vẫn chạy), Xác nhận trong trình duyệt (trợ lý tự mở trang xác nhận, đăng nhập nếu được hỏi rồi bấm Đồng
  ý). **Không có bước dò thiết bị** vì chưa đăng nhập; mục "Gặp sự cố?" chỉ có "Tải lại bộ cài" và chỉ dẫn mở trợ lý ở khay.
- Nhớ theo trình duyệt, khoá `ep-desktop-assistant-invite:guest` (dùng lại `assistant-invite-model`). Luật chung cho CẢ HAI thẻ (sau
  đăng nhập và trang đăng nhập): thẻ chỉ hỏi "cài không", hai nút **Đồng ý cài trợ lý** và **Để sau**. "Để sau", bỏ qua không bấm, hay
  (trang đăng nhập) đã bấm Đồng ý cài mà tải bắt đầu được: hỏi lại sau **2 ngày** (`INVITE_SNOOZE_DAYS`, một mốc duy nhất; đã bỏ nút
  "Không cần" và các mốc 3/7 ngày, 24 giờ). Sau "Để sau" hiện dòng "Sẽ hỏi lại sau 2 ngày. Muốn cài ngay: Tài khoản → Trợ lý SVN ERP"
  (trang đăng nhập: "đăng nhập rồi vào Tài khoản → Trợ lý SVN ERP" vì không có menu Tài khoản).
- Lời mô tả của thẻ: trợ lý là biểu tượng nổi trên màn hình Windows, bấm vào để chat nội bộ / chat công việc (đầy đủ như web: tệp, ảnh,
  đính kèm) và xem thông báo hệ thống, không cần mở trình duyệt. Trang Tài khoản và `/account/desktop-assistant` mang tên "Trợ lý SVN ERP
  cho Windows: chat và thông báo".
- **Cờ "đã liên kết" toàn trình duyệt** (`ep-desktop-assistant-linked` trong localStorage): thẻ đã đăng nhập ghi cờ khi thấy người dùng
  có máy liên kết (và gỡ cờ khi hết máy); trang `/account/desktop-assistant` cũng ghi khi tải danh sách. Thẻ ở trang đăng nhập không hiện
  khi cờ bật. **Cờ chỉ xấp xỉ**: không chắc máy đang dùng chính là máy đã liên kết (có thể liên kết ở máy khác, hoặc người khác đăng nhập
  sau trên cùng trình duyệt). Sai theo hướng ít làm phiền. Cờ chỉ được ghi khi thẻ đã đăng nhập thực sự hỏi danh sách máy, nên người
  đang trong thời gian ẩn (2 ngày) chưa chắc đã có cờ.
- Luồng sau khi cài do app và server lo (hợp đồng 4b): app xin mã ngắn, mở `/account/desktop-assistant?code=XXXX-XXXX`; chưa đăng nhập thì
  qua `/login?next=…` rồi về lại đúng trang để bấm Đồng ý.

## Trang chat của trợ lý `/desktop/chat` (hợp đồng mục 5a, 5c)

**Tệp chính**

| Việc | Nơi |
|---|---|
| Trang (server, mỏng) | `apps/web/src/app/desktop/chat/page.tsx` |
| Trang client: nạp hồ sơ, providers, cầu nối, đồng bộ URL, chặn liên kết | `packages/features/chat/src/lib/desktop-chat.tsx` |
| Logic thuần của cầu nối (nhận diện app, kiểm tin, tham số trang, phân loại liên kết) | `packages/features/chat/src/lib/desktop-bridge.ts` |
| Khung chat dùng lại, thêm biến thể `page` và `tabs={false}` | `chat-panel.tsx`, `chat-context.tsx` (`surface`, `visible`, `quiet`, `unreadMessages`/`unreadWork`) |
| Hoãn tải luồng công việc khi ẩn | `work-thread-view.tsx` |
| Nhãn handshake realtime `auth.client = 'desktop-chat'` | `shared-ui` `notification-client.ts` (`RealtimeClientKind`), `NotificationProvider realtimeClient` |
| Sự kiện "phiên hết hạn" | `shared-ui` `auth-fetch.ts` (`SESSION_EXPIRED_EVENT`) |
| Proxy `/desktop/*`, `safeNextPath`, trang đăng nhập báo app | `apps/web/src/proxy.ts`, `apps/web/src/app/_components/login-form.tsx` |

**Dùng lại, không viết lại**: trang dựng đúng `ChatProvider` + `ChatPanel` của khung chat nổi (danh sách, luồng, ô soạn, tệp, ảnh, kéo
thả, dán ảnh, nhắc tên, trả lời, ghim, nhắc hẹn, tìm tin, chuyển tiếp, đã xem…), chỉ thêm biến thể `variant="page"`: chiếm trọn cửa sổ,
không tiêu đề nổi/nút đóng/Esc/thanh xin quyền thông báo, tab mang tên "Chat nội bộ" / "Chat công việc". `?embed=1` (app luôn dùng) ẩn
luôn thanh tab; app đổi tab bằng `{type:'open'}`. Tab "Chat công việc" khi tài khoản không có phân hệ: báo "Chưa có chat công việc".

**Số chưa đọc** (`unread {internal, work}`): cùng một nguồn với huy hiệu và chấm đỏ của web. `ChatProvider` tách `unreadTotal` thành
`unreadMessages` (tổng `unreadWeight` các cuộc chat nội bộ: tin chưa đọc, đánh dấu chưa đọc tay, cuộc tắt thông báo chỉ tính khi có nhắc
tên) + `unreadWork` (hộp thư công việc tải đủ thì cộng tại chỗ cùng công thức; còn trang sau thì lấy tổng máy chủ
`chat-inbox/unread`). Huy hiệu trên tab của khung chat web nay cũng dùng hai số này (trước đây tab "Tin nhắn" lấy tổng trừ số máy chủ nên
có thể lệch khi đổi tuỳ chọn tại chỗ). Cả hai tab chạy realtime dù chỉ hiện một tab. Gửi `ready` một lần khi danh sách tải xong, rồi
`unread` ngay sau và mỗi khi số đổi (không gửi lặp số cũ). `active` chỉ gửi sau `ready`, mỗi khi tab/đoạn/hiện-ẩn đổi.

**Hiện/ẩn**: trong trợ lý, trang mặc định coi cửa sổ là ẨN tới khi app gửi `{type:'visibility', visible:true}` (app tạo sẵn cửa sổ và giấu
đi; đoán bằng focus sai trong Chrome thật). Dự phòng: người dùng bấm/gõ trong trang thì coi là hiện; WebView báo `visibilitychange` hidden
thì coi là ẩn. Khi ẩn: không đánh dấu đã xem, không tự mở cuộc nào, và luồng chat công việc chỉ ghi nhớ có tin mới (tải luồng là máy chủ
ghi đã đọc) rồi tải bù khi hiện lại. **App phải gửi `visibility`** mỗi khi hiện/ẩn cửa sổ chat.

**Liên kết** (chỉ trong trợ lý): cú bấm thật của người dùng vào `<a>`: liên kết tới đoạn chat (`#chat/<id>`, `#chat/work/<id>`,
`/desktop/chat?...`) mở tại chỗ; `/api/...` (tải tệp), `blob:`, `data:`, `mailto:` để WebView tự xử lý; trang ERP khác gửi `open-external`
với đường dẫn tương đối; trang ngoài gửi URL tuyệt đối. `window.open` (xem trước PDF/video, mở trang công việc ở tab mới) được thay bằng
`open-external` (kể cả URL `/api` đã ký, vì ý là "mở để xem"). Tải tệp do code tạo `<a>` rồi bấm (không phải cú bấm thật) nên không bị chặn:
WebView tự hỏi lưu như web. Xem trước ảnh/PDF trong trang (hộp xem trước của shared-ui) giữ nguyên. Thả tệp ra ngoài ô soạn bị chặn để
WebView không mở tệp thay trang chat.

**Im lặng trong trợ lý** (`ChatProvider quiet`): không xin quyền Notification, không tạo Notification, không toast/âm báo/nháy tiêu đề,
không đăng ký hay huỷ đăng ký Web Push/service worker, không nghe tin từ service worker. Thông báo chuông cũng không toast
(`NotificationProvider toasts={false}`, cả khi mở bằng trình duyệt). Không có thẻ mời (trang không nằm trong khung phân hệ).

**Phiên**: gửi `session-expired` (một lần) khi: trang mở với `?expired=1`; `authFetch` gặp 401 mà máy chủ TỪ CHỐI làm mới (không phát khi
chỉ mất mạng); hồ sơ trả 401; socket báo phiên bị thu hồi. Trang đăng nhập hiện trong cửa sổ trợ lý (`next=/desktop/...`) cũng gửi
`session-expired`. Proxy: `/desktop/*` cần đăng nhập, chuyển `/login?next=<đường dẫn đầy đủ>`; nếu còn `ep_refresh` mà hết `ep_access`
thì cho vào để trang tự làm mới phiên (không đổi gì về token). Không đổi logic token/làm mới phiên.

**Co giãn theo cỡ cửa sổ thật** (media query của WebView, không theo user agent, chỉ bằng CSS nên không gỡ thành phần: đoạn đang mở, vị trí
cuộn, bản nháp giữ nguyên): dưới 560px một cột (danh sách → bấm đoạn → nút quay lại); 560–720px hai cột, danh sách 240px; từ 721px danh
sách 300px; từ 1100px dải tin và ô soạn giới hạn ~880px, căn giữa. Đã đo trong Chrome thật: 640px → `240px 400px`, 900px →
`300px 600px`, 1300px → `300px 1000px`, 380px → một cột.

**Kiểm thử**: jest (`desktop-bridge.spec.ts`, `desktop-chat.spec.tsx`, `chat-panel.page.spec.tsx`, `work-thread-view.hidden.spec.tsx`,
`auth-fetch.session-expired.spec.ts`, thêm ca ở `notification-client.spec.ts`, `proxy.spec.ts`, `login-form.spec.tsx`). Ngoài ra đã chạy
giao diện thật trong Chrome headless (Playwright, API giả, `chrome.webview` giả): ready/unread/active, không đánh dấu đã xem khi ẩn, URL đổi
không tải lại, một cột có nút quay lại, đổi cỡ giữ nháp, liên kết ngoài thành `open-external` bằng cú bấm thật, `?expired=1`.

## Trang xử lý hồ sơ của trợ lý `/modules/procedure/desktop/xu-ly/<instanceId>` (hợp đồng mục 5f)

| Việc | Nơi |
|---|---|
| Trang (server, kiểm id là uuid, không thì 404), thuộc app module Quy trình (basePath `/modules/procedure`) | `apps/procedure-web/src/app/desktop/xu-ly/[instanceId]/page.tsx` |
| Trang client: nạp người đang đăng nhập (`/api/auth/v1/me`), thanh quay lại, cầu nối, trạng thái xong/lỗi/hết phiên | `packages/features/procedure-engine/src/lib/components/desktop-case-page.tsx` |
| Khung xử lý dùng lại: `ProcedureInstanceDrawer` thêm `variant="page"`, `onDone`, `onLoaded`; `caseTurnNotice` | `procedure-instance-drawer.tsx` |
| Cầu nối và hai hook chung (`useDesktopLinkGuard`, `useDesktopSessionExpired`), chuyển từ feature-chat sang shared-ui | `packages/shared/ui/src/lib/desktop-assistant/desktop-bridge.ts` |

- Dùng lại nguyên khung xử lý hồ sơ của Dashboard (`WorkspaceBoard` embedded + case-layout-a): mọi luật hiển thị theo `authorization`
  của hồ sơ giữ nguyên, không có bản sao. Biến thể trang: không nền mờ/hộp thoại/tiêu đề riêng; xử lý xong một lượt (duyệt, từ chối, trả
  về, hoàn tất, huỷ, xoá) KHÔNG tự đóng mà gọi `onDone` → trang gửi `case-done {instanceId, action}` và hiện "Đã duyệt hồ sơ PR-1." kèm
  nút "Quay lại danh sách" (gửi `back`). Khung drawer cũ giữ nguyên hành vi (đóng sau khi xong).
- `caseTurnNotice`: hồ sơ không còn bước nào chờ người dùng (`availableActions` rỗng và không được hoàn duyệt) thì báo theo
  `currentStepPart` (đã xong phần mình / chưa tới lượt / người khác đã xử lý) hoặc theo trạng thái (đã hoàn thành, bị từ chối, bị huỷ,
  đã kết thúc). Nội dung vẫn xem và trao đổi được nếu quyền cho phép.
- `ready` gửi một lần khi hồ sơ mở xong HOẶC khi báo lỗi (để app bỏ màn chờ). Realtime cũng mang nhãn `desktop-chat` (cùng lý do 5c).
- **Đã biết**: API quy trình (`procedure-api.ts`) khi gặp 401 tự điều hướng về `/` (hành vi cũ, không đổi). Trong trợ lý, sự kiện phiên
  hết hạn đã được phát trước đó nên app vẫn biết để xin phiên mới; cửa sổ có thể thoáng hiện trang gốc trước khi app tải lại.
- **Vì sao ở app module**: quy tắc kiến trúc (`architecture-boundary.spec.ts`) cấm app Portal/Platform (`apps/web`) phụ thuộc package module.
  Trang nằm ở `apps/procedure-web` nên URL thật là `/modules/procedure/desktop/xu-ly/<id>`; `apps/web` không còn phụ thuộc
  `feature-procedure-engine`/`contracts-procedure-engine`.
- **Đăng nhập**: app module không có proxy ép đăng nhập; trang tự xử lý. Cùng origin nên dùng cookie phiên như các trang khác của module.
  Chưa đăng nhập (`/api/auth/v1/me` trả 401) hoặc `?expired=1`: trong trợ lý gửi `session-expired`; ngoài trợ lý hiện nút "Đăng nhập lại" tới
  `/login?next=/modules/procedure/desktop/xu-ly/<id>…`. Trang đăng nhập của `apps/web` nhận `next` đó (`safeNextPath`) và điều hướng hẳn
  (`window.location.assign`, vì trang thuộc app khác); `/modules/procedure/desktop/…` cũng báo `session-expired` khi đăng nhập hiện trong cửa sổ trợ lý.
- **Cần máy chủ** (đã làm ở `ac2396a4`): `web-session` nhận `next` bắt đầu bằng `/modules/procedure/desktop/xu-ly/`.
- Đã chạy giao diện thật trong Chrome headless với API quy trình giả (fixture của case-layout-a): 420px và 1100px hiển thị đúng; bấm
  "Hoàn tất" gửi đúng `POST …/actions` rồi `case-done {action:'complete'}` và hiện màn đã xong; hồ sơ không còn ở bước của mình hiện câu
  báo; 404 hiện "Không mở được hồ sơ này."
- Chưa kiểm được: dữ liệu và quyền thật (máy chủ local chạy nhánh khác, không đăng nhập được), xem trước/tải tệp đính kèm trong WebView2,
  các bước có thuộc tính/tài chính/vật tư phức tạp trong khung hẹp.

## Chuyển trợ lý sang tài khoản khác (hợp đồng mục 5i)

| Việc | Nơi |
|---|---|
| Hook một cú bấm: xin sẵn mã, xin lại khi còn < 2 phút hoặc tab quay lại, hỏi 1,5 giây/2 phút rồi 5 giây, `stale` sau 15 giây | `packages/shared/ui/src/lib/desktop-assistant/use-desktop-switch.ts` |
| Liên kết nhỏ "Đã có trợ lý? Chuyển sang tài khoản này" + trạng thái một dòng | `desktop-switch-account.tsx` (`DesktopSwitchLink`) |
| Thẻ mời sau đăng nhập (tự đóng 3 giây sau khi chuyển xong) | `desktop-assistant-invite.tsx` |
| Trang `/account/desktop-assistant` (chỉ hiện liên kết trên Windows) | `desktop-assistant-workspace.tsx` |

- Liên kết là thẻ `<a href="svnerp-assistant://…">` thật với mã xin sẵn; `onClick` không chặn mở, chỉ bắt đầu chờ. Chưa có mã: "Đang chuẩn
  bị…"; xin lỗi: "Thử lại" (không tự xin lại liên tục).
- Danh sách máy gốc lấy CÙNG LÚC xin mã, nên trợ lý nhận mã nhanh tới đâu cũng nhận ra máy mới.
- Hook cài (`useDesktopInstall`) quay về như trước, không còn chế độ chuyển.

## Sửa lỗi production (cài tay ở trang trợ lý; máy gỡ hết không được mời lại)

- **Một mã cho cả thẻ/trang** (`use-desktop-link-code.ts`): nút "Cài trợ lý" (tải bộ cài mang mã) và liên kết "Chuyển sang tài khoản này"
  dùng chung MỘT mã; không xin mã thứ hai khi mã còn hơn 2 phút; nhiều nơi gọi cùng lúc dùng chung một lần xin. Trước đây bấm cài cùng lúc
  với lượt xin sẵn tạo hai mã, máy chủ cũ xoá mã trước làm lượt kiểm/tải hỏng (nhật ký gateway: HEAD bị huỷ 499, phải bấm nhiều lần).
- Bấm cài lần nữa trong lúc đang chuẩn bị thì bỏ qua (không khởi động lại luồng). Lượt kiểm `HEAD` bị huỷ hoặc mất mạng (status 0) thì vẫn
  tải thẳng; chỉ 404/503/429 mới chặn với câu báo lỗi.
- Thẻ sau đăng nhập: nếu cờ "đã liên kết" của trình duyệt đang bật hoặc lần hỏi trước tài khoản có máy (`hadDevice`), thì hỏi danh sách máy
  KỂ CẢ khi đang trong thời gian ẩn; thấy 0 máy thì xoá cờ, xoá mọi mốc ẩn và mời lại ngay (một lần). Bộ nhớ phiên "có máy"/"chưa có máy"
  đều chỉ 5 phút.
- Bấm "Cài trợ lý" (cả hai thẻ) không còn tính là ẩn 2 ngày: bỏ mốc "đã hiện", chỉ ẩn 30 phút trong lúc cài (`INVITE_INSTALL_PENDING_MS`);
  chưa có máy thì sau đó mời lại. Thẻ ở trang đăng nhập không hiện khi đang trong luồng liên kết (`next=/account/desktop-assistant…`).
- Trang `/account/desktop-assistant` luôn có nút "Cài trợ lý" (không phụ thuộc trạng thái thẻ mời) và khi đang cài có nút "Tải lại bộ cài"
  hiện ngay (cùng mã).

## Nhắc theo từng máy (hợp đồng mục 5j)

| Việc | Nơi |
|---|---|
| Dấu máy, "Để sau" theo người, đóng trong phiên, kết quả kiểm 5 phút | `assistant-invite-model.ts` |
| Hỏi `devices/:id/status` | `desktop-assistant-api.ts` (`getDesktopDeviceStatus`) |
| Quy tắc Web Push (`mine` thôi push, còn lại bật lại) | `assistant-push-guard.ts`; `feature-chat/push-client.ts` kiểm cờ trước khi đăng ký |
| Thẻ sau đăng nhập: dạng cài / dạng chuyển | `desktop-assistant-invite.tsx` |
| Ghi dấu khi cài/chuyển xong | `use-desktop-install.ts`, `use-desktop-switch.ts`; liên kết bằng mã mở từ trợ lý: `desktop-assistant-workspace.tsx` |

- Việc kiểm máy (và quy tắc Web Push) chạy ở mọi trang có khung phân hệ, KỂ CẢ khi thẻ không được phép hiện ("Để sau", đã đóng, trang trợ
  lý), để máy có trợ lý của mình luôn thôi Web Push.
- Bỏ cơ chế cũ "tài khoản có máy nào không" (`hadDevice`, bộ nhớ phiên có/chưa có máy, cờ `ep-desktop-assistant-linked`).
- Liên kết bằng mã nhập tay (không mở từ trợ lý) không ghi dấu máy, vì có thể đang làm trên máy khác.
- Người đã cài trợ lý TRƯỚC bản này chưa có dấu máy nên sẽ được nhắc cài một lần; bấm "Đã có trợ lý? Chuyển sang tài khoản này" (trợ lý
  hỏi xác nhận, máy chủ cấp máy mới) hoặc cài lại là có dấu.

## Chi tiết công việc cho khung bên trái của trợ lý (hợp đồng mục 5k)

| Việc | Nơi |
|---|---|
| Route (server, kiểm id là uuid, không thì 404) ở app module Dự án & Công việc | `apps/workspace-web/src/app/desktop/cong-viec/[workItemId]/page.tsx` |
| Trang client: nạp người dùng, công việc, quyền tài liệu; điểm nối đầy đủ cho `QuickWorkItemDialog` | `packages/features/workspace/src/lib/components/desktop-work-item-page.tsx` |
| Tuỳ chọn `inline` (mặc định hộp nổi như cũ) | `work-item-dialog.tsx`, `project-quick-work-item.tsx`, `workspace.module.scss` (`.itemOverlayInline`, `.itemDialogInline` cuối tệp) |
| Tắt chuyển hướng 401 trong trợ lý (`setRedirectOnUnauthenticated`, mặc định bật) | `workspace-api.ts` |
| Thông điệp `work-detail` (`workDetailFor` quyết định công việc theo cuộc chat khi khung đang mở); điều khiển `WorkDetailControl` trong context chat | `shared-ui/.../desktop-bridge.ts`, `feature-chat/.../desktop-chat.tsx`, `chat-context.tsx` |
| Nút "Xem chi tiết công việc" ở dòng chat công việc (`ConversationRow` thêm khe `trailing`) và nút "Chi tiết"/"Ẩn chi tiết" ở đầu khung chat | `work-inbox-list.tsx`, `work-thread-view.tsx`, `conversation-row.tsx`, `chat.module.scss` |
| Đích phiên web | `identity/.../desktop-devices.ts` (`safeDesktopNext`), migration `platform/0017`, `apps/web/.../login-form.tsx` (`safeNextPath`) |

- **Đường dẫn công khai qua gateway**: `/modules/workspace/desktop/cong-viec/<workItemId>?embed=1` (nginx đã route cả tiền tố `/modules/workspace/`).
- Chỉ THÊM: hộp nổi của web, trang dự án, khung xem nhanh giữ nguyên hành vi (các test cũ vẫn qua). Dạng inline: không cổng ra `body`, không lớp
  phủ nền tối, không nút Đóng, không Esc/bấm nền đóng; chiều cao theo khung (`100dvh`).
- Điểm nối copy từ `ProjectQuickPanel` nhưng cho một công việc: quyền theo `projectAccess`, đổi trạng thái qua `useWorkItemStatusActions`
  (hộp hoàn thành/vướng mắc/huỷ), báo tiến độ, sửa nhanh hạn, form sửa và thêm việc con (`WorkItemForm`), trao đổi + tệp đính kèm của dự án,
  tài liệu (quyền tài liệu tính như màn Dự án & Công việc từ `/status`). Bấm tên dự án ở đường dẫn cha hoặc "Mở trong trang dự án" thì
  `open-external` (trình duyệt) thay vì chuyển khung.
- Công việc bị xoá sau khi tải lại hiện "Công việc này không còn".
- **Khung chi tiết KHÔNG tự mở**: chọn cuộc chat chỉ mở khung chat; chi tiết chỉ mở khi bấm nút ở dòng hoặc nút ở đầu khung chat (xem mục 5k trong
  hợp đồng). Chỉ có nút trong trợ lý (`ChatProvider workDetail` chỉ truyền khi có `window.chrome.webview`); chat web thường giữ nguyên. Chat
  chung của dự án (kênh `project`) không có nút. Đang mở mà đổi cuộc chat: theo công việc của cuộc mới, hoặc đóng nếu không có công việc; cửa
  sổ chat bị ẩn cũng đóng. Chưa phân biệt được kênh công việc với kênh dự án (hộp thư chưa tải xong) thì chờ, không đoán.
- Migration `platform/0017` là file MỚI (0016 đã merge nên không sửa); đã đăng ký trong `apps/migrator/src/main.ts`.
- Chưa kiểm được: giao diện thật trong WebView2 ở bề ngang khung bên trái nhỏ (hộp hai cột co về một cột theo media query ≤768px của web;
  khung bên trái của app có thể hẹp hơn nhiều), xem trước tài liệu/tải tệp trong WebView2, dữ liệu và quyền thật.

### Xem trước tệp và thao tác trong khung chi tiết hẹp (đã chạy Chrome headless 420/600px, API giả)

- **Đã chạy được, không sửa**: xem trước PDF/ảnh/văn bản/Word/video từ nút "Xem trước" ở dòng tài liệu (`FilePreviewDialog` nằm trọn khung, có "Tải xuống"
  và "Đóng xem trước"; Esc chỉ đóng hộp xem trước), tải xuống ra tệp thật, tải lên (chọn tệp và kéo thả; ensure-path → tạo → PUT URL ký → complete),
  xoá tài liệu (hộp xác nhận + `DELETE`), "Gắn tài liệu có sẵn", gửi tin trao đổi, nút kẹp giấy mở hộp "Tải tệp mới lên", đổi trạng thái (menu), hạn
  (lịch), hộp xác nhận Hoàn thành, "Chỉnh sửa", "Thêm công việc con", checklist tiến độ. Mọi hộp nằm trong khung và Esc đóng đúng hộp phụ.
- **Đã sửa (chỉ ở dạng `inline`, web giữ nguyên)**: bảng tài liệu ở 420px bị ép cột Tên về 0 (nay cuộn ngang, `min-width: 34rem`); bảng "Bộ lọc" tài liệu
  tràn mép trái khung (nay trải đúng bề ngang thanh lọc).
- **Khác web, vốn có**: tab Trao đổi của workspace chỉ hiện TÊN tệp đính kèm (không xem trước trong tin, không `ImageLightbox`); lightbox có thu phóng nằm ở
  chat công việc của `feature-chat`, không nằm trong trang này. Tài liệu không có "Đổi tên" (web cũng chỉ đổi tên thư mục). Lịch chọn hạn hiện tiếng Anh
  (thành phần dùng chung `DatePickerInput`, web cũng vậy).
- **`window.open` và tải tệp trong trợ lý** (chạm cả chat): trước đây `useDesktopLinkGuard` biến `window.open('/api/...')` và URL ký của kho (khác gốc ERP) thành
  `open-external`; còn tải bằng thẻ `<a download>` tạo bằng code tới URL ký thì `chat.rs` `navigation()` coi là địa chỉ ngoài và mở trình duyệt. Nay:
  - web: `classifyWindowOpen` trả `ignore` cho URL ký (`isSignedFileUrl`: http(s), có `X-Amz-Signature` và `X-Amz-Credential`, không user:pass) và đường `/api/...`;
    guard gọi `window.open` thật cho `/api/...`, URL ký, `blob:` của chính trang (app quyết định qua `new_window`); trang ERP khác và địa chỉ ngoài vẫn `open-external`;
  - app (`chat.rs`): `is_signed_file_url`; URL ký khác gốc ERP: có `response-content-disposition=attachment…` → `navigation()` `Allow` (WebView tải, hộp Lưu),
    `new_window()` `Download`; còn lại (xem) → `Popup`. Có test Rust. Tên miền kho không hard-code (đổi theo môi trường).
  - Rủi ro đã cân nhắc: một trang ngoài tự thêm hai tham số `X-Amz-*` sẽ được mở ở cửa sổ xem trong app (cùng phiên WebView nhưng khác gốc, không có cookie ERP) thay vì
    trình duyệt. Liên kết người dùng bấm trong tin nhắn vẫn đi `open-external`; chỉ `window.open` do code ERP gọi và điều hướng khung chính mới tới luật này.

## Chữ trên giao diện (đã cắt theo phản hồi của người dùng)

| Chỗ | Trước | Sau |
|---|---|---|
| Thẻ mời (sau đăng nhập, trang đăng nhập) | "Cài Trợ lý SVN ERP cho Windows" + đoạn 2 dòng về biểu tượng nổi, chat, tệp, ảnh… + "Đồng ý cài trợ lý" | "Trợ lý SVN ERP cho Windows" + "Chat và nhận thông báo ngay trên màn hình, không cần mở trình duyệt." + "Cài trợ lý" / "Để sau" |
| Chuyển tài khoản | "Máy này đã có trợ lý? Chuyển trợ lý sang tài khoản này" + đoạn giải thích; "Mở trợ lý để chuyển"; "Chưa thấy trợ lý trên máy này…" | "Đã có trợ lý? Chuyển sang tài khoản này" (giải thích ở chú thích); "Đang chờ trợ lý…"; "Chưa thấy trợ lý? Cài trợ lý"; "Đã chuyển sang tài khoản này." |
| Sau "Để sau" | "Sẽ hỏi lại sau 2 ngày. Muốn cài ngay: Tài khoản → Trợ lý SVN ERP." | "Sẽ hỏi lại sau 2 ngày." |
| Các bước cài | 3 bước kèm 3 đoạn hướng dẫn (Chrome Giữ, SmartScreen, tự liên kết) | "Đang tải bộ cài…", "Mở tệp vừa tải" (+ "Bị chặn?" thu gọn: "Chrome: bấm Giữ. Windows: Thông tin thêm → Vẫn chạy."), "Chờ liên kết…"/"Đã liên kết máy X" |
| "Gặp sự cố?" | 3 câu hỏi kèm liên kết | Thu gọn, chỉ liên kết: "Tải lại bộ cài", "Mở trợ lý", "Nhập mã" |
| Trang `/account/desktop-assistant` | Tiêu đề dài, đoạn mô tả 2 dòng, mô tả thẻ cài, "macOS: sắp có", mô tả danh sách máy, mục "Trợ lý làm được gì" 3 mục + 3 đoạn | "Trợ lý SVN ERP cho Windows", 1 dòng, "Cài trợ lý", liên kết chuyển, "Máy đã liên kết" (rỗng: "Chưa có máy nào."), "Gặp sự cố? Liên kết bằng mã" thu gọn |
| Mục trong Tài khoản | "…: chat và thông báo" + câu dài | "Trợ lý SVN ERP cho Windows" + "Chat và nhận thông báo ngay trên màn hình." |
| `/desktop/chat`, xử lý hồ sơ | "Trợ lý đang đăng nhập lại, vui lòng đợi…", "Tài khoản của bạn chưa dùng phân hệ…", "Trợ lý sẽ quay về danh sách…", câu báo lượt dài | "Đang đăng nhập lại…", "Chưa có chat công việc", bỏ, "Hồ sơ không còn chờ bạn xử lý." / "Chưa tới lượt bạn." / "Bạn đã xử lý xong bước này." / "Hồ sơ đã hoàn thành." |

## Cần máy chủ / quy trình chú ý

1. **Nút cài chỉ chạy khi nơi phát hành có bản**: máy chủ lấy tệp từ `DESKTOP_ASSISTANT_DOWNLOAD_URL` (mặc định GitHub Releases
   `…/releases/latest/download/erp-assistant.exe`). Chưa có Release thì đường tải trả 503 và web báo "nhờ quản trị viên". Việc tạo
   Release nằm ở `.github/workflows/desktop-assistant.yml` (ngoài phạm vi web, cần người giữ CODEOWNERS của `.github/` duyệt).
2. **Đăng nhập chưa nhớ đường dẫn quay lại**: người chưa đăng nhập mở `verifyPath` sẽ bị đưa tới trang đăng nhập rồi về `/dashboard`,
   mất `?code=`. Trang có ô nhập mã thủ công để bù; muốn mượt hơn thì trang đăng nhập cần hỗ trợ `returnTo`.
3. `describe` (tra tên máy theo mã): 404 hoặc lỗi thì web chỉ không hiện tên máy, vẫn đồng ý được bằng mã.
4. `link-codes` và `installer` nên trả `429` khi bị gọi dồn (web hiện câu "Bạn thử quá nhiều lần..."); `installer` phải trả `HEAD` cùng
   mã trạng thái với `GET` (Express tự làm); và `GET /devices` nên trả `online` đúng
   (web dùng để hiện "Đang kết nối"/"Ngoại tuyến").
5. Máy chủ phải cho phép cùng lúc nhiều lần gọi `GET /devices` mỗi 3 giây trong tối đa 15 phút từ một người (không giới hạn tần
   suất chặt trên route này).

## Chưa kiểm được thị giác

Trình duyệt của môi trường này chưa đăng nhập, nên chưa xem thật: thẻ nổi (vị trí so với nút chat ở góc phải dưới, độ rộng trên
màn hình hẹp), thẻ ở trang đăng nhập (vị trí dưới form, có lệch bố cục cột phải không, màn hình rất thấp), ba bước trong thẻ và trong trang, mục "Gặp sự cố?", trang `/account/desktop-assistant` ở các độ rộng. Càng chưa kiểm
được trên trình duyệt thật: Chrome có hỏi giữ tệp .exe không, tệp tải về có đúng tên `SVN-ERP-Assistant-<mã>.exe` (tên do máy chủ đặt qua
`Content-Disposition`; thẻ `<a download>` không đặt tên), SmartScreen, và việc `HEAD` qua gateway nginx trả đúng 404/503; bộ cài chung từ trang đăng nhập chạy tới bước app mở trang xác nhận rồi quay lại sau đăng nhập. Phần logic đã có
test (jest); cần người dùng xem bằng mắt sau khi server có API.

Trang `/desktop/chat` chưa kiểm được trong WebView2 thật (máy này Linux, không có app và không đăng nhập được): hộp Lưu tệp của WebView2
khi tải tệp đính kèm; kéo thả tệp từ Windows vào ô soạn và dán ảnh trong WebView2; `document.visibilityState` của WebView2 khi app ẩn cửa
sổ; nối realtime thật với nhãn `desktop-chat` (máy chủ local đang chạy nhánh khác); số chưa đọc chạy realtime với dữ liệu thật. Đã kiểm
bằng Chrome headless với API giả (xem mục trên).
