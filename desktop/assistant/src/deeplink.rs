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
    /// Mở cuộc họp bằng link trong cửa sổ họp riêng (`svnerp-assistant://meet?code=<mã họp>`, mục 5n): nút "Mở trong trợ lý" của trang `/meet/<mã>`.
    Meeting { code: String },
    /// Đường dẫn `svnerp-assistant://` không hợp lệ: bỏ qua, không làm gì.
    Rejected,
}

pub const MIN_CODE: usize = 16;
pub const MAX_CODE: usize = 512;

/// Mã liên kết hợp lệ: 16–512 ký tự `A-Z a-z 0-9 _ -`.
pub fn valid_code(code: &str) -> bool {
    (MIN_CODE..=MAX_CODE).contains(&code.len()) && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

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
    valid_code(value).then(|| value.to_owned())
}

/// `Some(mã họp chuẩn)` nếu đúng là `svnerp-assistant://meet?code=<mã>` hoặc `svnerp-assistant://meet/<mã>` (cho phép `/` cuối). Mã là mã họp
/// của web (`meeting::valid_code`); thêm tham số, `#`, `%`, khoảng trắng... thì từ chối.
pub fn parse_meeting_url(text: &str) -> Option<String> {
    let text = text.trim().trim_matches('"');
    if text.len() > 128 || text.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }
    let (scheme, rest) = text.split_once("://")?;
    if !scheme.eq_ignore_ascii_case(SCHEME) {
        return None;
    }
    let value = if let Some((host, query)) = rest.split_once('?') {
        if host.trim_end_matches('/') != "meet" || host.matches('/').count() > 1 {
            return None;
        }
        query.strip_prefix("code=")?
    } else {
        rest.strip_prefix("meet/")?.trim_end_matches('/')
    };
    if value.contains(['&', '#', '=', '%', '/', '?']) {
        return None;
    }
    crate::meeting::normalize(value)
}

const INSTALLER_PREFIX: &str = "SVN-ERP-Assistant-";
const MIN_NAME_CODE: usize = 20;
const MAX_NAME_CODE: usize = 200;

/// Mã liên kết nằm trong tên tệp cài đặt do web cấp: `SVN-ERP-Assistant-<mã>.exe`. Chịu được hậu tố của trình duyệt/Windows
/// (` (1)`, `(2)`), phần mở rộng hoa/thường; mã phải dài 20–200 ký tự `A-Z a-z 0-9 _ -` và kết thúc ở `.`, khoảng trắng hoặc `(`.
/// Quá dài, quá ngắn, hay còn ký tự lạ dính liền thì bỏ (không cắt bớt).
pub fn code_from_exe_name(file_name: &str) -> Option<String> {
    let name = file_name.rsplit(['\\', '/']).next().unwrap_or(file_name);
    if !name.is_ascii() || name.len() < INSTALLER_PREFIX.len() || !name[..INSTALLER_PREFIX.len()].eq_ignore_ascii_case(INSTALLER_PREFIX) {
        return None;
    }
    let rest = &name[INSTALLER_PREFIX.len()..];
    let run = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').count();
    let (code, after) = rest.split_at(run);
    if !(MIN_NAME_CODE..=MAX_NAME_CODE).contains(&code.len()) {
        return None;
    }
    match after.chars().next() {
        None | Some('.') | Some(' ') | Some('(') => Some(code.to_owned()),
        Some(_) => None,
    }
}

/// Dấu đầu và cuối của mã liên kết do máy chủ gắn vào CUỐI nội dung tệp cài đặt (sau phần chương trình): `\0SVNERP-LINK:<mã>:END\0`.
/// Tên tệp tải về luôn là `SVN-ERP-Assistant.exe` (không kèm mã); mã nằm trong nội dung tệp nên không lộ khi gửi tệp cho nhau.
const TRAILER_START: &[u8] = b"\0SVNERP-LINK:";
const TRAILER_END: &[u8] = b":END\0";
/// Số byte cuối tệp cần đọc để tìm dấu (đủ cho mã dài nhất).
pub const TRAILER_SCAN_BYTES: usize = MAX_NAME_CODE + TRAILER_START.len() + TRAILER_END.len() + 16;

