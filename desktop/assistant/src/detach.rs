//! Tách các khu của trợ lý (Thông báo, Chat nội bộ, Công việc, Trợ lý AI) ra cửa sổ riêng và gộp lại (mục 5l). Thuần, có test: bố trí
//! (khu nào đang tách, cửa sổ nào đang mở), nhớ chỗ + cỡ từng cửa sổ theo màn hình/DPI, chọn tab còn lại của khung khi tách tab đang xem,
//! và nơi mở một đoạn chat/thông báo (khung hay cửa sổ tách).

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

/// Số chỗ nhớ tối đa (khu × màn hình) để tệp cài đặt không phình mãi khi đổi màn hình nhiều lần.
pub const MAX_RECTS: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneEntry {
    pub tab: Tab,
    /// Cửa sổ đang mở (đóng bằng X thì khu vẫn tách, lần mở sau hiện lại cửa sổ riêng).
    pub open: bool,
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
                self.detached.push(PaneEntry { tab, open: true });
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

    /// Các cửa sổ cần mở lại khi trợ lý khởi động (nhớ cách bố trí).
    pub fn open_panes(&self) -> Vec<Tab> {
        ORDER.into_iter().filter(|tab| self.is_open(*tab)).collect()
    }

    /// Nhớ chỗ + cỡ của cửa sổ `tab` (vật lý) trên màn hình chứa tâm của nó.
    pub fn remember(&mut self, tab: Tab, rect: Rect, monitors: &[Monitor]) {
        let (cx, cy) = rect.center();
        let Some(monitor) = monitors.iter().find(|m| m.work.contains(cx, cy)).or_else(|| monitor_at(monitors, cx, cy)) else { return };
        let scale = monitor.scale.clamp(0.5, 8.0);
        let key = format!("{}|{}", tab_key(tab), panel_key(monitor));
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
        let near_monitor = near.and_then(|(x, y)| monitor_at(monitors, x, y));
        let candidates = near_monitor.into_iter().chain(monitors.iter().filter(|m| m.primary)).chain(monitors.iter());
        if near.is_none() {
            for monitor in candidates.clone() {
                if let Some(saved) = self.rects.get(&format!("{}|{}", tab_key(tab), panel_key(monitor))) {
                    return Some(fit(monitor, saved.x, saved.y, saved.w, saved.h));
                }
            }
        }
        let monitor = candidates.into_iter().next()?;
        let (w, h) = self
            .rects
            .get(&format!("{}|{}", tab_key(tab), panel_key(monitor)))
            .map(|saved| (saved.w, saved.h))
            .unwrap_or_else(|| default_size(tab));
        let scale = monitor.scale;
        let (pw, ph) = clamp_pane((scaled(w, scale), scaled(h, scale)), monitor);
        let (x, y) = match near {
            // Thả tab ra ngoài: cửa sổ mới có thanh tiêu đề ngay dưới con trỏ.
            Some((x, y)) => (x - pw / 2, y - scaled(16.0, scale)),
            None => (monitor.work.x + (monitor.work.w - pw) / 2, monitor.work.y + (monitor.work.h - ph) / 2),
        };
        Some(monitor.work.clamp(Rect::new(x, y, pw, ph)))
    }
}

fn clamp_pane(size: (i32, i32), monitor: &Monitor) -> (i32, i32) {
    let (min_w, min_h) = (scaled(PANE_MIN.0, monitor.scale), scaled(PANE_MIN.1, monitor.scale));
    let (w, h) = clamp_panel_size(size, monitor);
    (w.max(min_w.min(monitor.work.w)), h.max(min_h.min(monitor.work.h)))
}

fn fit(monitor: &Monitor, x: f64, y: f64, w: f64, h: f64) -> Rect {
    let scale = monitor.scale;
    let (pw, ph) = clamp_pane((scaled(w, scale), scaled(h, scale)), monitor);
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


/// Cửa sổ Windows đang được chọn, nhìn từ khung trợ lý (để quyết định khung có nằm trên cùng hay không).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Front {
    /// Chính khung trợ lý.
    Panel,
    /// Cửa sổ khác của app: cửa sổ tách riêng, hộp Lưu/hộp thoại, cửa sổ xem tệp của WebView2.
    OtherOurs,
    /// Không đổi gì: biểu tượng nổi, menu chuột phải của app (mở ra từ khung hay cửa sổ tách), hoặc không xác định.
    Neutral,
    /// Ứng dụng khác (khung tự thu nếu không ghim; nếu ở lại thì giữ như cũ).
    Outside,
}

/// Khung trợ lý có nên "luôn nằm trên" (topmost) không, `None` = giữ nguyên.
///
/// Khung bật ra từ biểu tượng nổi/khay nổi trên cùng như một hộp bật (bấm ra ngoài là thu) khi chưa ghim. Nhưng cửa sổ nào được bấm thì
/// cửa sổ đó phải lên trên: khi người dùng chọn một cửa sổ tách riêng (hoặc hộp Lưu, cửa sổ xem tệp), khung BỎ topmost và nằm ngay dưới
/// cửa sổ đó; bấm lại vào khung thì khung lại nổi lên trên (trừ khi đã ghim: ghim là cửa sổ thường). Cửa sổ tách đã bật "Luôn nằm trên"
/// thì vẫn tự là topmost của nó.
pub fn panel_topmost(pinned: bool, front: Front) -> Option<bool> {
    match front {
        Front::Panel => Some(!pinned),
        Front::OtherOurs => Some(false),
        Front::Neutral | Front::Outside => None,
    }
}

/// Bấm biểu tượng nổi khi khung đang mở nhưng đã hạ xuống dưới một cửa sổ tách (không còn topmost, chưa ghim): đưa khung LÊN lại thay vì
/// thu khung (người dùng không thấy khung nên bấm biểu tượng là muốn xem nó). Còn lại bấm biểu tượng vẫn bật/tắt khung như cũ.
pub fn bubble_raises(panel_visible: bool, panel_topmost: bool, pinned: bool) -> bool {
    panel_visible && !panel_topmost && !pinned
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cua_so_duoc_chon_nam_tren_khung_khong_de_cua_so_tach() {
        // Bấm vào cửa sổ tách / hộp Lưu / cửa sổ xem tệp: khung bỏ topmost để cửa sổ đó lên trên.
        assert_eq!(panel_topmost(false, Front::OtherOurs), Some(false));
        assert_eq!(panel_topmost(true, Front::OtherOurs), Some(false));
        // Bấm lại vào khung: nổi lại như hộp bật (chưa ghim); đã ghim thì là cửa sổ thường.
        assert_eq!(panel_topmost(false, Front::Panel), Some(true));
        assert_eq!(panel_topmost(true, Front::Panel), Some(false));
        // Menu chuột phải, biểu tượng nổi, ứng dụng khác: giữ nguyên (ứng dụng khác thì khung tự thu nếu không ghim).
        assert_eq!(panel_topmost(false, Front::Neutral), None);
        assert_eq!(panel_topmost(false, Front::Outside), None);
    }

    #[test]
    fn bam_bieu_tuong_khi_khung_bi_cua_so_tach_de_thi_dua_khung_len() {
        assert!(bubble_raises(true, false, false), "khung đang nằm dưới cửa sổ tách: đưa lên");
        assert!(!bubble_raises(true, true, false), "khung đang nổi: bấm là thu như cũ");
        assert!(!bubble_raises(false, false, false), "khung đang thu: bấm là mở như cũ");
        assert!(!bubble_raises(true, false, true), "khung đã ghim (cửa sổ thường): bấm là thu như cũ");
    }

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
}
