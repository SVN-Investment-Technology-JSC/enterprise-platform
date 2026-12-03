//! Tự cài đặt và gỡ cài đặt (không cần quyền quản trị: chỉ ghi vào thư mục và khoá của người dùng hiện tại).
//!
//! Mọi quyết định (đường dẫn, lệnh đăng ký, có cần cài không) nằm ở `erp_assistant::install` (có test); ở đây chỉ làm việc.

use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use erp_assistant::engine::TokenStore;
use erp_assistant::install::{self, PROTOCOL_KEY};
use erp_assistant::log;
use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

use super::{autostart, credential::CredentialStore, instance, shortcut, APP_ID};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn local_app_data() -> Option<String> {
    std::env::var("LOCALAPPDATA").ok().filter(|v| !v.trim().is_empty())
}

fn app_data() -> Option<String> {
    std::env::var("APPDATA").ok().filter(|v| !v.trim().is_empty())
}

/// Tệp đang chạy có cần tự cài không.
pub fn needs_install() -> bool {
    let (Some(local), Ok(exe)) = (local_app_data(), std::env::current_exe()) else { return false };
    install::needs_install(&exe.display().to_string(), &local)
}

fn register_protocol(exe: &str) -> std::io::Result<()> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (root, _) = hkcu.create_subkey(PROTOCOL_KEY)?;
    root.set_value("", &"URL:SVN ERP Assistant")?;
    root.set_value("URL Protocol", &"")?;
    let (command, _) = hkcu.create_subkey(format!(r"{PROTOCOL_KEY}\shell\open\command"))?;
    command.set_value("", &install::protocol_command(exe))
}

/// Chép chính nó vào `%LOCALAPPDATA%\SVN ERP Assistant\`, đăng ký, rồi chạy bản đã cài với `args` và trả `Ok`.
/// Bản đang chạy (nếu có) được yêu cầu thoát trước; chép qua tệp tạm rồi đổi tên nên cài đặt cũ không bao giờ bị hỏng giữa chừng.
pub fn install_and_relaunch(extra_args: &[String]) -> Result<(), String> {
    let local = local_app_data().ok_or("không tìm thấy thư mục dữ liệu của người dùng")?;
    let source = std::env::current_exe().map_err(|e| e.to_string())?;
    let destination = PathBuf::from(install::installed_exe(&local));
    let temporary = PathBuf::from(install::temp_exe(&local));
    std::fs::create_dir_all(install::install_dir(&local)).map_err(|e| format!("không tạo được thư mục cài đặt: {e}"))?;

    if instance::request_exit() {
        instance::wait_until_free(Duration::from_secs(8));
    }
    std::fs::copy(&source, &temporary).map_err(|e| format!("không chép được tệp cài đặt: {e}"))?;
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
        return Err(format!("không ghi đè được bản cũ ({error}); bản cũ vẫn được giữ nguyên"));
    }

    let exe = destination.display().to_string();
    register_protocol(&exe).map_err(|e| format!("không đăng ký được đường dẫn svnerp-assistant://: {e}"))?;
    autostart::set_for(&exe, true).map_err(|e| format!("không bật được tự chạy: {e}"))?;
    if let Some(app_data) = app_data() {
        let lnk = PathBuf::from(install::shortcut_path(&app_data));
        if let Err(error) = shortcut::create(&lnk, &destination, APP_ID, "Trợ lý thông báo SVN ERP") {
            // Thiếu lối tắt chỉ làm thông báo kém đẹp; không chặn cài đặt.
            log::warn(&format!("không tạo được lối tắt Start Menu: {error}"));
        }
    }
    let mut command = Command::new(&destination);
    command.arg("--first-run").args(extra_args).current_dir(install::install_dir(&local));
    command.spawn().map_err(|e| format!("không chạy được bản đã cài: {e}"))?;
    Ok(())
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
