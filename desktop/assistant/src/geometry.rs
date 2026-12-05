//! Hình học của biểu tượng nổi và khung trợ lý (đơn vị: điểm ảnh vật lý của màn hình). Thuần, kiểm thử được: hít mép, nhớ vị trí
//! theo màn hình, kéo về vùng nhìn thấy khi màn hình đổi, đặt khung cạnh biểu tượng (lật bên khi sát mép), phân biệt kéo với bấm.

use serde::{Deserialize, Serialize};

/// Cỡ khung biểu tượng nổi ở 100% (điểm ảnh logic). Đổi cỡ biểu tượng: chỉ sửa hằng số này (hình, bóng, huy hiệu, vùng bấm, hiệu
/// ứng rung đều theo tỉ lệ).
pub const BUBBLE_LOGICAL: f64 = 64.0;
/// Thả cách mép trong khoảng này (logic) thì hít vào mép.
pub const SNAP_LOGICAL: f64 = 28.0;
/// Khoảng hở giữa biểu tượng và mép màn hình khi hít (logic).
pub const EDGE_MARGIN_LOGICAL: f64 = 6.0;
/// Khoảng cách giữa biểu tượng và khung (logic).
pub const GAP_LOGICAL: f64 = 8.0;
/// Di chuột quá ngưỡng này (logic) khi đang giữ nút thì là kéo, không phải bấm.
pub const DRAG_THRESHOLD_LOGICAL: f64 = 4.0;

pub fn scaled(logical: f64, scale: f64) -> i32 {
    (logical * scale.clamp(0.5, 8.0)).round() as i32
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Rect {
        Rect { x, y, w, h }
    }
    pub fn right(&self) -> i32 {
        self.x + self.w
    }
    pub fn bottom(&self) -> i32 {
        self.y + self.h
    }
    pub fn center(&self) -> (i32, i32) {
        (self.x + self.w / 2, self.y + self.h / 2)
    }
    pub fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.x && x < self.right() && y >= self.y && y < self.bottom()
    }
    /// Dời `inner` (giữ cỡ, cỡ lớn hơn thì cắt) cho nằm trọn trong `self`.
    pub fn clamp(&self, inner: Rect) -> Rect {
        let w = inner.w.min(self.w).max(1);
        let h = inner.h.min(self.h).max(1);
        let x = inner.x.clamp(self.x, self.right() - w);
        let y = inner.y.clamp(self.y, self.bottom() - h);
        Rect { x, y, w, h }
    }
    fn distance2(&self, x: i32, y: i32) -> i64 {
        let dx = if x < self.x { self.x - x } else if x >= self.right() { x - self.right() + 1 } else { 0 } as i64;
        let dy = if y < self.y { self.y - y } else if y >= self.bottom() { y - self.bottom() + 1 } else { 0 } as i64;
        dx * dx + dy * dy
    }
}

/// Một màn hình: `bounds` cả màn, `work` phần không bị thanh tác vụ che, `scale` = DPI/96.
#[derive(Debug, Clone, PartialEq)]
pub struct Monitor {
    /// Định danh ổn định (tên thiết bị Windows, vd `\\.\DISPLAY2`).
    pub key: String,
    pub bounds: Rect,
    pub work: Rect,
    pub scale: f64,
    pub primary: bool,
}

/// Vị trí đã nhớ của biểu tượng: màn hình nào và tâm nằm ở đâu trong vùng làm việc (tỉ lệ 0..1), để đổi độ phân giải vẫn đúng chỗ.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BubblePlace {
    pub monitor: String,
    pub fx: f64,
    pub fy: f64,
}

fn primary(monitors: &[Monitor]) -> Option<&Monitor> {
    monitors.iter().find(|m| m.primary).or_else(|| monitors.first())
}

/// Màn hình chứa điểm (hoặc gần nhất).
pub fn monitor_at(monitors: &[Monitor], x: i32, y: i32) -> Option<&Monitor> {
    monitors.iter().find(|m| m.bounds.contains(x, y)).or_else(|| monitors.iter().min_by_key(|m| m.bounds.distance2(x, y)))
}

