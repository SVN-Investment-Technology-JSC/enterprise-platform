//! Nhớ chỗ/cỡ của các cửa sổ riêng (cửa sổ công việc/thông báo, cửa sổ họp): ghi xuống cài đặt sau khi kéo/đổi cỡ một lúc (không ghi từng
//! pixel). Quyết định thuần nằm ở `erp_assistant::layout`.

use std::time::{Duration, Instant};

use erp_assistant::engine::Command;

use super::App;

/// Chờ chừng này sau lần kéo/đổi cỡ cuối rồi mới ghi.
pub(super) const SAVE_DELAY: Duration = Duration::from_millis(800);

impl App {
    /// Hẹn ghi bố trí sau `SAVE_DELAY`.
    pub(super) fn schedule_save_layout(&mut self) {
        self.layout_save_at = Some(Instant::now() + SAVE_DELAY);
    }

    pub(super) fn save_layout(&mut self) {
        self.layout_save_at = None;
        self.core.send(Command::SaveLayout(self.layout.clone()));
    }

    pub(super) fn layout_deadline(&self) -> Option<Instant> {
        self.layout_save_at
    }

    pub(super) fn layout_timers(&mut self) {
        if self.layout_save_at.is_some_and(|at| at <= Instant::now()) {
            self.save_layout();
        }
    }
}