/// Mã liên kết nằm ở cuối nội dung tệp (`tail` là các byte cuối của tệp). Phải đứng đúng ở cuối tệp; mã dài 20–200 ký tự `A-Z a-z 0-9 _ -`.
pub fn code_from_exe_trailer(tail: &[u8]) -> Option<String> {
    if !tail.ends_with(TRAILER_END) {
        return None;
    }
    let body = &tail[..tail.len() - TRAILER_END.len()];
    let start = body.windows(TRAILER_START.len()).rposition(|window| window == TRAILER_START)?;
    let code = &body[start + TRAILER_START.len()..];
    if !(MIN_NAME_CODE..=MAX_NAME_CODE).contains(&code.len()) || !code.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_') {
        return None;
    }
    String::from_utf8(code.to_vec()).ok()
}

/// Đọc mã liên kết ở cuối tệp `path` (chỉ đọc vài trăm byte cuối). Không có tệp, không có dấu, sai dạng: `None`.
pub fn code_from_file_trailer(path: &std::path::Path) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let take = len.min(TRAILER_SCAN_BYTES as u64);
    file.seek(SeekFrom::Start(len - take)).ok()?;
    let mut tail = vec![0u8; take as usize];
    file.read_exact(&mut tail).ok()?;
    code_from_exe_trailer(&tail)
}

/// Mọi tham số khi khởi chạy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Startup {
    pub action: StartupAction,
    /// `--first-run`: bản vừa được tự cài.
    pub first_run: bool,
    /// `--silent`: không cửa sổ, không thông báo, không hộp thoại (triển khai hàng loạt).
    pub silent: bool,
    /// `--install`: chỉ cài (và liên kết nếu có mã) rồi thoát.
    pub install: bool,
    /// `--background`: tự chạy lúc đăng nhập.
    pub background: bool,
    /// `--update`: bộ cài tự cập nhật (cùng `--install --silent`): đè bản cũ, KHÔNG tạo lại shortcut Desktop người dùng đã xoá.
    pub update: bool,
}

impl Startup {
    /// Lấy mã liên kết ra khỏi cấu trúc (để không còn nằm lâu trong bộ nhớ) và đặt việc về `Normal`.
    pub fn take_link_code(&mut self) -> Option<crate::secret::Secret> {
        match std::mem::replace(&mut self.action, StartupAction::Normal) {
            StartupAction::Link { code } => Some(crate::secret::Secret::new(code)),
            other => {
                self.action = other;
                None
            }
        }
    }
}

/// Phân tích tham số dòng lệnh (`args[0]` là đường dẫn tệp chạy). Tham số lạ bị bỏ qua.
/// Mã liên kết có thể đến từ `svnerp-assistant://link?code=…`, `--link-code <mã>` hoặc `--link-code=<mã>`; sai dạng thì `Rejected`.
pub fn parse_startup(args: &[String]) -> Startup {
    let mut startup = Startup { action: StartupAction::Normal, first_run: false, silent: false, install: false, background: false, update: false };
    let mut iter = args.iter().skip(1).peekable();
    while let Some(arg) = iter.next() {
        let lowered = arg.trim_matches('"').to_ascii_lowercase();
        if lowered.starts_with(&format!("{SCHEME}:")) {
            startup.action = match (parse_link_url(arg), parse_meeting_url(arg)) {
                (Some(code), _) => StartupAction::Link { code },
                (None, Some(code)) => StartupAction::Meeting { code },
                (None, None) => StartupAction::Rejected,
            };
            continue;
        }
        let value = if lowered == "--link-code" {
            Some(iter.next().map(|v| v.trim_matches('"').to_owned()).unwrap_or_default())
        } else if lowered.starts_with("--link-code=") {
            Some(arg.trim_matches('"')["--link-code=".len()..].to_owned())
        } else {
            None
        };
        if let Some(code) = value {
            startup.action = if valid_code(&code) { StartupAction::Link { code } } else { StartupAction::Rejected };
            continue;
        }
        match lowered.as_str() {
            "--show" if startup.action == StartupAction::Normal => startup.action = StartupAction::ShowWindow,
            "--first-run" => startup.first_run = true,
            "--silent" => startup.silent = true,
            "--install" => startup.install = true,
            "--background" => startup.background = true,
            "--update" => startup.update = true,
            _ => {}
        }
    }
    startup
}

