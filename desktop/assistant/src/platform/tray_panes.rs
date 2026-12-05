//! Nối cửa sổ tách riêng (`detached.rs`) vào vòng lặp chính (mục 5l): tách/gộp, mở lại theo bố trí đã nhớ, chuyển toast/đoạn chat tới
//! đúng cửa sổ, tin cầu nối của trang chat trong cửa sổ tách, nhớ chỗ/cỡ. Tách khỏi `tray.rs` để dễ ghép với các nhánh khác cùng sửa vòng
//! lặp chính; quyết định thuần nằm ở `erp_assistant::detach`.

use std::time::{Duration, Instant};

use erp_assistant::chat::{detail_path, parse_bridge, BridgeMessage, CallBridgeState, ChatTarget, DragPeer};
use erp_assistant::detach::panel_tab_after;
use erp_assistant::engine::Command;
use erp_assistant::ipc::UiCommand;
use erp_assistant::log;
use erp_assistant::panel::{PanelEvent, Tab};
use tao::event::WindowEvent;
use tao::event_loop::{ControlFlow, EventLoopWindowTarget};
use tao::window::WindowId;

use super::App;
use crate::platform::detached::PaneWindow;
use crate::platform::{webview, winsys, Remote, RemoteRequest, UserEvent};

impl App {
    pub(super) fn pane_index(&self, tab: Tab) -> Option<usize> {
        self.panes.iter().position(|pane| pane.tab == tab)
    }

    pub(super) fn pane_of_window(&self, id: WindowId) -> Option<usize> {
        self.panes.iter().position(|pane| pane.id() == id)
    }

    /// Tạo (nếu chưa có) và hiện cửa sổ tách của `tab`. `at`: chỗ thả khi kéo mục ra khỏi khung.
    pub(super) fn show_pane(&mut self, target: &EventLoopWindowTarget<UserEvent>, tab: Tab, at: Option<(i32, i32)>) -> bool {
        if tab == Tab::Assistant && !self.panel.assistant {
            return false;
        }
        if self.pane_index(tab).is_none() {
            // Dùng chung hồ sơ đăng nhập WebView với khung: khung phải có trước (tạo ẩn nếu chưa sổ lần nào).
            if !self.ensure_panel(target) {
                return false;
            }
            let monitors = self.monitors();
            let Some(rect) = self.pane_layout.rect_for(tab, &monitors, at) else { return false };
            let base = self.base_url.clone();
            let proxy = self.proxy.clone();
            let Some(panel) = self.panel_window.as_mut() else { return false };
            match PaneWindow::create(target, panel.context_mut(), proxy, &base, tab, rect) {
                Ok(pane) => self.panes.push(pane),
                Err(error) => {
                    log::warn(&format!("không tạo được cửa sổ tách: {error}"));
                    return false;
                }
            }
        }
        let linked = self.snapshot().linked;
        let Some(index) = self.pane_index(tab) else { return false };
        let pane = &mut self.panes[index];
        if linked && pane.has_content() && !pane.is_ready() && pane.deadline.is_none() {
            pane.load(None);
        }
        pane.show();
        pane.focus_content();
        self.lower_panel_below_pane(tab);
        self.pane_layout.set_open(tab, true);
        self.refresh();
        true
    }

    /// Tách `tab` ra cửa sổ riêng; khung đang xem đúng tab đó thì sang tab còn lại.
    pub(super) fn detach(&mut self, target: &EventLoopWindowTarget<UserEvent>, tab: Tab, at: Option<(i32, i32)>) {
        // Kéo mục ra nhưng thả vẫn trong khung (trên trang chat, danh sách...): không tách.
        if let (Some((x, y)), Some(panel)) = (at, &self.panel_window) {
            if panel.is_visible() && panel.rect().contains(x, y) {
                return;
            }
        }
        self.pane_layout.detach(tab);
        if !self.show_pane(target, tab, at) {
            self.pane_layout.attach(tab);
            return;
        }
        let next = panel_tab_after(self.panel.tab, &self.pane_layout, self.panel.assistant);
        if next != self.panel.tab && self.panel.case.is_none() {
            self.panel_event(target, PanelEvent::SelectTab(next));
        }
        self.save_panes();
    }

