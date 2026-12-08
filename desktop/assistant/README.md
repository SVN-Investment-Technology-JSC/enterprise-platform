# Trợ lý SVN ERP cho máy tính (Windows)

Hợp đồng với server: `docs/desktop-assistant.md`. Ghi chú gửi server: `docs/desktop-assistant-app-notes.md`.

```
src/             phần thuần (chạy test trên mọi máy): model, protocol (Socket.IO), store, settings, policy, api, realtime,
                 engine (bộ điều phối), deeplink, install, badge, ipc, log, chat (cầu nối, điều hướng), panel (khung),
                 geometry (biểu tượng nổi/khung), bubble (vẽ biểu tượng), update (tự cập nhật), system (Windows, WebView2),
                 layout (chỗ + cỡ cửa sổ đã nhớ), workwin (cửa sổ chi tiết công việc, thu nhỏ khi bấm tab), menu (menu chuột phải), winctl (cửa sổ như ứng dụng chuẩn: thu nhỏ / phóng to / đóng, bấm biểu tượng)
src/platform/    phần Windows (biểu tượng nổi layered, khung + WebView2 con có ô trên thanh tác vụ, khay, toast, Credential Manager, một bản duy nhất,
                 tự cài/tự cập nhật, WebView2 Runtime, shortcut COM)
ui/index.html    trang nội bộ của khung: thanh tab + bộ ba nút cửa sổ (Thu nhỏ / Phóng to-Khôi phục / Đóng) + Thông báo + Cài đặt (dựng từ
                 ui/index.src.html bằng ui/tools/build.py; sửa .src rồi chạy lại, index.html là bản sinh)
assets/          logo, chữ số huy hiệu (tập con Be Vietnam Pro Bold, OFL), app.manifest (DPI, Windows 10/11)
tests/           đầu-cuối với máy chủ giả nói đúng hợp đồng
```

## Kiểm thử

```bash
cargo test                                          # trên Linux hay Windows; có máy chủ giả ở localhost
cargo check --target x86_64-pc-windows-msvc         # kiểm kiểu phần Windows (cần clang-cl + lib; trên Linux xem ghi chú CI)
```

Xem giao diện danh sách trong trình duyệt với dữ liệu giả:

```bash
cd ui && python3 -m http.server 18431 --bind 127.0.0.1
# http://127.0.0.1:18431/index.html?mock=1                       danh sách
# ...?mock=1&scenario=unlinked | waiting | failed | offline | paused | empty
# ...?mock=1&settings=1  &tab=notification | internal | work
# ...&scenario=chat-loading | chat-failed | chat-unavailable | chat-installing | chat-ready | case-loading | case-shown
#             | updated | update-downloading | update-failed ...   &pinned=1 &maximized=1 &legacy=1
# ...?mock=1&mode=menu                                          cửa sổ menu chuột phải
```

## Thử với máy chủ khác

`ERP_ASSISTANT_BASE_URL=http://127.0.0.1:8090 erp-assistant.exe` (chỉ chấp nhận `https://...`, `http://localhost`, `http://127.0.0.1`).
Tệp dữ liệu: `%LOCALAPPDATA%\SVN ERP Assistant\` (`notices.json`, `settings.json`, `assistant.log`). Khoá thiết bị ở Credential Manager.
Nhật ký chẩn đoán (xem/tải tệp, kéo tài liệu, thứ tự cửa sổ, menu): `docs/desktop-assistant.md` mục 6d.

## Cờ dòng lệnh

`--link-code <mã>` | `--link-code=<mã>` · `--install` · `--silent` · `--update` · `--first-run` · `--background` · `--show` · `svnerp-assistant://link?code=<mã>`.
Phiên bản: CI đặt `ASSISTANT_VERSION` khi dựng (không có thì lấy Cargo.toml).
Triển khai hàng loạt: `deploy/Install-SvnErpAssistant.ps1`. Chi tiết và mã thoát: `docs/desktop-assistant-app-notes.md`.