/// Chỉ việc cần làm (xem `parse_startup` cho đầy đủ).
pub fn parse_args(args: &[String]) -> StartupAction {
    parse_startup(args).action
}

/// Nội dung tệp chuyển tiếp từ bản chạy sau sang bản đang chạy: `show` hoặc `link <mã>`.
pub fn parse_forward(text: &str) -> StartupAction {
    let line = text.lines().next().unwrap_or("").trim();
    if line == "show" {
        return StartupAction::ShowWindow;
    }
    if let Some(code) = line.strip_prefix("meet ") {
        return match parse_meeting_url(&format!("{SCHEME}://meet?code={code}")) {
            Some(code) => StartupAction::Meeting { code },
            None => StartupAction::Rejected,
        };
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
        StartupAction::Meeting { code } => Some(format!("meet {code}\n")),
        StartupAction::ShowWindow | StartupAction::Normal => Some("show\n".to_owned()),
        StartupAction::Rejected => None,
    }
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
    fn co_dong_lenh_trien_khai_hang_loat() {
        let exe = "x.exe".to_string();
        let s = parse_startup(&[exe.clone(), "--install".into(), "--silent".into(), "--link-code".into(), CODE.into()]);
        assert_eq!(s, Startup { action: StartupAction::Link { code: CODE.into() }, first_run: false, silent: true, install: true, background: false, update: false });
        let s = parse_startup(&[exe.clone(), "--INSTALL".into(), "--Silent".into(), format!("--link-code={CODE}")]);
        assert!(s.install && s.silent);
        assert_eq!(s.action, StartupAction::Link { code: CODE.into() });
        let s = parse_startup(&[exe.clone(), "--install".into(), "--silent".into(), "--update".into()]);
        assert!(s.install && s.silent && s.update);
        let s = parse_startup(&[exe.clone(), "--install".into(), "--silent".into()]);
        assert!(!s.update);
        assert_eq!(s.action, StartupAction::Normal, "không mã thì chỉ cài");
        let s = parse_startup(&[exe.clone(), "--first-run".into(), "--background".into()]);
        assert!(s.first_run && s.background && !s.silent && !s.install);
        assert!(!parse_startup(&["--first-run".into()]).first_run, "argv[0] không phải cờ");
    }

    #[test]
    fn link_code_sai_dang_thi_tu_choi() {
        let exe = "x.exe".to_string();
        for bad in [vec!["--link-code"], vec!["--link-code", ""], vec!["--link-code", "ngan"], vec!["--link-code=ngan"], vec!["--link-code", "co khoang trang 1234567890123"]] {
            let mut args = vec![exe.clone()];
            args.extend(bad.iter().map(|s| s.to_string()));
            assert_eq!(parse_args(&args), StartupAction::Rejected, "{bad:?}");
        }
        let long = "a".repeat(600);
        assert_eq!(parse_args(&[exe, "--link-code".into(), long]), StartupAction::Rejected);
    }

    #[test]
    fn lay_ma_ra_khoi_cau_truc() {
        let mut startup = parse_startup(&["x.exe".into(), "--link-code".into(), CODE.into(), "--silent".into()]);
        let code = startup.take_link_code().expect("có mã");
        assert_eq!(code.expose(), CODE);
        assert_eq!(startup.action, StartupAction::Normal, "mã không còn nằm trong cấu trúc");
        assert!(startup.take_link_code().is_none());
        let mut show = parse_startup(&["x.exe".into(), "--show".into()]);
        assert!(show.take_link_code().is_none());
        assert_eq!(show.action, StartupAction::ShowWindow, "việc khác được giữ nguyên");
    }

    #[test]
    fn tach_ma_tu_ten_tep() {
        let code = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcdE"; // 43 ký tự base64url
        assert_eq!(code.len(), 43);
        for name in [
            format!("SVN-ERP-Assistant-{code}.exe"),
            format!("SVN-ERP-Assistant-{code} (1).exe"),
            format!("SVN-ERP-Assistant-{code} (12).exe"),
            format!("SVN-ERP-Assistant-{code}(1).exe"),
            format!("SVN-ERP-Assistant-{code}.EXE"),
            format!("svn-erp-assistant-{code}.exe"),
            format!("SVN-ERP-Assistant-{code}"),
            format!("C:\\Users\\An\\Downloads\\SVN-ERP-Assistant-{code} (1).exe"),
            format!("/home/an/SVN-ERP-Assistant-{code}.exe"),
        ] {
            assert_eq!(code_from_exe_name(&name).as_deref(), Some(code), "{name:?}");
        }
        // mã kết thúc bằng dấu gạch vẫn là một phần của mã
        let dashed = "AbCdEfGhIjKlMnOpQrStUvWx-_";
        assert_eq!(code_from_exe_name(&format!("SVN-ERP-Assistant-{dashed}.exe")).as_deref(), Some(dashed));
    }

    #[test]
    fn ten_tep_khong_co_ma_hop_le() {
        let ok = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcdE";
        for name in [
            "erp-assistant.exe".to_string(),
            "SVN-ERP-Assistant.exe".to_string(),
            "SVN-ERP-Assistant-.exe".to_string(),
            "SVN-ERP-Assistant-ngan.exe".to_string(),                       // dưới 20 ký tự
            format!("SVN-ERP-Assistant-{}.exe", "a".repeat(19)),
            format!("SVN-ERP-Assistant-{}.exe", "a".repeat(201)),           // quá dài: không cắt bớt
            format!("SVN-ERP-Assistant-{ok}!.exe"),                          // ký tự lạ dính liền
            format!("SVN-ERP-Assistant-{ok}é.exe"),
            format!("SVN-ERP-Assistant-{ok}+x.exe"),
            format!("Setup-SVN-ERP-Assistant-{ok}.exe"),                     // không đứng đầu tên
            format!("SVN_ERP_Assistant_{ok}.exe"),
            String::new(),
        ] {
            assert_eq!(code_from_exe_name(&name), None, "{name:?}");
        }
        // ranh giới
        assert!(code_from_exe_name(&format!("SVN-ERP-Assistant-{}.exe", "a".repeat(20))).is_some());
        assert!(code_from_exe_name(&format!("SVN-ERP-Assistant-{}.exe", "a".repeat(200))).is_some());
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
    fn duong_dan_mo_cuoc_hop() {
        for url in ["svnerp-assistant://meet?code=K3M9X2TQ7D4H", "svnerp-assistant://meet/?code=k3m9x2tq7d4h", "svnerp-assistant://meet/k3m9x2tq7d4h", "SVNERP-Assistant://meet/k3m9x2tq7d4h/", "\"svnerp-assistant://meet?code=k3m9x2tq7d4h\""] {
            assert_eq!(parse_meeting_url(url).as_deref(), Some("k3m9x2tq7d4h"), "{url}");
            assert_eq!(parse_args(&["x.exe".into(), url.into()]), StartupAction::Meeting { code: "k3m9x2tq7d4h".into() }, "{url}");
        }
        for bad in [
            "svnerp-assistant://meet?code=ngan",
            "svnerp-assistant://meet?code=k3m9x2tq7d4h&x=1",
            "svnerp-assistant://meet?code=k3m9x2tq7d4h#x",
            "svnerp-assistant://meet?code=k3m9x2tq7d4h%2F",
            "svnerp-assistant://meet/k3m9x2tq7d4h/extra",
            "svnerp-assistant://meet/",
            "svnerp-assistant://meets?code=k3m9x2tq7d4h",
            "svnerp-assistant://user@meet?code=k3m9x2tq7d4h",
            "svnerp-assistant://meet?code=k3m9 x2tq7d4h",
            "https://meet?code=k3m9x2tq7d4h",
            "svnerp-assistant://link?code=k3m9x2tq7d4h",
        ] {
            assert_eq!(parse_meeting_url(bad), None, "{bad:?}");
        }
        assert_eq!(parse_args(&["x.exe".into(), "svnerp-assistant://meet?code=ngan".into()]), StartupAction::Rejected);
        // Đường dẫn liên kết tài khoản vẫn nhận như cũ.
        assert_eq!(parse_args(&["x.exe".into(), format!("svnerp-assistant://link?code={CODE}")]), StartupAction::Link { code: CODE.into() });
    }

    #[test]
    fn chuyen_tiep_cuoc_hop_cho_ban_dang_chay() {
        let action = StartupAction::Meeting { code: "k3m9x2tq7d4h".into() };
        let text = encode_forward(&action).expect("có việc để chuyển");
        assert_eq!(text, "meet k3m9x2tq7d4h\n");
        assert_eq!(parse_forward(&text), action);
        for bad in ["meet ", "meet ngan", "meet k3m9x2tq7d4h/x", "meet k3m9x2tq7d4h&a=1"] {
            assert_eq!(parse_forward(bad), StartupAction::Rejected, "{bad:?}");
        }
    }

    #[test]
    fn code_from_trailer_reads_code_at_end_of_file() {
        let code = "A".repeat(43);
        let mut file = b"MZ....programme....".to_vec();
        file.extend_from_slice(format!("\0SVNERP-LINK:{code}:END\0").as_bytes());
        assert_eq!(code_from_exe_trailer(&file).as_deref(), Some(code.as_str()));
        // chỉ cần các byte cuối
        assert_eq!(code_from_exe_trailer(&file[file.len().saturating_sub(TRAILER_SCAN_BYTES)..]).as_deref(), Some(code.as_str()));
    }

    #[test]
    fn code_from_trailer_rejects_missing_short_long_or_misplaced() {
        let good = "B".repeat(43);
        assert_eq!(code_from_exe_trailer(b"MZ....khong co dau"), None);
        assert_eq!(code_from_exe_trailer(format!("\0SVNERP-LINK:{}:END\0", "x".repeat(19)).as_bytes()), None);
        assert_eq!(code_from_exe_trailer(format!("\0SVNERP-LINK:{}:END\0", "x".repeat(201)).as_bytes()), None);
        assert_eq!(code_from_exe_trailer(format!("\0SVNERP-LINK:{good}!:END\0").as_bytes()), None);
        // phải ở cuối tệp: có dữ liệu sau dấu kết thì bỏ
        assert_eq!(code_from_exe_trailer(format!("\0SVNERP-LINK:{good}:END\0extra").as_bytes()), None);
    }

    #[test]
    fn code_from_file_trailer_reads_real_file() {
        let code = "C".repeat(43);
        let dir = std::env::temp_dir().join(format!("svnerp-trailer-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let with = dir.join("SVN-ERP-Assistant.exe");
        let mut bytes = vec![b'M', b'Z'];
        bytes.extend(std::iter::repeat(0x90u8).take(5000));
        bytes.extend_from_slice(format!("\0SVNERP-LINK:{code}:END\0").as_bytes());
        std::fs::write(&with, &bytes).unwrap();
        assert_eq!(code_from_file_trailer(&with).as_deref(), Some(code.as_str()));
        let without = dir.join("khong-ma.exe");
        std::fs::write(&without, &bytes[..5002]).unwrap();
        assert_eq!(code_from_file_trailer(&without), None);
        assert_eq!(code_from_file_trailer(&dir.join("khong-ton-tai.exe")), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
