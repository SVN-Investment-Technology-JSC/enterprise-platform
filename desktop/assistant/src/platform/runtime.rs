//! WebView2 Runtime: dò (API + registry per-machine/per-user) và tự cài bằng Evergreen Bootstrapper chính thức của Microsoft
//! (`/silent /install`, per-user nếu không có quyền quản trị). Bộ cài tải về phải có chữ ký Authenticode hợp lệ mới được chạy.
//! Luật nhận diện nằm ở `erp_assistant::system` (có test).

use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use erp_assistant::log;
use erp_assistant::system::{webview2_from_sources, WEBVIEW2_BOOTSTRAPPER_ARGS, WEBVIEW2_BOOTSTRAPPER_URL, WEBVIEW2_CLIENT_GUID};
use windows::core::{GUID, HSTRING, PCWSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::Security::WinTrust::{
    WinVerifyTrust, WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_DATA_0, WINTRUST_FILE_INFO, WTD_CHOICE_FILE, WTD_REVOKE_NONE,
    WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY, WTD_UI_NONE,
};
use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
use winreg::RegKey;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn registry_pv(root: winreg::HKEY, path: &str) -> Option<String> {
    RegKey::predef(root).open_subkey(path).ok()?.get_value::<String, _>("pv").ok()
}

/// Phiên bản WebView2 Runtime đã cài (nếu có).
pub fn detect() -> Option<String> {
    let api = wry::webview_version().ok();
    let machine = registry_pv(HKEY_LOCAL_MACHINE, &format!(r"SOFTWARE\Microsoft\EdgeUpdate\Clients\{WEBVIEW2_CLIENT_GUID}"));
    let machine_wow = registry_pv(HKEY_LOCAL_MACHINE, &format!(r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{WEBVIEW2_CLIENT_GUID}"));
    let user = registry_pv(HKEY_CURRENT_USER, &format!(r"Software\Microsoft\EdgeUpdate\Clients\{WEBVIEW2_CLIENT_GUID}"));
    webview2_from_sources(api.as_deref(), machine.as_deref(), machine_wow.as_deref(), user.as_deref())
}

/// Chữ ký Authenticode của tệp hợp lệ (chuỗi chứng chỉ tin cậy, không sửa đổi).
fn signature_ok(path: &Path) -> bool {
    let wide = HSTRING::from(path.as_os_str());
    unsafe {
        let mut file = WINTRUST_FILE_INFO {
            cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
            pcwszFilePath: PCWSTR(wide.as_ptr()),
            ..Default::default()
        };
        let mut data = WINTRUST_DATA {
            cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
            dwUIChoice: WTD_UI_NONE,
            fdwRevocationChecks: WTD_REVOKE_NONE,
            dwUnionChoice: WTD_CHOICE_FILE,
            Anonymous: WINTRUST_DATA_0 { pFile: &mut file },
            dwStateAction: WTD_STATEACTION_VERIFY,
            ..Default::default()
        };
        let mut action: GUID = WINTRUST_ACTION_GENERIC_VERIFY_V2;
        let status = WinVerifyTrust(HWND::default(), &mut action, &mut data as *mut WINTRUST_DATA as *mut _);
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        let _ = WinVerifyTrust(HWND::default(), &mut action, &mut data as *mut WINTRUST_DATA as *mut _);
        status == 0
    }
}

/// Tải và chạy bộ cài WebView2 (chặn tới khi xong, tối đa ~10 phút). Có `offline_installer` (IT đưa bản Standalone) thì dùng nó.
/// Trả phiên bản sau khi cài, hoặc lý do lỗi (ghi nhật ký; không chứa thông tin bí mật).
pub fn install(dir: &Path, offline_installer: Option<&Path>) -> Result<String, String> {
    let setup: PathBuf = match offline_installer {
        Some(path) => path.to_owned(),
        None => {
            let path = dir.join("MicrosoftEdgeWebview2Setup.exe");
            let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(300))).build().into();
            let mut response = agent.get(WEBVIEW2_BOOTSTRAPPER_URL).call().map_err(|e| format!("không tải được bộ cài WebView2: {e}"))?;
            if !response.status().is_success() {
                return Err(format!("máy chủ Microsoft trả {}", response.status()));
            }
            let bytes = response.body_mut().with_config().limit(50 * 1024 * 1024).read_to_vec().map_err(|e| format!("tải bộ cài WebView2 lỗi: {e}"))?;
            std::fs::write(&path, bytes).map_err(|e| format!("không ghi được bộ cài WebView2: {e}"))?;
            path
        }
    };
    if !signature_ok(&setup) {
        if offline_installer.is_none() {
            let _ = std::fs::remove_file(&setup);
        }
        return Err("bộ cài WebView2 không có chữ ký hợp lệ".into());
    }
    let args: Vec<&str> = WEBVIEW2_BOOTSTRAPPER_ARGS.to_vec();
    let mut child = std::process::Command::new(&setup)
        .args(&args)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("không chạy được bộ cài WebView2: {e}"))?;
    let deadline = Instant::now() + Duration::from_secs(600);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(500)),
            _ => {
                let _ = child.kill();
                break None;
            }
        }
    };
    if offline_installer.is_none() {
        let _ = std::fs::remove_file(&setup);
    }
    match (status, detect()) {
        (_, Some(version)) => {
            log::info(&format!("đã cài WebView2 Runtime {version}"));
            Ok(version)
        }
        (Some(status), None) => Err(format!("bộ cài WebView2 kết thúc với mã {:?}", status.code())),
        (None, None) => Err("bộ cài WebView2 chạy quá lâu".into()),
    }
}
