# Ghi chú của app trợ lý gửi phía server

Hợp đồng gốc: `docs/desktop-assistant.md`. File này liệt kê chỗ app đã **giả định** hoặc cần server **bổ sung/chỉnh**; không sửa hợp đồng.

## Cần server làm đúng (app dựa vào)

1. **Từ chối khoá thiết bị trên socket.** App coi khoá là bị gỡ (xoá khoá + danh sách, không nối lại) khi nhận một trong:
   - sự kiện `assistant.revoked` (có hoặc không có `reason`), hoặc
   - gói `CONNECT_ERROR` (`44{"message":"unauthorized","data":{"code":"invalid_token"}}`: `message` hoặc `data.code` chứa `unauthorized`, `invalid_token`, `token` hay `forbidden`).

   Nếu server chỉ đóng kết nối khi khoá sai (kiểu `client.disconnect(true)` trong `handleConnection`), app **không** biết đó là lỗi xác thực hay lỗi tạm thời, nên gọi thêm `GET /api/realtime/v1/desktop/notices?limit=1` với khoá đó: **401/403 thì mới coi là bị gỡ**; lỗi khác thì nối lại bình thường. Vì vậy endpoint này PHẢI trả 401 (hoặc 403) khi khoá sai/đã thu hồi.
2. **`after` là id của thông báo cuối cùng app nhận được, theo đúng thứ tự của hộp thư server** (thứ tự giao `items`: cũ → mới). Cả thông báo realtime lẫn trang bù phải cùng thứ tự id, nếu không app bù thiếu hoặc lặp (lặp thì app khử trùng theo `id`). Mục bỏ lỡ app luôn coi `alert = false` dù server gửi gì.
3. **`GET /api/realtime/v1/desktop/notices` phải được gateway chuyển tới realtime-api** (hiện web chỉ rewrite `/api/*` sang `api`): kiểm đường chuyển của `/api/realtime/*`.
4. **Trang `/account/desktop-assistant?code=<userCode>` phải xử lý tham số `code`** (luồng 1a: app mở thẳng địa chỉ này).
5. `deviceToken` trả **một lần**; app lưu vào Credential Manager và không bao giờ ghi vào tệp, nhật ký hay thông báo lỗi.
6. Hạn mức: app tối đa **1 kết nối websocket** mỗi máy; nối lại 1s…60s có độ lệch ngẫu nhiên.

## Chat trong trợ lý, biểu tượng nổi, khung gộp, tự cập nhật, xử lý hồ sơ (mục 5 của hợp đồng)

Nhánh `feat/desktop-chat-app`. Thiết kế đã chốt: **một** biểu tượng nổi (luôn hiện) + **một** khung (thanh tab Thông báo | Chat nội bộ |
Chat công việc). Phần thuần có test: `chat.rs` (nhận diện đoạn chat/hồ sơ từ link, cầu nối, luật điều hướng/cửa sổ mới/tải tệp),
`panel.rs` (thu/mở, tab, ghim, hồ sơ, bố cục WebView), `geometry.rs` (hít mép, nhớ vị trí theo màn hình, kéo về vùng nhìn thấy, khung
cạnh biểu tượng, đổi cỡ/phóng to nhớ theo màn hình+DPI), `bubble.rs` (vẽ biểu tượng đúng DPI bằng tiny-skia), `update.rs`, `system.rs`
(nhãn Windows, dò WebView2, luật shortcut Desktop), `engine.rs` (phiên web 5b, số chưa đọc chat, khử toast, tự cập nhật). Phần Windows:
`src/platform/` (`bubble.rs` cửa sổ layered, `panel.rs` khung, `webview.rs` WebView con + cầu nối, `runtime.rs` WebView2, `tray.rs` vòng lặp).

### Server cần đúng như hợp đồng (app dựa vào)

1. `POST /api/auth/v1/desktop/web-session` trả `url` là **đường dẫn tương đối** bắt đầu bằng `/api/auth/v1/desktop/web-session/redeem?`
   (app từ chối mọi dạng khác). 401 = khoá bị gỡ (app xử lý như `assistant.revoked`). `next` app gửi: `/desktop/chat?embed=1&tab=…[&conversation=|&work=]`
   hoặc `/modules/procedure/desktop/xu-ly/<id>?embed=1`.
2. Trang `/desktop/chat` gửi `unread` **chỉ khi đã đăng nhập** (app dùng `unread` để biết phiên chạy được và thôi đếm lần xin phiên lỗi;
   hết hạn liên tiếp mà không có `unread` thì app xin lại chậm dần 3s/15s/60s/5 phút, tránh chạm giới hạn 30 lần/10 phút).
3. Trang chat/hồ sơ gửi tin bằng `chrome.webview.postMessage(obj)` từ **đúng gốc ERP** (app bỏ tin từ gốc khác, kể cả iframe lạ).
   App → trang: `PostWebMessageAsJson` (`e.data` là đối tượng): `{type:'open',tab,conversation?,work?}`, `{type:'visibility',visible}`.
4. Đăng nhập hỏng trong khung: nếu web chuyển hướng tới `/login…`, `/auth/…`, `/sign-in` thì app chặn và tự xin phiên mới (không để
   người dùng gõ mật khẩu trong khung).
5. Xem trước/tải tệp: đường cùng gốc `/api/…`, `/files/…`, `…/preview`, `…/download` mở trong app (tải: đường có `/download` hoặc
   `?download=1`; còn lại: cửa sổ xem của WebView2, có trình xem PDF; `blob:` của ERP cũng mở cửa sổ xem). Trang ERP khác (`/modules/…`,
   `/dashboard`) và trang ngoài mở trình duyệt mặc định. Tệp `Content-Disposition: attachment` → hộp Lưu của Windows (mặc định
   Downloads), xong có toast "Đã tải xong · Bấm để mở tệp". Tải từ **cửa sổ xem** của WebView2 dùng giao diện tải mặc định của WebView2.
