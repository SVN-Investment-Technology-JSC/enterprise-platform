# Trợ lý máy tính: ghi chú phía web

Phần web bám `docs/desktop-assistant.md` (mục 1, 1b). Không cần thêm quyền hay mục menu mới: mọi người dùng công ty đều dùng được
trang này, quyền do chính phiên đăng nhập bảo đảm ở server (API `/api/auth/v1/desktop/*`).

## Đã làm

| Việc | Nơi |
|---|---|
| Kiểu, hằng số, đường dẫn giao thức `svnerp-assistant://link?code=` | `packages/shared/ui/src/lib/desktop-assistant/desktop-assistant-contract.ts` |
| API client (`createLinkCode`, `listDesktopDevices`, `revokeDesktopDevice`, `approveLinkRequest`, `describeLinkRequest`) | `desktop-assistant-api.ts` |
| Hook cài một chạm (xin mã, tải bộ cài, hỏi máy mới mỗi 3 giây, hết hạn 15 phút) | `use-desktop-install.ts` |
| Bốn bước có trạng thái | `desktop-install-steps.tsx` |
| Lời mời (thẻ nổi, Để sau 14 ngày, Không hỏi lại, theo người dùng) | `desktop-assistant-invite.tsx`, `assistant-invite-model.ts` |
| Chỗ gắn lời mời | `ModuleShellLight` và `ClassicShell` (`packages/features/module-shell`), cạnh `ChatLauncher`; `apps/web` chạy trong khung này nên cũng có |
| Trang `/account/desktop-assistant` | `apps/web/src/app/(tenant)/account/desktop-assistant/` |
| Lối vào từ "Tài khoản của tôi" | `account-workspace.tsx` (thẻ thêm cuối trang, chỉ người dùng công ty) |

## Hành vi cần biết

- Lời mời chỉ hiện trên máy tính Windows (user agent), ngoài khung nhúng (iframe), ngoài trang `/account/desktop-assistant`, khi người
  dùng chưa có máy nào liên kết. `GET /api/auth/v1/desktop/devices` lỗi hoặc 404 (máy chủ chưa hỗ trợ) thì **không hiện và không báo
  lỗi**; kết quả nhớ trong phiên. "Chưa có máy" chỉ nhớ 5 phút để người vừa cài xong ở trang khác không bị mời lại.
- "Để sau" và "Không hỏi lại" lưu `localStorage` theo `ep-desktop-assistant-invite:<userId>`.
- Nút "Mở trợ lý để hoàn tất" là thẻ `<a href="svnerp-assistant://link?code=...">` để người dùng tự bấm; web không tự mở đường dẫn
  giao thức. Mã chỉ nằm trong bộ nhớ trang và trong `href`, không ghi vào storage hay log.
- Hết 15 phút mà chưa thấy máy mới thì báo hết hạn và cho thử lại (xin mã mới).
- Máy "mới" = id chưa có trong danh sách lúc bấm. Nếu danh sách lúc bấm không lấy được thì chỉ tính máy có `createdAt` trong
  vòng 2 phút trước lúc bấm trở đi.
- Danh sách máy là danh sách thẻ, không phải bảng dữ liệu (tối đa 5 dòng cố định, không cần sắp xếp/đổi cỡ cột).

## Cần máy chủ / quy trình chú ý

1. **Nút tải trỏ tới GitHub Releases**: `https://github.com/SVN-Investment-Technology-JSC/enterprise-platform/releases/latest/download/erp-assistant.exe`.
   Địa chỉ này chỉ chạy khi có một Release mới nhất đính kèm tệp tên **đúng `erp-assistant.exe`**. Workflow hiện chỉ đưa tệp lên
   Artifacts (cần đăng nhập GitHub). Cần thêm bước tạo Release ở `.github/workflows/desktop-assistant.yml` (ngoài phạm vi web, cần
   người giữ CODEOWNERS của `.github/` duyệt). Chưa có Release thì nút tải trả 404.
2. **Đăng nhập chưa nhớ đường dẫn quay lại**: người chưa đăng nhập mở `verifyPath` sẽ bị đưa tới trang đăng nhập rồi về `/dashboard`,
   mất `?code=`. Trang có ô nhập mã thủ công để bù; muốn mượt hơn thì trang đăng nhập cần hỗ trợ `returnTo`.
3. `describe` (tra tên máy theo mã): 404 hoặc lỗi thì web chỉ không hiện tên máy, vẫn đồng ý được bằng mã.
4. `link-codes` nên trả `429` khi bị gọi dồn (web hiện câu "Bạn thử quá nhiều lần...") và `GET /devices` nên trả `online` đúng
   (web dùng để hiện "Đang kết nối"/"Ngoại tuyến").
5. Máy chủ phải cho phép cùng lúc nhiều lần gọi `GET /devices` mỗi 3 giây trong tối đa 15 phút từ một người (không giới hạn tần
   suất chặt trên route này).

## Chưa kiểm được thị giác

Trình duyệt của môi trường này chưa đăng nhập, nên chưa xem thật: thẻ nổi (vị trí so với nút chat ở góc phải dưới, độ rộng trên
màn hình hẹp), bốn bước trong thẻ và trong trang, trang `/account/desktop-assistant` ở các độ rộng, hộp thoại của Windows/trình duyệt
khi bấm "Mở trợ lý để hoàn tất". Phần logic đã có test (jest); cần người dùng xem bằng mắt sau khi server có API.
