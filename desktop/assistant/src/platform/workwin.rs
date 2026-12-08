//! Cửa sổ công việc riêng của trợ lý (mục 5k): bấm "Xem chi tiết công việc" ở trang chat thì MỖI công việc mở trong một cửa sổ Windows thường
//! (có ô trên thanh tác vụ, kéo đổi cỡ, thu nhỏ/phóng to/đóng), không viền hệ thống, thanh tiêu đề do trang nội bộ vẽ (chế độ `Work`, cùng bộ
//! ba nút với cửa sổ họp) và phần thân là trang `/modules/workspace/desktop/cong-viec/<id>?embed=1` của web, nạp bằng CÙNG hồ sơ
//! WebView2 (cùng cookie đăng nhập) với khung chat. Quyết định (id, mở/đưa lên/thay cái cũ nhất, chỗ xếp chồng): `erp_assistant::workwin`
//! (có test). Nhiều cửa sổ cùng lúc (tối đa `workwin::MAX_WINDOWS`), mỗi công việc một cửa sổ.

use std::time::{Duration, Instant};

use erp_assistant::geometry::{scaled, Rect};
use erp_assistant::log;
use erp_assistant::panel::TAB_BAR_LOGICAL;
use erp_assistant::winctl::{mode_change, zoom_action, ModeChange, WindowMode, ZoomAction};
use erp_assistant::workwin;
use tao::dpi::{LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event_loop::{EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Window, WindowBuilder, WindowId};
use windows::Win32::Foundation::HWND;
use wry::{WebContext, WebView};

use super::panel::top_inset;
use super::webview::{self, InternalMode};
use super::{winsys, Remote, UserEvent};

/// Chờ trang chi tiết báo `ready` tối đa chừng này (quá thì chỉ ghi nhật ký; trang tự hiện lỗi + "Thử lại").
const LOAD_TIMEOUT: Duration = Duration::from_secs(25);

pub struct WorkWindow {
    /// Số hiệu cửa sổ (tăng dần): gắn vào `Remote::Work(n)` / `UserEvent::WorkUi(n, ..)` để biết tin của cửa sổ nào.
    pub serial: u32,
    /// Khoá cửa sổ = đường dẫn trang (đã kiểm) LÚC MỞ: chi tiết công việc từ chat, hoặc trang xử lý từ thông báo. Cùng khoá thì đưa lên, không mở
    /// trùng (khoá không đổi dù cửa sổ đã chuyển tiếp sang trang khác bằng `open-in-window`).
    pub key: String,
    /// Công việc đang hiện (id đã kiểm `workwin::valid_id`) nếu là trang chi tiết công việc; `None`: trang xử lý khác từ thông báo.
    pub work_item_id: Option<String>,
    /// Tiêu đề thanh tiêu đề của cửa sổ, theo TRANG ĐANG XEM (`workwin::titles`).
    pub titles: (&'static str, &'static str),
    /// Loại trang từ xa đang nạp (`Work`: chi tiết công việc, luật chat; `Page`: trang nhúng, luật trang xử lý). Đổi loại thì thân được tạo lại.
    pub kind: Remote,
    /// Trang đang xem + ngăn xếp "Quay lại" (`workwin::PageHistory`, tối đa `MAX_HISTORY` trang).
    history: workwin::PageHistory,
    /// Bậc xếp chồng lúc mở (0, 1, 2…): để nhớ chỗ "gốc" không kèm phần dịch (`workwin::uncascade`).
    pub slot: usize,
    window: Window,
    /// Thanh tiêu đề (trang nội bộ).
    chrome: WebView,
    /// Trang từ xa (chi tiết công việc, hoặc trang đã chuyển tiếp tới).
    content: WebView,
    /// Trang báo hết phiên: chờ khung đăng nhập lại (chung cookie) rồi nạp lại.
    pub needs_reload: bool,
    /// Đã nạp xong (trang báo `ready`) kể từ lần giao địa chỉ gần nhất, và hạn chờ `ready`.
    ready: bool,
    pub deadline: Option<Instant>,
    pinned: std::cell::Cell<bool>,
    seen_mode: std::cell::Cell<WindowMode>,
    /// Địa chỉ đầy đủ của trang ĐANG XEM (nạp lại sau hết phiên là nạp đúng trang này).
    url: String,
}

/// Hướng chuyển trang trong một cửa sổ.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Move {
    Forward,
    Back,
}

