//! Tuỳ chọn thanh điều hướng trái do người dùng đặt ở Cài đặt ("Menu bên trái"): khu nào hiện, theo thứ tự nào (khu hay dùng lên trên).
//! Thuần, kiểm thử được. Lưu trong `settings.json` (`navOrder`, `navHidden`; mã khu là `settings::tab_key`); mặc định (chưa chọn gì) là thứ tự của
//! `panel::ALL_TABS`, không khu nào ẩn.
//!
//! Luật:
//! - Thứ tự đã lưu bị làm sạch: mã lạ và mã lặp bị bỏ; khu mới mà bản cũ chưa biết (vd Lịch, Đơn từ) được chèn vào đúng chỗ mặc định (ngay sau khu mặc định đứng trước nó
//!   mà người dùng có; không có thì ngay trước khu đứng sau nó; không có nữa thì xuống cuối).
//! - Trợ lý AI luôn nằm CUỐI thanh (người dùng không đưa lên được; các khu khác không đi qua nó).
//! - Luôn còn ÍT NHẤT MỘT khu hiện: danh sách ẩn phủ hết thì khu đầu tiên theo thứ tự được hiện lại.
//! - "Ẩn" chỉ là không hiện ở thanh điều hướng. Khu ẩn vẫn mở được từ thông báo/toast, liên kết sâu, tìm kiếm, khay hệ thống, menu chuột phải; khi đang mở thì thanh vẫn
//!   hiện khu đó (trang nội bộ lo việc này); chưa đọc của khu ẩn vẫn tính vào huy hiệu của biểu tượng nổi.

use crate::panel::{Tab, ALL_TABS};
use crate::settings::tab_key;

/// Số mã tối đa chấp nhận mỗi danh sách từ trang nội bộ (rác dài hơn bị bỏ cả lệnh). Phải LỚN HƠN số khu (`ALL_TABS`, hiện 19): vượt là lệnh lưu menu bị từ chối cả cụm.
pub const MAX_KEYS: usize = 24;

/// Thứ tự đầy đủ của mọi khu và tập khu bị ẩn, đã làm sạch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Nav {
    pub order: Vec<Tab>,
    pub hidden: Vec<Tab>,
}

impl Nav {
    pub fn order_keys(&self) -> Vec<String> {
        self.order.iter().map(|tab| tab_key(*tab).to_owned()).collect()
    }

    pub fn hidden_keys(&self) -> Vec<String> {
        self.hidden.iter().map(|tab| tab_key(*tab).to_owned()).collect()
    }

    pub fn is_hidden(&self, tab: Tab) -> bool {
        self.hidden.contains(&tab)
    }
}

