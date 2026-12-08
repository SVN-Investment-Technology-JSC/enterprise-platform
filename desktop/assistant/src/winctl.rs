//! Cửa sổ trợ lý hành xử như một ứng dụng desktop chuẩn (khung chính, cửa sổ công việc/thông báo, cửa sổ họp): ba nút Thu nhỏ / Phóng to-Khôi phục / Đóng,
//! nút trên thanh tác vụ, ở lại khi bấm sang ứng dụng khác. Thuần, có test: trạng thái cửa sổ, việc của nút giữa, việc của biểu tượng
//! nổi/khay khi bấm, chuyển trạng thái nào cần ghi nhớ, cửa sổ nào của app được kéo lên trên khi khung đang ghim.
//!
//! - **Thu nhỏ** = hệ điều hành thu cửa sổ xuống thanh tác vụ; app VẪN CHẠY (khay, biểu tượng nổi, thông báo, cuộc gọi).
//! - **Phóng to** = hệ điều hành phóng kín vùng làm việc của màn hình chứa cửa sổ; **Khôi phục** = về đúng chỗ + cỡ trước đó (hệ điều
//!   hành nhớ; app nhớ thêm vào `settings.json` để mở lại app vẫn vậy).
//! - **Đóng (X, Alt+F4)** = ẩn vào khay, app vẫn chạy; chỉ menu "Thoát trợ lý" mới thoát.

use crate::geometry::Rect;

/// Trạng thái cửa sổ nhìn từ hệ điều hành (cửa sổ đang hiện; ẩn vào khay là chuyện của `Panel::visible`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowMode {
    Normal,
    Maximized,
    Minimized,
}

impl WindowMode {
    /// Từ hai cờ của hệ điều hành. Thu nhỏ thắng (cửa sổ phóng to rồi thu nhỏ vẫn đang thu nhỏ).
    pub fn of(minimized: bool, maximized: bool) -> WindowMode {
        if minimized {
            WindowMode::Minimized
        } else if maximized {
            WindowMode::Maximized
        } else {
            WindowMode::Normal
        }
    }

    /// Tên cho nhật ký.
    pub fn label(self) -> &'static str {
        match self {
            WindowMode::Normal => "thường",
            WindowMode::Maximized => "phóng to",
            WindowMode::Minimized => "thu nhỏ",
        }
    }

    /// Chỗ + cỡ đọc từ cửa sổ có phải của trạng thái thường không (thu nhỏ: toạ độ -32000 và cỡ 0; phóng to: cả vùng làm việc). Chỉ ở trạng
    /// thái thường mới được ghi nhớ chỗ/cỡ, dàn lại khung chi tiết, kéo khung vào màn hình, hay đặt chỗ/cỡ.
    pub fn is_normal(self) -> bool {
        self == WindowMode::Normal
    }
}

/// Nút giữa của bộ ba: biểu tượng/tooltip và việc khi bấm (hoặc nhấp đúp thanh tiêu đề).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ZoomAction {
    Maximize,
    Restore,
}

pub fn zoom_action(mode: WindowMode) -> ZoomAction {
    match mode {
        WindowMode::Normal => ZoomAction::Maximize,
        // Đang thu nhỏ: "khôi phục" đưa cửa sổ về trạng thái trước khi thu nhỏ (thường hoặc phóng to).
        WindowMode::Maximized | WindowMode::Minimized => ZoomAction::Restore,
    }
}

/// Chuyển trạng thái quan sát được (để ghi nhật ký, đẩy trạng thái cho nút giữa, ghi nhớ).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModeChange {
    Maximized,
    Restored,
    Minimized,
    Unminimized,
}

pub fn mode_change(before: WindowMode, now: WindowMode) -> Option<ModeChange> {
    use WindowMode::*;
    match (before, now) {
        (Normal, Maximized) => Some(ModeChange::Maximized),
        (Maximized, Normal) => Some(ModeChange::Restored),
        (Normal | Maximized, Minimized) => Some(ModeChange::Minimized),
        (Minimized, Normal | Maximized) => Some(ModeChange::Unminimized),
        _ => None,
    }
}

impl ModeChange {
    pub fn label(self) -> &'static str {
        match self {
            ModeChange::Maximized => "đã phóng to",
            ModeChange::Restored => "đã khôi phục",
            ModeChange::Minimized => "đã thu nhỏ xuống thanh tác vụ",
            ModeChange::Unminimized => "đã mở lại từ thanh tác vụ",
        }
    }
}

