use std::path::{Path, PathBuf};

use tauri_winrt_notification::{Duration, IconCrop, Toast};
use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

use super::{APP_ID, APP_NAME};
use crate::model::{link_url, Notice};

/// Thư mục dữ liệu của trợ lý: `%LOCALAPPDATA%\SVN ERP Assistant`.
pub fn data_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    base.join("SVN ERP Assistant")
}

const ICON_PNG: &[u8] = include_bytes!("../../assets/icon.png");

/// Ghi biểu tượng ra tệp và đăng ký AppUserModelID với tên "SVN ERP", để thông báo hiện đúng tên và hình thay vì PowerShell.
pub fn register() -> Option<PathBuf> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).ok()?;
    let icon = dir.join("icon.png");
    std::fs::write(&icon, ICON_PNG).ok()?;
    let registered = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(format!(r"Software\Classes\AppUserModelId\{APP_ID}"))
        .and_then(|(key, _)| {
            key.set_value("DisplayName", &APP_NAME)?;
            key.set_value("IconUri", &icon.display().to_string())?;
            key.set_value("IconBackgroundColor", &"00000000")
        });
    registered.ok().map(|_| icon)
}

/// Hiện thông báo của Windows. Bấm vào thông báo thì mở đúng đường dẫn trong ERP.
pub fn show(base_url: &str, icon: Option<&Path>, notice: &Notice) -> Result<(), String> {
    let url = link_url(base_url, &notice.link);
    let mut toast = Toast::new(APP_ID).title(&notice.title).duration(Duration::Long);
    if !notice.body.is_empty() {
        toast = toast.text1(&notice.body);
    }
    if let Some(icon) = icon {
        toast = toast.icon(icon, IconCrop::Square, APP_NAME);
    }
    toast
        .on_activated(move |_| {
            if let Some(url) = &url {
                let _ = open::that(url);
            }
            Ok(())
        })
        .show()
        .map_err(|error| error.to_string())
}

/// Mở một đường dẫn của ERP bằng trình duyệt mặc định (dùng cho mục "Mở SVN ERP" và danh sách gần đây).
pub fn open_link(base_url: &str, link: &str) {
    if let Some(url) = link_url(base_url, link) {
        let _ = open::that(url);
    }
}
