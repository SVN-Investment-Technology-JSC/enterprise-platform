//! Khung chi tiết công việc ở BÊN TRÁI của khung chat công việc: tính hình chữ nhật hai khung, mở rộng sang trái (giữ cạnh phải), kẹp
//! vào vùng làm việc, kéo thanh chia giữa hai khung, thu về chiều rộng cũ. Thuần (đơn vị: điểm ảnh vật lý), kiểm thử được trên mọi máy.
//!
//! Khung chi tiết là thứ cần chỗ nhất (bảng, tệp, trường tuỳ chỉnh), nên mặc định nó nhận phần lớn bề ngang (`DETAIL_RATIO_DEFAULT`); người
//! dùng kéo thanh chia để đổi, tỉ lệ được nhớ cho lần sau. Khung chat giữ tối thiểu `PANEL_MIN` (360 logic).

use crate::geometry::{clamp_panel_size, panel_max, scaled, Monitor, Rect, PANEL_MIN};

/// Bề rộng tối thiểu của khung chi tiết (điểm ảnh logic).
pub const DETAIL_MIN_LOGICAL: f64 = 280.0;
/// Thanh chia giữa hai khung (điểm ảnh logic): vùng nắm để kéo.
pub const SPLIT_GAP_LOGICAL: f64 = 6.0;
/// Phần bề ngang (trừ thanh chia) dành cho khung chi tiết khi chưa kéo lần nào.
pub const DETAIL_RATIO_DEFAULT: f64 = 0.62;
/// Tỉ lệ nhớ được nằm trong khoảng này (dữ liệu từ tệp cài đặt có thể hỏng).
pub const DETAIL_RATIO_RANGE: (f64, f64) = (0.25, 0.85);

/// Thời gian hiệu ứng nới/thu cửa sổ khi mở/đóng khung chi tiết (ms). Windows tắt hiệu ứng thì đặt thẳng, không chạy.
pub const SPLIT_ANIM_MS: u64 = 220;

/// Đường cong chậm dần (cubic ease-out): nhanh lúc đầu, êm khi dừng. `t` ngoài [0, 1] bị kẹp.
pub fn ease_out(t: f64) -> f64 {
    let t = if t.is_finite() { t.clamp(0.0, 1.0) } else { 1.0 };
    1.0 - (1.0 - t).powi(3)
}

/// Khung hình trung gian giữa `from` và `to` ở tiến độ `e` (0..1, đã qua đường cong). Nội suy từng CẠNH (không phải gốc + cỡ) để cạnh
/// nào đứng yên ở hai đầu thì đứng yên suốt hiệu ứng (mở chi tiết: cạnh phải không rung).
pub fn tween_rect(from: Rect, to: Rect, e: f64) -> Rect {
    let e = e.clamp(0.0, 1.0);
    let lerp = |a: i32, b: i32| a + ((b - a) as f64 * e).round() as i32;
    let (left, right) = (lerp(from.x, to.x), lerp(from.right(), to.right()));
    let (top, bottom) = (lerp(from.y, to.y), lerp(from.bottom(), to.bottom()));
    Rect::new(left, top, (right - left).max(1), (bottom - top).max(1))
}

/// Bề rộng khung chi tiết ở tiến độ `e` khi mở (`opening`: 0 → `full`) hoặc đóng (`full` → 0). Trang chi tiết giữ nguyên bề rộng `full`
/// và trượt vào/ra từ mép trái (không dàn lại trang mỗi khung hình), phần lộ ra là bề rộng này.
pub fn slide_width(full: i32, e: f64, opening: bool) -> i32 {
    let e = e.clamp(0.0, 1.0);
    let shown = if opening { e } else { 1.0 - e };
    (full.max(0) as f64 * shown).round() as i32
}

/// Kết quả mở rộng: cửa sổ mới và bề rộng khung chi tiết (khung chat = `window.w - detail_w - gap`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SplitPlan {
    pub window: Rect,
    pub detail_w: i32,
}

/// Bề rộng thanh chia (vật lý).
pub fn split_gap(scale: f64) -> i32 {
    scaled(SPLIT_GAP_LOGICAL, scale).max(4)
}

/// Tỉ lệ đã nhớ (nếu hợp lệ) hoặc mặc định.
pub fn detail_ratio(saved: Option<f64>) -> f64 {
    match saved {
        Some(r) if r.is_finite() => r.clamp(DETAIL_RATIO_RANGE.0, DETAIL_RATIO_RANGE.1),
        _ => DETAIL_RATIO_DEFAULT,
    }
}

