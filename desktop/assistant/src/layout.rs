//! Nhớ chỗ + cỡ các cửa sổ riêng của trợ lý (cửa sổ công việc/thông báo `workwin`, mục 5k; cửa sổ họp, mục 5n) theo màn hình/DPI. Thuần, có test.
//! (Trước đây module này là `detach` và còn lo cho "cửa sổ tách khu"; tính năng đó đã bỏ, chỉ giữ phần nhớ bố trí.)

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::geometry::{clamp_panel_size, monitor_at, panel_key, scaled, Monitor, Rect};

/// Khoá nhớ chỗ + cỡ của cửa sổ họp riêng (mục 5n) trong `WindowLayout::rects` (theo màn hình/DPI).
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

/// Số chỗ nhớ tối đa (loại cửa sổ × màn hình) để tệp cài đặt không phình mãi khi đổi màn hình nhiều lần.
pub const MAX_RECTS: usize = 32;

/// Chỗ + cỡ (logic) tính từ góc trên-trái vùng làm việc của màn hình.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Bố trí đã nhớ. Tệp cũ (trước khi bỏ cửa sổ tách) có thêm `detached` và các chỗ `notification|…`, `internal|…`...: đọc được, trường lạ bị
/// bỏ qua và chỗ của khu cũ bị dọn bởi `prune_legacy`.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WindowLayout {
    /// Khoá `"<loại cửa sổ>|<màn hình>@<DPI>"` (`geometry::panel_key`); loại: `meeting`, `work-item`.
    pub rects: BTreeMap<String, SavedRect>,
    /// Lần trước cửa sổ họp đang phóng to (mở họp lần sau phóng to; "Khôi phục" về chỗ + cỡ đã nhớ). Tệp cũ: không có.
    pub meeting_maximized: bool,
}

