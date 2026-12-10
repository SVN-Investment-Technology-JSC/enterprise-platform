//! Nhận diện môi trường Windows (phiên bản, WebView2 Runtime) và các luật hạ cấp mềm, tách khỏi lời gọi hệ thống để kiểm thử bằng
//! dữ liệu giả. Mọi bản Windows 10 (kể cả 1507–1803) và 11 đều phải cài và chạy được; thiếu gì thì hạ cấp, không thoát.

/// Phiên bản Windows đọc từ hệ thống (`RtlGetVersion` + `HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct WindowsVersion {
    pub major: u32,
    pub minor: u32,
    pub build: u32,
    /// Bản sửa (`UBR`), vd 4460.
    pub ubr: u32,
    /// `DisplayVersion` (22H2, 23H2...) hoặc `ReleaseId` (1809...) trên bản cũ.
    pub display: String,
    /// Windows Server (không chính thức hỗ trợ nhưng vẫn cho chạy nếu là nhân 10).
    pub server: bool,
}

/// Windows 11 bắt đầu từ build 22000 (nhân vẫn báo 10.0).
pub const WIN11_BUILD: u32 = 22000;

impl WindowsVersion {
    /// Nhân 10.0 trở lên (Windows 10/11, Server 2016+). Windows 7/8/8.1 thì không.
    pub fn supported(&self) -> bool {
        self.major >= 10
    }

    pub fn is_win11(&self) -> bool {
        self.major >= 10 && self.build >= WIN11_BUILD
    }

    /// Chuỗi gửi server (`os`) và ghi nhật ký: `windows 11 (23H2, build 22631.4460)`, `windows 10 (1809, build 17763.1)`.
    pub fn label(&self) -> String {
        let name = if !self.supported() {
            format!("windows {}.{}", self.major, self.minor)
        } else if self.server {
            "windows server".to_owned()
        } else if self.is_win11() {
            "windows 11".to_owned()
        } else {
            "windows 10".to_owned()
        };
        let display: String = self.display.chars().filter(|c| c.is_ascii_alphanumeric()).take(12).collect();
        let build = if self.ubr > 0 { format!("{}.{}", self.build, self.ubr) } else { self.build.to_string() };
        if display.is_empty() {
            format!("{name} (build {build})")
        } else {
            format!("{name} ({display}, build {build})")
        }
    }
}

/// GUID của WebView2 Runtime trong `EdgeUpdate\Clients` (per-machine: HKLM, có `WOW6432Node`; per-user: HKCU).
pub const WEBVIEW2_CLIENT_GUID: &str = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
/// Bộ cài Evergreen Bootstrapper chính thức của Microsoft (aka.ms/webview2installer trỏ về đây).
pub const WEBVIEW2_BOOTSTRAPPER_URL: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";
pub const WEBVIEW2_BOOTSTRAPPER_ARGS: [&str; 2] = ["/silent", "/install"];

/// Giá trị `pv` trong registry (hoặc chuỗi phiên bản từ `GetAvailableCoreWebView2BrowserVersionString`) có nghĩa là đã cài không.
/// Trống, `0.0.0.0` (gỡ dở), sai dạng → chưa có.
pub fn webview2_installed(version: Option<&str>) -> bool {
    let Some(version) = version.map(str::trim).filter(|v| !v.is_empty()) else {
        return false;
    };
    // Chuỗi của API có thể kèm kênh, vd "120.0.2210.91 beta".
    let core = version.split_whitespace().next().unwrap_or("");
    let parts: Vec<u64> = match core.split('.').map(|p| p.parse::<u64>()).collect::<Result<Vec<_>, _>>() {
        Ok(parts) => parts,
        Err(_) => return false,
    };
    parts.len() == 4 && parts.iter().any(|p| *p > 0)
}

/// Kết quả dò WebView2 từ nhiều nguồn: có ở bất kỳ nguồn nào là có.
pub fn webview2_from_sources(api: Option<&str>, machine: Option<&str>, machine_wow: Option<&str>, user: Option<&str>) -> Option<String> {
    [api, machine, machine_wow, user].into_iter().flatten().find(|v| webview2_installed(Some(v))).map(|v| v.trim().to_owned())
}

/// Tình trạng WebView2 của app (để giao diện hiện đúng thẻ và nhật ký ghi rõ).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuntimeState {
    Ready(String),
    /// Đang chạy bộ cài bootstrapper.
    Installing,
    /// Thiếu và cài không được (lý do để ghi nhật ký/hiện cho người dùng).
    Missing(String),
}

/// Shortcut "SVN ERP" ngoài Desktop: có tạo không.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShortcutPlan {
    Create,
    /// Đã có (không ghi đè shortcut người dùng đang dùng) hoặc người dùng đã xoá sau lần cài trước (khi tự cập nhật).
    Skip,
}

/// Luật tạo shortcut Desktop: cài lần đầu / cài ngầm / chạy lại tệp tải về → tạo nếu chưa có; tự cập nhật (`--update`) → chỉ tạo nếu
/// chưa từng tạo (bản cũ chưa có tính năng này), không tạo lại khi người dùng đã xoá. Có sẵn thì không ghi đè.
pub fn desktop_shortcut_plan(update: bool, created_before: bool, exists: bool) -> ShortcutPlan {
    if exists || (update && created_before) {
        ShortcutPlan::Skip
    } else {
        ShortcutPlan::Create
    }
}

