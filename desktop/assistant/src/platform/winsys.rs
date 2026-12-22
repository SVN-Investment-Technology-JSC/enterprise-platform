//! Lời gọi Windows nhỏ dùng chung: màn hình (vùng làm việc, DPI), phiên bản Windows, thời gian rảnh, cửa sổ đang được chọn, thư mục
//! Desktop, bo góc DWM. Chỉ dùng API có từ Windows 8.1 trở về trước (chạy được cả Windows 10 1507); API mới hơn gọi động hoặc bỏ qua lỗi.

use std::path::PathBuf;

use erp_assistant::geometry::{Monitor, Rect};
use erp_assistant::system::WindowsVersion;
use windows::core::{BOOL, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT, RECT};
use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWINDOWATTRIBUTE};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
use windows::Win32::UI::Shell::{FOLDERID_Desktop, SHGetKnownFolderPath, KF_FLAG_DEFAULT};
use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, GetCursorPos, GetForegroundWindow, GetWindowThreadProcessId, WindowFromPoint, GA_ROOT};
use winreg::enums::HKEY_LOCAL_MACHINE;
use winreg::RegKey;

const MONITORINFOF_PRIMARY: u32 = 1;

fn rect(r: RECT) -> Rect {
    Rect::new(r.left, r.top, r.right - r.left, r.bottom - r.top)
}

fn monitor_scale(monitor: HMONITOR) -> f64 {
    let (mut x, mut y) = (96u32, 96u32);
    match unsafe { GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut x, &mut y) } {
        Ok(()) if x > 0 => x as f64 / 96.0,
        _ => 1.0,
    }
}

fn describe(monitor: HMONITOR) -> Option<Monitor> {
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
    if !unsafe { GetMonitorInfoW(monitor, &mut info.monitorInfo as *mut MONITORINFO) }.as_bool() {
        return None;
    }
    let name_len = info.szDevice.iter().position(|c| *c == 0).unwrap_or(info.szDevice.len());
    let key = String::from_utf16_lossy(&info.szDevice[..name_len]);
    Some(Monitor {
        key: if key.is_empty() { format!("monitor-{}", monitor.0 as usize) } else { key },
        bounds: rect(info.monitorInfo.rcMonitor),
        work: rect(info.monitorInfo.rcWork),
        scale: monitor_scale(monitor),
        primary: info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0,
    })
}

unsafe extern "system" fn collect(monitor: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> BOOL {
    let list = &mut *(data.0 as *mut Vec<Monitor>);
    if let Some(m) = describe(monitor) {
        list.push(m);
    }
    BOOL(1)
}

/// Mọi màn hình đang gắn (vùng làm việc trừ thanh tác vụ, DPI hiệu dụng).
pub fn monitors() -> Vec<Monitor> {
    let mut list: Vec<Monitor> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(collect), LPARAM(&mut list as *mut Vec<Monitor> as isize));
    }
    list
}

pub fn monitor_of_window(hwnd: HWND) -> Option<Monitor> {
    describe(unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) })
}

pub fn monitor_at_cursor() -> Option<Monitor> {
    let mut point = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut point);
        describe(MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST))
    }
}

pub fn cursor() -> (i32, i32) {
    let mut point = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut point);
    }
    (point.x, point.y)
}

/// Số giây kể từ lần cuối người dùng đụng bàn phím/chuột (toàn hệ thống).
pub fn idle_secs() -> u64 {
    let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    if !unsafe { GetLastInputInfo(&mut info) }.as_bool() {
        return 0;
    }
    let now = unsafe { GetTickCount() };
    (now.wrapping_sub(info.dwTime) / 1000) as u64
}

fn process_name(pid: u32) -> Option<String> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buffer = [0u16; 512];
        let mut size = buffer.len() as u32;
        let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut size).is_ok();
        let _ = CloseHandle(process);
        ok.then(|| String::from_utf16_lossy(&buffer[..size as usize]))
    }
}

/// Cửa sổ đang được chọn có thuộc app không: tiến trình này (khung, hộp Lưu, hộp thoại...) hoặc cửa sổ xem tệp của WebView2
/// (`msedgewebview2.exe`, mở từ khung chat). Dùng để biết cửa sổ vừa được chọn là cửa sổ phụ của app (khi khung đang ghim).
pub fn foreground_is_ours() -> bool {
    unsafe {
        let window = GetForegroundWindow();
        if window.0.is_null() {
            return false;
        }
        let root = GetAncestor(window, GA_ROOT);
        let mut pid = 0u32;
        GetWindowThreadProcessId(if root.0.is_null() { window } else { root }, Some(&mut pid));
        if pid == std::process::id() {
            return true;
        }
        process_name(pid).is_some_and(|name| name.to_ascii_lowercase().ends_with("\\msedgewebview2.exe"))
    }
}