6. `GET /api/auth/v1/desktop/latest` `{version, sha256, size?}`: `version` là `major.minor.patch` (CI đặt `ASSISTANT_VERSION`), `sha256`
   64 hex. `GET /api/auth/v1/desktop/installer` (không mã) trả đúng tệp có mã băm đó.

### Hành vi đã làm

- **Biểu tượng nổi** (64px logic): cửa sổ Win32 layered (alpha từng điểm ảnh, bấm vào góc trong suốt lọt xuống dưới), `WS_EX_TOPMOST|TOOLWINDOW|NOACTIVATE`
  (không ô thanh tác vụ, không lấy focus), vẽ lại ở đúng cỡ vật lý khi đổi DPI; kéo > 4px logic là kéo, nhỏ hơn là bấm; thả gần mép
  (28px) hít vào mép (chừa 6px); nhớ `{monitor, fx, fy}` trong `settings.json`; đổi màn hình → giữ chỗ nếu còn nhìn thấy, không thì mép
  phải giữa màn hình chính. Rê chuột: viền xanh. Chuột phải: Mở trợ lý / Mở SVN ERP trên trình duyệt / Cài đặt / Thoát trợ lý (hỏi).
  Không dùng được cửa sổ trong suốt → nền trắng cắt tròn (vẫn kéo thả, luôn trên).
- **Khung**: cửa sổ ứng dụng chuẩn của Windows (tao không viền + bóng DWM `with_undecorated_shadow`, bo góc Win11 gọi động, Win10 góc vuông vẫn có
  bóng) CÓ ô trên thanh tác vụ + Alt+Tab (biểu tượng cửa sổ + `SetCurrentProcessExplicitAppUserModelID` để gom nhóm với các cửa sổ tách). Thanh tiêu
  đề do trang nội bộ vẽ, có bộ ba nút Thu nhỏ / Phóng to-Khôi phục / Đóng; thu nhỏ, phóng to, khôi phục do Windows làm (`ShowWindow` qua tao:
  phóng to kín vùng làm việc, Khôi phục về đúng chỗ + cỡ cũ; kéo thanh tiêu đề khi đang phóng to là khôi phục). Đóng (X, Alt+F4) = ẩn vào khay,
  app vẫn chạy. KHÔNG tự thu khi bấm sang ứng dụng khác (đã bỏ hook "bấm ra ngoài"; hook `EVENT_SYSTEM_FOREGROUND` chỉ còn giữ biểu tượng nổi ở
  trên cùng, đóng menu chuột phải, kéo cửa sổ phụ của WebView2 lên khi khung ghim); Esc không thu khung. Ghim = luôn nằm trên. Đổi cỡ từ mọi cạnh
  (dải 5px trên cùng chừa cho viền trên, bỏ khi phóng to), nhớ chỗ + cỡ + cờ phóng to theo `màn hình@DPI` (tối đa 16 mục; chỉ ghi ở trạng thái
  thường). Bấm biểu tượng nổi/khay: ẩn vào khay → sổ ra, thu nhỏ → mở lại, bị che → đưa lên, đang nằm trên → ẩn (`winctl::icon_click`; "nằm trên"
  = đa số 5 điểm lấy mẫu `WindowFromPoint` thuộc khung). Kéo khung: giữ chuột ở chỗ trống thanh tiêu đề. Khung chưa từng mở thì chưa có WebView nào
  (RAM thấp); ẩn vào khay thì đặt `MemoryUsageLevel::Low` cho các WebView.
- **Chat**: WebView chat tạo khi mở tab chat lần đầu; số chưa đọc chat lấy từ tin `unread` (trước đó đếm theo thông báo chat trên máy);
  huy hiệu = Thông báo + nội bộ + công việc. Toast chat → sổ khung đúng đoạn; không toast cho đoạn đang đọc khi khung hiện **và** được
  chọn **và** trang báo `active` trùng đoạn **và** `visible`. Trang chưa sẵn sàng sau 25 giây → thẻ "Không tải được trang chat · Thử lại ·
  Mở bằng trình duyệt". Gỡ liên kết/liên kết tài khoản khác → xoá cookie WebView (`clear_all_browsing_data`).
- **Xử lý hồ sơ (5f)**: link `/procedures/instances/<id>` hoặc `/modules/procedure#workspace/<id>` → toast/dòng mở WebView thứ ba ở tab
  Thông báo; `case-done` → về danh sách, mọi thông báo của hồ sơ đó thành đã đọc; `back`/nút Quay lại → về danh sách; lỗi/quá 25 giây →
  mở hồ sơ trên trình duyệt (`/modules/procedure#workspace/<id>`).
- **Tự cập nhật**: như hợp đồng 5e. Chống vòng lặp: chỉ khi `latest > đang chạy`; nhớ `updateAttempted` (bản đã thử cài) — vẫn chạy bản cũ
  thì không tự thử lại bản đó; bấm "Kiểm tra bản mới" thì thử ngay (bỏ chờ rảnh tay). Bộ cài `--install --silent --update` chỉ đè khi
  chính nó mới hơn (so `version.txt`), rồi chạy lại bản đã cài với `--first-run --silent --background`. Dòng "Đã cập nhật trợ lý lên bản X"
  dựa vào `lastRunVersion` trong `settings.json`.
- **Shortcut Desktop**: `SHGetKnownFolderPath(FOLDERID_Desktop)`, tên `SVN ERP.lnk`, trỏ bản đã cài, biểu tượng `icon.ico` (PNG gói trong ICO,
  ghi cạnh bản cài). Cờ `desktop-shortcut.created` trong thư mục app. Luật (`system::desktop_shortcut_plan`, có test): có sẵn → không ghi đè;
  `--update` và đã từng tạo → không tạo lại; còn lại → tạo. "Tạo lại shortcut ngoài Desktop" (khay, Cài đặt) thì ghi đè. Gỡ cài đặt chỉ xoá
  shortcut Desktop khi có cờ (không xoá nhầm lối tắt cùng tên của người dùng). Chạy shortcut khi đang chạy → bản đang chạy đưa biểu tượng về
  chỗ nhìn thấy và sổ khung.
