//! Phần chỉ có trên Windows: biểu tượng khay, thông báo hệ thống, tự chạy cùng máy.

mod autostart;
mod toast;
mod tray;

pub use tray::run;

/// Mã định danh ứng dụng (AppUserModelID) để Windows gắn thông báo với "SVN ERP" thay vì PowerShell.
pub const APP_ID: &str = "vn.svndts.erp.assistant";
pub const APP_NAME: &str = "SVN ERP";