    /// Gộp cửa sổ tách của `tab` vào lại khung và mở khung ở tab đó.
    pub(super) fn attach(&mut self, target: &EventLoopWindowTarget<UserEvent>, tab: Tab) {
        self.end_doc_drag(Some(DragPeer::Pane(tab)));
        if let Some(index) = self.pane_index(tab) {
            let pane = self.panes.remove(index);
            self.pane_layout.remember(tab, pane.rect(), &self.monitors());
            pane.hide();
            drop(pane);
        }
        self.pane_layout.attach(tab);
        self.save_panes();
        self.panel_event(target, PanelEvent::Show(Some(tab)));
    }

    /// Nút X / Alt+F4 của cửa sổ tách: ẩn (khu vẫn tách; lần mở sau hiện lại cửa sổ riêng).
    pub(super) fn close_pane(&mut self, tab: Tab) {
        // Cửa sổ đang là nguồn của lượt kéo tài liệu: báo các trang khác thôi chỉ báo "Thả để đính kèm".
        self.end_doc_drag(Some(DragPeer::Pane(tab)));
        if let Some(index) = self.pane_index(tab) {
            let rect = self.panes[index].rect();
            self.pane_layout.remember(tab, rect, &self.monitors());
            self.panes[index].hide();
        }
        self.pane_layout.set_open(tab, false);
        self.save_panes();
        self.refresh();
    }

    pub(super) fn save_panes(&mut self) {
        self.panes_save_at = None;
        self.core.send(Command::SavePanes(self.pane_layout.clone()));
    }

    /// Mở lại các cửa sổ tách đang mở ở lần chạy trước (gọi khi đã có WebView2 và đã liên kết).
    pub(super) fn restore_panes(&mut self, target: &EventLoopWindowTarget<UserEvent>) {
        for tab in self.pane_layout.open_panes() {
            // Trợ lý AI: mở luôn (lần trước tenant có phân hệ); trang trong cửa sổ báo `assistant: false` thì cửa sổ tự đóng.
            if tab == Tab::Assistant {
                self.panel.assistant = true;
            }
            self.show_pane(target, tab, None);
        }
    }

    /// Trang chat báo có/không phân hệ Trợ lý: mở lại cửa sổ Trợ lý AI đã nhớ, hoặc đóng nó khi mất quyền.
    pub(super) fn on_assistant_available(&mut self, target: &EventLoopWindowTarget<UserEvent>, available: bool) {
        self.panel.assistant = available;
        if available && self.pane_layout.is_open(Tab::Assistant) && self.pane_index(Tab::Assistant).is_none() {
            self.show_pane(target, Tab::Assistant, None);
        }
        if !available {
            if let Some(index) = self.pane_index(Tab::Assistant) {
                self.panes.remove(index).hide();
            }
        }
    }

    /// Đoạn chat cần mở (toast, dòng thông báo, liên kết): khu đã tách thì mở ở cửa sổ riêng. `true` nếu đã xử lý.
    pub(super) fn open_chat_in_pane(&mut self, target: &EventLoopWindowTarget<UserEvent>, chat: &ChatTarget) -> bool {
        let tab = Tab::of_chat(chat.tab);
        if !self.pane_layout.is_detached(tab) || !self.show_pane(target, tab, None) {
            return false;
        }
        if let Some(index) = self.pane_index(tab) {
            self.panes[index].open(chat.clone());
        }
        true
    }

    /// Mở khu `tab` (bấm mục ở thanh điều hướng, "Mở trợ lý" ở một tab): khu đã tách thì đưa cửa sổ riêng lên. `true` nếu đã xử lý.
    pub(super) fn focus_pane_if_detached(&mut self, target: &EventLoopWindowTarget<UserEvent>, tab: Tab) -> bool {
        self.pane_layout.is_detached(tab) && self.show_pane(target, tab, None)
    }

