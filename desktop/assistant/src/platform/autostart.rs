use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

use erp_assistant::install::{run_command, RUN_VALUE};

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

/// Bật/tắt tự chạy cho tệp `exe` (bản đã cài).
pub fn set_for(exe: &str, enable: bool) -> std::io::Result<()> {
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(RUN_KEY)?;
    if enable {
        key.set_value(RUN_VALUE, &run_command(exe))
    } else {
        match key.delete_value(RUN_VALUE) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            other => other,
        }
    }
}

pub fn set(enable: bool) -> std::io::Result<()> {
    let exe = std::env::current_exe()?;
    set_for(&exe.display().to_string(), enable)
}
