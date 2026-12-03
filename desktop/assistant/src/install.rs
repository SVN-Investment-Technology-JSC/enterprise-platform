//! Quyết định tự cài đặt (không đụng hệ thống: chỉ so sánh đường dẫn và dựng chuỗi), để kiểm thử được trên mọi máy.
//!
//! Đường dẫn Windows xử lý bằng chuỗi (không dùng `std::path`) nên test chạy giống nhau trên Linux.

pub const FOLDER: &str = "SVN ERP Assistant";
pub const EXE_NAME: &str = "erp-assistant.exe";
pub const SHORTCUT_NAME: &str = "SVN ERP Assistant.lnk";
pub const RUN_VALUE: &str = "SVNERPAssistant";
pub const PROTOCOL_KEY: &str = r"Software\Classes\svnerp-assistant";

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
}