    /// Đẩy trạng thái cho trang nội bộ của mọi cửa sổ tách.
    pub(super) fn push_panes(&self, json: &str) {
        for pane in &self.panes {
            pane.push(json);
        }
    }

    /// Một cửa sổ tách (có trang chat) đang được chọn: để không bắn toast trùng cho đoạn người dùng đang đọc ở đó.
    pub(super) fn pane_focused(&self) -> bool {
        let foreground = winsys::foreground_root();
        self.panes.iter().any(|pane| pane.is_visible() && pane.has_content() && pane.hwnd() == foreground)
    }

    /// Khung đăng nhập lại xong (trang chat của khung sẵn sàng): nạp lại các cửa sổ tách đang chờ phiên.
    pub(super) fn reload_waiting_panes(&mut self) {
        for pane in &mut self.panes {
            if pane.needs_reload {
                pane.load(None);
            }
        }
    }

    /// Vừa liên kết xong: nạp trang chat của các cửa sổ tách (trước đó chưa có tài khoản).
    pub(super) fn load_all_panes(&mut self) {
        for pane in &mut self.panes {
            pane.load(None);
        }
    }

    /// Tài khoản đổi/gỡ: bỏ trang của tài khoản cũ trong các cửa sổ tách.
    pub(super) fn reset_panes(&mut self) {
        for pane in &mut self.panes {
            pane.reset();
        }
    }

    pub(super) fn pane_deadline(&self) -> Option<Instant> {
        self.panes.iter().filter_map(|pane| pane.deadline).chain(self.panes_save_at).min()
    }

    pub(super) fn pane_timers(&mut self) {
        let now = Instant::now();
        for pane in &mut self.panes {
            if pane.deadline.is_some_and(|at| at <= now) {
                pane.deadline = None;
                log::warn("trang chat của cửa sổ tách không phản hồi sau khi mở");
            }
        }
        if self.panes_save_at.is_some_and(|at| at <= now) {
            self.save_panes();
        }
    }

    /// Lệnh từ thanh tiêu đề / danh sách của cửa sổ tách.
    pub(super) fn on_pane_ui(&mut self, target: &EventLoopWindowTarget<UserEvent>, tab: Tab, command: UiCommand, control_flow: &mut ControlFlow) {
        let Some(index) = self.pane_index(tab) else { return };
        match command {
            UiCommand::DragStart => self.panes[index].drag(),
            UiCommand::Collapse => self.close_pane(tab),
            UiCommand::Minimize => self.panes[index].minimize(),
            UiCommand::ToggleLarge => self.panes[index].toggle_maximized(),
            UiCommand::Pin(pinned) => {
                self.panes[index].set_pinned(pinned);
                self.refresh();
            }
            UiCommand::Attach(_) => self.attach(target, tab),
            UiCommand::OpenInBrowser => {
                if let Some(url) = self.web(erp_assistant::menu::browser_path(tab)) {
                    crate::platform::toast::open_url(&url);
                }
            }
            // Bấm phải thanh tiêu đề: menu chuột phải của cửa sổ (Gộp vào trợ lý, Luôn nằm trên, Thu nhỏ, Phóng to, Đóng…).
            UiCommand::PaneMenu { at } => self.open_pane_menu(target, tab, at),
            // Thanh tiêu đề không có tab; mọi lệnh khác (mở thông báo, tìm, đánh dấu đã đọc, tải thêm...) như của khung.
            UiCommand::Tab(_) | UiCommand::Settings(_) => {}
            other => self.on_ui(target, other, control_flow),
        }
    }

