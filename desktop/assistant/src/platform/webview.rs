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

use erp_assistant::chat::{is_signed_file_url, meeting_navigation, navigation, new_window, origin_of, redact_url, Navigation, NewWindow};
use erp_assistant::geometry::Rect;
use erp_assistant::ipc::parse_ui_command;
use erp_assistant::log;
use erp_assistant::route::page_navigation;
use tao::event_loop::EventLoopProxy;
use tao::window::Window;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2HttpResponseHeaders, ICoreWebView2NavigationCompletedEventArgs, ICoreWebView2NavigationStartingEventArgs,
    ICoreWebView2PermissionRequestedEventArgs, ICoreWebView2WebMessageReceivedEventArgs, ICoreWebView2WebResourceResponseReceivedEventArgs, ICoreWebView2_2,
    COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    COREWEBVIEW2_PERMISSION_STATE_DENY, COREWEBVIEW2_WEB_ERROR_STATUS,
};
use webview2_com::{
    take_pwstr, ContainsFullScreenElementChangedEventHandler, NavigationCompletedEventHandler, NavigationStartingEventHandler, PermissionRequestedEventHandler, WebMessageReceivedEventHandler,
    WebResourceResponseReceivedEventHandler,
};
use windows::core::Interface;
use windows::core::{HSTRING, PWSTR};
use windows::Win32::Foundation::HWND;
use wry::dpi::{PhysicalPosition, PhysicalSize};
use wry::{MemoryUsageLevel, NewWindowResponse, Theme, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

use super::{dialogs, Remote, RemoteRequest, UserEvent};

const HTML: &str = include_str!("../../ui/index.html");

/// Dấu chế độ nhúng cho trang của khung xử lý (`DESKTOP_EMBED_ATTRIBUTE` của shared-ui): gắn trước khi trang chạy để không nháy thanh bên.
const EMBED_MARK: &str = "(function(){function m(){var e=document.documentElement;if(!e)return false;e.setAttribute('data-ep-desktop','1');return true}if(!m()){var o=new MutationObserver(function(){if(m())o.disconnect()});o.observe(document,{childList:true})}})();";

/// Nhận tệp Kho NAS kéo từ Tài liệu: thả lên ô soạn của chat / phòng họp / chat công việc thì lấy tệp bằng API của web (quyền người dùng) và thả như tệp từ máy.
const NAS_DROP: &str = include_str!("../../ui/nas-drop.js");

/// Script của app chèn vào trang CHAT (khu Chat nội bộ/Công việc/Trợ lý AI): báo quyền Tài liệu/Họp cho thanh điều hướng, hàm mở hộp Họp, ẩn nút Họp cũ.
/// Nằm trong app nên đổi ở đây không cần deploy web (xem đầu tệp).
const CHAT_INJECT: &str = include_str!("../../ui/chat-inject.js");

/// Giao diện cửa sổ Họp: chỉ chạy ở địa chỉ riêng `workwin::MEETINGS_STUB` (script tự kiểm).
const MEETINGS: &str = include_str!("../../ui/meetings.js");

/// Giao diện Explorer của cửa sổ Tài liệu: chỉ chạy ở địa chỉ riêng `workwin::EXPLORER_PAGE` (script tự kiểm), nên chèn cho mọi cửa sổ trang là vô hại.
const EXPLORER: &str = include_str!("../../ui/explorer.js");

/// Trang phân hệ nằm trong một khung chia (có thể hẹp): hộp thoại / ngăn kéo / bảng chọn không được tràn ra ngoài khung (bị cắt, không bấm
/// được nút). Chỉ giới hạn kích thước tối đa theo khung, không đổi bố cục khi khung đủ rộng. Cùng với thu phóng trang (`split::zoom_for`).
const NARROW_FIT: &str = r#"(function(){try{var css='[role="dialog"],[role="alertdialog"],dialog{max-width:calc(100vw - 16px)!important;max-height:calc(100vh - 16px)!important}[role="listbox"],[role="menu"]{max-width:calc(100vw - 16px)!important}';var add=function(){if(document.getElementById('svn-narrow-fit'))return;var s=document.createElement('style');s.id='svn-narrow-fit';s.textContent=css;(document.head||document.documentElement).appendChild(s);};if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',add);else add();}catch(e){}})();"#;

/// Script chạy trước mỗi trang từ xa: khả năng của app cho trang (`chat::capabilities_script`) + dấu nhúng của khung xử lý (`Case`, `Page`), script trang chat
/// (`Chat`), giao diện Explorer (`Page`).
fn initialization_script(kind: Remote) -> String {
    let mut script = erp_assistant::chat::capabilities_script();
    if matches!(kind, Remote::Case | Remote::Page(_)) || kind.is_web_tool() {
        script.push_str(EMBED_MARK);
    }
    match kind {
        Remote::Chat => {
            script.push_str(CHAT_INJECT);
            script.push_str(NAS_DROP);
        }
        Remote::Docs => script.push_str(EXPLORER),
        Remote::Meet => {
            script.push_str(MEETINGS);
            script.push_str(NAS_DROP);
        }
        Remote::Work(_) | Remote::Case => script.push_str(NAS_DROP),
        // Lịch / Đơn từ: trang web nhúng; không cần script riêng (kéo thả tệp Kho NAS chỉ ở chat, họp, công việc).
        Remote::Calendar | Remote::Requests | Remote::Projects | Remote::Procedures | Remote::Social | Remote::Correspondence | Remote::Crm | Remote::Finance | Remote::Inventory | Remote::Maintenance | Remote::Reports | Remote::Mail | Remote::Customers => {
            script.push_str(NARROW_FIT)
        }
        // Cửa sổ riêng (kéo icon Tài liệu / Họp ra): cùng giao diện với khu trong khung; mỗi script tự kiểm địa chỉ nên chèn cả hai là vô hại.
        Remote::Page(_) => {
            script.push_str(EXPLORER);
            script.push_str(MEETINGS);
            script.push_str(NAS_DROP);
        }
        _ => {}
    }
    script
}

/// Màu nền của WebView trước khi trang vẽ xong (và lúc đổi trang): trùng nền của chính trang đó, để khung mới hiện/đổi trang không nháy
/// trắng hay đen. Trợ lý LUÔN tông sáng như web ERP, không theo chế độ tối của Windows.
fn background(kind: Option<Remote>) -> (u8, u8, u8, u8) {
    match kind {
        // `--bg` của trang nội bộ.
        None => (0xf6, 0xf7, 0xf9, 255),
        // Nền trang chi tiết công việc (`desktop-work-item-page.module.scss`).
        Some(Remote::Work(_)) => (0xf7, 0xf8, 0xfa, 255),
        Some(_) => (0xff, 0xff, 0xff, 255),
    }
}

pub fn bounds(rect: Rect) -> wry::Rect {
    wry::Rect { position: PhysicalPosition::new(rect.x, rect.y).into(), size: PhysicalSize::new(rect.w.max(1) as u32, rect.h.max(1) as u32).into() }
}

/// Trang nội bộ vẽ phần nào: thanh tiêu đề + phần thân của khung (`Main`), thanh điều hướng trái của khung (`Rail`), menu chuột phải, hay thanh
/// tiêu đề của cửa sổ họp / cửa sổ công việc. Cùng một tệp HTML, chọn bằng script khởi tạo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InternalMode {
    Main,
    Rail,
    /// Cửa sổ menu chuột phải (`platform/menu.rs`).
    Menu,
    /// Thanh tiêu đề của cửa sổ họp riêng (`platform/meeting.rs`).
    Meeting,
    /// Thanh tiêu đề của cửa sổ công việc riêng số hiệu `n` (`platform/workwin.rs`).
    Work(u32),
}

