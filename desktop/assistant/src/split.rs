//! Khung chi tiết công việc ở BÊN TRÁI của khung chat công việc: tính hình chữ nhật hai khung, mở rộng sang trái (giữ cạnh phải), kẹp
//! vào vùng làm việc, thu về chiều rộng cũ. Thuần (đơn vị: điểm ảnh vật lý), kiểm thử được trên mọi máy.

use crate::geometry::{clamp_panel_size, panel_max, scaled, Monitor, Rect, PANEL_MIN};

/// Chiều rộng khung chi tiết mặc định / tối thiểu (điểm ảnh logic).
pub const DETAIL_DEFAULT_LOGICAL: f64 = 420.0;
pub const DETAIL_MIN_LOGICAL: f64 = 280.0;

/// Kết quả mở rộng: cửa sổ mới và bề rộng khung chi tiết (khung chat = `window.w - detail_w`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SplitPlan {
    pub window: Rect,
    pub detail_w: i32,
}

/// Mở khung chi tiết cho cửa sổ chat hiện tại `window`: mở rộng sang TRÁI (cạnh phải giữ nguyên) thêm `DETAIL_DEFAULT` và kẹp trong vùng
/// làm việc (không đẩy ra ngoài màn hình; sát mép trái thì cửa sổ dịch phải vừa đủ). Màn hình hẹp: khung chat giữ nguyên bề rộng nếu còn
/// chỗ cho chi tiết tối thiểu, không thì co khung chat tới mức tối thiểu 360 logic. Không đủ chỗ cho cả hai thì `None` (không mở chi tiết).
pub fn plan_expand(window: Rect, monitor: &Monitor) -> Option<SplitPlan> {
    let (max_w, _) = panel_max(monitor);
    let chat_min = scaled(PANEL_MIN.0, monitor.scale).min(max_w);
    let detail_min = scaled(DETAIL_MIN_LOGICAL, monitor.scale);
    if max_w < chat_min + detail_min {
        return None;
    }
    let pref = scaled(DETAIL_DEFAULT_LOGICAL, monitor.scale);
    let mut chat_w = window.w.clamp(chat_min, max_w - detail_min);
    let detail_w = pref.min(max_w - chat_w).max(detail_min);
    if chat_w + detail_w > max_w {
        chat_w = max_w - detail_w;
    }
    let total = chat_w + detail_w;
    let rect = monitor.work.clamp(Rect::new(window.right() - total, window.y, total, window.h));
    Some(SplitPlan { window: rect, detail_w })
}

/// Thu khung chi tiết: cạnh phải giữ nguyên. Bề rộng về chiều rộng khung chat cũ `chat_before` nếu người dùng chưa đổi cỡ trong lúc mở
/// (`window.w == expanded_total`), không thì lấy phần khung chat hiện tại (`window.w - detail_w`).
pub fn collapse_rect(window: Rect, detail_w: i32, expanded_total: i32, chat_before: i32, monitor: &Monitor) -> Rect {
    let width = if window.w == expanded_total { chat_before } else { window.w - detail_w };
    let (w, h) = clamp_panel_size((width, window.h), monitor);
    monitor.work.clamp(Rect::new(window.right() - w, window.y, w, h))
}

/// Người dùng kéo đổi cỡ khi đang mở chi tiết: giữ bề rộng khung chi tiết, khung chat nhận phần còn lại; chat hẹp quá thì co khung chi
/// tiết (tối thiểu `DETAIL_MIN`). `None` nếu cả hai không vừa (cửa sổ quá hẹp: nên đóng khung chi tiết).
pub fn fit_detail(total_w: i32, detail_w: i32, scale: f64) -> Option<i32> {
    let chat_min = scaled(PANEL_MIN.0, scale);
    let detail_min = scaled(DETAIL_MIN_LOGICAL, scale);
    if total_w < chat_min + detail_min {
        return None;
    }
    Some(detail_w.clamp(detail_min, total_w - chat_min))
}