- **WebView2 Runtime**: dò `wry::webview_version()` + registry (HKLM, HKLM WOW6432Node, HKCU). Thiếu → tải Evergreen Bootstrapper
  (`go.microsoft.com/fwlink/p/?LinkId=2124703`), kiểm Authenticode (`WinVerifyTrust`), chạy `/silent /install`, dò lại. Trong lúc cài/khi
  không cài được: biểu tượng + huy hiệu + toast chạy bình thường; bấm biểu tượng hiện **menu rút gọn** (thông báo mới nhất, liên kết, mở chat/
  ERP bằng trình duyệt, thử cài lại, thoát). Lưu ý: tab Thông báo cũng là trang HTML trong WebView2 nên khi thiếu runtime **không** hiện
  được khung; menu rút gọn thay thế.
- **Windows**: nhãn `os` gửi server + ghi nhật ký lúc khởi động (`windows 11 (23H2, build 22631.4460)`); Windows 7/8/8.1 → hộp báo + thoát mã 9
  (nếu tệp chạy còn khởi động được: Rust hiện tại cần Windows 10 nên trên Windows 7 có thể không chạy nổi tới bước báo — script IT kiểm
  trước). Manifest nhúng (PerMonitorV2→PerMonitor, supportedOS Win10, Common Controls 6) bằng `/MANIFEST:EMBED /MANIFESTINPUT` trong
  `build.rs`. Chỉ dùng API có từ Windows 8.1 (vd `GetDpiForMonitor`, không dùng `GetDpiForWindow` của 1607) để chạy được Win10 1507.
- **Giao diện nội bộ**: sáng/tối theo hệ thống, tắt hiệu ứng khi "Giảm chuyển động", font Be Vietnam Pro nhúng (dự phòng Segoe UI).

### Chuyển tài khoản có xác nhận (trợ lý gắn cố định với tài khoản)

- Logic quyết định thuần ở `account.rs` (có test): chưa liên kết → đổi ngay; `quiet` (`--silent`, IT) → đổi ngay; **cùng tài khoản** (cả hai bên có
  `userId` và bằng nhau; chỉ trùng tên không tính) → liên kết lại im lặng như trước; khác hoặc không rõ → hỏi.
- Hỏi: `Command::LinkWithCode` (đang liên kết, không quiet) gọi `describe_code` rồi giữ mã (kiểu `Secret`, ghi đè bằng 0 khi bỏ) ở trạng thái chờ;
  snapshot có `switchRequest {from,to}`; `Platform::request_panel` sổ khung ra (tab Thông báo); các WebView từ xa (chat/hồ sơ) nhường chỗ
  (`Panel.modal`) để hộp hiện được. Không đổi gì (khoá, danh sách, phiên chat, kết nối realtime) cho tới khi chọn. Gặp mã mới khi đang chờ
  thì thay mã chờ (mã mới nhất thắng). "Giữ như cũ" bỏ mã. `ConfirmSwitch(true)` mà không có câu hỏi nào đang chờ thì không làm gì.
- Chọn "Chuyển": gỡ máy khỏi tài khoản cũ bằng khoá cũ (nền), `forget_account` (xoá khoá, danh sách bộ nhớ + đĩa, số chưa đọc chat, cookie
  WebView qua `chat_reset`, tên/mã tài khoản), đổi mã, lưu `accountId` mới; khung chat đăng nhập lại bằng phiên mới khi liên kết xong.
- Chưa có WebView2 (không hiện được hộp trong khung): hỏi bằng hộp thoại của Windows.
- **Cần server**: `POST /api/auth/v1/desktop/link-codes/describe {deviceCode}` → `{userId, userName}` (không tiêu thụ mã), và `userId` trong
  phản hồi `approved`. Thiếu thì app vẫn đúng nhưng hỏi cả khi cùng tài khoản và ghi "tài khoản mới".

### Nhạy hơn khi chuyển tài khoản, nối lại realtime (sau thử trên Windows 11)

- Nhận mã khi đang liên kết: hộp hỏi hiện sau tối đa ~250ms với "tài khoản mới" (không chờ `link-codes/describe`); tên cập nhật tại chỗ
  khi mô tả về (tối đa 3 giây, quá thì bỏ). Cùng tài khoản mà mô tả về trước 250ms thì không hiện hộp; về sau khi hộp đã hiện thì hộp tự
  đóng và liên kết lại im lặng.
- Bấm "Chuyển": hộp đóng ngay, ảnh chụp có `switching: true` ("Đang chuyển tài khoản…") tới khi nối realtime bằng khoá mới. Đổi mã **ngay**
  (trước đây chờ 2 giây nhịp hỏi đầu tiên); `DELETE devices/self` bằng khoá cũ chạy nền; phiên realtime cũ bị huỷ, phiên mới nối ngay (không
  kế thừa thời gian chờ nối lại); khung chat xin phiên web mới ngay khi liên kết xong; bù thông báo của tài khoản mới (danh sách cũ đã xoá).
  Nhật ký ghi thời gian: "chuyển tài khoản: đổi mã xong sau N ms", "…đã kết nối realtime sau N ms" (không ghi mã/khoá).
- Trạng thái kết nối trong ảnh chụp: `connection` = `connecting` (phiên mới chưa nối lần nào) / `connected` / `offline` (đã nối rồi mất) /
  `idle` (chưa liên kết), để giao diện không báo "Mất kết nối" lúc vừa mở app hay vừa chuyển tài khoản.
