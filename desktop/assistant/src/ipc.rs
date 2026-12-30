//! Lệnh từ cửa sổ danh sách (JavaScript) gửi sang Rust. Trang chỉ nói "người dùng muốn gì"; mọi việc mở đường dẫn hay đổi cài
//! đặt do Rust làm, nên trang không thể bắt Rust mở một địa chỉ tuỳ ý.

use serde_json::Value;

use crate::model::Category;
use crate::panel::Tab;
use crate::route::KINDS;
use crate::search::{Query, ReadFilter, MAX_QUERY};
use crate::workwin::OnTabSwitch;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UiCommand {
    /// Trang đã tải xong, cần dữ liệu đầu tiên.
    Ready,
    /// Kéo icon Tài liệu/Họp ra khỏi thanh điều hướng: tách thành cửa sổ riêng (khu trong khung vẫn còn).
    DetachTool(Tab),
    /// Nút "Tùy chọn nhận thông báo": mở trang `chat::NOTICE_PREFS_PAGE` trong cửa sổ riêng (không nhận đường dẫn từ trang).
    OpenNoticePrefs,
    /// Mục "Lịch sử hoạt động" ở Cài đặt: mở trang `chat::ACTIVITY_PAGE` trong cửa sổ riêng (không nhận đường dẫn từ trang).
    OpenActivity,
    /// Mở thông báo theo id (Rust tra đường dẫn đã lưu).
    Open(String),
    MarkRead(String),
    MarkAll(Category),
    /// Cuộn gần cuối: nới cửa sổ của mục đó thêm 30 mục (và lấy trang cũ hơn từ server nếu máy hết mục).
    More(Category),
    SetAlert(Category, bool),
    SetMailAlert(bool),
    PauseMinutes(u64),
    PauseUntil(u64),
    Resume,
    SetAutostart(bool),
    Link,
    CancelLink,
    Unlink,
    OpenWeb,
    /// Mục "Email cá nhân" trong Cài đặt › Tài khoản: mở trang Tài khoản của tôi (`/account`) trên trình duyệt (email cá nhân, đổi mật khẩu).
    OpenAccount,
    /// Nút Đóng (X) của bộ ba nút cửa sổ: ẩn cửa sổ vào khay, app vẫn chạy (Esc không còn gửi lệnh này).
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
    /// Cài đặt "Khi chuyển tab ở trợ lý, cửa sổ chi tiết đang mở": `{cmd:'setWorkWindowsOnTabSwitch', value:'keep'|'minimize'}`.
    SetWorkWindowsOnTabSwitch(OnTabSwitch),
    /// Như trên cho từng khu: `{cmd:'setWorkWindowsForTab', tab:'internal', value:'keep'|'minimize'}`.
    SetWorkWindowsForTab(Tab, OnTabSwitch),
    /// Cài đặt "Menu bên trái": `{cmd:'setNav', order:['notification',...], hidden:['assistant',...]}` — thứ tự và khu ẩn (mã khu); app làm sạch (`nav::resolve`) rồi lưu.
    SetNav { order: Vec<Tab>, hidden: Vec<Tab> },
    /// Cài đặt "Biểu tượng nổi luôn nằm trên các cửa sổ khác": `{cmd:'setBubbleAlwaysOnTop', enabled}`.
    SetBubbleAlwaysOnTop(bool),
    /// Kéo mép phải thanh điều hướng: bề rộng mới (logic). `commit` = thả chuột (lưu cài đặt); trong lúc kéo chỉ dàn lại khung.
    RailWidth { width: u16, commit: bool },
    /// Cài đặt cỡ biểu tượng và cỡ chữ của thanh điều hướng (mức 0–3, đã kẹp).
    RailLook { icon: u8, font: u8 },
    /// Nút Thu nhỏ: thu khung xuống thanh tác vụ; app vẫn chạy.
    Minimize,
    /// Bấm phải một mục ở thanh điều hướng: `{cmd:'navMenu', tab, x, y}` (toạ độ màn hình vật lý của chỗ bấm) → app mở menu chuột phải.
    NavMenu { tab: Tab, at: (i32, i32) },
    /// Trang menu: người dùng chọn mục thứ `index` (`{cmd:'menuPick', index}`).
    MenuPick(usize),
    /// Trang menu: đóng menu (Esc, bấm ra ngoài).
    MenuClose,
    /// Cài đặt "Phím tắt cắt màn hình": `{cmd:'setScreenshotHotkey', combo?:'Ctrl+Alt+A', enabled}`. `combo` đã chuẩn hoá (`shot::Hotkey`); sai dạng thì
    /// cả lệnh bị bỏ (trang tự kiểm trước và hiện lỗi).
    SetScreenshotHotkey { combo: Option<String>, enabled: bool },
    /// Ô bắt phím đang mở (`true`) / đã đóng: app tạm nhả phím tắt toàn cục để người dùng bấm lại được chính tổ hợp đó trong ô.
    HotkeyCapture(bool),
    /// Nút "Cắt màn hình ngay" trong Cài đặt.
    Screenshot,
    /// Kéo một khu từ thanh điều hướng vào vùng hiển thị để chia khung (`crate::split`): `{cmd:'splitDrag', tab, phase:'start'|'move'|'end'|'cancel', x, y}`,
    /// toạ độ màn hình vật lý của con trỏ (như `navMenu`).
    SplitDrag { tab: Tab, phase: DragPhase, at: (i32, i32) },
    /// Nút đóng (X) trên tiêu đề khung thứ `index`.
    SplitClose(usize),
    /// Nút "Bố cục": chọn bố cục có sẵn.
    SplitPreset(crate::split::Preset),
    /// Kéo thanh giữa hai khung trên thanh tiêu đề: tỉ lệ mới (phần vạn, cộng lại ~10000). `commit` = thả chuột.
    SplitWeights { weights: Vec<u16>, commit: bool },
}