/// Toast hết giờ popup thì Windows cất vào Trung tâm thông báo; bấm từ đó không tới được app (không có bộ kích hoạt COM) nên phải dọn đi.
/// Chỉ dọn khi không còn toast nào đang hiện: `latest_expiry` là lúc toast MỚI NHẤT hết giờ popup. Dọn sớm hơn sẽ xoá nhầm toast vừa hiện.
pub fn toast_history_clear_due(now_ms: u64, latest_expiry_ms: u64) -> bool {
    now_ms + 1_000 >= latest_expiry_ms
}

/// Tên tệp shortcut ngoài Desktop.
pub const DESKTOP_SHORTCUT: &str = "SVN ERP.lnk";
/// Tệp đánh dấu "đã tạo shortcut Desktop" trong thư mục dữ liệu của app.
pub const DESKTOP_SHORTCUT_FLAG: &str = "desktop-shortcut.created";

/// Mã thoát riêng của bộ cài (nối tiếp `install::InstallError`): Windows không hỗ trợ.
pub const EXIT_UNSUPPORTED_WINDOWS: i32 = 9;
/// Cài ngầm xong nhưng máy chưa có WebView2 (cài bootstrapper không được): app vẫn chạy ở chế độ hạ cấp.
pub const EXIT_WEBVIEW2_MISSING: i32 = 8;

#[cfg(test)]
mod tests {
    use super::*;

    fn win(major: u32, build: u32, display: &str) -> WindowsVersion {
        WindowsVersion { major, minor: 0, build, ubr: 0, display: display.into(), server: false }
    }

    #[test]
    fn don_trung_tam_thong_bao_chi_khi_het_toast_dang_hien() {
        // Toast cũ hết giờ lúc 25_000 nhưng đã có toast mới (hết giờ lúc 40_000): chưa dọn.
        assert!(!toast_history_clear_due(25_000, 40_000));
        // Toast mới nhất hết giờ (cho phép lệch 1 giây): dọn.
        assert!(toast_history_clear_due(39_500, 40_000));
        assert!(toast_history_clear_due(41_000, 40_000));
    }

    #[test]
    fn nhan_dien_windows_10_11_va_ban_cu() {
        let w11 = WindowsVersion { ubr: 4460, ..win(10, 22631, "23H2") };
        assert!(w11.is_win11() && w11.supported());
        assert_eq!(w11.label(), "windows 11 (23H2, build 22631.4460)");
        let w10_1809 = win(10, 17763, "1809");
        assert!(!w10_1809.is_win11() && w10_1809.supported());
        assert_eq!(w10_1809.label(), "windows 10 (1809, build 17763)");
        let w10_1507 = win(10, 10240, "");
        assert!(w10_1507.supported(), "Windows 10 bản đầu vẫn cài được");
        assert_eq!(w10_1507.label(), "windows 10 (build 10240)");
        let w81 = WindowsVersion { minor: 3, ..win(6, 9600, "") };
        assert!(!w81.supported());
        assert_eq!(w81.label(), "windows 6.3 (build 9600)");
        assert!(!win(6, 7601, "").supported(), "Windows 7");
        let server = WindowsVersion { server: true, ..win(10, 17763, "1809") };
        assert!(server.supported() && server.label().starts_with("windows server"));
        let weird = win(10, 19045, "22H2\r\nX-Injected: 1");
        assert!(!weird.label().contains('\n'));
    }

    #[test]
    fn do_webview2_tu_nhieu_nguon() {
        assert!(webview2_installed(Some("120.0.2210.91")));
        assert!(webview2_installed(Some("120.0.2210.91 beta")));
        for missing in [None, Some(""), Some("0.0.0.0"), Some("abc"), Some("120.0"), Some(" ")] {
            assert!(!webview2_installed(missing), "{missing:?}");
        }
        assert_eq!(webview2_from_sources(None, None, Some("0.0.0.0"), Some("119.0.1.2")), Some("119.0.1.2".into()), "per-user");
        assert_eq!(webview2_from_sources(None, None, Some("121.0.0.1"), None), Some("121.0.0.1".into()), "per-machine (WOW6432Node)");
        assert_eq!(webview2_from_sources(Some("122.0.0.1"), None, None, None), Some("122.0.0.1".into()), "API");
        assert_eq!(webview2_from_sources(None, Some(""), Some("0.0.0.0"), None), None, "Win10 cũ chưa có");
    }

    #[test]
    fn luat_shortcut_desktop() {
        assert_eq!(desktop_shortcut_plan(false, false, false), ShortcutPlan::Create, "cài lần đầu");
        assert_eq!(desktop_shortcut_plan(false, true, false), ShortcutPlan::Create, "người dùng chạy lại tệp tải về: tạo lại");
        assert_eq!(desktop_shortcut_plan(true, true, false), ShortcutPlan::Skip, "tự cập nhật: không tạo lại khi người dùng đã xoá");
        assert_eq!(desktop_shortcut_plan(true, false, false), ShortcutPlan::Create, "cập nhật từ bản chưa có tính năng shortcut");
        assert_eq!(desktop_shortcut_plan(false, false, true), ShortcutPlan::Skip, "có sẵn: không ghi đè");
        assert_eq!(desktop_shortcut_plan(true, false, true), ShortcutPlan::Skip);
    }
}