- Nối lại: chờ tối đa 30 giây (trước 60); nối lại **ngay** khi máy thức dậy (`WM_POWERBROADCAST` resume, và đồng hồ thật nhảy > 20 giây giữa
  hai nhịp 1 giây) — bỏ socket cũ vì thường đã chết; khi Windows báo đổi địa chỉ mạng (`NotifyAddrChange`) mà đang mất kết nối. Socket treo
  (không ping) bị phát hiện sau `pingInterval + pingTimeout + 5s`.

### Biểu tượng 64px và rung khi có tin mới

- Biểu tượng nổi 64px logic (một hằng số `geometry::BUBBLE_LOGICAL`; trước 56), theo DPI: 80/96/112/128px ở 125/150/175/200%; logo, huy hiệu (cao ~23px ở 100%), vùng bấm to theo tỉ lệ; vùng bấm phủ cả khung tròn (vòng alpha 1/255 vô hình) nên rộng hơn hình vài px. Vị trí lưu
  theo tâm + màn hình nên bản cũ mở lên vẫn đúng chỗ, hít mép và không lọt ra ngoài (có test ở mọi DPI).
- Rung (`shake.rs`, có test): khi số chưa đọc của Thông báo / Chat nội bộ / Chat công việc TĂNG; không rung khi giảm, khi mở app (chỉ ghi
  mốc), khi số chat vừa chuyển từ đếm tạm sang số của trang chat, khi khung đang hiện + được chọn ở đúng tab có tin; tối đa 1 lần/3 giây;
  tắt khi cài đặt "Rung khi có tin mới" tắt hoặc Windows tắt hiệu ứng (`SPI_GETCLIENTAREAANIMATION`). Hiệu ứng 700ms: logo lắc kiểu chuông
  (tối đa 14°, tắt dần, xê dịch ngang < 1px logic), huy hiệu nảy 18% trong 300ms đầu; vẽ bằng `WM_TIMER` 16ms chỉ trong lúc rung rồi tắt
  bộ đếm. Cỡ cửa sổ không đổi khi rung.

### Thông báo CŨ (trước khi liên kết) và trạng thái đã đọc (hợp đồng 3b)

- `Notice.read` (vắng = chưa đọc). Mục mới về mà `read: true` → vào kho là đã đọc (không tính chưa đọc, không toast, không rung). Mục đã có
  trên máy mà server báo `read: true` (qua bù, trang cũ hơn hay socket) → đánh dấu đã đọc. Một chiều: không bao giờ biến đã đọc thành chưa đọc.
- Lần đồng bộ ĐẦU (máy chưa có con trỏ: vừa liên kết/chuyển tài khoản) chỉ cập nhật số, không toast tóm tắt. Các lần bù sau: tóm tắt "Bạn có
  N thông báo mới" chỉ đếm mục chưa đọc phát sinh trong 24 giờ. Không bao giờ toast từng mục bù.
- Rung: thay đổi số do phần bù lặng lẽ (lần đầu, mục cũ/đã đọc, trang cũ hơn) không rung (`quiet_seq` trong ảnh chụp); tin mới thật qua socket
  vẫn toast/rung như cũ. Danh sách sắp theo `occurredAt` nên mục cũ về sau vẫn nằm đúng chỗ.
- Lưu ý: bù dùng `after` = mục cuối máy đã có, nên trạng thái đã đọc của mục CŨ hơn con trỏ chỉ được cập nhật khi máy tải lại mục đó (cuộn
  xuống lấy trang cũ hơn) hoặc khi server gửi lại.

### Cửa sổ công việc riêng (thay khung chi tiết hai khung cũ)

- Chi tiết công việc từ nút "Xem chi tiết công việc" của trang chat mở ở CỬA SỔ RIÊNG của từng công việc; khung chat không đổi cỡ (xem `docs/desktop-assistant.md`
  mục 5d, 5k). Khung chia đôi cũ (`split.rs`, `Panel.detail`, WebView `Remote::Detail`, `sync_detail`, thanh chia, `detailRatio`) đã bị gỡ; `split.rs` còn lại
  thành `anim.rs` (đường cong + nội suy cho hiệu ứng nới/thu khi mở trang xử lý).
- Phần thuần có test: `workwin.rs` (id, `plan_open` mở/đưa lên/đóng cái dùng lâu nhất, `cascade`/`uncascade`, tin `work-windows`), `detach.rs` (`work_rect`,
  `remember_work`), `chat.rs` (tin `work-detail`, `DragPeer::Work`), `zorder.rs` (quy tắc đưa cửa sổ lên, `raise_step`, `tab_front`), `panel.rs` (bố cục một khung).
- Phần Windows (chưa thử trên Windows thật, chỉ `cargo check --target x86_64-pc-windows-msvc`): `platform/workwin.rs`, `platform/tray_work.rs`,
  `winsys::bring_to_front`, chế độ `work` của `ui/index.src.html`.

### Cờ và mã thoát mới

`--update` (cùng `--install --silent`): bộ cài tự cập nhật. Mã thoát thêm: **8** cài ngầm xong nhưng máy chưa có WebView2 và không cài
được (app vẫn cài và chạy chế độ rút gọn); **9** Windows không hỗ trợ. Script: `-WebView2Installer <bản Standalone>` (cài offline), **14**
không thấy tệp đó; thời gian chờ mặc định 900 giây.

### Bộ nhớ/CPU (ƯỚC LƯỢNG, chưa đo trên Windows thật)

