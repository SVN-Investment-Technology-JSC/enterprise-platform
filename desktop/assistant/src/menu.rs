//! Menu chuột phải của trợ lý (mục 5l): bấm phải một mục ở thanh điều hướng trái (Thông báo / Chat nội bộ / Công việc / Trợ lý AI). Thuần, có
//! test: menu có những mục gì theo trạng thái, cỡ và chỗ đặt cửa sổ menu.
//!
//! Menu vẽ bằng chính trang nội bộ (`ui/index.src.html`, chế độ `menu`) trong MỘT cửa sổ bật nhỏ riêng của app (không viền, không có ô trên
//! thanh tác vụ, nổi trên cùng): thanh điều hướng chỉ rộng 72 logic nên menu vẽ trong trang của nó sẽ bị cắt. Trang menu chỉ báo "chọn mục thứ i" / "đóng"; app giữ danh sách hành động, trang không thể bắt app làm việc gì khác.

use serde_json::{json, Value};

use crate::geometry::{scaled, Rect};
use crate::panel::Tab;

/// Việc app làm khi người dùng chọn một mục.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuAction {
    /// Mở khu trong khung trợ lý.
    Open(Tab),
    /// Đánh dấu đã đọc mọi thông báo (khu Thông báo).
    MarkAllRead,
    /// Mở khu trên trình duyệt.
    OpenInBrowser(Tab),
    /// Mở thẳng cửa sổ soạn thư mới (khu Thư).
    ComposeMail,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MenuItem {
    pub label: String,
    /// Tên biểu tượng trong bộ biểu tượng của trang nội bộ (`ICONS`).
    pub icon: &'static str,
    pub action: MenuAction,
    /// Vạch ngăn phía trên mục này.
    pub separator: bool,
    /// Mục bật/tắt: `Some(đang bật)`.
    pub checked: Option<bool>,
    pub disabled: bool,
    /// Mục nguy hiểm/đóng (chữ đỏ khi rê).
    pub danger: bool,
}

impl MenuItem {
    fn new(label: impl Into<String>, icon: &'static str, action: MenuAction) -> MenuItem {
        MenuItem { label: label.into(), icon, action, separator: false, checked: None, disabled: false, danger: false }
    }

    fn sep(mut self) -> MenuItem {
        self.separator = true;
        self
    }

    fn disabled_if(mut self, disabled: bool) -> MenuItem {
        self.disabled = disabled;
        self
    }
}

/// Tên đầy đủ của khu (tiêu đề menu, nhãn "Mở …").
pub fn tab_title(tab: Tab) -> &'static str {
    match tab {
        Tab::Notification => "Thông báo",
        Tab::Internal => "Chat nội bộ",
        Tab::Work => "Trao đổi công việc",
        Tab::Assistant => "Trợ lý AI",
        Tab::Documents => "Tài liệu",
        Tab::Meetings => "Họp bằng link",
        Tab::Calendar => "Lịch",
        Tab::Requests => "Nhân sự",
        Tab::Projects => "Dự án",
        Tab::Procedures => "Quy trình",
        Tab::Social => "Mạng nội bộ",
        Tab::Correspondence => "Văn thư",
        Tab::Crm => "Kinh doanh",
        Tab::Finance => "Tài chính",
        Tab::Inventory => "Kho & Tài sản",
        Tab::Maintenance => "Bảo trì",
        Tab::Reports => "Báo cáo",
        Tab::Mail => "Thư",
        Tab::Customers => "Khách hàng",
    }
}

/// Đường dẫn ERP mở khu trên trình duyệt.
pub fn browser_path(tab: Tab) -> &'static str {
    match tab {
        Tab::Notification => "/dashboard",
        Tab::Internal => "/dashboard#chat",
        Tab::Work => "/dashboard#chat/work",
        Tab::Assistant => "/modules/assistant/",
        Tab::Documents => "/modules/shared",
        Tab::Meetings => "/dashboard",
        Tab::Calendar => "/calendar",
        Tab::Requests => "/modules/hrm",
        Tab::Projects => "/modules/workspace",
        Tab::Procedures => "/modules/procedure",
        Tab::Social => "/modules/social",
        Tab::Correspondence => "/modules/correspondence",
        Tab::Crm => "/modules/crm",
        Tab::Finance => "/modules/finance",
        Tab::Inventory => "/modules/inventory",
        Tab::Maintenance => "/modules/maintenance",
        Tab::Reports => "/reports",
        Tab::Mail => "/mail",
        Tab::Customers => "/customers",
    }
}

