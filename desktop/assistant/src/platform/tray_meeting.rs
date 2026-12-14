//! Nối cửa sổ họp riêng (`meeting.rs`, mục 5n) vào vòng lặp chính: mở/đưa lên/thay cuộc họp, đóng có hỏi xác nhận khi đang họp, nhớ chỗ/cỡ,
//! hết phiên thì nạp lại, nhật ký. Tách khỏi `tray.rs` như `tray_work.rs`; quyết định thuần nằm ở `erp_assistant::meeting`.
//!
//! Luồng mặc định của web trong trợ lý là vào họp NGAY TRONG khung chat (chế độ `embedded`); cửa sổ này dành cho link họp từ NGOÀI khung chat
//! (dòng/toast thông báo, `svnerp-assistant://meet?...`, link ERP mà trang chat chuyển cho app) và cho tin cầu nối `{type:'meeting', code}`.

use std::time::{Duration, Instant};

use erp_assistant::chat::{chat_path, parse_bridge, BridgeMessage, CallBridgeState, ChatTab, ChatTarget};
use erp_assistant::engine::Command;
use erp_assistant::ipc::UiCommand;
use erp_assistant::log;
use erp_assistant::meeting::{self, Awaiting, OpenPlan, Outcome};
use erp_assistant::panel::PanelEvent;
use erp_assistant::winctl::{zoom_to_remember, ModeChange, WindowMode, ZoomAction};
use tao::event::WindowEvent;
use tao::event_loop::EventLoopWindowTarget;
use tao::window::WindowId;

use super::App;
use crate::platform::meeting::MeetingWindow;
use crate::platform::{dialogs, toast, webview, Remote, RemoteRequest, UserEvent};

impl App {
    pub(super) fn meeting_of_window(&self, id: WindowId) -> bool {
        self.meeting.as_ref().is_some_and(|window| window.id() == id)
    }

    /// Chat của khung đang có cuộc gọi hoặc họp đang diễn ra (trang báo `call: active`): họp trong khung chat (chế độ `embedded`) KHÔNG mở thêm
    /// cửa sổ họp thứ hai.
    pub(super) fn note_call(&mut self, from: Remote, state: CallBridgeState) {
        match state {
            CallBridgeState::Active if !self.chat_calls.contains(&from) => self.chat_calls.push(from),
            CallBridgeState::Idle => self.chat_calls.retain(|source| *source != from),
            _ => {}
        }
    }

    /// Mở cuộc họp `code` trong cửa sổ họp riêng: tạo cửa sổ nếu chưa có, đưa lên nếu đã đúng cuộc họp này, hỏi trang họp hiện tại nếu là cuộc họp
    /// khác (đang họp thì giữ nguyên, chưa họp thì thay). Chưa liên kết / không có WebView2 thì mở trang họp bằng trình duyệt như cũ.
    pub(super) fn open_meeting(&mut self, target: &EventLoopWindowTarget<UserEvent>, raw_code: &str) {
        let Some(code) = meeting::normalize(raw_code) else {
            log::warn("bỏ qua yêu cầu mở cuộc họp có mã không hợp lệ");
            return;
        };
        if !self.core.is_linked() || !matches!(self.runtime, erp_assistant::system::RuntimeState::Ready(_)) {
            log::info(&meeting::log_line("chưa dùng được cửa sổ họp (chưa liên kết hoặc thiếu WebView2): mở bằng trình duyệt", &code));
            self.meeting_in_browser(&code);
            return;
        }
        // Đang gọi/họp ngay trong khung chat: không mở cửa sổ thứ hai (một cuộc gọi/họp mỗi lần); đưa khung chat lên và báo.
        if self.meeting.is_none() && !self.chat_calls.is_empty() {
            log::info(&meeting::log_line("đang có cuộc gọi/họp ở khung chat: không mở cửa sổ họp thứ hai", &code));
            self.panel_event(target, PanelEvent::Show(None));
            let owner = self.panel_window.as_ref().filter(|w| w.is_visible() && w.mode() != WindowMode::Minimized).map(|w| w.hwnd());
            dialogs::info(owner, meeting::BUSY_NOTICE);
            return;
        }
        match meeting::plan_open(self.meeting.as_ref().map(|window| window.code.as_str()), &code) {
            OpenPlan::Create => self.create_meeting(target, &code),
            OpenPlan::Raise => {
                if let Some(window) = &self.meeting {
                    log::info(&meeting::log_line("đã mở sẵn: đưa cửa sổ họp lên", &code));
                    window.show();
                    let hwnd = window.hwnd();
                    self.front(hwnd);
                }
            }
            OpenPlan::Check => {
                if let Some(window) = &self.meeting {
                    // Đưa cửa sổ lên ngay để người dùng thấy chuyện gì xảy ra; trang trả lời sẽ quyết định thay hay giữ.
                    window.show();
                    if let Some(token) = self.meeting_probe.start(Awaiting::Replace(code.clone())) {
                        self.meeting_probe_deadline = Some(Instant::now() + Duration::from_millis(meeting::PROBE_TIMEOUT_MS));
                        window.ask_busy(&self.proxy, token);
                    }
                }
            }
        }
    }

