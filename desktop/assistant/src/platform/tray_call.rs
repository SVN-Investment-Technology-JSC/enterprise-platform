//! Cuộc gọi trong trang chat (mục 5m của docs/desktop-assistant.md) nối vào vòng lặp chính. Tách khỏi `tray.rs` như `tray_meeting.rs`; quyết định
//! thuần nằm ở `erp_assistant::call` (có test).
//!
//! - Mở sẵn trang chat ở nền khi app chạy / vừa liên kết (`chat_boot_step`): trang chat là nơi DUY NHẤT của trợ lý nhận `call.incoming`, máy chủ
//!   chỉ đổ chuông ở trợ lý khi trang này đang nối (docs/internal-calls.md "Đổ chuông ở đâu"). Trước đây trang chỉ tạo khi người dùng mở khu chat lần
//!   đầu, nên bật máy xong mà chưa mở chat thì trợ lý không bao giờ đổ chuông.
//! - Có cuộc gọi đến (`on_call_change`): hiện khung ĐÚNG ở trang chat (đổi sang khu chat nếu đang ở khu khác / cài đặt, vì hộp Nhận/Từ chối nằm
//!   trong trang chat), nổi trên cùng tới khi hết chuông, đưa lên trước. Đang gọi: giữ máy thức, trang chat giữ mức bộ nhớ bình thường.
//! - Trang chat không tải được: tự thử lại (`schedule_chat_retry`). Máy thức dậy / đổi mạng: bảo trang chat nối lại realtime ngay (`wake_chat`).

use std::time::Instant;

use erp_assistant::call::{may_wake, retry_delay, CallChange, WakeReason};
use erp_assistant::chat::{chat_path, ChatTab, ChatTarget};
use erp_assistant::engine::Command;
use erp_assistant::log;
use erp_assistant::panel::{PanelEvent, Tab};
use erp_assistant::system::RuntimeState;
use erp_assistant::winctl::WindowMode;
use tao::event_loop::EventLoopWindowTarget;

use super::App;
use crate::platform::{webview, winsys, UserEvent};

impl App {
    /// Trạng thái cuộc gọi của trang chat vừa đổi (`call::CallWatch`): làm các việc của app.
    pub(super) fn on_call_change(&mut self, target: &EventLoopWindowTarget<UserEvent>, change: CallChange) {
        if change.is_empty() {
            return;
        }
        log::info(&format!("cuộc gọi: trang chat báo {}", self.call.phase().label()));
        if let Some(window) = &self.panel_window {
            window.set_call_busy(self.call.busy());
        }
        if change.ring {
            // Hộp Nhận/Từ chối nằm trong trang chat: trang chat đang không có chỗ trong khung (khu khác, cài đặt) thì đổi sang khu chat.
            let on_screen = self.panel_window.as_ref().is_some_and(|w| w.chat_on_screen());
            let tab = if on_screen {
                None
            } else if self.panel.tab.chat().is_some() {
                Some(self.panel.tab)
            } else {
                Some(Tab::Internal)
            };
            log::info(&format!("cuộc gọi đến: hiện khung{}, nổi trên cùng tới khi hết chuông", if tab.is_some() { " ở trang chat" } else { "" }));
            self.panel_event(target, PanelEvent::Show(tab));
            // "Nổi trên cùng" thay cho giành focus: Windows thường không cho app ở nền lấy focus, và cũng KHÔNG nên giành (người đang gõ ở ứng dụng
            // khác bấm Enter/Space sẽ "Nhận" nhầm vì nút Nhận của trang tự nhận focus). Như cửa sổ chuông của Zalo: hiện trên cùng, bấm chuột để nhận.
            if let Some(window) = &self.panel_window {
                window.set_topmost(true);
            }
        }
        if change.ring_over {
            if let Some(window) = &self.panel_window {
                window.set_topmost(self.panel.pinned);
            }
        }
        if change.live {
            winsys::keep_awake(true);
            log::info("cuộc gọi: giữ máy không tự ngủ trong lúc gọi");
        }
        if change.live_over {
            winsys::keep_awake(false);
        }
        // Người dùng đã bấm Đóng lúc đổ chuông / đang gọi (khung chỉ thu nhỏ): xong thì ẩn vào khay như họ muốn (nếu vẫn đang thu nhỏ).
        if !self.call.busy() && std::mem::take(&mut self.hide_after_call) && self.panel_window.as_ref().is_some_and(|w| w.mode() == WindowMode::Minimized) {
            log::info("cuộc gọi: đã xong, khung đang thu nhỏ vì người dùng bấm Đóng lúc gọi → ẩn vào khay");
            self.panel_event(target, PanelEvent::Collapse);
        }
    }

