//! Cửa sổ công việc riêng của trợ lý (`docs/desktop-assistant.md` mục 5k): bấm "Xem chi tiết công việc" ở trang chat thì MỖI công việc mở
//! trong MỘT cửa sổ Windows thường của chính nó (như cửa sổ họp); khung chat KHÔNG đổi cỡ. Thuần (không phụ thuộc hệ điều hành)
//! để kiểm thử được: nhận diện id, mở mới / đưa lên / thay cửa sổ cũ nhất khi quá giới hạn, xếp chồng so le, tin báo trạng thái cho trang chat.
//! Phần cửa sổ nằm ở `platform/workwin.rs` + `platform/tray_work.rs`.
//!
//! `work_item_id` là dữ liệu từ trang chat (KHÔNG tin cậy): chỉ nhận đúng dạng `chat::valid_thread_id`; địa chỉ trang luôn do app dựng từ gốc
//! ERP đã cấu hình (`url`), trang không chọn được địa chỉ.

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::chat::{detail_path, origin_of, valid_thread_id, DETAIL_PREFIX};
use crate::model::link_url;
use crate::route;
use crate::geometry::{scaled, Rect};

/// Số cửa sổ công việc tối đa cùng lúc. Mở thêm thì đóng cửa sổ dùng lâu nhất (xem `plan_open`).
pub const MAX_WINDOWS: usize = 12;
/// Mỗi cửa sổ công việc mới mở dịch so với cửa sổ trước chừng này (điểm ảnh logic), để không chồng khít.
pub const CASCADE_LOGICAL: f64 = 32.0;
/// Sau khi đóng, giữ cửa sổ ẩn (trang về trống) chừng này ms rồi mới huỷ hẳn: để trang kịp `pagehide`, đóng kết nối realtime êm.
pub const LINGER_MS: u64 = 1500;

/// Id công việc hợp lệ (cùng luật với tin `work-detail`).
pub fn valid_id(id: &str) -> bool {
    valid_thread_id(id)
}

/// Địa chỉ đầy đủ của trang chi tiết công việc `id` trên gốc ERP `base` (`…/modules/workspace/desktop/cong-viec/<id>?embed=1`).
pub fn url(base: &str, id: &str) -> Option<String> {
    let origin = origin_of(base)?;
    valid_id(id).then(|| format!("{origin}{}", detail_path(id)))
}

/// Id công việc của một đường dẫn trang chi tiết công việc (`DETAIL_PREFIX<id>?embed=1`, đã mã hoá %); đường dẫn khác thì `None`.
pub fn work_id_of_path(path: &str) -> Option<String> {
    let rest = path.strip_prefix(DETAIL_PREFIX)?;
    let raw = rest.split(['?', '#', '/']).next()?;
    let decoded = crate::chat::percent_decode(raw)?;
    valid_id(&decoded).then_some(decoded)
}

/// Địa chỉ đầy đủ của một TRANG xử lý (đường dẫn đã định tuyến từ thông báo, `route::NoticeRoute::Page`) trên gốc ERP. Đường dẫn phải là tương
/// đối, một dấu `/` đầu, hợp lệ (`model::valid_link`: không `//`, không `\`, không ký tự điều khiển, dài ≤ 300).
pub fn page_url(base: &str, path: &str) -> Option<String> {
    link_url(base, path)
}

/// Tiêu đề cửa sổ cho một trang: (tên chính, tên phụ). Chi tiết công việc: "Công việc"; trang xử lý hồ sơ/phân hệ: loại của thông báo (Quy trình,
/// Nhân sự, Công văn...) kèm "Thông báo".
pub fn titles(path: &str) -> (&'static str, &'static str) {
    if path == MEETINGS_PAGE {
        return ("Họp", "Họp bằng link");
    }
    if is_documents_page(path) {
        return ("Tài liệu", "Hồ sơ & Tài liệu");
    }
    if let Some(titles) = tool_page_titles(path) {
        return titles;
    }
    if let Some(tab) = crate::chat::module_tab_of_page(path) {
        return match tab {
            crate::panel::Tab::Projects => ("Dự án", "Dự án & Công việc"),
            crate::panel::Tab::Procedures => ("Quy trình", "Hồ sơ & Quy trình"),
            crate::panel::Tab::Correspondence => ("Văn thư", "Công văn đến & đi"),
            crate::panel::Tab::Requests => ("HRM", "Nhân sự & Công"),
            _ => ("Mạng nội bộ", "Bảng tin & Nhóm"),
        };
    }
    if work_id_of_path(path).is_some() {
        return ("Công việc", "Chi tiết công việc");
    }
    if is_project_page(path) {
        return ("Dự án", "Trang dự án");
    }
    (route::kind_of(&route::browser_link(path)).1, "Thông báo")
}

