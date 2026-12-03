//! Quyết định tự cài đặt (không đụng hệ thống: chỉ so sánh đường dẫn và dựng chuỗi), để kiểm thử được trên mọi máy.
//!
//! Đường dẫn Windows xử lý bằng chuỗi (không dùng `std::path`) nên test chạy giống nhau trên Linux.

pub const FOLDER: &str = "SVN ERP Assistant";
pub const EXE_NAME: &str = "erp-assistant.exe";
pub const SHORTCUT_NAME: &str = "SVN ERP Assistant.lnk";
pub const RUN_VALUE: &str = "SVNERPAssistant";
pub const PROTOCOL_KEY: &str = r"Software\Classes\svnerp-assistant";
/// Tệp đánh dấu phiên bản đã cài, nằm cạnh tệp chạy (để so khi chạy tệp mới tải).
pub const VERSION_FILE: &str = "version.txt";

/// Chuẩn hoá để so sánh: `/` → `\`, bỏ `\\?\`, bỏ `\` cuối, không phân biệt hoa thường (Windows).
pub fn normalize(path: &str) -> String {
    let path = path.trim().trim_matches('"').replace('/', "\\");
    let path = path.strip_prefix("\\\\?\\").unwrap_or(&path);
    path.trim_end_matches('\\').to_lowercase()
}

/// `<LOCALAPPDATA>\SVN ERP Assistant`.
pub fn install_dir(local_app_data: &str) -> String {
    format!("{}\\{FOLDER}", local_app_data.trim_end_matches(['\\', '/']))
}

pub fn installed_exe(local_app_data: &str) -> String {
    format!("{}\\{EXE_NAME}", install_dir(local_app_data))
}

/// `<APPDATA>\Microsoft\Windows\Start Menu\Programs\SVN ERP Assistant.lnk`.
pub fn shortcut_path(app_data: &str) -> String {
    format!("{}\\Microsoft\\Windows\\Start Menu\\Programs\\{SHORTCUT_NAME}", app_data.trim_end_matches(['\\', '/']))
}

/// Cần tự cài không: tệp đang chạy không nằm đúng ở thư mục cài đặt.
pub fn needs_install(current_exe: &str, local_app_data: &str) -> bool {
    normalize(current_exe) != normalize(&installed_exe(local_app_data))
}

/// Lệnh Windows chạy khi bấm `svnerp-assistant://...`: `"<exe>" "%1"`.
pub fn protocol_command(exe: &str) -> String {
    format!("\"{exe}\" \"%1\"")
}

/// Giá trị của khoá tự chạy khi đăng nhập: `"<exe>" --background`.
pub fn run_command(exe: &str) -> String {
    format!("\"{exe}\" --background")
}

/// Đường dẫn tệp tạm khi chép bản cài (cùng thư mục để đổi tên được nguyên tử).
pub fn temp_exe(local_app_data: &str) -> String {
    format!("{}.new", installed_exe(local_app_data))
}

/// Có đúng là thư mục cài đặt của trợ lý không: kiểm trước khi xoá thư mục dữ liệu lúc gỡ cài đặt, tránh xoá nhầm.
pub fn is_install_dir(dir: &str, local_app_data: &str) -> bool {
    !dir.trim().is_empty() && normalize(dir) == normalize(&install_dir(local_app_data)) && normalize(dir).ends_with(&FOLDER.to_lowercase())
}

/// `major.minor.patch` (bỏ hậu tố `-beta`, `+build`); sai dạng thì `None`.
pub fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    let core = text.trim().trim_start_matches(['v', 'V']).split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let mut next = || parts.next().and_then(|p| p.parse::<u64>().ok());
    let version = (next()?, next()?, next()?);
    parts.next().is_none().then_some(version)
}

/// Bản `candidate` có mới hơn bản đã cài `installed` không. Bản đã cài không đọc được (hoặc chưa có đánh dấu) thì coi là cũ; bản
/// đang chạy không đọc được thì không bao giờ ghi đè.
pub fn is_newer(candidate: &str, installed: &str) -> bool {
    match (parse_version(candidate), parse_version(installed)) {
        (Some(a), Some(b)) => a > b,
        (Some(_), None) => true,
        _ => false,
    }
}