/// Làm sạch thứ tự và danh sách ẩn đã lưu (hoặc từ trang nội bộ) thành `Nav` đầy đủ.
pub fn resolve(order: &[String], hidden: &[String]) -> Nav {
    let mut result: Vec<Tab> = Vec::new();
    for key in order {
        if let Some(tab) = Tab::parse(key) {
            if !result.contains(&tab) {
                result.push(tab);
            }
        }
    }
    // Khu thiếu (bản cũ chưa có, hoặc chưa từng lưu): chèn ngay sau khu mặc định đứng trước nó đang có trong danh sách; không có khu nào đứng trước thì lên đầu.
    for (index, tab) in ALL_TABS.iter().enumerate() {
        if result.contains(tab) {
            continue;
        }
        let after = ALL_TABS[..index].iter().rev().find_map(|before| result.iter().position(|t| t == before)).map(|position| position + 1);
        let before = || ALL_TABS[index + 1..].iter().find_map(|next| result.iter().position(|t| t == next));
        let at = after.or_else(before).unwrap_or(result.len());
        result.insert(at, *tab);
    }
    // Trợ lý AI LUÔN nằm dưới cùng thanh điều hướng, dù thứ tự đã lưu đặt nó ở đâu.
    if let Some(at) = result.iter().position(|tab| *tab == Tab::Assistant) {
        let assistant = result.remove(at);
        result.push(assistant);
    }
    let mut hide: Vec<Tab> = Vec::new();
    for key in hidden {
        if let Some(tab) = Tab::parse(key) {
            if !hide.contains(&tab) {
                hide.push(tab);
            }
        }
    }
    hide.sort_by_key(|tab| result.iter().position(|t| t == tab));
    if let Some(first) = result.first().copied() {
        if hide.len() >= result.len() {
            hide.retain(|tab| *tab != first);
        }
    }
    Nav { order: result, hidden: hide }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn mac_dinh_la_thu_tu_cua_thanh_va_khong_an_khu_nao() {
        let nav = resolve(&[], &[]);
        assert_eq!(nav.order, ALL_TABS.to_vec());
        assert!(nav.hidden.is_empty());
        assert_eq!(
            nav.order_keys(),
            keys(&["notification", "internal", "work", "projects", "procedures", "calendar", "meetings", "requests", "documents", "correspondence", "crm", "finance", "inventory", "maintenance", "reports", "mail", "customers", "social", "assistant"]),
            "Thông báo, Chat nội bộ, Trao đổi công việc, Dự án, Quy trình, Lịch, Họp, Nhân sự, Tài liệu, Văn thư, Kinh doanh, Tài chính, Kho, Bảo trì, Báo cáo, Thư, Khách hàng, Mạng nội bộ, Trợ lý AI (luôn cuối)"
        );
    }

    #[test]
    fn thu_tu_da_chon_duoc_giu_ma_la_va_ma_lap_bi_bo() {
        let nav = resolve(&keys(&["documents", "internal", "bogus", "documents", "notification", "work", "calendar", "meetings", "requests", "assistant"]), &[]);
        assert_eq!(
            nav.order_keys(),
            keys(&["documents", "correspondence", "crm", "finance", "inventory", "maintenance", "reports", "mail", "customers", "social", "internal", "notification", "work", "projects", "procedures", "calendar", "meetings", "requests", "assistant"]),
            "khu mới (Dự án, Quy trình, Văn thư, Tài chính, Mạng nội bộ) chèn đúng chỗ mặc định; Trợ lý AI cuối"
        );
        // Trợ lý AI đứng đầu trong bản lưu vẫn bị đẩy xuống cuối.
        let nav = resolve(&keys(&["assistant", "work", "notification"]), &[]);
        assert_eq!(*nav.order.last().unwrap(), Tab::Assistant);
        assert_eq!(nav.order.iter().filter(|t| **t == Tab::Assistant).count(), 1);
    }

    #[test]
    fn khu_moi_cua_ban_cu_chen_dung_cho_mac_dinh() {
        // Người dùng cũ chỉ có sáu khu, đã đưa Tài liệu lên đầu: Lịch vào sau Công việc, Đơn từ vào sau Họp.
        let nav = resolve(&keys(&["documents", "notification", "internal", "work", "meetings", "assistant"]), &[]);
        assert_eq!(
            nav.order_keys(),
            keys(&["documents", "correspondence", "crm", "finance", "inventory", "maintenance", "reports", "mail", "customers", "social", "notification", "internal", "work", "projects", "procedures", "calendar", "meetings", "requests", "assistant"])
        );
        // Khu mặc định đứng trước không còn trong danh sách đã lưu thì lùi tiếp về trước; không có gì phía trước thì vào ngay trước khu đứng sau.
        let nav = resolve(&keys(&["assistant"]), &[]);
        assert_eq!(nav.order[0], Tab::Notification);
        assert_eq!(*nav.order.last().unwrap(), Tab::Assistant);
        assert_eq!(nav.order.len(), ALL_TABS.len());
        let nav = resolve(&keys(&["documents", "internal"]), &[]);
        let at = |tab: Tab| nav.order.iter().position(|t| *t == tab).unwrap();
        assert_eq!(nav.order[0], Tab::Documents, "khu thiếu không đẩy khu người dùng đã đặt lên đầu xuống");
        assert!(nav.order.len() == ALL_TABS.len() && at(Tab::Notification) < at(Tab::Internal) && at(Tab::Internal) < at(Tab::Work));
    }

    #[test]
    fn an_theo_thu_tu_khong_lap_ma_la_bi_bo() {
        let nav = resolve(&[], &keys(&["assistant", "meetings", "assistant", "bogus"]));
        assert_eq!(nav.hidden, vec![Tab::Meetings, Tab::Assistant]);
        assert!(nav.is_hidden(Tab::Meetings) && !nav.is_hidden(Tab::Work));
    }

    #[test]
    fn khong_cho_an_het_luon_con_it_nhat_mot_khu() {
        let all: Vec<String> = ALL_TABS.iter().map(|tab| tab_key(*tab).to_owned()).collect();
        let nav = resolve(&[], &all);
        assert_eq!(nav.hidden.len(), ALL_TABS.len() - 1);
        assert!(!nav.is_hidden(Tab::Notification), "khu đầu tiên theo thứ tự được hiện lại");
        let nav = resolve(&keys(&["work", "notification"]), &all);
        assert!(!nav.is_hidden(Tab::Work), "khu đầu tiên theo thứ tự ĐÃ CHỌN được hiện lại");
        assert_eq!(nav.hidden.len(), ALL_TABS.len() - 1);
    }

    #[test]
    fn luu_roi_doc_lai_ra_cung_ket_qua() {
        let nav = resolve(&keys(&["work", "internal"]), &keys(&["documents"]));
        let again = resolve(&nav.order_keys(), &nav.hidden_keys());
        assert_eq!(nav, again);
    }
}