pub fn bubble_size(scale: f64) -> i32 {
    scaled(BUBBLE_LOGICAL, scale)
}

/// Hít mép: thả gần mép trái/phải/trên/dưới của vùng làm việc thì dính vào mép (chừa một khoảng nhỏ); luôn nằm trọn trong vùng.
pub fn snap(rect: Rect, monitor: &Monitor) -> Rect {
    let work = monitor.work;
    let threshold = scaled(SNAP_LOGICAL, monitor.scale);
    let margin = scaled(EDGE_MARGIN_LOGICAL, monitor.scale);
    let mut out = work.clamp(rect);
    if out.x - work.x <= threshold {
        out.x = work.x + margin;
    } else if work.right() - out.right() <= threshold {
        out.x = work.right() - out.w - margin;
    }
    if out.y - work.y <= threshold {
        out.y = work.y + margin;
    } else if work.bottom() - out.bottom() <= threshold {
        out.y = work.bottom() - out.h - margin;
    }
    work.clamp(out)
}

/// Vị trí mặc định (lần đầu, hoặc khi màn hình chứa biểu tượng không còn): mép phải, giữa chiều cao màn hình chính.
pub fn default_place(monitors: &[Monitor]) -> Option<BubblePlace> {
    let monitor = primary(monitors)?;
    Some(BubblePlace { monitor: monitor.key.clone(), fx: 1.0, fy: 0.5 })
}

/// Đổi vị trí đã nhớ thành hình chữ nhật trên màn hình hiện có. Màn hình cũ không còn → màn hình chính. Luôn nằm trong vùng nhìn thấy.
pub fn restore(place: Option<&BubblePlace>, monitors: &[Monitor]) -> Option<Rect> {
    let fallback = default_place(monitors)?;
    let place = place.filter(|p| p.fx.is_finite() && p.fy.is_finite()).unwrap_or(&fallback);
    let monitor = monitors.iter().find(|m| m.key == place.monitor).or_else(|| primary(monitors))?;
    let size = bubble_size(monitor.scale);
    let work = monitor.work;
    let cx = work.x + ((work.w as f64) * place.fx.clamp(0.0, 1.0)).round() as i32;
    let cy = work.y + ((work.h as f64) * place.fy.clamp(0.0, 1.0)).round() as i32;
    Some(snap(Rect::new(cx - size / 2, cy - size / 2, size, size), monitor))
}

/// Ghi nhớ vị trí hiện tại (theo màn hình chứa tâm biểu tượng).
pub fn place_of(rect: Rect, monitors: &[Monitor]) -> Option<BubblePlace> {
    let (cx, cy) = rect.center();
    let monitor = monitor_at(monitors, cx, cy)?;
    let work = monitor.work;
    let fx = (cx - work.x) as f64 / work.w.max(1) as f64;
    let fy = (cy - work.y) as f64 / work.h.max(1) as f64;
    Some(BubblePlace { monitor: monitor.key.clone(), fx: fx.clamp(0.0, 1.0), fy: fy.clamp(0.0, 1.0) })
}

/// Màn hình đổi (rút màn hình phụ, đổi độ phân giải/DPI, thanh tác vụ đổi chỗ): biểu tượng không bao giờ ở ngoài vùng nhìn thấy.
/// Tâm vẫn nằm trong vùng làm việc của một màn hình → giữ chỗ (đổi cỡ theo DPI, hít mép); không thì về mép phải, giữa chiều cao
/// màn hình chính.
pub fn ensure_visible(rect: Rect, monitors: &[Monitor]) -> Option<Rect> {
    let (cx, cy) = rect.center();
    match monitors.iter().find(|m| m.work.contains(cx, cy)) {
        Some(monitor) => {
            let size = bubble_size(monitor.scale);
            Some(snap(Rect::new(cx - size / 2, cy - size / 2, size, size), monitor))
        }
        None => restore(None, monitors),
    }
}

