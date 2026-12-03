//! Tự cài đặt và gỡ cài đặt (không cần quyền quản trị: chỉ ghi vào thư mục và khoá của người dùng hiện tại).
//!
//! Mọi quyết định (đường dẫn, lệnh đăng ký, có cần cài không) nằm ở `erp_assistant::install` (có test); ở đây chỉ làm việc.

use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use erp_assistant::engine::TokenStore;
use erp_assistant::install::{self, ico_from_png, InstallError, ICON_FILE, PROTOCOL_KEY};
use erp_assistant::system::{desktop_shortcut_plan, ShortcutPlan, DESKTOP_SHORTCUT, DESKTOP_SHORTCUT_FLAG};
use erp_assistant::log;
use erp_assistant::model::APP_VERSION;
use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

use super::{autostart, credential::CredentialStore, instance, shortcut, winsys, APP_ID};

const ICON_PNG: &[u8] = include_bytes!("../../assets/icon.png");

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn local_app_data() -> Option<String> {
    std::env::var("LOCALAPPDATA").ok().filter(|v| !v.trim().is_empty())
}

fn app_data() -> Option<String> {
    std::env::var("APPDATA").ok().filter(|v| !v.trim().is_empty())
}

/// Đã có tệp chạy ở thư mục cài đặt chưa.
pub fn installed_present(local: &str) -> bool {
    PathBuf::from(install::installed_exe(local)).is_file()
}

/// Phiên bản ghi trong tệp đánh dấu cạnh bản đã cài (chưa có thì `None`: bản thử cũ hoặc cài dở).
pub fn installed_version(local: &str) -> Option<String> {
    std::fs::read_to_string(PathBuf::from(install::install_dir(local)).join(install::VERSION_FILE)).ok().map(|text| text.trim().to_owned()).filter(|v| !v.is_empty())
}

fn register_protocol(exe: &str) -> std::io::Result<()> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (root, _) = hkcu.create_subkey(PROTOCOL_KEY)?;
    root.set_value("", &"URL:SVN ERP Assistant")?;
    root.set_value("URL Protocol", &"")?;
    let (command, _) = hkcu.create_subkey(format!(r"{PROTOCOL_KEY}\shell\open\command"))?;
    command.set_value("", &install::protocol_command(exe))
}

/// Ghi `icon.ico` (logo) cạnh bản đã cài cho các lối tắt.
fn write_icon(dir: &str) -> Option<PathBuf> {
    let path = PathBuf::from(dir).join(ICON_FILE);
    erp_assistant::fsutil::write_atomic(&path, &ico_from_png(ICON_PNG, 192, 192)).ok().map(|_| path)
}

fn desktop_shortcut_path() -> Option<PathBuf> {
    winsys::desktop_dir().map(|dir| dir.join(DESKTOP_SHORTCUT))
}

/// Shortcut "SVN ERP" ngoài Desktop (thư mục Desktop thật, kể cả khi OneDrive chuyển hướng). `force`: người dùng bấm "Tạo lại"
/// (ghi đè). Không `force`: theo luật `desktop_shortcut_plan` (không ghi đè; tự cập nhật không tạo lại khi người dùng đã xoá).
pub fn desktop_shortcut(update: bool, force: bool) -> Result<Option<PathBuf>, String> {
    let local = local_app_data().ok_or("không có thư mục dữ liệu người dùng")?;
    let dir = install::install_dir(&local);
    let flag = PathBuf::from(&dir).join(DESKTOP_SHORTCUT_FLAG);
    let lnk = desktop_shortcut_path().ok_or("không tìm được thư mục Desktop")?;
    if !force && desktop_shortcut_plan(update, flag.is_file(), lnk.exists()) == ShortcutPlan::Skip {
        if lnk.exists() {
            let _ = std::fs::write(&flag, b"1");
        }
        return Ok(None);
    }
    let icon = write_icon(&dir);
    shortcut::create(&lnk, &PathBuf::from(install::installed_exe(&local)), APP_ID, "Trợ lý SVN ERP", icon.as_deref()).map_err(|e| e.to_string())?;
    let _ = std::fs::write(&flag, b"1");
    Ok(Some(lnk))
}

