//! Tách các khu của trợ lý (Thông báo, Chat nội bộ, Công việc, Trợ lý AI) ra cửa sổ riêng và gộp lại (mục 5l). Thuần, có test: bố trí
//! (khu nào đang tách, cửa sổ nào đang mở/phóng to), nhớ chỗ + cỡ từng cửa sổ theo màn hình/DPI, chọn tab còn lại của khung khi tách tab
//! đang xem, và nơi mở một đoạn chat/thông báo (khung hay cửa sổ tách).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::geometry::{clamp_panel_size, monitor_at, panel_key, scaled, Monitor, Rect};
use crate::panel::Tab;

/// Thứ tự các khu trên thanh điều hướng.
pub const ORDER: [Tab; 4] = [Tab::Notification, Tab::Internal, Tab::Work, Tab::Assistant];

/// Cỡ mặc định (logic) của cửa sổ tách: Thông báo gọn như khung; chat đủ rộng cho hai cột danh sách | cuộc chat.
pub fn default_size(tab: Tab) -> (f64, f64) {
    match tab {
        Tab::Notification => (440.0, 680.0),
        Tab::Internal | Tab::Work => (860.0, 680.0),
        Tab::Assistant => (560.0, 720.0),
    }
}

/// Cỡ tối thiểu (logic) của cửa sổ tách.
pub const PANE_MIN: (f64, f64) = (360.0, 420.0);

/// Khoá nhớ chỗ + cỡ của cửa sổ họp riêng (mục 5n) trong `PaneLayout::rects` (cùng cách theo màn hình/DPI với cửa sổ tách).
pub const MEETING_KEY: &str = "meeting";
/// Cỡ mặc định (logic) của cửa sổ họp: đủ rộng cho lưới video + khung chat/người tham gia.
pub const MEETING_SIZE: (f64, f64) = (1120.0, 740.0);
/// Cỡ tối thiểu (logic) của cửa sổ họp.
pub const MEETING_MIN: (f64, f64) = (640.0, 480.0);

/// Khoá nhớ chỗ + cỡ của các cửa sổ công việc riêng (`workwin`, mục 5k): MỘT chỗ chung cho mọi cửa sổ công việc (cửa sổ mới mở theo chỗ + cỡ
/// của cửa sổ công việc đóng/di chuyển gần nhất, dịch dần để không chồng khít).
pub const WORK_KEY: &str = "work-item";
/// Cỡ mặc định (logic) của cửa sổ công việc: đủ rộng cho hai cột (nội dung | lịch sử hoạt động) của trang chi tiết.
pub const WORK_SIZE: (f64, f64) = (1040.0, 760.0);
/// Cỡ tối thiểu (logic) của cửa sổ công việc.
pub const WORK_MIN: (f64, f64) = (520.0, 480.0);

/// Số chỗ nhớ tối đa (khu × màn hình) để tệp cài đặt không phình mãi khi đổi màn hình nhiều lần.
pub const MAX_RECTS: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneEntry {
    pub tab: Tab,
    /// Cửa sổ đang mở (đóng bằng X thì khu vẫn tách, lần mở sau hiện lại cửa sổ riêng).
    pub open: bool,
    /// Lần trước cửa sổ đang phóng to: mở lại thì phóng to, "Khôi phục" về đúng chỗ + cỡ đã nhớ (`PaneLayout::rects`). Tệp cũ: không có.
    #[serde(default)]
    pub maximized: bool,
}

/// Chỗ + cỡ (logic) tính từ góc trên-trái vùng làm việc của màn hình.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PaneLayout {
    pub detached: Vec<PaneEntry>,
    /// Khoá `"<tab>|<màn hình>@<DPI>"` (`geometry::panel_key`).
    pub rects: BTreeMap<String, SavedRect>,
    /// Lần trước cửa sổ họp đang phóng to (mở họp lần sau phóng to; "Khôi phục" về chỗ + cỡ đã nhớ). Tệp cũ: không có.
    pub meeting_maximized: bool,
}

fn tab_key(tab: Tab) -> &'static str {
    match tab {
        Tab::Notification => "notification",
        Tab::Internal => "internal",
        Tab::Work => "work",
        Tab::Assistant => "assistant",
    }
}

impl PaneLayout {
    pub fn is_detached(&self, tab: Tab) -> bool {
        self.detached.iter().any(|entry| entry.tab == tab)
    }

