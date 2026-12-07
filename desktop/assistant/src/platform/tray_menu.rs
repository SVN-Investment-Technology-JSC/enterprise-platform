//! Nối vào vòng lặp chính: menu chuột phải (thanh điều hướng trái, thanh tiêu đề cửa sổ tách) và việc kéo cửa sổ phụ của WebView2 (hộp
//! Lưu, cửa sổ xem tệp) lên trên khi khung/cửa sổ tách đang ghim. Quyết định thuần: `erp_assistant::menu`, `erp_assistant::winctl`.
//! Khung và cửa sổ tách là cửa sổ thường: Windows tự xếp theo cửa sổ được chọn, app không tự nâng/hạ gì (trừ khi ghim = luôn nằm trên).

use erp_assistant::winctl::{lift_foreign_window, Front};
use erp_assistant::engine::Command;
use erp_assistant::ipc::UiCommand;
use erp_assistant::log;
use erp_assistant::menu::{browser_path, nav_menu, pane_menu, tab_title, MenuAction, NavContext, PaneContext};
use erp_assistant::model::Category;
use erp_assistant::panel::Tab;
use tao::event_loop::{ControlFlow, EventLoopWindowTarget};

use super::App;
use crate::platform::menu::{MenuOpener, MenuWindow};
use crate::platform::{toast, winsys, UserEvent};

impl App {
    fn notification_unread(&self) -> u64 {
        self.snapshot().categories.iter().find(|c| c.id == "notification").map(|c| c.unread as u64).unwrap_or(0)
    }

    /// Cửa sổ menu (tạo lần đầu, dùng chung hồ sơ WebView với khung).
    fn ensure_menu(&mut self, target: &EventLoopWindowTarget<UserEvent>) -> bool {
        if self.menu.is_some() {
            return true;
        }
        if !self.ensure_panel(target) {
            return false;
        }
        let proxy = self.proxy.clone();
        let Some(panel) = self.panel_window.as_mut() else { return false };
        match MenuWindow::create(target, panel.context_mut(), proxy) {
            Ok(menu) => {
                self.menu = Some(menu);
                true
            }
            Err(error) => {
                log::warn(&format!("không tạo được menu chuột phải: {error}"));
                false
            }
        }
    }

    /// Bấm phải một mục ở thanh điều hướng trái của khung.
    pub(super) fn open_nav_menu(&mut self, target: &EventLoopWindowTarget<UserEvent>, tab: Tab, at: (i32, i32)) {
        if tab == Tab::Assistant && !self.panel.assistant {
            return;
        }
        let context = NavContext { linked: self.snapshot().linked, detached: self.pane_layout.is_detached(tab), unread: self.notification_unread() };
        let items = nav_menu(tab, context);
        if !self.ensure_menu(target) {
            return;
        }
        let monitors = self.monitors();
        if let Some(menu) = &mut self.menu {
            menu.open(tab_title(tab), items, MenuOpener::Panel, at, &monitors);
        }
    }

    /// Bấm phải thanh tiêu đề của cửa sổ tách riêng.
    pub(super) fn open_pane_menu(&mut self, target: &EventLoopWindowTarget<UserEvent>, tab: Tab, at: (i32, i32)) {
        let Some(index) = self.pane_index(tab) else { return };
        let context = PaneContext { pinned: self.panes[index].is_pinned(), maximized: self.panes[index].is_maximized(), unread: self.notification_unread() };
        let items = pane_menu(tab, context);
        if !self.ensure_menu(target) {
            return;
        }
        let monitors = self.monitors();
        if let Some(menu) = &mut self.menu {
            menu.open(tab_title(tab), items, MenuOpener::Pane(tab), at, &monitors);
        }
    }

