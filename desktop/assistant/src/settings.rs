//! Cài đặt của người dùng trên máy này.

use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::fsutil;
use crate::geometry::{BubblePlace, PanelSize};
use crate::model::Category;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct Alerts {
    pub notification: bool,
    pub chat: bool,
    pub work_chat: bool,
}

impl Default for Alerts {
    fn default() -> Self {
        Alerts { notification: true, chat: true, work_chat: true }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Hiện thông báo Windows theo từng mục.
    pub alerts: Alerts,
    /// Tạm dừng báo tới thời điểm này (giây UTC).
    pub paused_until: Option<u64>,
    /// Tự chạy khi đăng nhập Windows.
    pub autostart: bool,
    /// Tên tài khoản đã liên kết (chỉ để hiển thị; khoá nằm ở Credential Manager, không nằm ở đây).
    pub account_name: Option<String>,
    /// Mã người dùng của tài khoản đã liên kết (để biết mã liên kết mới có cùng tài khoản không; không phải bí mật).
    pub account_id: Option<String>,
    /// Khung đang ghim: luôn nằm trên các cửa sổ khác (tên cũ `pinned` giữ nguyên để đọc được tệp đã lưu).
    pub pinned: bool,
    /// Rung biểu tượng nổi khi có tin mới.
    pub shake: bool,
    /// Vị trí biểu tượng nổi (theo màn hình). Không có: mép phải, giữa chiều cao màn hình chính.
    pub bubble: Option<BubblePlace>,
    /// Cỡ khung đã nhớ theo màn hình + DPI (`geometry::panel_key`).
    pub panel_sizes: BTreeMap<String, PanelSize>,
    /// Phần bề ngang dành cho khung chi tiết công việc (0..1) sau lần người dùng kéo thanh chia gần nhất. Không có: mặc định
    /// (`split::DETAIL_RATIO_DEFAULT`, chi tiết nhận phần lớn).
    pub detail_ratio: Option<f64>,
    /// Phiên bản của lần chạy trước (để hiện "Đã cập nhật trợ lý lên bản X" một lần sau khi tự cập nhật).
    pub last_run_version: Option<String>,
    /// Bản mới nhất đã thử cài (chống vòng lặp: bộ cài tải về không cài được/không mới hơn thì không thử lại bản đó tự động).
    pub update_attempted: Option<String>,
    /// Khu nào đang tách ra cửa sổ riêng và chỗ/cỡ từng cửa sổ theo màn hình (mục 5l).
    pub panes: crate::detach::PaneLayout,
}

/// Số cỡ khung nhớ tối đa (đổi màn hình nhiều lần không làm tệp phình mãi).
pub const MAX_PANEL_SIZES: usize = 16;

impl Default for Settings {
    fn default() -> Self {
        Settings {
            alerts: Alerts::default(),
            paused_until: None,
            autostart: true,
            account_name: None,
            account_id: None,
            pinned: false,
            shake: true,
            bubble: None,
            panel_sizes: BTreeMap::new(),
            detail_ratio: None,
            last_run_version: None,
            update_attempted: None,
            panes: crate::detach::PaneLayout::default(),
        }
    }
}

impl Settings {
    pub fn load(path: &Path) -> Settings {
        fsutil::read_json::<Settings>(path).unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        let bytes = serde_json::to_vec_pretty(self).map_err(std::io::Error::other)?;
        fsutil::write_atomic(path, &bytes)
    }

    pub fn alert_enabled(&self, category: Category) -> bool {
        match category {
            Category::Notification => self.alerts.notification,
            Category::Chat => self.alerts.chat,
            Category::WorkChat => self.alerts.work_chat,
        }
    }

    pub fn set_alert(&mut self, category: Category, enabled: bool) {
        match category {
            Category::Notification => self.alerts.notification = enabled,
            Category::Chat => self.alerts.chat = enabled,
            Category::WorkChat => self.alerts.work_chat = enabled,
        }
    }

    pub fn is_paused(&self, now_secs: u64) -> bool {
        self.paused_until.is_some_and(|until| until > now_secs)
    }