| Trạng thái | RAM (tổng các tiến trình) | CPU |
|---|---|---|
| Chạy nền, chưa mở khung lần nào (chỉ biểu tượng + khay + realtime) | ~10–20 MB (chỉ `erp-assistant.exe`) | ~0% (chờ sự kiện; ping Engine.IO ~25s) |
| Đã mở khung, tab Thông báo (WebView2: trình duyệt + GPU + mạng + 1 renderer) | +~70–110 MB | ~0% khi khung thu |
| Đã mở chat (thêm renderer của trang `/desktop/chat`, socket realtime của web) | +~60–150 MB nữa (tuỳ web) | thấp; renderer chat giữ websocket |
| Khung thu lại | các renderer được báo `MemoryUsageLevel::Low` (Windows có thể đẩy bớt ra trang đĩa) | — |

Để đo trên máy thật: Task Manager → Chi tiết, cộng `erp-assistant.exe` và các `msedgewebview2.exe` có dòng lệnh chứa
`SVN ERP Assistant\webview` (thư mục dữ liệu của app), đo ở 3 trạng thái trên sau 5 phút.

### Chưa kiểm được trên Windows thật (cần thử trên Win10 cũ, Win10 22H2, Win11; Home/Pro; tài khoản thường)

1. **Biểu tượng**: hiện đúng, nét ở 100/125/150/175%, kéo qua hai màn hình khác DPI vẫn nét và đúng chỗ; hít mép; rút màn hình phụ/đổi
   độ phân giải/đổi chỗ thanh tác vụ → về chỗ nhìn thấy; bấm không lấy focus của ứng dụng đang dùng; chuột phải ra menu và menu tự đóng
   khi bấm ra ngoài; luôn trên cả khi có cửa sổ "luôn trên" khác; RDP/VM (nền đặc khi không trong suốt được).
2. **Khung**: lần đầu sổ cạnh biểu tượng/lật bên, sau đó giữ chỗ; KHÔNG tự thu khi bấm ra ngoài hay mất focus, Esc không thu; X/Alt+F4 ẩn vào khay
   (app vẫn chạy); Thu nhỏ xuống thanh tác vụ rồi mở lại bằng thanh tác vụ / khay / biểu tượng nổi / toast / cuộc gọi đến (vẫn đúng chỗ + cỡ, trang
   chat không bị đóng nhầm khung chi tiết); Phóng to kín vùng làm việc (không che thanh tác vụ, kể cả thanh tác vụ ở cạnh trên/trái/tự ẩn, hai
   màn hình khác DPI) và Khôi phục đúng chỗ + cỡ cũ, nhớ cả khi mở lại app; kéo thanh tiêu đề khi đang phóng to; nhấp đúp thanh tiêu đề; đang hai khung
   (chi tiết công việc) rồi phóng to/khôi phục/thu nhỏ không nháy, không nới cửa sổ chồng lên; đổi cỡ từ 4 cạnh + 4 góc (đặc biệt cạnh trên với
   dải 5px); không nhấp nháy khi đổi cỡ; bo góc Win11; nút trên thanh tác vụ có đúng biểu tượng, gom cùng nhóm với cửa sổ tách; Ghim = luôn nằm trên.
3. **Chat**: đăng nhập tự động qua web-session; đổi tab nội bộ/công việc tức thì; kéo thả tệp từ Explorer vào trang; dán ảnh (Ctrl+V);
   tải tệp → hộp Lưu ở Downloads → toast mở tệp; xem ảnh/PDF trong cửa sổ xem (thanh công cụ PDF); `window.open`/`target=_blank` tới tệp
   ERP và tới trang ngoài; menu chuột phải không có "Inspect", F12 không mở DevTools (bản release); phiên hết hạn → tự đăng nhập lại.
4. **Toast**: chat → sổ khung đúng đoạn (kể cả bấm từ Trung tâm thông báo Win10/Win11); không toast đoạn đang đọc; Focus Assist bật thì
   Windows giữ toast, huy hiệu vẫn tăng.
5. **Hồ sơ quy trình**: toast/dòng chuông mở trang xử lý, `case-done` về danh sách và đánh dấu đã đọc, trang lỗi → trình duyệt.
6. **Tự cập nhật**: tải, kiểm sha256, chờ rảnh 2 phút, cài, tự mở lại, giữ liên kết/cài đặt/vị trí; dòng "Đã cập nhật…"; nút "Kiểm tra
   bản mới"; bản phát hành bị gắn nhầm số (không mới hơn) → không lặp.
7. **WebView2**: Win10 cũ không có runtime → tự cài (có/không quyền admin), offline → menu rút gọn; script với `-WebView2Installer`.
8. **Shortcut Desktop**: tạo khi cài (cả Desktop chuyển hướng OneDrive), không tạo lại sau khi xoá + tự cập nhật, "Tạo lại", chạy khi
   đang chạy → sổ khung, gỡ cài đặt xoá.
9. **Chuyển tài khoản**: mở link `svnerp-assistant://link?code=…` khi đang liên kết tài khoản khác → hộp hiện đúng trong khung (cả khi khung đang thu, và khi chat đang mở), Chuyển/Giữ như cũ, chat đăng nhập lại đúng tài khoản mới, không còn cookie cũ.
10. **Manifest/DPI**: `/MANIFEST:EMBED` qua `build.rs` chỉ kiểm được khi CI Windows link thật (`cargo check` không link).
11. **Đo RAM/CPU** theo bảng trên.

## Cài tự động bằng tệp tải từ web (mã nằm trong tên tệp)

**Cờ dòng lệnh** (không phân biệt hoa/thường): `--link-code <mã>` hoặc `--link-code=<mã>` (hoặc `svnerp-assistant://link?code=<mã>`), `--install`,
`--silent`, `--first-run`, `--background`, `--show`. Mã: 16–512 ký tự `A-Z a-z 0-9 _ -`; sai dạng thì bỏ (chạy thường: không làm gì; có `--install`
hoặc `--silent`: thoát mã 2).