/// Loại trang từ xa của một đường dẫn: chi tiết công việc dùng luật chat, mọi trang khác dùng luật trang nhúng.
fn kind_of(serial: u32, path: &str) -> Remote {
    if workwin::work_id_of_path(path).is_some() {
        Remote::Work(serial)
    } else {
        Remote::Page(serial)
    }
}

impl WorkWindow {
    pub fn create(
        target: &EventLoopWindowTarget<UserEvent>,
        context: &mut WebContext,
        proxy: EventLoopProxy<UserEvent>,
        base: &str,
        serial: u32,
        key: &str,
        url: String,
        slot: usize,
        rect: Rect,
    ) -> Result<WorkWindow, String> {
        let titles = workwin::titles(key);
        let window = WindowBuilder::new()
            .with_title(window_title(key, titles))
            .with_decorations(false)
            .with_undecorated_shadow(true)
            .with_resizable(true)
            .with_visible(false)
            .with_window_icon(super::tray::window_icon())
            .with_min_inner_size(LogicalSize::new(erp_assistant::layout::WORK_MIN.0, erp_assistant::layout::WORK_MIN.1))
            .build(target)
            .map_err(|error| format!("không tạo được cửa sổ công việc: {error}"))?;
        winsys::round_corners(HWND(window.hwnd() as *mut _));
        window.set_background_color(Some((0xf6, 0xf7, 0xf9, 255)));
        window.set_inner_size(PhysicalSize::new(rect.w.max(1) as u32, rect.h.max(1) as u32));
        window.set_outer_position(PhysicalPosition::new(rect.x, rect.y));
        let (chrome_rect, body_rect) = regions(&window);
        let chrome = webview::internal(&window, context, chrome_rect, proxy.clone(), InternalMode::Work(serial))?;
        let owner = HWND(window.hwnd() as *mut _);
        // Chi tiết công việc: luật điều hướng như chat; trang xử lý từ thông báo: chế độ nhúng + luật của trang xử lý (mục 6).
        let kind = kind_of(serial, key);
        let content = webview::remote(&window, owner, context, body_rect, base, kind, proxy)?;
        Ok(WorkWindow {
            serial,
            key: key.to_owned(),
            work_item_id: workwin::work_id_of_path(key),
            titles,
            kind,
            history: workwin::PageHistory::new(key),
            url,
            slot,
            window,
            chrome,
            content,
            needs_reload: false,
            ready: false,
            deadline: None,
            pinned: std::cell::Cell::new(false),
            seen_mode: std::cell::Cell::new(WindowMode::Normal),
        })
    }

    /// Đường dẫn trang đang xem.
    pub fn current_path(&self) -> &str {
        self.history.current()
    }

    pub fn can_back(&self) -> bool {
        self.history.can_back()
    }

    /// Trang sẽ về khi bấm "Quay lại".
    pub fn back_path(&self) -> Option<&str> {
        self.history.peek_back()
    }

