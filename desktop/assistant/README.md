# Trợ lý SVN ERP cho máy tính (Windows)

Hợp đồng với server: `docs/desktop-assistant.md`. Ghi chú gửi server: `docs/desktop-assistant-app-notes.md`.

```
src/             phần thuần (chạy test trên mọi máy): model, protocol (Socket.IO), store, settings, policy, api, realtime,
                 engine (bộ điều phối), deeplink, install, badge, ipc, log
src/platform/    phần Windows (khay, WebView2, Credential Manager, một bản duy nhất, tự cài đặt, lối tắt COM)
ui/index.html    cửa sổ danh sách (HTML thuần, nhúng vào .exe)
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
# ...?mock=1&settings=1  &tab=chat | work_chat
```

## Thử với máy chủ khác

`ERP_ASSISTANT_BASE_URL=http://127.0.0.1:8090 erp-assistant.exe` (chỉ chấp nhận `https://...`, `http://localhost`, `http://127.0.0.1`).
Tệp dữ liệu: `%LOCALAPPDATA%\SVN ERP Assistant\` (`notices.json`, `settings.json`, `assistant.log`). Khoá thiết bị ở Credential Manager.

## Cờ dòng lệnh

`--link-code <mã>` | `--link-code=<mã>` · `--install` · `--silent` · `--first-run` · `--background` · `--show` · `svnerp-assistant://link?code=<mã>`.
Triển khai hàng loạt: `deploy/Install-SvnErpAssistant.ps1`. Chi tiết và mã thoát: `docs/desktop-assistant-app-notes.md`.
