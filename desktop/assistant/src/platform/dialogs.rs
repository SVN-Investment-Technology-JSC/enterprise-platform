//! Hộp thoại Windows: hỏi xác nhận, báo lỗi, chọn nơi lưu tệp tải về (mặc định thư mục Downloads).

use std::path::{Path, PathBuf};

use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
use windows::Win32::UI::Shell::{FileSaveDialog, IFileSaveDialog, IShellItem, SHCreateItemFromParsingName, FOS_OVERWRITEPROMPT, FOS_STRICTFILETYPES, SIGDN_FILESYSPATH};
use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, IDYES, MB_ICONERROR, MB_ICONINFORMATION, MB_ICONQUESTION, MB_OK, MB_SETFOREGROUND, MB_TOPMOST, MB_YESNO};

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

/// Hộp "Lưu thành" của Windows. `suggested`: đường dẫn WebView2 đề xuất (thư mục Downloads + tên tệp từ máy chủ).
/// Trả đường dẫn người dùng chọn, hoặc `None` nếu bấm Huỷ (huỷ tải).
pub fn save_as(owner: Option<HWND>, suggested: &Path) -> Option<PathBuf> {
    save_as_titled(owner, suggested, "Lưu tệp tải về")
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
        dialog.Show(owner).ok()?;
        let item = dialog.GetResult().ok()?;
        let path = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let text = PCWSTR(path.0).to_string().ok();
        CoTaskMemFree(Some(path.0 as *const _));
        text.filter(|t| !t.is_empty()).map(PathBuf::from)
    }
}