**Người dùng chạy `SVN-ERP-Assistant-<mã>.exe` vừa tải (không phải bấm thêm):**
1. App đọc tên tệp của chính nó (`SVN-ERP-Assistant-([A-Za-z0-9_-]{20,200})`; chịu được ` (1)`, `(2)`, `.EXE`, đường dẫn đầy đủ; quá dài/quá ngắn/ký tự lạ dính liền thì
   bỏ, không cắt bớt). Mã trên dòng lệnh được ưu tiên hơn mã trong tên tệp.
2. Quyết định: chưa cài → **cài**; đã cài và tệp này **mới hơn** (so `major.minor.patch` với tệp `version.txt` cạnh bản đã cài; chưa có đánh dấu thì coi là cũ) → **cập nhật**
   (ghi đè qua tệp tạm + đổi tên, giữ nguyên dữ liệu, bản đang chạy được yêu cầu thoát trước); đã cài và không cũ hơn → **không ghi đè**, chỉ chạy bản đã cài.
3. Chạy bản đã cài với `[--first-run] [--silent --background] --link-code <mã>` (không mã và không im lặng thì `--first-run` khi vừa cài, `--show` khi chỉ chạy lại).
   Bản cài đổi mã lấy khoá thiết bị ngay (yêu cầu đã duyệt sẵn), không cần xác nhận thêm, rồi hiện đúng **một** thông báo "Trợ lý SVN ERP đã sẵn sàng".
4. Đã cài và đã liên kết mà chạy lại tệp mới tải **có mã**: app thay khoá cũ bằng khoá của tài khoản trong mã và **xoá danh sách của tài khoản cũ**.
5. Không có mã trong tên: tự cài rồi mở luồng liên kết bằng mã (mục 1a của hợp đồng), như trước.

**Triển khai hàng loạt:** `erp-assistant.exe --install --silent [--link-code <mã>]`: không cửa sổ, không toast (kể cả "đã sẵn sàng"), không hộp thoại. Mã thoát:
`0` xong · `2` tham số sai · `3` không có thư mục dữ liệu người dùng · `4` không chép được tệp · `5` không ghi đè được bản cũ (bản cũ giữ nguyên) · `6` không đăng ký được ·
`7` không chạy được bản đã cài. `0` nghĩa là **đã cài và đã chạy app**; việc đổi mã lấy khoá diễn ra ngay sau đó trong app và không báo ngược về tiến trình cài.
Script: `desktop/assistant/deploy/Install-SvnErpAssistant.ps1 -ExePath <đường dẫn> [-LinkCode <mã>] [-LogPath <tệp>]` (mã thoát riêng 10–13 cho lỗi của script). Cài theo
người dùng, không cần quyền admin; phải chạy trong phiên của chính người dùng (GPO logon script, Intune "logged on credentials").

**Mã không bao giờ vào nhật ký, màn hình hay tệp dữ liệu:** mã nằm trong `Secret` (ghi đè bằng 0 khi giải phóng, `Debug` in `Secret(***)`); mảng tham số của tiến trình được ghi
đè sau khi dùng; tệp chuyển tiếp giữa hai bản chạy được ghi đè rồi mới xoá. Có test kiểm nhật ký và tệp dữ liệu không chứa mã/khoá. Giới hạn: dòng lệnh của tiến trình cài
đặt (và của bản đã cài lúc khởi động) tồn tại ngắn trong hệ điều hành; mã sống 15 phút và dùng một lần.

**Không tạo máy trùng (server đã làm, app đã nối):** `POST /link-requests/token` tự gỡ khoá cũ của chính người đó có cùng `deviceName`.
App thêm `DELETE /api/auth/v1/desktop/devices/self` (Bearer khoá cũ, thời gian chờ 5 giây, chạy nền, không chặn giao diện) ở ba chỗ:
(1) "Gỡ liên kết máy này" (`Command::Unlink`) gọi trước khi xoá khoá cục bộ; (2) liên kết lại bằng mã duyệt sẵn (`LinkWithCode`) khi đang có khoá: gọi bằng khoá cũ
rồi mới thay (kể cả khi mã thuộc tài khoản khác); (3) liên kết lại bằng luồng xin mã khi còn khoá cũ: gọi bằng khoá cũ sau khi lưu khoá mới. Lỗi mạng/401/5xx/quá giờ chỉ ghi nhật ký
(không có khoá) và vẫn xoá cục bộ ngay. Máy bị server gỡ (`assistant.revoked`, 401) thì không gọi lại. Thoát app ngay sau khi gỡ có thể làm mất cuộc gọi nền này; khoá cũ khi đó còn hiệu lực
trên server tới khi người dùng gỡ máy ở web (hoặc bị dồn khi vượt 5 máy).

**Giới hạn đã biết:** khi triển khai im lặng mà đã có một bản app đang chạy (cùng phiên đăng nhập), mã được chuyển cho bản đang chạy qua tệp chuyển tiếp và có thể hiện
thông báo "đã sẵn sàng" một lần (cờ im lặng không đi theo bản chuyển tiếp). Chạy tại lúc đăng nhập (chưa có bản nào chạy) thì im lặng đúng như mong đợi.

## Tải dần khi cuộn (mục 3 và 4 của hợp đồng)

- Mỗi mục có "cửa sổ" hiển thị, mặc định 30 mục mới nhất; `{"cmd":"more","category":...}` nới thêm 30. Máy hết mục mà server có thể còn thì app gọi
  `GET …/notices?before=<id mục cũ nhất của mục đó trên máy>&category=<mục>&limit=30` (Bearer) và hợp kết quả vào kho (khử trùng theo `id`).
- Server **phải** trả `{ items (cũ → mới), hasMore }` cho đúng `category`; mốc `before` không còn thì rỗng + `hasMore:false`. 401/403 → app coi như bị gỡ; lỗi
  khác → app giữ nguyên dữ liệu và thử lại ở lần cuộn sau.
