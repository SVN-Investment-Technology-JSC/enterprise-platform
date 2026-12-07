//! Thứ tự chồng cửa sổ của trợ lý (`docs/desktop-assistant.md` mục "Thứ tự chồng"): MỌI cửa sổ lớn (khung, cửa sổ tách, cửa sổ họp, cửa sổ công
//! việc) là cửa sổ top-level ĐỘC LẬP, không cửa sổ nào sở hữu/phụ thuộc cửa sổ khác, không cái nào cố định trên hay dưới (trừ khi người dùng bật
//! "Luôn nằm trên" cho đúng cửa sổ đó): BẤM VÀO CỬA SỔ NÀO thì cửa sổ đó nổi lên và nhận focus, như Windows Explorer. Ngoại lệ chủ ý: biểu tượng nổi
//! và menu chuột phải. Thuần để kiểm thử được; phần gọi Windows ở `platform/winsys.rs` (`bring_to_front`).
//!
//! Khi app tự đưa một cửa sổ lên (bấm tab của khu đã tách, bấm lại công việc đã mở cửa sổ riêng, toast...), Windows có thể từ chối đổi cửa sổ
//! foreground hoặc cửa sổ đang được bấm (khung chính, WebView2 vừa nhận chuột) giành lại ngay sau đó: nên app đưa lên rồi KIỂM LẠI vài lần
//! (`raise_step`) cho tới khi cửa sổ đích thật sự là cửa sổ foreground.

/// Khoảng chờ giữa hai lần kiểm tra/đưa lại (ms).
pub const RETRY_MS: u64 = 90;
/// Số lần đưa lại tối đa sau lần đầu.
pub const MAX_RETRIES: u8 = 3;

/// Việc cần làm sau mỗi lần kiểm tra.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Raise {
    /// Cửa sổ đích đã là cửa sổ foreground: xong.
    Done,
    /// Chưa: đưa lên lần nữa rồi kiểm lại sau `RETRY_MS`.
    Retry,
    /// Quá số lần: thôi (không tranh foreground mãi với ứng dụng khác của người dùng).
    GiveUp,
}

/// `foreground`: cửa sổ gốc đang được chọn (None nếu không có/không đọc được); `target`: cửa sổ cần ở trên; `attempts`: số lần đã đưa lại.
pub fn raise_step(foreground: Option<isize>, target: isize, attempts: u8) -> Raise {
    if foreground == Some(target) {
        Raise::Done
    } else if attempts >= MAX_RETRIES {
        Raise::GiveUp
    } else {
        Raise::Retry
    }
}

/// Cửa sổ nào phải nổi lên khi người dùng chọn tab `tab` ở cửa sổ chính.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TabFront {
    /// Khu đó đã tách và cửa sổ riêng đang có: đưa cửa sổ riêng lên (bỏ thu nhỏ, lấy focus); KHÔNG đổi tab của khung.
    Pane,
    /// Còn trong khung: đổi tab của khung như thường.
    Main,
}

pub fn tab_front(detached: bool, pane_exists: bool) -> TabFront {
    if detached && pane_exists {
        TabFront::Pane
    } else {
        TabFront::Main
    }
}

/// Điều gì vừa xảy ra với một cửa sổ hoặc với trợ lý, để quyết định có đóng các cửa sổ độc lập khác không.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseEvent {
    /// Người dùng đóng (X, Alt+F4) hoặc ẩn vào khay KHUNG CHÍNH.
    MainClosed,
    /// Người dùng đóng một cửa sổ tách / cửa sổ công việc / cửa sổ thông báo / cửa sổ họp.
    ChildClosed,
    /// Thoát hẳn trợ lý (menu khay Thoát, gỡ cài đặt, cập nhật xong).
    Quit,
    /// Đăng xuất: gỡ liên kết hoặc chuyển sang tài khoản khác.
    Unlink,
}

/// Cửa sổ độc lập (không owned) nào đóng theo: ĐÓNG cửa sổ nào thì CHỈ cửa sổ đó đóng. Chỉ thoát hẳn trợ lý hoặc đăng xuất mới đóng tất cả.
pub fn closes_other_windows(event: CloseEvent) -> bool {
    matches!(event, CloseEvent::Quit | CloseEvent::Unlink)
}

/// Cửa sổ có phải ở trạng thái cần "khôi phục" trước khi đưa lên (đang thu nhỏ xuống thanh tác vụ) không; phóng to thì giữ nguyên.
pub fn needs_restore(minimized: bool) -> bool {
    minimized
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dua_len_cho_toi_khi_dich_la_cua_so_foreground() {
        assert_eq!(raise_step(Some(7), 7, 0), Raise::Done);
        assert_eq!(raise_step(Some(1), 7, 0), Raise::Retry, "cửa sổ chính giành lại focus: đưa lên lần nữa");
        assert_eq!(raise_step(None, 7, 1), Raise::Retry);
        assert_eq!(raise_step(Some(1), 7, MAX_RETRIES), Raise::GiveUp, "không tranh foreground mãi");
        assert_eq!(raise_step(Some(7), 7, MAX_RETRIES), Raise::Done, "đã lên rồi thì xong dù là lần cuối");
    }

    #[test]
    fn bam_tab_cua_khu_da_tach_thi_dua_cua_so_rieng_len() {
        assert_eq!(tab_front(true, true), TabFront::Pane);
        assert_eq!(tab_front(true, false), TabFront::Main, "khu tách nhưng cửa sổ chưa/không tạo được: dùng khung");
        assert_eq!(tab_front(false, true), TabFront::Main);
        assert_eq!(tab_front(false, false), TabFront::Main);
    }

    #[test]
    fn dong_cua_so_nao_chi_cua_so_do_dong() {
        assert!(!closes_other_windows(CloseEvent::MainClosed), "đóng/ẩn khung chính không đóng cửa sổ công việc, thông báo, tách, họp");
        assert!(!closes_other_windows(CloseEvent::ChildClosed), "đóng cửa sổ con không ảnh hưởng khung chính hay cửa sổ khác");
        assert!(closes_other_windows(CloseEvent::Quit));
        assert!(closes_other_windows(CloseEvent::Unlink));
    }

    #[test]
    fn chi_cua_so_thu_nho_moi_can_khoi_phuc() {
        assert!(needs_restore(true));
        assert!(!needs_restore(false), "phóng to/thường: giữ nguyên trạng thái");
    }
}
