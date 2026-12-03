//! Đường dẫn `svnerp-assistant://link?code=<deviceCode>` (cài một chạm từ web) và tham số dòng lệnh.
//!
//! Đường dẫn do trình duyệt đưa vào nên KHÔNG tin cậy: chỉ nhận đúng host `link` với đúng một tham số `code`, từ chối mọi thứ khác.

pub const SCHEME: &str = "svnerp-assistant";

/// Việc cần làm khi app được khởi chạy (kể cả bản chạy sau chuyển sang bản đang chạy).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartupAction {
    /// Chạy nền bình thường.
    Normal,
    /// Liên kết bằng mã đã duyệt sẵn từ web.
    Link { code: String },
    /// Mở cửa sổ danh sách (người dùng chạy lại app).
    ShowWindow,
    /// Đường dẫn `svnerp-assistant://` không hợp lệ: bỏ qua, không làm gì.
    Rejected,
}

const MIN_CODE: usize = 16;
const MAX_CODE: usize = 512;

/// `Some(code)` nếu đúng là `svnerp-assistant://link?code=...` (cho phép một dấu `/` sau `link`, trình duyệt hay thêm).
pub fn parse_link_url(text: &str) -> Option<String> {
    let text = text.trim().trim_matches('"');
    if text.len() > MAX_CODE + 64 || text.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }
    let (scheme, rest) = text.split_once("://")?;
    if !scheme.eq_ignore_ascii_case(SCHEME) {
        return None;
    }
    let (host, query) = rest.split_once('?')?;
    if host.trim_end_matches('/') != "link" || host.matches('/').count() > 1 {
        return None;
    }
    let value = query.strip_prefix("code=")?;
    if value.contains(['&', '#', '=', '%', '/', '?']) {
        return None;
    }
    let valid = (MIN_CODE..=MAX_CODE).contains(&value.len()) && value.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    valid.then(|| value.to_owned())
}

/// Phân tích tham số dòng lệnh (`args[0]` là đường dẫn tệp chạy).
pub fn parse_args(args: &[String]) -> StartupAction {
    let mut action = StartupAction::Normal;
    for arg in args.iter().skip(1) {
        let lowered = arg.trim_matches('"').to_ascii_lowercase();
        if lowered.starts_with(&format!("{SCHEME}:")) {
            return match parse_link_url(arg) {
                Some(code) => StartupAction::Link { code },
                None => StartupAction::Rejected,
            };
        }
        if lowered == "--show" {
            action = StartupAction::ShowWindow;
        }
    }
    action
}

/// Nội dung tệp chuyển tiếp từ bản chạy sau sang bản đang chạy: `show` hoặc `link <mã>`.
pub fn parse_forward(text: &str) -> StartupAction {
    let line = text.lines().next().unwrap_or("").trim();
    if line == "show" {
        return StartupAction::ShowWindow;
    }
    match line.strip_prefix("link ") {
        Some(code) if parse_link_url(&format!("{SCHEME}://link?code={code}")).is_some() => StartupAction::Link { code: code.to_owned() },
        _ => StartupAction::Rejected,
    }
}

/// Ngược lại của `parse_forward`: nội dung tệp để chuyển tiếp một việc. `None` nếu không cần chuyển (`Normal`, `Rejected`).
pub fn encode_forward(action: &StartupAction) -> Option<String> {
    match action {
        StartupAction::Link { code } => Some(format!("link {code}\n")),
        StartupAction::ShowWindow | StartupAction::Normal => Some("show\n".to_owned()),
        StartupAction::Rejected => None,
    }
}

/// Cờ `--first-run`: bản vừa được tự cài, nếu chưa liên kết thì tự bắt đầu liên kết.
pub fn is_first_run(args: &[String]) -> bool {
    args.iter().skip(1).any(|arg| arg.eq_ignore_ascii_case("--first-run"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const CODE: &str = "Ab3dEf6hIj9lMn2pQr5tUv8x";

    #[test]
    fn nhan_duong_dan_hop_le() {
        assert_eq!(parse_link_url(&format!("svnerp-assistant://link?code={CODE}")), Some(CODE.into()));
        assert_eq!(parse_link_url(&format!("svnerp-assistant://link/?code={CODE}")), Some(CODE.into()), "trình duyệt hay thêm dấu /");
        assert_eq!(parse_link_url(&format!("SVNERP-Assistant://link?code={CODE}")), Some(CODE.into()));
        assert_eq!(parse_link_url(&format!("\"svnerp-assistant://link?code={CODE}\"")), Some(CODE.into()), "Windows bọc ngoặc kép");
    }

    #[test]
    fn tu_choi_moi_thu_khac() {
        for bad in [
            format!("svnerp-assistant://unlink?code={CODE}"),
            format!("svnerp-assistant://link?code={CODE}&x=1"),
            format!("svnerp-assistant://link?code={CODE}#frag"),
            format!("svnerp-assistant://link?x=1&code={CODE}"),
            format!("svnerp-assistant://link/extra?code={CODE}"),
            format!("svnerp-assistant://user@link?code={CODE}"),
            format!("svnerp-assistant://link:80?code={CODE}"),
            format!("svnerp-assistant://link?code={CODE}%00"),
            "svnerp-assistant://link?code=ngan".to_string(),
            format!("svnerp-assistant://link?code={}", "a".repeat(600)),
            format!("svnerp-assistant://link?code=co khoang trang{CODE}"),
            format!("https://link?code={CODE}"),
            format!("svnerp-assistant:link?code={CODE}"),
            String::new(),
        ] {
            assert_eq!(parse_link_url(&bad), None, "{bad:?}");
        }
    }

    #[test]
    fn dong_lenh() {
        let exe = "C:\\x\\erp-assistant.exe".to_string();
        let link = format!("svnerp-assistant://link?code={CODE}");
        assert_eq!(parse_args(&[exe.clone()]), StartupAction::Normal);
        assert_eq!(parse_args(&[exe.clone(), "--show".into()]), StartupAction::ShowWindow);
        assert_eq!(parse_args(&[exe.clone(), link]), StartupAction::Link { code: CODE.into() });
        assert_eq!(parse_args(&[exe.clone(), "svnerp-assistant://link?code=x".into()]), StartupAction::Rejected);
        assert_eq!(parse_args(&[exe, "tham-so-la".into()]), StartupAction::Normal);
    }

    #[test]
    fn chuyen_tiep_giua_hai_ban_chay() {
        assert_eq!(parse_forward("show\n"), StartupAction::ShowWindow);
        assert_eq!(parse_forward(&format!("link {CODE}\n")), StartupAction::Link { code: CODE.into() });
        for bad in ["", "link ngan", "link ", "xoa tat ca", "link a b c d e f g h i j k l m n o p"] {
            assert_eq!(parse_forward(bad), StartupAction::Rejected, "{bad:?}");
        }
        let action = StartupAction::Link { code: CODE.into() };
        assert_eq!(parse_forward(&encode_forward(&action).unwrap()), action);
        assert_eq!(encode_forward(&StartupAction::Rejected), None);
        assert_eq!(parse_forward(&encode_forward(&StartupAction::Normal).unwrap()), StartupAction::ShowWindow, "chạy lại app thì đưa cửa sổ lên");
    }

    #[test]
    fn co_first_run() {
        assert!(is_first_run(&["x.exe".into(), "--first-run".into()]));
        assert!(!is_first_run(&["--first-run".into()]), "argv[0] không phải cờ");
        assert!(!is_first_run(&["x.exe".into(), "--background".into()]));
    }
}
