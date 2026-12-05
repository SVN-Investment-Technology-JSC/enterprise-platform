//! Dựng WebView2 con trong khung: trang nội bộ (thanh tab + Thông báo, HTML nhúng) và trang từ xa (chat `/desktop/chat`, trang xử lý
//! hồ sơ). Trang từ xa KHÔNG tin cậy: điều hướng, cửa sổ mới, tải tệp, tin cầu nối đều đi qua luật thuần của `erp_assistant::chat`.
//!
//! - Cầu nối 5a: trang gửi `window.chrome.webview.postMessage(obj)` → đọc bằng `WebMessageAsJson` (wry chỉ đọc chuỗi nên tự gắn),
//!   chỉ nhận tin từ đúng gốc ERP. App → trang: `PostWebMessageAsJson` (trang nhận `e.data` là đối tượng).
//! - Kéo thả tệp: KHÔNG gắn drag-drop handler của wry (nó thay IDropTarget của WebView2 và chặn kéo thả HTML), để tệp tới được trang.
//! - Cuộc gọi: micro/camera cấp thẳng cho trang ERP (không hiện hộp hỏi của WebView2 mỗi lần), mọi quyền khác của gốc lạ bị từ chối; chia sẻ màn hình
//!   dùng hộp chọn của WebView2 (`getDisplayMedia`), xem docs/internal-calls.md.
//! - Tải tệp: hộp "Lưu thành" của Windows (mặc định Downloads), xong thì toast "Mở".
//! - Bản phát hành: tắt DevTools (F12, menu "Inspect").

use std::path::PathBuf;

use erp_assistant::chat::{navigation, new_window, origin_of, Navigation, NewWindow};
use erp_assistant::geometry::Rect;
use erp_assistant::ipc::parse_ui_command;
use erp_assistant::log;
use erp_assistant::route::page_navigation;
use tao::event_loop::EventLoopProxy;
use tao::window::Window;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2PermissionRequestedEventArgs, ICoreWebView2WebMessageReceivedEventArgs, COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
    COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW, COREWEBVIEW2_PERMISSION_STATE_DENY,
};
use webview2_com::{take_pwstr, PermissionRequestedEventHandler, WebMessageReceivedEventHandler};
use windows::core::{HSTRING, PWSTR};
use windows::Win32::Foundation::HWND;
use wry::dpi::{PhysicalPosition, PhysicalSize};
use wry::{MemoryUsageLevel, NewWindowResponse, Theme, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

use super::{dialogs, Remote, RemoteRequest, UserEvent};

const HTML: &str = include_str!("../../ui/index.html");

/// Dấu chế độ nhúng cho trang của khung xử lý (`DESKTOP_EMBED_ATTRIBUTE` của shared-ui): gắn trước khi trang chạy để không nháy thanh bên.
const EMBED_MARK: &str = "(function(){function m(){var e=document.documentElement;if(!e)return false;e.setAttribute('data-ep-desktop','1');return true}if(!m()){var o=new MutationObserver(function(){if(m())o.disconnect()});o.observe(document,{childList:true})}})();";

/// Màu nền của WebView trước khi trang vẽ xong (và lúc đổi trang): trùng nền của chính trang đó, để khung mới hiện/đổi trang không nháy
/// trắng hay đen. Trợ lý LUÔN tông sáng như web ERP, không theo chế độ tối của Windows.
fn background(kind: Option<Remote>) -> (u8, u8, u8, u8) {
    match kind {
        // `--bg` của trang nội bộ.
        None => (0xf6, 0xf7, 0xf9, 255),
        // Nền trang chi tiết công việc (`desktop-work-item-page.module.scss`).
        Some(Remote::Detail) => (0xf7, 0xf8, 0xfa, 255),
        Some(_) => (0xff, 0xff, 0xff, 255),
    }
}

pub fn bounds(rect: Rect) -> wry::Rect {
    wry::Rect { position: PhysicalPosition::new(rect.x, rect.y).into(), size: PhysicalSize::new(rect.w.max(1) as u32, rect.h.max(1) as u32).into() }
}

/// Trang nội bộ vẽ phần nào: thanh tiêu đề + phần thân của khung (`Main`), thanh điều hướng trái của khung (`Rail`), hay một cửa sổ tách
/// riêng (`Pane`: thanh tiêu đề của cửa sổ đó, và danh sách nếu là cửa sổ Thông báo). Cùng một tệp HTML, chọn bằng script khởi tạo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InternalMode {
    Main,
    Rail,
    Pane(erp_assistant::panel::Tab),
}

