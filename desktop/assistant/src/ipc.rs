//! Lệnh từ cửa sổ danh sách (JavaScript) gửi sang Rust. Trang chỉ nói "người dùng muốn gì"; mọi việc mở đường dẫn hay đổi cài
//! đặt do Rust làm, nên trang không thể bắt Rust mở một địa chỉ tuỳ ý.

use serde_json::Value;

use crate::model::Category;
use crate::panel::Tab;
use crate::route::KINDS;
use crate::search::{Query, ReadFilter, MAX_QUERY};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UiCommand {
    /// Trang đã tải xong, cần dữ liệu đầu tiên.
    Ready,
    /// Mở thông báo theo id (Rust tra đường dẫn đã lưu).
    Open(String),
    MarkRead(String),
    MarkAll(Category),
    /// Cuộn gần cuối: nới cửa sổ của mục đó thêm 30 mục (và lấy trang cũ hơn từ server nếu máy hết mục).
    More(Category),
    SetAlert(Category, bool),
    PauseMinutes(u64),
    PauseUntil(u64),
    Resume,
    SetAutostart(bool),
    Link,
    CancelLink,
    Unlink,
    OpenWeb,
    /// Nút Đóng (X) của bộ ba nút cửa sổ: ẩn cửa sổ vào khay, app vẫn chạy (Esc không còn gửi lệnh này). Với cửa sổ tách: ẩn cửa sổ, khu
    /// vẫn tách.
    Collapse,
    /// Chọn tab trên thanh tab: Thông báo / Chat nội bộ / Chat công việc.
    Tab(Tab),
    /// Ghim: cửa sổ luôn nằm trên các cửa sổ khác.
    Pin(bool),
    /// Nút giữa của bộ ba (hoặc nhấp đúp thanh tiêu đề): phóng to kín vùng làm việc, hoặc khôi phục về đúng chỗ + cỡ trước đó.
    ToggleMaximize,
    /// Giữ chuột trên chỗ trống của thanh tab: kéo khung đi.
    DragStart,
    /// Mở/đóng phần cài đặt (trang nội bộ chiếm cả khung khi mở).
    Settings(bool),
    /// Thẻ "không tải được chat": thử lại.
    ChatRetry,
    /// Thẻ "chưa có WebView2": thử cài lại.
    InstallWebView,
    /// Mở tab đang chọn bằng trình duyệt (Thông báo → /dashboard, chat → /dashboard#chat...).
    OpenInBrowser,
    /// Tạo lại shortcut "SVN ERP" ngoài Desktop.
    CreateShortcut,
    /// Thoát trợ lý (app hỏi xác nhận).
    Quit,
    /// Nút "Kiểm tra bản mới" trong Cài đặt.
    CheckUpdate,
    /// Đóng dòng "Đã cập nhật trợ lý lên bản X".
    DismissUpdated,
    /// Nút "Quay lại" khi đang xem trang xử lý hồ sơ: về danh sách thông báo.
    CloseCase,
    /// Cài đặt "Rung khi có tin mới".
    SetShake(bool),
    /// Trả lời hộp "Chuyển trợ lý sang tài khoản mới?": `true` = Chuyển, `false` = Giữ như cũ.
    ConfirmSwitch(bool),
    /// Ô tìm / bộ lọc của danh sách: `{cmd:'search', category, text, kind?, read?: 'all'|'unread'|'read'}`.
    Search(Category, Query),
    /// Tách một khu ra cửa sổ riêng (nút "Tách ra cửa sổ riêng" hoặc kéo mục ở thanh điều hướng ra ngoài: `at` = chỗ thả, toạ độ màn
    /// hình vật lý).
    Detach { tab: Tab, at: Option<(i32, i32)> },
    /// Gộp cửa sổ tách của khu này vào lại khung.
    Attach(Tab),
    /// Nút Thu nhỏ: thu cửa sổ xuống thanh tác vụ (khung chính và cửa sổ tách riêng); app vẫn chạy.
    Minimize,
    /// Bấm phải một mục ở thanh điều hướng: `{cmd:'navMenu', tab, x, y}` (toạ độ màn hình vật lý của chỗ bấm) → app mở menu chuột phải.
    NavMenu { tab: Tab, at: (i32, i32) },
    /// Bấm phải thanh tiêu đề của cửa sổ tách riêng: `{cmd:'paneMenu', x, y}` (tab là tab của cửa sổ gửi lệnh).
    PaneMenu { at: (i32, i32) },
    /// Trang menu: người dùng chọn mục thứ `index` (`{cmd:'menuPick', index}`).
    MenuPick(usize),
    /// Trang menu: đóng menu (Esc, bấm ra ngoài).
    MenuClose,
}