/// Đặt khung cạnh biểu tượng: ưu tiên phía có nhiều chỗ hơn (biểu tượng ở nửa phải thì khung ở bên trái), không đủ chỗ thì lật bên;
/// theo chiều dọc canh đáy khung với đáy biểu tượng nếu biểu tượng ở nửa dưới, ngược lại canh đỉnh. Luôn nằm trọn trong vùng làm việc.
pub fn panel_beside(bubble: Rect, size: (i32, i32), monitor: &Monitor) -> Rect {
    let work = monitor.work;
    let gap = scaled(GAP_LOGICAL, monitor.scale);
    let (w, h) = (size.0.min(work.w), size.1.min(work.h));
    let room_left = bubble.x - gap - work.x;
    let room_right = work.right() - (bubble.right() + gap);
    let (cx, cy) = bubble.center();
    let prefer_left = cx >= work.x + work.w / 2;
    let left_x = bubble.x - gap - w;
    let right_x = bubble.right() + gap;
    let x = match (prefer_left, room_left >= w, room_right >= w) {
        (true, true, _) | (false, true, false) => left_x,
        (false, _, true) | (true, false, true) => right_x,
        // Không bên nào đủ: chọn bên rộng hơn (khung sẽ bị kẹp vào màn hình, có thể chồng lên biểu tượng).
        _ => {
            if room_left >= room_right {
                left_x
            } else {
                right_x
            }
        }
    };
    let y = if cy >= work.y + work.h / 2 { bubble.bottom() - h } else { bubble.y };
    work.clamp(Rect::new(x, y, w, h))
}

/// Khung mở từ khay (biểu tượng nổi đang tắt): góc dưới phải vùng làm việc của màn hình chứa con trỏ.
pub fn panel_at_corner(size: (i32, i32), monitor: &Monitor) -> Rect {
    let work = monitor.work;
    let margin = scaled(12.0, monitor.scale);
    let (w, h) = (size.0.min(work.w), size.1.min(work.h));
    work.clamp(Rect::new(work.right() - w - margin, work.bottom() - h - margin, w, h))
}

/// Cỡ khung mặc định, tối thiểu, và cỡ "phóng to" ưu tiên (điểm ảnh logic).
pub const PANEL_DEFAULT: (f64, f64) = (420.0, 640.0);
pub const PANEL_MIN: (f64, f64) = (360.0, 480.0);
pub const PANEL_LARGE: (f64, f64) = (960.0, 720.0);
/// Phóng to chiếm khoảng chừng này của vùng làm việc.
pub const PANEL_LARGE_FRACTION: f64 = 0.7;

/// Cỡ khung đã nhớ cho một màn hình ở một mức DPI (điểm ảnh logic). `maximized`: đang ở cỡ lớn; `normal` là cỡ để quay về.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelSize {
    pub w: f64,
    pub h: f64,
    #[serde(default)]
    pub maximized: bool,
    #[serde(default)]
    pub normal_w: f64,
    #[serde(default)]
    pub normal_h: f64,
}

/// Khoá nhớ cỡ khung: màn hình + DPI (vd `\\.\DISPLAY1@150`).
pub fn panel_key(monitor: &Monitor) -> String {
    format!("{}@{}", monitor.key, (monitor.scale * 100.0).round() as i64)
}

fn margin(monitor: &Monitor) -> i32 {
    scaled(8.0, monitor.scale)
}

/// Cỡ lớn nhất: vùng làm việc trừ lề.
pub fn panel_max(monitor: &Monitor) -> (i32, i32) {
    let m = margin(monitor);
    ((monitor.work.w - 2 * m).max(1), (monitor.work.h - 2 * m).max(1))
}

/// Kẹp cỡ (vật lý) vào [tối thiểu, vùng làm việc]. Màn hình nhỏ hơn cỡ tối thiểu thì theo màn hình.
pub fn clamp_panel_size(size: (i32, i32), monitor: &Monitor) -> (i32, i32) {
    let (max_w, max_h) = panel_max(monitor);
    let (min_w, min_h) = (scaled(PANEL_MIN.0, monitor.scale).min(max_w), scaled(PANEL_MIN.1, monitor.scale).min(max_h));
    (size.0.clamp(min_w, max_w), size.1.clamp(min_h, max_h))
}

