//! Rung biểu tượng nổi khi có tin mới: quyết định KHI NÀO rung (thuần, có test) và từng khung hình của hiệu ứng (lắc kiểu chuông,
//! huy hiệu nảy nhẹ). Chỉ vẽ trong lúc rung (~700ms) nên CPU gần như không đổi.

use crate::panel::Tab;

/// Không rung quá một lần trong chừng này (nhiều tin dồn dập thì gộp).
pub const MIN_GAP_MS: u64 = 3_000;
/// Thời lượng một lần rung.
pub const DURATION_MS: u64 = 700;
/// Góc lắc tối đa (độ) và số lần qua lại.
pub const MAX_ANGLE_DEG: f32 = 14.0;
const SWINGS: f32 = 4.0;
/// Huy hiệu nảy: phóng to tối đa chừng này trong ~300ms đầu.
pub const BADGE_POP: f32 = 0.18;
const BADGE_POP_MS: f32 = 300.0;

/// Số chưa đọc theo ba tab: Thông báo, Chat nội bộ, Chat công việc.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Counts {
    pub notification: usize,
    pub internal: usize,
    pub work: usize,
}

impl Counts {
    fn increased(&self, before: &Counts) -> Vec<Tab> {
        let mut tabs = Vec::new();
        if self.notification > before.notification {
            tabs.push(Tab::Notification);
        }
        if self.internal > before.internal {
            tabs.push(Tab::Internal);
        }
        if self.work > before.work {
            tabs.push(Tab::Work);
        }
        tabs
    }
}

/// Ngữ cảnh lúc số đổi.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Context {
    /// Cài đặt "Rung khi có tin mới".
    pub enabled: bool,
    /// Windows bật hiệu ứng (SPI_GETCLIENTAREAANIMATION); tắt thì chỉ đổi số.
    pub animations: bool,
    /// Tab người dùng đang xem (khung đang hiện và được chọn); `None` nếu khung thu/không được chọn.
    pub viewing: Option<Tab>,
    /// Số chưa đọc chat là số "sống" của trang chat (không phải đếm tạm trên máy).
    pub chat_live: bool,
    /// Số vừa đổi vì phần bù lặng lẽ (lần đồng bộ đầu, mục cũ/đã đọc): chỉ ghi mốc, không rung.
    pub quiet: bool,
}

#[derive(Debug, Clone, Default)]
pub struct ShakeGate {
    last: Option<Counts>,
    last_live: bool,
    last_shake_ms: Option<u64>,
}

impl ShakeGate {
    /// Gặp số mới; `true` nếu nên rung. Lần đầu (mở app) chỉ ghi mốc.
    pub fn observe(&mut self, now: Counts, ctx: Context, now_ms: u64) -> bool {
        let Some(before) = self.last.replace(now) else {
            self.last_live = ctx.chat_live;
            return false;
        };
        if ctx.quiet {
            self.last_live = ctx.chat_live;
            return false;
        }
        let mut increased = now.increased(&before);
        // Số chat vừa chuyển từ đếm tạm sang số của trang chat: không phải tin mới, chỉ đổi nguồn.
        if ctx.chat_live != self.last_live {
            increased.retain(|tab| *tab == Tab::Notification);
            self.last_live = ctx.chat_live;
        }
        // Tin của đúng tab đang xem: người dùng thấy rồi.
        increased.retain(|tab| Some(*tab) != ctx.viewing);
        if increased.is_empty() || !ctx.enabled || !ctx.animations {
            return false;
        }
        if self.last_shake_ms.is_some_and(|last| now_ms < last.saturating_add(MIN_GAP_MS)) {
            return false;
        }
        self.last_shake_ms = Some(now_ms);
        true
    }
}

/// Một khung hình: góc lắc (độ, quanh tâm biểu tượng) và tỉ lệ huy hiệu.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Frame {
    pub angle_deg: f32,
    pub badge_scale: f32,
}

impl Frame {
    pub const REST: Frame = Frame { angle_deg: 0.0, badge_scale: 1.0 };
}