/// Số mục tối đa của menu chuột phải (chỉ số lớn hơn là rác).
pub const MAX_MENU_ITEMS: u64 = 32;

pub fn parse_ui_command(text: &str) -> Option<UiCommand> {
    if text.len() > 4096 {
        return None;
    }
    let value: Value = serde_json::from_str(text).ok()?;
    let command = value.get("cmd")?.as_str()?;
    let id = || value.get("id").and_then(Value::as_str).filter(|id| !id.is_empty() && id.len() <= 100).map(str::to_owned);
    let category = || value.get("category").and_then(Value::as_str).and_then(Category::parse);
    Some(match command {
        "ready" => UiCommand::Ready,
        "open" => UiCommand::Open(id()?),
        "markRead" => UiCommand::MarkRead(id()?),
        "markAll" => UiCommand::MarkAll(category()?),
        "more" => UiCommand::More(category()?),
        "setAlert" => UiCommand::SetAlert(category()?, value.get("enabled")?.as_bool()?),
        "pauseMinutes" => UiCommand::PauseMinutes(value.get("minutes")?.as_u64().filter(|m| (1..=7 * 24 * 60).contains(m))?),
        "pauseUntil" => UiCommand::PauseUntil(value.get("ts")?.as_u64()?),
        "resume" => UiCommand::Resume,
        "setAutostart" => UiCommand::SetAutostart(value.get("enabled")?.as_bool()?),
        "link" => UiCommand::Link,
        "cancelLink" => UiCommand::CancelLink,
        "unlink" => UiCommand::Unlink,
        "openWeb" => UiCommand::OpenWeb,
        "close" | "collapse" => UiCommand::Collapse,
        "tab" => UiCommand::Tab(Tab::parse(value.get("tab")?.as_str()?)?),
        "pin" => UiCommand::Pin(value.get("pinned")?.as_bool()?),
        "toggleMaximize" | "toggleLarge" => UiCommand::ToggleMaximize,
        "dragStart" => UiCommand::DragStart,
        "settings" => UiCommand::Settings(value.get("open")?.as_bool()?),
        "chatRetry" => UiCommand::ChatRetry,
        "installWebView" => UiCommand::InstallWebView,
        "openInBrowser" => UiCommand::OpenInBrowser,
        "createShortcut" => UiCommand::CreateShortcut,
        "quit" => UiCommand::Quit,
        "checkUpdate" => UiCommand::CheckUpdate,
        "dismissUpdated" => UiCommand::DismissUpdated,
        "closeCase" => UiCommand::CloseCase,
        "setShake" => UiCommand::SetShake(value.get("enabled")?.as_bool()?),
        "confirmSwitch" => UiCommand::ConfirmSwitch(value.get("accept")?.as_bool()?),
        "detach" => {
            let tab = Tab::parse(value.get("tab")?.as_str()?)?;
            let coordinate = |key: &str| value.get(key).and_then(Value::as_f64).filter(|v| v.is_finite() && v.abs() < 1e6).map(|v| v.round() as i32);
            let at = match (coordinate("x"), coordinate("y")) {
                (Some(x), Some(y)) => Some((x, y)),
                _ => None,
            };
            UiCommand::Detach { tab, at }
        }
        "attach" => UiCommand::Attach(Tab::parse(value.get("tab")?.as_str()?)?),
        "minimize" => UiCommand::Minimize,
        "navMenu" => {
            let tab = Tab::parse(value.get("tab")?.as_str()?)?;
            UiCommand::NavMenu { tab, at: crate::menu::valid_point(value.get("x")?.as_f64()?, value.get("y")?.as_f64()?)? }
        }
        "paneMenu" => UiCommand::PaneMenu { at: crate::menu::valid_point(value.get("x")?.as_f64()?, value.get("y")?.as_f64()?)? },
        "menuPick" => UiCommand::MenuPick(value.get("index")?.as_u64().filter(|i| *i < MAX_MENU_ITEMS)? as usize),
        "menuClose" => UiCommand::MenuClose,
        "search" => {
            let text = value.get("text").and_then(Value::as_str).unwrap_or("");
            let text: String = text.chars().filter(|c| !c.is_control()).take(MAX_QUERY).collect();
            let kind = match value.get("kind").and_then(Value::as_str) {
                None | Some("") | Some("all") => None,
                Some(kind) => Some(KINDS.iter().find(|(id, _)| *id == kind)?.0.to_owned()),
            };
            let read = ReadFilter::parse(value.get("read").and_then(Value::as_str).unwrap_or("all"))?;
            UiCommand::Search(category()?, Query { text, kind, read })
        }
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn doc_cac_lenh_hop_le() {
        assert_eq!(parse_ui_command(r#"{"cmd":"ready"}"#), Some(UiCommand::Ready));
        assert_eq!(parse_ui_command(r#"{"cmd":"open","id":"n-1"}"#), Some(UiCommand::Open("n-1".into())));
        assert_eq!(parse_ui_command(r#"{"cmd":"markAll","category":"work_chat"}"#), Some(UiCommand::MarkAll(Category::WorkChat)));
        assert_eq!(parse_ui_command(r#"{"cmd":"more","category":"chat"}"#), Some(UiCommand::More(Category::Chat)));
        assert_eq!(parse_ui_command(r#"{"cmd":"setAlert","category":"chat","enabled":false}"#), Some(UiCommand::SetAlert(Category::Chat, false)));
        assert_eq!(parse_ui_command(r#"{"cmd":"pauseMinutes","minutes":60}"#), Some(UiCommand::PauseMinutes(60)));
        assert_eq!(parse_ui_command(r#"{"cmd":"unlink"}"#), Some(UiCommand::Unlink));
        assert_eq!(parse_ui_command(r#"{"cmd":"close"}"#), Some(UiCommand::Collapse));
        assert_eq!(parse_ui_command(r#"{"cmd":"tab","tab":"work"}"#), Some(UiCommand::Tab(Tab::Work)));
        assert_eq!(parse_ui_command(r#"{"cmd":"pin","pinned":true}"#), Some(UiCommand::Pin(true)));
        assert_eq!(parse_ui_command(r#"{"cmd":"confirmSwitch","accept":false}"#), Some(UiCommand::ConfirmSwitch(false)));
        assert_eq!(parse_ui_command(r#"{"cmd":"setShake","enabled":false}"#), Some(UiCommand::SetShake(false)));
        assert_eq!(parse_ui_command(r#"{"cmd":"confirmSwitch"}"#), None, "thiếu accept: không mặc định là Chuyển");
        assert_eq!(parse_ui_command(r#"{"cmd":"settings","open":false}"#), Some(UiCommand::Settings(false)));
        for (text, command) in [
            ("toggleMaximize", UiCommand::ToggleMaximize), ("toggleLarge", UiCommand::ToggleMaximize), ("dragStart", UiCommand::DragStart), ("chatRetry", UiCommand::ChatRetry),
            ("installWebView", UiCommand::InstallWebView), ("openInBrowser", UiCommand::OpenInBrowser),
            ("createShortcut", UiCommand::CreateShortcut), ("quit", UiCommand::Quit), ("collapse", UiCommand::Collapse),
            ("checkUpdate", UiCommand::CheckUpdate), ("dismissUpdated", UiCommand::DismissUpdated), ("closeCase", UiCommand::CloseCase),
        ] {
            assert_eq!(parse_ui_command(&format!(r#"{{"cmd":"{text}"}}"#)), Some(command));
        }
    }

    #[test]
    fn lenh_tach_gop_cua_so() {
        assert_eq!(parse_ui_command(r#"{"cmd":"detach","tab":"internal"}"#), Some(UiCommand::Detach { tab: Tab::Internal, at: None }));
        assert_eq!(parse_ui_command(r#"{"cmd":"detach","tab":"assistant","x":1200.4,"y":-30}"#), Some(UiCommand::Detach { tab: Tab::Assistant, at: Some((1200, -30)) }));
        assert_eq!(parse_ui_command(r#"{"cmd":"detach","tab":"work","x":1e9,"y":1}"#), Some(UiCommand::Detach { tab: Tab::Work, at: None }), "toạ độ vô lý: bỏ chỗ thả");
        assert_eq!(parse_ui_command(r#"{"cmd":"detach","tab":"x"}"#), None);
        assert_eq!(parse_ui_command(r#"{"cmd":"attach","tab":"notification"}"#), Some(UiCommand::Attach(Tab::Notification)));
        assert_eq!(parse_ui_command(r#"{"cmd":"minimize"}"#), Some(UiCommand::Minimize));
    }

    #[test]
    fn lenh_menu_chuot_phai() {
        assert_eq!(
            parse_ui_command(r#"{"cmd":"navMenu","tab":"work","x":120.4,"y":300}"#),
            Some(UiCommand::NavMenu { tab: Tab::Work, at: (120, 300) })
        );
        assert_eq!(parse_ui_command(r#"{"cmd":"paneMenu","x":-5,"y":10}"#), Some(UiCommand::PaneMenu { at: (-5, 10) }));
        assert_eq!(parse_ui_command(r#"{"cmd":"menuPick","index":2}"#), Some(UiCommand::MenuPick(2)));
        assert_eq!(parse_ui_command(r#"{"cmd":"menuClose"}"#), Some(UiCommand::MenuClose));
        for bad in [
            r#"{"cmd":"navMenu","tab":"work"}"#, r#"{"cmd":"navMenu","tab":"x","x":1,"y":1}"#, r#"{"cmd":"navMenu","tab":"work","x":1e9,"y":1}"#,
            r#"{"cmd":"paneMenu","x":"a","y":1}"#, r#"{"cmd":"menuPick","index":99}"#, r#"{"cmd":"menuPick","index":-1}"#, r#"{"cmd":"menuPick"}"#,
        ] {
            assert_eq!(parse_ui_command(bad), None, "{bad}");
        }
    }

    #[test]
    fn lenh_tim_kiem() {
        assert_eq!(
            parse_ui_command(r#"{"cmd":"search","category":"notification","text":"phiếu chi","kind":"finance","read":"unread"}"#),
            Some(UiCommand::Search(Category::Notification, Query { text: "phiếu chi".into(), kind: Some("finance".into()), read: ReadFilter::Unread }))
        );
        assert_eq!(
            parse_ui_command(r#"{"cmd":"search","category":"notification","text":""}"#),
            Some(UiCommand::Search(Category::Notification, Query::default()))
        );
        assert_eq!(parse_ui_command(r#"{"cmd":"search","category":"notification","kind":"khong-co"}"#), None);
        assert_eq!(parse_ui_command(r#"{"cmd":"search","category":"notification","read":"x"}"#), None);
        assert_eq!(parse_ui_command(r#"{"cmd":"search","text":"a"}"#), None);
        let Some(UiCommand::Search(_, query)) = parse_ui_command(&format!(r#"{{"cmd":"search","category":"chat","text":"{}"}}"#, "a".repeat(500))) else { panic!() };
        assert_eq!(query.text.len(), MAX_QUERY);
    }

    #[test]
    fn tu_choi_lenh_sai_khong_panic() {
        for bad in [
            "", "x", "[]", r#"{"cmd":5}"#, r#"{"cmd":"khong-co"}"#, r#"{"cmd":"open"}"#, r#"{"cmd":"open","id":""}"#,
            r#"{"cmd":"markAll","category":"khac"}"#, r#"{"cmd":"more"}"#, r#"{"cmd":"more","category":"x"}"#, r#"{"cmd":"setAlert","category":"chat"}"#,
            r#"{"cmd":"pauseMinutes","minutes":0}"#, r#"{"cmd":"pauseMinutes","minutes":999999}"#,
            r#"{"cmd":"tab","tab":"chat"}"#, r#"{"cmd":"tab"}"#, r#"{"cmd":"pin"}"#, r#"{"cmd":"settings","open":"x"}"#,
        ] {
            assert_eq!(parse_ui_command(bad), None, "{bad:?}");
        }
        assert_eq!(parse_ui_command(&format!(r#"{{"cmd":"open","id":"{}"}}"#, "a".repeat(5000))), None);
    }
}