/// Cỡ "phóng to": ~70% vùng làm việc, ưu tiên ít nhất 960×720 nếu vừa.
pub fn panel_large(monitor: &Monitor) -> (i32, i32) {
    let w = (monitor.work.w as f64 * PANEL_LARGE_FRACTION).round() as i32;
    let h = (monitor.work.h as f64 * PANEL_LARGE_FRACTION).round() as i32;
    clamp_panel_size((w.max(scaled(PANEL_LARGE.0, monitor.scale)), h.max(scaled(PANEL_LARGE.1, monitor.scale))), monitor)
}

/// Cỡ khung (vật lý) khi sổ ra trên `monitor`, theo cỡ đã nhớ (nếu có).
pub fn panel_size(saved: Option<&PanelSize>, monitor: &Monitor) -> (i32, i32) {
    match saved.filter(|s| s.w.is_finite() && s.h.is_finite() && s.w > 0.0 && s.h > 0.0) {
        Some(saved) => clamp_panel_size((scaled(saved.w, monitor.scale), scaled(saved.h, monitor.scale)), monitor),
        None => clamp_panel_size((scaled(PANEL_DEFAULT.0, monitor.scale), scaled(PANEL_DEFAULT.1, monitor.scale)), monitor),
    }
}

/// Cỡ "thu nhỏ" cố định (vật lý): luôn là cỡ mặc định, bất kể người dùng đã kéo thành cỡ nào.
pub fn panel_compact(monitor: &Monitor) -> (i32, i32) {
    clamp_panel_size((scaled(PANEL_DEFAULT.0, monitor.scale), scaled(PANEL_DEFAULT.1, monitor.scale)), monitor)
}

/// Cỡ (vật lý) đang gần cỡ "phóng to" hơn cỡ "thu nhỏ" (qua điểm giữa của cả hai chiều): nút Phóng to/Thu nhỏ coi khung đang ở dạng lớn.
/// Người dùng kéo tuỳ ý thì dạng nào gần hơn tính dạng đó; bấm nút luôn nhảy sang cỡ cố định của dạng còn lại.
pub fn looks_large(size: (i32, i32), monitor: &Monitor) -> bool {
    let (small, large) = (panel_compact(monitor), panel_large(monitor));
    size.0 >= (small.0 + large.0) / 2 && size.1 >= (small.1 + large.1) / 2
}

/// Người dùng kéo đổi cỡ: nhớ cỡ mới (logic); `maximized` theo việc cỡ đó gần dạng lớn hay nhỏ.
pub fn resized(size: (i32, i32), monitor: &Monitor) -> PanelSize {
    let (w, h) = clamp_panel_size(size, monitor);
    let scale = monitor.scale.clamp(0.5, 8.0);
    let maximized = looks_large((w, h), monitor);
    let (w, h) = ((w as f64 / scale).round(), (h as f64 / scale).round());
    PanelSize { w, h, maximized, normal_w: w, normal_h: h }
}

/// Bấm "Phóng to / Thu nhỏ": luôn nhảy về cỡ CỐ ĐỊNH của dạng kia (đang lớn → cỡ mặc định thu nhỏ; đang nhỏ → cỡ phóng to), không quay
/// về cỡ người dùng đã kéo. Trả trạng thái mới (để nhớ) và cỡ (vật lý) cần đặt. `large_now`: khung đang ở dạng lớn.
pub fn toggle_large(large_now: bool, monitor: &Monitor) -> (PanelSize, (i32, i32)) {
    let scale = monitor.scale.clamp(0.5, 8.0);
    let size = if large_now { panel_compact(monitor) } else { panel_large(monitor) };
    let (w, h) = ((size.0 as f64 / scale).round(), (size.1 as f64 / scale).round());
    (PanelSize { w, h, maximized: !large_now, normal_w: w, normal_h: h }, size)
}

/// Khung bị kéo ra ngoài vùng nhìn thấy (hoặc màn hình đổi): kéo vào vùng làm việc của màn hình gần nhất, kẹp cỡ.
pub fn keep_panel_visible(rect: Rect, monitors: &[Monitor]) -> Option<Rect> {
    let (cx, cy) = rect.center();
    let monitor = monitors.iter().find(|m| m.work.contains(cx, cy)).or_else(|| monitor_at(monitors, cx, cy))?;
    let (w, h) = clamp_panel_size((rect.w, rect.h), monitor);
    Some(monitor.work.clamp(Rect::new(rect.x, rect.y, w, h)))
}

