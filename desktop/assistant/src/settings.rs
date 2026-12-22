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
    /// Hiện thông báo Windows cho thư mới (Mail). Thư mới vẫn là thông báo của mục "Thông báo"; tắt ở đây chỉ bỏ toast của riêng thư.
    /// Cài THEO MÁY; tắt thông báo Mail cho mọi nơi (chuông web, điện thoại, trợ lý) làm ở Cài đặt Mail hoặc Cài đặt thông báo của web (lưu phía máy chủ).
    pub mail_alerts: bool,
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
    /// Phiên bản của lần chạy trước (để hiện "Đã cập nhật trợ lý lên bản X" một lần sau khi tự cập nhật).
    pub last_run_version: Option<String>,
    /// Bản mới nhất đã thử cài (chống vòng lặp: bộ cài tải về không cài được/không mới hơn thì không thử lại bản đó tự động).
    pub update_attempted: Option<String>,
    /// Chỗ/cỡ đã nhớ của cửa sổ công việc/thông báo và cửa sổ họp theo màn hình. Tên cũ `panes` (khoá trong tệp đã lưu) vẫn đọc được: người dùng cũ
    /// không mất chỗ cửa sổ công việc; phần của cửa sổ tách khu (đã bỏ) bị dọn khi tải (`Settings::load`).
    #[serde(rename = "windows", alias = "panes")]
    pub windows: crate::layout::WindowLayout,
    /// Bấm chọn một tab ở khung chính thì cửa sổ chi tiết công việc/thông báo đang mở giữ nguyên hay tự thu nhỏ (mục 5d). Mặc định tự thu nhỏ (tệp cũ chưa có trường này cũng vậy).
    pub work_windows_on_tab_switch: crate::workwin::OnTabSwitch,
    /// Cài riêng THEO TỪNG KHU (khoá = mã khu: `notification`, `internal`, `work`, `meetings`, `documents`, `assistant`): bấm khu đó ở thanh điều hướng thì cửa sổ chi tiết đang mở
    /// giữ nguyên hay tự thu nhỏ. Khu chưa có dòng riêng thì dùng `work_windows_on_tab_switch` (giá trị chung của bản cũ), nên người dùng cũ không đổi hành vi.
    pub work_windows_by_tab: BTreeMap<String, crate::workwin::OnTabSwitch>,
    /// Biểu tượng nổi luôn nằm trên các cửa sổ khác. Mặc định BẬT (tệp cũ chưa có trường này cũng bật: người dùng hiện tại không đổi hành vi). Tắt thì
    /// biểu tượng là cửa sổ thường (bấm cửa sổ nào thì cửa sổ đó nổi lên, biểu tượng có thể bị che; vẫn hiện lại bằng khay, thanh tác vụ, shortcut, toast).
    pub bubble_always_on_top: bool,
    /// Thứ tự các khu ở thanh điều hướng trái (mã khu, `tab_key`) do người dùng chọn ở Cài đặt "Menu bên trái"; trống = thứ tự mặc định. Xem `crate::nav`.
    pub nav_order: Vec<String>,
    /// Các khu người dùng ẩn khỏi thanh điều hướng trái (mã khu). Luôn còn ít nhất một khu hiện (`crate::nav::resolve`).
    pub nav_hidden: Vec<String>,
    /// Bề rộng thanh điều hướng trái (logic) người dùng kéo; trống = mặc định (`panel::RAIL_LOGICAL`). Đọc qua `panel::clamp_rail`.
    pub rail_width: Option<f64>,
    /// Số chưa đọc (chat nội bộ, chat công việc) do TRANG CHAT báo lần gần nhất. Dùng làm số trên biểu tượng cho tới khi trang chat của lần
    /// chạy này báo số mới: mở app mà trang chat chưa tải xong thì không đếm lại các mục chat trong kho cục bộ (kho giữ tới 14 ngày thông
    /// báo, phần đã đọc ở web/điện thoại không tới trợ lý nên đếm lại sẽ ra "99+" rồi tụt về số thật khi chat tải xong).
    #[serde(default)]
    pub chat_unread_last: Option<(u32, u32)>,
    /// Bố cục chia khung của vùng hiển thị (`crate::split`): các khung và tỉ lệ; trống = không chia. Đọc lại qua `Split::sanitize`.
    #[serde(default)]
    pub split: crate::split::Split,
    /// Mức cỡ biểu tượng và cỡ chữ của thanh điều hướng trái (0 nhỏ, 1 vừa, 2 lớn, 3 rất lớn); trống = vừa. Đọc qua `panel::clamp_rail_level`.
    pub rail_icon_level: Option<u8>,
    pub rail_font_level: Option<u8>,
    /// Phím tắt toàn cục mở lớp cắt màn hình (chuỗi chuẩn `shot::Hotkey::label`, ví dụ `Ctrl+Alt+A`); hỏng thì dùng mặc định (`shot::hotkey_or_default`).
    pub screenshot_hotkey: String,
    /// Bật/tắt phím tắt cắt màn hình. Mặc định BẬT (tệp cũ chưa có trường này cũng bật).
    pub screenshot_hotkey_enabled: bool,
}