    /// Hiện trang `path` (địa chỉ đầy đủ `url`) NGAY TRONG cửa sổ này: giữ cửa sổ, chỗ, cỡ, ghim, ô thanh tác vụ. Đổi loại trang (chi tiết công việc ↔
    /// trang nhúng) thì tạo lại thân (WebView mới, cùng hồ sơ đăng nhập) vì luật điều hướng và dấu nhúng gắn lúc tạo; cùng loại thì chỉ nạp địa chỉ mới.
    /// Lỗi tạo thân thì không đổi gì (lịch sử giữ nguyên).
    pub fn show_page(&mut self, context: &mut WebContext, proxy: EventLoopProxy<UserEvent>, base: &str, path: &str, url: String, how: Move) -> Result<(), String> {
        let kind = kind_of(self.serial, path);
        if kind != self.kind {
            let (_, body_rect) = regions(&self.window);
            let owner = HWND(self.window.hwnd() as *mut _);
            let content = webview::remote(&self.window, owner, context, body_rect, base, kind, proxy)?;
            // Thân cũ bị huỷ khi gán (trang cũ nhận `pagehide`, đóng kết nối realtime); thân mới hiện như `show`.
            self.content = content;
            webview::set_hidden(&self.content, false);
            let _ = self.content.set_visible(true);
            self.kind = kind;
        }
        match how {
            Move::Forward => {
                self.history.go(path);
            }
            Move::Back => {
                self.history.back();
            }
        }
        self.titles = workwin::titles(path);
        self.window.set_title(&window_title(path, self.titles));
        self.url = url;
        self.load();
        Ok(())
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

    pub fn scale(&self) -> f64 {
        self.window.scale_factor()
    }

    /// Cửa sổ đang hiện (chưa ẩn để huỷ).
    pub fn is_visible(&self) -> bool {
        self.window.is_visible()
    }

    /// Trang có đang được nhìn thấy không (cửa sổ hiện và không thu nhỏ xuống thanh tác vụ).
    pub fn page_visible(&self) -> bool {
        erp_assistant::winctl::page_visible(self.window.is_visible(), self.mode())
    }

    pub fn mode(&self) -> WindowMode {
        WindowMode::of(self.window.is_minimized(), self.window.is_maximized())
    }

    /// Trạng thái cửa sổ đã đổi kể từ lần hỏi trước chưa (thu nhỏ, phóng to, khôi phục, kể cả do thanh tác vụ / Win+↑).
    pub fn mode_changed(&self) -> Option<ModeChange> {
        let now = self.mode();
        mode_change(self.seen_mode.replace(now), now)
    }

    /// Đặt lại vùng của thanh tiêu đề và trang chi tiết theo cỡ cửa sổ.
    pub fn relayout(&self) {
        if self.window.is_minimized() {
            return;
        }
        let (chrome, body) = regions(&self.window);
        let _ = self.chrome.set_bounds(webview::bounds(chrome));
        let _ = self.content.set_bounds(webview::bounds(body));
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

    /// Nạp trang chi tiết của công việc đang giữ (cùng cookie phiên với khung, nên đi thẳng tới địa chỉ, không xin phiên riêng).
    pub fn load(&mut self) {
        self.needs_reload = false;
        self.ready = false;
        self.deadline = Some(Instant::now() + LOAD_TIMEOUT);
        if let Err(error) = self.content.load_url(&self.url) {
            log::warn(&workwin::log_line(&format!("không nạp được trang ({error})"), &self.key));
        }
    }

    pub fn mark_ready(&mut self) {
        self.ready = true;
        self.deadline = None;
    }

    pub fn is_ready(&self) -> bool {
        self.ready
    }

    /// Ẩn cửa sổ và đưa trang về trống (`pagehide`, đóng kết nối realtime êm); app huỷ hẳn sau `workwin::LINGER_MS`.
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

/// Tiêu đề trên thanh tác vụ / Alt+Tab của cửa sổ theo trang đang xem.
fn window_title(path: &str, titles: (&'static str, &'static str)) -> String {
    format!("{} · SVN ERP", if workwin::work_id_of_path(path).is_some() { "Chi tiết công việc" } else { titles.0 })
}

/// Vùng thanh tiêu đề (trang nội bộ) và vùng trang chi tiết (phần còn lại).
fn regions(window: &Window) -> (Rect, Rect) {
    let size = window.inner_size();
    let (w, h) = (size.width.max(1) as i32, size.height.max(1) as i32);
    let scale = window.scale_factor();
    let top = if window.is_maximized() { 0 } else { top_inset(scale) }.min(h - 1);
    let bar = scaled(TAB_BAR_LOGICAL, scale).min(h - top);
    (Rect::new(0, top, w, bar), Rect::new(0, top + bar, w, (h - top - bar).max(1)))
}
