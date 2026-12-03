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
- Nhớ theo trình duyệt, khoá `ep-desktop-assistant-invite:guest` (dùng lại `assistant-invite-model`): Để sau ẩn 3 ngày, Không cần ẩn 7 ngày,
  không bấm gì thì 24 giờ sau mới hiện lại, đã bấm Đồng ý cài thì ẩn 7 ngày (chỉ khi tải bắt đầu được; lỗi thì không ẩn). Sau Để sau /
  Không cần hiện một dòng: "Đăng nhập rồi vào Tài khoản → Trợ lý thông báo cho Windows" (trang đăng nhập không có menu Tài khoản).
- **Cờ "đã liên kết" toàn trình duyệt** (`ep-desktop-assistant-linked` trong localStorage): thẻ đã đăng nhập ghi cờ khi thấy người dùng
  có máy liên kết (và gỡ cờ khi hết máy); trang `/account/desktop-assistant` cũng ghi khi tải danh sách. Thẻ ở trang đăng nhập không hiện
  khi cờ bật. **Cờ chỉ xấp xỉ**: không chắc máy đang dùng chính là máy đã liên kết (có thể liên kết ở máy khác, hoặc người khác đăng nhập
  sau trên cùng trình duyệt). Sai theo hướng ít làm phiền. Cờ chỉ được ghi khi thẻ đã đăng nhập thực sự hỏi danh sách máy, nên người
  đang trong thời gian ẩn (Để sau, 24 giờ) chưa chắc đã có cờ.
- Luồng sau khi cài do app và server lo (hợp đồng 4b): app xin mã ngắn, mở `/account/desktop-assistant?code=XXXX-XXXX`; chưa đăng nhập thì
  qua `/login?next=…` rồi về lại đúng trang để bấm Đồng ý.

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