/// Tiêu đề cửa sổ riêng của khu Lịch / trang Đơn từ cũ (kéo icon ra khỏi thanh điều hướng) và trang Công văn: khoá cửa sổ chính là đường dẫn trang nhúng (`chat::CALENDAR_PAGE`...).
fn tool_page_titles(path: &str) -> Option<(&'static str, &'static str)> {
    if !crate::chat::is_tool_page(path) {
        return None;
    }
    let bare = path.split(['?', '#']).next().unwrap_or(path).to_ascii_lowercase();
    let starts = |page: &str| bare.starts_with(page.split('?').next().unwrap_or(page));
    Some(if starts(crate::chat::CALENDAR_PAGE) {
        ("Lịch", "Lịch biểu")
    } else if starts(crate::chat::REQUESTS_PAGE) {
        ("Đơn từ", "Đơn từ của tôi")
    } else if starts(crate::chat::NOTICE_PREFS_PAGE) {
        ("Thông báo", "Tùy chọn nhận thông báo")
    } else {
        ("Công văn", "Công văn đi và đến")
    })
}

/// Trang Hồ sơ & Tài liệu (Tài liệu công ty, Kho NAS) mở ở cửa sổ riêng bằng mục "Tài liệu" của thanh điều hướng. Khoá cửa sổ cố định nên bấm lại là
/// đưa cửa sổ đang mở lên, không mở trùng. Trang tự chọn Kho NAS khi có (không `#`), quyền xem/ghi do máy chủ kiểm theo tài khoản như web.
pub const DOCUMENTS_PAGE: &str = "/modules/shared?desktop=1";

/// Địa chỉ "trang nền" mà cửa sổ Tài liệu nạp: một địa chỉ cùng gốc ERP (để script `ui/explorer.js` có phiên đăng nhập và gọi API như web) mà
/// CHÍNH APP trả lời bằng `STUB_PAGE_HTML` (chặn yêu cầu ở WebView2, xem `is_stub_page`), nên máy chủ không bao giờ được hỏi và không cần
/// trang web mới (không deploy). Khoá cửa sổ vẫn là `DOCUMENTS_PAGE`.
pub const EXPLORER_PAGE: &str = "/api/auth/v1/me?assistant=explorer";

/// Khoá cửa sổ Họp (tạo cuộc họp + danh sách; bấm "Vào họp" thì mở cửa sổ họp riêng). Khoá cố định nên bấm lại là đưa cửa sổ đang mở lên.
pub const MEETINGS_PAGE: &str = "/dashboard?desktop=1&meetings=1";

/// Địa chỉ trang nền cửa sổ Họp nạp (cùng gốc ERP, app tự trả lời như `EXPLORER_PAGE`; script `ui/meetings.js` thay bằng giao diện Họp).
pub const MEETINGS_STUB: &str = "/api/auth/v1/me?assistant=meetings";

/// Trang nền do app cấp: HTML rỗng, không script. Trước đây trang nền là phản hồi JSON của máy chủ nên trình xem JSON của Edge/WebView2 (có số dòng)
/// vẽ lại đè lên giao diện sau khi script chạy; nay trang luôn là HTML, bất kể máy chủ đã deploy bản nào.
pub const STUB_PAGE_HTML: &str = "<!doctype html><html lang=\"vi\"><head><meta charset=\"utf-8\"><title>SVN ERP</title></head><body></body></html>";

/// Tiêu đề phản hồi của trang nền (WebView2 nhận một chuỗi, mỗi dòng một tiêu đề).
pub const STUB_PAGE_HEADERS: &str = "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store";

/// `url` (tuyệt đối, như WebView2 báo trong `WebResourceRequested`) có đúng là trang nền Tài liệu/Họp của gốc ERP `base` không. Chỉ khớp ĐÚNG
/// hai địa chỉ (không thêm tham số khác); cuộc gọi `/api/auth/v1/me` thường của script (không có `assistant=`) vẫn đi tới máy chủ.
pub fn is_stub_page(base: &str, url: &str) -> bool {
    if origin_of(url).is_none() {
        return false;
    }
    route::relative_to(base, url).is_some_and(|path| path == EXPLORER_PAGE || path == MEETINGS_STUB)
}

