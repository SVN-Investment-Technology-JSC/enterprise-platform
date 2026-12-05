//! Cửa sổ menu chuột phải (thanh điều hướng trái, thanh tiêu đề cửa sổ tách): một cửa sổ bật nhỏ không viền, không có ô trên thanh tác
//! vụ, nổi trên cùng, bên trong là trang nội bộ ở chế độ `menu` (vẽ đúng ngôn ngữ thiết kế mục 7). Tạo một lần khi bấm phải lần đầu rồi
//! dùng lại (ẩn/hiện). Mục nào, cỡ, chỗ: `erp_assistant::menu` (thuần, có test). Trang chỉ báo "chọn mục i" / "đóng"; danh sách hành
//! động nằm ở đây.

use std::time::{Duration, Instant};

use erp_assistant::geometry::{monitor_at, Monitor, Rect};
use erp_assistant::log;
use erp_assistant::menu::{menu_json, menu_size, place_menu, MenuItem};
use erp_assistant::panel::Tab;
use tao::dpi::{PhysicalPosition, PhysicalSize};
use tao::event_loop::{EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Window, WindowBuilder, WindowId};
use windows::Win32::Foundation::HWND;
use wry::{WebContext, WebView};

use super::webview::{self, InternalMode};
use super::{winsys, UserEvent};

/// Menu mở ra từ đâu (để trả focus về đó khi đóng bằng Esc).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuOpener {
    Panel,
    Pane(Tab),
}

pub struct MenuWindow {
    window: Window,
    view: WebView,
    /// Trang menu đã chạy (báo `ready`): trước đó dữ liệu chờ trong `pending`, cửa sổ chưa hiện.
    ready: bool,
    pending: Option<(String, Rect)>,
    pub items: Vec<MenuItem>,
    pub opener: MenuOpener,
    shown_at: Option<Instant>,
}

impl MenuWindow {
    pub fn create(target: &EventLoopWindowTarget<UserEvent>, context: &mut WebContext, proxy: EventLoopProxy<UserEvent>) -> Result<MenuWindow, String> {
        let window = WindowBuilder::new()
            .with_title("Menu · SVN ERP")
            .with_decorations(false)
            .with_undecorated_shadow(true)
            .with_resizable(false)
            .with_visible(false)
            .with_skip_taskbar(true)
            .with_always_on_top(true)
            .with_inner_size(PhysicalSize::new(248u32, 160u32))
            .build(target)
            .map_err(|error| format!("không tạo được cửa sổ menu: {error}"))?;
        winsys::round_corners(HWND(window.hwnd() as *mut _));
        window.set_background_color(Some((0xff, 0xff, 0xff, 255)));
        let size = window.inner_size();
        let view = webview::internal(&window, context, Rect::new(0, 0, size.width as i32, size.height as i32), proxy, InternalMode::Menu)?;
        Ok(MenuWindow { window, view, ready: false, pending: None, items: Vec::new(), opener: MenuOpener::Panel, shown_at: None })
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

    /// Mở menu tại điểm bấm `at` (toạ độ màn hình vật lý).
    pub fn open(&mut self, title: &str, items: Vec<MenuItem>, opener: MenuOpener, at: (i32, i32), monitors: &[Monitor]) {
        let Some(monitor) = monitor_at(monitors, at.0, at.1).or_else(|| monitors.iter().find(|m| m.primary)) else {
            log::warn("menu chuột phải: không tìm thấy màn hình ở chỗ bấm");
            return;
        };
        let rect = place_menu(at, menu_size(&items, monitor.scale), monitor.work);
        let json = menu_json(title, &items).to_string();
        self.items = items;
        self.opener = opener;
        if self.ready {
            self.present(&json, rect);
        } else {
            self.pending = Some((json, rect));
        }
    }

    /// Trang menu báo sẵn sàng (lần đầu): hiện menu đang chờ.
    pub fn mark_ready(&mut self) {
        self.ready = true;
        if let Some((json, rect)) = self.pending.take() {
            self.present(&json, rect);
        }
    }

    /// Menu đã hiện được một lúc (không phải đang trong lúc chuyển focus khi vừa mở): bấm vào cửa sổ khác thì đóng.
    pub fn settled(&self) -> bool {
        self.window.is_visible() && self.shown_at.is_some_and(|at| at.elapsed() > Duration::from_millis(300))
    }

    fn present(&mut self, json: &str, rect: Rect) {
        self.shown_at = Some(Instant::now());
        self.window.set_outer_position(PhysicalPosition::new(rect.x, rect.y));
        self.window.set_inner_size(PhysicalSize::new(rect.w.max(1) as u32, rect.h.max(1) as u32));
        let _ = self.view.set_bounds(webview::bounds(Rect::new(0, 0, rect.w, rect.h)));
        let _ = self.view.evaluate_script(&format!("window.assistant && window.assistant.menu && window.assistant.menu({json});"));
        self.window.set_visible(true);
        self.window.set_focus();
        let _ = self.view.focus();
    }

    pub fn hide(&mut self) {
        self.pending = None;
        self.shown_at = None;
        if self.window.is_visible() {
            self.window.set_visible(false);
        }
    }
}
