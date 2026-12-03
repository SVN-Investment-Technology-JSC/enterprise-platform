//! Lối tắt Start Menu có AppUserModelID (để thông báo Windows hiện đúng tên "SVN ERP" và bấm vào hoạt động) bằng COM.

use std::path::Path;

use windows::core::{Interface, HSTRING, PWSTR};
use windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ID;
use windows::Win32::System::Com::StructuredStorage::{PropVariantClear, PROPVARIANT};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemAlloc, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
use windows::Win32::System::Variant::VT_LPWSTR;
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

/// `PROPVARIANT` kiểu chuỗi rộng (VT_LPWSTR), cấp phát bằng bộ nhớ COM để `PropVariantClear` giải phóng đúng.
unsafe fn string_variant(text: &str) -> windows::core::Result<PROPVARIANT> {
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let memory = CoTaskMemAlloc(wide.len() * 2) as *mut u16;
    if memory.is_null() {
        return Err(windows::core::Error::from(windows::Win32::Foundation::E_OUTOFMEMORY));
    }
    std::ptr::copy_nonoverlapping(wide.as_ptr(), memory, wide.len());
    let mut value = PROPVARIANT::default();
    let inner = &mut *value.Anonymous.Anonymous;
    inner.vt = VT_LPWSTR;
    inner.Anonymous.pwszVal = PWSTR(memory);
    Ok(value)
}

/// Tạo (hoặc ghi đè) lối tắt `lnk` trỏ tới `target`, gắn AppUserModelID `aumid`, biểu tượng `icon` (tệp .ico; không có thì lấy của `target`).
pub fn create(lnk: &Path, target: &Path, aumid: &str, description: &str, icon: Option<&Path>) -> windows::core::Result<()> {
    if let Some(dir) = lnk.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let result = (|| -> windows::core::Result<()> {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(&HSTRING::from(target.as_os_str()))?;
            if let Some(dir) = target.parent() {
                link.SetWorkingDirectory(&HSTRING::from(dir.as_os_str()))?;
            }
            link.SetDescription(&HSTRING::from(description))?;
            link.SetIconLocation(&HSTRING::from(icon.filter(|p| p.is_file()).unwrap_or(target).as_os_str()), 0)?;
            let store: IPropertyStore = link.cast()?;
            let mut value = string_variant(aumid)?;
            let set = store.SetValue(&PKEY_AppUserModel_ID, &value);
            let _ = PropVariantClear(&mut value);
            set?;
            store.Commit()?;
            let file: IPersistFile = link.cast()?;
            file.Save(&HSTRING::from(lnk.as_os_str()), true)
        })();
        CoUninitialize();
        result
    }
}