/// Khung hình ở thời điểm `t_ms` kể từ lúc bắt đầu rung; `None` khi đã xong.
pub fn frame(t_ms: u64) -> Option<Frame> {
    if t_ms >= DURATION_MS {
        return None;
    }
    let t = t_ms as f32 / DURATION_MS as f32;
    let damp = (1.0 - t) * (1.0 - t);
    let angle = MAX_ANGLE_DEG * damp * (std::f32::consts::TAU * SWINGS * t).sin();
    let pop = if (t_ms as f32) < BADGE_POP_MS { (std::f32::consts::PI * t_ms as f32 / BADGE_POP_MS).sin() } else { 0.0 };
    Some(Frame { angle_deg: angle, badge_scale: 1.0 + BADGE_POP * pop })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn counts(n: usize, i: usize, w: usize) -> Counts {
        Counts { notification: n, internal: i, work: w }
    }

    fn ctx() -> Context {
        Context { enabled: true, animations: true, viewing: None, chat_live: true, quiet: false }
    }

    #[test]
    fn rung_khi_tang_khong_rung_khi_giam_hay_lan_dau() {
        let mut gate = ShakeGate::default();
        assert!(!gate.observe(counts(5, 2, 0), ctx(), 0), "mở app: chỉ ghi mốc");
        assert!(gate.observe(counts(6, 2, 0), ctx(), 10_000), "thông báo mới");
        assert!(!gate.observe(counts(5, 2, 0), ctx(), 20_000), "đọc bớt: không rung");
        assert!(!gate.observe(counts(5, 2, 0), ctx(), 30_000), "không đổi");
        assert!(gate.observe(counts(5, 3, 0), ctx(), 40_000), "chat nội bộ");
        assert!(gate.observe(counts(5, 3, 1), ctx(), 50_000), "chat công việc");
        // Một tab giảm, tab khác tăng: vẫn rung.
        assert!(gate.observe(counts(0, 3, 2), ctx(), 60_000));
    }

    #[test]
    fn toi_da_mot_lan_moi_3_giay() {
        let mut gate = ShakeGate::default();
        gate.observe(counts(0, 0, 0), ctx(), 0);
        assert!(gate.observe(counts(1, 0, 0), ctx(), 1_000));
        assert!(!gate.observe(counts(2, 0, 0), ctx(), 1_500));
        assert!(!gate.observe(counts(3, 1, 0), ctx(), 3_999));
        assert!(gate.observe(counts(4, 1, 0), ctx(), 4_000));
    }

    #[test]
    fn khong_rung_khi_dang_xem_dung_tab_hoac_tat() {
        let mut gate = ShakeGate::default();
        gate.observe(counts(0, 0, 0), ctx(), 0);
        let viewing = |tab| Context { viewing: Some(tab), ..ctx() };
        assert!(!gate.observe(counts(0, 1, 0), viewing(Tab::Internal), 10_000), "đang xem chat nội bộ");
        assert!(gate.observe(counts(0, 1, 1), viewing(Tab::Internal), 20_000), "tin chat công việc khi đang xem nội bộ");
        assert!(!gate.observe(counts(1, 1, 1), viewing(Tab::Notification), 30_000));
        assert!(!gate.observe(counts(2, 1, 1), Context { enabled: false, ..ctx() }, 40_000), "tắt cài đặt");
        assert!(!gate.observe(counts(3, 1, 1), Context { animations: false, ..ctx() }, 50_000), "Windows tắt hiệu ứng");
        assert!(gate.observe(counts(4, 1, 1), ctx(), 60_000), "bật lại thì rung");
    }

    #[test]
    fn phan_bu_lang_le_khong_rung() {
        let mut gate = ShakeGate::default();
        gate.observe(counts(0, 0, 0), ctx(), 0);
        assert!(!gate.observe(counts(20, 0, 0), Context { quiet: true, ..ctx() }, 10_000), "bù lần đầu 20 mục: không rung");
        assert!(gate.observe(counts(21, 0, 0), ctx(), 20_000), "tin mới thật sau đó vẫn rung");
    }

    #[test]
    fn so_chat_doi_nguon_khong_tinh_la_tin_moi() {
        let mut gate = ShakeGate::default();
        let offline = Context { chat_live: false, ..ctx() };
        gate.observe(counts(0, 0, 0), offline, 0);
        assert!(!gate.observe(counts(0, 7, 2), ctx(), 10_000), "trang chat vừa tải, báo số thật");
        assert!(gate.observe(counts(0, 8, 2), ctx(), 20_000));
    }

    #[test]
    fn khung_hinh_lac_tat_dan_va_huy_hieu_nay() {
        assert_eq!(frame(0), Some(Frame { angle_deg: 0.0, badge_scale: 1.0 }));
        let mid = frame(60).unwrap();
        assert!(mid.angle_deg.abs() > 5.0 && mid.angle_deg.abs() <= MAX_ANGLE_DEG);
        assert!(mid.badge_scale > 1.0 && mid.badge_scale <= 1.0 + BADGE_POP);
        assert!(frame(150).unwrap().badge_scale > 1.15, "nảy cao nhất giữa 300ms đầu");
        assert_eq!(frame(400).unwrap().badge_scale, 1.0);
        let late = frame(650).unwrap();
        assert!(late.angle_deg.abs() < 1.0, "tắt dần");
        assert_eq!(frame(DURATION_MS), None);
        // Lắc qua lại: có cả hai phía.
        let angles: Vec<f32> = (0..DURATION_MS).step_by(10).filter_map(frame).map(|f| f.angle_deg).collect();
        assert!(angles.iter().any(|a| *a > 3.0) && angles.iter().any(|a| *a < -3.0));
    }
}