    fn meeting_in_browser(&self, code: &str) {
        if let Some(url) = meeting::url(&self.base_url, code) {
            toast::open_url(&url);
        }
    }

    fn create_meeting(&mut self, target: &EventLoopWindowTarget<UserEvent>, code: &str) {
        // Dùng chung hồ sơ đăng nhập WebView với khung: khung phải có trước (tạo ẩn nếu chưa sổ lần nào).
        if !self.ensure_panel(target) {
            self.meeting_in_browser(code);
            return;
        }
        let monitors = self.monitors();
        let Some(rect) = self.layout.meeting_rect(&monitors) else {
            self.meeting_in_browser(code);
            return;
        };
        let (base, proxy) = (self.base_url.clone(), self.proxy.clone());
        let Some(panel) = self.panel_window.as_mut() else { return };
        let mut window = match MeetingWindow::create(target, panel.context_mut(), proxy, &base, code, rect) {
            Ok(window) => window,
            Err(error) => {
                log::warn(&meeting::log_line(&format!("không tạo được cửa sổ họp ({error}): mở bằng trình duyệt"), code));
                self.meeting_in_browser(code);
                return;
            }
        };
        window.show();
        if self.layout.meeting_maximized {
            window.maximize();
        }
        window.load(code);
        window.focus_content();
        log::info(&meeting::log_line(&format!("mở cửa sổ họp (vùng {})", super::rect_label(window.rect())), code));
        let hwnd = window.hwnd();
        self.meeting = Some(window);
        self.front(hwnd);
        self.refresh();
    }

    /// Nút Đóng (X, Alt+F4, thanh tác vụ): hỏi trang xem có đang họp không; đang họp thì hỏi xác nhận rời, không thì đóng.
    pub(super) fn request_close_meeting(&mut self) {
        let Some(window) = &self.meeting else { return };
        match self.meeting_probe.start(Awaiting::Close) {
            Some(token) => {
                self.meeting_probe_deadline = Some(Instant::now() + Duration::from_millis(meeting::PROBE_TIMEOUT_MS));
                window.ask_busy(&self.proxy, token);
            }
            // Đang chờ trả lời cho một yêu cầu đóng trước đó: không hỏi chồng.
            None => window.show(),
        }
    }

    /// Trang họp vào/thoát toàn màn hình.
    pub(super) fn on_meeting_fullscreen(&mut self, on: bool) {
        if let Some(window) = self.meeting.as_ref() {
            window.set_fullscreen(on);
        }
    }

    /// Trang họp trả lời "đang họp không?".
    pub(super) fn on_meeting_busy(&mut self, token: u64, busy: meeting::Busy) {
        if let Some(outcome) = self.meeting_probe.answer(token, busy) {
            self.meeting_probe_deadline = None;
            self.apply_meeting_outcome(outcome);
        }
    }