/// Mã khu dùng làm khoá trong tệp cài đặt (cùng mã với trang nội bộ).
pub fn tab_key(tab: crate::panel::Tab) -> &'static str {
    use crate::panel::Tab;
    match tab {
        Tab::Notification => "notification",
        Tab::Internal => "internal",
        Tab::Work => "work",
        Tab::Assistant => "assistant",
        Tab::Documents => "documents",
        Tab::Meetings => "meetings",
        Tab::Calendar => "calendar",
        Tab::Requests => "requests",
        Tab::Projects => "projects",
        Tab::Procedures => "procedures",
        Tab::Social => "social",
        Tab::Correspondence => "correspondence",
        Tab::Crm => "crm",
        Tab::Finance => "finance",
        Tab::Inventory => "inventory",
        Tab::Maintenance => "maintenance",
        Tab::Reports => "reports",
        Tab::Mail => "mail",
        Tab::Customers => "customers",
    }
}

/// Số cỡ khung nhớ tối đa (đổi màn hình nhiều lần không làm tệp phình mãi).
pub const MAX_PANEL_SIZES: usize = 16;

impl Default for Settings {
    fn default() -> Self {
        Settings {
            alerts: Alerts::default(),
            mail_alerts: true,
            paused_until: None,
            autostart: true,
            account_name: None,
            account_id: None,
            pinned: false,
            shake: true,
            bubble: None,
            panel_sizes: BTreeMap::new(),
            last_run_version: None,
            update_attempted: None,
            windows: crate::layout::WindowLayout::default(),
            work_windows_on_tab_switch: crate::workwin::OnTabSwitch::default(),
            work_windows_by_tab: BTreeMap::new(),
            bubble_always_on_top: true,
            nav_order: Vec::new(),
            nav_hidden: Vec::new(),
            rail_width: None,
            chat_unread_last: None,
            split: crate::split::Split::default(),
            rail_icon_level: None,
            rail_font_level: None,
            screenshot_hotkey: crate::shot::DEFAULT_HOTKEY.to_owned(),
            screenshot_hotkey_enabled: true,
        }
    }
}

impl Settings {
    pub fn load(path: &Path) -> Settings {
        let mut settings = fsutil::read_json::<Settings>(path).unwrap_or_default();
        settings.windows.prune_legacy();
        settings
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        let bytes = serde_json::to_vec_pretty(self).map_err(std::io::Error::other)?;
        fsutil::write_atomic(path, &bytes)
    }

    /// Thanh điều hướng trái đã làm sạch (thứ tự đầy đủ + khu ẩn) từ cài đặt đã lưu.
    pub fn nav(&self) -> crate::nav::Nav {
        crate::nav::resolve(&self.nav_order, &self.nav_hidden)
    }

    /// Lưu thứ tự/ẩn khu mà người dùng chọn (đã làm sạch: không lưu mã lạ, đủ mọi khu, còn ít nhất một khu hiện).
    pub fn set_nav(&mut self, order: &[String], hidden: &[String]) {
        let nav = crate::nav::resolve(order, hidden);
        self.nav_order = nav.order_keys();
        self.nav_hidden = nav.hidden_keys();
    }

    /// Cửa sổ chi tiết khi bấm khu `tab`: cài riêng của khu đó, không có thì giá trị chung.
    pub fn on_tab_switch_for(&self, tab: crate::panel::Tab) -> crate::workwin::OnTabSwitch {
        self.work_windows_by_tab.get(tab_key(tab)).copied().unwrap_or(self.work_windows_on_tab_switch)
    }

    pub fn alert_enabled(&self, category: Category) -> bool {
        match category {
            Category::Notification => self.alerts.notification,
            Category::Chat => self.alerts.chat,
            Category::WorkChat => self.alerts.work_chat,
        }
    }

