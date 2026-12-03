//! Cửa sổ danh sách thông báo: trang HTML nhúng chạy trong WebView2, chỉ tồn tại khi đang mở (đóng là huỷ hẳn để không tốn RAM).

use std::path::Path;

use erp_assistant::ipc::parse_ui_command;
use tao::dpi::LogicalSize;
use tao::event_loop::{EventLoopProxy, EventLoopWindowTarget};
use tao::window::{Window, WindowBuilder, WindowId};
use wry::{WebContext, WebView, WebViewBuilder};

use super::UserEvent;

const HTML: &str = include_str!("../../ui/index.html");

pub struct ListWindow {
    window: Window,
    webview: WebView,
    // WebContext phải sống lâu hơn WebView.
    _context: WebContext,
}

impl ListWindow {
    pub fn open(target: &EventLoopWindowTarget<UserEvent>, proxy: EventLoopProxy<UserEvent>, data_dir: &Path) -> Result<ListWindow, String> {
        let window = WindowBuilder::new()
            .with_title("Thông báo SVN ERP")
            .with_inner_size(LogicalSize::new(440.0, 640.0))
            .with_min_inner_size(LogicalSize::new(360.0, 420.0))
            .build(target)
            .map_err(|error| format!("không tạo được cửa sổ: {error}"))?;
        let mut context = WebContext::new(Some(data_dir.join("webview")));
        let webview = WebViewBuilder::new_with_web_context(&mut context)
            .with_html(HTML)
            .with_navigation_handler(|url| !(url.starts_with("http://") || url.starts_with("https://")))
            .with_ipc_handler(move |request| {
                if let Some(command) = parse_ui_command(request.body()) {
                    let _ = proxy.send_event(UserEvent::Ui(command));
                }
            })
            .build(&window)
            .map_err(|error| format!("không mở được WebView2: {error}"))?;
        Ok(ListWindow { window, webview, _context: context })
    }

    pub fn id(&self) -> WindowId {
        self.window.id()
    }

    pub fn focus(&self) {
        self.window.set_minimized(false);
        self.window.set_focus();
    }

    /// Đẩy trạng thái mới (JSON) cho trang.
    pub fn push(&self, snapshot_json: &str) {
        let script = format!("window.assistant && window.assistant.update({snapshot_json});");
        let _ = self.webview.evaluate_script(&script);
    }
}