/// Có cần ghi nhớ cờ "đang phóng to" vào cài đặt không (`Some(zoomed)`): khi vừa phóng to hoặc vừa khôi phục. Thu nhỏ/mở lại từ thanh tác
/// vụ không đổi gì (cửa sổ thu nhỏ từ phóng to vẫn mở lại phóng to).
pub fn zoom_to_remember(change: ModeChange) -> Option<bool> {
    match change {
        ModeChange::Maximized => Some(true),
        ModeChange::Restored => Some(false),
        ModeChange::Minimized | ModeChange::Unminimized => None,
    }
}

/// Trang chat trong cửa sổ có đang được người dùng nhìn thấy không (cửa sổ hiện và không thu nhỏ). Trang dùng để đánh dấu đã đọc, nên
/// cửa sổ thu nhỏ xuống thanh tác vụ phải báo "không thấy" như khi ẩn.
pub fn page_visible(window_visible: bool, mode: WindowMode) -> bool {
    window_visible && mode != WindowMode::Minimized
}

/// Việc khi bấm biểu tượng nổi hoặc biểu tượng khay.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IconClick {
    /// Khung đang ẩn vào khay: sổ ra.
    Open,
    /// Khung đang thu nhỏ xuống thanh tác vụ: mở lại.
    Restore,
    /// Khung đang hiện nhưng bị cửa sổ khác che: đưa lên trên.
    Raise,
    /// Khung đang hiện và nằm trên: ẩn vào khay (bấm lần nữa để bật/tắt).
    Hide,
}

pub fn icon_click(visible: bool, mode: WindowMode, on_top: bool) -> IconClick {
    match (visible, mode) {
        (false, _) => IconClick::Open,
        (true, WindowMode::Minimized) => IconClick::Restore,
        (true, _) if on_top => IconClick::Hide,
        (true, _) => IconClick::Raise,
    }
}

impl IconClick {
    pub fn label(self) -> &'static str {
        match self {
            IconClick::Open => "sổ khung ra",
            IconClick::Restore => "mở lại khung đang thu nhỏ",
            IconClick::Raise => "đưa khung bị che lên trên",
            IconClick::Hide => "ẩn khung vào khay",
        }
    }
}

/// Năm điểm lấy mẫu trong cửa sổ (giữa và bốn điểm ở 25%/75%) để hỏi hệ điều hành cửa sổ nào đang ở trên tại đó.
pub fn sample_points(rect: Rect) -> [(i32, i32); 5] {
    let at = |fx: i32, fy: i32| (rect.x + rect.w * fx / 100, rect.y + rect.h * fy / 100);
    [at(50, 50), at(25, 25), at(75, 25), at(25, 75), at(75, 75)]
}

/// Khung "đang nằm trên" nếu đa số điểm lấy mẫu thuộc về nó (một cửa sổ nhỏ che một góc không làm khung thành "bị che").
pub fn is_on_top(hits: usize, samples: usize) -> bool {
    samples > 0 && hits * 2 > samples
}

/// Cửa sổ đang được chọn, nhìn từ các cửa sổ của app.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Front {
    /// Khung chính hoặc một cửa sổ riêng của app (công việc/thông báo, họp).
    Ours,
    /// Biểu tượng nổi, menu chuột phải của app, hoặc không xác định.
    Neutral,
    /// Cửa sổ khác của tiến trình app hoặc của WebView2: hộp Lưu, cửa sổ xem tệp.
    Foreign,
    /// Ứng dụng khác.
    Outside,
}

