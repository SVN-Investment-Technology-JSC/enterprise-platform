//! Luật báo: khi nào hiện thông báo Windows, và chống dội nhiều thông báo cùng lúc.

use std::collections::VecDeque;

use crate::model::Notice;
use crate::settings::Settings;

/// Tối đa bấy nhiêu thông báo Windows trong một cửa sổ thời gian; phần dư gộp thành một thông báo tóm tắt.
pub const MAX_TOASTS_PER_WINDOW: usize = 3;
pub const WINDOW_MS: u64 = 10_000;

/// Vì sao một thông báo KHÔNG bắn toast (để ghi nhật ký chẩn đoán, không chứa nội dung); `None` = đủ điều kiện báo.
/// Thứ tự kiểm cũng là thứ tự ưu tiên của lý do khi có nhiều lý do cùng lúc.
pub fn alert_block_reason(notice: &Notice, is_new: bool, settings: &Settings, now_secs: u64) -> Option<&'static str> {
    // Mục server báo đã đọc (đọc trên web) không bao giờ bắn toast.
    if notice.read {
        return Some("máy chủ báo đã đọc");
    }
    if !is_new {
        return Some("đã thấy rồi");
    }
    if !notice.alert {
        return Some("máy chủ báo người dùng đang mở web (alert=false)");
    }
    if !settings.alert_enabled(notice.category) {
        return Some("mục này đã tắt trong cài đặt");
    }
    if crate::route::is_mail_link(&notice.link) && !settings.mail_alerts {
        return Some("thông báo Mail đã tắt trong cài đặt");
    }
    if settings.is_paused(now_secs) {
        return Some("đang tạm dừng báo");
    }
    None
}