impl InternalMode {
    fn script(self) -> String {
        let mode = match self {
            InternalMode::Main => "main",
            InternalMode::Rail => "rail",
            InternalMode::Menu => "menu",
            InternalMode::Meeting => "meeting",
            InternalMode::Work(_) => "work",
        };
        format!("window.__ASSISTANT_MODE='{mode}';")
    }
}

/// Trang nội bộ: HTML nhúng, chỉ nói lệnh `{cmd:...}`; không bao giờ điều hướng ra ngoài.
pub fn internal(window: &Window, context: &mut WebContext, rect: Rect, proxy: EventLoopProxy<UserEvent>, mode: InternalMode) -> Result<WebView, String> {
    WebViewBuilder::new_with_web_context(context)
        // Mọi WebView của app dùng chung thư mục dữ liệu: cùng một chuỗi cờ trình duyệt (`call::BROWSER_ARGS`), kể cả trang nội bộ.
        .with_additional_browser_args(erp_assistant::call::BROWSER_ARGS)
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
                    InternalMode::Menu => UserEvent::MenuUi(command),
                    InternalMode::Meeting => UserEvent::MeetingUi(command),
                    InternalMode::Work(serial) => UserEvent::WorkUi(serial, command),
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
        // Cuộc gọi (trang chat, cửa sổ họp): tự phát chuông/tiếng không cần cú bấm, trang ẩn không bị hãm hẹn giờ/hạ ưu tiên (`call::BROWSER_ARGS`).
        .with_additional_browser_args(erp_assistant::call::BROWSER_ARGS)
        .with_url("about:blank")
        .with_bounds(bounds(rect))
        .with_theme(Theme::Light)
        .with_background_color(background(Some(kind)))
        .with_visible(false)
        .with_devtools(cfg!(debug_assertions))
        .with_clipboard(true)
        // Khung xử lý: mọi trang nạp trong đó vẽ ở chế độ nhúng ngay từ lần vẽ đầu (khung trang web đọc dấu này, mục 6).
        // Mọi trang từ xa: khai báo khả năng của app (`window.__ASSISTANT_CAPS`, chỉ thêm, không ghi đè); khung xử lý thêm dấu chế độ nhúng.
        .with_initialization_script(&initialization_script(kind))
        .with_navigation_handler(move |url| {
            // Khung xử lý: ở lại khung khi đi tới trang phân hệ/lịch cùng gốc (trang ở chế độ nhúng).
            let decision = match kind {
                Remote::Case | Remote::Page(_) | Remote::Docs | Remote::Meet | Remote::Calendar | Remote::Requests | Remote::Projects | Remote::Procedures | Remote::Social | Remote::Correspondence | Remote::Crm | Remote::Finance | Remote::Inventory | Remote::Maintenance | Remote::Reports | Remote::Mail | Remote::Customers => {
                    page_navigation(&nav_base, &url)
                }
                // Cửa sổ họp: ở lại trang `/meet/<mã>`; trang ERP khác / địa chỉ ngoài đi qua luật chung (trình duyệt), không nạp vào cửa sổ họp.
                Remote::Meeting => meeting_navigation(&nav_base, &url),
                _ => navigation(&nav_base, &url),
            };
            // Chẩn đoán xem/tải tệp: ghi mọi quyết định với địa chỉ tệp (URL ký của kho, `/api/...`) và mọi lần chặn/đẩy ra ngoài.
            let file_like = is_signed_file_url(&url) || url.contains("/api/");
            match &decision {
                Navigation::Allow if file_like => log::info(&format!("điều hướng ({kind:?}): cho phép tệp {}", redact_url(&url))),
                Navigation::Allow => {}
                other => log::info(&format!("điều hướng ({kind:?}): {} → {}", redact_url(&url), navigation_label(other))),
            }
            let request = match decision {
                Navigation::Allow => return true,
                Navigation::Popup(url) => RemoteRequest::Popup(url),
                Navigation::External(url) => RemoteRequest::External(url),
                Navigation::SessionExpired => RemoteRequest::SessionExpired,
                Navigation::Meeting(code) => RemoteRequest::Meeting(code),
                Navigation::Block => return false,
            };
            let _ = nav_proxy.send_event(UserEvent::Remote(kind, request));
            false
        })
        .with_new_window_req_handler(move |url, _features| match new_window(&win_base, &url) {
            // Cửa sổ xem của WebView2 (cùng phiên đăng nhập, có trình xem PDF, xem được `blob:` của trang).
            NewWindow::Popup => {
                log::info(&format!("cửa sổ mới ({kind:?}): {} → cửa sổ xem của WebView2", redact_url(&url)));
                NewWindowResponse::Allow
            }
            NewWindow::Download(url) => {
                log::info(&format!("cửa sổ mới ({kind:?}): {} → tải về trong trang", redact_url(&url)));
                let _ = win_proxy.send_event(UserEvent::Remote(kind, RemoteRequest::Download(url)));
                NewWindowResponse::Deny
            }
            NewWindow::External(url) => {
                log::info(&format!("cửa sổ mới ({kind:?}): {} → trình duyệt", redact_url(&url)));
                let _ = win_proxy.send_event(UserEvent::Remote(kind, RemoteRequest::External(url)));
                NewWindowResponse::Deny
            }
            NewWindow::Meeting(code) => {
                log::info(&format!("cửa sổ mới ({kind:?}): {} → cửa sổ họp riêng", redact_url(&url)));
                let _ = win_proxy.send_event(UserEvent::Remote(kind, RemoteRequest::Meeting(code)));
                NewWindowResponse::Deny
            }
            NewWindow::Deny => {
                log::info(&format!("cửa sổ mới ({kind:?}): {} → chặn", redact_url(&url)));
                NewWindowResponse::Deny
            }
        })
        // Mọi lượt tải của WebView này (kể cả do khung con `iframe` sinh ra) đi qua đây: hộp "Lưu thành" của Windows. Lượt tải từ một URL
        // ký KHÔNG buộc tải về (URL xem trước) là dấu hiệu khung xem trước đã nạp một tệp trình duyệt không hiện được → ghi cảnh báo.
        .with_download_started_handler(move |url, path: &mut PathBuf| {
            let meant_for_view = is_signed_file_url(&url) && !url.to_ascii_lowercase().contains("response-content-disposition=attachment");
            if meant_for_view {
                log::warn(&format!("tải tệp ({kind:?}) từ URL XEM TRƯỚC (không phải nút Tải về): {} — có thể khung xem trước nạp thẳng URL kho", redact_url(&url)));
            }
            let owner = HWND(owner_raw as *mut _);
            match dialogs::save_as(Some(owner), path) {
                Some(chosen) => {
                    log::info(&format!("tải tệp ({kind:?}): {} → đã chọn nơi lưu", redact_url(&url)));
                    *path = chosen;
                    true
                }
                None => {
                    log::info(&format!("tải tệp ({kind:?}): {} → người dùng huỷ hộp Lưu", redact_url(&url)));
                    false
                }
            }
        })
        .with_download_completed_handler(move |url, path, ok| {
            log::info(&format!("tải tệp xong ({kind:?}): {} → {}", redact_url(&url), if ok { "thành công" } else { "không thành công" }));
            let _ = done_proxy.send_event(UserEvent::Downloaded(path, ok));
        })
        .build_as_child(window)
        .map_err(|error| format!("không tạo được WebView của trang từ xa: {error}"))?;
    if kind == Remote::Meeting {
        attach_fullscreen(&webview, proxy.clone());
    }
    attach_bridge(&webview, base, kind, proxy);
    attach_permissions(&webview, base);
    attach_diagnostics(&webview, kind);
    Ok(webview)
}

