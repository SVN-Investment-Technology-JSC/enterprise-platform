//! Trợ lý SVN ERP cho máy tính: chạy ở khay hệ thống, báo thông báo khi người dùng không mở web.

#![cfg_attr(windows, windows_subsystem = "windows")]

mod model;
#[cfg(windows)]
mod platform;

fn main() {
    #[cfg(windows)]
    platform::run();
    #[cfg(not(windows))]
    eprintln!("Trợ lý SVN ERP chỉ chạy trên Windows.");
}
