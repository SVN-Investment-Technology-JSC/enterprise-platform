//! Cửa sổ tách riêng của một khu (Thông báo, Chat nội bộ, Công việc, Trợ lý AI), mục 5l. Mỗi cửa sổ là một cửa sổ Windows thường (có ô
//! trên thanh tác vụ, kéo đổi cỡ, phóng to), không viền hệ thống: thanh tiêu đề do trang nội bộ vẽ (chế độ `Pane`). Khu Thông báo: trang
//! nội bộ phủ cả cửa sổ (tiêu đề + danh sách); khu chat: thanh tiêu đề + trang `/desktop/chat?tab=…` (từ xa, dùng chung hồ sơ đăng nhập
//! WebView với khung nên không xin phiên riêng). Quyết định bố trí/chỗ/cỡ: `erp_assistant::detach` (có test). Module riêng để không
//! đụng logic của khung (`panel.rs`, `tray.rs`) ngoài vài điểm nối.

use std::time::{Duration, Instant};

use erp_assistant::chat::{chat_path, open_message, visibility_message, ChatTarget};
use erp_assistant::detach::PANE_MIN;
use erp_assistant::geometry::{scaled, Rect};
use erp_assistant::log;
use erp_assistant::model::link_url;
use erp_assistant::panel::{Tab, TAB_BAR_LOGICAL};
use tao::dpi::{LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event_loop::{EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Window, WindowBuilder, WindowId};
use windows::Win32::Foundation::HWND;
use wry::{WebContext, WebView};

use super::panel::top_inset;
use super::webview::{self, InternalMode};
use super::{winsys, Remote, UserEvent};

/// Chờ trang chat của cửa sổ tách báo sẵn sàng tối đa chừng này (quá thì ghi nhật ký; trang tự hiện lỗi + "Thử lại").
const LOAD_TIMEOUT: Duration = Duration::from_secs(25);

pub fn title_of(tab: Tab) -> &'static str {
    match tab {
        Tab::Notification => "Thông báo",
        Tab::Internal => "Chat nội bộ",
        Tab::Work => "Trao đổi công việc",
        Tab::Assistant => "Trợ lý AI",
    }
}

pub struct PaneWindow {
    pub tab: Tab,
    window: Window,
    /// Trang nội bộ (thanh tiêu đề; với khu Thông báo là cả cửa sổ).
    chrome: WebView,
    /// Trang chat từ xa (khu chat), tạo cùng cửa sổ.
    content: Option<WebView>,
    content_ready: bool,
    /// Đoạn cần mở khi trang chat sẵn sàng.
    pending: Option<ChatTarget>,
    /// Trang chat báo hết phiên: chờ khung đăng nhập lại (chung cookie) rồi nạp lại.
    pub needs_reload: bool,
    pub deadline: Option<Instant>,
    /// "Luôn nằm trên" do người dùng bật (nút ghim hoặc menu chuột phải của thanh tiêu đề).
    pinned: std::cell::Cell<bool>,
    base: String,
}

impl PaneWindow {
    pub fn create(
        target: &EventLoopWindowTarget<UserEvent>,
        context: &mut WebContext,
        proxy: EventLoopProxy<UserEvent>,
        base: &str,
        tab: Tab,
        rect: Rect,
    ) -> Result<PaneWindow, String> {
        let window = WindowBuilder::new()
            .with_title(format!("{} · SVN ERP", title_of(tab)))
            .with_decorations(false)
            .with_undecorated_shadow(true)
            .with_resizable(true)
            .with_visible(false)
            .with_min_inner_size(LogicalSize::new(PANE_MIN.0, PANE_MIN.1))
            .build(target)
            .map_err(|error| format!("không tạo được cửa sổ tách: {error}"))?;
        winsys::round_corners(HWND(window.hwnd() as *mut _));
        // Nền trùng trang nội bộ: lộ ra một thoáng khi đổi cỡ thì không nháy trắng/đen.
        window.set_background_color(Some((0xf6, 0xf7, 0xf9, 255)));
        window.set_inner_size(PhysicalSize::new(rect.w.max(1) as u32, rect.h.max(1) as u32));
        window.set_outer_position(PhysicalPosition::new(rect.x, rect.y));
        let (chrome_rect, body_rect) = regions(&window, tab);
        let chrome = webview::internal(&window, context, chrome_rect, proxy.clone(), InternalMode::Pane(tab))?;
        let content = match (tab.chat(), body_rect) {
            (Some(_), Some(body)) => {
                let owner = HWND(window.hwnd() as *mut _);
                Some(webview::remote(&window, owner, context, body, base, Remote::Pane(tab), proxy)?)
            }
            _ => None,
        };
        Ok(PaneWindow { tab, window, chrome, content, content_ready: false, pending: None, needs_reload: false, deadline: None, pinned: std::cell::Cell::new(false), base: base.to_owned() })
    }

    pub fn id(&self) -> WindowId {
        self.window.id()
    }

    pub fn hwnd(&self) -> HWND {
        HWND(self.window.hwnd() as *mut _)
    }

    pub fn is_visible(&self) -> bool {
        self.window.is_visible()
    }

    pub fn has_content(&self) -> bool {
        self.content.is_some()
    }

    pub fn content(&self) -> Option<&WebView> {
        self.content.as_ref()
    }