impl InternalMode {
    fn script(self) -> String {
        let (mode, pane) = match self {
            InternalMode::Main => ("main", String::new()),
            InternalMode::Rail => ("rail", String::new()),
            InternalMode::Pane(tab) => ("pane", serde_json::to_value(tab).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default()),
        };
        format!("window.__ASSISTANT_MODE='{mode}';window.__ASSISTANT_PANE='{pane}';")
    }
}

/// Trang nội bộ: HTML nhúng, chỉ nói lệnh `{cmd:...}`; không bao giờ điều hướng ra ngoài. Lệnh của cửa sổ tách riêng mang theo tab của
/// cửa sổ đó (`UserEvent::PaneUi`).
pub fn internal(window: &Window, context: &mut WebContext, rect: Rect, proxy: EventLoopProxy<UserEvent>, mode: InternalMode) -> Result<WebView, String> {
    WebViewBuilder::new_with_web_context(context)
        .with_initialization_script(&mode.script())
        .with_html(HTML)
        .with_bounds(bounds(rect))
        .with_theme(Theme::Light)
        .with_background_color(background(None))
        .with_devtools(cfg!(debug_assertions))
        .with_navigation_handler(|url| !(url.starts_with("http://") || url.starts_with("https://") || url.starts_with("file:")))
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_ipc_handler(move |request| {
            if let Some(command) = parse_ui_command(request.body()) {
                let event = match mode {
                    InternalMode::Pane(tab) => UserEvent::PaneUi(tab, command),
                    _ => UserEvent::Ui(command),
                };
                let _ = proxy.send_event(event);
            }
        })
        .build_as_child(window)
        .map_err(|error| format!("không tạo được WebView nội bộ: {error}"))
}

/// Trang từ xa (chat hoặc xử lý hồ sơ), ẩn lúc tạo, mở `about:blank` (app giao địa chỉ đổi phiên sau).
pub fn remote(window: &Window, owner: HWND, context: &mut WebContext, rect: Rect, base: &str, kind: Remote, proxy: EventLoopProxy<UserEvent>) -> Result<WebView, String> {
    let (nav_base, nav_proxy) = (base.to_owned(), proxy.clone());
    let (win_base, win_proxy) = (base.to_owned(), proxy.clone());
    let done_proxy = proxy.clone();
    let owner_raw = owner.0 as isize;
    let webview = WebViewBuilder::new_with_web_context(context)
        .with_url("about:blank")
        .with_bounds(bounds(rect))
        .with_theme(Theme::Light)
        .with_background_color(background(Some(kind)))
        .with_visible(false)
        .with_devtools(cfg!(debug_assertions))
        .with_clipboard(true)
        // Khung xử lý: mọi trang nạp trong đó vẽ ở chế độ nhúng ngay từ lần vẽ đầu (khung trang web đọc dấu này, mục 6).
        .with_initialization_script(if kind == Remote::Case { EMBED_MARK } else { "" })
        .with_navigation_handler(move |url| {
            // Khung xử lý: ở lại khung khi đi tới trang phân hệ/lịch cùng gốc (trang ở chế độ nhúng).
            let decision = if kind == Remote::Case { page_navigation(&nav_base, &url) } else { navigation(&nav_base, &url) };
            let request = match decision {
                Navigation::Allow => return true,
                Navigation::Popup(url) => RemoteRequest::Popup(url),
                Navigation::External(url) => RemoteRequest::External(url),
                Navigation::SessionExpired => RemoteRequest::SessionExpired,
                Navigation::Block => return false,
            };
            let _ = nav_proxy.send_event(UserEvent::Remote(kind, request));
            false
        })
        .with_new_window_req_handler(move |url, _features| match new_window(&win_base, &url) {
            // Cửa sổ xem của WebView2 (cùng phiên đăng nhập, có trình xem PDF, xem được `blob:` của trang).
            NewWindow::Popup => NewWindowResponse::Allow,
            NewWindow::Download(url) => {
                let _ = win_proxy.send_event(UserEvent::Remote(kind, RemoteRequest::Download(url)));
                NewWindowResponse::Deny
            }
            NewWindow::External(url) => {
                let _ = win_proxy.send_event(UserEvent::Remote(kind, RemoteRequest::External(url)));
                NewWindowResponse::Deny
            }
            NewWindow::Deny => NewWindowResponse::Deny,
        })
        .with_download_started_handler(move |_url, path: &mut PathBuf| {
            let owner = HWND(owner_raw as *mut _);
            match dialogs::save_as(Some(owner), path) {
                Some(chosen) => {
                    *path = chosen;
                    true
                }
                None => false,
            }
        })
        .with_download_completed_handler(move |_url, path, ok| {
            let _ = done_proxy.send_event(UserEvent::Downloaded(path, ok));
        })
        .build_as_child(window)
        .map_err(|error| format!("không tạo được WebView của trang từ xa: {error}"))?;
    attach_bridge(&webview, base, kind, proxy);
    attach_permissions(&webview, base);
    Ok(webview)
}