/// Việc cần làm với tệp đang chạy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    /// Đang chạy đúng từ thư mục cài đặt: chạy bình thường.
    RunHere,
    /// Chép vào thư mục cài đặt (lần đầu, hoặc bản này mới hơn bản đã cài), rồi chạy bản đã cài.
    Install,
    /// Đã có bản đã cài không cũ hơn: không ghi đè, chỉ chạy bản đã cài (chuyển mã liên kết nếu có).
    UseInstalled,
}

pub fn decide(current_exe: &str, local_app_data: &str, installed_present: bool, installed_version: Option<&str>, current_version: &str) -> Decision {
    if !needs_install(current_exe, local_app_data) {
        return Decision::RunHere;
    }
    match (installed_present, installed_version) {
        (false, _) => Decision::Install,
        (true, None) => Decision::Install,
        (true, Some(installed)) if is_newer(current_version, installed) => Decision::Install,
        (true, Some(_)) => Decision::UseInstalled,
    }
}

/// Tham số khi chạy bản đã cài sau bước cài/cập nhật. Mã liên kết (nếu có) đi qua `--link-code`.
pub fn launch_args(installed_now: bool, link_code: Option<&str>, silent: bool) -> Vec<String> {
    let mut args = Vec::new();
    if installed_now {
        args.push("--first-run".to_owned());
    }
    if silent {
        args.push("--silent".to_owned());
        args.push("--background".to_owned());
    }
    match link_code {
        Some(code) => {
            args.push("--link-code".to_owned());
            args.push(code.to_owned());
        }
        // Chạy lại tệp đã cài mà không có mã: đưa cửa sổ danh sách lên (trừ khi chạy im lặng hoặc vừa cài).
        None if !silent && !installed_now => args.push("--show".to_owned()),
        None => {}
    }
    args
}

/// Tệp biểu tượng của lối tắt (Start Menu, Desktop), nằm cạnh bản đã cài.
pub const ICON_FILE: &str = "icon.ico";

/// Gói ảnh PNG thành tệp `.ico` (một ảnh PNG nhúng: Windows Vista trở lên đọc được), để lối tắt có logo dù tệp chạy không nhúng biểu tượng.
pub fn ico_from_png(png: &[u8], width: u32, height: u32) -> Vec<u8> {
    let dimension = |v: u32| if v >= 256 { 0u8 } else { v as u8 };
    let mut out = Vec::with_capacity(22 + png.len());
    out.extend_from_slice(&[0, 0, 1, 0, 1, 0]);
    out.push(dimension(width));
    out.push(dimension(height));
    out.extend_from_slice(&[0, 0]);
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(&(png.len() as u32).to_le_bytes());
    out.extend_from_slice(&22u32.to_le_bytes());
    out.extend_from_slice(png);
    out
}

/// Lỗi của bước cài đặt; mỗi loại một mã thoát khác 0 để IT biết nguyên nhân khi triển khai hàng loạt (`--install --silent`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InstallError {
    /// Tham số sai (vd mã liên kết sai dạng).
    BadArguments,
    /// Không có thư mục dữ liệu của người dùng.
    NoProfile,
    /// Không chép được tệp cài đặt.
    CopyFailed(String),
    /// Không ghi đè được bản cũ (bản cũ được giữ nguyên).
    ReplaceFailed(String),
    /// Không đăng ký được (giao thức, tự chạy).
    RegisterFailed(String),
    /// Không chạy được bản đã cài.
    LaunchFailed(String),
}

pub const EXIT_OK: i32 = 0;

impl InstallError {
    pub fn exit_code(&self) -> i32 {
        match self {
            InstallError::BadArguments => 2,
            InstallError::NoProfile => 3,
            InstallError::CopyFailed(_) => 4,
            InstallError::ReplaceFailed(_) => 5,
            InstallError::RegisterFailed(_) => 6,
            InstallError::LaunchFailed(_) => 7,
        }
    }
}