/// Trạng thái để dựng menu của một mục ở thanh điều hướng.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct NavContext {
    /// Số thông báo chưa đọc (khu Thông báo).
    pub unread: u64,
}

/// Menu chuột phải của một mục ở thanh điều hướng trái.
pub fn nav_menu(tab: Tab, context: NavContext) -> Vec<MenuItem> {
    let mut items = vec![
        MenuItem::new(format!("Mở {}", tab_title(tab).to_lowercase()), tab_icon(tab), MenuAction::Open(tab)),
        MenuItem::new("Mở trên trình duyệt", "external", MenuAction::OpenInBrowser(tab)).sep(),
    ];
    if tab == Tab::Mail {
        items.insert(1, MenuItem::new("Thư mới", "mail", MenuAction::ComposeMail));
    }
    if tab == Tab::Notification {
        items.push(MenuItem::new("Đánh dấu tất cả đã đọc", "check", MenuAction::MarkAllRead).sep().disabled_if(context.unread == 0));
    }
    items
}

fn tab_icon(tab: Tab) -> &'static str {
    match tab {
        Tab::Notification => "bell",
        Tab::Internal => "chat",
        Tab::Work => "briefcase",
        Tab::Assistant => "bot",
        Tab::Documents => "folder",
        Tab::Meetings => "video",
        Tab::Calendar => "calendar",
        Tab::Requests => "users",
        Tab::Projects => "folderKanban",
        Tab::Procedures => "workflow",
        Tab::Social => "newspaper",
        Tab::Correspondence => "stamp",
        Tab::Crm => "handshake",
        Tab::Finance => "landmark",
        Tab::Inventory => "package",
        Tab::Maintenance => "wrench",
        Tab::Reports => "chartBar",
        Tab::Mail => "mail",
        Tab::Customers => "headset",
    }
}

/// Dữ liệu gửi trang menu: tiêu đề nhỏ + các mục (trang chỉ trả lại vị trí mục được chọn).
pub fn menu_json(title: &str, items: &[MenuItem]) -> Value {
    json!({
        "title": title,
        "items": items.iter().map(|item| json!({
            "label": item.label,
            "icon": item.icon,
            "separator": item.separator,
            "checked": item.checked,
            "disabled": item.disabled,
            "danger": item.danger,
        })).collect::<Vec<_>>(),
    })
}

/// Thước của trang menu (logic, khớp CSS chế độ `menu` của `index.src.html`).
pub const MENU_WIDTH: f64 = 248.0;
const MENU_PAD: f64 = 6.0;
const MENU_TITLE: f64 = 26.0;
const MENU_ITEM: f64 = 34.0;
const MENU_SEPARATOR: f64 = 9.0;

/// Cỡ cửa sổ menu (vật lý) theo số mục và DPI.
pub fn menu_size(items: &[MenuItem], scale: f64) -> (i32, i32) {
    let separators = items.iter().skip(1).filter(|item| item.separator).count() as f64;
    let height = MENU_PAD * 2.0 + MENU_TITLE + MENU_ITEM * items.len() as f64 + MENU_SEPARATOR * separators;
    (scaled(MENU_WIDTH, scale), scaled(height, scale))
}

/// Chỗ đặt menu tại điểm bấm `at` (vật lý): mở sang phải/xuống dưới, sát mép thì lật sang trái/lên trên, luôn nằm trong vùng làm việc.
pub fn place_menu(at: (i32, i32), size: (i32, i32), work: Rect) -> Rect {
    let (w, h) = (size.0.min(work.w).max(1), size.1.min(work.h).max(1));
    let mut x = if at.0 + w > work.right() { at.0 - w } else { at.0 };
    let mut y = if at.1 + h > work.bottom() { at.1 - h } else { at.1 };
    x = x.clamp(work.x, work.right() - w);
    y = y.clamp(work.y, work.bottom() - h);
    Rect::new(x, y, w, h)
}