/// Chép chính nó vào `%LOCALAPPDATA%\SVN ERP Assistant\` và đăng ký (giao thức, tự chạy, lối tắt Start Menu + Desktop, đánh dấu phiên
/// bản). Bản đang chạy (nếu có) được yêu cầu thoát trước; chép qua tệp tạm rồi đổi tên nên cài đặt cũ không bao giờ bị hỏng giữa chừng,
/// còn tệp dữ liệu (`notices.json`, `settings.json`...) không bị đụng tới. `update`: chạy từ tự cập nhật (`--update`).
pub fn install_files(update: bool) -> Result<(), InstallError> {
    let local = local_app_data().ok_or(InstallError::NoProfile)?;
    let source = std::env::current_exe().map_err(|e| InstallError::CopyFailed(e.to_string()))?;
    let destination = PathBuf::from(install::installed_exe(&local));
    let temporary = PathBuf::from(install::temp_exe(&local));
    std::fs::create_dir_all(install::install_dir(&local)).map_err(|e| InstallError::CopyFailed(format!("không tạo được thư mục cài đặt: {e}")))?;

    if instance::request_exit() {
        instance::wait_until_free(Duration::from_secs(8));
    }
    std::fs::copy(&source, &temporary).map_err(|e| InstallError::CopyFailed(e.to_string()))?;
    // Đổi tên đè bản cũ; nếu bản cũ chưa kịp nhả tệp thì thử lại vài lần.
    let mut renamed = Err(std::io::Error::other("chưa thử"));
    for _ in 0..20 {
        renamed = std::fs::rename(&temporary, &destination);
        if renamed.is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    if let Err(error) = renamed {
        let _ = std::fs::remove_file(&temporary);
        return Err(InstallError::ReplaceFailed(error.to_string()));
    }
    let _ = erp_assistant::fsutil::write_atomic(&PathBuf::from(install::install_dir(&local)).join(install::VERSION_FILE), APP_VERSION.as_bytes());

    let exe = destination.display().to_string();
    register_protocol(&exe).map_err(|e| InstallError::RegisterFailed(format!("đường dẫn svnerp-assistant://: {e}")))?;
    autostart::set_for(&exe, true).map_err(|e| InstallError::RegisterFailed(format!("tự chạy: {e}")))?;
    let icon = write_icon(&install::install_dir(&local));
    if let Some(app_data) = app_data() {
        let lnk = PathBuf::from(install::shortcut_path(&app_data));
        if let Err(error) = shortcut::create(&lnk, &destination, APP_ID, "Trợ lý SVN ERP", icon.as_deref()) {
            // Thiếu lối tắt chỉ làm thông báo kém đẹp; không chặn cài đặt.
            log::warn(&format!("không tạo được lối tắt Start Menu: {error}"));
        }
    }
    if let Err(error) = desktop_shortcut(update, false) {
        log::warn(&format!("không tạo được shortcut ngoài Desktop: {error}"));
    }
    Ok(())
}

/// Chạy bản đã cài với `args` (có thể chứa `--link-code <mã>`: KHÔNG ghi `args` ra nhật ký).
pub fn launch_installed(args: &[String]) -> Result<(), InstallError> {
    let local = local_app_data().ok_or(InstallError::NoProfile)?;
    let mut command = Command::new(install::installed_exe(&local));
    command.args(args).current_dir(install::install_dir(&local));
    command.spawn().map(|_| ()).map_err(|e| InstallError::LaunchFailed(e.to_string()))
}

/// Gỡ cài đặt: xoá lối tắt, khoá đăng ký, tự chạy, khoá trong Credential Manager và thư mục dữ liệu. Thư mục chỉ bị xoá khi
/// đúng là thư mục cài đặt (`is_install_dir`). Việc xoá thư mục chứa tệp đang chạy giao cho một tiến trình `cmd` chạy sau khi app thoát.
pub fn uninstall() -> Result<(), String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let _ = hkcu.delete_subkey_all(PROTOCOL_KEY);
    let _ = hkcu.delete_subkey_all(format!(r"Software\Classes\AppUserModelId\{APP_ID}"));
    let _ = autostart::set_for("", false);
    CredentialStore.clear();
    if let Some(app_data) = app_data() {
        let _ = std::fs::remove_file(install::shortcut_path(&app_data));
    }
    // Shortcut Desktop: chỉ xoá khi chính app đã tạo (có cờ), không xoá nhầm lối tắt cùng tên của người dùng.
    if let (Some(local), Some(lnk)) = (local_app_data(), desktop_shortcut_path()) {
        if PathBuf::from(install::install_dir(&local)).join(DESKTOP_SHORTCUT_FLAG).is_file() {
            let _ = std::fs::remove_file(lnk);
        }
    }
    if let Some(local) = local_app_data() {
        let dir = install::install_dir(&local);
        if install::is_install_dir(&dir, &local) {
            let _ = Command::new("cmd")
                .args(["/C", &format!("ping 127.0.0.1 -n 4 >nul & rmdir /s /q \"{dir}\"")])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
        }
    }
    Ok(())
}
