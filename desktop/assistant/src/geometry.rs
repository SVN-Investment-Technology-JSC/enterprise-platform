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
    /// Gần như trùng `other` (mỗi cạnh lệch không quá `tolerance` điểm ảnh): Windows có thể làm tròn chỗ/cỡ vài điểm ảnh khi đặt.
    pub fn near(&self, other: Rect, tolerance: i32) -> bool {
        (self.x - other.x).abs() <= tolerance && (self.y - other.y).abs() <= tolerance && (self.w - other.w).abs() <= tolerance && (self.h - other.h).abs() <= tolerance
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

/// Cỡ khung mặc định, tối thiểu, và cỡ cửa sổ làm việc (điểm ảnh logic). Phóng to / khôi phục là của hệ điều hành (kín vùng làm việc, về
/// đúng cỡ + chỗ trước đó); `PANEL_WORK` chỉ là cỡ tối thiểu để mở trang xử lý ở dạng danh sách | nội dung (mục 4c), không phải nút.
pub const PANEL_DEFAULT: (f64, f64) = (420.0, 640.0);
pub const PANEL_MIN: (f64, f64) = (360.0, 480.0);
pub const PANEL_WORK: (f64, f64) = (960.0, 720.0);
/// Cửa sổ làm việc chiếm khoảng chừng này của vùng làm việc (nếu lớn hơn `PANEL_WORK`).
pub const PANEL_WORK_FRACTION: f64 = 0.7;

/// Cỡ + chỗ ĐÃ NHỚ của khung ở trạng thái thường, theo một màn hình ở một mức DPI (điểm ảnh logic). `w`/`h`: cỡ khung chat (không tính khung
/// chi tiết) khi KHÔNG phóng to; `x`/`y`: góc trên trái so với góc trên trái vùng làm việc của màn hình đó (chưa có: sổ khung cạnh biểu tượng
/// nổi); `zoomed`: lần trước khung đang phóng to (mở lại thì phóng to, "Khôi phục" vẫn về đúng `w`×`h` tại `x`,`y`).
///
/// Tệp cài đặt cũ có thêm `maximized`, `normalW`, `normalH` (cơ chế hai cỡ cố định đã bỏ): đọc được, bỏ qua các trường đó.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelSize {
    pub w: f64,
    pub h: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    #[serde(default)]
    pub zoomed: bool,
}

/// Khoá nhớ cỡ khung: màn hình + DPI (vd `\\.\DISPLAY1@150`).
pub fn panel_key(monitor: &Monitor) -> String {
    format!("{}@{}", monitor.key, (monitor.scale * 100.0).round() as i64)
}

fn margin(monitor: &Monitor) -> i32 {
    scaled(8.0, monitor.scale)
}

/// Cỡ lớn nhất của cửa sổ thường: vùng làm việc trừ lề.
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

/// Cỡ cửa sổ làm việc (vật lý): ~70% vùng làm việc, ít nhất 960×720 logic nếu vừa. Chỉ dùng khi mở trang xử lý trong khung nhỏ (mục 4c).
pub fn work_size(monitor: &Monitor) -> (i32, i32) {
    let w = (monitor.work.w as f64 * PANEL_WORK_FRACTION).round() as i32;
    let h = (monitor.work.h as f64 * PANEL_WORK_FRACTION).round() as i32;
    clamp_panel_size((w.max(scaled(PANEL_WORK.0, monitor.scale)), h.max(scaled(PANEL_WORK.1, monitor.scale))), monitor)
}

/// Cỡ khung (vật lý) khi sổ ra trên `monitor`, theo cỡ đã nhớ (nếu có).
pub fn panel_size(saved: Option<&PanelSize>, monitor: &Monitor) -> (i32, i32) {
    match saved.filter(|s| s.w.is_finite() && s.h.is_finite() && s.w > 0.0 && s.h > 0.0) {
        Some(saved) => clamp_panel_size((scaled(saved.w, monitor.scale), scaled(saved.h, monitor.scale)), monitor),
        None => clamp_panel_size((scaled(PANEL_DEFAULT.0, monitor.scale), scaled(PANEL_DEFAULT.1, monitor.scale)), monitor),
    }
}

/// Ghi nhớ khung ở trạng thái thường: `chat` là cỡ khung chat (vật lý), `window` chỗ + cỡ cửa sổ (vật lý). Chỉ gọi khi cửa sổ KHÔNG phóng to
/// và không thu nhỏ (khi đó chỗ/cỡ đọc được là của trạng thái khác, nhớ vào sẽ làm hỏng cỡ "Khôi phục").
pub fn remember_panel(chat: (i32, i32), window: Rect, monitor: &Monitor, zoomed: bool) -> PanelSize {
    let (w, h) = clamp_panel_size(chat, monitor);
    let scale = monitor.scale.clamp(0.5, 8.0);
    PanelSize {
        w: (w as f64 / scale).round(),
        h: (h as f64 / scale).round(),
        x: Some(((window.x - monitor.work.x) as f64 / scale).round()),
        y: Some(((window.y - monitor.work.y) as f64 / scale).round()),
        zoomed,
    }
}