impl std::fmt::Display for InstallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            InstallError::BadArguments => f.write_str("tham số không hợp lệ"),
            InstallError::NoProfile => f.write_str("không tìm thấy thư mục dữ liệu của người dùng"),
            InstallError::CopyFailed(why) => write!(f, "không chép được tệp cài đặt: {why}"),
            InstallError::ReplaceFailed(why) => write!(f, "không ghi đè được bản cũ ({why}); bản cũ vẫn được giữ nguyên"),
            InstallError::RegisterFailed(why) => write!(f, "không đăng ký được: {why}"),
            InstallError::LaunchFailed(why) => write!(f, "không chạy được bản đã cài: {why}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOCAL: &str = r"C:\Users\An\AppData\Local";

    #[test]
    fn duong_dan_cai_dat() {
        assert_eq!(install_dir(LOCAL), r"C:\Users\An\AppData\Local\SVN ERP Assistant");
        assert_eq!(install_dir(&format!("{LOCAL}\\")), r"C:\Users\An\AppData\Local\SVN ERP Assistant");
        assert_eq!(installed_exe(LOCAL), r"C:\Users\An\AppData\Local\SVN ERP Assistant\erp-assistant.exe");
        assert_eq!(shortcut_path(r"C:\Users\An\AppData\Roaming"), r"C:\Users\An\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\SVN ERP Assistant.lnk");
    }

    #[test]
    fn chay_tu_noi_khac_thi_can_cai_chay_dung_cho_thi_khong() {
        assert!(needs_install(r"C:\Users\An\Downloads\erp-assistant.exe", LOCAL));
        assert!(needs_install(r"D:\erp-assistant.exe", LOCAL));
        assert!(needs_install(r"C:\Users\An\AppData\Local\SVN ERP Assistant\bin\erp-assistant.exe", LOCAL));
        assert!(needs_install(r"C:\Users\An\AppData\Local\SVN ERP Assistant\erp-assistant-moi.exe", LOCAL));
        assert!(!needs_install(r"C:\Users\An\AppData\Local\SVN ERP Assistant\erp-assistant.exe", LOCAL));
        assert!(!needs_install(r"c:/users/an/appdata/local/svn erp assistant/ERP-ASSISTANT.EXE", LOCAL), "không phân biệt hoa thường, gạch chéo");
        assert!(!needs_install(r"\\?\C:\Users\An\AppData\Local\SVN ERP Assistant\erp-assistant.exe", LOCAL), "đường dẫn dài");
    }

    #[test]
    fn lenh_dang_ky_co_ngoac_kep_de_chiu_khoang_trang() {
        let exe = installed_exe(LOCAL);
        assert_eq!(protocol_command(&exe), "\"C:\\Users\\An\\AppData\\Local\\SVN ERP Assistant\\erp-assistant.exe\" \"%1\"");
        assert!(run_command(&exe).ends_with("\" --background"));
        assert_eq!(temp_exe(LOCAL), format!("{}.new", exe));
    }

    #[test]
    fn chi_xoa_dung_thu_muc_cai_dat() {
        assert!(is_install_dir(&install_dir(LOCAL), LOCAL));
        assert!(is_install_dir(r"c:\users\an\appdata\local\svn erp assistant\", LOCAL));
        for bad in ["", "C:\\", r"C:\Users\An", r"C:\Users\An\AppData\Local", r"C:\Users\An\AppData\Local\SVN ERP Assistant\data", r"C:\Users\An\Documents\SVN ERP Assistant"] {
            assert!(!is_install_dir(bad, LOCAL), "{bad:?}");
        }
    }

    #[test]
    fn doc_va_so_phien_ban() {
        assert_eq!(parse_version("0.2.0"), Some((0, 2, 0)));
        assert_eq!(parse_version("v1.10.3-beta+5"), Some((1, 10, 3)));
        for bad in ["", "1.2", "1.2.3.4", "a.b.c", "1..3"] {
            assert_eq!(parse_version(bad), None, "{bad:?}");
        }
        assert!(is_newer("0.2.1", "0.2.0"));
        assert!(is_newer("0.10.0", "0.9.9"), "so theo số, không theo chữ");
        assert!(is_newer("1.0.0", "0.99.99"));
        assert!(!is_newer("0.2.0", "0.2.0"), "bằng nhau thì không ghi đè");
        assert!(!is_newer("0.1.9", "0.2.0"), "bản cũ hơn không ghi đè bản mới");
        assert!(is_newer("0.2.0", "không đọc được"), "bản đã cài lạ thì thay");
        assert!(!is_newer("lạ", "0.2.0") && !is_newer("lạ", "lạ"), "bản đang chạy không đọc được thì không ghi đè");
    }

    #[test]
    fn quyet_dinh_cai_hay_dung_ban_da_cai() {
        let downloads = r"C:\Users\An\Downloads\SVN-ERP-Assistant-x.exe";
        let installed = installed_exe(LOCAL);
        assert_eq!(decide(&installed, LOCAL, true, Some("0.2.0"), "0.2.0"), Decision::RunHere, "đang chạy bản đã cài");
        assert_eq!(decide(&installed, LOCAL, true, Some("9.9.9"), "0.1.0"), Decision::RunHere, "chạy ở đúng chỗ thì không tự thay");
        assert_eq!(decide(downloads, LOCAL, false, None, "0.2.0"), Decision::Install, "chưa cài");
        assert_eq!(decide(downloads, LOCAL, true, Some("0.1.0"), "0.2.0"), Decision::Install, "bản mới hơn thì cập nhật");
        assert_eq!(decide(downloads, LOCAL, true, None, "0.2.0"), Decision::Install, "bản đã cài chưa có đánh dấu (bản thử cũ)");
        assert_eq!(decide(downloads, LOCAL, true, Some("0.2.0"), "0.2.0"), Decision::UseInstalled, "cùng phiên bản");
        assert_eq!(decide(downloads, LOCAL, true, Some("0.3.0"), "0.2.0"), Decision::UseInstalled, "không hạ cấp");
    }

    #[test]
    fn tham_so_chay_ban_da_cai() {
        assert_eq!(launch_args(true, None, false), ["--first-run"]);
        assert_eq!(launch_args(true, Some("MA123"), false), ["--first-run", "--link-code", "MA123"]);
        assert_eq!(launch_args(false, Some("MA123"), false), ["--link-code", "MA123"], "đã cài: liên kết lại, không first-run");
        assert_eq!(launch_args(false, None, false), ["--show"], "chạy lại tệp đã cài: đưa cửa sổ lên");
        assert_eq!(launch_args(true, Some("MA123"), true), ["--first-run", "--silent", "--background", "--link-code", "MA123"]);
        assert_eq!(launch_args(false, None, true), ["--silent", "--background"], "im lặng thì không bật cửa sổ");
    }

    #[test]
    fn ma_thoat_khac_0_va_khac_nhau() {
        let errors = [
            InstallError::BadArguments,
            InstallError::NoProfile,
            InstallError::CopyFailed("x".into()),
            InstallError::ReplaceFailed("x".into()),
            InstallError::RegisterFailed("x".into()),
            InstallError::LaunchFailed("x".into()),
        ];
        let mut codes: Vec<i32> = errors.iter().map(InstallError::exit_code).collect();
        assert!(codes.iter().all(|c| *c != EXIT_OK));
        codes.sort_unstable();
        codes.dedup();
        assert_eq!(codes.len(), errors.len());
        assert!(InstallError::ReplaceFailed("khoá".into()).to_string().contains("giữ nguyên"));
    }

    #[test]
    fn goi_png_thanh_ico() {
        let ico = ico_from_png(b"PNGDATA", 192, 192);
        assert_eq!(&ico[..6], &[0, 0, 1, 0, 1, 0]);
        assert_eq!((ico[6], ico[7]), (192, 192));
        assert_eq!(u32::from_le_bytes(ico[14..18].try_into().unwrap()), 7);
        assert_eq!(u32::from_le_bytes(ico[18..22].try_into().unwrap()), 22);
        assert_eq!(&ico[22..], b"PNGDATA");
        assert_eq!(ico_from_png(b"x", 256, 300)[6..8], [0, 0]);
    }
}