- "Server có thể còn": lần hỏi gần nhất báo `hasMore`; chưa hỏi lần nào thì coi là CÓ THỂ còn chỉ khi kho máy đã đạt trần ghi đĩa (200 mục của mục đó). Kho máy < 200
  mục mà chưa hỏi server thì coi như hết (app không hỏi). Bộ nhớ giữ tối đa 1000 mục mỗi mục thông báo, tệp trên đĩa luôn cắt còn 200 mục mới nhất.
- Ảnh chụp trạng thái cho giao diện: `categories[i] = { id, label, unread, alert, items, hasMore, loadingMore }`; `items` chỉ gồm cửa sổ (mới → cũ); `unread` tính trên toàn kho.
- Mục mới (live hoặc bù) chen vào đầu và cửa sổ tăng 1. Đóng cửa sổ danh sách thì mọi cửa sổ về 30.

## Hợp đồng còn thiếu (đề xuất)

- **Máy tự gỡ liên kết** (menu khay/ cửa sổ danh sách "Gỡ liên kết"): hợp đồng chỉ có `DELETE /devices/:id` bằng cookie của người dùng. App hiện **chỉ xoá khoá và dữ liệu cục bộ**; máy vẫn nằm trong danh sách "máy đã liên kết" trên web tới khi người dùng gỡ ở đó, và khoá còn hiệu lực phía server. Đề xuất: `DELETE /api/auth/v1/desktop/devices/self` với `Authorization: Bearer <deviceToken>` (204). Khi có endpoint này app gọi nó (cố gắng tốt nhất, lỗi mạng không chặn việc gỡ).
- Phiên bản app tối thiểu / buộc cập nhật: chưa có; app gửi `appVersion` khi liên kết và khi kết nối.

## Việc app đã làm theo hợp đồng mới

- `verifyPath` (đường dẫn tương đối) được ghép với `ERP_ASSISTANT_BASE_URL`; vẫn nhận `verifyUrl` cũ **nếu cùng địa chỉ ERP**; giá trị lạ thì tự dựng `/account/desktop-assistant?code=<userCode>`.
- `link-requests/token` gửi kèm `deviceName` (`COMPUTERNAME`), `appVersion`, `os` = `windows`.
- `svnerp-assistant://link?code=<deviceCode>`: chỉ host `link` + đúng một tham số `code` (16–512 ký tự `[A-Za-z0-9_-]`); mọi thứ khác bị bỏ qua.
- Tự cài đặt, một bản duy nhất, gỡ cài đặt: xem mã `src/install.rs` (quyết định, có test) và `src/platform/installer.rs`.

## Chưa kiểm được vì thiếu Windows thật (người dùng thử giúp)

1. **Bấm thông báo từ Trung tâm thông báo** (sau khi banner trôi đi): Windows có thể gọi app lên như bản chạy mới (app chuyển cho bản đang chạy và mở cửa sổ danh sách) thay vì chạy trình xử lý của thông báo. Bấm khi còn banner thì mở đúng link.
2. **Tự cài**: chạy `erp-assistant.exe` tải về → có tự chép vào `%LOCALAPPDATA%\SVN ERP Assistant\`, tạo lối tắt "SVN ERP Assistant" trong Start Menu, và chạy bản đã cài. **Tệp `SVN-ERP-Assistant-<mã>.exe` (cả bản có ` (1)` trong tên): app tự liên kết, không hỏi gì thêm, hiện đúng một thông báo "đã sẵn sàng".**
3. **`svnerp-assistant://link?code=...`** bấm từ trình duyệt (Chrome/Edge hỏi "Mở SVN ERP Assistant?"): có chạy bản đã cài và liên kết không.
4. **Cửa sổ danh sách (WebView2)**: mở từ khay (bấm trái), chữ tiếng Việt, bấm mục thì mở đúng trang. Máy thiếu WebView2 thì app mở `/dashboard` trên web.
5. **Credential Manager**: sau khi liên kết, mục "SVN ERP Assistant" xuất hiện trong *Credential Manager → Windows Credentials*; sau "Gỡ liên kết"/"Gỡ cài đặt" thì mất.
6. **Một bản duy nhất**: chạy `erp-assistant.exe` lần hai (hoặc bấm đường dẫn `svnerp-assistant://`) → bản đầu đưa cửa sổ danh sách lên, bản hai thoát, không có cửa sổ console chớp.
7. **Gỡ cài đặt…** (menu khay): xoá lối tắt, tự chạy, khoá đăng ký, thư mục dữ liệu và mục Credential Manager.
8. Kích thước thật của `.exe` (phần lõi mạng + TLS đo được ≈ 1,7 MB trên Linux; ước tính tổng 3,5–4,5 MB).

## Chưa kiểm được trên Windows thật (cài tự động)

1. Tên tệp thật do Chrome/Edge lưu (có ` (1)` khi trùng) → app có tách đúng mã và liên kết ngay không.
2. Chạy lại tệp mới tải khi bản cũ **đang chạy**: có thoát bản cũ, ghi đè, giữ nguyên danh sách và cài đặt; chạy tệp **cũ hơn/bằng** phiên bản: không ghi đè, chỉ đưa cửa sổ lên.
3. `erp-assistant.exe --install --silent` (và có `--link-code <mã>`): không chớp cửa sổ/toast, mã thoát 0; thử một lỗi (vd thư mục cài chỉ đọc) để xem mã thoát khác 0.
4. Script `Install-SvnErpAssistant.ps1` (chưa chạy được ở đây: máy dựng không có PowerShell) từ GPO/Intune trong phiên người dùng.
5. Mã liên kết không xuất hiện trong `assistant.log` (kiểm bằng mắt sau một lần cài thật) và không còn tệp `forward.txt`.

8. Gỡ liên kết thật (bấm "Gỡ liên kết máy này" rồi vào trang quản lý máy của web để xác nhận máy đã biến mất); liên kết lại sang tài khoản khác không để lại máy cũ.

