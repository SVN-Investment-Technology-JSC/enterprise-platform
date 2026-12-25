use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use erp_assistant::chat::ChatTarget;
use erp_assistant::download::Summary;
use erp_assistant::engine::{Platform, ToastSpec, ToastTarget};
use erp_assistant::panel::Tab;
use erp_assistant::secret::Secret;
use erp_assistant::log;
use erp_assistant::model::link_url;
use tao::event_loop::EventLoopProxy;
use tauri_winrt_notification::{Duration, IconCrop, Toast, ToastDismissalReason};
use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

use super::{autostart, winsys, UserEvent, APP_ID, APP_NAME};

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

/// Mở địa chỉ ngoài đã qua `erp_assistant::chat::external_url` (http/https, không thông tin đăng nhập, không ký tự lạ).
pub fn open_external(url: &str) {
    if url.starts_with("https://") || url.starts_with("http://") {
        let _ = open::that(url);
    }
}

/// Lúc toast mới nhất (đang hiện) hết giờ popup, mili giây Unix.
static LATEST_EXPIRY: AtomicU64 = AtomicU64::new(0);

/// Thời gian popup của `Duration` (Windows: ngắn ~7 giây, dài ~25 giây).
fn popup_millis(duration: &Duration) -> u64 {
    match duration {
        Duration::Long => 25_000,
        _ => 7_000,
    }
}

/// Ghi nhận toast sắp hiện (gọi TRƯỚC `show`).
fn note_shown(duration: &Duration) {
    let expiry = erp_assistant::clock::now_millis() + popup_millis(duration);
    LATEST_EXPIRY.fetch_max(expiry, Ordering::SeqCst);
}

/// Toast hết giờ popup bị Windows cất vào Trung tâm thông báo, mà bấm từ đó không tới được app (app không đăng ký bộ kích hoạt COM) nên
/// bấm không có tác dụng. Dọn các toast của app khỏi Trung tâm thông báo khi toast cuối cùng hết giờ (hộp thông báo của app vẫn giữ đủ tin).
fn on_dismissed(reason: Option<ToastDismissalReason>) {
    if reason != Some(ToastDismissalReason::TimedOut) {
        return;
    }
    if !erp_assistant::system::toast_history_clear_due(erp_assistant::clock::now_millis(), LATEST_EXPIRY.load(Ordering::SeqCst)) {
        return;
    }
    let cleared = windows::UI::Notifications::ToastNotificationManager::History().and_then(|history| history.ClearWithId(&windows::core::HSTRING::from(APP_ID)));
    if let Err(error) = cleared {
        log::warn(&format!("không dọn được Trung tâm thông báo: {error}"));
    }
}

/// Toast ngắn chỉ để báo (không có việc khi bấm): "Đã chép ảnh, bấm Ctrl+V để dán"...
pub fn notice(icon: Option<&Path>, title: &str, text: &str) {
    note_shown(&Duration::Short);
    let mut toast = Toast::new(APP_ID).title(title).text1(text).duration(Duration::Short).on_dismissed(|reason| {
        on_dismissed(reason);
        Ok(())
    });
    if let Some(icon) = icon {
        toast = toast.icon(icon, IconCrop::Square, APP_NAME);
    }
    if let Err(error) = toast.show() {
        log::warn(&format!("không hiện được thông báo Windows: {error}"));
    }
}