    pub fn is_open(&self, tab: Tab) -> bool {
        self.detached.iter().any(|entry| entry.tab == tab && entry.open)
    }

    /// Tách `tab` ra cửa sổ riêng (mở). `false` nếu đã tách và đang mở (không đổi gì).
    pub fn detach(&mut self, tab: Tab) -> bool {
        match self.detached.iter_mut().find(|entry| entry.tab == tab) {
            Some(entry) if entry.open => false,
            Some(entry) => {
                entry.open = true;
                true
            }
            None => {
                self.detached.push(PaneEntry { tab, open: true, maximized: false });
                true
            }
        }
    }

    /// Gộp `tab` vào lại khung. `false` nếu khu không tách.
    pub fn attach(&mut self, tab: Tab) -> bool {
        let before = self.detached.len();
        self.detached.retain(|entry| entry.tab != tab);
        self.detached.len() != before
    }

    /// Cửa sổ tách được mở/đóng (X). Khu không tách thì bỏ qua.
    pub fn set_open(&mut self, tab: Tab, open: bool) {
        if let Some(entry) = self.detached.iter_mut().find(|entry| entry.tab == tab) {
            entry.open = open;
        }
    }

    /// Cửa sổ `tab` đang/đã phóng to (nhớ để mở lại đúng trạng thái). Khu không tách thì bỏ qua.
    pub fn set_maximized(&mut self, tab: Tab, maximized: bool) {
        if let Some(entry) = self.detached.iter_mut().find(|entry| entry.tab == tab) {
            entry.maximized = maximized;
        }
    }

    pub fn is_maximized(&self, tab: Tab) -> bool {
        self.detached.iter().any(|entry| entry.tab == tab && entry.maximized)
    }

    /// Các cửa sổ cần mở lại khi trợ lý khởi động (nhớ cách bố trí).
    pub fn open_panes(&self) -> Vec<Tab> {
        ORDER.into_iter().filter(|tab| self.is_open(*tab)).collect()
    }

    /// Nhớ chỗ + cỡ của cửa sổ `tab` (vật lý) trên màn hình chứa tâm của nó.
    pub fn remember(&mut self, tab: Tab, rect: Rect, monitors: &[Monitor]) {
        self.remember_key(tab_key(tab), rect, monitors);
    }

    /// Nhớ chỗ + cỡ của cửa sổ họp riêng.
    pub fn remember_meeting(&mut self, rect: Rect, monitors: &[Monitor]) {
        self.remember_key(MEETING_KEY, rect, monitors);
    }

    /// Nhớ chỗ + cỡ của cửa sổ công việc riêng (dùng chung cho mọi cửa sổ công việc).
    pub fn remember_work(&mut self, rect: Rect, monitors: &[Monitor]) {
        self.remember_key(WORK_KEY, rect, monitors);
    }

    fn remember_key(&mut self, name: &str, rect: Rect, monitors: &[Monitor]) {
        let (cx, cy) = rect.center();
        let Some(monitor) = monitors.iter().find(|m| m.work.contains(cx, cy)).or_else(|| monitor_at(monitors, cx, cy)) else { return };
        let scale = monitor.scale.clamp(0.5, 8.0);
        let key = format!("{name}|{}", panel_key(monitor));
        let saved = SavedRect {
            x: ((rect.x - monitor.work.x) as f64 / scale).round(),
            y: ((rect.y - monitor.work.y) as f64 / scale).round(),
            w: (rect.w as f64 / scale).round(),
            h: (rect.h as f64 / scale).round(),
        };
        self.rects.insert(key.clone(), saved);
        while self.rects.len() > MAX_RECTS {
            let Some(victim) = self.rects.keys().find(|k| **k != key).cloned() else { break };
            self.rects.remove(&victim);
        }
    }

    /// Chỗ + cỡ (vật lý) để mở cửa sổ `tab`: chỗ đã nhớ trên một màn hình đang cắm (ưu tiên màn hình chứa `near`), luôn kẹp vào vùng làm
    /// việc; chưa nhớ thì cỡ mặc định, đặt quanh `near` (chỗ thả khi kéo tab ra ngoài) hoặc giữa màn hình chính.
    pub fn rect_for(&self, tab: Tab, monitors: &[Monitor], near: Option<(i32, i32)>) -> Option<Rect> {
        self.rect_for_key(tab_key(tab), default_size(tab), PANE_MIN, monitors, near)
    }