/// Mẫu địa chỉ để đăng ký bộ lọc `WebResourceRequested` (chỉ trang nền, chỉ gốc ERP). Dấu `?` trong mẫu của WebView2 là ký tự đại diện một ký tự nên
/// vẫn khớp đúng dấu `?` thật; `is_stub_page` kiểm lại lần nữa trong xử lý.
pub fn stub_filters(base: &str) -> Vec<String> {
    let Some(origin) = origin_of(base) else { return Vec::new() };
    [EXPLORER_PAGE, MEETINGS_STUB].iter().map(|path| format!("{origin}{path}")).collect()
}

/// Đường dẫn mà cửa sổ khoá `key` nạp: Tài liệu nạp `EXPLORER_PAGE`, Họp nạp `MEETINGS_STUB`, còn lại đúng khoá.
pub fn load_path(key: &str) -> &str {
    if key == MEETINGS_PAGE {
        MEETINGS_STUB
    } else if is_documents_page(key) {
        EXPLORER_PAGE
    } else {
        key
    }
}

pub fn is_documents_page(path: &str) -> bool {
    let before = path.split('#').next().unwrap_or("");
    before.split('?').next().unwrap_or("").trim_end_matches('/') == "/modules/shared"
}

/// Trang dự án thật của web (`/modules/workspace?project=<id>#projects/project/<id>`): chuyển tiếp từ chi tiết công việc (`open-in-window`).
pub fn is_project_page(path: &str) -> bool {
    let (before, hash) = path.split_once('#').unwrap_or((path, ""));
    let bare = before.split('?').next().unwrap_or("").trim_end_matches('/');
    bare == "/modules/workspace" && hash.starts_with("projects/project/")
}

/// Số trang tối đa nhớ để "Quay lại" trong MỘT cửa sổ chi tiết (cũ nhất bị bỏ).
pub const MAX_HISTORY: usize = 10;

/// Địa chỉ trang mà tin `open-in-window` xin nạp ngay trong cửa sổ chi tiết: CHỈ đường dẫn tương đối `/modules/...` nhúng được cùng gốc ERP
/// (`route::embed_path`, thêm `desktop=1`), không phải địa chỉ tuyệt đối/`//`/trang chi tiết công việc (đường đó có tin `work-detail`). Trả về
/// đường dẫn đã chuẩn hoá (để dựng địa chỉ đầy đủ bằng `page_url`); sai thì `None`: trang KHÔNG chọn được gốc hay địa chỉ lạ.
pub fn in_window_page(link: &str) -> Option<String> {
    let link = link.trim();
    if !link.starts_with('/') || link.starts_with("//") {
        return None;
    }
    let path = route::embed_path(link)?;
    (path.starts_with("/modules/") && !path.starts_with(DETAIL_PREFIX)).then_some(path)
}

/// Các trang đã xem trong MỘT cửa sổ chi tiết: trang hiện tại và ngăn xếp nhỏ để quay lại (tối đa `MAX_HISTORY`). Trang đầu tiên (khoá của cửa sổ: chi
/// tiết công việc hoặc trang xử lý) là đích cuối của "Quay lại".
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageHistory {
    current: String,
    back: Vec<String>,
}

impl PageHistory {
    pub fn new(first: &str) -> PageHistory {
        PageHistory { current: first.to_owned(), back: Vec::new() }
    }

    pub fn current(&self) -> &str {
        &self.current
    }

    pub fn can_back(&self) -> bool {
        !self.back.is_empty()
    }

    /// Trang sẽ về khi bấm "Quay lại".
    pub fn peek_back(&self) -> Option<&str> {
        self.back.last().map(String::as_str)
    }

    /// Chuyển tiếp sang `path` (nhớ trang hiện tại để quay lại). Đã đang ở đúng trang đó thì không làm gì và trả `false`.
    pub fn go(&mut self, path: &str) -> bool {
        if self.current == path {
            return false;
        }
        let previous = std::mem::replace(&mut self.current, path.to_owned());
        self.back.push(previous);
        if self.back.len() > MAX_HISTORY {
            self.back.remove(0);
        }
        true
    }

    /// Quay lại trang trước; trả trang mới hiện tại, `None` nếu không còn trang để quay lại.
    pub fn back(&mut self) -> Option<&str> {
        self.current = self.back.pop()?;
        Some(&self.current)
    }
}

/// Việc cần làm khi có yêu cầu mở cửa sổ công việc `requested`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenPlan {
    /// Đã có cửa sổ của công việc này (vị trí trong danh sách): đưa lên trước, không mở trùng.
    Raise(usize),
    /// Tạo cửa sổ mới; `evict` là vị trí cửa sổ cũ nhất phải đóng trước vì đã đủ `MAX_WINDOWS`.
    Create { evict: Option<usize> },
}