/// Phóng to / khôi phục: chỉ đổi cờ `zoomed`, giữ cỡ + chỗ đã nhớ (đang phóng to thì không đọc được cỡ thường từ cửa sổ). Chưa nhớ gì thì
/// dùng cỡ mặc định (mở lại sẽ cạnh biểu tượng nổi).
pub fn with_zoomed(saved: Option<&PanelSize>, zoomed: bool) -> PanelSize {
    match saved {
        Some(saved) => PanelSize { zoomed, ..*saved },
        None => PanelSize { w: PANEL_DEFAULT.0, h: PANEL_DEFAULT.1, x: None, y: None, zoomed },
    }
}

/// Các mục cần ghi khi khung vừa phóng to / khôi phục trên màn hình `key`: mục của màn hình đó đổi cờ `zoomed`; mọi mục khác đang còn cờ
/// `zoomed` bị xoá (một cửa sổ chỉ phóng to ở một nơi, kéo cửa sổ phóng to sang màn hình khác rồi khôi phục không để sót cờ ở màn hình cũ,
/// nếu không lần mở sau sẽ tự phóng to nhầm).
pub fn zoom_updates(saved: &std::collections::BTreeMap<String, PanelSize>, key: &str, zoomed: bool) -> Vec<(String, PanelSize)> {
    let mut updates = Vec::new();
    let current = saved.get(key);
    if current.map(|s| s.zoomed) != Some(zoomed) && !(current.is_none() && !zoomed) {
        updates.push((key.to_owned(), with_zoomed(current, zoomed)));
    }
    for (other, size) in saved {
        if other != key && size.zoomed {
            updates.push((other.clone(), with_zoomed(Some(size), false)));
        }
    }
    updates
}

/// Chỗ + cỡ của khung khi sổ ra LẦN ĐẦU sau khi chạy app: chỗ đã nhớ (kẹp trong vùng làm việc, kể cả khi độ phân giải đổi) nếu có; chưa thì
/// cạnh biểu tượng nổi (lật bên khi sát mép) hoặc góc dưới phải khi không có biểu tượng. Các lần sổ lại sau đó giữ chỗ hiện tại của cửa sổ.
pub fn panel_open_rect(saved: Option<&PanelSize>, bubble: Option<Rect>, monitor: &Monitor) -> Rect {
    let size = panel_size(saved, monitor);
    let place = saved.and_then(|s| match (s.x, s.y) {
        (Some(x), Some(y)) if x.is_finite() && y.is_finite() && x.abs() < 1e5 && y.abs() < 1e5 => Some((x, y)),
        _ => None,
    });
    match (place, bubble) {
        (Some((x, y)), _) => monitor.work.clamp(Rect::new(monitor.work.x + scaled(x, monitor.scale), monitor.work.y + scaled(y, monitor.scale), size.0, size.1)),
        (None, Some(bubble)) => panel_beside(bubble, size, monitor),
        (None, None) => panel_at_corner(size, monitor),
    }
}

/// Mở trang xử lý (danh sách | nội dung, mục 4c) khi khung đang ở trạng thái thường mà nhỏ hơn `work_size`: nới ra đủ chỗ (quanh tâm cũ,
/// trong vùng làm việc). `None` nếu đã đủ lớn.
pub fn grow_for_work(current: Rect, monitor: &Monitor) -> Option<Rect> {
    let (want_w, want_h) = work_size(monitor);
    if current.w >= want_w && current.h >= want_h {
        return None;
    }
    let (w, h) = (current.w.max(want_w), current.h.max(want_h));
    let (cx, cy) = current.center();
    let target = monitor.work.clamp(Rect::new(cx - w / 2, cy - h / 2, w, h));
    (target != current).then_some(target)
}