/// Giai đoạn của một lần kéo khu vào vùng hiển thị.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DragPhase {
    Start,
    Move,
    End,
    Cancel,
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
        "detachTool" => UiCommand::DetachTool(Tab::parse(value.get("tab")?.as_str()?).filter(|tab| tab.is_tool())?),
        "noticePrefs" => UiCommand::OpenNoticePrefs,
        "activity" => UiCommand::OpenActivity,
        "open" => UiCommand::Open(id()?),
        "markRead" => UiCommand::MarkRead(id()?),
        "markAll" => UiCommand::MarkAll(category()?),
        "more" => UiCommand::More(category()?),
        "setAlert" => UiCommand::SetAlert(category()?, value.get("enabled")?.as_bool()?),
        "setMailAlert" => UiCommand::SetMailAlert(value.get("enabled")?.as_bool()?),
        "pauseMinutes" => UiCommand::PauseMinutes(value.get("minutes")?.as_u64().filter(|m| (1..=7 * 24 * 60).contains(m))?),
        "pauseUntil" => UiCommand::PauseUntil(value.get("ts")?.as_u64()?),
        "resume" => UiCommand::Resume,
        "setAutostart" => UiCommand::SetAutostart(value.get("enabled")?.as_bool()?),
        "link" => UiCommand::Link,
        "cancelLink" => UiCommand::CancelLink,
        "unlink" => UiCommand::Unlink,
        "openWeb" => UiCommand::OpenWeb,
        "openAccount" => UiCommand::OpenAccount,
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
        "setNav" => {
            // Mỗi danh sách là mảng mã khu hợp lệ, tối đa `nav::MAX_KEYS`; mã lạ làm hỏng cả lệnh (không đoán ý).
            let tabs = |name: &str| -> Option<Vec<Tab>> {
                let items = value.get(name)?.as_array().filter(|items| items.len() <= crate::nav::MAX_KEYS)?;
                items.iter().map(|item| Tab::parse(item.as_str()?)).collect()
            };
            UiCommand::SetNav { order: tabs("order")?, hidden: tabs("hidden")? }
        }
        "setBubbleAlwaysOnTop" => UiCommand::SetBubbleAlwaysOnTop(value.get("enabled")?.as_bool()?),
        "railLook" => UiCommand::RailLook {
            icon: crate::panel::clamp_rail_level(u8::try_from(value.get("icon")?.as_u64()?.min(255)).ok()),
            font: crate::panel::clamp_rail_level(u8::try_from(value.get("font")?.as_u64()?.min(255)).ok()),
        },
        "railWidth" => UiCommand::RailWidth {
            width: crate::panel::clamp_rail(Some(value.get("width")?.as_f64()?)) as u16,
            commit: value.get("commit").and_then(Value::as_bool).unwrap_or(false),
        },
        "setWorkWindowsForTab" => UiCommand::SetWorkWindowsForTab(Tab::parse(value.get("tab")?.as_str()?)?, OnTabSwitch::parse(value.get("value")?.as_str()?)?),
        "setWorkWindowsOnTabSwitch" => UiCommand::SetWorkWindowsOnTabSwitch(OnTabSwitch::parse(value.get("value")?.as_str()?)?),
        "minimize" => UiCommand::Minimize,
        "navMenu" => {
            let tab = Tab::parse(value.get("tab")?.as_str()?)?;
            UiCommand::NavMenu { tab, at: crate::menu::valid_point(value.get("x")?.as_f64()?, value.get("y")?.as_f64()?)? }
        }
        "menuPick" => UiCommand::MenuPick(value.get("index")?.as_u64().filter(|i| *i < MAX_MENU_ITEMS)? as usize),
        "menuClose" => UiCommand::MenuClose,
        "splitDrag" => UiCommand::SplitDrag {
            tab: Tab::parse(value.get("tab")?.as_str()?).filter(|tab| crate::split::splittable(*tab))?,
            phase: match value.get("phase")?.as_str()? {
                "start" => DragPhase::Start,
                "move" => DragPhase::Move,
                "end" => DragPhase::End,
                "cancel" => DragPhase::Cancel,
                _ => return None,
            },
            at: crate::menu::valid_point(value.get("x")?.as_f64()?, value.get("y")?.as_f64()?)?,
        },
        "splitClose" => UiCommand::SplitClose(value.get("index")?.as_u64().filter(|i| (*i as usize) < crate::split::MAX_PANES)? as usize),
        "splitPreset" => UiCommand::SplitPreset(crate::split::Preset::parse(value.get("preset")?.as_str()?)?),
        "splitWeights" => {
            let items = value.get("weights")?.as_array().filter(|items| (2..=crate::split::MAX_PANES).contains(&items.len()))?;
            let weights = items
                .iter()
                .map(|item| item.as_f64().filter(|w| w.is_finite() && *w > 0.0).map(|w| (w * 10_000.0).round().clamp(1.0, 10_000.0) as u16))
                .collect::<Option<Vec<u16>>>()?;
            UiCommand::SplitWeights { weights, commit: value.get("commit").and_then(Value::as_bool).unwrap_or(false) }
        }
        "setScreenshotHotkey" => UiCommand::SetScreenshotHotkey {
            combo: match value.get("combo") {
                None | Some(Value::Null) => None,
                Some(raw) => Some(crate::shot::Hotkey::parse(raw.as_str()?).ok()?.label()),
            },
            enabled: value.get("enabled")?.as_bool()?,
        },
        "hotkeyCapture" => UiCommand::HotkeyCapture(value.get("active")?.as_bool()?),
        "screenshot" => UiCommand::Screenshot,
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
    fn lenh_phim_tat_cat_man_hinh() {
        assert_eq!(
            parse_ui_command(r#"{"cmd":"setScreenshotHotkey","combo":"alt+ctrl+a","enabled":true}"#),
            Some(UiCommand::SetScreenshotHotkey { combo: Some("Ctrl+Alt+A".into()), enabled: true })
        );
        assert_eq!(
            parse_ui_command(r#"{"cmd":"setScreenshotHotkey","enabled":false}"#),
            Some(UiCommand::SetScreenshotHotkey { combo: None, enabled: false })
        );
        assert_eq!(parse_ui_command(r#"{"cmd":"setScreenshotHotkey","combo":"A","enabled":true}"#), None, "tổ hợp chiếm phím gõ");
        assert_eq!(parse_ui_command(r#"{"cmd":"setScreenshotHotkey","combo":7,"enabled":true}"#), None);
        assert_eq!(parse_ui_command(r#"{"cmd":"setScreenshotHotkey","combo":"Ctrl+Alt+A"}"#), None, "thiếu enabled");
        assert_eq!(parse_ui_command(r#"{"cmd":"hotkeyCapture","active":true}"#), Some(UiCommand::HotkeyCapture(true)));
        assert_eq!(parse_ui_command(r#"{"cmd":"screenshot"}"#), Some(UiCommand::Screenshot));
    }

    #[test]
    fn doc_cac_lenh_hop_le() {
        assert_eq!(parse_ui_command(r#"{"cmd":"ready"}"#), Some(UiCommand::Ready));
        assert_eq!(parse_ui_command(r#"{"cmd":"open","id":"n-1"}"#), Some(UiCommand::Open("n-1".into())));
        assert_eq!(parse_ui_command(r#"{"cmd":"markAll","category":"work_chat"}"#), Some(UiCommand::MarkAll(Category::WorkChat)));
        assert_eq!(parse_ui_command(r#"{"cmd":"more","category":"chat"}"#), Some(UiCommand::More(Category::Chat)));
        assert_eq!(parse_ui_command(r#"{"cmd":"setAlert","category":"chat","enabled":false}"#), Some(UiCommand::SetAlert(Category::Chat, false)));
        assert_eq!(parse_ui_command(r#"{"cmd":"setMailAlert","enabled":false}"#), Some(UiCommand::SetMailAlert(false)));
        assert_eq!(parse_ui_command(r#"{"cmd":"setMailAlert"}"#), None);
        assert_eq!(parse_ui_command(r#"{"cmd":"pauseMinutes","minutes":60}"#), Some(UiCommand::PauseMinutes(60)));
        assert_eq!(parse_ui_command(r#"{"cmd":"unlink"}"#), Some(UiCommand::Unlink));
        assert_eq!(parse_ui_command(r#"{"cmd":"close"}"#), Some(UiCommand::Collapse));
        assert_eq!(parse_ui_command(r#"{"cmd":"tab","tab":"work"}"#), Some(UiCommand::Tab(Tab::Work)));
        assert_eq!(parse_ui_command(r#"{"cmd":"detachTool","tab":"documents"}"#), Some(UiCommand::DetachTool(Tab::Documents)));
        assert_eq!(parse_ui_command(r#"{"cmd":"detachTool","tab":"meetings"}"#), Some(UiCommand::DetachTool(Tab::Meetings)));
        assert_eq!(parse_ui_command(r#"{"cmd":"detachTool","tab":"calendar"}"#), Some(UiCommand::DetachTool(Tab::Calendar)));
        assert_eq!(parse_ui_command(r#"{"cmd":"detachTool","tab":"requests"}"#), Some(UiCommand::DetachTool(Tab::Requests)));
        assert_eq!(parse_ui_command(r#"{"cmd":"noticePrefs"}"#), Some(UiCommand::OpenNoticePrefs));
        assert_eq!(parse_ui_command(r#"{"cmd":"activity","path":"https://evil.test"}"#), Some(UiCommand::OpenActivity));
        // Trang không chọn được đường dẫn: mọi trường thêm vào đều bị bỏ qua.
        assert_eq!(parse_ui_command(r#"{"cmd":"noticePrefs","path":"https://evil.test"}"#), Some(UiCommand::OpenNoticePrefs));
        assert_eq!(parse_ui_command(r#"{"cmd":"detachTool","tab":"work"}"#), None, "chỉ Tài liệu, Họp, Lịch, Đơn từ tách được");
        assert_eq!(parse_ui_command(r#"{"cmd":"detachTool"}"#), None);
        assert_eq!(parse_ui_command(r#"{"cmd":"pin","pinned":true}"#), Some(UiCommand::Pin(true)));
        assert_eq!(parse_ui_command(r#"{"cmd":"confirmSwitch","accept":false}"#), Some(UiCommand::ConfirmSwitch(false)));
        assert_eq!(parse_ui_command(r#"{"cmd":"setShake","enabled":false}"#), Some(UiCommand::SetShake(false)));
        assert_eq!(parse_ui_command(r#"{"cmd":"confirmSwitch"}"#), None, "thiếu accept: không mặc định là Chuyển");
        assert_eq!(parse_ui_command(r#"{"cmd":"settings","open":false}"#), Some(UiCommand::Settings(false)));
        for (text, command) in [
            ("toggleMaximize", UiCommand::ToggleMaximize), ("toggleLarge", UiCommand::ToggleMaximize), ("dragStart", UiCommand::DragStart), ("chatRetry", UiCommand::ChatRetry),
            ("installWebView", UiCommand::InstallWebView), ("openInBrowser", UiCommand::OpenInBrowser), ("openAccount", UiCommand::OpenAccount),
            ("createShortcut", UiCommand::CreateShortcut), ("quit", UiCommand::Quit), ("collapse", UiCommand::Collapse),
            ("checkUpdate", UiCommand::CheckUpdate), ("dismissUpdated", UiCommand::DismissUpdated), ("closeCase", UiCommand::CloseCase),
        ] {
            assert_eq!(parse_ui_command(&format!(r#"{{"cmd":"{text}"}}"#)), Some(command));
        }
    }

    #[test]
    fn lenh_thu_nho_va_cai_dat_cua_so_chi_tiet() {
        assert_eq!(parse_ui_command(r#"{"cmd":"minimize"}"#), Some(UiCommand::Minimize));
        assert_eq!(
            parse_ui_command(r#"{"cmd":"setWorkWindowsOnTabSwitch","value":"minimize"}"#),
            Some(UiCommand::SetWorkWindowsOnTabSwitch(OnTabSwitch::Minimize))
        );
        assert_eq!(
            parse_ui_command(r#"{"cmd":"setWorkWindowsOnTabSwitch","value":"keep"}"#),
            Some(UiCommand::SetWorkWindowsOnTabSwitch(OnTabSwitch::Keep))
        );
        assert_eq!(
            parse_ui_command(r#"{"cmd":"setWorkWindowsForTab","tab":"internal","value":"keep"}"#),
            Some(UiCommand::SetWorkWindowsForTab(Tab::Internal, OnTabSwitch::Keep))
        );
        assert_eq!(
            parse_ui_command(r#"{"cmd":"setWorkWindowsForTab","tab":"assistant","value":"minimize"}"#),
            Some(UiCommand::SetWorkWindowsForTab(Tab::Assistant, OnTabSwitch::Minimize))
        );
        for bad in [r#"{"cmd":"setWorkWindowsForTab","tab":"x","value":"keep"}"#, r#"{"cmd":"setWorkWindowsForTab","tab":"work"}"#, r#"{"cmd":"setWorkWindowsForTab","value":"keep"}"#] {
            assert_eq!(parse_ui_command(bad), None, "{bad}");
        }
        for bad in [r#"{"cmd":"setWorkWindowsOnTabSwitch"}, r#"{"cmd":"setWorkWindowsOnTabSwitch","value":"x"}"#, r#"{"cmd":"setWorkWindowsOnTabSwitch","value":true}"#] {
            assert_eq!(parse_ui_command(bad), None, "{bad}");
        }
        assert_eq!(parse_ui_command(r#"{"cmd":"setBubbleAlwaysOnTop","enabled":true}"#), Some(UiCommand::SetBubbleAlwaysOnTop(true)));
        assert_eq!(parse_ui_command(r#"{"cmd":"setBubbleAlwaysOnTop"}"#), None);
        assert_eq!(parse_ui_command(r#"{"cmd":"railWidth","width":96.4,"commit":true}"#), Some(UiCommand::RailWidth { width: 96, commit: true }));
        assert_eq!(parse_ui_command(r#"{"cmd":"railWidth","width":9999}"#), Some(UiCommand::RailWidth { width: crate::panel::RAIL_MAX_LOGICAL as u16, commit: false }));
        assert_eq!(parse_ui_command(r#"{"cmd":"railWidth"}"#), None);
        assert_eq!(parse_ui_command(r#"{"cmd":"railLook","icon":2,"font":0}"#), Some(UiCommand::RailLook { icon: 2, font: 0 }));
        assert_eq!(parse_ui_command(r#"{"cmd":"railLook","icon":99,"font":7}"#), Some(UiCommand::RailLook { icon: 3, font: 3 }));
        assert_eq!(parse_ui_command(r#"{"cmd":"railLook","icon":1}"#), None);
        // Lệnh tách/gộp cửa sổ đã bỏ: app không còn nhận.
        assert_eq!(parse_ui_command(r#"{"cmd":"detach","tab":"internal"}"#), None);
        assert_eq!(parse_ui_command(r#"{"cmd":"attach","tab":"internal"}"#), None);
        assert_eq!(parse_ui_command(r#"{"cmd":"paneMenu","x":1,"y":2}"#), None);
    }

    #[test]
    fn lenh_cai_dat_menu_ben_trai() {
        assert_eq!(
            parse_ui_command(r#"{"cmd":"setNav","order":["documents","notification"],"hidden":["assistant"]}"#),
            Some(UiCommand::SetNav { order: vec![Tab::Documents, Tab::Notification], hidden: vec![Tab::Assistant] })
        );
        assert_eq!(parse_ui_command(r#"{"cmd":"setNav","order":[],"hidden":[]}"#), Some(UiCommand::SetNav { order: vec![], hidden: vec![] }));
        let too_many = format!(r#"{{"cmd":"setNav","order":[{}],"hidden":[]}}"#, vec![r#""work""#; crate::nav::MAX_KEYS + 1].join(","));
        for bad in [
            r#"{"cmd":"setNav"}"#, r#"{"cmd":"setNav","order":["work"]}"#, r#"{"cmd":"setNav","order":"work","hidden":[]}"#,
            r#"{"cmd":"setNav","order":["khong-co"],"hidden":[]}"#, r#"{"cmd":"setNav","order":[1],"hidden":[]}"#, r#"{"cmd":"setNav","order":[],"hidden":[null]}"#, &too_many,
        ] {
            assert_eq!(parse_ui_command(bad), None, "{bad}");
        }
    }

    #[test]
    fn lenh_menu_chuot_phai() {
        assert_eq!(
            parse_ui_command(r#"{"cmd":"navMenu","tab":"work","x":120.4,"y":300}"#),
            Some(UiCommand::NavMenu { tab: Tab::Work, at: (120, 300) })
        );
        assert_eq!(parse_ui_command(r#"{"cmd":"menuPick","index":2}"#), Some(UiCommand::MenuPick(2)));
        assert_eq!(parse_ui_command(r#"{"cmd":"menuClose"}"#), Some(UiCommand::MenuClose));
        for bad in [
            r#"{"cmd":"navMenu","tab":"work"}"#, r#"{"cmd":"navMenu","tab":"x","x":1,"y":1}"#, r#"{"cmd":"navMenu","tab":"work","x":1e9,"y":1}"#,
            r#"{"cmd":"menuPick","index":99}"#, r#"{"cmd":"menuPick","index":-1}"#, r#"{"cmd":"menuPick"}"#,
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

    #[test]
    fn lenh_chia_khung() {
        assert_eq!(
            parse_ui_command(r#"{"cmd":"splitDrag","tab":"projects","phase":"move","x":1200.4,"y":300}"#),
            Some(UiCommand::SplitDrag { tab: Tab::Projects, phase: DragPhase::Move, at: (1200, 300) })
        );
        assert_eq!(parse_ui_command(r#"{"cmd":"splitDrag","tab":"notification","phase":"start","x":1,"y":1}"#), None, "Thông báo không chia được");
        assert_eq!(parse_ui_command(r#"{"cmd":"splitDrag","tab":"work","phase":"fly","x":1,"y":1}"#), None);
        assert_eq!(parse_ui_command(r#"{"cmd":"splitClose","index":1}"#), Some(UiCommand::SplitClose(1)));
        assert_eq!(parse_ui_command(r#"{"cmd":"splitClose","index":3}"#), None);
        assert_eq!(parse_ui_command(r#"{"cmd":"splitPreset","preset":"wide_right"}"#), Some(UiCommand::SplitPreset(crate::split::Preset::WideRight)));
        assert_eq!(
            parse_ui_command(r#"{"cmd":"splitWeights","weights":[0.25,0.75],"commit":true}"#),
            Some(UiCommand::SplitWeights { weights: vec![2500, 7500], commit: true })
        );
        assert_eq!(parse_ui_command(r#"{"cmd":"splitWeights","weights":[1]}"#), None);
        assert_eq!(parse_ui_command(r#"{"cmd":"splitWeights","weights":[0.5,-1]}"#), None);
    }

}