/// `open` là KHOÁ các cửa sổ đang mở (đường dẫn trang: chi tiết công việc từ chat, hoặc trang xử lý từ thông báo), theo thứ tự DÙNG LÂU NHẤT
/// trước (cửa sổ vừa mở/đưa lên nằm cuối). Mỗi khoá một cửa sổ (bấm lại cùng bản ghi thì đưa lên, không mở trùng); đủ giới hạn thì đóng cửa sổ ở
/// đầu danh sách.
pub fn plan_open(open: &[String], requested: &str) -> OpenPlan {
    match open.iter().position(|id| id == requested) {
        Some(index) => OpenPlan::Raise(index),
        None => OpenPlan::Create { evict: (open.len() >= MAX_WINDOWS).then_some(0) },
    }
}

/// Chỗ của cửa sổ thứ `index` (0, 1, 2…) trong số cửa sổ công việc đang mở: dịch xuống-phải `CASCADE_LOGICAL` mỗi bậc (quay vòng sau
/// `MAX_WINDOWS`), rồi kẹp vào vùng làm việc `work` (cỡ giữ nguyên).
pub fn cascade(base: Rect, index: usize, scale: f64, work: Rect) -> Rect {
    let step = scaled(CASCADE_LOGICAL, scale) * (index % MAX_WINDOWS) as i32;
    work.clamp(Rect::new(base.x + step, base.y + step, base.w, base.h))
}

/// Ngược lại của `cascade`: chỗ "gốc" của một cửa sổ đang ở bậc `index` (bỏ phần dịch xếp chồng) để nhớ, nhờ vậy cửa sổ mở thứ hai, thứ ba
/// không làm chỗ đã nhớ trôi dần xuống-phải mỗi lần mở.
pub fn uncascade(rect: Rect, index: usize, scale: f64) -> Rect {
    let step = scaled(CASCADE_LOGICAL, scale) * (index % MAX_WINDOWS) as i32;
    Rect::new(rect.x - step, rect.y - step, rect.w, rect.h)
}

/// App → trang chat: những công việc đang có cửa sổ riêng (đầy đủ, không phải thay đổi) để biểu tượng ở dòng cuộc chat công việc sáng/tắt đúng.
/// Gửi mỗi khi tập này đổi và khi trang chat báo `ready`. Chỉ id hợp lệ.
pub fn windows_message(ids: &[String]) -> String {
    let ids: Vec<&String> = ids.iter().filter(|id| valid_id(id)).collect();
    json!({ "type": "work-windows", "workItemIds": ids }).to_string()
}

/// Cài đặt: khi người dùng bấm chọn một tab ở thanh điều hướng của khung chính (Thông báo / Chat nội bộ / Công việc / Trợ lý AI) thì các cửa sổ
/// chi tiết (công việc, trang xử lý mở từ thông báo) đang mở được giữ nguyên hay tự thu nhỏ xuống thanh tác vụ. Mặc định TỰ THU NHỎ (cả tệp
/// `settings.json` cũ chưa có trường này), vì người dùng bấm sang tab khác thường là để làm việc khác; muốn giữ thì đổi trong Cài đặt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OnTabSwitch {
    Keep,
    #[default]
    Minimize,
}

impl OnTabSwitch {
    /// Từ giá trị giao diện gửi lên (`"keep"` / `"minimize"`); giá trị lạ thì `None` (app bỏ lệnh).
    pub fn parse(value: &str) -> Option<OnTabSwitch> {
        match value {
            "keep" => Some(OnTabSwitch::Keep),
            "minimize" => Some(OnTabSwitch::Minimize),
            _ => None,
        }
    }
}

/// Một cửa sổ chi tiết đang mở, nhìn từ quyết định thu nhỏ.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DetailState {
    /// Vị trí trong danh sách cửa sổ của app (để trả về).
    pub index: usize,
    /// Cửa sổ đang hiện (không phải đang chờ huỷ).
    pub visible: bool,
    /// Đã thu nhỏ sẵn.
    pub minimized: bool,
    /// Đang "Luôn nằm trên" (ghim): người dùng chủ ý giữ nó trước mặt nên KHÔNG tự thu.
    pub pinned: bool,
}

/// Cửa sổ chi tiết nào cần thu nhỏ khi người dùng bấm một tab của khung: chỉ khi cài đặt là `Minimize`; bỏ qua cửa sổ đã thu nhỏ, đang ẩn và cửa sổ
/// ghim. Trả về `index` các cửa sổ cần thu.
pub fn windows_to_minimize(setting: OnTabSwitch, windows: &[DetailState]) -> Vec<usize> {
    if setting != OnTabSwitch::Minimize {
        return Vec::new();
    }
    windows.iter().filter(|w| w.visible && !w.minimized && !w.pinned).map(|w| w.index).collect()
}