/// Phân biệt kéo với bấm khi giữ nút trái trên biểu tượng.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DragTracker {
    start_cursor: (i32, i32),
    start_pos: (i32, i32),
    threshold: i32,
    dragging: bool,
}

impl DragTracker {
    pub fn press(cursor: (i32, i32), window_pos: (i32, i32), scale: f64) -> DragTracker {
        DragTracker { start_cursor: cursor, start_pos: window_pos, threshold: scaled(DRAG_THRESHOLD_LOGICAL, scale).max(2), dragging: false }
    }

    /// Chuột di chuyển: trả vị trí cửa sổ mới khi đã thành kéo.
    pub fn moved(&mut self, cursor: (i32, i32)) -> Option<(i32, i32)> {
        let (dx, dy) = (cursor.0 - self.start_cursor.0, cursor.1 - self.start_cursor.1);
        if !self.dragging && (dx.abs() > self.threshold || dy.abs() > self.threshold) {
            self.dragging = true;
        }
        self.dragging.then_some((self.start_pos.0 + dx, self.start_pos.1 + dy))
    }

    /// Nhả nút: `true` nếu là bấm (chưa kéo).
    pub fn released(&self) -> bool {
        !self.dragging
    }

    pub fn dragging(&self) -> bool {
        self.dragging
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(key: &str, x: i32, w: i32, h: i32, scale: f64, primary: bool) -> Monitor {
        // Thanh tác vụ ở dưới, cao 48 điểm logic.
        let taskbar = scaled(48.0, scale);
        Monitor { key: key.into(), bounds: Rect::new(x, 0, w, h), work: Rect::new(x, 0, w, h - taskbar), scale, primary }
    }

    #[test]
    fn co_bieu_tuong_theo_dpi() {
        assert_eq!(bubble_size(1.0), 64);
        assert_eq!(bubble_size(1.25), 80);
        assert_eq!(bubble_size(1.5), 96);
        assert_eq!(bubble_size(1.75), 112);
        assert_eq!(bubble_size(2.0), 128);
    }

    #[test]
    fn tha_gan_mep_thi_hit_vao_mep() {
        let m = screen("A", 0, 1920, 1080, 1.0, true);
        let near_right = snap(Rect::new(1920 - 56 - 20, 500, 56, 56), &m);
        assert_eq!(near_right.x, 1920 - 56 - 6);
        assert_eq!(near_right.y, 500, "giữa chiều dọc thì giữ nguyên");
        let near_left_top = snap(Rect::new(10, 5, 56, 56), &m);
        assert_eq!((near_left_top.x, near_left_top.y), (6, 6));
        let middle = snap(Rect::new(800, 400, 56, 56), &m);
        assert_eq!((middle.x, middle.y), (800, 400), "giữa màn hình thì để nguyên");
        // Kéo ra ngoài màn hình: kéo vào trong, không bị thanh tác vụ che.
        let outside = snap(Rect::new(2500, 1200, 56, 56), &m);
        assert!(m.work.clamp(outside) == outside && outside.bottom() <= 1080 - 48);
    }

    #[test]
    fn nho_vi_tri_theo_man_hinh_va_doi_do_phan_giai() {
        let monitors = vec![screen("A", 0, 1920, 1080, 1.0, true), screen("B", 1920, 2560, 1440, 1.5, false)];
        let on_b = snap(Rect::new(1920 + 2560 - 96 - 2, 600, 96, 96), &monitors[1]);
        let place = place_of(on_b, &monitors).unwrap();
        assert_eq!(place.monitor, "B");
        assert_eq!(restore(Some(&place), &monitors), Some(on_b), "khởi động lại: đúng chỗ cũ");

        // Màn hình B đổi độ phân giải: vẫn sát mép phải, cùng tỉ lệ chiều cao.
        let resized = vec![monitors[0].clone(), screen("B", 1920, 1920, 1080, 1.25, false)];
        let r = restore(Some(&place), &resized).unwrap();
        assert_eq!(r.w, 80);
        assert_eq!(r.right(), 1920 + 1920 - scaled(6.0, 1.25));
        assert!(resized[1].work.clamp(r) == r);

        // Rút màn hình B: về màn hình chính, nhìn thấy được.
        let only_a = vec![monitors[0].clone()];
        let r = restore(Some(&place), &only_a).unwrap();
        assert!(only_a[0].work.clamp(r) == r && r.w == 64);
    }

    #[test]
    fn vi_tri_mac_dinh_va_du_lieu_hong() {
        let monitors = vec![screen("B", -1920, 1920, 1080, 1.0, false), screen("A", 0, 1920, 1080, 1.0, true)];
        let r = restore(None, &monitors).unwrap();
        assert!(monitors[1].work.clamp(r) == r && r.right() == 1920 - 6, "mặc định ở mép phải màn hình chính");
        assert_eq!(r.center().1, (1080 - 48) / 2);
        let broken = BubblePlace { monitor: "A".into(), fx: f64::NAN, fy: 9.0 };
        assert!(restore(Some(&broken), &monitors).is_some());
        assert_eq!(restore(None, &[]), None);
    }

    #[test]
    fn man_hinh_doi_thi_keo_ve_vung_nhin_thay() {
        let monitors = vec![screen("A", 0, 1920, 1080, 1.0, true)];
        // Biểu tượng đang ở màn hình phụ vừa rút (x = 3000): về mép phải, giữa chiều cao màn hình chính, đúng cỡ DPI.
        let r = ensure_visible(Rect::new(3000, 500, 84, 84), &monitors).unwrap();
        assert!(monitors[0].work.clamp(r) == r);
        assert_eq!(r.w, 64);
        assert_eq!(r.right(), 1920 - 6);
        assert_eq!(r.center().1, (1080 - 48) / 2);
        // Thanh tác vụ chuyển lên che biểu tượng: về chỗ mặc định, không nằm dưới thanh tác vụ.
        let mut top_taskbar = monitors[0].clone();
        top_taskbar.work = Rect::new(0, 48, 1920, 1032);
        let r = ensure_visible(Rect::new(500, 6, 56, 56), &[top_taskbar.clone()]).unwrap();
        assert!(top_taskbar.work.clamp(r) == r);
        // Vẫn trong vùng nhìn thấy: giữ chỗ, chỉ đổi cỡ theo DPI mới.
        let mut hidpi = monitors[0].clone();
        hidpi.scale = 1.5;
        let r = ensure_visible(Rect::new(800, 400, 56, 56), &[hidpi]).unwrap();
        assert_eq!((r.w, r.center()), (96, (828, 428)));
        // Không còn màn hình nào: không có chỗ.
        assert_eq!(ensure_visible(Rect::new(0, 0, 56, 56), &[]), None);
    }

    #[test]
    fn mac_dinh_lan_dau_mep_phai_giua_chieu_cao() {
        let monitors = vec![screen("B", -1920, 1920, 1080, 1.0, false), screen("A", 0, 1920, 1080, 1.25, true)];
        let r = restore(None, &monitors).unwrap();
        assert_eq!(r.right(), 1920 - scaled(6.0, 1.25));
        assert_eq!(r.center().1, (1080 - 60) / 2);
    }

    #[test]
    fn khung_canh_bieu_tuong_lat_ben_khi_sat_mep() {
        let m = screen("A", 0, 1920, 1080, 1.0, true);
        let size = (420, 640);
        // Biểu tượng sát mép phải, nửa dưới: khung bên trái, canh đáy.
        let bubble = Rect::new(1920 - 62, 700, 56, 56);
        let p = panel_beside(bubble, size, &m);
        assert_eq!(p.right(), bubble.x - 8);
        assert_eq!(p.bottom(), bubble.bottom());
        // Sát mép trái, nửa trên: khung bên phải, canh đỉnh.
        let bubble = Rect::new(6, 100, 56, 56);
        let p = panel_beside(bubble, size, &m);
        assert_eq!(p.x, bubble.right() + 8);
        assert_eq!(p.y, 100);
        // Màn hình hẹp, không bên nào đủ: chọn bên rộng hơn và vẫn nằm trọn trong màn hình.
        let narrow = screen("N", 0, 800, 1080, 1.0, true);
        let bubble = Rect::new(300, 100, 56, 56);
        let p = panel_beside(bubble, size, &narrow);
        assert!(p.x > bubble.x && narrow.work.clamp(p) == p, "{p:?}");
        // Biểu tượng sát đỉnh, nửa dưới không có chỗ đủ cao: kẹp trong vùng làm việc.
        let bubble = Rect::new(1858, 1000, 56, 26);
        let p = panel_beside(bubble, (420, 2000), &m);
        assert!(m.work.clamp(p) == p);
    }

    #[test]
    fn khung_tu_khay_o_goc_duoi_phai() {
        let m = screen("A", 0, 1920, 1080, 1.5, true);
        let p = panel_at_corner((630, 960), &m);
        assert_eq!(p.right(), 1920 - 18);
        assert_eq!(p.bottom(), 1080 - 72 - 18);
    }

    #[test]
    fn phan_biet_keo_voi_bam() {
        let mut drag = DragTracker::press((100, 100), (80, 80), 1.0);
        assert_eq!(drag.moved((102, 103)), None, "rung tay nhẹ vẫn là bấm");
        assert!(drag.released());
        assert_eq!(drag.moved((110, 100)), Some((90, 80)));
        assert!(drag.dragging() && !drag.released());
        assert_eq!(drag.moved((101, 101)), Some((81, 81)), "đã kéo thì đi theo chuột kể cả khi quay lại gần");
        // DPI 150%: ngưỡng 6 điểm ảnh.
        let mut drag = DragTracker::press((0, 0), (0, 0), 1.5);
        assert_eq!(drag.moved((6, 0)), None);
        assert!(drag.moved((7, 0)).is_some());
    }

    #[test]
    fn man_hinh_chua_diem() {
        let monitors = vec![screen("A", 0, 1920, 1080, 1.0, true), screen("B", 1920, 1920, 1080, 1.0, false)];
        assert_eq!(monitor_at(&monitors, 2000, 10).unwrap().key, "B");
        assert_eq!(monitor_at(&monitors, -50, 10).unwrap().key, "A");
    }
    #[test]
    fn co_khung_mac_dinh_toi_thieu_toi_da() {
        let m = screen("A", 0, 1920, 1080, 1.5, true);
        assert_eq!(panel_size(None, &m), (630, 960));
        let tiny = PanelSize { w: 100.0, h: 100.0, maximized: false, normal_w: 0.0, normal_h: 0.0 };
        assert_eq!(panel_size(Some(&tiny), &m), (540, 720), "không nhỏ hơn 360x480 logic");
        let huge = PanelSize { w: 5000.0, h: 5000.0, maximized: false, normal_w: 0.0, normal_h: 0.0 };
        let (w, h) = panel_size(Some(&huge), &m);
        assert_eq!((w, h), (1920 - 24, 1080 - 72 - 24), "không lớn hơn vùng làm việc");
        let broken = PanelSize { w: f64::NAN, h: 1.0, maximized: false, normal_w: 0.0, normal_h: 0.0 };
        assert_eq!(panel_size(Some(&broken), &m), (630, 960));
    }

    #[test]
    fn nho_co_khi_keo_va_khoi_phuc_dung_co() {
        let m = screen("A", 0, 2560, 1440, 1.25, true);
        let saved = resized((1000, 800), &m);
        assert_eq!((saved.w, saved.h, saved.maximized), (800.0, 640.0, false));
        assert_eq!(panel_size(Some(&saved), &m), (1000, 800));
        // Lưu ra JSON rồi đọc lại (settings.json) vẫn y nguyên.
        let back: PanelSize = serde_json::from_str(&serde_json::to_string(&saved).unwrap()).unwrap();
        assert_eq!(back, saved);
        assert_eq!(panel_key(&m), "A@125");
    }

    #[test]
    fn phong_to_thu_nho_luon_ve_co_co_dinh() {
        let m = screen("A", 0, 1920, 1080, 1.0, true);
        // Đang nhỏ (dù người dùng kéo thành cỡ nào gần dạng nhỏ) → bấm là nhảy sang cỡ phóng to cố định.
        let dragged = resized((500, 700), &m);
        assert!(!dragged.maximized);
        let (large, size) = toggle_large(dragged.maximized, &m);
        assert!(large.maximized);
        assert_eq!(size, (1344, 722), "70% vùng làm việc (lớn hơn 960x720)");
        assert_eq!(panel_size(Some(&large), &m), size, "mở lại vẫn ở cỡ lớn");
        // Đang lớn → bấm là về cỡ MẶC ĐỊNH thu nhỏ, không phải cỡ 500x700 người dùng đã kéo trước đó.
        let (compact, size) = toggle_large(large.maximized, &m);
        assert!(!compact.maximized);
        assert_eq!(size, (420, 640));
        assert_eq!(panel_size(Some(&compact), &m), size);
        // Người dùng kéo gần cỡ lớn → coi là lớn, bấm là về cỡ nhỏ cố định; kéo gần cỡ nhỏ → bấm là phóng to cố định.
        assert!(resized((1200, 700), &m).maximized);
        assert_eq!(toggle_large(resized((1200, 700), &m).maximized, &m).1, (420, 640));
        assert!(!resized((600, 650), &m).maximized);
        assert_eq!(toggle_large(resized((600, 650), &m).maximized, &m).1, (1344, 722));
        // Màn hình nhỏ: phóng to không tràn ra ngoài.
        let small = screen("S", 0, 1366, 768, 1.0, true);
        let (_, size) = toggle_large(false, &small);
        assert_eq!(size, (960, 768 - 48 - 16), "960 vừa thì giữ 960; cao thì theo vùng làm việc");
        // DPI cao: cỡ nhỏ cố định vẫn là 420x640 logic.
        let hi = screen("H", 0, 2560, 1440, 1.5, true);
        assert_eq!(toggle_large(true, &hi).1, (630, 960));
    }

    #[test]
    fn khung_keo_ra_ngoai_thi_keo_vao() {
        let monitors = vec![screen("A", 0, 1920, 1080, 1.0, true)];
        let r = keep_panel_visible(Rect::new(1700, 900, 420, 640), &monitors).unwrap();
        assert!(monitors[0].work.clamp(r) == r);
        assert_eq!((r.w, r.h), (420, 640));
        let r = keep_panel_visible(Rect::new(4000, -500, 3000, 3000), &monitors).unwrap();
        assert!(monitors[0].work.clamp(r) == r);
        // Khung cỡ lớn mở cạnh biểu tượng sát mép phải: neo về bên trái, không tràn.
        let bubble = Rect::new(1858, 500, 56, 56);
        let p = panel_beside(bubble, (1344, 722), &monitors[0]);
        assert!(monitors[0].work.clamp(p) == p && p.right() <= bubble.x);
    }

    #[test]
    fn bieu_tuong_to_len_van_dung_cho_cu_va_khong_lot_ra_ngoai() {
        // Vị trí lưu từ bản 56px (tâm sát mép phải, gần đáy): bản 64px giữ tâm/mép, nằm trọn trong vùng làm việc.
        for scale in [1.0, 1.25, 1.5, 1.75, 2.0] {
            let taskbar = scaled(48.0, scale);
            let m = Monitor { key: "A".into(), bounds: Rect::new(0, 0, 1920, 1080), work: Rect::new(0, 0, 1920, 1080 - taskbar), scale, primary: true };
            for (fx, fy) in [(1.0, 0.5), (1.0, 1.0), (0.0, 0.0), (0.5, 0.98)] {
                let r = restore(Some(&BubblePlace { monitor: "A".into(), fx, fy }), &[m.clone()]).unwrap();
                assert_eq!(r.w, bubble_size(scale));
                assert!(m.work.clamp(r) == r, "{scale} {fx} {fy}: {r:?}");
            }
            let right = restore(Some(&BubblePlace { monitor: "A".into(), fx: 1.0, fy: 0.5 }), &[m.clone()]).unwrap();
            assert_eq!(right.right(), 1920 - scaled(6.0, scale), "vẫn hít mép phải");
        }
    }
}