    /// Tin/việc của trang chat trong cửa sổ tách.
    pub(super) fn on_pane_remote(&mut self, target: &EventLoopWindowTarget<UserEvent>, tab: Tab, request: RemoteRequest) {
        let Some(index) = self.pane_index(tab) else { return };
        match request {
            RemoteRequest::Message(json) => {
                let Some(message) = parse_bridge(&json) else { return };
                match message {
                    BridgeMessage::Ready | BridgeMessage::Unread { .. } => {
                        self.panes[index].mark_ready();
                        if matches!(message, BridgeMessage::Unread { .. }) {
                            self.core.send(Command::Bridge(message));
                        }
                        self.refresh();
                    }
                    BridgeMessage::Active { .. } | BridgeMessage::OpenExternal(_) | BridgeMessage::Assistant { .. } => {
                        if let BridgeMessage::Assistant { available } = message {
                            self.on_assistant_available(target, available);
                            return;
                        }
                        self.core.send(Command::Bridge(message));
                    }
                    // Cửa sổ tách không có khung chi tiết bên trái: "Xem chi tiết công việc" mở trang công việc ở cửa sổ làm việc của khung.
                    BridgeMessage::WorkDetail { work_item_id: Some(id) } => self.panel_event(target, PanelEvent::OpenCase(detail_path(&id))),
                    BridgeMessage::SessionExpired => self.pane_session_expired(index),
                    // Cuộc gọi đến khi khu Chat đã tách: đưa cửa sổ tách lên (bỏ thu nhỏ, lấy focus) để người dùng thấy hộp Nhận/Từ chối.
                    BridgeMessage::Call { state: CallBridgeState::Incoming, .. } => {
                        self.panes[index].show();
                        self.lower_panel_below_pane(tab);
                    }
                    // Kéo một tài liệu từ trang chat của cửa sổ tách: chuyển cho mọi trang khác (khung, cửa sổ tách khác).
                    BridgeMessage::DocDrag { payload } => self.relay_doc_drag(Remote::Pane(tab), payload),
                    BridgeMessage::Log { level, message } => self.page_log(Remote::Pane(tab), level, &message),
                    _ => {}
                }
            }
            RemoteRequest::Popup(url) => {
                if let Some(view) = self.panes[index].content() {
                    webview::popup_in_page(view, &url);
                }
            }
            RemoteRequest::Download(url) => {
                if let Some(view) = self.panes[index].content() {
                    webview::download_in_page(view, &url);
                }
            }
            RemoteRequest::External(url) => self.open_external(url),
            RemoteRequest::SessionExpired => self.pane_session_expired(index),
        }
    }

    /// Trang chat của cửa sổ tách hết phiên: khung đăng nhập lại (chung cookie), xong thì nạp lại (`reload_waiting_panes`).
    fn pane_session_expired(&mut self, index: usize) {
        self.panes[index].needs_reload = true;
        let tab = self.panes[index].tab;
        let next = erp_assistant::chat::chat_path(&ChatTarget::tab(tab.chat().unwrap_or(erp_assistant::chat::ChatTab::Internal)));
        if let Some(window) = &mut self.panel_window {
            window.ensure_chat();
            window.mark_chat_loading();
        }
        self.core.send(Command::ChatSession { next });
    }

    /// Sự kiện cửa sổ của một cửa sổ tách.
    pub(super) fn on_pane_window(&mut self, index: usize, event: WindowEvent<'_>) {
        let tab = self.panes[index].tab;
        match event {
            WindowEvent::CloseRequested => self.close_pane(tab),
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                self.panes[index].relayout();
                self.remember_pane(index);
            }
            WindowEvent::Moved(_) => self.remember_pane(index),
            WindowEvent::Focused(focused) => {
                self.update_chat_focus();
                // Cửa sổ tách được chọn: khung không được đè nó (mục 5l).
                self.sync_z_order();
                if focused {
                    self.hide_settled_menu();
                }
            }
            _ => {}
        }
    }

    fn remember_pane(&mut self, index: usize) {
        if self.panes[index].is_maximized() {
            return;
        }
        let (tab, rect) = (self.panes[index].tab, self.panes[index].rect());
        self.pane_layout.remember(tab, rect, &self.monitors());
        self.panes_save_at = Some(Instant::now() + Duration::from_millis(800));
    }
}