pub fn foreground_root() -> HWND {
    unsafe {
        let window = GetForegroundWindow();
        let root = GetAncestor(window, GA_ROOT);
        if root.0.is_null() {
            window
        } else {
            root
        }
    }
}

/// Đang gọi: không cho máy tự ngủ (`SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`, như Zalo/Teams). Màn hình vẫn tắt theo cài
/// đặt của Windows; người dùng tự cho máy ngủ (gập máy, nút nguồn) vẫn được. Hết gọi thì trả về như thường. Gọi trên luồng giao diện (luồng sống suốt
/// đời app: cờ gắn với luồng gọi).
pub fn keep_awake(on: bool) {
    use windows::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED};
    let flags = if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS };
    unsafe {
        SetThreadExecutionState(flags);
    }
}

/// Luồng nền chờ Windows báo địa chỉ mạng đổi (`NotifyAddrChange`, có từ mọi bản Windows) → `UserEvent::NetworkChanged`.
pub fn watch_network(proxy: tao::event_loop::EventLoopProxy<super::UserEvent>) {
    std::thread::Builder::new()
        .name("assistant-network".into())
        .spawn(move || loop {
            // Gọi đồng bộ (không handle, không overlapped): chặn tới khi có thay đổi.
            let result = unsafe { windows::Win32::NetworkManagement::IpHelper::NotifyAddrChange(std::ptr::null_mut(), std::ptr::null()) };
            if result != 0 {
                return;
            }
            // Mạng vừa lên thường đổi nhiều lần liền: chờ ổn định một chút rồi báo.
            std::thread::sleep(std::time::Duration::from_secs(2));
            if proxy.send_event(super::UserEvent::NetworkChanged).is_err() {
                return;
            }
        })
        .ok();
}

/// Thư mục Desktop thật của người dùng (đúng cả khi OneDrive chuyển hướng Desktop).
pub fn desktop_dir() -> Option<PathBuf> {
    unsafe {
        let path = SHGetKnownFolderPath(&FOLDERID_Desktop, KF_FLAG_DEFAULT, None).ok()?;
        let text = path.to_string().ok();
        windows::Win32::System::Com::CoTaskMemFree(Some(path.0 as *const _));
        text.filter(|t| !t.is_empty()).map(PathBuf::from)
    }
}

/// Thư mục Ảnh (Pictures) của người dùng (đúng cả khi OneDrive chuyển hướng).
pub fn pictures_dir() -> Option<PathBuf> {
    use windows::Win32::UI::Shell::FOLDERID_Pictures;
    unsafe {
        let path = SHGetKnownFolderPath(&FOLDERID_Pictures, KF_FLAG_DEFAULT, None).ok()?;
        let text = path.to_string().ok();
        windows::Win32::System::Com::CoTaskMemFree(Some(path.0 as *const _));
        text.filter(|t| !t.is_empty() && std::path::Path::new(t).is_dir()).map(PathBuf::from)
    }
}

/// Windows có bật hiệu ứng ("Hiệu ứng hoạt hình", SPI_GETCLIENTAREAANIMATION) không. Không đọc được thì coi là bật.
pub fn animations_enabled() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{SystemParametersInfoW, SPI_GETCLIENTAREAANIMATION, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS};
    let mut enabled = BOOL(1);
    let ok = unsafe { SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, Some(&mut enabled as *mut BOOL as *mut _), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0)) };
    ok.is_err() || enabled.as_bool()
}

/// Đặt chỗ + cỡ ngoài của cửa sổ trong MỘT lần `SetWindowPos` (không đổi thứ tự trên dưới, không lấy focus). `SWP_NOCOPYBITS`: không chép
/// ảnh cũ của vùng khách sang chỗ mới (cửa sổ nới sang trái mà chép thì nội dung bên phải nhảy sang trái một khung hình rồi mới về).
pub fn set_window_rect(hwnd: HWND, rect: Rect) {
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOCOPYBITS, SWP_NOOWNERZORDER, SWP_NOZORDER};
    unsafe {
        let _ = SetWindowPos(hwnd, None, rect.x, rect.y, rect.w, rect.h, SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_NOACTIVATE | SWP_NOCOPYBITS);
    }
}