/// Khung (hoặc một cửa sổ riêng) đang ghim = "luôn nằm trên" thì cửa sổ xem tệp/hộp Lưu của WebView2 vừa được chọn sẽ nằm DƯỚI nó nếu không
/// được kéo lên cùng tầng: khi đó đưa cửa sổ đó lên tầng "luôn nằm trên" để người dùng thấy nó. Chưa ghim: các cửa sổ thường tự xếp theo
/// cửa sổ được chọn, không cần làm gì.
pub fn lift_foreign_window(any_pinned: bool, front: Front) -> bool {
    any_pinned && front == Front::Foreign
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trang_thai_cua_so_tu_hai_co() {
        assert_eq!(WindowMode::of(false, false), WindowMode::Normal);
        assert_eq!(WindowMode::of(false, true), WindowMode::Maximized);
        assert_eq!(WindowMode::of(true, false), WindowMode::Minimized);
        assert_eq!(WindowMode::of(true, true), WindowMode::Minimized, "phóng to rồi thu nhỏ: đang thu nhỏ");
        assert!(WindowMode::Normal.is_normal() && !WindowMode::Maximized.is_normal() && !WindowMode::Minimized.is_normal());
    }

    #[test]
    fn nut_giua_phong_to_hoac_khoi_phuc() {
        assert_eq!(zoom_action(WindowMode::Normal), ZoomAction::Maximize);
        assert_eq!(zoom_action(WindowMode::Maximized), ZoomAction::Restore);
        assert_eq!(zoom_action(WindowMode::Minimized), ZoomAction::Restore);
    }

    #[test]
    fn chuyen_trang_thai_va_viec_can_nho() {
        use WindowMode::*;
        assert_eq!(mode_change(Normal, Maximized), Some(ModeChange::Maximized));
        assert_eq!(mode_change(Maximized, Normal), Some(ModeChange::Restored));
        assert_eq!(mode_change(Normal, Minimized), Some(ModeChange::Minimized));
        assert_eq!(mode_change(Maximized, Minimized), Some(ModeChange::Minimized));
        assert_eq!(mode_change(Minimized, Normal), Some(ModeChange::Unminimized));
        assert_eq!(mode_change(Minimized, Maximized), Some(ModeChange::Unminimized));
        assert_eq!(mode_change(Normal, Normal), None);
        assert_eq!(mode_change(Maximized, Maximized), None);
        assert_eq!(mode_change(Minimized, Minimized), None);
        assert_eq!(zoom_to_remember(ModeChange::Maximized), Some(true));
        assert_eq!(zoom_to_remember(ModeChange::Restored), Some(false));
        assert_eq!(zoom_to_remember(ModeChange::Minimized), None, "thu nhỏ từ phóng to: mở lại vẫn phóng to");
        assert_eq!(zoom_to_remember(ModeChange::Unminimized), None);
    }

    #[test]
    fn trang_chat_chi_thay_khi_cua_so_hien_va_khong_thu_nho() {
        assert!(page_visible(true, WindowMode::Normal));
        assert!(page_visible(true, WindowMode::Maximized));
        assert!(!page_visible(true, WindowMode::Minimized));
        assert!(!page_visible(false, WindowMode::Normal), "ẩn vào khay");
    }

    #[test]
    fn bam_bieu_tuong_nhu_ung_dung_thuong() {
        assert_eq!(icon_click(false, WindowMode::Normal, false), IconClick::Open);
        assert_eq!(icon_click(false, WindowMode::Maximized, true), IconClick::Open, "ẩn vào khay: luôn sổ ra");
        assert_eq!(icon_click(true, WindowMode::Minimized, false), IconClick::Restore);
        assert_eq!(icon_click(true, WindowMode::Normal, false), IconClick::Raise, "bị che: đưa lên");
        assert_eq!(icon_click(true, WindowMode::Maximized, false), IconClick::Raise);
        assert_eq!(icon_click(true, WindowMode::Normal, true), IconClick::Hide, "đang nằm trên: ẩn");
        assert_eq!(icon_click(true, WindowMode::Maximized, true), IconClick::Hide);
    }

    #[test]
    fn nam_tren_khi_da_so_diem_mau_thuoc_ve_khung() {
        let points = sample_points(Rect::new(100, 200, 400, 600));
        assert_eq!(points[0], (300, 500), "điểm giữa");
        assert!(points.iter().all(|(x, y)| (100..500).contains(x) && (200..800).contains(y)), "mọi điểm nằm trong cửa sổ");
        assert!(is_on_top(5, 5) && is_on_top(3, 5));
        assert!(!is_on_top(2, 5), "bị che gần nửa trở lên");
        assert!(!is_on_top(0, 5));
        assert!(!is_on_top(0, 0));
    }

    #[test]
    fn keo_cua_so_xem_tep_len_khi_khung_dang_ghim() {
        assert!(lift_foreign_window(true, Front::Foreign));
        assert!(!lift_foreign_window(false, Front::Foreign), "chưa ghim: cửa sổ thường tự xếp theo cửa sổ được chọn");
        assert!(!lift_foreign_window(true, Front::Ours));
        assert!(!lift_foreign_window(true, Front::Neutral));
        assert!(!lift_foreign_window(true, Front::Outside), "ứng dụng khác: khung vẫn ở trên như đã ghim");
    }
}
