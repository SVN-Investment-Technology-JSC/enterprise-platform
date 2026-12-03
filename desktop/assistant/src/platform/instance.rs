//! Một bản duy nhất cho mỗi người dùng Windows: mutex có tên; bản chạy sau chuyển việc (qua tệp + sự kiện có tên) rồi thoát.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use erp_assistant::deeplink::{encode_forward, parse_forward, StartupAction};
use erp_assistant::fsutil;
use windows::core::w;
use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{
    CreateEventW, CreateMutexW, OpenEventW, SetEvent, WaitForMultipleObjects, EVENT_MODIFY_STATE, INFINITE,
};

const FORWARD_FILE: &str = "forward.txt";

/// Tay cầm Windows; chỉ dùng từ luồng đã tạo hoặc luồng nghe sự kiện (đều an toàn với các đối tượng đồng bộ có tên).
struct Handle(HANDLE);
unsafe impl Send for Handle {}
unsafe impl Sync for Handle {}

pub struct Primary {
    _mutex: Handle,
    wake: Handle,
    exit: Handle,
}

pub enum Role {
    Primary(Primary),
    Secondary,
}

pub fn acquire() -> Role {
    unsafe {
        let mutex = match CreateMutexW(None, false, w!("Local\\SVNERPAssistant.Instance")) {
            Ok(handle) => handle,
            // Không tạo được mutex thì vẫn chạy (còn hơn không chạy); hiếm gặp.
            Err(_) => return Role::Secondary,
        };
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let _ = CloseHandle(mutex);
            return Role::Secondary;
        }
        let wake = CreateEventW(None, false, false, w!("Local\\SVNERPAssistant.Wake"));
        let exit = CreateEventW(None, false, false, w!("Local\\SVNERPAssistant.Exit"));
        match (wake, exit) {
            (Ok(wake), Ok(exit)) => Role::Primary(Primary { _mutex: Handle(mutex), wake: Handle(wake), exit: Handle(exit) }),
            _ => Role::Secondary,
        }
    }
}

/// Bản chạy sau: chuyển việc cho bản đang chạy. `true` nếu chuyển được.
pub fn forward(action: &StartupAction, dir: &Path) -> bool {
    let Some(content) = encode_forward(action) else { return false };
    if fsutil::write_atomic(&dir.join(FORWARD_FILE), content.as_bytes()).is_err() {
        return false;
    }
    signal(w!("Local\\SVNERPAssistant.Wake"))
}

/// Yêu cầu bản đang chạy thoát (khi cài đè bản mới). `true` nếu có bản đang chạy để báo.
pub fn request_exit() -> bool {
    signal(w!("Local\\SVNERPAssistant.Exit"))
}

fn signal(name: windows::core::PCWSTR) -> bool {
    unsafe {
        match OpenEventW(EVENT_MODIFY_STATE, false, name) {
            Ok(handle) => {
                let ok = SetEvent(handle).is_ok();
                let _ = CloseHandle(handle);
                ok
            }
            Err(_) => false,
        }
    }
}

/// Chờ tới khi không còn bản nào giữ mutex (bản cũ đã thoát), tối đa `timeout`.
pub fn wait_until_free(timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if matches!(acquire(), Role::Primary(_)) {
            // `acquire` vừa giữ mutex trong khoảnh khắc: thả ngay khi biến này ra khỏi phạm vi (xem Drop).
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

impl Drop for Primary {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self._mutex.0);
            let _ = CloseHandle(self.wake.0);
            let _ = CloseHandle(self.exit.0);
        }
    }
}

impl Primary {
    /// Tạo luồng nền nghe việc do bản chạy sau chuyển tới và yêu cầu thoát; gọi `on_action` mỗi lần.
    pub fn listen(&self, dir: PathBuf, on_action: impl Fn(StartupAction) + Send + 'static, on_exit: impl Fn() + Send + 'static) {
        let (wake, exit) = (self.wake.0 .0 as isize, self.exit.0 .0 as isize);
        std::thread::Builder::new()
            .name("assistant-instance".into())
            .spawn(move || {
                let handles = [HANDLE(wake as *mut _), HANDLE(exit as *mut _)];
                loop {
                    let result = unsafe { WaitForMultipleObjects(&handles, false, INFINITE) };
                    if result == WAIT_OBJECT_0 {
                        let path = dir.join(FORWARD_FILE);
                        let text = std::fs::read_to_string(&path).unwrap_or_default();
                        // Tệp có thể chứa mã liên kết: ghi đè rồi mới xoá.
                        let _ = std::fs::write(&path, " ".repeat(text.len()));
                        let _ = std::fs::remove_file(&path);
                        match parse_forward(&text) {
                            StartupAction::Rejected | StartupAction::Normal => {}
                            action => on_action(action),
                        }
                    } else {
                        on_exit();
                        return;
                    }
                }
            })
            .ok();
    }
}
