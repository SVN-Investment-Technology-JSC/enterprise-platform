use std::path::{Path, PathBuf};
use std::sync::Mutex;

use erp_assistant::engine::{Platform, ToastSpec, ToastTarget};
use erp_assistant::log;
use erp_assistant::model::link_url;
use tao::event_loop::EventLoopProxy;
use tauri_winrt_notification::{Duration, IconCrop, Toast};
use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

use super::{autostart, UserEvent, APP_ID, APP_NAME};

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

/// Các việc của Windows mà bộ điều phối cần.
pub struct WinPlatform {
    pub base_url: String,
    pub icon: Option<PathBuf>,
    pub proxy: Mutex<EventLoopProxy<UserEvent>>,
}

/// Chỉ mở địa chỉ http(s) (đã được dựng từ đường dẫn tương đối của ERP); không bao giờ mở lệnh hay tệp.
pub fn open_url(url: &str) {
    if url.starts_with("https://") || url.starts_with("http://localhost") || url.starts_with("http://127.0.0.1") {
        let _ = open::that(url);
    }
}

impl Platform for WinPlatform {
    fn toast(&self, spec: ToastSpec) {
        let base = self.base_url.clone();
        let target = spec.target.clone();
        let proxy = self.proxy.lock().ok().map(|p| p.clone());
        let mut toast = Toast::new(APP_ID).title(&spec.title).duration(Duration::Long);
        if !spec.body.is_empty() {
            toast = toast.text1(&spec.body);
        }
        if let Some(icon) = self.icon.as_deref().map(Path::to_owned) {
            toast = toast.icon(&icon, IconCrop::Square, APP_NAME);
        }
        let shown = toast
            .on_activated(move |_| {
                match &target {
                    ToastTarget::Link(link) => {
                        if let Some(url) = link_url(&base, link) {
                            open_url(&url);
                        }
                    }
                    ToastTarget::List => {
                        if let Some(proxy) = &proxy {
                            let _ = proxy.send_event(UserEvent::ShowWindow);
                        }
                    }
                }
                Ok(())
            })
            .show();
        if let Err(error) = shown {
            log::warn(&format!("không hiện được thông báo Windows: {error}"));
        }
    }

    fn open_url(&self, url: &str) {
        open_url(url);
    }

    fn set_autostart(&self, enabled: bool) {
        if let Err(error) = autostart::set(enabled) {
            log::warn(&format!("không đổi được tự chạy: {error}"));
        }
    }
}

/// Báo cho vòng lặp cửa sổ biết trạng thái đã đổi.
pub struct WinUi {
    pub proxy: Mutex<EventLoopProxy<UserEvent>>,
}

impl erp_assistant::engine::UiSink for WinUi {
    fn changed(&self) {
        if let Ok(proxy) = self.proxy.lock() {
            let _ = proxy.send_event(UserEvent::Changed);
        }
    }
}
