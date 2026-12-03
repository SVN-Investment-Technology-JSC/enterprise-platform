//! Cài đặt của người dùng trên máy này.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::fsutil;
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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
}

impl Default for Settings {
    fn default() -> Self {
        Settings { alerts: Alerts::default(), paused_until: None, autostart: true, account_name: None }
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