/// Cầu nối trang → app (`chrome.webview.postMessage(obj)`), chỉ nhận tin từ gốc ERP.
fn attach_bridge(webview: &WebView, base: &str, kind: Remote, proxy: EventLoopProxy<UserEvent>) {
    let core: ICoreWebView2 = webview.webview();
    let origin = origin_of(base);
    let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args: Option<ICoreWebView2WebMessageReceivedEventArgs>| {
        let Some(args) = args else { return Ok(()) };
        let mut source = PWSTR::null();
        unsafe { args.Source(&mut source)? };
        let source = take_pwstr(source);
        if origin.is_none() || origin_of(&source) != origin {
            log::warn("bỏ tin cầu nối không đến từ ERP");
            return Ok(());
        }
        let mut json = PWSTR::null();
        unsafe { args.WebMessageAsJson(&mut json)? };
        let json = take_pwstr(json);
        let _ = proxy.send_event(UserEvent::Remote(kind, RemoteRequest::Message(json)));
        Ok(())
    }));
    let mut token = 0i64;
    if let Err(error) = unsafe { core.add_WebMessageReceived(&handler, &mut token) } {
        log::warn(&format!("không gắn được cầu nối của trang: {error}"));
    }
}

/// Quyền thiết bị cho cuộc gọi: gốc ERP được dùng micro và camera ngay (người dùng đã bấm Gọi/Nhận và xem màn xem trước của trang; Windows vẫn có công
/// tắt quyền riêng tư của micro/camera); mọi yêu cầu quyền từ gốc KHÁC bị từ chối. Quyền khác của gốc ERP (clipboard...) giữ nguyên cách xử lý
/// sẵn có của wry (không đặt lại ở đây).
fn attach_permissions(webview: &WebView, base: &str) {
    let core: ICoreWebView2 = webview.webview();
    let origin = origin_of(base);
    let handler = PermissionRequestedEventHandler::create(Box::new(move |_, args: Option<ICoreWebView2PermissionRequestedEventArgs>| {
        let Some(args) = args else { return Ok(()) };
        let mut uri = PWSTR::null();
        unsafe { args.Uri(&mut uri)? };
        let uri = take_pwstr(uri);
        let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
        unsafe { args.PermissionKind(&mut kind)? };
        let ours = origin.is_some() && origin_of(&uri) == origin;
        if !ours {
            unsafe { args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)? };
        } else if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE || kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA {
            unsafe { args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)? };
        }
        Ok(())
    }));
    let mut token = 0i64;
    if let Err(error) = unsafe { core.add_PermissionRequested(&handler, &mut token) } {
        log::warn(&format!("không gắn được xử lý quyền thiết bị: {error}"));
    }
}

/// App → trang: `e.data` là đối tượng JSON.
pub fn post_json(webview: &WebView, json: &str) {
    let core: ICoreWebView2 = webview.webview();
    if let Err(error) = unsafe { core.PostWebMessageAsJson(&HSTRING::from(json)) } {
        log::warn(&format!("không gửi được tin cho trang: {error}"));
    }
}

/// Tải tệp cùng gốc ngay trong trang (liên kết `download`), để hộp "Lưu thành" hiện ra như bấm liên kết tải.
pub fn download_in_page(webview: &WebView, url: &str) {
    let Ok(quoted) = serde_json::to_string(url) else { return };
    let script = format!("(function(){{var a=document.createElement('a');a.href={quoted};a.download='';a.rel='noopener';a.style.display='none';document.body.appendChild(a);a.click();setTimeout(function(){{a.remove();}},0);}})();");
    let _ = webview.evaluate_script(&script);
}

/// Xem tệp cùng gốc: mở cửa sổ xem của WebView2 (đi qua luật cửa sổ mới → `Popup`).
pub fn popup_in_page(webview: &WebView, url: &str) {
    let Ok(quoted) = serde_json::to_string(url) else { return };
    let _ = webview.evaluate_script(&format!("window.open({quoted}, '_blank');"));
}

/// Khung ẩn: giảm bộ nhớ của WebView; hiện lại thì về bình thường.
pub fn set_hidden(webview: &WebView, hidden: bool) {
    let level = if hidden { MemoryUsageLevel::Low } else { MemoryUsageLevel::Normal };
    let _ = webview.set_memory_usage_level(level);
}

/// Đẩy trạng thái (JSON) cho trang nội bộ.
pub fn push_state(webview: &WebView, json: &str) {
    let _ = webview.evaluate_script(&format!("window.assistant && window.assistant.update({json});"));
}