fn navigation_label(decision: &Navigation) -> &'static str {
    match decision {
        Navigation::Allow => "cho phép",
        Navigation::Popup(_) => "cửa sổ xem trong app",
        Navigation::External(_) => "trình duyệt",
        Navigation::SessionExpired => "phiên hết hạn",
        Navigation::Meeting(_) => "cửa sổ họp riêng",
        Navigation::Block => "chặn",
    }
}

/// Nhật ký chẩn đoán xem/tải tệp (mục 5d, `%LOCALAPPDATA%\SVN ERP Assistant\assistant.log`): khung con (`iframe` của hộp xem trước) điều
/// hướng tới đâu và có nạp được không (mã lỗi WebView2), và phản hồi của kho tệp (URL ký) cho mọi yêu cầu KHÔNG phải ảnh: mã HTTP, loại
/// nội dung, `Content-Disposition`, có `X-Frame-Options`, có CORS. Không ghi truy vấn của URL (chữ ký) và không ghi nội dung.
fn attach_diagnostics(webview: &WebView, kind: Remote) {
    let core: ICoreWebView2 = webview.webview();
    let starting = NavigationStartingEventHandler::create(Box::new(move |_, args: Option<ICoreWebView2NavigationStartingEventArgs>| {
        let Some(args) = args else { return Ok(()) };
        let mut uri = PWSTR::null();
        unsafe { args.Uri(&mut uri)? };
        let uri = take_pwstr(uri);
        if uri != "about:blank" && !uri.is_empty() {
            log::info(&format!("khung con ({kind:?}) mở {}", redact_url(&uri)));
        }
        Ok(())
    }));
    let completed = NavigationCompletedEventHandler::create(Box::new(move |_, args: Option<ICoreWebView2NavigationCompletedEventArgs>| {
        let Some(args) = args else { return Ok(()) };
        let mut ok = windows::core::BOOL::default();
        unsafe { args.IsSuccess(&mut ok)? };
        if !ok.as_bool() {
            let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
            unsafe { args.WebErrorStatus(&mut status)? };
            log::warn(&format!("khung con ({kind:?}) KHÔNG nạp được (mã lỗi WebView2 {})", status.0));
        }
        Ok(())
    }));
    let mut token = 0i64;
    unsafe {
        if let Err(error) = core.add_FrameNavigationStarting(&starting, &mut token) {
            log::warn(&format!("không gắn được nhật ký khung con: {error}"));
        }
        let _ = core.add_FrameNavigationCompleted(&completed, &mut token);
    }
    let Ok(core2) = core.cast::<ICoreWebView2_2>() else { return };
    let responses = WebResourceResponseReceivedEventHandler::create(Box::new(move |_, args: Option<ICoreWebView2WebResourceResponseReceivedEventArgs>| {
        let Some(args) = args else { return Ok(()) };
        let mut uri = PWSTR::null();
        unsafe { args.Request()?.Uri(&mut uri)? };
        let uri = take_pwstr(uri);
        if !is_signed_file_url(&uri) {
            return Ok(());
        }
        let response = unsafe { args.Response()? };
        let mut status = 0i32;
        unsafe { response.StatusCode(&mut status)? };
        let headers = unsafe { response.Headers()? };
        let content_type = header(&headers, "Content-Type");
        // Ảnh (ô xem nhanh trong tin) thành công thì không ghi, đỡ dày nhật ký.
        if (200..300).contains(&status) && content_type.to_ascii_lowercase().starts_with("image/") {
            return Ok(());
        }
        let disposition = header(&headers, "Content-Disposition");
        let disposition = disposition.split(';').next().unwrap_or("").trim().to_owned();
        let frame_options = header(&headers, "X-Frame-Options");
        let cors = !header(&headers, "Access-Control-Allow-Origin").is_empty();
        log::info(&format!(
            "kho tệp trả ({kind:?}) {} HTTP {status}, loại '{}', disposition '{}', x-frame-options '{}', cors {}",
            redact_url(&uri),
            content_type.chars().take(60).collect::<String>(),
            disposition.chars().take(20).collect::<String>(),
            frame_options.chars().take(20).collect::<String>(),
            if cors { "có" } else { "không" },
        ));
        Ok(())
    }));
    if let Err(error) = unsafe { core2.add_WebResourceResponseReceived(&responses, &mut token) } {
        log::warn(&format!("không gắn được nhật ký phản hồi kho tệp: {error}"));
    }
}