/// Bề rộng khung chi tiết cho tổng bề rộng `total_w` theo tỉ lệ `ratio`, kẹp sao cho chat ≥ tối thiểu và chi tiết ≥ tối thiểu.
/// `None` nếu không đủ chỗ cho cả hai.
pub fn detail_for(total_w: i32, ratio: f64, scale: f64) -> Option<i32> {
    let gap = split_gap(scale);
    let chat_min = scaled(PANEL_MIN.0, scale);
    let detail_min = scaled(DETAIL_MIN_LOGICAL, scale);
    let body = total_w - gap;
    if body < chat_min + detail_min {
        return None;
    }
    let want = (body as f64 * detail_ratio(Some(ratio))).round() as i32;
    Some(want.clamp(detail_min, body - chat_min))
}

/// Tỉ lệ ứng với bề rộng khung chi tiết hiện tại (để nhớ sau khi kéo).
pub fn ratio_of(total_w: i32, detail_w: i32, scale: f64) -> f64 {
    let body = (total_w - split_gap(scale)).max(1);
    detail_ratio(Some(detail_w as f64 / body as f64))
}

/// Mở khung chi tiết cho cửa sổ chat hiện tại `window`: mở rộng sang TRÁI (cạnh phải giữ nguyên) sao cho khung chat giữ bề rộng cũ và
/// khung chi tiết nhận phần `ratio` của tổng; kẹp trong vùng làm việc (không đẩy ra ngoài màn hình; sát mép trái thì cửa sổ dịch phải vừa
/// đủ). Không đủ chỗ để giữ khung chat thì khung CHAT co lại trước (ưu tiên chỗ cho chi tiết), tới tối thiểu 360 logic. Không đủ chỗ cho
/// cả hai thì `None` (không mở chi tiết).
pub fn plan_expand(window: Rect, monitor: &Monitor, ratio: f64) -> Option<SplitPlan> {
    let (max_w, _) = panel_max(monitor);
    let ratio = detail_ratio(Some(ratio));
    let gap = split_gap(monitor.scale);
    // Khung chat giữ bề rộng cũ: tổng = chat / (1 - tỉ lệ) + thanh chia; không vượt vùng làm việc, không hẹp hơn cửa sổ đang có.
    let wanted = (window.w as f64 / (1.0 - ratio)).round() as i32 + gap;
    let total = wanted.max(window.w).min(max_w);
    let detail_w = detail_for(total, ratio, monitor.scale)?;
    let rect = monitor.work.clamp(Rect::new(window.right() - total, window.y, total, window.h));
    Some(SplitPlan { window: rect, detail_w })
}

/// Thu khung chi tiết: cạnh phải giữ nguyên. Bề rộng về chiều rộng khung chat cũ `chat_before` nếu người dùng chưa đổi cỡ cửa sổ trong lúc
/// mở (`window.w == expanded_total`), không thì lấy phần khung chat hiện tại (`window.w - detail_w - thanh chia`).
pub fn collapse_rect(window: Rect, detail_w: i32, expanded_total: i32, chat_before: i32, monitor: &Monitor) -> Rect {
    let width = if window.w == expanded_total { chat_before } else { window.w - detail_w - split_gap(monitor.scale) };
    let (w, h) = clamp_panel_size((width, window.h), monitor);
    monitor.work.clamp(Rect::new(window.right() - w, window.y, w, h))
}

/// Người dùng kéo đổi cỡ CỬA SỔ khi đang mở chi tiết: giữ tỉ lệ giữa hai khung (chi tiết vẫn nhận phần lớn). `None` nếu cả hai không vừa
/// (cửa sổ quá hẹp: nên đóng khung chi tiết).
pub fn fit_detail(total_w: i32, ratio: f64, scale: f64) -> Option<i32> {
    detail_for(total_w, ratio, scale)
}

/// Người dùng kéo THANH CHIA tới `x` (toạ độ trong cửa sổ, điểm ảnh vật lý, đã trừ chỗ nắm): bề rộng khung chi tiết mới, kẹp để cả hai
/// khung không nhỏ hơn tối thiểu. `None` nếu cửa sổ không đủ chỗ cho cả hai.
pub fn drag_detail(x: i32, total_w: i32, scale: f64) -> Option<i32> {
    let gap = split_gap(scale);
    let chat_min = scaled(PANEL_MIN.0, scale);
    let detail_min = scaled(DETAIL_MIN_LOGICAL, scale);
    let body = total_w - gap;
    if body < chat_min + detail_min {
        return None;
    }
    Some(x.clamp(detail_min, body - chat_min))
}