    fn apply_meeting_outcome(&mut self, outcome: Outcome) {
        let Some(code) = self.meeting.as_ref().map(|window| window.code.clone()) else { return };
        match outcome {
            Outcome::Close => self.close_meeting("đóng cửa sổ"),
            Outcome::ConfirmClose => {
                let owner = self.meeting.as_ref().map(|window| window.hwnd());
                if dialogs::confirm(owner, meeting::CONFIRM_LEAVE) {
                    self.close_meeting("rời cuộc họp và đóng cửa sổ");
                } else {
                    log::info(&meeting::log_line("người dùng chọn ở lại cuộc họp", &code));
                }
            }
            Outcome::ConfirmDiscardRecording => {
                let owner = self.meeting.as_ref().map(|window| window.hwnd());
                if dialogs::confirm(owner, meeting::CONFIRM_DISCARD_RECORDING) {
                    self.close_meeting("bỏ bản ghi âm chưa lưu và đóng cửa sổ");
                } else {
                    log::info(&meeting::log_line("người dùng giữ cửa sổ để lưu bản ghi âm", &code));
                    if let Some(window) = &self.meeting {
                        window.show();
                    }
                }
            }
            Outcome::KeepRecording => {
                log::info(&meeting::log_line("còn bản ghi âm chưa lưu: không vào cuộc họp khác", &code));
                let owner = self.meeting.as_ref().map(|window| window.hwnd());
                dialogs::info(owner, meeting::RECORDING_NOTICE);
            }
            Outcome::Replace(next) => {
                if let Some(window) = &mut self.meeting {
                    log::info(&format!("{} (thay bằng cuộc họp {next})", meeting::log_line("cuộc họp cũ không diễn ra", &code)));
                    window.load(&next);
                    window.show();
                }
            }
            Outcome::KeepCurrent => {
                log::info(&meeting::log_line("đang họp: giữ cuộc họp hiện tại, không vào cuộc họp khác", &code));
                let owner = self.meeting.as_ref().map(|window| window.hwnd());
                dialogs::info(owner, meeting::BUSY_NOTICE);
            }
        }
    }

    /// Đóng hẳn cửa sổ họp: nhớ chỗ/cỡ, ẩn ngay và đưa trang về trống (trang rời họp êm), huỷ sau `meeting::LINGER_MS`.
    fn close_meeting(&mut self, what: &str) {
        let Some(window) = self.meeting.take() else { return };
        self.meeting_probe.cancel();
        self.meeting_probe_deadline = None;
        if window.mode().is_normal() {
            self.layout.remember_meeting(window.rect(), &self.monitors());
        }
        log::info(&meeting::log_line(&format!("{what} (đang {}, vùng {})", window.mode().label(), super::rect_label(window.rect())), &window.code));
        window.hide_and_blank();
        self.meeting_dying.push((window, Instant::now() + Duration::from_millis(meeting::LINGER_MS)));
        self.save_layout();
        self.refresh();
    }

    /// Hẹn giờ của cửa sổ họp: hết giờ chờ trang trả lời, huỷ hẳn cửa sổ đã đóng.
    pub(super) fn meeting_deadline(&self) -> Option<Instant> {
        self.meeting_probe_deadline.into_iter().chain(self.meeting_dying.iter().map(|(_, at)| *at)).min()
    }

    pub(super) fn meeting_timers(&mut self) {
        let now = Instant::now();
        if self.meeting_probe_deadline.is_some_and(|at| at <= now) {
            self.meeting_probe_deadline = None;
            if let Some(outcome) = self.meeting_probe.expire() {
                log::warn("trang họp không trả lời câu hỏi \"đang họp không\": coi như không họp");
                self.apply_meeting_outcome(outcome);
            }
        }
        self.meeting_dying.retain(|(_, at)| *at > now);
    }

    /// Lệnh từ thanh tiêu đề của cửa sổ họp.
    pub(super) fn on_meeting_ui(&mut self, command: UiCommand) {
        let Some(window) = &self.meeting else { return };
        match command {
            UiCommand::Ready => self.push_meeting_state(),
            UiCommand::DragStart => window.drag(),
            UiCommand::Minimize => {
                log::info(&meeting::log_line("thu nhỏ xuống thanh tác vụ", &window.code));
                window.minimize();
            }
            UiCommand::ToggleMaximize => {
                let action = window.toggle_maximized();
                log::info(&meeting::log_line(if action == ZoomAction::Maximize { "yêu cầu phóng to" } else { "yêu cầu khôi phục" }, &window.code));
            }
            UiCommand::Pin(pinned) => {
                window.set_pinned(pinned);
                self.push_meeting_state();
            }
            UiCommand::Collapse => self.request_close_meeting(),
            _ => {}
        }
    }

    fn push_meeting_state(&self) {
        if let Some(window) = &self.meeting {
            let json = serde_json::json!({ "meeting": { "maximized": window.mode() == WindowMode::Maximized, "pinned": window.is_pinned() } });
            window.push(&json.to_string());
        }
    }