/// Có đủ điều kiện để báo không: server cho báo (`alert`), thông báo mới (chưa thấy), mục đang bật, không đang tạm dừng.
pub fn should_alert(notice: &Notice, is_new: bool, settings: &Settings, now_secs: u64) -> bool {
    alert_block_reason(notice, is_new, settings, now_secs).is_none()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Plan {
    /// Hiện thông báo này ngay.
    Show,
    /// Đã đủ số lần trong cửa sổ: giữ lại để gộp vào bản tóm tắt.
    Hold,
}

/// Giới hạn tần suất hiện thông báo Windows. Thời gian truyền vào (mili giây) để kiểm thử xác định.
#[derive(Debug, Default)]
pub struct ToastPlanner {
    recent: VecDeque<u64>,
    held: usize,
    first_held_ms: Option<u64>,
}

impl ToastPlanner {
    pub fn offer(&mut self, now_ms: u64) -> Plan {
        while self.recent.front().is_some_and(|t| now_ms.saturating_sub(*t) >= WINDOW_MS) {
            self.recent.pop_front();
        }
        if self.recent.len() < MAX_TOASTS_PER_WINDOW {
            self.recent.push_back(now_ms);
            Plan::Show
        } else {
            self.held += 1;
            self.first_held_ms.get_or_insert(now_ms);
            Plan::Hold
        }
    }

    /// Hết cửa sổ kể từ lúc bắt đầu giữ thì trả số thông báo đã giữ (để hiện "Có N thông báo mới") rồi đặt lại.
    pub fn take_summary(&mut self, now_ms: u64) -> Option<usize> {
        let first = self.first_held_ms?;
        if now_ms.saturating_sub(first) < WINDOW_MS {
            return None;
        }
        let count = std::mem::take(&mut self.held);
        self.first_held_ms = None;
        (count > 0).then_some(count)
    }
}

/// Nội dung thông báo tóm tắt khi có nhiều mục: "Có N thông báo mới".
pub fn summary_text(count: usize) -> String {
    format!("Có {count} thông báo mới")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Category;

    fn notice(alert: bool, category: Category) -> Notice {
        Notice { id: "n".into(), category, title: "T".into(), body: String::new(), link: "/x".into(), occurred_at: String::new(), alert, read: false }
    }

    #[test]
    fn chi_bao_khi_du_bon_dieu_kien() {
        let settings = Settings::default();
        let now = 1_700_000_000;
        assert!(should_alert(&notice(true, Category::Chat), true, &settings, now));
        assert!(!should_alert(&notice(false, Category::Chat), true, &settings, now), "web đang mở thì im");
        assert!(!should_alert(&notice(true, Category::Chat), false, &settings, now), "đã thấy rồi thì không báo lại");
        let mut off = Settings::default();
        off.set_alert(Category::Chat, false);
        assert!(!should_alert(&notice(true, Category::Chat), true, &off, now), "mục đã tắt");
        assert!(should_alert(&notice(true, Category::WorkChat), true, &off, now), "mục khác không ảnh hưởng");
        let mut paused = Settings::default();
        paused.pause_for(now, 3600);
        assert!(!should_alert(&notice(true, Category::Chat), true, &paused, now), "đang tạm dừng");
        assert!(should_alert(&notice(true, Category::Chat), true, &paused, now + 3600));
    }

    #[test]
    fn thu_moi_co_cong_tac_rieng_theo_may_va_khong_anh_huong_muc_khac() {
        let now = 1_700_000_000;
        let mut mail = notice(true, Category::Notification);
        mail.link = "/mail?account=a1&folder=INBOX&uid=7".into();
        let other = notice(true, Category::Notification);
        let on = Settings::default();
        assert!(should_alert(&mail, true, &on, now), "mặc định bật");
        let mut off = Settings::default();
        off.set_mail_alert(false);
        assert_eq!(alert_block_reason(&mail, true, &off, now), Some("thông báo Mail đã tắt trong cài đặt"));
        assert!(should_alert(&other, true, &off, now), "thông báo khác vẫn báo");
        let mut group_off = Settings::default();
        group_off.set_alert(Category::Notification, false);
        assert_eq!(alert_block_reason(&mail, true, &group_off, now), Some("mục này đã tắt trong cài đặt"), "tắt cả mục Thông báo cũng tắt thư");
    }

    #[test]
    fn ly_do_khong_bao_cho_tung_truong_hop_va_khong_lo_noi_dung() {
        let settings = Settings::default();
        let now = 1_700_000_000;
        assert_eq!(alert_block_reason(&notice(true, Category::Chat), true, &settings, now), None);
        assert!(alert_block_reason(&notice(false, Category::Chat), true, &settings, now).unwrap().contains("alert=false"));
        assert_eq!(alert_block_reason(&notice(true, Category::WorkChat), false, &settings, now), Some("đã thấy rồi"));
        let mut read = notice(true, Category::Chat);
        read.read = true;
        assert_eq!(alert_block_reason(&read, true, &settings, now), Some("máy chủ báo đã đọc"));
        let mut off = Settings::default();
        off.set_alert(Category::WorkChat, false);
        assert_eq!(alert_block_reason(&notice(true, Category::WorkChat), true, &off, now), Some("mục này đã tắt trong cài đặt"));
        assert_eq!(alert_block_reason(&notice(true, Category::Chat), true, &off, now), None);
        let mut paused = Settings::default();
        paused.pause_for(now, 3600);
        assert_eq!(alert_block_reason(&notice(true, Category::Chat), true, &paused, now), Some("đang tạm dừng báo"));
    }

    #[test]
    fn toi_da_3_thong_bao_trong_10_giay() {
        let mut planner = ToastPlanner::default();
        let plans: Vec<Plan> = (0..20).map(|i| planner.offer(1_000 + i * 100)).collect();
        assert_eq!(plans.iter().filter(|p| **p == Plan::Show).count(), 3);
        assert_eq!(plans.iter().filter(|p| **p == Plan::Hold).count(), 17);
    }

    #[test]
    fn gop_phan_du_thanh_mot_ban_tom_tat_dung_mot_lan() {
        let mut planner = ToastPlanner::default();
        for i in 0..20 {
            planner.offer(1_000 + i * 100);
        }
        // Thông báo thứ 4 (bị giữ đầu tiên) tới lúc 1.300 ms; hết cửa sổ ở 11.300 ms.
        assert_eq!(planner.take_summary(5_000), None, "chưa hết cửa sổ");
        assert_eq!(planner.take_summary(1_300 + WINDOW_MS - 1), None);
        assert_eq!(planner.take_summary(1_300 + WINDOW_MS), Some(17));
        assert_eq!(planner.take_summary(100_000), None, "đã gộp rồi, không lặp lại");
    }

    #[test]
    fn qua_cua_so_thi_lai_duoc_bao_binh_thuong() {
        let mut planner = ToastPlanner::default();
        assert_eq!(planner.offer(0), Plan::Show);
        assert_eq!(planner.offer(1), Plan::Show);
        assert_eq!(planner.offer(2), Plan::Show);
        assert_eq!(planner.offer(3), Plan::Hold);
        assert_eq!(planner.offer(WINDOW_MS + 5), Plan::Show);
    }

    #[test]
    fn it_thong_bao_thi_khong_co_ban_tom_tat() {
        let mut planner = ToastPlanner::default();
        planner.offer(0);
        planner.offer(10);
        assert_eq!(planner.take_summary(60_000), None);
        assert_eq!(summary_text(17), "Có 17 thông báo mới");
    }
}