/// Điểm bấm hợp lệ (toạ độ màn hình vật lý trang gửi lên): số hữu hạn, không vô lý.
pub fn valid_point(x: f64, y: f64) -> Option<(i32, i32)> {
    (x.is_finite() && y.is_finite() && x.abs() < 1e6 && y.abs() < 1e6).then(|| (x.round() as i32, y.round() as i32))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn actions(items: &[MenuItem]) -> Vec<MenuAction> {
        items.iter().map(|item| item.action).collect()
    }

    #[test]
    fn khu_thu_co_muc_thu_moi_mo_thang_cua_so_soan_thu() {
        let items = nav_menu(Tab::Mail, NavContext::default());
        assert_eq!(actions(&items), vec![MenuAction::Open(Tab::Mail), MenuAction::ComposeMail, MenuAction::OpenInBrowser(Tab::Mail)]);
        assert_eq!(items[1].label, "Thư mới");
    }

    #[test]
    fn khu_khach_hang_co_mo_va_mo_tren_trinh_duyet() {
        let items = nav_menu(Tab::Customers, NavContext::default());
        assert_eq!(actions(&items), vec![MenuAction::Open(Tab::Customers), MenuAction::OpenInBrowser(Tab::Customers)]);
        assert_eq!((items[0].label.as_str(), items[0].icon), ("Mở khách hàng", "headset"));
        assert_eq!(browser_path(Tab::Customers), "/customers");
        assert_eq!(tab_title(Tab::Customers), "Khách hàng");
    }

    #[test]
    fn menu_muc_co_mo_khu_va_mo_tren_trinh_duyet() {
        let items = nav_menu(Tab::Internal, NavContext::default());
        assert_eq!(actions(&items), vec![MenuAction::Open(Tab::Internal), MenuAction::OpenInBrowser(Tab::Internal)]);
        assert_eq!(items[0].label, "Mở chat nội bộ");
        assert!(items[1].separator && !items[0].disabled && !items[1].disabled);
        // Không còn mục tách/gộp cửa sổ (tính năng đã bỏ).
        for tab in crate::panel::ALL_TABS {
            assert!(nav_menu(tab, NavContext { unread: 1 }).iter().all(|i| !i.label.contains("cửa sổ riêng") && !i.label.contains("Gộp")), "{tab:?}");
        }
    }

    #[test]
    fn thong_bao_co_danh_dau_tat_ca_da_doc() {
        let items = nav_menu(Tab::Notification, NavContext { unread: 3 });
        let last = items.last().unwrap();
        assert_eq!(last.action, MenuAction::MarkAllRead);
        assert!(last.separator && !last.disabled);
        let none = nav_menu(Tab::Notification, NavContext { unread: 0 });
        assert!(none.last().unwrap().disabled, "không còn gì chưa đọc thì mờ");
        assert!(!nav_menu(Tab::Assistant, NavContext::default()).iter().any(|i| i.action == MenuAction::MarkAllRead));
    }

    #[test]
    fn du_lieu_gui_trang_menu() {
        let items = nav_menu(Tab::Internal, NavContext::default());
        let value = menu_json("Chat nội bộ", &items);
        assert_eq!(value["title"], "Chat nội bộ");
        assert_eq!(value["items"].as_array().unwrap().len(), 2);
        assert_eq!(value["items"][1]["separator"], true);
        assert_eq!(value["items"][0]["checked"], Value::Null);
    }

    #[test]
    fn co_va_cho_dat_menu() {
        let items = nav_menu(Tab::Internal, NavContext::default());
        // 6*2 + 26 + 2*34 + 9 = 115.
        assert_eq!(menu_size(&items, 1.0), (248, 115));
        assert_eq!(menu_size(&items, 1.5), (372, 173));
        let work = Rect::new(0, 0, 1920, 1040);
        assert_eq!(place_menu((100, 200), (248, 115), work), Rect::new(100, 200, 248, 115));
        // Sát mép phải / dưới: lật sang trái / lên trên.
        assert_eq!(place_menu((1900, 1000), (248, 115), work), Rect::new(1652, 885, 248, 115));
        // Màn hình phụ bên trái (toạ độ âm): vẫn trong vùng làm việc.
        let left = Rect::new(-1280, 0, 1280, 984);
        assert_eq!(place_menu((-1300, 10), (248, 115), left), Rect::new(-1280, 10, 248, 115));
        assert_eq!(valid_point(10.6, -3.2), Some((11, -3)));
        assert_eq!(valid_point(f64::NAN, 1.0), None);
        assert_eq!(valid_point(1e9, 1.0), None);
    }

    #[test]
    fn duong_dan_mo_tren_trinh_duyet() {
        assert_eq!(browser_path(Tab::Work), "/dashboard#chat/work");
        assert_eq!(browser_path(Tab::Assistant), "/modules/assistant/");
    }
}