/// Cỡ tối thiểu của cửa sổ (logic) tuỳ có khung chi tiết hay không.
pub fn window_min_logical(split: bool) -> (f64, f64) {
    if split {
        (PANEL_MIN.0 + DETAIL_MIN_LOGICAL + SPLIT_GAP_LOGICAL, PANEL_MIN.1)
    } else {
        PANEL_MIN
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn hieu_ung_nhanh_dau_em_cuoi_va_canh_phai_dung_yen() {
        assert_eq!(ease_out(0.0), 0.0);
        assert_eq!(ease_out(1.0), 1.0);
        assert_eq!(ease_out(2.0), 1.0);
        assert_eq!(ease_out(-1.0), 0.0);
        assert_eq!(ease_out(f64::NAN), 1.0);
        assert!(ease_out(0.5) > 0.8, "đi được phần lớn đường sau nửa thời gian");
        let mut last = 0.0;
        for i in 0..=20 {
            let v = ease_out(i as f64 / 20.0);
            assert!(v >= last);
            last = v;
        }
        // Mở chi tiết: cửa sổ 420 nới sang trái thành 1111, cạnh phải (1500) đứng yên ở mọi khung hình.
        let (from, to) = (Rect::new(1080, 100, 420, 700), Rect::new(389, 100, 1111, 700));
        for i in 0..=10 {
            let r = tween_rect(from, to, i as f64 / 10.0);
            assert_eq!((r.right(), r.y, r.h), (1500, 100, 700));
        }
        assert_eq!(tween_rect(from, to, 0.0), from);
        assert_eq!(tween_rect(from, to, 1.0), to);
        assert_eq!(slide_width(685, 0.0, true), 0);
        assert_eq!(slide_width(685, 1.0, true), 685);
        assert_eq!(slide_width(685, 0.0, false), 685);
        assert_eq!(slide_width(685, 1.0, false), 0);
        assert_eq!(slide_width(684, 0.25, true) + slide_width(684, 0.25, false), 684);
    }

    use super::*;

    fn screen(w: i32, h: i32, scale: f64) -> Monitor {
        let taskbar = scaled(48.0, scale);
        Monitor { key: "A".into(), bounds: Rect::new(0, 0, w, h), work: Rect::new(0, 0, w, h - taskbar), scale, primary: true }
    }

    #[test]
    fn mo_rong_sang_trai_giu_canh_phai_va_uu_tien_cho_chi_tiet() {
        let m = screen(1920, 1080, 1.0);
        let window = Rect::new(1920 - 56 - 420, 300, 420, 640);
        let plan = plan_expand(window, &m, DETAIL_RATIO_DEFAULT).unwrap();
        assert_eq!(plan.window.right(), window.right(), "cạnh phải giữ nguyên");
        assert_eq!((plan.window.y, plan.window.h), (300, 640));
        let chat = plan.window.w - plan.detail_w - split_gap(1.0);
        assert_eq!(chat, 420, "khung chat giữ bề rộng cũ");
        assert!(plan.detail_w > chat, "khung chi tiết rộng hơn khung chat");
        assert_eq!(plan.detail_w, 685);
    }

    #[test]
    fn sat_mep_trai_thi_dich_phai_khong_ra_ngoai_man_hinh() {
        let m = screen(1920, 1080, 1.0);
        let window = Rect::new(80, 100, 420, 640);
        let plan = plan_expand(window, &m, DETAIL_RATIO_DEFAULT).unwrap();
        assert!(m.work.clamp(plan.window) == plan.window);
        assert_eq!(plan.window.x, 0);
    }

    #[test]
    fn het_cho_thi_co_khung_chat_truoc() {
        // 1280 rộng: tối đa 1264.
        let m = screen(1280, 800, 1.0);
        let plan = plan_expand(Rect::new(800, 100, 420, 640), &m, DETAIL_RATIO_DEFAULT).unwrap();
        assert_eq!(plan.window.w, 1111.min(1264));
        // Cửa sổ đã phóng to (1000): không nới thêm được; chia trong 1264, chi tiết vẫn phần lớn.
        let plan = plan_expand(Rect::new(200, 100, 1000, 640), &m, DETAIL_RATIO_DEFAULT).unwrap();
        assert_eq!(plan.window.w, 1264);
        let chat = plan.window.w - plan.detail_w - split_gap(1.0);
        assert!(plan.detail_w > chat && chat >= 360);
        assert!(m.work.clamp(plan.window) == plan.window);
        // Màn hình nhỏ hơn 360 + 280 + thanh chia + lề: không mở.
        assert_eq!(plan_expand(Rect::new(0, 0, 360, 480), &screen(640, 600, 1.0), DETAIL_RATIO_DEFAULT), None);
    }

    #[test]
    fn cua_so_lon_chia_theo_ti_le() {
        let m = screen(1920, 1080, 1.0);
        let big = Rect::new(400, 100, 1350, 900);
        let plan = plan_expand(big, &m, DETAIL_RATIO_DEFAULT).unwrap();
        let chat = plan.window.w - plan.detail_w - split_gap(1.0);
        assert!(plan.detail_w as f64 / (plan.detail_w + chat) as f64 > 0.6);
        assert!(chat >= 360);
    }

    #[test]
    fn dpi_cao_dung_ti_le() {
        let m = screen(2560, 1440, 1.5);
        let window = Rect::new(2560 - 90 - 630, 200, 630, 960);
        let plan = plan_expand(window, &m, DETAIL_RATIO_DEFAULT).unwrap();
        assert_eq!(plan.window.right(), window.right());
        assert_eq!(plan.window.w - plan.detail_w - split_gap(1.5), 630, "chat giữ 420 logic × 1,5");
        assert!(m.work.clamp(plan.window) == plan.window);
    }

    #[test]
    fn thu_ve_chieu_rong_cu_neu_chua_doi_co() {
        let m = screen(1920, 1080, 1.0);
        let window = Rect::new(1000, 300, 420, 640);
        let plan = plan_expand(window, &m, DETAIL_RATIO_DEFAULT).unwrap();
        let back = collapse_rect(plan.window, plan.detail_w, plan.window.w, 420, &m);
        assert_eq!(back, window, "thu lại đúng như cũ");
        let m2 = screen(1280, 800, 1.0);
        let big = Rect::new(200, 100, 1000, 640);
        let plan = plan_expand(big, &m2, DETAIL_RATIO_DEFAULT).unwrap();
        let back = collapse_rect(plan.window, plan.detail_w, plan.window.w, 1000, &m2);
        assert_eq!(back.w, 1000);
        assert!(m2.work.clamp(back) == back);
        // Người dùng đã đổi cỡ cửa sổ khi đang mở: thu về phần khung chat hiện tại.
        let resized = Rect::new(plan.window.x - 100, plan.window.y, plan.window.w + 100, plan.window.h);
        let back = collapse_rect(resized, plan.detail_w, plan.window.w, 1000, &m2);
        assert_eq!(back.w, resized.w - plan.detail_w - split_gap(1.0));
    }

    #[test]
    fn doi_co_cua_so_giu_ti_le_va_keo_thanh_chia() {
        assert_eq!(fit_detail(1006, 0.6, 1.0), Some(600));
        assert_eq!(fit_detail(700, 0.62, 1.0), Some(334), "chat tối thiểu 360");
        assert_eq!(fit_detail(646, 0.62, 1.0), Some(280));
        assert_eq!(fit_detail(600, 0.62, 1.0), None, "quá hẹp: đóng chi tiết");
        // Kéo thanh chia: kẹp hai đầu.
        assert_eq!(drag_detail(500, 1006, 1.0), Some(500));
        assert_eq!(drag_detail(100, 1006, 1.0), Some(280), "chi tiết tối thiểu");
        assert_eq!(drag_detail(900, 1006, 1.0), Some(640), "chat tối thiểu 360");
        assert_eq!(drag_detail(300, 600, 1.0), None);
        // Nhớ tỉ lệ sau khi kéo, kẹp tỉ lệ hỏng.
        assert!((ratio_of(1006, 500, 1.0) - 0.5).abs() < 1e-9);
        assert_eq!(detail_ratio(Some(f64::NAN)), DETAIL_RATIO_DEFAULT);
        assert_eq!(detail_ratio(Some(5.0)), 0.85);
        assert_eq!(detail_ratio(None), DETAIL_RATIO_DEFAULT);
        assert_eq!(window_min_logical(false), (360.0, 480.0));
        assert_eq!(window_min_logical(true), (646.0, 480.0));
    }
}
