//! Cửa sổ họp riêng của trợ lý (mục 5n): một cửa sổ Windows thường (có ô trên thanh tác vụ, kéo đổi cỡ, phóng to), không viền hệ thống,
//! thanh tiêu đề do trang nội bộ vẽ (chế độ `Meeting`: tên + Luôn nằm trên + Thu nhỏ / Phóng to / Đóng, như cửa sổ công việc ở `workwin.rs`)
//! và phần thân là trang `/meet/<mã>` của web, nạp bằng CÙNG hồ sơ WebView2 (cùng cookie đăng nhập, cùng quyền micro/camera) với khung chat.
//! Quyết định (mã, mở/đưa lên/thay, hỏi xác nhận khi đóng): `erp_assistant::meeting` (có test). Tối đa MỘT cửa sổ họp.

use erp_assistant::geometry::{scaled, Rect};
use erp_assistant::log;
use erp_assistant::meeting::{self, BUSY_PROBE_JS};
use erp_assistant::panel::TAB_BAR_LOGICAL;
use erp_assistant::winctl::{mode_change, zoom_action, ModeChange, WindowMode, ZoomAction};
use tao::dpi::{LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event_loop::{EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Fullscreen, Window, WindowBuilder, WindowId};
use windows::Win32::Foundation::HWND;
use wry::{WebContext, WebView};

use super::panel::top_inset;
use super::webview::{self, InternalMode};
use super::{winsys, Remote, UserEvent};

pub struct MeetingWindow {
    window: Window,
    /// Thanh tiêu đề (trang nội bộ).
    chrome: WebView,
    /// Trang họp `/meet/<mã>` từ xa.
    content: WebView,
    /// Mã chuẩn của cuộc họp đang nạp.
    pub code: String,
    /// Trang họp báo hết phiên: chờ khung đăng nhập lại (chung cookie) rồi nạp lại.
    pub needs_reload: bool,
    pinned: std::cell::Cell<bool>,
    seen_mode: std::cell::Cell<WindowMode>,
    /// Trang họp đang toàn màn hình: cửa sổ phủ kín màn hình, ẩn thanh tiêu đề.
    fullscreen: std::cell::Cell<bool>,
    base: String,
}

impl MeetingWindow {
    pub fn create(
        target: &EventLoopWindowTarget<UserEvent>,
        context: &mut WebContext,
        proxy: EventLoopProxy<UserEvent>,
        base: &str,
        code: &str,
        rect: Rect,
    ) -> Result<MeetingWindow, String> {
        let window = WindowBuilder::new()
            .with_title("Cuộc họp · SVN ERP")
            .with_decorations(false)
            .with_undecorated_shadow(true)
            .with_resizable(true)
            .with_visible(false)
            .with_window_icon(super::tray::window_icon())
            .with_min_inner_size(LogicalSize::new(erp_assistant::layout::MEETING_MIN.0, erp_assistant::layout::MEETING_MIN.1))
            .build(target)
            .map_err(|error| format!("không tạo được cửa sổ họp: {error}"))?;
        winsys::round_corners(HWND(window.hwnd() as *mut _));
        window.set_background_color(Some((0xf6, 0xf7, 0xf9, 255)));
        window.set_inner_size(PhysicalSize::new(rect.w.max(1) as u32, rect.h.max(1) as u32));
        window.set_outer_position(PhysicalPosition::new(rect.x, rect.y));
        let (chrome_rect, body_rect) = regions(&window);
        let chrome = webview::internal(&window, context, chrome_rect, proxy.clone(), InternalMode::Meeting)?;
        let owner = HWND(window.hwnd() as *mut _);
        let content = webview::remote(&window, owner, context, body_rect, base, Remote::Meeting, proxy)?;
        Ok(MeetingWindow {
            window,
            chrome,
            content,
            code: code.to_owned(),
            needs_reload: false,
            pinned: std::cell::Cell::new(false),
            seen_mode: std::cell::Cell::new(WindowMode::Normal),
            fullscreen: std::cell::Cell::new(false),
            base: base.to_owned(),
        })
    }

    pub fn id(&self) -> WindowId {
        self.window.id()
    }

    pub fn hwnd(&self) -> HWND {
        HWND(self.window.hwnd() as *mut _)
    }

    /// Chỗ + cỡ ngoài của cửa sổ (vật lý), để nhớ.
    pub fn rect(&self) -> Rect {
        let position = self.window.outer_position().unwrap_or_default();
        let size = self.window.inner_size();
        Rect::new(position.x, position.y, size.width as i32, size.height as i32)
    }

    pub fn mode(&self) -> WindowMode {
        WindowMode::of(self.window.is_minimized(), self.window.is_maximized())
    }

    /// Trạng thái cửa sổ đã đổi kể từ lần hỏi trước chưa (thu nhỏ, phóng to, khôi phục, kể cả do thanh tác vụ / Win+↑).
    pub fn mode_changed(&self) -> Option<ModeChange> {
        let now = self.mode();
        mode_change(self.seen_mode.replace(now), now)
    }

    pub fn maximize(&self) {
        self.window.set_maximized(true);
    }

    /// Đặt lại vùng của thanh tiêu đề và trang họp theo cỡ cửa sổ.
    pub fn relayout(&self) {
        if self.window.is_minimized() {
            return;
        }
        if self.fullscreen.get() {
            let size = self.window.inner_size();
            let _ = self.chrome.set_visible(false);
            let _ = self.content.set_bounds(webview::bounds(Rect::new(0, 0, size.width.max(1) as i32, size.height.max(1) as i32)));
            return;
        }
        let (chrome, body) = regions(&self.window);
        let _ = self.chrome.set_visible(true);
        let _ = self.chrome.set_bounds(webview::bounds(chrome));
        let _ = self.content.set_bounds(webview::bounds(body));
    }

    /// Trang họp vào/thoát toàn màn hình: phủ kín màn hình đang chứa cửa sổ (không viền, ẩn thanh tiêu đề) hoặc về cỡ cũ.
    pub fn set_fullscreen(&self, on: bool) {
        if self.fullscreen.replace(on) == on {
            return;
        }
        self.window.set_fullscreen(on.then(|| Fullscreen::Borderless(None)));
        self.relayout();
        if on {
            self.window.set_focus();
        }
    }

    /// Hiện và đưa lên trước (bỏ thu nhỏ, lấy focus).
    pub fn show(&self) {
        self.window.set_visible(true);
        self.window.set_minimized(false);
        self.window.set_focus();
        webview::set_hidden(&self.chrome, false);
        webview::set_hidden(&self.content, false);
        let _ = self.content.set_visible(true);
    }

    /// Nạp trang họp của `code` (cùng cookie phiên với khung).
    pub fn load(&mut self, code: &str) {
        self.code = code.to_owned();
        self.needs_reload = false;
        let Some(url) = meeting::url(&self.base, code) else { return };
        if let Err(error) = self.content.load_url(&url) {
            log::warn(&meeting::log_line(&format!("không nạp được trang họp ({error})"), code));
        }
    }

    /// Nạp lại cuộc họp hiện tại (sau khi khung đăng nhập lại).
    pub fn reload(&mut self) {
        let code = self.code.clone();
        self.load(&code);
    }

    /// Hỏi trang "đang họp không?" (`meeting::BUSY_PROBE_JS`): trả lời đến sau qua `UserEvent::MeetingBusy { token, busy }`. Không gửi
    /// được lệnh thì trả lời ngay "không" để người dùng không bị kẹt.
    pub fn ask_busy(&self, proxy: &EventLoopProxy<UserEvent>, token: u64) {
        let reply = proxy.clone();
        let sent = self.content.evaluate_script_with_callback(BUSY_PROBE_JS, move |result| {
            let _ = reply.send_event(UserEvent::MeetingBusy { token, busy: meeting::parse_probe(&result) });
        });
        if let Err(error) = sent {
            log::warn(&meeting::log_line(&format!("không hỏi được trang họp ({error})"), &self.code));
            let _ = proxy.send_event(UserEvent::MeetingBusy { token, busy: meeting::Busy::Idle });
        }
    }

    /// Ẩn cửa sổ và đưa trang về trống để trang kịp rời họp êm (`pagehide`, đóng kết nối realtime/LiveKit); app huỷ hẳn sau `meeting::LINGER_MS`.
    pub fn hide_and_blank(&self) {
        self.window.set_visible(false);
        let _ = self.content.load_url("about:blank");
        webview::set_hidden(&self.content, true);
        webview::set_hidden(&self.chrome, true);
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

    pub fn toggle_maximized(&self) -> ZoomAction {
        let action = zoom_action(self.mode());
        match action {
            ZoomAction::Maximize => self.window.set_maximized(true),
            ZoomAction::Restore if self.window.is_minimized() => self.window.set_minimized(false),
            ZoomAction::Restore => self.window.set_maximized(false),
        }
        action
    }

    pub fn set_pinned(&self, pinned: bool) {
        self.pinned.set(pinned);
        self.window.set_always_on_top(pinned);
    }

    pub fn is_pinned(&self) -> bool {
        self.pinned.get()
    }

    pub fn focus_content(&self) {
        let _ = self.content.focus();
    }

    pub fn content(&self) -> &WebView {
        &self.content
    }
}

/// Vùng thanh tiêu đề (trang nội bộ) và vùng trang họp (phần còn lại).
fn regions(window: &Window) -> (Rect, Rect) {
    let size = window.inner_size();
    let (w, h) = (size.width.max(1) as i32, size.height.max(1) as i32);
    let scale = window.scale_factor();
    let top = if window.is_maximized() { 0 } else { top_inset(scale) }.min(h - 1);
    let bar = scaled(TAB_BAR_LOGICAL, scale).min(h - top);
    (Rect::new(0, top, w, bar), Rect::new(0, top + bar, w, (h - top - bar).max(1)))
}
