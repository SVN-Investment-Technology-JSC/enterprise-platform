//! Phần chỉ có trên Windows: biểu tượng khay, thông báo hệ thống, cửa sổ danh sách, kho khoá, một bản duy nhất, tự cài đặt.
//! Mỏng: mọi quyết định nằm ở các module thuần của thư viện (`engine`, `policy`, `install`, `deeplink`...).

mod autostart;
mod credential;
mod installer;
mod instance;
mod shortcut;
mod toast;
mod tray;
mod window;

use erp_assistant::deeplink::StartupAction;
use erp_assistant::ipc::UiCommand;
use tray_icon::menu::MenuEvent;
use tray_icon::TrayIconEvent;

pub use tray::run;

/// Mã định danh ứng dụng (AppUserModelID) để Windows gắn thông báo với "SVN ERP" thay vì PowerShell.
pub const APP_ID: &str = "vn.svndts.erp.assistant";
pub const APP_NAME: &str = "SVN ERP";

/// Sự kiện chuyển vào vòng lặp của cửa sổ/khay từ các luồng khác.
#[derive(Debug)]
pub enum UserEvent {
    Menu(MenuEvent),
    Tray(TrayIconEvent),
    /// Trạng thái của bộ điều phối đã đổi.
    Changed,
    /// Mở (hoặc đưa lên) cửa sổ danh sách.
    ShowWindow,
    /// Bản chạy sau chuyển việc sang bản đang chạy.
    Forwarded(StartupAction),
    /// Lệnh từ trang danh sách.
    Ui(UiCommand),
    Exit,
}