    /// Chỗ + cỡ (vật lý) để mở cửa sổ họp riêng (chỗ đã nhớ nếu màn hình còn cắm, không thì giữa màn hình chính), luôn kẹp vào vùng làm việc.
    pub fn meeting_rect(&self, monitors: &[Monitor]) -> Option<Rect> {
        self.rect_for_key(MEETING_KEY, MEETING_SIZE, MEETING_MIN, monitors, None)
    }

    /// Chỗ + cỡ (vật lý) để mở cửa sổ công việc riêng: chỗ đã nhớ nếu màn hình còn cắm, không thì giữa màn hình chính; luôn kẹp vào vùng làm việc.
    pub fn work_rect(&self, monitors: &[Monitor]) -> Option<Rect> {
        self.rect_for_key(WORK_KEY, WORK_SIZE, WORK_MIN, monitors, None)
    }

    fn rect_for_key(&self, name: &str, default: (f64, f64), min: (f64, f64), monitors: &[Monitor], near: Option<(i32, i32)>) -> Option<Rect> {
        let near_monitor = near.and_then(|(x, y)| monitor_at(monitors, x, y));
        let candidates = near_monitor.into_iter().chain(monitors.iter().filter(|m| m.primary)).chain(monitors.iter());
        if near.is_none() {
            for monitor in candidates.clone() {
                if let Some(saved) = self.rects.get(&format!("{name}|{}", panel_key(monitor))) {
                    return Some(fit(monitor, saved.x, saved.y, saved.w, saved.h, min));
                }
            }
        }
        let monitor = candidates.into_iter().next()?;
        let (w, h) = self
            .rects
            .get(&format!("{name}|{}", panel_key(monitor)))
            .map(|saved| (saved.w, saved.h))
            .unwrap_or(default);
        let scale = monitor.scale;
        let (pw, ph) = clamp_pane((scaled(w, scale), scaled(h, scale)), monitor, min);
        let (x, y) = match near {
            // Thả tab ra ngoài: cửa sổ mới có thanh tiêu đề ngay dưới con trỏ.
            Some((x, y)) => (x - pw / 2, y - scaled(16.0, scale)),
            None => (monitor.work.x + (monitor.work.w - pw) / 2, monitor.work.y + (monitor.work.h - ph) / 2),
        };
        Some(monitor.work.clamp(Rect::new(x, y, pw, ph)))
    }
}

fn clamp_pane(size: (i32, i32), monitor: &Monitor, min: (f64, f64)) -> (i32, i32) {
    let (min_w, min_h) = (scaled(min.0, monitor.scale), scaled(min.1, monitor.scale));
    let (w, h) = clamp_panel_size(size, monitor);
    (w.max(min_w.min(monitor.work.w)), h.max(min_h.min(monitor.work.h)))
}

fn fit(monitor: &Monitor, x: f64, y: f64, w: f64, h: f64, min: (f64, f64)) -> Rect {
    let scale = monitor.scale;
    let (pw, ph) = clamp_pane((scaled(w, scale), scaled(h, scale)), monitor, min);
    monitor.work.clamp(Rect::new(monitor.work.x + scaled(x, scale), monitor.work.y + scaled(y, scale), pw, ph))
}

/// Tab mà khung nên hiện sau khi tách `detached` (đang xem): khu kế tiếp còn trong khung; khu nào cũng tách thì về Thông báo.
pub fn panel_tab_after(current: Tab, layout: &PaneLayout, assistant_available: bool) -> Tab {
    if !layout.is_detached(current) {
        return current;
    }
    ORDER
        .into_iter()
        .filter(|tab| *tab != Tab::Assistant || assistant_available)
        .find(|tab| !layout.is_detached(*tab))
        .unwrap_or(Tab::Notification)
}


#[cfg(test)]
mod tests {
    use super::*;

    fn screen(key: &str, x: i32, w: i32, h: i32, scale: f64, primary: bool) -> Monitor {
        Monitor { key: key.into(), bounds: Rect::new(x, 0, w, h), work: Rect::new(x, 0, w, h - 40), scale, primary }
    }