    pub fn set_mail_alert(&mut self, enabled: bool) {
        self.mail_alerts = enabled;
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

    /// Phím tắt cắt màn hình đang lưu (đã làm sạch; chuỗi hỏng → mặc định).
    pub fn screenshot_hotkey(&self) -> crate::shot::Hotkey {
        crate::shot::hotkey_or_default(&self.screenshot_hotkey)
    }

    /// Đổi phím tắt cắt màn hình: chỉ nhận tổ hợp hợp lệ (lưu dạng chuẩn); `combo` vắng thì chỉ bật/tắt. Trả lỗi để trang hiện.
    pub fn set_screenshot_hotkey(&mut self, combo: Option<&str>, enabled: bool) -> Result<(), crate::shot::HotkeyError> {
        if let Some(combo) = combo {
            self.screenshot_hotkey = crate::shot::Hotkey::parse(combo)?.label();
        }
        self.screenshot_hotkey_enabled = enabled;
        Ok(())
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
        assert!(settings.mail_alerts, "thông báo Mail mặc định bật, kể cả tệp cũ chưa có trường này");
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
    fn co_icon_va_co_chu_thanh_trai_luu_doc_lai_va_tep_cu_la_muc_vua() {
        let dir = fsutil::temp_dir("settings-rail-look");
        let path = dir.join("settings.json");
        std::fs::write(&path, br#"{"autostart": true}"#).unwrap();
        let old = Settings::load(&path);
        assert_eq!((old.rail_icon_level, old.rail_font_level), (None, None), "tệp cũ chưa có trường");
        assert_eq!(crate::panel::clamp_rail_level(old.rail_icon_level), crate::panel::RAIL_LEVEL_DEFAULT);
        let mut settings = Settings::default();
        settings.rail_icon_level = Some(3);
        settings.rail_font_level = Some(2);
        settings.save(&path).unwrap();
        let loaded = Settings::load(&path);
        assert_eq!((loaded.rail_icon_level, loaded.rail_font_level), (Some(3), Some(2)));
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"railIconLevel\"") && text.contains("\"railFontLevel\""), "{text}");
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
        assert!(old.mail_alerts, "tệp cũ chưa có mailAlerts thì mặc định bật");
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

    #[test]
    fn tep_cu_co_khoa_panes_van_giu_cho_cua_so_cong_viec_va_cai_dat_moi_lay_mac_dinh() {
        let dir = fsutil::temp_dir("settings-panes");
        let path = dir.join("settings.json");
        std::fs::write(
            &path,
            br#"{"pinned": true, "panes": {"detached": [{"tab": "work", "open": true}], "meetingMaximized": true,
                 "rects": {"work|D1@100": {"x": 1, "y": 2, "w": 800, "h": 600}, "work-item|D1@100": {"x": 10, "y": 20, "w": 900, "h": 700}}}}"#,
        )
        .unwrap();
        let loaded = Settings::load(&path);
        assert!(loaded.pinned && loaded.windows.meeting_maximized);
        assert_eq!(loaded.windows.rects.keys().cloned().collect::<Vec<_>>(), vec!["work-item|D1@100".to_owned()], "chỗ của khu đã tách bị dọn");
        assert_eq!(loaded.work_windows_on_tab_switch, crate::workwin::OnTabSwitch::Minimize, "tệp cũ chưa có trường: tự thu nhỏ (mặc định mới)");
        assert!(loaded.bubble_always_on_top, "tệp cũ chưa có trường: biểu tượng nổi vẫn luôn nằm trên (không đổi hành vi)");
        // Người dùng chọn "Giữ nguyên" và tắt "luôn nằm trên": lưu rồi đọc lại (khoá mới `windows`).
        let mut changed = loaded.clone();
        changed.work_windows_on_tab_switch = crate::workwin::OnTabSwitch::Keep;
        changed.bubble_always_on_top = false;
        changed.save(&path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"workWindowsOnTabSwitch\": \"keep\"") && text.contains("\"bubbleAlwaysOnTop\": false") && text.contains("\"windows\""), "{text}");
        assert_eq!(Settings::load(&path), changed);
    }

    #[test]
    fn menu_ben_trai_mac_dinh_luu_doc_lai_va_tep_cu_van_doc_duoc() {
        use crate::panel::Tab;
        let dir = fsutil::temp_dir("settings-nav");
        let path = dir.join("settings.json");
        // Tệp cũ chưa có trường: thứ tự mặc định, không ẩn khu nào.
        std::fs::write(&path, br#"{"autostart": true}"#).unwrap();
        let old = Settings::load(&path);
        assert!(old.nav_order.is_empty() && old.nav_hidden.is_empty());
        assert_eq!(old.nav().order, crate::panel::ALL_TABS.to_vec());
        assert!(old.nav().hidden.is_empty());
        // Người dùng đưa Tài liệu lên đầu, ẩn Trợ lý AI và một mã rác: lưu đã làm sạch (đủ mọi khu), đọc lại đúng.
        let mut settings = Settings::default();
        settings.set_nav(&["documents".to_owned(), "bogus".to_owned(), "internal".to_owned()], &["assistant".to_owned(), "nope".to_owned()]);
        assert_eq!(settings.nav_order.len(), crate::panel::ALL_TABS.len());
        assert_eq!(settings.nav_order[0], "documents");
        assert_eq!(settings.nav_hidden, vec!["assistant".to_owned()]);
        settings.save(&path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"navOrder\"") && text.contains("\"navHidden\""), "{text}");
        let loaded = Settings::load(&path);
        assert_eq!(loaded, settings);
        assert_eq!(loaded.nav().order[0], Tab::Documents);
        assert!(loaded.nav().is_hidden(Tab::Assistant));
        // Không ẩn hết: bấm ẩn mọi khu thì vẫn còn một khu hiện.
        let all: Vec<String> = crate::panel::ALL_TABS.iter().map(|t| tab_key(*t).to_owned()).collect();
        let mut hide_all = loaded;
        hide_all.set_nav(&[], &all);
        assert_eq!(hide_all.nav_hidden.len(), crate::panel::ALL_TABS.len() - 1);
    }

    #[test]
    fn phim_tat_cat_man_hinh_mac_dinh_luu_doc_lai_va_tep_cu() {
        let dir = fsutil::temp_dir("settings-shot");
        let path = dir.join("settings.json");
        // Tệp cũ chưa có trường: phím mặc định, đang bật.
        std::fs::write(&path, br#"{"autostart": true}"#).unwrap();
        let old = Settings::load(&path);
        assert!(old.screenshot_hotkey_enabled);
        assert_eq!(old.screenshot_hotkey().label(), crate::shot::DEFAULT_HOTKEY);
        // Đổi phím (lưu dạng chuẩn), tắt, lưu rồi đọc lại.
        let mut settings = Settings::default();
        settings.set_screenshot_hotkey(Some("shift + ctrl + q"), false).unwrap();
        assert_eq!(settings.screenshot_hotkey, "Ctrl+Shift+Q");
        settings.save(&path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"screenshotHotkey\": \"Ctrl+Shift+Q\"") && text.contains("\"screenshotHotkeyEnabled\": false"), "{text}");
        assert_eq!(Settings::load(&path), settings);
        // Phím sai: không đổi gì; chỉ bật/tắt thì giữ phím.
        assert_eq!(settings.set_screenshot_hotkey(Some("Q"), true), Err(crate::shot::HotkeyError::NeedModifier));
        assert_eq!((settings.screenshot_hotkey.as_str(), settings.screenshot_hotkey_enabled), ("Ctrl+Shift+Q", false));
        settings.set_screenshot_hotkey(None, true).unwrap();
        assert_eq!((settings.screenshot_hotkey.as_str(), settings.screenshot_hotkey_enabled), ("Ctrl+Shift+Q", true));
        // Tệp sửa tay hỏng: dùng mặc định.
        std::fs::write(&path, br#"{"screenshotHotkey": "Alt+F4"}"#).unwrap();
        assert_eq!(Settings::load(&path).screenshot_hotkey().label(), crate::shot::DEFAULT_HOTKEY);
    }

    #[test]
    fn cai_dat_thu_nho_theo_tung_khu_co_gia_tri_chung_lam_mac_dinh() {
        use crate::panel::Tab;
        use crate::workwin::OnTabSwitch;
        let mut settings = Settings::default();
        // Chưa cài riêng: mọi khu theo giá trị chung (tệp cũ không đổi hành vi).
        for tab in crate::panel::ALL_TABS {
            assert_eq!(settings.on_tab_switch_for(tab), OnTabSwitch::Minimize);
        }
        settings.work_windows_by_tab.insert("internal".into(), OnTabSwitch::Keep);
        assert_eq!(settings.on_tab_switch_for(Tab::Internal), OnTabSwitch::Keep);
        assert_eq!(settings.on_tab_switch_for(Tab::Work), OnTabSwitch::Minimize, "khu khác không bị ảnh hưởng");
        // Giá trị chung đổi thì chỉ khu chưa cài riêng đổi theo.
        settings.work_windows_on_tab_switch = OnTabSwitch::Keep;
        assert_eq!(settings.on_tab_switch_for(Tab::Work), OnTabSwitch::Keep);
        settings.work_windows_by_tab.insert("work".into(), OnTabSwitch::Minimize);
        assert_eq!(settings.on_tab_switch_for(Tab::Work), OnTabSwitch::Minimize);
        let dir = std::env::temp_dir().join(format!("erp-assistant-tab-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        settings.save(&path).unwrap();
        assert_eq!(Settings::load(&path), settings, "lưu rồi đọc lại đủ cài đặt theo khu");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
