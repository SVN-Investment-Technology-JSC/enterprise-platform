//! Khung trợ lý: một cửa sổ không viền (có bóng của DWM, bo góc trên Windows 11), không có ô trên thanh tác vụ, kéo đổi cỡ từ mọi
//! cạnh. Bên trong là hai WebView con: trang nội bộ (thanh tab + Thông báo + Cài đặt) và trang chat từ xa (tạo khi cần). Trạng thái
//! thu/mở, tab, bố cục: `erp_assistant::panel` (có test); cỡ/chỗ: `erp_assistant::geometry` (có test).

use std::path::Path;
use std::time::{Duration, Instant};

use erp_assistant::chat::{open_message, visibility_message, ChatTarget};
use erp_assistant::geometry::{scaled, Rect};
use erp_assistant::log;
use erp_assistant::panel::{layout, ChatView, Panel};
use tao::dpi::{LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event_loop::{EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Window, WindowBuilder, WindowId};
use windows::Win32::Foundation::HWND;
use wry::{WebContext, WebView};

use super::{webview, winsys, Remote, UserEvent};

/// Chờ trang chat báo sẵn sàng tối đa chừng này sau khi giao địa chỉ; quá thì hiện thẻ "không tải được".
const CHAT_LOAD_TIMEOUT: Duration = Duration::from_secs(25);

pub struct PanelWindow {
    window: Window,
    internal: WebView,
    chat: Option<WebView>,
    /// Trang xử lý hồ sơ (giai đoạn 2), tạo khi mở hồ sơ lần đầu.
    case: Option<WebView>,
    case_ready: bool,
    pub case_deadline: Option<Instant>,
    /// Trang chat đã chạy (báo `ready`/`unread`) kể từ lần giao địa chỉ gần nhất.
    chat_ready: bool,
    /// Đoạn cần mở khi trang chat sẵn sàng.
    pending_open: Option<ChatTarget>,
    pub chat_deadline: Option<Instant>,
    base: String,
    proxy: EventLoopProxy<UserEvent>,
    // WebContext phải sống lâu hơn các WebView.
    context: WebContext,
}

impl PanelWindow {
    pub fn create(target: &EventLoopWindowTarget<UserEvent>, proxy: EventLoopProxy<UserEvent>, base: &str, data_dir: &Path) -> Result<PanelWindow, String> {
        let window = WindowBuilder::new()
            .with_title("SVN ERP")
            .with_decorations(false)
            .with_undecorated_shadow(true)
            .with_resizable(true)
            .with_visible(false)
            .with_skip_taskbar(true)
            .with_inner_size(LogicalSize::new(420.0, 640.0))
            .with_min_inner_size(LogicalSize::new(360.0, 480.0))
            .build(target)
            .map_err(|error| format!("không tạo được khung: {error}"))?;
        winsys::round_corners(HWND(window.hwnd() as *mut _));
        let mut context = WebContext::new(Some(data_dir.join("webview")));
        let size = window.inner_size();
        let rect = layout((size.width as i32, size.height as i32), window.scale_factor(), top_inset(window.scale_factor()), false).internal;
        let internal = webview::internal(&window, &mut context, rect, proxy.clone())?;
        Ok(PanelWindow { window, internal, chat: None, case: None, case_ready: false, case_deadline: None, chat_ready: false, pending_open: None, chat_deadline: None, base: base.to_owned(), proxy, context })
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

    pub fn has_chat(&self) -> bool {
        self.chat.is_some()
    }

    pub fn chat_ready(&self) -> bool {
        self.chat_ready
    }

    /// Cỡ vùng khách hiện tại (vật lý).
    pub fn size(&self) -> (i32, i32) {
        let size = self.window.inner_size();
        (size.width as i32, size.height as i32)
    }

    pub fn rect(&self) -> Rect {
        let position = self.window.outer_position().unwrap_or_default();
        let (w, h) = self.size();
        Rect::new(position.x, position.y, w, h)
    }

    /// Đặt chỗ và cỡ (vật lý).
    pub fn place(&self, rect: Rect) {
        self.window.set_inner_size(PhysicalSize::new(rect.w.max(1) as u32, rect.h.max(1) as u32));
        self.window.set_outer_position(PhysicalPosition::new(rect.x, rect.y));
    }

    /// Sổ khung. Chưa ghim: nổi trên cùng như một khung bật ra (bấm ra ngoài là thu); đã ghim: cửa sổ thường.
    pub fn show(&self, pinned: bool) {
        self.window.set_always_on_top(!pinned);
        self.window.set_visible(true);
        self.window.set_minimized(false);
        self.window.set_focus();
        webview::set_hidden(&self.internal, false);
        if let Some(case) = &self.case {
            webview::set_hidden(case, false);
        }
        if let Some(chat) = &self.chat {
            webview::set_hidden(chat, false);
            webview::post_json(chat, &visibility_message(true));
        }
    }

    pub fn hide(&self) {
        self.window.set_visible(false);
        webview::set_hidden(&self.internal, true);
        if let Some(case) = &self.case {
            webview::set_hidden(case, true);
        }
        if let Some(chat) = &self.chat {
            webview::post_json(chat, &visibility_message(false));
            webview::set_hidden(chat, true);
        }
    }

    /// Đặt lại vùng của các WebView theo cỡ khung và việc trang từ xa nào (chat / hồ sơ) đang chiếm phần thân.
    pub fn relayout(&self, panel: &Panel, chat: &ChatView) {
        let chat_shown = panel.chat_shown(chat) && self.chat.is_some();
        let case_shown = panel.case_shown(self.case_ready) && self.case.is_some();
        let scale = self.window.scale_factor();
        let l = layout(self.size(), scale, top_inset(scale), chat_shown || case_shown);
        let _ = self.internal.set_bounds(webview::bounds(l.internal));
        for (view, shown) in [(&self.chat, chat_shown), (&self.case, case_shown)] {
            let Some(view) = view else { continue };
            match l.chat.filter(|_| shown) {
                Some(rect) => {
                    let _ = view.set_bounds(webview::bounds(rect));
                    let _ = view.set_visible(true);
                }
                None => {
                    let _ = view.set_visible(false);
                }
            }
        }
    }

    /// Tạo WebView trang xử lý hồ sơ (lần đầu). `false` nếu không tạo được.
    pub fn ensure_case(&mut self) -> bool {
        if self.case.is_some() {
            return true;
        }
        let size = self.size();
        let scale = self.window.scale_factor();
        let rect = layout(size, scale, top_inset(scale), true).chat.unwrap_or(Rect::new(0, 0, size.0, size.1));
        let owner = self.hwnd();
        match webview::remote(&self.window, owner, &mut self.context, rect, &self.base, Remote::Case, self.proxy.clone()) {
            Ok(view) => {
                self.case = Some(view);
                true
            }
            Err(error) => {
                log::warn(&format!("không tạo được WebView trang hồ sơ: {error}"));
                false
            }
        }
    }

    /// Giao địa chỉ đổi phiên cho trang hồ sơ (chứa mã dùng một lần: không ghi nhật ký).
    pub fn case_load(&mut self, url: &str) {
        if let Some(view) = &self.case {
            self.case_ready = false;
            self.case_deadline = Some(Instant::now() + CHAT_LOAD_TIMEOUT);
            if let Err(error) = view.load_url(url) {
                log::warn(&format!("không mở được trang hồ sơ: {error}"));
            }
        }
    }

    pub fn mark_case_ready(&mut self) {
        self.case_ready = true;
        self.case_deadline = None;
    }

    pub fn case_ready(&self) -> bool {
        self.case_ready
    }

    /// Đóng trang hồ sơ: về trang trống (giải phóng bộ nhớ của trang), ẩn.
    pub fn close_case(&mut self) {
        self.case_ready = false;
        self.case_deadline = None;
        if let Some(view) = &self.case {
            let _ = view.set_visible(false);
            let _ = view.load_url("about:blank");
        }
    }

    pub fn case_webview(&self) -> Option<&WebView> {
        self.case.as_ref()
    }

    /// Đưa focus bàn phím vào trang đang hiện (sau khi sổ khung/đổi tab).
    pub fn focus_content(&self, panel: &Panel, chat: &ChatView) {
        let target = if panel.chat_shown(chat) {
            self.chat.as_ref()
        } else if panel.case_shown(self.case_ready) {
            self.case.as_ref()
        } else {
            Some(&self.internal)
        };
        if let Some(view) = target {
            let _ = view.focus();
        }
    }

    /// Tạo WebView chat (lần đầu). `true` nếu vừa tạo.
    pub fn ensure_chat(&mut self) -> bool {
        if self.chat.is_some() {
            return false;
        }
        let size = self.size();
        let scale = self.window.scale_factor();
        let rect = layout(size, scale, top_inset(scale), true).chat.unwrap_or(Rect::new(0, 0, size.0, size.1));
        let owner = self.hwnd();
        match webview::remote(&self.window, owner, &mut self.context, rect, &self.base, Remote::Chat, self.proxy.clone()) {
            Ok(view) => {
                if !self.window.is_visible() {
                    webview::set_hidden(&view, true);
                }
                self.chat = Some(view);
                true
            }
            Err(error) => {
                log::warn(&format!("không tạo được WebView chat: {error}"));
                false
            }
        }
    }

    /// Giao địa chỉ đổi phiên (mục 5b) cho WebView chat. Địa chỉ chứa mã dùng một lần: không ghi nhật ký.
    pub fn chat_load(&mut self, url: &str) {
        if let Some(chat) = &self.chat {
            self.chat_ready = false;
            self.chat_deadline = Some(Instant::now() + CHAT_LOAD_TIMEOUT);
            if let Err(error) = chat.load_url(url) {
                log::warn(&format!("không mở được trang chat: {error}"));
            }
        }
    }

    /// Tài khoản bị gỡ/đổi: xoá cookie phiên web, về trang trống.
    pub fn chat_reset(&mut self) {
        self.chat_ready = false;
        self.chat_deadline = None;
        self.pending_open = None;
        if let Some(chat) = &self.chat {
            let _ = chat.clear_all_browsing_data();
            let _ = chat.load_url("about:blank");
        }
        self.close_case();
    }

    /// Trang chat báo sẵn sàng/đã đăng nhập: gửi đoạn đang chờ mở.
    pub fn mark_chat_ready(&mut self) {
        self.chat_ready = true;
        self.chat_deadline = None;
        if let (Some(chat), Some(target)) = (&self.chat, self.pending_open.take()) {
            webview::post_json(chat, &open_message(&target));
        }
        if let Some(chat) = &self.chat {
            webview::post_json(chat, &visibility_message(self.window.is_visible()));
        }
    }

    pub fn mark_chat_loading(&mut self) {
        self.chat_ready = false;
    }

    /// Mở tab/đoạn chat: gửi ngay nếu trang đã sẵn sàng, không thì chờ.
    pub fn open_chat(&mut self, target: ChatTarget) {
        match (&self.chat, self.chat_ready) {
            (Some(chat), true) => webview::post_json(chat, &open_message(&target)),
            _ => self.pending_open = Some(target),
        }
    }

    pub fn chat_webview(&self) -> Option<&WebView> {
        self.chat.as_ref()
    }

    pub fn push(&self, json: &str) {
        webview::push_state(&self.internal, json);
    }

    pub fn set_pinned(&self, pinned: bool) {
        self.window.set_always_on_top(!pinned);
    }

    pub fn drag(&self) {
        let _ = self.window.drag_window();
    }
}

/// Dải trên cùng chừa cho viền kéo đổi cỡ phía trên (tao bắt `WM_NCHITTEST` ở đó; các cạnh khác nằm ngoài vùng khách).
pub fn top_inset(scale: f64) -> i32 {
    scaled(5.0, scale)
}