## Cuộc gọi: việc web/máy chủ cần làm để trợ lý thay được Zalo PC (2026-12-17)

App đã làm phần của mình (hợp đồng mục 5m: mở sẵn trang chat ở nền, đổ chuông nổi trên cùng ở đúng trang chat, cờ WebView2 chống hãm trang ẩn, giữ máy
thức khi gọi, tự thử lại, đánh thức socket sau khi máy ngủ). Những việc sau KHÔNG làm được ở app:

### Máy chủ (`apps/realtime-api`)

1. **Cuộc gọi bị cắt giữa chừng khi máy chủ ngắt socket.** `RealtimeSessionRevalidator` (`realtime.gateway.ts`) kiểm lại phiên mỗi ~60 s bằng cookie LÚC BẮT TAY
   (`HttpRealtimeAuthClient.authenticate` đọc `ep_access`); access token sống 1 giờ nên tới hạn là `client.disconnect(true)`, lỗi tạm của dịch vụ xác thực
   (`catch`) cũng ngắt. `handleDisconnect` → `calls.forgetSocket` → `leave` NGAY: người đó thành `left`, cuộc 1-1 kết thúc, phòng LiveKit bị xoá. Cuộc gọi nào
   vắt qua lúc token của lần bắt tay hết hạn đều rớt (ngẫu nhiên, tối đa ~1 lần/giờ/người): khớp "đang nghe thì mất". Đề xuất: (a) không ngắt khi dịch vụ
   xác thực lỗi tạm; chỉ ngắt khi PHIÊN bị thu hồi (không ngắt vì access token hết hạn khi phiên còn sống), hoặc cho client gửi lại cookie mới qua sự kiện
   thay vì ngắt; (b) `forgetSocket` chờ một khoảng (ví dụ 20 s, dưới `CALL_HEARTBEAT_TTL_MS`) — người đó nối lại bằng socket mới và gửi `call.heartbeat` thì
   gắn cuộc gọi vào socket mới (`track`) thay vì `leave`.
2. **Thông báo "Cuộc gọi nhỡ" cho trợ lý.** Hiện chỉ có FCM cho điện thoại (`handleCallMissed`). Đề xuất: cùng lúc đó giao `assistant.notice` loại `chat`,
   `title` "Cuộc gọi nhỡ", `body` "<tên> · Thoại|Video", `link` `/dashboard#chat/<conversationId>`, `alert: true` (cùng luật người nhận với FCM). App KHÔNG cần
   sửa: đã toast thông báo chat và bấm vào mở đúng hội thoại, nơi thẻ cuộc gọi có nút GỌI LẠI. (App không tự đoán "nhỡ" từ `incoming → idle` vì không phân
   biệt được nhỡ / tự từ chối / đã nhận ở điện thoại.)
3. **Giữ chuông cho trợ lý (`ringOn: 'desktop'`) KHÔNG làm điện thoại đổ chuông trễ**: đã kiểm mã — `ring()` gọi `pushIncoming` cho mọi thiết bị trước và độc lập
   với `ringTarget`; app mobile luôn đổ chuông bất kể `ringOn` (`call_service.dart`); `GET /calls/ringing` không phụ thuộc trợ lý. `DESKTOP_RECONNECT_GRACE_MS`
   3 s hơi ngắn so với lần nối lại hằng giờ của trang chat (chờ ngẫu nhiên 0,5–3 s + làm mới phiên): đề xuất 6 s (quá hạn thì chỉ là web cũng đổ chuông, trợ
   lý vẫn nhặt lại chuông khi nối lại).

### Web (`packages/features/chat/src/lib/call`, `packages/shared/ui/src/lib/notification-client.ts`)

1. **Nút Nhận có `autoFocus`** (`call-incoming.tsx`): người đang gõ trong ô soạn chat của trợ lý mà chuông tới thì Enter/Space "Nhận" nhầm. Bỏ `autoFocus` hoặc
   bỏ qua phím trong ~1,5 s đầu.
2. **Nối lại socket ngay khi có mạng/thức dậy**: `recover()` gọi `socket.connect()` — khi socket.io đang lùi dần (tối đa 30 s, `reconnectionDelayMax`) lệnh này
   không làm gì, nên có mạng lại vẫn chờ tới 30 s. Và `onWake` bỏ qua trang `hidden` (trang chat của trợ lý thường ẩn). Đề xuất: ở trang `desktop-chat-calls`,
   khi `online` / tin app `{type:'wake'}` / `visibilitychange` mà socket chưa nối thì `socket.disconnect(); socket.connect()` (đặt lại nhịp lùi), rồi nhặt chuông
   (`useRingingPickup`). App đã gửi `{type:'wake', reason:'resume'|'network'}` khi máy thức dậy / đổi mạng (trang rảnh).
3. **Bắt máy < 1 s**: dùng REST mới `POST /calls/:id/accept` (nhận + thẻ một lượt), gọi `room.prepareConnection(url)` của LiveKit ngay lúc đổ chuông (DNS/TLS sẵn),
   vào phòng trước rồi bật micro khi `getUserMedia` xong (không chặn vào phòng vì mở thiết bị).
4. **Loa/micro đã nhớ không còn** (rút tai nghe USB): `setSinkId`/`deviceId` cũ lỗi thì về thiết bị mặc định, không im lặng.
5. `docs/internal-calls.md` mục "Đổ chuông ở đâu" còn ghi "WebView chat chỉ tạo khi người dùng mở khu chat lần đầu": nay app mở sẵn trang chat ở nền.

### Hạ tầng

TURN đang tắt trên prod (`LIVEKIT_TURN_ENABLED` chưa đặt, điều tra 17/12): mạng chặn UDP 7882 thì lùi về TCP 7881 (chậm, giật), chặn cả 7881 thì không có
tiếng. Cần bật TURN/TLS 443 — không làm được ở app.