/// Đóng trang xử lý sau khi khung tự nới (`grow_for_work`): về cỡ + chỗ cũ, NHƯNG chỉ khi người dùng chưa đụng vào cửa sổ (đúng chỗ + cỡ đã
/// nới, sai số vài điểm ảnh); đã kéo/đổi cỡ thì giữ nguyên ý người dùng.
pub fn shrink_after_work(previous: Rect, grown: Rect, current: Rect) -> Option<Rect> {
    (current.near(grown, 2) && !previous.near(grown, 2)).then_some(previous)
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
        let tiny = PanelSize { w: 100.0, h: 100.0, x: None, y: None, zoomed: false };
        assert_eq!(panel_size(Some(&tiny), &m), (540, 720), "không nhỏ hơn 360x480 logic");
        let huge = PanelSize { w: 5000.0, h: 5000.0, x: None, y: None, zoomed: false };
        let (w, h) = panel_size(Some(&huge), &m);
        assert_eq!((w, h), (1920 - 24, 1080 - 72 - 24), "không lớn hơn vùng làm việc");
        let broken = PanelSize { w: f64::NAN, h: 1.0, x: None, y: None, zoomed: false };
        assert_eq!(panel_size(Some(&broken), &m), (630, 960));
    }

    #[test]
    fn nho_co_cho_va_phong_to_khi_dong_mo_lai() {
        let m = screen("A", 0, 2560, 1440, 1.25, true);
        // Người dùng kéo khung chat thành 1000x800 vật lý, đặt ở (300, 200): nhớ theo logic, mở lại đúng cỡ + chỗ.
        let saved = remember_panel((1000, 800), Rect::new(300, 200, 1000, 800), &m, false);
        assert_eq!((saved.w, saved.h, saved.x, saved.y, saved.zoomed), (800.0, 640.0, Some(240.0), Some(160.0), false));
        assert_eq!(panel_size(Some(&saved), &m), (1000, 800));
        assert_eq!(panel_open_rect(Some(&saved), None, &m), Rect::new(300, 200, 1000, 800));
        // Lưu ra JSON rồi đọc lại (settings.json) vẫn y nguyên.
        let back: PanelSize = serde_json::from_str(&serde_json::to_string(&saved).unwrap()).unwrap();
        assert_eq!(back, saved);
        assert_eq!(panel_key(&m), "A@125");
        // Phóng to: chỉ đổi cờ, cỡ + chỗ thường giữ nguyên (khôi phục về đúng chỗ cũ, kể cả sau khi mở lại app).
        let zoomed = with_zoomed(Some(&saved), true);
        assert!(zoomed.zoomed);
        assert_eq!((zoomed.w, zoomed.h, zoomed.x, zoomed.y), (800.0, 640.0, Some(240.0), Some(160.0)));
        assert_eq!(panel_open_rect(Some(&zoomed), None, &m), Rect::new(300, 200, 1000, 800));
        assert!(!with_zoomed(Some(&zoomed), false).zoomed);
        // Chưa nhớ gì mà phóng to: cỡ mặc định, chưa có chỗ (mở lại cạnh biểu tượng).
        let fresh = with_zoomed(None, true);
        assert_eq!((fresh.w, fresh.h, fresh.x, fresh.y, fresh.zoomed), (420.0, 640.0, None, None, true));
    }

    #[test]
    fn co_phong_to_chi_o_mot_man_hinh() {
        use std::collections::BTreeMap;
        let normal = PanelSize { w: 420.0, h: 640.0, x: Some(10.0), y: Some(20.0), zoomed: false };
        let zoomed = PanelSize { zoomed: true, ..normal };
        let mut saved = BTreeMap::new();
        saved.insert("A@100".to_owned(), zoomed);
        saved.insert("B@100".to_owned(), normal);
        // Phóng to trên B: B bật cờ, A (còn cờ từ trước) bị xoá.
        let updates = zoom_updates(&saved, "B@100", true);
        assert_eq!(updates, vec![("B@100".to_owned(), zoomed), ("A@100".to_owned(), normal)]);
        // Khôi phục trên B (kéo cửa sổ phóng to từ A sang B rồi thả): A vẫn bị xoá cờ, B không đổi.
        assert_eq!(zoom_updates(&saved, "B@100", false), vec![("A@100".to_owned(), normal)]);
        // Không có gì đổi: không ghi.
        saved.insert("A@100".to_owned(), normal);
        assert!(zoom_updates(&saved, "B@100", false).is_empty());
        // Chưa nhớ gì mà phóng to: tạo mục mới; chưa nhớ gì mà khôi phục: không tạo (chỗ/cỡ thường sẽ được ghi sau).
        let fresh = zoom_updates(&BTreeMap::new(), "C@100", true);
        assert_eq!(fresh.len(), 1);
        assert!(fresh[0].1.zoomed);
        assert!(zoom_updates(&BTreeMap::new(), "C@100", false).is_empty());
    }

    #[test]
    fn mo_lan_dau_canh_bieu_tuong_chua_nho_cho_thi_theo_bieu_tuong() {
        let m = screen("A", 0, 1920, 1080, 1.0, true);
        let bubble = Rect::new(1920 - 70, 500, 64, 64);
        let beside = panel_open_rect(None, Some(bubble), &m);
        assert_eq!(beside, panel_beside(bubble, (420, 640), &m));
        // Có cỡ mà chưa có chỗ (tệp cài đặt cũ): cỡ theo đã nhớ, chỗ cạnh biểu tượng.
        let only_size = PanelSize { w: 500.0, h: 600.0, x: None, y: None, zoomed: false };
        let r = panel_open_rect(Some(&only_size), Some(bubble), &m);
        assert_eq!((r.w, r.h), (500, 600));
        assert_eq!(r.right(), bubble.x - 8);
        // Không có biểu tượng: góc dưới phải.
        let r = panel_open_rect(None, None, &m);
        assert_eq!((r.right(), r.bottom()), (1920 - 12, 1080 - 48 - 12));
        // Chỗ đã nhớ nằm ngoài vùng làm việc (đổi độ phân giải): kéo vào, không tràn.
        let off = PanelSize { w: 420.0, h: 640.0, x: Some(5000.0), y: Some(-300.0), zoomed: false };
        let r = panel_open_rect(Some(&off), Some(bubble), &m);
        assert!(m.work.clamp(r) == r);
        // Dữ liệu hỏng (NaN, quá lớn): về cạnh biểu tượng.
        let bad = PanelSize { w: 420.0, h: 640.0, x: Some(f64::NAN), y: Some(1.0), zoomed: false };
        assert_eq!(panel_open_rect(Some(&bad), Some(bubble), &m), beside);
        let huge = PanelSize { w: 420.0, h: 640.0, x: Some(1e12), y: Some(1.0), zoomed: false };
        assert_eq!(panel_open_rect(Some(&huge), Some(bubble), &m), beside);
    }

    #[test]
    fn doc_duoc_tep_cai_dat_cu_co_hai_co_co_dinh() {
        // Bản cũ lưu `maximized`, `normalW`, `normalH`: đọc được, bỏ qua; cỡ cũ vẫn dùng làm cỡ thường, không phóng to khi mở.
        let old: PanelSize = serde_json::from_str(r#"{"w":1344,"h":722,"maximized":true,"normalW":420,"normalH":640}"#).unwrap();
        assert_eq!((old.w, old.h, old.x, old.y, old.zoomed), (1344.0, 722.0, None, None, false));
        let older: PanelSize = serde_json::from_str(r#"{"w":420,"h":640}"#).unwrap();
        assert!(!older.zoomed);
        // Ghi ra không còn các trường cũ và không ghi chỗ khi chưa có.
        let json = serde_json::to_string(&older).unwrap();
        assert!(!json.contains("maximized") && !json.contains("normalW") && !json.contains("\"x\""), "{json}");
    }

    #[test]
    fn cua_so_lam_viec_chi_noi_khi_nho_hon_va_thu_ve_khi_chua_dung_vao() {
        let m = screen("A", 0, 1920, 1080, 1.0, true);
        assert_eq!(work_size(&m), (1344, 722), "70% vùng làm việc (lớn hơn 960x720)");
        let small = screen("S", 0, 1366, 768, 1.0, true);
        assert_eq!(work_size(&small), (960, 768 - 48 - 16), "960 vừa thì giữ 960; cao thì theo vùng làm việc");
        let hi = screen("H", 0, 2560, 1440, 1.5, true);
        assert_eq!(work_size(&hi), (1792, 1080), "tối thiểu 960x720 logic ở DPI 150%");
        // Khung nhỏ: nới quanh tâm cũ, nằm trọn trong vùng làm việc.
        let previous = Rect::new(1400, 300, 420, 640);
        let grown = grow_for_work(previous, &m).unwrap();
        assert_eq!((grown.w, grown.h), (1344, 722));
        assert!(m.work.clamp(grown) == grown);
        // Đã đủ lớn (kể cả sau khi người dùng tự kéo): không đụng vào.
        assert_eq!(grow_for_work(Rect::new(100, 100, 1400, 800), &m), None);
        // Cao đủ mà hẹp: chỉ nới bề ngang.
        let tall = grow_for_work(Rect::new(100, 50, 500, 900), &m).unwrap();
        assert_eq!((tall.w, tall.h), (1344, 900));
        // Đóng trang xử lý: về chỗ + cỡ cũ nếu người dùng chưa đụng vào; đã đổi thì giữ.
        assert_eq!(shrink_after_work(previous, grown, grown), Some(previous));
        assert_eq!(shrink_after_work(previous, grown, Rect::new(grown.x + 1, grown.y, grown.w - 1, grown.h + 2)), Some(previous), "làm tròn vài điểm ảnh");
        assert_eq!(shrink_after_work(previous, grown, Rect::new(grown.x + 40, grown.y, grown.w, grown.h)), None);
        assert_eq!(shrink_after_work(previous, grown, Rect::new(0, 0, 1920 - 16, 1080 - 64)), None, "đã phóng to/đổi cỡ: giữ");
        assert_eq!(shrink_after_work(grown, grown, grown), None, "không nới thì không có gì để thu");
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
