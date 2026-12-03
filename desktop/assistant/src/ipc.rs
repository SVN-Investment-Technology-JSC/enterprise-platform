//! Lệnh từ cửa sổ danh sách (JavaScript) gửi sang Rust. Trang chỉ nói "người dùng muốn gì"; mọi việc mở đường dẫn hay đổi cài
//! đặt do Rust làm, nên trang không thể bắt Rust mở một địa chỉ tuỳ ý.

use serde_json::Value;

use crate::model::Category;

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
    Close,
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
        "close" => UiCommand::Close,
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
    }

    #[test]
    fn tu_choi_lenh_sai_khong_panic() {
        for bad in [
            "", "x", "[]", r#"{"cmd":5}"#, r#"{"cmd":"khong-co"}"#, r#"{"cmd":"open"}"#, r#"{"cmd":"open","id":""}"#,
            r#"{"cmd":"markAll","category":"khac"}"#, r#"{"cmd":"more"}"#, r#"{"cmd":"more","category":"x"}"#, r#"{"cmd":"setAlert","category":"chat"}"#,
            r#"{"cmd":"pauseMinutes","minutes":0}"#, r#"{"cmd":"pauseMinutes","minutes":999999}"#,
        ] {
            assert_eq!(parse_ui_command(bad), None, "{bad:?}");
        }
        assert_eq!(parse_ui_command(&format!(r#"{{"cmd":"open","id":"{}"}}"#, "a".repeat(5000))), None);
    }
}