    /// Sự kiện cửa sổ của cửa sổ họp.
    pub(super) fn on_meeting_window(&mut self, event: WindowEvent<'_>) {
        match event {
            WindowEvent::CloseRequested => self.request_close_meeting(),
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                if let Some(window) = &self.meeting {
                    window.relayout();
                }
                self.meeting_mode_changed();
                self.remember_meeting();
            }
            WindowEvent::Moved(_) => self.remember_meeting(),
            _ => {}
        }
    }

    /// Trạng thái cửa sổ họp đổi (nút của app hoặc Windows: thanh tác vụ, Win+↑): nhật ký, nhớ cờ phóng to, đẩy trạng thái cho nút giữa.
    fn meeting_mode_changed(&mut self) {
        let Some(window) = &self.meeting else { return };
        let Some(change) = window.mode_changed() else { return };
        log::info(&meeting::log_line(&format!("{} (vùng {})", change.label(), super::rect_label(window.rect())), &window.code));
        if let Some(zoomed) = zoom_to_remember(change) {
            self.layout.meeting_maximized = zoomed;
            self.schedule_save_layout();
        }
        if matches!(change, ModeChange::Maximized | ModeChange::Restored) {
            self.push_meeting_state();
        }
    }

    fn remember_meeting(&mut self) {
        let Some(window) = &self.meeting else { return };
        // Chỗ/cỡ chỉ nhớ ở trạng thái thường (phóng to là cả vùng làm việc, thu nhỏ có toạ độ -32000).
        if !window.mode().is_normal() {
            return;
        }
        self.layout.remember_meeting(window.rect(), &self.monitors());
        self.schedule_save_layout();
    }

    /// Tin/việc của trang họp.
    pub(super) fn on_meeting_remote(&mut self, target: &EventLoopWindowTarget<UserEvent>, request: RemoteRequest) {
        match request {
            RemoteRequest::Message(json) => match parse_bridge(&json) {
                Some(BridgeMessage::Log { level, message }) => self.page_log(Remote::Meeting, level, &message),
                Some(BridgeMessage::OpenInWindow { .. }) => log::warn("bỏ tin open-in-window: không phải từ cửa sổ chi tiết"),
                Some(BridgeMessage::SessionExpired) => self.meeting_session_expired(),
                Some(BridgeMessage::OpenExternal(url)) => self.open_external(url),
                Some(BridgeMessage::Meeting { code }) => self.open_meeting(target, &code),
                // Ô soạn tin trong phòng họp (nếu có nút cắt ảnh): lớp cắt màn hình của app, ảnh gửi lại trang họp.
                Some(BridgeMessage::Screenshot { id }) => self.start_screenshot(Some(crate::platform::shot::ShotOrigin { remote: Remote::Meeting, id })),
                _ => {}
            },
            RemoteRequest::Popup(url) => {
                if let Some(window) = &self.meeting {
                    webview::popup_in_page(window.content(), &url);
                }
            }
            RemoteRequest::Download(url) => {
                if let Some(window) = &self.meeting {
                    webview::download_in_page(window.content(), &url);
                }
            }
            RemoteRequest::External(url) => self.open_external(url),
            RemoteRequest::SessionExpired => self.meeting_session_expired(),
            RemoteRequest::Meeting(code) => self.open_meeting(target, &code),
        }
    }

    /// Trang họp hết phiên: khung đăng nhập lại (chung cookie), xong thì nạp lại cuộc họp (`reload_waiting_meeting`).
    fn meeting_session_expired(&mut self) {
        let Some(window) = &mut self.meeting else { return };
        log::info(&meeting::log_line("hết phiên: xin phiên mới rồi nạp lại", &window.code));
        window.needs_reload = true;
        if let Some(panel) = &mut self.panel_window {
            panel.ensure_chat();
            panel.mark_chat_loading();
        }
        let next = chat_path(&ChatTarget::tab(ChatTab::Internal));
        self.core.send(Command::ChatSession { next });
    }

    /// Khung đăng nhập lại xong: nạp lại cuộc họp đang chờ phiên.
    pub(super) fn reload_waiting_meeting(&mut self) {
        if let Some(window) = self.meeting.as_mut().filter(|window| window.needs_reload) {
            window.reload();
        }
    }

    /// Tài khoản đổi/gỡ: đóng cửa sổ họp của tài khoản cũ.
    pub(super) fn reset_meeting(&mut self) {
        self.chat_calls.clear();
        if self.meeting.is_some() {
            self.close_meeting("tài khoản đổi/gỡ: đóng cửa sổ họp");
        }
    }
}