    /// Lệnh của trang menu: sẵn sàng, chọn mục, đóng.
    pub(super) fn on_menu_ui(&mut self, target: &EventLoopWindowTarget<UserEvent>, command: UiCommand, control_flow: &mut ControlFlow) {
        match command {
            UiCommand::Ready => {
                if let Some(menu) = &mut self.menu {
                    menu.mark_ready();
                }
            }
            UiCommand::MenuPick(index) => {
                let Some(menu) = &mut self.menu else { return };
                let picked = menu.items.get(index).filter(|item| !item.disabled).map(|item| item.action);
                let opener = menu.opener;
                // Trả focus cho cửa sổ mở menu TRƯỚC khi ẩn menu: ẩn cửa sổ đang được chọn thì Windows có thể chọn một ứng dụng khác,
                // làm cửa sổ mở menu mất focus.
                self.focus_opener(opener);
                if let Some(menu) = &mut self.menu {
                    menu.hide();
                }
                match picked {
                    Some(action) => {
                        log::info(&format!("menu chuột phải: {action:?}"));
                        self.run_menu_action(target, action, control_flow);
                    }
                    None => log::warn(&format!("menu chuột phải: mục {index} không có hoặc đang mờ")),
                }
            }
            UiCommand::MenuClose => {
                let Some(menu) = &mut self.menu else { return };
                if !menu.is_visible() {
                    return;
                }
                let opener = menu.opener;
                self.focus_opener(opener);
                if let Some(menu) = &mut self.menu {
                    menu.hide();
                }
            }
            _ => {}
        }
    }

    /// Bấm ra ngoài menu (cửa sổ khác của app hoặc ứng dụng khác): đóng menu, không giành focus.
    pub(super) fn hide_settled_menu(&mut self) {
        if let Some(menu) = &mut self.menu {
            if menu.settled() && winsys::foreground_root() != menu.hwnd() {
                menu.hide();
            }
        }
    }

    fn focus_opener(&mut self, opener: MenuOpener) {
        match opener {
            MenuOpener::Panel => {
                if let Some(window) = &self.panel_window {
                    if window.is_visible() {
                        window.focus();
                    }
                }
            }
            MenuOpener::Pane(tab) => {
                if let Some(index) = self.pane_index(tab) {
                    self.panes[index].focus_window();
                }
            }
        }
    }

    fn run_menu_action(&mut self, target: &EventLoopWindowTarget<UserEvent>, action: MenuAction, control_flow: &mut ControlFlow) {
        match action {
            MenuAction::Open(tab) => self.on_ui(target, UiCommand::Tab(tab), control_flow),
            MenuAction::Detach(tab) => self.detach(target, tab, None),
            MenuAction::Attach(tab) => self.attach(target, tab),
            MenuAction::MarkAllRead => self.core.send(Command::MarkAll(Category::Notification)),
            MenuAction::OpenInBrowser(tab) => {
                if let Some(url) = self.web(browser_path(tab)) {
                    toast::open_url(&url);
                }
            }
            MenuAction::PanePin(tab, pinned) => {
                if let Some(index) = self.pane_index(tab) {
                    self.panes[index].set_pinned(pinned);
                }
                self.refresh();
            }
            MenuAction::PaneMinimize(tab) => {
                if let Some(index) = self.pane_index(tab) {
                    self.minimize_pane(index);
                }
            }
            MenuAction::PaneToggleMaximize(tab) => {
                if let Some(index) = self.pane_index(tab) {
                    self.toggle_maximize_pane(index);
                }
            }
            MenuAction::PaneClose(tab) => self.close_pane(tab),
        }
    }

    /// Khung (hoặc một cửa sổ tách) đang ghim = luôn nằm trên: cửa sổ xem tệp / hộp Lưu của WebView2 vừa được chọn sẽ nằm dưới nó nếu không
    /// được kéo lên cùng tầng, nên đưa nó lên tầng "luôn nằm trên" (một lần, không lấy focus). Chưa ghim: không làm gì, Windows tự xếp.
    /// Gọi khi cửa sổ được chọn đổi.
    pub(super) fn lift_foreign_when_pinned(&mut self) {
        let any_pinned = self.panel.pinned || self.panes.iter().any(|pane| pane.is_pinned()) || self.work_any_pinned();
        if !any_pinned {
            return;
        }
        let foreground = winsys::foreground_root();
        let front = if self.panel_window.as_ref().is_some_and(|w| w.hwnd() == foreground) || self.panes.iter().any(|p| p.hwnd() == foreground) || self.work_is_foreground(foreground) {
            Front::Ours
        } else if self.menu.as_ref().is_some_and(|m| m.hwnd() == foreground) || self.bubble.as_ref().is_some_and(|b| b.hwnd() == foreground) {
            Front::Neutral
        } else if winsys::foreground_is_ours() {
            Front::Foreign
        } else {
            Front::Outside
        };
        if lift_foreign_window(any_pinned, front) && !winsys::is_topmost(foreground) {
            log::info("thứ tự cửa sổ: khung đang ghim, đưa cửa sổ phụ (hộp Lưu / cửa sổ xem tệp) lên tầng luôn-nằm-trên");
            winsys::lift_topmost(foreground);
        }
    }
}