/// Thông báo khi một loạt tải xong (`download::Summary`): tên tệp + "Lưu ở: <thư mục>", nút **Mở** (một tệp) và **Mở thư mục** (Explorer chọn
/// sẵn tệp). Bấm vào thân thông báo: mở tệp (một tệp) hoặc thư mục (nhiều tệp).
pub fn downloaded(icon: Option<&Path>, summary: &Summary) {
    let (title, line1, line2) = summary.texts();
    let file = summary.file().map(Path::to_owned);
    let reveal = summary.reveal().map(Path::to_owned);
    note_shown(&Duration::Long);
    let mut toast = Toast::new(APP_ID).title(&title).duration(Duration::Long).on_dismissed(|reason| {
        on_dismissed(reason);
        Ok(())
    });
    if !line1.is_empty() {
        toast = toast.text1(&line1);
    }
    if !line2.is_empty() {
        toast = toast.text2(&line2);
    }
    if let Some(icon) = icon {
        toast = toast.icon(icon, IconCrop::Square, APP_NAME);
    }
    if file.is_some() {
        toast = toast.add_button("Mở", "open");
    }
    if reveal.is_some() {
        toast = toast.add_button("Mở thư mục", "folder");
    }
    let shown = toast
        .on_activated(move |action| {
            match (action.as_deref(), &file, &reveal) {
                (Some("folder"), _, Some(path)) | (None, None, Some(path)) => reveal_in_explorer(path),
                (_, Some(path), _) => {
                    let _ = open::that(path);
                }
                _ => {}
            }
            Ok(())
        })
        .show();
    if let Err(error) = shown {
        log::warn(&format!("không hiện được thông báo Windows: {error}"));
    }
}

/// Mở Explorer ở thư mục chứa `path`, chọn sẵn tệp đó.
fn reveal_in_explorer(path: &Path) {
    use std::os::windows::process::CommandExt;
    if std::process::Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", path.display())).spawn().is_err() {
        if let Some(folder) = path.parent() {
            let _ = open::that(folder);
        }
    }
}

impl Platform for WinPlatform {
    fn toast(&self, spec: ToastSpec) {
        let base = self.base_url.clone();
        let target = spec.target.clone();
        let proxy = self.proxy.lock().ok().map(|p| p.clone());
        note_shown(&Duration::Long);
        let mut toast = Toast::new(APP_ID).title(&spec.title).duration(Duration::Long).on_dismissed(|reason| {
            on_dismissed(reason);
            Ok(())
        });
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
                            let _ = proxy.send_event(UserEvent::ShowPanel(Some(Tab::Notification)));
                        }
                    }
                    // Tin chat: sổ khung ra ở tab chat, đúng đoạn; không mở trình duyệt.
                    ToastTarget::Chat(chat) => {
                        if let Some(proxy) = &proxy {
                            let _ = proxy.send_event(UserEvent::OpenChat(chat.clone()));
                        }
                    }
                    // Cuộc họp: cửa sổ họp riêng của trợ lý (mục 5n).
                    ToastTarget::Meeting(code) => {
                        if let Some(proxy) = &proxy {
                            let _ = proxy.send_event(UserEvent::OpenMeeting(code.clone()));
                        }
                    }
                    // Hồ sơ quy trình: sổ khung ra ở trang xử lý (giai đoạn 2).
                    ToastTarget::Case(instance_id) => {
                        if let Some(proxy) = &proxy {
                            let _ = proxy.send_event(UserEvent::OpenCase(instance_id.clone()));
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

    fn open_chat(&self, target: ChatTarget) {
        self.send(UserEvent::OpenChat(target));
    }

    fn chat_load(&self, url: &str) {
        self.send(UserEvent::ChatLoad(Secret::new(url)));
    }

    fn chat_reset(&self) {
        self.send(UserEvent::ChatReset);
    }

    fn chat_error(&self, message: &str) {
        self.send(UserEvent::ChatError(message.to_owned()));
    }

    fn request_panel(&self) {
        self.send(UserEvent::ShowPanel(Some(Tab::Notification)));
    }

    fn open_case(&self, instance_id: &str) {
        self.send(UserEvent::OpenCase(instance_id.to_owned()));
    }

    fn open_meeting(&self, code: &str) {
        self.send(UserEvent::OpenMeeting(code.to_owned()));
    }

    fn case_load(&self, url: &str) {
        self.send(UserEvent::CaseLoad(Secret::new(url)));
    }

    fn case_error(&self, next: &str) {
        self.send(UserEvent::CaseError(next.to_owned()));
    }

    fn idle_secs(&self) -> u64 {
        winsys::idle_secs()
    }

    fn apply_update(&self, installer: &Path) {
        self.send(UserEvent::ApplyUpdate(installer.to_owned()));
    }
}

impl WinPlatform {
    fn send(&self, event: UserEvent) {
        if let Ok(proxy) = self.proxy.lock() {
            let _ = proxy.send_event(event);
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