fn header(headers: &ICoreWebView2HttpResponseHeaders, name: &str) -> String {
    let name = HSTRING::from(name);
    let mut present = windows::core::BOOL::default();
    if unsafe { headers.Contains(&name, &mut present) }.is_err() || !present.as_bool() {
        return String::new();
    }
    let mut value = PWSTR::null();
    if unsafe { headers.GetHeader(&name, &mut value) }.is_err() {
        return String::new();
    }
    take_pwstr(value)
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
/// sẵn có của wry (không đặt lại ở đây). Tự phát âm thanh (chuông, tiếng người kia) không đi qua đây mà do cờ `--autoplay-policy` (`call::BROWSER_ARGS`).
/// Mỗi lần cấp/từ chối micro-camera đều ghi nhật ký (không ghi đường dẫn đầy đủ) để chẩn đoán "bắt máy mà không nói được".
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
        let device = kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE || kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA;
        let what = if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE { "micro" } else if kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA { "camera" } else { "quyền khác" };
        if !ours {
            unsafe { args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)? };
            log::warn(&format!("từ chối {what} (loại {}) cho trang ngoài ERP", kind.0));
        } else if device {
            unsafe { args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)? };
            log::info(&format!("cấp {what} cho trang ERP"));
        }
        Ok(())
    }));
    let mut token = 0i64;
    if let Err(error) = unsafe { core.add_PermissionRequested(&handler, &mut token) } {
        log::warn(&format!("không gắn được xử lý quyền thiết bị: {error}"));
    }
}