/// Đưa cửa sổ top-level `hwnd` lên TRƯỚC các cửa sổ thường khác và chọn nó: khôi phục nếu đang thu nhỏ (`SW_RESTORE`, giữ nguyên nếu phóng to),
/// `SetWindowPos(HWND_TOP)` rồi `SetForegroundWindow`. Việc gọi từ tiến trình đang là foreground (người dùng vừa bấm vào cửa sổ chính của app)
/// được Windows cho phép; nếu bị từ chối thì người gọi kiểm lại bằng `zorder::raise_step`.
pub fn bring_to_front(hwnd: HWND) {
    use windows::Win32::UI::WindowsAndMessaging::{IsIconic, SetForegroundWindow, SetWindowPos, ShowWindow, HWND_TOP, SWP_NOMOVE, SWP_NOSIZE, SW_RESTORE};
    if hwnd.0.is_null() {
        return;
    }
    unsafe {
        if erp_assistant::zorder::needs_restore(IsIconic(hwnd).as_bool()) {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        let _ = SetWindowPos(hwnd, Some(HWND_TOP), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
        let _ = SetForegroundWindow(hwnd);
    }
}

/// Cửa sổ có đang "luôn nằm trên" (WS_EX_TOPMOST) không.
pub fn is_topmost(hwnd: HWND) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowLongW, GWL_EXSTYLE, WS_EX_TOPMOST};
    unsafe { (GetWindowLongW(hwnd, GWL_EXSTYLE) as u32) & WS_EX_TOPMOST.0 != 0 }
}

/// Đưa `hwnd` lên tầng "luôn nằm trên" (không lấy focus, không đổi chỗ/cỡ). Dùng cho cửa sổ xem tệp/hộp Lưu của WebView2 khi khung (hoặc
/// cửa sổ riêng) đang ghim: nếu không, cửa sổ đó nằm dưới khung ghim và người dùng không thấy.
pub fn lift_topmost(hwnd: HWND) {
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE};
    if hwnd.0.is_null() || is_topmost(hwnd) {
        return;
    }
    unsafe {
        let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
    }
}

/// Trong các điểm (toạ độ màn hình, vật lý), bao nhiêu điểm có cửa sổ gốc ở trên cùng là `hwnd` (cả các cửa sổ con như WebView2 của nó).
/// Hệ điều hành trả cửa sổ trên cùng tại điểm (đã tính thứ tự chồng, cửa sổ khác che); biểu tượng nổi trong suốt từng điểm ảnh cũng tính là
/// cửa sổ khác nên các điểm lấy mẫu nằm xa mép (`winctl::sample_points`).
pub fn hits_at(hwnd: HWND, points: &[(i32, i32)]) -> usize {
    points
        .iter()
        .filter(|(x, y)| unsafe {
            let window = WindowFromPoint(POINT { x: *x, y: *y });
            if window.0.is_null() {
                return false;
            }
            let root = GetAncestor(window, GA_ROOT);
            (if root.0.is_null() { window } else { root }) == hwnd
        })
        .count()
}

/// Đăng ký AppUserModelID cho cả tiến trình: nút trên thanh tác vụ của khung và các cửa sổ riêng gộp thành MỘT nhóm, khớp với shortcut
/// Start Menu / ghim thanh tác vụ (cùng ID, cùng biểu tượng). Lỗi thì bỏ qua (Windows tự gộp theo tệp chạy).
pub fn set_app_id(id: &str) {
    use windows::core::HSTRING;
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
    let _ = unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(id)) };
}

/// Bo góc tròn của Windows 11 cho cửa sổ không viền. Windows 10 không có thuộc tính này: lỗi thì bỏ qua (góc vuông, vẫn có bóng).
pub fn round_corners(hwnd: HWND) {
    const DWMWA_WINDOW_CORNER_PREFERENCE: i32 = 33;
    const DWMWCP_ROUND: u32 = 2;
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWINDOWATTRIBUTE(DWMWA_WINDOW_CORNER_PREFERENCE),
            &DWMWCP_ROUND as *const u32 as *const _,
            std::mem::size_of::<u32>() as u32,
        );
    }
}

/// Phiên bản Windows đọc từ registry (không bị "nói dối" như `GetVersionEx` khi thiếu manifest).
pub fn windows_version() -> WindowsVersion {
    let key = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion").ok();
    let read_u32 = |name: &str| key.as_ref().and_then(|k| k.get_value::<u32, _>(name).ok());
    let read_str = |name: &str| key.as_ref().and_then(|k| k.get_value::<String, _>(name).ok());
    let (major, minor) = match (read_u32("CurrentMajorVersionNumber"), read_u32("CurrentMinorVersionNumber")) {
        (Some(major), Some(minor)) => (major, minor),
        // Windows 7/8/8.1 không có hai giá trị trên: đọc "6.1", "6.3"...
        _ => {
            let text = read_str("CurrentVersion").unwrap_or_default();
            let mut parts = text.split('.').map(|p| p.parse::<u32>().unwrap_or(0));
            (parts.next().unwrap_or(0), parts.next().unwrap_or(0))
        }
    };
    WindowsVersion {
        major,
        minor,
        build: read_str("CurrentBuildNumber").and_then(|b| b.trim().parse().ok()).unwrap_or(0),
        ubr: read_u32("UBR").unwrap_or(0),
        display: read_str("DisplayVersion").or_else(|| read_str("ReleaseId")).unwrap_or_default(),
        server: read_str("InstallationType").is_some_and(|t| t.eq_ignore_ascii_case("server")),
    }
}