impl WindowLayout {
    /// Bỏ các chỗ đã nhớ của cửa sổ tách khu (tính năng đã bỏ): chỉ giữ khoá của cửa sổ họp và cửa sổ công việc.
    pub fn prune_legacy(&mut self) {
        self.rects.retain(|key, _| key.starts_with(&format!("{MEETING_KEY}|")) || key.starts_with(&format!("{WORK_KEY}|")));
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

    /// Chỗ + cỡ (vật lý) để mở cửa sổ họp riêng (chỗ đã nhớ nếu màn hình còn cắm, không thì giữa màn hình chính), luôn kẹp vào vùng làm việc.
    pub fn meeting_rect(&self, monitors: &[Monitor]) -> Option<Rect> {
        self.rect_for_key(MEETING_KEY, MEETING_SIZE, MEETING_MIN, monitors)
    }

    /// Chỗ + cỡ (vật lý) để mở cửa sổ công việc riêng: chỗ đã nhớ nếu màn hình còn cắm, không thì giữa màn hình chính; luôn kẹp vào vùng làm việc.
    pub fn work_rect(&self, monitors: &[Monitor]) -> Option<Rect> {
        self.rect_for_key(WORK_KEY, WORK_SIZE, WORK_MIN, monitors)
    }

    fn rect_for_key(&self, name: &str, default: (f64, f64), min: (f64, f64), monitors: &[Monitor]) -> Option<Rect> {
        let candidates = monitors.iter().filter(|m| m.primary).chain(monitors.iter());
        for monitor in candidates.clone() {
            if let Some(saved) = self.rects.get(&format!("{name}|{}", panel_key(monitor))) {
                return Some(fit(monitor, saved.x, saved.y, saved.w, saved.h, min));
            }
        }
        let monitor = candidates.into_iter().next()?;
        let scale = monitor.scale;
        let (pw, ph) = clamp_pane((scaled(default.0, scale), scaled(default.1, scale)), monitor, min);
        let (x, y) = (monitor.work.x + (monitor.work.w - pw) / 2, monitor.work.y + (monitor.work.h - ph) / 2);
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

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(key: &str, x: i32, w: i32, h: i32, scale: f64, primary: bool) -> Monitor {
        Monitor { key: key.into(), bounds: Rect::new(x, 0, w, h), work: Rect::new(x, 0, w, h - 40), scale, primary }
    }

    #[test]
    fn cua_so_hop_nho_cho_co_va_phong_to_rieng() {
        let monitors = vec![screen("D1", 0, 1920, 1080, 1.0, true), screen("D2", 1920, 2560, 1440, 1.5, false)];
        let mut layout = WindowLayout::default();
        // Chưa nhớ: cỡ mặc định giữa màn hình chính.
        let rect = layout.meeting_rect(&monitors).unwrap();
        assert_eq!((rect.w, rect.h), (1120, 740));
        assert!(monitors[0].work.contains(rect.center().0, rect.center().1));
        // Nhớ trên màn hình phụ: mở lại đúng chỗ đó; không lẫn với cửa sổ công việc cùng màn hình.
        layout.remember_meeting(Rect::new(2100, 100, 1500, 1000), &monitors);
        layout.remember_work(Rect::new(2000, 100, 1200, 900), &monitors);
        assert!(layout.rects.contains_key("meeting|D2@150") && layout.rects.contains_key("work-item|D2@150"));
        let rect = layout.meeting_rect(&monitors).unwrap();
        assert!(rect.w == 1500 && (rect.h - 1000).abs() <= 1, "{rect:?}");
        // Cắm lại một màn hình: về cỡ mặc định hoặc cỡ đã nhớ giữa màn hình chính, luôn nằm trong vùng làm việc.
        let only = vec![monitors[0].clone()];
        let rect = layout.meeting_rect(&only).unwrap();
        assert!(only[0].work.contains(rect.center().0, rect.center().1) && rect.right() <= 1920 && rect.bottom() <= 1040);
        // Màn hình nhỏ hơn cỡ mặc định: kẹp vào vùng làm việc nhưng không dưới cỡ tối thiểu.
        let small = vec![screen("S", 0, 800, 600, 1.0, true)];
        let rect = WindowLayout::default().meeting_rect(&small).unwrap();
        assert!(rect.w <= 800 && rect.h <= 560 && rect.w >= 640.min(800) && rect.h >= 480.min(560));
        // Cờ phóng to: lưu và đọc lại; tệp cũ không có thì false.
        layout.meeting_maximized = true;
        let json = serde_json::to_string(&layout).unwrap();
        assert!(serde_json::from_str::<WindowLayout>(&json).unwrap().meeting_maximized);
        assert!(!serde_json::from_str::<WindowLayout>(r#"{"rects":{}}"#).unwrap().meeting_maximized);
    }

    #[test]
    fn cua_so_cong_viec_nho_mot_cho_chung_theo_man_hinh_va_dpi() {
        let monitors = vec![screen("D1", 0, 1920, 1080, 1.0, true), screen("D2", 1920, 2560, 1440, 1.5, false)];
        let mut layout = WindowLayout::default();
        let rect = layout.work_rect(&monitors).unwrap();
        assert_eq!((rect.w, rect.h), (1040, 760), "chưa nhớ: cỡ mặc định giữa màn hình chính");
        layout.remember_work(Rect::new(2100, 100, 1500, 1000), &monitors);
        assert_eq!(layout.rects.get("work-item|D2@150"), Some(&SavedRect { x: 120.0, y: 67.0, w: 1000.0, h: 667.0 }));
        let rect = layout.work_rect(&monitors).unwrap();
        assert!(rect.w == 1500 && (rect.h - 1000).abs() <= 1, "{rect:?}");
        let only = vec![monitors[0].clone()];
        let rect = layout.work_rect(&only).unwrap();
        assert!(rect.right() <= 1920 && rect.bottom() <= 1040);
        // Chỗ đã nhớ nằm ngoài vùng làm việc (đổi độ phân giải): kéo vào.
        let mut far = WindowLayout::default();
        far.remember_work(Rect::new(1500, 900, 1040, 760), &only);
        let rect = far.work_rect(&[screen("D1", 0, 1280, 720, 1.0, true)]).unwrap();
        assert!(rect.right() <= 1280 && rect.bottom() <= 680);
    }

    #[test]
    fn khong_nho_qua_nhieu_cho() {
        let monitors: Vec<Monitor> = (0..40).map(|i| screen(&format!("D{i}"), i * 2000, 1920, 1080, 1.0, i == 0)).collect();
        let mut layout = WindowLayout::default();
        for i in 0..40 {
            layout.remember_work(Rect::new(i * 2000 + 10, 10, 800, 600), &monitors);
        }
        assert_eq!(layout.rects.len(), MAX_RECTS);
        assert!(layout.rects.contains_key("work-item|D39@100"), "giữ chỗ vừa ghi");
    }

    #[test]
    fn tep_cu_con_khu_tach_van_doc_duoc_va_chi_giu_cho_cua_so_cong_viec_va_hop() {
        let old = r#"{"detached":[{"tab":"work","open":true,"maximized":true}],"meetingMaximized":true,
            "rects":{"work|D1@100":{"x":1.0,"y":2.0,"w":800.0,"h":600.0},"internal|D1@100":{"x":1.0,"y":2.0,"w":800.0,"h":600.0},
                     "work-item|D1@100":{"x":10.0,"y":20.0,"w":900.0,"h":700.0},"meeting|D1@100":{"x":5.0,"y":6.0,"w":1100.0,"h":700.0}}}"#;
        let mut layout: WindowLayout = serde_json::from_str(old).unwrap();
        assert!(layout.meeting_maximized);
        assert_eq!(layout.rects.len(), 4);
        layout.prune_legacy();
        assert_eq!(layout.rects.keys().cloned().collect::<Vec<_>>(), vec!["meeting|D1@100".to_owned(), "work-item|D1@100".to_owned()]);
    }
}