/// Trang họp bấm "Toàn màn hình" (Fullscreen API): WebView2 tự phóng phần tử ra kín KHUNG, còn cửa sổ thì app phải tự phủ kín màn hình.
/// Báo về vòng sự kiện để cửa sổ họp vào/thoát chế độ toàn màn hình (Esc trong trang cũng đi qua đây).
fn attach_fullscreen(webview: &WebView, proxy: EventLoopProxy<UserEvent>) {
    let core: ICoreWebView2 = webview.webview();
    let handler = ContainsFullScreenElementChangedEventHandler::create(Box::new(move |sender: Option<ICoreWebView2>, _| {
        let Some(sender) = sender else { return Ok(()) };
        let mut full = windows::core::BOOL::default();
        unsafe { sender.ContainsFullScreenElement(&mut full)? };
        let _ = proxy.send_event(UserEvent::MeetingFullscreen(full.as_bool()));
        Ok(())
    }));
    let mut token = 0i64;
    if let Err(error) = unsafe { core.add_ContainsFullScreenElementChanged(&handler, &mut token) } {
        log::warn(&format!("không gắn được xử lý toàn màn hình của trang họp: {error}"));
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

/// Bảo trang (chat) nối lại realtime ngay: máy vừa thức dậy / đổi mạng (`call::WAKE_REALTIME_JS`), kèm tin `{type:'wake'}` cho trang bản mới.
/// Người gọi đã kiểm `call::may_wake` (không bao giờ khi đang đổ chuông/đang gọi).
pub fn wake_realtime(webview: &WebView, reason: erp_assistant::call::WakeReason) {
    post_json(webview, &erp_assistant::call::wake_message(reason));
    if let Err(error) = webview.evaluate_script(erp_assistant::call::WAKE_REALTIME_JS) {
        log::warn(&format!("không chạy được script nối lại realtime của trang chat: {error}"));
    }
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