    /// Nhớ cỡ khung cho một màn hình/DPI; quá `MAX_PANEL_SIZES` mục thì bỏ bớt mục khác (giữ mục vừa ghi).
    pub fn remember_panel_size(&mut self, key: &str, size: PanelSize) {
        if key.is_empty() || key.len() > 200 {
            return;
        }
        self.panel_sizes.insert(key.to_owned(), size);
        while self.panel_sizes.len() > MAX_PANEL_SIZES {
            let Some(victim) = self.panel_sizes.keys().find(|k| k.as_str() != key).cloned() else { break };
            self.panel_sizes.remove(&victim);
        }
    }

    /// Tạm dừng thêm `secs` giây kể từ `now`.
    pub fn pause_for(&mut self, now_secs: u64, secs: u64) {
        self.paused_until = Some(now_secs.saturating_add(secs));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mac_dinh_bao_ca_ba_muc_khong_tam_dung() {
        let settings = Settings::default();
        assert!(Category::ALL.iter().all(|c| settings.alert_enabled(*c)));
        assert!(!settings.is_paused(1_700_000_000));
    }

    #[test]
    fn tam_dung_het_han_thi_tu_bao_lai() {
        let mut settings = Settings::default();
        settings.pause_for(1_000, 3_600);
        assert!(settings.is_paused(1_000));
        assert!(settings.is_paused(4_599));
        assert!(!settings.is_paused(4_600));
    }

    #[test]
    fn tat_tung_muc_va_luu_doc_lai() {
        let dir = fsutil::temp_dir("settings");
        let path = dir.join("settings.json");
        let mut settings = Settings::default();
        settings.set_alert(Category::Chat, false);
        settings.autostart = false;
        settings.save(&path).unwrap();
        let loaded = Settings::load(&path);
        assert_eq!(loaded, settings);
        assert!(!loaded.alert_enabled(Category::Chat));
        assert!(loaded.alert_enabled(Category::WorkChat));
    }

    #[test]
    fn nho_vi_tri_bieu_tuong_va_co_khung() {
        let dir = fsutil::temp_dir("settings-khung");
        let path = dir.join("settings.json");
        let mut settings = Settings::default();
        settings.pinned = true;
        settings.bubble = Some(BubblePlace { monitor: r"\\.\DISPLAY2".into(), fx: 1.0, fy: 0.25 });
        settings.remember_panel_size("A@150", PanelSize { w: 800.0, h: 640.0, x: Some(120.0), y: Some(80.0), zoomed: true });
        settings.save(&path).unwrap();
        assert_eq!(Settings::load(&path), settings);
        for i in 0..40 {
            settings.remember_panel_size(&format!("M{i}@100"), PanelSize { w: 500.0, h: 600.0, x: None, y: None, zoomed: false });
        }
        assert_eq!(settings.panel_sizes.len(), MAX_PANEL_SIZES);
        assert!(settings.panel_sizes.contains_key("M39@100"));
        // Tệp cũ (chưa có các trường mới) vẫn đọc được.
        std::fs::write(&path, br#"{"autostart": true, "alerts": {"notification": true, "chat": false, "work_chat": true}}"#).unwrap();
        let old = Settings::load(&path);
        assert!(!old.pinned && old.bubble.is_none() && old.panel_sizes.is_empty() && !old.alert_enabled(Category::Chat));
        // Tệp của bản có hai cỡ cố định (`maximized`, `normalW`, `normalH`) vẫn đọc được: cỡ giữ, không phóng to khi mở.
        std::fs::write(&path, br#"{"pinned": true, "panelSizes": {"A@150": {"w": 1344, "h": 722, "maximized": true, "normalW": 420, "normalH": 640}}}"#).unwrap();
        let legacy = Settings::load(&path);
        assert!(legacy.pinned);
        assert_eq!(legacy.panel_sizes.get("A@150"), Some(&PanelSize { w: 1344.0, h: 722.0, x: None, y: None, zoomed: false }));
    }

    #[test]
    fn tep_thieu_truong_dung_mac_dinh_tep_hong_dung_mac_dinh() {
        let dir = fsutil::temp_dir("settings-thieu");
        let path = dir.join("settings.json");
        std::fs::write(&path, br#"{"autostart": false}"#).unwrap();
        let loaded = Settings::load(&path);
        assert!(!loaded.autostart);
        assert!(loaded.alert_enabled(Category::Notification));
        std::fs::write(&path, b"hong").unwrap();
        assert_eq!(Settings::load(&path), Settings::default());
    }
}