/// Dòng nhật ký có công việc, ví dụ `công việc WI-1: mở cửa sổ`.
pub fn log_line(what: &str, id: &str) -> String {
    format!("công việc {}: {what}", id.chars().filter(|c| !c.is_control()).take(40).collect::<String>())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    fn detail(index: usize, visible: bool, minimized: bool, pinned: bool) -> DetailState {
        DetailState { index, visible, minimized, pinned }
    }

    #[test]
    fn bam_tab_thu_nho_cua_so_chi_tiet_theo_cai_dat() {
        let windows = [detail(0, true, false, false), detail(1, true, false, true), detail(2, true, true, false), detail(3, false, false, false), detail(4, true, false, false)];
        // Giữ nguyên (người dùng chọn): không đụng cửa sổ nào.
        assert!(windows_to_minimize(OnTabSwitch::Keep, &windows).is_empty());
        // Tự thu nhỏ (mặc định): bỏ qua cửa sổ ghim, đã thu nhỏ và đang ẩn.
        assert_eq!(windows_to_minimize(OnTabSwitch::Minimize, &windows), vec![0, 4]);
        assert!(windows_to_minimize(OnTabSwitch::Minimize, &[]).is_empty());
    }

    #[test]
    fn cai_dat_thu_nho_mac_dinh_tu_thu_nho_va_doc_duoc_gia_tri_giao_dien() {
        assert_eq!(OnTabSwitch::default(), OnTabSwitch::Minimize);
        assert_eq!(OnTabSwitch::parse("keep"), Some(OnTabSwitch::Keep));
        assert_eq!(OnTabSwitch::parse("minimize"), Some(OnTabSwitch::Minimize));
        assert_eq!(OnTabSwitch::parse("Minimize"), None);
        assert_eq!(OnTabSwitch::parse(""), None);
        assert_eq!(serde_json::to_string(&OnTabSwitch::Minimize).unwrap(), "\"minimize\"");
    }

    #[test]
    fn dia_chi_trang_chi_tiet_chi_tu_goc_erp_va_id_hop_le() {
        assert_eq!(url("https://erp.svndts.com/", "WI-1").as_deref(), Some("https://erp.svndts.com/modules/workspace/desktop/cong-viec/WI-1?embed=1"));
        assert_eq!(url("https://erp.svndts.com/x", "a:b").as_deref(), Some("https://erp.svndts.com/modules/workspace/desktop/cong-viec/a%3Ab?embed=1"));
        for bad in ["", "a b", "../x", "a/b", "a?b", "x#y", &"a".repeat(200)] {
            assert_eq!(url("https://erp.svndts.com", bad), None, "{bad:?}");
        }
        assert_eq!(url("not a url", "WI-1"), None);
    }

    #[test]
    fn moi_cong_viec_mot_cua_so_dua_len_khi_da_mo() {
        assert_eq!(plan_open(&[], "A"), OpenPlan::Create { evict: None });
        let open = ids(&["A", "B", "C"]);
        assert_eq!(plan_open(&open, "B"), OpenPlan::Raise(1), "đã mở: đưa lên, không mở trùng");
        assert_eq!(plan_open(&open, "D"), OpenPlan::Create { evict: None });
        // Hoa/thường khác nhau là id khác nhau (id công việc là chuỗi, so đúng từng ký tự).
        assert_eq!(plan_open(&open, "b"), OpenPlan::Create { evict: None });
    }

    #[test]
    fn qua_gioi_han_thi_dong_cua_so_dung_lau_nhat() {
        let full: Vec<String> = (0..MAX_WINDOWS).map(|i| format!("W{i}")).collect();
        assert_eq!(plan_open(&full, "NEW"), OpenPlan::Create { evict: Some(0) });
        assert_eq!(plan_open(&full, "W3"), OpenPlan::Raise(3), "đủ giới hạn mà mở lại cái đã có: không đóng ai");
        let almost: Vec<String> = full[..MAX_WINDOWS - 1].to_vec();
        assert_eq!(plan_open(&almost, "NEW"), OpenPlan::Create { evict: None });
    }

    #[test]
    fn xep_chong_so_le_va_kep_vao_vung_lam_viec() {
        let work = Rect::new(0, 0, 1920, 1040);
        let base = Rect::new(100, 100, 1000, 700);
        assert_eq!(cascade(base, 0, 1.0, work), base);
        assert_eq!(cascade(base, 1, 1.0, work), Rect::new(132, 132, 1000, 700));
        assert_eq!(cascade(base, 2, 1.5, work), Rect::new(196, 196, 1000, 700), "DPI 150%: bậc 48 điểm ảnh");
        // Chỗ gốc sát mép: kẹp lại, không tràn màn hình.
        let edge = Rect::new(900, 340, 1000, 700);
        let moved = cascade(edge, 3, 1.0, work);
        assert!(moved.right() <= 1920 && moved.bottom() <= 1040, "{moved:?}");
        assert_eq!(uncascade(cascade(base, 2, 1.0, work), 2, 1.0), base, "nhớ chỗ gốc, không nhớ phần dịch");
        // Quay vòng sau MAX_WINDOWS bậc.
        assert_eq!(cascade(base, MAX_WINDOWS, 1.0, work), base);
    }

    #[test]
    fn trang_tai_lieu_co_khoa_va_tieu_de_rieng() {
        assert!(is_documents_page(DOCUMENTS_PAGE));
        assert!(is_documents_page("/modules/shared#nas"));
        assert!(is_documents_page("/modules/shared/?desktop=1#library/abc"));
        assert!(!is_documents_page("/modules/sharedx"));
        assert!(!is_documents_page("/modules/hrm?desktop=1"));
        assert_eq!(titles(DOCUMENTS_PAGE), ("Tài liệu", "Hồ sơ & Tài liệu"));
        assert!(page_url("https://erp.svndts.com", DOCUMENTS_PAGE).is_some());
        assert_eq!(load_path(DOCUMENTS_PAGE), EXPLORER_PAGE);
        assert_eq!(load_path(MEETINGS_PAGE), MEETINGS_STUB);
        assert_eq!(titles(MEETINGS_PAGE), ("Họp", "Họp bằng link"));
        assert_eq!(titles(crate::chat::CALENDAR_PAGE), ("Lịch", "Lịch biểu"));
        assert_eq!(titles(crate::chat::REQUESTS_PAGE), ("Đơn từ", "Đơn từ của tôi"));
        assert_eq!(titles(crate::chat::LETTERS_PAGE), ("Công văn", "Công văn đi và đến"));
        assert_eq!(titles(crate::chat::NOTICE_PREFS_PAGE), ("Thông báo", "Tùy chọn nhận thông báo"));
        // Khoá cửa sổ Lịch / Đơn từ là đường dẫn trang nhúng: nạp đúng đường đó (không đổi như Tài liệu/Họp), và hợp lệ để dựng địa chỉ đầy đủ.
        for page in [crate::chat::CALENDAR_PAGE, crate::chat::REQUESTS_PAGE, crate::chat::NOTICE_PREFS_PAGE] {
            assert_eq!(load_path(page), page);
            assert!(page_url("https://erp.svndts.com", page).is_some(), "{page}");
        }
        assert!(page_url("https://erp.svndts.com", MEETINGS_PAGE).is_some() && page_url("https://erp.svndts.com", MEETINGS_STUB).is_some());
        assert_eq!(load_path("/modules/hrm?x=1&desktop=1"), "/modules/hrm?x=1&desktop=1");
        assert!(page_url("https://erp.svndts.com", EXPLORER_PAGE).is_some());
        assert_eq!(route::embed_path("/modules/shared").as_deref(), Some(DOCUMENTS_PAGE), "khoá cửa sổ trùng đường dẫn nhúng chuẩn hoá");
    }

    #[test]
    fn trang_nen_tai_lieu_hop_do_app_cap_va_chi_chan_dung_dia_chi() {
        let base = "https://erp.svndts.com";
        let page = |path: &str| format!("{base}{path}");
        // Đúng hai trang nền của gốc ERP.
        assert!(is_stub_page(base, &page(EXPLORER_PAGE)));
        assert!(is_stub_page(base, &page(MEETINGS_STUB)));
        // Cuộc gọi phiên thường của script, tham số khác, gốc khác, đường dẫn khác: đi tới máy chủ như cũ.
        assert!(!is_stub_page(base, &page("/api/auth/v1/me")));
        assert!(!is_stub_page(base, &page("/api/auth/v1/me?assistant=other")));
        assert!(!is_stub_page(base, &page("/api/auth/v1/me?assistant=explorer&x=1")));
        assert!(!is_stub_page(base, "https://evil.example/api/auth/v1/me?assistant=explorer"));
        assert!(!is_stub_page(base, &page("/modules/shared?desktop=1")));
        assert!(!is_stub_page(base, "/api/auth/v1/me?assistant=explorer"), "chỉ địa chỉ tuyệt đối từ WebView2");
        assert!(!is_stub_page("không-phải-địa-chỉ", &page(EXPLORER_PAGE)));
        // Mẫu bộ lọc: đúng hai địa chỉ của gốc ERP, không ký tự đại diện thừa (ngoài dấu `?` thật).
        let filters = stub_filters(base);
        assert_eq!(filters, vec![page(EXPLORER_PAGE), page(MEETINGS_STUB)]);
        assert!(filters.iter().all(|pattern| !pattern.contains('*') && pattern.matches('?').count() == 1));
        assert!(stub_filters("không-phải-địa-chỉ").is_empty());
        // Mọi địa chỉ lọc đều qua `is_stub_page` (bộ lọc và xử lý khớp nhau).
        assert!(filters.iter().all(|pattern| is_stub_page(base, pattern)));
    }

    #[test]
    fn trang_nen_luon_la_html_khong_bao_gio_la_json() {
        let html = STUB_PAGE_HTML.trim_start();
        assert!(html.to_ascii_lowercase().starts_with("<!doctype html>"));
        assert!(html.contains("<body></body>") && html.contains("charset=\"utf-8\""));
        assert!(!html.contains("<script") && !html.starts_with('{') && !html.starts_with('['));
        assert!(STUB_PAGE_HEADERS.starts_with("Content-Type: text/html;"));
        assert!(STUB_PAGE_HEADERS.contains("Cache-Control: no-store"));
        // Hai script tự kiểm đúng địa chỉ trang nền này (đổi địa chỉ thì phải đổi cả script).
        let (path, _) = EXPLORER_PAGE.split_once('?').unwrap();
        for (script, query) in [(include_str!("../ui/explorer.js"), "assistant=explorer"), (include_str!("../ui/meetings.js"), "assistant=meetings")] {
            assert!(script.contains(&format!("location.pathname !== '{path}'")), "script lệch đường dẫn trang nền");
            assert!(script.contains(query), "script lệch tham số trang nền");
        }
    }

    #[test]
    fn cua_so_trang_xu_ly_tu_thong_bao_khoa_theo_duong_dan() {
        let detail = detail_path("WI-1");
        assert_eq!(work_id_of_path(&detail).as_deref(), Some("WI-1"));
        assert_eq!(work_id_of_path(&detail_path("a:b")).as_deref(), Some("a:b"), "id mã hoá %");
        assert_eq!(work_id_of_path("/modules/procedure/desktop/xu-ly/PI-1?embed=1"), None);
        assert_eq!(work_id_of_path("/modules/workspace/desktop/cong-viec/?embed=1"), None);
        // Chi tiết công việc mở từ chat và từ thông báo cùng một khoá: bấm cái nào cũng đưa cửa sổ đã có lên, không mở trùng.
        let open = ids(&[detail.as_str(), "/modules/hrm/approvals?request=1&desktop=1"]);
        assert_eq!(plan_open(&open, &detail), OpenPlan::Raise(0));
        // Mỗi thông báo (bản ghi) khác nhau một cửa sổ; cùng bản ghi thì đưa lên.
        assert_eq!(plan_open(&open, "/modules/hrm/approvals?request=2&desktop=1"), OpenPlan::Create { evict: None });
        assert_eq!(plan_open(&open, "/modules/hrm/approvals?request=1&desktop=1"), OpenPlan::Raise(1));
        assert_eq!(page_url("https://erp.svndts.com/", "/modules/hrm/approvals?request=1&desktop=1").as_deref(), Some("https://erp.svndts.com/modules/hrm/approvals?request=1&desktop=1"));
        for bad in ["//evil.test/x", "https://evil.test/", "/a\\b", "x"] {
            assert_eq!(page_url("https://erp.svndts.com", bad), None, "{bad:?}");
        }
        assert_eq!(titles(&detail), ("Công việc", "Chi tiết công việc"));
        assert_eq!(titles("/modules/procedure/desktop/xu-ly/PI-1?embed=1"), ("Quy trình", "Thông báo"));
        assert_eq!(titles("/modules/hrm/approvals?request=1&desktop=1"), ("Nhân sự", "Thông báo"));
    }

    #[test]
    fn tin_bao_trang_thai_cho_trang_chat() {
        let v: Value = serde_json::from_str(&windows_message(&[])).unwrap();
        assert_eq!(v, json!({"type": "work-windows", "workItemIds": []}));
        let v: Value = serde_json::from_str(&windows_message(&ids(&["WI-1", "bad id", "WI-2"]))).unwrap();
        assert_eq!(v, json!({"type": "work-windows", "workItemIds": ["WI-1", "WI-2"]}), "id sai dạng không bao giờ ra khỏi app");
    }

    #[test]
    fn dong_nhat_ky_khong_mang_ky_tu_dieu_khien() {
        assert_eq!(log_line("mở cửa sổ", "WI-1"), "công việc WI-1: mở cửa sổ");
        assert!(!log_line("x", "a\nb\r").contains('\n'));
        assert!(log_line("x", &"z".repeat(500)).len() < 100);
    }

    #[test]
    fn open_in_window_chi_nhan_duong_dan_phan_he_nhung_duoc() {
        let project = "/modules/workspace?project=p1#projects/project/p1";
        assert_eq!(in_window_page(project).as_deref(), Some("/modules/workspace?project=p1&desktop=1#projects/project/p1"));
        assert_eq!(in_window_page("  /modules/workspace#projects/project/p1 ").as_deref(), Some("/modules/workspace?desktop=1#projects/project/p1"));
        // Đã có desktop=1 thì không thêm lần nữa.
        assert_eq!(in_window_page("/modules/crm?desktop=1").as_deref(), Some("/modules/crm?desktop=1"));
        for bad in [
            "",
            "modules/workspace",
            "//evil.test/modules/workspace",
            "https://erp.svndts.com/modules/workspace",
            "https://evil.test/modules/workspace",
            "javascript:alert(1)",
            "/calendar",
            "/applications",
            "/login",
            "/desktop/chat",
            "/modules/../etc",
            "/modules/workspace/..",
            "/modules/workspace?x=a b",
            "/modules/workspace\\x",
            "/modules/workspace/desktop/cong-viec/WI-1?embed=1",
            &format!("/modules/workspace?p={}", "a".repeat(400)),
        ] {
            assert_eq!(in_window_page(bad), None, "{bad:?}");
        }
        // Mọi đường dẫn nhận được dựng được địa chỉ đầy đủ chỉ trên gốc ERP.
        let path = in_window_page(project).unwrap();
        assert_eq!(page_url("https://erp.svndts.com", &path).as_deref(), Some("https://erp.svndts.com/modules/workspace?project=p1&desktop=1#projects/project/p1"));
    }

    #[test]
    fn tieu_de_theo_trang_dang_xem() {
        assert_eq!(titles("/modules/workspace/desktop/cong-viec/WI-1?embed=1"), ("Công việc", "Chi tiết công việc"));
        let project = in_window_page("/modules/workspace?project=p1#projects/project/p1").unwrap();
        assert!(is_project_page(&project));
        assert_eq!(titles(&project), ("Dự án", "Trang dự án"));
        assert!(!is_project_page("/modules/workspace?desktop=1#projects/work-item/w1"));
        assert!(!is_project_page("/modules/hrm?desktop=1#projects/project/x"));
        // Trang xử lý khác từ thông báo giữ cách đặt tiêu đề cũ.
        assert_eq!(titles("/modules/hrm/approvals?request=1&desktop=1"), ("Nhân sự", "Thông báo"));
    }

    #[test]
    fn lich_su_trang_chuyen_tiep_quay_lai_va_toi_da_muoi_trang() {
        let detail = "/modules/workspace/desktop/cong-viec/WI-1?embed=1";
        let mut history = PageHistory::new(detail);
        assert_eq!((history.current(), history.can_back(), history.peek_back()), (detail, false, None));
        assert_eq!(history.back(), None, "chưa có gì để quay lại");
        assert!(history.go("/modules/workspace?desktop=1#projects/project/p1"));
        assert!(!history.go("/modules/workspace?desktop=1#projects/project/p1"), "cùng trang: không làm gì, không nhân đôi lịch sử");
        assert_eq!((history.can_back(), history.peek_back()), (true, Some(detail)));
        assert_eq!(history.back(), Some(detail));
        assert_eq!((history.current(), history.can_back()), (detail, false));
        // Quá giới hạn: bỏ trang cũ nhất, giữ đúng MAX_HISTORY trang để quay lại.
        for n in 0..(MAX_HISTORY + 5) {
            history.go(&format!("/modules/crm?n={n}&desktop=1"));
        }
        let mut count = 0;
        while history.back().is_some() {
            count += 1;
        }
        assert_eq!(count, MAX_HISTORY);
        assert_ne!(history.current(), detail, "trang đầu đã bị đẩy ra khỏi ngăn xếp");
    }
}
