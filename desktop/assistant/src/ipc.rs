//! Lệnh từ cửa sổ danh sách (JavaScript) gửi sang Rust. Trang chỉ nói "người dùng muốn gì"; mọi việc mở đường dẫn hay đổi cài
//! đặt do Rust làm, nên trang không thể bắt Rust mở một địa chỉ tuỳ ý.

use serde_json::Value;

use crate::model::Category;
use crate::panel::Tab;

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
    /// Nút X / Esc: thu khung về biểu tượng nổi (đóng và thu là một).
    Collapse,
    /// Chọn tab trên thanh tab: Thông báo / Chat nội bộ / Chat công việc.
    Tab(Tab),
    /// Ghim khung (bấm ra ngoài không thu).
    Pin(bool),
    /// Phóng to / thu nhỏ khung.
    ToggleLarge,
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
    /// Nút ẩn/hiện khung chi tiết công việc (bên trái tab Chat công việc).
    SetDetailVisible(bool),
    /// Trả lời hộp "Chuyển trợ lý sang tài khoản mới?": `true` = Chuyển, `false` = Giữ như cũ.
    ConfirmSwitch(bool),
}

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
        "toggleLarge" => UiCommand::ToggleLarge,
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
        "setDetailVisible" => UiCommand::SetDetailVisible(value.get("visible")?.as_bool()?),
        "setShake" => UiCommand::SetShake(value.get("enabled")?.as_bool()?),
        "confirmSwitch" => UiCommand::ConfirmSwitch(value.get("accept")?.as_bool()?),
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
        assert_eq!(parse_ui_command(r#"{"cmd":"setDetailVisible","visible":false}"#), Some(UiCommand::SetDetailVisible(false)));
        assert_eq!(parse_ui_command(r#"{"cmd":"setDetailVisible"}"#), None);
        assert_eq!(parse_ui_command(r#"{"cmd":"confirmSwitch"}"#), None, "thiếu accept: không mặc định là Chuyển");
        assert_eq!(parse_ui_command(r#"{"cmd":"settings","open":false}"#), Some(UiCommand::Settings(false)));
        for (text, command) in [
            ("toggleLarge", UiCommand::ToggleLarge), ("dragStart", UiCommand::DragStart), ("chatRetry", UiCommand::ChatRetry),
            ("installWebView", UiCommand::InstallWebView), ("openInBrowser", UiCommand::OpenInBrowser),
            ("createShortcut", UiCommand::CreateShortcut), ("quit", UiCommand::Quit), ("collapse", UiCommand::Collapse),
            ("checkUpdate", UiCommand::CheckUpdate), ("dismissUpdated", UiCommand::DismissUpdated), ("closeCase", UiCommand::CloseCase),
        ] {
            assert_eq!(parse_ui_command(&format!(r#"{{"cmd":"{text}"}}"#)), Some(command));
        }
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