/// Cỡ tối thiểu của cửa sổ (logic) tuỳ có khung chi tiết hay không.
pub fn window_min_logical(split: bool) -> (f64, f64) {
    if split {
        (PANEL_MIN.0 + DETAIL_MIN_LOGICAL, PANEL_MIN.1)
    } else {
        PANEL_MIN
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(w: i32, h: i32, scale: f64) -> Monitor {
        let taskbar = scaled(48.0, scale);
        Monitor { key: "A".into(), bounds: Rect::new(0, 0, w, h), work: Rect::new(0, 0, w, h - taskbar), scale, primary: true }
    }

    #[test]
    fn mo_rong_sang_trai_giu_canh_phai() {
        let m = screen(1920, 1080, 1.0);
        let window = Rect::new(1920 - 56 - 420, 300, 420, 640);
        let plan = plan_expand(window, &m).unwrap();
        assert_eq!(plan.detail_w, 420);
        assert_eq!(plan.window.right(), window.right(), "cạnh phải giữ nguyên");
        assert_eq!(plan.window.w, 840);
        assert_eq!((plan.window.y, plan.window.h), (300, 640));
        assert_eq!(plan.window.w - plan.detail_w, window.w, "khung chat giữ bề rộng cũ");
    }

    #[test]
    fn sat_mep_trai_thi_dich_phai_khong_ra_ngoai_man_hinh() {
        let m = screen(1920, 1080, 1.0);
        // Cửa sổ chat sát mép trái (biểu tượng ở trái): không đủ chỗ bên trái, cửa sổ dịch phải, vẫn nằm trong vùng làm việc.
        let window = Rect::new(80, 100, 420, 640);
        let plan = plan_expand(window, &m).unwrap();
        assert!(m.work.clamp(plan.window) == plan.window);
        assert_eq!(plan.window.x, 0);
        assert_eq!(plan.window.w, 840);
    }

    #[test]
    fn man_hinh_hep_co_khung_chat_nhung_van_du_hai_khung() {
        // 1280 rộng: tối đa 1280 - 16 = 1264; chat 420 + chi tiết 420 = 840 vừa.
        let m = screen(1280, 800, 1.0);
        let plan = plan_expand(Rect::new(800, 100, 420, 640), &m).unwrap();
        assert_eq!(plan.window.w, 840);
        // Chat đã phóng to 1000: chi tiết bị hạn chế còn 264 → nâng lên tối thiểu 280, chat co lại.
        let plan = plan_expand(Rect::new(200, 100, 1000, 640), &m).unwrap();
        assert_eq!(plan.detail_w, 280);
        assert_eq!(plan.window.w, 1264 - 0, "tối đa theo vùng làm việc");
        assert!(plan.window.w - plan.detail_w >= 360);
        assert!(m.work.clamp(plan.window) == plan.window);
        // Màn hình nhỏ hơn 360 + 280 + lề: không mở.
        assert_eq!(plan_expand(Rect::new(0, 0, 360, 480), &screen(640, 600, 1.0)), None);
    }

    #[test]
    fn dpi_cao_dung_ti_le() {
        let m = screen(2560, 1440, 1.5);
        let window = Rect::new(2560 - 90 - 630, 200, 630, 960);
        let plan = plan_expand(window, &m).unwrap();
        assert_eq!(plan.detail_w, 630, "420 logic × 1,5");
        assert_eq!(plan.window.w, 1260);
        assert_eq!(plan.window.right(), window.right());
        assert!(m.work.clamp(plan.window) == plan.window);
    }

    #[test]
    fn thu_ve_chieu_rong_cu_neu_chua_doi_co() {
        let m = screen(1920, 1080, 1.0);
        let window = Rect::new(1000, 300, 420, 640);
        let plan = plan_expand(window, &m).unwrap();
        let back = collapse_rect(plan.window, plan.detail_w, plan.window.w, 420, &m);
        assert_eq!(back, window, "thu lại đúng như cũ");
        // Cửa sổ chat cũ rất rộng (phóng to), mở chi tiết bị kẹp: thu lại về đúng bề rộng cũ chứ không nhỏ đi.
        let m2 = screen(1280, 800, 1.0);
        let big = Rect::new(200, 100, 1000, 640);
        let plan = plan_expand(big, &m2).unwrap();
        let back = collapse_rect(plan.window, plan.detail_w, plan.window.w, 1000, &m2);
        assert_eq!(back.w, 1000);
        assert!(m2.work.clamp(back) == back);
        // Người dùng đã kéo đổi cỡ khi đang mở: thu về phần khung chat hiện tại.
        let resized = Rect::new(plan.window.x - 100, plan.window.y, plan.window.w + 100, plan.window.h);
        let back = collapse_rect(resized, plan.detail_w, plan.window.w, 1000, &m2);
        assert_eq!(back.w, resized.w - plan.detail_w);
    }

    #[test]
    fn keo_doi_co_khi_dang_mo_giu_chi_tiet_va_co_khi_het_cho() {
        assert_eq!(fit_detail(900, 420, 1.0), Some(420), "chat nhận phần còn lại: 480");
        assert_eq!(fit_detail(700, 420, 1.0), Some(340), "chat tối thiểu 360");
        assert_eq!(fit_detail(640, 420, 1.0), Some(280));
        assert_eq!(fit_detail(600, 420, 1.0), None, "quá hẹp: đóng chi tiết");
        assert_eq!(fit_detail(1260, 630, 1.5), Some(630));
        assert_eq!(window_min_logical(false), (360.0, 480.0));
        assert_eq!(window_min_logical(true), (640.0, 480.0));
    }
}