    /// Chỗ + cỡ ngoài của cửa sổ (vật lý), để nhớ.
    pub fn rect(&self) -> Rect {
        let position = self.window.outer_position().unwrap_or_default();
        let size = self.window.inner_size();
        Rect::new(position.x, position.y, size.width as i32, size.height as i32)
    }

    pub fn is_maximized(&self) -> bool {
        self.window.is_maximized()
    }

    /// Đặt lại vùng của trang nội bộ và trang chat theo cỡ cửa sổ.
    pub fn relayout(&self) {
        let (chrome, body) = regions(&self.window, self.tab);
        let _ = self.chrome.set_bounds(webview::bounds(chrome));
        if let (Some(view), Some(body)) = (&self.content, body) {
            let _ = view.set_bounds(webview::bounds(body));
        }
    }

    pub fn show(&mut self) {
        self.window.set_visible(true);
        self.window.set_minimized(false);
        self.window.set_focus();
        webview::set_hidden(&self.chrome, false);
        if let Some(view) = &self.content {
            webview::set_hidden(view, false);
            let _ = view.set_visible(true);
            if self.content_ready {
                webview::post_json(view, &visibility_message(true));
            }
        }
    }

    pub fn hide(&self) {
        if let Some(view) = &self.content {
            if self.content_ready {
                webview::post_json(view, &visibility_message(false));
            }
            webview::set_hidden(view, true);
        }
        webview::set_hidden(&self.chrome, true);
        self.window.set_visible(false);
    }

    /// Nạp trang chat của khu (đi thẳng tới địa chỉ: cookie phiên dùng chung với khung). Trang chưa đăng nhập thì báo `session-expired`.
    pub fn load(&mut self, target: Option<ChatTarget>) {
        let Some(view) = &self.content else { return };
        let Some(chat_tab) = self.tab.chat() else { return };
        let target = target.unwrap_or_else(|| ChatTarget::tab(chat_tab));
        let Some(url) = link_url(&self.base, &chat_path(&target)) else { return };
        self.content_ready = false;
        self.needs_reload = false;
        self.pending = None;
        self.deadline = Some(Instant::now() + LOAD_TIMEOUT);
        if let Err(error) = view.load_url(&url) {
            log::warn(&format!("không mở được trang chat của cửa sổ tách: {error}"));
        }
    }

    /// Trang chat báo sẵn sàng (`ready`/`unread`): gửi đoạn đang chờ mở và trạng thái hiện/ẩn.
    pub fn mark_ready(&mut self) {
        if self.content_ready {
            return;
        }
        self.content_ready = true;
        self.deadline = None;
        if let Some(view) = &self.content {
            if let Some(target) = self.pending.take() {
                webview::post_json(view, &open_message(&target));
            }
            webview::post_json(view, &visibility_message(self.window.is_visible()));
        }
    }

    pub fn is_ready(&self) -> bool {
        self.content_ready
    }

    /// Mở một đoạn chat trong cửa sổ này (toast, dòng thông báo): gửi ngay nếu trang đã sẵn sàng, không thì nạp/chờ.
    pub fn open(&mut self, target: ChatTarget) {
        match (&self.content, self.content_ready) {
            (Some(view), true) => webview::post_json(view, &open_message(&target)),
            (Some(_), false) if self.deadline.is_none() => self.load(Some(target)),
            (Some(_), false) => self.pending = Some(target),
            (None, _) => {}
        }
    }

    /// Tài khoản đổi/gỡ: bỏ trang của tài khoản cũ; nạp lại khi khung đăng nhập xong.
    pub fn reset(&mut self) {
        self.content_ready = false;
        self.deadline = None;
        self.pending = None;
        if let Some(view) = &self.content {
            let _ = view.load_url("about:blank");
            self.needs_reload = true;
        }
    }

    pub fn push(&self, json: &str) {
        webview::push_state(&self.chrome, json);
    }

    pub fn drag(&self) {
        let _ = self.window.drag_window();
    }

    pub fn minimize(&self) {
        self.window.set_minimized(true);
    }

    pub fn toggle_maximized(&self) {
        self.window.set_maximized(!self.window.is_maximized());
    }

    pub fn set_pinned(&self, pinned: bool) {
        self.pinned.set(pinned);
        self.window.set_always_on_top(pinned);
    }

    pub fn is_pinned(&self) -> bool {
        self.pinned.get()
    }

    /// Đưa cửa sổ lên và chọn nó (không đổi trạng thái thu nhỏ/hiện).
    pub fn focus_window(&self) {
        if self.window.is_visible() {
            self.window.set_focus();
        }
    }

    pub fn focus_content(&self) {
        let view = self.content.as_ref().unwrap_or(&self.chrome);
        let _ = view.focus();
    }
}

/// Vùng thanh tiêu đề (trang nội bộ) và vùng trang chat. Khu Thông báo: trang nội bộ phủ cả cửa sổ, không có trang chat.
fn regions(window: &Window, tab: Tab) -> (Rect, Option<Rect>) {
    let size = window.inner_size();
    let (w, h) = (size.width.max(1) as i32, size.height.max(1) as i32);
    let scale = window.scale_factor();
    let top = top_inset(scale).min(h - 1);
    if tab.chat().is_none() {
        return (Rect::new(0, top, w, h - top), None);
    }
    let bar = scaled(TAB_BAR_LOGICAL, scale).min(h - top);
    (Rect::new(0, top, w, bar), Some(Rect::new(0, top + bar, w, (h - top - bar).max(1))))
}