    /// Trang chat tải lại / về trống / đổi tài khoản: cuộc gọi của trang cũ không còn.
    pub(super) fn reset_call(&mut self, target: &EventLoopWindowTarget<UserEvent>) {
        self.chat_calls.retain(|source| *source != crate::platform::Remote::Chat);
        let change = self.call.reset();
        self.on_call_change(target, change);
    }

    /// Mở sẵn trang chat ở nền (khung không hiện): đã liên kết, có WebView2, chưa có trang chat.
    pub(super) fn chat_boot_step(&mut self, target: &EventLoopWindowTarget<UserEvent>) {
        self.chat_boot_at = None;
        if !self.core.is_linked() || !matches!(self.runtime, RuntimeState::Ready(_)) {
            return;
        }
        if self.panel_window.as_ref().is_some_and(|w| w.has_chat()) {
            return;
        }
        if !self.ensure_panel(target) {
            return;
        }
        let Some(window) = self.panel_window.as_mut() else { return };
        if !window.ensure_chat() {
            return;
        }
        self.chat_error = None;
        log::info("khung chat: mở sẵn trang chat ở nền để cuộc gọi đến đổ chuông ở trợ lý (chưa mở khu chat lần nào)");
        let next = chat_path(&ChatTarget::tab(self.panel.tab.chat().unwrap_or(ChatTab::Internal)));
        self.core.send(Command::ChatSession { next });
        self.refresh();
    }

    /// Trang chat không tải được (hết hạn chờ, không xin được phiên): hẹn tự thử lại (10 s, 20 s, 40 s, rồi mỗi phút).
    pub(super) fn schedule_chat_retry(&mut self) {
        if self.chat_retry_at.is_some() || !self.panel_window.as_ref().is_some_and(|w| w.has_chat()) {
            return;
        }
        let delay = retry_delay(self.chat_retry_attempt);
        self.chat_retry_attempt = self.chat_retry_attempt.saturating_add(1);
        self.chat_retry_at = Some(Instant::now() + delay);
        log::info(&format!("khung chat: tự thử lại sau {} giây (lần {})", delay.as_secs(), self.chat_retry_attempt));
    }

    /// Tới giờ tự thử lại: như bấm "Thử lại", chỉ khi trang chat vẫn chưa chạy và không có lượt tải nào đang chờ.
    pub(super) fn chat_retry_step(&mut self) {
        self.chat_retry_at = None;
        if !self.core.is_linked() {
            return;
        }
        let Some(window) = self.panel_window.as_ref() else { return };
        if !window.has_chat() || window.chat_ready() || window.chat_deadline.is_some() {
            return;
        }
        self.chat_error = None;
        log::info("khung chat: tự thử lại mở trang chat");
        let next = chat_path(&ChatTarget::tab(self.panel.tab.chat().unwrap_or(ChatTab::Internal)));
        self.core.send(Command::ChatSession { next });
        self.refresh();
    }

    /// Máy vừa thức dậy / mạng vừa đổi: trang chat lỗi thì thử lại ngay; trang chat đang chạy và rảnh thì bảo nó nối lại realtime ngay
    /// (`call::WAKE_REALTIME_JS`) để cuộc gọi đến kế tiếp đổ chuông kịp. Đang đổ chuông / đang gọi thì không đụng (LiveKit tự nối lại).
    pub(super) fn wake_chat(&mut self, reason: WakeReason) {
        let Some(window) = self.panel_window.as_ref() else { return };
        if !window.has_chat() {
            return;
        }
        if !window.chat_ready() {
            if window.chat_deadline.is_none() && (self.chat_error.is_some() || self.chat_retry_at.is_some()) {
                log::info(&format!("khung chat: {}, trang chat đang lỗi → thử lại ngay", reason.label()));
                self.chat_retry_at = Some(Instant::now());
            }
            return;
        }
        if !may_wake(self.call.phase(), reason, self.last_wake.map(|at| at.elapsed())) {
            if self.call.busy() {
                log::info(&format!("khung chat: {} nhưng đang {}: để trang tự nối lại", reason.label(), self.call.phase().label()));
            }
            return;
        }
        self.last_wake = Some(Instant::now());
        if let Some(view) = window.chat_webview() {
            log::info(&format!("khung chat: {} → bảo trang chat nối lại realtime ngay", reason.label()));
            webview::wake_realtime(view, reason);
        }
    }
}