    #[test]
    fn tach_gop_va_nho_cua_so_dang_mo() {
        let mut layout = PaneLayout::default();
        assert!(layout.detach(Tab::Internal));
        assert!(!layout.detach(Tab::Internal), "đã tách và đang mở");
        assert!(layout.detach(Tab::Assistant));
        assert_eq!(layout.open_panes(), vec![Tab::Internal, Tab::Assistant]);
        layout.set_open(Tab::Internal, false);
        assert!(layout.is_detached(Tab::Internal) && !layout.is_open(Tab::Internal), "đóng bằng X: vẫn tách");
        assert_eq!(layout.open_panes(), vec![Tab::Assistant]);
        assert!(layout.detach(Tab::Internal), "mở lại cửa sổ đã đóng");
        assert!(layout.attach(Tab::Internal));
        assert!(!layout.attach(Tab::Internal));
        assert!(!layout.is_detached(Tab::Internal));
        // Lưu/đọc lại (settings.json).
        let json = serde_json::to_string(&layout).unwrap();
        assert_eq!(serde_json::from_str::<PaneLayout>(&json).unwrap(), layout);
        assert_eq!(serde_json::from_str::<PaneLayout>("{}").unwrap(), PaneLayout::default(), "tệp cũ không có mục này");
    }

    #[test]
    fn nho_cua_so_tach_dang_phong_to_va_doc_duoc_tep_cu() {
        let mut layout = PaneLayout::default();
        layout.detach(Tab::Work);
        assert!(!layout.is_maximized(Tab::Work));
        layout.set_maximized(Tab::Work, true);
        layout.set_maximized(Tab::Internal, true);
        assert!(layout.is_maximized(Tab::Work) && !layout.is_maximized(Tab::Internal), "khu không tách: bỏ qua");
        let json = serde_json::to_string(&layout).unwrap();
        assert!(serde_json::from_str::<PaneLayout>(&json).unwrap().is_maximized(Tab::Work));
        layout.set_maximized(Tab::Work, false);
        assert!(!layout.is_maximized(Tab::Work), "khôi phục");
        // Tệp của bản trước chưa có `maximized`: đọc được, không phóng to.
        let old: PaneLayout = serde_json::from_str(r#"{"detached":[{"tab":"work","open":true}],"rects":{}}"#).unwrap();
        assert!(old.is_open(Tab::Work) && !old.is_maximized(Tab::Work));
    }

    #[test]
    fn nho_cho_va_co_theo_man_hinh_va_dpi() {
        let monitors = vec![screen("D1", 0, 1920, 1080, 1.0, true), screen("D2", 1920, 2560, 1440, 1.5, false)];
        let mut layout = PaneLayout::default();
        layout.remember(Tab::Work, Rect::new(2000, 100, 1200, 900), &monitors);
        assert_eq!(layout.rects.get("work|D2@150"), Some(&SavedRect { x: 53.0, y: 67.0, w: 800.0, h: 600.0 }));
        assert_eq!(layout.rect_for(Tab::Work, &monitors, None), Some(Rect::new(2000, 101, 1200, 900)), "về đúng chỗ trên màn hình phụ");
        // Rút màn hình phụ: cỡ mặc định giữa màn hình chính.
        let only = vec![monitors[0].clone()];
        let rect = layout.rect_for(Tab::Work, &only, None).unwrap();
        assert_eq!((rect.w, rect.h), (860, 680));
        assert!(only[0].work.contains(rect.center().0, rect.center().1));
        // Kéo tab ra ngoài: cửa sổ mới quanh chỗ thả, không tràn màn hình.
        let rect = layout.rect_for(Tab::Notification, &only, Some((1900, 10))).unwrap();
        assert_eq!(rect.right(), 1920);
        assert_eq!(rect.y, 0);
        // Chỗ đã nhớ nằm ngoài vùng làm việc (đổi độ phân giải): kéo vào.
        layout.remember(Tab::Assistant, Rect::new(1500, 900, 560, 720), &only);
        let rect = layout.rect_for(Tab::Assistant, &[screen("D1", 0, 1280, 720, 1.0, true)], None).unwrap();
        assert!(rect.right() <= 1280 && rect.bottom() <= 680);
    }

    #[test]
    fn khong_nho_qua_nhieu_cho() {
        let monitors: Vec<Monitor> = (0..40).map(|i| screen(&format!("D{i}"), i * 2000, 1920, 1080, 1.0, i == 0)).collect();
        let mut layout = PaneLayout::default();
        for i in 0..40 {
            layout.remember(Tab::Internal, Rect::new(i * 2000 + 10, 10, 800, 600), &monitors);
        }
        assert_eq!(layout.rects.len(), MAX_RECTS);
        assert!(layout.rects.contains_key("internal|D39@100"), "giữ chỗ vừa ghi");
    }

    #[test]
    fn tach_tab_dang_xem_thi_khung_sang_tab_con_lai() {
        let mut layout = PaneLayout::default();
        layout.detach(Tab::Internal);
        assert_eq!(panel_tab_after(Tab::Internal, &layout, true), Tab::Notification);
        assert_eq!(panel_tab_after(Tab::Work, &layout, true), Tab::Work, "tab khác: giữ");
        layout.detach(Tab::Notification);
        assert_eq!(panel_tab_after(Tab::Internal, &layout, true), Tab::Work);
        layout.detach(Tab::Work);
        assert_eq!(panel_tab_after(Tab::Work, &layout, false), Tab::Notification, "không có Trợ lý AI: về Thông báo");
        assert_eq!(panel_tab_after(Tab::Work, &layout, true), Tab::Assistant);
    }

    #[test]
    fn cua_so_hop_nho_cho_co_va_phong_to_rieng() {
        let monitors = vec![screen("D1", 0, 1920, 1080, 1.0, true), screen("D2", 1920, 2560, 1440, 1.5, false)];
        let mut layout = PaneLayout::default();
        // Chưa nhớ: cỡ mặc định giữa màn hình chính.
        let rect = layout.meeting_rect(&monitors).unwrap();
        assert_eq!((rect.w, rect.h), (1120, 740));
        assert!(monitors[0].work.contains(rect.center().0, rect.center().1));
        // Nhớ trên màn hình phụ: mở lại đúng chỗ đó; không lẫn với cửa sổ tách cùng màn hình.
        layout.remember_meeting(Rect::new(2100, 100, 1500, 1000), &monitors);
        layout.remember(Tab::Internal, Rect::new(2000, 100, 1200, 900), &monitors);
        assert!(layout.rects.contains_key("meeting|D2@150") && layout.rects.contains_key("internal|D2@150"));
        let rect = layout.meeting_rect(&monitors).unwrap();
        assert!(rect.w == 1500 && (rect.h - 1000).abs() <= 1, "{rect:?}");
        // Cắm lại một màn hình: về cỡ mặc định hoặc cỡ đã nhớ giữa màn hình chính, luôn nằm trong vùng làm việc.
        let only = vec![monitors[0].clone()];
        let rect = layout.meeting_rect(&only).unwrap();
        assert!(only[0].work.contains(rect.center().0, rect.center().1) && rect.right() <= 1920 && rect.bottom() <= 1040);
        // Màn hình nhỏ hơn cỡ mặc định: kẹp vào vùng làm việc nhưng không dưới cỡ tối thiểu.
        let small = vec![screen("S", 0, 800, 600, 1.0, true)];
        let rect = PaneLayout::default().meeting_rect(&small).unwrap();
        assert!(rect.w <= 800 && rect.h <= 560 && rect.w >= 640.min(800) && rect.h >= 480.min(560));
        // Cờ phóng to: lưu và đọc lại; tệp cũ không có thì false.
        layout.meeting_maximized = true;
        let json = serde_json::to_string(&layout).unwrap();
        assert!(serde_json::from_str::<PaneLayout>(&json).unwrap().meeting_maximized);
        assert!(!serde_json::from_str::<PaneLayout>(r#"{"detached":[],"rects":{}}"#).unwrap().meeting_maximized);
    }

    #[test]
    fn cua_so_cong_viec_nho_mot_cho_chung_theo_man_hinh_va_dpi() {
        let monitors = vec![screen("D1", 0, 1920, 1080, 1.0, true), screen("D2", 1920, 2560, 1440, 1.5, false)];
        let mut layout = PaneLayout::default();
        let rect = layout.work_rect(&monitors).unwrap();
        assert_eq!((rect.w, rect.h), (1040, 760), "chưa nhớ: cỡ mặc định giữa màn hình chính");
        layout.remember_work(Rect::new(2100, 100, 1500, 1000), &monitors);
        layout.remember(Tab::Work, Rect::new(2000, 100, 1200, 900), &monitors);
        assert!(layout.rects.contains_key("work-item|D2@150") && layout.rects.contains_key("work|D2@150"), "không lẫn với cửa sổ tách khu Công việc");
        let rect = layout.work_rect(&monitors).unwrap();
        assert!(rect.w == 1500 && (rect.h - 1000).abs() <= 1, "{rect:?}");
        let only = vec![monitors[0].clone()];
        let rect = layout.work_rect(&only).unwrap();
        assert!(rect.right() <= 1920 && rect.bottom() <= 1040);
    }
}
