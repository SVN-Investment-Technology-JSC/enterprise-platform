//! Hộp thoại Windows: hỏi xác nhận, báo lỗi, chọn nơi lưu tệp tải về (mặc định thư mục Downloads).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
use windows::Win32::Foundation::{LPARAM, TRUE};
use windows::Win32::UI::Shell::{
    FileSaveDialog, IFileSaveDialog, IShellItem, SHCreateItemFromParsingName, SHGetKnownFolderPath, FOLDERID_Downloads, FOS_OVERWRITEPROMPT, FOS_STRICTFILETYPES, KNOWN_FOLDER_FLAG,
    SIGDN_FILESYSPATH,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible, MessageBoxW, SetForegroundWindow, SetWindowPos, HWND_TOPMOST, IDYES, MB_ICONERROR,
    MB_ICONINFORMATION, MB_ICONQUESTION, MB_OK, MB_SETFOREGROUND, MB_TOPMOST, MB_YESNO, SWP_NOMOVE, SWP_NOSIZE,
};

/// Hỏi Có/Không. `true` nếu người dùng chọn Có.
pub fn confirm(owner: Option<HWND>, text: &str) -> bool {
    unsafe { MessageBoxW(owner, &HSTRING::from(text), &HSTRING::from("SVN ERP"), MB_YESNO | MB_ICONQUESTION | MB_SETFOREGROUND | MB_TOPMOST) == IDYES }
}

pub fn error(owner: Option<HWND>, text: &str) {
    unsafe {
        MessageBoxW(owner, &HSTRING::from(text), &HSTRING::from("SVN ERP"), MB_OK | MB_ICONERROR | MB_SETFOREGROUND | MB_TOPMOST);
    }
}

pub fn info(owner: Option<HWND>, text: &str) {
    unsafe {
        MessageBoxW(owner, &HSTRING::from(text), &HSTRING::from("SVN ERP"), MB_OK | MB_ICONINFORMATION | MB_SETFOREGROUND | MB_TOPMOST);
    }
}

/// Tiêu đề hộp "Lưu thành" của lượt tải tệp từ trang web.
pub const DOWNLOAD_TITLE: &str = "Lưu tệp tải về";

/// Thư mục Downloads của người dùng (`FOLDERID_Downloads`, đúng cả khi người dùng đã dời thư mục này sang ổ khác).
pub fn downloads_dir() -> Option<PathBuf> {
    unsafe {
        let path = SHGetKnownFolderPath(&FOLDERID_Downloads, KNOWN_FOLDER_FLAG(0), None).ok()?;
        let text = PCWSTR(path.0).to_string().ok();
        CoTaskMemFree(Some(path.0 as *const _));
        text.filter(|t| !t.is_empty()).map(PathBuf::from)
    }
}

/// Hộp "Lưu thành" của Windows cho lượt tải: mở ở `folder`, điền sẵn tên `name`.
/// Trả đường dẫn người dùng chọn, hoặc `None` nếu bấm Huỷ (huỷ tải).
pub fn save_as(owner: Option<HWND>, folder: &Path, name: &str) -> Option<PathBuf> {
    save_as_titled(owner, &folder.join(name), DOWNLOAD_TITLE)
}

/// Như `save_as` nhưng tự đặt tiêu đề hộp (ví dụ "Lưu ảnh cắt màn hình").
pub fn save_as_titled(owner: Option<HWND>, suggested: &Path, title: &str) -> Option<PathBuf> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let dialog: IFileSaveDialog = CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        if let Ok(options) = dialog.GetOptions() {
            let _ = dialog.SetOptions(options | FOS_OVERWRITEPROMPT | FOS_STRICTFILETYPES);
        }
        if let Some(name) = suggested.file_name() {
            let _ = dialog.SetFileName(&HSTRING::from(name));
        }
        if let Some(dir) = suggested.parent().filter(|d| d.is_dir()) {
            if let Ok(folder) = SHCreateItemFromParsingName::<_, _, IShellItem>(&HSTRING::from(dir.as_os_str()), None) {
                let _ = dialog.SetFolder(&folder);
            }
        }
        let _ = dialog.SetTitle(&HSTRING::from(title));
        // Khung trợ lý / cửa sổ ghim / biểu tượng nổi nằm ở tầng "luôn nằm trên": hộp Lưu phải nổi lên trên cùng, không thì người dùng
        // không thấy hộp và tưởng tệp "đang tải" mà không hỏi lưu ở đâu.
        let lifted = lift_when_shown(title);
        let shown = dialog.Show(owner);
        lifted.store(true, Ordering::Relaxed);
        shown.ok()?;
        let item = dialog.GetResult().ok()?;
        let path = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let text = PCWSTR(path.0).to_string().ok();
        CoTaskMemFree(Some(path.0 as *const _));
        text.filter(|t| !t.is_empty()).map(PathBuf::from)
    }
}

/// Đợi hộp thoại tiêu đề `title` của chính app hiện ra (tối đa ~5 giây) rồi đưa nó lên tầng trên cùng và lấy focus. Trả cờ để báo dừng
/// khi hộp đã đóng.
fn lift_when_shown(title: &str) -> Arc<AtomicBool> {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    let title: Vec<u16> = title.encode_utf16().collect();
    std::thread::spawn(move || {
        for _ in 0..100 {
            if flag.load(Ordering::Relaxed) {
                return;
            }
            if let Some(found) = find_dialog(&title) {
                unsafe {
                    let _ = SetWindowPos(found, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
                    let _ = SetForegroundWindow(found);
                }
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    });
    stop
}

struct DialogSearch<'a> {
    pid: u32,
    title: &'a [u16],
    found: Option<HWND>,
}

/// Cửa sổ hộp thoại (`#32770`) đang hiện của chính tiến trình này, đúng tiêu đề.
fn find_dialog(title: &[u16]) -> Option<HWND> {
    unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> windows::core::BOOL {
        let search = unsafe { &mut *(lparam.0 as *mut DialogSearch) };
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        if pid != search.pid || !unsafe { IsWindowVisible(hwnd) }.as_bool() {
            return TRUE;
        }
        let mut class = [0u16; 16];
        let len = unsafe { GetClassNameW(hwnd, &mut class) } as usize;
        if class[..len] != *"#32770".encode_utf16().collect::<Vec<u16>>() {
            return TRUE;
        }
        let mut text = [0u16; 128];
        let len = unsafe { GetWindowTextW(hwnd, &mut text) } as usize;
        if text[..len] == *search.title {
            search.found = Some(hwnd);
            return windows::core::BOOL(0);
        }
        TRUE
    }
    let mut search = DialogSearch { pid: std::process::id(), title, found: None };
    unsafe {
        let _ = EnumWindows(Some(visit), LPARAM(&mut search as *mut DialogSearch as isize));
    }
    search.found
}
